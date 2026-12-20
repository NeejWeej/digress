"""Render cache (IndexedDB) + KaTeX primary + MathJax sandboxed worker fallback:
  - KaTeX draws regular math without loading MathJax; window.MathJax is never defined on the page.
  - A formula KaTeX can't parse (\\begin{align} inside $$…$$) falls back to MathJax in the sandboxed worker,
    and on reload renders from IndexedDB without fetching any MathJax file.
  - Mermaid diagrams are cached per theme in IndexedDB: on reload they draw without fetching mermaid.min.js,
    duplicate diagrams on the same page get distinct SVG ids, and switching to an uncached theme re-renders them.
  - Detached stacked collapsed panes (.rail-stack) render KaTeX lazily when expanded (single or multi-pane
    Expand all / unfocus / Canvas -> Panes), don't drop MathJax fallback renders that finish while stacked,
    and loadMath() waits for katex.min.css instead of firing __mathReady() early when a pane opens mid-load.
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

CONV_STACKED = {
    'id': 'cStack', 'title': 'Stacked Math', 'created': 1, 'updated': 4, 'nextColor': 3,
    'threads': {
        'main': {'id': 'main', 'parent': None, 'title': 'Main thread', 'colorIdx': -1},
        'b1': {'id': 'b1', 'parent': 'main', 'anchorMsg': 'a1', 'anchorText': r'formula $\lambda$', 'anchorRange': {'s': 8, 'e': 15}, 'anchorMath': [1, 1], 'title': 'Branch 1', 'colorIdx': 0, 'created': 2},
        'b2': {'id': 'b2', 'parent': 'main', 'anchorMsg': 'a1', 'anchorText': 'second note', 'title': 'Branch 2', 'colorIdx': 1, 'created': 3},
        'b3': {'id': 'b3', 'parent': 'main', 'anchorMsg': 'a1', 'anchorText': 'third note', 'title': 'Branch 3', 'colorIdx': 2, 'created': 4},
    },
    'order': {'main': ['u1', 'a1'], 'b1': ['ub1', 'ab1'], 'b2': ['ub2', 'ab2'], 'b3': ['ub3', 'ab3']},
    'msgs': {
        'u1': {'id': 'u1', 'thread': 'main', 'role': 'user', 'content': 'q', 'ver': 0},
        'a1': {'id': 'a1', 'thread': 'main', 'role': 'assistant', 'content': r'Main $E = mc^2$ with formula $\lambda$, second note, and third note.', 'ver': 0},
        'ub1': {'id': 'ub1', 'thread': 'b1', 'role': 'user', 'content': 'q1', 'ver': 0},
        'ab1': {'id': 'ab1', 'thread': 'b1', 'role': 'assistant', 'content': r'Inline $\alpha + \beta$ and display: $$\int_0^1 x^2\,dx = \frac{1}{3}$$', 'ver': 0},
        'ub2': {'id': 'ub2', 'thread': 'b2', 'role': 'user', 'content': 'q2', 'ver': 0},
        'ab2': {'id': 'ab2', 'thread': 'b2', 'role': 'assistant', 'content': r'Euler: $e^{i\pi} + 1 = 0$ and fallback: $$\bbox[4px]{u + 7}$$', 'ver': 0},
        'ub3': {'id': 'ub3', 'thread': 'b3', 'role': 'user', 'content': 'q3', 'ver': 0},
        'ab3': {'id': 'ab3', 'thread': 'b3', 'role': 'assistant', 'content': r'Series: $\sum_{n=1}^\infty \frac{1}{n^2} = \frac{\pi^2}{6}$.', 'ver': 0},
    },
    'ui': {'open': ['main', 'b1', 'b2', 'b3'], 'collapsed': ['b1', 'b2', 'b3'], 'layout': 'cols', 'view': 'panes', 'sizes': {}},
}

CONV_STACKED_MJX = {
    'id': 'cStackMjx', 'title': 'Stacked MathJax', 'created': 1, 'updated': 5, 'nextColor': 2,
    'threads': {
        'main': {'id': 'main', 'parent': None, 'title': 'Main thread', 'colorIdx': -1},
        'b1': {'id': 'b1', 'parent': 'main', 'anchorMsg': 'a1', 'anchorText': 'jump here', 'title': 'Branch 1', 'colorIdx': 0, 'created': 2},
        'b2': {'id': 'b2', 'parent': 'main', 'anchorMsg': 'a1', 'anchorText': 'other note', 'title': 'Branch 2', 'colorIdx': 1, 'created': 3},
    },
    'order': {'main': ['u1', 'a1'], 'b1': ['ub1', 'ab1'], 'b2': ['ub2', 'ab2']},
    'msgs': {
        'u1': {'id': 'u1', 'thread': 'main', 'role': 'user', 'content': 'q', 'ver': 0},
        'a1': {'id': 'a1', 'thread': 'main', 'role': 'assistant', 'content': 'Plain text: jump here and other note.', 'ver': 0},
        'ub1': {'id': 'ub1', 'thread': 'b1', 'role': 'user', 'content': 'q1', 'ver': 0},
        'ab1': {'id': 'ab1', 'thread': 'b1', 'role': 'assistant', 'content': r'Detached MathJax: $$\bbox[4px]{w + 9}$$', 'ver': 0},
        'ub2': {'id': 'ub2', 'thread': 'b2', 'role': 'user', 'content': 'q2', 'ver': 0},
        'ab2': {'id': 'ab2', 'thread': 'b2', 'role': 'assistant', 'content': r'Simple $x^2$.', 'ver': 0},
    },
    'ui': {'open': ['main', 'b1', 'b2'], 'collapsed': ['b1', 'b2'], 'layout': 'cols', 'view': 'panes', 'sizes': {}},
}

CONV_CANVAS_STACK = {
    'id': 'cCanvasStack', 'title': 'Canvas Stacked', 'created': 1, 'updated': 7, 'nextColor': 2,
    'threads': {
        'main': {'id': 'main', 'parent': None, 'title': 'Main thread', 'colorIdx': -1},
        'b1': {'id': 'b1', 'parent': 'main', 'anchorMsg': 'a1', 'anchorText': 'part one', 'title': 'Branch 1', 'colorIdx': 0, 'created': 2},
        'b2': {'id': 'b2', 'parent': 'main', 'anchorMsg': 'a1', 'anchorText': 'part two', 'title': 'Branch 2', 'colorIdx': 1, 'created': 3},
    },
    'order': {'main': ['u1', 'a1'], 'b1': ['ub1', 'ab1'], 'b2': ['ub2', 'ab2']},
    'msgs': {
        'u1': {'id': 'u1', 'thread': 'main', 'role': 'user', 'content': 'q', 'ver': 0},
        'a1': {'id': 'a1', 'thread': 'main', 'role': 'assistant', 'content': r'Main $x + y$ with part one and part two.', 'ver': 0},
        'ub1': {'id': 'ub1', 'thread': 'b1', 'role': 'user', 'content': 'q1', 'ver': 0},
        'ab1': {'id': 'ab1', 'thread': 'b1', 'role': 'assistant', 'content': r'Pane one: $\sin^2\theta + \cos^2\theta = 1$.', 'ver': 0},
        'ub2': {'id': 'ub2', 'thread': 'b2', 'role': 'user', 'content': 'q2', 'ver': 0},
        'ab2': {'id': 'ab2', 'thread': 'b2', 'role': 'assistant', 'content': r'Pane two: $\det(A) = \prod_i \lambda_i$.', 'ver': 0},
    },
    'ui': {'open': ['main', 'b1', 'b2'], 'collapsed': ['b1', 'b2'], 'focusPrev': {'tid': 'main', 'collapsed': []}, 'layout': 'cols', 'view': 'canvas', 'sizes': {}, 'cv': {'open': ['main']}},
}

CONV_CSS_RACE = {
    'id': 'cCssRace', 'title': 'CSS Race', 'created': 1, 'updated': 6, 'nextColor': 1,
    'threads': {
        'main': {'id': 'main', 'parent': None, 'title': 'Main thread', 'colorIdx': -1},
        'b1': {'id': 'b1', 'parent': 'main', 'anchorMsg': 'a1', 'anchorText': 'open quickly', 'title': 'Branch 1', 'colorIdx': 0, 'created': 2},
    },
    'order': {'main': ['u1', 'a1'], 'b1': ['ub1', 'ab1']},
    'msgs': {
        'u1': {'id': 'u1', 'thread': 'main', 'role': 'user', 'content': 'q', 'ver': 0},
        'a1': {'id': 'a1', 'thread': 'main', 'role': 'assistant', 'content': r'Main $a^2 + b^2 = c^2$ — open quickly.', 'ver': 0},
        'ub1': {'id': 'ub1', 'thread': 'b1', 'role': 'user', 'content': 'q1', 'ver': 0},
        'ab1': {'id': 'ab1', 'thread': 'b1', 'role': 'assistant', 'content': r'Opened fast: $\nabla \cdot \mathbf{E} = \frac{\rho}{\varepsilon_0}$.', 'ver': 0},
    },
    'ui': {'open': ['main'], 'collapsed': [], 'layout': 'cols', 'view': 'panes', 'sizes': {}},
}


async def main():
    tmp = tempfile.mkdtemp()
    proc, base = start({'DATA_DIR': os.path.join(tmp, 'data')})
    try:
        assert req(base, 'PUT', '/api/store/convs/cK', CONV_K)[0] == 200
        assert req(base, 'PUT', '/api/store/convs/cM', CONV_M)[0] == 200
        assert req(base, 'PUT', '/api/store/convs/cStack', CONV_STACKED)[0] == 200
        assert req(base, 'PUT', '/api/store/convs/cStackMjx', CONV_STACKED_MJX)[0] == 200
        assert req(base, 'PUT', '/api/store/convs/cCanvasStack', CONV_CANVAS_STACK)[0] == 200
        assert req(base, 'PUT', '/api/store/convs/cCssRace', CONV_CSS_RACE)[0] == 200
        async with async_playwright() as p:
            b = await p.chromium.launch(**launch_args())
            errs = []

            # 0. Opening a pane quickly after katex.min.js loads but before katex.min.css finishes:
            #    run before anything else in this browser caches katex.min.css (WebKit shares immutable CSS cache
            #    across contexts on the same origin). loadMath() must wait for the stylesheet instead of firing
            #    __mathReady() early.
            ctx_css = await b.new_context(viewport={'width': 1300, 'height': 850}, service_workers='block')
            pg = await ctx_css.new_page()
            pg.on('pageerror', lambda e: errs.append(str(e)))
            css_gate = asyncio.Event()
            css_seen = []
            async def hold_css(route):
                css_seen.append(route.request.url)
                await css_gate.wait()
                await route.continue_()
            await pg.route('**/katex.min.css*', hold_css)
            await pg.add_init_script(BOOT_WATCH)
            await pg.goto(base + '/#c=cCssRace')
            await booted(pg)
            await pg.wait_for_function("() => !!window.katex", timeout=15000)
            await pg.locator('.pane[data-tid=main] .anchor[data-tid=b1]').first.click()
            await pg.locator('.pane[data-tid=b1]').wait_for()
            css_state = await pg.evaluate("""() => {
              const l = document.querySelector('link[href*="katex"]');
              return {
                b1Raw: document.querySelectorAll('.pane[data-tid=b1] .math.raw').length,
                b1Katex: document.querySelectorAll('.pane[data-tid=b1] .math .katex').length,
                mainRaw: document.querySelectorAll('.pane[data-tid=main] .math.raw').length,
                hasLink: !!l, hasSheet: !!(l && l.sheet),
              };
            }""")
            check('opening a pane while katex.min.css is still loading waits for the stylesheet',
                  bool(css_seen) and css_state['b1Raw'] == 1 and css_state['b1Katex'] == 0,
                  {'state': css_state, 'css_seen': css_seen})
            css_gate.set()
            await drawn(pg)
            check('releasing katex.min.css renders both main and the quickly opened branch',
                  await pg.locator('.pane[data-tid=main] .math .katex').count() == 1
                  and await pg.locator('.pane[data-tid=b1] .math .katex').count() == 1
                  and await pg.locator('#panes .math.raw').count() == 0)
            await ctx_css.close()

            ctx = await b.new_context(viewport={'width': 1300, 'height': 850})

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

            # 6. Stacked collapsed panes (.rail-stack): expanding one pane and expanding multiple panes at once
            #    both render KaTeX (including origin-card quotes) and MathJax fallback without leaving raw spans.
            ctx_stack = await b.new_context(viewport={'width': 1300, 'height': 850})
            pg = await ctx_stack.new_page()
            pg.on('pageerror', lambda e: errs.append(str(e)))
            await pg.add_init_script(BOOT_WATCH)
            await pg.goto(base + '/#c=cStack')
            await booted(pg)
            await drawn(pg)
            check('stacked panes start collapsed behind one .rail-stack after main renders',
                  await pg.locator('#panes > .rail-stack').count() == 1
                  and await pg.locator('.pane[data-tid=main] .math .katex').count() == 2)
            # Expand a single stacked pane via its anchor highlight in main
            await pg.locator('.pane[data-tid=main] .anchor[data-tid=b1]').first.click()
            await pg.locator('.pane[data-tid=b1]').wait_for()
            await drawn(pg)
            check('expanding a single stacked pane renders its body and origin-quote LaTeX',
                  await pg.locator('.pane[data-tid=b1] .math .katex').count() == 3
                  and await pg.locator('.pane[data-tid=b1] .math.raw').count() == 0)
            # Expand the remaining two stacked panes at once via .rail-stack -> Expand all
            await pg.locator('#panes > .rail-stack').click()
            await pg.locator('.rspop [data-unstack-all]').click()
            await pg.locator('.pane[data-tid=b2]').wait_for()
            await pg.locator('.pane[data-tid=b3]').wait_for()
            await drawn(pg)
            check('expanding multiple stacked panes at once renders KaTeX and MathJax in all of them',
                  await pg.locator('.pane[data-tid=b2] .math .katex').count() == 1
                  and await pg.locator('.pane[data-tid=b2] .math mjx-container svg').count() == 1
                  and await pg.locator('.pane[data-tid=b3] .math .katex').count() == 1
                  and await pg.locator('#panes .math.raw').count() == 0)

            # 7. KaTeX already warm, switch to another conv whose stacked pane has a MathJax-only formula:
            #    while stacked it stays lazy (doesn't eagerly run MathJax); expanding it renders the SVG.
            await pg.locator('.citem[data-conv="cStackMjx"]').click()
            await pg.locator('#panes > .rail-stack').wait_for()
            has_w9_before = await pg.evaluate("""() => new Promise(ok => {
              const q = indexedDB.open('digress-render', 1);
              q.onsuccess = () => {
                const req = q.result.transaction('r').objectStore('r').getAllKeys();
                req.onsuccess = () => ok((req.result || []).some(k => String(k).includes('w + 9')));
                req.onerror = () => ok(false);
              };
              q.onerror = () => ok(false);
            })""")
            check('stacked pane MathJax formula does not run eagerly while collapsed', not has_w9_before)
            await pg.locator('.pane[data-tid=main] .anchor[data-tid=b1]').first.click()
            await pg.locator('.pane[data-tid=b1]').wait_for()
            await drawn(pg)
            check('expanding stacked pane renders its MathJax fallback formula cleanly',
                  await pg.locator('.pane[data-tid=b1] .math mjx-container svg').count() == 1
                  and await pg.locator('.pane[data-tid=b1] .math.raw').count() == 0)
            await ctx_stack.close()

            # 8. Starting in Canvas view with focused/stacked panes -> switch to Columns and unfocus (opens
            #    multiple stacked panes at once): all restored panes render KaTeX cleanly.
            ctx_cv = await b.new_context(viewport={'width': 1300, 'height': 850})
            pg = await ctx_cv.new_page()
            pg.on('pageerror', lambda e: errs.append(str(e)))
            await pg.add_init_script(BOOT_WATCH)
            await pg.goto(base + '/#c=cCanvasStack')
            await booted(pg)
            await drawn(pg)
            await pg.locator('#viewSeg button[data-v=cols]').click()
            await pg.locator('#panes > .rail-stack').wait_for()
            await pg.locator('.pane[data-tid=main] [data-act=focus]').click()
            await pg.locator('.pane[data-tid=b1]').wait_for()
            await pg.locator('.pane[data-tid=b2]').wait_for()
            await drawn(pg)
            check('Canvas -> Columns -> unfocus expands multiple stacked panes and renders all LaTeX',
                  await pg.locator('.pane[data-tid=b1] .math .katex').count() == 1
                  and await pg.locator('.pane[data-tid=b2] .math .katex').count() == 1
                  and await pg.locator('#panes .math.raw').count() == 0)
            await ctx_cv.close()

            check('no page errors', not errs, errs[:3])
            await ctx.close()
            await b.close()
    finally:
        proc.terminate(); shutil.rmtree(tmp, ignore_errors=True)
    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)


asyncio.run(main())
