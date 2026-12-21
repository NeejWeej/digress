"""The view menu: the caret at the end of Columns · Rows · Canvas.
  - It holds Fit to this screen, Expand all panes, 3D Canvas, Lines between panes and Zen (the first and fourth moved here from
    Appearance, which now holds only how things look; Zen has no button of its own any more).
  - Expand all panes is greyed out with nothing collapsed, and in Canvas; otherwise it expands every collapsed pane,
    and the note it leaves has Undo, which puts back exactly those.
  - Esc, or a click elsewhere, closes it.
  - On a phone the caret is a finger's width (at least 44 × 40), wherever it is (the top bar, or the ⋯ menu).
Asserts and exits non-zero."""
import asyncio, json, sys
from playwright.async_api import async_playwright
from common import FIX, ROOT, CORS, OUT, launch_args, goto_app, booted, settle, soon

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
    c = json.load(open(FIX + '/conv.json')); c['id'] = 'cVIEW'
    for t in ('t3', 't4'):
        c['threads'][t] = {'id': t, 'parent': 'main', 'anchorMsg': None, 'colorIdx': 3, 'created': 20, 'title': 'Branch ' + t}
        c['msgs']['u' + t] = {'id': 'u' + t, 'thread': t, 'role': 'user', 'content': 'question ' + t, 'ver': 0}; c['order'][t] = ['u' + t]
    c['ui']['open'] = ['main', 't2', 't3', 't4']; c['ui']['collapsed'] = []
    return c

MENU = '.thview.open'
COLLAPSED = "[...__digress.conv.ui.collapsed].sort()"

async def open_page(b, w, h, touch=False):
    ctx = await b.new_context(viewport={'width': w, 'height': h}, has_touch=touch, is_mobile=touch)
    pg = await ctx.new_page(); errs = []
    pg.on('pageerror', lambda e: errs.append('PAGEERR ' + str(e)))
    async def route(r):
        u = r.request.url
        for k, v in MAP.items():
            if u.endswith(k): return await r.fulfill(path=v, content_type='application/javascript', headers=CORS)
        if 'fonts.g' in u: return await r.fulfill(body='', content_type='text/css')
        await r.continue_()
    await pg.route('**/*', route)
    await pg.add_init_script("window.fakeLLM={use:async()=>async()=>({text:'ok'})}")
    await pg.add_init_script("if(!localStorage.getItem('fakesrv:convs/cVIEW'))localStorage.setItem('fakesrv:convs/cVIEW'," + json.dumps(json.dumps(conv())) + ")")
    await goto_app(pg); await booted(pg)
    if not touch:   # (on a phone the sidebar is put away, and the caret doesn't need this conversation)
        await pg.locator('#clist .citem').first.click(); await pg.wait_for_function("__digress.conv.id==='cVIEW'")
    await settle(pg)
    return pg, errs

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())
        pg, errs = await open_page(b, 1600, 900)

        check('the caret is the last button of Columns · Canvas', await pg.evaluate("document.querySelector('#viewSeg').lastElementChild.id") == 'viewMore')
        check('Zen has its own top-bar button (#zenB)', await pg.locator('.top #zenB').is_visible())
        await pg.locator('#viewMore').click(); await soon(pg, f"document.querySelector('{MENU}')")
        rows = await pg.locator(f'{MENU} button').evaluate_all("bs=>bs.map(b=>b.querySelector('span').textContent)")
        check('the view menu: Fit to this screen, Expand all panes, Rows, 3D Canvas, Lines between panes, Floating widgets', rows == ['Fit to this screen', 'Expand all panes', 'Rows', '3D Canvas', 'Lines between panes', 'Floating widgets'], rows)
        check('…marked open on the caret', await pg.locator('#viewMore').get_attribute('aria-expanded') == 'true')
        check('Expand all panes is greyed out with nothing collapsed', await pg.locator(f'{MENU} [data-expandall]').is_disabled())
        await pg.screenshot(path=OUT + '/view_menu.png')
        await pg.keyboard.press('Escape'); await settle(pg)
        check('Esc closes it', await pg.locator(MENU).count() == 0 and await pg.locator('#viewMore').get_attribute('aria-expanded') == 'false')

        await pg.locator('#themeB').click(); await settle(pg)
        check('Appearance holds only how things look now (no Fit, no Lines)', await pg.locator('.thmenu.open [data-fitscreen], .thmenu.open [data-wires]').count() == 0
              and await pg.locator('.thmenu.open [data-theme]').count() > 3)
        await pg.mouse.click(800, 450); await settle(pg)

        # Rows from the view menu, and Expand all panes: every collapsed pane, with Undo
        await pg.evaluate("__digress.conv.ui.collapsed=['t2','t4']")
        await pg.locator('#viewMore').click(); await soon(pg, f"document.querySelector('{MENU}')")
        await pg.locator(f'{MENU} [data-v=rows]').click(); await settle(pg)
        check('Rows from the view menu switches layout and lights the caret', await pg.evaluate("__digress.conv.ui.layout==='rows'") and await pg.locator('#viewMore.on').count() == 1)
        await pg.locator('#viewMore').click(); await soon(pg, f"document.querySelector('{MENU}')")
        check('…and Rows shows checked in the view menu', await pg.locator(f'{MENU} [data-v=rows]').get_attribute('aria-checked') == 'true')
        await pg.locator('#viewSeg button[data-v=cols]').click(); await settle(pg)
        await pg.locator('#viewMore').click(); await soon(pg, f"document.querySelector('{MENU}')")
        check('with panes collapsed it’s available', not await pg.locator(f'{MENU} [data-expandall]').is_disabled())
        await pg.locator(f'{MENU} [data-expandall]').click(); await settle(pg)
        check('Expand all panes expands every collapsed pane, and closes the menu', await pg.evaluate(COLLAPSED) == [] and await pg.locator(MENU).count() == 0, await pg.evaluate(COLLAPSED))
        toast = await pg.evaluate("document.querySelector('#toast').textContent")
        check('…leaving a note with Undo', 'Expanded 2 panes' in toast and await pg.locator('#toast .tact').text_content() == 'Undo', toast)
        await pg.locator('#toast .tact').click(); await settle(pg)
        check('Undo puts back exactly the ones that were collapsed', await pg.evaluate(COLLAPSED) == ['t2', 't4'], await pg.evaluate(COLLAPSED))

        await pg.locator('button[data-v=canvas]').click(); await settle(pg)
        await pg.locator('#viewMore').click(); await soon(pg, f"document.querySelector('{MENU}')")
        check('in Canvas it’s greyed out (collapsing is a Columns and Rows thing)', await pg.locator(f'{MENU} [data-expandall]').is_disabled())
        await pg.mouse.click(800, 600); await settle(pg)
        check('a click elsewhere closes the menu', await pg.locator(MENU).count() == 0)
        await pg.locator('button[data-v=cols]').click(); await settle(pg)

        # Zen from its top-bar button, and its tab back out
        await pg.locator('#zenB').click(); await settle(pg)
        check('Zen button hides the top bar', await pg.evaluate("document.querySelector('#app').classList.contains('zen')"))
        await pg.locator('#zenX').click(); await settle(pg)
        check('…and aria-pressed resets once you’ve left it', await pg.locator('#zenB').get_attribute('aria-pressed') == 'false')
        check('no page errors', not errs, '; '.join(errs[:5]))

        # a phone: a caret you can hit with a finger
        for w in (390, 340):
            ph, errs2 = await open_page(b, w, 800, touch=True)
            if not await ph.locator('#viewMore').is_visible(): await ph.locator('#moreB').tap(); await settle(ph)
            box = await ph.locator('#viewMore').bounding_box()
            check(f'at {w} px the caret is a finger’s width (at least 44 × 40)', box and box['width'] >= 44 and box['height'] >= 40, box)
            await ph.locator('#viewMore').tap(); await soon(ph, f"document.querySelector('{MENU}')")
            hs = await ph.locator(f'{MENU} button').evaluate_all("bs=>bs.map(b=>b.getBoundingClientRect().height)")
            check(f'…a tap opens the menu, with rows a finger can hit, 44 px tall ({w} px)', len(hs) == 6 and min(hs) >= 44, hs)
            inside = await ph.evaluate("(()=>{const m=document.querySelector('.thview.open').getBoundingClientRect();return m.left>=0&&m.right<=innerWidth&&m.top>=0&&m.bottom<=innerHeight})()")
            check(f'…and the menu fits on the screen ({w} px)', inside)
            await ph.screenshot(path=OUT + f'/view_menu_phone_{w}.png')
            check(f'no page errors ({w} px)', not errs2, '; '.join(errs2[:5]))
        await b.close()
    if fails: print(f'\n{len(fails)} failed'); sys.exit(1)
    print('\nall passed')

asyncio.run(main())
