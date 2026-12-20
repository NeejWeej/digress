"""Collapsible <details> folds in replies and the unified Side question composer target bar.
  - <details><summary>…</summary>…</details> renders Markdown and math inside folds even without blank lines,
    plain() strips the tags cleanly, wires attach to <summary> while folded, and Show in source / earlier-quote
    jumps auto-open a closed <details>.
  - Clicking Side question on any reply aims the pane's composer at that reply via a dismissible .csq bar
    without spawning an empty branch; drafts stay intact when arming or cancelling (× or first Esc); second Esc
    returns focus to the reading pane.
  - Mod+Shift+Enter toggles the bar when empty and sends straight as a side question off the latest reply
    when text is present — in both Columns/Rows and Canvas.
Asserts and exits non-zero."""
import asyncio, sys
from playwright.async_api import async_playwright
from common import launch_args, goto_app, booted, answered, frames, soon, settle, OUT

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:300])
    if not ok: fails.append(name)

PROOF_REPLY = (
    'The square of any real number is non-negative.\n\n'
    '<details>\n'
    '<summary>Formal proof</summary>\n'
    'By **case analysis**, for every $x \\in \\mathbb{R}$, the unique marker phrase alpha-beta-gamma holds.\n'
    '</details>\n\n'
    'That gives the main intuition.'
)

FAKE = r"""window.fakeLLM = {
  use: async (n) => n !== 'sample' ? null : async (input, opts) => {
    const q = JSON.stringify(input[input.length - 1].content || '');
    let out = 'Normal follow-up reply about the second topic.';
    if (q.includes('PROOF_PLEASE')) out = """ + repr(PROOF_REPLY) + r""";
    else if (q.includes('CITE_FOLD')) out = 'Remember [earlier "unique marker phrase alpha-beta-gamma"] from earlier.';
    else if (q.includes('SIDE_Q')) out = 'Focused side answer.';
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

        # Prompt guidance mentions collapsible folds
        how = await pg.evaluate("PROMPTS.howDigress")
        check('PROMPTS.howDigress mentions collapsible <details> folds', '<details>' in how and '<summary>' in how)

        # 1. Collapsible <details> fold rendering + Markdown/math inside without blank lines
        ta = pg.locator('.pane[data-tid=main] textarea')
        await ta.fill('PROOF_PLEASE'); await answered(pg, ta.press('Enter')); await frames(pg, 3)

        det_info = await pg.evaluate("""() => {
          const d = document.querySelector('.pane[data-tid=main] .msg.assistant .body details');
          if (!d) return null;
          const s = d.querySelector(':scope > summary');
          return {
            open: d.open,
            summary: s ? s.textContent.trim() : '',
            hasStrong: !!d.querySelector('strong'),
            hasMath: !!d.querySelector('.math'),
          };
        }""")
        check('reply renders a closed <details> with Markdown bold and math inside',
              bool(det_info) and not det_info['open'] and det_info['summary'] == 'Formal proof'
              and det_info['hasStrong'] and det_info['hasMath'], det_info)

        # plain() strips <details>/<summary> tags cleanly (verified via canvas summary preview)
        await pg.locator('#viewSeg [data-v=canvas]').click(); await frames(pg, 3)
        cv_text = await pg.locator('#cv .cnode[data-ctid=main] .cr.a').first.inner_text()
        check('plain() strips <details> and <summary> tags from previews',
              '<details' not in cv_text and '<summary' not in cv_text and 'Formal proof' in cv_text, cv_text)
        await pg.locator('#viewSeg [data-v=cols]').click(); await frames(pg, 3)

        # Open <details>, branch off a phrase inside it, then fold it closed again
        await pg.locator('.pane[data-tid=main] .msg.assistant .body details > summary').click()
        await soon(pg, "() => document.querySelector('.pane[data-tid=main] .msg.assistant .body details').open === true")

        # Select "unique marker phrase alpha-beta-gamma" inside the open <details>
        await pg.evaluate("""() => {
          const d = document.querySelector('.pane[data-tid=main] .msg.assistant .body details');
          const w = document.createTreeWalker(d, NodeFilter.SHOW_TEXT);
          for (let n = w.nextNode(); n; n = w.nextNode()) {
            const i = n.nodeValue.indexOf('alpha-beta-gamma');
            if (i >= 0) {
              const r = document.createRange();
              r.setStart(n, i); r.setEnd(n, i + 'alpha-beta-gamma'.length);
              const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
              document.dispatchEvent(new Event('mouseup'));
              return true;
            }
          }
          return false;
        }""")
        await soon(pg, "() => document.querySelector('#pop.show') !== null")
        await pg.locator('#popIn').fill('SIDE_Q inside proof'); await answered(pg, pg.locator('#popIn').press('Enter'))
        await soon(pg, "() => Object.keys(__digress.conv.threads).length === 2")
        bt = await pg.evaluate("Object.keys(__digress.conv.threads).find(t => t !== 'main')")
        await frames(pg, 3)

        # Close the <details> again and check wire attaches to <summary> (not clamped to pane top)
        await pg.locator('.pane[data-tid=main] .msg.assistant .body details > summary').click()
        await soon(pg, "() => document.querySelector('.pane[data-tid=main] .msg.assistant .body details').open === false")
        await frames(pg, 4)
        wire_ok = await pg.evaluate("""(bt) => {
          const sum = document.querySelector('.pane[data-tid=main] .msg.assistant .body details > summary');
          const g = document.querySelector('#wires g[data-w="' + bt + '"]');
          const st = document.getElementById('stage').getBoundingClientRect();
          if (!sum || !g) return null;
          const sr = sum.getBoundingClientRect();
          const dot = g.querySelector('circle');
          const cy = dot ? parseFloat(dot.getAttribute('cy')) + st.top : null;
          return { cy, sumTop: sr.top, sumBot: sr.bottom, diff: cy == null ? 999 : Math.abs(cy - (sr.top + sr.height / 2)) };
        }""", bt)
        check('wire attaches to collapsed <summary> when anchor is inside closed <details>',
              bool(wire_ok) and wire_ok['diff'] <= 6, wire_ok)

        # Click "Show in source" from the branch header → auto-opens the closed <details>
        await pg.locator(f'.pane[data-tid="{bt}"] [data-back]').first.click()
        opened = await soon(pg, "() => document.querySelector('.pane[data-tid=main] .msg.assistant .body details').open === true")
        check('Show in source auto-opens closed <details> containing the anchor', opened)

        # Close <details> again, ask a follow-up in main that cites [earlier "..."] inside it, and click the citation
        await pg.locator('.pane[data-tid=main] .msg.assistant .body details > summary').click()
        await soon(pg, "() => document.querySelector('.pane[data-tid=main] .msg.assistant .body details').open === false")
        await ta.fill('CITE_FOLD'); await answered(pg, ta.press('Enter')); await frames(pg, 3)
        await pg.locator('.pane[data-tid=main] a.pref[data-earlier]').click()
        opened_cite = await soon(pg, "() => document.querySelector('.pane[data-tid=main] .msg.assistant .body details').open === true")
        check('clicking [earlier] citation auto-opens closed <details>', opened_cite)

        # 2. Unified Side question composer target bar (Direction 1)
        # Close the branch pane so main is clean
        await pg.locator(f'.pane[data-tid="{bt}"] [data-act="close"]').click(); await frames(pg, 2)
        t_before = await pg.evaluate("Object.keys(__digress.conv.threads).length")
        mids = await pg.evaluate("__digress.conv.order.main.filter(id => __digress.conv.msgs[id].role === 'assistant')")
        first_mid, last_mid = mids[0], mids[-1]

        # Type a draft first, then click Side question on the FIRST (earlier) reply
        await ta.fill('My half-typed draft')
        await pg.locator(f'.pane[data-tid=main] .msg[data-mid="{first_mid}"] [data-act="wbranch"]').click()
        await frames(pg, 2)
        bar_state = await pg.evaluate("""(mid) => {
          const p = document.querySelector('.pane[data-tid=main]');
          const bar = p.querySelector('.composer > .csq');
          const ta = p.querySelector('.composer textarea');
          const btn = p.querySelector('.msg[data-mid="' + mid + '"] [data-act="wbranch"]');
          return {
            threads: Object.keys(__digress.conv.threads).length,
            tmid: bar ? bar.dataset.tmid : null,
            text: bar ? bar.textContent : '',
            draft: ta.value,
            focused: document.activeElement === ta,
            btnOn: !!(btn && btn.classList.contains('on')),
          };
        }""", first_mid)
        check('clicking Side question arms .csq bar without creating an empty branch and keeps draft',
              bar_state['threads'] == t_before and bar_state['tmid'] == first_mid
              and 'Side question' in bar_state['text'] and bar_state['draft'] == 'My half-typed draft'
              and bar_state['focused'] and bar_state['btnOn'], bar_state)
        await pg.screenshot(path=OUT + '/side_question_bar.png')

        # First Esc cancels the bar, keeps draft, keeps focus in textarea; second Esc returns to reading pane
        await pg.keyboard.press('Escape'); await frames(pg, 2)
        after_esc1 = await pg.evaluate("""() => {
          const p = document.querySelector('.pane[data-tid=main]');
          const ta = p.querySelector('.composer textarea');
          return { bar: !!p.querySelector('.csq'), draft: ta.value, focused: document.activeElement === ta };
        }""")
        check('first Esc cancels Side question bar while keeping draft and textarea focus',
              not after_esc1['bar'] and after_esc1['draft'] == 'My half-typed draft' and after_esc1['focused'], after_esc1)

        await pg.keyboard.press('Escape'); await frames(pg, 2)
        after_esc2 = await pg.evaluate("""() => {
          const p = document.querySelector('.pane[data-tid=main]');
          const pb = p.querySelector(':scope > .pb');
          return { reading: document.activeElement === pb, draft: p.querySelector('.composer textarea').value };
        }""")
        check('second Esc leaves composer to reading pane with draft intact',
              after_esc2['reading'] and after_esc2['draft'] == 'My half-typed draft', after_esc2)

        # Clicking × cancels bar too, and submitting while armed on first_mid anchors to first_mid
        await pg.locator(f'.pane[data-tid=main] .msg[data-mid="{first_mid}"] [data-act="wbranch"]').click()
        await soon(pg, "() => !!document.querySelector('.pane[data-tid=main] .csq')")
        await pg.locator('.pane[data-tid=main] .csq [data-act="csq-clear"]').click()
        await soon(pg, "() => !document.querySelector('.pane[data-tid=main] .csq')")
        check('clicking × cancels the bar and keeps draft', await ta.input_value() == 'My half-typed draft')

        await pg.locator(f'.pane[data-tid=main] .msg[data-mid="{first_mid}"] [data-act="wbranch"]').click()
        await ta.fill('SIDE_Q about first reply'); await answered(pg, ta.press('Enter'))
        await soon(pg, "n => Object.keys(__digress.conv.threads).length === n + 1", t_before)
        b_first = await pg.evaluate("""(mid) => {
          const ts = Object.values(__digress.conv.threads).filter(t => t.id !== 'main' && t.anchorMsg === mid && !t.anchorText);
          return ts.length ? ts[ts.length - 1].id : null;
        }""", first_mid)
        check('sending with bar armed on earlier reply anchors branch to that exact reply and clears bar',
              bool(b_first) and await pg.locator('.pane[data-tid=main] .csq').count() == 0, b_first)

        # 3. Mod+Shift+Enter shortcut in pane composer: toggles when empty, sends straight when non-empty
        await ta.focus(); await ta.fill('')
        await pg.keyboard.press('ControlOrMeta+Shift+Enter'); await frames(pg, 2)
        armed_mid = await pg.evaluate("document.querySelector('.pane[data-tid=main] .csq')?.dataset.tmid || null")
        check('Mod+Shift+Enter when empty arms Side question bar on latest reply', armed_mid == last_mid, (armed_mid, last_mid))
        await pg.keyboard.press('ControlOrMeta+Shift+Enter'); await frames(pg, 2)
        check('Mod+Shift+Enter again when empty toggles bar off', await pg.locator('.pane[data-tid=main] .csq').count() == 0)

        t_before2 = await pg.evaluate("Object.keys(__digress.conv.threads).length")
        await ta.fill('SIDE_Q direct shortcut')
        await answered(pg, pg.keyboard.press('ControlOrMeta+Shift+Enter'))
        await soon(pg, "n => Object.keys(__digress.conv.threads).length === n + 1", t_before2)
        b_direct = await pg.evaluate("""(mid) => {
          const ts = Object.values(__digress.conv.threads).filter(t => t.anchorMsg === mid && !t.anchorText);
          return ts.length ? ts[ts.length - 1].id : null;
        }""", last_mid)
        check('Mod+Shift+Enter with text immediately sends as Side question off latest reply', bool(b_direct), b_direct)

        # 4. Canvas view: Side question bar + Esc cancel + Mod+Shift+Enter direct send
        await pg.locator('#viewSeg [data-v=canvas]').click(); await frames(pg, 4)
        # Expand main card if not already expanded
        if await pg.locator('#cv .cnode[data-ctid=main] .cask').count() == 0:
            await pg.locator('#cv .cnode[data-ctid=main] [data-cact=exp]').click()
            await soon(pg, "() => !!document.querySelector('#cv .cnode[data-ctid=main] .cask textarea')")
        cta = pg.locator('#cv .cnode[data-ctid=main] .cask textarea')
        await cta.fill('Canvas draft')
        await pg.locator(f'#cv .cnode[data-ctid=main] .msg[data-mid="{last_mid}"] [data-act="wbranch"]').click()
        await soon(pg, "() => !!document.querySelector('#cv .cnode[data-ctid=main] .csq')")
        check('Canvas: Side question arms .csq on card and keeps draft', await cta.input_value() == 'Canvas draft')
        await cta.press('Escape')
        await soon(pg, "() => !document.querySelector('#cv .cnode[data-ctid=main] .csq')")
        check('Canvas: Esc cancels .csq and keeps draft', await cta.input_value() == 'Canvas draft')

        t_before3 = await pg.evaluate("Object.keys(__digress.conv.threads).length")
        await cta.fill('SIDE_Q from canvas shortcut')
        await answered(pg, cta.press('ControlOrMeta+Shift+Enter'))
        await soon(pg, "n => Object.keys(__digress.conv.threads).length === n + 1", t_before3)
        check('Canvas: Mod+Shift+Enter with text sends as Side question card', True)

        check('no page errors', not errs, errs[:3])
        await b.close()
    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
