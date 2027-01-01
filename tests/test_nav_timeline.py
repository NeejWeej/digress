"""IDE-style navigation & ⌘⇧K Timeline / Visited / Widgets shelf.

  - Cognitive Back/Forward: jumping between branches records a reversible viewport snapshot (#backChip + #fwdChip,
    Alt+← / Alt+→ outside text fields) without mutating drafts; new jumps clear Forward.
  - ⌘⇧K → Timeline → Exchanges: strict chronological / reverse-chronological exchange list grouped into colored
    branch bursts with day and session-gap dividers, live #brPalPrev preview, live text filter, and 1-click jump.
  - ⌘⇧K → Timeline → Visited: per-device attention history (persisted in localStorage) with live preview & jump.
  - ⌘⇧K → Widgets: auto-collected interactive widget shelf (hidden when none exist), live preview, Open, and Beside.
Asserts and exits non-zero."""
import asyncio, datetime, json, sys, time
from playwright.async_api import async_playwright
from common import launch_args, goto_app, booted, soon, frames, settle

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:320])
    if not ok: fails.append(name)

NOW = int(time.time() * 1000)
DAY = 24 * 60 * 60 * 1000
HR = 60 * 60 * 1000
MIN = 60 * 1000
# Anchor seeded timestamps to local noon today/yesterday so a run right after midnight
# never pushes the "earlier today" burst across the day boundary into Yesterday.
_today_noon_dt = datetime.datetime.now().replace(hour=12, minute=0, second=0, microsecond=0)
TODAY_NOON = int(_today_noon_dt.timestamp() * 1000)
YEST_NOON = int((_today_noon_dt - datetime.timedelta(days=1)).timestamp() * 1000)

WIDGET_SRC = """// Compound growth explorer
function init() { return { n: 3 }; }
function view(s) {
  return `<div style="padding:8px;font-family:var(--sans)">
    <b>Compound Growth</b>: <span data-val>${s.n * 10}</span>
    <button data-click="inc">+1</button>
  </div>`;
}
function update(s, e) { return e.id === 'inc' ? { n: s.n + 1 } : s; }
"""

def build_conv(with_widget=True):
    msgs = {}
    order = {'main': [], 'br_a': [], 'br_b': []}
    def add(mid, tid, role, content, ts):
        msgs[mid] = {'id': mid, 'thread': tid, 'role': role, 'content': content, 'ts': ts}
        order[tid].append(mid)

    # Yesterday in main
    add('m1', 'main', 'user', 'Yesterday main question about optics', YEST_NOON)
    add('m2', 'main', 'assistant', 'Optics reply explaining refraction and waves.', YEST_NOON + 5000)
    # Today morning in br_a (2 consecutive turns = 2-turn burst; a1 marked question, a4 marked section)
    add('a1', 'br_a', 'user', 'First aphantasia question in branch A', TODAY_NOON - 3 * HR)
    msgs['a1']['marks'] = {'q': True}
    add('a2', 'br_a', 'assistant', 'Branch A first reply on mental imagery.', TODAY_NOON - 3 * HR + 4000)
    add('a3', 'br_a', 'user', 'Second aphantasia follow-up in branch A', TODAY_NOON - 3 * HR + 2 * MIN)
    add('a4', 'br_a', 'assistant', '## Spatial memory\n\nBranch A second reply on spatial memory.\n\n## Imagery\n\nMore.\n\n## Summary\n\nEnd.', TODAY_NOON - 3 * HR + 2 * MIN + 5000)
    msgs['a4']['marks'] = {'0': True}
    # Today later (>45m gap) in br_b (with optional widget)
    add('b1', 'br_b', 'user', 'Show me a compound growth interactive simulation', TODAY_NOON - 20 * MIN)
    w_reply = (f'Here is an interactive model:\n\n```widget\n{WIDGET_SRC}\n```\n' if with_widget else 'A plain text reply about compound growth.')
    add('b2', 'br_b', 'assistant', w_reply, TODAY_NOON - 20 * MIN + 5000)
    # Most recent back in main
    add('m3', 'main', 'user', 'Latest synthesis question back in main', TODAY_NOON - 5 * MIN)
    add('m4', 'main', 'assistant', 'Final synthesis answer tying optics and growth together.', TODAY_NOON - 5 * MIN + 5000)

    return {
        'id': 'c_navtl', 'title': 'Nav Timeline Test', 'titleKept': True,
        'created': YEST_NOON, 'updated': TODAY_NOON - 5 * MIN + 5000, 'rev': 1,
        'threads': {
            'main': {'id': 'main', 'parent': None, 'title': 'Main', 'created': YEST_NOON},
            'br_a': {'id': 'br_a', 'parent': 'main', 'anchorMsg': 'm2', 'anchorText': 'refraction', 'anchorRange': {'s': 20, 'e': 30}, 'title': 'Aphantasia Notes', 'colorIdx': 0, 'created': TODAY_NOON - 3 * HR},
            'br_b': {'id': 'br_b', 'parent': 'main', 'anchorMsg': 'm2', 'anchorText': 'waves', 'anchorRange': {'s': 35, 'e': 40}, 'title': 'Growth Lab', 'colorIdx': 1, 'created': TODAY_NOON - 20 * MIN},
        },
        'order': order,
        'msgs': msgs,
    }

def seed_script(conv, open_panes):
    ui = {'layout': 'cols', 'view': 'panes', 'open': open_panes, 'collapsed': [], 'sizes': {}}
    return (
        "try{if(window===window.top&&!sessionStorage.getItem('seeded')){sessionStorage.setItem('seeded','1');"
        "localStorage.removeItem('digress:visits');localStorage.removeItem('digress:tldir');"
        f"localStorage.setItem('fakesrv:convs/{conv['id']}',{json.dumps(json.dumps(conv))});"
        f"localStorage.setItem('fakesrv:layout/{conv['id']}',{json.dumps(json.dumps({'devices': {'d1': {'at': NOW, 'ui': ui}}}))});}}}}catch(_){{}}"
    )

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())

        # 1. Conversation WITHOUT widgets: Widgets tab stays hidden
        ctx0 = await b.new_context(viewport={'width': 1320, 'height': 840})
        pg0 = await ctx0.new_page()
        errs0 = []; pg0.on('pageerror', lambda e: errs0.append(str(e)))
        await pg0.add_init_script("window.fakeLLM={use:async()=>null}")
        await pg0.add_init_script(seed_script(build_conv(with_widget=False), ['main']))
        await goto_app(pg0); await booted(pg0)
        await pg0.wait_for_function("__digress.conv && __digress.conv.id === 'c_navtl'")
        await pg0.locator('#brBtn').click(); await pg0.locator('#brPal.show').wait_for()
        check('Widgets tab is hidden when conversation has no widgets',
              await pg0.locator('#brPalWgBtn').is_hidden())
        check('no page errors (no-widget conv)', not errs0, errs0[:3])
        await ctx0.close()

        # 2. Full conversation WITH widgets
        ctx = await b.new_context(viewport={'width': 1320, 'height': 840})
        pg = await ctx.new_page()
        errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.add_init_script("window.fakeLLM={use:async()=>null}")
        await pg.add_init_script(seed_script(build_conv(with_widget=True), ['main']))
        await goto_app(pg); await booted(pg)
        await pg.wait_for_function("__digress.conv && __digress.conv.id === 'c_navtl'")

        # Type a draft in main so we verify Back/Forward never wipes drafts
        ta_main = pg.locator('.pane[data-tid="main"] textarea:not(.pptext)')
        await ta_main.fill('keep my unfinished draft')

        # Open ⌘⇧K -> Timeline -> Exchanges
        await pg.locator('#brBtn').click(); await pg.locator('#brPal.show').wait_for()
        check('Widgets tab shows with count 1 when widget exists',
              await pg.locator('#brPalWgBtn').is_visible()
              and (await pg.locator('#brPalWgCnt').inner_text()).strip() == '1')

        await pg.locator('#brPalFilt [data-brf="timeline"]').click(); await frames(pg)
        check('Timeline shows Exchanges / Visited sub-toggle',
              await pg.locator('#brPalTlSub').is_visible()
              and await pg.locator('#brPalTlSub [data-tlsub="exchanges"].on').count() == 1)

        # Verify strict newest-first order + branch burst grouping + day & gap dividers
        mids_desc = await pg.locator('#brPalList .tl-row').evaluate_all("es => es.map(e => e.dataset.tlMid)")
        check('Timeline Exchanges are strictly newest-first by default',
              mids_desc == ['m3', 'b1', 'a3', 'a1', 'm1'], mids_desc)
        check('Timeline groups consecutive same-branch turns with a turn count',
              await pg.locator('#brPalList .tl-grp').count() == 4
              and await pg.locator('#brPalList .tl-gcnt', has_text='2 turns').count() == 1)
        check('Timeline shows Today/Yesterday day dividers and a session gap divider',
              await pg.locator('#brPalList .tl-day').count() == 2
              and await pg.locator('#brPalList .tl-gap').count() >= 1)

        # Verify per-question and per-section mark badges inside Timeline Exchanges
        a1_badge = await pg.locator('#brPalList .tl-row[data-tl-mid="a1"] .tl-mkbadge').inner_text()
        a3_badge = await pg.locator('#brPalList .tl-row[data-tl-mid="a3"] .tl-mkbadge').inner_text()
        check('Timeline exchange rows show Marked Q and Marked § badges for marked turns',
              'Marked Q' in a1_badge and 'Marked §' in a3_badge, (a1_badge, a3_badge))

        # Collapsing a multi-turn branch burst hides its rows and shows time span + marked count; clicking again expands it
        await pg.locator('#brPalList .tl-gh.can-fold').first.click(); await frames(pg)
        folded_hdr = await pg.locator('#brPalList .tl-gh.folded').first.inner_text()
        check('Clicking a multi-turn burst header collapses its turns and notes contained marks',
              await pg.locator('#brPalList .tl-grp.folded').count() == 1
              and await pg.locator('#brPalList .tl-row').count() == 3
              and '2 marked' in folded_hdr, folded_hdr)
        await pg.locator('#brPalList .tl-gh.folded').first.click(); await frames(pg)
        check('Clicking a collapsed burst header expands its turns again',
              await pg.locator('#brPalList .tl-grp.folded').count() == 0
              and await pg.locator('#brPalList .tl-row').count() == 5)
        # Selecting the marked exchange previews the marked section / question pills
        await pg.locator('#brPalList .tl-row[data-tl-mid="a3"]').click(); await frames(pg)
        mk_prev = await pg.locator('#brPalPrev').inner_text()
        check('Timeline preview shows marked section note for selected exchange',
              'Marked section' in mk_prev and 'Spatial memory' in mk_prev, mk_prev[:260])
        await pg.locator('#brPalList .tl-row[data-tl-mid="m3"]').click(); await frames(pg)
        # Fold bursts / Expand all button toggles all multi-turn bursts at once
        await pg.locator('#brPalTlFold').click(); await frames(pg)
        check('Fold bursts collapses multi-turn bursts and switches label to Expand all',
              await pg.locator('#brPalList .tl-grp.folded').count() == 1
              and (await pg.locator('#brPalTlFold').inner_text()).strip() == 'Expand all')
        await pg.locator('#brPalTlFold').click(); await frames(pg)
        check('Expand all expands them back',
              await pg.locator('#brPalList .tl-grp.folded').count() == 0)

        # Live preview follows arrow keys in Timeline
        prev0 = await pg.locator('#brPalPrev').inner_text()
        check('Preview initially shows the latest exchange (m3)',
              'Latest synthesis question' in prev0 and 'Final synthesis answer' in prev0, prev0[:200])
        await pg.keyboard.press('ArrowDown'); await frames(pg)
        prev1 = await pg.locator('#brPalPrev').inner_text()
        check('ArrowDown moves preview to the next exchange (b1 / Growth Lab)',
              'Growth Lab' in prev1 and 'compound growth' in prev1.lower(), prev1[:200])

        # Flip sort direction to Oldest first
        await pg.locator('#brPalSortDir').click(); await frames(pg)
        mids_asc = await pg.locator('#brPalList .tl-row').evaluate_all("es => es.map(e => e.dataset.tlMid)")
        check('Sort button flips Exchanges to strict oldest-first (no mixed directions)',
              mids_asc == ['m1', 'a1', 'a3', 'b1', 'm3'], mids_asc)
        await pg.locator('#brPalSortDir').click(); await frames(pg)

        # Live filtering narrows exchanges
        await pg.locator('#brPalIn').fill('aphantasia'); await frames(pg)
        mids_filt = await pg.locator('#brPalList .tl-row').evaluate_all("es => es.map(e => e.dataset.tlMid)")
        check('Filter input narrows Timeline exchanges by question/branch',
              mids_filt == ['a3', 'a1'], mids_filt)

        # Jump from Timeline -> opens branch A and records Back snapshot
        await pg.keyboard.press('Enter'); await settle(pg)
        check('Enter on Timeline exchange closes popup and opens branch A',
              await pg.locator('#brPal.show').count() == 0
              and await pg.evaluate("__digress.conv.ui.open.includes('br_a')"))
        check('Back chip appears after jumping from Timeline',
              await pg.locator('#backChip.show').count() == 1)

        # Jump to branch B via #brPal -> creates 2-step Back stack
        await pg.locator('#brBtn').click(); await pg.locator('#brPal.show').wait_for()
        await pg.locator('#brPalFilt [data-brf="timeline"]').click(); await frames(pg)
        await pg.locator('#brPalIn').fill('compound growth'); await frames(pg)
        await pg.keyboard.press('Enter'); await settle(pg)
        check('Second jump opens branch B',
              await pg.evaluate("__digress.conv.ui.open.includes('br_b')"))

        # Alt+← inside textarea must NOT trigger Back (yields to text entry)
        await ta_main.focus()
        await pg.keyboard.press('Alt+ArrowLeft'); await frames(pg)
        check('Alt+← yields while typing inside a composer',
              await pg.evaluate("__digress.conv.ui.open.includes('br_b')"))

        # Blur textarea -> Alt+← goes Back to [main, br_a] (closing br_b) and shows Forward chip!
        await pg.evaluate("document.activeElement.blur()")
        await pg.keyboard.press('Alt+ArrowLeft'); await settle(pg)
        open_after_back1 = await pg.evaluate("__digress.conv.ui.open")
        check('Alt+← steps back to previous workspace (br_b closed, br_a open)',
              'br_a' in open_after_back1 and 'br_b' not in open_after_back1, open_after_back1)
        check('Forward chip appears after going Back',
              await pg.locator('#fwdChip.show').count() == 1)
        check('Back never wipes the unfinished draft in Main',
              await ta_main.input_value() == 'keep my unfinished draft')

        # Second Alt+← goes Back to [main]
        await pg.keyboard.press('Alt+ArrowLeft'); await settle(pg)
        open_after_back2 = await pg.evaluate("__digress.conv.ui.open")
        check('Second Alt+← returns to initial [main] layout',
              open_after_back2 == ['main'], open_after_back2)
        check('Back chip hides once BACK stack is empty while Forward stays visible',
              await pg.locator('#backChip.show').count() == 0
              and await pg.locator('#fwdChip.show').count() == 1)

        # Alt+→ steps Forward back to [main, br_a], then clicking #fwdGo steps to [main, br_a, br_b]
        await pg.keyboard.press('Alt+ArrowRight'); await settle(pg)
        check('Alt+→ steps forward to [main, br_a]',
              await pg.evaluate("__digress.conv.ui.open.includes('br_a') && !__digress.conv.ui.open.includes('br_b')"))
        await pg.locator('#fwdGo').click(); await settle(pg)
        check('Clicking #fwdGo steps forward to include br_b and hides #fwdChip',
              await pg.evaluate("__digress.conv.ui.open.includes('br_b')")
              and await pg.locator('#fwdChip.show').count() == 0)

        # Click inside br_b so Growth Lab is the most recently focused branch, then check Visited
        await pg.locator('.pane[data-tid="br_b"] .pb').click(); await frames(pg)
        await pg.locator('#brBtn').click(); await pg.locator('#brPal.show').wait_for()
        await pg.locator('#brPalFilt [data-brf="timeline"]').click(); await frames(pg)
        await pg.locator('#brPalTlSub [data-tlsub="visited"]').click(); await frames(pg)
        vis_titles = await pg.locator('#brPalList .tl-vrow .tl-vt').all_inner_texts()
        check('Timeline → Visited lists unique recently visited branches with most recent first',
              len(vis_titles) == len(set(vis_titles)) and len(vis_titles) >= 2 and vis_titles[0] == 'Growth Lab', vis_titles)
        vis_prev = await pg.locator('#brPalPrev').inner_text()
        check('Visited preview displays the selected visited branch/turn',
              'Growth Lab' in vis_prev and 'Last focused' in vis_prev, vis_prev[:200])
        await pg.keyboard.press('Escape'); await frames(pg)

        # Reload and confirm Visited survives in localStorage
        await pg.reload(); await booted(pg)
        await pg.wait_for_function("__digress.conv && __digress.conv.id === 'c_navtl'")
        await pg.locator('#brBtn').click(); await pg.locator('#brPal.show').wait_for()
        await pg.locator('#brPalFilt [data-brf="timeline"]').click(); await frames(pg)
        await pg.locator('#brPalTlSub [data-tlsub="visited"]').click(); await frames(pg)
        vis_after_reload = await pg.locator('#brPalList .tl-vrow .tl-vt').all_inner_texts()
        check('Timeline → Visited persists across page reloads',
              len(vis_after_reload) >= 2 and vis_after_reload[0] == 'Growth Lab', vis_after_reload)

        # Widgets shelf: preview hydrates live widget + Beside docks it beside the conversation
        await pg.locator('#brPalFilt [data-brf="widgets"]').click(); await frames(pg)
        wg_txt = await pg.locator('#brPalList .wg-srow').inner_text()
        check('Widgets shelf lists the conversation widget',
              await pg.locator('#brPalList .wg-srow').count() == 1
              and 'compound growth' in wg_txt.lower() and 'Growth Lab' in wg_txt, wg_txt)
        await soon(pg, "() => !!document.querySelector('#brPalPrev .wg-box[data-done]')")
        check('Widget shelf preview hydrates the interactive widget live',
              await pg.locator('#brPalPrev .wg-box[data-done]').count() == 1)
        await pg.locator('#brPalPrev [data-brp-wg-beside]').click()
        await soon(pg, "() => document.querySelector('#brPal.show') === null && !!document.querySelector('.side-panel.open .wg-box.wg-beside, #sidePanel .wg-box.wg-beside, .wg-box.wg-beside')")
        check('Beside button opens the widget beside the conversation',
              await pg.locator('.wg-box.wg-beside').count() == 1)

        check('no page errors', not errs, errs[:3])
        await ctx.close()
        await b.close()
    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
