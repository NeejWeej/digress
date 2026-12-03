"""Opening or creating a branch places it immediately beside its source pane;
an already-open branch (expanded or collapsed) stays in its current position.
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
  const out='Attention combines queries and keys via softmax, then weights the values to produce context.';
  opts.onText&&opts.onText({text:out});return {text:out,truncated:false}}};"""

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:300])
    if not ok:
        fails.append(name)

opened = lambda pg: pg.evaluate("[...__digress.conv.ui.open]")
panes = lambda pg: pg.evaluate("[...document.querySelectorAll('#panes>.pane')].map(p=>p.dataset.tid)")
collapsed = lambda pg: pg.evaluate("[...__digress.conv.ui.collapsed]")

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
    new_ids = list(after - before)
    assert len(new_ids) == 1, f"expected 1 new branch, got {new_ids}"
    return new_ids[0]

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())
        pg = await b.new_page(viewport={'width': 1500, 'height': 860})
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

        # --- 1. Chat thread branches ---
        ta = pg.locator('.pane[data-tid=main] textarea')
        await ta.fill('Explain attention')
        await answered(pg, ta.press('Enter'))

        b1 = await select_and_branch(pg, '.pane[data-tid=main] .msg.assistant .body', 'queries', 'What are queries?')
        check('first branch opens right after main', await panes(pg) == ['main', b1], await panes(pg))

        b2 = await select_and_branch(pg, '.pane[data-tid=main] .msg.assistant .body', 'softmax', 'Why softmax?')
        check('second branch from main opens immediately right of main', await panes(pg) == ['main', b2, b1], await panes(pg))

        b1a = await select_and_branch(pg, f'.pane[data-tid="{b1}"] .msg.assistant .body', 'values', 'What are values?')
        check('sub-branch opens right after its parent branch', await panes(pg) == ['main', b2, b1, b1a], await panes(pg))

        b1b = await select_and_branch(pg, f'.pane[data-tid="{b1}"] .msg.assistant .body', 'context', 'What is context?')
        check('second sub-branch opens immediately right of its parent', await panes(pg) == ['main', b2, b1, b1b, b1a], await panes(pg))

        # Closing and reopening b2 via inline marker in main puts it right next to main
        await pg.locator(f'.pane[data-tid="{b2}"] .ph [data-act=close]').click()
        await frames(pg)
        check('b2 closed', await panes(pg) == ['main', b1, b1b, b1a], await panes(pg))

        await pg.locator(f'.pane[data-tid=main] .anchor[data-tid="{b2}"]').click()
        await frames(pg)
        check('reopening b2 from main marker places it right after main', await panes(pg) == ['main', b2, b1, b1b, b1a], await panes(pg))

        # Closing and reopening b2 from sidebar also puts it right next to main
        await pg.locator(f'.pane[data-tid="{b2}"] .ph [data-act=close]').click()
        await frames(pg)
        await pg.locator(f'#side .mnode[data-map="{b2}"]').click()
        await frames(pg)
        check('reopening b2 from sidebar places it right after main', await panes(pg) == ['main', b2, b1, b1b, b1a], await panes(pg))

        # Already-open branch (expanded) stays where it is when clicked in main
        await pg.locator(f'.pane[data-tid=main] .anchor[data-tid="{b1}"]').click()
        await frames(pg)
        check('clicking already-open b1 keeps its position', await opened(pg) == ['main', b2, b1, b1b, b1a], await opened(pg))

        # Already-open branch (collapsed) uncollapses in place without moving
        await pg.locator(f'.pane[data-tid="{b1}"] .ph [data-act=collapse]').click()
        await frames(pg)
        check('b1 is collapsed', b1 in await collapsed(pg), await collapsed(pg))
        await pg.locator(f'.pane[data-tid=main] .anchor[data-tid="{b1}"]').click()
        await frames(pg)
        check('clicking collapsed b1 uncollapses it in place', b1 not in await collapsed(pg) and await opened(pg) == ['main', b2, b1, b1b, b1a], (await collapsed(pg), await opened(pg)))

        # --- 2. Document branches ---
        md = b"# Notes\n\nAlpha concept explains the first idea. Beta concept explains the second idea.\n"
        await pg.locator('#newDoc').click()
        await pg.set_input_files('#docFile', {'name': 'notes.md', 'mimeType': 'text/markdown', 'buffer': md})
        await pg.locator('#docGo').click()
        await pg.wait_for_selector('.pane[data-tid=doc] .docbody')
        await frames(pg)
        check('doc conversation starts with doc then main', await panes(pg) == ['doc', 'main'], await panes(pg))

        d1 = await select_and_branch(pg, '.pane[data-tid=doc] .docbody', 'Alpha concept', 'Explain alpha')
        check('creating doc branch opens immediately right of doc', await panes(pg) == ['doc', d1, 'main'], await panes(pg))

        d2 = await select_and_branch(pg, '.pane[data-tid=doc] .docbody', 'Beta concept', 'Explain beta')
        check('creating second doc branch opens immediately right of doc', await panes(pg) == ['doc', d2, d1, 'main'], await panes(pg))

        # Close d1, reopen from doc marker -> immediately right of doc
        await pg.locator(f'.pane[data-tid="{d1}"] .ph [data-act=close]').click()
        await frames(pg)
        await pg.locator(f'.pane[data-tid=doc] .anchor[data-tid="{d1}"]').click()
        await frames(pg)
        check('clicking closed doc branch marker opens right after doc', await panes(pg) == ['doc', d1, d2, 'main'], await panes(pg))

        # Close d1, reopen from sidebar -> also immediately right of doc
        await pg.locator(f'.pane[data-tid="{d1}"] .ph [data-act=close]').click()
        await frames(pg)
        await pg.locator(f'#side .mnode[data-map="{d1}"]').click()
        await frames(pg)
        check('reopening doc branch from sidebar places it right after doc', await panes(pg) == ['doc', d1, d2, 'main'], await panes(pg))

        # Collapsed doc branch uncollapses in place
        await pg.locator(f'.pane[data-tid="{d2}"] .ph [data-act=collapse]').click()
        await frames(pg)
        await pg.locator(f'.pane[data-tid=doc] .anchor[data-tid="{d2}"]').click()
        await frames(pg)
        check('clicking collapsed doc branch uncollapses in place', d2 not in await collapsed(pg) and await opened(pg) == ['doc', d1, d2, 'main'], (await collapsed(pg), await opened(pg)))

        # If doc is closed, reopening a doc branch does not reopen doc
        await pg.locator('.pane[data-tid=doc] .ph [data-act=close]').click()
        await frames(pg)
        await pg.locator(f'.pane[data-tid="{d1}"] .ph [data-act=close]').click()
        await frames(pg)
        await pg.locator(f'#side .mnode[data-map="{d1}"]').click()
        await frames(pg)
        check('reopening doc branch with doc closed keeps doc closed', await panes(pg) == [d2, 'main', d1], await panes(pg))

        check('no page errors', not errs, errs[:3])
        await b.close()

    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
