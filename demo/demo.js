// The demo site's stand-in for server/server.mjs. demo/build.mjs puts this (and replies.js) in front of the real
// web/index.html, so the page that runs is the real one, unchanged: it calls /api/* as always, and this answers
// in the browser, with the same paths and shapes (agents/server.md has the contract).
//  - Everything is kept in this browser (IndexedDB): conversations, cards, layouts, files. Nothing is sent to Digress.
//  - By default, replies come from demo/replies.js (written in advance for the sample, otherwise quotes from the document).
//  - Optionally, a visitor can connect their own Google Gemini API key in Connections: requests go directly from this
//    browser to generativelanguage.googleapis.com (with streaming, document tools, and optional Google Search).
//    The key lives in memory for the current tab by default, or can be saved encrypted with a user password
//    (PBKDF2-SHA256 + AES-GCM-256 via Web Crypto) in IndexedDB.
//  - A small note explains the demo, can be hidden completely (brought back anytime from the sidebar), and offers "Start over".
// tests/test_demo.py builds the site and drives it, so a change to the page that breaks the demo fails the tests.
(() => {
  const realFetch = window.fetch.bind(window);
  const API = new URL('api/', document.baseURI).pathname;   // works both at root (workers.dev) and under a path
  const PBKDF2_ITER = 600000;
  const MAX_UPLOAD = 50 * 1024 * 1024;
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
  // ---- the server's own code, run here: server/gemini.mjs (the Gemini API: request, stream, tool loop, errors,
  // models), doctools.mjs (the tools' sessions and their checks) and content.mjs (what a request may contain),
  // copied next to this file by demo/build.mjs. So a Gemini reply in the demo goes through exactly the code a
  // self-hosted one does; what's left here is the server's job of passing it a request and a place to write. ----
  const randHex = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (x) => x.toString(16).padStart(2, '0')).join('');
  const here = document.currentScript.src;
  let sharedP = null;
  const shared = () => sharedP || (sharedP = Promise.all(['gemini', 'doctools', 'content'].map((n) => import(new URL(`server/${n}.mjs`, here).href)))
    .then(([G, D, C]) => { G.configure({ fetch: realFetch }); return { G, D, C }; }));

  // ---- a key-value store in IndexedDB ----
  // Files are kept as bytes (ArrayBuffer), not Blobs: Safari's private browsing can't store a Blob in IndexedDB, and
  // then nothing loaded (the sample, its PDF).
  let dbp = null;
  const db = () => dbp || (dbp = new Promise((ok, no) => {
    const r = indexedDB.open('digress-demo', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
  }));
  const tx = async (mode, f) => { const d = await db(); return new Promise((ok, no) => { const t = d.transaction('kv', mode), s = t.objectStore('kv'); let out; const r = f(s); if (r) r.onsuccess = () => { out = r.result; }; t.oncomplete = () => ok(out); t.onerror = t.onabort = () => no(t.error || new Error('the demo’s storage refused it')); }); };
  const kv = {
    get: (k) => tx('readonly', (s) => s.get(k)),
    put: (k, v) => tx('readwrite', (s) => s.put(v, k)),
    del: (k) => tx('readwrite', (s) => s.delete(k)),
    batch: (fn) => tx('readwrite', (s) => { fn(s); }),
    async list(prefix) {
      const range = IDBKeyRange.bound(prefix, prefix + '\ufffd');
      const d = await db();
      return new Promise((ok, no) => {
        const t = d.transaction('kv', 'readonly'), s = t.objectStore('kv');
        let ks, vs;
        const rk = s.getAllKeys(range), rv = s.getAll(range);
        rk.onsuccess = () => { ks = rk.result; };
        rv.onsuccess = () => { vs = rv.result; };
        t.oncomplete = () => ok((ks || []).map((k, i) => [k.slice(prefix.length), vs[i]]));
        t.onerror = t.onabort = () => no(t.error || new Error('the demo’s storage refused it'));
      });
    },
    clear: () => tx('readwrite', (s) => s.clear()),
  };

  // ---- small metadata projections (updated in the same transaction as convs/ and file/) ----
  // Keeps sidebar ?meta, startup trash expiry, and file cleanup from loading full conversations or file bytes.
  const META_V = 6;
  const ASSET_RE = /"asset(?:Id)?":"([a-f0-9]{32})"/g;
  const byteEnc = new TextEncoder();
  const assetRefs = (d) => [...new Set([...JSON.stringify(d).matchAll(ASSET_RE)].map((m) => m[1]))];
  const fileBytesOf = (f) => (f && f.buf && f.buf.byteLength) || (f && f.blob && f.blob.size) || 0;
  const cleanSnip = (s) => {
    const t = String(s || '').replace(/```[\s\S]*?```/g, ' ').replace(/!\[[^\]]*\]\([^)]*\)/g, ' ').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[#>*_`~]+/g, ' ').replace(/\s+/g, ' ').trim();
    return t.length > 180 ? t.slice(0, 179) + '…' : t;
  };
  function previewStats(c) {
    const msgsObj = (c && c.msgs) || {}, threadsObj = (c && c.threads) || {}, orderObj = (c && c.order) || {};
    let msgCount = 0, lastModel = '', lastTs = -1;
    for (const m of Object.values(msgsObj)) {
      if (!m || (m.role !== 'user' && m.role !== 'assistant')) continue;
      msgCount++;
      if (m.role === 'assistant' && m.model && !m.pending && Number(m.ts || 0) >= lastTs) { lastTs = Number(m.ts || 0); lastModel = String(m.model); }
    }
    const branchCount = Object.values(threadsObj).filter((t) => t && t.parent && !t.alt && !t.hidden).length;
    const wikiPages = (c && c.wiki && c.wiki.pages && typeof c.wiki.pages === 'object') ? Object.keys(c.wiki.pages).length : 0;
    const model = (Array.isArray(c && c.llm) && c.llm[0] && typeof c.llm[0] === 'string') ? c.llm[0] : lastModel;
    const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const titleN = norm(c && c.title);
    let firstUser = null, firstAsst = null;
    for (const mid of (Array.isArray(orderObj.main) ? orderObj.main : [])) {
      const m = msgsObj[mid]; if (!m) continue;
      if (!firstUser && m.role === 'user' && (m.content || '').trim()) firstUser = m;
      if (!firstAsst && m.role === 'assistant' && (m.content || '').trim()) firstAsst = m;
      if (firstUser && firstAsst) break;
    }
    if (!firstUser) firstUser = Object.values(msgsObj).filter((m) => m && m.role === 'user' && (m.content || '').trim()).sort((a, b) => (a.ts || 0) - (b.ts || 0))[0] || null;
    let snippet = '';
    if (firstUser) {
      const u = cleanSnip(firstUser.content), uN = norm(u);
      const dup = !!titleN && (uN === titleN || (uN.length <= titleN.length + 6 && titleN.startsWith(uN)));
      snippet = !dup ? u : (firstAsst ? cleanSnip(firstAsst.content) : '');
    } else if (firstAsst) snippet = cleanSnip(firstAsst.content);
    return { msgCount, branchCount, wikiPages, model, snippet };
  }
  function extractMarks(c) {
    if (!c || typeof c !== 'object') return [];
    const threads = c.threads || {}, msgs = c.msgs || {}, order = c.order || {};
    const cut = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s; };
    const stripMd = (s) => cleanSnip(String(s || ''));
    const mdHeadings = (md) => {
      if (!md || typeof md !== 'string') return [];
      const out = []; let fence = '', dDepth = 0;
      for (const raw of md.split(/\r?\n/)) {
        const l = raw.trim(), fm = l.match(/^(`{3,}|~{3,})/);
        if (fm) { if (!fence) fence = fm[1][0].repeat(fm[1].length); else if (l.startsWith(fence) && !l.slice(fence.length).trim()) fence = ''; continue; }
        if (fence) continue;
        const op = (l.match(/<details\b/gi) || []).length, cl = (l.match(/<\/details>/gi) || []).length;
        if (op) dDepth += op;
        if (dDepth > 0) { if (cl) dDepth = Math.max(0, dDepth - cl); continue; }
        const hm = raw.match(/^ {0,3}(#{1,4})\s+(.+?)\s*#*\s*$/);
        if (hm) out.push(cut(stripMd(hm[2]), 120) || `Section ${out.length + 1}`);
      }
      return out;
    };
    const isHid = (tid) => {
      const seen = new Set(); let cur = threads[tid];
      while (cur && !seen.has(cur.id)) { seen.add(cur.id); if (cur.hidden) return true; cur = cur.parent ? threads[cur.parent] : null; }
      return false;
    };
    const out = [];
    if (c.doc && typeof c.doc === 'object') {
      const validPos = (at) => Array.isArray(at) && ((at[0] === 'p' && Number.isInteger(at[1]) && at[1] >= 1 && Number.isFinite(+at[2])) || (at[0] === 't' && Number.isFinite(+at[1]) && +at[1] >= 0));
      const dms = [];
      if (c.doc.marks && typeof c.doc.marks === 'object' && !Array.isArray(c.doc.marks)) {
        for (const [id, rec] of Object.entries(c.doc.marks)) if (rec && typeof rec === 'object' && validPos(rec.at)) dms.push({ id, at: rec.at, auto: rec.auto || '', label: rec.label || '', pct: Number.isFinite(rec.pct) ? rec.pct : null, created: Number(rec.created || 0) });
      }
      if (!dms.length && validPos(c.doc.mark)) dms.push({ id: 'dm0', at: c.doc.mark, auto: '', label: '', pct: null, created: 0 });
      for (const dm of dms) {
        const pos = dm.at[0] === 'p' ? `p. ${dm.at[1]} · ${Math.min(100, Math.max(0, Math.round((+dm.at[2] || 0) * 100)))}%` : (Number.isFinite(dm.pct) ? `${Math.min(100, Math.max(0, Math.round(dm.pct)))}% in` : 'in the text');
        const label = cut((dm.label || '').trim() || (dm.auto || '').trim() || pos || 'Document mark', 120);
        out.push({ kind: 'doc', key: dm.id, label, pos: label === pos ? '' : pos });
      }
    }
    const tids = Object.keys(threads).sort((a, b) => (a === 'main' ? -1 : b === 'main' ? 1 : (Number(threads[a]?.created || 0) - Number(threads[b]?.created || 0)) || a.localeCompare(b)));
    for (const tid of tids) {
      const t = threads[tid]; if (!t || isHid(tid)) continue;
      const threadTitle = tid === 'main' ? 'Main thread' : cut(t.title || 'Branch', 90), ci = Number(t.colorIdx || 0);
      if (t.parent && t.marked) out.push({ kind: 'branch', tid, label: cut(t.title || 'Branch', 110), ci, snip: cut(stripMd(t.anchorText || ''), 140) });
      let lastQ = '';
      for (const mid of (Array.isArray(order[tid]) ? order[tid] : [])) {
        const m = msgs[mid]; if (!m) continue;
        if (m.role === 'user') { lastQ = cut(stripMd(m.content), 90); if (m.marks && m.marks.q) out.push({ kind: 'q', tid, mid, key: 'q', label: cut(stripMd(m.content), 120) || 'Question', threadTitle, ci }); continue; }
        if (m.role === 'note') { lastQ = ''; continue; }
        if (m.role !== 'assistant' || m.pending) continue;
        const prevQ = lastQ; lastQ = '';
        if (!m.marks || typeof m.marks !== 'object') continue;
        const keys = Object.keys(m.marks).filter((k) => m.marks[k]).sort((a, b) => (a === 'reply' ? -1 : b === 'reply' ? 1 : Number(a) - Number(b)));
        let hs = null;
        for (const k of keys) {
          if (k === 'reply') out.push({ kind: 'reply', tid, mid, key: 'reply', label: cut(stripMd(m.content), 120) || prevQ || 'Marked reply', threadTitle, ci, snip: prevQ });
          else if (/^\d+$/.test(k)) { if (!hs) hs = mdHeadings(m.content || ''); out.push({ kind: 'sec', tid, mid, key: k, label: cut(hs[Number(k)] || `Section ${Number(k) + 1}`, 120), threadTitle, ci, snip: prevQ }); }
        }
      }
    }
    return out;
  }
  function extractPins(c) {
    if (!c || typeof c !== 'object') return [];
    const threads = c.threads || {};
    const pinnedIds = new Set();
    for (const [id, t] of Object.entries(threads)) if (t && t.pinned && id !== 'main') pinnedIds.add(id);
    if (!pinnedIds.size) return [];
    const kids = new Map(), roots = [];
    const sortIds = (arr) => arr.sort((a, b) => (Number(threads[a]?.created || 0) - Number(threads[b]?.created || 0)) || a.localeCompare(b));
    for (const [id, t] of Object.entries(threads)) {
      if (!t) continue;
      const p = t.parent;
      if (!p || !threads[p] || p === id) roots.push(id);
      else { if (!kids.has(p)) kids.set(p, []); kids.get(p).push(id); }
    }
    sortIds(roots);
    if (roots.includes('main')) { roots.splice(roots.indexOf('main'), 1); roots.unshift('main'); }
    for (const list of kids.values()) sortIds(list);
    const out = [], visited = new Set();
    const walk = (id, nearestPinned) => {
      if (visited.has(id)) return;
      visited.add(id);
      const t = threads[id];
      let nextPinned = nearestPinned;
      if (t && pinnedIds.has(id)) {
        const rec = { tid: id, title: t.title || '', ci: Number(t.colorIdx || 0) };
        const pt = t.parent && t.parent !== 'main' && t.parent !== 'doc' ? threads[t.parent] : null;
        if (pt) { rec.p = pt.id; rec.pt = cut(pt.title || 'Branch', 60); }
        if (nearestPinned) rec.pa = nearestPinned;
        out.push(rec);
        nextPinned = id;
      }
      for (const cid of (kids.get(id) || [])) walk(cid, nextPinned);
    };
    for (const r of roots) walk(r, '');
    for (const id of sortIds([...pinnedIds])) if (!visited.has(id)) walk(id, '');
    return out;
  }
  function convSummary(id, c) {
    const st = previewStats(c);
    return {
      _meta: true,
      dropCards: !!c.dropCards,
      id: c.id || id,
      title: c.title,
      updated: c.updated,
      created: c.created,
      pinned: !!c.pinned,
      marked: !!c.marked,
      archived: !!c.archived,
      trashed: c.trashed || 0,
      folder: c.folder || '',
      system: typeof c.system === 'string' ? c.system : '',
      doc: !!c.doc,
      docName: c.doc ? c.doc.name || '' : '',
      asset: (c.doc && c.doc.assetId) || '',
      pins: extractPins(c),
      marks: extractMarks(c),
      msgCount: st.msgCount,
      branchCount: st.branchCount,
      wikiPages: st.wikiPages,
      model: st.model,
      snippet: st.snippet,
      _refs: assetRefs(c),
      _bytes: byteEnc.encode(JSON.stringify(c)).byteLength,
    };
  }
  const publicMeta = ({ _refs, _bytes, ...m }) => m;
  const txConvWrite = async (id, fn) => {
    const d = await db();
    return new Promise((ok, no) => {
      const t = d.transaction('kv', 'readwrite'), s = t.objectStore('kv');
      let out;
      const gr = s.get('convs/' + id);
      gr.onsuccess = () => {
        out = fn(gr.result || null);
        if (out && out.write) {
          s.put(out.write, 'convs/' + id);
          s.put(convSummary(id, out.write), 'meta/convs/' + id);
        }
      };
      t.oncomplete = () => ok(out);
      t.onerror = t.onabort = () => no(t.error || new Error('the demo’s storage refused it'));
    });
  };
  const txDocPatch = async (k, patch) => {
    const d = await db();
    return new Promise((ok, no) => {
      const t = d.transaction('kv', 'readwrite'), s = t.objectStore('kv');
      let found = false;
      const gr = s.get(k);
      gr.onsuccess = () => {
        if (!gr.result) return;
        found = true;
        s.put({ ...gr.result, ...patch }, k);
      };
      t.oncomplete = () => ok(found);
      t.onerror = t.onabort = () => no(t.error || new Error('the demo’s storage refused it'));
    });
  };
  const removeConv = (s, id) => {
    for (const prefix of ['convs/', 'meta/convs/', 'layout/', 'index/', 'share_sync/']) s.delete(prefix + id);
  };
  const delConv = (id) => kv.batch((s) => removeConv(s, id));
  const putFile = (id, rec) => kv.batch((s) => { s.put(rec, 'file/' + id); s.put({ type: rec.type, size: fileBytesOf(rec), at: rec.at || 0 }, 'meta/file/' + id); });
  const delFile = (id) => kv.batch((s) => { s.delete('file/' + id); s.delete('meta/file/' + id); });

  let metaReadyP = null;
  const ensureMeta = () => metaReadyP || (metaReadyP = (async () => {
    if ((await kv.get('metaV')) === META_V) return;
    const d = await db();
    // Backfill meta/convs/ and meta/file/ via cursors so large file payloads are streamed one at a time.
    await new Promise((ok, no) => {
      const t = d.transaction('kv', 'readwrite'), s = t.objectStore('kv');
      const walk = (prefix, onItem, done) => {
        const cur = s.openCursor(IDBKeyRange.bound(prefix, prefix + '\ufffd'));
        cur.onsuccess = () => {
          const c = cur.result;
          if (!c) { done(); return; }
          onItem(String(c.key).slice(prefix.length), c.value);
          c.continue();
        };
      };
      walk('convs/', (id, c) => { if (c) s.put(convSummary(id, c), 'meta/convs/' + id); }, () => {
        walk('file/', (id, f) => { if (f) s.put({ type: f.type, size: fileBytesOf(f), at: f.at || 0 }, 'meta/file/' + id); }, () => {
          s.put(META_V, 'metaV');
        });
      });
      t.oncomplete = () => ok();
      t.onerror = t.onabort = () => no(t.error || new Error('the demo’s storage refused it'));
    });
  })());

  // ---- BYOK key state (private to this closure; never exposed on window or returned by /api/connections) ----
  let keyList = [];              // [{ id, name, key }] decrypted Gemini API keys, kept in memory only
  let activeKeyId = null;        // id of active key in keyList
  let activeKey = null;          // decrypted Gemini API key, kept in memory only
  let keyGen = 0;                // incremented on Lock / Forget / key change to invalidate in-flight runs & caches
  let credOp = 0;                // monotonic credential transition counter so an older Unlock/Connect cannot beat a newer Forget/Lock
  let savedMeta = null;          // { last4 } if an encrypted key exists in IndexedDB ('byok/gemini')
  let savedPass = null;          // in-memory passphrase only while unlocked/saved in this session, so adding/renaming keys re-encrypts
  let pendingAction = null;      // { type: 'unlock'|'lock'|'forget', pass? } coordinated with #connModal
  const enc = new TextEncoder(), dec = new TextDecoder();
  const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]); return btoa(s); };
  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const randKeyId = () => 'k_' + Array.from(crypto.getRandomValues(new Uint8Array(6)), (x) => x.toString(16).padStart(2, '0')).join('');
  const syncActiveKey = () => {
    const cur = keyList.find((x) => x.id === activeKeyId) || keyList[0] || null;
    activeKeyId = cur ? cur.id : null;
    setActiveKey(cur ? cur.key : null);
  };
  const demoRoutes = () => ({
    google: {
      active: activeKeyId ? `gemini:${activeKeyId}` : null,
      options: keyList.map((x) => ({ id: `gemini:${x.id}`, label: `${x.name} · …${x.key.slice(-4)}` })),
    },
  });
  async function persistEncryptedKeys(pass) {
    if (!pass || !keyList.length) return;
    const payload = JSON.stringify({ keys: keyList, active: activeKeyId });
    const encRec = await encryptKey(payload, pass, (activeKey || keyList[0].key).slice(-4));
    await kv.put('byok/gemini', encRec);
    savedMeta = { last4: encRec.last4 };
    savedPass = pass;
  }

  async function deriveAes(passphrase, salt, iter, usage) {
    if (!crypto.subtle) throw new Error('Password encryption needs HTTPS (Web Crypto is unavailable here).');
    const base = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, [usage]);
  }
  async function encryptKey(apiKey, passphrase, last4) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const aes = await deriveAes(passphrase, salt, PBKDF2_ITER, 'encrypt');
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aes, enc.encode(apiKey)));
    return { v: 1, iter: PBKDF2_ITER, salt: b64(salt), iv: b64(iv), ct: b64(ct), last4: last4 || apiKey.slice(-4) };
  }
  async function decryptKey(rec, passphrase) {
    const aes = await deriveAes(passphrase, unb64(rec.salt), rec.iter || PBKDF2_ITER, 'decrypt');
    try {
      const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(rec.iv) }, aes, unb64(rec.ct));
      return dec.decode(pt);
    } catch {
      throw new Error('Wrong password. Try again, or forget the saved key and paste it again.');
    }
  }
  let metaLoaded = null;
  const loadSavedMeta = () => metaLoaded || (metaLoaded = (async () => {
    try { const r = await kv.get('byok/gemini'); savedMeta = r && r.ct ? { last4: r.last4 || '????' } : null; } catch { savedMeta = null; }
    syncDemoUi();
  })());

  // the models this key offers (gemini.mjs's list, cached there per key), none once the key has changed
  async function listGeminiModels(key, gen = keyGen) {
    if (!key || gen !== keyGen) return [];
    const list = await (await shared()).G.listModels(key);
    return gen === keyGen ? list : [];
  }
  const checkGeminiKey = async (key) => (await shared()).G.checkKey(key);

  // ---- built-in conversations, refreshed only when their published content changes ----
  let seeding = null;
  // Older releases recorded every key in the snapshot. Only its conversation IDs
  // establish ownership. Never replay arbitrary keys (prefs, credentials, etc.).
  const sampleIds = keys => new Set((keys || []).filter(k => k.startsWith('convs/')).map(k => k.slice(6)));
  let installed = new Set();
  const seed = () => seeding || (seeding = (async () => {
    const [prior, previous, s] = await Promise.all([
      kv.get('seeded'), kv.get('seededRevisions'),
      realFetch('demo/seed.json', { cache: 'no-cache' }).then(r => r.json()),
    ]);
    // The captured conversations and their files follow s.v. Authored examples can
    // change independently. Older browsers have just the captured version.
    const revisions = s.revisions || {};
    const before = JSON.stringify(previous || {});
    if (prior === s.v && before === JSON.stringify(revisions)) return;
    const ids = sampleIds(Object.keys(s.store));
    if (!ids.size) {
      if (s.v === 0) return; // make_sample.py starts with an empty browser
      throw new Error('empty demo sample');
    }
    for (const id of ids) if (!id || s.store['convs/' + id]?.id !== id) throw new Error('invalid sample ID');
    // Finish all network work first. A failed download must leave the old reading usable.
    const files = new Map();
    const assets = s.files || {};
    if (prior !== s.v) for (const [id, f] of Object.entries(assets)) {
      const res = await realFetch(f.src);
      if (!res.ok) throw new Error('missing demo file');
      files.set(id, { type: f.type, buf: await res.arrayBuffer(), at: 0 });
    }
    // Recheck the installed version under the write lock in case a second tab
    // got there first. add() aborts the whole refresh on any personal ID collision.
    let oldFiles;
    await kv.batch(store => {
      const version = store.get('seeded'), versions = store.get('seededRevisions'), keys = store.get('seededKeys');
      keys.onsuccess = () => {
        if (version.result !== prior || JSON.stringify(versions.result || {}) !== before) return;
        const remove = sampleIds(keys.result), insert = new Set(ids);
        for (const id of ids) {
          if (remove.has(id) && (previous?.[id] ?? prior) === (revisions[id] ?? s.v)) {
            remove.delete(id);
            insert.delete(id);
          }
        }
        if (prior !== s.v) oldFiles = new Set((keys.result || []).filter(k => k.startsWith('file/')).map(k => k.slice(5)));
        for (const id of remove) removeConv(store, id);
        const addCards = () => {
          for (const [key, card] of Object.entries(s.store)) {
            if (key.startsWith('cards/') && key === 'cards/' + card.id && insert.has(card.conv)) store.add(card, key);
          }
        };
        // Adding a new example alone doesn't need to walk the visitor's cards.
        if (!remove.size) addCards();
        else {
          const cards = store.openCursor(IDBKeyRange.bound('cards/', 'cards/\ufffd'));
          cards.onsuccess = () => {
            const row = cards.result;
            if (!row) return addCards();
            if (remove.has(row.value.conv)) row.delete();
            row.continue();
          };
        }
        for (const id of insert) {
          const c = s.store['convs/' + id];
          store.add(c, 'convs/' + id);
          store.add(convSummary(id, c), 'meta/convs/' + id);
          for (const k of ['layout/' + id, 'index/' + id]) if (s.store[k]) store.add(s.store[k], k);
        }
        for (const [id, f] of files) {
          // A personal copy can still be using this PDF or diagram.
          const exists = store.getKey('file/' + id);
          exists.onsuccess = () => {
            if (exists.result) return;
            store.add(f, 'file/' + id);
            store.put({ type: f.type, size: fileBytesOf(f), at: 0 }, 'meta/file/' + id);
          };
        }
        store.put([...ids].map(id => 'convs/' + id).concat(Object.keys(assets).map(id => 'file/' + id)), 'seededKeys');
        store.put(revisions, 'seededRevisions');
        store.put(s.v, 'seeded');
      };
    });
    if (oldFiles?.size) { await ensureMeta(); await sweepFiles(oldFiles); }
  })().catch(e => console.warn('demo: the sample couldn’t be loaded', e)).finally(async () => {
    installed = sampleIds(await kv.get('seededKeys'));
  }));

  // A personal copy has its own ID, independent of the list of replaceable sample keys.
  // As for a recovered conversation, message IDs are local to the copy. Keeping them
  // intact preserves the Wiki, card and document anchors. Shared files stay referenced.
  let client, copying = false;
  const onSample = () => client?.state.conv && !client.state.conv.trashed && installed.has(client.state.conv.id);
  function showCopyActions() {
    for (const el of document.querySelectorAll('#demoNote [data-sample], #demoSide [data-sample]')) el.hidden = !onSample();
  }
  async function copySample() {
    if (!onSample() || copying) return;
    const { app, io, state, streaming } = client;
    const src = state.conv;
    copying = true;
    try {
      await app.flushNow(src);
      if (state.conv !== src || !onSample()) return;
      if (state.dirty || streaming.size) return app.toast('Wait for the sample to finish saving, then try again.');
      const id = 'c' + randHex(12);
      const ui = JSON.parse(JSON.stringify(src.ui));
      const copy = { ...app.contentOf(src), id, title: src.title + ' (copy)', titleKept: true,
        created: Date.now(), updated: Date.now(), rev: 1 };
      delete copy.folder;
      delete copy.archived;
      for (const m of Object.values(copy.msgs)) delete m.run;
      const cards = (await kv.list('cards/')).filter(([, c]) => c.conv === src.id).map(([, c]) =>
        ({ ...c, id: 'k' + randHex(12), conv: id, convTitle: copy.title }));
      // One insert-only transaction. Quota failure or a collision leaves no partial copy.
      const meta = convSummary(id, copy);
      await kv.batch(store => {
        store.add(copy, 'convs/' + id);
        store.add(meta, 'meta/convs/' + id);
        for (const card of cards) store.add(card, 'cards/' + card.id);
      });
      for (const card of cards) app.CARDS.set(card.id, card);
      try {
        await io.layout?.put(id, ui).catch(() => {});
        await app.idxWrite(copy);
        await app.loadList();
        if (state.conv === src && !streaming.size) await app.openConv(id);
      } catch {
        return app.toast('Copy saved. Reload Digress to find it in your library.');
      }
      app.toast('Personal copy saved in this browser. Sample updates won’t replace it.');
    } catch {
      app.toast('Couldn’t make a copy. Check browser storage and try again.');
    } finally { copying = false; }
  }

  // ---- as the real server: files nothing uses go (not ones just uploaded: the page uploads before it saves), and
  // the trash empties after TRASH_DAYS ----
  async function sweepFiles(only) {
    const used = new Set();
    for (const [, m] of await kv.list('meta/convs/')) if (m && Array.isArray(m._refs)) for (const id of m._refs) used.add(id);
    for (const [, d] of await kv.list('cards/')) for (const id of assetRefs(d)) used.add(id);
    for (const [id, f] of await kv.list('meta/file/')) {
      if (only && !only.has(id)) continue;
      if (!used.has(id) && Date.now() - ((f && f.at) || 0) > 10 * 60e3) await delFile(id);
    }
  }
  const TRASH_DAYS = 7;
  let purged = null;
  const purgeTrash = () => purged || (purged = (async () => {
    let n = 0;
    for (const [id, m] of await kv.list('meta/convs/')) if (m && m.trashed && Date.now() - m.trashed > TRASH_DAYS * 864e5) {
      await delConv(id); n++;
      if (m.dropCards) for (const [kid, k] of await kv.list('cards/')) if (k && k.conv === id) await kv.del('cards/' + kid);
    }
    if (n) await sweepFiles();
  })());

  // ---- replies: Gemini (when a key is connected) or demo/replies.js ----
  const runs = new Map();
  let resetting = false;   // "Start over" was pressed
  function setActiveKey(nextKey) {
    keyGen++;
    activeKey = nextKey || null;
    for (const r of [...runs.values()]) { try { r.abort(); } catch { /* ignore */ } }
  }
  function chatDemo(body) {
    const ctrl = new AbortController();
    if (body.chat) runs.set(body.chat, ctrl);
    const quick = /^You (help someone find something|name notes)/.test(body.system || '');
    return new Response(new ReadableStream({
      cancel() { ctrl.abort(); },
      async start(c) {
        const line = (o) => { try { c.enqueue(enc.encode(JSON.stringify(o) + '\n')); } catch { ctrl.abort(); } };
        try {
          const text = window.DemoReplies.reply(body);
          await new Promise((r) => setTimeout(r, quick ? 0 : 350));
          for (const piece of text.match(/[\s\S]{1,9}/g) || []) {
            if (ctrl.signal.aborted) break;
            line({ d: piece });
            if (!quick) await new Promise((r) => setTimeout(r, 12));
          }
          line(ctrl.signal.aborted ? { stopped: 'stop' } : { done: true, model: 'demo', truncated: false });
        } catch (e) { line({ error: 'Demo reply failed: ' + ((e && e.message) || e) }); }
        runs.delete(body.chat); try { c.close(); } catch { /* already cancelled */ }
      },
    }), { headers: { 'content-type': 'application/x-ndjson' } });
  }

  // A reply from Gemini, as the server's handleChat makes one: the model (the default, as the server picks it), the
  // tools' session (doctools.mjs), then gemini.mjs's chat writing NDJSON lines into the response's stream. Stop, a
  // locked or changed key, or the page cancelling the stream all end it the same way.
  async function chatGemini(body) {
    const key = activeKey, gen = keyGen;
    if (!key) return chatDemo(body);
    const { G, D } = await shared();
    const list = await listGeminiModels(key, gen);
    if (gen !== keyGen) return json({ error: 'Gemini key was locked or changed.' }, 401);
    const prefs = (await kv.get('prefs')) || {};
    const model = body.model && body.model !== 'auto' && body.model !== 'demo' ? String(body.model) : G.defaultModel(list, prefs.defaultModel);
    if (!model) return json({ error: 'No Gemini models were returned for this key.' }, 502);
    const id = typeof body.chat === 'string' && /^[a-f0-9]{32}$/.test(body.chat) ? body.chat : randHex(16);
    if (runs.has(id)) return json({ error: 'That reply is already running.' }, 409);
    const session = D.openSession(id, D.pickTools(body.tools));
    const payload = { ...body, model, web: body.web === true, webListed: true, session };
    delete payload.tools; delete payload.chat; delete payload.save;
    return new Promise((resolve) => {
      let c = null, answered = false, closed = false, hb = 0;
      const closers = [];
      const out = (o) => { if (closed || !c) return; try { c.enqueue(enc.encode(JSON.stringify(o) + '\n')); } catch { stop(); } };
      const finish = () => {
        if (closed) return; closed = true; clearInterval(hb);
        if (session) session.close(); runs.delete(id);
        try { if (c) c.close(); } catch { /* cancelled */ }
      };
      const stream = () => { answered = true; resolve(new Response(new ReadableStream({ start(ctl) { c = ctl; }, cancel() { stop(); } }), { headers: { 'content-type': 'application/x-ndjson' } })); };
      const stop = () => {
        if (closed) return;
        for (const f of closers.splice(0)) { try { f(); } catch { /* ignore */ } }
        if (!answered) stream();
        out({ stopped: 'stop' }); finish();
      };
      runs.set(id, { abort: stop });
      const io = {
        onClose: (fn) => closers.push(fn),
        fail: (status, error) => { if (!answered) { answered = true; resolve(json({ error }, status)); } finish(); },
        start: () => { stream(); hb = setInterval(() => out({ hb: 1 }), 15000); return out; },   // heartbeats, as runs.mjs sends
        end: finish,
      };
      G.chat(payload, io, key).then(() => { if (!answered) stop(); }, (e) => {
        console.warn('demo: Gemini reply failed', e);
        if (!answered) { answered = true; resolve(json({ error: 'The demo failed while asking Gemini.' }, 500)); finish(); }
        else { out({ error: 'The demo failed while writing this reply.' }); finish(); }
      });
    });
  }

  function connectionPayload() {
    const cur = keyList.find((x) => x.id === activeKeyId) || keyList[0] || null;
    return {
      providers: [
        {
          id: 'gemini',
          name: 'Google Gemini',
          kind: 'key',
          family: 'google',
          on: !!activeKey,
          from: activeKey ? 'app' : undefined,
          last4: activeKey ? activeKey.slice(-4) : undefined,
          keyName: cur ? cur.name : undefined,
          keys: keyList.map((x) => ({ id: x.id, name: x.name, last4: x.key.slice(-4), active: x.id === activeKeyId })),
        },
      ],
      routes: demoRoutes(),
    };
  }

  // ---- intercept /api/* ----
  window.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url, location.href);
    if (url.origin !== location.origin || !url.pathname.startsWith(API)) return realFetch(input, init);
    await seed().catch((e) => console.warn('demo: the sample couldn’t be loaded', e));
    await ensureMeta().catch((e) => console.warn('demo: indexing metadata', e));
    await loadSavedMeta();
    await purgeTrash().catch((e) => console.warn('demo: emptying the trash', e));
    const method = (init.method || 'GET').toUpperCase();
    if (resetting && method !== 'GET') return json({ error: 'Starting over' }, 503);
    const p = url.pathname.slice(API.length).split('/').filter(Boolean).map(decodeURIComponent);
    const body = async () => JSON.parse(init.body);

    if (p[0] === 'health') {
      const on = !!activeKey;
      return json({ app: 'digress', demo: true, sharing: { publish: false }, remoteImages: false, maxUploadBytes: MAX_UPLOAD, llm: true, provider: on ? 'gemini' : 'demo', providers: on ? ['gemini'] : ['demo'], web: on, tools: on, why: '' });
    }
    if (p[0] === 'share') return json({ error: 'Hosted sharing is disabled.' }, 503);
    if (p[0] === 'models') {
      if (!activeKey) return json({ models: [['demo', 'Demo replies']], efforts: { demo: [] }, defaultLabel: 'Demo replies', default: 'demo', chosen: 'auto', routes: demoRoutes(), webModels: [] });
      const list = await listGeminiModels(activeKey);
      const prefs = (await kv.get('prefs')) || {};
      if (!list.length) return json({ models: [['demo', 'Demo replies']], efforts: { demo: [] }, defaultLabel: 'Demo replies', default: 'demo', chosen: 'auto', routes: demoRoutes(), webModels: [] });
      const { G } = await shared();
      const defId = G.defaultModel(list, prefs.defaultModel), chosen = prefs.defaultModel && prefs.defaultModel !== 'auto' && defId === prefs.defaultModel ? defId : 'auto';
      const efforts = Object.fromEntries(list.map(([id]) => [id, G.efforts(id)]));
      return json({ models: list, efforts, defaultLabel: (list.find(([x]) => x === defId) || [defId, defId])[1], default: defId, chosen, routes: demoRoutes(), webModels: list.map(([id]) => id) });
    }
    if (p[0] === 'prefs') {
      if (method === 'PUT') {
        const d = await body(), cur = (await kv.get('prefs')) || {};
        const next = { ...cur };
        if ('defaultModel' in d) next.defaultModel = d.defaultModel || 'auto';
        if (d.routes && typeof d.routes.google === 'string' && d.routes.google.startsWith('gemini:')) {
          const kid = d.routes.google.slice(7);
          if (keyList.some((x) => x.id === kid)) {
            activeKeyId = kid;
            syncActiveKey();
            if (savedPass) await persistEncryptedKeys(savedPass).catch(() => {});
          }
        }
        await kv.put('prefs', next);
        return json(next);
      }
      const cur = (await kv.get('prefs')) || {};
      return json({ defaultModel: cur.defaultModel || 'auto' });
    }
    if (p[0] === 'connections') {
      if (method === 'GET') return json(connectionPayload());
      if (p[1] !== 'gemini') return json({ error: 'Only Google Gemini is supported in the browser demo.' }, 404);
      if (method === 'PATCH') {
        const d = await body() || {}, kid = String(d.keyId || '');
        const item = keyList.find((x) => x.id === kid);
        if (!item) return json({ error: 'Key not found.' }, 404);
        if (typeof d.name === 'string') item.name = d.name.trim().slice(0, 40) || item.name;
        if (d.active) { activeKeyId = kid; syncActiveKey(); }
        if (savedPass) await persistEncryptedKeys(savedPass).catch(() => {});
        syncDemoUi();
        return json(connectionPayload());
      }
      if (method === 'PUT') {
        const op = ++credOp;
        const act = pendingAction; pendingAction = null;
        if (act && act.type === 'unlock') {
          const rec = await kv.get('byok/gemini');
          if (op !== credOp) return json(connectionPayload());
          if (!rec || !rec.ct) return json({ error: 'No saved key found in this browser.' }, 404);
          let raw;
          try { raw = await decryptKey(rec, act.pass); } catch (e) { return json({ error: e.message }, 400); }
          if (op !== credOp) return json(connectionPayload());
          let parsed = null;
          try { const j = JSON.parse(raw); if (j && Array.isArray(j.keys) && j.keys.length) parsed = j; } catch { /* legacy single key */ }
          const nextList = parsed ? parsed.keys : [{ id: 'default', name: 'Default', key: raw }];
          const nextAct = parsed && nextList.some((x) => x.id === parsed.active) ? parsed.active : nextList[0].id;
          const actKey = (nextList.find((x) => x.id === nextAct) || nextList[0]).key;
          const chk = await checkGeminiKey(actKey);
          if (op !== credOp) return json(connectionPayload());
          if (!chk.ok) return json({ error: chk.error }, 400);
          keyList = nextList; activeKeyId = nextAct; savedPass = act.pass;
          syncActiveKey();
          dismissDemoNote(); syncDemoUi();
          return json(connectionPayload());
        }
        const d = await body(), key = String((d && d.key) || '').trim();
        const name = String((d && d.name) || '').trim().slice(0, 40) || (keyList.length ? `Key ${keyList.length + 1}` : 'Default');
        if (!key) return json({ error: 'Paste a Gemini API key first.' }, 400);
        // read optional "Remember with password" controls from the modal
        const rem = document.querySelector('#connModal .demo-rem-cb');
        const passIn = document.querySelector('#connModal .demo-rem-pass');
        const wantSave = !!(rem && rem.checked), pass = (passIn && passIn.value) || savedPass || '';
        if (wantSave && pass.length < 4) return json({ error: 'Choose a password of at least 4 characters to encrypt the saved key (or uncheck Remember for session-only).' }, 400);
        const chk = await checkGeminiKey(key);
        if (op !== credOp) return json(connectionPayload());
        if (!chk.ok) return json({ error: chk.error }, 400);
        const kid = randKeyId();
        keyList = [...keyList, { id: kid, name, key }];
        activeKeyId = kid;
        if (wantSave || savedPass) {
          try {
            await persistEncryptedKeys(pass);
            if (op !== credOp) { await kv.del('byok/gemini'); savedMeta = null; savedPass = null; return json(connectionPayload()); }
            if (passIn) passIn.value = '';
          } catch (e) { return json({ error: (e && e.message) || 'Could not encrypt key.' }, 400); }
        } else {
          await kv.del('byok/gemini'); savedMeta = null;
        }
        if (op !== credOp) return json(connectionPayload());
        syncActiveKey();
        dismissDemoNote(); syncDemoUi();
        return json(connectionPayload());
      }
      if (method === 'DELETE') {
        credOp++;
        const act = pendingAction; pendingAction = null;
        const kid = url.searchParams.get('keyId') || '';
        if (kid && (!act || act.type !== 'lock')) {
          keyList = keyList.filter((x) => x.id !== kid);
          if (keyList.length) {
            if (!keyList.some((x) => x.id === activeKeyId)) activeKeyId = keyList[0].id;
            syncActiveKey();
            if (savedPass) await persistEncryptedKeys(savedPass).catch(() => {});
            syncDemoUi();
            return json(connectionPayload());
          }
        }
        keyList = []; activeKeyId = null; savedPass = null;
        setActiveKey(null);
        if (!act || act.type !== 'lock') {
          await kv.del('byok/gemini'); savedMeta = null;
        }
        syncDemoUi();
        return json(connectionPayload());
      }
      return json({ error: 'Method not allowed' }, 405);
    }
    if (p[0] === 'guide') return realFetch('demo/guide.json');
    if (p[0] === 'tools') return realFetch('demo/tools.json');
    if (p[0] === 'chat') {
      if (p[1] === 'stop') { const r = runs.get((await body()).chat); if (r) r.abort(); return json({ ok: true }); }
      if (p[1] === 'runs' && method === 'GET') {
        const raw = (url.searchParams.get('checks') || '').trim();
        const statuses = {};
        if (raw) {
          for (const tok of raw.split(',').slice(0, 40)) {
            const [cid, mid, runId = ''] = tok.split(':');
            if (!cid || !mid) continue;
            const key = `${cid}:${mid}`;
            if (runId && runs.has(runId)) { statuses[key] = 'running'; continue; }
            const d = await kv.get('convs/' + cid);
            const m = d && d.msgs && d.msgs[mid];
            statuses[key] = !m ? 'gone' : (!m.run && !m.pending ? (m.error ? 'error' : 'done') : 'gone');
          }
        }
        return json({ statuses, active: [] });
      }
      if (p[1] === 'run') return json({ error: 'Not found' }, 404);   // replies here never outlive the page
      if (p[1] === 'tool') {
        const r = (await shared()).D.deliverResult(await body());   // as the server's /api/chat/tool: checked the same way
        return r.status === 200 ? json({ ok: true }) : json({ error: r.error }, r.status);
      }
      const b = await body();
      // checked as the server checks it (normalizeMessages): anything not understood is refused, never dropped
      let msgs; try { msgs = (await shared()).C.normalizeMessages(b && b.messages); } catch (e) { return json({ error: e.message }, e.status || 400); }
      return activeKey ? chatGemini({ ...b, messages: msgs }) : chatDemo(b);
    }
    if (p[0] === 'fetch-doc') return json({ error: 'The browser demo can’t fetch web links (CORS). Upload a PDF, Markdown or text file, or paste text instead.' }, 502);
    if (p[0] === 'fetch-x') return json({ error: 'The browser demo can’t fetch posts from X (CORS). Run your own Digress server to clip links from mobile.' }, 502);
    if (p[0] === 'layout') {
      const k = 'layout/' + p[1], d = (await kv.get(k)) || { devices: {} };
      if (method === 'GET') return json(d);
      d.devices[url.searchParams.get('device')] = { ui: await body(), at: Date.now() }; await kv.put(k, d); return json({ ok: true });
    }
    if (p[0] === 'store') {
      const coll = p[1], id = p[2], k = coll + '/' + id;
      if (!id) {
        if (coll === 'convs' && url.searchParams.has('meta')) {
          const rows = await kv.list('meta/convs/');
          return json(rows.map(([i, m]) => ({ id: i, data: publicMeta(m) })));
        }
        const rows = await kv.list(coll + '/');
        return json(rows.map(([i, data]) => ({ id: i, data })));
      }
      if (method === 'GET') {
        const cur = await kv.get(k);
        return cur ? json(url.searchParams.has('rev') ? { rev: cur.rev || 0 } : cur) : json({ error: 'Not found' }, 404);
      }
      if (method === 'PUT') {
        const d = await body();
        if (coll !== 'convs') { await kv.put(k, d); return json({ ok: true }); }
        const base = new Headers(init.headers || {}).get('x-base-rev');   // versions, as the real server
        const res = await txConvWrite(id, (cur) => {
          if (base !== null && !cur && Number(base) > 0) return { status: 410, body: { error: 'deleted' } };
          if (base !== null && cur && (cur.rev || 0) !== Number(base)) return { status: 409, body: { error: 'Changed elsewhere', current: cur } };
          if (base !== null && cur && cur.msgs && d && d.msgs) {
            for (const [mid, prev] of Object.entries(cur.msgs)) {
              const next = d.msgs[mid];
              if (prev && next && (prev.role === 'assistant' || prev.role === 'note') && !prev.run && !prev.error && !prev.cut && String(prev.content || '').trim() && next.run) {
                return { status: 409, body: { error: 'Changed elsewhere', current: cur } };
              }
            }
          }
          d.rev = (cur ? cur.rev || 0 : 0) + 1;
          return { write: d, status: 200, body: { ok: true, rev: d.rev } };
        });
        return json(res.body, res.status);
      }
      if (method === 'PATCH') {
        const patch = await body();
        if (coll !== 'convs') {
          const ok = await txDocPatch(k, patch);
          return ok ? json({ ok: true }) : json({ error: 'Not found' }, 404);
        }
        const res = await txConvWrite(id, (cur) => {
          if (!cur) return { status: 404, body: { error: 'Not found' } };
          const next = { ...cur, ...patch, rev: (cur.rev || 0) + 1 };
          return { write: next, status: 200, body: { ok: true, rev: next.rev } };
        });
        return json(res.body, res.status);
      }
      if (method === 'DELETE') {
        if (coll === 'convs') { await delConv(id); await sweepFiles(); } else await kv.del(k);
        return json({ ok: true });
      }
    }
    if (p[0] === 'storage' && p.length === 1) {
      if (method !== 'GET') return json({ error: 'Method not allowed' }, 405);
      const convRows = await kv.list('meta/convs/');
      const fileRows = await kv.list('meta/file/');
      const fileMap = new Map();
      for (const [id, m] of fileRows) if (m) fileMap.set(id, { id, type: String(m.type || ''), bytes: Number(m.size || 0), at: Number(m.at || 0) });
      const assetConvs = new Map(), assetDocName = new Map();
      for (const [id, m] of convRows) {
        if (!m) continue;
        if (m.asset && m.docName && !assetDocName.has(m.asset)) assetDocName.set(m.asset, m.docName);
        for (const a of (m._refs || [])) {
          if (!assetConvs.has(a)) assetConvs.set(a, []);
          assetConvs.get(a).push({ id: m.id || id, title: m.title || '', trashed: Number(m.trashed || 0), updated: Number(m.updated || 0) });
        }
      }
      let convBytes = 0;
      const convs = convRows.filter(([, m]) => m).map(([id, m]) => {
        const chatBytes = Number(m._bytes || 0);
        convBytes += chatBytes;
        let exclusiveFileBytes = 0, sharedFileBytes = 0, fileCount = 0;
        for (const a of (m._refs || [])) {
          const f = fileMap.get(a);
          if (!f) continue;
          fileCount++;
          if ((assetConvs.get(a) || []).length > 1) sharedFileBytes += f.bytes;
          else exclusiveFileBytes += f.bytes;
        }
        return {
          id: m.id || id, title: m.title || '', updated: Number(m.updated || 0), trashed: Number(m.trashed || 0),
          archived: !!m.archived, folder: m.folder || '', docName: m.docName || '', docAsset: m.asset || '',
          chatBytes, exclusiveFileBytes, sharedFileBytes, totalBytes: chatBytes + exclusiveFileBytes + sharedFileBytes, fileCount,
        };
      }).sort((a, b) => (b.totalBytes - a.totalBytes) || (b.updated - a.updated));
      let fileBytes = 0, unreferencedFileBytes = 0;
      const files = [];
      for (const f of fileMap.values()) {
        fileBytes += f.bytes;
        const refs = assetConvs.get(f.id) || [];
        if (!refs.length) { unreferencedFileBytes += f.bytes; continue; }
        const name = assetDocName.get(f.id) || '';
        const kind = name || f.type === 'application/pdf' || f.type.startsWith('text/') ? 'doc'
          : f.type.startsWith('image/') ? 'image' : 'file';
        const updated = refs.reduce((m, r) => Math.max(m, r.updated || 0), f.at || 0);
        files.push({ id: f.id, type: f.type, bytes: f.bytes, updated, name, kind, convs: refs.map(({ id, title, trashed }) => ({ id, title, trashed })) });
      }
      files.sort((a, b) => b.bytes - a.bytes);
      return json({ totalBytes: convBytes + fileBytes, convBytes, fileBytes, unreferencedFileBytes, convs, files });
    }
    if (p[0] === 'links' && p.length === 2) {
      if (method !== 'GET') return json({ error: 'Method not allowed' }, 405);
      const targetId = decodeURIComponent(p[1]);
      let extractConvLinks = null;
      try { ({ extractConvLinks } = await import(new URL('../js/text.js', here).href)); } catch { /* ignore */ }
      if (!extractConvLinks) return json({ incoming: [] });
      const rows = await kv.list('convs/');
      const incoming = [];
      for (const [id, c] of rows) {
        if (!c || c.trashed || id === targetId) continue;
        for (const l of extractConvLinks(c.id ? c : { ...c, id }, { externalOnly: true })) {
          if (l.toCid !== targetId) continue;
          incoming.push({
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
      incoming.sort((a, b) => (b.ts - a.ts) || (b.fromConvUpdated - a.fromConvUpdated));
      return json({ incoming: incoming.slice(0, 200) });
    }
    if (p[0] === 'files') {
      if (method === 'POST') {
        const buf = await new Response(init.body).arrayBuffer();
        if (buf.byteLength > MAX_UPLOAD) return json({ error: 'That is too large.' }, 413);
        const id = randHex(16);
        await putFile(id, { type: url.searchParams.get('type') || 'application/octet-stream', buf, at: Date.now() });
        return json({ id });
      }
      if (method === 'DELETE') { await delFile(p[1]); return json({ ok: true }); }
      const f = await kv.get('file/' + p[1]);
      return f ? new Response(f.buf || f.blob, { headers: { 'content-type': f.type } }) : json({ error: 'Not found' }, 404);
    }
    return json({ error: 'Not found' }, 404);
  };

  // ---- Connections modal enhancements: password encryption, unlock/lock, and clear privacy/security/MIT notice ----
  const DEMO_CSS = `#demoNote{position:fixed;left:12px;bottom:12px;z-index:60;max-width:345px;background:var(--panel);border:1px solid var(--line2);border-radius:10px;box-shadow:var(--shadow);padding:9px 30px 9px 12px;font:12.5px/1.45 var(--sans,system-ui);color:var(--muted)}
#demoNote b{color:var(--ink)}#demoNote a,#demoNote button.lk{color:var(--accent);background:none;border:0;padding:0;font:inherit;cursor:pointer;text-decoration:underline}
#demoNote .x{position:absolute;right:6px;top:5px;border:0;background:none;color:var(--faint);font-size:15px;cursor:pointer;padding:2px 5px}
#demoNote.small{padding:4px 10px;max-width:none}#demoNote.small .full,#demoNote:not(.small) .short{display:none}
#demoNote.hidden{display:none}
#demoNote{cursor:grab;touch-action:none;user-select:none;-webkit-user-select:none}#demoNote.dragging{cursor:grabbing;opacity:.92}#demoNote a,#demoNote button{cursor:pointer}
#demoSide{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:8px;padding:7px 8px;border:1px solid var(--line);border-radius:8px;background:var(--panel);font:12px/1.3 var(--sans,system-ui);color:var(--muted)}
#demoSide button{border:1px solid var(--line2);background:none;color:var(--ink);border-radius:6px;padding:3px 7px;font:inherit;cursor:pointer}
#demoSide button:hover{border-color:var(--accent);color:var(--accent)}
#demoSide .ds-main{font-weight:600;margin-right:auto;border-color:transparent;padding-left:2px;color:var(--muted)}
#demoSide .ds-main:hover{color:var(--ink);border-color:transparent}
#demoSide .ds-on{color:var(--accent)}
#demoSide a{color:var(--ink);text-decoration:none;padding:4px 2px}
#demoSide a:hover{text-decoration:underline}
#demoNote [data-sample],#demoSide [data-sample]{display:block;flex-basis:100%;margin-top:4px}
#demoNote [data-sample][hidden],#demoSide [data-sample][hidden]{display:none}
#demoSide [data-sample]{background:var(--panel-2);padding:6px}
#demoNote .demo-heading,#demoNote .demo-links,#demoNote [data-sample]{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
#demoNote .demo-heading{margin-bottom:5px}
#demoNote .demo-heading a{font-weight:550}
#demoNote .demo-links{margin-top:7px}
#demoNote .demo-links a{margin-right:auto}
#demoNote .demo-links button,#demoNote .demo-links a{color:var(--muted);text-decoration:none}
#demoNote .demo-links button:hover,#demoNote .demo-links a:hover{color:var(--ink);text-decoration:underline}
#demoNote [data-sample]{margin-top:8px;gap:7px}
#demoNote [data-sample] button{padding:5px 10px;background:var(--ink);color:var(--panel);border-radius:7px;text-decoration:none;font-weight:550}
#demoNote.small .short{display:flex;align-items:center;gap:12px}
#demoNote .short [data-sample]{flex-basis:auto;margin:0;font-weight:550}
@media (max-width:760px){
  /* The drawer sits above the note. On first visit the compact row has its own
     space below the top bar, clear of New chat, pane titles and PDF controls. */
  body{--demo-row:38px}
  #demoNote{bottom:auto;top:52px;left:8px;right:8px;max-width:none;z-index:30}
  #app.zen ~ #demoNote{display:none}
  #demoNote.small{inset:48px 0 auto!important;height:var(--demo-row);padding:0 12px;box-shadow:none;border:0;border-bottom:1px solid var(--line);border-radius:0;cursor:default;touch-action:auto}
  #demoNote.small .short{height:100%;justify-content:space-between;gap:6px}
  #demoNote.small .short :is(a,button):not([hidden]){display:inline-flex;align-items:center;min-height:36px;text-decoration:none}
  #demoNote.small .short button[data-demo=open]{color:var(--ink);font-weight:600}
  #demoNote.small .short button[data-demo=dismiss]{color:var(--muted)}
  body:has(> #demoNote.small:not(.hidden)) #app:not(.zen) #stage{margin-top:var(--demo-row)}
}
.demo-byok-box{margin-top:8px;padding:8px 10px;border:1px solid var(--line);border-radius:8px;background:var(--bg);font:12px/1.45 var(--sans,system-ui);color:var(--muted)}
.demo-byok-box b{color:var(--ink)}
.demo-byok-box ul{margin:4px 0 0;padding-left:16px}
.demo-byok-box li{margin:2px 0}
.demo-rem{margin-top:8px;display:flex;flex-direction:column;gap:6px;font:12px/1.4 var(--sans,system-ui);color:var(--muted)}
.demo-rem label{display:flex;align-items:center;gap:6px;cursor:pointer;color:var(--ink)}
.demo-rem-pass{padding:6px 8px;border:1px solid var(--line2);border-radius:6px;background:var(--bg);color:var(--ink);font:inherit;max-width:290px}
.demo-unlock{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-top:8px;padding-top:8px;border-top:1px solid var(--line)}
.demo-unlock input{flex:1;min-width:170px;padding:6px 8px;border:1px solid var(--line2);border-radius:6px;background:var(--bg);color:var(--ink);font:inherit}
.demo-sep{margin-top:8px;font:11.5px/1.3 var(--sans,system-ui);color:var(--faint)}`;

  function openConnectionsUi() {
    const pick = document.getElementById('mPick');
    if (!pick) return;
    pick.click();
    const btn = document.querySelector('.mmenu [data-conn]');
    if (btn) btn.click();
  }

  async function doReset() {
    if (!confirm('Start the demo over? This clears all conversations in this browser’s demo, including your personal copies, cards, files and saved API keys. Only the built-in samples will come back.')) return;
    resetting = true;
    activeKey = null; savedMeta = null;
    await kv.clear();
    try { localStorage.clear(); } catch { /* no storage */ }
    location.replace(location.href.split('#')[0]);
  }

  function enhanceConnectionsModal(modal) {
    const row = modal.querySelector('.cnrow[data-cid=gemini]');
    if (!row || row.dataset.demoEnhanced) return;
    row.dataset.demoEnhanced = '1';

    const state = row.querySelector('.cnstate');
    const note = row.querySelector('.cnnote');
    const act = row.querySelector('.cnact');

    if (activeKey && state) {
      state.textContent = `Connected · key ending …${activeKey.slice(-4)} (${savedMeta ? 'encrypted in this browser' : 'this tab only'})`;
    } else if (!activeKey && savedMeta && state) {
      state.textContent = `Locked · saved key ending …${savedMeta.last4}`;
    }

    if (note) {
      note.innerHTML = 'Calls Google’s Gemini API <b>directly from your browser</b> — there is no Digress server here, so your key, prompts, and documents never pass through us.';
      const box = document.createElement('div');
      box.className = 'demo-byok-box';
      box.innerHTML = '<b>Privacy, security &amp; terms</b><ul>'
        + '<li><b>Direct to Google:</b> requests go straight to <code>generativelanguage.googleapis.com</code>. Conversations and files stay in this browser’s IndexedDB.</li>'
        + '<li><b>Billing &amp; free tier:</b> you pay Google directly (set a low monthly spend limit and restrict the key to the Gemini API in AI Studio). On Google’s free tier, Google may use what you send to improve its products and web search isn’t included.</li>'
        + '<li><b>Security &amp; warranty:</b> open-source under the MIT License, provided “as is” without warranty. Browser extensions with page access or shared devices can still read an active key — self-host Digress for full local isolation.</li>'
        + '</ul>';
      note.after(box);
    }

    if (activeKey && act && savedMeta) {
      const lockBtn = document.createElement('button');
      lockBtn.type = 'button'; lockBtn.className = 'mbtn'; lockBtn.textContent = 'Lock now';
      lockBtn.title = 'Clear the decrypted key from memory (keeps the password-encrypted copy in this browser)';
      lockBtn.addEventListener('click', () => {
        pendingAction = { type: 'lock' };
        const rm = row.querySelector('[data-cx=remove]');
        if (rm) rm.click();
      });
      act.appendChild(lockBtn);
    }

    if (!activeKey && act) {
      // Hidden remove trigger for "Forget saved key" so web/index.html refreshes cleanly
      const hiddenRm = document.createElement('button');
      hiddenRm.type = 'button'; hiddenRm.dataset.cx = 'remove'; hiddenRm.dataset.cid = 'gemini'; hiddenRm.style.display = 'none';
      act.appendChild(hiddenRm);

      if (savedMeta) {
        const un = document.createElement('div');
        un.className = 'demo-unlock';
        un.innerHTML = `<input type="password" class="demo-unlock-pass" placeholder="Password to unlock key …${savedMeta.last4}" autocomplete="current-password">`
          + '<button type="button" class="mbtn primary" data-demo-unlock="1">Unlock</button>'
          + '<button type="button" class="mbtn" data-demo-forget="1">Forget saved key</button>';
        const doUnlock = () => {
          const inp = un.querySelector('.demo-unlock-pass');
          const pass = inp.value;
          if (!pass) { inp.focus(); return; }
          inp.value = '';
          pendingAction = { type: 'unlock', pass };
          const keyIn = act.querySelector('.cnkey'), addBtn = act.querySelector('[data-cx=add]');
          if (keyIn && addBtn) { keyIn.value = '__unlock__'; addBtn.click(); keyIn.value = ''; }
        };
        un.querySelector('[data-demo-unlock]').addEventListener('click', doUnlock);
        un.querySelector('.demo-unlock-pass').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doUnlock(); } });
        un.querySelector('[data-demo-forget]').addEventListener('click', () => {
          pendingAction = { type: 'forget' };
          hiddenRm.click();
        });
        act.before(un);
        const sep = document.createElement('div');
        sep.className = 'demo-sep';
        sep.textContent = 'Or paste a different Gemini API key:';
        act.before(sep);
      }

      const rem = document.createElement('div');
      rem.className = 'demo-rem';
      rem.innerHTML = '<label><input type="checkbox" class="demo-rem-cb"> Remember in this browser (encrypted with a password)</label>'
        + '<input type="password" class="demo-rem-pass" style="display:none" placeholder="Choose a password (min 4 chars)" autocomplete="new-password">'
        + '<span class="demo-rem-hint">Session only by default: kept in memory and cleared when you close or reload this tab.</span>';
      const cb = rem.querySelector('.demo-rem-cb'), pIn = rem.querySelector('.demo-rem-pass'), hint = rem.querySelector('.demo-rem-hint');
      cb.addEventListener('change', () => {
        pIn.style.display = cb.checked ? '' : 'none';
        hint.textContent = cb.checked
          ? 'Encrypted with PBKDF2-SHA256 + AES-256-GCM before saving. Your password is never stored.'
          : 'Session only by default: kept in memory and cleared when you close or reload this tab.';
        if (cb.checked) pIn.focus(); else pIn.value = '';
      });
      pIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); const b = act.querySelector('[data-cx=add]'); if (b) b.click(); } });
      act.after(rem);
    }
  }

  // ---- floating demo note (dismissible) + sidebar Demo bar ----
  let noteEl = null, sideEl = null;
  const HIDDEN_KEY = 'digress:demo-note-hidden';
  function isNoteHidden() { try { return localStorage.getItem(HIDDEN_KEY) === '1'; } catch { return false; } }
  function setNoteHidden(hide) {
    try { if (hide) localStorage.setItem(HIDDEN_KEY, '1'); else localStorage.removeItem(HIDDEN_KEY); } catch { /* no storage */ }
    if (noteEl) noteEl.classList.toggle('hidden', hide);
    syncDemoUi();
  }
  function dismissDemoNote() { setNoteHidden(true); }

  function syncDemoUi() {
    if (sideEl) {
      const m = sideEl.querySelector('.ds-main'), k = sideEl.querySelector('[data-demo=conn]');
      if (m) m.setAttribute('aria-expanded', String(!noteEl?.classList.contains('hidden')));
      if (k) {
        k.classList.toggle('ds-on', !!activeKey);
        k.textContent = activeKey ? `Gemini …${activeKey.slice(-4)}` : (savedMeta ? 'Unlock key' : 'API key');
      }
    }
    demoTitle();
  }

  function mountUi() {
    const st = document.createElement('style'); st.textContent = DEMO_CSS; document.head.appendChild(st);

    // Floating demo note (can be minimized on phones, dragged anywhere, or hidden completely into the sidebar)
    const n = document.createElement('div'); n.id = 'demoNote'; noteEl = n;
    n.title = 'Drag to move it out of the way';
    n.innerHTML = `<div class="full"><div class="demo-heading"><b>This is a demo of Digress.</b><a href="tour.html" target="_blank" rel="noopener noreferrer">Take the tour ↗</a></div>
Try prepared replies or <button class="lk" data-demo="conn">use your Gemini key</button> to ask Google directly. Chats are saved in this browser.
<span data-sample hidden><button class="lk" data-demo="copy">Make a copy</button>Keep edits when samples change.</span>
<div class="demo-links"><a href="https://github.com/NeejWeej/digress#readme" target="_blank" rel="noopener noreferrer">Get Digress ↗</a><button class="lk" data-demo="reset">Start over…</button><button class="lk" data-demo="dismiss" title="Hide this floating box (you can bring it back from the sidebar)">Hide</button></div></div>
<div class="short"><button class="lk" data-demo="open">Demo ▾</button><a href="tour.html" target="_blank" rel="noopener noreferrer">Tour ↗</a><button class="lk" data-sample hidden data-demo="copy">Make a copy</button><button class="lk" data-demo="dismiss" title="Hide this floating box (you can bring it back from the sidebar)">Hide</button></div><button class="x full" data-demo="hide" title="Make this smaller">×</button>`;
    const narrow = matchMedia('(max-width:760px)');
    let size;
    try { size = sessionStorage.getItem('digress:demo-note'); } catch { /* no storage */ }
    const fitNote = () => n.classList.toggle('small', size ? size === 'small' : narrow.matches);
    fitNote();
    narrow.addEventListener('change', fitNote);
    n.classList.toggle('hidden', isNoteHidden());
    n.addEventListener('click', async (e) => {
      const a = e.target.closest('[data-demo]'); if (!a) return;
      if (a.dataset.demo === 'reset') return doReset();
      if (a.dataset.demo === 'copy') return copySample();
      if (a.dataset.demo === 'conn') return openConnectionsUi();
      if (a.dataset.demo === 'dismiss') return setNoteHidden(true);
      size = a.dataset.demo === 'hide' ? 'small' : 'big';
      fitNote();
      try { sessionStorage.setItem('digress:demo-note', size); } catch { /* no storage */ }
    });
    const KEY = 'digress:demo-note-at', clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const place = (x, y) => {
      const r = n.getBoundingClientRect();
      x = clamp(x, 4, innerWidth - r.width - 4); y = clamp(y, 4, innerHeight - r.height - 4);
      Object.assign(n.style, { left: x + 'px', top: y + 'px', right: 'auto', bottom: 'auto' }); return [x, y];
    };
    let drag = null, at = null;
    n.addEventListener('pointerdown', (e) => {
      if (e.button || e.target.closest('a,button') || (narrow.matches && n.classList.contains('small'))) return;
      const r = n.getBoundingClientRect(); drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
      n.setPointerCapture(e.pointerId); n.classList.add('dragging'); e.preventDefault();
    });
    n.addEventListener('pointermove', (e) => { if (drag) at = place(e.clientX - drag.dx, e.clientY - drag.dy); });
    const end = () => {
      if (!drag) return; drag = null; n.classList.remove('dragging');
      if (at) try { sessionStorage.setItem(KEY, JSON.stringify(at)); } catch { /* no storage */ }
    };
    n.addEventListener('pointerup', end); n.addEventListener('pointercancel', end);
    document.body.appendChild(n);
    try { const s = JSON.parse(sessionStorage.getItem(KEY) || 'null'); if (s) at = place(s[0], s[1]); } catch { /* no storage */ }
    addEventListener('resize', () => { if (at && !n.classList.contains('hidden')) at = place(at[0], at[1]); });

    // Compact sidebar bar (always accessible, never hovers over your panes)
    const side = document.getElementById('side');
    if (side) {
      const bar = document.createElement('div'); bar.id = 'demoSide'; sideEl = bar;
      bar.innerHTML = '<button type="button" class="ds-main" data-demo="toggle-note" title="Show or hide the floating demo note" aria-controls="demoNote">Demo</button>'
        + '<a href="tour.html" target="_blank" rel="noopener noreferrer">Tour ↗</a>'
        + '<button type="button" data-demo="conn" title="Connect or manage your Google Gemini API key (runs directly in your browser)">API key</button>'
        + '<button type="button" data-demo="reset" title="Clear this browser’s data and bring back the sample">Start over</button>'
        + '<button type="button" data-sample hidden data-demo="copy" title="Keep a personal copy outside Demo conversations">Make a copy</button>';
      bar.addEventListener('click', (e) => {
        const a = e.target.closest('[data-demo]'); if (!a) return;
        if (a.dataset.demo === 'reset') return doReset();
        if (a.dataset.demo === 'copy') return copySample();
        if (a.dataset.demo === 'conn') return openConnectionsUi();
        if (a.dataset.demo === 'toggle-note') {
          const nowHidden = noteEl && noteEl.classList.contains('hidden');
          setNoteHidden(!nowHidden);
          if (nowHidden && noteEl) {
            noteEl.classList.remove('small');
            document.querySelector('#app.sideopen #tSide')?.click();
          }
        }
      });
      side.appendChild(bar);
    }

    // The real app has loaded by DOMContentLoaded. Observe title redraws, including
    // navigation between two conversations with the same title. Never identify one by text.
    import(new URL('../js/state.js', here).href).then(mod => {
      client = mod;
      new MutationObserver(showCopyActions).observe(document.getElementById('cTitle'), { childList: true });
      showCopyActions();
    });

    // Watch #connModal (created by web/index.html) and enhance Gemini's row with browser-BYOK controls & notices
    const attachConn = (m) => {
      if (!m || m.dataset.demoWatched) return;
      m.dataset.demoWatched = '1';
      enhanceConnectionsModal(m);
      new MutationObserver(() => enhanceConnectionsModal(m)).observe(m, { childList: true, subtree: true });
    };
    const existing = document.getElementById('connModal');
    if (existing) attachConn(existing);
    else {
      const bo = new MutationObserver(() => {
        const m = document.getElementById('connModal');
        if (m) { attachConn(m); bo.disconnect(); }
      });
      bo.observe(document.body, { childList: true });
    }

    loadSavedMeta();
    syncDemoUi();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountUi); else mountUi();

  // the tab always says it's the demo, with a Gemini key connected too (it's still this site, its storage, its limits)
  const demoTitle = () => { if (!document.title.startsWith('Demo · ')) document.title = 'Demo · ' + document.title; };
  const watchTitle = () => {
    const t = document.querySelector('title');
    demoTitle();
    if (t) new MutationObserver(demoTitle).observe(t, { childList: true, characterData: true, subtree: true });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watchTitle); else watchTitle();
})();
