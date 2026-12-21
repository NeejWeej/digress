"""Thread panes keep their place when their width changes.
  Collapsing, expanding or closing another pane (or hiding the sidebar) makes the others wider or narrower, and their
  text re-wraps: the same scroll offset would point somewhere else. Each pane puts back what was at its reading line
  (the message, the paragraph, how far into it), and a pane at the bottom stays at the bottom.
Asserts and exits non-zero."""
import asyncio, sys
from playwright.async_api import async_playwright
from common import launch_args, goto_app, booted, frames, OUT, settle

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:300])
    if not ok: fails.append(name)

SEED = r"""
const now = Date.now(), long = (w) => Array.from({length: 60}, (_, i) => `${w} ${i}. ` + 'The quick brown fox jumps over the lazy dog while the reader keeps going. '.repeat(3)).join('\n\n');
const sectioned = [
  '## 1. Opening\n\n' + 'Opening paragraph about benchmarks and rapid progress. '.repeat(14),
  '## 2. Bottlenecks\n\n' + 'Winning protein-folding models have not yet produced a wave of new medicines. '.repeat(10) + '\n\n' + 'Only a narrow set of fields are held back mainly by a lack of raw intelligence. '.repeat(8),
  '## 3. Weak links\n\n' + 'To explain why miraculous AI might still yield modest economic growth, consider weak links. '.repeat(5) + '\n\n- Medicine: clinical trials stay slow.\n- Clean energy: permitting and grid queues stay slow.\n- Infrastructure: physical materials and labor limit buildout.',
  '## 4. Takeaway\n\n' + 'Because digital power outstrips physical reach, institutions matter most. '.repeat(6),
].join('\n\n');
localStorage.setItem('fakesrv:convs/cp', JSON.stringify({id: 'cp', title: 'Long', created: now, updated: now, rev: 1,
  threads: {main: {id: 'main', parent: null, title: 'Main thread', colorIdx: -1},
    b1: {id: 'b1', parent: 'main', anchorMsg: 'a1', anchorText: 'Para', anchorRange: {s: 0, e: 4}, title: 'One', colorIdx: 0, created: now},
    b2: {id: 'b2', parent: 'main', anchorMsg: 'a1', anchorText: 'quick', anchorRange: {s: 10, e: 15}, title: 'Two', colorIdx: 1, created: now}},
  msgs: {u1: {id: 'u1', role: 'user', thread: 'main', content: 'Tell me a lot', ts: now}, a1: {id: 'a1', role: 'assistant', thread: 'main', content: long('Para'), ts: now},
    u2: {id: 'u2', role: 'user', thread: 'b1', content: 'More', ts: now}, a2: {id: 'a2', role: 'assistant', thread: 'b1', content: sectioned, ts: now},
    u3: {id: 'u3', role: 'user', thread: 'b2', content: 'Again', ts: now}, a3: {id: 'a3', role: 'assistant', thread: 'b2', content: long('Bit'), ts: now}},
  order: {main: ['u1', 'a1'], b1: ['u2', 'a2'], b2: ['u3', 'a3']}, nextColor: 2}));
localStorage.setItem('fakesrv:layout/cp', JSON.stringify({devices: {other: {at: now, ui: {open: ['main', 'b1', 'b2'], collapsed: [], layout: 'cols', view: 'panes', sizes: {}}}}}));
"""
FAKE = "window.fakeLLM = {use: async () => async (m, o) => ({text: 'ok'})};"
AT_LINE = """tid => { const pb = document.querySelector(`.pane[data-tid=${tid}] .pb`), y = pb.getBoundingClientRect().top + pb.clientHeight * 0.15;
  const ps = [...pb.querySelectorAll('.msg.assistant .body p')]; const p = ps.find(p => { const b = p.getBoundingClientRect(); return b.top <= y && b.bottom >= y }) || ps.find(p => p.getBoundingClientRect().top > y);
  return p ? p.textContent.slice(0, 9) : null }"""
# the character at the reading line: noted once, then how far (px) it has moved on screen since (0 = it didn't move)
NOTE_CHAR = """tid => { const pb = document.querySelector(`.pane[data-tid=${tid}] .pb`), y = pb.getBoundingClientRect().top + pb.clientHeight * 0.15;
  const r = document.caretRangeFromPoint(pb.getBoundingClientRect().left + pb.clientWidth / 2, y), c = document.createRange(); c.setStart(r.startContainer, r.startOffset); c.setEnd(r.startContainer, r.startOffset + 1);
  window.__ch = {node: r.startContainer, off: r.startOffset, top: c.getClientRects()[0].top}; return true }"""
CHAR_OFF = """tid => { const pb = document.querySelector(`.pane[data-tid=${tid}] .pb`), y = pb.getBoundingClientRect().top + pb.clientHeight * 0.15, h = window.__ch;
  const c = document.createRange(); c.setStart(h.node, h.off); c.setEnd(h.node, h.off + 1); return Math.round(c.getClientRects()[0].top - h.top) }"""
AT_BOTTOM = "tid => { const pb = document.querySelector(`.pane[data-tid=${tid}] .pb`); return pb.scrollHeight - pb.scrollTop - pb.clientHeight < 4 }"

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())
        pg = await b.new_page(viewport={'width': 1180, 'height': 820})   # an iPad in landscape: narrow panes, their headers wrap
        errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.add_init_script("if(!sessionStorage.getItem('seeded')){sessionStorage.setItem('seeded','1');" + SEED + "}" + FAKE)
        await goto_app(pg); await booted(pg)
        # Safari has no scroll anchoring: turn Chrome's off, so only Digress keeps the place (as on an iPad)
        await pg.add_style_tag(content='.pane .pb{overflow-anchor:none !important}')
        await pg.wait_for_selector('.pane[data-tid=b2] .msg.assistant .body p')
        await pg.evaluate("(() => { const m = document.querySelector('.pane[data-tid=main] .pb'); m.scrollTop = m.scrollHeight * 0.55; const b = document.querySelector('.pane[data-tid=b2] .pb'); b.scrollTop = b.scrollHeight })()")
        await settle(pg)
        here = await pg.evaluate(AT_LINE, 'main'); await pg.evaluate(NOTE_CHAR, 'main')
        width = lambda: pg.evaluate("document.querySelector('.pane[data-tid=main] .pb').clientWidth")
        w0 = await width()
        head = lambda: pg.evaluate("document.querySelector('.pane[data-tid=main] .ph').offsetHeight"); h0 = await head()

        await pg.locator('.pane[data-tid=b1] [data-act=collapse]').click(); await frames(pg, 6)
        check('collapsing a branch makes the others wider', await width() > w0 + 30, [w0, await width()])
        check('…and main keeps its place', await pg.evaluate(AT_LINE, 'main') == here, [here, await pg.evaluate(AT_LINE, 'main')])
        check('…exactly: the text at the reading line didn’t move on screen', abs(await pg.evaluate(CHAR_OFF, 'main')) <= 2, await pg.evaluate(CHAR_OFF, 'main'))
        check('…and a branch at the bottom stays at the bottom', await pg.evaluate(AT_BOTTOM, 'b2'))
        await pg.locator('.pane[data-tid=b1]').click(); await frames(pg, 6)
        check('expanding it again: main still in place', await pg.evaluate(AT_LINE, 'main') == here, [here, await pg.evaluate(AT_LINE, 'main')])
        await pg.locator('#tSide').click(); await frames(pg, 6)
        check('hiding the sidebar: still in place', await pg.evaluate(AT_LINE, 'main') == here, [here, await pg.evaluate(AT_LINE, 'main')])
        await pg.locator('.pane[data-tid=b2] [data-act=close]').click(); await frames(pg, 6)
        check('…by now main’s header is shorter (its buttons no longer wrap), which moved the text before', await head() < h0 - 10, [h0, await head()])
        check('closing a branch: still in place', await pg.evaluate(AT_LINE, 'main') == here, [here, await pg.evaluate(AT_LINE, 'main')])
        check('…exactly, after expanding, hiding the sidebar and closing', abs(await pg.evaluate(CHAR_OFF, 'main')) <= 2, await pg.evaluate(CHAR_OFF, 'main'))
        # scrolling yourself afterwards moves the remembered place
        await pg.evaluate("(() => { const m = document.querySelector('.pane[data-tid=main] .pb'); m.scrollTop = m.scrollHeight * 0.2 })()"); await settle(pg)
        there = await pg.evaluate(AT_LINE, 'main')
        await pg.locator('#tSide').click(); await frames(pg, 6)
        check('a place you scrolled to since is the one kept', there != here and await pg.evaluate(AT_LINE, 'main') == there, [here, there, await pg.evaluate(AT_LINE, 'main')])

        # Lower-half clamping regression (iPad/WebKit): collapsing the rightmost pane widens the middle sectioned
        # pane enough that its old scrollTop exceeds the new max scrollTop and gets clamped to the bottom before
        # ResizeObserver fires. The middle pane must still restore its reading line instead of stranding at the bottom.
        pg2 = await b.new_page(viewport={'width': 1180, 'height': 820})
        pg2.on('pageerror', lambda e: errs.append(str(e)))
        await pg2.add_init_script("if(!sessionStorage.getItem('seeded2')){sessionStorage.setItem('seeded2','1');" + SEED + "}" + FAKE)
        await goto_app(pg2); await booted(pg2)
        await pg2.add_style_tag(content='.pane .pb{overflow-anchor:none !important}')
        await pg2.locator('#tSide').click(); await frames(pg2, 4)
        await pg2.wait_for_function("!document.querySelector('.pane[data-tid=b1]').__restoring")
        # Scroll b1 into its lower half (still well above the bottom at 33%, but past max scrollTop at 48%)
        clamp_setup = await pg2.evaluate("""() => {
          const pe = document.querySelector('.pane[data-tid=b1]'), pb = pe.querySelector('.pb');
          const max0 = pb.scrollHeight - pb.clientHeight;
          pb.scrollTop = Math.round(max0 * 0.78);
          return {st: pb.scrollTop, max0, w0: pb.clientWidth};
        }""")
        await pg2.wait_for_function("!document.querySelector('.pane[data-tid=b1]').__lag && document.querySelector('.pane[data-tid=b1]').__spot && !document.querySelector('.pane[data-tid=b1]').__spot.bottom")
        mid_before = await pg2.evaluate(AT_LINE, 'b1')
        await pg2.evaluate(NOTE_CHAR, 'b1')
        await pg2.locator('.pane[data-tid=b2] [data-act=collapse]').click(); await frames(pg2, 6)
        clamp_after = await pg2.evaluate("""() => {
          const pb = document.querySelector('.pane[data-tid=b1] .pb');
          return {st: pb.scrollTop, max1: pb.scrollHeight - pb.clientHeight, w1: pb.clientWidth, atBottom: pb.scrollHeight - pb.scrollTop - pb.clientHeight < 4};
        }""")
        check('clamping setup: old scrollTop exceeded widened max scrollTop', clamp_setup['st'] > clamp_after['max1'] + 20, [clamp_setup, clamp_after])
        check('collapsing rightmost pane when middle pane would clamp keeps reading line',
              not clamp_after['atBottom'] and await pg2.evaluate(AT_LINE, 'b1') == mid_before,
              [mid_before, await pg2.evaluate(AT_LINE, 'b1'), clamp_after])
        check('…exactly (clamped widen): reading-line character stayed in place', abs(await pg2.evaluate(CHAR_OFF, 'b1')) <= 2, await pg2.evaluate(CHAR_OFF, 'b1'))

        # Immediate sidebar toggle right after scrolling (within the 120ms debounce) flushes live spot first
        await pg2.evaluate("(() => { const pb = document.querySelector('.pane[data-tid=b1] .pb'); pb.scrollTop = Math.round((pb.scrollHeight - pb.clientHeight) * 0.35); })()")
        imm_before = await pg2.evaluate(AT_LINE, 'b1')
        await pg2.locator('#tSide').click(); await frames(pg2, 6)
        check('immediate sidebar toggle right after scrolling keeps reading line', await pg2.evaluate(AT_LINE, 'b1') == imm_before, [imm_before, await pg2.evaluate(AT_LINE, 'b1')])

        # Short viewport where READ_LINE lands on sticky .sec-bar: paneSpotNow never latches onto .sec-bar
        await pg2.set_viewport_size({'width': 1180, 'height': 420}); await frames(pg2, 4)
        await pg2.evaluate("(() => { const pb = document.querySelector('.pane[data-tid=b1] .pb'); pb.scrollTop = Math.round((pb.scrollHeight - pb.clientHeight) * 0.5); })()")
        await pg2.wait_for_function("!document.querySelector('.pane[data-tid=b1]').__lag")
        in_bar = await pg2.evaluate("(() => { const t = document.querySelector('.pane[data-tid=b1]').__spot?.text; return !!(t && t.node.parentElement && t.node.parentElement.closest('.sec-bar')); })()")
        check('short pane with sticky .sec-bar never anchors onto .sec-bar text', not in_bar)

        # Jump-during-resize race: programmatic jumps (Top, section step, jprev) must win over paneRO when
        # a sibling pane collapses/expands while the jump is in flight.
        await pg2.set_viewport_size({'width': 1180, 'height': 820}); await frames(pg2, 4)
        await pg2.locator('.pane[data-tid=b2]').click(); await frames(pg2, 4)   # expand b2 back
        await pg2.evaluate("(() => { const pb = document.querySelector('.pane[data-tid=b1] .pb'); pb.scrollTop = Math.round((pb.scrollHeight - pb.clientHeight) * 0.8); })()")
        await pg2.wait_for_function("!document.querySelector('.pane[data-tid=b1]').__lag && document.querySelector('.pane[data-tid=b1] .pb').scrollTop > 400")
        before_jump = await pg2.evaluate("document.querySelector('.pane[data-tid=b1] .pb').scrollTop")
        # Jump to Top via Jump popover and immediately collapse b2 while the smooth scroll is in flight
        await pg2.locator('.pane[data-tid=b1] [data-act=jmenu]').click()
        await pg2.locator('#jumpPop.open [data-jact=jtop]').click()
        await pg2.locator('.pane[data-tid=b2] [data-act=collapse]').click()
        await settle(pg2)
        after_top = await pg2.evaluate("document.querySelector('.pane[data-tid=b1] .pb').scrollTop")
        check('jump to top while sibling collapses wins over paneRO', after_top < 20, [before_jump, after_top])
        # Return via jprev and immediately expand b2 while returning: must land back down, not snap to top
        await pg2.wait_for_function("!document.querySelector('.pane[data-tid=b1]').__lag")
        await pg2.locator('.pane[data-tid=b1] [data-act=jprev]').first.click()
        await pg2.locator('.pane[data-tid=b2]').click()
        await settle(pg2)
        after_back = await pg2.evaluate("document.querySelector('.pane[data-tid=b1] .pb').scrollTop")
        check('jprev return while sibling expands wins over paneRO', after_back > 300, [before_jump, after_back])
        await pg2.close()

        check('no page errors', not errs, errs[:3])
        await b.close()
    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
