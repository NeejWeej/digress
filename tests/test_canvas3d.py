"""3D exploration is temporary. Only Open in 2D may change the ordinary workspace."""
import asyncio
import json
from playwright.async_api import async_playwright
from common import FIX, OUT, booted, calm, frames, goto_app, launch_args, saved


def conversation():
    with open(FIX + '/conv.json') as f:
        c = json.load(f)
    c['title'] = 'Understanding Fourier transforms'
    c['msgs']['u2']['content'] = 'Why do we use complex numbers?'
    c['msgs']['u3']['content'] = 'What do amplitude and phase mean?'
    c['msgs']['a1']['content'] = 'A Fourier transform describes a signal as a sum of waves at different frequencies.'
    for i, reply in enumerate(['Rotation lets us keep track of two coordinates at once.',
                               'Amplitude measures the size of the wave. Phase describes where it starts.'], 1):
        tid, mid = 't' + str(i), 'ans' + str(i)
        c['msgs'][mid] = dict(id=mid, thread=tid, role='assistant', content=reply, ver=0)
        c['order'][tid].append(mid)
    c['msgs']['ans1']['model'] = 'Example model'
    c['threads']['deep'] = dict(id='deep', parent='t1', title='Rotation', anchorMsg='ans1', colorIdx=2, created=15)
    c['threads']['hidden'] = dict(id='hidden', parent='main', title='Private', anchorMsg='a1', hidden=True, colorIdx=3)
    c['order'].update(deep=[], hidden=[])
    c['ui']['cv'] = {'fold': ['t1']}
    return c


async def enter(pg):
    if not await pg.locator('#viewMore').is_visible():
        await pg.click('#moreB')
    await pg.click('#viewMore')
    await pg.click('[data-canvas3d]')
    await pg.locator('.space-map[open]').wait_for()
    await frames(pg)


async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())
        errors, imports = [], []

        async def page(width, touch=False):
            pg = await b.new_page(viewport={'width': width, 'height': 800}, has_touch=touch, is_mobile=touch)
            pg.on('pageerror', lambda e: errors.append(str(e)))
            pg.on('request', lambda r: imports.append(r.url) if r.url.endswith('/canvas3d.js') else None)
            await pg.route('**/*', lambda r: r.abort())
            await pg.add_init_script("window.fakeLLM={use:async()=>async()=>({text:'ok'})};"
                                     "localStorage.setItem('fakesrv:convs/cTEST'," + json.dumps(json.dumps(conversation())) + ")")
            await goto_app(pg)
            await booted(pg)
            if await pg.evaluate("__digress.conv.id !== 'cTEST'"):
                if not await pg.locator('#clist .citem').first.is_visible():
                    await pg.click('#tSide')
                await pg.locator('#clist .citem').first.click()
                await pg.wait_for_function("__digress.conv.id==='cTEST'")
            return pg

        pg = await page(1366)
        await pg.locator('.pane[data-tid=main] .msg.user').click()
        assert not imports
        await enter(pg)
        assert len(imports) == 1
        picked = pg.locator('.space-card[aria-pressed=true]')
        assert await picked.get_attribute('data-thread') == 'main'
        assert await pg.locator('.space-card').count() == 4
        await pg.screenshot(path=OUT + '/canvas3d.png')
        await pg.keyboard.press('?')
        help_panel = pg.locator('#spaceHelp')
        assert await help_panel.is_visible() and 'Shift + drag' in await help_panel.inner_text()
        assert await help_panel.locator('[aria-pressed=true]').inner_text() == 'Mouse & keys'
        await pg.keyboard.press('Escape')
        assert not await help_panel.is_visible() and await picked.is_visible()
        assert await pg.locator('[data-help]:focus').count()
        await pg.click('.space-card[data-thread=t1]')
        assert await picked.get_attribute('data-thread') == 't1'
        await pg.keyboard.press('Escape')
        assert await pg.evaluate("__digress.conv.ui.view === 'panes' && !document.querySelector('.space-map')")
        print('ok   lazy entry from the active pane, hidden branches excluded, Escape returns to panes')

        # Leave the main card pinned to the screen and one child folded in 2D.
        await pg.click('[data-v=canvas]')
        await calm(pg)
        # A 3D jump at minimum zoom must remain visible without replacing the
        # origin or changing zoom. Zoom again while the tag is still shown.
        await pg.locator('#cvHereTag').wait_for()
        await pg.evaluate("()=>{for(let i=0;i<14;i++)document.querySelector('#zOut').click()}")
        scale = "new DOMMatrix(getComputedStyle(document.querySelector('#world')).transform).a"
        assert abs(await pg.evaluate(scale)-.15) < .001
        await enter(pg)
        await pg.select_option('.space-picker select', 't2')
        target = await picked.locator('b').text_content()
        await pg.click('.space-map [data-jump]')
        await calm(pg)
        ring = pg.locator('.cv-destination')
        tag = ring.locator('span')
        assert await tag.text_content() == target
        assert abs(await pg.evaluate(scale)-.15) < .001
        assert await pg.locator('.cnode.here').get_attribute('data-ctid') == 'main'
        assert await pg.locator('#cvHereTag').text_content() == 'You were here'
        async def aligned():
            a = await ring.bounding_box()
            card = await pg.locator('.picked[data-ctid=t2]').bounding_box()
            assert all(abs(a[k]-card[k]) < 1 for k in a), (a, card)
        await aligned()
        first = await tag.bounding_box()
        assert first['height'] >= 24 and first['y']+first['height'] < (await ring.bounding_box())['y']
        await pg.screenshot(path=OUT + '/canvas3d_destination.png')
        await pg.click('#zIn')
        await frames(pg)
        await aligned()
        assert abs((await tag.bounding_box())['height']-first['height']) < 1
        await ring.evaluate("e=>e.getAnimations().forEach(a=>a.finish())")
        await ring.wait_for(state='detached')
        assert await pg.locator('#cvHereTag').is_visible()
        await pg.click('#zFit')
        print('ok   destination follows the card at 15% zoom and leaves You were here intact')
        await pg.click('[data-ctid=main] [data-cact=stick]')
        await pg.click('#zIn')
        await calm(pg)
        await saved(pg, layout=True)
        assert await pg.locator('#dock .cnode').count() == 1
        assert not await pg.locator('#cv [data-ctid=deep]').count()
        snapshot = """() => [__digress.conv.ui.cv, document.querySelector('#world').style.transform,
          document.querySelector('#dock .cnode').outerHTML]"""
        before = await pg.evaluate(snapshot)
        await enter(pg)
        assert await picked.get_attribute('data-thread') == 'main'
        await pg.click('[data-help]')
        assert 'Drag the cube' in await help_panel.inner_text()
        await pg.evaluate("""() => {
          window.writes = 0;
          window.obs = new MutationObserver(rs => writes += rs.length);
          for (const n of document.querySelectorAll('#world,#dock,.space-world'))
            obs.observe(n,{childList:true,subtree:true});
        }""")
        world = pg.locator('.space-world')
        original = await world.get_attribute('style')
        angle = await world.evaluate("e=>e.style.getPropertyValue('--orbit')")
        await pg.mouse.move(400, 220)
        await pg.keyboard.down('Shift')
        await pg.mouse.down()
        await pg.mouse.move(495, 270, steps=8)
        await pg.mouse.up()
        await pg.keyboard.up('Shift')
        await frames(pg)
        assert not await help_panel.is_visible()
        assert await world.evaluate("e=>e.style.getPropertyValue('--orbit')") != angle
        assert await pg.evaluate('writes') == 0
        await pg.evaluate('obs.disconnect()')
        # Capture keeps the drag on the cube outside its bounds, including release.
        nav = pg.locator('.space-nav')
        start = await nav.bounding_box()
        async def drag_control(selector, dx, dy):
            r = await pg.locator(selector).bounding_box()
            x, y = r['x']+r['width']/2, r['y']+r['height']/2
            await pg.mouse.move(x, y)
            await pg.mouse.down()
            await pg.mouse.move(x+dx, y+dy, steps=6)
            await pg.mouse.up()
            await frames(pg)

        shifted = await world.get_attribute('style')
        await drag_control('.space-nav [data-resize]', -63, 63)
        larger = await nav.bounding_box()
        assert abs(larger['width']-start['width']-63)<2 and abs(larger['height']-start['height']-63)<2
        assert abs(larger['x']+larger['width']-start['x']-start['width']) < 1
        assert larger['y'] == start['y']
        assert await world.get_attribute('style') == shifted
        # Hiding the caret for screenshots adds a style attribute to the dock's textarea.
        await pg.screenshot(path=OUT + '/canvas3d_resized.png', caret='initial')
        await drag_control('.space-nav [data-grip]', -325, 288)
        moved = await nav.bounding_box()
        assert abs(moved['x']-larger['x']+325)<2 and abs(moved['y']-larger['y']-288)<2
        assert await world.get_attribute('style') == shifted
        await drag_control('.space-nav [data-home]', -110, -52)
        assert await world.get_attribute('style') not in (original, shifted)
        assert await nav.bounding_box() == moved
        await pg.mouse.wheel(0, 200)
        await pg.click('.space-map [data-fit]')
        await pg.keyboard.press('Control+Backslash')
        await pg.select_option('.space-picker select', 'deep')
        assert await picked.get_attribute('data-thread') == 'deep'
        await pg.keyboard.press('Escape')
        await frames(pg)
        assert await pg.evaluate(snapshot) == before
        assert not await pg.locator('.space-map').count()
        print('ok   orbit never rebuilds connectors, zoom and selection leave the dock, folds and 2D camera alone')

        await enter(pg)
        assert await picked.get_attribute('data-thread') == 'main'
        assert await world.get_attribute('style') == original
        assert await nav.bounding_box() == moved
        await pg.click('.space-nav [data-grip]')
        assert await nav.bounding_box() == larger
        await pg.focus('.space-nav [data-resize]')
        await pg.keyboard.press('ArrowRight')
        assert (await nav.bounding_box())['width'] > larger['width']
        assert await picked.get_attribute('data-thread') == 'main'
        await pg.keyboard.press('Home')
        assert await nav.bounding_box() == start
        assert await world.get_attribute('style') == original

        # Growing past the middle must not swap the grips before a second drag.
        await drag_control('.space-nav [data-grip]', -600, 0)
        centered = await nav.bounding_box()
        await drag_control('.space-nav [data-resize]', -90, 90)
        await drag_control('.space-nav [data-resize]', 90, -90)
        assert await nav.bounding_box() == centered
        await pg.click('.space-nav [data-grip]')
        assert await nav.bounding_box() == start

        # Turn through the narrow edge and around the back. The model and
        # count share the back, with the same clickable card and upright type.
        cube = '.space-nav [data-home]'
        branch = pg.locator('.space-card[data-thread=t1]')
        label = await branch.locator('b').text_content()
        question = await branch.locator('strong').inner_text()
        await drag_control(cube, -323, 0)
        edge = await picked.bounding_box()
        assert 2 < edge['width'] < 6 and edge['height'] > 50
        await drag_control(cube, -191, 0)
        await pg.click('.space-map [data-fit]')
        await frames(pg)
        await world.evaluate('e=>Promise.all(e.getAnimations().map(a=>a.finished))')
        back = await branch.inner_text()
        assert label in back and 'Example model' in back and '2 messages' in back, back
        assert question not in back and '0 messages' in await pg.locator('.space-card[data-thread=deep]').inner_text()
        assert await branch.evaluate('''e=>{
          const m=new DOMMatrix(getComputedStyle(e).transform);
          return m.m11>0 && m.m22>0 && m.m33>0;
        }''')
        await pg.screenshot(path=OUT + '/canvas3d_back.png')
        await branch.click()
        assert await picked.get_attribute('data-thread') == 't1'
        await frames(pg)
        await world.evaluate('e=>Promise.all(e.getAnimations().map(a=>a.finished))')
        await drag_control(cube, -515, 0)
        assert question in await picked.inner_text()
        assert '2 messages' not in await picked.inner_text()
        assert await picked.evaluate('e=>Math.abs(new DOMMatrix(getComputedStyle(e).transform).m11 - Math.cos(23*Math.PI/180)) < .005')
        # Continue past the 360° boundary, then reset without losing the selection.
        await drag_control(cube, -514, 0)
        assert label in await picked.inner_text() and question not in await picked.inner_text()
        await pg.click(cube)
        await frames(pg)
        assert await picked.get_attribute('data-thread') == 't1' and question in await picked.inner_text()
        print('ok   a full turn reveals readable, selectable backs and restores the front')
        await pg.select_option('.space-picker select', 'deep')
        await pg.click('.space-map [data-jump]')
        await calm(pg)
        assert await pg.locator('#world .picked[data-ctid=deep]').count() == 1
        assert await ring.is_visible()
        assert await pg.locator('#dock .cnode').count() == 1
        await enter(pg)
        assert not await ring.count()
        assert await picked.get_attribute('data-thread') == 'deep'
        await pg.select_option('.space-picker select', 'main')
        await pg.click('.space-map [data-jump]')
        assert await tag.text_content() == 'Main thread'
        docked = await pg.locator('#dock .picked.here').bounding_box()
        outline = await ring.bounding_box()
        assert all(abs(outline[k]-docked[k]) < 1 for k in outline)
        marker = await tag.bounding_box()
        assert abs(marker['y']+marker['height']+10-docked['y']) < 1
        await pg.keyboard.press("Control+'")
        assert await pg.evaluate("__digress.conv.ui.view") == 'panes'
        assert not await ring.count()
        print('ok   explicit jump reveals folded target, round trip follows it, shortcuts restored')

        # The dialog is modal, but navigation can also come from a URL change
        # or the installed app. Simulate the app dispatching a new conversation.
        await enter(pg)
        await pg.evaluate("document.querySelector('#newConv').click()")
        await pg.wait_for_function("__digress.conv.id!=='cTEST'")
        assert not await pg.locator('.space-map').count()
        await pg.click('[data-v=canvas]')
        assert not await pg.locator('.space-map').count()
        print('ok   changing conversations drops the previous 3D session')

        # A distant card has no element until we navigate to it. The picker
        # must still reach it and the previous neighborhood should disappear.
        await pg.evaluate("""() => {
          const c=__digress.conv;
          for(let i=0;i<100;i++){
            const id='side'+i;
            c.threads[id]={id,parent:'main',anchorMsg:null,title:'Question '+i,colorIdx:i,created:i};
            c.order[id]=[];
          }
        }""")
        await enter(pg)
        assert await pg.locator('.space-picker option').count() == 101
        assert not await pg.locator('.space-card[data-thread=side99]').count()
        await pg.select_option('.space-picker select', 'side99')
        await pg.locator('.space-card[data-thread=side99][aria-pressed=true]').wait_for()
        assert not await pg.locator('.space-card[data-thread=main]').count()
        await pg.click('[data-exit]')
        print('ok   distant cards stay out of the scene until needed and remain reachable')

        ph = await page(340, True)
        await enter(ph)
        await ph.screenshot(path=OUT + '/canvas3d_phone.png')
        assert await ph.evaluate("""() => [...document.querySelectorAll('.space-map header>button,.space-map footer button, .space-map select')]
          .every(b => { const r=b.getBoundingClientRect(); return r.left>=0 && r.right<=innerWidth && r.bottom<=innerHeight && r.height>=40 })""")
        await ph.tap('[data-help]')
        touch_help = ph.locator('#spaceHelp')
        assert await touch_help.locator('[aria-pressed=true]').inner_text() == 'Touch'
        assert 'Drag the cube' in await touch_help.inner_text()
        assert 'Drag the dots' in await touch_help.inner_text()
        assert await touch_help.evaluate("e=>e.scrollWidth===e.clientWidth && e.getBoundingClientRect().right<=innerWidth")
        await ph.screenshot(path=OUT + '/canvas3d_help.png')
        await ph.tap('#spaceHelp [data-input=mouse]')
        assert 'Shift + drag' in await touch_help.inner_text()
        await ph.tap('[data-help]')
        assert not await touch_help.is_visible()
        await ph.tap('[data-fit]')
        await ph.locator('.space-card[data-thread=t2]').tap()
        assert await ph.locator('.space-card[aria-pressed=true]').get_attribute('data-thread') == 't2'
        await ph.tap('.space-map [data-jump]')
        assert await ph.locator('#world .picked[data-ctid=t2]').count() == 1
        await ph.keyboard.press('Space')
        await ph.locator('#dock [data-ctid=t2]').wait_for()
        await enter(ph)
        await ph.tap('.space-map [data-jump]')
        full = await ph.locator('#dock .picked[data-ctid=t2]').bounding_box()
        marker = await ph.locator('.cv-destination span').bounding_box()
        assert abs(marker['y']-full['y']-10) < 1
        await enter(ph)
        await ph.select_option('.space-picker select', 'main')
        await ph.tap('.space-map [data-jump]')
        assert not await ph.locator('#dock [data-ctid=t2]').count()
        assert await ph.locator('#world .picked[data-ctid=main]').count() == 1
        assert not errors, errors
        print('ok   phone controls fit, jump from panes opens the selected card in Canvas')
        await b.close()


asyncio.run(main())
