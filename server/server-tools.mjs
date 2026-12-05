// Server-side execution of model tools using SQLite + optional pdftoppm for PDF view_page.
// Shares all pure validation, search, formatting, and card logic with the browser/demo via web/js/tool-exec.js.
// Returns null for any call that cannot be answered on the server (e.g. unindexed doc or missing pdftoppm),
// so doctools.openSession seamlessly falls back to the connected browser tab.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import vm from 'node:vm';
import { IMAGE_TYPES, MAX_IMAGE_BYTES, isImage } from './content.mjs';
import { cardsSuggest, folderSourcesOf, listSources } from '../web/js/context.js';
import {
  IMG_MARK, folderPeers, execDocSearch, execReadPages, execFolderTool, execSuggestCard,
} from '../web/js/tool-exec.js';

const execFileAsync = promisify(execFile);
const threadsPath = fileURLToPath(new URL('../web/threads.js', import.meta.url));
const ThreadOps = vm.runInNewContext(readFileSync(threadsPath, 'utf8') + '\nThreadOps;', {});

let pdftoppmChecked = null;
async function hasPdftoppm() {
  if (pdftoppmChecked !== null) return pdftoppmChecked;
  try {
    await execFileAsync('pdftoppm', ['-v'], { timeout: 3000 });
    pdftoppmChecked = true;
  } catch {
    pdftoppmChecked = false;
  }
  return pdftoppmChecked;
}

const validAssetId = (id) => typeof id === 'string' && /^[a-zA-Z0-9_-]{4,80}$/.test(id);

async function renderPdfPage(pdfPath, pageNum) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'digress-pdf-'));
  const prefix = path.join(dir, 'page');
  try {
    await execFileAsync(
      'pdftoppm',
      ['-png', '-f', String(pageNum), '-l', String(pageNum), '-singlefile', '-scale-to', '1568', pdfPath, prefix],
      { timeout: 15000, maxBuffer: 2 * 1024 * 1024 }
    );
    const buf = await fs.readFile(prefix + '.png');
    if (!buf.length || buf.length > MAX_IMAGE_BYTES || !isImage('image/png', buf)) return null;
    return { mediaType: 'image/png', data: buf.toString('base64') };
  } catch {
    return null;
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

export function makeServerToolExec({ db, filesDir, convId, msgId, sourceLists }) {
  if (!db || !convId) return null;
  let cachedPages = undefined;
  let cachedFold = null;
  const loadPages = () => {
    if (cachedPages === undefined) cachedPages = db.getAllDocPages(convId);
    return cachedPages;
  };
  const docState = (conv) => {
    const pages = loadPages();
    if (!pages || !pages.length || !conv || !conv.doc) return null;
    if (!cachedFold || cachedFold.pages !== pages) cachedFold = { pages, kind: conv.doc.kind || 'text' };
    return cachedFold;
  };

  return async function execServerTool(name, input) {
    const conv = db.readDoc('convs', convId);
    if (!conv) return null;

    if (name === 'list_sources') {
      if (!Array.isArray(sourceLists)) return null;
      return listSources(sourceLists, input || {});
    }

    if (name === 'suggest_card') {
      const msg = (conv.msgs && conv.msgs[msgId]) || { id: msgId, thread: 'main' };
      const existing = db.listDocs('cards').map((x) => x.data);
      const pages = loadPages() || [];
      return execSuggestCard(input, {
        conv,
        msg,
        existingCards: existing,
        pages,
        enabled: cardsSuggest(conv),
        makeId: () => 'k' + crypto.randomBytes(6).toString('hex'),
        putCard: (card) => { db.putDoc('cards', card.id, card); },
      });
    }

    if (name === 'list_folder' || name === 'search_folder' || name === 'read_source') {
      const custom = { prompts: db.readDoc('prompts', 'custom') || {} };
      if (!conv.folder || !folderSourcesOf(conv, custom)) {
        return { error: 'Folder sources are not enabled for this conversation.' };
      }
      const trail = [];
      const peers = folderPeers(conv.folder, conv.id, db.listConvMeta().map((x) => ({ ...x.data, id: x.id })));
      const res = await execFolderTool(name, input || {}, {
        conv,
        peers,
        searchFolder: (folder, q, o = {}) => db.searchPassages(q, { scope: 'folder', folder, limit: o.limit || 40 }),
        getDocPages: (cid, from, to) => db.getDocPages(cid, from, to),
        getConv: (id) => db.readDoc('convs', id),
        walk: ThreadOps.walk,
        trail,
      });
      return trail.length ? { ...res, trail } : res;
    }

    if (name === 'search' || name === 'read_pages') {
      const st = docState(conv);
      if (!st) return null; // unindexed document: fall back to browser
      const trail = [];
      const res = name === 'search'
        ? execDocSearch(input || {}, { st, trail })
        : execReadPages(input || {}, { st, trail });
      return trail.length ? { ...res, trail } : res;
    }

    if (name === 'view_page') {
      const st = docState(conv);
      if (!st) return null;
      const n = typeof input?.page === 'number' ? input.page : (typeof input?.page === 'string' && /^\s*\d+\s*$/.test(input.page) ? +input.page : NaN);
      const N = st.pages.length;
      if (st.kind !== 'pdf') {
        if (!Number.isInteger(n) || n < 1 || n > N) return { error: `There is no part ${input?.page}: the document has ${N} parts.` };
        const re = new RegExp(`\\[Image: ([^\\]]*)\\]\\((\\S+) "${IMG_MARK}"\\)`, 'g');
        const found = [...st.pages[n - 1].matchAll(re)];
        if (!found.length) return { error: `Part ${n} has no pictures${conv.doc.article ? '' : ' (this is a text document)'}; read_pages has its text.` };
        const imgs = (conv.doc && conv.doc.images) || {};
        const parts = [{ type: 'text', text: `Part ${n} has ${found.length} picture${found.length > 1 ? 's' : ''}${found.length > 4 ? '; here are the first 4' : ''}:` }];
        for (const [, desc, url] of found.slice(0, 4)) {
          const rec = imgs[url];
          if (!rec || !validAssetId(rec.asset) || !IMAGE_TYPES.has(rec.type)) return null; // not cached on disk: let browser fetch/ask
          try {
            const buf = await fs.readFile(path.join(filesDir, rec.asset));
            if (!buf.length || buf.length > MAX_IMAGE_BYTES || !isImage(rec.type, buf)) return null;
            parts.push({ type: 'text', text: `[Image: ${desc}]` });
            parts.push({ type: 'image', mediaType: rec.type, data: buf.toString('base64') });
          } catch {
            return null;
          }
        }
        return { parts, trail: [{ t: 'view', p: n, part: true }] };
      }
      // PDF view_page: use pdftoppm if installed on the server, else fall back to browser pdf.js
      if (!Number.isInteger(n) || n < 1 || n > N) return { error: `There is no page ${input?.page}: the document has ${N} pages.` };
      if (!validAssetId(conv.doc.assetId) || !(await hasPdftoppm())) return null;
      const pdfPath = path.join(filesDir, conv.doc.assetId);
      const img = await renderPdfPage(pdfPath, n);
      if (!img) return null;
      return { parts: [{ type: 'text', text: `Page ${n}:` }, { type: 'image', ...img }], trail: [{ t: 'view', p: n }] };
    }

    return null;
  };
}
