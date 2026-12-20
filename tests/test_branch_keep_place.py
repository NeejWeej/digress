"""Creating a new branch keeps the source pane at your current reading spot.
  - Scrolling up (or scrolling anywhere) and branching immediately from a Markdown document, Wiki Markdown page,
    or chat thread used to jump to a stale debounced spot (e.g. Paragraph 16 -> Paragraph 60, or top of Wiki),
    or drop the spot while el.__lag / el.__jumping was active.
  - Opening a branch beside a Wiki Markdown page also narrows the Wiki pane; it now keeps the reading line
    across width changes as chat panes and Markdown documents do.
Asserts and exits non-zero."""
import asyncio, sys
from playwright.async_api import async_playwright
from common import launch_args, goto_app, booted, frames, settle, soon

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:300])
    if not ok: fails.append(name)

SEED_DOC = r"""
const now = Date.now(), text = Array.from({length: 80}, (_, i) => `## Section ${i}\n\nParagraph ${i}. ` + 'The quick brown fox jumps over the lazy dog while the reader keeps going. '.repeat(4)).join('\n\n');
localStorage.setItem('fakesrv:convs/bd', JSON.stringify({id: 'bd', title: 'Branch Doc', created: now, updated: now, rev: 1, doc: {kind: 'text', name: 'notes.md', text},
  threads: {main: {id: 'main', parent: null, title: 'Main thread', colorIdx: -1}},
  msgs: {u1: {id: 'u1', role: 'user', thread: 'main', content: 'Hi', ts: now}, a1: {id: 'a1', role: 'assistant', thread: 'main', content: 'Fine.', ts: now}},
  order: {main: ['u1', 'a1']}, nextColor: 0}));
localStorage.setItem('fakesrv:layout/bd', JSON.stringify({devices: {other: {at: now, ui: {open: ['doc'], collapsed: [], layout: 'cols', view: 'panes', sizes: {}}}}}));
"""

SEED_WIKI = r"""
const now = Date.now(), text = Array.from({length: 80}, (_, i) => `## Section ${i}\n\nWikiPara ${i}. ` + 'The quick brown fox jumps over the lazy dog while the reader keeps going. '.repeat(4)).join('\n\n');
localStorage.setItem('fakesrv:convs/bw', JSON.stringify({id: 'bw', title: 'Branch Wiki', created: now, updated: now, rev: 1,
  threads: {main: {id: 'main', parent: null, title: 'Main thread', colorIdx: -1}},
  msgs: {u1: {id: 'u1', role: 'user', thread: 'main', content: 'Hi', ts: now}, a1: {id: 'a1', role: 'assistant', thread: 'main', content: 'Fine.', ts: now}},
  order: {main: ['u1', 'a1']}, nextColor: 0,
  wiki: { activePage: 'p1', order: ['p1'], pages: { p1: {id: 'p1', slug: 'p1', title: 'Page 1', kind: 'markdown', content: text, updated: now} }, chats: {}, activeChat: null }
}));
localStorage.setItem('fakesrv:layout/bw', JSON.stringify({devices: {other: {at: now, ui: {open: ['wiki'], collapsed: [], layout: 'cols', view: 'panes', sizes: {}}}}}));
"""

SEED_CHAT = r"""
const now = Date.now(), long = (w) => Array.from({length: 40}, (_, i) => `${w} ${i}. ` + 'The quick brown fox jumps over the lazy dog while the reader keeps going. '.repeat(3)).join('\n\n');
localStorage.setItem('fakesrv:convs/bc', JSON.stringify({id: 'bc', title: 'Branch Chat', created: now, updated: now, rev: 1,
  threads: {main: {id: 'main', parent: null, title: 'Main thread', colorIdx: -1}},
  msgs: {
    u1: {id: 'u1', role: 'user', thread: 'main', content: 'Q1', ts: now},
    a1: {id: 'a1', role: 'assistant', thread: 'main', content: long('Para'), ts: now},
    u2: {id: 'u2', role: 'user', thread: 'main', content: 'Q2', ts: now},
    a2: {id: 'a2', role: 'assistant', thread: 'main', content: long('More'), ts: now},
  },
  order: {main: ['u1', 'a1', 'u2', 'a2']}, nextColor: 0}));
localStorage.setItem('fakesrv:layout/bc', JSON.stringify({devices: {other: {at: now, ui: {open: ['main'], collapsed: [], layout: 'cols', view: 'panes', sizes: {}}}}}));
"""

FAKE = "window.fakeLLM = {use: async () => async (m, o) => { o.onText && o.onText({text: 'Answer.'}); return {text: 'Answer.'}; }};"

AT_LINE = """([scrollSel, itemSel]) => {
  const pb = document.querySelector(scrollSel), r = pb.getBoundingClientRect(), y = r.top + r.height * 0.15;
  const ps = [...pb.querySelectorAll(itemSel)];
  const p = ps.find(x => { const b = x.getBoundingClientRect(); return b.top <= y && b.bottom >= y }) || ps.find(x => x.getBoundingClientRect().top > y);
  return p ? p.textContent.slice(0, 14) : null;
}"""

SELECT_WORD = """([scrollSel, itemSel, word]) => {
  const pb = document.querySelector(scrollSel), r = pb.getBoundingClientRect(), y = r.top + r.height * 0.25;
  const ps = [...pb.querySelectorAll(itemSel)];
  const p = ps.find(x => { const b = x.getBoundingClientRect(); return b.top <= y && b.bottom >= y }) || ps.find(x => x.getBoundingClientRect().top > y);
  const w = document.createTreeWalker(p, NodeFilter.SHOW_TEXT); let n;
  while ((n = w.nextNode())) {
    const i = n.nodeValue.indexOf(word);
    if (i >= 0) {
      const rg = document.createRange(); rg.setStart(n, i); rg.setEnd(n, i + word.length);
      const s = getSelection(); s.removeAllRanges(); s.addRange(rg);
      document.dispatchEvent(new MouseEvent('mouseup', {bubbles: true}));
      return;
    }
  }
}"""

async def open_seeded(browser, seed, vp):
    pg = await browser.new_page(viewport=vp)
    errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    await pg.add_init_script("if(window===window.top&&!sessionStorage.getItem('seeded')){sessionStorage.setItem('seeded','1');" + seed + "}" + FAKE)
    await goto_app(pg); await booted(pg)
    await pg.add_style_tag(content='.pane .pb,.wk-view{overflow-anchor:none !important}')
    return pg, errs

async def check_scroll_up_then_branch(browser, label, seed, scroll_sel, item_sel, vp, settle_spot_expr):
    pg, errs = await open_seeded(browser, seed, vp)
    await pg.wait_for_selector(item_sel)
    await frames(pg, 3)
    # Simulate user scroll (stops any initial holdPaneSpot) far down and wait until the debounced spot saves there
    await pg.evaluate(f"""(() => {{
      const pb = document.querySelector('{scroll_sel}');
      pb.dispatchEvent(new WheelEvent('wheel', {{deltaY: -10}}));
      pb.scrollTop = pb.scrollHeight * 0.75;
    }})()""")
    await soon(pg, settle_spot_expr)
    # Scroll UP and branch immediately (before the 120-150ms debounce fires)
    await pg.evaluate(f"(() => {{ const pb = document.querySelector('{scroll_sel}'); pb.scrollTop = pb.scrollHeight * 0.20; }})()")
    before = await pg.evaluate(AT_LINE, [scroll_sel, item_sel])
    await pg.evaluate(SELECT_WORD, [scroll_sel, item_sel, 'quick'])
    await pg.wait_for_selector('#pop.show')
    await pg.locator('#popIn').fill('Why?')
    await pg.locator('#popIn').press('Enter')
    await soon(pg, "document.querySelectorAll('.pane').length >= 2")
    await settle(pg)
    after = await pg.evaluate(AT_LINE, [scroll_sel, item_sel])
    check(label, before is not None and after == before, [before, after])
    await pg.close()
    return errs

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())
        all_errs = []

        for vp_name, vp in [('desktop', {'width': 1400, 'height': 900}), ('mobile', {'width': 390, 'height': 844})]:
            all_errs.extend(await check_scroll_up_then_branch(
                b, f'markdown doc ({vp_name}): scroll up then branch immediately keeps place',
                SEED_DOC, '.pane[data-tid=doc] .pb', '.docbody p', vp,
                "Array.isArray(__digress.conv.ui.dspot) && __digress.conv.ui.dspot[1] > 5000"
            ))
            all_errs.extend(await check_scroll_up_then_branch(
                b, f'wiki markdown ({vp_name}): scroll up then branch immediately keeps place',
                SEED_WIKI, '.pane[data-tid=wiki] .wk-view', '.wk-md-body p', vp,
                "Number(__digress.conv.ui.wspot?.p1) > 4000"
            ))
            all_errs.extend(await check_scroll_up_then_branch(
                b, f'chat thread ({vp_name}): scroll up then branch immediately keeps place',
                SEED_CHAT, '.pane[data-tid=main] .pb', '.msg.assistant .body p', vp,
                "Boolean(__digress.conv.ui.pspot?.main)"
            ))

        # Wiki Markdown settled resize: opening a branch narrows Wiki and keeps the same section
        pg, errs = await open_seeded(b, SEED_WIKI, {'width': 1400, 'height': 900})
        await pg.wait_for_selector('.wk-md-body p')
        await pg.evaluate("(() => { const v = document.querySelector('.pane[data-tid=wiki] .wk-view'); v.scrollTop = v.scrollHeight * 0.5; })()")
        await soon(pg, "Number(__digress.conv.ui.wspot?.p1) > 4000")
        before = await pg.evaluate(AT_LINE, ['.pane[data-tid=wiki] .wk-view', '.wk-md-body p'])
        await pg.evaluate(SELECT_WORD, ['.pane[data-tid=wiki] .wk-view', '.wk-md-body p', 'quick'])
        await pg.wait_for_selector('#pop.show')
        await pg.locator('#popIn').fill('Explain')
        await pg.locator('#popIn').press('Enter')
        await soon(pg, "document.querySelectorAll('.pane').length >= 2")
        await settle(pg)
        after = await pg.evaluate(AT_LINE, ['.pane[data-tid=wiki] .wk-view', '.wk-md-body p'])
        check('wiki markdown (desktop): settled branch narrows pane and keeps place', after == before, [before, after])
        all_errs.extend(errs); await pg.close()

        # Chat thread: jtop (sets __jumping) followed by Side question on a1 keeps a1 in place
        pg, errs = await open_seeded(b, SEED_CHAT, {'width': 1400, 'height': 900})
        await pg.wait_for_selector('.pane[data-tid=main] .msg[data-mid=a1] [data-act=wbranch]')
        await pg.locator('.pane[data-tid=main] [data-act=jmenu]').click()
        await pg.locator('#jumpPop.open [data-jact=jtop]').click()
        await frames(pg, 3)
        await pg.evaluate("document.querySelector('.pane[data-tid=main] .msg[data-mid=a1] [data-act=wbranch]').scrollIntoView({block:'center'})")
        before = await pg.evaluate(AT_LINE, ['.pane[data-tid=main] .pb', '.msg.assistant .body p'])
        await pg.locator('.pane[data-tid=main] .msg[data-mid=a1] [data-act=wbranch]').click()
        mta = pg.locator('.pane[data-tid=main] textarea')
        await mta.fill('Side question?'); await mta.press('Enter')
        await soon(pg, "document.querySelectorAll('.pane').length >= 2")
        await settle(pg)
        after = await pg.evaluate(AT_LINE, ['.pane[data-tid=main] .pb', '.msg.assistant .body p'])
        check('chat thread (desktop): Side question right after a jump keeps place', after == before, [before, after])
        all_errs.extend(errs); await pg.close()

        check('no page errors', not all_errs, '; '.join(all_errs[:5]))
        await b.close()
    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
