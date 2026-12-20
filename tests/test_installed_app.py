"""Digress as an installed app.
  - The iPad Home Screen app gives WebKit a fixed status bar colour without covering the Zen tab.
  - The server serves the manifest (standalone, its icons) and the icons, with the right types and sizes.
  - The status bar color (theme-color) is the top bar's, and follows the theme.
  - Installed, Android's back closes what's open on top (a menu, search, the sidebar on a phone), never a pane;
    with nothing open, the first back says how to leave and keeps the app, so only a second one right after leaves.
  - Zen never goes full screen, installed or not (Android turns pinch-zoom off in full screen).
  - In a browser tab, none of that: back behaves as before.
"Installed" and "touch screen" are what matchMedia says, so the test answers those queries itself.
Asserts and exits non-zero."""
import asyncio, json, os, struct, sys, tempfile
from playwright.async_api import async_playwright
from common import BROWSER, ROOT, OUT, launch_args, goto_app, booted, answered, frames, soon, quiet, saved
from common import CORS
from test_server import start, req

MAP = {
    'marked.min.js': ROOT + 'marked/marked.min.js',
    'purify.min.js': ROOT + 'dompurify/dist/purify.min.js',
    'highlight.min.js': ROOT + '@highlightjs/cdn-assets/highlight.min.js',
    'tex-svg-full.js': ROOT + 'mathjax/es5/tex-svg-full.js',
}
FAKE = r"""window.fakeLLM={use:async(n)=>n!=='sample'?null:async(input,opts)=>{const out='Attention weighs every token.';
  opts.onText&&opts.onText({text:out});return {text:out,truncated:false}}};"""
INSTALLED = r"""(() => { const mm = window.matchMedia.bind(window);
  window.matchMedia = q => /display-mode: (standalone|fullscreen|minimal-ui)|pointer: coarse/.test(q)
    ? mm('(min-width: 0px)') : mm(q); })();"""
UNFOLD = "document.querySelectorAll('.thmenu.open .thgrp[aria-expanded=false]').forEach(b=>b.click())"   # open every section of the theme menu
fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:300])
    if not ok: fails.append(name)

def png_size(b): return struct.unpack('>II', b[16:24])

def server_part():
    with tempfile.TemporaryDirectory() as data:
        proc, base = start({'DATA_DIR': data, 'CLAUDE_BIN': '/nonexistent/claude'})
        try:
            st, body = req(base, 'GET', '/manifest.webmanifest')
            m = json.loads(body) if st == 200 else {}
            check('server: the manifest is served', st == 200 and m.get('display') == 'standalone' and m.get('start_url') == './' and m.get('scope') == './', [st, body[:200]])
            for ic in m.get('icons', []):
                s2, png = req(base, 'GET', '/' + ic['src'])
                w, h = png_size(png) if s2 == 200 else (0, 0)
                check(f"server: {ic['src']} ({ic['purpose']}) is served at {ic['sizes']}", s2 == 200 and f'{w}x{h}' == ic['sizes'], [s2, w, h])
            check('…including a maskable one and a 512px one', any(i['purpose'] == 'maskable' for i in m.get('icons', [])) and any(i['sizes'] == '512x512' for i in m.get('icons', [])))
            import urllib.request
            with urllib.request.urlopen(base + '/manifest.webmanifest') as r:
                check('…as application/manifest+json', r.headers['content-type'] == 'application/manifest+json', r.headers['content-type'])
            st, body = req(base, 'GET', '/')
            check('the page links it, with a theme-color', b'rel="manifest" href="manifest.webmanifest"' in body and b'name="theme-color"' in body)
        finally:
            proc.terminate()

async def open_app(b, installed, w=1300, h=800, ipad=False, **options):
    pg = await b.new_page(viewport={'width': w, 'height': h}, **options); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    async def route(r):
        u = r.request.url
        for k, v in MAP.items():
            if u.endswith(k): return await r.fulfill(path=v, content_type='application/javascript', headers=CORS)
        if 'fonts.g' in u: return await r.fulfill(body='', content_type='text/css')
        await r.continue_()
    await pg.route('**/*', route); await pg.add_init_script(FAKE)
    if installed: await pg.add_init_script(INSTALLED)
    if ipad:
        await pg.add_init_script("""Object.defineProperty(navigator,'platform',{value:'MacIntel'});
            Object.defineProperty(navigator,'maxTouchPoints',{value:5});""")
    await goto_app(pg); await booted(pg); await frames(pg)
    return pg, errs

async def back(pg):
    await pg.evaluate("window.__wentBack = false; addEventListener('popstate', () => window.__wentBack = true, {once:true}); history.back()")
    await soon(pg, "window.__wentBack")

async def main():
    server_part()
    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())

        # the status bar color
        pg, errs = await open_app(b, False)
        tc = lambda: pg.evaluate("document.querySelector('meta[name=theme-color]').content")
        panel = lambda: pg.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--panel').trim()")
        check('theme-color is the top bar’s color', await tc() == await panel(), [await tc(), await panel()])
        await pg.locator('#themeB').click(); await pg.evaluate(UNFOLD); await pg.locator('.thmenu.open button[data-theme=nord]').click(); await frames(pg)
        check('…and follows the theme', await tc() == await panel() and await tc() != '#fffdf9', await tc())
        await pg.keyboard.press('Escape')
        # a browser tab: no extra history entry; Zen doesn't go full screen
        check('in a browser tab, back is left alone (no extra history entry)', not await pg.evaluate('history.state&&history.state.digressBack'))
        await pg.locator('#zenB').click() if await pg.locator('#zenB').is_visible() else await pg.keyboard.press('Control+.')
        await frames(pg)
        check('…and Zen doesn’t go full screen', await pg.evaluate("document.documentElement.closest('#x')===null && !document.fullscreenElement") and await pg.evaluate("document.querySelector('#app').classList.contains('zen')"))
        await pg.close()

        # Playwright has no native status bar. Check the edge WebKit samples and the actual hit target.
        pg, errs = await open_app(b, False, 834, 1174, ipad=True)
        check('an iPad browser tab has no status edge', not await pg.locator('.ipad-status-edge').count())
        await pg.close()
        pg, errs = await open_app(b, True, 834, 1174, ipad=True)
        edge = pg.locator('.ipad-status-edge')
        check('iPad Home Screen: fixed edge spans the top in the header colour', await edge.evaluate("""el => {
          const r=el.getBoundingClientRect(), s=getComputedStyle(el);
          return s.position==='fixed' && r.top===0 && r.left===0 && r.right===innerWidth && r.height>10
            && s.backgroundColor===getComputedStyle(document.querySelector('.top')).backgroundColor
            && s.backgroundClip==='text' && !el.textContent;
        }"""))
        await pg.keyboard.press('Control+.')
        await pg.set_viewport_size({'width': 1194, 'height': 814})
        await pg.wait_for_function("document.elementFromPoint(innerWidth/2,4)?.id==='zenX'")
        check('Zen after rotation: the edge still spans the screen', (await edge.bounding_box())['width'] == 1194)
        await pg.mouse.click(597, 4)
        check('the top of the Zen tab still leaves Zen', await pg.locator('.top').is_visible())
        check('iPad: no page errors', not errs, errs[:3])
        await pg.close()

        # installed, on a phone-sized screen
        pg, errs = await open_app(b, True, 400, 820, is_mobile=True, has_touch=True)
        check('other installed apps have no iPad status edge', not await pg.locator('.ipad-status-edge').count())
        check('viewport meta requests resizes-content for mobile keyboards', 'interactive-widget=resizes-content' in (await pg.locator('meta[name=viewport]').get_attribute('content') or ''))
        check('scrollRestoration is manual so reloads never restore a stuck root scroll', await pg.evaluate("history.scrollRestoration === 'manual'"))
        check('.pane and .top use overflow: clip and .ph does not flex-shrink', await pg.evaluate("""() => {
          const top = getComputedStyle(document.querySelector('.top'));
          const pane = getComputedStyle(document.querySelector('.pane[data-tid=main]'));
          const ph = getComputedStyle(document.querySelector('.pane[data-tid=main] > .ph'));
          return top.overflowX === 'clip' && top.overflowY === 'clip'
            && pane.overflowX === 'clip' && pane.overflowY === 'clip'
            && parseFloat(ph.flexShrink) === 0;
        }"""))
        check('touch composer uses at least 16px font to prevent Safari auto-zoom', await pg.locator('.pane[data-tid=main] textarea').evaluate('e => parseFloat(getComputedStyle(e).fontSize) >= 16'))
        check('unzoomed #app height tracks visualViewport height so the composer stays in view', await pg.evaluate("""() => {
          const vv = visualViewport, appH = document.getElementById('app').getBoundingClientRect().height;
          const comp = document.querySelector('.pane[data-tid=main] .composer').getBoundingClientRect();
          return document.documentElement.style.getPropertyValue('--vvh') === Math.floor(vv.height) + 'px'
            && Math.abs(appH - Math.floor(vv.height)) <= 1
            && comp.bottom <= vv.height + 1;
        }"""))
        check('unzoomed visualViewport scroll/resize resets a stuck document scroll offset', await pg.evaluate("""() => {
          const root = document.documentElement, body = document.body;
          const spacer = document.createElement('div');
          spacer.style.cssText = 'position:absolute;top:0;left:0;width:1px;height:2000px;pointer-events:none';
          body.appendChild(spacer);
          root.scrollTop = 64;
          const nudged = root.scrollTop > 0 || window.scrollY > 0;
          visualViewport.dispatchEvent(new Event('scroll'));
          const afterScroll = window.scrollY === 0 && root.scrollTop === 0 && body.scrollTop === 0;
          root.scrollTop = 64;
          window.dispatchEvent(new Event('resize'));
          const afterResize = window.scrollY === 0 && root.scrollTop === 0 && body.scrollTop === 0;
          spacer.remove();
          return nudged && afterScroll && afterResize;
        }"""))
        ta = pg.locator('.pane[data-tid=main] textarea'); await ta.fill('What is attention?'); await answered(pg, ta.press('Enter'))
        await frames(pg)
        check('installed: an extra history entry keeps back inside the app', await pg.evaluate('!!(history.state&&history.state.digressBack)'))
        panes = lambda: pg.evaluate("document.querySelectorAll('#panes > .pane').length")
        n0 = await panes()

        await pg.locator('#tSide').click(); await frames(pg)
        check('(set up: the sidebar is open over the panes)', await pg.evaluate("document.querySelector('#app').classList.contains('sideopen')"))
        await back(pg)
        check('back closes the sidebar', not await pg.evaluate("document.querySelector('#app').classList.contains('sideopen')"))
        check('…and stays in the app, ready for the next back', await pg.evaluate('!!(history.state&&history.state.digressBack)'))

        await pg.keyboard.press('Control+k'); await frames(pg)
        check('(set up: search is open)', await pg.evaluate("document.querySelector('#pal').classList.contains('show')"))
        await back(pg)
        check('back closes search', not await pg.evaluate("document.querySelector('#pal').classList.contains('show')"))

        await pg.evaluate("document.querySelector('#toast').classList.remove('show')")
        await back(pg)
        toast = await pg.locator('#toast').inner_text()
        check('with nothing open, back says how to leave', 'Swipe back again to leave' in toast, toast)
        check('…closes no pane', await panes() == n0, [n0, await panes()])
        check('…and leaves the extra entry off for a moment (so a second back leaves)', not await pg.evaluate('!!(history.state&&history.state.digressBack)'))
        check('…then puts it back', await soon(pg, "() => !!(history.state && history.state.digressBack)", timeout=5000))

        # Zen doesn't go full screen, even installed on a touch screen: full screen turns off pinch-zoom on Android
        await pg.keyboard.press('Control+.'); await soon(pg, "() => document.querySelector('#app').classList.contains('zen')")
        check('installed on a touch screen: Zen hides the top bar but doesn’t go full screen', await pg.evaluate("document.querySelector('#app').classList.contains('zen') && !document.fullscreenElement"))
        if BROWSER == 'chromium':  # CDP can zoom the page independently of the pane's own zoom.
            await saved(pg)
            cdp = await pg.context.new_cdp_session(pg)
            await cdp.send('Emulation.setPageScaleFactor', {'pageScaleFactor': 1.12})
            await quiet(pg)
            await pg.reload(); await booted(pg); await quiet(pg)
            scale, top, vvh = await pg.locator('#zenX').evaluate("""el => [
                visualViewport.scale, el.getBoundingClientRect().top - visualViewport.offsetTop,
                document.documentElement.style.getPropertyValue('--vvh')]""")
            check('a zoomed reload keeps the whole Zen tab on screen without squishing #app', abs(scale - 1.12) < 0.01 and top >= 0 and vvh == '', [scale, top, vvh])
            await pg.locator('#zenX').tap()
            check('the tab still leaves Zen', await pg.locator('.top').is_visible())
        check('no page errors', not errs, errs[:3])
        await b.close()
    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
