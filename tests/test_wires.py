"""The lines from a branch's pane to where it came from (Columns and Rows), checked against where things really are.
After every step, each line is checked against the page itself (CHECK, below):
  - exactly the lines that should be drawn are there (both panes open and expanded, and in Columns not scrolled
    wholly past), one <g> each, in pane order, and nothing else in the <svg>;
  - each starts at its parent's message area (right edge in Columns, left in Rows) level with the branch's spot,
    or dashed and faint at the area's edge when that spot is scrolled out of view, and ends at the left of the
    branch's header; dots at both ends; the branch's colour;
  - in Columns, a line that crosses other panes has a mask that dims it over exactly those panes; its region
    covers the whole line (as far as the window shows) and is no bigger than about the window; a line that
    crosses nothing has no mask, and no mask is left behind.
Steps: scrolling sideways in steps to the far end and back (the same elements are kept, not made anew: a small
scroll adds or removes nothing), a parent scrolled so the spot is out of view, panes reordered so a line crosses
others and then doesn't, ✕ on a parent, collapsing (one strip, then two side by side as a stack) and expanding,
Rows and back, the canvas and back, another conversation and back, a narrow window.
Asserts and exits non-zero."""
import asyncio, json, sys
from playwright.async_api import async_playwright
from common import ROOT, OUT, launch_args, goto_app, booted, answered, soon, frames, calm, new_conv
from common import CORS

MAP = {
    'marked.min.js': ROOT + 'marked/marked.min.js',
    'purify.min.js': ROOT + 'dompurify/dist/purify.min.js',
    'highlight.min.js': ROOT + '@highlightjs/cdn-assets/highlight.min.js',
    'tex-svg-full.js': ROOT + 'mathjax/es5/tex-svg-full.js',
}
# long answers, so a parent can be scrolled until the spot a branch came from is out of view
FAKE = r"""window.fakeLLM={use:async(n)=>n!=='sample'?null:async(input,opts)=>{
  const para='Attention lets each token weigh every other token. The weights come from a softmax over scores, scaled by the root of the dimension.';
  const out=Array.from({length:14},(_, i)=>`${i+1}. ${para}`).join('\n\n');
  opts.onText&&opts.onText({text:out});return {text:out,truncated:false}}};"""
fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:600])
    if not ok: fails.append(name)

# Every problem with the lines as drawn, worked out from the page (pane boxes, headers, branch chips), not from the
# code that draws them. [] when all is well.
CHECK = r"""(() => {
  const P = [], c = __digress.conv, ui = c.ui, svg = document.querySelector('#wires');
  if (ui.view === 'canvas') { if (svg.getClientRects().length) P.push('the pane lines show on the canvas'); return P }   // hidden there (left as they were)
  const cols = ui.layout === 'cols', st = document.querySelector('#stage').getBoundingClientRect(), pr = document.querySelector('#panes').getBoundingClientRect();
  const pane = id => document.querySelector(`#panes>.pane[data-tid="${CSS.escape(id)}"]:not(.rail)`);
  const near = (a, b) => Math.abs(a - b) <= 1.01;
  const want = [];
  for (const tid of ui.open) {
    const t = c.threads[tid]; if (!t || !t.parent) continue;
    const pe = pane(tid), ppe = pane(t.parent); if (!pe || !ppe) continue;
    const hdr = pe.querySelector(':scope>.ph').getBoundingClientRect(), body = ppe.querySelector(':scope>.pb').getBoundingClientRect();
    const chip = ppe.querySelector(`.bchip[data-tid="${CSS.escape(tid)}"]`) || ppe.querySelector(`.msg[data-mid="${CSS.escape(t.anchorMsg)}"]`);
    if (!chip) { P.push(tid + ': no spot in its parent to start from (test setup)'); continue }
    const ar = chip.getClientRects()[0] || chip.getBoundingClientRect();
    const ax = cols ? body.right : body.left, bx = hdr.left, by = hdr.top + hdr.height / 2;
    if (cols && (bx < pr.left - 2 || ax > pr.right + 2)) continue;   // scrolled wholly past: not drawn
    let ay = ar.top + ar.height / 2, off = false;
    if (ay < body.top + 4) { ay = body.top + 4; off = true } if (ay > body.bottom - 4) { ay = body.bottom - 4; off = true }
    want.push({tid, pid: t.parent, ax, ay, bx, by, off, color: pe.style.getPropertyValue('--c').trim()});
  }
  const kids = [...svg.childNodes];
  const got = kids.map(n => n.nodeType === 1 && n.tagName === 'g' ? n.dataset.w : '?' + (n.nodeName || ''));
  if (JSON.stringify(got) !== JSON.stringify(want.map(w => w.tid))) P.push('lines drawn ' + JSON.stringify(got) + ', expected ' + JSON.stringify(want.map(w => w.tid)));
  for (const w of want) {
    const g = svg.querySelector(`:scope>g[data-w="${CSS.escape(w.tid)}"]`); if (!g) continue;
    const path = g.querySelector(`path[data-wire="${CSS.escape(w.tid)}"]`), dots = g.querySelectorAll('circle');
    if (!path || dots.length !== 2) { P.push(w.tid + ': missing its path or dots'); continue }
    const n = (path.getAttribute('d').match(/-?\d+(\.\d+)?(e-?\d+)?/g) || []).map(Number);
    const s = [w.ax - st.left, w.ay - st.top], e = [w.bx - st.left, w.by - st.top];
    if (!(near(n[0], s[0]) && near(n[1], s[1]))) P.push(`${w.tid}: starts at ${n.slice(0, 2)}, expected ${s}`);
    if (!(near(n.at(-2), e[0]) && near(n.at(-1), e[1]))) P.push(`${w.tid}: ends at ${n.slice(-2)}, expected ${e}`);
    const d0 = [+dots[0].getAttribute('cx'), +dots[0].getAttribute('cy')], d1 = [+dots[1].getAttribute('cx'), +dots[1].getAttribute('cy')];
    if (!(near(d0[0], s[0]) && near(d0[1], s[1]) && near(d1[0], e[0]) && near(d1[1], e[1]))) P.push(`${w.tid}: dots at ${d0} ${d1}, expected ${s} ${e}`);
    if (path.getAttribute('stroke') !== w.color) P.push(`${w.tid}: colour ${path.getAttribute('stroke')}, expected ${w.color}`);
    if (!!path.getAttribute('stroke-dasharray') !== w.off) P.push(`${w.tid}: dashed=${!!path.getAttribute('stroke-dasharray')}, but its spot is ${w.off ? 'out of' : 'in'} view`);
    if (+path.getAttribute('opacity') !== (w.off ? 0.4 : 0.9)) P.push(`${w.tid}: opacity ${path.getAttribute('opacity')}`);
    // the panes it crosses: every other pane or strip in the panes area between its two ends
    const lo = Math.min(w.ax, w.bx), hi = Math.max(w.ax, w.bx);
    const over = cols ? [...document.querySelectorAll('#panes>.pane[data-tid]')].filter(p => p.dataset.tid !== w.tid && p.dataset.tid !== w.pid)
      .map(p => p.getBoundingClientRect()).filter(r => r.right > lo + 1 && r.left < hi - 1) : [];
    const ref = path.getAttribute('mask'), masks = g.querySelectorAll('mask');
    if (!over.length) {
      if (ref || masks.length || path.hasAttribute('data-crossing')) P.push(`${w.tid}: crosses nothing but has a mask (${ref}, ${masks.length})`);
      continue;
    }
    const id = ref && /^url\(#(.+)\)$/.exec(ref);
    const m = id && document.querySelectorAll(`#${CSS.escape(id[1])}`);
    if (!m || m.length !== 1 || m[0].tagName !== 'mask' || masks.length !== 1 || m[0] !== masks[0]) { P.push(`${w.tid}: crosses ${over.length} pane(s) but its mask is ${ref} (${m && m.length} found)`); continue }
    if (+path.getAttribute('data-crossing') !== over.length) P.push(`${w.tid}: data-crossing ${path.getAttribute('data-crossing')}, crosses ${over.length}`);
    const mk = m[0], R = ['x', 'y', 'width', 'height'].map(k => +mk.getAttribute(k)), rects = [...mk.children];
    if (rects.length !== over.length + 1 || rects[0].getAttribute('fill') !== '#fff') { P.push(`${w.tid}: mask has ${rects.length} rects for ${over.length} panes`); continue }
    if (['x', 'y', 'width', 'height'].some((k, i) => +rects[0].getAttribute(k) !== R[i])) P.push(`${w.tid}: the mask's white rect isn't its region`);
    // (in any order: the dark rects together are what dims it)
    const dark = rects.slice(1).map(q => [q.getAttribute('fill'), ...['x', 'y', 'width', 'height'].map(k => +q.getAttribute(k))]).sort((a, b) => a[1] - b[1]);
    over.sort((a, b) => a.left - b.left).forEach((r, i) => { const v = dark[i];
      if (v[0] !== '#262626' || !(near(v[1], r.left - st.left) && near(v[2], r.top - st.top) && near(v[3], r.width) && near(v[4], r.height)))
        P.push(`${w.tid}: dark rect ${i} is ${v}, the pane is at ${[r.left - st.left, r.top - st.top, r.width, r.height]}`) });
    // the region covers the line as far as the window shows it (anything past the window is never seen)
    const bb = path.getBBox(), wx0 = -st.left - 1, wy0 = -st.top - 1, wx1 = innerWidth - st.left + 1, wy1 = innerHeight - st.top + 1;
    const x0 = Math.max(bb.x - 2, wx0), y0 = Math.max(bb.y - 2, wy0), x1 = Math.min(bb.x + bb.width + 2, wx1), y1 = Math.min(bb.y + bb.height + 2, wy1);
    if (x1 > x0 && y1 > y0 && !(R[0] <= x0 + 0.5 && R[1] <= y0 + 0.5 && R[0] + R[2] >= x1 - 0.5 && R[1] + R[3] >= y1 - 0.5))
      P.push(`${w.tid}: mask region ${R} doesn't cover the line's ${[x0, y0, x1 - x0, y1 - y0]}`);
    if (R[2] > innerWidth + 40 || R[3] > innerHeight + 40) P.push(`${w.tid}: mask region ${R} is bigger than the window`);
  }
  const all = svg.querySelectorAll('mask').length, used = svg.querySelectorAll('path[mask]').length;
  if (all !== used) P.push(`${all} masks for ${used} masked lines`);
  return P;
})()"""

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())
        pg = await b.new_page(viewport={'width': 1300, 'height': 820})
        errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
        async def route(r):
            u = r.request.url
            for k, v in MAP.items():
                if u.endswith(k): return await r.fulfill(path=v, content_type='application/javascript', headers=CORS)
            if 'fonts.g' in u: return await r.fulfill(body='', content_type='text/css')
            await r.continue_()
        await pg.route('**/*', route); await pg.add_init_script(FAKE)
        await goto_app(pg); await booted(pg)

        async def ask(tid, q):
            ta = pg.locator(f'.pane[data-tid="{tid}"] textarea'); await ta.fill(q); await answered(pg, ta.press('Enter')); await frames(pg)
        async def branch_from(tid, q):
            before = await pg.evaluate('Object.keys(__digress.conv.threads)')
            await pg.locator(f'.pane[data-tid="{tid}"] [data-act="wbranch"]').first.click()
            await ask(tid, q)
            await pg.wait_for_function('n => Object.keys(__digress.conv.threads).length > n', arg=len(before))
            return await pg.evaluate(f"Object.keys(__digress.conv.threads).find(t=>!{json.dumps(before)}.includes(t))")
        async def relayout():   # the Columns button lays the panes out again from conv.ui
            await pg.locator('#viewSeg [data-v=cols]').click(); await frames(pg)
        async def set_open(order, collapsed=()):
            await pg.evaluate("([o,c])=>{const u=__digress.conv.ui;u.open=o;u.collapsed=c;u.sizes={}}", [order, list(collapsed)])
            await relayout(); await calm(pg)
        panes = lambda: pg.locator('#panes')
        async def ok(name):
            await frames(pg, 3)
            probs = await pg.evaluate(CHECK)
            check(name, not probs, probs)
        drawn = lambda: pg.evaluate("[...document.querySelectorAll('#wires>g')].map(g=>g.dataset.w)")

        await ask('main', 'Explain attention')
        b1 = await branch_from('main', 'Why a softmax?')
        b1a = await branch_from(b1, 'Why not a sigmoid?')
        b2 = await branch_from('main', 'Why scale by the root?')
        b3 = await branch_from('main', 'Why several heads?')
        await set_open(['main', b1, b1a, b2, b3])
        await ok('five panes in Columns: every line where it should be')
        check('setup: the panes are wider than the window (they scroll sideways)', await panes().evaluate('e=>e.scrollWidth>e.clientWidth+400'))
        check('setup: lines cross other panes', await pg.evaluate("document.querySelectorAll('#wires path[mask]').length") >= 2, await pg.evaluate("document.querySelector('#wires').innerHTML.slice(0,300)"))

        # scrolling sideways: the lines follow, with the same elements throughout
        await pg.evaluate("document.querySelectorAll('#wires path').forEach(p=>p.__kept=p.dataset.wire)")
        await pg.evaluate("""()=>{window.__wm={added:0,removed:0};new MutationObserver(ms=>{for(const m of ms){__wm.added+=m.addedNodes.length;__wm.removed+=m.removedNodes.length}})
          .observe(document.querySelector('#wires'),{childList:true,subtree:true})}""")
        await pg.mouse.move(700, 450)
        set0 = await drawn()
        await pg.mouse.wheel(30, 0); await calm(pg)
        check('setup: the small scroll moved the panes', await panes().evaluate('e=>e.scrollLeft') > 0)
        check('a small sideways scroll keeps the same lines', await drawn() == set0, [set0, await drawn()])
        check('…and adds or removes no elements (only attributes change)', await pg.evaluate('__wm') == {'added': 0, 'removed': 0}, await pg.evaluate('__wm'))
        await ok('…and they still meet the panes after it')
        end = await panes().evaluate('e=>e.scrollWidth-e.clientWidth')
        seen = set()
        for step in range(12):   # to the far end in steps, checking each
            await panes().evaluate(f'e=>e.scrollLeft={end * (step + 1) / 12}'); await frames(pg, 3)
            probs = await pg.evaluate(CHECK)
            seen.update(await drawn())
            if probs: check(f'scrolling sideways, step {step + 1}', False, probs); break
        else: check('scrolling sideways to the far end, in steps: right at each one', True)
        await panes().evaluate('e=>e.scrollLeft=0'); await frames(pg, 3)
        await ok('…and back at the start')
        kept = await pg.evaluate("[...document.querySelectorAll('#wires path')].filter(p=>p.__kept===p.dataset.wire).map(p=>p.dataset.wire)")
        check('…where the lines that were never scrolled past are the same elements as before', set(t for t in set0 if t in kept) == set(t for t in set0 if t in seen and t in kept) and len(kept) >= 1, [set0, kept])

        # the spot a branch came from scrolled out of its parent's view: dashed and faint at the edge
        # (whichever end of main's long answer the branch's spot isn't at)
        dash = f"!!document.querySelector('#wires path[data-wire=\"{b2}\"]')?.getAttribute('stroke-dasharray')"
        await pg.locator('.pane[data-tid="main"] .pb').evaluate('e=>e.scrollTop=0'); await calm(pg)
        if not await pg.evaluate(dash):
            await pg.locator('.pane[data-tid="main"] .pb').evaluate('e=>e.scrollTop=e.scrollHeight'); await calm(pg)
        check('setup: main scrolled so a branch’s spot is out of view (dashed)', await pg.evaluate(dash))
        await ok('…and its line sits at the edge of main’s messages, dashed and faint')
        await pg.locator('.pane[data-tid="main"] .pb').evaluate('e=>e.scrollTop=0'); await calm(pg)
        await ok('scrolled back: solid again')

        # reordered so a line crosses more panes, then none
        await set_open(['main', b2, b3, b1, b1a])
        await ok('reordered: lines that now cross panes are masked over exactly those')
        d = await drawn()
        check('…and the lines are in the panes’ order', len(d) >= 3 and d == [t for t in [b2, b3, b1, b1a] if t in d], d)
        await set_open([b3, 'main', b2])
        await ok('reordered so every branch is beside main: no masks left behind')
        check('…none at all in the svg', await pg.evaluate("document.querySelectorAll('#wires mask').length") == 0)

        # ✕ on a parent: its line and its child's go; reopening brings both back
        await set_open(['main', b1, b1a, b2])
        await pg.locator(f'.pane[data-tid="{b1}"] [data-act=close]').click(); await calm(pg)
        check('✕ on a branch with one open under it: both its line and its child’s are gone', await drawn() == [b2], await drawn())
        await ok('…and the rest are right')
        await set_open(['main', b1, b1a, b2])
        check('reopening it brings both back', await drawn() == [b1, b1a, b2], await drawn())
        await ok('…in the right places')

        # collapsing: one strip, then two side by side (folded into one stack), then expanding all
        await pg.locator(f'.pane[data-tid="{b1}"] [data-act=collapse]').click(); await calm(pg)
        check('collapsing a parent hides its line and its child’s', await drawn() == [b2], await drawn())
        await ok('…and the lines past the strip are right')
        await pg.locator(f'.pane[data-tid="{b1a}"] [data-act=collapse]').click(); await calm(pg)
        check('setup: two strips side by side are one stack', await pg.locator('#panes>.rail-stack').count() == 1)
        await ok('with a stack of strips: still right (a line across the stack is masked over it)')
        await set_open(['main', b1, b1a, b2])
        await ok('expanded again: right')

        # Rows and back
        await pg.locator('#viewMore').click(); await pg.locator('.thview.open [data-v=rows]').click(); await calm(pg)
        await ok('in Rows: every line where it should be, with no masks')
        await pg.locator('.pane[data-tid="main"] .pb').evaluate('e=>e.scrollTop=e.scrollHeight'); await calm(pg)
        await ok('…and with main scrolled')
        await pg.locator('#viewSeg [data-v=cols]').click(); await calm(pg)
        await pg.locator('.pane[data-tid="main"] .pb').evaluate('e=>e.scrollTop=0'); await calm(pg)
        await ok('back in Columns: right')

        # the canvas and back
        await set_open(['main', b2, b1, b1a, b3])
        await pg.locator('#viewSeg [data-v=canvas]').click(); await calm(pg)
        await ok('on the canvas the pane lines are cleared')
        await pg.locator('#viewSeg [data-v=cols]').click(); await calm(pg)
        await ok('back from the canvas: drawn again, right')

        # another conversation and back
        cid = await pg.evaluate('__digress.conv.id')
        await new_conv(pg); await calm(pg)
        check('a new conversation has no lines from the last one', await pg.evaluate("document.querySelector('#wires').childNodes.length") == 0)
        await pg.locator(f'.citem[data-conv="{cid}"]').first.click()
        await pg.wait_for_function('id => __digress.conv.id === id', arg=cid); await calm(pg)
        await ok('back to it: its lines are drawn again, right')

        # a narrow window
        await pg.set_viewport_size({'width': 900, 'height': 700}); await calm(pg)
        await ok('in a narrow window: right')
        await panes().evaluate('e=>e.scrollLeft=e.scrollWidth'); await calm(pg)
        await ok('…scrolled to its far end: right')
        await pg.screenshot(path=OUT + '/wires_narrow.png')

        check('no page errors', not errs, errs[:3])
        await b.close()
    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
