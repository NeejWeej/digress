"""Reading navigation ergonomics:
  - Thread pane header holds search (jsearch) and compact jump controls (pjump: 1-click jprev + jmenu opening #jumpPop); no floating .jump pill.
  - #jumpPop lists Top / Latest reply / Bottom with descriptions and a collapsible Turns list.
  - Jumping to top, bottom, or a turn in a thread shows the "Back to where you were" pill, which auto-dismisses after ~3s while
    leaving the header's 1-click return button (jprev) available.
  - Document pane keeps its lower-right vertical .jump pill with both jtop and jend (and jsearch in its header).
  - Imported / shared conversations open scrolled to the top (not the bottom).
  - On mobile (<=760px): tapping a pane header's title area tucks it to a slim strip (.hfold) and tapping again unfolds it;
    trailing collapsed strips snap to end (scroll-snap-align: end) so swiping to them sticks.
Asserts and exits non-zero."""
import asyncio, gzip, json, sys, tempfile
from playwright.async_api import async_playwright
from common import launch_args, goto_app, booted, soon, frames, settle

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:300])
    if not ok: fails.append(name)

def make_long_conv(cid='cnav', with_doc=True):
    now = 1700000000000
    msgs, order = {}, []
    for i in range(1, 13):
        u, a = f'u{i}', f'a{i}'
        msgs[u] = {'id': u, 'role': 'user', 'thread': 'main', 'content': f'Question number {i} about reading navigation.', 'ts': now + i * 2}
        msgs[a] = {'id': a, 'role': 'assistant', 'thread': 'main', 'content': f'Answer {i}. ' + ('Long paragraph text for scrolling through the conversation smoothly. ' * 8), 'ts': now + i * 2 + 1}
        order.extend([u, a])
    conv = {
        'id': cid, 'title': 'Long Chat', 'created': now, 'updated': now + 100, 'rev': 1,
        'threads': {
            'main': {'id': 'main', 'parent': None, 'title': 'Main thread', 'colorIdx': -1},
            'b1': {'id': 'b1', 'parent': 'main', 'anchorMsg': 'a1', 'anchorText': 'Answer 1', 'title': 'Side note', 'colorIdx': 0, 'created': now + 50},
        },
        'msgs': msgs,
        'order': {'main': order, 'b1': []},
        'nextColor': 1,
    }
    if with_doc:
        conv['doc'] = {'kind': 'text', 'name': 'Article.md', 'text': '# Intro\n\n' + '\n\n'.join(f'## Section {i}\n\n' + ('Document prose sentence. ' * 25) for i in range(1, 9))}
    return conv

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())

        # 1. Desktop: header jump controls, auto-dismissing back pill, doc lower-right pill
        pg = await b.new_page(viewport={'width': 1280, 'height': 800})
        errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
        conv = make_long_conv()
        layout = {'devices': {'other': {'at': 1, 'ui': {'open': ['doc', 'main'], 'collapsed': [], 'layout': 'cols', 'view': 'panes', 'sizes': {}}}}}
        seed = (f"if(!sessionStorage.getItem('seeded')){{sessionStorage.setItem('seeded','1');"
                f"localStorage.setItem('fakesrv:convs/cnav',{json.dumps(json.dumps(conv))});"
                f"localStorage.setItem('fakesrv:layout/cnav',{json.dumps(json.dumps(layout))});}}"
                "window.fakeLLM={use:async()=>async()=>({text:'ok'})};")
        await pg.add_init_script(seed)
        await goto_app(pg); await booted(pg)
        await soon(pg, "() => !!document.querySelector('.docpane .docbody') && !!document.querySelector('.pane[data-tid=main] .msg[data-mid=a12]')")
        await settle(pg)

        check('thread pane has search and compact jump menu button in header, no floating .jump pill',
              await pg.locator('.pane[data-tid=main] .ph-act [data-act=jsearch]').count() == 1
              and await pg.locator('.pane[data-tid=main] .ph-act .pjump [data-act=jmenu]').count() == 1
              and await pg.locator('.pane[data-tid=main] .jump').count() == 0)
        check('document pane has search in header and vertical .jump pill with jtop & jend',
              await pg.locator('.docpane .ph-act [data-act=jsearch]').count() == 1
              and await pg.locator('.docpane .jump [data-act=jtop]').count() == 1
              and await pg.locator('.docpane .jump [data-act=jend]').count() == 1)

        # Jump to top from bottom via #jumpPop -> scrolls to 0, shows backpill
        mpb = pg.locator('.pane[data-tid=main] .pb')
        await mpb.evaluate('e => e.scrollTop = e.scrollHeight')
        await soon(pg, "() => document.querySelector('.pane[data-tid=main]').classList.contains('scrolled')")
        await pg.locator('.pane[data-tid=main] .pjump [data-act=jmenu]').click()
        await soon(pg, "() => !!document.querySelector('#jumpPop.open [data-jact=jtop]')")
        check('#jumpPop shows described quick jumps and expanded Turns list (12 turns)',
              await pg.locator('#jumpPop .jpi').count() == 3
              and await pg.locator('#jumpPop .jp-turn').count() == 12
              and await pg.locator('#jumpPop .jp-turn').first.is_visible())
        await pg.locator('#jumpPop [data-jact=jtop]').click()
        await soon(pg, "() => document.querySelector('.pane[data-tid=main] .pb').scrollTop < 5 && document.querySelector('.pane[data-tid=main]').classList.contains('backpill')")
        check('jtop scrolls to top and shows Back to where you were pill', True)

        # Jump to a specific turn (Turn 6) via #jumpPop -> scrolls right to u6 and shows backpill
        await pg.locator('.pane[data-tid=main] .pjump [data-act=jmenu]').click()
        await soon(pg, "() => !!document.querySelector('#jumpPop.open .jp-turn[data-jmid=u6]')")
        await pg.locator('#jumpPop .jp-turn[data-jmid=u6]').click()
        await soon(pg, "() => { const pb = document.querySelector('.pane[data-tid=main] .pb'), u = pb.querySelector('.msg[data-mid=u6]'); return Math.abs((u.getBoundingClientRect().top - pb.getBoundingClientRect().top) - 12) <= 32 }")
        check('clicking Turn 6 in #jumpPop scrolls straight to Question 6', True)

        # Jump to bottom via #jumpPop -> scrolls to end and shows backpill
        await soon(pg, "() => document.querySelector('.pane[data-tid=main]').classList.contains('away')")
        await pg.locator('.pane[data-tid=main] .pjump [data-act=jmenu]').click()
        await soon(pg, "() => !!document.querySelector('#jumpPop.open [data-jact=jend]')")
        await pg.locator('#jumpPop [data-jact=jend]').click()
        await soon(pg, "() => { const e=document.querySelector('.pane[data-tid=main] .pb'); return e.scrollHeight - e.scrollTop - e.clientHeight < 8 && document.querySelector('.pane[data-tid=main]').classList.contains('backpill') }")
        check('jend scrolls to bottom and shows Back to where you were pill', True)

        # Wait for backpill auto-dismiss (~3s), verify header jprev stays visible
        await pg.mouse.move(10, 10)
        await soon(pg, "() => !document.querySelector('.pane[data-tid=main]').classList.contains('backpill')", timeout=5000)
        check('back pill auto-dismisses while header return button stays visible',
              await pg.locator('.pane[data-tid=main] .pjump [data-act=jprev]').is_visible())

        # Document pane jend and jtop work
        dpb = pg.locator('.docpane .pb')
        await soon(pg, "() => document.querySelector('.docpane').classList.contains('away')")
        await pg.locator('.docpane .jump [data-act=jend]').click()
        await soon(pg, "() => { const e=document.querySelector('.docpane .pb'); return e.scrollHeight - e.scrollTop - e.clientHeight < 10 && document.querySelector('.docpane').classList.contains('scrolled') }")
        await pg.locator('.docpane .jump [data-act=jtop]').click()
        await soon(pg, "() => document.querySelector('.docpane .pb').scrollTop < 10")
        check('document pane jend and jtop scroll to bottom and top', True)

        # 2. Imported / shared conversation opens at the top (scrollTop === 0)
        payload = {'digress': 1, 'conversations': [make_long_conv('cshare_src', with_doc=False)]}
        with tempfile.NamedTemporaryFile(suffix='.digress', delete=False) as tf:
            tf.write(gzip.compress(json.dumps(payload).encode('utf-8')))
            imp_path = tf.name
        await pg.locator('#newDoc').click()
        await pg.set_input_files('#docFile', imp_path)
        await soon(pg, "() => __digress.conv && __digress.conv.id !== 'cnav' && !!document.querySelector('.pane[data-tid=main] .msg[data-mid]')")
        await settle(pg)
        imp_top = await pg.evaluate("() => document.querySelector('.pane[data-tid=main] .pb').scrollTop")
        check('imported conversation opens at the top instead of the bottom', imp_top < 10, imp_top)
        check('no page errors (desktop)', not errs, errs[:3])
        await pg.close()

        # 3. Mobile (<=760px): tap-to-tuck header (.hfold) and trailing edge-strip scroll-snap
        mpg = await b.new_page(viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True)
        merrs = []; mpg.on('pageerror', lambda e: merrs.append(str(e)))
        mlayout = {'devices': {'other': {'at': 1, 'ui': {'open': ['main', 'b1'], 'collapsed': ['b1'], 'layout': 'cols', 'view': 'panes', 'sizes': {}}}}}
        mseed = (f"if(!sessionStorage.getItem('seeded')){{sessionStorage.setItem('seeded','1');"
                 f"localStorage.setItem('fakesrv:convs/cnav',{json.dumps(json.dumps(conv))});"
                 f"localStorage.setItem('fakesrv:layout/cnav',{json.dumps(json.dumps(mlayout))});}}"
                 "window.fakeLLM={use:async()=>async()=>({text:'ok'})};")
        await mpg.add_init_script(mseed)
        await goto_app(mpg); await booted(mpg)
        await soon(mpg, "() => !!document.querySelector('.pane[data-tid=main] .ph-title') && !!document.querySelector('.pane.rail[data-tid=b1]')")
        await frames(mpg, 3)

        snap = await mpg.evaluate("() => getComputedStyle(document.querySelector('.pane.rail[data-tid=b1]')).scrollSnapAlign")
        check('mobile trailing collapsed strip snaps to end', snap == 'end', snap)

        h_before = await mpg.evaluate("() => document.querySelector('.pane[data-tid=main] .ph').getBoundingClientRect().height")
        await mpg.locator('.pane[data-tid=main] .ph-title').click(); await frames(mpg, 2)
        h_tucked = await mpg.evaluate("() => document.querySelector('.pane[data-tid=main] .ph').getBoundingClientRect().height")
        check('mobile tapping header title tucks header into a slim strip',
              await mpg.locator('.pane[data-tid=main].hfold').count() == 1 and h_tucked < h_before - 15 and h_tucked <= 36,
              (h_before, h_tucked))
        await mpg.locator('.pane[data-tid=main] .ph').click(); await frames(mpg, 2)
        check('mobile tapping tucked strip unfolds the header back',
              await mpg.locator('.pane[data-tid=main].hfold').count() == 0)
        check('no page errors (mobile)', not merrs, merrs[:3])
        await mpg.close()

        await b.close()
    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
