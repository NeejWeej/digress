// SQLite + FTS5 storage backend for Digress using Node's built-in node:sqlite (zero external dependencies).
// Handles conversations, cards, search index + FTS5 passages, layouts, skills, and prompts.
// On first boot against a legacy JSON data directory, migrates all JSON collections non-destructively
// into data/digress.db and moves the original JSON folders to data/_legacy_json/ as a backup.
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync } from 'node:fs';
import path from 'node:path';

// the ranking rules (and the boost per kind of entry) are shared with the page's search, which can't import from here
import { KIND, rankHits } from '../web/js/searchrank.js';
import { convPreviewStats, extractConvLinks, extractConvMarks, extractConvPins } from '../web/js/text.js';

// Bounded Damerau-Levenshtein distance (returns > maxD early when strings can't match).
function editDistBounded(a, b, maxD) {
  const la = a.length, lb = b.length;
  if (Math.abs(la - lb) > maxD) return maxD + 1;
  if (a === b) return 0;
  let prev2 = null;
  let prev = new Uint8Array(lb + 1);
  let cur = new Uint8Array(lb + 1);
  for (let j = 0; j <= lb; j++) prev[j] = j;
  for (let i = 1; i <= la; i++) {
    cur[0] = i;
    let rowMin = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= lb; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      let v = prev[j] + 1;
      const ins = cur[j - 1] + 1;
      const sub = prev[j - 1] + cost;
      if (ins < v) v = ins;
      if (sub < v) v = sub;
      if (prev2 && i > 1 && j > 1 && ca === b.charCodeAt(j - 2) && a.charCodeAt(i - 2) === b.charCodeAt(j - 1)) {
        const tr = prev2[j - 2] + 1;
        if (tr < v) v = tr;
      }
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > maxD) return maxD + 1;
    const tmp = prev2 || new Uint8Array(lb + 1);
    prev2 = prev;
    prev = cur;
    cur = tmp;
  }
  return prev[lb];
}

function extractConvMeta(id, c) {
  const stats = convPreviewStats(c);
  return {
    title: String(c.title || ''),
    rev: Number(c.rev || 0),
    updated: Number(c.updated || 0),
    created: Number(c.created || 0),
    pinned: c.pinned ? 1 : 0,
    marked: c.marked ? 1 : 0,
    archived: c.archived ? 1 : 0,
    trashed: Number(c.trashed || 0),
    drop_cards: c.dropCards ? 1 : 0,
    folder: String(c.folder || ''),
    has_doc: c.doc ? 1 : 0,
    doc_name: c.doc ? String(c.doc.name || '') : '',
    asset: (c.doc && c.doc.assetId) ? String(c.doc.assetId) : '',
    system_text: typeof c.system === 'string' ? c.system : '',
    pins_json: JSON.stringify(extractConvPins(c)),
    marks_json: JSON.stringify(extractConvMarks(c)),
    msg_count: stats.msgCount,
    branch_count: stats.branchCount,
    wiki_pages: stats.wikiPages,
    model_id: stats.model,
    snippet: stats.snippet,
  };
}

function rowToMeta(r) {
  let pins = [];
  try { pins = JSON.parse(r.pins_json || '[]'); } catch { /* ignore */ }
  let marks = [];
  try { marks = JSON.parse(r.marks_json || '[]'); } catch { /* ignore */ }
  return {
    _meta: true,
    dropCards: !!r.drop_cards,
    id: r.id,
    title: r.title,
    updated: r.updated,
    created: r.created,
    pinned: !!r.pinned,
    marked: !!r.marked,
    archived: !!r.archived,
    trashed: r.trashed || 0,
    folder: r.folder || '',
    system: r.system_text || '',
    doc: !!r.has_doc,
    docName: r.doc_name || '',
    asset: r.asset || '',
    pins,
    marks,
    msgCount: Number(r.msg_count || 0),
    branchCount: Number(r.branch_count || 0),
    wikiPages: Number(r.wiki_pages || 0),
    model: r.model_id || '',
    snippet: r.snippet || '',
  };
}

export function openDb(dataDir, opts = {}) {
  const readOnly = !!opts.readOnly;
  const dbPath = opts.dbPath ? path.resolve(opts.dbPath) : path.join(dataDir, 'digress.db');
  if (!readOnly) mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(dbPath, { readOnly });
  if (readOnly) {
    db.exec('PRAGMA busy_timeout = 5000;');
  } else {
    db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS convs (
      id TEXT PRIMARY KEY,
      rev INTEGER NOT NULL DEFAULT 0,
      updated INTEGER NOT NULL DEFAULT 0,
      created INTEGER NOT NULL DEFAULT 0,
      title TEXT NOT NULL DEFAULT '',
      pinned INTEGER NOT NULL DEFAULT 0,
      marked INTEGER NOT NULL DEFAULT 0,
      archived INTEGER NOT NULL DEFAULT 0,
      trashed INTEGER NOT NULL DEFAULT 0,
      drop_cards INTEGER NOT NULL DEFAULT 0,
      folder TEXT NOT NULL DEFAULT '',
      has_doc INTEGER NOT NULL DEFAULT 0,
      doc_name TEXT NOT NULL DEFAULT '',
      asset TEXT NOT NULL DEFAULT '',
      system_text TEXT NOT NULL DEFAULT '',
      pins_json TEXT NOT NULL DEFAULT '[]',
      marks_json TEXT NOT NULL DEFAULT '[]',
      msg_count INTEGER NOT NULL DEFAULT 0,
      branch_count INTEGER NOT NULL DEFAULT 0,
      wiki_pages INTEGER NOT NULL DEFAULT 0,
      model_id TEXT NOT NULL DEFAULT '',
      snippet TEXT NOT NULL DEFAULT '',
      data TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_convs_trashed ON convs(trashed) WHERE trashed > 0;

    CREATE TABLE IF NOT EXISTS docs (
      coll TEXT NOT NULL,
      id TEXT NOT NULL,
      conv_id TEXT NOT NULL DEFAULT '',
      data TEXT NOT NULL,
      PRIMARY KEY (coll, id)
    );
    CREATE INDEX IF NOT EXISTS idx_docs_coll ON docs(coll);
    CREATE INDEX IF NOT EXISTS idx_docs_conv ON docs(coll, conv_id) WHERE conv_id != '';

    CREATE TABLE IF NOT EXISTS hosted_shares (
      host TEXT NOT NULL, id TEXT NOT NULL, title TEXT NOT NULL,
      bytes INTEGER NOT NULL, expires INTEGER NOT NULL, key TEXT NOT NULL DEFAULT '',
      conv_id TEXT NOT NULL DEFAULT '', branch_id TEXT NOT NULL DEFAULT '',
      options TEXT NOT NULL DEFAULT '', updated INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(host, id)
    );
    CREATE TABLE IF NOT EXISTS layouts (
      conv_id TEXT PRIMARY KEY,
      data TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS passages (
      rowid INTEGER PRIMARY KEY AUTOINCREMENT,
      cid TEXT NOT NULL,
      idx INTEGER NOT NULL,
      k TEXT NOT NULL,
      tid TEXT NOT NULL DEFAULT '',
      mid TEXT NOT NULL DEFAULT '',
      p INTEGER NOT NULL DEFAULT 0,
      n INTEGER NOT NULL DEFAULT 0,
      o INTEGER NOT NULL DEFAULT 0,
      x TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_passages_cid ON passages(cid);
    CREATE INDEX IF NOT EXISTS idx_passages_bt ON passages(cid, k, tid) WHERE k = 'bt';

    CREATE VIRTUAL TABLE IF NOT EXISTS passages_fts USING fts5(
      x,
      content='passages',
      content_rowid='rowid',
      tokenize='unicode61 remove_diacritics 2'
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS passages_vocab USING fts5vocab(passages_fts, row);

    CREATE TRIGGER IF NOT EXISTS passages_ai AFTER INSERT ON passages BEGIN
      INSERT INTO passages_fts(rowid, x) VALUES (new.rowid, new.x);
    END;
    CREATE TRIGGER IF NOT EXISTS passages_ad AFTER DELETE ON passages BEGIN
      INSERT INTO passages_fts(passages_fts, rowid, x) VALUES ('delete', old.rowid, old.x);
    END;
  `);
    const hadLinksTable = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='conv_links'").get();
    db.exec(`
      CREATE TABLE IF NOT EXISTS conv_links (
        from_cid TEXT NOT NULL,
        to_cid TEXT NOT NULL,
        from_tid TEXT NOT NULL DEFAULT '',
        from_mid TEXT NOT NULL DEFAULT '',
        from_wiki TEXT NOT NULL DEFAULT '',
        from_title TEXT NOT NULL DEFAULT '',
        to_tid TEXT NOT NULL DEFAULT '',
        to_mid TEXT NOT NULL DEFAULT '',
        to_page INTEGER NOT NULL DEFAULT 0,
        to_wiki TEXT NOT NULL DEFAULT '',
        to_kind TEXT NOT NULL DEFAULT '',
        via TEXT NOT NULL DEFAULT '',
        quote TEXT NOT NULL DEFAULT '',
        ts INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_conv_links_to ON conv_links(to_cid);
      CREATE INDEX IF NOT EXISTS idx_conv_links_from ON conv_links(from_cid);
    `);
    if (!hadLinksTable) {
      const stInsLink = db.prepare(`
        INSERT INTO conv_links (from_cid, to_cid, from_tid, from_mid, from_wiki, from_title,
                                to_tid, to_mid, to_page, to_wiki, to_kind, via, quote, ts)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const r of db.prepare('SELECT id, data FROM convs').all()) {
          let parsed = null;
          try { parsed = JSON.parse(r.data); } catch { /* ignore */ }
          if (!parsed || typeof parsed !== 'object') continue;
          if (!parsed.id) parsed.id = r.id;
          for (const l of extractConvLinks(parsed, { externalOnly: true })) {
            stInsLink.run(
              r.id, l.toCid, l.fromTid, l.fromMid, l.fromWiki, l.fromTitle,
              l.toTid, l.toMid, l.toPage, l.toWiki, l.toKind, l.via, l.quote, l.ts
            );
          }
        }
        db.exec('COMMIT');
      } catch (e) {
        try { db.exec('ROLLBACK'); } catch { /* ignore */ }
        throw e;
      }
    }
    const shareCols = new Set(db.prepare('PRAGMA table_info(hosted_shares)').all().map((c) => c.name));
    if (!shareCols.has('key')) db.exec("ALTER TABLE hosted_shares ADD COLUMN key TEXT NOT NULL DEFAULT ''");
    if (!shareCols.has('conv_id')) db.exec("ALTER TABLE hosted_shares ADD COLUMN conv_id TEXT NOT NULL DEFAULT ''");
    if (!shareCols.has('branch_id')) db.exec("ALTER TABLE hosted_shares ADD COLUMN branch_id TEXT NOT NULL DEFAULT ''");
    if (!shareCols.has('options')) db.exec("ALTER TABLE hosted_shares ADD COLUMN options TEXT NOT NULL DEFAULT ''");
    if (!shareCols.has('updated')) db.exec("ALTER TABLE hosted_shares ADD COLUMN updated INTEGER NOT NULL DEFAULT 0");
    const convCols = new Set(db.prepare('PRAGMA table_info(convs)').all().map((c) => c.name));
    if (!convCols.has('msg_count')) {
      db.exec("ALTER TABLE convs ADD COLUMN msg_count INTEGER NOT NULL DEFAULT 0");
      db.exec("ALTER TABLE convs ADD COLUMN branch_count INTEGER NOT NULL DEFAULT 0");
      db.exec("ALTER TABLE convs ADD COLUMN wiki_pages INTEGER NOT NULL DEFAULT 0");
      db.exec("ALTER TABLE convs ADD COLUMN model_id TEXT NOT NULL DEFAULT ''");
      db.exec("ALTER TABLE convs ADD COLUMN snippet TEXT NOT NULL DEFAULT ''");
      const stBackfill = db.prepare('UPDATE convs SET msg_count=?, branch_count=?, wiki_pages=?, model_id=?, snippet=? WHERE id=?');
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const r of db.prepare('SELECT id, data FROM convs').all()) {
          let parsed = null;
          try { parsed = JSON.parse(r.data); } catch { /* ignore */ }
          if (!parsed || typeof parsed !== 'object') continue;
          const st = convPreviewStats(parsed);
          stBackfill.run(st.msgCount, st.branchCount, st.wikiPages, st.model, st.snippet, r.id);
        }
        db.exec('COMMIT');
      } catch (e) {
        try { db.exec('ROLLBACK'); } catch { /* ignore */ }
        throw e;
      }
    } else if (!convCols.has('wiki_pages')) {
      db.exec("ALTER TABLE convs ADD COLUMN wiki_pages INTEGER NOT NULL DEFAULT 0");
      const stBackfillW = db.prepare('UPDATE convs SET wiki_pages=? WHERE id=?');
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const r of db.prepare('SELECT id, data FROM convs').all()) {
          let parsed = null;
          try { parsed = JSON.parse(r.data); } catch { /* ignore */ }
          if (!parsed || typeof parsed !== 'object') continue;
          const st = convPreviewStats(parsed);
          if (st.wikiPages) stBackfillW.run(st.wikiPages, r.id);
        }
        db.exec('COMMIT');
      } catch (e) {
        try { db.exec('ROLLBACK'); } catch { /* ignore */ }
        throw e;
      }
    }
    if (!convCols.has('marks_json')) {
      db.exec("ALTER TABLE convs ADD COLUMN marks_json TEXT NOT NULL DEFAULT '[]'");
      const stBackfillM = db.prepare('UPDATE convs SET marks_json=? WHERE id=?');
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const r of db.prepare('SELECT id, data FROM convs').all()) {
          let parsed = null;
          try { parsed = JSON.parse(r.data); } catch { /* ignore */ }
          if (!parsed || typeof parsed !== 'object') continue;
          const mks = extractConvMarks(parsed);
          if (mks.length) stBackfillM.run(JSON.stringify(mks), r.id);
        }
        db.exec('COMMIT');
      } catch (e) {
        try { db.exec('ROLLBACK'); } catch { /* ignore */ }
        throw e;
      }
    }
    if (!convCols.has('marked')) {
      db.exec("ALTER TABLE convs ADD COLUMN marked INTEGER NOT NULL DEFAULT 0");
      const stBackfillMk = db.prepare('UPDATE convs SET marked=?, pins_json=? WHERE id=?');
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const r of db.prepare('SELECT id, pins_json, data FROM convs').all()) {
          let parsed = null;
          try { parsed = JSON.parse(r.data); } catch { /* ignore */ }
          if (!parsed || typeof parsed !== 'object') continue;
          const mk = parsed.marked ? 1 : 0;
          const nextPins = JSON.stringify(extractConvPins(parsed));
          if (mk || nextPins !== r.pins_json) stBackfillMk.run(mk, nextPins, r.id);
        }
        db.exec('COMMIT');
      } catch (e) {
        try { db.exec('ROLLBACK'); } catch { /* ignore */ }
        throw e;
      }
    }
  }

  // Prepared statements
  const convColNames = new Set(db.prepare('PRAGMA table_info(convs)').all().map((c) => c.name));
  const hasStatsCols = convColNames.has('wiki_pages');
  const hasMarksCol = convColNames.has('marks_json');
  const hasMarkedCol = convColNames.has('marked');
  const stListMeta = db.prepare(hasStatsCols ? `
    SELECT id, title, updated, created, pinned${hasMarkedCol ? ', marked' : ''}, archived, trashed, drop_cards,
           folder, has_doc, doc_name, asset, system_text, pins_json${hasMarksCol ? ', marks_json' : ''},
           msg_count, branch_count, wiki_pages, model_id, snippet
    FROM convs
  ` : `
    SELECT id, title, updated, created, pinned${hasMarkedCol ? ', marked' : ''}, archived, trashed, drop_cards,
           folder, has_doc, doc_name, asset, system_text, pins_json${hasMarksCol ? ', marks_json' : ''}
    FROM convs
  `);
  const stListConvs = db.prepare('SELECT id, data FROM convs');
  const stGetConv = db.prepare('SELECT rev, data FROM convs WHERE id = ?');
  const stGetConvRev = db.prepare('SELECT rev FROM convs WHERE id = ?');
  const stHasConv = db.prepare('SELECT 1 AS ok FROM convs WHERE id = ?');
  const stUpsertConv = db.prepare(`
    INSERT INTO convs (id, rev, updated, created, title, pinned, marked, archived, trashed, drop_cards,
                       folder, has_doc, doc_name, asset, system_text, pins_json, marks_json,
                       msg_count, branch_count, wiki_pages, model_id, snippet, data)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      rev=excluded.rev, updated=excluded.updated, created=excluded.created, title=excluded.title,
      pinned=excluded.pinned, marked=excluded.marked, archived=excluded.archived, trashed=excluded.trashed,
      drop_cards=excluded.drop_cards, folder=excluded.folder, has_doc=excluded.has_doc,
      doc_name=excluded.doc_name, asset=excluded.asset, system_text=excluded.system_text,
      pins_json=excluded.pins_json, marks_json=excluded.marks_json, msg_count=excluded.msg_count, branch_count=excluded.branch_count,
      wiki_pages=excluded.wiki_pages, model_id=excluded.model_id, snippet=excluded.snippet, data=excluded.data
  `);
  const stDeleteConv = db.prepare('DELETE FROM convs WHERE id = ?');
  const stDeleteConvLinks = db.prepare('DELETE FROM conv_links WHERE from_cid = ?');
  const stInsertConvLink = db.prepare(`
    INSERT INTO conv_links (from_cid, to_cid, from_tid, from_mid, from_wiki, from_title,
                            to_tid, to_mid, to_page, to_wiki, to_kind, via, quote, ts)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const stBacklinksOf = db.prepare(`
    SELECT l.from_cid, l.from_tid, l.from_mid, l.from_wiki, l.from_title,
           l.to_tid, l.to_mid, l.to_page, l.to_wiki, l.to_kind, l.via, l.quote, l.ts,
           c.title AS conv_title, c.folder AS conv_folder, c.updated AS conv_updated, c.archived AS conv_archived
    FROM conv_links l
    JOIN convs c ON c.id = l.from_cid
    WHERE l.to_cid = ? AND c.trashed = 0
    ORDER BY l.ts DESC, c.updated DESC
    LIMIT 200
  `);
  const stExpiredTrash = db.prepare('SELECT id, trashed, drop_cards FROM convs WHERE trashed > 0 AND trashed <= ?');

  const stListDocs = db.prepare('SELECT id, data FROM docs WHERE coll = ?');
  const stGetDoc = db.prepare('SELECT data FROM docs WHERE coll = ? AND id = ?');
  const stUpsertDoc = db.prepare(`
    INSERT INTO docs (coll, id, conv_id, data) VALUES (?, ?, ?, ?)
    ON CONFLICT(coll, id) DO UPDATE SET conv_id=excluded.conv_id, data=excluded.data
  `);
  const stDeleteDoc = db.prepare('DELETE FROM docs WHERE coll = ? AND id = ?');
  const stDeleteCardsOf = db.prepare("DELETE FROM docs WHERE coll = 'cards' AND conv_id = ?");

  const stGetLayout = db.prepare('SELECT data FROM layouts WHERE conv_id = ?');
  const stUpsertLayout = db.prepare(`
    INSERT INTO layouts (conv_id, data) VALUES (?, ?)
    ON CONFLICT(conv_id) DO UPDATE SET data=excluded.data
  `);
  const stDeleteLayout = db.prepare('DELETE FROM layouts WHERE conv_id = ?');

  const stDeletePassages = db.prepare('DELETE FROM passages WHERE cid = ?');
  const stPassagesOf = db.prepare('SELECT rowid, idx, k, tid, mid, p, n, o, x FROM passages WHERE cid = ?');
  const stDeletePassageRow = db.prepare('DELETE FROM passages WHERE rowid = ?');
  const stHasDocPassages = db.prepare("SELECT 1 AS ok FROM passages WHERE cid = ? AND k = 'd' LIMIT 1");
  const stInsertPassage = db.prepare(`
    INSERT INTO passages (cid, idx, k, tid, mid, p, n, o, x) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const stGetBranchTitle = db.prepare("SELECT x FROM passages WHERE cid = ? AND k = 'bt' AND tid = ? LIMIT 1");
  const stVocabPrefix = db.prepare(
    'SELECT term, doc FROM passages_vocab WHERE term >= ? AND term < ? AND length(term) BETWEEN ? AND ?'
  );
  const searchSql = (extraWhere) => db.prepare(`
    SELECT p.cid, p.k, p.tid, p.mid, p.p, p.n, p.o, p.x, bm25(passages_fts) AS rank
    FROM passages_fts
    JOIN passages p ON p.rowid = passages_fts.rowid
    JOIN convs c ON c.id = p.cid
    WHERE passages_fts MATCH ? AND c.trashed = 0${extraWhere}
    ORDER BY rank
    LIMIT 400
  `);
  const stSearchAll = searchSql('');
  const stSearchConv = searchSql(' AND p.cid = ?');
  const stSearchFolder = searchSql(' AND lower(c.folder) = lower(?)');
  const stSearchThreadDoc = searchSql(" AND p.cid = ? AND p.k = 'd'");
  const stSearchThreadMsg = searchSql(" AND p.cid = ? AND p.k != 'd' AND p.tid = ?");
  const stDocPagesRange = db.prepare("SELECT p, n, o, x FROM passages WHERE cid = ? AND k = 'd' AND p >= ? AND p <= ? ORDER BY p, n");
  const stDocPagesTotal = db.prepare("SELECT COALESCE(MAX(p), 0) AS total FROM passages WHERE cid = ? AND k = 'd'");

  const stAllAssetsConvs = db.prepare('SELECT data FROM convs');
  const stAllAssetsCards = db.prepare("SELECT data FROM docs WHERE coll = 'cards'");
  const stListConvStorage = db.prepare(`
    SELECT id, title, updated, trashed, archived, folder, doc_name, asset,
           length(CAST(data AS BLOB)) AS bytes, data
    FROM convs
  `);

  function tx(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const res = fn();
      db.exec('COMMIT');
      return res;
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch { /* ignore */ }
      throw e;
    }
  }

  function syncConvLinks(id, d) {
    stDeleteConvLinks.run(id);
    if (!d || typeof d !== 'object') return;
    const links = extractConvLinks(d.id ? d : { ...d, id }, { externalOnly: true });
    for (const l of links) {
      stInsertConvLink.run(
        id, l.toCid, l.fromTid, l.fromMid, l.fromWiki, l.fromTitle,
        l.toTid, l.toMid, l.toPage, l.toWiki, l.toKind, l.via, l.quote, l.ts
      );
    }
  }

  function writeConvRow(id, d) {
    const m = extractConvMeta(id, d);
    stUpsertConv.run(
      id, m.rev, m.updated, m.created, m.title, m.pinned, m.marked, m.archived, m.trashed, m.drop_cards,
      m.folder, m.has_doc, m.doc_name, m.asset, m.system_text, m.pins_json, m.marks_json,
      m.msg_count, m.branch_count, m.wiki_pages, m.model_id, m.snippet, JSON.stringify(d)
    );
    syncConvLinks(id, d);
  }

  // Make cid's passages equal the index's entries, touching only the ones that changed: a save that adds one
  // message to a long conversation inserts that message's passages and leaves every other row (and its FTS5
  // entry) alone, instead of deleting and re-adding them all. Rows are compared on everything stored
  // (k, tid, mid, p, n, o, x); idx is only an insertion counter, so kept rows keep theirs.
  // With keepDoc (and doc passages present) the document's rows are left as they are and its entries ignored.
  const passageKey = (r) => JSON.stringify([String(r.k || ''), String(r.tid || ''), String(r.mid || ''), Number(r.p || 0), Number(r.n || 0), Number(r.o || 0), r.x]);
  function syncPassages(cid, indexDoc) {
    const entries = Array.isArray(indexDoc && indexDoc.e) ? indexDoc.e : [];
    const preserveDoc = !!(indexDoc && indexDoc.keepDoc && stHasDocPassages.get(cid));
    const old = new Map();   // key -> rowids (the same passage can occur twice)
    let nextIdx = 0;
    for (const r of stPassagesOf.all(cid)) {
      nextIdx = Math.max(nextIdx, Number(r.idx) + 1);
      if (preserveDoc && r.k === 'd') continue;
      const k = passageKey(r);
      const a = old.get(k);
      if (a) a.push(r.rowid); else old.set(k, [r.rowid]);
    }
    for (const e of entries) {
      if (!e || typeof e.x !== 'string') continue;
      if (preserveDoc && e.k === 'd') continue;
      const a = old.get(passageKey(e));
      if (a && a.length) { a.pop(); continue; }   // already there
      stInsertPassage.run(
        cid, nextIdx++, String(e.k || ''), String(e.tid || ''), String(e.mid || ''),
        Number(e.p || 0), Number(e.n || 0), Number(e.o || 0), e.x
      );
    }
    for (const a of old.values()) for (const rowid of a) stDeletePassageRow.run(rowid);
  }

  // Non-destructive one-time migration from legacy JSON folders (convs, cards, index, skills, prompts, layouts).
  function migrateLegacyJson() {
    const legacyColls = ['convs', 'cards', 'index', 'skills', 'prompts', 'layouts'];
    const present = legacyColls.filter((c) => existsSync(path.join(dataDir, c)));
    if (!present.length) return 0;

    const already = db.prepare('SELECT (SELECT COUNT(*) FROM convs) + (SELECT COUNT(*) FROM docs) + (SELECT COUNT(*) FROM layouts) AS n').get();
    if (already && already.n > 0) return 0;

    let migrated = 0;
    tx(() => {
      for (const coll of present) {
        const dir = path.join(dataDir, coll);
        let names = [];
        try { names = readdirSync(dir).filter((n) => n.endsWith('.json')); } catch { continue; }
        for (const n of names) {
          const id = n.slice(0, -5);
          let d;
          try { d = JSON.parse(readFileSync(path.join(dir, n), 'utf8')); } catch { continue; }
          if (!d || typeof d !== 'object') continue;
          if (coll === 'convs') {
            writeConvRow(id, d);
          } else if (coll === 'layouts') {
            stUpsertLayout.run(id, JSON.stringify(d));
          } else {
            const convId = coll === 'cards' ? String(d.conv || '') : '';
            stUpsertDoc.run(coll, id, convId, JSON.stringify(d));
            if (coll === 'index') syncPassages(id, d);
          }
          migrated++;
        }
      }
    });

    // Move migrated legacy directories into data/_legacy_json/ as a safe backup so they won't be re-imported.
    const backupDir = path.join(dataDir, '_legacy_json');
    try {
      mkdirSync(backupDir, { recursive: true });
      for (const coll of present) {
        const src = path.join(dataDir, coll);
        let dst = path.join(backupDir, coll);
        if (existsSync(dst)) dst = path.join(backupDir, `${coll}-${Date.now()}`);
        try { renameSync(src, dst); } catch { /* ignore */ }
      }
    } catch { /* ignore */ }

    return migrated;
  }

  const migratedCount = readOnly ? 0 : migrateLegacyJson();

  function listConvMeta() {
    return stListMeta.all().map((r) => ({ id: r.id, data: rowToMeta(r) }));
  }

  function listDocs(coll) {
    const rows = coll === 'convs' ? stListConvs.all() : stListDocs.all(coll);
    const out = [];
    for (const r of rows) {
      try { out.push({ id: r.id, data: JSON.parse(r.data) }); } catch { /* skip corrupt */ }
    }
    return out;
  }

  function readDoc(coll, id) {
    const r = coll === 'convs' ? stGetConv.get(id) : stGetDoc.get(coll, id);
    if (!r) return null;
    try { return JSON.parse(r.data); } catch { return null; }
  }

  function getRev(coll, id) {
    if (coll === 'convs') {
      const r = stGetConvRev.get(id);
      return r ? Number(r.rev || 0) : null;
    }
    const d = readDoc(coll, id);
    return d === null ? null : Number(d.rev || 0);
  }

  function hasConv(id) {
    return !!stHasConv.get(id);
  }

  function putDoc(coll, id, d) {
    tx(() => {
      if (coll === 'index') {
        const cur = stGetDoc.get('index', id);
        if (cur) {
          try {
            const old = JSON.parse(cur.data);
            if (Number(old && old.rev) > 0 && Number(d && d.rev) > 0 && Number(d.rev) < Number(old.rev)) return;
          } catch { /* overwrite corrupt */ }
        }
      }
      const convId = coll === 'cards' ? String(d.conv || '') : '';
      stUpsertDoc.run(coll, id, convId, JSON.stringify(d));
      if (coll === 'index') syncPassages(id, d);
    });
  }

  function wouldClobberFinishedReply(prevData, nextData) {
    const pm = prevData && prevData.msgs, nm = nextData && nextData.msgs;
    if (!pm || !nm) return false;
    for (const [mid, prev] of Object.entries(pm)) {
      const next = nm[mid];
      if (
        prev && next && (prev.role === 'assistant' || prev.role === 'note') &&
        !prev.run && !prev.error && !prev.cut && String(prev.content || '').trim() &&
        next.run
      ) return true;
    }
    return false;
  }

  function saveConv(id, d, baseRev) {
    return tx(() => {
      const cur = stGetConv.get(id);
      if (baseRev !== undefined) {
        if (!cur && Number(baseRev) > 0) return { status: 410, error: 'This conversation was deleted.' };
        if (cur) {
          const prevData = JSON.parse(cur.data);
          if (Number(cur.rev || 0) !== Number(baseRev) || wouldClobberFinishedReply(prevData, d)) {
            return { status: 409, error: 'Changed elsewhere', current: prevData };
          }
        }
      }
      d.rev = (cur ? Number(cur.rev || 0) : 0) + 1;
      writeConvRow(id, d);
      return { status: 200, rev: d.rev };
    });
  }

  function updateConv(id, fn) {
    return tx(() => {
      const cur = stGetConv.get(id);
      if (!cur) return false;
      const d = JSON.parse(cur.data);
      if (!fn(d)) return false;
      d.rev = Number(cur.rev || 0) + 1;
      d.updated = Date.now();
      writeConvRow(id, d);
      return true;
    });
  }

  function patchDoc(coll, id, patch) {
    return tx(() => {
      const d = readDoc(coll, id);
      if (d === null) return false;
      Object.assign(d, patch);
      if (coll === 'convs') {
        d.rev = Number(d.rev || 0) + 1;
        writeConvRow(id, d);
      } else {
        const convId = coll === 'cards' ? String(d.conv || '') : '';
        stUpsertDoc.run(coll, id, convId, JSON.stringify(d));
        if (coll === 'index') syncPassages(id, d);
      }
      return true;
    });
  }

  function deleteDoc(coll, id) {
    tx(() => {
      if (coll === 'convs') {
        stDeleteConv.run(id);
        stDeleteConvLinks.run(id);
        stDeleteLayout.run(id);
        stDeleteDoc.run('index', id);
        stDeleteDoc.run('share_sync', id);
        stDeletePassages.run(id);
      } else {
        stDeleteDoc.run(coll, id);
        if (coll === 'index') stDeletePassages.run(id);
      }
    });
  }

  function getLayout(convId) {
    const r = stGetLayout.get(convId);
    if (!r) return { devices: {} };
    try {
      const d = JSON.parse(r.data);
      return d && d.devices ? d : { devices: {} };
    } catch { return { devices: {} }; }
  }

  function putLayout(convId, device, ui, layoutDays) {
    return tx(() => {
      if (!stHasConv.get(convId)) return false;
      const d = getLayout(convId);
      const now = Date.now();
      const devices = {};
      for (const [k, v] of Object.entries(d.devices || {})) {
        if (v && now - (v.at || 0) < layoutDays * 864e5) devices[k] = v;
      }
      devices[device] = { ui, at: now };
      stUpsertLayout.run(convId, JSON.stringify({ devices }));
      return true;
    });
  }

  function allUsedAssets() {
    const used = new Set();
    const scan = (rows) => {
      for (const r of rows) {
        if (typeof r.data !== 'string') continue;
        for (const m of r.data.matchAll(/"asset(?:Id)?":"([a-f0-9]{32})"/g)) used.add(m[1]);
      }
    };
    scan(stAllAssetsConvs.all());
    scan(stAllAssetsCards.all());
    return used;
  }

  function listConvStorage() {
    return stListConvStorage.all().map((r) => {
      const assets = new Set();
      if (r.asset && /^[a-f0-9]{32}$/.test(r.asset)) assets.add(r.asset);
      if (typeof r.data === 'string') {
        for (const m of r.data.matchAll(/"asset(?:Id)?":"([a-f0-9]{32})"/g)) assets.add(m[1]);
      }
      return {
        id: r.id,
        title: r.title || '',
        updated: Number(r.updated || 0),
        trashed: Number(r.trashed || 0),
        archived: !!r.archived,
        folder: r.folder || '',
        docName: r.doc_name || '',
        docAsset: r.asset || '',
        chatBytes: Number(r.bytes || 0),
        assets: [...assets],
      };
    });
  }

  function purgeTrash(trashDays) {
    const cutoff = Date.now() - trashDays * 864e5;
    return tx(() => {
      const rows = stExpiredTrash.all(cutoff);
      let gone = 0;
      for (const r of rows) {
        stDeleteConv.run(r.id);
        stDeleteLayout.run(r.id);
        stDeleteDoc.run('index', r.id);
        stDeleteDoc.run('share_sync', r.id);
        stDeletePassages.run(r.id);
        if (r.drop_cards) stDeleteCardsOf.run(r.id);
        gone++;
      }
      return gone;
    });
  }

  // Server-side FTS5 search with the same ranking rules as the client:
  // exact phrase first, then more typed words matched, then kind-boosted BM25.
  function searchPassages(q, opts = {}) {
    const raw = String(q || '').trim();
    if (!raw) return [];
    const words = raw.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
    if (!words.length) return [];

    const scope = opts.scope === 'conv' || opts.scope === 'thread' || opts.scope === 'folder' || opts.scope === 'cids' ? opts.scope : 'all';
    const cid = String(opts.cid || '');
    const tid = String(opts.tid || '');
    const folder = String(opts.folder || '');
    const cids = Array.isArray(opts.cids) ? [...new Set(opts.cids.map((x) => String(x || '').trim()).filter(Boolean))].slice(0, 200) : [];
    const limit = Math.min(Math.max(Number(opts.limit) || 120, 1), 300);

    const qTok = (w, prefix) => {
      const safe = w.replace(/"/g, '""');
      return prefix ? `"${safe}"*` : `"${safe}"`;
    };
    const ftsTokens = words.map((w, i) => qTok(w, i === words.length - 1 && w.length > 1));

    let stmt = stSearchAll;
    const baseParams = [];
    if (scope === 'cids') {
      if (!cids.length) return [];
      stmt = searchSql(` AND p.cid IN (${cids.map(() => '?').join(',')})`);
      baseParams.push(...cids);
    } else if (scope === 'folder' && folder) {
      stmt = stSearchFolder;
      baseParams.push(folder);
    } else if (scope === 'conv' && cid) {
      stmt = stSearchConv;
      baseParams.push(cid);
    } else if (scope === 'thread' && cid) {
      if (tid === 'doc') {
        stmt = stSearchThreadDoc;
        baseParams.push(cid);
      } else {
        stmt = stSearchThreadMsg;
        baseParams.push(cid, tid);
      }
    }
    const runMatch = (expr) => {
      try { return stmt.all(expr, ...baseParams); } catch { return []; }
    };

    let matchedTerms = [...words];
    let rows = runMatch(ftsTokens.join(' '));

    // Typo-tolerant fallback via fts5vocab (matches MiniSearch's fuzzy: 0.2 for words >= 5 chars)
    if (!rows.length) {
      const fuzzyParts = [];
      const extraTerms = new Set(words);
      let expanded = false;
      for (let i = 0; i < words.length; i++) {
        const w = words[i];
        const base = qTok(w, i === words.length - 1 && w.length > 1);
        if (w.length < 5) {
          fuzzyParts.push(base);
          continue;
        }
        const maxD = Math.min(2, Math.floor(w.length * 0.2));
        const cands = [];
        const chars = [...w];
        const prefixes = chars.length > 1 && chars[1] !== chars[0] ? [chars[0], chars[1]] : [chars[0]];
        for (const ch of prefixes) {
          const nextCh = String.fromCodePoint(ch.codePointAt(0) + 1);
          for (const r of stVocabPrefix.all(ch, nextCh, w.length - maxD, w.length + maxD)) {
            const d = editDistBounded(w, r.term, maxD);
            if (d <= maxD) cands.push({ term: r.term, d, doc: r.doc });
          }
        }
        if (cands.length) {
          cands.sort((a, b) => (a.d - b.d) || (b.doc - a.doc));
          const top = cands.slice(0, 6).map((c) => c.term);
          for (const t of top) extraTerms.add(t);
          fuzzyParts.push('(' + [base, ...top.map((t) => qTok(t, false))].join(' OR ') + ')');
          expanded = true;
        } else {
          fuzzyParts.push(base);
        }
      }
      if (expanded) {
        // an explicit AND: FTS5 rejects a parenthesised group next to another term without one ("syntax error
        // near ("), which runMatch swallows, so every multi-word query with a typo fell through to the OR below
        rows = runMatch(fuzzyParts.join(' AND '));
        if (!rows.length && fuzzyParts.length > 1) rows = runMatch(fuzzyParts.join(' OR '));
        if (rows.length) matchedTerms = [...extraTerms];
      }
    }

    if (!rows.length && ftsTokens.length > 1) {
      rows = runMatch(ftsTokens.join(' OR '));
    }
    if (!rows.length) return [];

    const ranked = rankHits(rows.map((r) => ({
      cid: r.cid,
      k: r.k,
      tid: r.tid || undefined,
      mid: r.mid || undefined,
      p: r.p || undefined,
      n: r.n || 0,
      o: r.o || 0,
      x: r.x,
      // SQLite bm25() is negative (more negative = better match); rankHits sorts by phrase and typed words first
      score: ((KIND[r.k] || [0, 1])[1]) * (1 + Math.max(0, -Number(r.rank || 0))),
      terms: matchedTerms,
    })), raw);   // the same rules as the page's search (web/js/searchrank.js)

    // One best passage per message/branch/page, and attach branch title (bt)
    const seen = new Set();
    const btCache = new Map();
    const out = [];
    for (const r of ranked) {
      const key = r.cid + '|' + (r.mid || '') + '|' + r.k + '|' + (r.k === 'd' ? r.p : (r.k === 'bt' || r.k === 'h') ? r.tid : '');
      if (seen.has(key)) continue;
      seen.add(key);
      if (r.tid && r.tid !== 'main' && r.k !== 'd' && r.k !== 'ct') {
        const btk = r.cid + '|' + r.tid;
        if (!btCache.has(btk)) {
          const btRow = stGetBranchTitle.get(r.cid, r.tid);
          btCache.set(btk, btRow ? btRow.x : '');
        }
        const bt = btCache.get(btk);
        if (bt) r.bt = bt;
      }
      out.push(r);
      if (out.length >= limit) break;
    }
    return out;
  }

  function getDocPages(cid, from, to) {
    const tot = stDocPagesTotal.get(cid);
    const total = Number((tot && tot.total) || 0);
    if (!total) return { total: 0, pages: {} };
    const a = Math.max(1, Math.min(total, Number(from) || 1));
    const b = Math.max(a, Math.min(total, Math.min(a + 7, Number(to) || a)));
    const by = new Map();
    for (const r of stDocPagesRange.all(cid, a, b)) {
      const list = by.get(r.p) || [];
      list.push(r);
      by.set(r.p, list);
    }
    const pages = {};
    for (let p = a; p <= b; p++) {
      const rows = by.get(p) || [];
      pages[p] = rows.map((r) => r.x.slice(r.o || 0)).join(' ');
    }
    return { total, pages };
  }

  function getAllDocPages(cid) {
    const tot = stDocPagesTotal.get(cid);
    const total = Number((tot && tot.total) || 0);
    if (!total) return null;
    const by = new Map();
    for (const r of stDocPagesRange.all(cid, 1, total)) {
      const list = by.get(r.p) || [];
      list.push(r);
      by.set(r.p, list);
    }
    const pages = [];
    for (let p = 1; p <= total; p++) {
      const rows = by.get(p) || [];
      pages.push(rows.map((r) => r.x.slice(r.o || 0)).join(' '));
    }
    return pages;
  }

  function getBacklinks(toCid) {
    if (!toCid) return [];
    return stBacklinksOf.all(toCid).map((r) => ({
      fromCid: r.from_cid,
      fromConvTitle: r.conv_title || 'Conversation',
      fromConvFolder: r.conv_folder || '',
      fromConvUpdated: Number(r.conv_updated || 0),
      fromConvArchived: !!r.conv_archived,
      fromTid: r.from_tid || '',
      fromMid: r.from_mid || '',
      fromWiki: r.from_wiki || '',
      fromTitle: r.from_title || '',
      toCid,
      toTid: r.to_tid || '',
      toMid: r.to_mid || '',
      toPage: Number(r.to_page || 0) || 0,
      toWiki: r.to_wiki || '',
      toKind: r.to_kind || 'conv',
      via: r.via || 'ref',
      quote: r.quote || '',
      ts: Number(r.ts || 0) || 0,
    }));
  }

  return {
    db,
    dbPath,
    migratedCount,
    recordShare(host, id, title, bytes, expires, key = '', meta = {}) {
      const convId = typeof meta.convId === 'string' ? meta.convId : '';
      const branchId = typeof meta.branchId === 'string' ? meta.branchId : '';
      const options = meta.options && typeof meta.options === 'object' ? JSON.stringify(meta.options) : '';
      const updated = Number.isSafeInteger(meta.updated) ? meta.updated : 0;
      db.prepare('INSERT INTO hosted_shares (host, id, title, bytes, expires, key, conv_id, branch_id, options, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(host, id, title, bytes, expires, key || '', convId, branchId, options, updated);
    },
    updateShare(host, id, title, bytes, expires, meta = {}) {
      const cur = db.prepare('SELECT conv_id, branch_id, options FROM hosted_shares WHERE host=? AND id=?').get(host, id);
      if (!cur) return false;
      const convId = typeof meta.convId === 'string' ? meta.convId : cur.conv_id;
      const branchId = typeof meta.branchId === 'string' ? meta.branchId : cur.branch_id;
      const options = meta.options && typeof meta.options === 'object' ? JSON.stringify(meta.options) : cur.options;
      const updated = Number.isSafeInteger(meta.updated) ? meta.updated : Date.now();
      db.prepare('UPDATE hosted_shares SET title=?, bytes=?, expires=?, conv_id=?, branch_id=?, options=?, updated=? WHERE host=? AND id=?')
        .run(title, bytes, expires, convId, branchId, options, updated, host, id);
      return true;
    },
    listShares(host) {
      const now = Date.now();
      // Keep recently expired shares (up to 365 days) so the publisher can revive the same URL by updating, or retire explicitly.
      db.prepare('DELETE FROM hosted_shares WHERE expires <= ?').run(now - 365 * 864e5);
      return db.prepare('SELECT id,title,bytes,expires,key,conv_id,branch_id,options,updated FROM hosted_shares WHERE host=? ORDER BY expires DESC, rowid DESC').all(host)
        .map(({ id, title, bytes, expires, key, conv_id, branch_id, options, updated }) => {
          let parsedOpts = null;
          if (options) { try { parsedOpts = JSON.parse(options); } catch { /* ignore */ } }
          return {
            id, title, bytes, expires,
            ...(key ? { key } : {}),
            ...(conv_id ? { convId: conv_id } : {}),
            ...(branch_id ? { branchId: branch_id } : {}),
            ...(parsedOpts ? { options: parsedOpts } : {}),
            ...(updated ? { updated } : {}),
            ...(expires <= now ? { expired: true } : {}),
          };
        });
    },
    hasShare(host, id) {
      return !!db.prepare('SELECT 1 FROM hosted_shares WHERE host=? AND id=?').get(host, id);
    },
    forgetShare(host, id) {
      db.prepare('DELETE FROM hosted_shares WHERE host=? AND id=?').run(host, id);
    },
    listConvMeta,
    listDocs,
    readDoc,
    getRev,
    hasConv,
    putDoc,
    saveConv,
    updateConv,
    patchDoc,
    deleteDoc,
    getLayout,
    putLayout,
    allUsedAssets,
    listConvStorage,
    purgeTrash,
    searchPassages,
    getDocPages,
    getAllDocPages,
    getBacklinks,
    close: () => db.close(),
  };
}
