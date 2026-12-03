"""Branching from LaTeX (KaTeX inline/display and MathJax fallback):
  - Selection popover (#popQ) and branch origin (.origin .oq) render the formula instead of garbled DOM text.
  - Compact labels (header quote, sidebar) show readable mathPlain text while anchorText keeps raw TeX.
  - Math-only, mixed prose+math, prose+trailing math, display math, and MathJax SVG selections highlight
    the span.math element(s) without false-matching prose or shifting prose-only anchor offsets.
  - Anchors and rendered origin quotes survive reload and revealAnchor."""
import asyncio, os, shutil, sys, tempfile
from playwright.async_api import async_playwright
from common import BOOT_WATCH, launch_args, booted, drawn, quiet, saved, soon
from test_server import start, req

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:400])
    if not ok: fails.append(name)

REPLY = r"""Consider the ratio $\frac{a}{b}$ where both a and b are positive.

We can also write the scaling $e^{i\pi}+1=0$ inside a sentence, or end with $\sqrt{d_k}$.

$$E = mc^2$$

And a MathJax-only equation:

$$\bbox[5px]{x + 1}$$

Finally, some trailing prose after all equations."""

CONV = {
    'id': 'cTex', 'title': 'LaTeX branching', 'created': 1, 'updated': 2, 'nextColor': 0,
    'threads': {'main': {'id': 'main', 'parent': None, 'title': 'Main thread', 'colorIdx': -1}},
    'order': {'main': ['u1', 'a1']},
    'msgs': {
        'u1': {'id': 'u1', 'thread': 'main', 'role': 'user', 'content': 'Explain these formulas', 'ver': 0},
        'a1': {'id': 'a1', 'thread': 'main', 'role': 'assistant', 'content': REPLY, 'ver': 0},
    },
    'ui': {'open': ['main'], 'collapsed': [], 'layout': 'cols', 'view': 'panes', 'sizes': {}},
}


async def trigger_pop(pg):
    await pg.evaluate("document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))")
    await pg.wait_for_function("() => document.querySelector('#pop')?.classList.contains('show')", timeout=5000)


async def submit_pop(pg, question):
    prev = await pg.evaluate("() => Object.keys(__digress.conv.threads).length")
    await pg.fill('#popIn', question)
    await pg.click('#popGo')
    await pg.wait_for_function("() => !document.querySelector('#pop')?.classList.contains('show')", timeout=5000)
    await pg.wait_for_function("(n) => Object.keys(__digress.conv.threads).length > n", arg=prev, timeout=5000)
    if not question:
        # createBranch focuses the new branch's composer after a 30ms timer; wait for it so it can't clear the next selection.
        await pg.wait_for_function("() => document.activeElement?.tagName === 'TEXTAREA'", timeout=5000)


async def select_math_only(pg, math_idx):
    await pg.evaluate("""(idx) => {
      const m = document.querySelectorAll('.pane[data-tid=main] .msg[data-mid=a1] .body span.math')[idx];
      const r = document.createRange();
      r.selectNodeContents(m);
      const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
    }""", math_idx)
    await trigger_pop(pg)


async def main():
    tmp = tempfile.mkdtemp()
    proc, base = start({'DATA_DIR': os.path.join(tmp, 'data')})
    try:
        assert req(base, 'PUT', '/api/store/convs/cTex', CONV)[0] == 200
        async with async_playwright() as p:
            b = await p.chromium.launch(**launch_args())
            ctx = await b.new_context(viewport={'width': 1300, 'height': 850})
            pg = await ctx.new_page()
            errs = []
            pg.on('pageerror', lambda e: errs.append(str(e)))
            await pg.add_init_script(BOOT_WATCH)
            await pg.goto(base + '/#c=cTex')
            await booted(pg)
            await drawn(pg)
            # Wait for all 5 formulas (4 KaTeX + 1 MathJax) to finish typesetting.
            await pg.wait_for_function(
                "() => document.querySelectorAll('.pane[data-tid=main] .msg[data-mid=a1] .body span.math.raw').length === 0"
                " && document.querySelectorAll('.pane[data-tid=main] .msg[data-mid=a1] .body span.math').length === 5",
                timeout=15000,
            )

            # 1. KaTeX inline fraction: math-only selection
            await select_math_only(pg, 0)
            pop1 = await pg.evaluate("""() => ({
              katex: document.querySelectorAll('#popQ span.math .katex').length,
              raw: document.querySelectorAll('#popQ span.math.raw').length,
              hasBackslash: document.querySelector('#popQ').textContent.includes('\\\\frac'),
            })""")
            check('math-only popover renders KaTeX fraction cleanly',
                  pop1['katex'] == 1 and pop1['raw'] == 0 and not pop1['hasBackslash'], pop1)
            await submit_pop(pg, '')
            t1 = await pg.evaluate("""() => {
              const ts = Object.values(__digress.conv.threads).filter(t => t.parent === 'main');
              return ts[ts.length - 1];
            }""")
            check('math-only branch stores raw TeX, anchorMath [0,0], and zero-width anchorRange',
                  t1['anchorText'] == r'$\frac{a}{b}$'
                  and t1.get('anchorMath') == [0, 0]
                  and t1.get('anchorRange') is not None
                  and t1['anchorRange']['s'] == t1['anchorRange']['e'], t1)
            h1 = await pg.evaluate("""(tid) => {
              const body = document.querySelector('.pane[data-tid=main] .msg[data-mid=a1] .body');
              const anchors = [...body.querySelectorAll(`.anchor[data-tid="${tid}"]`)];
              const m0 = body.querySelectorAll('span.math')[0];
              const fn = body.querySelector(`sup.fn[data-tid="${tid}"]`);
              return {
                anchorCount: anchors.length,
                isMath0: anchors[0] === m0,
                fnRightAfter: m0.nextSibling === fn,
                originKatex: document.querySelectorAll(`.pane[data-tid="${tid}"] .origin .oq span.math .katex`).length,
                headerQuote: document.querySelector(`.pane[data-tid="${tid}"] .ph-origin .oqt`)?.textContent || '',
                sidebarQuote: document.querySelector(`#tree .mnode[data-map="${tid}"] .ma`)?.textContent || '',
              };
            }""", t1['id'])
            check('math-only highlight marks only span.math[0] (no false prose match) with sup.fn right after',
                  h1['anchorCount'] == 1 and h1['isMath0'] and h1['fnRightAfter'], h1)
            check('origin card renders KaTeX and compact labels show readable a/b',
                  h1['originKatex'] == 1 and 'a/b' in h1['headerQuote'] and '\\frac' not in h1['headerQuote']
                  and 'a/b' in h1['sidebarQuote'] and '\\frac' not in h1['sidebarQuote'], h1)

            # 2. Mixed prose + inline math + prose (spanning across span.math[1])
            await pg.evaluate("""() => {
              const body = document.querySelector('.pane[data-tid=main] .msg[data-mid=a1] .body');
              const p = body.querySelectorAll('p')[1];
              const nodes = [...p.childNodes].filter(n => n.nodeType === 3);
              const r = document.createRange();
              r.setStart(nodes[0], nodes[0].nodeValue.indexOf('scaling'));
              r.setEnd(nodes[1], nodes[1].nodeValue.indexOf('sentence') + 'sentence'.length);
              const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
            }""")
            await trigger_pop(pg)
            pop2 = await pg.evaluate("""() => ({
              katex: document.querySelectorAll('#popQ span.math .katex').length,
              text: document.querySelector('#popQ').textContent,
            })""")
            check('mixed prose+math popover renders inline KaTeX alongside prose',
                  pop2['katex'] == 1 and 'scaling' in pop2['text'] and 'sentence' in pop2['text'], pop2)
            await submit_pop(pg, '')
            t2 = await pg.evaluate("""() => {
              const ts = Object.values(__digress.conv.threads).filter(t => t.parent === 'main');
              return ts[ts.length - 1];
            }""")
            h2 = await pg.evaluate("""(tid) => {
              const body = document.querySelector('.pane[data-tid=main] .msg[data-mid=a1] .body');
              const anchors = [...body.querySelectorAll(`.anchor[data-tid="${tid}"]`)];
              const m1 = body.querySelectorAll('span.math')[1];
              const fn = body.querySelector(`sup.fn[data-tid="${tid}"]`);
              return {
                anchorCount: anchors.length,
                includesMath1: anchors.includes(m1),
                fnAfterLastAnchor: anchors[anchors.length - 1]?.nextSibling === fn,
              };
            }""", t2['id'])
            check('mixed prose+math highlights prose before, span.math[1], and prose after without a gap',
                  h2['anchorCount'] == 3 and h2['includesMath1'] and h2['fnAfterLastAnchor']
                  and t2.get('anchorMath') == [1, 1], (t2, h2))

            # 3. Prose + trailing math (ending inside span.math[2])
            await pg.evaluate("""() => {
              const body = document.querySelector('.pane[data-tid=main] .msg[data-mid=a1] .body');
              const p = body.querySelectorAll('p')[1];
              const m2 = body.querySelectorAll('span.math')[2];
              const beforeM2 = [...p.childNodes].find(n => n.nodeType === 3 && n.nodeValue.includes('end with'));
              const r = document.createRange();
              r.setStart(beforeM2, beforeM2.nodeValue.indexOf('end with'));
              r.setEnd(m2, m2.childNodes.length);
              const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
            }""")
            await trigger_pop(pg)
            await submit_pop(pg, '')
            t3 = await pg.evaluate("""() => {
              const ts = Object.values(__digress.conv.threads).filter(t => t.parent === 'main');
              return ts[ts.length - 1];
            }""")
            h3 = await pg.evaluate("""(tid) => {
              const body = document.querySelector('.pane[data-tid=main] .msg[data-mid=a1] .body');
              const m2 = body.querySelectorAll('span.math')[2];
              const fn = body.querySelector(`sup.fn[data-tid="${tid}"]`);
              return {
                mathHighlighted: m2.classList.contains('anchor') && m2.dataset.tid === tid,
                fnAfterMath: m2.nextSibling === fn,
              };
            }""", t3['id'])
            check('prose + trailing math highlights both and puts sup.fn after the trailing formula',
                  h3['mathHighlighted'] and h3['fnAfterMath'] and r'$\sqrt{d_k}$' in t3['anchorText'], (t3, h3))

            # 4. Display equation (span.math[3])
            await select_math_only(pg, 3)
            pop4 = await pg.evaluate("() => document.querySelectorAll('#popQ span.math.display .katex-display').length")
            check('display equation popover renders KaTeX display math', pop4 == 1, pop4)
            await submit_pop(pg, '')
            t4 = await pg.evaluate("""() => {
              const ts = Object.values(__digress.conv.threads).filter(t => t.parent === 'main');
              return ts[ts.length - 1];
            }""")
            h4 = await pg.evaluate("""(tid) => {
              const body = document.querySelector('.pane[data-tid=main] .msg[data-mid=a1] .body');
              const m3 = body.querySelectorAll('span.math')[3];
              const fn = body.querySelector(`sup.fn[data-tid="${tid}"]`);
              return { ok: m3.classList.contains('anchor') && m3.dataset.tid === tid && m3.nextSibling === fn };
            }""", t4['id'])
            check('display equation highlights span.math.display and places sup.fn after it',
                  h4['ok'] and t4['anchorText'] == '$$E = mc^2$$' and t4.get('anchorMath') == [3, 3], (t4, h4))

            # 5. MathJax fallback equation (span.math[4], SVG with no text nodes)
            await select_math_only(pg, 4)
            await pg.wait_for_function("() => document.querySelectorAll('#popQ span.math mjx-container svg').length === 1", timeout=10000)
            await submit_pop(pg, '')
            t5 = await pg.evaluate("""() => {
              const ts = Object.values(__digress.conv.threads).filter(t => t.parent === 'main');
              return ts[ts.length - 1];
            }""")
            h5 = await pg.evaluate("""(tid) => {
              const body = document.querySelector('.pane[data-tid=main] .msg[data-mid=a1] .body');
              const m4 = body.querySelectorAll('span.math')[4];
              const fn = body.querySelector(`sup.fn[data-tid="${tid}"]`);
              return { ok: m4.classList.contains('anchor') && m4.dataset.tid === tid && m4.nextSibling === fn };
            }""", t5['id'])
            check('MathJax SVG equation opens popover, stores raw TeX, and highlights span.math[4]',
                  h5['ok'] and t5['anchorText'] == r'$$\bbox[5px]{x + 1}$$' and t5.get('anchorMath') == [4, 4], (t5, h5))

            # 6. Prose-only selection after all equations still aligns accurately
            await pg.evaluate("""() => {
              const body = document.querySelector('.pane[data-tid=main] .msg[data-mid=a1] .body');
              const p = [...body.querySelectorAll('p')].at(-1);
              const n = p.firstChild;
              const r = document.createRange();
              r.setStart(n, n.nodeValue.indexOf('trailing prose'));
              r.setEnd(n, n.nodeValue.indexOf('trailing prose') + 'trailing prose'.length);
              const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
            }""")
            await trigger_pop(pg)
            await submit_pop(pg, '')
            t6 = await pg.evaluate("""() => {
              const ts = Object.values(__digress.conv.threads).filter(t => t.parent === 'main');
              return ts[ts.length - 1];
            }""")
            h6 = await pg.evaluate("""(tid) => {
              const body = document.querySelector('.pane[data-tid=main] .msg[data-mid=a1] .body');
              const a = body.querySelector(`.anchor[data-tid="${tid}"]`);
              return a ? a.textContent : '';
            }""", t6['id'])
            check('prose-only branch after equations highlights exact prose without offset shift',
                  h6 == 'trailing prose' and not t6.get('anchorMath'), (t6, h6))

            # 7. Reload persistence and revealAnchor flash
            await saved(pg)
            await quiet(pg)
            await pg.reload()
            await booted(pg)
            await drawn(pg)
            await pg.wait_for_function(
                "() => document.querySelectorAll('.pane[data-tid=main] .msg[data-mid=a1] .body span.math.anchor').length === 5",
                timeout=15000,
            )
            reloaded = await pg.evaluate("""(tids) => {
              const body = document.querySelector('.pane[data-tid=main] .msg[data-mid=a1] .body');
              return tids.map(tid => ({
                tid,
                anchors: body.querySelectorAll(`.anchor[data-tid="${tid}"]`).length,
                fns: body.querySelectorAll(`sup.fn[data-tid="${tid}"]`).length,
              }));
            }""", [t1['id'], t2['id'], t3['id'], t4['id'], t5['id'], t6['id']])
            check('all 6 anchors and footnote markers survive reload',
                  all(r['anchors'] >= 1 and r['fns'] == 1 for r in reloaded), reloaded)

            # Click "Show in source" on t1 and verify span.math[0] flashes
            await pg.click(f'.pane[data-tid="{t1["id"]}"] .origin [data-back]')
            flashed = await soon(pg, f"() => document.querySelector('.pane[data-tid=main] .msg[data-mid=a1] .body span.math.anchor[data-tid=\"{t1['id']}\"]')?.classList.contains('flash')")
            check('Show in source flashes the highlighted math span', bool(flashed))

            check('no page errors', not errs, errs)
            await b.close()
    finally:
        proc.terminate()
        try: proc.wait(timeout=5)
        except Exception: proc.kill()
        shutil.rmtree(tmp, ignore_errors=True)
    if fails:
        print('FAILED:', fails)
        sys.exit(1)

if __name__ == '__main__':
    asyncio.run(main())
