// Capped IndexedDB local cache + offline edit outbox for Digress.
// Stores:
//   meta       - { key, data, updatedAt }            (sidebar metadata, skills, prompts, models)
//   convs      - { id, data, rev, bytes, lastUsed }  (full conversations, LRU-evicted under convCapBytes)
//   layouts    - { id, data, bytes, lastUsed }       (per-conv ui layouts, LRU-evicted under layoutCapBytes)
//   files      - { id, type, buf, bytes, lastUsed, pinned } (ArrayBuffers, LRU-evicted under fileCapBytes)
//   dirty      - { id, base, baseRev, local, updatedAt }    (unsynced offline edits; base dropped once synced)
//   tombstones - { id, deletedAt }                   (offline deletes waiting to reach the server)
//
// Files are stored as ArrayBuffer (not Blob) because Safari private browsing cannot store Blobs in IndexedDB.
// All byte caps are enforced inside the write transaction before put(), and dirty items are never evicted.

export const DEFAULT_CONV_CAP_BYTES = 50 * 1024 * 1024;    // 50 MB
export const DEFAULT_LAYOUT_CAP_BYTES = 5 * 1024 * 1024;   // 5 MB
export const DEFAULT_FILE_CAP_MOBILE = 100 * 1024 * 1024;  // 100 MB
export const DEFAULT_FILE_CAP_DESKTOP = 300 * 1024 * 1024; // 300 MB
export const FILE_CAP_LS_KEY = 'digress:cache-file-cap-mb';
export const FILE_CAP_PRESETS_MB = [50, 100, 150, 300, 500];

const DB_VERSION = 1;
const enc = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
const ASSET_RE = /"asset(?:Id)?":"([a-f0-9]{32})"/g;

function convAssetIds(d) {
  if (!d || typeof d !== 'object') return [];
  try {
    return [...new Set([...JSON.stringify(d).matchAll(ASSET_RE)].map((m) => m[1]))];
  } catch (e) {
    return [];
  }
}

export function jsonBytes(val) {
  try {
    const s = JSON.stringify(val);
    if (!s) return 0;
    return enc ? enc.encode(s).byteLength : s.length * 2;
  } catch (e) {
    return 0;
  }
}

export function isCoarsePointer() {
  try {
    return typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  } catch (e) {
    return false;
  }
}

export function defaultFileCapBytes() {
  try {
    const saved = Number(localStorage.getItem(FILE_CAP_LS_KEY));
    if (saved && Number.isFinite(saved) && saved >= 10 && saved <= 2048) {
      return Math.round(saved * 1024 * 1024);
    }
  } catch (e) {}
  return isCoarsePointer() ? DEFAULT_FILE_CAP_MOBILE : DEFAULT_FILE_CAP_DESKTOP;
}

export function openLocalCache(opts = {}) {
  const dbName = opts.dbName || 'digress-cache';
  let convCapBytes = opts.convCapBytes ?? DEFAULT_CONV_CAP_BYTES;
  let layoutCapBytes = opts.layoutCapBytes ?? DEFAULT_LAYOUT_CAP_BYTES;
  let fileCapBytes = opts.fileCapBytes ?? defaultFileCapBytes();

  let dbp = null;
  let broken = typeof indexedDB === 'undefined';

  function getDb() {
    if (broken) return Promise.resolve(null);
    if (dbp) return dbp;
    dbp = new Promise((resolve) => {
      try {
        const req = indexedDB.open(dbName, DB_VERSION);
        req.onupgradeneeded = () => {
          const d = req.result;
          if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', { keyPath: 'key' });
          if (!d.objectStoreNames.contains('convs')) {
            const s = d.createObjectStore('convs', { keyPath: 'id' });
            s.createIndex('by_used', 'lastUsed');
          }
          if (!d.objectStoreNames.contains('layouts')) {
            const s = d.createObjectStore('layouts', { keyPath: 'id' });
            s.createIndex('by_used', 'lastUsed');
          }
          if (!d.objectStoreNames.contains('files')) {
            const s = d.createObjectStore('files', { keyPath: 'id' });
            s.createIndex('by_used', 'lastUsed');
          }
          if (!d.objectStoreNames.contains('dirty')) d.createObjectStore('dirty', { keyPath: 'id' });
          if (!d.objectStoreNames.contains('tombstones')) d.createObjectStore('tombstones', { keyPath: 'id' });
        };
        req.onsuccess = () => {
          const d = req.result;
          d.onversionchange = () => { try { d.close(); } catch (e) {} dbp = null; };
          resolve(d);
        };
        req.onerror = () => { broken = true; dbp = null; resolve(null); };
        req.onblocked = () => { resolve(null); };
      } catch (e) {
        broken = true;
        dbp = null;
        resolve(null);
      }
    });
    return dbp;
  }

  function reqP(r) {
    return new Promise((ok, no) => {
      r.onsuccess = () => ok(r.result);
      r.onerror = () => no(r.error);
    });
  }

  async function runTx(stores, mode, fn) {
    const d = await getDb();
    if (!d) return null;
    return new Promise((ok, no) => {
      let tx;
      try {
        tx = d.transaction(stores, mode);
      } catch (e) {
        return ok(null);
      }
      let out;
      let settled = false;
      const fail = (e) => { if (settled) return; settled = true; try { tx.abort(); } catch (_) {} no(e); };
      let resP;
      try {
        resP = Promise.resolve(fn(tx));
      } catch (e) {
        fail(e);
        return;
      }
      const done = resP.then((v) => { out = v; }, fail);
      tx.oncomplete = () => done.then(() => { if (!settled) { settled = true; ok(out); } }, () => {});
      tx.onerror = () => { if (!settled) { settled = true; no(tx.error || new Error('IndexedDB transaction failed')); } };
      tx.onabort = () => { if (!settled) { settled = true; no(tx.error || new Error('IndexedDB transaction aborted')); } };
    });
  }

  // Walk an index ascending (oldest lastUsed first), collecting lightweight { id, bytes, pinned? }
  // and evicting entries not in `protectedIds` until totalBytes + incomingBytes <= capBytes.
  function evictLru(store, capBytes, incomingBytes, replaceId, protectedIds = null, skipPinned = false) {
    return new Promise((ok, no) => {
      const entries = [];
      let total = 0;
      const idx = store.index('by_used');
      const curReq = idx.openCursor();
      curReq.onsuccess = () => {
        const c = curReq.result;
        if (c) {
          const v = c.value;
          const id = v.id;
          const bytes = Number(v.bytes) || 0;
          const pinned = !!v.pinned;
          if (id !== replaceId && !(skipPinned && pinned)) {
            total += bytes;
            if (!protectedIds || !protectedIds.has(id)) {
              entries.push({ id, bytes });
            }
          }
          c.continue();
          return;
        }
        // Evict oldest first until under cap
        let evicted = 0;
        for (const e of entries) {
          if (total + incomingBytes <= capBytes) break;
          store.delete(e.id);
          total -= e.bytes;
          evicted++;
        }
        ok({ total, evicted });
      };
      curReq.onerror = () => no(curReq.error);
    });
  }

  const cache = {
    get convCapBytes() { return convCapBytes; },
    get fileCapBytes() { return fileCapBytes; },

    async available() { return !!(await getDb()); },

    // ---- meta ----
    async getMeta(key) {
      try {
        const r = await runTx(['meta'], 'readonly', (tx) => reqP(tx.objectStore('meta').get(key)));
        return r ? r.data : null;
      } catch (e) { return null; }
    },
    async putMeta(key, data) {
      try {
        await runTx(['meta'], 'readwrite', (tx) => {
          tx.objectStore('meta').put({ key, data, updatedAt: Date.now() });
        });
        return true;
      } catch (e) { return false; }
    },

    // ---- conversations ----
    async getConv(id) {
      try {
        const r = await runTx(['convs'], 'readonly', (tx) => reqP(tx.objectStore('convs').get(id)));
        if (!r) return null;
        // Touch lastUsed asynchronously without blocking reads
        runTx(['convs'], 'readwrite', async (tx) => {
          const s = tx.objectStore('convs');
          const cur = await reqP(s.get(id));
          if (cur) { cur.lastUsed = Date.now(); s.put(cur); }
        }).catch(() => {});
        return r.data;
      } catch (e) { return null; }
    },
    async getConvRecord(id) {
      try {
        return await runTx(['convs'], 'readonly', (tx) => reqP(tx.objectStore('convs').get(id)));
      } catch (e) { return null; }
    },
    async listConvs() {
      try {
        const all = await runTx(['convs'], 'readonly', (tx) => reqP(tx.objectStore('convs').getAll()));
        return (all || []).map((r) => ({ id: r.id, data: r.data }));
      } catch (e) { return []; }
    },
    async listConvIds() {
      try {
        const keys = await runTx(['convs'], 'readonly', (tx) => reqP(tx.objectStore('convs').getAllKeys()));
        return new Set(keys || []);
      } catch (e) { return new Set(); }
    },
    async putConv(id, data, rev) {
      if (!id || !data) return false;
      const bytes = jsonBytes(data);
      const rrev = rev != null ? rev : (data.rev || 0);
      try {
        return await runTx(['convs', 'dirty'], 'readwrite', async (tx) => {
          const dirtyKeys = new Set((await reqP(tx.objectStore('dirty').getAllKeys())) || []);
          const isDirty = dirtyKeys.has(id);
          if (!isDirty && bytes > convCapBytes) return false;
          const s = tx.objectStore('convs');
          await evictLru(s, convCapBytes, bytes, id, dirtyKeys, false);
          s.put({ id, data, rev: rrev, bytes, lastUsed: Date.now() });
          return true;
        });
      } catch (e) { return false; }
    },
    async deleteConv(id) {
      try {
        await runTx(['convs', 'layouts'], 'readwrite', (tx) => {
          tx.objectStore('convs').delete(id);
          tx.objectStore('layouts').delete(id);
        });
      } catch (e) {}
    },
    async evictConv(id, optsEvict = {}) {
      if (!id) return false;
      const withFiles = !!optsEvict.withFiles;
      try {
        return !!(await runTx(withFiles ? ['convs', 'layouts', 'files', 'dirty'] : ['convs', 'layouts', 'dirty'], 'readwrite', async (tx) => {
          const isDirty = (await reqP(tx.objectStore('dirty').getKey(id))) !== undefined;
          if (isDirty) return false;
          const cs = tx.objectStore('convs');
          const cur = withFiles ? await reqP(cs.get(id)) : null;
          const myAssets = cur ? convAssetIds(cur.data) : [];
          cs.delete(id);
          tx.objectStore('layouts').delete(id);
          if (withFiles && myAssets.length) {
            const stillUsed = new Set();
            await new Promise((ok, no) => {
              const req = cs.openCursor();
              req.onsuccess = () => {
                const c = req.result;
                if (!c) return ok();
                for (const a of convAssetIds(c.value && c.value.data)) stillUsed.add(a);
                c.continue();
              };
              req.onerror = () => no(req.error);
            });
            const fs = tx.objectStore('files');
            for (const a of myAssets) {
              if (stillUsed.has(a)) continue;
              const f = await reqP(fs.get(a));
              if (f && !f.pinned) fs.delete(a);
            }
          }
          return true;
        }));
      } catch (e) { return false; }
    },
    async pruneConvsNotIn(validIds) {
      try {
        await runTx(['convs', 'layouts', 'dirty'], 'readwrite', async (tx) => {
          const dirtyKeys = new Set((await reqP(tx.objectStore('dirty').getAllKeys())) || []);
          const convKeys = (await reqP(tx.objectStore('convs').getAllKeys())) || [];
          const cs = tx.objectStore('convs');
          const ls = tx.objectStore('layouts');
          for (const id of convKeys) {
            if (!validIds.has(id) && !dirtyKeys.has(id)) {
              cs.delete(id);
              ls.delete(id);
            }
          }
        });
      } catch (e) {}
    },

    // ---- layouts ----
    async getLayout(id) {
      try {
        const r = await runTx(['layouts'], 'readonly', (tx) => reqP(tx.objectStore('layouts').get(id)));
        return r ? r.data : null;
      } catch (e) { return null; }
    },
    async putLayout(id, data) {
      if (!id || !data) return false;
      const bytes = jsonBytes(data);
      if (bytes > layoutCapBytes) return false;
      try {
        await runTx(['layouts'], 'readwrite', async (tx) => {
          const s = tx.objectStore('layouts');
          await evictLru(s, layoutCapBytes, bytes, id, null, false);
          s.put({ id, data, bytes, lastUsed: Date.now() });
        });
        return true;
      } catch (e) { return false; }
    },

    // ---- files (ArrayBuffer, LRU capped, optional pin) ----
    async getFile(id) {
      try {
        const r = await runTx(['files'], 'readonly', (tx) => reqP(tx.objectStore('files').get(id)));
        if (!r || !r.buf) return null;
        runTx(['files'], 'readwrite', async (tx) => {
          const s = tx.objectStore('files');
          const cur = await reqP(s.get(id));
          if (cur) { cur.lastUsed = Date.now(); s.put(cur); }
        }).catch(() => {});
        return r;
      } catch (e) { return null; }
    },
    async hasFile(id) {
      try {
        const k = await runTx(['files'], 'readonly', (tx) => reqP(tx.objectStore('files').getKey(id)));
        return k !== undefined && k !== null;
      } catch (e) { return false; }
    },
    async putFile(id, buf, type = '', optsPut = {}) {
      if (!id || !buf) return false;
      const ab = buf instanceof ArrayBuffer ? buf : (ArrayBuffer.isView(buf) ? buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) : null);
      if (!ab) return false;
      const bytes = ab.byteLength;
      try {
        return await runTx(['files'], 'readwrite', async (tx) => {
          const s = tx.objectStore('files');
          const existing = await reqP(s.get(id));
          const pinned = optsPut.pinned != null ? !!optsPut.pinned : !!(existing && existing.pinned);
          if (!pinned && bytes > fileCapBytes) return false;
          if (!pinned) await evictLru(s, fileCapBytes, bytes, id, null, true);
          s.put({ id, type: type || (existing && existing.type) || '', buf: ab, bytes, lastUsed: Date.now(), pinned });
          return true;
        });
      } catch (e) { return false; }
    },
    async deleteFile(id) {
      try {
        await runTx(['files'], 'readwrite', (tx) => { tx.objectStore('files').delete(id); });
      } catch (e) {}
    },
    async setFilePinned(id, pinned) {
      try {
        return await runTx(['files'], 'readwrite', async (tx) => {
          const s = tx.objectStore('files');
          const cur = await reqP(s.get(id));
          if (!cur) return false;
          cur.pinned = !!pinned;
          cur.lastUsed = Date.now();
          s.put(cur);
          if (!cur.pinned) await evictLru(s, fileCapBytes, 0, null, null, true);
          return true;
        });
      } catch (e) { return false; }
    },
    async setFileCapBytes(bytes) {
      const n = Math.max(10 * 1024 * 1024, Math.round(Number(bytes) || 0));
      fileCapBytes = n;
      try { localStorage.setItem(FILE_CAP_LS_KEY, String(Math.round(n / (1024 * 1024)))); } catch (e) {}
      try {
        await runTx(['files'], 'readwrite', async (tx) => {
          await evictLru(tx.objectStore('files'), fileCapBytes, 0, null, null, true);
        });
      } catch (e) {}
      return fileCapBytes;
    },
    async setConvCapBytes(bytes) {
      const n = Math.max(1024 * 1024, Math.round(Number(bytes) || 0));
      convCapBytes = n;
      try {
        await runTx(['convs', 'dirty'], 'readwrite', async (tx) => {
          const dirtyKeys = new Set((await reqP(tx.objectStore('dirty').getAllKeys())) || []);
          await evictLru(tx.objectStore('convs'), convCapBytes, 0, null, dirtyKeys, false);
        });
      } catch (e) {}
      return convCapBytes;
    },
    async clearFiles({ keepPinned = false } = {}) {
      try {
        await runTx(['files'], 'readwrite', async (tx) => {
          const s = tx.objectStore('files');
          if (!keepPinned) { s.clear(); return; }
          const all = (await reqP(s.getAll())) || [];
          for (const f of all) if (!f.pinned) s.delete(f.id);
        });
      } catch (e) {}
    },
    async clearAll({ includeDirty = false } = {}) {
      try {
        await runTx(['meta', 'convs', 'layouts', 'files', 'dirty', 'tombstones'], 'readwrite', async (tx) => {
          tx.objectStore('files').clear();
          tx.objectStore('layouts').clear();
          if (includeDirty) {
            tx.objectStore('meta').clear();
            tx.objectStore('convs').clear();
            tx.objectStore('dirty').clear();
            tx.objectStore('tombstones').clear();
            return;
          }
          const dirtyKeys = new Set((await reqP(tx.objectStore('dirty').getAllKeys())) || []);
          const cs = tx.objectStore('convs');
          const convKeys = (await reqP(cs.getAllKeys())) || [];
          for (const id of convKeys) if (!dirtyKeys.has(id)) cs.delete(id);
        });
      } catch (e) {}
    },

    // ---- Phase 2: dirty outbox & delete tombstones ----
    // Snapshot `base` only when a clean conv becomes dirty; subsequent offline edits keep the original ancestor.
    async markDirty(id, local, base, baseRev) {
      if (!id || !local) return false;
      const bytes = jsonBytes(local);
      try {
        await runTx(['convs', 'dirty', 'tombstones'], 'readwrite', async (tx) => {
          const ds = tx.objectStore('dirty');
          const cs = tx.objectStore('convs');
          const existing = await reqP(ds.get(id));
          const keepBase = existing ? existing.base : (base || null);
          const keepRev = existing ? existing.baseRev : (baseRev != null ? baseRev : (local.rev || 0));
          ds.put({ id, base: keepBase, baseRev: keepRev, local, updatedAt: Date.now() });
          tx.objectStore('tombstones').delete(id);
          const dirtyKeys = new Set((await reqP(ds.getAllKeys())) || []);
          dirtyKeys.add(id);
          await evictLru(cs, convCapBytes, bytes, id, dirtyKeys, false);
          cs.put({ id, data: local, rev: keepRev, bytes, lastUsed: Date.now() });
        });
        return true;
      } catch (e) { return false; }
    },
    async getDirty(id) {
      try {
        return await runTx(['dirty'], 'readonly', (tx) => reqP(tx.objectStore('dirty').get(id)));
      } catch (e) { return null; }
    },
    async listDirty() {
      try {
        return (await runTx(['dirty'], 'readonly', (tx) => reqP(tx.objectStore('dirty').getAll()))) || [];
      } catch (e) { return []; }
    },
    async clearDirty(id, newRev, syncedData) {
      try {
        await runTx(['convs', 'dirty'], 'readwrite', async (tx) => {
          tx.objectStore('dirty').delete(id);
          if (syncedData) {
            const bytes = jsonBytes(syncedData);
            const dirtyKeys = new Set((await reqP(tx.objectStore('dirty').getAllKeys())) || []);
            const cs = tx.objectStore('convs');
            if (bytes <= convCapBytes) {
              await evictLru(cs, convCapBytes, bytes, id, dirtyKeys, false);
              cs.put({ id, data: syncedData, rev: newRev != null ? newRev : (syncedData.rev || 0), bytes, lastUsed: Date.now() });
            }
          }
        });
      } catch (e) {}
    },
    async addTombstone(id) {
      try {
        await runTx(['convs', 'layouts', 'dirty', 'tombstones'], 'readwrite', (tx) => {
          tx.objectStore('convs').delete(id);
          tx.objectStore('layouts').delete(id);
          tx.objectStore('dirty').delete(id);
          tx.objectStore('tombstones').put({ id, deletedAt: Date.now() });
        });
      } catch (e) {}
    },
    async listTombstones() {
      try {
        return (await runTx(['tombstones'], 'readonly', (tx) => reqP(tx.objectStore('tombstones').getAll()))) || [];
      } catch (e) { return []; }
    },
    async clearTombstone(id) {
      try {
        await runTx(['tombstones'], 'readwrite', (tx) => { tx.objectStore('tombstones').delete(id); });
      } catch (e) {}
    },

    // ---- inspection ----
    async hasData() {
      try {
        return !!(await runTx(['meta', 'convs'], 'readonly', async (tx) => {
          const m = await reqP(tx.objectStore('meta').get('convs:meta'));
          if (m && Array.isArray(m.data) && m.data.length) return true;
          const cnt = await reqP(tx.objectStore('convs').count());
          return cnt > 0;
        }));
      } catch (e) { return false; }
    },
    async stats() {
      try {
        const res = await runTx(['convs', 'layouts', 'files', 'dirty', 'tombstones'], 'readonly', async (tx) => {
          const convs = (await reqP(tx.objectStore('convs').getAll())) || [];
          const layouts = (await reqP(tx.objectStore('layouts').getAll())) || [];
          const files = (await reqP(tx.objectStore('files').getAll())) || [];
          const dirtyCount = (await reqP(tx.objectStore('dirty').count())) || 0;
          const tombstoneCount = (await reqP(tx.objectStore('tombstones').count())) || 0;
          let convBytes = 0;
          for (const c of convs) convBytes += Number(c.bytes) || 0;
          let layoutBytes = 0;
          for (const l of layouts) layoutBytes += Number(l.bytes) || 0;
          let fileBytes = 0, pinnedBytes = 0, pinnedCount = 0;
          for (const f of files) {
            const b = Number(f.bytes) || 0;
            if (f.pinned) { pinnedBytes += b; pinnedCount++; }
            else fileBytes += b;
          }
          return {
            convs: { count: convs.length, bytes: convBytes, cap: convCapBytes },
            layouts: { count: layouts.length, bytes: layoutBytes, cap: layoutCapBytes },
            files: { count: files.length, bytes: fileBytes, pinnedCount, pinnedBytes, totalBytes: fileBytes + pinnedBytes, cap: fileCapBytes },
            dirtyCount,
            tombstoneCount,
          };
        });
        return res || {
          convs: { count: 0, bytes: 0, cap: convCapBytes },
          layouts: { count: 0, bytes: 0, cap: layoutCapBytes },
          files: { count: 0, bytes: 0, pinnedCount: 0, pinnedBytes: 0, totalBytes: 0, cap: fileCapBytes },
          dirtyCount: 0,
          tombstoneCount: 0,
        };
      } catch (e) {
        return {
          convs: { count: 0, bytes: 0, cap: convCapBytes },
          layouts: { count: 0, bytes: 0, cap: layoutCapBytes },
          files: { count: 0, bytes: 0, pinnedCount: 0, pinnedBytes: 0, totalBytes: 0, cap: fileCapBytes },
          dirtyCount: 0,
          tombstoneCount: 0,
        };
      }
    },
    async listUsage() {
      try {
        const res = await runTx(['convs', 'files', 'dirty'], 'readonly', async (tx) => {
          const dirtyKeys = new Set((await reqP(tx.objectStore('dirty').getAllKeys())) || []);
          const convs = [];
          await new Promise((ok, no) => {
            const req = tx.objectStore('convs').openCursor();
            req.onsuccess = () => {
              const c = req.result;
              if (!c) return ok();
              const v = c.value || {};
              const d = v.data || {};
              convs.push({
                id: v.id,
                title: String(d.title || ''),
                docName: d.doc ? String(d.doc.name || '') : '',
                docAsset: (d.doc && d.doc.assetId) ? String(d.doc.assetId) : '',
                trashed: Number(d.trashed || 0),
                updated: Number(d.updated || 0),
                bytes: Number(v.bytes) || 0,
                lastUsed: Number(v.lastUsed) || 0,
                dirty: dirtyKeys.has(v.id),
                assets: convAssetIds(d),
              });
              c.continue();
            };
            req.onerror = () => no(req.error);
          });
          const files = [];
          const fileSizes = new Map();
          await new Promise((ok, no) => {
            const req = tx.objectStore('files').openCursor();
            req.onsuccess = () => {
              const c = req.result;
              if (!c) return ok();
              const v = c.value || {};
              const b = Number(v.bytes) || 0;
              fileSizes.set(v.id, b);
              files.push({
                id: v.id,
                type: String(v.type || ''),
                bytes: b,
                lastUsed: Number(v.lastUsed) || 0,
                pinned: !!v.pinned,
              });
              c.continue();
            };
            req.onerror = () => no(req.error);
          });
          for (const c of convs) {
            let cachedFileBytes = 0, cachedFileCount = 0;
            for (const a of c.assets) {
              if (!fileSizes.has(a)) continue;
              cachedFileCount++;
              cachedFileBytes += fileSizes.get(a);
            }
            c.cachedFileBytes = cachedFileBytes;
            c.cachedFileCount = cachedFileCount;
            c.totalBytes = c.bytes + cachedFileBytes;
          }
          convs.sort((a, b) => (b.totalBytes - a.totalBytes) || (b.lastUsed - a.lastUsed));
          files.sort((a, b) => (b.bytes - a.bytes) || (b.lastUsed - a.lastUsed));
          return { convs, files };
        });
        return res || { convs: [], files: [] };
      } catch (e) {
        return { convs: [], files: [] };
      }
    },
  };

  return cache;
}
