"""Clicking a branch in a branch list (sidebar or header popover) syncs its source pane
to the branch's anchor when the source pane is open, expanded, and visible on screen:
  - scrolls the source pane to the anchor (saving Return) if the anchor is off-screen vertically
  - flashes without scrolling or setting Return if the anchor is already in view
  - does not uncollapse a collapsed source pane or reopen a closed one
  - does not scroll a source pane that will be off-screen horizontally after revealing the branch
Asserts and exits non-zero."""
import asyncio, sys
from playwright.async_api import async_playwright
from common import ROOT, launch_args, goto_app, booted, answered, frames, calm, soon, CORS

MAP = {
    'marked.min.js': ROOT + 'marked/marked.min.js',
    'purify.min.js': ROOT + 'dompurify/dist/purify.min.js',
    'highlight.min.js': ROOT + '@highlightjs/cdn-assets/highlight.min.js',
    'tex-svg-full.js': ROOT + 'mathjax/es5/tex-svg-full.js',
    'mermaid.min.js': ROOT + 'mermaid/dist/mermaid.min.js',
}
LONG_REPLY = '\n\n'.join([f'Paragraph {i}: ' + ('words ' * 35) for i in range(18)])
FAKE = f"""window.fakeLLM={{use:async(n)=>n!=='sample'?null:async(input,opts)=>{{
  const q = input.map(m => typeof m.content === 'string' ? m.content : '').join(' ');
  const out = q.includes('Long reply') ? {LONG_REPLY!r} : 'Target phrase in early reply: quantum entanglement explains correlations.';
  opts.onText&&opts.onText({{text:out}});return {{text:out,truncated:false}}}}}};"""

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

async def anchor_in_view(pg, pane_sel, tid):
    return await pg.evaluate("""([paneSel, tid]) => {
      const pe = document.querySelector(paneSel);
      const pb = pe && pe.querySelector('.pb');
      const a = pe && pe.querySelector(`.anchor[data-tid="${tid}"]`);
      if (!pb || !a) return false;
      const ar = a.getBoundingClientRect(), br = pb.getBoundingClientRect();
      return ar.top >= br.top && ar.bottom <= br.bottom;
    }""", [pane_sel, tid])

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

        # --- 1. Document branch ---
        before_sec = '\n\n'.join([f'Section {i}: ' + ('lorem ipsum dolor sit amet ' * 16) for i in range(18)])
        after_sec = '\n\n'.join([f'Section {i}: ' + ('lorem ipsum dolor sit amet ' * 16) for i in range(18, 30)])
        md = f'# Long Document\n\nIntro paragraph.\n\n{before_sec}\n\nTarget anchor passage in the middle.\n\n{after_sec}\n'.encode()
        await pg.locator('#newDoc').click()
        await pg.set_input_files('#docFile', {'name': 'long.md', 'mimeType': 'text/markdown', 'buffer': md})
        await pg.locator('#docGo').click()
        await pg.wait_for_selector('.pane[data-tid=doc] .docbody')
        await frames(pg)

        # Scroll to the middle passage and branch from it
        await pg.locator('.pane[data-tid=doc] .docbody p', has_text='Target anchor passage').scroll_into_view_if_needed()
        await frames(pg)
        d1 = await select_and_branch(pg, '.pane[data-tid=doc] .docbody', 'Target anchor passage', 'Explain target')

        # Scroll doc back to top, clear any previous Return state, close d1
        await pg.locator(f'.pane[data-tid="{d1}"] .ph [data-act=close]').click()
        await frames(pg)
        await pg.evaluate("(()=>{const p=document.querySelector('.pane[data-tid=doc]');p.querySelector('.pb').scrollTop=0;p.__prev=null;p.classList.remove('hasprev','backpill')})()")
        await frames(pg)
        check('doc starts at top with anchor out of view', not await anchor_in_view(pg, '.pane[data-tid=doc]', d1))

        # Click d1 in sidebar -> opens beside doc AND scrolls doc to anchor, saving Return
        await pg.locator(f'#side .mnode[data-map="{d1}"]').click()
        await soon(pg, f"""() => {{
          const pe = document.querySelector('.pane[data-tid=doc]');
          const pb = pe.querySelector('.pb'), a = pe.querySelector('.anchor[data-tid="{d1}"]');
          const ar = a.getBoundingClientRect(), br = pb.getBoundingClientRect();
          return ar.top >= br.top && ar.bottom <= br.bottom;
        }}""")
        await calm(pg)
        check('sidebar click scrolls visible doc to anchor', await anchor_in_view(pg, '.pane[data-tid=doc]', d1))
        check('…and saves Return spot in doc', await pg.locator('.pane[data-tid=doc].hasprev').count() == 1)

        # Anchor already in view -> clicking again in sidebar flashes without scrolling or setting Return
        await pg.evaluate("(()=>{const p=document.querySelector('.pane[data-tid=doc]');p.__prev=null;p.classList.remove('hasprev','backpill')})()")
        top_before = await pg.locator('.pane[data-tid=doc] .pb').evaluate('e => e.scrollTop')
        await pg.locator(f'#side .mnode[data-map="{d1}"]').click()
        await calm(pg)
        top_after = await pg.locator('.pane[data-tid=doc] .pb').evaluate('e => e.scrollTop')
        has_prev = await pg.locator('.pane[data-tid=doc].hasprev').count()
        check('when anchor is already in view, doc does not scroll or add Return',
              abs(top_after - top_before) < 2 and has_prev == 0,
              (top_before, top_after, has_prev))

        # Header branch popover click also syncs visible doc
        await pg.evaluate("(()=>{const p=document.querySelector('.pane[data-tid=doc]');p.querySelector('.pb').scrollTop=0;p.__prev=null;p.classList.remove('hasprev','backpill')})()")
        await frames(pg)
        await pg.locator('.pane[data-tid=doc] [data-brlist]').click()
        await pg.locator(f'.brpop .mnode[data-map="{d1}"]').click()
        await soon(pg, f"""() => {{
          const pe = document.querySelector('.pane[data-tid=doc]');
          const pb = pe.querySelector('.pb'), a = pe.querySelector('.anchor[data-tid="{d1}"]');
          const ar = a.getBoundingClientRect(), br = pb.getBoundingClientRect();
          return ar.top >= br.top && ar.bottom <= br.bottom;
        }}""")
        check('header branch popover click scrolls visible doc to anchor', await anchor_in_view(pg, '.pane[data-tid=doc]', d1))

        # Collapsed doc stays collapsed when clicking d1 in sidebar
        await pg.locator('.pane[data-tid=doc] .ph [data-act=collapse]').click()
        await frames(pg)
        await pg.locator(f'#side .mnode[data-map="{d1}"]').click()
        await calm(pg)
        check('collapsed doc is not uncollapsed by branch-list click', await pg.evaluate("__digress.conv.ui.collapsed.includes('doc')"))
        await pg.locator('.pane[data-tid=doc].rail').click()
        await frames(pg)

        # Off-screen doc (many panes open, d1 at far right) is NOT scrolled behind user's back
        d2 = await select_and_branch(pg, '.pane[data-tid=doc] .docbody', 'Section 1:', 'Sec 1')
        d3 = await select_and_branch(pg, '.pane[data-tid=doc] .docbody', 'Section 2:', 'Sec 2')
        d4 = await select_and_branch(pg, '.pane[data-tid=doc] .docbody', 'Section 3:', 'Sec 3')
        # Order is now: doc, d4, d3, d2, d1, main — d1 is far off to the right
        await pg.evaluate("(()=>{const p=document.querySelector('.pane[data-tid=doc]');p.querySelector('.pb').scrollTop=0;p.__prev=null;p.classList.remove('hasprev','backpill');document.querySelector('#panes').scrollLeft=0})()")
        await calm(pg)
        await pg.locator(f'#side .mnode[data-map="{d1}"]').click()
        await calm(pg)
        doc_top = await pg.locator('.pane[data-tid=doc] .pb').evaluate('e => e.scrollTop')
        check('off-screen doc is NOT scrolled when revealing far-away branch', doc_top == 0 and await pg.locator('.pane[data-tid=doc].hasprev').count() == 0, doc_top)

        # Closed doc stays closed when clicking d1 in sidebar
        await pg.evaluate("document.querySelector('#panes').scrollLeft=0")
        await pg.locator('.pane[data-tid=doc] .ph [data-act=close]').click()
        await frames(pg)
        await pg.locator(f'#side .mnode[data-map="{d1}"]').click()
        await calm(pg)
        check('closed doc stays closed on branch-list click', not await pg.evaluate("__digress.conv.ui.open.includes('doc')"))

        # --- 2. Chat thread branch ---
        await pg.locator('#newConv').click()
        await frames(pg)
        ta = pg.locator('.pane[data-tid=main] textarea')
        await ta.fill('Early question')
        await answered(pg, ta.press('Enter'))
        b1 = await select_and_branch(pg, '.pane[data-tid=main] .msg.assistant .body', 'quantum entanglement', 'Explain entanglement')
        await pg.locator(f'.pane[data-tid="{b1}"] .ph [data-act=close]').click()
        await frames(pg)

        await ta.fill('Long reply please')
        await answered(pg, ta.press('Enter'))
        await pg.locator('.pane[data-tid=main] .pb').evaluate('e => e.scrollTop = e.scrollHeight')
        await pg.evaluate("(()=>{const p=document.querySelector('.pane[data-tid=main]');p.__prev=null;p.classList.remove('hasprev','backpill')})()")
        await frames(pg)
        check('main scrolled to bottom with early anchor out of view', not await anchor_in_view(pg, '.pane[data-tid=main]', b1))

        await pg.locator(f'#side .mnode[data-map="{b1}"]').click()
        await soon(pg, f"""() => {{
          const pe = document.querySelector('.pane[data-tid=main]');
          const pb = pe.querySelector('.pb'), a = pe.querySelector('.anchor[data-tid="{b1}"]');
          const ar = a.getBoundingClientRect(), br = pb.getBoundingClientRect();
          return ar.top >= br.top && ar.bottom <= br.bottom;
        }}""")
        await calm(pg)
        check('sidebar click scrolls visible main pane to branch anchor', await anchor_in_view(pg, '.pane[data-tid=main]', b1))
        check('…and saves Return spot in main', await pg.locator('.pane[data-tid=main].hasprev').count() == 1)

        # Already in view -> no scroll, no Return
        await pg.evaluate("(()=>{const p=document.querySelector('.pane[data-tid=main]');p.__prev=null;p.classList.remove('hasprev','backpill')})()")
        main_before = await pg.locator('.pane[data-tid=main] .pb').evaluate('e => e.scrollTop')
        await pg.locator(f'#side .mnode[data-map="{b1}"]').click()
        await calm(pg)
        main_after = await pg.locator('.pane[data-tid=main] .pb').evaluate('e => e.scrollTop')
        check('when main anchor is already in view, no scroll or Return',
              abs(main_after - main_before) < 2 and await pg.locator('.pane[data-tid=main].hasprev').count() == 0,
              (main_before, main_after))

        check('no page errors', not errs, errs[:3])
        await b.close()

    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
