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
  const out='Alpha explains gradients. Beta explains momentum. Gamma explains adam.';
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

        ta = pg.locator('.pane[data-tid=main] textarea')
        await ta.fill('Explain optimizers')
        await answered(pg, ta.press('Enter'))

        b1 = await select_and_branch(pg, '.pane[data-tid=main] .msg.assistant .body', 'gradients', 'Why gradients?')
        await pg.locator(f'.pane[data-tid="{b1}"] .ph [data-act=close]').click()
        await frames(pg)
        b2 = await select_and_branch(pg, '.pane[data-tid=main] .msg.assistant .body', 'momentum', 'Why momentum?')
        b3 = await select_and_branch(pg, '.pane[data-tid=main] .msg.assistant .body', 'adam', 'Why adam?')

        check('#treePop visible once branches exist', await pg.locator('#treePop').is_visible())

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
        await pg.wait_for_function("window.__gates.length > 0")
        await pg.evaluate('window.__go()')
        await pg.wait_for_function(f"!__digress.conv.msgs[__digress.conv.order['{b2}'].slice(-1)[0]].pending")
        await frames(pg, 2)
        check('#brPal updates live to subtle Ready cue (.rbadge.ready + .rready) and footer unread count',
              await pg.locator(f'#brPalList .mnode.rready[data-map="{b2}"] > .rbadge.ready').count() == 1
              and '1 unread' in await pg.locator('#brPalFoot').inner_text(),
              await pg.locator('#brPalFoot').inner_text())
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
        # Opening the unread branch from #brPal clears its cue
        await pg.locator(f'#brPalList .mnode[data-map="{b2}"]').click()
        await frames(pg, 2)
        await pg.keyboard.press('ControlOrMeta+Shift+KeyK')
        await frames(pg)
        check('opening the branch from #brPal clears its unread cue',
              await pg.locator('#brPalList .rbadge').count() == 0
              and 'unread' not in await pg.locator('#brPalFoot').inner_text())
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
        await pg.locator(f'#brPalList .mnode[data-map="{b3}"]').click()
        await frames(pg, 2)
        check('clicking off-screen unread branch in #brPal clears its badge',
              await pg.locator('#tree .rbadge').count() == 0)

        # Mobile viewport: sidebar drawer closes, hidden bar still shows, and popup fits within viewport
        await pg.set_viewport_size({'width': 412, 'height': 840})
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

        check('no page errors', not errs, errs[:3])
        await b.close()

    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
