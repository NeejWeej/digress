"""Interactive diagram touch drags on a phone (Columns mode with two open panes):
direct SVG drags (<circle>, <g>), touch hit-slop for small handles, normal vertical/horizontal
pane scrolling preserved on empty diagram space, two-finger pinch handoff, pointercancel
coordinate safety, and range slider horizontal drag without pane swipe.
Touches go through CDP so Chromium's real gesture handling (touch-action, pointercancel,
scroll-snap) applies. Asserts and exits non-zero."""
import asyncio, json, sys
from playwright.async_api import async_playwright
from common import launch_args, goto_app, booted, answered, calm, chromium_only, frames, widgets_idle
chromium_only('touch input through the Chrome DevTools Protocol')

WIDGET = r"""
function init(){ return { xs:[12,18,21,25,30], gx:200, gy:150, k:5, clicks:0, lastEnd:null }; }
const X=(v)=>20+v*5.6;
function view(s){
  let o='<svg viewBox="0 0 600 220">';
  o+='<rect x="0" y="0" width="600" height="220" style="fill:var(--panel)"/>';
  s.xs.forEach((x,i)=>{ o+=`<circle data-drag="p${i}" cx="${X(x)}" cy="70" r="10" style="fill:var(--accent)"/>`; });
  o+=`<g data-drag="grp"><circle cx="${s.gx}" cy="${s.gy}" r="12" style="fill:var(--c2)"/><text x="${s.gx}" y="${s.gy+4}" text-anchor="middle">G</text></g>`;
  o+='<rect data-click="near" x="50" y="136" width="38" height="28" rx="4" style="fill:var(--c3)"/>';
  return o+'</svg><div class="w-row"><input id="k" type="range" min="1" max="9" step="1" value="'+s.k+'" data-input="k">'
    +'<span id="kv">'+s.k+'</span>'
    +'<span id="out">'+s.xs[4]+'|'+Math.round(s.gx)+','+Math.round(s.gy)+'|'+s.clicks+'|'+(s.lastEnd||'')+'</span></div>';
}
function update(s,e){
  if(e.type==='click'&&e.id==='near') s.clicks++;
  if(e.type==='input'&&e.id==='k') s.k=e.value;
  if(e.type==='drag'){
    if(e.id.startsWith('p')){ const i=+e.id.slice(1); s.xs[i]=Math.max(0,Math.min(100,Math.round((e.x-20)/5.6))); }
    if(e.id==='grp'){ s.gx=e.x; s.gy=e.y; }
    if(e.phase==='end') s.lastEnd=e.id+':'+Math.round(e.x)+','+Math.round(e.y);
  }
}
"""
PAD = "\n\n".join(
    f"Paragraph {i} with enough filler text so the pane scrolls vertically on a phone screen."
    for i in range(12)
)
REPLY = PAD + "\n\n```widget\n" + WIDGET + "```\n\n" + PAD
FAKE = (
    "window.fakeLLM={use:async(n)=>n!=='sample'?null:async(input,opts)=>{"
    f"const out={json.dumps(REPLY)};"
    "opts.onText&&opts.onText({text:out});return {text:out,truncated:false};}};"
)

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else detail)
    if not ok: fails.append(name)

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())
        ctx = await b.new_context(
            viewport={'width': 390, 'height': 844},
            is_mobile=True,
            has_touch=True,
            device_scale_factor=2,
        )
        pg = await ctx.new_page()
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.add_init_script('window.fakeTools=true;' + FAKE)
        await goto_app(pg); await booted(pg)

        ta = pg.locator('.pane[data-tid=main] textarea')
        await ta.fill('touch test'); await answered(pg, ta.press('Enter'))
        await pg.wait_for_function("document.querySelector('.pane[data-tid=main] .wg-box:not(.wg-wait)')", timeout=20000)

        # Open a real branch pane beside main so #panes is horizontally scrollable in Columns mode.
        box = pg.locator('.pane[data-tid=main] .wg-box').first
        await box.locator('[data-wga=ask]').tap()
        await pg.locator('#popIn').fill('Branch question')
        await pg.locator('#popGo').tap()
        await pg.wait_for_function("document.querySelectorAll('#panes > .pane').length >= 2", timeout=15000)
        await calm(pg)

        # Scroll back to main pane so the widget is fully on screen.
        await pg.evaluate("document.getElementById('panes').scrollLeft = 0")
        await box.scroll_into_view_if_needed(); await calm(pg)

        panes_max, pb_max = await pg.evaluate("""()=>{
          const panes = document.getElementById('panes');
          const pb = document.querySelector('.pane[data-tid=main] .pb');
          return [panes.scrollWidth - panes.clientWidth, pb.scrollHeight - pb.clientHeight];
        }""")
        check('setup has both horizontal (#panes) and vertical (.pb) scroll room',
              panes_max > 200 and pb_max > 400, (panes_max, pb_max))

        cdp = await ctx.new_cdp_session(pg)

        async def touch_drag(x0, y0, x1, y1, steps=12):
            await cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': x0, 'y': y0, 'id': 1}]})
            for i in range(1, steps + 1):
                t = i / steps
                await cdp.send('Input.dispatchTouchEvent', {
                    'type': 'touchMove',
                    'touchPoints': [{'x': x0 + (x1 - x0) * t, 'y': y0 + (y1 - y0) * t, 'id': 1}],
                })
                await frames(pg, 1)
            await cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
            await calm(pg)

        async def scrolls():
            return await pg.evaluate(
                "[Math.round(document.getElementById('panes').scrollLeft), Math.round(document.querySelector('.pane[data-tid=main] .pb').scrollTop)]"
            )

        async def state_vals():
            parts = (await box.locator('[id$="-out"]').inner_text()).split('|')
            gx, gy = map(int, parts[1].split(','))
            return int(parts[0]), gx, gy, int(parts[2]), parts[3]

        await pg.evaluate("""()=>{
          window.__pe = [];
          for (const t of ['pointerdown','pointermove','pointerup','pointercancel'])
            document.addEventListener(t, e => window.__pe.push(t), true);
        }""")

        # 1. Direct touch drag on <circle data-drag="p4"> rightward and leftward (leftward would otherwise swipe #panes)
        await pg.evaluate("window.__pe = []")
        s0 = await scrolls()
        bb = await box.locator('[data-drag=p4]').bounding_box()
        await touch_drag(bb['x'] + bb['width'] / 2, bb['y'] + bb['height'] / 2,
                         bb['x'] + bb['width'] / 2 + 120, bb['y'] + bb['height'] / 2)
        await widgets_idle(pg)
        s1 = await scrolls()
        p4_r, _, _, _, _ = await state_vals()
        pe = await pg.evaluate("window.__pe")
        check('direct touch drag right on SVG circle moves handle without cancel or scroll',
              p4_r >= 60 and 'pointercancel' not in pe and s1 == s0, (p4_r, s0, s1, pe[:6]))

        await pg.evaluate("window.__pe = []")
        bb = await box.locator('[data-drag=p4]').bounding_box()
        await touch_drag(bb['x'] + bb['width'] / 2, bb['y'] + bb['height'] / 2,
                         bb['x'] + bb['width'] / 2 - 90, bb['y'] + bb['height'] / 2)
        await widgets_idle(pg)
        s2 = await scrolls()
        p4_l, _, _, _, _ = await state_vals()
        pe = await pg.evaluate("window.__pe")
        check('direct touch drag left on SVG circle moves handle without swiping #panes',
              p4_l < p4_r - 15 and 'pointercancel' not in pe and s2 == s1, (p4_r, p4_l, s1, s2, pe[:6]))

        # 2. Direct touch drag on <g data-drag="grp"> (hitting child <text>/<circle>) vertically/diagonally
        await pg.evaluate("window.__pe = []")
        s0 = await scrolls()
        bb = await box.locator('[data-drag=grp]').bounding_box()
        await touch_drag(bb['x'] + bb['width'] / 2, bb['y'] + bb['height'] / 2,
                         bb['x'] + bb['width'] / 2 - 50, bb['y'] + bb['height'] / 2 - 60)
        await widgets_idle(pg)
        s1 = await scrolls()
        _, gx, gy, _, _ = await state_vals()
        pe = await pg.evaluate("window.__pe")
        check('touch drag on <g data-drag> child moves both axes without scrolling .pb',
              gx < 160 and gy < 100 and 'pointercancel' not in pe and s1 == s0, (gx, gy, s0, s1, pe[:6]))

        # 3. Touch hit-slop: landing ~8px outside a tiny 10px <circle data-drag="p4"> still grabs it
        await pg.evaluate("window.__pe = []")
        s0 = await scrolls()
        bb = await box.locator('[data-drag=p4]').bounding_box()
        p4_before = (await state_vals())[0]
        await touch_drag(bb['x'] + bb['width'] + 8, bb['y'] + bb['height'] / 2,
                         bb['x'] + bb['width'] + 8 + 80, bb['y'] + bb['height'] / 2)
        await widgets_idle(pg)
        s1 = await scrolls()
        p4_after = (await state_vals())[0]
        pe = await pg.evaluate("window.__pe")
        check('touch near-miss (8px outside tiny circle) still grabs and drags handle',
              p4_after > p4_before + 15 and 'pointercancel' not in pe and s1 == s0,
              (p4_before, p4_after, s0, s1, pe[:6]))

        # 4. Touching a nearby [data-click] shape is NOT stolen by hit-slop
        c0 = (await state_vals())[3]
        await box.locator('[data-click=near]').tap()
        await widgets_idle(pg)
        c1 = (await state_vals())[3]
        check('tapping a nearby [data-click] shape still clicks it instead of dragging', c1 == c0 + 1, (c0, c1))

        # 5. Mouse drag 8px outside a circle does NOT trigger touch hit-slop
        bb = await box.locator('[data-drag=p4]').bounding_box()
        p4_before = (await state_vals())[0]
        await pg.mouse.move(bb['x'] + bb['width'] + 8, bb['y'] + bb['height'] / 2)
        await pg.mouse.down()
        await pg.mouse.move(bb['x'] + bb['width'] + 8 - 80, bb['y'] + bb['height'] / 2, steps=6)
        await pg.mouse.up()
        await widgets_idle(pg)
        p4_after = (await state_vals())[0]
        check('mouse drag 8px outside circle does not trigger touch hit-slop', p4_after == p4_before, (p4_before, p4_after))

        # 6. Two-finger pinch handoff: adding a 2nd finger mid-drag finishes at last valid point and stops blocking touchmove
        await pg.evaluate("""()=>{
          window.__tm2 = [];
          document.querySelector('.pane[data-tid=main] .wg-stage').addEventListener('touchmove', e => {
            if (e.touches.length === 2) window.__tm2.push(e.defaultPrevented);
          }, false);
        }""")
        bb = await box.locator('[data-drag=p4]').bounding_box()
        x0, y0 = bb['x'] + bb['width'] / 2, bb['y'] + bb['height'] / 2
        await cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': x0, 'y': y0, 'id': 1}]})
        for i in range(1, 5):
            await cdp.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': [{'x': x0 - i * 10, 'y': y0, 'id': 1}]})
            await frames(pg, 1)
        # Second finger lands to pinch-zoom
        await cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [
            {'x': x0 - 40, 'y': y0, 'id': 1}, {'x': x0 + 40, 'y': y0, 'id': 2},
        ]})
        await frames(pg, 1)
        await cdp.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': [
            {'x': x0 - 60, 'y': y0, 'id': 1}, {'x': x0 + 60, 'y': y0, 'id': 2},
        ]})
        await frames(pg, 1)
        await cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
        await calm(pg); await widgets_idle(pg)
        p4_pinch, _, _, _, last_end = await state_vals()
        tm2 = await pg.evaluate("window.__tm2")
        still_dragging = await box.evaluate("b => b.classList.contains('wg-dragging')")
        check('second finger ends drag cleanly at last valid point and allows pinch touchmove',
              not still_dragging and p4_pinch > 5 and tm2 and not any(tm2),
              (still_dragging, p4_pinch, last_end, tm2))

        # 7. pointercancel with clientX=0, clientY=0 keeps the last valid coordinate instead of jumping to (0,0)
        bb = await box.locator('[data-drag=p4]').bounding_box()
        cx, cy = bb['x'] + bb['width'] / 2, bb['y'] + bb['height'] / 2
        await pg.evaluate("""([x, y]) => {
          const el = document.querySelector('.pane[data-tid=main] [data-drag=p4]');
          el.dispatchEvent(new PointerEvent('pointerdown', {bubbles:true, cancelable:true, pointerId:42, pointerType:'touch', isPrimary:true, button:0, clientX:x, clientY:y}));
          document.dispatchEvent(new PointerEvent('pointermove', {bubbles:true, cancelable:true, pointerId:42, pointerType:'touch', isPrimary:true, clientX:x+30, clientY:y}));
          document.dispatchEvent(new PointerEvent('pointercancel', {bubbles:true, pointerId:42, pointerType:'touch', isPrimary:true, clientX:0, clientY:0}));
        }""", [cx, cy])
        await widgets_idle(pg)
        p4_cancel, _, _, _, last_end_cancel = await state_vals()
        check('pointercancel with (0,0) preserves last drag coordinate instead of jumping to 0',
              p4_cancel > 10 and not last_end_cancel.startswith('p4:-'), (p4_cancel, last_end_cancel))

        # 8. Range slider horizontal drag does not swipe #panes
        slider = box.locator('input[data-input=k]')
        ta_val = await slider.evaluate("el => getComputedStyle(el).touchAction")
        await pg.evaluate("document.getElementById('panes').scrollLeft = 0")
        await box.scroll_into_view_if_needed(); await calm(pg)
        s0 = await scrolls()
        rb = await slider.bounding_box()
        await touch_drag(rb['x'] + rb['width'] * 0.5, rb['y'] + rb['height'] / 2,
                         rb['x'] + rb['width'] * 0.12, rb['y'] + rb['height'] / 2)
        await widgets_idle(pg)
        s1 = await scrolls()
        kv = int(await box.locator('[id$="-kv"]').inner_text())
        check('range slider has touch-action:pan-y and drags horizontally without swiping #panes',
              ta_val == 'pan-y' and kv < 5 and s1[0] == s0[0], (ta_val, kv, s0, s1))

        # 9. Normal flow preserved: dragging empty space in SVG scrolls .pb vertically
        await pg.evaluate("document.getElementById('panes').scrollLeft = 0")
        await box.scroll_into_view_if_needed(); await calm(pg)
        s0 = await scrolls()
        sb = await box.locator('.wg-stage svg').bounding_box()
        # Bottom-right corner of the SVG is well away from all handles
        ex, ey = sb['x'] + sb['width'] - 16, sb['y'] + sb['height'] - 16
        await touch_drag(ex, ey, ex, ey - 140)
        s1 = await scrolls()
        check('vertical drag on empty diagram space still scrolls the pane', s1[1] > s0[1] + 40, (s0, s1))

        # 10. Normal flow preserved: horizontal swipe on empty space in SVG swipes #panes horizontally
        await box.scroll_into_view_if_needed(); await calm(pg)
        s0 = await scrolls()
        sb = await box.locator('.wg-stage svg').bounding_box()
        ex, ey = sb['x'] + sb['width'] - 16, sb['y'] + sb['height'] - 16
        await touch_drag(ex, ey, ex - 180, ey)
        s1 = await scrolls()
        check('horizontal swipe on empty diagram space still swipes between panes', s1[0] > s0[0] + 40, (s0, s1))

        check('no page errors', not errs, errs[:3])
        await b.close()

    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
