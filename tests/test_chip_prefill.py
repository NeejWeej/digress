"""Prompt chips prefill their composer instead of auto-sending:
empty-pane starters & branch quick chips, highlight/Wiki-edit popover chips,
Wiki editor chips, and Ask about Digress guide chips."""
import asyncio, os, sys
from playwright.async_api import async_playwright
from common import goto_app, launch_args, booted, answered, drawn, soon, frames, calm

OUT = os.path.join(os.path.dirname(__file__), '.artifacts', 'chip_prefill')
os.makedirs(OUT, exist_ok=True)

FAKE_LLM = """
const REPLY = 'Self-attention acts like a soft dictionary lookup where each query compares against every key to produce weights.';
window.__calls = [];
window.fakeLLM = {
  use: async (n) => {
    if (n === 'sample') return async (input, opts) => {
      window.__calls.push({ messages: input, opts });
      if (opts && opts.onText) opts.onText({ text: REPLY, delta: REPLY });
      return { text: REPLY, truncated: false, modelApplied: (opts && opts.model) || 'claude-sonnet-5-5' };
    };
    return null;
  },
};
"""

SEL_JS = """([sel, word]) => {
  const body = document.querySelector(sel);
  const w = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  let n;
  while ((n = w.nextNode())) {
    const i = n.nodeValue.indexOf(word);
    if (i >= 0) {
      const r = document.createRange();
      r.setStart(n, i);
      r.setEnd(n, i + word.length);
      const s = getSelection();
      s.removeAllRanges();
      s.addRange(r);
      break;
    }
  }
  document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
}"""


async def main():
    fails = []
    def check(ok, msg, detail=''):
        print(('  ok  ' if ok else ' FAIL ') + msg + (f'  ({detail})' if detail and not ok else ''))
        if not ok:
            fails.append(msg)

    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())
        ctx = await b.new_context(viewport={'width': 1280, 'height': 840})
        pg = await ctx.new_page()
        errs = []
        pg.on('pageerror', lambda e: errs.append('PAGEERR ' + str(e)))
        await pg.add_init_script(FAKE_LLM)
        await goto_app(pg)
        await booted(pg)

        # 1. Empty main pane starter chips prefill, swap, allow editing, and don't auto-send
        ta = pg.locator('.pane[data-tid="main"] .composer textarea')
        chips = pg.locator('.pane[data-tid="main"] .empty .chip[data-ask]')
        c0 = await chips.nth(0).get_attribute('data-ask')
        c1 = await chips.nth(1).get_attribute('data-ask')
        await chips.nth(0).click(); await frames(pg)
        check(await ta.input_value() == c0, 'starter chip 1 prefills main composer', await ta.input_value())
        check(await pg.evaluate('window.__calls.length') == 0, 'starter chip 1 does not auto-send')
        check(await chips.nth(0).evaluate('e => e.classList.contains("picked")'), 'starter chip 1 marked picked')
        check(await pg.evaluate('document.activeElement === document.querySelector(\'.pane[data-tid="main"] .composer textarea\')'), 'main composer receives focus')

        await chips.nth(1).click(); await frames(pg)
        check(await ta.input_value() == c1, 'starter chip 2 swaps composer text', await ta.input_value())
        check(not await chips.nth(0).evaluate('e => e.classList.contains("picked")')
              and await chips.nth(1).evaluate('e => e.classList.contains("picked")'), 'picked state moves to chip 2')

        await pg.keyboard.type(' — keep it short'); await frames(pg)
        edited_main = c1 + ' — keep it short'
        check(await ta.input_value() == edited_main, 'can edit prefilled starter chip', await ta.input_value())
        check(not await chips.nth(1).evaluate('e => e.classList.contains("picked")'), 'editing clears picked highlight')
        check(await pg.evaluate('window.__calls.length') == 0, 'editing still has not sent')
        await answered(pg, ta.press('Enter')); await drawn(pg)
        sent_main = await pg.evaluate('__digress.conv.msgs[__digress.conv.order.main[0]].content')
        check(sent_main == edited_main, 'Enter sends the edited starter prompt', sent_main)

        # 2. Highlight popover chips (#popChips): prefill, swap, unmodified preserves passage title, edited uses edited title
        await pg.evaluate(SEL_JS, ['.pane[data-tid="main"] .msg.assistant .body', 'soft dictionary lookup'])
        await pg.locator('#pop.show').wait_for()
        q0 = await pg.locator('#popChips .chip').nth(0).get_attribute('data-q')
        q1 = await pg.locator('#popChips .chip').nth(1).get_attribute('data-q')
        n_before = await pg.evaluate('window.__calls.length')
        await pg.locator('#popChips .chip').nth(0).click(); await frames(pg)
        check(await pg.locator('#pop.show').count() == 1, 'clicking highlight chip keeps popover open')
        check(await pg.locator('#popIn').input_value() == q0, 'highlight chip 1 prefills #popIn', await pg.locator('#popIn').input_value())
        check(await pg.evaluate('window.__calls.length') == n_before and await pg.locator('.pane').count() == 1, 'highlight chip 1 does not auto-send or open branch')
        check(await pg.locator('#popChips .chip').nth(0).evaluate('e => e.classList.contains("picked")'), 'highlight chip 1 marked picked')
        check(await pg.evaluate('document.activeElement?.id === "popIn"'), '#popIn receives focus')

        await pg.locator('#popChips .chip').nth(1).click(); await frames(pg)
        check(await pg.locator('#popIn').input_value() == q1, 'highlight chip 2 swaps #popIn text')
        check(not await pg.locator('#popChips .chip').nth(0).evaluate('e => e.classList.contains("picked")')
              and await pg.locator('#popChips .chip').nth(1).evaluate('e => e.classList.contains("picked")'), 'highlight chip picked moves to chip 2')

        # Unmodified submit preserves highlighted passage as branch title
        await answered(pg, pg.locator('#popIn').press('Enter')); await drawn(pg)
        t_unmod = await pg.evaluate('Object.values(__digress.conv.threads).find(t => t.parent === "main")')
        check(t_unmod and 'soft dictionary lookup' in t_unmod['title'], 'unmodified chip submit preserves passage title', t_unmod and t_unmod.get('title'))
        sent_br1 = await pg.evaluate('window.__calls.at(-1).messages.at(-1).content')
        check(q1 in sent_br1, 'unmodified chip submit sends full chip prompt', sent_br1)

        # Edited submit sends edited question and titles from edited question
        await pg.evaluate(SEL_JS, ['.pane[data-tid="main"] .msg.assistant .body', 'query'])
        await pg.locator('#pop.show').wait_for()
        await pg.locator('#popChips .chip').nth(0).click(); await frames(pg)
        await pg.keyboard.type(' with a Python dict'); await frames(pg)
        check(not await pg.locator('#popChips .chip').nth(0).evaluate('e => e.classList.contains("picked")'), 'editing #popIn clears picked chip')
        await answered(pg, pg.locator('#popIn').press('Enter')); await drawn(pg)
        sent_br2 = await pg.evaluate('window.__calls.at(-1).messages.at(-1).content')
        t_ed = await pg.evaluate('Object.values(__digress.conv.threads).filter(t => t.parent === "main").at(-1)')
        check((q0 + ' with a Python dict') in sent_br2, 'edited popover chip sends edited prompt', sent_br2)
        check(t_ed and t_ed['title'] != 'query' and 'Explain' in t_ed['title'], 'edited popover chip titles from edited question', t_ed and t_ed.get('title'))

        # 3. Empty side-branch quick chips prefill without sending
        await pg.evaluate(SEL_JS, ['.pane[data-tid="main"] .msg.assistant .body', 'weights'])
        await pg.locator('#pop.show').wait_for()
        await pg.locator('#popIn').press('Enter'); await frames(pg)  # empty branch
        br3_tid = await pg.evaluate('Object.values(__digress.conv.threads).filter(t => t.parent === "main").at(-1).id')
        br3_pane = pg.locator(f'.pane[data-tid="{br3_tid}"]')
        br3_chip = br3_pane.locator('.empty .chip[data-ask]').nth(2)
        br3_q = await br3_chip.get_attribute('data-ask')
        n_before = await pg.evaluate('window.__calls.length')
        await br3_chip.click(); await frames(pg)
        br3_ta = br3_pane.locator('.composer textarea')
        check(await br3_ta.input_value() == br3_q, 'empty branch quick chip prefills branch composer')
        check(await pg.evaluate('window.__calls.length') == n_before, 'empty branch quick chip does not auto-send')
        check(await br3_chip.evaluate('e => e.classList.contains("picked")'), 'empty branch quick chip marked picked')
        await pg.keyboard.type(' specifically here?'); await frames(pg)
        await answered(pg, br3_ta.press('Enter')); await drawn(pg)
        sent_br3 = await pg.evaluate('window.__calls.at(-1).messages.at(-1).content')
        check((br3_q + ' specifically here?') in sent_br3, 'Enter sends edited branch quick chip prompt', sent_br3)

        # 4. Wiki editor chips ([data-wkchip]) and Wiki Edit popover chips (WIKI_EDIT_CHIPS)
        await pg.locator('#wikiB').click()
        await soon(pg, "() => !!document.querySelector('.pane[data-tid=\"wiki\"] [data-wkact=\"agent\"]')")
        await pg.locator('.pane[data-tid="wiki"] [data-wkact="agent"]').click()
        await soon(pg, "() => !!document.querySelector('.pane[data-tid=\"wiki\"] .wka-chips .chip')")
        wk_chips = pg.locator('.pane[data-tid="wiki"] .wka-chips .chip')
        wk_ta = pg.locator('.pane[data-tid="wiki"] #wkAgentIn')
        w0 = await wk_chips.nth(0).get_attribute('data-wkchip')
        w1 = await wk_chips.nth(1).get_attribute('data-wkchip')
        n_before = await pg.evaluate('window.__calls.length')
        await wk_chips.nth(0).click(); await frames(pg)
        check(await wk_ta.input_value() == w0 and len(w0) > 10, 'Wiki starter chip 1 prefills #wkAgentIn', await wk_ta.input_value())
        check(await pg.evaluate('window.__calls.length') == n_before, 'Wiki starter chip 1 does not auto-send')
        check(await wk_chips.nth(0).evaluate('e => e.classList.contains("picked")'), 'Wiki starter chip 1 marked picked')
        await wk_chips.nth(1).click(); await frames(pg)
        check(await wk_ta.input_value() == w1, 'Wiki starter chip 2 swaps #wkAgentIn')
        check(await wk_chips.nth(1).evaluate('e => e.classList.contains("picked")'), 'Wiki starter chip picked moves to chip 2')

        # Seed a Wiki page and reopen Wiki to verify existing-page editor chips + Wiki Edit popover chips
        await pg.evaluate("""() => {
          __digress.conv.wiki = {
            pages: { overview: { id: 'overview', title: 'Overview', kind: 'md', content: 'Self-attention maps queries against keys to weight values.', order: 0, updated: Date.now() } },
            active: 'overview', chats: [], edits: [],
          };
        }""")
        await pg.locator('.pane[data-tid="wiki"] [data-act="close"]').click()
        await soon(pg, "() => !document.querySelector('.pane[data-tid=\"wiki\"]')")
        await pg.locator('#wikiB').click()
        await soon(pg, "() => !!document.querySelector('.wk-md')")
        await pg.evaluate(SEL_JS, ['.wk-md', 'maps queries against keys'])
        await pg.locator('#pop.show').wait_for()
        await pg.locator('#popMode [data-pmode="edit"]').click(); await frames(pg)
        we0 = await pg.locator('#popChips .chip').nth(0).get_attribute('data-q')
        n_before = await pg.evaluate('window.__calls.length')
        await pg.locator('#popChips .chip').nth(0).click(); await frames(pg)
        check(await pg.locator('#pop.show').count() == 1 and await pg.locator('#popIn').input_value() == we0, 'Wiki Edit chip prefills #popIn without closing popover', await pg.locator('#popIn').input_value())
        check(await pg.evaluate('window.__calls.length') == n_before, 'Wiki Edit chip does not auto-send')
        check(await pg.locator('#popChips .chip').nth(0).evaluate('e => e.classList.contains("picked")'), 'Wiki Edit chip marked picked')
        await pg.screenshot(path=OUT + '/pop_wiki_edit_prefill.png')
        await pg.keyboard.press('Escape'); await frames(pg)

        # 5. Ask about Digress guide chips (.gchips) prefill #guideIn without sending
        await pg.locator('#guideB').click()
        await pg.locator('#guide.open .gchips .chip').first.wait_for()
        g_chips = pg.locator('#guide.open .gchips .chip')
        g0 = (await g_chips.nth(0).text_content()).strip()
        g1 = (await g_chips.nth(1).text_content()).strip()
        n_before = await pg.evaluate('window.__calls.length')
        await g_chips.nth(0).click(); await frames(pg)
        check(await pg.locator('#guideIn').input_value() == g0, 'guide chip 1 prefills #guideIn', await pg.locator('#guideIn').input_value())
        check(await pg.locator('#guide .gm').count() == 0 and await pg.evaluate('window.__calls.length') == n_before, 'guide chip 1 does not auto-send')
        check(not await pg.locator('#guideSend').is_disabled(), 'guide Send button enabled after prefill')
        check(await g_chips.nth(0).evaluate('e => e.classList.contains("picked")'), 'guide chip 1 marked picked')
        await g_chips.nth(1).click(); await frames(pg)
        check(await pg.locator('#guideIn').input_value() == g1, 'guide chip 2 swaps #guideIn')
        await pg.keyboard.type(' on iPad?'); await frames(pg)
        check(not await g_chips.nth(1).evaluate('e => e.classList.contains("picked")'), 'editing #guideIn clears picked highlight')
        await pg.locator('#guideIn').press('Enter')
        await soon(pg, "() => document.querySelectorAll('#guide .gm.u').length === 1")
        check((await pg.locator('#guide .gm.u').first.inner_text()).strip() == g1 + ' on iPad?', 'Enter sends edited guide prompt')
        await pg.keyboard.press('Escape'); await frames(pg)

        # 6. Empty document starter chips (DOC_STARTERS) prefill without sending
        await pg.locator('#newDoc').click()
        await pg.locator('#docPaste').fill('# Test Doc\n\nA short test document for starter chips.')
        await pg.locator('#docGo').click()
        await soon(pg, "() => __digress.conv.doc && document.querySelectorAll('.pane[data-tid=\"main\"] .empty .chip[data-ask]').length >= 1")
        doc_chip = pg.locator('.pane[data-tid="main"] .empty .chip[data-ask]').first
        dq = await doc_chip.get_attribute('data-ask')
        n_before = await pg.evaluate('window.__calls.length')
        await doc_chip.click(); await frames(pg)
        check(await pg.locator('.pane[data-tid="main"] .composer textarea').input_value() == dq, 'doc starter chip prefills main composer')
        check(await pg.evaluate('window.__calls.length') == n_before, 'doc starter chip does not auto-send')
        check(await doc_chip.evaluate('e => e.classList.contains("picked")'), 'doc starter chip marked picked')

        # 7. Narrow/iPad viewport: popover stays within viewport when chip fills multi-line prompt
        await pg.set_viewport_size({'width': 768, 'height': 900}); await calm(pg)
        await pg.evaluate(SEL_JS, ['.docbody', 'short test document'])
        await pg.locator('#pop.show').wait_for()
        await pg.locator('#popChips .chip').nth(4).click(); await frames(pg)  # Quiz me (longest default prompt)
        box = await pg.locator('#pop').bounding_box()
        check(box and box['y'] >= 0 and box['y'] + box['height'] <= 900, 'popover stays within viewport after prefill on iPad width', box)
        await pg.screenshot(path=OUT + '/ipad_pop_prefill.png')

        check(not [e for e in errs if e.startswith('PAGEERR')], 'no page errors', errs[:5])
        await b.close()

    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)


asyncio.run(main())
