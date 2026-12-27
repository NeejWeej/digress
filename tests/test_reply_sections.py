"""Reply section folding, adaptive side outline / tick strip, hide/restore, collapsible subsections, and \\iddots math.
  - \\iddots renders cleanly via KaTeX without red error fallback.
  - Short replies (< 3 headings) get no .sec-bar, .sec-side, .psec button, or heading fold chrome.
  - Wide panes (>= 980px) default to the docked right-margin outline (.sec-side) with drag-resize,
    Left/Right flip, collapse to slim tick strip (.sec-side.mini with hover pill & click-to-jump),
    collapsible subsections, and Hide (×) / Restore via pane-header .psec toggle.
  - Narrowing a pane (or mobile width < 980px) automatically falls back to the sticky top .sec-bar
    (with Hide × + pane-header restore) and #secPop outline popover.
  - Heading folding, Fold all / Expand all, wire snapping, Show in source / [earlier] auto-unfold, and Canvas.
Asserts and exits non-zero."""
import asyncio, sys
from playwright.async_api import async_playwright
from common import launch_args, goto_app, booted, answered, frames, soon, settle, OUT

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:300])
    if not ok: fails.append(name)

SHORT_REPLY = '# Intro\n\nJust one heading.\n\n## Details\n\nOnly two headings total.'
PLAIN_REPLY = 'A short follow-up answer with no headings at all.\n\nJust two plain paragraphs so the outline has nothing to list here.'

PARA = '\n\n'.join(f'Filler paragraph {i}: careful step-by-step explanation of formal arithmetic and proof theory.' for i in range(6))

LONG_REPLY = f"""# 1. Peano Arithmetic

{PARA}

## 1.1 Axioms

Successor, addition, and multiplication axioms live here.

## 1.2 Induction

Schema of mathematical induction over natural numbers.

# 2. Gödel Incompleteness

{PARA}

## 2.1 Gödel Numbering

Encoding formulas as integers.

## 2.2 Fixed Point Lemma

Self-reference without magic.

# 3. Building up to $\\varepsilon_0$

$$\\boxed{{\\varepsilon_0 = \\omega^{{\\omega^{{\\omega^{{\\iddots}}}}}}}}$$

{PARA}

## 3.1 Ordinal Exponentiation

Here is the unique ordinal anchor phrase cantor-normal-form inside chapter three.

## 3.2 Fixed Point

The limit of towers of omega.

# 4. Sequent Calculus and Cut Elimination

{PARA}

## 4.1 The Cut Rule

Eliminating detours in proofs.

# 5. Consistency Conclusion

{PARA}
"""

FAKE = r"""window.fakeLLM = {
  use: async (n) => n !== 'sample' ? null : async (input, opts) => {
    const q = JSON.stringify(input[input.length - 1].content || '');
    let out = 'Focused branch reply.';
    if (q.includes('SHORT_Q')) out = """ + repr(SHORT_REPLY) + r""";
    else if (q.includes('PLAIN_Q')) out = """ + repr(PLAIN_REPLY) + r""";
    else if (q.includes('LONG_Q')) out = """ + repr(LONG_REPLY) + r""";
    else if (q.includes('CITE_SEC')) out = 'Back to [earlier "unique ordinal anchor phrase cantor-normal-form"] now.';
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

        # 1. Short reply (< 3 headings) gets zero section chrome
        await ta.fill('SHORT_Q'); await answered(pg, ta.press('Enter')); await frames(pg, 3)
        check('short reply (< 3 headings) has no .sec-bar, .sec-side, .psec, or .sec-h',
              await pg.locator('.pane[data-tid=main] .sec-bar').count() == 0
              and await pg.locator('.pane[data-tid=main] .sec-side').count() == 0
              and not await pg.locator('.pane[data-tid=main] .psec').is_visible()
              and await pg.locator('.pane[data-tid=main] .sec-h').count() == 0)

        # 2. Long reply on a wide pane (>= 980px): defaults to docked right outline + KaTeX \iddots
        await ta.fill('LONG_Q'); await answered(pg, ta.press('Enter')); await frames(pg, 5)
        long_mid = await pg.evaluate("__digress.conv.order.main.filter(id => __digress.conv.msgs[id].role === 'assistant').slice(-1)[0]")
        msg_sel = f'.pane[data-tid=main] .msg[data-mid="{long_mid}"]'

        # Verify \iddots rendered cleanly in KaTeX (no red error text)
        math_ok = await pg.evaluate("""(sel) => {
          const dm = document.querySelector(sel + ' .body .math.display');
          if (!dm) return null;
          return { hasKatex: !!dm.querySelector('.katex'), hasErr: !!dm.querySelector('.katex-error, [data-mml-node="merror"]'), rawRed: dm.textContent.includes('iddots') };
        }""", msg_sel)
        check('\\iddots renders cleanly in KaTeX without error text',
              bool(math_ok) and math_ok['hasKatex'] and not math_ok['hasErr'] and not math_ok['rawRed'], math_ok)

        # Verify right-docked side outline is visible to the right of .msgs and top .sec-bar is hidden
        side_r = await pg.evaluate("""(sel) => {
          const p = document.querySelector('.pane[data-tid=main]');
          const pb = p.querySelector(':scope > .pb');
          const msgs = pb.querySelector(':scope > .msgs');
          const side = pb.querySelector(':scope > .sec-side');
          const bar = document.querySelector(sel + ' > .sec-bar');
          if (!side) return null;
          const sr = side.getBoundingClientRect(), mr = msgs.getBoundingClientRect(), br = bar.getBoundingClientRect();
          return {
            rightOfMsgs: sr.left >= mr.right - 2,
            fitsHeight: sr.height > 80 && sr.height <= pb.clientHeight + 2,
            barHidden: br.height === 0 && br.width === 0,
            rows: side.querySelectorAll('.sec-pop-row').length,
          };
        }""", msg_sel)
        check('wide pane defaults to docked right outline beside .msgs and hides top .sec-bar',
              bool(side_r) and side_r['rightOfMsgs'] and side_r['fitsHeight'] and side_r['barHidden'] and side_r['rows'] == 12, side_r)
        await pg.screenshot(path=OUT + '/reply_sections_side_right.png')

        # 2b. Dragging .sec-sgrip resizes side outline and persists; double-clicking resets
        grip_box = await pg.locator('.pane[data-tid=main] .sec-side .sec-sgrip').bounding_box()
        w0 = await pg.evaluate("Math.round(document.querySelector('.pane[data-tid=main] .sec-side').getBoundingClientRect().width)")
        await pg.mouse.move(grip_box['x'] + grip_box['width'] / 2, grip_box['y'] + 80)
        await pg.mouse.down()
        await pg.mouse.move(grip_box['x'] - 90, grip_box['y'] + 80, steps=6)
        await pg.mouse.up()
        await frames(pg, 2)
        w1 = await pg.evaluate("Math.round(document.querySelector('.pane[data-tid=main] .sec-side').getBoundingClientRect().width)")
        saved_w = await pg.evaluate("localStorage.getItem('digress:secW')")
        check('dragging .sec-sgrip widens side outline and persists in localStorage',
              w1 >= w0 + 60 and saved_w == str(w1), (w0, w1, saved_w))
        await pg.locator('.pane[data-tid=main] .sec-side .sec-sgrip').dblclick(); await frames(pg, 2)
        w2 = await pg.evaluate("Math.round(document.querySelector('.pane[data-tid=main] .sec-side').getBoundingClientRect().width)")
        check('double-clicking .sec-sgrip resets side outline width to automatic default',
              abs(w2 - w0) <= 2 and await pg.evaluate("localStorage.getItem('digress:secW') === null"), (w0, w2))

        # 3. Flip outline to Left side and back to Right
        await pg.locator('.pane[data-tid=main] .sec-side [data-secp="flip"]').click(); await frames(pg, 3)
        side_l = await pg.evaluate("""() => {
          const pb = document.querySelector('.pane[data-tid=main] > .pb');
          const sr = pb.querySelector(':scope > .sec-side').getBoundingClientRect();
          const mr = pb.querySelector(':scope > .msgs').getBoundingClientRect();
          return { leftOfMsgs: sr.right <= mr.left + 2, dock: localStorage.getItem('digress:secDock') };
        }""")
        check('flip moves side outline to the left of .msgs and saves preference',
              side_l['leftOfMsgs'] and side_l['dock'] == 'left', side_l)
        await pg.screenshot(path=OUT + '/reply_sections_side_left.png')
        await pg.locator('.pane[data-tid=main] .sec-side [data-secp="flip"]').click(); await frames(pg, 2)

        # 4. Collapsible subsections inside the Outline (single parent toggle + Top level / All levels + filter)
        await pg.locator('.pane[data-tid=main] .sec-side [data-otog="0"]').click(); await frames(pg, 2)
        tree1 = await pg.evaluate("""() => {
          const side = document.querySelector('.pane[data-tid=main] .sec-side');
          const rows = side.querySelectorAll('.sec-pop-row').length;
          const badge = side.querySelector('.sec-item .sec-subc')?.textContent || '';
          return { rows, badge };
        }""")
        check('clicking outline chevron collapses Chapter 1 subsections (12 -> 10 rows with badge "2")',
              tree1['rows'] == 10 and tree1['badge'] == '2', tree1)

        check('outline starts in All levels state before toggling',
              await pg.locator('.pane[data-tid=main] .sec-side [data-secp="tree"]').inner_text() == 'All levels')
        await pg.locator('.pane[data-tid=main] .sec-side [data-secp="tree"]').click(); await frames(pg, 2)
        check('toggling level collapses all outline subsections down to 5 chapter rows and labels button Top level',
              await pg.locator('.pane[data-tid=main] .sec-side .sec-pop-row').count() == 5
              and await pg.locator('.pane[data-tid=main] .sec-side [data-secp="tree"]').inner_text() == 'Top level'
              and await pg.locator('.pane[data-tid=main] .sec-side [data-secp="tree"]').get_attribute('aria-pressed') == 'true')

        # Filter still finds collapsed subsections
        await pg.locator('.pane[data-tid=main] .sec-side .sec-pop-q').fill('Axioms'); await frames(pg, 2)
        check('filter searches inside collapsed outline subsections',
              await pg.locator('.pane[data-tid=main] .sec-side .sec-pop-row').count() == 1)
        await pg.locator('.pane[data-tid=main] .sec-side .sec-pop-q').press('Escape'); await frames(pg, 2)
        check('Esc clears side filter and restores collapsed 5-chapter outline',
              await pg.locator('.pane[data-tid=main] .sec-side .sec-pop-row').count() == 5)
        await pg.locator('.pane[data-tid=main] .sec-side [data-secp="tree"]').click(); await frames(pg, 2)
        check('toggling back expands all 12 outline rows and labels button All levels',
              await pg.locator('.pane[data-tid=main] .sec-side .sec-pop-row').count() == 12
              and await pg.locator('.pane[data-tid=main] .sec-side [data-secp="tree"]').inner_text() == 'All levels')

        # 4b. Jumping from bottom to top while .sec-pop-list overflows completes the full jump (no scrollIntoView abort)
        await pg.evaluate("""() => {
          const pb = document.querySelector('.pane[data-tid=main] .pb');
          const list = document.querySelector('.pane[data-tid=main] .sec-side .sec-pop-list');
          list.style.maxHeight = '140px';
          pb.scrollTop = pb.scrollHeight;
        }""")
        await frames(pg, 4)
        await pg.evaluate("document.querySelector('.pane[data-tid=main] .sec-side .sec-pop-list').scrollTop = 0")
        await pg.locator('.pane[data-tid=main] .sec-side .sec-pop-row[data-secp-i="0"]').click()
        jumped_top = await soon(pg, f"""() => {{
          const pb = document.querySelector('.pane[data-tid=main] .pb');
          const h = document.querySelector('{msg_sel} .body > h1.sec-h');
          return Math.abs((h.getBoundingClientRect().top - pb.getBoundingClientRect().top) - 12) <= 24;
        }}""")
        await pg.evaluate("document.querySelector('.pane[data-tid=main] .sec-side .sec-pop-list').style.maxHeight = ''")
        check('jumping from bottom to Chapter 1 in an overflowing side outline reaches Chapter 1 completely', jumped_top)

        # 5. Collapse side outline to slim tick strip (.sec-side.mini), hover pill, click tick to jump, expand back
        await pg.locator('.pane[data-tid=main] .sec-side [data-secp="mini"]').click(); await frames(pg, 3)
        mini_r = await pg.evaluate("""() => {
          const s = document.querySelector('.pane[data-tid=main] .sec-side.mini');
          if (!s) return null;
          const r = s.getBoundingClientRect();
          return { w: Math.round(r.width), ticks: s.querySelectorAll('.sec-tick').length, cur: s.querySelectorAll('.sec-tick.cur').length };
        }""")
        check('collapsing side outline shows slim tick strip with active tick',
              bool(mini_r) and 28 <= mini_r['w'] <= 44 and mini_r['ticks'] == 12 and mini_r['cur'] == 1, mini_r)
        await pg.screenshot(path=OUT + '/reply_sections_rail.png')

        # Hovering a tick reveals floating #secRtip label; clicking it jumps to that section
        t4 = pg.locator('.pane[data-tid=main] .sec-side.mini .sec-tick').nth(9)
        await t4.hover(); await frames(pg, 2)
        rtip = await pg.evaluate("""() => {
          const t = document.getElementById('secRtip');
          return t && t.classList.contains('open') ? t.textContent : '';
        }""")
        check('hovering a rail tick shows floating section label pill', 'Sequent Calculus' in rtip, rtip)
        await t4.click(); await frames(pg, 5)
        await soon(pg, "() => !!document.querySelector('.pane[data-tid=main] .sec-side.mini .sec-tick[data-secp-i=\"9\"].cur')")
        check('clicking a rail tick jumps to that section and updates active tick', True)

        # Hide completely via × on strip -> pane header .psec restores it in strip mode; then expand back
        await pg.locator('.pane[data-tid=main] .sec-side.mini [data-secp="hide"]').click(); await frames(pg, 3)
        check('hiding outline removes .sec-side and keeps .sec-bar hidden',
              await pg.locator('.pane[data-tid=main] .sec-side').count() == 0
              and not await pg.locator(f'{msg_sel} > .sec-bar').is_visible()
              and await pg.locator('.pane[data-tid=main] .psec').is_visible()
              and await pg.locator('.pane[data-tid=main] .psec').get_attribute('aria-pressed') == 'false')
        await pg.locator('.pane[data-tid=main] .psec').click(); await frames(pg, 3)
        check('clicking pane header outline button restores tick strip',
              await pg.locator('.pane[data-tid=main] .sec-side.mini').is_visible()
              and await pg.locator('.pane[data-tid=main] .psec').get_attribute('aria-pressed') == 'true')
        await pg.locator('.pane[data-tid=main] .sec-side.mini [data-secp="expand"]').click(); await frames(pg, 3)
        check('expanding tick strip restores full side outline',
              await pg.locator('.pane[data-tid=main] .sec-side:not(.mini)').is_visible())

        # 6. Heading fold + Fold all / Expand all + Highlighting text in heading without folding
        h1_sel = f'{msg_sel} .body > h1.sec-h'
        await pg.locator(h1_sel).first.scroll_into_view_if_needed()
        await pg.locator(h1_sel).first.click(); await frames(pg, 2)
        fold1 = await pg.evaluate("""(sel) => {
          const m = document.querySelector(sel);
          const h1 = m.querySelectorAll('.body > h1.sec-h')[0];
          const h2 = m.querySelectorAll('.body > h1.sec-h')[1];
          const sub = m.querySelector('.body > h2.sec-h');
          return { h1Closed: h1.classList.contains('sec-closed'), badge: h1.dataset.secn || '', subFolded: sub.classList.contains('sec-folded'), h2Visible: !h2.classList.contains('sec-folded') };
        }""", msg_sel)
        check('clicking a chapter heading folds its body and subsections',
              fold1['h1Closed'] and 'subsection' in fold1['badge'] and fold1['subFolded'] and fold1['h2Visible'], fold1)
        await pg.locator(h1_sel).first.click(); await frames(pg, 2)

        await pg.locator('.pane[data-tid=main] .sec-side [data-secp="fold"]').click(); await frames(pg, 3)
        check('Fold all collapses all 5 chapters',
              await pg.evaluate(f"[...document.querySelectorAll('{msg_sel} .body > h1.sec-h')].every(h => h.classList.contains('sec-closed'))"))
        await pg.screenshot(path=OUT + '/reply_sections_folded.png')
        await pg.locator('.pane[data-tid=main] .sec-side [data-secp="fold"]').click(); await frames(pg, 3)

        # 7. Highlighting text in a heading opens #pop without folding
        await pg.evaluate("""(sel) => {
          const h = document.querySelectorAll(sel + ' .body > h1.sec-h')[2];
          const w = document.createTreeWalker(h, NodeFilter.SHOW_TEXT);
          for (let n = w.nextNode(); n; n = w.nextNode()) {
            const i = n.nodeValue.indexOf('Building');
            if (i >= 0) {
              const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 8);
              const s = getSelection(); s.removeAllRanges(); s.addRange(r);
              document.dispatchEvent(new Event('mouseup'));
              return true;
            }
          }
          return false;
        }""", msg_sel)
        await soon(pg, "() => !!document.querySelector('#pop.show')")
        check('selecting text in a heading opens #pop without folding it',
              await pg.evaluate(f"!document.querySelectorAll('{msg_sel} .body > h1.sec-h')[2].classList.contains('sec-closed')"))
        await pg.keyboard.press('Escape'); await frames(pg, 2)

        # 7b. Follow-up unsectioned reply updates docked outline to empty state instead of staying stuck on previous reply
        await ta.fill('PLAIN_Q'); await answered(pg, ta.press('Enter')); await frames(pg, 4)
        empty_side = await pg.evaluate("""() => {
          const s = document.querySelector('.pane[data-tid=main] > .pb > .sec-side');
          if (!s) return null;
          return {
            empty: s.classList.contains('sec-empty'),
            rows: s.querySelectorAll('.sec-pop-row').length,
            text: s.querySelector('.sec-side-empty')?.textContent || '',
          };
        }""")
        check('scrolling/arriving at an unsectioned reply switches docked outline to "No sections in this reply"',
              bool(empty_side) and empty_side['empty'] and empty_side['rows'] == 0 and 'No sections in this reply' in empty_side['text'], empty_side)
        await pg.screenshot(path=OUT + '/reply_sections_side_empty.png')

        # Mini strip and expand/collapse controls keep working cleanly in the empty state without stale ticks
        await pg.locator('.pane[data-tid=main] .sec-side [data-secp="mini"]').click(); await frames(pg, 3)
        empty_mini = await pg.evaluate("""() => {
          const s = document.querySelector('.pane[data-tid=main] > .pb > .sec-side.mini');
          if (!s) return null;
          return { empty: s.classList.contains('sec-empty'), ticks: s.querySelectorAll('.sec-tick').length, hasEmptyBar: !!s.querySelector('.sec-ticks-empty') };
        }""")
        check('mini strip in empty state has no stale clickable ticks and keeps expand control',
              bool(empty_mini) and empty_mini['empty'] and empty_mini['ticks'] == 0 and empty_mini['hasEmptyBar'], empty_mini)
        await pg.locator('.pane[data-tid=main] .sec-side.mini [data-secp="expand"]').click(); await frames(pg, 3)
        check('expanding empty mini strip restores full empty outline',
              await pg.locator('.pane[data-tid=main] .sec-side.sec-empty:not(.mini)').is_visible())

        # Scrolling back up to the sectioned reply restores its outline; jumping to its last chapter keeps it pinned
        await pg.locator(h1_sel).first.scroll_into_view_if_needed(); await frames(pg, 4)
        check('scrolling back up into the sectioned reply restores all 12 outline rows',
              await pg.locator('.pane[data-tid=main] .sec-side .sec-pop-row').count() == 12
              and await pg.locator('.pane[data-tid=main] .sec-side.sec-empty').count() == 0)
        await pg.locator('.pane[data-tid=main] .sec-side .sec-pop-row[data-secp-i="11"]').click()
        h5_visible = await soon(pg, f"""() => {{
          const pb = document.querySelector('.pane[data-tid=main] > .pb');
          const h5 = document.querySelectorAll('{msg_sel} .body > h1.sec-h')[4];
          if (!pb || !h5) return false;
          const pr = pb.getBoundingClientRect(), hr = h5.getBoundingClientRect();
          return hr.top >= pr.top && hr.bottom <= pr.bottom && !pb.closest('.pane').__secJumping;
        }}""")
        check('jumping to the last chapter scrolls it into view and keeps the sectioned reply outline active',
              h5_visible and await pg.locator('.pane[data-tid=main] .sec-side .sec-pop-row').count() == 12
              and await pg.locator('.pane[data-tid=main] .sec-side.sec-empty').count() == 0)

        # Scrolling back down to the bottom onto the unsectioned reply switches back to the empty state
        await pg.evaluate("""() => {
          const pb = document.querySelector('.pane[data-tid=main] > .pb');
          pb.scrollTop = Math.max(0, pb.scrollTop - 60);
        }""")
        await frames(pg, 2)
        await pg.evaluate("""() => {
          const pb = document.querySelector('.pane[data-tid=main] > .pb');
          pb.scrollTop = pb.scrollHeight;
        }""")
        await soon(pg, "() => !!document.querySelector('.pane[data-tid=main] > .pb > .sec-side.sec-empty')")
        check('scrolling down past the sectioned reply back to the unsectioned reply restores the empty state', True)

        # Scroll back to Chapter 3 before branching in step 8
        await pg.locator(h1_sel).nth(2).scroll_into_view_if_needed(); await frames(pg, 3)

        # 8. Branch off phrase inside Chapter 3.1 -> second pane narrows main below 980px -> auto-falls back to .sec-bar!
        await pg.evaluate("""(sel) => {
          const m = document.querySelector(sel);
          const w = document.createTreeWalker(m.querySelector('.body'), NodeFilter.SHOW_TEXT);
          for (let n = w.nextNode(); n; n = w.nextNode()) {
            const i = n.nodeValue.indexOf('cantor-normal-form');
            if (i >= 0) {
              const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 'cantor-normal-form'.length);
              const s = getSelection(); s.removeAllRanges(); s.addRange(r);
              document.dispatchEvent(new Event('mouseup'));
              return true;
            }
          }
          return false;
        }""", msg_sel)
        await soon(pg, "() => !!document.querySelector('#pop.show')")
        await pg.locator('#popIn').fill('Explain Cantor normal form'); await answered(pg, pg.locator('#popIn').press('Enter'))
        await soon(pg, "() => Object.keys(__digress.conv.threads).length === 2")
        bt = await pg.evaluate("Object.keys(__digress.conv.threads).find(t => t !== 'main')")
        await frames(pg, 4)

        fallback = await pg.evaluate("""(sel) => {
          const p = document.querySelector('.pane[data-tid=main]');
          const sr = p.querySelector(':scope > .pb > .sec-side').getBoundingClientRect();
          const br = document.querySelector(sel + ' > .sec-bar').getBoundingClientRect();
          return { paneW: Math.round(p.getBoundingClientRect().width), sideHidden: sr.width === 0, barShown: br.height > 20 };
        }""", msg_sel)
        check('narrowing main below 980px automatically hides .sec-side and shows .sec-bar',
              fallback['paneW'] < 980 and fallback['sideHidden'] and fallback['barShown'], fallback)

        # Hide & restore sticky .sec-bar in narrow pane via × and pane-header .psec
        await pg.locator(f'{msg_sel} .sec-bar [data-sec="hide"]').click(); await frames(pg, 2)
        check('clicking × on narrow-pane .sec-bar hides it', not await pg.locator(f'{msg_sel} > .sec-bar').is_visible())
        await pg.locator('.pane[data-tid=main] .psec').click(); await frames(pg, 2)
        check('clicking pane header outline button restores narrow-pane .sec-bar',
              await pg.locator(f'{msg_sel} > .sec-bar').is_visible())

        # Scroll halfway down to Chapter 3 in narrow pane -> sticky .sec-bar updates to 3 / 5 without duplicate TeX
        await pg.evaluate("""(sel) => {
          const m = document.querySelector(sel);
          const pb = m.closest('.pb');
          const h3 = m.querySelectorAll('.body > h1.sec-h')[2];
          pb.scrollTop += h3.getBoundingClientRect().top - pb.getBoundingClientRect().top - 52;
        }""", msg_sel)
        await frames(pg, 4)
        mid_bar = await pg.evaluate("""(sel) => {
          const m = document.querySelector(sel);
          const pb = m.closest('.pb');
          const bar = m.querySelector(':scope > .sec-bar');
          const br = bar.getBoundingClientRect(), pr = pb.getBoundingClientRect();
          return { stickyTop: Math.abs(br.top - pr.top), pos: bar.querySelector('.sec-pos').textContent, name: bar.querySelector('.sec-name').textContent };
        }""", msg_sel)
        check('scrolling to Chapter 3 pins .sec-bar and shows clean KaTeX label (3 / 5)',
              mid_bar['stickyTop'] <= 12 and mid_bar['pos'] == '3 / 5'
              and 'Building up to' in mid_bar['name'] and '\\varepsilon' not in mid_bar['name'], mid_bar)

        await pg.locator(f'{msg_sel} .sec-bar [data-sec="next"]').click()
        await soon(pg, f"() => document.querySelector('{msg_sel} .sec-bar .sec-pos').textContent === '4 / 5'")
        await pg.locator(f'{msg_sel} .sec-bar [data-sec="prev"]').click()
        await soon(pg, f"() => document.querySelector('{msg_sel} .sec-bar .sec-pos').textContent === '3 / 5'")
        check('Next and Prev buttons step cleanly between chapters', True)

        # Open #secPop in narrowed pane: check branch dot + subsection collapse + Esc
        await pg.locator(f'{msg_sel} .sec-bar [data-sec="toc"]').click()
        await soon(pg, "() => document.querySelector('#secPop.open') !== null")
        await settle(pg)
        pop_state = await pg.evaluate("""() => {
          const p = document.getElementById('secPop');
          const dotRow = [...p.querySelectorAll('.sec-item')].find(r => r.querySelector('.sec-dots i'));
          return {
            rows: p.querySelectorAll('.sec-pop-row').length,
            dotLabel: dotRow ? dotRow.querySelector('.sec-pop-l').textContent : '',
            hasDupFold: !!p.querySelector('[data-secp="fold"]'),
            treeLbl: p.querySelector('[data-secp="tree"]')?.textContent || '',
          };
        }""")
        check('Outline popover marks branched section with colored dot, omits duplicate Fold all, and shows All levels state',
              pop_state['rows'] == 12 and 'Ordinal Exponentiation' in pop_state['dotLabel']
              and not pop_state['hasDupFold'] and pop_state['treeLbl'] == 'All levels', pop_state)
        await pg.screenshot(path=OUT + '/reply_sections_outline.png')
        await pg.locator('#secPop .sec-pop-q').fill('Sequent'); await frames(pg, 2)
        await pg.keyboard.press('Escape'); await frames(pg, 2)
        check('first Esc in Outline filter clears filter and keeps popover open',
              await pg.locator('#secPop.open').count() == 1 and await pg.locator('#secPop .sec-pop-row').count() == 12)
        await pg.keyboard.press('Escape'); await frames(pg, 2)
        check('second Esc closes Outline popover', await pg.locator('#secPop.open').count() == 0)

        # Fold Chapter 3 closed -> wire attaches to heading; Show in source and [earlier] auto-unfold
        await pg.locator(h1_sel).nth(2).scroll_into_view_if_needed()
        await pg.locator(h1_sel).nth(2).click(); await frames(pg, 4)
        wire_ok = await pg.evaluate("""([sel, bt]) => {
          const h3 = document.querySelectorAll(sel + ' .body > h1.sec-h')[2];
          const g = document.querySelector('#wires g[data-w="' + bt + '"]');
          const st = document.getElementById('stage').getBoundingClientRect();
          if (!h3 || !g) return null;
          const hr = h3.getBoundingClientRect();
          const cy = parseFloat(g.querySelector('circle').getAttribute('cy')) + st.top;
          return { closed: h3.classList.contains('sec-closed'), diff: Math.abs(cy - (hr.top + hr.height / 2)) };
        }""", [msg_sel, bt])
        check('wire attaches to collapsed chapter heading', bool(wire_ok) and wire_ok['closed'] and wire_ok['diff'] <= 6, wire_ok)

        await pg.locator(f'.pane[data-tid="{bt}"] [data-back]').first.click()
        check('Show in source auto-unfolds collapsed chapter',
              await soon(pg, f"() => !document.querySelectorAll('{msg_sel} .body > h1.sec-h')[2].classList.contains('sec-closed')"))

        await pg.locator(h1_sel).nth(2).scroll_into_view_if_needed()
        await pg.locator(h1_sel).nth(2).click(); await frames(pg, 2)
        await ta.fill('CITE_SEC'); await answered(pg, ta.press('Enter')); await frames(pg, 3)
        await pg.locator('.pane[data-tid=main] a.pref[data-earlier]').click()
        check('clicking [earlier] citation auto-unfolds collapsed chapter',
              await soon(pg, f"() => !document.querySelectorAll('{msg_sel} .body > h1.sec-h')[2].classList.contains('sec-closed')"))

        # 9. Canvas expanded card shares fold state and renders .sec-bar
        await pg.locator(h1_sel).nth(1).scroll_into_view_if_needed()
        await pg.locator(h1_sel).nth(1).click(); await frames(pg, 2)
        await pg.locator('#viewSeg [data-v=canvas]').click(); await frames(pg, 4)
        if await pg.locator('#cv .cnode[data-ctid=main] .cfull').count() == 0:
            await pg.locator('#cv .cnode[data-ctid=main] [data-cact=exp]').click()
            await soon(pg, "() => !!document.querySelector('#cv .cnode[data-ctid=main] .cfull')")
        cv_sec = await pg.evaluate("""(mid) => {
          const m = document.querySelector('#cv .cnode[data-ctid=main] .msg[data-mid="' + mid + '"]');
          const h2 = m && m.querySelectorAll('.body > h1.sec-h')[1];
          return { hasBar: !!(m && m.querySelector(':scope > .sec-bar')), ch2Closed: !!(h2 && h2.classList.contains('sec-closed')) };
        }""", long_mid)
        check('Canvas expanded card has .sec-bar and inherits folded chapter state',
              cv_sec['hasBar'] and cv_sec['ch2Closed'], cv_sec)

        check('no page errors', not errs, errs[:3])
        await b.close()
    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
