"""More panes than fit the window, and Collapse others putting your layout back.
  - At 1280 px four panes don't fit (360 px each at least): two run past the right edge.
  - Fit to this screen says so (it used to say "Fitted" with a pane cut off and one out of sight), with Collapse
    others; where they all fit it says Fitted.
  - Collapse others, turned off (or Esc), puts back the panes that were collapsed before, not every pane expanded;
    so does turning it off after a reload (ui.focusPrev, this device's layout). A pane expanded by hand meanwhile is
    the layout from then on.
Asserts and exits non-zero."""
import asyncio, json, sys
from playwright.async_api import async_playwright
from common import FIX, ROOT, CORS, OUT, launch_args, goto_app, booted, settle, soon, quiet

MAP = {
    'marked.min.js': ROOT + 'marked/marked.min.js',
    'purify.min.js': ROOT + 'dompurify/dist/purify.min.js',
    'highlight.min.js': ROOT + '@highlightjs/cdn-assets/highlight.min.js',
    'tex-svg-full.js': ROOT + 'mathjax/es5/tex-svg-full.js',
    'mermaid.min.js': ROOT + 'mermaid/dist/mermaid.min.js',
    'minisearch@7.1.0/dist/umd/index.js': ROOT + 'minisearch/dist/umd/index.js',
}
fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:400])
    if not ok: fails.append(name)

def conv():
    c = json.load(open(FIX + '/conv.json')); c['id'] = 'cOVER'
    for t in ('t3', 't4'):
        c['threads'][t] = {'id': t, 'parent': 'main', 'anchorMsg': None, 'colorIdx': 3, 'created': 20, 'title': 'Branch ' + t}
        c['msgs']['u' + t] = {'id': 'u' + t, 'thread': t, 'role': 'user', 'content': 'question ' + t, 'ver': 0}; c['order'][t] = ['u' + t]
    c['ui']['open'] = ['main', 't2', 't3', 't4']; c['ui']['collapsed'] = []
    return c

# each pane: in the panes area, or cut off / out of sight past an edge
WHERE = """(()=>{const r=document.querySelector('#panes').getBoundingClientRect(),rows=__digress.conv.ui.layout==='rows';
  return Object.fromEntries([...document.querySelectorAll('#panes>.pane')].map(p=>{const q=p.getBoundingClientRect(),[a,b,lo,hi]=rows?[q.top,q.bottom,r.top,r.bottom]:[q.left,q.right,r.left,r.right];
    return [p.dataset.tid,b<=hi+1&&a>=lo-1?'in':'out']}))})()"""
COLLAPSED = "[...__digress.conv.ui.collapsed].sort()"

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())
        pg = await b.new_page(viewport={'width': 1280, 'height': 800})
        errs = []
        pg.on('pageerror', lambda e: errs.append('PAGEERR ' + str(e)))
        async def route(r):
            u = r.request.url
            for k, v in MAP.items():
                if u.endswith(k): return await r.fulfill(path=v, content_type='application/javascript', headers=CORS)
            if 'fonts.g' in u: return await r.fulfill(body='', content_type='text/css')
            await r.continue_()
        await pg.route('**/*', route)
        await pg.add_init_script("window.fakeLLM={use:async()=>async()=>({text:'ok'})}")
        await pg.add_init_script("if(!localStorage.getItem('fakesrv:convs/cOVER'))localStorage.setItem('fakesrv:convs/cOVER'," + json.dumps(json.dumps(conv())) + ")")
        await goto_app(pg); await booted(pg)
        await pg.locator('#clist .citem').first.click(); await pg.wait_for_function("__digress.conv.id==='cOVER'"); await settle(pg, 300)

        w = await pg.evaluate(WHERE)
        check('at 1280 px four panes don’t fit: two are past the right edge', w == {'main': 'in', 't2': 'in', 't3': 'out', 't4': 'out'}, w)
        await pg.screenshot(path=OUT + '/pane_overflow.png')

        # Fit to this screen: they still don't fit, and it says so
        await pg.evaluate("document.querySelector('[data-fitscreen]').click()"); await settle(pg, 200)
        toast = await pg.evaluate("document.querySelector('#toast').textContent")
        check('Fit to this screen says 2 of 4 panes still don’t fit, not “Fitted”', "2 of 4 panes still don't fit" in toast and await pg.evaluate("document.querySelector('#status').textContent") != 'Fitted to this screen', toast)
        check('…and offers Collapse others', await pg.locator('#toast .tact').text_content() == 'Collapse others')

        # Collapse others puts back what was collapsed before (t4 was), not every pane expanded
        t2 = pg.locator('.pane[data-tid=t2]')
        await t2.hover(); await t2.locator('[data-act=collapse]').first.click(); await settle(pg, 200)
        await pg.evaluate("document.querySelector('.pane[data-tid=t3] [data-act=collapse]').click()"); await settle(pg, 200)
        check('(two panes collapsed by hand)', await pg.evaluate(COLLAPSED) == ['t2', 't3'], await pg.evaluate(COLLAPSED))
        m = pg.locator('.pane[data-tid=main]')
        await m.hover(); await m.locator('[data-act=focus]').click(); await settle(pg, 200)
        check('Collapse others collapses the rest', await pg.evaluate(COLLAPSED) == ['t2', 't3', 't4'], await pg.evaluate(COLLAPSED))
        await m.hover(); await m.locator('[data-act=focus]').click(); await settle(pg, 200)
        check('turning it off puts back the two that were collapsed before', await pg.evaluate(COLLAPSED) == ['t2', 't3'], await pg.evaluate(COLLAPSED))
        await m.hover(); await m.locator('[data-act=focus]').click(); await settle(pg, 200)
        await pg.keyboard.press('Escape'); await settle(pg, 200)
        check('so does Esc', await pg.evaluate(COLLAPSED) == ['t2', 't3'], await pg.evaluate(COLLAPSED))
        await m.hover(); await m.locator('[data-act=focus]').click(); await settle(pg, 300)
        await quiet(pg); await pg.reload(); await booted(pg); await pg.wait_for_function("__digress.conv&&__digress.conv.id==='cOVER'"); await settle(pg, 300)
        check('(still collapsed after a reload)', await pg.evaluate(COLLAPSED) == ['t2', 't3', 't4'], await pg.evaluate(COLLAPSED))
        m = pg.locator('.pane[data-tid=main]')
        await m.hover(); await m.locator('[data-act=focus]').click(); await settle(pg, 200)
        check('and turning it off after a reload still puts back the layout from before', await pg.evaluate(COLLAPSED) == ['t2', 't3'], await pg.evaluate(COLLAPSED))
        # a pane expanded by hand meanwhile is the layout from then on: Collapse others off expands the rest
        await m.hover(); await m.locator('[data-act=focus]').click(); await settle(pg, 200)
        await pg.locator('.rail-stack').first.click(); await soon(pg, "document.querySelector('.rspop [data-rsexpand=t4]')")
        await pg.locator('.rspop [data-rsexpand=t4]').click(); await settle(pg, 200)
        check('a pane expanded by hand while the others are collapsed is the layout from then on (the saved one is dropped)',
              await pg.evaluate(COLLAPSED) == ['t2', 't3'] and await pg.evaluate("!('focusPrev' in __digress.conv.ui)"), [await pg.evaluate(COLLAPSED), await pg.evaluate("Object.keys(__digress.conv.ui)")])
        await pg.evaluate("__digress.conv.ui.collapsed=[];delete __digress.conv.ui.focusPrev"); await pg.evaluate("document.querySelector('[data-fitscreen]').click()"); await settle(pg, 200)

        # where everything fits, Fit says Fitted
        await pg.set_viewport_size({'width': 1900, 'height': 1000})
        await settle(pg, 400)
        w = await pg.evaluate(WHERE)
        check('at 1900 px they all fit', set(w.values()) == {'in'}, w)
        await pg.evaluate("document.querySelector('[data-fitscreen]').click()"); await settle(pg, 100)
        check('…and Fit to this screen says Fitted', await pg.evaluate("document.querySelector('#status').textContent") == 'Fitted to this screen')

        check('no page errors', not errs, '; '.join(errs[:5]))
        await b.close()
    if fails: print(f'\n{len(fails)} failed'); sys.exit(1)
    print('\nall passed')

asyncio.run(main())
