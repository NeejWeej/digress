"""On a phone, dragging the gap between two panes (Columns view) with a finger resizes them, including
narrower than the default phone width, instead of scrolling the page. Asserts and exits non-zero."""
import asyncio, sys
from playwright.async_api import async_playwright
from common import PAGE, OUT, launch_args, goto_app, booted, answered, saved, frames, calm, chromium_only
chromium_only('touch input through the Chrome DevTools Protocol')
from common import CORS
from test_pane_zoom import MAP, FAKE

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, detail)
    if not ok: fails.append(name)

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())
        ctx = await b.new_context(viewport={'width': 412, 'height': 860}, has_touch=True, is_mobile=True, device_scale_factor=2)
        pg = await ctx.new_page()
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        async def route(r):
            u = r.request.url
            for k, v in MAP.items():
                if u.endswith(k): return await r.fulfill(path=v, content_type='application/javascript', headers=CORS)
            if 'fonts.g' in u: return await r.fulfill(body='', content_type='text/css')
            await r.continue_()
        await pg.route('**/*', route); await pg.add_init_script(FAKE)
        await goto_app(pg); await booted(pg)
        ta = pg.locator('.pane[data-tid=main] textarea'); await ta.fill('What is attention?'); await answered(pg, ta.press('Enter'))
        await pg.evaluate('''() => { const body=document.querySelector('.pane[data-tid=main] .msg.assistant .body');
          const w=document.createTreeWalker(body,NodeFilter.SHOW_TEXT); const n=w.nextNode(); const r=document.createRange(); r.setStart(n,15); r.setEnd(n,19);
          const s=getSelection(); s.removeAllRanges(); s.addRange(r); document.dispatchEvent(new MouseEvent('mouseup',{bubbles:true})); }''')
        await pg.locator('#popIn').fill('Why soft?'); await answered(pg, pg.locator('#popIn').press('Enter')); await calm(pg)   # the strip scrolls the new pane into view
        main = pg.locator('.pane[data-tid=main]')
        fit = await pg.evaluate("[getComputedStyle(document.querySelector('.app')).height, innerHeight, document.scrollingElement.scrollHeight, getComputedStyle(document.body).overflow]")
        check('on a phone the app fits the visible screen and the page itself never scrolls (top bar stays put)', abs(float(fit[0][:-2]) - fit[1]) < 1 and fit[2] <= fit[1] and fit[3] == 'hidden', str(fit))
        w0 = await main.evaluate('e=>e.getBoundingClientRect().width')
        g = await pg.locator('.gut').first.bounding_box()
        check('the grip has a finger-sized touch area', await pg.evaluate("parseFloat(getComputedStyle(document.querySelector('.gut'),'::before').left)") <= -8)
        cdp = await ctx.new_cdp_session(pg)
        x, y = g['x'] + g['width'] / 2, g['y'] + g['height'] / 2
        async def touch(t, px):
            await cdp.send('Input.dispatchTouchEvent', {'type': t, 'touchPoints': [] if t in ('touchEnd', 'touchCancel') else [{'x': px, 'y': y}]})
        # Regression: touching the gutter (or its 10px overlap) without dragging, with tiny jitter,
        # or getting cancelled by an OS gesture must never leave the pane collapsed to ~0 width.
        await pg.evaluate("document.querySelector('#panes').scrollLeft = 0"); await frames(pg)
        g = await pg.locator('.gut').first.bounding_box()
        x, y = g['x'] + g['width'] / 2, g['y'] + g['height'] / 2
        edge_x = g['x'] - 5
        await touch('touchStart', edge_x); await frames(pg)
        w_down = await main.evaluate('e=>e.getBoundingClientRect().width')
        await touch('touchEnd', edge_x); await frames(pg)
        w_tap = await main.evaluate('e=>e.getBoundingClientRect().width')
        check('tapping the gutter overlap does not collapse the pane', abs(w_down - w0) < 2 and abs(w_tap - w0) < 2 and not await main.evaluate("e=>e.classList.contains('sized')"), f'{w0:.0f} -> down {w_down:.0f} -> up {w_tap:.0f}')
        await touch('touchStart', edge_x); await touch('touchMove', edge_x - 2); await touch('touchEnd', edge_x - 2); await frames(pg)
        w_jit = await main.evaluate('e=>e.getBoundingClientRect().width')
        check('a tiny 2px touch jitter on the gutter leaves the pane unsized', abs(w_jit - w0) < 2 and not await main.evaluate("e=>e.classList.contains('sized')"), f'{w0:.0f} -> {w_jit:.0f}')
        await touch('touchStart', edge_x); await touch('touchMove', edge_x - 40); await touch('touchCancel', edge_x - 40); await frames(pg)
        w_can = await main.evaluate('e=>e.getBoundingClientRect().width')
        check('a cancelled touch drag on the gutter reverts the pane cleanly', abs(w_can - w0) < 2 and not await main.evaluate("e=>e.classList.contains('sized')") and not await pg.evaluate("!!__digress.conv.ui.sizes.main"), f'{w0:.0f} -> {w_can:.0f}')

        await touch('touchStart', x)
        for i in range(1, 13): await touch('touchMove', x - 130 * i / 12); await pg.wait_for_timeout(20)
        await touch('touchEnd', x - 130); await frames(pg)
        w1 = await main.evaluate('e=>e.getBoundingClientRect().width')
        sl = await pg.evaluate("document.querySelector('#panes').scrollLeft")
        check('a finger drag on the grip narrows the pane (below the default phone width)', w1 < w0 - 100, f'{w0:.0f} -> {w1:.0f}')
        check('and does not scroll the panes sideways instead', sl == 0, str(sl))
        both = await pg.evaluate("[...document.querySelectorAll('.pane')].every(p=>{const r=p.getBoundingClientRect();return r.right<=innerWidth+150})")
        await pg.screenshot(path=OUT + '/touch_resize.png')
        await saved(pg, layout=True); await pg.reload(); await booted(pg)
        w2 = await pg.locator('.pane[data-tid=main]').evaluate('e=>e.getBoundingClientRect().width')
        check('the size is kept after a reload', abs(w2 - w1) < 3, f'{w2:.0f}')
        # Mobile width pill beside Zoom works on the last thread pane too (not blocked by min-width)
        branch = pg.locator('.pane:not([data-tid=main])').first
        bw0 = await branch.evaluate('e=>e.getBoundingClientRect().width')
        await branch.locator('[data-act=wnarrow]').click(); await frames(pg)
        bw1 = await branch.evaluate('e=>e.getBoundingClientRect().width')
        lbl = await branch.locator('.pwidth .pwl').text_content()
        check('width pill narrows the last thread pane (75%)', bw1 < bw0 - 40 and lbl == '75%', f'{bw0:.0f} -> {bw1:.0f} ({lbl})')
        await branch.locator('[data-act=wreset]').click(); await frames(pg)
        bw2 = await branch.evaluate('e=>e.getBoundingClientRect().width')
        check('tapping width pill center resets thread pane to 100%', bw2 >= bw0 - 3 and await branch.locator('.pwidth .pwl').text_content() == '100%', f'{bw2:.0f}')
        check('no page errors', not errs, '; '.join(errs[:3]))
        await b.close()
    sys.exit(1 if fails else 0)

asyncio.run(main())
