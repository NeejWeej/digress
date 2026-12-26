"""Branches popup (Mod+Shift+K and the sidebar Branches expand icon):
  - opens via Mod+Shift+K (including while typing) and via #treePop in the sidebar
  - shows the full branch tree with the last-visited branch (.cur) pre-selected (.sel)
  - supports ArrowUp/ArrowDown + Enter navigation and type-to-filter
  - supports hiding branches with the eye button, Undo toast, showing hidden branches, individual unhide, and Unhide all
  - shows subtle writing/unread cues (.rbadge, .rready, footer count, folded parent .hid.rready), including off-screen panes and across reloads
  - closes on Escape, backdrop click, or selecting a branch
  - works cleanly on mobile (closes the sidebar drawer, shows hidden-branch bar, and fits within the viewport)
Asserts and exits non-zero."""
import asyncio, sys
from playwright.async_api import async_playwright
from common import ROOT, OUT, launch_args, goto_app, booted, answered, frames, saved, CORS

MAP = {
    'marked.min.js': ROOT + 'marked/marked.min.js',
    'purify.min.js': ROOT + 'dompurify/dist/purify.min.js',
    'highlight.min.js': ROOT + '@highlightjs/cdn-assets/highlight.min.js',
    'tex-svg-full.js': ROOT + 'mathjax/es5/tex-svg-full.js',
    'mermaid.min.js': ROOT + 'mermaid/dist/mermaid.min.js',
}
FAKE = r"""window.__gates=[];window.__go=()=>{const g=window.__gates.shift();g&&g()};
window.fakeLLM={use:async(n)=>n!=='sample'?null:async(input,opts)=>{
  const q=JSON.stringify(input[input.length-1].content);
  if(q.includes('slow'))await new Promise(r=>window.__gates.push(r));
  const out=q.includes('gradients')
    ? '## Gradient intuition\n\nSteepest ascent.\n\n## Chain rule\n\nBackprop decomposes derivatives.\n\n## Conditioning\n\nCurvature scales steps.'
    : 'Alpha explains gradients. Beta explains momentum. Gamma explains adam.';
  opts.onText&&opts.onText({text:out});return {text:out,truncated:false}}};"""

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:300])
    if not ok:
        fails.append(name)

async def select_and_branch(pg, pane_sel, phrase, question):
    before = set(await pg.evaluate("Object.keys(__digress.conv.threads)"))
    ok = await pg.evaluate("""([sel, phrase]) => {
      const root = document.querySelector(sel);
      if (!root) return false;
      const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let n;
      while ((n = w.nextNode())) {
        const i = n.nodeValue.indexOf(phrase);
        if (i >= 0) {
          const r = document.createRange();
          r.setStart(n, i); r.setEnd(n, i + phrase.length);
          const s = getSelection(); s.removeAllRanges(); s.addRange(r);
          document.dispatchEvent(new MouseEvent('mouseup', {bubbles: true}));
          return true;
        }
      }
      return false;
    }""", [pane_sel, phrase])
    assert ok, f"phrase {phrase!r} not found in {pane_sel}"
    await pg.locator('#popIn').fill(question)
    await answered(pg, pg.locator('#popIn').press('Enter'))
    after = set(await pg.evaluate("Object.keys(__digress.conv.threads)"))
    return list(after - before)[0]

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())
        pg = await b.new_page(viewport={'width': 1400, 'height': 820})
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

        check('#treePop hidden before any branches exist', not await pg.locator('#treePop').is_visible())
        check('#brBtn always visible in top bar even at 0 branches', await pg.locator('#brBtn').is_visible())

        # Clicking #brBtn and the Digress logo (.brand Easter egg) both open #brPal
        await pg.locator('#brBtn').click()
        await frames(pg)
        check('#brBtn opens #brPal at 0 branches', await pg.locator('#brPal.show').count() == 1)
        await pg.keyboard.press('Escape')
        await frames(pg)
        await pg.locator('.brand').click()
        await frames(pg)
        check('.brand logo click (Easter egg) opens #brPal', await pg.locator('#brPal.show').count() == 1)
        await pg.keyboard.press('Escape')
        await frames(pg)

        ta = pg.locator('.pane[data-tid=main] textarea')
        await ta.fill('Explain optimizers')
        await answered(pg, ta.press('Enter'))

        b1 = await select_and_branch(pg, '.pane[data-tid=main] .msg.assistant .body', 'gradients', 'Why gradients?')
        await pg.locator(f'.pane[data-tid="{b1}"] .ph [data-act=close]').click()
        await frames(pg)
        b2 = await select_and_branch(pg, '.pane[data-tid=main] .msg.assistant .body', 'momentum', 'Why momentum?')
        b3 = await select_and_branch(pg, '.pane[data-tid=main] .msg.assistant .body', 'adam', 'Why adam?')

        check('#treePop visible once branches exist', await pg.locator('#treePop').is_visible())
        check('#brBtn shows live branch count (3)', (await pg.locator('#brBtn .brcnt').inner_text()).strip() == '3')

        # Branch ribbon marks via .sdot[data-markbranch], branch ⋯ menu, and #brPal Marked + Sections filters
        await pg.locator(f'.pane[data-tid="{b2}"] .ph .sdot[data-markbranch="{b2}"]').click()
        await frames(pg)
        check('clicking branch .sdot toggles colored ribbon mark (.sdot.marked + t.marked)',
              await pg.locator(f'.pane[data-tid="{b2}"] .ph .sdot.marked').count() == 1
              and await pg.evaluate(f"__digress.conv.threads['{b2}'].marked === true && !__digress.conv.threads['{b2}'].resolved"))
        check('parent branch chip shows colored ribbon badge (.bchip.marked .bmk)',
              await pg.locator(f'.pane[data-tid=main] .bchip.marked[data-tid="{b2}"] .bmk').count() == 1)
        check('#brBtn shows total mark count badge', (await pg.locator('#brBtn .brmk').inner_text()).strip() == '1')

        # Open closed branch b1, mark a section heading inside it, then close b1
        await pg.locator(f'#tree .mnode[data-map="{b1}"]').click()
        await frames(pg)
        await pg.locator(f'.pane[data-tid="{b1}"] .sec-h .sec-mk').nth(1).click()
        await frames(pg)
        await pg.locator(f'.pane[data-tid="{b1}"] .ph [data-act=close]').click()
        await frames(pg)
        check('#tree shows inner-mark count badge (.mkm) on b1 and #brBtn updates to 2',
              (await pg.locator(f'#tree .mnode[data-map="{b1}"] .mkm').inner_text()).strip() == '1'
              and (await pg.locator('#brBtn .brmk').inner_text()).strip() == '2')

        # Reload so b1 is completely unmounted (testing Markdown heading label fallback in #brPal)
        await saved(pg, layout=True)
        await pg.reload()
        await booted(pg)
        await pg.locator('#brBtn').click()
        await frames(pg)
        await pg.locator('#brPalFilt [data-brf=marked]').click()
        await frames(pg)
        mk_nodes = await pg.evaluate("[...document.querySelectorAll('#brPalList .mnode:not(.ctx)')].map(n=>n.dataset.map)")
        ctx_nodes = await pg.evaluate("[...document.querySelectorAll('#brPalList .mnode.ctx')].map(n=>n.dataset.map)")
        sec_lbls = await pg.evaluate("[...document.querySelectorAll('#brPalList .mmark-row .mmark-lbl')].map(e=>e.textContent)")
        check('Marked filter shows pruned tree (dimmed main ancestor, marked b2 and b1 with Markdown-resolved section, fold chevrons, no separate toggle)',
              set(mk_nodes) == {b1, b2} and ctx_nodes == ['main'] and sec_lbls == ['Chain rule']
              and await pg.locator('#brPalList [data-mkfold="main"]').count() == 1
              and await pg.locator('#brPalSec').count() == 0,
              (mk_nodes, ctx_nodes, sec_lbls))
        # Folding main inside Marked collapses its subtree without mutating conv.ui.tfold
        await pg.locator('#brPalList [data-mkfold="main"]').click()
        await frames(pg)
        check('folding in Marked hides subtree with +N badge without touching conv.ui.tfold',
              await pg.locator('#brPalList .mnode').count() == 1
              and '+2' in await pg.locator('#brPalList .mnode[data-map="main"] .hid').inner_text()
              and await pg.evaluate("!( __digress.conv.ui.tfold || [] ).includes('main')"))
        await pg.locator('#brPalList [data-mkfold="main"]').click()
        await frames(pg)
        # With Preview on, first click previews the saved section (locked against hover), second click / Open jumps straight to it
        await pg.locator('#brPalList .mmark-row').first.click()
        await frames(pg)
        check('first click on a saved section in #brPal previews it in #brPalPrev',
              await pg.locator('#brPal.show').count() == 1
              and 'Backprop decomposes derivatives' in await pg.locator('#brPalPrev').inner_text())
        # Hovering another row does not hijack the locked preview
        await pg.locator(f'#brPalList .mnode[data-map="{b2}"]').hover()
        await frames(pg)
        check('moving pointer over another row keeps preview fixed on the selected item',
              'Backprop decomposes derivatives' in await pg.locator('#brPalPrev').inner_text())
        await pg.locator('#brPalList .mmark-row').first.click()
        await frames(pg, 2)
        check('clicking the selected saved section in #brPal opens the closed branch and closes #brPal',
              await pg.locator('#brPal.show').count() == 0
              and await pg.locator(f'.pane[data-tid="{b1}"]').count() == 1)
        # Re-open #brPal, check always-visible × on section mark + Undo toast, then remove and unmark b2 via .sdot
        await pg.locator('#brBtn').click()
        await frames(pg)
        await pg.locator('#brPalFilt [data-brf=marked]').click()
        await frames(pg)
        rm_op = await pg.evaluate("parseFloat(getComputedStyle(document.querySelector('#brPalList .mmark-row .mmark-rm')).opacity || '0')")
        check('always-visible × without hovering in #brPal Marked view', rm_op > 0.4, rm_op)
        await pg.locator('#brPalList .mmark-row .mmark-rm').first.click()
        await frames(pg)
        check('inline × in #brPal removes the saved section mark and offers Undo',
              await pg.locator('#brPalList .mmark-row').count() == 0
              and 'Undo' in await pg.locator('#toast').inner_text())
        await pg.locator('#toast .tact').click()
        await frames(pg)
        check('Undo toast restores the removed saved section mark in #brPal',
              await pg.locator('#brPalList .mmark-row').count() == 1)
        await pg.locator('#brPalList .mmark-row .mmark-rm').first.click()
        await frames(pg)
        await pg.locator(f'#brPalList .mnode[data-map="{b2}"] .sdot[data-markbranch="{b2}"]').click()
        await frames(pg)
        check('clicking .sdot inside #brPal unmarks b2 and shows clean empty state',
              await pg.locator('#brPalList .mnode').count() == 0
              and 'Nothing marked' in await pg.locator('#brPalList').inner_text())
        await pg.keyboard.press('Escape')
        await frames(pg)
        # Restore b1 closed & b3 as last-visited for the remaining existing checks below
        await pg.locator(f'.pane[data-tid="{b1}"] .ph [data-act=close]').click()
        await pg.locator(f'.pane[data-tid="{b3}"] .ph').click()
        await frames(pg)

        # Open via sidebar expand icon
        await pg.locator('#treePop').click()
        await frames(pg)
        check('#treePop opens #brPal', await pg.locator('#brPal.show').count() == 1)
        check('last-visited branch (b3) is pre-selected (.sel and .cur)',
              await pg.evaluate("document.querySelector('#brPal .mnode.sel')?.dataset.map") == b3,
              await pg.evaluate("document.querySelector('#brPal .mnode.sel')?.dataset.map"))

        # Escape closes it
        await pg.keyboard.press('Escape')
        await frames(pg)
        check('Escape closes #brPal', await pg.locator('#brPal.show').count() == 0)

        # Mod+Shift+K opens it even while typing in composer, and toggles closed
        await ta.focus()
        await pg.keyboard.press('ControlOrMeta+Shift+KeyK')
        await frames(pg)
        check('Mod+Shift+K opens #brPal while typing', await pg.locator('#brPal.show').count() == 1)

        # Filter by text and press Enter to open closed branch b1
        await pg.locator('#brPalIn').fill('gradients')
        await frames(pg)
        rows = await pg.evaluate("[...document.querySelectorAll('#brPalList .mnode')].map(n=>n.dataset.map)")
        check('filtering narrows to matching branch', rows == [b1], rows)
        await pg.keyboard.press('Enter')
        await frames(pg)
        check('Enter opens matched branch beside main and closes popup',
              await pg.locator('#brPal.show').count() == 0 and await pg.evaluate("__digress.conv.ui.open[1]") == b1,
              await pg.evaluate("__digress.conv.ui.open"))
        check('…and selects that pane (.pane.cur)',
              await pg.evaluate("document.querySelector('#panes > .pane.cur')?.dataset.tid") == b1,
              await pg.evaluate("document.querySelector('#panes > .pane.cur')?.dataset.tid"))

        # Selecting an already-open branch (b2) also marks it as the active pane (.pane.cur)
        await pg.keyboard.press('ControlOrMeta+Shift+KeyK')
        await frames(pg)
        await pg.locator('#brPalIn').fill('momentum')
        await frames(pg)
        await pg.keyboard.press('Enter')
        await frames(pg)
        check('picking an already-open branch selects its pane (.pane.cur)',
              await pg.evaluate("document.querySelector('#panes > .pane.cur')?.dataset.tid") == b2,
              await pg.evaluate("document.querySelector('#panes > .pane.cur')?.dataset.tid"))

        # Non-matching filter shows empty state
        await pg.keyboard.press('ControlOrMeta+Shift+KeyK')
        await frames(pg)
        await pg.locator('#brPalIn').fill('zzzzzznotfound')
        await frames(pg)
        check('non-matching filter shows empty message', 'No matching branches' in await pg.locator('#brPalList').inner_text())

        # Clear filter, test ArrowDown + Enter
        await pg.locator('#brPalIn').fill('')
        await frames(pg)
        first_sel = await pg.evaluate("document.querySelector('#brPal .mnode.sel')?.dataset.map")
        await pg.keyboard.press('ArrowDown')
        await frames(pg)
        next_sel = await pg.evaluate("document.querySelector('#brPal .mnode.sel')?.dataset.map")
        check('ArrowDown moves selection', next_sel != first_sel, (first_sel, next_sel))
        await pg.keyboard.press('ControlOrMeta+Shift+KeyK')
        await frames(pg)
        check('Mod+Shift+K again toggles #brPal closed', await pg.locator('#brPal.show').count() == 0)

        # Hiding branches via the eye button inside #brPal and getting them back
        await pg.keyboard.press('ControlOrMeta+Shift+KeyK')
        await frames(pg)
        row_b1 = pg.locator(f'#brPalList .mnode[data-map="{b1}"]')
        await row_b1.hover()
        await row_b1.locator('[data-hideb]').click()
        await frames(pg)
        check('eye button hides branch from #brPalList', await pg.locator(f'#brPalList .mnode[data-map="{b1}"]').count() == 0)
        check('#brPalHid offers to show hidden branch', 'Show 1 hidden branch' in await pg.locator('#brPalHid').inner_text(), await pg.locator('#brPalHid').inner_text())
        check('#brPalFoot notes hidden count', '1 hidden' in await pg.locator('#brPalFoot').inner_text(), await pg.locator('#brPalFoot').inner_text())
        check('hiding offers an Undo toast', 'Undo' in await pg.locator('#toast').inner_text(), await pg.locator('#toast').inner_text())
        await pg.locator('#toast .tact').click()
        await frames(pg)
        check('Undo toast immediately restores hidden branch in #brPal',
              await pg.locator(f'#brPalList .mnode[data-map="{b1}"]').count() == 1 and await pg.locator('#brPalHid button').count() == 0)

        # Hide two branches, close and reopen #brPal, reveal them, unhide one individually, then Unhide all
        await row_b1.hover()
        await row_b1.locator('[data-hideb]').click()
        await frames(pg)
        row_b2 = pg.locator(f'#brPalList .mnode[data-map="{b2}"]')
        await row_b2.hover()
        await row_b2.locator('[data-hideb]').click()
        await frames(pg)
        await pg.keyboard.press('Escape')
        await frames(pg)
        await pg.keyboard.press('ControlOrMeta+Shift+KeyK')
        await frames(pg)
        check('reopening #brPal still shows hidden-branches recovery bar',
              'Show 2 hidden branches' in await pg.locator('#brPalHid').inner_text(),
              await pg.locator('#brPalHid').inner_text())
        # Filtering for a hidden branch keeps the recovery bar available and reveals it on click
        await pg.locator('#brPalIn').fill('gradients')
        await frames(pg)
        check('filtered empty state still offers Show hidden',
              'No matching branches' in await pg.locator('#brPalList').inner_text()
              and 'Show 2 hidden branches' in await pg.locator('#brPalHid').inner_text())
        await pg.locator('#brPalHid [data-showhid]').click()
        await frames(pg)
        check('Show hidden reveals matching hidden branch even while filtered',
              await pg.locator(f'#brPalList .mnode.hiddenb[data-map="{b1}"]').count() == 1)
        await pg.locator('#brPalIn').fill('')
        await frames(pg)
        await pg.screenshot(path=OUT + '/brpal_hidden_shown.png')
        # Individual unhide on b1 via eye button
        await pg.locator(f'#brPalList .mnode.hiddenb[data-map="{b1}"]').hover()
        await pg.locator(f'#brPalList .mnode.hiddenb[data-map="{b1}"] [data-hideb]').click()
        await frames(pg)
        check('eye button on revealed hidden branch unhides just that one',
              await pg.locator(f'#brPalList .mnode.hiddenb[data-map="{b1}"]').count() == 0
              and await pg.locator(f'#brPalList .mnode.hiddenb[data-map="{b2}"]').count() == 1)
        # Unhide all restores the remaining hidden branch and cleans up showHidden
        await pg.locator('#brPalHid [data-unhideall]').click()
        await frames(pg)
        check('Unhide all restores remaining hidden branches and clears bar',
              await pg.locator(f'#brPalList .mnode.hiddenb').count() == 0
              and await pg.locator('#brPalHid button').count() == 0
              and await pg.evaluate("!__digress.conv.ui.showHidden"))
        await pg.keyboard.press('Escape')
        await frames(pg)

        # Unread / writing cues in #brPal (and persistence across reload)
        p_b2 = pg.locator(f'.pane[data-tid="{b2}"]')
        if not await p_b2.count():
            await pg.locator(f'#tree .mnode[data-map="{b2}"]').click()
            await frames(pg)
        await p_b2.locator('textarea').fill('A slow follow-up in b2')
        await p_b2.locator('textarea').press('Enter')
        await pg.wait_for_function(f"__digress.conv.msgs[__digress.conv.order['{b2}'].slice(-1)[0]].pending")
        await p_b2.locator('[data-act=close]').click()
        await frames(pg)

        await pg.keyboard.press('ControlOrMeta+Shift+KeyK')
        await frames(pg)
        check('#brPal shows writing indicator for closed streaming branch',
              await pg.locator(f'#brPalList .mnode[data-map="{b2}"] > .rbadge.writing').count() == 1)
        check('top-bar #brBtn does not light up .has-unread while only writing',
              await pg.locator('#brBtn.has-unread').count() == 0)
        check('Unread tab count includes currently writing branch and footer shows 1 writing',
              (await pg.locator('#brPalUnCnt').inner_text()).strip() == '1'
              and '1 writing' in await pg.locator('#brPalFoot').inner_text(),
              await pg.locator('#brPalFoot').inner_text())
        await pg.locator('#brPalFilt [data-brf=unread]').click()
        await frames(pg)
        check('Unread tab lists currently writing branch with writing badge',
              await pg.locator(f'#brPalList .mnode[data-map="{b2}"] > .rbadge.writing').count() == 1)
        await pg.wait_for_function("window.__gates.length > 0")
        await pg.evaluate('window.__go()')
        await pg.wait_for_function(f"!__digress.conv.msgs[__digress.conv.order['{b2}'].slice(-1)[0]].pending")
        await frames(pg, 2)
        check('#brPal Unread tab updates live from writing to Ready + .has-unread on #brBtn',
              await pg.locator(f'#brPalList .mnode.rready[data-map="{b2}"] > .rbadge.ready').count() == 1
              and '1 unread' in await pg.locator('#brPalFoot').inner_text()
              and 'writing' not in await pg.locator('#brPalFoot').inner_text()
              and await pg.locator('#brBtn.has-unread').count() == 1,
              await pg.locator('#brPalFoot').inner_text())
        await pg.locator('#brPalFilt [data-brf=all]').click()
        await frames(pg)
        await pg.screenshot(path=OUT + '/brpal_unread.png')

        # Fold main in #brPal and confirm folded parent's +N pill reflects unread descendant
        await pg.locator('#brPalList .mnode[data-map="main"] [data-tfold]').click()
        await frames(pg)
        check('folded parent .hid pill shows subtle unread cue when descendant is unread',
              await pg.locator('#brPalList .mnode[data-map="main"] > .hid.rready').count() == 1)
        await pg.locator('#brPalList .mnode[data-map="main"] [data-tfold]').click()
        await frames(pg)
        await pg.keyboard.press('Escape')
        await frames(pg)

        # Reload page: unread cue persists in #brPal without touching conv / conv.ui
        await saved(pg, layout=True)
        await pg.reload()
        await booted(pg)
        await pg.keyboard.press('ControlOrMeta+Shift+KeyK')
        await frames(pg)
        check('unread cue persists across reload in #brPal',
              await pg.locator(f'#brPalList .mnode.rready[data-map="{b2}"] > .rbadge.ready').count() == 1)
        check('unread state is not saved inside conv or conv.ui',
              'unread' not in await pg.evaluate("JSON.stringify(__digress.conv)"))
        # Opening the unread branch from #brPal clears its cue (double-click opens directly even when Preview is on)
        await pg.locator(f'#brPalList .mnode[data-map="{b2}"]').dblclick()
        await frames(pg, 2)
        await pg.keyboard.press('ControlOrMeta+Shift+KeyK')
        await frames(pg)
        check('opening the branch from #brPal clears its unread cue',
              await pg.locator('#brPalList .rbadge').count() == 0
              and 'unread' not in await pg.locator('#brPalFoot').inner_text())
        await pg.keyboard.press('Escape')
        await frames(pg)

        # Visible streaming branch also appears in Unread with writing badge, then clears live once finished in view
        p_b2 = pg.locator(f'.pane[data-tid="{b2}"]')
        await p_b2.locator('textarea').fill('A slow visible question in b2')
        await p_b2.locator('textarea').press('Enter')
        await pg.wait_for_function(f"__digress.conv.msgs[__digress.conv.order['{b2}'].slice(-1)[0]].pending")
        await pg.keyboard.press('ControlOrMeta+Shift+KeyK')
        await frames(pg)
        await pg.locator('#brPalFilt [data-brf=unread]').click()
        await frames(pg)
        check('visible streaming branch appears in Unread tab with writing badge (without #brBtn.has-unread)',
              await pg.locator(f'#brPalList .mnode[data-map="{b2}"] > .rbadge.writing').count() == 1
              and (await pg.locator('#brPalUnCnt').inner_text()).strip() == '1'
              and await pg.locator('#brBtn.has-unread').count() == 0)
        await pg.wait_for_function("window.__gates.length > 0")
        await pg.evaluate('window.__go()')
        await pg.wait_for_function(f"!__digress.conv.msgs[__digress.conv.order['{b2}'].slice(-1)[0]].pending")
        await frames(pg, 2)
        check('visible streaming branch clears live from Unread tab once finished in view',
              await pg.locator(f'#brPalList .mnode[data-map="{b2}"]').count() == 0
              and 'All caught up' in await pg.locator('#brPalList').inner_text()
              and await pg.locator('#brBtn.has-unread').count() == 0)
        await pg.keyboard.press('Escape')
        await frames(pg)

        # Off-screen open pane finishing a reply also marks unread until scrolled into view / opened
        # Open all three branches side-by-side at a narrow desktop width so b3 overflows off-screen to the right
        await pg.set_viewport_size({'width': 820, 'height': 820})
        await frames(pg, 2)
        for tid in (b1, b2, b3):
            if not await pg.locator(f'.pane[data-tid="{tid}"]').count():
                await pg.locator(f'#tree .mnode[data-map="{tid}"]').click()
                await frames(pg)
        p_b3 = pg.locator(f'.pane[data-tid="{b3}"]')
        await p_b3.locator('textarea').fill('A slow offscreen question')
        await p_b3.locator('textarea').press('Enter')
        await pg.wait_for_function(f"__digress.conv.msgs[__digress.conv.order['{b3}'].slice(-1)[0]].pending")
        # Scroll #panes back to the far left so b3 is completely off-screen
        await pg.evaluate("document.getElementById('panes').scrollLeft = 0")
        await pg.wait_for_function(f"""() => {{
          const p = document.getElementById('panes').getBoundingClientRect();
          const r = document.querySelector('.pane[data-tid="{b3}"]').getBoundingClientRect();
          return r.left >= p.right - 24;
        }}""")
        await pg.wait_for_function("window.__gates.length > 0")
        await pg.evaluate('window.__go()')
        await pg.wait_for_function(f"!__digress.conv.msgs[__digress.conv.order['{b3}'].slice(-1)[0]].pending")
        await frames(pg, 2)
        await pg.keyboard.press('ControlOrMeta+Shift+KeyK')
        await frames(pg)
        check('open pane scrolled off-screen gets unread cue in #brPal',
              await pg.locator(f'#brPalList .mnode.rready[data-map="{b3}"] > .rbadge.ready').count() == 1)
        await pg.locator(f'#brPalList .mnode[data-map="{b3}"]').dblclick()
        await frames(pg, 2)
        check('clicking off-screen unread branch in #brPal clears its badge',
              await pg.locator('#tree .rbadge').count() == 0)

        # Mobile viewport: #brBtn stays visible in top bar and opens #brPal, and #treePop still works
        await pg.set_viewport_size({'width': 412, 'height': 840})
        await frames(pg)
        check('mobile: #brBtn visible in top bar and opens #brPal',
              await pg.locator('.top #brBtn').is_visible())
        await pg.locator('.top #brBtn').click()
        await frames(pg)
        check('mobile: #brBtn opens #brPal directly without sidebar',
              await pg.locator('#brPal.show').count() == 1)
        await pg.keyboard.press('Escape')
        await frames(pg)
        await pg.locator('#tSide').click()
        await frames(pg)
        await pg.locator('#treePop').click()
        await frames(pg)
        # Hide a branch on mobile too and confirm #brPalHid is visible even though .pfoot is hidden
        mob_row = pg.locator(f'#brPalList .mnode[data-map="{b1}"]')
        await mob_row.hover()
        await mob_row.locator('[data-hideb]').click()
        await frames(pg)
        check('mobile: hidden-branch recovery bar is visible inside #brPal',
              await pg.locator('#brPalHid [data-showhid]').is_visible())
        await pg.locator('#brPalHid [data-showhid]').click()
        await frames(pg)
        await pg.locator('#brPalHid [data-unhideall]').click()
        await frames(pg)
        box = await pg.locator('#brPal .pbox').bounding_box()
        check('mobile: #treePop closes sidebar drawer and fits popup in viewport',
              await pg.locator('#app.sideopen').count() == 0 and box and box['x'] >= 0 and box['x'] + box['width'] <= 412,
              box)
        await pg.locator('#brPalX').click()
        await frames(pg)
        check('close button closes #brPal', await pg.locator('#brPal.show').count() == 0)

        # Mobile touch (hover:none) + deep 7-level nesting + Ready badge + marked branch:
        # verify #brPal header controls don't clip and deep rows never overlap Ready or overflow .macts.
        mctx = await b.new_context(viewport={'width': 390, 'height': 844}, has_touch=True)
        mpg = await mctx.new_page()
        mpg.on('pageerror', lambda e: errs.append(str(e)))
        await mpg.route('**/*', route)
        await mpg.add_init_script(FAKE)
        await goto_app(mpg)
        await booted(mpg)
        mta = mpg.locator('.pane[data-tid="main"] textarea')
        await mta.fill('Intro question')
        await answered(mpg, mta.press('Enter'))
        await frames(mpg)
        # Create one real branch so we can trigger save() via UI after seeding 7 deep levels
        d0 = await select_and_branch(mpg, '.pane[data-tid="main"] .msg.assistant .body', 'Alpha', 'Branch root')
        await frames(mpg)
        deep_id = await mpg.evaluate("""(rootId) => {
          const c = __digress.conv;
          let parent = rootId;
          for (let i = 2; i <= 7; i++) {
            const id = 'deep' + i;
            const pord = c.order[parent];
            c.threads[id] = {
              id, parent, colorIdx: i % 8,
              title: i === 7 ? 'Posterior Weights and Predictive Convergence' : 'Deep nested branch level ' + i,
              anchorMsg: pord[pord.length - 1], anchorText: 'sample anchor text', created: Date.now() + i,
              marked: i === 7,
            };
            const qid = 'dq' + i, aid = 'dm' + i;
            c.msgs[qid] = { id: qid, role: 'user', content: 'Question ' + i, created: Date.now() + i };
            c.msgs[aid] = { id: aid, role: 'assistant', content: 'Answer ' + i, created: Date.now() + i };
            c.order[id] = [qid, aid];
            parent = id;
          }
          const ukey = 'digress:unread';
          const cur = JSON.parse(localStorage.getItem(ukey) || '{}');
          cur[c.id] = { u: ['deep7'], r: {}, at: Date.now() };
          localStorage.setItem(ukey, JSON.stringify(cur));
          return 'deep7';
        }""", d0)
        # Toggle mark on d0 to persist the mutated conv via the normal save pipeline, then reload
        await mpg.locator(f'.pane[data-tid="{d0}"] .sdot').click()
        await saved(mpg, layout=True)
        await mpg.reload()
        await booted(mpg)
        await mpg.locator('.top #brBtn').click()
        await frames(mpg, 2)
        await mpg.locator(f'#brPalList .mnode[data-map="{deep_id}"]').scroll_into_view_if_needed()
        await frames(mpg)
        await mpg.screenshot(path=OUT + '/brpal_mobile_deep.png')
        geom = await mpg.evaluate(f"""(d0) => {{
          const box = document.querySelector('#brPal .pbox').getBoundingClientRect();
          const sb = document.querySelector('#brPalSortBy').getBoundingClientRect();
          const sd = document.querySelector('#brPalSortDir').getBoundingClientRect();
          const x = document.querySelector('#brPalX').getBoundingClientRect();
          const row = document.querySelector('#brPalList .mnode[data-map="{deep_id}"]');
          const rr = row.getBoundingClientRect();
          const mb = row.querySelector('.mbody').getBoundingClientRect();
          const mt = row.querySelector('.mt').getBoundingClientRect();
          const rb = row.querySelector('.rbadge.ready')?.getBoundingClientRect();
          const del = row.querySelector('[data-delb]')?.getBoundingClientRect();
          const d0El = document.querySelector('#brPalList .mnode[data-map="' + d0 + '"]');
          const d0Svg = d0El?.querySelector('.sdot.marked svg.i')?.getBoundingClientRect();
          const overlap = (a, b) => a && b && !(a.right <= b.left + 1 || b.right <= a.left + 1 || a.bottom <= b.top + 1 || b.bottom <= a.top + 1);
          return {{
            box, sb, sd, x, rr, mb, mt, rb, del, d0Svg,
            d0Html: d0El?.outerHTML.slice(0, 600),
            d0Thread: __digress.conv.threads[d0],
            headerFits: sb.right <= box.right + 1 && sd.right <= box.right + 1 && x.right <= box.right + 1 && x.width > 16,
            sortNoWrap: sb.height < 30 && sd.height < 30,
            hasReady: !!rb && rb.width > 20,
            titleClearOfReady: !!rb && !overlap(mt, rb),
            delInsideRow: del && del.right <= rr.right + 1 && del.right <= box.right + 1,
            mbodyWide: mb.width >= 120,
            d0HasRibbon: !!d0Svg && d0Svg.width >= 10 && d0Svg.height >= 10,
          }};
        }}""", d0)
        check('mobile touch: #brPal sort buttons and close button fit inside modal without clipping',
              geom['headerFits'] and geom['sortNoWrap'], geom)
        check('mobile touch: 7-level-deep Ready badge renders and does not overlap branch title',
              geom['hasReady'] and geom['titleClearOfReady'] and geom['mbodyWide'], geom)
        check('mobile touch: 7-level-deep row actions stay inside row and modal',
              geom['delInsideRow'], geom)
        check('mobile touch: marked branch d0 renders visible colored ribbon',
              geom['d0HasRibbon'], (geom['d0Svg'], geom['d0Thread'], geom['d0Html']))
        # Switch to Marked on the 7-level deep tree: deep2..deep6 auto-collapse into 1 .mchain row, click expands them
        await mpg.locator('#brPalFilt [data-brf=marked]').click()
        await frames(mpg)
        chain_cnt = await mpg.locator('#brPalList .mchain').count()
        chain_txt = (await mpg.locator('#brPalList .mchain .mchain-cnt').inner_text()).strip() if chain_cnt else ''
        check('Marked auto-collapses 5 unmarked intermediate levels into one compact .mchain row',
              chain_cnt == 1 and chain_txt == '5'
              and await mpg.locator(f'#brPalList .mnode[data-map="{deep_id}"]').count() == 1,
              (chain_cnt, chain_txt))
        await mpg.screenshot(path=OUT + '/brpal_marked_chain.png')
        await mpg.locator('#brPalList .mchain').click()
        await frames(mpg)
        check('clicking .mchain expands the 5 intermediate dimmed context rows and shows Collapse 5',
              await mpg.locator('#brPalList .mchain').count() == 0
              and await mpg.locator('#brPalList .mnode.ctx').count() == 6
              and await mpg.locator('#brPalList .mchain-col').count() == 1
              and 'Collapse 5' in await mpg.locator('#brPalList .mchain-col').inner_text())
        await mpg.locator('#brPalList .mchain-col').click()
        await frames(mpg)
        check('clicking Collapse 5 tucks the 5 intermediate rows back into the compact .mchain row',
              await mpg.locator('#brPalList .mchain').count() == 1
              and (await mpg.locator('#brPalList .mchain .mchain-cnt').inner_text()).strip() == '5')
        # Switch to Unread tab: shows badge count 1, auto-collapses Main..deep6 (7 levels) above unread deep7
        check('Unread tab shows live unread count badge (1)',
              (await mpg.locator('#brPalUnCnt').inner_text()).strip() == '1')
        await mpg.locator('#brPalFilt [data-brf=unread]').click()
        await frames(mpg)
        u_chain_cnt = await mpg.locator('#brPalList .mchain').count()
        u_chain_txt = (await mpg.locator('#brPalList .mchain .mchain-cnt').inner_text()).strip() if u_chain_cnt else ''
        check('Unread tab renders pruned tree with collapsed chain above unread deep7',
              u_chain_cnt == 1 and u_chain_txt == '7'
              and await mpg.locator(f'#brPalList .mnode.rready[data-map="{deep_id}"]').count() == 1,
              (u_chain_cnt, u_chain_txt))
        await mpg.screenshot(path=OUT + '/brpal_unread_tab.png')
        await mctx.close()

        # Live 0-network split preview pane in #brPal (desktop default ON, arrow navigation, toggle, and clean X-clip preview)
        await pg.set_viewport_size({'width': 1400, 'height': 820})
        await pg.evaluate("""() => {
          const c = __digress.conv;
          const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';
          c.threads.xclip = {
            id: 'xclip', parent: 'main', anchorMsg: 'CLIP', title: '@Plinz on X', colorIdx: 4,
            anchorText: '**Joscha Bach** (@Plinz)\\n\\nThree of the more outrageous things Ed Fredkin told me about physics.',
            anchorUrl: 'https://x.com/Plinz/status/12345',
            anchorImages: [{ data: png, type: 'image/png' }],
            created: Date.now() + 99999
          };
          c.order.xclip = [];
          __digress.refresh();
        }""")
        await frames(pg)
        # X-clip row strips redundant "**Name** (@handle)" line in sidebar subtitle
        xsub = await pg.locator('#tree .mnode[data-map="xclip"] .mas').inner_text()
        check('X-clip branch row strips redundant author prefix in subtitle',
              xsub.startswith('Three of the more outrageous') and 'Joscha Bach' not in xsub, xsub)

        await pg.locator('#brBtn').click(); await frames(pg)
        check('wide #brPal shows live split preview pane by default',
              await pg.locator('#brPal.with-prev #brPalPrev:not([hidden])').count() == 1)
        await pg.locator('#brPalIn').fill('Plinz'); await frames(pg)
        prev_txt = await pg.locator('#brPalPrev').inner_text()
        check('#brPalPrev displays full clipped text and URL for selected X-clip without opening pane',
              'Ed Fredkin told me about physics' in prev_txt
              and 'https://x.com/Plinz/status/12345' in prev_txt
              and await pg.evaluate("!__digress.conv.ui.open.includes('xclip')"),
              prev_txt[:240])
        # Images stay unloaded by default until user clicks Load images, then open lightbox cleanly
        check('#brPalPrev offers Load images button without auto-loading',
              await pg.locator('#brPalPrev [data-brp-loadimgs]').count() == 1
              and await pg.locator('#brPalPrev .brp-thumb').count() == 0)
        await pg.locator('#brPalPrev [data-brp-loadimgs]').click()
        await pg.locator('#brPalPrev .brp-thumb').first.wait_for()
        check('clicking Load images renders clipped thumbnail in #brPalPrev',
              await pg.locator('#brPalPrev .brp-thumb').count() == 1)
        await pg.locator('#brPalPrev .brp-thumbbtn').first.click()
        await pg.locator('.lightbox').wait_for()
        await pg.keyboard.press('Escape'); await frames(pg)
        check('Esc closes preview lightbox without closing #brPal',
              await pg.locator('.lightbox').count() == 0 and await pg.locator('#brPal.show').count() == 1)
        # Mark button inside #brPalPrev toggles t.marked directly
        await pg.locator('#brPalPrev [data-brp-mark="xclip"]').click(); await frames(pg)
        check('Mark button inside #brPalPrev marks the previewed branch',
              await pg.evaluate("__digress.conv.threads.xclip.marked === true"))
        # Toggle Preview off and back on
        await pg.locator('#brPalPrevTog').click(); await frames(pg)
        check('#brPalPrevTog hides preview pane when toggled off',
              await pg.locator('#brPalPrev').is_hidden() and await pg.locator('#brPal.with-prev').count() == 0)
        await pg.locator('#brPalPrevTog').click(); await frames(pg)
        check('#brPalPrevTog restores preview pane when toggled back on',
              await pg.locator('#brPalPrev').is_visible() and await pg.locator('#brPal.with-prev').count() == 1)
        # Open button inside #brPalPrev opens the selected branch and closes #brPal
        await pg.locator('#brPalPrev [data-brp-open-sel]').click(); await frames(pg)
        check('Open button inside #brPalPrev opens the branch and closes #brPal',
              await pg.locator('#brPal.show').count() == 0 and await pg.evaluate("__digress.conv.ui.open.includes('xclip')"))

        check('no page errors', not errs, errs[:3])
        await b.close()

    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
