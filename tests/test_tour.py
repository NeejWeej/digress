"""The standalone tour opens a built-in example. Only explicit copies and imports add chats."""
import asyncio
import gzip
import json
from pathlib import Path
import re
import sys
import tempfile

from playwright.async_api import async_playwright
from common import PDF_DRAWN_JS, answered, booted, build_site, launch_args, new_conv, quiet, saved, widgets_idle

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'demo/tour'))
from capture import ORIGIN, check_frame, highlight, local_only


def inspect(site):
    assets = site / 'demo/tour'
    page = (site / 'tour.html').read_text()
    assert 'href="./#share=' not in page
    data = (assets / 'sky.digress').read_bytes()
    assert data[3:8] == bytes(5)  # no gzip flags (filename/comments) or timestamp
    assert data[9] == 255  # no build OS
    sample = json.loads(gzip.decompress(data))
    assert sample.keys() == {'digress', 'conversations'} and sample['digress'] == 1
    c, = sample['conversations']
    seed = json.loads((site / 'demo/seed.json').read_text())
    assert seed['store']['convs/' + c['id']] == dict(c, folder='Demo conversations', rev=1)
    assert c['id'] in seed['revisions']
    assert c.keys() == {'id', 'title', 'titleKept', 'threads', 'msgs', 'order', 'nextColor', 'wiki'}
    assert c['wiki'].keys() == {'pages', 'order'}
    assert all(p.keys() == {'id', 'title', 'kind', 'content'} for p in c['wiki']['pages'].values())
    assert all(m.keys() <= {'id', 'thread', 'role', 'content', 'fromThread', 'upTo'} for m in c['msgs'].values())
    assert all(t.keys() <= {'id', 'parent', 'title', 'colorIdx', 'anchorMsg', 'anchorText', 'anchorRange'}
               for t in c['threads'].values())
    assert len([m for m in c['msgs'].values() if m['role'] == 'note']) == 1
    for src in [page, json.dumps(sample), *(p.read_text() for p in assets.glob('*.js'))]:
        assert not re.search(r'file://|/(?:home|Users|tmp)/|localhost|127\.0\.0\.1|\.ts\.net\b|BEGIN [^<]*PRIVATE KEY', src)
    for f in assets.glob('*.webp'):
        check_frame(f.read_bytes())
    assert {p.name for p in assets.iterdir()} == {'sky.digress', 'tour.css', 'tour.js', 'appearance.js', 'answers.js'} | {
        key + mode + '.webp' for key in re.findall('data-image="([a-z]+)"', page) for mode in ['', '-dark']}
    print('ok   download matches the built-in conversation, authored fields only, no image metadata or extra assets')


async def tour(browser, site):
    ctx = await browser.new_context(viewport={'width': 820, 'height': 1080}, has_touch=True,
                                    color_scheme='light', service_workers='block')
    unexpected = await local_only(ctx, site)
    pg = await ctx.new_page()
    errors = []
    pg.on('pageerror', lambda err: errors.append(str(err)))
    # Fail even on silent attempts to read the app's data, including settings or device IDs.
    await pg.add_init_script("""if(location.pathname === '/tour.html') {
      window.attempts = [];
      for(const name of ['localStorage', 'sessionStorage', 'indexedDB', 'BroadcastChannel']) {
        Object.defineProperty(window, name, { get() { attempts.push(name); throw Error(name); } });
      }
      document.addEventListener('securitypolicyviolation', e => attempts.push(e.violatedDirective));
    }""")
    await pg.goto(ORIGIN + 'tour.html')
    loc = pg.locator
    sky = pg.frame_locator('#sky')
    hour = sky.locator('#hour')
    await hour.wait_for()
    assert await loc('#sky').get_attribute('sandbox') == 'allow-scripts'
    assert await hour.evaluate("() => window.origin === 'null'")
    lake = await sky.locator('#lake').bounding_box()
    await pg.mouse.move(lake['x'] + lake['width'] * (314 + 201 * .9) / 760, lake['y'] + lake['height'] / 2)
    await pg.mouse.down()
    assert abs(int(await hour.input_value()) - 90) < 2
    await pg.mouse.move(lake['x'] + lake['width'] / 4, lake['y'] + lake['height'] / 2)
    await pg.mouse.up()
    assert await hour.input_value() == '0'
    await hour.press('End')
    assert await hour.input_value() == '100'
    await hour.press('Home')
    assert await hour.input_value() == '0'
    menu = loc('.thmenu.thapp')
    await loc('#themeB').tap()
    assert await loc('.thgrp[data-g=light]').get_attribute('aria-expanded') == 'true'
    await loc('button[data-theme=greenhouse]').tap()
    if not await pg.evaluate("matchMedia('(any-hover: hover)').matches"):
        # Some touch browsers restore an older mouse position after the tap.
        await loc('button[data-theme=map-room]').dispatch_event('mouseover')
    assert await loc('html').get_attribute('data-theme') == 'greenhouse'
    assert await loc('button[data-theme=greenhouse]').get_attribute('aria-checked') == 'true'
    await loc('.thgrp[data-g=dark]').tap()
    await loc('button[data-theme=nord]').tap()
    await loc('.thgrp[data-g=font]').tap()
    await loc('button[data-font=literata]').tap()
    await loc('.thgrp[data-g=pdf]').tap()
    await loc('button[data-pdf=sepia]').tap()
    await sky.locator('html[data-mode=dark]').wait_for()
    assert await hour.input_value() == '0'
    assert await loc('html').get_attribute('data-font') == 'literata'
    assert await menu.evaluate("""el => [['theme', THEMES], ['font', FONTS], ['pdf', PDF_LOOKS]].every(
        ([type, list]) => list.every(([id]) => el.querySelector('button[data-'+type+'="'+id+'"]'))
          && el.querySelectorAll('button[data-'+type+'][aria-checked=true]').length === 1)""")
    await pg.keyboard.press('Escape')
    assert await menu.is_hidden()
    assert await loc('html').get_attribute('data-theme') == 'nord'
    await loc('#reading .enlarge').scroll_into_view_if_needed()
    page = loc('#reading .dpage canvas').first
    await page.wait_for()
    assert await page.evaluate("el => getComputedStyle(el).filter.includes('sepia') && el.width>100")
    await loc('#reading .enlarge').tap()
    await loc('#viewer .dpage canvas').first.wait_for()
    await loc('#dismiss').tap()
    await loc('#start .wordmark').tap()
    print('ok   the real Wiki responds to input and follows the tour palette without resetting')
    await loc('a.primary-tour').first.tap()
    await loc('#chapter-toggle').tap()
    await loc('#chapter-list a[href="#diagram"]').tap()
    await pg.wait_for_url('**/tour.html#diagram')
    assert await loc('#chapter-list').is_hidden()
    await loc('#diagram .after').tap()
    await loc('#diagram .enlarge').tap()
    await loc('#viewer[open]').wait_for()
    assert not await loc('#viewer .dpage').count()
    await loc('#magnify').tap()
    assert await loc('#viewer .pan').evaluate('el => el.scrollWidth > el.clientWidth')
    assert await loc('#viewer .cue').is_visible()
    await loc('#viewer .after').tap()
    assert await loc('#viewer .cue').is_hidden()
    assert (await loc('#viewer img').get_attribute('src')).endswith('noon-dark.webp')
    await loc('#dismiss').tap()
    assert (await loc('#diagram .count').inner_text()).strip() == '3 / 3'
    await loc('#diagram .play-lesson').tap()
    await loc('#diagram button[aria-label="Pause steps"]').tap()
    assert (await loc('#diagram .count').inner_text()).strip() == '1 / 3'
    await loc('#diagram .after').tap()
    await loc('#diagram .play-lesson').tap()
    await loc('#diagram [data-image=noon][aria-pressed=true]').wait_for()
    assert await loc('#diagram button[aria-label="Play steps"]').is_visible()
    await loc('#themeB').tap()
    await loc('button[data-theme=system]').tap()
    await loc('.thgrp[data-g=font]').tap()
    await loc('button[data-font=default]').tap()
    await loc('.thgrp[data-g=pdf]').tap()
    await loc('button[data-pdf=original]').tap()
    await loc('#themeB').tap()
    assert await page.is_hidden()
    # Iterate every control, decoding even frames outside the lazy-load window.
    for lesson in await loc('.lesson').all():
        for step in await lesson.locator('[data-image]').all():
            await step.tap()
            # WebKit can abort decode() during a lazy image's source change.
            # Wait for the exact frame selected, including offscreen images.
            img = lesson.locator('img')
            await img.evaluate("el=>{el.loading='eager'}")
            await pg.wait_for_function("""el=>el.complete && el.naturalWidth>0 && el.currentSrc===el.src""",
                                       arg=await img.element_handle())
            assert (await img.get_attribute('src')).endswith('/' + await step.get_attribute('data-image') + '.webp')
            assert await lesson.locator('.instruction').text_content() == await step.text_content()
    for w, h in [(1360, 820), (1024, 768), (390, 844), (320, 700)]:
        await pg.set_viewport_size({'width': w, 'height': h})
        assert await pg.evaluate('document.documentElement.scrollWidth <= innerWidth'), (w, h)
        await loc('#themeB').tap()
        assert await menu.evaluate("""el => {
          const r = el.getBoundingClientRect();
          return r.left >= 0 && r.right <= innerWidth && el.scrollWidth <= el.clientWidth;
        }"""), (w, h)
        await pg.keyboard.press('Escape')
    await loc('#library [data-image=mark]').tap()
    await loc('#library .enlarge').tap()
    await loc('#viewer[open] .cue').wait_for()
    assert await loc('#magnify').get_attribute('aria-pressed') == 'true'
    assert await loc('#viewer .cue').evaluate("""el=>{
      const r = el.getBoundingClientRect();
      return r.left > 0 && r.right < innerWidth && r.top > 0 && r.bottom < innerHeight;
    }""")
    await loc('#dismiss').tap()
    assert not errors and not unexpected, (errors, unexpected)
    assert await pg.evaluate('window.attempts') == []
    print('ok   every step plays locally, supports touch, zoom and navigation, no storage or policy violations')
    assert await loc('#lessons > :last-child #open-example').count() == 1
    assert await loc('#chapter-list [href="#export"]').count() == 1
    seed = json.loads((site / 'demo/seed.json').read_text())
    expected = sorted(key[6:] for key in seed['store'] if key.startswith('convs/'))
    for selector in ['#open-example', '.intro-tour .text-link']:
        assert await loc(selector).get_attribute('href') == './#c=demo-sky&t=sunset&m=asunset'
        async with ctx.expect_page() as opened:
            await loc(selector).tap()
        app = await opened.value
        await booted(app)
        assert await app.evaluate('window.opener === null')
        assert await app.evaluate('__digress.conv.id') == 'demo-sky'
        assert await app.evaluate('__digress.conv.folder') == 'Demo conversations'
        assert await app.locator('#modal.show').count() == 0
        await app.locator('.pane[data-tid=sunset] .wg-box input[data-input=low]').press('End')
        await widgets_idle(app)
        await app.locator('.w-note', has_text='Low sun').wait_for()
        await app.locator('#demoNote [data-demo=copy]:visible').wait_for()
        assert await app.evaluate('__digress.convList.map(c => c.id).sort()') == expected
        await quiet(app)
        await app.close()
    assert not unexpected, unexpected
    await ctx.close()
    print('ok   both tour links open the working sunset directly, without an import or extra conversations')


async def exports(browser, site):
    # Export an actual personal copy on a phone. Only the OS clipboard is stubbed.
    ctx = await browser.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True,
                                    has_touch=True, accept_downloads=True, service_workers='block')
    unexpected = await local_only(ctx, site)
    pg = await ctx.new_page()
    await pg.goto(ORIGIN + '#c=demo-sky&t=sunset&m=asunset')
    await booted(pg)
    loc = pg.locator
    await loc('.pane[data-tid=sunset] .wg-box input[data-input=low]').wait_for()
    await loc('#demoNote .short [data-demo=copy]').tap()
    await pg.wait_for_function("() => __digress.conv.title.endsWith(' (copy)')")
    # Follow the prompt at the end of the tour. Only the personal copy should
    # have this extra branch, so reopening the bundled original can't pass.
    diagram = loc('.pane[data-tid=sunset] .wg-box')
    await diagram.locator('input[data-input=low]').press('End')
    await widgets_idle(pg)
    await diagram.locator('.w-note', has_text='Low sun').wait_for()
    await diagram.locator('[data-wga=ask]').tap()
    await pg.wait_for_function("document.querySelector('#popQ .pimg')?.naturalWidth > 0")
    await loc('#popIn').fill('Where did the blue go?')
    await answered(pg, loc('#popGo').tap())
    await loc('.body', has_text='The blue light changed direction').first.wait_for()
    await saved(pg)
    title = await pg.evaluate('__digress.conv.title')
    await pg.evaluate("""Object.defineProperty(navigator, 'clipboard', {
        value: {writeText: async text => {window.copied = text}}
    })""")
    for fmt in ['digress', 'link']:
        if not await loc('#convMore').is_visible():
            await loc('#moreB').tap()
        await loc('#convMore').tap()
        await loc('#convMenu [data-act=export]').tap()
        await loc(f'[name=xfmt][value={fmt}]').check()
        if fmt == 'digress':
            assert await loc('#xWiki').is_checked()
            async with pg.expect_download() as download:
                await loc('#mOk', has_text='Export').tap()
            file = await download.value
            assert file.suggested_filename.endswith('.digress')
            data = (await file.path()).read_bytes()
        else:
            assert await loc('#xLWiki').is_checked()
            await loc('#mOk:enabled', has_text='Copy link').tap()
            await pg.wait_for_function('!!window.copied')
            link = await pg.evaluate('window.copied')
            assert link.startswith(ORIGIN + '#share=')
    assert not unexpected, unexpected
    await ctx.close()

    # A recipient already has the bundled sample. Both exports must give them
    # the sender's separate copy with a functional Wiki and diagram.
    for fmt in ['digress', 'link']:
        ctx = await browser.new_context(service_workers='block')
        unexpected = await local_only(ctx, site)
        pg = await ctx.new_page()
        if fmt == 'digress':
            await pg.goto(ORIGIN)
            await booted(pg)
            await pg.locator('#newDoc').click()
            await pg.locator('#docFile').set_input_files(
                {'name': 'copy.digress', 'mimeType': 'application/octet-stream', 'buffer': data})
        else:
            await pg.goto(link)
            await pg.locator('#mBody', has_text='3 Wiki pages').wait_for()
            await pg.locator('#mOk', has_text='Open').click()
        await pg.locator('.wk-md', has_text='sky watcher').wait_for()
        assert await pg.evaluate('__digress.conv.title') == title
        assert await pg.evaluate("__digress.conv.id !== 'demo-sky' && !__digress.conv.folder")
        assert await pg.evaluate("""() => {
          const msgs = Object.values(__digress.conv.msgs);
          const q = msgs.find(m => m.role === 'user' && m.content === 'Where did the blue go?');
          return !!q && msgs.some(m => m.thread === q.thread && m.role === 'assistant'
            && m.content.includes('The blue light changed direction'));
        }""")
        await pg.locator('.wk-md a', has_text='Why sunsets turn red').click()
        await pg.locator('.wg-box input[data-input=low]').press('End')
        await widgets_idle(pg)
        await pg.locator('.w-note', has_text='Low sun').wait_for()
        await quiet(pg)
        assert not unexpected, unexpected
        await ctx.close()
    print('ok   the file and encoded URL both reopen the personal copy with working Wiki links and diagram')


async def from_scratch(browser, site):
    # Repeat the two prompts in a blank demo chat. No share, saved conversation or model.
    ctx = await browser.new_context(viewport={'width': 390, 'height': 844}, has_touch=True,
                                    is_mobile=True, service_workers='block')
    unexpected = await local_only(ctx, site)
    pg = await ctx.new_page()
    await pg.goto(ORIGIN)
    await booted(pg)
    await pg.wait_for_function(PDF_DRAWN_JS)
    # On a phone even the first visit must leave the sidebar and pane controls usable.
    note = pg.locator('#demoNote.small')
    copy = note.locator('.short [data-demo=copy]')
    await copy.wait_for()
    assert await note.evaluate("""el => {
      const box = el.getBoundingClientRect();
      return box.bottom <= document.querySelector('#stage').getBoundingClientRect().top
        && box.right <= innerWidth && el.scrollWidth <= el.clientWidth;
    }""")
    # A tap on a title needs to work even when the title itself isn't a button.
    # A mouse click on the same element misses WebKit's touch delegation rules.
    await pg.set_viewport_size({'width': 320, 'height': 690})
    sample = await pg.evaluate('__digress.conv.id')
    await copy.tap()
    await copy.wait_for(state='hidden')
    personal = await pg.evaluate('__digress.conv.id')
    assert personal != sample
    for target in (sample, personal):
        await pg.locator('#tSide').tap()
        await pg.locator(f'#clist .citem[data-conv="{target}"] .t').tap()
        await pg.locator('#app.sideopen').wait_for(state='detached')
        await pg.wait_for_function('id => __digress.conv?.id === id', arg=target)
        await copy.wait_for(state='visible' if target == sample else 'hidden')
    print('ok   phone users can tap back and forth between the sample and their own copy')
    await pg.set_viewport_size({'width': 390, 'height': 844})
    await pg.locator('#tSide').tap()
    await new_conv(pg)
    await copy.wait_for(state='hidden')
    if await pg.locator('#app.sideopen').count():
        await pg.locator('#tSide').tap()
    main = pg.locator('.pane[data-tid=main]')
    box = main.locator('textarea')
    await box.fill('Why is the sky blue?')
    await answered(pg, main.locator('.sendb').tap())
    await main.locator('.sec-h', has_text='The color of air').wait_for()
    await highlight(pg, 'more easily than red light')
    await pg.locator('#popIn').fill('Why are sunsets red?')
    await answered(pg, pg.locator('#popGo').tap())
    diagram = pg.locator('.pane:not([data-tid=main]) .wg-box')
    await diagram.locator('input[data-input=low]').press('End')
    await widgets_idle(pg)
    await diagram.locator('.w-note', has_text='Low sun').wait_for()
    assert await main.locator('.anchor', has_text='more easily than red light').count() == 1
    if not await pg.locator('[data-v=canvas]').is_visible():
        await pg.locator('#moreB').tap()
    await pg.locator('[data-v=canvas]').tap()
    await pg.locator('#stage.canvas').wait_for()
    await quiet(pg)
    assert not unexpected, unexpected
    await ctx.close()
    print('ok   a fresh chat can branch into the sunset diagram and switch to Canvas without a key')


async def main():
    with tempfile.TemporaryDirectory() as site:
        build_site(site)
        inspect(Path(site))
        async with async_playwright() as p:
            browser = await p.chromium.launch(**launch_args())
            await tour(browser, Path(site))
            await exports(browser, Path(site))
            await from_scratch(browser, Path(site))
            await browser.close()


asyncio.run(main())
