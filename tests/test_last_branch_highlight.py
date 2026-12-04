"""The branch list (both the pane header popover and the sidebar tree) highlights the single
last-visited branch (.mnode.cur) — surviving doc interactions and closing the branch, and
clearing only if that branch is deleted. Asserts and exits non-zero."""
import asyncio, sys
from playwright.async_api import async_playwright
from common import ROOT, launch_args, goto_app, booted, answered, frames, pane_menu, CORS

MAP = {
    'marked.min.js': ROOT + 'marked/marked.min.js',
    'purify.min.js': ROOT + 'dompurify/dist/purify.min.js',
    'highlight.min.js': ROOT + '@highlightjs/cdn-assets/highlight.min.js',
    'tex-svg-full.js': ROOT + 'mathjax/es5/tex-svg-full.js',
    'mermaid.min.js': ROOT + 'mermaid/dist/mermaid.min.js',
}
FAKE = r"""window.fakeLLM={use:async(n)=>n!=='sample'?null:async(input,opts)=>{
  const out='Short explanation.'; opts.onText&&opts.onText({text:out}); return {text:out,truncated:false}}};"""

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

tree_cur = lambda pg: pg.evaluate("[...document.querySelectorAll('#tree .mnode.cur')].map(n=>n.dataset.map)")
pop_cur = lambda pg: pg.evaluate("[...document.querySelectorAll('.brpop .mnode.cur')].map(n=>n.dataset.map)")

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

        md = b"# Notes\n\nFirst passage about alpha. Second passage about beta.\n"
        await pg.locator('#newDoc').click()
        await pg.set_input_files('#docFile', {'name': 'notes.md', 'mimeType': 'text/markdown', 'buffer': md})
        await pg.locator('#docGo').click()
        await pg.wait_for_selector('.pane[data-tid=doc] .docbody')
        await frames(pg)

        d1 = await select_and_branch(pg, '.pane[data-tid=doc] .docbody', 'alpha', 'What is alpha?')
        check('creating d1 highlights only d1 in sidebar', await tree_cur(pg) == [d1], await tree_cur(pg))

        d2 = await select_and_branch(pg, '.pane[data-tid=doc] .docbody', 'beta', 'What is beta?')
        check('creating d2 moves highlight to d2 (only one highlighted)', await tree_cur(pg) == [d2], await tree_cur(pg))

        # Clicking doc's branch-count popover does NOT erase lastBranch
        await pg.locator('.pane[data-tid=doc] [data-brlist]').click()
        await frames(pg)
        check('opening doc branch popover highlights d2', await pop_cur(pg) == [d2], await pop_cur(pg))

        # Clicking d1 in popover switches highlight to d1
        await pg.locator(f'.brpop .mnode[data-map="{d1}"]').click()
        await frames(pg)
        check('clicking d1 in popover moves highlight to d1', await tree_cur(pg) == [d1], await tree_cur(pg))

        # Closing d1 keeps d1 highlighted so you know where you left off
        await pg.locator(f'.pane[data-tid="{d1}"] .ph [data-act=close]').click()
        await frames(pg)
        await pg.locator('.pane[data-tid=doc] [data-brlist]').click()
        await frames(pg)
        check('closing d1 keeps d1 highlighted in branch popover', await pop_cur(pg) == [d1], await pop_cur(pg))
        await pg.keyboard.press('Escape')
        await frames(pg)

        # Clicking inside d2's pane moves highlight to d2
        await pg.locator(f'.pane[data-tid="{d2}"] .pb').click()
        await frames(pg)
        check('clicking d2 pane moves highlight to d2', await tree_cur(pg) == [d2], await tree_cur(pg))

        # Deleting d2 clears highlight
        await pane_menu(pg, d2)
        await pg.locator(f'.pane[data-tid="{d2}"] .ph [data-delb]').click()
        await pg.locator('#mOk').click()
        await frames(pg)
        check('deleting d2 clears highlight', await tree_cur(pg) == [], await tree_cur(pg))

        check('no page errors', not errs, errs[:3])
        await b.close()

    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
