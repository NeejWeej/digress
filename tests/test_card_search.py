"""Flashcard search:
  1. Cmd+K shows a Cards scope chip once cards exist, searches front/back/quote/convTitle
     client-side (without cluttering Everywhere results), and clicking a hit opens the Cards
     modal focused on that card (in All or Inbox).
  2. Cards -> All tab has a live filter input with match counts and empty state.
  3. Main pane ... menu shows total card count; branch ... menu keeps showing existing card
     count even after new replies are added.
Asserts and exits non-zero."""
import asyncio, sys
from playwright.async_api import async_playwright
from common import ROOT, OUT, launch_args, goto_app, booted, answered, settle, CORS

MAP = {
    'marked.min.js': ROOT + 'marked/marked.min.js',
    'purify.min.js': ROOT + 'dompurify/dist/purify.min.js',
    'highlight.min.js': ROOT + '@highlightjs/cdn-assets/highlight.min.js',
    'tex-svg-full.js': ROOT + 'mathjax/es5/tex-svg-full.js',
    'mermaid.min.js': ROOT + 'mermaid/dist/mermaid.min.js',
    'minisearch@7.1.0/dist/umd/index.js': ROOT + 'minisearch/dist/umd/index.js',
}
FAKE = r"""window.fakeLLM={use:async(n)=>n!=='sample'?null:async(input,opts)=>{
  const q=input[input.length-1].content;
  const out=q.includes('followup')?'A second reply on this branch.':'Little’s Law says L equals lambda times W.';
  opts.onText&&opts.onText({text:out});
  return {text:out,truncated:false};
}};"""

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:300])
    if not ok:
        fails.append(name)

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())
        pg = await b.new_page(viewport={'width': 1300, 'height': 850})
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))

        async def route(r):
            u = r.request.url
            for k, v in MAP.items():
                if u.endswith(k):
                    return await r.fulfill(path=v, content_type='application/javascript', headers=CORS)
            if 'fonts.g' in u:
                return await r.fulfill(body='', content_type='text/css')
            await r.continue_()

        await pg.route('**/*', route)
        await pg.add_init_script(FAKE)
        await goto_app(pg)
        await booted(pg)

        # Create a conversation and a branch
        ta = pg.locator('.pane[data-tid=main] textarea')
        await ta.fill('Explain queueing theory')
        await answered(pg, ta.press('Enter'))
        cid = await pg.evaluate('__digress.conv.id')
        await pg.locator('.pane[data-tid="main"] [data-act="wbranch"]').first.click()
        await ta.fill('Tell me about Little’s Law')
        await answered(pg, ta.press('Enter'))
        await pg.wait_for_function('Object.keys(__digress.conv.threads).length>1')
        tid = await pg.evaluate("Object.keys(__digress.conv.threads).find(t=>t!=='main')")

        # With 0 cards, Cards chip is hidden
        await pg.keyboard.press('Control+k')
        await pg.locator('#pal.show').wait_for()
        chips0 = await pg.evaluate("[...document.querySelectorAll('#palScope button')].map(b=>b.dataset.pscope)")
        check('Cards chip hidden when there are no flashcards', 'cards' not in chips0, chips0)
        await pg.keyboard.press('Escape')

        # Seed 4 cards in the fake server store and reload so loadCards() + markCardButtons() run with cards OFF
        await pg.evaluate("""({cid, tid}) => {
          const now = Date.now();
          const mk = (id, o) => ({ id, conv: cid, convTitle: 'Queueing Notes', thread: tid, status: 'active', created: now, due: now + 86400000, fsrs: null, reviews: [], ...o });
          const cards = [
            mk('k_little', { front: "What is Little's Law?", back: 'L = lambda * W (avg items = arrival rate * avg wait time).', quote: { text: 'L equals lambda times W' }, where: 'Branch' }),
            mk('k_amdahl', { thread: 'main', front: "What does Amdahl's Law bound?", back: 'Maximum speedup from parallelizing a fixed workload.', where: 'Main thread' }),
            mk('k_due', { due: now - 60000, front: 'What is queueing utilization?', back: 'Fraction of time a server is busy (rho = lambda / mu).', where: 'Branch' }),
            mk('k_inbox', { status: 'inbox', due: null, front: 'What is tail latency?', back: 'High-percentile response time such as p99.', where: 'Branch' }),
          ];
          for (const c of cards) localStorage.setItem('fakesrv:cards/' + c.id, JSON.stringify(c));
        }""", {'cid': cid, 'tid': tid})
        await pg.reload()
        await booted(pg)
        await pg.wait_for_function("()=>__digress.cards.size===4")
        await settle(pg)
        # Check ... menu when cards are OFF on a conversation that already has cards (e.g. imported)
        await pg.locator(f'.pane[data-tid="{tid}"] [data-act=pmenu]').click()
        br_off_btn = pg.locator(f'.pane[data-tid="{tid}"] [data-act=mkcards]')
        check('branch ... menu shows existing cards even when flashcards are off',
              await br_off_btn.is_visible() and 'This branch’s cards · 3' in await br_off_btn.inner_text(),
              await br_off_btn.inner_text() if await br_off_btn.is_visible() else 'hidden')
        await br_off_btn.click()
        await pg.locator('#cardsModal.show').wait_for()
        check('clicking branch cards while off opens that branch’s cards without drafting',
              await pg.locator('#cardsModal .kbranch').count() == 1)
        await pg.locator('#cardsModal [data-kact=close]').click()
        await pg.wait_for_function("()=>!document.querySelector('#cardsModal.show')")

        # Turn on flashcards for this conversation via the UI (triggers syncCardsUI -> markCardButtons)
        await pg.locator('#convMore').click()
        await pg.locator('#convMenu.open [data-act=cards]').click()
        await pg.locator('#cardsModal.show').wait_for()
        await pg.locator('#cardsModal [data-kact=on]').click()
        await pg.locator('#cardsModal [data-kact=close]').click()
        await pg.wait_for_function("()=>!document.querySelector('#cardsModal.show')")
        await settle(pg)

        # Check conversation menu and branch menu counts (branch has cards + isn't marked done)
        await pg.locator('#convMore').click()
        main_card_label = await pg.locator('#convMenu.open [data-act=cards]').inner_text()
        check('conversation menu shows total card count', 'Flashcards · 4' in main_card_label, main_card_label)
        await pg.keyboard.press('Escape')

        await pg.locator(f'.pane[data-tid="{tid}"] [data-act=pmenu]').click()
        br_card_label = await pg.locator(f'.pane[data-tid="{tid}"] [data-act=mkcards]').inner_text()
        check('branch ... menu shows existing card count even before done', '3 cards so far' in br_card_label, br_card_label)
        await pg.keyboard.press('Escape')

        # Open Cmd+K -> Cards chip appears and hides back when front matches (no spoiler)
        await pg.keyboard.press('Control+k')
        await pg.locator('#pal.show').wait_for()
        chips1 = await pg.evaluate("[...document.querySelectorAll('#palScope button')].map(b=>b.dataset.pscope)")
        check('Cards chip appears in Cmd+K once cards exist', 'cards' in chips1, chips1)

        await pg.locator('#palScopeBtn').click()
        await pg.locator('#palScope [data-pscope=cards]').click()
        await pg.locator('#palIn').fill('Little')
        await pg.wait_for_function("()=>document.querySelectorAll('#palRes .pr.pcard').length===1")
        has_back_on_front = await pg.locator('#palRes .pr.pcard .psb').count()
        check('Cmd+K Cards hides back preview when query matches front (no spoiler)', has_back_on_front == 0, has_back_on_front)

        # Searching back-only term reveals back preview
        await pg.locator('#palIn').fill('arrival rate')
        await pg.wait_for_function("()=>document.querySelectorAll('#palRes .pr.pcard .psb').length===1")
        hit_text = await pg.locator('#palRes .pr.pcard').first.inner_text()
        check('Cmd+K Cards shows back preview when query matches back', "Little's Law" in hit_text and 'arrival rate' in hit_text, hit_text)

        # Clicking a non-due active card opens Cards -> All focused on k_little, with answers hidden by default
        await pg.locator('#palRes .pr.pcard').first.click()
        await pg.locator('#cardsModal.show').wait_for()
        focused_id = await pg.evaluate("document.querySelector('#cardsModal .kitem.kfocus')?.dataset.kid")
        check('clicking non-due active card opens Cards -> All focused on that card', focused_id == 'k_little', focused_id)

        bk_vis0 = await pg.locator('#cardsModal .kitem[data-kid=k_little] .kbk').is_visible()
        check('All cards hides answers by default', not bk_vis0)

        # Clicking front toggles answer visibility
        await pg.locator('#cardsModal .kitem[data-kid=k_little] .kfr').click()
        bk_vis1 = await pg.locator('#cardsModal .kitem[data-kid=k_little] .kbk').is_visible()
        check('clicking card front reveals its answer', bk_vis1)

        # Show answers / Hide answers toggle works
        await pg.locator('#cardsModal [data-kact=showall]').click()
        check('Show answers reveals all backs', await pg.locator('#cardsModal .kitem[data-kid=k_amdahl] .kbk').is_visible())
        await pg.locator('#cardsModal [data-kact=showall]').click()
        check('Hide answers hides all backs again', not await pg.locator('#cardsModal .kitem[data-kid=k_amdahl] .kbk').is_visible())

        # Due card has Review button in All cards; non-due does not
        check('due card shows Review button in All cards', await pg.locator('#cardsModal .kitem[data-kid=k_due] [data-kact=reviewcard]').count() == 1)
        check('non-due card does not show Review button in All cards', await pg.locator('#cardsModal .kitem[data-kid=k_little] [data-kact=reviewcard]').count() == 0)

        # Filter box in Cards -> All tab (auto-reveals back when query matches back)
        flt = pg.locator('#cardsModal .ksearch-in')
        check('Cards -> All shows filter input', await flt.is_visible())
        await flt.fill('parallelizing')
        await pg.wait_for_function("()=>document.querySelectorAll('#cardsModal .klist .kitem').length===1")
        cnt = await pg.locator('#cardsModal .ksearch-n').inner_text()
        only_id = await pg.evaluate("document.querySelector('#cardsModal .klist .kitem')?.dataset.kid")
        check('Cards -> All filter narrows list and shows count', cnt == '1 of 3' and only_id == 'k_amdahl', f'{cnt} / {only_id}')
        check('Cards -> All auto-reveals back when filter matched back', await pg.locator('#cardsModal .kitem[data-kid=k_amdahl] .kbk').is_visible())

        await flt.fill('nonexistent_xyz')
        await pg.wait_for_function("()=>document.querySelector('#cardsModal .klist .kempty')!==null")
        check('Cards -> All filter shows empty state when nothing matches', 'No cards match' in await pg.locator('#cardsModal .klist .kempty').inner_text())

        # Clear filter and click Review on due card -> jumps to Review tab with that card unflipped
        await flt.fill('')
        await pg.wait_for_function("()=>document.querySelectorAll('#cardsModal .klist .kitem').length===3")
        await pg.locator('#cardsModal .kitem[data-kid=k_due] [data-kact=reviewcard]').click()
        rev_tab = await pg.evaluate("document.querySelector('#cardsModal .ktabs button.on')?.dataset.ktab")
        rev_face = await pg.locator('#cardsModal .kface').first.inner_text()
        check('Review button in All cards jumps to Review tab on that card', rev_tab == 'review' and 'queueing utilization' in rev_face, f'{rev_tab} / {rev_face}')

        await pg.locator('#cardsModal [data-kact=close]').click()
        await pg.wait_for_function("()=>!document.querySelector('#cardsModal.show')")

        # Clicking a DUE card from Cmd+K jumps straight to Review tab on that card
        await pg.keyboard.press('Control+k')
        await pg.locator('#pal.show').wait_for()
        await pg.locator('#palScopeBtn').click()
        await pg.locator('#palScope [data-pscope=cards]').click()
        await pg.locator('#palIn').fill('utilization')
        await pg.wait_for_function("()=>document.querySelectorAll('#palRes .pr.pcard').length===1")
        check('Cmd+K Cards hides back on due card front match', await pg.locator('#palRes .pr.pcard .psb').count() == 0)
        await pg.locator('#palRes .pr.pcard').first.click()
        await pg.locator('#cardsModal.show').wait_for()
        rev_tab2 = await pg.evaluate("document.querySelector('#cardsModal .ktabs button.on')?.dataset.ktab")
        rev_face2 = await pg.locator('#cardsModal .kface').first.inner_text()
        check('clicking due card hit in Cmd+K jumps straight to Review tab', rev_tab2 == 'review' and 'queueing utilization' in rev_face2, f'{rev_tab2} / {rev_face2}')

        await pg.locator('#cardsModal [data-kact=close]').click()
        await pg.wait_for_function("()=>!document.querySelector('#cardsModal.show')")

        # Clicking an inbox card from Cmd+K opens Cards -> Inbox focused on k_inbox
        await pg.keyboard.press('Control+k')
        await pg.locator('#pal.show').wait_for()
        await pg.locator('#palScopeBtn').click()
        await pg.locator('#palScope [data-pscope=cards]').click()
        await pg.locator('#palIn').fill('p99')
        await pg.wait_for_function("()=>document.querySelectorAll('#palRes .pr.pcard').length===1")
        inbox_hit = await pg.locator('#palRes .pr.pcard').first.inner_text()
        check('Cmd+K Cards finds inbox card and labels it Inbox', 'Inbox' in inbox_hit and 'tail latency' in inbox_hit, inbox_hit)

        await pg.locator('#palRes .pr.pcard').first.click()
        await pg.locator('#cardsModal.show').wait_for()
        focused_inbox = await pg.evaluate("document.querySelector('#cardsModal .kitem.kfocus')?.dataset.kid")
        active_tab = await pg.evaluate("document.querySelector('#cardsModal .ktabs button.on')?.dataset.ktab")
        check('clicking inbox card hit opens Cards -> Inbox focused on that card', active_tab == 'inbox' and focused_inbox == 'k_inbox', f'{active_tab} / {focused_inbox}')

        # Sidebar Review defaults to the current conversation when it has cards, with All conversations first in the custom picker
        await pg.locator('#cardsModal [data-kact=close]').click()
        await pg.wait_for_function("()=>!document.querySelector('#cardsModal.show')")
        cur_cid = await pg.evaluate("() => __digress.conv.id")
        await pg.locator('#reviewBtn').click()
        await pg.locator('#cardsModal.show').wait_for()
        check('sidebar Review defaults to current conversation when it has cards',
              await pg.locator('#cardsModal [data-kscope]').input_value() == cur_cid)
        await pg.locator('#cardsModal [data-ktab=all]').click()
        await pg.locator('#cardsModal .kscope-btn').click()
        await pg.locator('#cardsModal .kscope-pop:not([hidden])').wait_for()
        first_pick = await pg.locator('#cardsModal .kscope-it').first.get_attribute('data-kpick')
        check('custom conversation picker lists All conversations first', first_pick == 'all', first_pick)
        await pg.screenshot(path=OUT + '/cards_scope_picker.png')
        await pg.locator('#cardsModal .kscope-it[data-kpick="all"]').click()
        check('selecting All conversations in custom picker switches scope to all',
              await pg.locator('#cardsModal [data-kscope]').input_value() == 'all')

        check('no page errors', not errs, errs[:3])
        await b.close()

    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
