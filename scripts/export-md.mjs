#!/usr/bin/env node
// Read-only Markdown exporter for Digress's SQLite database (zero dependencies, Node >= 22.5).
// Exports a folder (or selected conversations) into clean, deterministic Markdown files suitable
// for Git repos, Obsidian, or coding agents.
//
// Usage:
//   node scripts/export-md.mjs --list-folders [--data <dir>]
//   node scripts/export-md.mjs --folder "Reading" --out ~/notes/digress
//   node scripts/export-md.mjs --id <convId> --out <dir>
//   node scripts/export-md.mjs --all --out <dir>

import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../server/db.mjs';

const __filename = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(__filename), '..');
const MARKER = '.digress-export';

// Matches inline cite quotes injected by model citations: [[cite:...]]
function stripCiteQuotes(text) {
  return String(text || '').replace(/\[\[cite:[^\]]*\]\]/g, '').trim();
}

// Replace huge inline data:image/... URIs in markdown docs so git stays text-only and small.
function stripInlineDataImages(md) {
  return String(md || '').replace(
    /!\[([^\]]*)\]\(data:image\/[^)\s]+\)/gi,
    (_, alt) => `*[Image${alt ? `: ${alt}` : ''}]*`,
  );
}

function slugify(str) {
  const s = String(str || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
  return s || 'conversation';
}

function docPagesLabel(t) {
  const p = (t.anchorPage ?? 0) + 1;
  const end = t.anchorEnd && typeof t.anchorEnd.page === 'number' ? t.anchorEnd.page + 1 : null;
  return end && end !== p ? `pp. ${p}–${end}` : `p. ${p}`;
}

export function renderConvMarkdown(c, opts = {}) {
  const { docFile = null, cards = [] } = opts;
  const threads = c.threads || {};
  const msgs = c.msgs || {};
  const order = c.order || {};

  const kids = (tid) =>
    Object.values(threads)
      .filter((t) => t && t.parent === tid && !t.alt && !t.hidden)
      .sort((a, b) => (a.created || 0) - (b.created || 0) || String(a.id).localeCompare(String(b.id)));

  const out = [`# ${c.title || 'Conversation'}`, ''];

  const meta = [];
  if (c.folder) meta.push(`Folder: **${c.folder}**`);
  if (c.doc) {
    const docName = c.doc.name || 'Document';
    meta.push(docFile ? `Document: [${docName}](./${docFile})` : `Document: ${docName}`);
    if (c.doc.source) meta.push(`Source: ${c.doc.source}`);
  }
  if (meta.length) {
    out.push(meta.join(' · '), '');
  }

  const walk = (tid, depth) => {
    const t = threads[tid];
    if (!t || t.hidden) return;
    const h = '#'.repeat(Math.min(6, 2 + depth));
    out.push(`${h} ${tid === 'main' ? 'Main thread' : (t.title || 'Branch')}`, '');

    if (t.parent) {
      const p = threads[t.parent];
      let from;
      if (t.anchorMsg === 'DOC') {
        from = `the document${t.anchorPage != null ? `, ${docPagesLabel(t)}` : ''}`;
      } else if (t.anchorMsg === 'CLIP') {
        from = `${t.anchorTitle ? `“${t.anchorTitle}”` : 'a clipping'}${t.anchorUrl ? ` (${t.anchorUrl})` : ''}`;
      } else {
        from = t.parent === 'main' ? 'the main thread' : `“${(p && p.title) || 'a branch'}”`;
      }
      if (t.anchorText) {
        out.push(`> ${String(t.anchorText).replace(/\s+/g, ' ').trim()}`);
      }
      out.push(`*Branched from ${from}${t.anchorText ? '' : ' (the whole reply)'}.*`, '');
    }

    for (const mid of order[tid] || []) {
      const m = msgs[mid];
      if (!m) continue;
      const x = stripCiteQuotes(m.content || m.text || '');
      if (m.role === 'user') {
        const imgCount = (m.images || []).length;
        const imgNote = imgCount ? ` *(${imgCount} image${imgCount > 1 ? 's' : ''})*` : '';
        if (x || imgNote) out.push(`**You:** ${x}${imgNote}`, '');
      } else if (m.role === 'note') {
        const f = threads[m.fromThread];
        out.push(`> **Takeaway from “${(f && f.title) || m.fromTitle || 'a branch'}”:**`);
        for (const line of x.split('\n')) out.push(`> ${line}`);
        out.push('');
      } else if (m.role === 'assistant') {
        if (x) out.push(x, '');
      }
    }

    for (const k of kids(tid)) walk(k.id, depth + 1);
  };

  walk('main', 0);

  if (cards.length) {
    out.push('## Flashcards', '');
    for (const card of cards) {
      out.push(`- **Q:** ${String(card.front || '').replace(/\s+/g, ' ').trim()}`);
      out.push(`  **A:** ${String(card.back || '').replace(/\s+/g, ' ').trim()}`);
    }
    out.push('');
  }

  return out.filter((l, i, a) => !(l === '' && a[i - 1] === '')).join('\n').trim() + '\n';
}

export function renderDocMarkdown(c, pdfPages) {
  if (!c.doc) return null;
  const title = c.doc.name || c.title || 'Document';
  const out = [`# ${title}`, ''];
  if (c.doc.source) {
    out.push(`*Source: ${c.doc.source}*`, '');
  }

  if (typeof c.doc.text === 'string' && c.doc.text.trim()) {
    out.push(stripInlineDataImages(c.doc.text).trim(), '');
    return out.join('\n');
  }

  if (Array.isArray(pdfPages) && pdfPages.length) {
    for (let i = 0; i < pdfPages.length; i++) {
      const pageText = String(pdfPages[i] || '').trim();
      if (!pageText) continue;
      out.push(`## Page ${i + 1}`, '', pageText, '');
    }
    return out.length > 2 ? out.join('\n') : null;
  }

  return null;
}

function groupCardsByConv(db) {
  const byConv = new Map();
  for (const { id, data: card } of db.listDocs('cards')) {
    if (!card || card.status === 'inbox' || (!card.front && !card.back) || !card.conv) continue;
    const list = byConv.get(card.conv) || [];
    list.push({ ...card, id: card.id || id });
    byConv.set(card.conv, list);
  }
  for (const list of byConv.values()) {
    list.sort((a, b) => String(a.id).localeCompare(String(b.id)));
  }
  return byConv;
}

export function exportFromDb(opts) {
  const {
    dbPath,
    outDir,
    folders = [],
    ids = [],
    all = false,
    includeArchived = false,
    includeCards = true,
  } = opts;

  if (!existsSync(dbPath)) {
    throw new Error(`Database not found: ${dbPath}`);
  }
  if (!outDir) {
    throw new Error('Missing --out <dir>');
  }

  // Safety guard: never clean/overwrite a non-empty directory without our marker file.
  const markerPath = path.join(outDir, MARKER);
  let prevFiles = [];
  if (existsSync(outDir)) {
    const entries = readdirSync(outDir);
    if (entries.length > 0 && !existsSync(markerPath)) {
      throw new Error(
        `Refusing to write into non-empty directory without ${MARKER}: ${outDir}\n` +
        'Use an empty or new directory (e.g. --out ~/notes/digress).'
      );
    }
    if (existsSync(markerPath)) {
      try {
        const prev = JSON.parse(readFileSync(markerPath, 'utf8'));
        if (Array.isArray(prev.files)) prevFiles = prev.files;
      } catch {
        // ignore corrupt marker; we will rewrite it
      }
    }
  } else {
    mkdirSync(outDir, { recursive: true });
  }

  const db = openDb(path.dirname(dbPath), { dbPath, readOnly: true });
  try {
    const metas = db.listConvMeta();
    const folderSet = new Set(folders.map((f) => f.toLowerCase()));
    const idSet = new Set(ids);

    const selected = [];
    for (const { id, data: m } of metas) {
      if (m.trashed) continue;
      if (!includeArchived && m.archived) continue;
      const match =
        all ||
        (folderSet.size > 0 && folderSet.has(String(m.folder || '').toLowerCase())) ||
        (idSet.size > 0 && idSet.has(id));
      if (!match) continue;
      const conv = db.readDoc('convs', id);
      if (!conv) continue;
      conv.id = conv.id || id;
      conv.folder = conv.folder ?? m.folder ?? '';
      selected.push(conv);
    }

    // Deterministic ordering: title (case-insensitive), then id
    selected.sort(
      (a, b) =>
        String(a.title || '').toLowerCase().localeCompare(String(b.title || '').toLowerCase()) ||
        String(a.id).localeCompare(String(b.id)),
    );

    // Deterministic slugs with collision disambiguation
    const slugCounts = new Map();
    for (const c of selected) {
      const s = slugify(c.title || (c.doc && c.doc.name) || c.id);
      slugCounts.set(s, (slugCounts.get(s) || 0) + 1);
    }

    const cardsByConv = includeCards ? groupCardsByConv(db) : new Map();
    const generated = new Map(); // filename -> content
    const indexRows = [];

    for (const c of selected) {
      const baseSlug = slugify(c.title || (c.doc && c.doc.name) || c.id);
      const slug = slugCounts.get(baseSlug) > 1 ? `${baseSlug}-${String(c.id).slice(0, 6)}` : baseSlug;
      const convFile = `${slug}.md`;
      const docFile = `${slug}.doc.md`;

      const pdfPages = c.doc && !c.doc.text ? db.getAllDocPages(c.id) : null;
      const docMd = renderDocMarkdown(c, pdfPages);
      const hasDocFile = Boolean(docMd);
      if (hasDocFile) {
        generated.set(docFile, docMd);
      }

      const cards = cardsByConv.get(c.id) || [];
      const convMd = renderConvMarkdown(c, { docFile: hasDocFile ? docFile : null, cards });
      generated.set(convFile, convMd);

      const branchCount = Object.values(c.threads || {}).filter(
        (t) => t && t.id !== 'main' && !t.alt && !t.hidden,
      ).length;
      const takeawayCount = Object.values(c.msgs || {}).filter((m) => m && m.role === 'note').length;

      indexRows.push({
        title: c.title || 'Conversation',
        folder: c.folder || '',
        convFile,
        docFile: hasDocFile ? docFile : null,
        docName: c.doc ? (c.doc.name || 'Document') : '',
        branchCount,
        takeawayCount,
        cardCount: cards.length,
      });
    }

    // Build INDEX.md (use canonical folder casing from matched conversations when available)
    const canonicalFolders = new Map();
    for (const c of selected) {
      if (c.folder) canonicalFolders.set(c.folder.toLowerCase(), c.folder);
    }
    const displayFolders = folders.map((f) => canonicalFolders.get(f.toLowerCase()) || f);
    const scopeLabel = all
      ? 'All conversations'
      : displayFolders.length
        ? displayFolders.join(', ')
        : `${ids.length} conversation${ids.length === 1 ? '' : 's'}`;
    const idxOut = [
      `# Digress Notes — ${scopeLabel}`,
      '',
      '*Read-only export from Digress. Do not edit files in this directory; they are regenerated on sync.*',
      '',
    ];
    if (!indexRows.length) {
      idxOut.push('*No matching conversations found.*', '');
    } else {
      for (const row of indexRows) {
        const parts = [`[${row.title}](./${row.convFile})`];
        if (row.docFile) parts.push(`([document](./${row.docFile}))`);
        const stats = [];
        if (row.branchCount) stats.push(`${row.branchCount} branch${row.branchCount === 1 ? '' : 'es'}`);
        if (row.takeawayCount) stats.push(`${row.takeawayCount} takeaway${row.takeawayCount === 1 ? '' : 's'}`);
        if (row.cardCount) stats.push(`${row.cardCount} card${row.cardCount === 1 ? '' : 's'}`);
        const suffix = stats.length ? ` — ${stats.join(', ')}` : '';
        idxOut.push(`- ${parts.join(' ')}${suffix}`);
      }
      idxOut.push('');
    }
    generated.set('INDEX.md', idxOut.join('\n'));

    // Remove previously generated files that are no longer part of this export
    for (const oldFile of prevFiles) {
      if (!generated.has(oldFile) && !oldFile.includes('/') && !oldFile.includes('\\')) {
        const p = path.join(outDir, oldFile);
        if (existsSync(p)) unlinkSync(p);
      }
    }

    // Write new files deterministically
    const sortedNames = [...generated.keys()].sort();
    for (const name of sortedNames) {
      writeFileSync(path.join(outDir, name), generated.get(name), 'utf8');
    }

    // Write manifest marker
    writeFileSync(
      markerPath,
      JSON.stringify({ version: 1, files: sortedNames }, null, 2) + '\n',
      'utf8',
    );

    return { count: selected.length, files: sortedNames };
  } finally {
    db.close();
  }
}

export function listFolders(dbPath, includeArchived = false) {
  if (!existsSync(dbPath)) {
    throw new Error(`Database not found: ${dbPath}`);
  }
  const db = openDb(path.dirname(dbPath), { dbPath, readOnly: true });
  try {
    const counts = new Map();
    for (const { data: m } of db.listConvMeta()) {
      if (m.trashed) continue;
      if (!includeArchived && m.archived) continue;
      const f = m.folder || '';
      counts.set(f, (counts.get(f) || 0) + 1);
    }
    return [...counts.entries()]
      .sort((a, b) => a[0].toLowerCase().localeCompare(b[0].toLowerCase()))
      .map(([folder, n]) => ({ folder, n }));
  } finally {
    db.close();
  }
}

function parseArgs(argv) {
  const args = {
    dataDir: process.env.DATA_DIR || path.join(ROOT, 'data'),
    dbPath: null,
    outDir: null,
    folders: [],
    ids: [],
    all: false,
    includeArchived: false,
    includeCards: true,
    listFolders: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') args.help = true;
    else if (a === '--list-folders') args.listFolders = true;
    else if (a === '--all') args.all = true;
    else if (a === '--include-archived') args.includeArchived = true;
    else if (a === '--no-cards') args.includeCards = false;
    else if (a === '--data') args.dataDir = argv[++i];
    else if (a === '--db') args.dbPath = argv[++i];
    else if (a === '--out' || a === '-o') args.outDir = argv[++i];
    else if (a === '--folder' || a === '-f') args.folders.push(argv[++i]);
    else if (a === '--id') args.ids.push(argv[++i]);
    else throw new Error(`Unknown option: ${a}`);
  }
  args.dbPath = path.resolve(args.dbPath || path.join(args.dataDir, 'digress.db'));
  if (args.outDir) args.outDir = path.resolve(args.outDir);
  return args;
}

function printHelp() {
  console.log(`Usage:
  node scripts/export-md.mjs --list-folders [--data <dir>]
  node scripts/export-md.mjs --folder "<name>" --out <dir> [options]
  node scripts/export-md.mjs --id <convId> --out <dir> [options]
  node scripts/export-md.mjs --all --out <dir> [options]

Options:
  --data <dir>         Digress data directory (default: $DATA_DIR or ./data)
  --db <path>          Direct path to digress.db (overrides --data)
  --folder, -f <name>  Export conversations in this folder (repeatable, case-insensitive)
  --id <convId>        Export a specific conversation id (repeatable)
  --all                Export all non-trashed conversations
  --out, -o <dir>      Output directory (must be new, empty, or contain ${MARKER})
  --include-archived   Include archived conversations
  --no-cards           Omit flashcards from exported Markdown
  --list-folders       List folders and conversation counts
  --help, -h           Show this help`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
      printHelp();
      process.exit(0);
    }
    if (args.listFolders) {
      const rows = listFolders(args.dbPath, args.includeArchived);
      if (!rows.length) {
        console.log('No conversations found.');
      } else {
        for (const r of rows) {
          console.log(`${r.folder || '(no folder)'}\t${r.n}`);
        }
      }
      process.exit(0);
    }
    if (!args.all && !args.folders.length && !args.ids.length) {
      printHelp();
      process.exit(1);
    }
    const res = exportFromDb(args);
    console.log(`Exported ${res.count} conversation${res.count === 1 ? '' : 's'} (${res.files.length} files) to ${args.outDir}`);
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}
