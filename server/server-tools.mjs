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
import { MAX_IMAGE_BYTES, isImage } from './content.mjs';
import { cardsSuggest, folderSourcesOf, getWebRefs, pathRefCids, pathsSuggest, resumeSourceLists } from '../web/js/context.js';
import {
  allowedSources, execDocSearch, execReadPages, execSourceTool, execSuggestCard, execSuggestPaths,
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

    if (name === 'get_web_refs') {
      let lists = Array.isArray(sourceLists) ? sourceLists : null;
      if (!lists) {
        const msg = conv.msgs && conv.msgs[msgId];
        if (!msg || !Array.isArray(msg.runSourceIds) || !msg.runSourceIds.length) return null;
        const current = [];
        let lastQ = '';
        ThreadOps.walk(conv, msg.thread, (x) => {
          if (x.id === msgId) return;
          if (x.role === 'user') lastQ = String(x.content || '');
          else if (x.role === 'assistant' && Array.isArray(x.sources) && x.sources.length) {
            current.push({ id: x.id, question: lastQ, refs: x.sources });
          }
        });
        lists = resumeSourceLists(msg.runSourceIds, current);
      }
      return getWebRefs(lists, input || {});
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

    if (name === 'suggest_paths') {
      return execSuggestPaths(input, {
        enabled: pathsSuggest(conv),
        makeId: () => 'p' + crypto.randomBytes(4).toString('hex'),
      });
    }

    if (name === 'list_sources' || name === 'search_sources' || name === 'read_source') {
      const custom = { prompts: db.readDoc('prompts', 'custom') || {} };
      const msg = conv.msgs && conv.msgs[msgId];
      const tid = (msg && msg.thread) || 'main';
      const refCids = pathRefCids(conv, tid, msgId, ThreadOps);
      const folderOn = folderSourcesOf(conv, custom);
      if (!folderOn && !refCids.length) {
        return { error: 'No external sources (Folder sources or @ references) are accessible for this reply.' };
      }
      const trail = [];
      const convList = db.listConvMeta().map((x) => ({ ...x.data, id: x.id }));
      const sources = allowedSources(conv, { folderSourcesOn: folderOn, refCids, convList });
      const res = await execSourceTool(name, input || {}, {
        conv,
        sources,
        searchSources: (cids, q, o = {}) => db.searchPassages(q, { scope: 'cids', cids, limit: o.limit || 40 }),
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
        // Indexed passages store plain() text without article image markdown links, so let the browser handle article view_page.
        return null;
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
