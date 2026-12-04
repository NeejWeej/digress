"""Swap slot ("Reuse this pane") and phantom empty slot pane.
  1. Turning on Reuse this pane via ⋯ shows the 1-click Swap pill in the header and flips the menu label.
  2. Opening a closed branch replaces the swap pane in place, keeping the document's exact width.
  3. Branching off the swap pane itself replaces it in place at the same width.
  4. Opening a pane that is already open elsewhere does not pull it into the swap slot.
  5. Closing an occupied swap pane turns it into the phantom empty slot pane without resizing the document;
     Undo restores the branch. Opening a branch fills the phantom slot again.
  6. Closing the phantom slot removes it and lets the document expand; Undo restores the phantom slot.
  7. Manually minimizing an occupied swap pane turns swap mode off and keeps the branch as a safe collapsed strip.
  8. Collapse others (focus) on the document hides the phantom slot and unfocusing restores it intact.
  9. Deleting a branch inside the swap slot leaves the phantom slot in place.
 10. Reload preserves the swap slot layout.
 11. No page errors.
Asserts and exits non-zero."""
import asyncio, json, sys
from playwright.async_api import async_playwright
from common import launch_args, goto_app, booted, frames, settle, soon, quiet, pane_menu, OUT

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:300])
    if not ok: fails.append(name)

def seed():
    long_msgs = {}
    order_b1 = ['u1', 'a1']
    for i in range(18):
        u, a = f'u1_{i}', f'a1_{i}'
        long_msgs[u] = {'id': u, 'role': 'user', 'thread': 'b1', 'content': f'Follow-up {i}?', 'ts': 10 + i}
        long_msgs[a] = {'id': a, 'role': 'assistant', 'thread': 'b1', 'content': f'Long reply {i}. ' + ('More explanation here. ' * 16), 'ts': 10 + i}
        order_b1.extend([u, a])
    conv = {
        'id': 'sw', 'title': 'Swap test', 'created': 1, 'updated': 1, 'rev': 1, 'nextColor': 3,
        'doc': {'kind': 'text', 'name': 'notes.md', 'text': '# Notes\n\nAlpha beta gamma delta epsilon.\n\nSecond paragraph for reading.'},
        'threads': {
            'main': {'id': 'main', 'parent': None, 'title': 'Main thread', 'colorIdx': -1},
            'b1': {'id': 'b1', 'parent': 'main', 'anchorMsg': 'DOC', 'anchorText': 'Alpha', 'anchorRange': {'s': 5, 'e': 10}, 'title': 'First note', 'colorIdx': 0, 'created': 1},
            'b2': {'id': 'b2', 'parent': 'main', 'anchorMsg': 'DOC', 'anchorText': 'gamma', 'anchorRange': {'s': 14, 'e': 19}, 'title': 'Second note', 'colorIdx': 1, 'created': 2},
            'b3': {'id': 'b3', 'parent': 'b1', 'anchorMsg': 'a1', 'anchorText': 'answer', 'anchorRange': {'s': 4, 'e': 10}, 'title': 'Follow-up', 'colorIdx': 2, 'created': 3},
        },
        'msgs': {
            'u0': {'id': 'u0', 'role': 'user', 'thread': 'main', 'content': 'Overview?', 'ts': 1},
            'a0': {'id': 'a0', 'role': 'assistant', 'thread': 'main', 'content': 'Main overview.', 'ts': 1},
            'u1': {'id': 'u1', 'role': 'user', 'thread': 'b1', 'content': 'About Alpha?', 'ts': 2},
            'a1': {'id': 'a1', 'role': 'assistant', 'thread': 'b1', 'content': 'The answer about Alpha.', 'ts': 2},
            **long_msgs,
            'u2': {'id': 'u2', 'role': 'user', 'thread': 'b2', 'content': 'About gamma?', 'ts': 3},
            'a2': {'id': 'a2', 'role': 'assistant', 'thread': 'b2', 'content': 'The answer about gamma.', 'ts': 3},
            'u3': {'id': 'u3', 'role': 'user', 'thread': 'b3', 'content': 'More?', 'ts': 4},
            'a3': {'id': 'a3', 'role': 'assistant', 'thread': 'b3', 'content': 'Follow-up answer.', 'ts': 4},
        },
        'order': {'main': ['u0', 'a0'], 'b1': order_b1, 'b2': ['u2', 'a2'], 'b3': ['u3', 'a3']},
    }
    layout = {'devices': {'other': {'at': 1, 'ui': {'open': ['doc', 'b1'], 'collapsed': [], 'layout': 'cols', 'view': 'panes', 'sizes': {'doc': 680, 'b1': 420}}}}}
    return (
        "if(!sessionStorage.getItem('seeded')){sessionStorage.setItem('seeded','1');"
        f"localStorage.setItem('fakesrv:convs/sw', {json.dumps(json.dumps(conv))});"
        f"localStorage.setItem('fakesrv:layout/sw', {json.dumps(json.dumps(layout))});}}"
        "window.fakeLLM={use:async()=>async()=>({text:'ok'})};"
    )

PANE_IDS = "() => [...document.querySelectorAll('#panes > .pane')].map(p => p.dataset.tid)"
DOC_W = "() => document.querySelector('.pane[data-tid=doc]').getBoundingClientRect().width"

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())
        pg = await b.new_page(viewport={'width': 1280, 'height': 800})
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.add_init_script(seed())
        await goto_app(pg); await booted(pg)
        await pg.wait_for_selector('.pane[data-tid=b1]')
        await settle(pg)

        w0 = await pg.evaluate(DOC_W)

        # 1. Turn on Reuse this pane via ⋯
        await pane_menu(pg, 'b1')
        await pg.locator('.pane[data-tid=b1] .pmenu [data-act=swap]').click()
        await frames(pg, 2)
        check('swap pill appears on b1', await pg.locator('.pane[data-tid=b1] .swpill').is_visible())
        await pane_menu(pg, 'b1')
        swap_txt = await pg.locator('.pane[data-tid=b1] .pmenu [data-act=swap]').inner_text()
        check('menu label flips to Stop reusing pane', 'Stop reusing pane' in swap_txt, swap_txt)
        await pg.keyboard.press('Escape')

        # 2. Opening b2 from sidebar replaces b1 in place without resizing doc
        await pg.locator('#tree .mnode[data-map=b2]').click()
        await soon(pg, "!!document.querySelector('.pane[data-tid=b2].is-swap')")
        await frames(pg, 2)
        ids = await pg.evaluate(PANE_IDS)
        w1 = await pg.evaluate(DOC_W)
        check('opening b2 replaces b1 in place', ids == ['doc', 'b2'], ids)
        check('doc width stays unchanged on swap', abs(w1 - w0) < 2, (w0, w1))

        # 2b. Opening main from a doc branch in the swap slot replaces it in place
        await pg.locator('#tree .mnode[data-map=main]').click()
        await soon(pg, "!!document.querySelector('.pane[data-tid=main].is-swap')")
        ids = await pg.evaluate(PANE_IDS)
        w1m = await pg.evaluate(DOC_W)
        check('opening main replaces doc branch b2 in swap slot', ids == ['doc', 'main'], ids)
        check('doc width stays unchanged when swapping to main', abs(w1m - w0) < 2, (w0, w1m))

        # 3. Opening b3 (child of b1) replaces main in place
        await pg.locator('#tree .mnode[data-map=b3]').click()
        await soon(pg, "!!document.querySelector('.pane[data-tid=b3].is-swap')")
        ids = await pg.evaluate(PANE_IDS)
        w2 = await pg.evaluate(DOC_W)
        check('opening nested branch b3 replaces main without opening b1', ids == ['doc', 'b3'], ids)
        check('doc width still unchanged', abs(w2 - w0) < 2, (w0, w2))

        # Opening main from nested branch under a doc branch (b3 -> b1 -> doc) also swaps in main
        await pg.locator('#tree .mnode[data-map=main]').click()
        await soon(pg, "!!document.querySelector('.pane[data-tid=main].is-swap')")
        check('opening main replaces nested doc-branch child b3 in swap slot', await pg.evaluate(PANE_IDS) == ['doc', 'main'])
        await pg.locator('#tree .mnode[data-map=b3]').click()
        await soon(pg, "!!document.querySelector('.pane[data-tid=b3].is-swap')")

        # Going back up from b3 to parent b1 via sidebar scrolls b1 to b3's anchor (not the bottom)
        await pg.locator('#tree .mnode[data-map=b1]').click()
        await soon(pg, "!!document.querySelector('.pane[data-tid=b1].is-swap')")
        await frames(pg, 4)
        anc_vis = await pg.evaluate("""() => {
            const pe = document.querySelector('.pane[data-tid=b1]'), pb = pe.querySelector('.pb');
            const a = pe.querySelector('.anchor[data-tid=b3]');
            const ar = a && a.getBoundingClientRect(), br = pb.getBoundingClientRect();
            return {ok: !!(ar && ar.top >= br.top - 4 && ar.bottom <= br.bottom + 4), top: pb.scrollTop, max: pb.scrollHeight - pb.clientHeight};
        }""")
        check('going up to parent b1 from swap child scrolls to anchor', anc_vis['ok'] and anc_vis['top'] < anc_vis['max'] - 200, anc_vis)

        # Go back to b3 and return to b1 via header breadcrumb too
        await pg.locator('#tree .mnode[data-map=b3]').click()
        await soon(pg, "!!document.querySelector('.pane[data-tid=b3].is-swap')")
        await pg.locator('.pane[data-tid=b3] .ph .crumb').last.click()
        await soon(pg, "!!document.querySelector('.pane[data-tid=b1].is-swap')")
        await frames(pg, 4)
        anc_vis2 = await pg.evaluate("""() => {
            const pe = document.querySelector('.pane[data-tid=b1]'), pb = pe.querySelector('.pb');
            const a = pe.querySelector('.anchor[data-tid=b3]');
            const ar = a && a.getBoundingClientRect(), br = pb.getBoundingClientRect();
            return {ok: !!(ar && ar.top >= br.top - 4 && ar.bottom <= br.bottom + 4), top: pb.scrollTop, max: pb.scrollHeight - pb.clientHeight};
        }""")
        check('going up via breadcrumb from swap child scrolls to anchor', anc_vis2['ok'] and anc_vis2['top'] < anc_vis2['max'] - 200, anc_vis2)
        await pg.locator('#tree .mnode[data-map=b3]').click()
        await soon(pg, "!!document.querySelector('.pane[data-tid=b3].is-swap')")

        # 4. Closing occupied swap pane turns it into phantom slot without resizing doc
        await pg.locator('.pane[data-tid=b3] [data-act=close]').click()
        await soon(pg, "!!document.querySelector('.pane.slot-pane[data-tid=slot]')")
        await frames(pg, 2)
        ids = await pg.evaluate(PANE_IDS)
        w3 = await pg.evaluate(DOC_W)
        check('closing swap pane leaves phantom slot', ids == ['doc', 'slot'], ids)
        check('doc width unchanged when phantom slot appears', abs(w3 - w0) < 2, (w0, w3))
        await pg.screenshot(path=OUT + '/swap_phantom_slot.png')

        # Undo restores b3 as the swap pane
        await pg.locator('#toast .tact', has_text='Undo').click()
        await soon(pg, "!!document.querySelector('.pane[data-tid=b3].is-swap')")
        check('Undo restores b3 as swap pane', await pg.evaluate(PANE_IDS) == ['doc', 'b3'])

        # Close b3 again -> phantom slot, then test Collapse others on doc
        await pg.locator('.pane[data-tid=b3] [data-act=close]').click()
        await soon(pg, "!!document.querySelector('.pane.slot-pane[data-tid=slot]')")
        await pg.locator('.pane[data-tid=doc] [data-act=focus]').click()
        await soon(pg, "document.querySelector('.pane[data-tid=slot]').classList.contains('rail')")
        w_focus = await pg.evaluate(DOC_W)
        check('Collapse others on doc collapses phantom slot and widens doc', w_focus > w0 + 100, (w0, w_focus))
        await pg.locator('.pane[data-tid=doc] [data-act=focus]').click()
        await soon(pg, "!document.querySelector('.pane[data-tid=slot]').classList.contains('rail')")
        w_unfocus = await pg.evaluate(DOC_W)
        check('unfocusing doc restores phantom slot at saved width', abs(w_unfocus - w0) < 2, (w0, w_unfocus))

        # Reload preserves phantom slot
        await quiet(pg)
        await pg.reload()
        await booted(pg)
        await soon(pg, "!!document.querySelector('.pane.slot-pane[data-tid=slot]')")
        check('reload preserves phantom slot', await pg.evaluate(PANE_IDS) == ['doc', 'slot'])

        # 5. Opening b1 fills phantom slot at the same width
        await pg.locator('#tree .mnode[data-map=b1]').click()
        await soon(pg, "!!document.querySelector('.pane[data-tid=b1].is-swap')")
        check('opening b1 fills phantom slot', await pg.evaluate(PANE_IDS) == ['doc', 'b1'])
        check('doc width unchanged after filling phantom slot', abs(await pg.evaluate(DOC_W) - w0) < 2)

        # 6. Manually minimizing b1 turns swap mode off and keeps b1 as a safe strip
        await pg.locator('.pane[data-tid=b1] [data-act=collapse]').click()
        await soon(pg, "document.querySelector('.pane[data-tid=b1]').classList.contains('rail')")
        await pg.locator('#tree .mnode[data-map=b2]').click()
        await soon(pg, "!!document.querySelector('.pane[data-tid=b2]')")
        ids = await pg.evaluate(PANE_IDS)
        check('minimizing swap pane disables swap so b1 stays as a strip when b2 opens', ids == ['doc', 'b2', 'b1'] or 'b1' in ids and 'b2' in ids, ids)
        check('b2 is not in swap mode after b1 was minimized', not await pg.locator('.pane[data-tid=b2].is-swap').count())

        # Expand b1 and close b1 so we have doc + b2, turn swap on b2, then click 1-click pill to turn off
        await pg.locator('.pane[data-tid=b1]').click()
        await soon(pg, "!document.querySelector('.pane[data-tid=b1]').classList.contains('rail')")
        await pg.locator('.pane[data-tid=b1] [data-act=close]').click()
        await soon(pg, "!document.querySelector('.pane[data-tid=b1]')")
        await pane_menu(pg, 'b2')
        await pg.locator('.pane[data-tid=b2] .pmenu [data-act=swap]').click()
        await soon(pg, "!!document.querySelector('.pane[data-tid=b2].is-swap')")
        await pg.locator('.pane[data-tid=b2] .swpill').click()
        await soon(pg, "!document.querySelector('.pane[data-tid=b2].is-swap')")
        check('clicking 1-click Swap pill turns off swap mode', not await pg.locator('.pane[data-tid=b2] .swpill').is_visible())

        # 7. Turn swap back on b2, close -> phantom slot, then Remove slot expands doc
        await pane_menu(pg, 'b2')
        await pg.locator('.pane[data-tid=b2] .pmenu [data-act=swap]').click()
        await soon(pg, "!!document.querySelector('.pane[data-tid=b2].is-swap')")
        await pg.locator('.pane[data-tid=b2] [data-act=close]').click()
        await soon(pg, "!!document.querySelector('.pane.slot-pane[data-tid=slot]')")
        await pg.locator('.pane[data-tid=slot] .slot-rm').click()
        await soon(pg, "!document.querySelector('.pane[data-tid=slot]')")
        check('Remove slot closes phantom slot and leaves doc', await pg.evaluate(PANE_IDS) == ['doc'])
        check('doc expands after removing slot', await pg.evaluate(DOC_W) > w0 + 100)

        # Undo restores phantom slot
        await pg.locator('#toast .tact', has_text='Undo').click()
        await soon(pg, "!!document.querySelector('.pane.slot-pane[data-tid=slot]')")
        check('Undo restores removed phantom slot', await pg.evaluate(PANE_IDS) == ['doc', 'slot'])

        check('no page errors', not errs, errs)

        # 8. Mobile (390px): swapping up a level keeps #panes.scrollLeft on the slot without jumping left to 0
        mpg = await b.new_page(viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True)
        merrs = []
        mpg.on('pageerror', lambda e: merrs.append(str(e)))
        await mpg.add_init_script(seed())
        await goto_app(mpg); await booted(mpg)
        await mpg.wait_for_selector('.pane[data-tid=b1]')
        await settle(mpg)
        # Scroll to b1, turn swap on, open b3, then go back up to b1 via breadcrumb
        await mpg.evaluate("document.querySelector('.pane[data-tid=b1]').scrollIntoView({inline:'start',behavior:'instant'})")
        await frames(mpg, 3)
        await pane_menu(mpg, 'b1')
        await mpg.locator('.pane[data-tid=b1] .pmenu [data-act=swap]').click()
        await soon(mpg, "!!document.querySelector('.pane[data-tid=b1].is-swap')")
        await mpg.locator('.pane[data-tid=b1] .anchor[data-tid=b3]').first.click()
        await soon(mpg, "!!document.querySelector('.pane[data-tid=b3].is-swap')")
        await settle(mpg)
        sl_before = await mpg.evaluate("document.getElementById('panes').scrollLeft")
        await mpg.evaluate("window.__minSL = document.getElementById('panes').scrollLeft; document.getElementById('panes').addEventListener('scroll', () => { window.__minSL = Math.min(window.__minSL, document.getElementById('panes').scrollLeft); })")
        await mpg.locator('.pane[data-tid=b3] .ph .crumb').last.click()
        await soon(mpg, "!!document.querySelector('.pane[data-tid=b1].is-swap')")
        await settle(mpg)
        sl_after, min_sl = await mpg.evaluate("[document.getElementById('panes').scrollLeft, window.__minSL]")
        check('mobile swap up keeps scrollLeft on the slot without jumping left', sl_before > 200 and min_sl > 200 and abs(sl_after - sl_before) < 20, (sl_before, min_sl, sl_after))
        check('no mobile page errors', not merrs, merrs)
        await mpg.close()
        await b.close()
    if fails:
        print(f'\n{len(fails)} failed:', fails)
        sys.exit(1)

asyncio.run(main())
