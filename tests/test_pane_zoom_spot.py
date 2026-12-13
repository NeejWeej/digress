"""Non-PDF panes keep your place when you zoom in or out (chat, Markdown documents, Wiki Markdown/HTML, docked canvas cards).
  - Changing CSS zoom (--pz / --cz) scales and re-wraps content while leaving the scroll container's scrollTop
    unchanged, which used to jump 10-30 paragraphs ahead on zoom-out (especially noticeable on a phone).
  - Covers zooming out/in right after scrolling, rapid multi-step zooms, typing a zoom level, staying at top/bottom,
    reading-mark repositioning on a text document, both Wiki page kinds, and a docked canvas card.
Asserts and exits non-zero."""
import asyncio, sys
from playwright.async_api import async_playwright
from common import launch_args, goto_app, booted, frames, settle

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:300])
    if not ok: fails.append(name)

SEED_CHAT = r"""
const now = Date.now(), long = (w) => Array.from({length: 60}, (_, i) => `${w} ${i}. ` + 'The quick brown fox jumps over the lazy dog while the reader keeps going. '.repeat(3)).join('\n\n');
localStorage.setItem('fakesrv:convs/cz', JSON.stringify({id: 'cz', title: 'Long Chat', created: now, updated: now, rev: 1,
  threads: {main: {id: 'main', parent: null, title: 'Main thread', colorIdx: -1}},
  msgs: {u1: {id: 'u1', role: 'user', thread: 'main', content: 'Tell me a lot', ts: now}, a1: {id: 'a1', role: 'assistant', thread: 'main', content: long('Para'), ts: now}},
  order: {main: ['u1', 'a1']}, nextColor: 0}));
localStorage.setItem('fakesrv:layout/cz', JSON.stringify({devices: {other: {at: now, ui: {open: ['main'], collapsed: [], layout: 'cols', view: 'panes', sizes: {}, pz: {main: 1.5}}}}}));
"""

SEED_DOC = r"""
const now = Date.now(), text = Array.from({length: 60}, (_, i) =>
  `## Section ${i}\n\nParagraph ${i}. ` + 'The quick brown fox jumps over the lazy dog while the reader keeps going. '.repeat(4) +
  (i % 5 === 0 ? `\n\n\`\`\`python\ndef section_${i}(x):\n    return x * ${i} + 1\n\`\`\`` : '')
).join('\n\n');
localStorage.setItem('fakesrv:convs/dz', JSON.stringify({id: 'dz', title: 'Notes', created: now, updated: now, rev: 1, doc: {kind: 'text', name: 'notes.md', text},
  threads: {main: {id: 'main', parent: null, title: 'Main thread', colorIdx: -1}},
  msgs: {u1: {id: 'u1', role: 'user', thread: 'main', content: 'Hi', ts: now}, a1: {id: 'a1', role: 'assistant', thread: 'main', content: 'Fine.', ts: now}},
  order: {main: ['u1', 'a1']}, nextColor: 0}));
localStorage.setItem('fakesrv:layout/dz', JSON.stringify({devices: {other: {at: now, ui: {open: ['doc'], collapsed: [], layout: 'cols', view: 'panes', sizes: {}, pz: {doc: 1.5}}}}}));
"""

SEED_WIKI = r"""
const now = Date.now(), text = Array.from({length: 80}, (_, i) => `Section ${i}. ` + 'The quick brown fox jumps over the lazy dog while the reader keeps going. '.repeat(4)).join('\n\n');
const html = Array.from({length: 80}, (_, i) => `<p>HTML Block ${i}. ` + 'The quick brown fox jumps over the lazy dog while the reader keeps going. '.repeat(4) + '</p>').join('\n');
localStorage.setItem('fakesrv:convs/wz', JSON.stringify({id: 'wz', title: 'Wiki Zoom', created: now, updated: now, rev: 1,
  threads: {main: {id: 'main', parent: null, title: 'Main thread', colorIdx: -1}},
  msgs: {u1: {id: 'u1', role: 'user', thread: 'main', content: 'Hi', ts: now}, a1: {id: 'a1', role: 'assistant', thread: 'main', content: 'Fine.', ts: now}},
  order: {main: ['u1', 'a1']}, nextColor: 0,
  wiki: {
    activePage: 'p1', order: ['p1', 'p2'],
    pages: {
      p1: {id: 'p1', slug: 'md-page', title: 'MD Page', kind: 'markdown', content: text, updated: now},
      p2: {id: 'p2', slug: 'html-page', title: 'HTML Page', kind: 'html', content: html, updated: now},
    },
    chats: {}, activeChat: null
  }
}));
localStorage.setItem('fakesrv:layout/wz', JSON.stringify({devices: {other: {at: now, ui: {open: ['wiki'], collapsed: [], layout: 'cols', view: 'panes', sizes: {}, pz: {wiki: 1.5}}}}}));
"""

SEED_CV = r"""
const now = Date.now(), long = (w) => Array.from({length: 60}, (_, i) => `${w} ${i}. ` + 'The quick brown fox jumps over the lazy dog while the reader keeps going. '.repeat(3)).join('\n\n');
localStorage.setItem('fakesrv:convs/cvz', JSON.stringify({id: 'cvz', title: 'Canvas Zoom', created: now, updated: now, rev: 1,
  threads: {main: {id: 'main', parent: null, title: 'Main thread', colorIdx: -1}},
  msgs: {u1: {id: 'u1', role: 'user', thread: 'main', content: 'Tell me a lot', ts: now}, a1: {id: 'a1', role: 'assistant', thread: 'main', content: long('Para'), ts: now}},
  order: {main: ['u1', 'a1']}, nextColor: 0}));
localStorage.setItem('fakesrv:layout/cvz', JSON.stringify({devices: {other: {at: now, ui: {open: ['main'], collapsed: [], layout: 'cols', view: 'canvas', sizes: {}}}}}));
"""

FAKE = "window.fakeLLM = {use: async () => async (m, o) => ({text: 'ok'})};"

AT_LINE = """([scrollSel, itemSel]) => {
  const pb = document.querySelector(scrollSel), r = pb.getBoundingClientRect(), y = r.top + r.height * 0.15;
  const ps = [...pb.querySelectorAll(itemSel)];
  const p = ps.find(x => { const b = x.getBoundingClientRect(); return b.top <= y && b.bottom >= y }) || ps.find(x => x.getBoundingClientRect().top > y);
  return p ? p.textContent.slice(0, 14) : null;
}"""

NOTE_CHAR = """scrollSel => {
  const pb = document.querySelector(scrollSel), r = pb.getBoundingClientRect(), y = r.top + r.height * 0.15;
  const cr = document.caretRangeFromPoint(r.left + r.width / 2, y);
  const off = Math.min(cr.startOffset, cr.startContainer.length - 1);
  const rg = document.createRange(); rg.setStart(cr.startContainer, off); rg.setEnd(cr.startContainer, off + 1);
  window.__zch = {node: cr.startContainer, off, relY: (rg.getClientRects()[0] || rg.getBoundingClientRect()).top - r.top};
  return true;
}"""

CHAR_OFF = """scrollSel => {
  const pb = document.querySelector(scrollSel), r = pb.getBoundingClientRect(), h = window.__zch;
  const rg = document.createRange(); rg.setStart(h.node, h.off); rg.setEnd(h.node, h.off + 1);
  return Math.round(((rg.getClientRects()[0] || rg.getBoundingClientRect()).top - r.top) - h.relY);
}"""

async def open_seeded(browser, seed, viewport, disable_anchor=True):
    pg = await browser.new_page(viewport=viewport)
    errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    await pg.add_init_script("if(window===window.top&&!sessionStorage.getItem('seeded')){sessionStorage.setItem('seeded','1');" + seed + "}" + FAKE)
    await goto_app(pg); await booted(pg)
    if disable_anchor:
        await pg.add_style_tag(content='.pane .pb,.wk-view,.cfull{overflow-anchor:none !important}')
    return pg, errs

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())
        all_errs = []

        # 1. Chat thread pane on a phone viewport (zoom out right after scrolling, rapid steps, edit, top, bottom)
        pg, errs = await open_seeded(b, SEED_CHAT, {'width': 390, 'height': 844})
        await pg.wait_for_selector('.pane[data-tid=main] .msg.assistant .body p')
        # Scroll without waiting for the 120ms spot debounce, then zoom out immediately (as when scrolling on a phone)
        await pg.evaluate("(() => { const pb = document.querySelector('.pane[data-tid=main] .pb'); pb.scrollTop = pb.scrollHeight * 0.5; })()")
        here = await pg.evaluate(AT_LINE, ['.pane[data-tid=main] .pb', '.msg.assistant .body p'])
        await pg.evaluate(NOTE_CHAR, '.pane[data-tid=main] .pb')
        pane = pg.locator('.pane[data-tid=main]')
        await pane.locator('[data-act=zout]').click(); await frames(pg, 4)
        check('chat (mobile): zooming out right after scrolling keeps the paragraph', await pg.evaluate(AT_LINE, ['.pane[data-tid=main] .pb', '.msg.assistant .body p']) == here, [here, await pg.evaluate(AT_LINE, ['.pane[data-tid=main] .pb', '.msg.assistant .body p'])])
        check('chat (mobile): exact reading-line character stays put on zoom-out', abs(await pg.evaluate(CHAR_OFF, '.pane[data-tid=main] .pb')) <= 2, await pg.evaluate(CHAR_OFF, '.pane[data-tid=main] .pb'))
        # Rapid multi-step zoom out then back in
        await pane.locator('[data-act=zout]').click()
        await pane.locator('[data-act=zout]').click()
        await frames(pg, 4)
        check('chat (mobile): rapid consecutive zoom-outs keep the paragraph', await pg.evaluate(AT_LINE, ['.pane[data-tid=main] .pb', '.msg.assistant .body p']) == here, [here, await pg.evaluate(AT_LINE, ['.pane[data-tid=main] .pb', '.msg.assistant .body p'])])
        check('chat (mobile): exact character stays put after rapid zoom-outs', abs(await pg.evaluate(CHAR_OFF, '.pane[data-tid=main] .pb')) <= 3, await pg.evaluate(CHAR_OFF, '.pane[data-tid=main] .pb'))
        await pane.locator('[data-act=zin]').click(); await pane.locator('[data-act=zin]').click(); await frames(pg, 4)
        check('chat (mobile): zooming back in keeps the paragraph', await pg.evaluate(AT_LINE, ['.pane[data-tid=main] .pb', '.msg.assistant .body p']) == here, [here, await pg.evaluate(AT_LINE, ['.pane[data-tid=main] .pb', '.msg.assistant .body p'])])
        # Typing a zoom level
        await pane.locator('.pzl').click(); await pane.locator('.zin').fill('90'); await pane.locator('.zin').press('Enter'); await frames(pg, 4)
        check('chat (mobile): typing a zoom level keeps the paragraph', await pg.evaluate(AT_LINE, ['.pane[data-tid=main] .pb', '.msg.assistant .body p']) == here, [here, await pg.evaluate(AT_LINE, ['.pane[data-tid=main] .pb', '.msg.assistant .body p'])])
        # Staying at top when zooming in
        await pg.evaluate("document.querySelector('.pane[data-tid=main] .pb').scrollTop = 0"); await settle(pg)
        await pane.locator('[data-act=zin]').click(); await pane.locator('[data-act=zin]').click(); await frames(pg, 4)
        top_after = await pg.evaluate("document.querySelector('.pane[data-tid=main] .pb').scrollTop")
        check('chat (mobile): zooming in at the top stays at the top', top_after <= 2, top_after)
        # Staying at bottom when zooming out and in
        await pg.evaluate("(() => { const pb = document.querySelector('.pane[data-tid=main] .pb'); pb.scrollTop = pb.scrollHeight; })()"); await settle(pg)
        await pane.locator('[data-act=zout]').click(); await frames(pg, 4)
        at_bot_out = await pg.evaluate("(() => { const pb = document.querySelector('.pane[data-tid=main] .pb'); return pb.scrollHeight - pb.scrollTop - pb.clientHeight < 4 })()")
        await pane.locator('[data-act=zin]').click(); await frames(pg, 4)
        at_bot_in = await pg.evaluate("(() => { const pb = document.querySelector('.pane[data-tid=main] .pb'); return pb.scrollHeight - pb.scrollTop - pb.clientHeight < 4 })()")
        check('chat (mobile): zooming out/in at the bottom stays at the bottom', at_bot_out and at_bot_in, [at_bot_out, at_bot_in])
        all_errs.extend(errs); await pg.close()

        # 2. Markdown / text document pane (mobile: immediate scroll, rapid zoom-outs, code block, typing zoom, top, reading mark; plus desktop)
        pg, errs = await open_seeded(b, SEED_DOC, {'width': 390, 'height': 844})
        await pg.wait_for_selector('.pane[data-tid=doc] .docbody p')
        # Scroll without waiting for the 150ms doc-spot debounce, then zoom out immediately
        await pg.evaluate("(() => { const pb = document.querySelector('.pane[data-tid=doc] .pb'); pb.scrollTop = pb.scrollHeight * 0.5; })()")
        doc = pg.locator('.pane[data-tid=doc]')
        here = await pg.evaluate(AT_LINE, ['.pane[data-tid=doc] .pb', '.docbody h2, .docbody p, .docbody pre'])
        await pg.evaluate(NOTE_CHAR, '.pane[data-tid=doc] .pb')
        await doc.locator('[data-act=jmark]').click(); await frames(pg, 2)
        mark_y0 = await pg.evaluate("(() => { const pb = document.querySelector('.pane[data-tid=doc] .pb'), d = document.querySelector('.pane[data-tid=doc] .dmark'); return d.getBoundingClientRect().top - pb.getBoundingClientRect().top })()")
        await doc.locator('[data-act=zout]').click(); await doc.locator('[data-act=zout]').click(); await doc.locator('[data-act=zout]').click(); await frames(pg, 4)
        check('markdown doc (mobile): rapid zoom-outs right after scrolling keep the block', await pg.evaluate(AT_LINE, ['.pane[data-tid=doc] .pb', '.docbody h2, .docbody p, .docbody pre']) == here, [here, await pg.evaluate(AT_LINE, ['.pane[data-tid=doc] .pb', '.docbody h2, .docbody p, .docbody pre'])])
        check('markdown doc (mobile): exact reading-line character stays put across rapid zoom-outs', abs(await pg.evaluate(CHAR_OFF, '.pane[data-tid=doc] .pb')) <= 3, await pg.evaluate(CHAR_OFF, '.pane[data-tid=doc] .pb'))
        mark_y1 = await pg.evaluate("(() => { const pb = document.querySelector('.pane[data-tid=doc] .pb'), d = document.querySelector('.pane[data-tid=doc] .dmark'); return d.getBoundingClientRect().top - pb.getBoundingClientRect().top })()")
        check('markdown doc (mobile): reading mark stays aligned after zoom', abs(mark_y1 - mark_y0) <= 28, [round(mark_y0), round(mark_y1)])
        await doc.locator('[data-act=zin]').click(); await doc.locator('[data-act=zin]').click(); await frames(pg, 4)
        check('markdown doc (mobile): zooming back in keeps the block', await pg.evaluate(AT_LINE, ['.pane[data-tid=doc] .pb', '.docbody h2, .docbody p, .docbody pre']) == here, [here, await pg.evaluate(AT_LINE, ['.pane[data-tid=doc] .pb', '.docbody h2, .docbody p, .docbody pre'])])
        await doc.locator('.pzl').click(); await doc.locator('.zin').fill('85'); await doc.locator('.zin').press('Enter'); await frames(pg, 4)
        check('markdown doc (mobile): typing a zoom level keeps the block', await pg.evaluate(AT_LINE, ['.pane[data-tid=doc] .pb', '.docbody h2, .docbody p, .docbody pre']) == here, [here, await pg.evaluate(AT_LINE, ['.pane[data-tid=doc] .pb', '.docbody h2, .docbody p, .docbody pre'])])
        # Positioned directly over a fenced code block
        await pg.evaluate("""(() => {
          const pb = document.querySelector('.pane[data-tid=doc] .pb'), pre = pb.querySelectorAll('.docbody pre')[5];
          pb.scrollTop += pre.getBoundingClientRect().top - (pb.getBoundingClientRect().top + pb.clientHeight * 0.15);
        })()"""); await settle(pg)
        code_here = await pg.evaluate(AT_LINE, ['.pane[data-tid=doc] .pb', '.docbody h2, .docbody p, .docbody pre'])
        await doc.locator('[data-act=zin]').click(); await doc.locator('[data-act=zin]').click(); await frames(pg, 4)
        await doc.locator('[data-act=zout]').click(); await frames(pg, 4)
        check('markdown doc (mobile): zooming over a code block keeps the code block', code_here and 'section_' in code_here and await pg.evaluate(AT_LINE, ['.pane[data-tid=doc] .pb', '.docbody h2, .docbody p, .docbody pre']) == code_here, [code_here, await pg.evaluate(AT_LINE, ['.pane[data-tid=doc] .pb', '.docbody h2, .docbody p, .docbody pre'])])
        # Staying at top when zooming in
        await pg.evaluate("document.querySelector('.pane[data-tid=doc] .pb').scrollTop = 0"); await settle(pg)
        await doc.locator('[data-act=zin]').click(); await doc.locator('[data-act=zin]').click(); await frames(pg, 4)
        doc_top = await pg.evaluate("document.querySelector('.pane[data-tid=doc] .pb').scrollTop")
        check('markdown doc (mobile): zooming in at the top stays at the top', doc_top <= 2, doc_top)
        all_errs.extend(errs); await pg.close()

        # 2b. Markdown document at desktop viewport (including docked on the canvas)
        pg, errs = await open_seeded(b, SEED_DOC, {'width': 1400, 'height': 900})
        await pg.wait_for_selector('.pane[data-tid=doc] .docbody p')
        await pg.evaluate("(() => { const pb = document.querySelector('.pane[data-tid=doc] .pb'); pb.scrollTop = pb.scrollHeight * 0.5; })()"); await settle(pg)
        doc = pg.locator('.pane[data-tid=doc]')
        here_d = await pg.evaluate(AT_LINE, ['.pane[data-tid=doc] .pb', '.docbody h2, .docbody p, .docbody pre'])
        await doc.locator('[data-act=zout]').click(); await doc.locator('[data-act=zout]').click(); await frames(pg, 4)
        check('markdown doc (desktop): zooming out keeps the block', await pg.evaluate(AT_LINE, ['.pane[data-tid=doc] .pb', '.docbody h2, .docbody p, .docbody pre']) == here_d, [here_d, await pg.evaluate(AT_LINE, ['.pane[data-tid=doc] .pb', '.docbody h2, .docbody p, .docbody pre'])])
        await pg.locator('#viewSeg button[data-v=canvas]').click()
        await pg.wait_for_selector('.cnode[data-ctid=doc]')
        await pg.locator('.cnode[data-ctid=doc] [data-cact=docdock]').click()
        await pg.wait_for_selector('#dock .docpanecard .pane[data-tid=doc] .docbody p')
        await pg.evaluate("(() => { const pb = document.querySelector('#dock .pane[data-tid=doc] .pb'); pb.scrollTop = pb.scrollHeight * 0.45; })()"); await settle(pg)
        dock_doc = pg.locator('#dock .pane[data-tid=doc]')
        here_dd = await pg.evaluate(AT_LINE, ['#dock .pane[data-tid=doc] .pb', '.docbody h2, .docbody p, .docbody pre'])
        await dock_doc.locator('[data-act=zin]').click(); await dock_doc.locator('[data-act=zin]').click(); await frames(pg, 4)
        await dock_doc.locator('[data-act=zout]').click(); await frames(pg, 4)
        check('markdown doc (docked on canvas): zooming keeps the block', await pg.evaluate(AT_LINE, ['#dock .pane[data-tid=doc] .pb', '.docbody h2, .docbody p, .docbody pre']) == here_dd, [here_dd, await pg.evaluate(AT_LINE, ['#dock .pane[data-tid=doc] .pb', '.docbody h2, .docbody p, .docbody pre'])])
        all_errs.extend(errs); await pg.close()

        # 3. Wiki pane (Markdown page and sandboxed HTML iframe page) on a phone viewport
        pg, errs = await open_seeded(b, SEED_WIKI, {'width': 390, 'height': 844})
        await pg.wait_for_selector('.pane[data-tid=wiki] .wk-md-body p')
        await pg.evaluate("(() => { const v = document.querySelector('.pane[data-tid=wiki] .wk-view'); v.scrollTop = v.scrollHeight * 0.5; })()"); await settle(pg)
        wiki = pg.locator('.pane[data-tid=wiki]')
        here = await pg.evaluate(AT_LINE, ['.pane[data-tid=wiki] .wk-view', '.wk-md-body p'])
        await wiki.locator('[data-act=zout]').click(); await wiki.locator('[data-act=zout]').click(); await frames(pg, 4)
        check('wiki markdown (mobile): zooming out keeps the section', await pg.evaluate(AT_LINE, ['.pane[data-tid=wiki] .wk-view', '.wk-md-body p']) == here, [here, await pg.evaluate(AT_LINE, ['.pane[data-tid=wiki] .wk-view', '.wk-md-body p'])])
        await wiki.locator('[data-act=zin]').click(); await frames(pg, 4)
        check('wiki markdown (mobile): zooming back in keeps the section', await pg.evaluate(AT_LINE, ['.pane[data-tid=wiki] .wk-view', '.wk-md-body p']) == here, [here, await pg.evaluate(AT_LINE, ['.pane[data-tid=wiki] .wk-view', '.wk-md-body p'])])

        # Switch to HTML iframe page, zoom in to 150%, scroll mid-page, then zoom out
        await wiki.locator('.wk-tab', has_text='HTML Page').click()
        await pg.wait_for_selector('.pane[data-tid=wiki] iframe.wiki-frame')
        frame_loc = pg.frame_locator('.pane[data-tid=wiki] iframe.wiki-frame')
        await frame_loc.locator('#wikiRoot p').first.wait_for()
        f = await (await pg.locator('.pane[data-tid=wiki] iframe.wiki-frame').element_handle()).content_frame()
        await wiki.locator('[data-act=zin]').click(); await wiki.locator('[data-act=zin]').click(); await frames(pg, 4)
        await f.evaluate("window.scrollTo(0, document.documentElement.scrollHeight * 0.5)"); await settle(pg)
        f_at = """(() => {
          const y = window.innerHeight * 0.15, ps = [...document.querySelectorAll('#wikiRoot p')];
          const p = ps.find(x => { const b = x.getBoundingClientRect(); return b.top <= y && b.bottom >= y }) || ps.find(x => x.getBoundingClientRect().top > y);
          return p ? p.textContent.slice(0, 14) : null;
        })()"""
        here_h = await f.evaluate(f_at)
        await wiki.locator('[data-act=zout]').click(); await frames(pg, 4)
        await wiki.locator('[data-act=zout]').click(); await frames(pg, 4)
        check('wiki html iframe (mobile): zooming out keeps the block', await f.evaluate(f_at) == here_h, [here_h, await f.evaluate(f_at)])
        await wiki.locator('[data-act=zin]').click(); await frames(pg, 4)
        check('wiki html iframe (mobile): zooming back in keeps the block', await f.evaluate(f_at) == here_h, [here_h, await f.evaluate(f_at)])
        all_errs.extend(errs); await pg.close()

        # 4. Docked Canvas thread card
        pg, errs = await open_seeded(b, SEED_CV, {'width': 1200, 'height': 850})
        await pg.wait_for_selector('.cnode[data-ctid=main]')
        await pg.locator('.cnode[data-ctid=main] [data-cact=stick]').click()
        await pg.wait_for_selector('.cnode.docked[data-ctid=main] .cfull .msg.assistant .body p')
        card = pg.locator('.cnode.docked[data-ctid=main]')
        await card.locator('[data-cact=zin]').click(); await card.locator('[data-cact=zin]').click(); await card.locator('[data-cact=zin]').click(); await frames(pg, 4)
        await pg.evaluate("(() => { const f = document.querySelector('.cnode.docked[data-ctid=main] .cfull'); f.scrollTop = f.scrollHeight * 0.5; })()"); await settle(pg)
        here_c = await pg.evaluate(AT_LINE, ['.cnode.docked[data-ctid=main] .cfull', '.msg.assistant .body p'])
        await card.locator('[data-cact=zout]').click(); await card.locator('[data-cact=zout]').click(); await frames(pg, 4)
        check('docked canvas card: zooming out keeps the paragraph', await pg.evaluate(AT_LINE, ['.cnode.docked[data-ctid=main] .cfull', '.msg.assistant .body p']) == here_c, [here_c, await pg.evaluate(AT_LINE, ['.cnode.docked[data-ctid=main] .cfull', '.msg.assistant .body p'])])
        await card.locator('[data-cact=zin]').click(); await frames(pg, 4)
        check('docked canvas card: zooming back in keeps the paragraph', await pg.evaluate(AT_LINE, ['.cnode.docked[data-ctid=main] .cfull', '.msg.assistant .body p']) == here_c, [here_c, await pg.evaluate(AT_LINE, ['.cnode.docked[data-ctid=main] .cfull', '.msg.assistant .body p'])])
        all_errs.extend(errs); await pg.close()

        check('no page errors', not all_errs, '; '.join(all_errs[:5]))
        await b.close()
    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
