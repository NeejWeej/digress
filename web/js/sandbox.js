// The sandbox: web/widget-frame.html, opened once in an <iframe sandbox="allow-scripts"> (never allow-same-origin), so
// an opaque origin with no cookies, storage or API of Digress's, and a policy that allows no connections at all. Code
// that handles what a model wrote runs in workers started there, which inherit that policy: the interactive diagrams'
// QuickJS engine (widget.js) and MathJax, for formulas KaTeX can't draw (render.js). Even code that broke out of
// either would find no network and nothing of Digress's.
//
// sandboxWorker({files, runtime, mode}) starts one: `files` are the library's sources, fetched and hash-checked here by
// the caller; `mode` is 'cjs' (CommonJS files joined behind a small require()) or 'scripts' (each file a blob: URL the
// runtime can importScripts, from __urls[name]). It resolves with {postMessage, onmessage, onerror, terminate} at once;
// the runtime says when it's ready over its port. The page and the worker talk directly over a MessagePort.

let frameP = null, frameEl = null, nextId = 1;
const workers = new Map();   // id → its handle, for errors the frame reports about it

function failAll(msg) {
  for (const w of workers.values()) if (w.onerror) w.onerror(msg);
}

function getFrame() {
  if (frameP) return frameP;
  frameP = new Promise((ok, no) => {
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    frame.className = 'wg-frame';
    frame.src = new URL('widget-frame.html', document.baseURI).href;
    // each step has its own deadline and says which one stuck, so a failure in someone's browser can be told apart
    let t = 0, ready = false;
    const fail = (msg) => { clearTimeout(t); removeEventListener('message', onMsg); frame.remove(); frameEl = null; frameP = null; no(Object.assign(new Error(msg), { engine: true })); };
    const wait = (ms, msg) => { clearTimeout(t); t = setTimeout(() => fail(msg), ms); };
    wait(15000, 'its frame (widget-frame.html) didn’t load.');
    frame.addEventListener('load', () => { if (!ready) wait(6000, 'its frame loaded, but its script never answered (blocked by an extension, or the frame got an error page).'); }, { once: true });
    const onMsg = (e) => {
      if (e.source !== frame.contentWindow || !e.data) return;
      if (e.data.wgFrameReady && !ready) { ready = true; clearTimeout(t); frameEl = frame; ok(frame); return; }
      if (e.data.wgFrameError) {
        const msg = 'its frame reported that ' + e.data.wgFrameError + '.';
        if (!ready) return fail(msg);
        const w = e.data.id && workers.get(e.data.id);
        if (w) { if (w.onerror) w.onerror(msg); } else failAll(msg);
      }
    };
    addEventListener('message', onMsg);
    document.body.appendChild(frame);
  });
  return frameP;
}

export async function sandboxWorker({ files, runtime, mode = 'cjs', name = 'digress-sandbox' }) {
  const frame = await getFrame();
  const id = nextId++, ch = new MessageChannel(), port = ch.port1;
  const w = {
    id,
    onerror: null,
    postMessage: (m) => port.postMessage(m),
    set onmessage(f) { port.onmessage = f; },
    terminate() {
      workers.delete(id);
      port.close();
      if (frameEl === frame && frame.contentWindow) frame.contentWindow.postMessage({ stop: id }, '*');
    },
  };
  workers.set(id, w);
  frame.contentWindow.postMessage({ start: id, files, runtime, mode, name }, '*', [ch.port2]);   // what it gets is libraries' public code
  return w;
}

// A library's text, by its CDN address (a key of LIBS): this server's copy, else the CDN's, both checked against its hash.
export async function libText(cdn) {
  const l = (window.LIBS || {})[cdn];
  const get = async (u) => { const r = await fetch(u, l ? { integrity: l[1] } : {}); if (!r.ok) throw new Error('Could not load ' + u); return r.text(); };
  if (!l) return get(cdn);
  try { return await get(new URL(l[0], document.baseURI).href); } catch (_) { return get(cdn); }
}
