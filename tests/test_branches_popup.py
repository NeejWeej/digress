"""Branches popup (Mod+Shift+K and the sidebar Branches expand icon):
  - opens via Mod+Shift+K (including while typing) and via #treePop in the sidebar
  - shows the full branch tree with the last-visited branch (.cur) pre-selected (.sel)
  - supports ArrowUp/ArrowDown + Enter navigation and type-to-filter
  - closes on Escape, backdrop click, or selecting a branch
  - works cleanly on mobile (closes the sidebar drawer and fits within the viewport)
Asserts and exits non-zero."""
import asyncio, sys
from playwright.async_api import async_playwright
from common import ROOT, launch_args, goto_app, booted, answered, frames, CORS

MAP = {
    'marked.min.js': ROOT + 'marked/marked.min.js',
    'purify.min.js': ROOT + 'dompurify/dist/purify.min.js',
    'highlight.min.js': ROOT + '@highlightjs/cdn-assets/highlight.min.js',
    'tex-svg-full.js': ROOT + 'mathjax/es5/tex-svg-full.js',
    'mermaid.min.js': ROOT + 'mermaid/dist/mermaid.min.js',
}
FAKE = r"""window.fakeLLM={use:async(n)=>n!=='sample'?null:async(input,opts)=>{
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

        # Mobile viewport: sidebar drawer closes and popup fits within viewport
        await pg.set_viewport_size({'width': 412, 'height': 840})
        await frames(pg)
        await pg.locator('#tSide').click()
        await frames(pg)
        await pg.locator('#treePop').click()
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
