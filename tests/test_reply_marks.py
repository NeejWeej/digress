"""Persistent question and section marks with header .pmk button and vertical #marksPop popover.
  - Every user question gets a symmetric mark button in .uact (no .mfoot whole-reply mark button),
    and sectioned assistant replies (3+ headings) mark individual headings via heading .sec-mk or
    outline .sec-omk without folding the heading, adding zero DOM text inside .body so textWalker
    offsets stay invariant.
  - When a thread has 1+ marks, a subtle .pmk ribbon+count button appears in .pjump (and in
    expanded Canvas card .ch) opening #marksPop consistently even for 1 mark, with readable 2-line
    vertical rows, multi-turn separators + context subtitles, 1-click jump (auto-unfolding closed
    sections and pushing jprev Back), inline × removal (auto-closing when last mark is removed),
    reload persistence, Canvas support, and stripping on .digress export.
Asserts and exits non-zero."""
import asyncio, gzip, json, sys
from playwright.async_api import async_playwright
from common import launch_args, goto_app, booted, answered, frames, soon, saved, quiet, OUT

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:300])
    if not ok: fails.append(name)

PARA = '\n\n'.join(f'Filler paragraph {i}: careful step-by-step reasoning about topology and limits.' for i in range(6))

PLAIN_REPLY = f"""Compactness intuition comes from finite open covers.

{PARA}

Final summary sentence of the plain reply."""

SECTIONED_REPLY = f"""# 1. Definitions

{PARA}

## 1.1 Open Covers

An open cover is a family of open sets whose union contains the space.

# 2. Heine-Borel Theorem

{PARA}

## 2.1 Closed and Bounded

Here is the unique anchor phrase heine-borel-anchor inside chapter two.

# 3. Sequential Compactness

{PARA}
"""

FAKE = r"""window.fakeLLM = {
  use: async (n) => n !== 'sample' ? null : async (input, opts) => {
    const q = JSON.stringify(input[input.length - 1].content || '');
    let out = 'Branch answer.';
    if (q.includes('PLAIN_Q')) out = """ + repr(PLAIN_REPLY) + r""";
    else if (q.includes('SEC_Q')) out = """ + repr(SECTIONED_REPLY) + r""";
    opts.onText && opts.onText({ text: out });
    return { text: out, truncated: false };
  }
};"""

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())
        pg = await b.new_page(viewport={'width': 1360, 'height': 860})
        errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.add_init_script(FAKE)
        await goto_app(pg); await booted(pg)

        ta = pg.locator('.pane[data-tid=main] textarea')

        # 1. Send a plain reply (< 3 headings) and a sectioned reply (3+ headings) with a long multi-sentence question
        await ta.fill('PLAIN_Q'); await answered(pg, ta.press('Enter')); await frames(pg, 3)
        plain_q_mid = await pg.evaluate("__digress.conv.order.main.filter(id => __digress.conv.msgs[id].role === 'user').slice(-1)[0]")
        plain_mid = await pg.evaluate("__digress.conv.order.main.filter(id => __digress.conv.msgs[id].role === 'assistant').slice(-1)[0]")

        long_q = 'SEC_Q: Can you walk through the full equivalence between open-cover compactness, Heine-Borel closed-and-boundedness in Euclidean space, and sequential compactness in metric spaces, with clear proofs and counterexamples?'
        await ta.fill(long_q); await answered(pg, ta.press('Enter')); await frames(pg, 4)
        sec_q_mid = await pg.evaluate("__digress.conv.order.main.filter(id => __digress.conv.msgs[id].role === 'user').slice(-1)[0]")
        sec_mid = await pg.evaluate("__digress.conv.order.main.filter(id => __digress.conv.msgs[id].role === 'assistant').slice(-1)[0]")

        plain_q_sel = f'.pane[data-tid=main] .msg[data-mid="{plain_q_mid}"]'
        sec_q_sel = f'.pane[data-tid=main] .msg[data-mid="{sec_q_mid}"]'
        sec_sel = f'.pane[data-tid=main] .msg[data-mid="{sec_mid}"]'

        # Initially 0 marks -> .pmk hidden, no bottom .mkbar/.mktuck; every user question has markmsg, no reply footer mark button
        init = await pg.evaluate("""(s) => {
          const pmk = document.querySelector('.pane[data-tid=main] .pjump .pmk');
          const noBottom = !document.querySelector('.mkbar, .mktuck');
          const q1Btn = document.querySelector(s.q1 + ' .uact [data-act="markmsg"]');
          const q2Btn = document.querySelector(s.q2 + ' .uact [data-act="markmsg"]');
          const anyFooterMk = document.querySelector('.pane[data-tid=main] .mfoot [data-act="markreply"], .pane[data-tid=main] .mfoot [data-act="markmsg"]');
          const secHBtns = document.querySelectorAll(s.sec + ' .body > .sec-h > .sec-mk').length;
          return {
            pmkHidden: !!(pmk && !pmk.classList.contains('show') && pmk.getBoundingClientRect().width === 0),
            noBottom,
            hasQ1Btn: !!q1Btn,
            hasQ2Btn: !!q2Btn,
            hasFooterBtn: !!anyFooterMk,
            secHBtns,
          };
        }""", {'q1': plain_q_sel, 'q2': sec_q_sel, 'sec': sec_sel})
        check('0 marks hides header .pmk with no bottom bar; every user question gets markmsg and sectioned replies get heading mark buttons',
              init['pmkHidden'] and init['noBottom'] and init['hasQ1Btn'] and init['hasQ2Btn']
              and not init['hasFooterBtn'] and init['secHBtns'] == 5, init)

        # Verify heading mark buttons add zero text inside .body (textWalker anchor invariant)
        tw_check = await pg.evaluate("""(sel) => {
          const body = document.querySelector(sel + ' .body');
          const mks = [...body.querySelectorAll('.sec-mk')];
          const textInBtns = mks.map(b => b.textContent).join('');
          return { count: mks.length, textInBtns };
        }""", sec_sel)
        check('heading .sec-mk buttons add zero DOM text inside .body',
              tw_check['count'] == 5 and tw_check['textInBtns'] == '', tw_check)

        # 2. Mark Turn 1's user question -> header .pmk appears with count 1; clicking opens #marksPop consistently
        await pg.locator(f'{plain_q_sel} .uact [data-act="markmsg"]').click(force=True); await frames(pg, 3)
        q1_mk = await pg.evaluate("""(sel) => {
          const pmk = document.querySelector('.pane[data-tid=main] .pjump .pmk');
          const qEl = document.querySelector(sel);
          return {
            shown: !!(pmk && pmk.classList.contains('show')),
            txt: pmk?.textContent?.trim() || '',
            markedClass: qEl.classList.contains('msg-marked'),
            savedMarks: __digress.conv.msgs[qEl.dataset.mid].marks,
          };
        }""", plain_q_sel)
        check('marking user question lights question ribbon and shows header .pmk button with count 1',
              q1_mk['shown'] and q1_mk['txt'] == '1' and q1_mk['markedClass'] and q1_mk['savedMarks'] == {'q': True}, q1_mk)

        await pg.locator('.pane[data-tid=main] .pjump .pmk').click()
        await soon(pg, "() => !!document.querySelector('#marksPop.open .mkp-row')")
        single_pop = await pg.evaluate("""() => {
          const pop = document.getElementById('marksPop');
          return {
            open: pop.classList.contains('open'),
            rows: pop.querySelectorAll('.mkp-row').length,
            lbl: pop.querySelector('.mkp-lbl')?.textContent || '',
            hasScope: !!pop.querySelector('.mkp-scope'),
          };
        }""")
        check('clicking .pmk with 1 mark opens #marksPop consistently',
              single_pop['open'] and single_pop['rows'] == 1 and 'PLAIN_Q' in single_pop['lbl'] and not single_pop['hasScope'], single_pop)
        await pg.keyboard.press('Escape'); await frames(pg, 2)

        # 3. Mark two sections in sectioned reply: one via heading .sec-mk (must not fold!) and one via side outline .sec-omk
        h2 = pg.locator(f'{sec_sel} .body > .sec-h').nth(2)  # # 2. Heine-Borel Theorem
        await h2.scroll_into_view_if_needed()
        await h2.locator(':scope > .sec-mk').click(force=True); await frames(pg, 3)
        h2_state = await pg.evaluate("""(sel) => {
          const h = document.querySelectorAll(sel + ' .body > .sec-h')[2];
          const omk = document.querySelector('.pane[data-tid=main] .sec-side .sec-omk[data-omk="2"]');
          return { folded: h.classList.contains('sec-closed'), marked: h.classList.contains('sec-marked'), omkOn: !!(omk && omk.classList.contains('on')) };
        }""", sec_sel)
        check('clicking heading .sec-mk marks section without folding it and lights side outline ribbon',
              not h2_state['folded'] and h2_state['marked'] and h2_state['omkOn'], h2_state)

        # Mark section 4 (# 3. Sequential Compactness) via side outline .sec-omk
        await pg.locator('.pane[data-tid=main] .sec-side .sec-omk[data-omk="4"]').click(force=True); await frames(pg, 3)
        check('header .pmk updates to count 3',
              (await pg.locator('.pane[data-tid=main] .pjump .pmk').inner_text()).strip() == '3')

        # Open #marksPop: verify 3 rows in reading order, .mkp-sep between turns, turn captions, and no scope toggle
        await pg.locator('.pane[data-tid=main] .pjump .pmk').click()
        await soon(pg, "() => { const p = document.getElementById('marksPop'); return p && p.classList.contains('open') && parseFloat(getComputedStyle(p).opacity) > 0.98 }")
        mpop = await pg.evaluate("""() => {
          const pop = document.getElementById('marksPop');
          const rows = [...pop.querySelectorAll('.mkp-row')].map(el => ({
            lbl: el.querySelector('.mkp-lbl')?.textContent || '',
            sub: el.querySelector('.mkp-sub')?.textContent || '',
          }));
          return {
            rows,
            seps: pop.querySelectorAll('.mkp-sep').length,
            hasScope: !!pop.querySelector('.mkp-scope'),
          };
        }""")
        check('#marksPop lists all 3 marks in reading order with turn divider, context subtitles, and no scope toggle',
              len(mpop['rows']) == 3 and 'PLAIN_Q' in mpop['rows'][0]['lbl'] and 'Turn 1' in mpop['rows'][0]['sub']
              and 'Heine-Borel' in mpop['rows'][1]['lbl'] and 'Turn 2' in mpop['rows'][1]['sub']
              and 'Sequential Compactness' in mpop['rows'][2]['lbl']
              and mpop['seps'] == 1 and not mpop['hasScope'], mpop)
        await pg.screenshot(path=OUT + '/reply_marks_desktop.png')

        # Mutual exclusion: opening #jumpPop closes #marksPop
        await pg.locator('.pane[data-tid=main] .pjump [data-act=jmenu]').click()
        await soon(pg, "() => { const p = document.getElementById('jumpPop'); return p && p.classList.contains('open') && parseFloat(getComputedStyle(p).opacity) > 0.98 }")
        check('opening #jumpPop closes #marksPop',
              await pg.evaluate("!document.getElementById('marksPop').classList.contains('open')"))

        jpop = await pg.evaluate("""() => {
          const pop = document.getElementById('jumpPop');
          const turns = [...pop.querySelectorAll('.jp-trow')].map(el => ({
            lbl: el.querySelector('.jp-lbl')?.textContent || '',
            mk: el.querySelector('.jp-mk')?.textContent?.trim() || '',
            hasMk: !!el.querySelector('.jp-mk'),
            canExp: el.classList.contains('can-exp'),
            lblH: Math.round(el.querySelector('.jp-lbl')?.getBoundingClientRect().height || 0),
          }));
          return { open: pop.classList.contains('open'), quicks: pop.querySelectorAll('.jpi').length, turns, totalMk: pop.querySelector('.jp-smk')?.textContent?.trim() || '' };
        }""")
        check('#jumpPop shows 3 described jumps, flat per-turn rows with ribbon counts, and expand chevron only on long cut-off turn',
              jpop['open'] and jpop['quicks'] == 3 and len(jpop['turns']) == 2
              and 'PLAIN_Q' in jpop['turns'][0]['lbl'] and jpop['turns'][0]['hasMk'] and jpop['turns'][0]['mk'] == '' and not jpop['turns'][0]['canExp']
              and 'SEC_Q' in jpop['turns'][1]['lbl'] and jpop['turns'][1]['hasMk'] and jpop['turns'][1]['mk'] == '2' and jpop['turns'][1]['canExp']
              and jpop['totalMk'] == '3', jpop)

        # Expand long turn in place without closing #jumpPop, then collapse it back
        h_before = jpop['turns'][1]['lblH']
        await pg.locator('#jumpPop .jp-trow').nth(1).locator('.jp-texp').click(); await frames(pg, 2)
        h_exp = await pg.evaluate("Math.round(document.querySelectorAll('#jumpPop .jp-trow .jp-lbl')[1].getBoundingClientRect().height)")
        check('clicking .jp-texp expands cut-off turn preview in place while keeping #jumpPop open',
              await pg.evaluate("document.getElementById('jumpPop').classList.contains('open')") and h_exp > h_before + 10,
              (h_before, h_exp))
        await pg.screenshot(path=OUT + '/reply_marks_jump_pop.png')
        await pg.locator('#jumpPop .jp-trow').nth(1).locator('.jp-texp').click(); await frames(pg, 2)
        h_col = await pg.evaluate("Math.round(document.querySelectorAll('#jumpPop .jp-trow .jp-lbl')[1].getBoundingClientRect().height)")
        check('clicking .jp-texp again collapses turn preview back to 2 lines', h_col <= h_before + 2, (h_before, h_col))

        await pg.locator('#jumpPop [data-jp-fold]').click(); await frames(pg, 2)
        check('clicking Turns header in #jumpPop collapses the turns list',
              not await pg.locator('#jumpPop .jp-turn').first.is_visible())
        await pg.locator('#jumpPop [data-jp-fold]').click(); await frames(pg, 2)
        await pg.keyboard.press('Escape'); await frames(pg, 2)

        # Mini rail shows marked ticks
        await pg.locator('.pane[data-tid=main] .sec-side [data-secp="mini"]').click(); await frames(pg, 2)
        mini_mk = await pg.locator('.pane[data-tid=main] .sec-side.mini .sec-tick.marked').count()
        check('mini tick strip highlights both marked sections', mini_mk == 2, mini_mk)
        await pg.locator('.pane[data-tid=main] .sec-side.mini [data-secp="expand"]').click(); await frames(pg, 2)

        # 4. Fold all sections, jump to Question 1 via #marksPop, then jump to folded Chapter 2 (auto-unfolds!)
        await pg.locator('.pane[data-tid=main] .sec-side [data-secp="fold"]').click(); await frames(pg, 2)
        await pg.locator('.pane[data-tid=main] .pjump .pmk').click()
        await soon(pg, "() => !!document.querySelector('#marksPop.open .mkp-row')")
        await pg.locator('#marksPop .mkp-row').nth(0).locator('.mkp-go').click()
        jumped_q1 = await soon(pg, f"""() => {{
          const pb = document.querySelector('.pane[data-tid=main] > .pb');
          const m = document.querySelector('{plain_q_sel}');
          return Math.abs((m.getBoundingClientRect().top - pb.getBoundingClientRect().top) - 12) <= 28;
        }}""")
        check('clicking question mark row closes #marksPop, jumps to Turn 1 question, and records jprev',
              jumped_q1 and await pg.evaluate("document.querySelector('.pane[data-tid=main]').classList.contains('hasprev') && !document.getElementById('marksPop').classList.contains('open')"))

        await pg.locator('.pane[data-tid=main] .pjump .pmk').click()
        await soon(pg, "() => !!document.querySelector('#marksPop.open .mkp-row')")
        await pg.locator('#marksPop .mkp-row').nth(1).locator('.mkp-go').click()
        jumped_sec = await soon(pg, f"""() => {{
          const pb = document.querySelector('.pane[data-tid=main] > .pb');
          const h = document.querySelectorAll('{sec_sel} .body > .sec-h')[2];
          const hr = h.getBoundingClientRect(), pbr = pb.getBoundingClientRect();
          const atTop = Math.abs((hr.top - pbr.top) - 12) <= 28;
          const atBottom = pb.scrollTop + pb.clientHeight >= pb.scrollHeight - 4;
          return !h.classList.contains('sec-closed') && hr.top >= pbr.top && hr.bottom <= pbr.bottom && (atTop || atBottom);
        }}""")
        check('clicking a folded section mark row auto-unfolds that section and scrolls right to it', jumped_sec)

        # 5. Persistence across reload (without mutating m.content)
        await saved(pg); await quiet(pg)
        await pg.reload(); await booted(pg); await frames(pg, 4)
        after_reload = await pg.evaluate("""(ids) => {
          const pmk = document.querySelector('.pane[data-tid=main] .pjump .pmk');
          return {
            pmkShown: !!(pmk && pmk.classList.contains('show')),
            pmkTxt: pmk?.textContent?.trim() || '',
            qMarks: __digress.conv.msgs[ids.q]?.marks,
            secMarks: __digress.conv.msgs[ids.s]?.marks,
            contentIntact: (__digress.conv.msgs[ids.s]?.content || '').includes('heine-borel-anchor'),
          };
        }""", {'q': plain_q_mid, 's': sec_mid})
        check('marks persist across reload without mutating m.content',
              after_reload['pmkShown'] and after_reload['pmkTxt'] == '3'
              and after_reload['qMarks'] == {'q': True}
              and after_reload['secMarks'] == {'2': True, '4': True} and after_reload['contentIntact'], after_reload)

        # 6. Canvas view reflects marks via .ch .pmk button opening #marksPop
        await pg.locator('#viewSeg [data-v=canvas]').click(); await frames(pg, 4)
        await pg.locator('#cv .cnode[data-ctid=main] [data-cact=exp]').click(); await frames(pg, 4)
        cv_pmk = pg.locator('#cv .cnode[data-ctid=main] .ch .pmk')
        check('expanded Canvas card shows .pmk ribbon button with count 3',
              await cv_pmk.is_visible() and (await cv_pmk.inner_text()).strip() == '3')
        await cv_pmk.click()
        await soon(pg, "() => !!document.querySelector('#marksPop.open .mkp-row')")
        check('clicking Canvas card .pmk opens #marksPop with all 3 marks',
              await pg.locator('#marksPop .mkp-row').count() == 3)
        await pg.keyboard.press('Escape'); await frames(pg, 2)
        await pg.locator('#viewSeg [data-v=cols]').click(); await frames(pg, 4)

        # 7. Export .digress strips m.marks
        await pg.locator('#convMore').click()
        await pg.locator('#convMenu.open [data-act="export"]').click()
        await soon(pg, "() => !!document.querySelector('#modal.show [name=xfmt][value=digress]')")
        await pg.locator('#modal.show [name=xfmt][value=digress]').check()
        async with pg.expect_download() as dl_info:
            await pg.locator('#mOk').click()
        dl = await dl_info.value
        dl_path = OUT + '/reply_marks_export.digress'
        await dl.save_as(dl_path)
        exported = json.loads(gzip.decompress(open(dl_path, 'rb').read()).decode('utf-8'))
        exp_msgs = exported['conversations'][0]['msgs']
        check('exporting .digress strips m.marks from all messages',
              all('marks' not in m for m in exp_msgs.values()), exp_msgs)

        # 8. Mobile viewport (390x844): clean composer, responsive #marksPop, #secPop toggles 4th mark, × removes all & auto-closes
        await pg.set_viewport_size({'width': 390, 'height': 844}); await frames(pg, 4)
        await pg.locator(f'{sec_sel} > .sec-bar [data-sec="toc"]').click(); await frames(pg, 2)
        await pg.locator('#secPop .sec-omk[data-omk="0"]').click(); await frames(pg, 2)
        pop_still_open = await pg.evaluate("document.getElementById('secPop')?.classList.contains('open')")
        check('toggling a mark in #secPop on mobile keeps #secPop open and updates header .pmk to 4',
              pop_still_open and (await pg.locator('.pane[data-tid=main] .pjump .pmk').inner_text()).strip() == '4')
        await pg.keyboard.press('Escape'); await frames(pg, 2)

        await pg.locator('.pane[data-tid=main] .pjump .pmk').click()
        await soon(pg, "() => { const p = document.getElementById('marksPop'); return p && p.classList.contains('open') && parseFloat(getComputedStyle(p).opacity) > 0.98 }")
        mob = await pg.evaluate("""() => {
          const pop = document.getElementById('marksPop');
          const pr = pop.getBoundingClientRect();
          const cbox = document.querySelector('.pane[data-tid=main] .composer .cbox');
          return {
            rows: pop.querySelectorAll('.mkp-row').length,
            fitsX: pr.left >= 7 && pr.right <= innerWidth - 7,
            fullComposer: cbox.getBoundingClientRect().width >= innerWidth - 40,
          };
        }""")
        check('mobile #marksPop fits cleanly within viewport while composer keeps full width',
              mob['rows'] == 4 and mob['fitsX'] and mob['fullComposer'], mob)
        await pg.screenshot(path=OUT + '/reply_marks_mobile.png')

        # Remove marks via × buttons inside #marksPop: stays open while marks remain, auto-closes & hides .pmk on last mark
        for left in (3, 2, 1):
            await pg.locator('#marksPop .mkp-row .mkp-x').first.click(); await frames(pg, 2)
            st = await pg.evaluate("""() => ({
              open: document.getElementById('marksPop').classList.contains('open'),
              rows: document.querySelectorAll('#marksPop .mkp-row').length,
              pmk: document.querySelector('.pane[data-tid=main] .pjump .pmk').textContent.trim(),
            })""")
            check(f'removing a mark in #marksPop keeps it open with {left} remaining',
                  st['open'] and st['rows'] == left and st['pmk'] == str(left), st)

        await pg.locator('#marksPop .mkp-row .mkp-x').first.click(); await frames(pg, 2)
        check('removing the last mark auto-closes #marksPop and hides header .pmk',
              await pg.evaluate("!document.getElementById('marksPop').classList.contains('open') && !document.querySelector('.pane[data-tid=main] .pjump .pmk').classList.contains('show')"))

        check('no page errors', not errs, errs)
        await b.close()
    sys.exit(1 if fails else 0)

asyncio.run(main())
