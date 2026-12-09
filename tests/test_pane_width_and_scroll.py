"""Desktop pane width pill, pane-strip & Wiki scroll persistence, and Wiki in header branch lists:
  1. Desktop width pill (.pwidth): shown in Columns with 2+ expanded panes (hidden with 1 pane or in Rows),
     shows live %, drags smoothly with scroll-follow and right-edge continuation, ignores single click on desktop,
     double-click toggles reset ⇄ restore (keeping the pane scrolled in view), and Esc cancels a live drag.
  2. Pane-strip scroll (ui.pscroll) and Wiki vertical scroll (ui.wspot, both Markdown and sandboxed HTML pages)
     persist per window across tab switches, collapse/expand, conversation switches, and reloads.
  3. Header branch popovers (.brpop): Main lists Document + Wiki (even at 0 branches), Document lists Main + Wiki,
     and Wiki lists Document + Main; clicking Wiki reopens it when closed.
Asserts and exits non-zero."""
import asyncio, json, sys
from playwright.async_api import async_playwright
from common import launch_args, goto_app, booted, frames, saved, soon

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:300])
    if not ok: fails.append(name)

LONG_MD = '\n\n'.join(
    f'## Section {i}\n\nParagraph content for section {i} with enough lines to make the Wiki page scroll cleanly.'
    for i in range(1, 36)
)
LONG_HTML = (
    '<div class="wrap">'
    + ''.join(f'<section class="card"><h2>Card {i}</h2><p>Interactive HTML Wiki section {i} with vertical height.</p></section>' for i in range(1, 36))
    + '</div>'
)

def make_seed():
    c1 = {
        'id': 'c1', 'title': 'Conv One', 'created': 10, 'updated': 20, 'rev': 1, 'nextColor': 4,
        'doc': {'kind': 'text', 'name': 'paper.md', 'text': 'Hello document text.\n\nSecond paragraph.'},
        'wiki': {
            'title': 'Study Wiki', 'order': ['overview', 'details', 'visual'], 'done': {}, 'updated': 20,
            'pages': {
                'overview': {'id': 'overview', 'title': 'Overview', 'kind': 'md', 'content': LONG_MD, 'updated': 20},
                'details': {'id': 'details', 'title': 'Details', 'kind': 'md', 'content': LONG_MD, 'updated': 20},
                'visual': {'id': 'visual', 'title': 'Visual', 'kind': 'html', 'content': LONG_HTML, 'updated': 20},
            },
        },
        'threads': {
            'main': {'id': 'main', 'parent': None, 'title': 'Main thread', 'colorIdx': -1},
            'b1': {'id': 'b1', 'parent': 'main', 'anchorMsg': 'a1', 'anchorText': 'Hi', 'anchorRange': {'s': 0, 'e': 2}, 'title': 'B1', 'colorIdx': 0, 'created': 11},
            'b2': {'id': 'b2', 'parent': 'main', 'anchorMsg': 'a1', 'anchorText': 'Hi', 'anchorRange': {'s': 0, 'e': 2}, 'title': 'B2', 'colorIdx': 1, 'created': 12},
            'b3': {'id': 'b3', 'parent': 'main', 'anchorMsg': 'a1', 'anchorText': 'Hi', 'anchorRange': {'s': 0, 'e': 2}, 'title': 'B3', 'colorIdx': 2, 'created': 13},
        },
        'msgs': {
            'u1': {'id': 'u1', 'role': 'user', 'thread': 'main', 'content': 'Q', 'ts': 10},
            'a1': {'id': 'a1', 'role': 'assistant', 'thread': 'main', 'content': 'Hi there', 'ts': 10},
        },
        'order': {'main': ['u1', 'a1'], 'b1': [], 'b2': [], 'b3': []},
    }
    c2 = {
        'id': 'c2', 'title': 'Conv Two', 'created': 5, 'updated': 15, 'rev': 1, 'nextColor': 0,
        'wiki': {
            'title': 'Mini Wiki', 'order': ['intro'], 'done': {}, 'updated': 15,
            'pages': {'intro': {'id': 'intro', 'title': 'Intro', 'kind': 'md', 'content': '# Intro\n\nShort page.', 'updated': 15}},
        },
        'threads': {'main': {'id': 'main', 'parent': None, 'title': 'Main thread', 'colorIdx': -1}},
        'msgs': {
            'u1': {'id': 'u1', 'role': 'user', 'thread': 'main', 'content': 'Other', 'ts': 5},
            'a1': {'id': 'a1', 'role': 'assistant', 'thread': 'main', 'content': 'Reply', 'ts': 5},
        },
        'order': {'main': ['u1', 'a1']},
    }
    l1 = {'devices': {'d': {'at': 20, 'ui': {'open': ['main', 'b1', 'b2'], 'collapsed': [], 'layout': 'cols', 'view': 'panes', 'sizes': {}}}}}
    l2 = {'devices': {'d': {'at': 15, 'ui': {'open': ['main'], 'collapsed': [], 'layout': 'cols', 'view': 'panes', 'sizes': {}}}}}
    return (
        "if(window===window.top&&!sessionStorage.getItem('seeded')){sessionStorage.setItem('seeded','1');"
        f"localStorage.setItem('fakesrv:convs/c1', {json.dumps(json.dumps(c1))});"
        f"localStorage.setItem('fakesrv:convs/c2', {json.dumps(json.dumps(c2))});"
        f"localStorage.setItem('fakesrv:layout/c1', {json.dumps(json.dumps(l1))});"
        f"localStorage.setItem('fakesrv:layout/c2', {json.dumps(json.dumps(l2))});"
        "}window.fakeLLM={use:async()=>async()=>({text:'ok'})};"
    )

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())
        pg = await b.new_page(viewport={'width': 1440, 'height': 860})
        errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.add_init_script(make_seed())
        await goto_app(pg); await booted(pg); await pg.wait_for_selector('.pane[data-tid=b2]'); await frames(pg, 3)

        # ---- 1. Desktop width pill: visibility, drag + scroll-follow, edge-continue, double-click reset/restore, Esc cancel
        pw_info = await pg.evaluate(
            "[...document.querySelectorAll('#panes > .pane .pwidth')].map(e => [e.closest('.pane').dataset.tid, getComputedStyle(e).display, e.querySelector('.pwl').textContent.trim(), getComputedStyle(e.querySelector('.pw-step')).display])"
        )
        check('desktop 3 panes: width pill visible with live % and step arrows hidden',
              len(pw_info) == 3 and all(d != 'none' and lbl.endswith('%') and st == 'none' for _, d, lbl, st in pw_info), pw_info)

        b2_pwl = pg.locator('.pane[data-tid=b2] .pwidth .pwl')
        w0 = await pg.evaluate("document.querySelector('.pane[data-tid=b2]').getBoundingClientRect().width")
        box = await b2_pwl.bounding_box()
        cx, cy = box['x'] + box['width'] / 2, box['y'] + box['height'] / 2
        await pg.mouse.move(cx, cy); await pg.mouse.down()
        await pg.mouse.move(cx + 120, cy, steps=8)
        await pg.mouse.up(); await frames(pg, 3)
        w1 = await pg.evaluate("document.querySelector('.pane[data-tid=b2]').getBoundingClientRect().width")
        sl1 = await pg.evaluate("document.querySelector('#panes').scrollLeft")
        lbl1 = (await b2_pwl.text_content()).strip()
        check('dragging last pane pill right expands smoothly and scrolls strip along', w1 > w0 + 180 and sl1 > 0 and lbl1.endswith('%'), [w0, w1, sl1, lbl1])

        # Single click on desktop does not reset
        await b2_pwl.click(); await frames(pg, 2)
        w_click = await pg.evaluate("document.querySelector('.pane[data-tid=b2]').getBoundingClientRect().width")
        check('single click on desktop pill does not reset custom width', abs(w_click - w1) < 2, [w1, w_click])

        # Double-click resets to equal share; second double-click restores custom width and keeps pane in view
        await b2_pwl.dblclick(); await frames(pg, 3)
        w_reset = await pg.evaluate("document.querySelector('.pane[data-tid=b2]').getBoundingClientRect().width")
        tip_restore = await b2_pwl.evaluate("e => e.getAttribute('title') || e.dataset.tip || ''")
        check('double-click resets width and tooltip offers restore', abs(w_reset - w0) < 3 and 'restore' in tip_restore, [w0, w_reset, tip_restore])
        await b2_pwl.dblclick(); await frames(pg, 3)
        w_restored = await pg.evaluate("document.querySelector('.pane[data-tid=b2]').getBoundingClientRect().width")
        in_view = await pg.evaluate("(() => { const p = document.querySelector('.pane[data-tid=b2]').getBoundingClientRect(), b = document.getElementById('panes').getBoundingClientRect(); return p.right <= b.right + 2 })()")
        check('second double-click restores previous width and scrolls it into view', abs(w_restored - w1) < 3 and in_view, [w1, w_restored, in_view])

        # Esc mid-drag cancels and snaps back width + scrollLeft
        sl_before = await pg.evaluate("document.querySelector('#panes').scrollLeft")
        box = await b2_pwl.bounding_box()
        cx, cy = box['x'] + box['width'] / 2, box['y'] + box['height'] / 2
        await pg.mouse.move(cx, cy); await pg.mouse.down()
        await pg.mouse.move(cx + 90, cy, steps=6); await frames(pg, 2)
        w_mid = await pg.evaluate("document.querySelector('.pane[data-tid=b2]').getBoundingClientRect().width")
        await pg.keyboard.press('Escape'); await frames(pg, 2)
        await pg.mouse.up(); await frames(pg, 2)
        w_esc = await pg.evaluate("document.querySelector('.pane[data-tid=b2]').getBoundingClientRect().width")
        sl_esc = await pg.evaluate("document.querySelector('#panes').scrollLeft")
        check('Esc mid-drag cancels and restores width and scroll position', w_mid > w_restored + 80 and abs(w_esc - w_restored) < 2 and abs(sl_esc - sl_before) < 2, [w_restored, w_mid, w_esc, sl_before, sl_esc])

        # Edge-continue at right window edge keeps growing past 100% without artificial cap
        box = await b2_pwl.bounding_box()
        cx, cy = box['x'] + box['width'] / 2, box['y'] + box['height'] / 2
        await pg.mouse.move(cx, cy); await pg.mouse.down()
        await pg.mouse.move(1438, cy, steps=6)
        w_at_edge = await pg.evaluate("document.querySelector('.pane[data-tid=b2]').getBoundingClientRect().width")
        grew_edge = await soon(pg, f"document.querySelector('.pane[data-tid=b2]').getBoundingClientRect().width > {w_at_edge + 120}", 3000)
        await pg.mouse.up(); await frames(pg, 2)
        check('holding pill drag at right window edge continues growing smoothly', grew_edge)

        # Hidden in Rows view and when only 1 pane is expanded
        await pg.locator('#viewSeg [data-v=rows]').click(); await frames(pg, 2)
        vis_rows = await pg.evaluate("getComputedStyle(document.querySelector('.pane[data-tid=main] .pwidth')).display")
        await pg.locator('#viewSeg [data-v=cols]').click(); await frames(pg, 2)
        await pg.locator('.pane[data-tid=b1] [data-act=collapse]').click()
        await pg.locator('.pane[data-tid=b2] [data-act=collapse]').click(); await frames(pg, 2)
        vis_one = await pg.evaluate("getComputedStyle(document.querySelector('.pane[data-tid=main] .pwidth')).display")
        check('desktop pill hides in Rows view and when only 1 expanded pane is open', vis_rows == 'none' and vis_one == 'none', [vis_rows, vis_one])

        # ---- 2. Header branch lists include Wiki (and Document/Main) even at 0 branches
        await pg.evaluate("(() => { const u = __digress.conv.ui; u.open = ['doc', 'main', 'b1', 'b2', 'b3', 'wiki']; u.collapsed = []; u.sizes = {}; })()")
        await pg.locator('#viewSeg [data-v=cols]').click(); await pg.wait_for_selector('.pane[data-tid=wiki]'); await frames(pg, 3)
        read_heads = "[...document.querySelectorAll('.brpop .brmain .mnode')].map(n => n.dataset.mapdoc ? 'doc' : n.dataset.mapwiki ? 'wiki' : n.dataset.map)"
        await pg.locator('.pane[data-tid=main] [data-brlist=main]').click(); await frames(pg, 2)
        main_heads = await pg.evaluate(read_heads); await pg.keyboard.press('Escape'); await frames(pg, 2)
        await pg.locator('.pane[data-tid=doc] [data-brlist=doc]').click(); await frames(pg, 2)
        doc_heads = await pg.evaluate(read_heads); await pg.keyboard.press('Escape'); await frames(pg, 2)
        await pg.locator('.pane[data-tid=wiki] [data-brlist=wiki]').click(); await frames(pg, 2)
        wiki_heads = await pg.evaluate(read_heads); await pg.keyboard.press('Escape'); await frames(pg, 2)
        check('header branch lists show Document/Main/Wiki heads across all three panes',
              main_heads == ['doc', 'wiki'] and doc_heads == ['main', 'wiki'] and wiki_heads == ['doc', 'main'],
              {'main': main_heads, 'doc': doc_heads, 'wiki': wiki_heads})

        # Closing Wiki and clicking Wiki in Main's branch list reopens it
        await pg.locator('.pane[data-tid=wiki] [data-act=close]').click(); await frames(pg, 3)
        check('setup: Wiki pane closed', await pg.locator('#panes > .pane[data-tid=wiki]').count() == 0)
        await pg.locator('.pane[data-tid=main] [data-brlist=main]').click(); await frames(pg, 2)
        await pg.locator('.brpop [data-mapwiki]').click(); await pg.wait_for_selector('#panes > .pane[data-tid=wiki]'); await frames(pg, 3)
        check('clicking Wiki in Main’s branch list reopens the Wiki pane', await pg.locator('#panes > .pane[data-tid=wiki]').count() == 1 and await pg.locator('.brpop').count() == 0)

        # ---- 3. Pane strip horizontal scroll (ui.pscroll) & Wiki vertical scroll (ui.wspot: Markdown + HTML)
        await pg.evaluate("document.querySelector('.pane[data-tid=wiki] .wk-view').scrollTop = 740")
        await soon(pg, "__digress.conv.ui.wspot && __digress.conv.ui.wspot.overview > 700")
        wy0 = await pg.evaluate("document.querySelector('.pane[data-tid=wiki] .wk-view').scrollTop")

        # Switching Wiki tabs preserves per-page scroll
        await pg.locator('.pane[data-tid=wiki] [data-wktab=details]').click(); await frames(pg, 3)
        wy_det = await pg.evaluate("document.querySelector('.pane[data-tid=wiki] .wk-view').scrollTop")
        await pg.locator('.pane[data-tid=wiki] [data-wktab=overview]').click(); await frames(pg, 3)
        wy_ov = await pg.evaluate("document.querySelector('.pane[data-tid=wiki] .wk-view').scrollTop")
        check('Wiki remembers vertical scroll per Markdown tab', wy_det <= 2 and abs(wy_ov - wy0) < 5, [wy0, wy_det, wy_ov])

        # Collapsing and expanding Wiki keeps its scroll
        await pg.locator('.pane[data-tid=wiki] [data-act=collapse]').click(); await frames(pg, 3)
        await pg.locator('.pane[data-tid=wiki].rail').click(); await frames(pg, 3)
        wy_exp = await pg.evaluate("document.querySelector('.pane[data-tid=wiki] .wk-view').scrollTop")
        check('collapsing and expanding Wiki preserves its vertical scroll', abs(wy_exp - wy0) < 5, [wy0, wy_exp])

        # Horizontal #panes scroll + Markdown Wiki scroll survive conversation switch and reload
        await pg.evaluate("document.querySelector('#panes').scrollLeft = 620")
        await soon(pg, "Array.isArray(__digress.conv.ui.pscroll) && Math.abs(__digress.conv.ui.pscroll[0] - 620) < 5")
        sl0 = await pg.evaluate("document.querySelector('#panes').scrollLeft")

        # Switch to c2 (which has 0 branches on main, but has a Wiki -> main's 0 branches is clickable!)
        await pg.locator('#clist [data-conv=c2]').click(); await pg.wait_for_function("__digress.conv.id === 'c2'"); await frames(pg, 3)
        check('conversation with Wiki and 0 branches still makes Main’s branch count clickable',
              await pg.locator('.pane[data-tid=main] [data-brlist=main]').count() == 1)
        await pg.locator('#clist [data-conv=c1]').click(); await pg.wait_for_function("__digress.conv.id === 'c1'"); await frames(pg, 5)
        sl_back = await pg.evaluate("document.querySelector('#panes').scrollLeft")
        wy_back = await pg.evaluate("document.querySelector('.pane[data-tid=wiki] .wk-view').scrollTop")
        check('switching conversations and returning restores pane strip scroll and Wiki scroll',
              abs(sl_back - sl0) < 5 and abs(wy_back - wy0) < 5, [sl0, sl_back, wy0, wy_back])

        # HTML Wiki page vertical scroll persists across conversation switch too
        await pg.locator('.pane[data-tid=wiki] [data-wktab=visual]').click()
        frame = pg.frame_locator('.pane[data-tid=wiki] iframe.wiki-frame')
        await frame.locator('.card').first.wait_for(state='visible'); await frames(pg, 3)
        await frame.locator('.card').nth(12).evaluate("() => window.scrollTo(0, 680)")
        await soon(pg, "__digress.conv.ui.wspot && __digress.conv.ui.wspot.visual > 600")
        hy0 = await frame.locator('body').evaluate("() => Math.round(window.scrollY)")
        await pg.locator('#clist [data-conv=c2]').click(); await pg.wait_for_function("__digress.conv.id === 'c2'"); await frames(pg, 3)
        await pg.locator('#clist [data-conv=c1]').click(); await pg.wait_for_function("__digress.conv.id === 'c1'"); await frames(pg, 5)
        frame = pg.frame_locator('.pane[data-tid=wiki] iframe.wiki-frame')
        await frame.locator('.card').first.wait_for(state='visible')
        ok_html = await soon(pg, "true")  # let iframe settle
        for _ in range(40):
            hy1 = await frame.locator('body').evaluate("() => Math.round(window.scrollY)")
            if abs(hy1 - hy0) < 10: break
            await frames(pg, 2)
        check('sandboxed HTML Wiki page restores vertical scroll across conversation switch', abs(hy1 - hy0) < 10, [hy0, hy1])

        # Survives full page reload
        await saved(pg, layout=True); await pg.reload(); await booted(pg); await pg.wait_for_selector('.pane[data-tid=wiki]'); await frames(pg, 5)
        sl_rel = await pg.evaluate("document.querySelector('#panes').scrollLeft")
        check('pane strip scroll survives full page reload', sl_rel > 200, sl_rel)

        check('no page errors', not errs, errs[:3])
        await b.close()
    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
