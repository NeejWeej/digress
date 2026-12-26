"""The sidebar with many conversations (fixed top + unified global scroll + docked resizable Branches).
  - Top controls stay fixed while the global zone (#sideGlobal) scrolls smoothly with no inner height caps.
  - Pinned, Folders, Conversations and Branches fold from their headings (remembered on this device).
  - Folding Branches hides #sideSplit and lets #sideGlobal expand to 100% of remaining space (no dead void).
  - Dragging #sideSplit resizes the docked Branches pane and persists across reload.
  - Opening a conversation far down the list brings its row into view inside #sideGlobal.
Asserts and exits non-zero."""
import asyncio, sys
from playwright.async_api import async_playwright
from common import launch_args, goto_app, booted, frames, OUT

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:300])
    if not ok: fails.append(name)

SEED = r"""
for (let i = 0; i < 60; i++) {
  const id = 'c' + String(i).padStart(3, '0'), t = Date.now() - i * 60000;
  localStorage.setItem('fakesrv:convs/' + id, JSON.stringify({id, title: 'Conversation number ' + i, created: t, updated: t, rev: 1,
    threads: {main: {id: 'main', parent: null, title: 'Main', colorIdx: 0}}, msgs: {}, order: {main: []}, nextColor: 1, pinned: i < 12}));
}
"""

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())
        pg = await b.new_page(viewport={'width': 1280, 'height': 800})
        errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.add_init_script("if(!sessionStorage.getItem('seeded')){sessionStorage.setItem('seeded','1');" + SEED + "}")
        await goto_app(pg); await booted(pg)
        await pg.wait_for_function("document.querySelectorAll('#clist .citem').length > 40"); await frames(pg)
        help_top = await pg.evaluate("document.getElementById('help').getBoundingClientRect().top")
        check('two-zone sidebar keeps How it works docked on screen', help_top < 800, help_top)
        check('the outer sidebar itself does not scroll', await pg.evaluate("(()=>{const s=document.getElementById('side');return s.scrollHeight-s.clientHeight})()") <= 2)
        check('global zone scrolls smoothly as one container without nested list caps', await pg.evaluate("(()=>{const g=document.getElementById('sideGlobal'),pl=document.getElementById('plist'),cl=document.getElementById('clist');return g.scrollHeight>g.clientHeight+100 && getComputedStyle(pl).maxHeight==='none' && getComputedStyle(cl).maxHeight==='none'})()"))
        # Scrolling #sideGlobal leaves top controls fixed in place
        top_before = await pg.evaluate("document.querySelector('.side-top').getBoundingClientRect().top")
        await pg.evaluate("document.getElementById('sideGlobal').scrollTop = 300"); await frames(pg)
        top_after = await pg.evaluate("document.querySelector('.side-top').getBoundingClientRect().top")
        check('top controls stay fixed when scrolling the global list', abs(top_before - top_after) < 1, (top_before, top_after))
        await pg.evaluate("document.getElementById('sideGlobal').scrollTop = 0"); await frames(pg)
        await pg.screenshot(path=OUT + '/side_fold_open.png')

        # Dragging #sideSplit resizes docked Branches height and persists
        br_h0 = await pg.evaluate("document.getElementById('branchWrap').getBoundingClientRect().height")
        sb = await pg.locator('#sideSplit').bounding_box()
        await pg.mouse.move(sb['x'] + sb['width'] / 2, sb['y'] + sb['height'] / 2)
        await pg.mouse.down()
        await pg.mouse.move(sb['x'] + sb['width'] / 2, sb['y'] - 80, steps=6)
        await pg.mouse.up(); await frames(pg)
        br_h1 = await pg.evaluate("document.getElementById('branchWrap').getBoundingClientRect().height")
        check('dragging #sideSplit resizes the docked Branches pane', br_h1 > br_h0 + 40, (br_h0, br_h1))

        # Folding Branches hides #sideSplit and lets #sideGlobal expand to use the full height (all 12 pinned items visible!)
        sg_h0 = await pg.evaluate("document.getElementById('sideGlobal').getBoundingClientRect().height")
        await pg.locator('#branchWrap .sfold').click(); await frames(pg)
        sg_h1 = await pg.evaluate("document.getElementById('sideGlobal').getBoundingClientRect().height")
        check('folding Branches hides #sideSplit and expands #sideGlobal into the freed space',
              await pg.locator('#sideSplit').is_hidden()
              and sg_h1 > sg_h0 + 150
              and not await pg.evaluate("Boolean(document.getElementById('tree').getClientRects().length)"),
              (sg_h0, sg_h1))
        await pg.locator('#branchWrap .sfold').click(); await frames(pg)
        check('unfolding Branches restores #sideSplit and tree',
              await pg.locator('#sideSplit').is_visible() and await pg.locator('#tree .mnode').first.is_visible())

        # one archived and one trashed conversation (added now: their headings take room in the open sidebar)
        await pg.evaluate("for (const [id, patch] of [['c015', {archived: true}], ['c016', {trashed: Date.now()}]]) { const k = 'fakesrv:convs/' + id, c = JSON.parse(localStorage.getItem(k)); localStorage.setItem(k, JSON.stringify(Object.assign(c, patch))) }")
        await pg.reload(); await booted(pg)
        await pg.wait_for_function("document.getElementById('archWrap').getClientRects().length && document.getElementById('trashWrap').getClientRects().length")
        br_reloaded = await pg.evaluate("document.getElementById('branchWrap').getBoundingClientRect().height")
        check('Branches resize height persists across reload', abs(br_reloaded - br_h1) < 6, (br_h1, br_reloaded))
        await pg.locator('#convWrap .sfold').click(); await pg.locator('#pinWrap .sfold').click(); await frames(pg)
        check('Conversations and Pinned fold', await pg.evaluate("[...document.querySelectorAll('#clist,#plist')].every(e=>!e.getClientRects().length)"))
        # Archive and Trash stay (they have items), right under the Conversations heading
        geo = await pg.evaluate("(()=>{const h=document.querySelector('#convWrap .sh').getBoundingClientRect(),r=id=>{const e=document.getElementById(id);return e.getClientRects().length?e.getBoundingClientRect():null};const a=r('archWrap'),t=r('trashWrap');return {h:h.bottom,a:a&&[a.top,a.bottom],t:t&&[t.top,t.bottom]}})()")
        check('Archive stays visible when Conversations is folded, just under its heading', geo['a'] and geo['a'][0] >= geo['h'] - 1 and geo['a'][0] < geo['h'] + 30, geo)
        check('…and Trash below Archive, not overlapping', geo['t'] and geo['a'] and geo['t'][0] >= geo['a'][1] - 1, geo)
        await pg.screenshot(path=OUT + '/side_fold_folded.png')
        await pg.reload(); await booted(pg); await frames(pg)
        check('folding is remembered', await pg.evaluate("document.getElementById('convWrap').classList.contains('folded')&&document.getElementById('pinWrap').classList.contains('folded')"))
        await pg.locator('#convWrap .sfold').click(); await frames(pg)
        check('unfolds again', await pg.locator('#clist .citem').first.is_visible())

        # open one far down: its row comes into view inside #sideGlobal
        await pg.evaluate("document.querySelector('#clist .citem[data-conv=c055]').click()")
        await pg.wait_for_function("__digress.conv && __digress.conv.id === 'c055'"); await frames(pg, 4)
        vis = await pg.evaluate("(()=>{const l=document.getElementById('sideGlobal').getBoundingClientRect(),r=document.querySelector('#clist .citem.cur').getBoundingClientRect();return r.top>=l.top-1&&r.bottom<=l.bottom+1})()")
        check('the open conversation’s row is in view inside #sideGlobal', vis)
        check('no page errors', not errs, errs[:3])
        await b.close()
    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
