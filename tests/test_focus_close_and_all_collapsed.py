"""Closing a focused pane restores the layout from before, and all panes may be collapsed.
  - Collapse others, then close that pane (via header ✕ or ⌘⇧\\): the panes that were open before
    come back open while the ones that were already collapsed stay strips; Undo puts the focused
    pane and its saved layout back (so Esc / unfocus still restores the previous setup).
  - Closing the focused pane after a reload still restores the saved layout.
  - Deleting a focused branch restores the saved layout.
  - Manually collapsing the last expanded pane (with multiple panes or a single pane) collapses it
    to a strip instead of blocking, and closing the last expanded pane when others were manually
    collapsed leaves those strips collapsed rather than expanding all of them.
  - Closing the very last open pane is still blocked.
Asserts and exits non-zero."""
import asyncio, json, sys
from playwright.async_api import async_playwright
from common import FIX, ROOT, CORS, launch_args, goto_app, booted, settle, soon, quiet, saved

MAP = {
    'marked.min.js': ROOT + 'marked/marked.min.js',
    'purify.min.js': ROOT + 'dompurify/dist/purify.min.js',
    'highlight.min.js': ROOT + '@highlightjs/cdn-assets/highlight.min.js',
    'tex-svg-full.js': ROOT + 'mathjax/es5/tex-svg-full.js',
    'mermaid.min.js': ROOT + 'mermaid/mermaid.min.js',
    'minisearch@7.1.0/dist/umd/index.js': ROOT + 'minisearch/dist/umd/index.js',
}
fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:400])
    if not ok: fails.append(name)

def conv():
    c = json.load(open(FIX + '/conv.json')); c['id'] = 'cFOC'
    for t in ('t3', 't4'):
        c['threads'][t] = {'id': t, 'parent': 'main', 'anchorMsg': None, 'colorIdx': 3, 'created': 20, 'title': 'Branch ' + t}
        c['msgs']['u' + t] = {'id': 'u' + t, 'thread': t, 'role': 'user', 'content': 'question ' + t, 'ver': 0}
        c['order'][t] = ['u' + t]
    c['ui']['open'] = ['main', 't2', 't3', 't4']; c['ui']['collapsed'] = []
    return c

OPEN = "__digress.conv.ui.open"
COLLAPSED = "[...__digress.conv.ui.collapsed].sort()"
EXPANDED_DOM = "[...document.querySelectorAll('#panes > .pane:not(.rail)')].map(p=>p.dataset.tid)"
STACKS = "[...document.querySelectorAll('#panes > .rail-stack')].map(s=>s.dataset.stack)"
RAILS = "[...document.querySelectorAll('#panes > .pane.rail')].map(p=>p.dataset.tid)"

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
        await pg.add_init_script("if(!localStorage.getItem('fakesrv:convs/cFOC'))localStorage.setItem('fakesrv:convs/cFOC'," + json.dumps(json.dumps(conv())) + ")")
        await goto_app(pg); await booted(pg)
        await pg.locator('#clist .citem').first.click(); await pg.wait_for_function("__digress.conv.id==='cFOC'"); await settle(pg, 200)

        # Collapse t2 and t3 by hand so main and t4 are expanded
        await pg.evaluate("document.querySelector('.pane[data-tid=t2] [data-act=collapse]').click()")
        await pg.evaluate("document.querySelector('.pane[data-tid=t3] [data-act=collapse]').click()")
        await settle(pg, 150)
        check('setup: main and t4 expanded, t2+t3 stacked',
              await pg.evaluate(EXPANDED_DOM) == ['main', 't4'] and await pg.evaluate(STACKS) == ['t2,t3'],
              [await pg.evaluate(EXPANDED_DOM), await pg.evaluate(STACKS)])

        # 1. Focus t4, then close t4 via header ✕ -> restores main expanded, t2+t3 still collapsed
        t4 = pg.locator('.pane[data-tid=t4]')
        await t4.locator('[data-act=focus]').click(); await settle(pg, 150)
        check('Collapse others on t4 collapses main, t2, t3', await pg.evaluate(COLLAPSED) == ['main', 't2', 't3'], await pg.evaluate(COLLAPSED))
        await t4.locator('[data-act=close]').click(); await settle(pg, 150)
        check('closing focused t4 restores main expanded and keeps t2, t3 collapsed',
              await pg.evaluate(OPEN) == ['main', 't2', 't3']
              and await pg.evaluate(COLLAPSED) == ['t2', 't3']
              and await pg.evaluate(EXPANDED_DOM) == ['main']
              and await pg.evaluate("!('focusPrev' in __digress.conv.ui)"),
              [await pg.evaluate(OPEN), await pg.evaluate(COLLAPSED), await pg.evaluate(EXPANDED_DOM)])

        # Undo restores t4 focused AND preserves focusPrev so Esc still restores t2+t3 collapsed
        await pg.locator('#toast .tact', has_text='Undo').click(); await settle(pg, 150)
        check('Undo brings t4 back focused', await pg.evaluate(OPEN) == ['main', 't2', 't3', 't4'] and await pg.evaluate(COLLAPSED) == ['main', 't2', 't3'],
              [await pg.evaluate(OPEN), await pg.evaluate(COLLAPSED)])
        await pg.keyboard.press('Escape'); await settle(pg, 150)
        check('Esc after Undo still restores the saved layout (t2, t3 collapsed)',
              await pg.evaluate(COLLAPSED) == ['t2', 't3'] and await pg.evaluate(EXPANDED_DOM) == ['main', 't4'],
              [await pg.evaluate(COLLAPSED), await pg.evaluate(EXPANDED_DOM)])

        # 2. Same via keyboard shortcuts: focus (⌘⌥\) then close (⌘⇧\) and Undo
        await pg.locator('.pane[data-tid=t4] .pb').click(); await settle(pg, 100)
        await pg.keyboard.press('ControlOrMeta+Alt+Backslash'); await settle(pg, 150)
        check('keyboard focus collapses main, t2, t3', await pg.evaluate(COLLAPSED) == ['main', 't2', 't3'], await pg.evaluate(COLLAPSED))
        await pg.keyboard.press('ControlOrMeta+Shift+Backslash'); await settle(pg, 150)
        check('keyboard close on focused t4 restores main expanded and keeps t2, t3 collapsed',
              await pg.evaluate(OPEN) == ['main', 't2', 't3'] and await pg.evaluate(COLLAPSED) == ['t2', 't3'],
              [await pg.evaluate(OPEN), await pg.evaluate(COLLAPSED)])
        await pg.locator('#toast .tact', has_text='Undo').click(); await settle(pg, 150)
        await pg.keyboard.press('ControlOrMeta+Alt+Backslash'); await settle(pg, 150)
        check('Undo after keyboard close preserves focusPrev too',
              await pg.evaluate(COLLAPSED) == ['t2', 't3'] and await pg.evaluate(EXPANDED_DOM) == ['main', 't4'],
              [await pg.evaluate(COLLAPSED), await pg.evaluate(EXPANDED_DOM)])

        # 3. Closing focused pane after a reload still restores the saved layout
        await pg.locator('.pane[data-tid=t4] [data-act=focus]').click(); await settle(pg, 200)
        await saved(pg, layout=True); await quiet(pg); await pg.reload(); await booted(pg)
        await pg.wait_for_function("__digress.conv&&__digress.conv.id==='cFOC'"); await settle(pg, 200)
        await pg.locator('.pane[data-tid=t4] [data-act=close]').click(); await settle(pg, 150)
        check('closing focused t4 after reload restores main expanded and t2, t3 collapsed',
              await pg.evaluate(OPEN) == ['main', 't2', 't3'] and await pg.evaluate(COLLAPSED) == ['t2', 't3'],
              [await pg.evaluate(OPEN), await pg.evaluate(COLLAPSED)])

        # 4. Deleting a focused branch restores the saved layout
        # Expand t3 so main and t3 are expanded, t2 stays collapsed
        await pg.locator('.rail-stack').first.click(); await soon(pg, "document.querySelector('.rspop [data-rsexpand=t3]')")
        await pg.locator('.rspop [data-rsexpand=t3]').click(); await settle(pg, 150)
        await pg.locator('.pane[data-tid=t3] [data-act=focus]').click(); await settle(pg, 150)
        check('focused t3 collapses main and t2', await pg.evaluate(COLLAPSED) == ['main', 't2'], await pg.evaluate(COLLAPSED))
        await pg.locator('.pane[data-tid=t3] [data-act=pmenu]').click(); await soon(pg, "document.querySelector('.pane[data-tid=t3] [data-delb=t3]')")
        await pg.locator('.pane[data-tid=t3] [data-delb=t3]').click(); await soon(pg, "document.querySelector('#modal.show #mOk')")
        await pg.locator('#mOk').click(); await settle(pg, 200)
        check('deleting focused t3 restores main expanded and keeps t2 collapsed',
              await pg.evaluate(OPEN) == ['main', 't2']
              and await pg.evaluate(COLLAPSED) == ['t2']
              and await pg.evaluate(EXPANDED_DOM) == ['main']
              and await pg.evaluate("!('focusPrev' in __digress.conv.ui)"),
              [await pg.evaluate(OPEN), await pg.evaluate(COLLAPSED), await pg.evaluate(EXPANDED_DOM)])

        # 5. All panes may be collapsed manually (multi-pane) -> single rail-stack, no blocking toast
        await pg.locator('.pane[data-tid=main] [data-act=collapse]').click(); await settle(pg, 150)
        check('manually collapsing the last expanded pane leaves both in a stack strip',
              await pg.evaluate(COLLAPSED) == ['main', 't2']
              and await pg.evaluate(EXPANDED_DOM) == []
              and await pg.evaluate(STACKS) == ['main,t2']
              and 'At least one pane stays open' not in await pg.locator('#toast').inner_text(),
              [await pg.evaluate(COLLAPSED), await pg.evaluate(EXPANDED_DOM), await pg.evaluate(STACKS)])

        # Expanding one from the stack works cleanly
        await pg.locator('.rail-stack').first.click(); await soon(pg, "document.querySelector('.rspop [data-rsexpand=main]')")
        await pg.locator('.rspop [data-rsexpand=main]').click(); await settle(pg, 150)
        check('expanding main from an all-collapsed stack works',
              await pg.evaluate(EXPANDED_DOM) == ['main'] and await pg.evaluate(RAILS) == ['t2'],
              [await pg.evaluate(EXPANDED_DOM), await pg.evaluate(RAILS)])

        # 6. Closing the last expanded pane when others were manually collapsed (no focusPrev) leaves strips collapsed
        # Reopen t4 from sidebar, manually collapse main so only t4 is expanded, then close t4
        await pg.locator('#tree .mnode[data-map=t4]').click(); await settle(pg, 150)
        await pg.locator('.pane[data-tid=main] [data-act=collapse]').click(); await settle(pg, 150)
        check('setup: only t4 expanded, main and t2 manually collapsed',
              await pg.evaluate(EXPANDED_DOM) == ['t4'] and await pg.evaluate(COLLAPSED) == ['main', 't2'],
              [await pg.evaluate(EXPANDED_DOM), await pg.evaluate(COLLAPSED)])
        await pg.locator('.pane[data-tid=t4] [data-act=close]').click(); await settle(pg, 150)
        check('closing t4 leaves manually collapsed main and t2 collapsed instead of expanding all',
              await pg.evaluate(OPEN) == ['main', 't2']
              and await pg.evaluate(COLLAPSED) == ['main', 't2']
              and await pg.evaluate(EXPANDED_DOM) == []
              and await pg.evaluate(STACKS) == ['main,t2'],
              [await pg.evaluate(OPEN), await pg.evaluate(COLLAPSED), await pg.evaluate(STACKS)])

        # 7. Single open pane: can be collapsed and re-expanded via ⌘\, but closing it is still blocked
        await pg.locator('.rail-stack').first.click(); await soon(pg, "document.querySelector('.rspop [data-rsexpand=main]')")
        await pg.locator('.rspop [data-rsclose=t2]').click(); await settle(pg, 150)
        await pg.locator('.pane[data-tid=main]').click(); await settle(pg, 150)
        check('single pane main is open and expanded',
              await pg.evaluate(OPEN) == ['main'] and await pg.evaluate(EXPANDED_DOM) == ['main'],
              [await pg.evaluate(OPEN), await pg.evaluate(EXPANDED_DOM)])
        await pg.locator('.pane[data-tid=main] textarea').click(); await settle(pg, 100)
        await pg.keyboard.press('ControlOrMeta+Backslash'); await settle(pg, 150)
        check('⌘\\ collapses the sole open pane to a strip',
              await pg.evaluate(COLLAPSED) == ['main'] and await pg.evaluate(RAILS) == ['main'],
              [await pg.evaluate(COLLAPSED), await pg.evaluate(RAILS)])
        await pg.keyboard.press('ControlOrMeta+Backslash'); await settle(pg, 150)
        check('⌘\\ again expands it back',
              await pg.evaluate(COLLAPSED) == [] and await pg.evaluate(EXPANDED_DOM) == ['main'],
              [await pg.evaluate(COLLAPSED), await pg.evaluate(EXPANDED_DOM)])
        await pg.locator('.pane[data-tid=main] [data-act=close]').click(); await settle(pg, 150)
        check('closing the very last open pane is still blocked',
              await pg.evaluate(OPEN) == ['main'] and 'At least one pane stays open' in await pg.locator('#toast').inner_text(),
              [await pg.evaluate(OPEN), await pg.locator('#toast').inner_text()])

        check('no page errors', not errs, errs)
        await b.close()
    sys.exit(1 if fails else 0)

asyncio.run(main())
