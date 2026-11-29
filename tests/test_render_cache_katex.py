"""Render cache (IndexedDB) + KaTeX primary + MathJax sandboxed worker fallback:
  - KaTeX draws regular math without loading MathJax; window.MathJax is never defined on the page.
  - A formula KaTeX can't parse (\\begin{align} inside $$…$$) falls back to MathJax in the sandboxed worker,
    and on reload renders from IndexedDB without fetching any MathJax file.
  - Mermaid diagrams are cached per theme in IndexedDB: on reload they draw without fetching mermaid.min.js,
    duplicate diagrams on the same page get distinct SVG ids, and switching to an uncached theme re-renders them.
Uses the real server so widget-frame.html and lib/ are served as in production. Asserts and exits non-zero."""
import asyncio, os, shutil, sys, tempfile
from playwright.async_api import async_playwright
from common import BOOT_WATCH, OUT, launch_args, booted, drawn, soon
from test_server import start, req

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:400])
    if not ok: fails.append(name)

REPLY_KATEX = r"""Regular math: $e^{i\pi}+1=0$ and display:

$$\begin{aligned}a &= b + 1 \\ c &= d + 2\end{aligned}$$

Done."""

REPLY_FALLBACK_AND_MM = r"""KaTeX-unsupported MathJax command:

$$\bbox[5px]{x + 1}$$

Two identical diagrams:

```mermaid
flowchart LR
  A[Start] --> B[End]
```

```mermaid
flowchart LR
  A[Start] --> B[End]
```
"""

CONV_K = {
    'id': 'cK', 'title': 'KaTeX only', 'created': 1, 'updated': 2, 'nextColor': 0,
    'threads': {'main': {'id': 'main', 'parent': None, 'title': 'Main thread', 'colorIdx': -1}},
    'order': {'main': ['u1', 'a1']},
    'msgs': {
        'u1': {'id': 'u1', 'thread': 'main', 'role': 'user', 'content': 'q', 'ver': 0},
        'a1': {'id': 'a1', 'thread': 'main', 'role': 'assistant', 'content': REPLY_KATEX, 'ver': 0},
    },
    'ui': {'open': ['main'], 'collapsed': [], 'layout': 'cols', 'view': 'panes', 'sizes': {}},
}

CONV_M = {
    'id': 'cM', 'title': 'Fallback and Mermaid', 'created': 1, 'updated': 3, 'nextColor': 0,
    'threads': {'main': {'id': 'main', 'parent': None, 'title': 'Main thread', 'colorIdx': -1}},
    'order': {'main': ['u1', 'a1']},
    'msgs': {
        'u1': {'id': 'u1', 'thread': 'main', 'role': 'user', 'content': 'q', 'ver': 0},
        'a1': {'id': 'a1', 'thread': 'main', 'role': 'assistant', 'content': REPLY_FALLBACK_AND_MM, 'ver': 0},
    },
    'ui': {'open': ['main'], 'collapsed': [], 'layout': 'cols', 'view': 'panes', 'sizes': {}},
}


async def main():
    tmp = tempfile.mkdtemp()
    proc, base = start({'DATA_DIR': os.path.join(tmp, 'data')})
    try:
        assert req(base, 'PUT', '/api/store/convs/cK', CONV_K)[0] == 200
        assert req(base, 'PUT', '/api/store/convs/cM', CONV_M)[0] == 200
        async with async_playwright() as p:
            b = await p.chromium.launch(**launch_args())
            ctx = await b.new_context(viewport={'width': 1300, 'height': 850})
            errs = []

            # 1. KaTeX-only conversation: renders with KaTeX and never touches MathJax
            pg = await ctx.new_page()
            pg.on('pageerror', lambda e: errs.append(str(e)))
            reqs1 = []
            pg.on('request', lambda r: reqs1.append(r.url))
            await pg.add_init_script(BOOT_WATCH)
            await pg.goto(base + '/#c=cK')
            await booted(pg)
            await drawn(pg)
            check('KaTeX renders inline and display math',
                  await pg.locator('.pane[data-tid=main] .math .katex').count() == 2
                  and await pg.locator('.pane[data-tid=main] .math.display .katex-display').count() == 1
                  and await pg.locator('.pane[data-tid=main] .math.raw').count() == 0)
            check('MathJax is never requested for KaTeX-supported math',
                  not any('mathjax' in u for u in reqs1) and not await pg.evaluate('!!window.MathJax'),
                  [u for u in reqs1 if 'mathjax' in u])
            await pg.close()

            # 2. MathJax fallback + Mermaid: first visit loads both and populates IndexedDB cache
            pg = await ctx.new_page()
            pg.on('pageerror', lambda e: errs.append(str(e)))
            reqs2 = []
            pg.on('request', lambda r: reqs2.append(r.url))
            await pg.add_init_script(BOOT_WATCH)
            await pg.goto(base + '/#c=cM')
            await booted(pg)
            await drawn(pg)
            check('unsupported formula falls back to MathJax in the sandboxed worker (no window.MathJax on page)',
                  await pg.locator('.pane[data-tid=main] .math mjx-container svg').count() == 1
                  and not await pg.evaluate('!!window.MathJax'))
            check('first visit fetches MathJax components and Mermaid',
                  any('mathjax' in u for u in reqs2) and any('mermaid' in u for u in reqs2))
            ids1 = await pg.evaluate("[...document.querySelectorAll('.mermaid-box .mm-view svg')].map(s => s.id)")
            check('both Mermaid diagrams render with distinct SVG ids', len(ids1) == 2 and ids1[0] != ids1[1] and all(ids1), ids1)
            # wait briefly for IndexedDB cacheSet transactions to complete
            await pg.wait_for_function("""() => new Promise(ok => {
              const q = indexedDB.open('digress-render', 1);
              q.onsuccess = () => { const c = q.result.transaction('r').objectStore('r').count(); c.onsuccess = () => ok(c.result >= 2); };
              q.onerror = () => ok(false);
            })""", timeout=10000)
            await pg.close()

            # 3. Fresh page in same context (cache warm): neither MathJax nor Mermaid is fetched!
            pg = await ctx.new_page()
            pg.on('pageerror', lambda e: errs.append(str(e)))
            reqs3 = []
            pg.on('request', lambda r: reqs3.append(r.url))
            await pg.add_init_script(BOOT_WATCH)
            await pg.goto(base + '/#c=cM')
            await booted(pg)
            await drawn(pg)
            check('cached reload renders MathJax fallback and both Mermaid diagrams',
                  await pg.locator('.pane[data-tid=main] .math mjx-container svg').count() == 1
                  and await pg.locator('.mermaid-box .mm-view svg').count() == 2)
            check('cached reload fetches neither MathJax nor Mermaid',
                  not any('mathjax' in u for u in reqs3) and not any('mermaid' in u for u in reqs3)
                  and not await pg.evaluate('!!window.mermaid'),
                  [u for u in reqs3 if 'mathjax' in u or 'mermaid' in u])
            ids2 = await pg.evaluate("[...document.querySelectorAll('.mermaid-box .mm-view svg')].map(s => s.id)")
            check('cached duplicate diagrams still get distinct SVG ids', len(ids2) == 2 and ids2[0] != ids2[1] and all(ids2), ids2)

            # 4. Switching to an uncached theme re-renders cached Mermaid diagrams (loading Mermaid on demand)
            before_svg = await pg.evaluate("document.querySelector('.mermaid-box .mm-view svg').outerHTML")
            await pg.locator('#themeB').click()
            await pg.locator('.thmenu.open button[data-theme=sand]').click()
            await pg.wait_for_function("b => { const s = document.querySelector('.mermaid-box .mm-view svg'); return !!s && s.outerHTML !== b && !!window.mermaid; }", arg=before_svg, timeout=20000)
            check('switching to an uncached theme re-renders cached Mermaid diagrams', True)
            await pg.screenshot(path=OUT + '/render_cache_katex.png')
            await pg.close()

            # 5. Reloading in the new theme (slate) is now cached too: Mermaid is not fetched
            pg = await ctx.new_page()
            pg.on('pageerror', lambda e: errs.append(str(e)))
            reqs5 = []
            pg.on('request', lambda r: reqs5.append(r.url))
            await pg.add_init_script(BOOT_WATCH)
            await pg.goto(base + '/#c=cM')
            await booted(pg)
            await drawn(pg)
            check('reload in the new theme hits cache without loading Mermaid',
                  await pg.locator('.mermaid-box .mm-view svg').count() == 2
                  and not any('mermaid' in u for u in reqs5) and not await pg.evaluate('!!window.mermaid'),
                  [u for u in reqs5 if 'mermaid' in u])
            await pg.close()

            check('no page errors', not errs, errs[:3])
            await ctx.close()
            await b.close()
    finally:
        proc.terminate(); shutil.rmtree(tmp, ignore_errors=True)
    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)


asyncio.run(main())
