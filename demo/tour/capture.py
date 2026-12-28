"""Exercise the actual demo in a fresh, offline context. Run with --write to rebuild the tour stills.

Only a successful run writes to frames/. Recording additionally requires Pillow.
The browser tests use the same actions and checks without writing any files.
"""
import asyncio
import io
import json
import mimetypes
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from urllib.parse import unquote, urlsplit

from playwright.async_api import async_playwright

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(ROOT / 'tests'))
from common import PDF_DRAWN_JS, answered, booted, launch_args, quiet, saved, settle, widgets_idle

# The export dialog varies by origin. Match the public demo, with all requests
# intercepted by local_only before the first page opens (including popups).
ORIGIN = 'https://digress.neejweej.workers.dev/'


async def local_only(context, site):
    """Fulfill asset requests from the isolated build. No running server, credentials or CDN."""
    unexpected = []

    async def route(r):
        u = urlsplit(r.request.url)
        if u.scheme in ('data', 'blob'):
            return await r.continue_()
        name = unquote(u.path).lstrip('/') or 'index.html'
        target = (site / name).resolve()
        if (not r.request.url.startswith(ORIGIN) or r.request.method != 'GET'
                or not target.is_relative_to(site) or not target.is_file()):
            unexpected.append(name)
            await r.abort()
            return
        mime = mimetypes.guess_type(name)[0] or 'application/octet-stream'
        await r.fulfill(path=target, content_type=mime)

    await context.route('**/*', route)
    return unexpected


def encode(png):
    # Only pixels leave the browser. A single lossless WebP chunk has no metadata,
    # color profiles, audio, timestamps, source filenames or encoder tags.
    from PIL import Image
    out = io.BytesIO()
    with Image.open(io.BytesIO(png)) as im:
        im.convert('RGB').save(out, format='WEBP', lossless=True)
    data = out.getvalue()
    check_frame(data)
    return data


def check_frame(data):
    def length(start):
        return int.from_bytes(data[start:start + 4], 'little')
    if (data[:4] != b'RIFF' or length(4) + 8 != len(data) or data[8:16] != b'WEBPVP8L'
            or length(16) + length(16) % 2 + 20 != len(data)):
        raise ValueError('Unexpected tour image format or metadata')


async def highlight(pg, phrase):
    await pg.evaluate("""phrase => {
      const w = document.createTreeWalker(document.querySelector('.pane[data-tid=main] .msg.assistant .body'), NodeFilter.SHOW_TEXT);
      while (w.nextNode()) {
        const n = w.currentNode, i = n.data.indexOf(phrase);
        if (i < 0) continue;
        n.parentElement.scrollIntoView({block:'center'});
        const r = new Range();
        r.setStart(n,i); r.setEnd(n,i+phrase.length);
        getSelection().removeAllRanges(); getSelection().addRange(r);
        document.dispatchEvent(new MouseEvent('mouseup', {bubbles:true}));
        return;
      }
      throw Error('Missing tour highlight');
    }""", phrase)
    await pg.locator('#popIn').wait_for()


async def walk(browser, site, mode, output=None):
    context = await browser.new_context(viewport={'width': 1120, 'height': 680},
                                        device_scale_factor=1.5, locale='en-US', timezone_id='UTC',
                                        color_scheme=mode, service_workers='block')
    unexpected = await local_only(context, site)
    pg = await context.new_page()
    errors = []
    pg.on('pageerror', lambda exc: errors.append(str(exc)))
    pg.set_default_timeout(12000)
    loc = pg.locator
    main = loc('.pane[data-tid=main]')
    wiki = loc('.pane[data-tid=wiki]')
    seen = set()

    async def shot(name, focus=None, *, pdf=False, openings=()):
        await pg.mouse.move(1, 1)
        await pg.wait_for_function("!document.querySelector('#toast.show')")
        await pg.evaluate('document.fonts.ready')
        if openings:
            # Closing the sidebar changes pane widths. Let Digress restore its reading
            # spots first, then scroll only the chat bodies, leaving the PDF in place.
            await settle(pg)
            await pg.wait_for_function("() => [...document.querySelectorAll('#panes .pane')].every(p => !p.__restoring)")
            for pane in openings:
                await pane.locator('.pb').evaluate('el => el.scrollTop = 0')
        if focus:
            await focus.scroll_into_view_if_needed()
        await settle(pg)
        for pane in openings:
            assert await pane.locator('.msg.user').first.evaluate("""el => {
              const area = el.closest('.pb').getBoundingClientRect(), r = el.getBoundingClientRect();
              return r.top >= area.top - 1 && r.bottom <= area.bottom + 1;
            }"""), name
        assert name not in seen and not unexpected and not errors, (name, unexpected, errors)
        seen.add(name)
        # Only viewport-relative geometry leaves the recorder. Keep all reference
        # points tied to the UI elements used in the lesson, even in tests.
        geometry = {}
        if focus:
            box = await focus.bounding_box()
            assert box and await focus.is_visible(), name
            assert await focus.evaluate("""el => {
              const r = el.getBoundingClientRect();
              return el.contains(el.ownerDocument.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
            }"""), name
            rect = [round(100 * box[k] / pg.viewport_size[dim], 2)
                    for k, dim in [('x', 'width'), ('y', 'height'), ('width', 'width'), ('height', 'height')]]
            x, y, w, h = rect
            assert x >= 0 and y >= 0 and x + w <= 100 and y + h <= 100, (name, rect)
            geometry['cue'] = rect
        if pdf:
            # Crop the printed pages at the document scroller's edges. The tour
            # can then apply Digress's PDF looks without tinting the whole screenshot.
            pages = await loc('.docpane .pb').evaluate("""pane => {
              const area = pane.getBoundingClientRect();
              const visible = [];
              for (const page of pane.querySelectorAll('.dpage')) {
                const box = page.getBoundingClientRect();
                const x = Math.max(area.left, box.left, 0), y = Math.max(area.top, box.top, 0);
                const w = Math.min(area.right, box.right, innerWidth) - x;
                const h = Math.min(area.bottom, box.bottom, innerHeight) - y;
                if (w > 0 && h > 0)
                  visible.push([x / innerWidth, y / innerHeight, w / innerWidth, h / innerHeight]);
              }
              return visible;
            }""")
            assert pages, name
            geometry['pages'] = [[round(n * 100, 3) for n in page] for page in pages]
        if output is not None:
            asset = name + ('-dark' if mode == 'dark' else '') + '.webp'
            output[asset] = (encode(await pg.screenshot(animations='disabled', caret='hide')), geometry)
        print(mode, name, flush=True)

    try:
        await pg.goto(ORIGIN)
        await booted(pg)
        await pg.wait_for_function(PDF_DRAWN_JS)
        await loc('#demoNote .full [data-demo=dismiss]').click()
        assert await loc('html').get_attribute('data-mode') == mode
        await loc('.pane:not([data-tid=main]):not([data-tid=doc]) .ph [data-act=close]').click()
        await loc('#tSide').click()
        await shot('paper', pdf=True, openings=(main,))
        await loc('#tSide').click()
        await loc('#tree .mnode', has_text='How do I read this tree?').first.click()
        figure = loc('.pane', has_text='Read it from the top down')
        await figure.wait_for()
        await loc('#tSide').click()
        await shot('figure', pdf=True, openings=(main, figure))
        await figure.locator('.ph [data-act=close]').click()
        widget = main.locator('.wg-box').first
        await widget.scroll_into_view_if_needed()
        await widgets_idle(pg)
        await widget.locator('[data-wga=next]').click()
        await widget.locator('[data-wga=next]').click()
        await widget.locator('.w-note', has_text='Everyone is tested').wait_for()
        await widgets_idle(pg)
        await widget.locator('[data-wga=play]').evaluate("el => el.scrollIntoView({block:'end'})")
        await shot('dots', widget.locator('[data-wga=play]'), pdf=True)
        await widget.locator('[data-wga=play]').click()
        await widget.locator('.w-note', has_text='Keep only the positives').wait_for()
        await loc('#tSide').click()

        await loc('#flist .fgrp[data-folder="Demo conversations"] .t', has_text='Why is the sky blue?').click()
        anchor = main.locator('.anchor', has_text='a longer path')
        await anchor.wait_for()
        await loc('#tSide').click()
        await loc('#wikiB').click()
        await wiki.locator('.wk-md', has_text='sky watcher').wait_for()
        await shot('guide', wiki.locator('a.wref', has_text='Why sunsets turn red'), openings=(main,))
        await wiki.locator('.wk-tab', has_text='Sky study').click()
        slider = pg.frame_locator('.wiki-frame').locator('#hour')
        await slider.press('Home')
        await shot('lab', slider)
        await wiki.locator('.wk-tab', has_text='Field guide').click()
        await main.locator('.pb').evaluate('el => el.scrollTop = el.scrollHeight')
        await wiki.locator('a.wref', has_text='Why sunsets turn red').click()
        sunset = loc('.pane:has(.wg-box)').filter(has_text='Then why are sunsets red?').first
        lab = sunset.locator('.wg-box')
        await lab.locator('input[type=range]').wait_for()
        await widgets_idle(pg)
        await shot('backlink')
        await sunset.locator('.ph [data-act=close]').click()
        await wiki.locator('.ph [data-act=close]').click()
        # Reopen from the main answer so the connecting line stays between the panes.
        await anchor.click()
        await lab.locator('input[data-input=low]').press('End')
        await widgets_idle(pg)
        await lab.locator('.w-note', has_text='Low sun').wait_for()
        await loc('#convMore').click()
        export = loc('#convMenu [data-act=export]')
        await shot('export', export)
        await export.click()
        await loc('[name=xfmt][value=digress]').check()
        assert await loc('#xWiki').is_checked()
        await shot('file', loc('#mOk', has_text='Export'))
        await loc('[name=xfmt][value=link]').check()
        assert await loc('#xLWiki').is_checked()
        await shot('link', loc('#mOk:enabled', has_text='Copy link'))
        await pg.keyboard.press('Escape')
        # The next chapter starts at noon, even when the widget kept its last value.
        await lab.locator('input[data-input=low]').press('Home')
        await widgets_idle(pg)
        await lab.locator('.w-note', has_text='Short path').wait_for()
        await sunset.locator('.ph [data-act=close]').click()
        await highlight(pg, 'air molecules')
        await shot('select', loc('#popIn'))
        await loc('#popIn').fill('What about the Moon?')
        await shot('ask', loc('#popGo'))
        await answered(pg, loc('#popGo').click())
        await loc('.body', has_text='black on the Moon').first.wait_for()
        await shot('beside')
        await loc('.pane', has_text='black on the Moon').locator('.ph [data-act=close]').click()
        await main.locator('.sec-side [data-secp-i="2"]').click()
        await anchor.wait_for()
        await shot('outline', main.locator('.sec-side [data-secp-i="2"]'))
        await anchor.click()
        heading = main.locator('.sec-h[data-seci="2"]')
        await heading.click()
        await main.locator('.sec-closed[data-seci="2"]').wait_for()
        assert not await anchor.is_visible()
        source = sunset.locator('.ph button[data-back]', has_text='a longer path')
        await source.scroll_into_view_if_needed()
        await shot('fold', heading)
        await source.click()
        await anchor.wait_for()
        await shot('source', source)
        await lab.locator('input[type=range]').press('End')
        await widgets_idle(pg)
        await lab.locator('.w-note', has_text='Low sun').wait_for()
        await shot('sunset', lab.locator('input[type=range]'))
        await lab.locator('[data-wga=ask]').click()
        await pg.wait_for_function("document.querySelector('#popQ .pimg')?.naturalWidth > 0")
        await loc('#popIn').fill('Where did the blue go?')
        await shot('snapshot', loc('#popIn'))
        await answered(pg, loc('#popGo').click())
        await loc('.body', has_text='The blue light changed direction').first.wait_for()
        await lab.locator('input[type=range]').press('Home')
        await widgets_idle(pg)
        await lab.locator('.w-note', has_text='Short path').wait_for()
        await shot('noon')
        await loc('.pane', has_text='The blue light changed direction').locator('.ph [data-act=close]').click()
        await loc('#brBtn').click()
        await loc('#brPal.show').wait_for()
        await loc('#brPalList .mnode', has_text='Why not violet?').first.click()
        await loc('#brPal.show', has_text='Violet scatters').wait_for()
        await shot('tree', loc('#brPalList .mnode', has_text='Why not violet?').first)
        await pg.keyboard.press('Escape')
        await loc('[data-v=canvas]').click()
        await loc('#stage.canvas').wait_for()
        await loc('#zFit').click()
        await shot('canvas')
        await loc('#viewMore').click()
        await loc('[data-canvas3d]').click()
        await loc('.space-map[open] .space-card').first.wait_for()
        await shot('space')
        await pg.keyboard.press('Escape')
        await loc('[data-v=cols]').click()
        await sunset.locator('.ph [data-act=close]').click()
        await heading.hover()
        await heading.locator('[data-secmk]').click()
        await heading.locator('[data-secmk].on').wait_for()
        await saved(pg)
        await shot('mark', heading.locator('[data-secmk].on'))
        await loc('#tSide').click()
        await loc('#libraryBtn').click()
        await loc('#libraryPage .lib-rail [data-lscope=saved]').click()
        await loc('.lib-card.is-mark', has_text='The long way through').wait_for()
        await loc('#libPeek.show', has_text='The long way through').wait_for()
        await shot('shelf', loc('#libraryPage .lib-rail [data-lscope=saved]'))
        await pg.keyboard.press('Escape')
        await loc('#newConv').click()
        # The previous pane also has a composer while the app flushes the last save.
        await pg.wait_for_function('__digress.conv.order.main.length === 0')
        await main.locator('.composer textarea').click()
        await pg.keyboard.type('@')
        await loc('#refPop.open .refp-row.on', has_text='The long way through').wait_for()
        await shot('mention', loc('#refPop.open .refp-row.on', has_text='The long way through'))
        await pg.keyboard.press('Enter')
        await main.locator('.crefs .cref', has_text='The long way through').wait_for()
        await quiet(pg)
        assert not errors and not unexpected, (errors, unexpected)
        return seen
    finally:
        await context.close()


async def main():
    output = {} if '--write' in sys.argv else None
    with tempfile.TemporaryDirectory() as tmp:
        site = Path(tmp) / 'site'
        subprocess.run(['node', ROOT / 'demo/build.mjs', site, '--record-tour'], check=True,
                       env={'PATH': os.environ['PATH']})
        async with async_playwright() as p:
            browser = await p.chromium.launch(env={'LANG': 'en_US.UTF-8'}, **launch_args())
            for mode in ('light', 'dark'):
                await walk(browser, site, mode, output)
            await browser.close()
        if output:
            dest = HERE / 'frames'
            dest.mkdir(exist_ok=True)
            for filename, (data, _) in output.items():
                (dest / filename).write_bytes(data)
            focus = {name: geometry for name, (_, geometry) in output.items() if geometry}
            (dest / 'focus.json').write_text(json.dumps(focus, sort_keys=True, indent=2) + '\n')


if __name__ == '__main__':
    asyncio.run(main())
