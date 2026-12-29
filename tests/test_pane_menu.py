"""Pane headers: the ⋯ menu and the layout of the header's controls.
  1. Desktop: in each header the window controls (collapse, collapse others, close) come after the tools and close is
     last; in a ~480px pane tools and window controls share a row. A branch's ⋯ menu lists Takeaway, Export or share,
     Pin branch, a separator, then Delete branch (last, red); main's lists Flashcards, Export or share, Pin
     conversation. Every row has a title, a description line and a non-empty tooltip.
  2. Choosing a row does it and closes the menu (Takeaway opens the bar, Pin flips the label). A click elsewhere closes
     it. Esc closes only the menu, focus returns to ⋯, and with "Collapse others" on, that Esc leaves the other panes
     collapsed (a second Esc brings them back).
  3. ✕ always offers Undo, which brings the pane back. With a branch still open under it, the toast also offers
     "Close them too" (first), and Undo still brings back the closed pane.
  4. Phone (390px, touch): the window controls sit on the title's row and the tools on the row under it; tapping ⋯ opens
     the menu inside the pane, on top.
  5. A text document on a phone: its ⋯ holds "New conversation from this document" (hidden until opened), and a
     Markdown document with a wide table, long code lines, an indented code block, a 900px div, a long formula and a wide
     image never scrolls the pane sideways.
  6. Phone, Columns: the panes row has a soft horizontal scroll snap (not at desktop widths); a wheel scroll that ends
     near a pane settles on it and one that ends midway stays put.
  7. No page errors.
Asserts and exits non-zero."""
import asyncio, base64, json, sys
from playwright.async_api import async_playwright
from common import launch_args, goto_app, booted, frames, settle, soon, steady, pane_menu, conv_menu, OUT, BROWSER

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:300])
    if not ok: fails.append(name)

def seed(opened, doc=None, three=False, cid='pm', wiki=None, share_sync=None):
    """A conversation with main, a branch b1 and (always defined) a branch b2 of b1; `opened` is the open panes."""
    conv = {'id': cid, 'title': 'Menu', 'created': 1, 'updated': 1, 'rev': 1, 'nextColor': 2,
        'threads': {'main': {'id': 'main', 'parent': None, 'title': 'Main thread', 'colorIdx': -1},
            'b1': {'id': 'b1', 'parent': 'main', 'anchorMsg': 'a1', 'anchorText': 'Fine', 'anchorRange': {'s': 0, 'e': 4}, 'title': 'A branch', 'colorIdx': 0, 'created': 1},
            'b2': {'id': 'b2', 'parent': 'b1', 'anchorMsg': 'a2', 'anchorText': 'marks', 'anchorRange': {'s': 3, 'e': 8}, 'title': 'Under it', 'colorIdx': 1, 'created': 1}},
        'msgs': {'u1': {'id': 'u1', 'role': 'user', 'thread': 'main', 'content': 'Hi', 'ts': 1}, 'a1': {'id': 'a1', 'role': 'assistant', 'thread': 'main', 'content': 'Fine, thanks.', 'ts': 1},
            'u2': {'id': 'u2', 'role': 'user', 'thread': 'b1', 'content': 'Why?', 'ts': 1}, 'a2': {'id': 'a2', 'role': 'assistant', 'thread': 'b1', 'content': 'It marks the spot.', 'ts': 1},
            'u3': {'id': 'u3', 'role': 'user', 'thread': 'b2', 'content': 'Which?', 'ts': 1}, 'a3': {'id': 'a3', 'role': 'assistant', 'thread': 'b2', 'content': 'That one.', 'ts': 1}},
        'order': {'main': ['u1', 'a1'], 'b1': ['u2', 'a2'], 'b2': ['u3', 'a3']}}
    if doc: conv['doc'] = doc
    if wiki: conv['wiki'] = wiki
    layout = {'devices': {'other': {'at': 1, 'ui': {'open': opened, 'collapsed': [], 'layout': 'cols', 'view': 'panes', 'sizes': {}}}}}
    extra = f"localStorage.setItem('fakesrv:share_sync/{cid}', {json.dumps(json.dumps(share_sync))});" if share_sync else ''
    return ("if(!sessionStorage.getItem('seeded')){sessionStorage.setItem('seeded','1');"
            f"localStorage.setItem('fakesrv:convs/{cid}', {json.dumps(json.dumps(conv))});localStorage.setItem('fakesrv:layout/{cid}', {json.dumps(json.dumps(layout))});{extra}}}"
            "window.fakeLLM={use:async()=>async()=>({text:'ok'})};")

WIDE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="1400" height="40"><rect width="1400" height="40" fill="#39c"/></svg>'
MD = "\n\n".join([
    "# Wide things",
    "Intro paragraph so there is text to read.",
    "| " + " | ".join(f"column number {i}" for i in range(14)) + " |\n| " + " | ".join("---" for _ in range(14)) + " |\n| " + " | ".join(f"value-{i}-long-cell" for i in range(14)) + " |",
    "```\n" + "const veryLongLine = '" + "x" * 300 + "';\n```",
    "    indented code " + "y" * 260,
    '<div style="width:900px;background:#eee">A div that insists on being 900px wide.</div>',
    "$$" + " + ".join(f"a_{{{i}}}x^{{{i}}}" for i in range(40)) + "$$",
    f"![wide](data:image/svg+xml;base64,{base64.b64encode(WIDE_SVG.encode()).decode()})",
    "The end of the document.",
])

BOXES = """(tid) => { const q = s => document.querySelector(`.pane[data-tid="${tid}"] ${s}`), r = e => { const b = e.getBoundingClientRect(); return {x: b.x, y: b.y, w: b.width, h: b.height, cy: b.y + b.height / 2, r: b.right, b: b.bottom} };
  const ph = q('.ph'), t = q('.ph-title'), act = q('.ph-act'), win = q('.ph-win');
  return {title: r(t), act: r(act), win: r(win), close: r(q('[data-act=close]')), pane: r(q('.ph')), buttons: [...ph.querySelectorAll(':scope > .ph-win > button')].map(b => b.dataset.act)} }"""
ROWS = """(tid) => [...document.querySelectorAll(tid === 'top' ? '#convMenu > *' : `.pane[data-tid="${tid}"] .ph .pmenu > *`)].filter(e => e.getClientRects().length).map(e => ({tag: e.tagName, cls: e.className, act: e.dataset.act || e.dataset.wkact || (e.hasAttribute('data-delb') ? 'delb' : ''), b: (e.querySelector('b') || {}).textContent || '', small: (e.querySelector('small') || {}).textContent || '', text: e.textContent.trim(), title: e.getAttribute('title') || ''}))"""

async def stable_scroll(pg, expr="document.getElementById('panes').scrollLeft"):
    """Wait until the value stops changing for a few frames; return it."""
    last = [None, 0]
    for _ in range(200):
        v = await pg.evaluate(expr); await frames(pg, 2)
        last = [v, last[1] + 1 if v == last[0] else 0]
        if last[1] >= 8: return v
    return last[0]

async def open_page(b, w, h, sd, touch=False, **kw):
    pg = await b.new_page(viewport={'width': w, 'height': h}, has_touch=touch, is_mobile=touch, **kw)
    pg.errs = []; pg.on('pageerror', lambda e: pg.errs.append(str(e)))
    await pg.add_init_script(sd)
    await goto_app(pg); await booted(pg); await pg.wait_for_selector('.pane[data-tid=main]')
    return pg

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args()); allerrs = []

        # ---- 1. desktop: header order and the menu's rows
        pg = await open_page(b, 1280, 800, seed(['main', 'b1'])); await pg.wait_for_selector('.pane[data-tid=b1]'); await frames(pg, 3)
        for tid in ('main', 'b1'):
            bx = await pg.evaluate(BOXES, tid)
            check(f'{tid}: the window controls come after the tools', bx['win']['x'] >= bx['act']['r'] - 1 or abs(bx['win']['cy'] - bx['act']['cy']) > 4 and bx['win']['x'] >= bx['act']['x'], bx)
            check(f'{tid}: close is the last button in the header', bx['buttons'][-1] == 'close', bx['buttons'])
        bw = await pg.evaluate("document.querySelector('.pane[data-tid=b1]').getBoundingClientRect().width")
        bx = await pg.evaluate(BOXES, 'b1')
        check(f'a {bw:.0f}px pane: the tools and the window controls are on one row', abs(bx['win']['cy'] - bx['act']['cy']) < 4, [bx['win']['cy'], bx['act']['cy'], bw])
        # a pane that wide is the same width as the others in the row; make one ~480px to be sure
        await pg.evaluate("document.querySelector('.pane[data-tid=b1]').style.flex = '0 0 480px'"); await frames(pg, 3)
        bx = await pg.evaluate(BOXES, 'b1')
        check('a 480px pane: the tools and the window controls are on one row', abs(bx['win']['cy'] - bx['act']['cy']) < 4, [bx['win']['cy'], bx['act']['cy']])
        # across intermediate widths (with and without .hasprev), window controls stay pinned to the top-right of the title row
        sweep = []
        for has_prev in (False, True):
            await pg.evaluate(f"document.querySelector('.pane[data-tid=b1]').classList.toggle('hasprev', {'true' if has_prev else 'false'})")
            for w in (380, 425, 450, 470, 480, 520):
                await pg.evaluate(f"document.querySelector('.pane[data-tid=b1]').style.flex = '0 0 {w}px'"); await frames(pg, 2)
                b2 = await pg.evaluate(BOXES, 'b1')
                on_title_row = b2['title']['y'] - 4 <= b2['win']['cy'] <= b2['title']['b'] + 4
                at_right = abs(b2['pane']['r'] - b2['win']['r']) <= 16
                above_or_same = b2['win']['cy'] <= b2['act']['cy'] + 4
                if not (on_title_row and at_right and above_or_same):
                    sweep.append((has_prev, w, b2))
        await pg.evaluate("const p = document.querySelector('.pane[data-tid=b1]'); p.classList.remove('hasprev'); p.style.flex = ''"); await frames(pg, 2)
        check('every pane width (380–520px, with/without hasprev) keeps window controls pinned top-right', not sweep, sweep[:2])
        icons = await pg.evaluate("""() => { const p = document.querySelector('.pane[data-tid=b1]');
          const c = p.querySelector('[data-act=collapse] path'), m = p.querySelector('[data-act=zout] path'), z = p.querySelector('.pzoom');
          return {collapse: c && c.getAttribute('d'), minus: m && m.getAttribute('d'), border: parseFloat(getComputedStyle(z).borderTopWidth) || 0,
            zSvg: p.querySelector('.pzoom .ib svg').getBoundingClientRect().width, winSvg: p.querySelector('.ph-win .ib svg').getBoundingClientRect().width} }""")
        check('collapse icon differs from zoom minus, and zoom is a compact bordered pill',
              icons['collapse'] and icons['minus'] and icons['collapse'] != icons['minus'] and icons['border'] > 0 and icons['zSvg'] < icons['winSvg'], icons)
        menu = await pane_menu(pg, 'b1')
        rows = await pg.evaluate(ROWS, 'b1')
        acts = [r['act'] or r['cls'] for r in rows]
        check('a branch’s menu: Takeaway, Fold into Wiki, Promote or move, Export or share, Reuse this pane, Mark branch, Pin branch, separator, Delete branch', [r['act'] for r in rows if r['tag'] == 'BUTTON'] == ['take', 'foldwiki', 'promote', 'export', 'swap', 'markbranch', 'pin', 'delb'] and 'pmsep' in rows[-2]['cls'], rows)
        check('…Delete branch is last and red', rows[-1]['act'] == 'delb' and 'dz' in rows[-1]['cls'].split(), rows[-1])
        check('…every row has a title, a description and a tooltip', all(r['b'] and r['small'] and r['title'] for r in rows if r['tag'] == 'BUTTON'), rows)
        titles = [r['b'] for r in rows if r['tag'] == 'BUTTON']
        check('…the titles read Takeaway, Fold into Wiki, Promote or move, Export or share, Reuse this pane, Mark branch, Pin branch, Delete branch', titles == ['Takeaway', 'Fold into Wiki', 'Promote or move', 'Export or share', 'Reuse this pane', 'Mark branch', 'Pin branch', 'Delete branch'], titles)
        await pg.screenshot(path=OUT + '/pane_menu_branch.png')
        await pg.keyboard.press('Escape')
        await pane_menu(pg, 'main')
        rows = await pg.evaluate(ROWS, 'main'); titles = [r['b'] for r in rows if r['tag'] == 'BUTTON']
        check('main’s menu holds only pane-specific items (Reuse this pane)', titles == ['Reuse this pane'], rows)
        check('…with a description and a tooltip each', all(r['small'] and r['title'] for r in rows if r['tag'] == 'BUTTON'), rows)
        await pg.screenshot(path=OUT + '/pane_menu_main.png')
        await pg.keyboard.press('Escape')

        # ---- 2. choosing, clicking away, Esc
        await pane_menu(pg, 'b1')
        await pg.locator('.pane[data-tid=b1] .ph [data-act=take]').click()
        check('Takeaway: the takeaway bar opens', await soon(pg, "!!document.querySelector('.pane[data-tid=b1] .tk.show')"))
        check('…and the menu closed', await pg.locator('.pane[data-tid=b1] .pmenu.open').count() == 0)
        await pg.keyboard.press('Escape'); await frames(pg, 2)
        await pane_menu(pg, 'b1')
        pin = pg.locator('.pane[data-tid=b1] .ph [data-act=pin]')
        await pin.click()
        check('Pin: the menu closed', await pg.locator('.pane[data-tid=b1] .pmenu.open').count() == 0)
        await pane_menu(pg, 'b1')
        check('…and the row now says Unpin branch', 'Unpin branch' in await pin.inner_text(), await pin.inner_text())
        await pin.click()
        await pane_menu(pg, 'b1')
        check('…and again brings it back to Pin branch', 'Pin branch' in await pin.inner_text() and 'Unpin' not in await pin.inner_text(), await pin.inner_text())
        await pg.mouse.click(700, 600)   # on the pane's body
        check('a click elsewhere closes the menu', await soon(pg, "!document.querySelector('.pmenu.open')"))
        await pane_menu(pg, 'b1')
        await pg.keyboard.press('Escape')
        check('Esc closes the menu', await soon(pg, "!document.querySelector('.pmenu.open')"))
        check('…and focus is back on ⋯', await pg.evaluate("document.activeElement && document.activeElement.dataset.act") == 'pmenu')
        # with "Collapse others" on, the same Esc must not also bring the others back
        await pg.locator('.pane[data-tid=b1] [data-act=focus]').click(); await frames(pg, 3)
        check('setup: Collapse others folded the other panes', await soon(pg, "document.querySelectorAll('.pane.rail').length >= 1"))
        n_rail = await pg.locator('.pane.rail').count()
        await pane_menu(pg, 'b1')
        await pg.keyboard.press('Escape'); await frames(pg, 3)
        check('Esc closes the menu but leaves the other panes collapsed', await pg.locator('.pmenu.open').count() == 0 and await pg.locator('.pane.rail').count() == n_rail, [await pg.locator('.pane.rail').count(), n_rail])
        await pg.keyboard.press('Escape')
        check('a second Esc brings the other panes back', await soon(pg, "document.querySelectorAll('.pane.rail').length === 0"))
        check('no page errors (desktop)', not pg.errs, pg.errs[:3]); allerrs += pg.errs
        await pg.close()

        # ---- 3. close + Undo
        pg = await open_page(b, 1280, 800, seed(['main', 'b1']))
        await pg.wait_for_selector('.pane[data-tid=b1]')
        await pg.locator('.pane[data-tid=b1] [data-act=close]').click()
        check('✕: the pane is gone', await soon(pg, "!document.querySelector('.pane[data-tid=b1]')"))
        acts = await pg.locator('#toast.show .tact').all_inner_texts()
        check('…and the toast offers just Undo', acts == ['Undo'], acts)
        await pg.screenshot(path=OUT + '/pane_menu_undo.png')
        await pg.locator('#toast .tact').click()
        check('Undo brings the pane back', await soon(pg, "!!document.querySelector('.pane[data-tid=b1]')"))
        await pg.close()
        pg = await open_page(b, 1280, 800, seed(['main', 'b1', 'b2']))
        await pg.wait_for_selector('.pane[data-tid=b2]')
        await pg.locator('.pane[data-tid=b1] [data-act=close]').click()
        await soon(pg, "!document.querySelector('.pane[data-tid=b1]')")
        acts = await pg.locator('#toast.show .tact').all_inner_texts()
        check('a branch still open under it: the toast offers "Close them too", then Undo', acts == ['Close them too', 'Undo'], acts)
        check('…the branch under it stays open meanwhile', await pg.locator('.pane[data-tid=b2]').count() == 1)
        await pg.locator('#toast .tact', has_text='Undo').click()
        check('Undo brings back the closed pane', await soon(pg, "!!document.querySelector('.pane[data-tid=b1]')"))
        check('…and the one under it is still there', await pg.locator('.pane[data-tid=b2]').count() == 1)
        check('no page errors (close)', not pg.errs, pg.errs[:3]); allerrs += pg.errs
        await pg.close()

        # ---- 4. phone: the header's rows and the menu on top
        pg = await open_page(b, 390, 844, seed(['main', 'b1']), touch=True); await pg.wait_for_selector('.pane[data-tid=b1]')
        await pg.evaluate("document.querySelector('.pane[data-tid=b1]').scrollIntoView({inline: 'start'})"); await stable_scroll(pg)
        bx = await pg.evaluate(BOXES, 'b1')
        check('phone: the window controls are on the title’s row', bx['title']['y'] - 2 <= bx['win']['cy'] <= bx['title']['b'] + 2, bx)
        check('…and the tools are on the row under it', bx['act']['y'] >= bx['win']['b'] - 2 and bx['act']['cy'] > bx['win']['cy'] + 6, bx)
        await pg.locator('.pane[data-tid=b1] .ph [data-act=pmenu]').tap()
        await pg.locator('.pane[data-tid=b1] .pmenu.open').wait_for(state='visible')
        await frames(pg, 3)
        geo = await pg.evaluate("""() => { const pane = document.querySelector('.pane[data-tid=b1]'), m = pane.querySelector('.pmenu'), pr = pane.getBoundingClientRect(), mr = m.getBoundingClientRect();
          const top = [...m.querySelectorAll('.pmi')].filter(r => r.getClientRects().length).map(r => { const b = r.getBoundingClientRect(), e = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2); return !!e && r.contains(e) });
          return {pl: pr.left, pr: pr.right, ml: mr.left, mr: mr.right, top, vw: innerWidth} }""")
        check('phone: the menu is inside the pane, side to side', geo['ml'] >= geo['pl'] - 1 and geo['mr'] <= geo['pr'] + 1 and geo['ml'] >= -1 and geo['mr'] <= geo['vw'] + 1, geo)
        check('…and on top: the middle of every row hits that row', geo['top'] and all(geo['top']), geo['top'])
        await pg.screenshot(path=OUT + '/pane_menu_phone.png')
        await pg.close()

        # ---- 5. a text document on a phone
        doc = {'kind': 'text', 'name': 'notes.md', 'text': MD}
        pg = await open_page(b, 390, 844, seed(['doc', 'main', 'b1'], doc=doc), touch=True)
        await pg.wait_for_selector('.pane[data-tid=doc] .docbody table'); await pg.wait_for_function("(() => { const i = document.querySelector('.pane[data-tid=doc] .docbody img'); return !i || i.complete })()"); await frames(pg, 4)
        nf = pg.locator('.pane[data-tid=doc] .ph [data-act=newfromdoc]')
        check('the document’s “new conversation” action is in its ⋯ menu', await nf.count() == 1 and await nf.evaluate("e => !!e.closest('.pmenu')"))
        check('…hidden until the menu opens', not await nf.is_visible())
        await pg.locator('.pane[data-tid=doc] .ph [data-act=pmenu]').tap()
        check('…and shown once it is open', await soon(pg, "(() => { const e = document.querySelector('.pane[data-tid=doc] [data-act=newfromdoc]'); return e.getClientRects().length > 0 })()"))
        await pg.keyboard.press('Escape')
        m = await pg.evaluate("""() => { const pb = document.querySelector('.pane[data-tid=doc] .pb'), cs = e => getComputedStyle(e);
          const pre = [...pb.querySelectorAll('pre')], tab = [...pb.querySelectorAll('table')];
          return {sw: pb.scrollWidth, cw: pb.clientWidth, pre: pre.map(e => cs(e).overflowX), tab: tab.map(e => [cs(e).overflowX, e.parentElement && cs(e.parentElement).overflowX]),
            div: [...pb.querySelectorAll('div[style*=width]')].map(e => e.getBoundingClientRect().width), img: [...pb.querySelectorAll('img')].map(e => e.getBoundingClientRect().width),
            katex: pb.querySelectorAll('.katex-display, .math, mjx-container').length} }""")
        check('the document pane never scrolls sideways (scrollWidth <= clientWidth)', m['sw'] <= m['cw'] + 1, m)
        check('…preformatted blocks scroll within themselves (overflow-x auto)', len(m['pre']) >= 2 and all(o in ('auto', 'scroll') for o in m['pre']), m['pre'])
        check('…and so do tables (itself or its wrapper)', len(m['tab']) >= 1 and all(t[0] in ('auto', 'scroll') or t[1] in ('auto', 'scroll') for t in m['tab']), m['tab'])
        check('…the wide image and the 900px div fit', all(w <= m['cw'] + 1 for w in m['img'] + m['div']), m)
        await pg.screenshot(path=OUT + '/pane_menu_doc_phone.png')
        check('no page errors (document)', not pg.errs, pg.errs[:3]); allerrs += pg.errs
        await pg.close()

        # ---- 6. the soft snap
        pg = await open_page(b, 390, 844, seed(['main', 'b1', 'b2']), touch=True); await pg.wait_for_selector('.pane[data-tid=b2]')
        snap = await pg.evaluate("getComputedStyle(document.getElementById('panes')).scrollSnapType")
        check('phone, Columns: the panes row snaps softly on x', 'x' in snap and 'mandatory' not in snap and snap != 'none', snap)   # proximity is the default, so Chrome prints just 'x'
        await pg.close()
        pg = await open_page(b, 1280, 800, seed(['main', 'b1', 'b2']))
        snap = await pg.evaluate("getComputedStyle(document.getElementById('panes')).scrollSnapType")
        check('desktop: no scroll snap', snap == 'none', snap)
        await pg.close()
        if BROWSER == 'chromium':
            pg = await open_page(b, 390, 844, seed(['main', 'b1', 'b2']), touch=True); await pg.wait_for_selector('.pane[data-tid=b2]')
            await pg.evaluate("document.getElementById('panes').scrollLeft = 0"); await stable_scroll(pg)
            info = await pg.evaluate("""() => { const P = document.getElementById('panes'), pr = P.getBoundingClientRect(), pad = parseFloat(getComputedStyle(P).scrollPaddingLeft) || 0;
              return {max: P.scrollWidth - P.clientWidth, lefts: [...P.querySelectorAll(':scope > .pane:not(.rail)')].map(e => e.getBoundingClientRect().left - pr.left + P.scrollLeft - pad)} }""")
            pane2 = info['lefts'][1]
            await pg.mouse.move(195, 500)
            await pg.mouse.wheel(pane2 - 25, 0)   # most of the way to the second pane: it should be pulled the rest of the way
            v = await stable_scroll(pg)
            check('a wheel scroll ending near a pane settles on it', abs(v - min(pane2, info['max'])) <= 2, [v, pane2, info])
            await pg.evaluate("document.getElementById('panes').scrollLeft = 0"); await stable_scroll(pg)
            await pg.mouse.wheel(pane2 / 2 - 10, 0)   # about halfway: out of the snap's reach
            v = await stable_scroll(pg)
            check('a wheel scroll ending midway stays put', abs(v - (pane2 / 2 - 10)) <= 2, [v, pane2])
            await pg.close()
        else:
            print('skip wheel snap (Chromium only)')

        # ---- 7. conversation-wide menu in top bar (#convMore -> #convMenu) vs pane-only menus + max-height scrolling
        wiki_data = {'title': 'Study Wiki', 'order': ['intro'], 'pages': {'intro': {'id': 'intro', 'title': 'Overview', 'kind': 'md', 'content': '# Overview\nNotes.'}}}
        sync_rec = {'shareId': 'sh1', 'key': 'k1', 'syncedAt': 1700000000000}
        pg = await open_page(b, 1280, 800, seed(['doc', 'main', 'wiki'], doc={'kind': 'text', 'name': 'notes.md', 'text': '# Notes\nHello.'}, cid='cshare-pm', wiki=wiki_data, share_sync=sync_rec))
        await pg.wait_for_selector('.pane[data-tid=doc]')
        await pg.wait_for_selector('.pane[data-tid=wiki]')
        await soon(pg, "!document.querySelector('#convMenu [data-act=checkupdate]').classList.contains('off')")
        conv_acts = {'wiki', 'cards', 'paths', 'export', 'checkupdate', 'pin', 'mark', 'delconv'}
        # pane menus on main, doc, and wiki hold only their own pane-specific actions
        for tid, expected in (('main', ['restart', 'swap']), ('doc', ['newfromdoc']), ('wiki', ['askwiki', 'catchup', 'newwin', 'delpage', 'delwiki'])):
            await pane_menu(pg, tid)
            rows = await pg.evaluate(ROWS, tid)
            acts = [r['act'] for r in rows if r['tag'] == 'BUTTON']
            check(f'{tid}’s ⋯ menu stays pane-only ({expected})', acts == expected and not (set(acts) & conv_acts), acts)
            await pg.keyboard.press('Escape')
        # top-bar conversation menu right next to #cTitle holds all conversation-wide actions
        await conv_menu(pg)
        top_rows = await pg.evaluate(ROWS, 'top')
        top_acts = [r['act'] for r in top_rows if r['tag'] == 'BUTTON']
        check('top-bar #convMenu exposes all conversation-wide actions', top_acts == ['wiki', 'cards', 'paths', 'export', 'checkupdate', 'pin', 'mark', 'delconv'], top_acts)
        check('…every row has a title, description and tooltip', all(r['b'] and r['small'] and r['title'] for r in top_rows if r['tag'] == 'BUTTON'), top_rows)
        await pg.keyboard.press('Escape')
        check('Esc closes #convMenu and returns focus to #convMore', await soon(pg, "!document.querySelector('#convMenu.open')") and await pg.evaluate("document.activeElement && document.activeElement.id") == 'convMore')
        # pinning & unpinning from #convMenu updates conv.pinned and flips the label
        await conv_menu(pg)
        await pg.locator('#convMenu [data-act=pin]').click()
        check('Pin from #convMenu pins the conversation', await soon(pg, "!!__digress.conv.pinned"))
        check('…and updates its label to Unpin conversation', await pg.evaluate("document.querySelector('#convMenu [data-act=pin] b')?.textContent") == 'Unpin conversation')
        await conv_menu(pg)
        await pg.locator('#convMenu [data-act=pin]').click()
        check('Unpin from #convMenu unpins the conversation', await soon(pg, "!__digress.conv.pinned"))
        check('…and flips its label back to Pin conversation', await pg.evaluate("document.querySelector('#convMenu [data-act=pin] b')?.textContent") == 'Pin conversation')
        # marking & unmarking from #convMenu updates conv.marked and flips the label
        await conv_menu(pg)
        await pg.locator('#convMenu [data-act=mark]').click()
        check('Mark from #convMenu marks the conversation', await soon(pg, "!!__digress.conv.marked"))
        check('…and updates its label to Remove mark', await pg.evaluate("document.querySelector('#convMenu [data-act=mark] b')?.textContent") == 'Remove mark')
        await conv_menu(pg)
        await pg.locator('#convMenu [data-act=mark]').click()
        check('Remove mark from #convMenu unmarks the conversation', await soon(pg, "!__digress.conv.marked"))
        check('…and flips its label back to Mark conversation', await pg.evaluate("document.querySelector('#convMenu [data-act=mark] b')?.textContent") == 'Mark conversation')
        # max-height cap + scroll on a short viewport so tall menus never clip inside the pane
        await pg.set_viewport_size({'width': 1280, 'height': 260}); await frames(pg, 3)
        await pane_menu(pg, 'wiki')
        fit = await pg.evaluate("""() => {
          const p = document.querySelector('.pane[data-tid=wiki]'), m = p.querySelector('.pmenu');
          const pr = p.getBoundingClientRect(), mr = m.getBoundingClientRect();
          return {mrB: mr.bottom, prB: pr.bottom, ih: innerHeight, sh: m.scrollHeight, ch: m.clientHeight, oy: getComputedStyle(m).overflowY};
        }""")
        check('short pane: tall .pmenu caps max-height within pane and scrolls', fit['mrB'] <= fit['prB'] + 1 and fit['mrB'] <= fit['ih'] + 1 and fit['sh'] > fit['ch'] and fit['oy'] in ('auto', 'scroll'), fit)
        await pg.keyboard.press('Escape')
        # Move to trash from #convMenu trashes the open conversation; when reopened from Trash, the row becomes Delete for good
        await pg.set_viewport_size({'width': 1280, 'height': 800}); await frames(pg, 2)
        await conv_menu(pg)
        await pg.locator('#convMenu [data-act=delconv]').click()
        check('Move to trash from #convMenu trashes the conversation and switches away',
              await soon(pg, "() => __digress.conv && __digress.conv.id !== 'cshare-pm' && !!__digress.convList.find(c => c.id === 'cshare-pm' && c.trashed)"))
        await pg.locator('#trashToggle').click()
        await pg.locator('#xlist .citem[data-conv="cshare-pm"]').click()
        await soon(pg, "() => __digress.conv && __digress.conv.id === 'cshare-pm' && !!__digress.conv.trashed")
        await conv_menu(pg)
        check('in a trashed conversation, #convMenu offers Delete for good',
              await pg.evaluate("document.querySelector('#convMenu [data-act=delconv] b')?.textContent") == 'Delete for good')
        await pg.locator('#convMenu [data-act=delconv]').click()
        await pg.locator('#modal.show').wait_for()
        check('…and clicking Delete for good opens the confirmation modal',
              'Delete for good' in await pg.locator('#mTitle').text_content())
        await pg.locator('#mOk').click()
        check('…confirming deletes the conversation permanently',
              await soon(pg, "() => !__digress.convList.some(c => c.id === 'cshare-pm')"))
        check('no page errors (conversation menu)', not pg.errs, pg.errs[:3]); allerrs += pg.errs
        await pg.close()

        check('no page errors', not allerrs, allerrs[:3])
        await b.close()
    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
