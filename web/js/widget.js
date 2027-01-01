// Interactive diagrams ("widgets") in replies: a ```widget block is a small program the model wrote, run sealed.
//
// Why it's safe (agents/rendering.md, Widgets): the model's code runs in QuickJS, a JavaScript interpreter compiled to
// WebAssembly, inside a worker. Inside QuickJS there is nothing but the language itself: no fetch, no DOM, no
// location, no timers, no WebRTC, no access to the page, its storage or Digress's connectors (and so no API key).
// Nothing is passed in but the widget's own source and the reader's clicks, drags and slider values. The only thing
// that comes out is markup, which this page sanitizes much more strictly than a reply (no links, images, styles,
// remote url()s, data- attributes the app acts on, or classes the app styles) before drawing it. So even a widget a
// prompt-injected model wrote to leak the conversation has no way to send anything anywhere.
// And in depth: the worker itself is started in the sandbox (sandbox.js: widget-frame.html, a sandboxed frame with an
// opaque origin whose policy allows no connections), so even code that broke out of QuickJS would find no network and nothing of Digress's.
//
// The contract the model writes to (PROMPTS.howDigress): init() → state, view(state) → svg/html string,
// update(state, event) → state, optionally tick(state, dt) for animation. The page keeps the state as JSON, so a
// widget killed for running too long, or redrawn with its reply, picks up where it was.
import { app, ic, state } from './state.js';
import { createDiagramEditor } from './diagram-adjust.js';
import { sandboxWorker, libText } from './sandbox.js';

// The engine as CommonJS (a classic worker in an opaque origin can't load ES modules): fetched here, each from this
// server or else the CDN, checked against LIBS' hash, and joined into one script in the frame (web/widget-frame.html).
const FILES = {
  ffit: 'https://cdn.jsdelivr.net/npm/@jitl/quickjs-ffi-types@0.32.0/dist/index.js',
  core: 'https://cdn.jsdelivr.net/npm/quickjs-emscripten-core@0.32.0/dist/index.js',
  variant: 'https://cdn.jsdelivr.net/npm/@jitl/quickjs-singlefile-cjs-release-sync@0.32.0/dist/index.js',   // the WebAssembly inlined: nothing to fetch later
};

// layout(): dagre (the layered graph layout Mermaid uses too), loaded into a widget's sandbox only if it calls layout(
const DAGRE = 'https://cdn.jsdelivr.net/npm/@dagrejs/dagre@3.1.4/dist/dagre.min.js';
const usesLayout = (src) => /\blayout\s*\(/.test(src);

const LIMIT = { open: 4000, event: 1500, tick: 1000 };   // the page's watchdog: no answer in time ends the worker
const MAX_OUT = 300000, MAX_NODES = 6000, MAX_STATE = 200000, MAX_SAVED = 100, MAX_HIST = 200, MAX_HIST_BYTES = 2 * 1024 * 1024;


// The worker: QuickJS and a runtime per widget. Everything the model wrote runs inside ctx.evalCode, never here. A
// classic script (after the frame's require()); it talks to the page over the port the frame hands it.
const WORKER = () => `
let Q = null, PORT = null;
const postMessage = (m) => PORT.postMessage(m);
self.onmessage = (e) => {
  if (PORT || !e.data || !e.data.port) return;
  PORT = e.data.port;
  self.postMessage('up');   // to the frame: its blob URL can go
  const { newQuickJSWASMModuleFromVariant } = __req('core'), v = __req('variant');
  newQuickJSWASMModuleFromVariant(v.default || v).then((q) => { Q = q; PORT.onmessage = handle; PORT.postMessage({ ready: true }); },
    (err) => PORT.postMessage({ failed: String(err && err.message || err) }));
};
const PRELUDE = ${JSON.stringify(PRELUDE)};
const W = new Map(), LIB = {};
// dagre wants structuredClone, a browser API QuickJS doesn't have: it gets a plain deep copy, for its own use only
const LIBWRAP = { dagre: (t) => 'globalThis.__dagre=(function(structuredClone){' + t + '\\n;return dagre})(function sc(v){if(v===null||typeof v!=="object")return v;if(Array.isArray(v))return v.map(sc);if(v instanceof Map)return new Map([...v].map(function(e){return [e[0],sc(e[1])]}));if(v instanceof Set)return new Set([...v].map(sc));var o={};for(var k in v)if(Object.prototype.hasOwnProperty.call(v,k))o[k]=sc(v[k]);return o});""' };
function close(id){ const w = W.get(id); if (!w) return; W.delete(id); try { w.ctx.dispose() } catch (e) {} try { w.rt.dispose() } catch (e) {} }
function run(w, code, ms){
  const end = Date.now() + ms;
  w.rt.setInterruptHandler(() => Date.now() > end);
  const r = w.ctx.evalCode(code, 'widget.js');
  if (r.error) {
    const e = w.ctx.dump(r.error); r.error.dispose();
    const msg = e && typeof e === 'object' ? ((e.name ? e.name + ': ' : '') + (e.message || '') + (e.stack ? '\\n' + String(e.stack).split('\\n').slice(0, 3).join('\\n') : '')) : String(e);
    throw new Error(/interrupted/i.test(msg) ? 'It ran longer than ' + ms + ' ms, so it was stopped.' : msg);
  }
  const v = w.ctx.dump(r.value); r.value.dispose(); return typeof v === 'string' ? v : '';
}
// What a step returned, checked here, outside QuickJS: a widget can redefine anything in its own sandbox (the prelude's
// __step included), so its limits are kept by this code, before anything is sent to the page.
function checked(out) {
  if (!out) return '';
  if (out.length > ${MAX_OUT + MAX_STATE + 4096}) throw new Error('What it returned is too big.');
  let r;
  try { r = JSON.parse(out); } catch (e) { throw new Error('What it returned isn’t valid.'); }
  if (!r || typeof r !== 'object') throw new Error('What it returned isn’t valid.');
  if (r.end) return '{"end":true}';
  const v = typeof r.v === 'string' ? r.v : '';
  if (v.length > ${MAX_OUT}) throw new Error('Its drawing is too big (' + v.length + ' characters; at most ${MAX_OUT}).');
  const s = typeof r.s === 'string' && r.s.length <= ${MAX_STATE} ? r.s : null;
  return JSON.stringify({ v, s, t: r.t === true, p: r.p === true });
}
function handle(e) {
  const m = e.data;
  if (m.op === 'close') return close(m.id);
  if (m.op === 'lib') { LIB[m.name] = m.src; postMessage({ id: m.id, seq: m.seq, out: '' }); return; }
  try {
    let w = W.get(m.id), out;
    if (m.op === 'open') {
      close(m.id);
      const rt = Q.newRuntime(); rt.setMemoryLimit(64 * 1024 * 1024); rt.setMaxStackSize(512 * 1024);
      w = { rt, ctx: rt.newContext() }; W.set(m.id, w);
      run(w, PRELUDE, 200);
      for (const n of m.libs || []) { if (!LIB[n]) throw new Error('The ' + n + ' library is missing.'); run(w, LIBWRAP[n](LIB[n]), 1500); }
      run(w, m.src + '\\n;""', 1500);
      out = m.state != null ? run(w, '__step("restore",' + JSON.stringify(m.state) + ',' + JSON.stringify(m.env || '{}') + ')', 1500) : run(w, '__step("init","",' + JSON.stringify(m.env || '{}') + ')', 1500);
    } else if (!w) throw new Error('This widget was closed.');
    else out = run(w, '__step(' + JSON.stringify(m.op) + ',' + JSON.stringify(String(m.arg == null ? '' : m.arg)) + ',' + JSON.stringify(m.env || '') + ')', m.op === 'tick' ? 100 : 500);
    postMessage({ id: m.id, seq: m.seq, out: checked(out) });
  } catch (err) {
    close(m.id);
    postMessage({ id: m.id, seq: m.seq, error: String(err && err.message || err).slice(0, 600) });
  }
}
`;

// Runs inside QuickJS, before the widget's own code.
const PRELUDE = `
var __s, __env = {}, env = {};
function esc(x){ return String(x).replace(/[&<>"']/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
function tex(x, display){ return display ? '<div class="w-tex-d">' + esc(x) + '</div>' : '<span class="w-tex">' + esc(x) + '</span>'; }
var __lay = {}, __layN = [];
function __r(x){ return Math.round(x * 10) / 10; }
function edgePath(p){
  if (!p || !p.length) return '';
  var d = 'M' + __r(p[0].x) + ' ' + __r(p[0].y), i;
  if (p.length === 2) return d + ' L' + __r(p[1].x) + ' ' + __r(p[1].y);
  for (i = 1; i < p.length - 1; i++) {
    var last = i === p.length - 2, ex = last ? p[i + 1].x : (p[i].x + p[i + 1].x) / 2, ey = last ? p[i + 1].y : (p[i].y + p[i + 1].y) / 2;
    d += ' Q' + __r(p[i].x) + ' ' + __r(p[i].y) + ' ' + __r(ex) + ' ' + __r(ey);
  }
  return d;
}
function layout(g){
  if (typeof __dagre === 'undefined') throw new Error('layout() is not available here.');
  g = g || {};
  var key = JSON.stringify(g);
  if (!__lay[key]) {
    var G = new __dagre.graphlib.Graph({ multigraph: true });
    G.setGraph({ rankdir: g.dir || 'TB', nodesep: g.gap || 24, ranksep: g.rankGap || 44, edgesep: 12, marginx: 6, marginy: 6 });
    G.setDefaultEdgeLabel(function(){ return {}; });
    (g.nodes || []).forEach(function(n){
      var label = String(n.label != null ? n.label : n.id), lines = label.split('\\n');
      var w = n.w || Math.max(44, Math.max.apply(null, lines.map(function(l){ return l.length; })) * 7.2 + 26), h = n.h || lines.length * 16 + 18;
      G.setNode(String(n.id), { width: w, height: h });
    });
    (g.edges || []).forEach(function(e, i){
      var o = {};
      if (e.label != null && e.label !== '') { o.label = String(e.label); o.width = o.label.length * 6.6 + 10; o.height = 16; o.labelpos = 'c'; }
      G.setEdge(String(e.from), String(e.to), o, 'e' + i);
    });
    __dagre.layout(G);
    var out = { width: __r(G.graph().width), height: __r(G.graph().height), nodes: {}, edges: [] };
    G.nodes().forEach(function(id){ var n = G.node(id); out.nodes[id] = { x: __r(n.x - n.width / 2), y: __r(n.y - n.height / 2), w: __r(n.width), h: __r(n.height), cx: __r(n.x), cy: __r(n.y) }; });
    G.edges().forEach(function(ed){ var e = G.edge(ed); out.edges.push({ from: ed.v, to: ed.w, d: edgePath(e.points), points: e.points.map(function(p){ return { x: __r(p.x), y: __r(p.y) }; }), label: e.label, lx: e.x == null ? null : __r(e.x), ly: e.y == null ? null : __r(e.y) }); });
    __lay[key] = JSON.stringify(out);
    __layN.push(key);
    if (__layN.length > 16) delete __lay[__layN.shift()];
  }
  return JSON.parse(__lay[key]);   // a copy: changing it can't change the next call's
}
function __step(kind, a, e){
  if (typeof view !== 'function') throw new Error('The widget has no view(state) function.');
  if (e) { __env = JSON.parse(e); env = __env; }
  var n;
  if (kind === 'init') __s = typeof init === 'function' ? init(__env) : {};
  else if (kind === 'restore') __s = JSON.parse(a);
  else if (kind === 'env') { if (typeof onEnv === 'function') { n = onEnv(__s, __env); if (n !== undefined) __s = n; } }
  else if (kind === 'event') { if (typeof update === 'function') { n = update(__s, JSON.parse(a), __env); if (n !== undefined) __s = n; } }
  else if (kind === 'next') { if (typeof step !== 'function') return '{"end":true}'; n = step(__s, __env); if (n === false) return '{"end":true}'; if (n !== undefined && n !== true) __s = n; }
  else if (kind === 'tick') { if (typeof tick !== 'function') return ''; n = tick(__s, +a, __env); if (n === false) return ''; if (n !== undefined && n !== true) __s = n; }
  var v = view(__s, __env), s = null;
  v = v == null ? '' : String(v);
  if (v.length > ${MAX_OUT}) throw new Error('Its drawing is too big (' + v.length + ' characters; at most ${MAX_OUT}).');
  try { s = JSON.stringify(__s); } catch (e) {}
  if (s && s.length > ${MAX_STATE}) s = null;   // too big to keep: it starts over if it's redrawn
  return JSON.stringify({ v: v, s: s === undefined ? null : s, t: typeof tick === 'function', p: typeof step === 'function' });
}
"";`;

export function createWidgets(host = {}) {
  const live = new Map();          // id → widget
  // the last state (JSON) of each widget, by where it is (conversation, message, which widget in it, and its source),
  // so a reply drawn again keeps its widgets where they were; never shared between two widgets
  const SAVED = new Map();
  const SAVED_START = new Map();
  const save = (k, v) => { SAVED.delete(k); SAVED.set(k, v); if (SAVED.size > MAX_SAVED) SAVED.delete(SAVED.keys().next().value); };
  const saveStart = (k, v) => { SAVED_START.delete(k); SAVED_START.set(k, v); if (SAVED_START.size > MAX_SAVED) SAVED_START.delete(SAVED_START.keys().next().value); };
  const clearSaved = (k) => { SAVED.delete(k); SAVED_START.delete(k); };
  function pushHist(w, s) {
    if (typeof s !== 'string' || s.length > MAX_STATE) return;
    if (!w.hist.length && w.startState == null) { w.startState = s; saveStart(w.key, s); }
    w.hist.push(s);
    w.histBytes += s.length;
    while (w.hist.length > MAX_HIST || (w.hist.length > 1 && w.histBytes > MAX_HIST_BYTES)) {
      w.histBytes -= w.hist.shift().length;
    }
  }
  function clearHist(w) { w.hist.length = 0; w.histBytes = 0; w.startState = null; SAVED_START.delete(w.key); }
  function keyOfBox(box) {
    const m = box.closest('[data-mid]'), all = m ? [...m.querySelectorAll('.wg-box,.wg-away')] : [box];
    return [(state.conv && state.conv.id) || '', m ? m.dataset.mid : '', all.indexOf(box), srcOf.get(box) || ''].join('\u0001');
  }
  const srcOf = new WeakMap();     // .wg-box → its source
  let nextId = 1, seq = 1, worker = null, workerP = null;
  const pending = new Map();       // seq → {w, ok, no, op}, in the order the worker runs them
  let dog = 0;
  const limit = (op) => ({ ...LIMIT, ...(window.__digressWgLimits || {}) })[op] || LIMIT.event;   // (tests shorten them)
  // The worker runs requests one at a time, in order, so the watchdog times only the first one waiting: the one it's
  // running. Timing each from when it was sent blamed a widget for the time it spent waiting behind slow ones.
  function arm() {
    clearTimeout(dog);
    dog = 0;
    const first = pending.values().next().value;
    if (first) dog = setTimeout(() => kill(first.w), limit(first.op));
  }

  let dagreP = null;
  const dagreText = () => dagreP || (dagreP = libText(DAGRE).catch((e) => { dagreP = null; throw e; }));

  function getWorker() {
    if (workerP) return workerP;
    workerP = (async () => {
      const files = {};
      for (const k of Object.keys(FILES)) files[k] = await libText(FILES[k]);
      const engineErr = (msg) => Object.assign(new Error('The widget engine didn’t start: ' + msg), { engine: true });
      let wk;
      try { wk = await sandboxWorker({ files, runtime: WORKER(), mode: 'cjs', name: 'digress-widgets' }); }
      catch (e) { throw e.engine ? engineErr(e.message) : e; }
      await new Promise((ok, no) => {
        const fail = (msg) => { clearTimeout(t); wk.terminate(); no(engineErr(msg)); };
        const t = setTimeout(() => fail('its frame answered, but the engine in it never did.'), 20000);
        wk.onerror = fail;
        wk.onmessage = (e) => {
          if (e.data && e.data.ready) { clearTimeout(t); ok(); }
          else if (e.data && e.data.failed) fail('the engine failed: ' + e.data.failed);
        };
      });
      wk.onerror = () => kill(null);   // the worker died under us: the widgets reopen in a new one
      wk.onmessage = (e) => {
        const m = e.data, p = pending.get(m.seq);
        if (!p) return;
        pending.delete(m.seq);
        arm();
        m.error != null ? p.no(new Error(m.error)) : p.ok(m.out);
      };
      worker = wk;
      return wk;
    })().catch((e) => { workerP = null; throw e; });
    return workerP;
  }

  // A call that doesn't come back in time ends the whole worker (the only sure way to stop a runaway loop): that
  // widget fails, every other one is reopened from its saved state on its next step.
  function kill(culprit) {
    if (worker) worker.terminate();
    worker = null; workerP = null;
    clearTimeout(dog);
    const all = [...pending.values()];
    pending.clear();
    for (const p of all) {
      p.no(p.w === culprit ? new Error('It stopped answering, so it was stopped.') : Object.assign(new Error('restart'), { restart: true }));
    }
    for (const w of live.values()) w.open = false;
  }

  function req(wk, w, msg) {
    let ok, no;
    const p = new Promise((res, rej) => { ok = res; no = rej; });
    const s = seq++;
    pending.set(s, { w, ok, no, op: msg.op, p: p.catch(() => {}) });
    if (pending.size === 1) arm();
    wk.postMessage({ ...msg, seq: s });
    return p;
  }

  let currentEnv = '{}';
  const readEnvJson = () => {
    if (!host.readEnv) return currentEnv;
    try { currentEnv = JSON.stringify(host.readEnv() || {}); } catch (_) {}
    return currentEnv;
  };
  const usesEnv = (src) => /\benv\b/.test(src);

  const isEndOut = (out) => {
    if (typeof out !== 'string' || !out) return false;
    try { return !!JSON.parse(out).end; } catch (_) { return false; }
  };

  async function step(w, op, arg) {
    for (let tries = 0; ; tries++) {
      try {
        const wk = await getWorker();
        if (!w.open) {
          const libs = usesLayout(w.src) ? ['dagre'] : [];
          if (libs.length && !wk.__dagre) { await req(wk, w, { op: 'lib', name: 'dagre', src: await dagreText() }); wk.__dagre = true; }
          if (w.dead) return;
          const out = await req(wk, w, { op: 'open', id: w.id, src: w.src, state: w.state, libs, env: readEnvJson() });
          w.open = true;
          apply(w, out);
          if (op === 'open') return;
        }
        if (op === 'open') return;
        if (op === 'stepb') {
          if (!w.hist.length) { syncPlay(w); return; }
          const target = w.hist[w.hist.length - 1];
          const out = await req(wk, w, { op: 'restore', id: w.id, arg: target, env: '' });
          if (w.dead) return;
          w.histBytes -= w.hist.pop().length;
          if (!w.hist.length) { w.startState = null; SAVED_START.delete(w.key); }
          apply(w, out);
          return;
        }
        if (op === 'stepf' || op === 'playstart') {
          if (w.ended) {
            const target = w.startState;
            const out = await req(wk, w, { op: target != null ? 'restore' : 'init', id: w.id, arg: target ?? '', env: '' });
            if (w.dead) return;
            clearHist(w);
            apply(w, out);
            return;
          }
          const prev = w.state;
          const out = await req(wk, w, { op: 'next', id: w.id, arg: '', env: '' });
          if (w.dead) return;
          if (isEndOut(out)) {
            const target = w.startState;
            const restartOut = await req(wk, w, { op: target != null ? 'restore' : 'init', id: w.id, arg: target ?? '', env: '' });
            if (w.dead) return;
            clearHist(w);
            apply(w, restartOut);
            return;
          }
          apply(w, out, prev);
          return;
        }
        const prev = op === 'next' ? w.state : null;
        const env = op === 'env' ? readEnvJson() : '';
        const out = await req(wk, w, { op, id: w.id, arg, env });
        if (w.dead) return;
        apply(w, out, op === 'next' ? prev : null);
        return;
      } catch (e) {
        if (e && e.restart && tries < 2) continue;
        throw e;
      }
    }
  }

  function setEnv(obj) {
    let next = '{}';
    try { next = JSON.stringify(obj || {}); } catch (_) { return; }
    if (next === currentEnv) return;
    currentEnv = next;
    for (const w of live.values()) {
      if (w.dead || !w.wantsEnv || !w.visible) continue;
      if (!w.box.isConnected) { close(w); continue; }
      send(w, 'env', '', 'env');
    }
  }

  function send(w, op, arg, key) {
    if (w.dead) return;
    if (key && w.q && w.q.key === key) { w.q.arg = arg; return; }
    const job = { op, arg, key };
    if (key) w.q = job;
    w.chain = w.chain.then(() => {
      if (w.q === job) w.q = null;
      if (w.dead) return;
      return step(w, job.op, job.arg);
    }).catch((e) => fail(w, e));
  }

  function apply(w, out, pushPrev = null) {
    if (w.dead || !out) return;
    if (typeof out !== 'string' || out.length > MAX_OUT + MAX_STATE + 4096) throw new Error('What it returned is too big.');
    const r = JSON.parse(out);
    if (r.end) { w.ended = true; w.playing = false; syncPlay(w); return; }
    if (pushPrev != null) pushHist(w, pushPrev);
    w.ended = false;
    w.canStep = !!r.p;
    // a state too big (or impossible) to keep: it starts over if it's redrawn, rather than going back to an older one
    if (typeof r.s === 'string' && r.s.length <= MAX_STATE) { w.state = r.s; save(w.key, r.s); } else { w.state = null; SAVED.delete(w.key); }
    w.wantsTick = !!r.t;
    draw(w, r.v);
    syncPlay(w);
    if (w.wantsTick) loop();
  }

  /* ---------- Play: the page's own controls for a widget that steps (step()) or animates (tick()) ---------- */
  const SPEEDS = [[1, '1×'], [2, '2×'], [4, '4×'], [0.5, '½×']], STEP_MS = 900;
  const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  function syncPlay(w) {
    w.box.classList.toggle('wg-step', !!w.canStep);
    const g = w.box.querySelector('.wg-play');
    if (!g) return;
    g.hidden = !(w.canStep || w.wantsTick);
    const prevBtn = g.querySelector('[data-wga=prev]'), nextBtn = g.querySelector('[data-wga=next]');
    prevBtn.hidden = nextBtn.hidden = g.querySelector('[data-wga=speed]').hidden = !w.canStep;
    prevBtn.disabled = !w.hist.length;
    nextBtn.title = w.ended ? 'Back to the start' : 'Step forward';
    const b = g.querySelector('[data-wga=play]'), on = w.canStep ? w.playing : w.wantsTick && !w.paused;
    const iconKey = on ? 'pause' : 'play';
    if (b.dataset.icon !== iconKey) {
      b.dataset.icon = iconKey;
      b.innerHTML = ic(iconKey) + `<span>${on ? 'Pause' : 'Play'}</span>`;
    }
    b.title = on ? 'Pause' : w.canStep && w.ended ? 'Play again from the start' : w.canStep ? 'Play it through, one step at a time' : 'Play the animation';
    b.classList.toggle('on', on);
    g.querySelector('[data-wga=speed]').textContent = SPEEDS[w.speedI][1];
  }
  function schedule(w) {
    clearTimeout(w.timer);
    if (!w.playing || w.dead) return;
    w.timer = setTimeout(() => {
      if (!w.playing || w.dead) return;
      if (!w.visible || document.hidden) { schedule(w); return; }
      send(w, 'next');
      w.chain.then(() => schedule(w));
    }, STEP_MS / SPEEDS[w.speedI][0]);
  }
  function play(w) {
    if (!w.canStep) { w.paused = !w.paused; syncPlay(w); loop(); return; }
    if (w.playing) { w.playing = false; clearTimeout(w.timer); syncPlay(w); return; }
    w.stepLock = true;
    lockStepHeight(w.box);
    w.playing = true;
    syncPlay(w);
    loop();
    send(w, 'playstart');
    w.chain.then(() => schedule(w));
  }

  /* ---------- what a widget may draw ---------- */
  let wgMode = null;   // the widget being sanitized: its hooks run only then
  const PRES = ['fill', 'stroke', 'stop-color', 'color', 'flood-color', 'lighting-color'];
  const pre = (v) => v.split(/\s+/).filter(Boolean).map((x) => wgMode.ns + x).join(' ');
  DOMPurify.addHook('uponSanitizeElement', (n, d) => {
    if (!wgMode || d.tagName !== 'input') return;
    const t = (n.getAttribute && n.getAttribute('type') || '').toLowerCase();
    if (t !== 'range' && t !== 'checkbox' && t !== 'radio' && n.parentNode) n.parentNode.removeChild(n);
  });
  DOMPurify.addHook('afterSanitizeAttributes', (n) => {
    if (!wgMode || !n.attributes) return;
    const tag = n.nodeName.toLowerCase();
    for (const a of [...n.attributes]) {
      const k = a.name.toLowerCase();
      let v = a.value;
      if (/url\s*\(|\\|@import|image-set|expression\s*\(/i.test(v)) {
        let bad = /\\|@import|image-set|expression\s*\(/i.test(v);
        v = v.replace(/url\s*\(\s*(['"]?)([^'")]*)\1\s*\)/gi, (m, q, u) => {
          if (!/^#[\w-]+$/.test(u.trim())) { bad = true; return m; }
          return `url(#${wgMode.ns}${u.trim().slice(1)})`;
        });
        // CSS loads a url( even without its ")" (to the end of the declaration): any url( left over is refused
        if (bad || /url\s*\(/i.test(v.replace(/url\(#[\w-]+\)/g, ''))) { n.removeAttribute(a.name); continue; }
        n.setAttribute(a.name, v);
      }
      if (k === 'id' || k === 'for') n.setAttribute(a.name, wgMode.ns + v.trim());
      else if (k === 'aria-labelledby' || k === 'aria-describedby' || k === 'aria-controls') n.setAttribute(a.name, pre(v));
      else if (k === 'class') {
        const keep = v.split(/\s+/).filter((c) => /^w-[\w-]+$/.test(c)).join(' ');
        keep ? n.setAttribute('class', keep) : n.removeAttribute('class');
      } else if (k === 'tabindex') n.setAttribute('tabindex', +v < 0 ? '-1' : '0');
      else if (PRES.includes(k) && /var\s*\(/i.test(v)) {
        n.removeAttribute(a.name);
        n.setAttribute('style', `${k}:${v};` + (n.getAttribute('style') || ''));
      }
    }
    // The sanitizer strips supplied names and form owners. Only radios grouped by this widget's
    // event id get a native group, so selecting a choice cannot uncheck a different widget's choice.
    if (tag === 'input' && n.type === 'radio' && n.hasAttribute('data-input')) {
      n.name = 'digress-radio-' + wgMode.ns + n.getAttribute('data-input');
    }
    if (tag === 'button') n.setAttribute('type', 'button');
    if ((n.hasAttribute('data-click') || n.hasAttribute('data-drag')) && !n.hasAttribute('tabindex') && !/^(button|input|select)$/.test(tag)) {
      n.setAttribute('tabindex', '0');
      if (n.hasAttribute('data-click') && !n.hasAttribute('role')) n.setAttribute('role', 'button');
    }
  });
  const CFG = {
    USE_PROFILES: { svg: true, svgFilters: true, html: true },
    FORBID_TAGS: ['style', 'a', 'area', 'form', 'img', 'image', 'picture', 'video', 'audio', 'source', 'track', 'iframe', 'object', 'embed', 'foreignObject', 'use', 'feImage', 'animate', 'animateMotion', 'animateTransform', 'set', 'link', 'meta', 'base', 'textarea', 'dialog', 'details', 'template', 'slot', 'math', 'script', 'noscript', 'canvas'],
    FORBID_ATTR: ['href', 'xlink:href', 'src', 'srcset', 'action', 'formaction', 'name', 'autofocus', 'target', 'ping', 'background', 'poster', 'popover', 'popovertarget', 'popovertargetaction', 'accesskey', 'contenteditable', 'draggable', 'form', 'list', 'inert'],
    ADD_ATTR: ['data-drag', 'data-click', 'data-input'],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: true,
    RETURN_DOM_FRAGMENT: true,
  };
  function clean(w, html) {
    wgMode = w;
    try { return DOMPurify.sanitize(html, CFG); } finally { wgMode = null; }
  }

  /* ---------- drawing: patch the stage in place, so a drag or a slider isn't interrupted ---------- */
  const keyOf = (n) => {
    if (n.nodeType !== 1) return '';
    if (n.tagName === 'INPUT' && n.type === 'radio') return JSON.stringify(['radio', n.name, n.value]);
    return n.getAttribute('data-drag') || n.getAttribute('data-click') || n.getAttribute('data-input') || n.id || '';
  };
  function morph(a, b) {
    for (const at of [...a.attributes]) if (!b.hasAttribute(at.name)) a.removeAttribute(at.name);
    for (const at of [...b.attributes]) if (a.getAttribute(at.name) !== at.value) a.setAttribute(at.name, at.value);
    if (a.tagName === 'INPUT') {
      if (a.type === 'checkbox' || a.type === 'radio') a.checked = b.hasAttribute('checked');
      else if (b.hasAttribute('value') && document.activeElement !== a && a.value !== b.getAttribute('value')) a.value = b.getAttribute('value');
    }
    morphKids(a, b);
    if (a.tagName === 'SELECT') { const o = b.querySelector('option[selected]'); if (o && document.activeElement !== a) a.value = o.value || o.textContent; }
  }
  // Patch a's children into b's. A child with a key (data-drag/-click/-input, or an id) is matched by key wherever it
  // now sits, so drawing a line in before a slider leaves the slider (the element under the reader's pointer, with
  // its focus) in place; others are matched by position and kind.
  function morphKids(a, b) {
    // keyed children found through a map, not by scanning: reversing thousands of them was quadratic
    const byKey = new Map();
    for (let c = a.firstChild; c; c = c.nextSibling) { const k = keyOf(c); if (k && !byKey.has(k)) byKey.set(k, c); }
    let cur = a.firstChild;
    for (const y of [...b.childNodes]) {
      const k = keyOf(y);
      let x = null;
      if (k) {
        const m = byKey.get(k);
        byKey.delete(k);   // each old one is used at most once
        if (m && m.parentNode === a && m.nodeName === y.nodeName) { if (m !== cur) a.insertBefore(m, cur); x = m; }
      } else if (cur && cur.nodeType === y.nodeType && cur.nodeName === y.nodeName && !keyOf(cur)) x = cur;
      if (!x) { a.insertBefore(y, cur); continue; }
      if (x.nodeType !== 1) { if (x.nodeValue !== y.nodeValue) x.nodeValue = y.nodeValue; } else morph(x, y);
      cur = x.nextSibling;
    }
    while (cur) { const n = cur.nextSibling; cur.remove(); cur = n; }
  }
  function draw(w, html) {
    if (html.length > MAX_OUT) throw new Error(`Its drawing is too big (${html.length} characters; at most ${MAX_OUT}).`);
    w.lastHtml = html;
    const frag = clean(w, html);
    if (frag.querySelectorAll('*').length > MAX_NODES) throw new Error(`Its drawing has too many parts (at most ${MAX_NODES}).`);
    if (host.typesetWidget) {
      w.needsMath = !!host.typesetWidget(frag, () => {
        if (!w.dead && w.lastHtml != null && (!host.isVisible || host.isVisible(w.box))) draw(w, w.lastHtml);
      });
    }
    const paint = () => {
      // Keep the last drawing in place during reset. Swap in fresh controls only when init's view is ready.
      if (w.fresh) {
        w.stage.replaceChildren(frag);
        w.fresh = false;
      } else {
        morphKids(w.stage, frag);
      }
      w.box.style.minHeight = '';
      w.box.classList.remove('wg-wait');
      if (w.canStep && (w.stepLock || w.playing)) lockStepHeight(w.box);
    };
    if (w.box.classList.contains('wg-wait') && host.keepStreamBottom) host.keepStreamBottom(w.box, paint);
    else paint();
  }

  function fail(w, e) {
    if (w.dead) return;
    w.wantsTick = false;
    w.playing = false;
    clearTimeout(w.timer);
    syncPlay(w);
    const box = w.box, canFix = !!(box.dataset.sourceMid && state.conv?.msgs[box.dataset.sourceMid]);
    const showErr = () => {
      box.style.minHeight = '';
      box.classList.add('wg-bad');
      box.classList.remove('wg-wait');
      box.dataset.err = String(e && e.message || e);
      const why = box.querySelector('.wg-why');
      why.hidden = false;
      // the engine not starting isn't the widget's fault: no point asking the model for a fix
      const engine = !!(e && e.engine);
      why.innerHTML = `<span></span>${engine ? `<button class="tb" data-wga="reset" title="Start the widget engine again and run this diagram">${ic('retry')}Try again</button>` : canFix ? `<button class="tb" data-wgfix="1" title="Open Adjust diagram prefilled with this error">${ic('retry')}Ask for a fix</button>` : ''}<pre class="mm-msg"></pre>`;
      why.querySelector('span').textContent = engine ? 'This interactive diagram couldn’t start.' : 'This interactive diagram stopped with an error.';
      why.querySelector('pre').textContent = box.dataset.err;
    };
    if (box.classList.contains('wg-wait') && host.keepStreamBottom) host.keepStreamBottom(box, showErr);
    else showErr();
  }

  /* ---------- the boxes ---------- */
  const BAR = `<div class="wg-bar"><span class="wg-play" hidden><button type="button" class="wg-pbtn" data-wga="play"></button><button type="button" class="ib" data-wga="prev" title="Step back" aria-label="Step back" disabled>${ic('stepb')}</button><button type="button" class="ib" data-wga="next" title="Step forward" aria-label="Step forward">${ic('stepf')}</button><button type="button" class="wg-speed" data-wga="speed" title="Speed"></button></span><button type="button" class="wg-reset" data-wga="reset" title="Reset diagram to initial state">Reset</button><button type="button" data-wga="ask" class="wg-ask" hidden>Ask about diagram</button><button type="button" class="ib" data-wga="adjust" title="Adjust diagram" aria-label="Adjust diagram" hidden>${ic('tune')}</button><span class="wg-gap"></span><span class="wg-zoom"><button type="button" class="ib" data-wga="zout" title="Zoom out">${ic('minus')}</button><button type="button" class="wg-zpct" data-wga="zedit" title="Zoom level: click to type one">100%</button><button type="button" class="ib" data-wga="zin" title="Zoom in">${ic('plus')}</button><button type="button" class="wg-zfit" data-wga="zfit" aria-pressed="false" title="Fit diagram to view">Fit</button></span><span class="wg-safe" title="Runs sealed: a separate JavaScript engine with no network, no access to this page, your conversations or your keys. It can only draw here.">${ic('shield')}</span><button type="button" class="ib" data-wga="code" title="Show the code behind this diagram" aria-expanded="false">${ic('code')}</button><button type="button" class="ib wg-floatbtn" data-wga="float" title="Pin to floating drawer">${ic('pin')}</button><button type="button" class="ib wg-sidebtn" data-wga="side" title="Beside the conversation: keep it open next to the panes">${ic('side')}</button><button type="button" class="ib" data-wga="full" title="Open this diagram large (Esc to put it back)">${ic('expand')}</button></div>`;

  const editDiagram = createDiagramEditor({ ...host, mountPreview, sweep, readState: box => live.get(+box.dataset.wg)?.state });

  function makeBox(src, final) {
    const box = document.createElement('div');
    box.className = 'wg-box wg-wait';
    srcOf.set(box, src);
    box.innerHTML = `<div class="wg-stage"></div><div class="wg-why" hidden></div>${BAR}<pre class="wg-src" hidden><code></code></pre>`;
    const stage = box.querySelector('.wg-stage');
    stage.dataset.msg = final ? 'Starting interactive diagram…' : 'Drawing interactive diagram…';
    // Keep touch scrolling/panning from stealing an active single-finger widget drag: mobile browsers ignore
    // touch-action:none on inner SVG shapes, and pointerdown.preventDefault() never stops touch scroll.
    // Leaving multi-touch alone lets two-finger pinch-zoom take over cleanly.
    stage.addEventListener('touchmove', (e) => {
      if (drag && drag.w.stage === stage && e.touches.length === 1) e.preventDefault();
    }, { passive: false });
    // a press on the widget's controls stays with it, so a canvas card doesn't start moving; stopped here, after the
    // panes have seen it (the pane you press in is still the one ⌘\ and Alt+1–9 act on)
    box.addEventListener('pointerdown', (e) => {
      if ((drag && drag.w.box === box && drag.pid === e.pointerId) || e.target.closest('.wg-bar, .wg-bchips, .wg-stage [data-drag], .wg-stage [data-click], .wg-stage input, .wg-stage select, .wg-stage button')) e.stopPropagation();
    });
    if (!final) box.dataset.done = '0';
    return box;
  }

  function mountFloating(container, src, key) {
    const box = makeBox(src, true);
    box.classList.add('wg-float');
    container.replaceChildren(box);
    sweep();
    const w = startBox(box, key);
    w.wantsEnv = true;
    return { box, ready: w.chain, reset: () => { clearSaved(key); close(w); box.classList.remove('wg-bad'); box.querySelector('.wg-why').hidden = true; const nw = startBox(box, key, true); nw.wantsEnv = true; } };
  }
  // Preview state belongs to one working session. Seed the first preview from the live controls.
  function mountPreview(container, src, session, initialState, candidate = false, wantsEnv = false) {
    const key = ['adjust', session, src].join('\u0001');
    if (!SAVED.has(key) && initialState != null) save(key, initialState);
    const box = makeBox(src, true);
    box.hidden = candidate;
    if (candidate) container.append(box); else container.replaceChildren(box);
    sweep();
    const widget = startBox(box, key);
    if (wantsEnv) widget.wantsEnv = true;
    return { box, ready: widget.chain };
  }

  function sweep() {
    if (big && !big.ph.isConnected) unfull();
    for (const w of live.values()) if (!w.box.isConnected) close(w);
    syncFitObs();
  }
  function close(w) {
    w.dead = true;
    clearTimeout(w.timer);
    live.delete(w.id);
    if (worker) worker.postMessage({ op: 'close', id: w.id });
    if (io) io.unobserve(w.box);
    if (!w.box.classList.contains('wg-bad')) {
      delete w.box.dataset.done;
      delete w.box.dataset.wg;
    }
  }

  // Hydrate visible widgets in root (sweeping disconnected runtimes first so collapsed/closed panes release
  // their workers and clear data-done to revive from SAVED when shown again).
  function hydrateWidgets(root, isVisible = (el) => el.isConnected) {
    sweep();
    if (root !== document && !isVisible(root)) return false;
    let any = false;
    if (state.mathReady) {
      for (const w of live.values()) {
        if (!w.dead && w.needsMath && w.lastHtml != null && (root === document || root.contains(w.box)) && isVisible(w.box)) {
          draw(w, w.lastHtml);
          any = true;
        }
      }
    }
    for (const box of root.querySelectorAll('.wg-box:not([data-done])')) {
      if (!isVisible(box)) continue;
      startBox(box, keyOfBox(box));
      any = true;
    }
    return any;
  }

  function startBox(box, key, fresh = false) {
    box.dataset.done = '1';
    const msg = box.closest('.msg.assistant[data-mid]');
    if (msg && state.conv?.msgs[msg.dataset.mid] && !state.conv.msgs[msg.dataset.mid].pending) {
      box.dataset.sourceMid = msg.dataset.mid;
      box.dataset.diagram = [...msg.querySelectorAll('.wg-box,.wg-away')].indexOf(box) + 1;
      const edited = state.conv.msgs[msg.dataset.mid].diagramEdits?.[box.dataset.diagram];
      if (edited) { srcOf.set(box, edited); key = keyOfBox(box); }
    }
    const src = srcOf.get(box) || '';
    const id = nextId++;
    const w = { id, key, fresh, box, src, stage: box.querySelector('.wg-stage'), ns: `w${id}-`, state: SAVED.get(key) ?? null, startState: SAVED_START.get(key) ?? null, hist: [], histBytes: 0, open: false, chain: Promise.resolve(), q: null, dead: false, needsMath: false, wantsTick: false, wantsEnv: usesEnv(src) || box.classList.contains('wg-float'), visible: true, busyTick: false, canStep: false, playing: false, ended: false, paused: box.classList.contains('wg-float') ? false : calm(), speedI: 0, timer: 0 };
    box.querySelector('[data-wga=adjust]').hidden = !box.dataset.sourceMid;
    box.querySelector('.wg-ask').hidden = !box.dataset.sourceMid;
    box.dataset.wg = id;
    live.set(id, w);
    observe(box);
    send(w, 'open');
    return w;
  }

  /* ---------- the reader's input → events ---------- */
  const wOf = (el) => { const b = el && el.closest && el.closest('.wg-box[data-wg]'); return b && live.get(+b.dataset.wg); };
  function svgPoint(el, cx, cy) {
    const svg = el.closest('svg');
    if (svg && svg.getScreenCTM) {
      const m = svg.getScreenCTM();
      if (m) { const p = new DOMPoint(cx, cy).matrixTransform(m.inverse()); return { x: +p.x.toFixed(2), y: +p.y.toFixed(2) }; }
    }
    const r = el.closest('.wg-stage').getBoundingClientRect();
    return { x: Math.round(cx - r.left), y: Math.round(cy - r.top) };
  }
  const MIN_TOUCH = 44;   // expand small SVG [data-drag] handles to a fingertip-sized touch target without padding large ones
  function findDragTarget(e) {
    const direct = e.target.closest && e.target.closest('.wg-stage [data-drag]');
    if (direct) return direct;
    if (e.pointerType !== 'touch') return null;
    const stage = e.target.closest && e.target.closest('.wg-stage');
    if (!stage || e.target.closest('.wg-stage [data-click], .wg-stage input, .wg-stage select, .wg-stage button, .wg-stage label')) return null;
    const cx = e.clientX, cy = e.clientY;
    let best = null, bestD = Infinity, bestC = Infinity;
    for (const el of stage.querySelectorAll('[data-drag]')) {
      const r = el.getBoundingClientRect();
      if (!r.width && !r.height) continue;
      const px = Math.max(0, (MIN_TOUCH - r.width) / 2), py = Math.max(0, (MIN_TOUCH - r.height) / 2);
      if (cx < r.left - px || cx > r.right + px || cy < r.top - py || cy > r.bottom + py) continue;
      const dx = Math.max(r.left - cx, 0, cx - r.right), dy = Math.max(r.top - cy, 0, cy - r.bottom);
      const d = Math.hypot(dx, dy);
      const c = Math.hypot(cx - (r.left + r.width / 2), cy - (r.top + r.height / 2));
      if (d < bestD - 1e-6 || (Math.abs(d - bestD) <= 1e-6 && c < bestC)) { best = el; bestD = d; bestC = c; }
    }
    return best;
  }
  let drag = null;
  function finishDrag(pt) {
    if (!drag) return;
    const d = drag;
    drag = null;
    d.w.box.classList.remove('wg-dragging');
    try { d.w.stage.releasePointerCapture(d.pid); } catch (_) {}
    send(d.w, 'event', JSON.stringify({ type: 'drag', id: d.id, phase: 'end', ...(pt || d.last) }));
  }
  document.addEventListener('pointerdown', (e) => {
    if (drag && e.pointerType === 'touch' && e.pointerId !== drag.pid) {
      finishDrag(drag.last);
      return;
    }
    if (e.button > 0 || (e.pointerType === 'touch' && !e.isPrimary)) return;
    const t = findDragTarget(e), w = wOf(t);
    if (!t || !w) return;
    e.preventDefault();
    try { w.stage.setPointerCapture(e.pointerId); } catch (_) {}
    const pt = svgPoint(t, e.clientX, e.clientY);
    drag = { w, id: t.getAttribute('data-drag'), el: t, pid: e.pointerId, last: pt };
    w.box.classList.add('wg-dragging');
    send(w, 'event', JSON.stringify({ type: 'drag', id: drag.id, phase: 'start', ...pt }));
  }, true);
  document.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.pid) return;
    const at = drag.el.isConnected ? drag.el : drag.w.stage.querySelector('svg') || drag.w.stage;
    const pt = svgPoint(at, e.clientX, e.clientY);
    drag.last = pt;
    send(drag.w, 'event', JSON.stringify({ type: 'drag', id: drag.id, phase: 'move', ...pt }), 'move:' + drag.id);
  }, true);
  document.addEventListener('pointerup', (e) => {
    if (!drag || e.pointerId !== drag.pid) return;
    const at = drag.el.isConnected ? drag.el : drag.w.stage.querySelector('svg') || drag.w.stage;
    finishDrag(svgPoint(at, e.clientX, e.clientY));
  }, true);
  document.addEventListener('pointercancel', (e) => {
    if (!drag || e.pointerId !== drag.pid) return;
    finishDrag(drag.last);
  }, true);

  document.addEventListener('click', (e) => {
    const back = e.target.closest && e.target.closest('.wg-away [data-wga=back]');
    if (back) { e.preventDefault(); e.stopPropagation(); if (host.closeSide) host.closeSide(); return; }
    const a = e.target.closest && e.target.closest('.wg-box [data-wga],.wg-box [data-wgfix]');
    if (a) { e.preventDefault(); e.stopPropagation(); action(a); return; }
    const t = e.target.closest && e.target.closest('.wg-stage [data-click]'), w = wOf(t);
    if (!t || !w) return;
    e.preventDefault();
    e.stopPropagation();
    send(w, 'event', JSON.stringify({ type: 'click', id: t.getAttribute('data-click') }));
  }, true);
  const onInput = (e) => {
    const t = e.target.closest && e.target.closest('.wg-stage [data-input]'), w = wOf(t);
    if (!t || !w || (e.type === 'input' && t.tagName === 'SELECT')) return;   // a select sends input and change: count its change once
    e.stopPropagation();
    const value = t.type === 'checkbox' ? t.checked : t.type === 'range' ? +t.value : t.value;
    send(w, 'event', JSON.stringify({ type: 'input', id: t.getAttribute('data-input'), value }), e.type === 'input' && t.type === 'range' ? 'in:' + t.getAttribute('data-input') : null);
  };
  document.addEventListener('input', onInput, true);
  document.addEventListener('change', (e) => { if (e.target.tagName === 'SELECT') onInput(e); }, true);
  document.addEventListener('keydown', (e) => {
    const t = e.target.closest && e.target.closest('.wg-stage [data-click],.wg-stage [data-drag]'), w = wOf(t);
    if (!t || !w || e.target.matches('input,select,button') || e.metaKey || e.ctrlKey || e.altKey) return;
    if (t.hasAttribute('data-click') && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault(); e.stopPropagation();
      send(w, 'event', JSON.stringify({ type: 'click', id: t.getAttribute('data-click') }));
      return;
    }
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!d || !t.hasAttribute('data-drag') || !t.getBBox) return;
    e.preventDefault(); e.stopPropagation();
    const svg = t.ownerSVGElement, vb = svg && svg.viewBox && svg.viewBox.baseVal, bb = t.getBBox();
    const k = (vb && vb.width ? vb.width : 400) * (e.shiftKey ? 0.1 : 0.02);
    const x = +(bb.x + bb.width / 2 + d[0] * k).toFixed(2), y = +(bb.y + bb.height / 2 + d[1] * k).toFixed(2), id = t.getAttribute('data-drag');
    send(w, 'event', JSON.stringify({ type: 'drag', id, phase: 'start', x, y }));
    send(w, 'event', JSON.stringify({ type: 'drag', id, phase: 'move', x, y }));
    send(w, 'event', JSON.stringify({ type: 'drag', id, phase: 'end', x, y }));
  }, true);

  function action(a) {
    const box = a.closest('.wg-box'), w = live.get(+box.dataset.wg);
    if (a.dataset.wgfix) {
      if (!state.conv?.msgs[box.dataset.sourceMid]) return;
      if (big?.box === box) unfull();
      const err = (box.dataset.err || '').trim();
      const prefill = err
        ? `Fix this error so the interactive diagram runs cleanly:\n${err}`
        : 'Fix this interactive diagram so it runs cleanly.';
      editDiagram(box, srcOf.get(box), { prefill });
      return;
    }
    if (a.dataset.wga === 'adjust') {
      if (!state.conv?.msgs[box.dataset.sourceMid]) return;
      if (big?.box === box) unfull();
      editDiagram(box, srcOf.get(box));
      return;
    }
    if (a.dataset.wga === 'ask') {
      if (!state.conv?.msgs[box.dataset.sourceMid]) return;
      app.openDiagramPop(box, a);
      if (big?.box === box) unfull();
      return;
    }
    if (a.dataset.wga === 'code') {
      const pre = box.querySelector('.wg-src'), on = pre.hidden;
      if (on) pre.firstChild.textContent = srcOf.get(box) || '';
      pre.hidden = !on;
      a.setAttribute('aria-expanded', on);
      a.classList.toggle('on', on);
      return;
    }
    if (a.dataset.wga === 'zedit') { app.editZoom(a, +box.dataset.z || 1, (z) => setZoom(box, z), 25, 400); return; }
    if (a.dataset.wga === 'zfit') { toggleFit(box); return; }
    if (/^z(in|out)$/.test(a.dataset.wga)) { zoomBox(box, a.dataset.wga); return; }
    if (w && a.dataset.wga === 'play') { play(w); return; }
    if (w && a.dataset.wga === 'prev') { w.playing = false; clearTimeout(w.timer); w.stepLock = true; lockStepHeight(w.box); syncPlay(w); send(w, 'stepb'); return; }
    if (w && a.dataset.wga === 'next') { w.playing = false; clearTimeout(w.timer); w.stepLock = true; lockStepHeight(w.box); syncPlay(w); send(w, 'stepf'); return; }
    if (w && a.dataset.wga === 'speed') { w.speedI = (w.speedI + 1) % SPEEDS.length; syncPlay(w); if (w.playing) schedule(w); return; }
    if (a.dataset.wga === 'float') { if (host.pinFloat) host.pinFloat(srcOf.get(box)); return; }
    if (a.dataset.wga === 'side') { box.closest('.dg-side') ? host.closeSide() : toSide(box); return; }
    if (a.dataset.wga === 'full') { box.classList.contains('wg-full') ? unfull() : full(box); return; }
    if (a.dataset.wga === 'reset') {
      const key = w ? w.key : keyOfBox(box);
      clearStepHeight(box);
      clearSaved(key);
      if (w) close(w);
      box.classList.remove('wg-bad');
      box.querySelector('.wg-why').hidden = true;
      startBox(box, key, true);
    }
  }

  /* ---------- zoom & fit: the drawing's width (its svg scales with it; drags still land right, since they're measured
     through the svg's own transform). Past 100% the stage scrolls; nothing is saved. Fit toggles a live fit to the
     widget's current container (pane, Beside, Open large, or canvas card), capped at 100% width. ---------- */
  const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3], ZMIN = 0.25, ZMAX = 4, HTML_FIT_MIN = 0.45;
  const fitHosts = new Set(), fitHostSizes = new WeakMap();
  let fitRaf = 0;
  function refitAll() {
    if (fitRaf) return;
    fitRaf = requestAnimationFrame(() => {
      fitRaf = 0;
      for (const b of document.querySelectorAll('.wg-box[data-zfit="1"]')) {
        if (b.isConnected && b.getClientRects().length) applyFit(b, false);
      }
      syncFitObs();
    });
  }
  // Track outer container box (offsetWidth/offsetHeight) rather than contentRect so internal scrollbars appearing
  // during a step/caption change cannot trigger a ResizeObserver refit loop.
  const fitRO = typeof ResizeObserver === 'function' ? new ResizeObserver((entries) => {
    let changed = false;
    for (const e of entries) {
      const w = Math.round(e.target.offsetWidth), h = Math.round(e.target.offsetHeight);
      const prev = fitHostSizes.get(e.target);
      fitHostSizes.set(e.target, [w, h]);
      if (prev && (prev[0] !== w || prev[1] !== h)) changed = true;
    }
    if (changed) refitAll();
  }) : null;
  addEventListener('resize', () => {
    for (const b of document.querySelectorAll('.wg-box.wg-step')) clearStepHeight(b);
    if (document.querySelector('.wg-box[data-zfit="1"]')) refitAll();
  });
  function fitContainer(box) {
    if (box.classList.contains('wg-full')) return box.closest('.wg-over');
    return box.closest('.dg-sbody, .pb, .cfull');
  }
  function syncFitObs() {
    if (!fitRO) return;
    const want = new Set();
    for (const b of document.querySelectorAll('.wg-box[data-zfit="1"]')) {
      const h = fitContainer(b);
      if (h) want.add(h);
    }
    for (const h of [...fitHosts]) if (!want.has(h)) { fitRO.unobserve(h); fitHosts.delete(h); fitHostSizes.delete(h); }
    for (const h of want) if (!fitHosts.has(h)) {
      fitHostSizes.set(h, [Math.round(h.offsetWidth), Math.round(h.offsetHeight)]);
      fitRO.observe(h);
      fitHosts.add(h);
    }
  }
  // High-water-mark stage height while stepping/playing so alternating 1- vs 2-line captions don't bounce Play/Step buttons.
  function lockStepHeight(box) {
    const stage = box && box.querySelector('.wg-stage');
    if (!stage || !box.isConnected) return;
    const w = live.get(+box.dataset.wg);
    const sw = Math.round(stage.getBoundingClientRect().width);
    if (sw <= 0) return;
    if (w && w.lockW && Math.abs(sw - w.lockW) > 2) {
      stage.style.minHeight = '';
      w.lockH = 0;
    }
    const h = stage.offsetHeight;
    if (h <= 0) return;
    const nextH = w ? Math.max(w.lockH || 0, h) : h;
    if (w) { w.lockW = sw; w.lockH = nextH; }
    stage.style.minHeight = nextH + 'px';
  }
  function clearStepHeight(box) {
    const stage = box && box.querySelector('.wg-stage');
    if (stage) stage.style.minHeight = '';
    const w = box && live.get(+box.dataset.wg);
    if (w) { w.stepLock = false; w.lockH = 0; w.lockW = 0; }
  }
  function setFitBtn(box, on) {
    const b = box.querySelector('[data-wga="zfit"]');
    if (!b) return;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    b.title = on ? 'Fitted to view — click to reset to 100%' : 'Fit diagram to view';
  }
  const hasSvg = (box) => !!box.querySelector('.wg-stage svg');
  function stickyBarHeight(box, host) {
    if (box.classList.contains('wg-full') || box.classList.contains('wg-beside')) return 0;
    const msg = box.closest('.msg');
    const bar = msg && msg.querySelector(':scope > .sec-bar');
    if (!bar) return 0;
    const r = bar.getBoundingClientRect();
    if (r.height <= 0) return 0;
    // WebKit sticks position:sticky;top:0 at the scroll container's padding-top edge; include it so Fit always clears the bar.
    const padTop = host ? (parseFloat(getComputedStyle(host).paddingTop) || 0) : 0;
    return r.height + padTop;
  }
  function readZoomState(box) {
    return { fit: box.dataset.zfit === '1', z: box.dataset.z ? +box.dataset.z : 1 };
  }
  function restoreZoomState(box, snap) {
    if (!snap) return;
    if (snap.fit) applyFit(box, false);
    else setZoom(box, snap.z);
  }
  // Union of vertical intervals occupied by SVGs in stage (avoids double-counting side-by-side grid SVGs).
  function svgVerticalSpan(svgs) {
    const ivs = [];
    for (const s of svgs) {
      const r = s.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) ivs.push([r.top, r.bottom]);
    }
    if (!ivs.length) return 0;
    ivs.sort((a, b) => a[0] - b[0]);
    let total = 0, [lo, hi] = ivs[0];
    for (let i = 1; i < ivs.length; i++) {
      if (ivs[i][0] <= hi) hi = Math.max(hi, ivs[i][1]);
      else { total += hi - lo; [lo, hi] = ivs[i]; }
    }
    return total + (hi - lo);
  }
  function applyFit(box, scrollIntoView = false) {
    const host = fitContainer(box), stage = box.querySelector('.wg-stage');
    if (!host || !stage || !box.isConnected) return;
    const isFull = box.classList.contains('wg-full');
    const isBeside = box.classList.contains('wg-beside');
    const cs = (isFull || isBeside) ? getComputedStyle(host) : null;
    const padY = cs ? (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0) : 0;
    const barH = stickyBarHeight(box, host);
    // Reserve modest extra headroom on stepped widgets so a 1–2 line step caption change stays scrollbar-free.
    const margin = ((isFull || isBeside) ? 4 : 20) + (box.classList.contains('wg-step') ? 28 : 0);
    const hostH = host.getBoundingClientRect().height - padY - barH - margin;
    if (hostH < 100) return;

    clearStepHeight(box);
    // Unclamp .wg-full's max-height:100% while measuring so overflowing widgets report true height and chromeH.
    if (isFull) box.style.maxHeight = 'none';
    try {
      const stageW = stage.getBoundingClientRect().width;
      if (stageW < 60) return;

      box.dataset.zfit = '1';
      delete box.dataset.zhtml;
      box.style.removeProperty('--wfs');
      const svgs = [...stage.querySelectorAll('svg')];
      if (svgs.length) {
        // Allow tall portrait SVGs on wide panes to shrink below 25% down to ~120px wide (floor 10%).
        const fitMin = Math.min(ZMIN, Math.max(0.1, Math.round((120 / stageW) * 100) / 100));
        // Measure at 100% width first (no horizontal overflow), then shrink only if taller than hostH.
        box.style.setProperty('--wz', 1);
        let z = 1;
        const boxH1 = box.getBoundingClientRect().height;
        if (boxH1 > hostH) {
          const span1 = svgVerticalSpan(svgs);
          if (span1 > 10) {
            const chromeH = Math.max(0, boxH1 - span1);
            const availSvg = Math.max(40, hostH - chromeH);
            z = Math.max(fitMin, Math.min(1, Math.floor((availSvg / span1) * 100) / 100));
            box.style.setProperty('--wz', z);
            // One refinement pass in case wrapping changed chrome height slightly.
            const boxH2 = box.getBoundingClientRect().height;
            if (boxH2 > hostH && z > fitMin) {
              const span2 = svgVerticalSpan(svgs);
              if (span2 > 10) {
                z = Math.max(fitMin, Math.min(z, Math.floor((z * Math.max(40, hostH - Math.max(0, boxH2 - span2)) / span2) * 100) / 100));
              }
            }
          }
        }
        setZoom(box, z, { fit: true, min: fitMin });
      } else {
        // Pure-HTML widget fallback: scale stage with CSS zoom only when there is no SVG (keeps SVG drag math exact).
        delete box.dataset.z;
        box.style.setProperty('--wz', 1);
        const boxH1 = box.getBoundingClientRect().height;
        const stageH1 = stage.getBoundingClientRect().height;
        let s = 1;
        if (boxH1 > hostH && stageH1 > 20) {
          const chromeH = Math.max(0, boxH1 - stageH1);
          s = Math.max(HTML_FIT_MIN, Math.min(1, Math.floor((Math.max(60, hostH - chromeH) / stageH1) * 100) / 100));
        }
        if (s < 1) {
          box.dataset.zhtml = '1';
          box.style.setProperty('--wfs', s);
        }
        box.querySelector('.wg-zpct').textContent = Math.round(s * 100) + '%';
        box.querySelector('[data-wga=zout]').disabled = s <= ZMIN;
        box.querySelector('[data-wga=zin]').disabled = false;
        setFitBtn(box, true);
      }
    } finally {
      if (isFull) box.style.maxHeight = '';
    }
    syncFitObs();
    if (scrollIntoView && !isFull && !isBeside) {
      const br = box.getBoundingClientRect(), hr = host.getBoundingClientRect();
      const topEdge = hr.top + barH + 10, botEdge = hr.bottom - 10;
      let dy = 0;
      if (br.top < topEdge) dy = br.top - topEdge;
      else if (br.bottom > botEdge) dy = Math.min(br.bottom - botEdge, br.top - topEdge);
      if (dy) app.jumpScrollBy(host, { top: dy, behavior: 'smooth' });
    }
  }
  function toggleFit(box) {
    if (box.dataset.zfit === '1') {
      setZoom(box, 1);
      return;
    }
    applyFit(box, true);
  }
  // − and + go to the next step from wherever it is (a typed 130% goes to 125% or 150%)
  function zoomBox(box, how) {
    const z = +box.dataset.z || 1;
    const n = how === 'zin' ? (ZOOMS.find((x) => x > z + 1e-6) ?? ZMAX) : ([...ZOOMS].reverse().find((x) => x < z - 1e-6) ?? ZMIN);
    setZoom(box, n);
  }
  function setZoom(box, n, opts = {}) {
    const minZ = typeof opts.min === 'number' ? opts.min : ZMIN;
    n = Math.round(Math.max(minZ, Math.min(ZMAX, n)) * 100) / 100;
    const fit = !!opts.fit;
    if (!fit) {
      clearStepHeight(box);
      delete box.dataset.zfit;
      delete box.dataset.zhtml;
      box.style.removeProperty('--wfs');
      setFitBtn(box, false);
      syncFitObs();
    } else {
      box.dataset.zfit = '1';
      setFitBtn(box, true);
    }
    if (n === 1) delete box.dataset.z; else box.dataset.z = n;
    box.style.setProperty('--wz', n);
    box.querySelector('.wg-zpct').textContent = Math.round(n * 100) + '%';
    box.querySelector('[data-wga=zout]').disabled = n <= ZMIN;
    box.querySelector('[data-wga=zin]').disabled = n >= ZMAX;
  }

  /* ---------- beside the conversation: the same box moved into the side panel (render.js openSide), and back ---------- */
  function toSide(box) {
    if (!host.openSide) return;
    unfull();
    const prevZoom = readZoomState(box);
    // what's left in the reply: a line saying where it went (its words are CSS, so anchors don't change)
    const ph = document.createElement('div');
    ph.className = 'wg-away';
    if (box.__streamKey != null) ph.__streamKey = box.__streamKey;
    ph.innerHTML = `<button type="button" class="tb" data-wga="back" title="Put it back here">${ic('side')}</button>`;
    box.before(ph);
    const b = box.querySelector('[data-wga="side"]');
    host.openSide({
      el: box, kind: 'live', title: 'Interactive diagram',
      onClose: () => {
        box.classList.remove('wg-beside');
        b.title = 'Beside the conversation: keep it open next to the panes';
        if (big && big.box === box) unfull();
        if (ph.isConnected) { clearStepHeight(box); ph.replaceWith(box); restoreZoomState(box, prevZoom); return; }
        // the reply was drawn again meanwhile: its new copy of this widget takes on where the docked one got to
        const me = live.get(+box.dataset.wg), st = me && SAVED.get(me.key);
        box.remove();
        sweep();
        for (const o of live.values()) if (me && o.key === me.key && st != null) { o.state = st; o.startState = me.startState; o.hist = [...me.hist]; o.histBytes = me.histBytes; o.open = false; send(o, 'open'); }
      },
    });
    box.classList.add('wg-beside');
    b.title = 'Put it back in the reply';
    clearStepHeight(box);
    if (prevZoom.fit || hasSvg(box)) applyFit(box, false);
  }

  /* ---------- opened large: the same box (the same running widget) moved into an overlay, and back ---------- */
  let big = null;
  function full(box) {
    unfull();
    const prevZoom = readZoomState(box);
    const ph = document.createElement('div'), ov = document.createElement('div');
    ph.className = 'wg-away';
    ph.hidden = true;
    if (box.__streamKey != null) ph.__streamKey = box.__streamKey;
    ov.className = 'wg-over';
    box.before(ph);
    document.body.appendChild(ov);
    ov.appendChild(box);
    box.classList.add('wg-full');
    const b = box.querySelector('[data-wga="full"]');
    b.innerHTML = ic('collapse');
    b.title = 'Put this diagram back in the reply (Esc)';
    big = { box, ph, ov, prevZoom };
    ov.__close = unfull;
    ov.addEventListener('pointerdown', (e) => { if (e.target === ov) unfull(); });
    clearStepHeight(box);
    if (prevZoom.fit || hasSvg(box)) applyFit(box, false);
  }
  function unfull() {
    if (!big) return;
    const { box, ph, ov, prevZoom } = big;
    big = null;
    box.classList.remove('wg-full');
    const b = box.querySelector('[data-wga="full"]');
    b.innerHTML = ic('expand');
    b.title = 'Open this diagram large (Esc to put it back)';
    if (ph.isConnected) { clearStepHeight(box); ph.replaceWith(box); ov.remove(); restoreZoomState(box, prevZoom); return; }
    box.remove();
    ov.remove();
    syncFitObs();
  }
  document.addEventListener('keydown', (e) => { if (big && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); unfull(); } }, true);

  /* ---------- animation: tick() at most 30 times a second, only for widgets on screen ---------- */
  let io = null;
  function observe(box) {
    if (!('IntersectionObserver' in window)) return;
    if (!io) io = new IntersectionObserver((es) => { for (const en of es) { const w = live.get(+en.target.dataset.wg); if (w) w.visible = en.isIntersecting; } if (es.some((x) => x.isIntersecting)) loop(); });
    io.observe(box);
  }
  // one Play/Pause for both: a widget with step() animates only while it's playing
  const tickOff = (w) => (w.canStep ? !w.playing : w.paused);
  let raf = 0, last = 0;
  function loop() { if (!raf) { last = performance.now(); raf = requestAnimationFrame(frame); } }
  function frame(now) {
    raf = 0;
    let any = false;
    if (now - last >= 32) {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      for (const w of live.values()) {
        if (!w.wantsTick || w.dead || tickOff(w)) continue;
        if (!w.box.isConnected) { close(w); continue; }
        if (!w.visible || document.hidden || w.busyTick) { any = any || w.wantsTick; continue; }
        any = true;
        w.busyTick = true;
        w.chain = w.chain.then(() => (w.dead ? null : step(w, 'tick', dt))).catch((e) => fail(w, e)).finally(() => { w.busyTick = false; });
      }
    } else any = [...live.values()].some((w) => w.wantsTick && !w.dead && !tickOff(w));
    if (any) raf = requestAnimationFrame(frame);
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) loop(); });

  async function idle() {
    for (;;) {
      const snap = [...live.values()].map((w) => [w, w.chain]);
      const inflight = [...pending.values()].map((x) => x.p);
      await Promise.all([...snap.map(([, c]) => c), ...inflight]);
      const same = snap.length === live.size && snap.every(([w, c]) => live.get(w.id) === w && w.chain === c);
      if (same && pending.size === 0) return;
    }
  }

  return { makeBox, hydrateWidgets, mountFloating, mountPreview, sweep, setEnv, idle, widgetSrc: (box) => srcOf.get(box) };
}
