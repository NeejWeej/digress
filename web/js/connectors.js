import { HOSTED_LIMIT, boundedBytes, shareId } from './hosted-share.js';
import { PUBLIC_DEMO_URL } from './share.js';
import { convPreviewStats, extractConvLinks, extractConvMarks, extractConvPins } from './text.js';

export function shareConnector(config = {}) {
  const metaHdr = (meta) => (meta && typeof meta === 'object' ? { 'X-Share-Meta': encodeURIComponent(JSON.stringify(meta)) } : {});
  return {
    viewerUrl: config.viewerUrl || PUBLIC_DEMO_URL,
    publish: config.publish && globalThis.crypto?.subtle ? async (body, title, key, meta) =>
      (await okOrThrow(await fetch('api/share', { method: 'POST', body,
        headers: { 'X-Share-Title': encodeURIComponent(Array.from(title || '').slice(0, 300).join('')), ...(key ? { 'X-Share-Key': key } : {}), ...metaHdr(meta) } }))).json() : null,
    update: config.publish && globalThis.crypto?.subtle ? async (id, body, title, meta) => {
      if (!shareId.test(id)) throw new Error('Invalid snapshot ID.');
      return (await okOrThrow(await fetch('api/share/' + encodeURIComponent(id), { method: 'PUT', body,
        headers: { 'X-Share-Title': encodeURIComponent(Array.from(title || '').slice(0, 300).join('')), ...metaHdr(meta) } }))).json();
    } : null,
    list: config.publish ? async () => (await okOrThrow(await fetch('api/share', { cache: 'no-store' }))).json() : null,
    retire: config.publish ? async id => okOrThrow(await fetch('api/share/' + encodeURIComponent(id), { method: 'DELETE' })) : null,
    async read(id) {
      if (!shareId.test(id)) throw new Error('Invalid snapshot ID.');
      const response = await fetch('shares/' + id, { cache: 'no-store', redirect: 'error', credentials: 'omit' });
      if (!response.ok) throw new Error(response.status === 404 ? 'Snapshot unavailable or expired.' : 'Could not download snapshot.');
      const expires = Number(response.headers.get('X-Share-Expires'));
      if (!Number.isSafeInteger(expires) || expires <= Date.now()) throw new Error('Snapshot unavailable or expired.');
      const updated = Number(response.headers.get('X-Share-Updated')) || 0;
      return { bytes: await boundedBytes(response.body, HOSTED_LIMIT), expires, updated };
    },
  };
}

// Storage, layout, file, and LLM connectors for Digress (self-hosted server, offline flashcards, and in-memory fallback).
// Kept pure of UI/DOM state so app.js only wires them into `io = { llm, store, layout, index, files, cards, ready }`.

const randId = () => Math.random().toString(36).slice(2, 10);

export function memoryStore(label) {
  const m = new Map();
  return {
    kind: 'memory',
    label: label || '',
    list: async () => [...m.entries()].map(([id, data]) => ({ id, data: structuredClone(data) })),
    get: async (id) => (m.has(id) ? structuredClone(m.get(id)) : null),
    put: async (id, d) => { m.set(id, structuredClone(d)); },
    save: async (id, d) => {
      const rev = ((m.get(id) || {}).rev || 0) + 1;
      m.set(id, { ...structuredClone(d), rev });
      return { rev };
    },
    update: async (id, p) => { if (m.has(id)) Object.assign(m.get(id), structuredClone(p)); },
    remove: async (id) => { m.delete(id); },
  };
}

export function noLlm(why) {
  return {
    kind: 'none',
    supportsEffort: false,
    supportsWeb: false,
    why,
    models: () => [['auto', 'Auto']],
    ready: async () => false,
    complete: async () => { throw { message: why }; },
    stop: async () => {},
    runStatuses: async () => ({ statuses: {}, active: [] }),
  };
}

export const DEFAULT_MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

export function uploadLimitBytes(files) {
  const n = files && files.maxUploadBytes;
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_MAX_UPLOAD_BYTES;
}

export function uploadLimitLabel(bytes = DEFAULT_MAX_UPLOAD_BYTES) {
  if (bytes < 1024 * 1024) return Math.max(1, Math.round(bytes / 1024)) + ' KB';
  const mb = bytes / (1024 * 1024);
  return (Number.isInteger(mb) ? String(mb) : mb.toFixed(1).replace(/\.0$/, '')) + ' MB';
}

export const noFiles = {
  kind: 'none',
  canUpload: false,
  maxUploadBytes: DEFAULT_MAX_UPLOAD_BYTES,
  upload: async () => { throw { code: 'unavailable' }; },
  fetch: async () => { throw new Error("This document's file isn't available here."); },
  remove: async () => {},
};

export async function findServer() {
  if (!/^https?:$/.test(location.protocol)) return null; // opened as a file: no server to ask
  try {
    const r = await fetch('api/health', { cache: 'no-store' });
    if (!r.ok) return null;
    const j = await r.json();
    return j && j.app === 'digress' ? j : null;
  } catch (e) {
    return null;
  }
}

export async function okOrThrow(r) {
  if (r.ok) return r;
  let msg = '';
  try { msg = (await r.json()).error || ''; } catch (e) {}
  const err = new Error(msg || ('Server error ' + r.status));
  err.status = r.status;
  throw err;
}

/* Flashcards keep working offline: a copy of every card is kept in this browser (localStorage), and
   changes made while the server can't be reached wait in an outbox, sent in order once it's back
   (the latest change per card wins). Paired with web/sw.js, which keeps the page and its libraries. */
export function offlineCards(base) {
  const MK = 'digress:cards', QK = 'digress:cards-outbox';
  const rd = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) || d; } catch (e) { return d; } };
  const wr = (k, v) => {
    try { localStorage.setItem(k, JSON.stringify(v)); return true; }
    catch (e) { console.warn('local copy of cards not saved', e); return false; }
  };
  let memMap = rd(MK, {}), memQ = rd(QK, []);
  const localOnly = new Map(); // ops that failed localStorage write (quota/unavailable)
  const readQ = () => {
    const stored = rd(QK, null);
    if (Array.isArray(stored)) {
      if (!localOnly.size) { memQ = stored; return memQ; }
      const out = stored.slice();
      for (const [id, op] of localOnly) {
        const idx = out.findIndex((o) => o.id === id);
        if (idx < 0) out.push(op);
        else if ((op.at || 0) > (out[idx].at || 0)) out[idx] = op;
      }
      memQ = out;
      return memQ;
    }
    return memQ;
  };
  const withLock = (fn) => {
    if (typeof navigator !== 'undefined' && navigator.locks && navigator.locks.request) {
      return navigator.locks.request('digress:cards-outbox', fn);
    }
    return fn();
  };
  let flushing = null, retry = 0;
  const st = {
    kind: 'cards',
    stuck: false,
    onchange: null,
    pending: () => readQ().length,
    flush() {
      if (!flushing) {
        flushing = withLock(async () => {
          for (let q = readQ(); q.length; q = readQ()) {
            const op = q[0];
            try {
              if (op.del) await base.remove(op.id);
              else await base.put(op.id, op.card);
            } catch (e) { return false; }
            const lo = localOnly.get(op.id);
            if (lo && ((op.opId && lo.opId === op.opId) || (!op.opId && lo.at === op.at))) localOnly.delete(op.id);
            const now = rd(QK, null);
            if (Array.isArray(now)) {
              const idx = now.findIndex((o) => o.id === op.id && (op.opId ? o.opId === op.opId : o.at === op.at));
              if (idx >= 0) now.splice(idx, 1);
              wr(QK, now);
            } else {
              const idx = memQ.findIndex((o) => o.id === op.id && (op.opId ? o.opId === op.opId : o.at === op.at));
              if (idx >= 0) memQ.splice(idx, 1);
            }
            memQ = readQ();
          }
          return true;
        }).then((ok) => {
          const was = st.stuck;
          st.stuck = !ok;
          clearTimeout(retry);
          if (!ok) { retry = setTimeout(() => st.flush(), 30000); if (retry && retry.unref) retry.unref(); }
          if (was !== st.stuck || ok) st.onchange && st.onchange();
          return ok;
        });
        flushing.finally(() => { flushing = null; if (!st.stuck && readQ().length) st.flush(); });
      }
      return flushing;
    },
    async list() {
      const m0 = rd(MK, null);
      if (m0 && typeof m0 === 'object') memMap = m0;
      const local = () => Object.entries(memMap).map(([id, data]) => ({ id, data }));
      const remote = (async () => {
        if (!await st.flush()) throw new Error('offline');
        const l = await base.list(), m = {};
        for (const { id, data } of l) m[id] = data;
        memMap = m;
        wr(MK, m);
        return l;
      })();
      remote.catch(() => {});
      const slow = Object.keys(memMap).length ? new Promise((ok) => setTimeout(() => ok(null), 2500)) : null;
      try { return (await (slow ? Promise.race([remote, slow]) : remote)) || local(); } catch (e) { return local(); }
    },
    async get(id) { const m0 = rd(MK, null); if (m0 && typeof m0 === 'object') return m0[id] || null; return memMap[id] || null; },
    async put(id, d) { memMap = { ...rd(MK, memMap), [id]: d }; wr(MK, memMap); await send({ id, card: d }); },
    async update(id, p) { const cur = await st.get(id); if (!cur) return; const next = { ...cur, ...p }; await st.put(id, next); },
    async remove(id) { memMap = { ...rd(MK, memMap) }; delete memMap[id]; wr(MK, memMap); await send({ id, del: true }); },
  };
  async function send(op) {
    op.at = Date.now() + Math.random();
    op.opId = randId() + randId();
    const next = readQ().filter((o) => o.id !== op.id);
    next.push(op);
    memQ = next;
    const savedLocal = wr(QK, next);
    if (!savedLocal) {
      localOnly.set(op.id, op);
      const ok = await st.flush();
      if (!ok) throw new Error('Could not save card: local storage is unavailable and the server could not be reached.');
      return;
    }
    localOnly.delete(op.id);
    if (st.onchange) st.onchange();
    st.flush();
  }
  if (typeof addEventListener === 'function') addEventListener('online', () => st.flush());
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && readQ().length) st.flush();
    });
  }
  return st;
}

export function serverStorage() {
  return {
    usage: async () => (await okOrThrow(await fetch('api/storage', { cache: 'no-store' }))).json(),
  };
}

export function serverLinks(cache, opts = {}) {
  const isOff = () => (typeof opts.offline === 'function' ? !!opts.offline() : !!opts.offline);
  const mem = new Map();
  const linkKey = (l) => [l.fromCid, l.fromTid || '', l.fromMid || '', l.fromWiki || '', l.toTid || '', l.toMid || '', l.toPage || 0, l.toWiki || '', l.via || ''].join('|');
  const scanCache = async (targetId) => {
    if (!cache || !cache.listConvs) return [];
    const rows = await cache.listConvs();
    const out = [];
    for (const { id, data: c } of rows) {
      if (!c || c.trashed || id === targetId) continue;
      for (const l of extractConvLinks(c.id ? c : { ...c, id }, { externalOnly: true })) {
        if (l.toCid !== targetId) continue;
        out.push({
          fromCid: id,
          fromConvTitle: c.title || 'Conversation',
          fromConvFolder: c.folder || '',
          fromConvUpdated: Number(c.updated || 0),
          fromConvArchived: !!c.archived,
          fromTid: l.fromTid, fromMid: l.fromMid, fromWiki: l.fromWiki, fromTitle: l.fromTitle,
          toCid: targetId, toTid: l.toTid, toMid: l.toMid, toPage: l.toPage, toWiki: l.toWiki, toKind: l.toKind,
          via: l.via, quote: l.quote, ts: l.ts,
        });
      }
    }
    out.sort((a, b) => (b.ts - a.ts) || (b.fromConvUpdated - a.fromConvUpdated));
    return out;
  };
  return {
    peek: (cid) => (cid ? mem.get(cid) || null : null),
    invalidate: (cid) => { if (cid) mem.delete(cid); else mem.clear(); },
    async incoming(cid, o = {}) {
      if (!cid) return { incoming: [], source: 'empty' };
      const timeout = o.timeout || 2500;
      if (!isOff() && !opts.localOnly) {
        try {
          const r = await fetch('api/links/' + encodeURIComponent(cid), { cache: 'no-store', signal: AbortSignal.timeout(timeout) });
          if (r.ok) {
            const j = await r.json();
            const incoming = Array.isArray(j && j.incoming) ? j.incoming : [];
            const res = { incoming, source: 'server', offline: false, at: Date.now() };
            mem.set(cid, res);
            if (cache && cache.putMeta) cache.putMeta('links:' + cid, { incoming, at: res.at }).catch(() => {});
            return res;
          }
        } catch (_) { /* fall back to local cache */ }
      }
      const [meta, scanned] = await Promise.all([
        cache && cache.getMeta ? cache.getMeta('links:' + cid) : Promise.resolve(null),
        scanCache(cid),
      ]);
      const seen = new Set();
      const merged = [];
      const scannedFrom = new Set(scanned.map((x) => x.fromCid));
      for (const item of scanned) {
        const k = linkKey(item);
        if (seen.has(k)) continue;
        seen.add(k);
        merged.push(item);
      }
      for (const item of (meta && Array.isArray(meta.incoming) ? meta.incoming : [])) {
        if (!item || scannedFrom.has(item.fromCid)) continue;
        const k = linkKey(item);
        if (seen.has(k)) continue;
        seen.add(k);
        merged.push(item);
      }
      merged.sort((a, b) => (b.ts - a.ts) || ((b.fromConvUpdated || 0) - (a.fromConvUpdated || 0)));
      const res = { incoming: merged, source: 'cache', offline: true, at: Date.now() };
      mem.set(cid, res);
      return res;
    },
  };
}

const GZIP_MIN_BYTES = 4096;

async function encodeJsonBody(data, headers, useGzip) {
  const str = JSON.stringify(data);
  if (useGzip && str.length >= GZIP_MIN_BYTES && typeof CompressionStream === 'function') {
    try {
      const gz = await new Response(new Blob([str]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
      if (gz.byteLength > 0 && gz.byteLength < str.length) {
        return { headers: { ...headers, 'content-encoding': 'gzip' }, body: gz };
      }
    } catch (_) { /* fall back to uncompressed JSON */ }
  }
  return { headers, body: str };
}

export function serverStore(coll, label, o = {}) {
  const base = 'api/store/' + coll;
  const u = (id) => base + '/' + encodeURIComponent(id);
  const json = { 'content-type': 'application/json' };
  const useGzip = !!o.gzip;
  const doFetch = o.timeout
    ? (url, opt = {}) => window.fetch(url, { ...opt, signal: AbortSignal.timeout(o.timeout) })
    : window.fetch.bind(window);
  return {
    kind: 'server',
    label: label || '',
    list: async () => (await okOrThrow(await doFetch(base))).json(),
    listMeta: async () => (await okOrThrow(await doFetch(base + '?meta=1'))).json(),
    get: async (id) => {
      const r = await doFetch(u(id));
      if (r.status === 404) return null;
      return (await okOrThrow(r)).json();
    },
    put: async (id, d) => {
      const enc = await encodeJsonBody(d, json, useGzip);
      await okOrThrow(await doFetch(u(id), { method: 'PUT', headers: enc.headers, body: enc.body }));
    },
    save: async (id, d, baseRev) => {
      const enc = await encodeJsonBody(d, { ...json, ...(baseRev != null ? { 'x-base-rev': String(baseRev) } : {}) }, useGzip);
      const r = await doFetch(u(id), {
        method: 'PUT',
        headers: enc.headers,
        body: enc.body,
      });
      if (r.status === 409) { const j = await r.json(); if (j.current) return { current: j.current }; }
      if (r.status === 410) return { deleted: true };
      return { rev: (await (await okOrThrow(r)).json()).rev || 1 };
    },
    rev: async (id) => {
      const r = await doFetch(u(id) + '?rev=1', { cache: 'no-store' });
      if (r.status === 404) return null;
      return (await (await okOrThrow(r)).json()).rev || 0;
    },
    update: async (id, p) => {
      const enc = await encodeJsonBody(p, json, useGzip);
      await okOrThrow(await doFetch(u(id), { method: 'PATCH', headers: enc.headers, body: enc.body }));
    },
    remove: async (id) => { await okOrThrow(await doFetch(u(id), { method: 'DELETE' })); },
  };
}

// A layout from another device keeps what's open, the view and the canvas's arrangement,
// but not what was sized for that device's screen: pane widths, zoom levels, cards stuck to the screen.
export function otherScreen(ui) {
  const u = JSON.parse(JSON.stringify(ui || {}));
  delete u.sizes;
  delete u.pz;
  delete u.pscroll;
  delete u.dx;
  delete u.pdfTrim;
  if (u.cv) { delete u.cv.dock; delete u.cv.pre; delete u.cv.cz; }
  return u;
}

export const DEVICE = (() => {
  try {
    let d = localStorage.getItem('digress:device');
    if (!d) { d = 'd' + randId() + randId(); localStorage.setItem('digress:device', d); }
    return d;
  } catch (e) { return 'd' + randId() + randId(); }
})();

export const WINDOW = (async () => {
  try {
    if (typeof navigator === 'undefined' || !(navigator.locks && navigator.locks.request)) return 1;
    let want = 0;
    try { want = +sessionStorage.getItem('digress:window') || 0; } catch (e) {}
    const take = (n) => new Promise((ok) => {
      navigator.locks.request('digress:window:' + n, { ifAvailable: true }, (lock) => {
        ok(!!lock);
        if (lock) return new Promise(() => {});
      }).catch(() => ok(false));
    });
    let n = want > 0 && await take(want) ? want : 0;
    for (let i = 1; !n && i <= 50; i++) if (await take(i)) n = i;
    n = n || 1;
    try { sessionStorage.setItem('digress:window', String(n)); } catch (e) {}
    return n;
  } catch (e) { return 1; }
})();

export const layoutKey = async () => { const n = await WINDOW; return n > 1 ? DEVICE + 'w' + n : DEVICE; };

export function serverLayout() {
  const u = (id) => 'api/layout/' + encodeURIComponent(id);
  return {
    get: async (id) => (await okOrThrow(await fetch(u(id), { cache: 'no-store' }))).json(),
    put: async (id, ui) => {
      const body = JSON.stringify(ui);
      await okOrThrow(await fetch(u(id) + '?device=' + encodeURIComponent(await layoutKey()), {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body,
        keepalive: body.length < 60000,
      }));
    },
  };
}

export const WINDOWS = (() => { try { const ch = new BroadcastChannel('digress'); if (ch.unref) ch.unref(); return ch; } catch (e) { return null; } })();
export function tellWindows(id) { try { WINDOWS && WINDOWS.postMessage({ conv: id }); } catch (e) {} }
export function toldWindows(st) {
  const w = { ...st };
  for (const k of ['put', 'update', 'remove']) w[k] = async (id, ...a) => { const r = await st[k](id, ...a); tellWindows(id); return r; };
  w.save = async (id, ...a) => { const r = await st.save(id, ...a); if (r && r.rev) tellWindows(id); return r; };
  return w;
}

export function serverFiles(config = {}) {
  return {
    kind: 'server',
    canUpload: true,
    canLoadArticleImages: config.remoteImages !== false,
    maxUploadBytes: uploadLimitBytes(config),
    fromLink: async (url, confirm, signal) => {
      const r = await fetch('api/fetch-doc', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url, confirm: confirm || [] }), signal });
      if (r.status === 409) { const j = await r.json(); throw { message: j.error, warnings: j.warnings || [], url: j.url }; }
      await okOrThrow(r);
      const dec = (h) => { try { return decodeURIComponent(r.headers.get(h) || ''); } catch (e) { return ''; } };
      const k = r.headers.get('x-doc-kind');
      return { blob: await r.blob(), kind: k === 'pdf' ? 'pdf' : k === 'html' ? 'html' : 'text', name: dec('x-doc-name'), url: dec('x-doc-url') };
    },
    fetchX: async (url, signal) => {
      const r = await fetch('api/fetch-x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url }), signal });
      return (await okOrThrow(r)).json();
    },
    fetchImage: async (url, confirm) => {
      const r = await fetch('api/fetch-doc', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url, confirm: confirm || [], image: true }) });
      if (r.status === 409) { const j = await r.json(); throw { message: j.error, warnings: j.warnings || [], url: j.url }; }
      return (await okOrThrow(r)).blob();
    },
    upload: async (blob, type) => {
      const r = await fetch('api/files?type=' + encodeURIComponent(type), { method: 'POST', body: blob });
      if (r.status === 413) throw { code: 'too_large' };
      return (await okOrThrow(r)).json();
    },
    fetch: async (id, as) => {
      const r = await okOrThrow(await fetch('api/files/' + encodeURIComponent(id)));
      return as === 'text' ? r.text() : r.arrayBuffer();
    },
    remove: async (id) => { await fetch('api/files/' + encodeURIComponent(id), { method: 'DELETE' }); },
  };
}

const LLM_SILENT_MS = 40e3;
const POST_STALL_MS = 25e3;
const PROBE_STALL_MS = 20e3;
const VIS_STALL_GRACE_MS = 5e3;
const MAX_POST_ATTEMPTS = 3;          // 1 initial POST + up to 2 automatic retries when never acknowledged
const MAX_RESEND_WINDOW_MS = 180e3;   // never auto-resend a stale prompt hours later
const MAX_RECONNECT_MS = 12 * 60e3;   // past RUN_DETACH_MS (10 min): stop spinning if permanently unreachable
const RECONNECT_MAX_WAIT_MS = 15e3;
export const runId = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');

let netDown = false;
if (typeof addEventListener === 'function') {
  addEventListener('offline', () => { netDown = true; });
  addEventListener('online', () => { netDown = false; });
}

// Tenacity-style backoff wait with ±25% jitter. Drops to a slow fallback after an `offline` event or while
// hidden so we never spin a hot loop, while waking immediately on `online` or `visible` and never deadlocking
// on VPN/WebKit environments where `navigator.onLine` stays false or `online` doesn't fire.
function waitReconnect(ms, signal) {
  return new Promise((ok, bad) => {
    if (signal && signal.aborted) return bad(new DOMException('Aborted', 'AbortError'));
    let t = null;
    const isHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';
    const done = (err) => {
      clearTimeout(t); t = null;
      if (typeof removeEventListener === 'function') {
        removeEventListener('online', wake);
        removeEventListener('offline', onOff);
      }
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVis);
      if (signal) signal.removeEventListener('abort', onAbort);
      err ? bad(err) : ok();
    };
    const arm = () => {
      clearTimeout(t); t = null;
      const base = netDown ? Math.min(30e3, Math.max(ms, 8e3)) : isHidden() ? Math.min(30e3, Math.max(ms, 15e3)) : ms;
      const jitter = Math.max(100, Math.round(base * (0.75 + Math.random() * 0.5)));
      t = setTimeout(() => done(), jitter);
    };
    const wake = () => { netDown = false; done(); };
    const onOff = () => { netDown = true; arm(); };
    const onVis = () => { if (!isHidden() && !netDown) done(); else arm(); };
    const onAbort = () => done(new DOMException('Aborted', 'AbortError'));
    arm();
    if (typeof addEventListener === 'function') {
      addEventListener('online', wake);
      addEventListener('offline', onOff);
    }
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVis);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

// Fetch with a stall / background-resume / offline watchdog so a half-open mobile/Tailscale socket
// can't hang for minutes waiting on response headers. Returns null on network/watchdog abort so the
// caller can probe/recover cleanly; rethrows if the caller's own signal aborted (Stop / switch conv).
async function fetchWithWatchdog(url, opts, { signal, stallMs, visGraceMs = VIS_STALL_GRACE_MS }) {
  if (signal && signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const pc = new AbortController();
  const onUserAbort = () => pc.abort();
  if (signal) signal.addEventListener('abort', onUserAbort, { once: true });
  const tStart = Date.now();
  let timer = null;
  const abortStall = () => pc.abort();
  const arm = () => {
    clearTimeout(timer); timer = null;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    const left = Math.max(500, stallMs - (Date.now() - tStart));
    timer = setTimeout(abortStall, left);
  };
  const onVis = () => {
    if (document.visibilityState === 'hidden') { clearTimeout(timer); timer = null; return; }
    if (Date.now() - tStart > visGraceMs) abortStall();
    else arm();
  };
  const onOff = () => abortStall();
  arm();
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVis);
  if (typeof addEventListener === 'function') addEventListener('offline', onOff);
  try {
    const r = await fetch(url, { ...opts, signal: pc.signal });
    netDown = false;
    return r;
  } catch (e) {
    if (signal && signal.aborted) throw e;
    return null;
  } finally {
    clearTimeout(timer);
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVis);
    if (typeof addEventListener === 'function') removeEventListener('offline', onOff);
    if (signal) signal.removeEventListener('abort', onUserAbort);
  }
}

export function serverLlm(info) {
  let models = [['auto', 'Default']], webModels = null;
  // Web capability belongs to the model's connection, not to every provider on the server.
  const resolveModelId = (id) => {
    if (id && id !== 'auto') return id;
    return llm.defaultModel || (models.find(([x]) => x !== 'auto') || [null])[0];
  };
  const selectedModel = () => {
    const sel = typeof document !== 'undefined' && document.getElementById('mSel');
    return resolveModelId(sel && sel.value);
  };
  let modelEfforts = null;
  const DEFAULT_EFFORTS = ['low', 'medium', 'high'];
  const llm = {
    kind: 'server',
    supportsEffort: true,
    supportsWebFor(id) {
      if (!info.llm) return false;
      if (webModels) {
        const m = resolveModelId(id);
        return !!m && webModels.includes(m);
      }
      return !!info.web;
    },
    get supportsWeb() {
      return llm.supportsWebFor(selectedModel());
    },
    supportsImages: true,
    supportsImageRefs: !!info.imageRefs,
    supportsTools: !!(info.llm && info.tools),
    why: info.why || 'The server has no model configured yet. See the README to connect one.',
    models: () => models,
    effortsFor(id) {
      if (!modelEfforts) return null;
      const m = !id || id === 'auto' ? (llm.defaultModel || '') : id;
      return m && Array.isArray(modelEfforts[m]) ? modelEfforts[m] : DEFAULT_EFFORTS;
    },
    ready: async () => !!info.llm,
    async loadModels() {
      try {
        const j = await (await okOrThrow(await fetch('api/models'))).json();
        models = [['auto', 'Default' + (j.defaultLabel ? ' (' + j.defaultLabel + ')' : '')], ...j.models];
        webModels = Array.isArray(j.webModels) ? j.webModels : null;
        modelEfforts = j.efforts && typeof j.efforts === 'object' ? j.efforts : {};
        llm.defaultModel = j.default || null;
        llm.routes = j.routes || {};
      } catch (e) { console.warn('model list failed', e); }
    },
    async connections() { return (await okOrThrow(await fetch('api/connections'))).json(); },
    async limits(refresh = '') { try { const q = refresh ? '?refresh=' + encodeURIComponent(refresh === true ? '1' : String(refresh)) : ''; return (await okOrThrow(await fetch('api/limits' + q, { cache: 'no-store' }))).json(); } catch { return { limits: {} }; } },
    async setKey(id, key, name, extra) {
      const r = await fetch('api/connections/' + encodeURIComponent(id), {
        method: id && (key || extra) ? 'PUT' : 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: key || extra ? JSON.stringify({ ...(key ? { key } : {}), ...(name ? { name } : {}), ...(extra || {}) }) : undefined,
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw { message: j.error || ('The server answered ' + r.status) };
      await llm.refresh();
      return j;
    },
    async removeKey(id, keyId) {
      const q = keyId ? '?keyId=' + encodeURIComponent(keyId) : '';
      const r = await fetch('api/connections/' + encodeURIComponent(id) + q, { method: 'DELETE' });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw { message: j.error || ('The server answered ' + r.status) };
      await llm.refresh();
      return j;
    },
    async updateKey(id, patch) {
      const r = await fetch('api/connections/' + encodeURIComponent(id), {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(patch || {}),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw { message: j.error || ('The server answered ' + r.status) };
      await llm.refresh();
      return j;
    },
    async setRoute(fam, routeId) {
      await okOrThrow(await fetch('api/prefs', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ routes: { [fam]: routeId } }) }));
      await llm.refresh();
    },
    async refresh() {
      try {
        const h = await (await okOrThrow(await fetch('api/health', { cache: 'no-store' }))).json();
        Object.assign(info, h);
        llm.supportsTools = !!(h.llm && h.tools);
        if (h.why) llm.why = h.why;
      } catch (e) { console.warn(e); }
      await llm.loadModels();
    },
    async toolList() { return (await okOrThrow(await fetch('api/tools', { cache: 'no-store' }))).json(); },
    async setDefault(id) {
      await okOrThrow(await fetch('api/prefs', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ defaultModel: id }) }));
      await llm.loadModels();
    },
    async complete({ system, messages, model, effort, web, signal, onText, onThought, onSearch, onTool, onReconnect, onSent, canResend, tools, run, save, resume }) {
      if (!info.llm) throw { message: llm.why };
      const useTools = !!(tools && tools.names && tools.names.length && llm.supportsTools), chat = run || runId();
      const st = { text: '', model: null, truncated: false, reason: null, searches: [], sources: [], n: 0, end: false, error: null };
      const answer = async (call) => {
        let res;
        try { res = await tools.run(call.name, call.input || {}); } catch (e) { res = { error: 'The tool failed: ' + ((e && e.message) || e) }; }
        try { await fetch('api/chat/tool', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat, id: call.id, ...res }) }); } catch (e) { console.warn('tool result not delivered', e); }
      };
      const handle = (ev) => {
        if (ev.hb) return;
        st.n++;
        if (ev.d) { st.text += ev.d; onText && onText(st.text); }
        else if (ev.thought) { onThought && onThought(String(ev.thought)); }
        else if (ev.search) { st.searches.push(String(ev.search)); onSearch && onSearch({ searches: st.searches, sources: st.sources }); }
        else if (ev.sources) {
          for (const x of ev.sources) if (x && /^https?:\/\//i.test(x.url) && !st.sources.some((y) => y.url === x.url)) st.sources.push({ title: String(x.title || x.url), url: String(x.url) });
          onSearch && onSearch({ searches: st.searches, sources: st.sources });
        }
        else if (ev.tool) { if (useTools || resume) { onTool && onTool(ev.tool, false); if (tools) answer(ev.tool); } }
        else if (ev.toolDone) { onTool && onTool(ev.toolDone, true, ev); }
        else if (ev.error) { st.error = String(ev.error); st.end = true; }
        else if (ev.done) { st.model = ev.model || null; st.truncated = !!ev.truncated; st.reason = ev.reason ? String(ev.reason) : null; st.usage = ev.usage && typeof ev.usage === 'object' ? ev.usage : null; st.end = true; }
        else if (ev.stopped) { st.stopped = String(ev.stopped); st.end = true; }
      };
      const read = async (r) => {
        onReconnect && onReconnect(false);
        const rd = r.body.getReader(), dec = new TextDecoder();
        let buf = '', last = Date.now();
        const kick = () => { if (Date.now() - last > LLM_SILENT_MS) rd.cancel().catch(() => {}); };
        const dog = setInterval(kick, 3000);
        const vis = () => { if (document.visibilityState === 'visible' && Date.now() - last > 20000) rd.cancel().catch(() => {}); };
        const off = () => { rd.cancel().catch(() => {}); };
        document.addEventListener('visibilitychange', vis);
        if (typeof addEventListener === 'function') addEventListener('offline', off);
        try {
          for (;;) {
            const { value, done } = await rd.read();
            if (done) break;
            last = Date.now();
            buf += dec.decode(value, { stream: true });
            let i;
            while ((i = buf.indexOf('\n')) >= 0) {
              const line = buf.slice(0, i);
              buf = buf.slice(i + 1);
              if (line.trim()) handle(JSON.parse(line));
              if (st.end) return 'end';
            }
          }
        } catch (e) { if (signal && signal.aborted) throw e; }
        finally { clearInterval(dog); document.removeEventListener('visibilitychange', vis); if (typeof removeEventListener === 'function') removeEventListener('offline', off); }
        return st.end ? 'end' : 'lost';
      };
      const fail = (o) => Object.assign({ text: st.text, searches: st.searches, sources: st.sources }, o);
      let state = 'lost', posted = !!resume, postAttempts = 0;
      const startedAt = Date.now();
      let lostAt = 0, immediateProbe = false;
      const bodyJson = resume ? null : JSON.stringify({ system, messages, model, effort, web: !!(web && llm.supportsWebFor(model)), chat, ...(useTools ? { tools: tools.names } : {}), ...(save ? { save } : {}) });
      const sendPost = async () => {
        postAttempts++;
        const r = await fetchWithWatchdog('api/chat', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: bodyJson,
        }, { signal, stallMs: POST_STALL_MS });
        if (!r) { state = 'lost'; return; }
        if (r.status === 409) { posted = true; immediateProbe = true; state = 'lost'; return; } // server already started this run id: attach to it instead of failing
        await okOrThrow(r);
        posted = true;
        lostAt = 0;
        onSent && onSent();
        state = await read(r);
        if (state === 'lost') lostAt = Date.now();
      };
      if (!resume) await sendPost();
      else immediateProbe = true;

      for (let wait = 500; state === 'lost'; ) {
        if (signal && signal.aborted) throw new DOMException('Aborted', 'AbortError');
        if (!lostAt) lostAt = Date.now();
        if (Date.now() - lostAt > MAX_RECONNECT_MS) {
          throw fail({ runGone: true, posted, hadData: !!(st.n || resume), message: posted || resume ? 'Couldn’t reconnect to the server.' : 'Couldn’t send this question to the server — nothing was generated.' });
        }
        const skipWait = immediateProbe;
        immediateProbe = false;
        if (!skipWait) {
          onReconnect && onReconnect(true);
          await waitReconnect(wait, signal);
        }
        const g = await fetchWithWatchdog('api/chat/run/' + chat + '?from=' + st.n, { cache: 'no-store' }, { signal, stallMs: PROBE_STALL_MS });
        if (!g) { wait = Math.min(wait * 2, RECONNECT_MAX_WAIT_MS); continue; }
        if (g.status === 404) {
          // If the initial POST never got a response and the server has no run for this id, verify with the
          // caller (checks SQLite) and auto-re-POST with bounded Tenacity backoff instead of giving up at once.
          if (!posted && !resume && postAttempts < MAX_POST_ATTEMPTS && (Date.now() - startedAt) < MAX_RESEND_WINDOW_MS) {
            let chk = { ok: true };
            if (canResend) {
              try { chk = await canResend(); } catch (_) { chk = { ok: false, retryLater: true }; }
            }
            if (signal && signal.aborted) throw new DOMException('Aborted', 'AbortError');
            if (chk && chk.retryLater) { wait = Math.min(wait * 2, RECONNECT_MAX_WAIT_MS); continue; }
            if (chk && chk.ok) {
              const resendDelay = postAttempts === 1 ? 1000 : 3000;
              onReconnect && onReconnect(true);
              await waitReconnect(resendDelay, signal);
              onReconnect && onReconnect(false);
              await sendPost();
              if (state === 'end') break;
              wait = 500;
              continue;
            }
          }
          throw fail({
            runGone: true,
            posted,
            hadData: !!(st.n || resume),
            message: posted || resume
              ? 'The server lost this reply before it finished (it may have restarted). Retry sends the question again.'
              : 'Couldn’t send this question to the server — nothing was generated.',
          });
        }
        if (!g.ok) {
          if (g.status >= 500 && g.status !== 500) {
            let j = null;
            try { j = await g.clone().json(); } catch (e) {}
            if (!(j && j.error)) { wait = Math.min(wait * 2, RECONNECT_MAX_WAIT_MS); continue; }
          }
          await okOrThrow(g);
        }
        posted = true;
        lostAt = 0;
        wait = 500;
        onSent && onSent();
        state = await read(g);
        if (state === 'lost') lostAt = Date.now();
      }
      onReconnect && onReconnect(false);
      if (st.error) throw fail({ message: st.error });
      if (st.stopped) throw fail(st.stopped === 'away' ? { message: 'no page was connected to it for too long, so the server stopped it.', cut: true } : { message: 'Stopped.', stopped: true });
      return { text: st.text, truncated: st.truncated, reason: st.reason, model: st.model, usage: st.usage, searches: st.searches, sources: st.sources };
    },
    stop: (run) => fetch('api/chat/stop', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat: run }) }).catch(() => {}),
    async runStatuses(checks = [], opts = {}) {
      const q = checks.slice(0, 40).map((c) => `${encodeURIComponent(c.cid)}:${encodeURIComponent(c.mid)}${c.run ? ':' + encodeURIComponent(c.run) : ''}`).join(',');
      const u = q ? 'api/chat/runs?checks=' + q : 'api/chat/runs';
      const ctrl = new AbortController();
      const onExt = () => ctrl.abort();
      if (opts.signal) {
        if (opts.signal.aborted) { ctrl.abort(); }
        else opts.signal.addEventListener('abort', onExt, { once: true });
      }
      const t = setTimeout(() => ctrl.abort(), opts.timeoutMs || 1800);
      try {
        const r = await fetch(u, { cache: 'no-store', signal: ctrl.signal });
        if (!r.ok) return null;
        const j = await r.json();
        return j && typeof j === 'object' ? j : null;
      } catch (e) {
        return null;
      } finally {
        clearTimeout(t);
        if (opts.signal) opts.signal.removeEventListener('abort', onExt);
      }
    },
  };
  return llm;
}

/* ---------- capped IndexedDB offline cache + outbox sync wrappers ---------- */
const isNetErr = (e) => !e || (e.status == null && e.code !== 'too_large' && e.code !== 'quota_exceeded');

function raceTimeout(promise, ms) {
  if (!ms) return promise;
  return new Promise((ok, no) => {
    const t = setTimeout(() => no(Object.assign(new Error('Request timed out'), { timeout: true })), ms);
    promise.then((v) => { clearTimeout(t); ok(v); }, (e) => { clearTimeout(t); no(e); });
  });
}

function convMetaLite(id, c) {
  const st = convPreviewStats(c);
  return {
    id,
    _meta: true,
    title: c.title || 'New conversation',
    updated: c.updated || c.created || 0,
    created: c.created || 0,
    pinned: !!c.pinned,
    marked: !!c.marked,
    archived: !!c.archived,
    trashed: c.trashed || 0,
    dropCards: !!c.dropCards,
    folder: c.folder || '',
    doc: !!c.doc,
    hasDoc: !!c.doc,
    docName: c.doc && c.doc.name ? c.doc.name : '',
    docKind: c.doc && c.doc.kind ? c.doc.kind : '',
    threads: Object.keys(c.threads || {}).length,
    pins: extractConvPins(c),
    marks: extractConvMarks(c),
    pinnedBranches: Object.values(c.threads || {}).filter((t) => t && t.pinned && !t.hidden).map((t) => ({ id: t.id, title: t.title || '' })),
    msgCount: st.msgCount,
    branchCount: st.branchCount,
    wikiPages: st.wikiPages,
    model: st.model,
    snippet: st.snippet,
  };
}

export function cachedStore(base, cache, opts = {}) {
  const isOff = () => (typeof opts.offline === 'function' ? !!opts.offline() : !!opts.offline);
  const metaTimeout = opts.metaTimeout ?? 2500;
  const getTimeout = opts.getTimeout ?? 2500;
  let pending = 0;
  let flushing = null;
  let retryT = 0;
  const cachedIds = new Set();

  const notify = async () => {
    try {
      const [d, t] = await Promise.all([cache.listDirty(), cache.listTombstones()]);
      pending = d.length + t.length;
    } catch (e) {}
    if (opts.onSyncChange) opts.onSyncChange(pending);
  };

  const refreshCachedIds = async () => {
    try {
      const ids = await cache.listConvIds();
      cachedIds.clear();
      for (const id of ids) cachedIds.add(id);
    } catch (e) {}
  };
  refreshCachedIds();
  notify();

  async function overlayLocalMeta(rows) {
    const [dirty, tombs] = await Promise.all([cache.listDirty(), cache.listTombstones()]);
    const tombSet = new Set(tombs.map((t) => t.id));
    const byId = new Map();
    for (const r of rows || []) {
      if (!r || !r.id || tombSet.has(r.id)) continue;
      byId.set(r.id, r);
    }
    for (const d of dirty) {
      if (tombSet.has(d.id) || !d.local) continue;
      byId.set(d.id, { id: d.id, data: convMetaLite(d.id, d.local) });
    }
    return [...byId.values()];
  }

  async function cachedMetaList() {
    const saved = await cache.getMeta('convs:meta');
    if (Array.isArray(saved) && saved.length) return overlayLocalMeta(saved);
    const convs = await cache.listConvs();
    return overlayLocalMeta(convs.map(({ id, data }) => ({ id, data: convMetaLite(id, data) })));
  }

  const withSyncLock = (fn) => {
    if (typeof navigator !== 'undefined' && navigator.locks && navigator.locks.request) {
      return navigator.locks.request('digress:conv-sync', fn);
    }
    return fn();
  };

  const st = {
    kind: base.kind || 'server',
    label: base.label || '',
    cache,
    isCached: (id) => cachedIds.has(id),
    async evictCached(id, optsEvict) {
      const ok = await cache.evictConv(id, optsEvict);
      if (ok) {
        await refreshCachedIds();
        await notify();
      }
      return ok;
    },
    async refreshCached() {
      await refreshCachedIds();
      await notify();
    },
    pending: () => pending,

    async listMeta() {
      await refreshCachedIds();
      if (isOff()) return cachedMetaList();
      const cached = await cache.getMeta('convs:meta');
      const hasCached = Array.isArray(cached) && cached.length > 0;
      try {
        const req = base.listMeta ? base.listMeta() : base.list();
        const rows = await (hasCached ? raceTimeout(req, metaTimeout) : req);
        cache.putMeta('convs:meta', rows).catch(() => {});
        const valid = new Set(rows.map((r) => r.id));
        cache.pruneConvsNotIn(valid).then(refreshCachedIds).catch(() => {});
        return overlayLocalMeta(rows);
      } catch (e) {
        if (!isNetErr(e) && !e.timeout) throw e;
        return cachedMetaList();
      }
    },

    async list() {
      if (isOff()) return cache.listConvs();
      try {
        return await base.list();
      } catch (e) {
        if (!isNetErr(e)) throw e;
        return cache.listConvs();
      }
    },

    async get(id) {
      const dirty = await cache.getDirty(id);
      if (isOff()) {
        if (dirty && dirty.local) return dirty.local;
        return cache.getConv(id);
      }
      const cached = await cache.getConv(id);
      try {
        const req = base.get(id);
        const data = await (cached ? raceTimeout(req, getTimeout) : req);
        if (data) {
          if (!dirty) {
            cache.putConv(id, data, data.rev).then(refreshCachedIds).catch(() => {});
          }
          return dirty && dirty.local ? dirty.local : data;
        }
        if (!dirty) {
          cachedIds.delete(id);
          cache.deleteConv(id).catch(() => {});
        }
        return dirty && dirty.local ? dirty.local : null;
      } catch (e) {
        if (!isNetErr(e) && !e.timeout) throw e;
        if (dirty && dirty.local) return dirty.local;
        if (cached) return cached;
        throw e;
      }
    },

    rev: (id) => base.rev(id),
    getRemote: (id) => base.get(id),

    async save(id, data, baseRev, saveOpts = {}) {
      if (isOff()) {
        await cache.markDirty(id, data, saveOpts.base || null, baseRev);
        cachedIds.add(id);
        await notify();
        return { rev: baseRev || data.rev || 1, offline: true };
      }
      try {
        const r = await base.save(id, data, baseRev);
        if (r && r.rev) {
          await cache.clearDirty(id, r.rev, { ...data, rev: r.rev });
          await refreshCachedIds();
          await notify();
        }
        return r;
      } catch (e) {
        if (isNetErr(e)) {
          await cache.markDirty(id, data, saveOpts.base || null, baseRev);
          cachedIds.add(id);
          await notify();
        }
        throw e;
      }
    },

    async put(id, data) {
      if (isOff()) {
        await cache.markDirty(id, data, null, 0);
        cachedIds.add(id);
        await notify();
        return;
      }
      await base.put(id, data);
      await cache.clearDirty(id, data.rev || 1, data);
      await refreshCachedIds();
      await notify();
    },

    async update(id, patch) {
      if (isOff()) {
        const cur = (await cache.getDirty(id))?.local || (await cache.getConv(id));
        if (!cur) throw new Error('This conversation isn’t cached offline.');
        const next = { ...cur, ...patch, updated: Date.now() };
        await cache.markDirty(id, next, cur, cur.rev || 0);
        await refreshCachedIds();
        await notify();
        return;
      }
      await base.update(id, patch);
      cache.getConv(id).then((cur) => {
        if (cur) return cache.putConv(id, { ...cur, ...patch }, cur.rev).then(refreshCachedIds);
      }).catch(() => {});
    },

    async remove(id) {
      if (isOff()) {
        await cache.addTombstone(id);
        cachedIds.delete(id);
        await notify();
        return;
      }
      try {
        await base.remove(id);
        cachedIds.delete(id);
        Promise.all([cache.deleteConv(id), cache.clearDirty(id), cache.clearTombstone(id)]).then(() => notify()).catch(() => {});
      } catch (e) {
        if (!isNetErr(e)) throw e;
        await cache.addTombstone(id);
        cachedIds.delete(id);
        await notify();
      }
    },

    async discardDirty(id) {
      const d = await cache.getDirty(id);
      if (d && d.base) {
        await cache.clearDirty(id, d.baseRev || 0, { ...d.base, rev: d.baseRev || 0 });
      } else {
        await cache.clearDirty(id);
      }
      await refreshCachedIds();
      await notify();
    },

    flushDirty(mergeFn) {
      if (flushing) return flushing;
      flushing = withSyncLock(async () => {
        let allOk = true;
        const tombs = await cache.listTombstones();
        for (const t of tombs) {
          try {
            await base.remove(t.id);
          } catch (e) {
            if (isNetErr(e)) { allOk = false; break; }
            if (e.status !== 404 && e.status !== 410) { allOk = false; break; }
          }
          await cache.clearTombstone(t.id);
          cachedIds.delete(t.id);
          tellWindows(t.id);
        }
        if (!allOk) return false;

        const dirty = await cache.listDirty();
        for (const d of dirty) {
          let payload = d.local;
          let baseRev = d.baseRev || null;
          let synced = false;
          for (let tries = 0; tries < 4; tries++) {
            let r;
            try {
              r = await base.save(d.id, payload, baseRev);
            } catch (e) {
              if (isNetErr(e)) { allOk = false; break; }
              // Non-network error (e.g. 413 too large): keep dirty for user to resolve, move on
              allOk = false;
              break;
            }
            if (r && r.rev) {
              await cache.clearDirty(d.id, r.rev, { ...payload, rev: r.rev });
              cachedIds.add(d.id);
              tellWindows(d.id);
              synced = true;
              break;
            }
            if (r && r.deleted) {
              const added = !d.base || Object.keys(payload.msgs || {}).some((mid) => !(d.base.msgs && d.base.msgs[mid]));
              if (added) {
                const copyId = 'c' + Date.now().toString(36) + randId().slice(0, 4);
                const copy = { ...JSON.parse(JSON.stringify(payload)), id: copyId, title: (payload.title || 'Conversation') + ' (from this device)', titleKept: true, updated: Date.now() };
                try { await base.put(copyId, copy); } catch (e) { allOk = false; break; }
                await cache.putConv(copyId, copy, 1);
                cachedIds.add(copyId);
                tellWindows(copyId);
              }
              await cache.clearDirty(d.id);
              await cache.deleteConv(d.id);
              cachedIds.delete(d.id);
              synced = true;
              break;
            }
            if (r && r.current) {
              const merged = mergeFn ? await mergeFn(d.base, payload, r.current) : null;
              if (merged) {
                payload = merged;
                baseRev = r.current.rev || null;
                continue;
              }
              // Conflict: keep local as separate copy and adopt server version
              const copyId = 'c' + Date.now().toString(36) + randId().slice(0, 4);
              const copy = { ...JSON.parse(JSON.stringify(payload)), id: copyId, title: (payload.title || 'Conversation') + ' (from this device)', titleKept: true, updated: Date.now() };
              try { await base.put(copyId, copy); } catch (e) { allOk = false; break; }
              await cache.putConv(copyId, copy, 1);
              await cache.clearDirty(d.id, r.current.rev || 1, r.current);
              cachedIds.add(copyId);
              cachedIds.add(d.id);
              tellWindows(d.id);
              tellWindows(copyId);
              synced = true;
              break;
            }
            allOk = false;
            break;
          }
          if (!synced && !allOk) break;
        }
        await notify();
        return allOk;
      }).then((ok) => {
        clearTimeout(retryT);
        if (!ok && pending > 0) {
          retryT = setTimeout(() => { if (!isOff()) st.flushDirty(mergeFn); }, 30000);
          if (retryT && retryT.unref) retryT.unref();
        }
        return ok;
      }).finally(() => { flushing = null; });
      return flushing;
    },
  };

  return st;
}

export function cachedFiles(base, cache, opts = {}) {
  const isOff = () => (typeof opts.offline === 'function' ? !!opts.offline() : !!opts.offline);
  return {
    ...base,
    cache,
    hasCached: (id) => cache.hasFile(id),
    setPinned: (id, pinned) => cache.setFilePinned(id, pinned),
    async upload(blob, type) {
      const res = await base.upload(blob, type);
      if (res && res.id && blob && blob.arrayBuffer) {
        blob.arrayBuffer().then((ab) => cache.putFile(res.id, ab, type || blob.type || '')).catch(() => {});
      }
      return res;
    },
    async fetch(id, as) {
      const hit = await cache.getFile(id);
      if (hit && hit.buf) {
        return as === 'text' ? new TextDecoder().decode(hit.buf) : hit.buf.slice(0);
      }
      if (isOff()) throw new Error('This document isn’t cached for offline reading.');
      const r = await okOrThrow(await fetch('api/files/' + encodeURIComponent(id)));
      const type = r.headers.get('content-type') || '';
      const buf = await r.arrayBuffer();
      cache.putFile(id, buf.slice(0), type).catch(() => {});
      return as === 'text' ? new TextDecoder().decode(buf) : buf;
    },
    async remove(id) {
      await base.remove(id);
      await cache.deleteFile(id);
    },
  };
}

export function cachedLayout(base, cache, opts = {}) {
  const isOff = () => (typeof opts.offline === 'function' ? !!opts.offline() : !!opts.offline);
  return {
    async get(id) {
      if (isOff()) return (await cache.getLayout(id)) || { devices: {} };
      const cached = await cache.getLayout(id);
      try {
        const req = base.get(id);
        const data = await (cached ? raceTimeout(req, 2000) : req);
        if (data) cache.putLayout(id, data).catch(() => {});
        return data;
      } catch (e) {
        if (!isNetErr(e) && !e.timeout) throw e;
        return cached || { devices: {} };
      }
    },
    async put(id, ui) {
      const mirror = async () => {
        const key = await layoutKey();
        const cur = (await cache.getLayout(id)) || { devices: {} };
        cur.devices = { ...(cur.devices || {}), [key]: { ui, at: Date.now() } };
        await cache.putLayout(id, cur);
      };
      if (isOff()) { await mirror(); return; }
      const p = base.put(id, ui);
      mirror().catch(() => {});
      await p;
    },
  };
}

export function cachedSimpleStore(base, cache, metaKey, opts = {}) {
  const isOff = () => (typeof opts.offline === 'function' ? !!opts.offline() : !!opts.offline);
  return {
    ...base,
    async list() {
      if (isOff()) return (await cache.getMeta(metaKey)) || [];
      const cached = await cache.getMeta(metaKey);
      try {
        const rows = await (cached ? raceTimeout(base.list(), 2500) : base.list());
        cache.putMeta(metaKey, rows).catch(() => {});
        return rows;
      } catch (e) {
        if (!isNetErr(e) && !e.timeout) throw e;
        return cached || [];
      }
    },
    async get(id) {
      if (isOff()) {
        const all = (await cache.getMeta(metaKey)) || [];
        const hit = all.find((x) => x.id === id);
        return hit ? hit.data : null;
      }
      try {
        const data = await base.get(id);
        return data;
      } catch (e) {
        if (!isNetErr(e)) throw e;
        const all = (await cache.getMeta(metaKey)) || [];
        const hit = all.find((x) => x.id === id);
        return hit ? hit.data : null;
      }
    },
  };
}
