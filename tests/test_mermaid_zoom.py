"""Zooming into a diagram, with buttons only.
  - A zoom button under each drawn diagram opens a strip: + / − / Fit and four arrows. Nothing covers the diagram.
  - + zooms in place: the box keeps its height, so the conversation doesn't move; the drawing gets wider.
  - The arrows move the view (by half of it); they're off where there's nothing more that way.
  - A tall diagram fits in at most 60% of the window's height, whole, instead of running off the screen.
  - Once zoomed in, dragging the diagram moves it.
  - Scrolling over a diagram scrolls the conversation, never the diagram.
  - Fit, and closing the strip, go back to the whole diagram. The same works in a canvas card.
  - Phones and tablets without a mouse get no strip: the browser's pinch-zoom does it.
Asserts and exits non-zero."""
import asyncio, json, sys
from playwright.async_api import async_playwright
from common import new_conv, soon, calm, ROOT, OUT, launch_args, goto_app, booted, answered, frames
from common import CORS

MAP = {
    'marked.min.js': ROOT + 'marked/marked.min.js',
    'purify.min.js': ROOT + 'dompurify/dist/purify.min.js',
    'highlight.min.js': ROOT + '@highlightjs/cdn-assets/highlight.min.js',
    'tex-svg-full.js': ROOT + 'mathjax/es5/tex-svg-full.js',
    'mermaid.min.js': ROOT + 'mermaid/dist/mermaid.min.js',
}
GRAPH = 'flowchart TD\n' + ''.join(f'  N{i}[Step number {i}] --> N{i+1}[Step number {i+1}]\n  N{i} --> S{i}[Side {i}]\n' for i in range(6))
REPLY = ('Some words before.\n\n' * 12) + '```mermaid\n' + GRAPH + '```\n\n' + ('And some words after.\n\n' * 25)
FAKE = "window.fakeLLM={use:async(n)=>n!=='sample'?null:async(input,opts)=>{const out=%s;opts.onText&&opts.onText({text:out});return {text:out,truncated:false}}};" % json.dumps(REPLY)
fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:300])
    if not ok: fails.append(name)

STATE = """(sel) => { const box=document.querySelector(sel), v=box.querySelector('.mm-view'), svg=v.querySelector('svg');
  const d=n=>box.querySelector(`[data-mmz="${n}"]`).disabled;
  const R=svg.getBoundingClientRect(),vb=svg.viewBox.baseVal;
  return {k:+box.dataset.k||1, w:Math.min(R.width, R.height*vb.width/vb.height), vh:v.getBoundingClientRect().height, bh:box.getBoundingClientRect().height,
    sl:v.scrollLeft, st:v.scrollTop, vw:v.clientWidth, on:box.classList.contains('mmz-on'),
    ctl:getComputedStyle(box.querySelector('.mm-ctl')).display, out:d('out'), inn:d('in'), fit:d('fit'), l:d('l'), r:d('r'), u:d('u'), dn:d('d')} }"""

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())
        pg = await b.new_page(viewport={'width': 1300, 'height': 850})
        errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
        async def route(r):
            u = r.request.url
            for k, v in MAP.items():
                if u.endswith(k): return await r.fulfill(path=v, content_type='application/javascript', headers=CORS)
            if 'fonts.g' in u: return await r.fulfill(body='', content_type='text/css')
            await r.continue_()
        await pg.route('**/*', route); await pg.add_init_script(FAKE)
        await goto_app(pg); await booted(pg)
        ta = pg.locator('.pane[data-tid=main] textarea'); await ta.fill('Draw the steps'); await answered(pg, ta.press('Enter'))
        SEL = '.pane[data-tid=main] .mermaid-box'
        await pg.wait_for_function(f"!!document.querySelector('{SEL} .mm-view svg')", timeout=20000)
        box = pg.locator(SEL)
        await box.scroll_into_view_if_needed(); await frames(pg)
        s0 = await pg.evaluate(STATE, SEL)
        check('a tall diagram fits in 60% of the window’s height', s0['vh'] <= 0.6 * 850 + 2, s0['vh'])
        check('a drawn diagram has the zoom button, strip closed', not s0['on'] and s0['ctl'] == 'none' and await box.locator('[data-mmz=tog]').count() == 1, s0)

        await box.hover(); await box.locator('[data-mmz=tog]').click(); await frames(pg)
        s1 = await pg.evaluate(STATE, SEL)
        check('it opens the strip under the diagram', s1['on'] and s1['ctl'] != 'none')
        check('…at the whole diagram: −, Fit and the arrows are off, + is on', s1['out'] and s1['fit'] and s1['l'] and s1['r'] and s1['u'] and s1['dn'] and not s1['inn'], s1)
        bar = await box.locator('.mm-bar').bounding_box(); view = await box.locator('.mm-view').bounding_box()
        check('…below the diagram, not over it', bar['y'] >= view['y'] + view['height'] - 1, [bar, view])

        await box.locator('[data-mmz=in]').click(); await frames(pg)
        s2 = await pg.evaluate(STATE, SEL)
        check('+ zooms in: the drawing is 1.5× as wide', abs(s2['w'] / s1['w'] - 1.5) < 0.02, [s1['w'], s2['w']])
        check('…in place: the box keeps its height', abs(s2['bh'] - s1['bh']) < 1 and abs(s2['vh'] - s1['vh']) < 1, [s1['bh'], s2['bh']])
        check('…and the arrows that lead somewhere come on', not s2['dn'] and not s2['out'] and not s2['fit'], s2)
        await box.locator('[data-mmz=in]').click(); await frames(pg)
        st0 = (await pg.evaluate(STATE, SEL))['st']
        await box.locator('[data-mmz=d]').click()
        await soon(pg, f"b => document.querySelector('{SEL} .mm-view').scrollTop > b", st0)
        await calm(pg)
        s3 = await pg.evaluate(STATE, SEL)
        check('↓ moves the view by about half its height', abs((s3['st'] - s2['st'] * 1) - s3['vh'] / 2) < s3['vh'] * 0.2 or s3['st'] > s2['st'] + 50, [s2['st'], s3['st'], s3['vh']])
        check('…and ↑ comes on', not s3['u'], s3)

        # drag to move
        vb = await box.locator('.mm-view').bounding_box(); s_ = await pg.evaluate(STATE, SEL)
        await pg.mouse.move(vb['x'] + vb['width'] / 2, vb['y'] + vb['height'] / 2); await pg.mouse.down()
        await pg.mouse.move(vb['x'] + vb['width'] / 2 - 80, vb['y'] + vb['height'] / 2 - 60, steps=4); await pg.mouse.up(); await frames(pg)
        s_d = await pg.evaluate(STATE, SEL)
        check('dragging the zoomed diagram moves it', s_d['sl'] > s_['sl'] + 40 and s_d['st'] > s_['st'] + 30, [s_, s_d])
        check('…without selecting anything', await pg.evaluate('getSelection().isCollapsed'))
        s3 = s_d
        # hold an arrow: it keeps going
        st = s3['st']; bb = await box.locator('[data-mmz=d]').bounding_box()
        if not s3['dn']:
            await pg.mouse.move(bb['x'] + bb['width'] / 2, bb['y'] + bb['height'] / 2); await pg.mouse.down()
            await pg.wait_for_timeout(900)   # deliberate: hold the arrow through repeated scrolls
            await pg.mouse.up(); await calm(pg)
            s4 = await pg.evaluate(STATE, SEL)
            check('holding ↓ glides on', s4['st'] > st + 30 or s4['dn'], [st, s4['st']])

        # scrolling over the diagram scrolls the conversation
        pane_top = "document.querySelector('.pane[data-tid=main] .msgs, .pane[data-tid=main] .scroll')"
        before = await pg.evaluate("(()=>{const v=document.querySelector('" + SEL + " .mm-view');let e=v.parentElement;while(e&&!(e.scrollHeight>e.clientHeight+5&&/auto|scroll/.test(getComputedStyle(e).overflowY)))e=e.parentElement;window.__sc=e;return [e.scrollTop,v.scrollTop]})()")
        vb = await box.locator('.mm-view').bounding_box()
        await pg.mouse.move(vb['x'] + vb['width'] / 2, vb['y'] + vb['height'] / 2); await pg.mouse.wheel(0, 300); await soon(pg, "b => window.__sc.scrollTop !== b", before[0])
        after = await pg.evaluate("[window.__sc.scrollTop, document.querySelector('" + SEL + " .mm-view').scrollTop]")
        check('scrolling over the diagram scrolls the conversation, not the diagram', after[0] != before[0] and after[1] == before[1], [before, after])
        await box.scroll_into_view_if_needed(); await frames(pg)
        await pg.screenshot(path=OUT + '/mermaid_zoom.png')

        await box.locator('[data-mmz=fit]').click(); await frames(pg)
        s5 = await pg.evaluate(STATE, SEL)
        check('Fit goes back to the whole diagram', abs(s5['w'] - s1['w']) < 1 and s5['st'] == 0 and s5['k'] == 1 and s5['dn'], s5)
        await box.locator('[data-mmz=in]').click(); await box.locator('[data-mmz=tog]').click(); await frames(pg)
        s6 = await pg.evaluate(STATE, SEL)
        check('closing the strip does too', not s6['on'] and s6['k'] == 1 and abs(s6['w'] - s1['w']) < 1, s6)

        # full screen: a copy over the whole window, where the wheel zooms and dragging moves it
        FULL = "(()=>{const o=document.querySelector('.dg-over'),n=o&&o.querySelector('.dg-node');if(!n)return null;const r=n.getBoundingClientRect(),m=new DOMMatrix(getComputedStyle(n).transform);return {w:r.width,h:r.height,k:m.a,x:m.e,y:m.f}})()"
        await box.hover(); await box.locator('[data-mmz=full]').click()
        await pg.wait_for_selector('.dg-over .dg-node svg, .dg-over svg.dg-node'); await frames(pg)
        f0 = await pg.evaluate(FULL)
        check('Full screen shows the diagram over the whole window, fitted and bigger than in the reply', f0 and f0['k'] == 1 and (f0['h'] > s1['vh'] * 1.2 or f0['w'] > s1['w'] * 1.2) and f0['h'] <= 850, [f0, s1])
        await pg.mouse.move(650, 400); await pg.mouse.wheel(0, -400); await frames(pg)
        f1 = await pg.evaluate(FULL)
        check('…the wheel zooms it there (not the page)', f1['k'] > 1.5, f1)
        await pg.mouse.move(650, 400); await pg.mouse.down(); await pg.mouse.move(560, 330, steps=4); await pg.mouse.up(); await frames(pg)
        f2 = await pg.evaluate(FULL)
        check('…dragging moves it', f2['x'] < f1['x'] - 60 and f2['y'] < f1['y'] - 40 and await pg.locator('.dg-over').count() == 1, [f1, f2])
        await pg.keyboard.press('0'); await frames(pg)
        check('…0 fits it again', (await pg.evaluate(FULL))['k'] == 1)
        await pg.locator('.dg-over .dg-pct').click(); await pg.locator('.dg-over input.zin').fill('400'); await pg.locator('.dg-over input.zin').press('Enter'); await frames(pg)
        check('…its percentage can be clicked and any zoom typed (400%)', abs((await pg.evaluate(FULL))['k'] - 4) < 0.01 and await pg.locator('.dg-over').count() == 1)
        await pg.keyboard.press('0'); await frames(pg)
        nb = await pg.locator('.dg-over .dg-node').bounding_box()
        await pg.mouse.click(nb['x'] + nb['width'] / 2, nb['y'] + nb['height'] / 2); await frames(pg)
        check('…a click on the drawing itself leaves it open (only the backdrop closes it)', await pg.locator('.dg-over').count() == 1)
        await pg.mouse.dblclick(nb['x'] + nb['width'] / 2, nb['y'] + nb['height'] / 2); await frames(pg)
        check('…and a double-click on it zooms in', await pg.locator('.dg-over').count() == 1 and abs((await pg.evaluate(FULL) or {'k': 0})['k'] - 2.5) < 0.01)
        await pg.keyboard.press('0'); await frames(pg)
        await pg.keyboard.press('Escape'); await frames(pg)
        check('…and Esc closes it, leaving the reply’s diagram as it was', await pg.locator('.dg-over').count() == 0 and (await pg.evaluate(STATE, SEL))['k'] == 1)
        await box.hover(); await box.locator('[data-mmz=full]').click(); await pg.wait_for_selector('.dg-over')
        await pg.mouse.click(20, 20); await frames(pg)
        check('…as does a click on the backdrop', await pg.locator('.dg-over').count() == 0)

        # a copy must look like the diagram it copies: Mermaid scopes its styles to the svg's id (a copy without it came out as black boxes)
        LOOK = "sel=>{const r=document.querySelector(sel+' svg .node rect, '+sel+' svg .node polygon, '+sel+' svg rect.basic');if(!r)return null;const c=getComputedStyle(r);return [c.fill,c.stroke].join(' ')}"
        want = await pg.evaluate(LOOK, SEL)
        await box.hover(); await box.locator('[data-mmz=full]').click(); await pg.wait_for_selector('.dg-over .dg-node')
        check('the full-screen copy has the diagram’s own colors', want and await pg.evaluate(LOOK, '.dg-over') == want, [want, await pg.evaluate(LOOK, '.dg-over')])
        await pg.keyboard.press('Escape')

        # beside the conversation: a copy in a panel docked right; the panes get narrower, and come back
        pw = "document.querySelector('.pane[data-tid=main]').getBoundingClientRect().width"
        w0 = await pg.evaluate(pw)
        await box.hover(); await box.locator('[data-mmz=side]').click(); await pg.wait_for_selector('.dg-side .dg-node'); await frames(pg, 4)
        sb = await pg.locator('.dg-side').bounding_box()
        check('Beside opens it in a panel on the right, and the panes make room for it (nothing covered)', sb['x'] + sb['width'] >= 1299 and await pg.evaluate(pw) < w0 - 200 and await pg.evaluate("document.querySelector('.pane[data-tid=main]').getBoundingClientRect().right") <= sb['x'] + 1, [w0, sb])
        check('…with the diagram’s own colors', await pg.evaluate(LOOK, '.dg-side') == want)
        g = await pg.locator('.dg-sgrip').bounding_box(); sw = sb['width']
        await pg.mouse.move(g['x'] + 4, g['y'] + 300); await pg.mouse.down(); await pg.mouse.move(g['x'] - 150, g['y'] + 300, steps=5); await pg.mouse.up(); await frames(pg, 4)
        sw2 = (await pg.locator('.dg-side').bounding_box())['width']
        check('…its edge resizes it, and the width is remembered on this device', abs(sw2 - sw - 154) < 6 and await pg.evaluate("localStorage.getItem('dg:sidew')") == str(round(sw2)), [sw, sw2])
        await pg.locator('.dg-side [data-dg=x]').click(); await frames(pg, 4)
        check('…✕ closes it and the panes take the room back', await pg.locator('.dg-side').count() == 0 and abs(await pg.evaluate(pw) - w0) < 2)

        # on the canvas, inside a card
        await pg.locator('#viewSeg [data-v=canvas]').click(); await frames(pg)
        await pg.locator('#cv .cnode[data-ctid=main] [data-cact=exp]').first.click()
        CSEL = '#cv .cnode[data-ctid=main] .mermaid-box'
        await pg.wait_for_function(f"!!document.querySelector('{CSEL} .mm-view svg')", timeout=20000)
        cb = pg.locator(CSEL); await cb.scroll_into_view_if_needed()
        pos0 = await pg.evaluate("(()=>{const n=document.querySelector('#cv .cnode[data-ctid=main]');return [n.offsetLeft,n.offsetTop]})()")
        await cb.hover(); await cb.locator('[data-mmz=tog]').click(); await cb.locator('[data-mmz=in]').click(); await frames(pg)
        c1 = await pg.evaluate(STATE, CSEL)
        pos1 = await pg.evaluate("(()=>{const n=document.querySelector('#cv .cnode[data-ctid=main]');return [n.offsetLeft,n.offsetTop]})()")
        check('in a canvas card: the strip zooms the diagram, and the card stays put', c1['on'] and c1['k'] == 1.5 and pos0 == pos1, [c1, pos0, pos1])
        cam0 = await pg.evaluate('JSON.stringify(__digress.conv.ui.cv&&__digress.conv.ui.cv.cam||null)')
        vb = await cb.locator('.mm-view').bounding_box()
        await pg.mouse.move(vb['x'] + vb['width'] / 2, vb['y'] + vb['height'] / 2); await pg.mouse.down()
        await pg.mouse.move(vb['x'] + vb['width'] / 2 - 70, vb['y'] + vb['height'] / 2 - 50, steps=4); await pg.mouse.up(); await frames(pg)
        c2 = await pg.evaluate(STATE, CSEL)
        pos2 = await pg.evaluate("(()=>{const n=document.querySelector('#cv .cnode[data-ctid=main]');return [n.offsetLeft,n.offsetTop]})()")
        print('canvas drag:', c1['sl'], c1['st'], '->', c2['sl'], c2['st'], pos1, pos2, cam0, await pg.evaluate('JSON.stringify(__digress.conv.ui.cv&&__digress.conv.ui.cv.cam||null)'))
        check('…and dragging it there moves the diagram (not the card or the canvas)', c2['sl'] > c1['sl'] + 30 and pos2 == pos1, [c1, c2, pos1, pos2])
        await pg.locator('#viewSeg [data-v=cols]').click(); await frames(pg)
        await box.hover(); await box.locator('[data-mmz=side]').click(); await pg.wait_for_selector('.dg-side')
        await new_conv(pg)
        await soon(pg, "()=>!document.querySelector('.dg-side')")
        check('Beside closes when you switch conversations (it belongs to one)', True)
        # a phone: no zoom strip (the browser's pinch-zoom does it); the height cap still applies
        ph = await b.new_page(viewport={'width': 390, 'height': 800}, is_mobile=True, has_touch=True)
        await ph.route('**/*', route); await ph.add_init_script(FAKE); await goto_app(ph); await booted(ph)
        await ph.evaluate("matchMedia('(hover:none) and (pointer:coarse)').matches") or check('(set up: the phone matches hover:none, pointer:coarse)', False)
        pta = ph.locator('.pane[data-tid=main] textarea'); await pta.fill('Draw the steps'); await answered(ph, pta.press('Enter'))
        await ph.wait_for_function(f"!!document.querySelector('{SEL} .mm-view svg')", timeout=20000)
        check('on a phone there is no zoom button (pinch-zoom the page instead)', not await ph.locator(SEL + ' [data-mmz=tog]').is_visible())
        check('…but there is a full-screen button', await ph.locator(SEL + ' [data-mmz=full]').is_visible())
        check('…and the tall diagram still fits in 60% of the height', (await ph.locator(SEL + ' .mm-view').bounding_box())['height'] <= 0.6 * 800 + 2)
        await ph.close()

        # long flowchart labels wrap cleanly as SVG text even under non-100% page zoom (mermaid#7794)
        zp = await b.new_page(viewport={'width': 1280, 'height': 850})
        LONG_GRAPH = 'flowchart TD\n  A[More powerful AI models] --> B[AI writes better Ascend software]\n  B --> C[Huawei hardware is utilized more efficiently]\n'
        LONG_REPLY = '```mermaid\n' + LONG_GRAPH + '```\n'
        LONG_FAKE = "window.fakeLLM={use:async(n)=>n!=='sample'?null:async(input,opts)=>{const out=%s;opts.onText&&opts.onText({text:out});return {text:out,truncated:false}}};" % json.dumps(LONG_REPLY)
        await zp.route('**/*', route); await zp.add_init_script(LONG_FAKE); await goto_app(zp); await booted(zp)
        await zp.add_style_tag(content='html { zoom: 1.1; }')
        zta = zp.locator('.pane[data-tid=main] textarea'); await zta.fill('Draw zoomed'); await answered(zp, zta.press('Enter'))
        await zp.wait_for_function(f"!!document.querySelector('{SEL} .mm-view svg')", timeout=20000)
        wrap_info = await zp.evaluate(f"""() => {{
          const svg = document.querySelector('{SEL} .mm-view svg');
          const fos = svg.querySelectorAll('foreignObject').length;
          const nodes = [...svg.querySelectorAll('.node')].map(n => {{
            const rect = n.querySelector('rect');
            const text = n.querySelector('text');
            const lines = [...n.querySelectorAll('tspan.text-outer-tspan')].map(t => t.textContent.trim()).filter(Boolean);
            return {{
              text: lines.join(' '),
              lineCount: lines.length,
              rectW: rect ? +rect.getAttribute('width') : 0,
              textW: text ? text.getBBox().width : 0,
            }};
          }});
          return {{ fos, nodes }};
        }}""")
        long_node = next((n for n in wrap_info['nodes'] if 'utilized' in n['text']), None)
        check('long flowchart labels wrap cleanly under 110% zoom without foreignObject clipping',
              wrap_info['fos'] == 0 and long_node is not None and long_node['lineCount'] >= 2 and long_node['textW'] < long_node['rectW'],
              wrap_info)
        await zp.close()
        check('no page errors', not errs, errs[:3])
        await b.close()
    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
