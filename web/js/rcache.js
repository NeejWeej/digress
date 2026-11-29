// What a slow renderer drew, kept on this device so a reply drawn again doesn't need the renderer at all: Mermaid's
// diagrams (by theme) and MathJax's formulas (the ones KaTeX can't draw). Keyed by what was drawn and the library's
// version, so a new version draws again. IndexedDB, its own database; nothing is synced, so the conversation data and
// ThreadOps.merge never see it. The most recently used MAX entries are kept. Where IndexedDB isn't available (some
// private-browsing modes), every lookup misses and nothing is kept: things are just drawn each time, as before.
const DB = 'digress-render', STORE = 'r', MAX = 3000;
let dbP = null, writes = 0;

function open() {
  if (dbP) return dbP;
  dbP = new Promise((ok) => {
    try {
      const q = indexedDB.open(DB, 1);
      q.onupgradeneeded = () => { const s = q.result.createObjectStore(STORE, { keyPath: 'k' }); s.createIndex('at', 'at'); };
      q.onsuccess = () => ok(q.result);
      q.onerror = q.onblocked = () => ok(null);
    } catch (e) { ok(null); }
  });
  return dbP;
}

const done = (q) => new Promise((ok) => { q.onsuccess = () => ok(q.result); q.onerror = () => ok(undefined); });

export async function cacheGet(k) {
  const db = await open();
  if (!db) return undefined;
  try {
    const st = db.transaction(STORE, 'readwrite').objectStore(STORE), hit = await done(st.get(k));
    if (!hit) return undefined;
    if (Date.now() - hit.at > 864e5) st.put({ ...hit, at: Date.now() });   // used: it's kept longer (at most once a day per entry)
    return hit.v;
  } catch (e) { return undefined; }
}

export async function cacheSet(k, v) {
  const db = await open();
  if (!db) return;
  try {
    const st = db.transaction(STORE, 'readwrite').objectStore(STORE);
    await done(st.put({ k, v, at: Date.now() }));
    if (++writes % 50 === 1) prune(db);
  } catch (e) { /* full or gone: it's only a cache */ }
}

async function prune(db) {
  try {
    const st = db.transaction(STORE, 'readwrite').objectStore(STORE), n = await done(st.count());
    if (!(n > MAX)) return;
    let left = n - MAX;
    const cur = st.index('at').openCursor();
    cur.onsuccess = () => { const c = cur.result; if (c && left-- > 0) { c.delete(); c.continue(); } };
  } catch (e) { /* ignore */ }
}
