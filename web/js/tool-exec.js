// Pure, shared execution logic for model tools (search, read_pages, view_page for web articles,
// list_sources, search_sources, read_source, suggest_card).
// Runs identically in the browser (self-hosted fallback + demo mode) and in Node (server/server-tools.mjs).
// No DOM APIs, no Node APIs.
import { trunc } from './text.js';

export const READ_MAX = 8;
export const READ_CHARS = 60000;
export const SEARCH_MAXQ = 6;
export const SEARCH_HITS = 24;
export const SEARCH_NEAR = 4;
export const SEARCH_WIN = 50;
export const IMG_MARK = 'digress-image';

export const STOP = new Set(
  'a an and are as at be but by can do does for from had has have how i if in into is it its me my no not of on or our so than that the their them then there these they this those to too two up us was we were what when where which while who why will with you your'.split(' ')
);

const SQUEEZE = /[\s\-‐-―−'"‘-‟­​-‍⁠﻿]/u;
const ALNUM = /[\p{L}\p{N}]/u;
const foldCh = (ch) => (ch.charCodeAt(0) < 128 ? ch.toLowerCase() : ch.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase());
const foldWord = (w) => w.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
const stemOf = (x) => { if (x.length > 3 && x.endsWith('s')) x = x.slice(0, -1); return x.length <= 4 ? x : x.slice(0, Math.max(4, x.length - 3)); };
const oneLine = (x) => x.replace(/\s+/g, ' ').trim();
const numArg = (v) => (typeof v === 'number' ? v : typeof v === 'string' && /^\s*\d+\s*$/.test(v) ? +v : NaN);

export function foldText(t) {
  let s = '';
  const at = [], ws = [];
  let prev = false, i = 0;
  for (const ch of t) {
    if (SQUEEZE.test(ch)) { if (!/['’]/.test(ch)) prev = false; }
    else for (const c of foldCh(ch)) { s += c; at.push(i); ws.push(!prev); prev = ALNUM.test(c); }
    i += ch.length;
  }
  return { s, at, ws };
}

export function wordsOf(t) {
  const out = [], re = /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu;
  let m, last = null;
  while ((m = re.exec(t))) {
    const w = { x: foldWord(m[0]), i: m.index, e: m.index + m[0].length };
    if (last && /^-\s+$/.test(t.slice(last.e, w.i)) && /^\p{Ll}/u.test(m[0])) out.push({ x: last.x + w.x, i: last.i, e: w.e, joined: true });
    out.push(w);
    last = w;
  }
  return out;
}

export function docFold(st) {
  if (!st.__fold || st.__fold.P !== st.pages) st.__fold = { P: st.pages, pages: st.pages.map(() => null) };
  return (i) => st.__fold.pages[i] || (st.__fold.pages[i] = { ...foldText(st.pages[i]), words: wordsOf(st.pages[i]) });
}

function nearPassages(st, fold, q, N, stopWords = STOP) {
  let terms = [...new Set(wordsOf(q).map((w) => w.x))];
  const keep = terms.filter((x) => !stopWords.has(x));
  if (keep.length) terms = keep;
  if (!terms.length) return [];
  const like = terms.map((x) => {
    const st_ = stemOf(x), num = /^\p{N}+$/u.test(x);
    return (w) => (w === x ? 1 : !num && w.startsWith(st_) ? 0.7 : 0);
  });
  const wins = [];
  for (let i = 0; i < N; i++) {
    const W = fold(i).words;
    for (let a = 0; a < W.length || a === 0; a += SEARCH_WIN / 2) {
      const ws = W.slice(a, a + SEARCH_WIN);
      if (!ws.length) break;
      const tf = terms.map(() => 0), has = terms.map(() => new Set());
      for (const w of ws) {
        like.forEach((f, j) => {
          const v = f(w.x);
          if (v) { tf[j] += v; has[j].add(w.joined ? st.pages[i].slice(w.i, w.e).replace(/-\s+/, '') : st.pages[i].slice(w.i, w.e)); }
        });
      }
      if (tf.some(Boolean)) wins.push({ page: i + 1, i: ws[0].i, e: ws[ws.length - 1].e, tf, has });
      if (a + SEARCH_WIN >= W.length) break;
    }
  }
  if (!wins.length) return [];
  const n = wins.length;
  const idf = terms.map((_, j) => {
    const df = wins.filter((w) => w.tf[j]).length;
    return Math.log(1 + (n - df + 0.5) / (df + 0.5));
  });
  const need = terms.length > 1 ? Math.ceil(terms.length / 2) : 1;
  const scored = wins
    .filter((w) => w.tf.filter(Boolean).length >= need)
    .map((w) => ({ ...w, score: w.tf.reduce((s, f, j) => s + (idf[j] * f * 2.2) / (f + 1.2), 0) }))
    .sort((a, b) => b.score - a.score);
  const out = [];
  for (const w of scored) {
    if (out.length >= SEARCH_NEAR) break;
    if (out.some((o) => o.page === w.page && o.i < w.e && w.i < o.e)) continue;
    out.push({ page: w.page, text: st.pages[w.page - 1].slice(w.i, w.e), has: [...new Set(w.has.flatMap((h) => [...h]))].slice(0, 8) });
  }
  return out;
}

export function docSearch(st, q, cap, trail, { one, many, N, pdf }, stopWords = STOP) {
  const fold = docFold(st), fq = foldText(q).s, hits = [], pages = [];
  let total = 0;
  if (fq) {
    const wordy = ALNUM.test(fq[0]);
    for (let i = 0; i < N; i++) {
      const f = fold(i), t = st.pages[i];
      let k = f.s.indexOf(fq);
      while (k >= 0) {
        if (!wordy || f.ws[k]) {
          total++;
          if (!pages.includes(i + 1)) pages.push(i + 1);
          if (hits.length < cap) {
            const a = f.at[k], b = f.at[k + fq.length - 1] + 1;
            hits.push(`[${one} ${i + 1}] …${oneLine(t.slice(Math.max(0, a - 120), b + 120))}…`);
          }
          k = f.s.indexOf(fq, k + fq.length);
        } else k = f.s.indexOf(fq, k + 1);
      }
    }
  }
  if (total) {
    trail.push({ t: 'search', q, n: total, pages: pages.slice(0, 40) });
    return `${total} match${total > 1 ? 'es' : ''} for "${q}", on ${many} ${pages.length > 40 ? pages.slice(0, 40).join(', ') + ', …' : pages.join(', ')}${total > hits.length ? `. The first ${hits.length}` : ''}:\n\n${hits.join('\n\n')}`;
  }
  const near = nearPassages(st, fold, q, N, stopWords);
  trail.push({ t: 'search', q, n: 0, pages: [], near: [...new Set(near.map((x) => x.page))] });
  if (!near.length) {
    return `No matches for "${q}" in the ${N} ${many}, word for word or close. It doesn't know synonyms, so try other words for the same thing.${pdf ? ' Text inside figures or scanned pages isn’t searchable; view_page shows those.' : ''}`;
  }
  return `No exact match for "${q}". The closest passages, by its words or words that start the same (check they mean what you want):\n\n` +
    near.map((x) => `[${one} ${x.page}] …${oneLine(x.text)}… (has: ${x.has.join(', ')})`).join('\n\n');
}

export function refLink(cid, { p, tid, mid, wiki, q } = {}) {
  let u = `#ref=c/${encodeURIComponent(cid)}`;
  if (p) u += `/p/${p}`;
  else if (wiki) u += `/w/${encodeURIComponent(wiki)}`;
  else if (tid) u += `/t/${encodeURIComponent(tid)}` + (mid ? `/m/${encodeURIComponent(mid)}` : '');
  if (q) u += `?q=${encodeURIComponent(trunc(String(q).replace(/\s+/g, ' ').trim(), 80))}`;
  return u;
}

export function folderPeers(folder, excludeId, convList) {
  const low = String(folder || '').toLowerCase();
  if (!low) return [];
  return (convList || []).filter((c) => c && !c.trashed && c.id !== excludeId && c.folder && c.folder.toLowerCase() === low);
}

// Compute the unified list of other non-trashed conversations accessible to a reply:
// union of @-referenced conversation IDs on the current thread path and sibling items
// in conv.folder (when folderSourcesOn is true). Each entry gets a `via` tag array.
export function allowedSources(conv, { folderSourcesOn, refCids, convList }) {
  const map = new Map();
  const list = convList || [];
  const byId = new Map();
  for (const c of list) {
    if (c && !c.trashed && c.id) byId.set(c.id, c);
  }
  if (conv && !conv.trashed && conv.id && !byId.has(conv.id)) {
    const branchCount = Object.values(conv.threads || {}).filter((t) => t && t.parent && !t.hidden && !t.alt).length;
    const wikiPages = (conv.wiki && conv.wiki.pages && typeof conv.wiki.pages === 'object') ? Object.keys(conv.wiki.pages).length : 0;
    byId.set(conv.id, {
      id: conv.id, title: conv.title || 'Untitled', doc: !!conv.doc,
      docName: (conv.doc && conv.doc.name) || '', branchCount, wikiPages,
    });
  }
  for (const id of refCids || []) {
    const meta = byId.get(id);
    if (!meta) continue;
    const prev = map.get(id);
    if (prev) { if (!prev.via.includes('referenced')) prev.via.push('referenced'); }
    else map.set(id, { ...meta, via: ['referenced'] });
  }
  if (folderSourcesOn && conv && conv.folder) {
    for (const meta of folderPeers(conv.folder, conv.id, list)) {
      const prev = map.get(meta.id);
      if (prev) { if (!prev.via.includes('folder')) prev.via.push('folder'); }
      else map.set(meta.id, { ...meta, via: ['folder'] });
    }
  }
  return [...map.values()];
}

export function execDocSearch(input, { st, trail, stopWords = STOP }) {
  const P = st.pages, N = P.length, pdf = st.kind === 'pdf', one = pdf ? 'p.' : 'part', many = pdf ? 'pages' : 'parts';
  let qs = input.queries != null ? input.queries : input.query;
  if (!Array.isArray(qs)) qs = [qs];
  qs = [...new Set(qs.map((q) => String(q == null ? '' : q).replace(/\s+/g, ' ').trim()).filter(Boolean))];
  if (!qs.length) return { error: 'search needs "queries": a list of one or more words or phrases to find.' };
  const extra = qs.length > SEARCH_MAXQ ? ` (Only the first ${SEARCH_MAXQ} queries were searched; ask again for the rest.)` : '';
  qs = qs.slice(0, SEARCH_MAXQ);
  const per = Math.max(4, Math.floor(SEARCH_HITS / qs.length));
  const out = qs.map((q) => docSearch(st, q, per, trail, { one, many, N, pdf }, stopWords));
  return { parts: [{ type: 'text', text: out.join('\n\n———\n\n') + extra }] };
}

export function execReadPages(input, { st, trail, pageText }) {
  const P = st.pages, N = P.length, pdf = st.kind === 'pdf', one = pdf ? 'p.' : 'part', many = pdf ? 'pages' : 'parts';
  const a = numArg(input.from);
  let b = input.to == null || input.to === '' ? a : numArg(input.to);
  if (!Number.isInteger(a) || a < 1) return { error: `read_pages needs "from": a ${pdf ? 'page' : 'part'} number from 1 to ${N}.` };
  if (!Number.isInteger(b) || b < a) return { error: `"to" must be a number no smaller than "from" (${a}).` };
  if (a > N) return { error: `There is no ${one} ${a}: the document has ${N} ${many}.` };
  let note = '';
  if (b > N) { note += ` The document has ${N} ${many}, so this stops at ${one} ${N}.`; b = N; }
  if (b - a + 1 > READ_MAX) { note += ` At most ${READ_MAX} per call, so this stops at ${one} ${a + READ_MAX - 1}; ask again for the rest.`; b = a + READ_MAX - 1; }
  const out = [];
  let used = 0;
  for (let i = a; i <= b; i++) {
    const txt = pageText ? pageText(i - 1) : P[i - 1];
    if (i > a && used + P[i - 1].length > READ_CHARS) { note += ` These are long, so this stops at ${one} ${i - 1}; ask again from ${one} ${i}.`; b = i - 1; break; }
    used += P[i - 1].length;
    out.push(`[${one} ${i}]\n${txt}`);
  }
  trail.push({ t: 'read', a, b });
  return { parts: [{ type: 'text', text: (note ? `(Note:${note})\n\n` : '') + out.join('\n\n') }] };
}

export async function execSourceTool(name, input, { conv, sources, searchSources, getDocPages, getConv, walk, trail }) {
  const list = Array.isArray(sources) ? sources : [];
  const byId = new Map(list.map((p) => [p.id, p]));
  const scopeDesc = () => {
    const hasRef = list.some((p) => p.via && p.via.includes('referenced'));
    const hasFld = list.some((p) => p.via && p.via.includes('folder'));
    if (hasRef && hasFld) return `referenced conversations and the “${conv.folder}” folder`;
    if (hasFld) return `the “${conv.folder}” folder`;
    return 'the referenced conversations';
  };
  if (name === 'list_sources') {
    trail.push({ t: 'slist', n: list.length });
    if (!list.length) return { parts: [{ type: 'text', text: conv && conv.folder ? `There are no other accessible conversations or documents in “${conv.folder}” or attached as references.` : 'There are no other accessible conversations or documents.' }] };
    const lines = list.map((p) => {
      const via = Array.isArray(p.via) ? p.via.map((v) => (v === 'folder' && conv && conv.folder ? `folder: ${conv.folder}` : v)).join(', ') : '';
      const extra = [
        p.branchCount ? `${p.branchCount} branch${p.branchCount === 1 ? '' : 'es'}` : '',
        p.wikiPages ? `${p.wikiPages} wiki page${p.wikiPages === 1 ? '' : 's'}` : '',
      ].filter(Boolean).join(', ');
      const docName = p.docName || (p.doc && p.doc.name) || '';
      const selfTag = conv && p.id === conv.id ? ' [this conversation]' : '';
      return `- source: ${p.id} | title: “${p.title || 'Untitled'}” | kind: ${p.doc ? ((p.doc && p.doc.kind) || 'doc') : 'chat'}${docName ? ` (${docName})` : ''}${extra ? ` | ${extra}` : ''}${via ? ` | via: ${via}` : ''}${selfTag}${p.archived ? ' [archived]' : ''} | link: ${refLink(p.id)}`;
    });
    return { parts: [{ type: 'text', text: `Accessible sources (${list.length}):\n` + lines.join('\n') }] };
  }
  if (name === 'search_sources') {
    let qs = input && input.queries != null ? input.queries : input && input.query;
    if (!Array.isArray(qs)) qs = [qs];
    qs = [...new Set(qs.map((q) => String(q == null ? '' : q).replace(/\s+/g, ' ').trim()).filter(Boolean))];
    if (!qs.length) return { error: 'search_sources needs "queries": a list of one or more words or phrases.' };
    const src = input && input.source ? String(input.source).trim() : '';
    if (src && !byId.has(src)) return { error: `No accessible conversation or document with source id "${src}" is in scope. Call list_sources to see valid source ids.` };
    const targetCids = src ? [src] : [...byId.keys()];
    if (!targetCids.length) return { parts: [{ type: 'text', text: 'There are no other accessible conversations or documents to search.' }] };
    const extra = qs.length > SEARCH_MAXQ ? ` (Only the first ${SEARCH_MAXQ} queries were searched; ask again for the rest.)` : '';
    qs = qs.slice(0, SEARCH_MAXQ);
    const per = Math.max(4, Math.floor(18 / qs.length));
    let total = 0;
    const blocks = [];
    for (const q of qs) {
      let hits = await searchSources(targetCids, q, { limit: 40 });
      hits = (hits || []).filter((r) => byId.has(r.cid) && (!src || r.cid === src));
      const shown = hits.slice(0, per);
      total += shown.length;
      if (!shown.length) { blocks.push(`Query “${q}”: no matches in ${scopeDesc()}.`); continue; }
      const lines = shown.map((r) => {
        const m = byId.get(r.cid);
        const title = (m && m.title) || 'Conversation';
        const where = r.k === 'd' ? `document, p. ${r.p}` : r.k === 'ct' ? 'title' : r.tid && r.tid !== 'main' ? `branch “${r.bt || r.tid}” (thread: ${r.tid})` : 'main thread';
        const link = r.k === 'd' ? refLink(r.cid, { p: r.p, q: r.x.slice(0, 60) }) : refLink(r.cid, { tid: r.tid || 'main', mid: r.mid, q: r.x.slice(0, 60) });
        return `• ${title} [source: ${r.cid}] (${where}) — link: ${link}\n  ${trunc(r.x.replace(/\s+/g, ' ').trim(), 420)}`;
      });
      blocks.push(`Query “${q}” (${hits.length} match${hits.length === 1 ? '' : 'es'}${hits.length > shown.length ? `, showing top ${shown.length}` : ''}):\n` + lines.join('\n'));
    }
    trail.push({ t: 'ssearch', q: qs.join('”, “'), n: total });
    return { parts: [{ type: 'text', text: blocks.join('\n\n———\n\n') + extra }] };
  }
  if (name === 'read_source') {
    const src = input && input.source ? String(input.source).trim() : '';
    if (!src || !byId.has(src)) return { error: `No accessible conversation or document with source id "${src}" is in scope. Call list_sources to see valid source ids.` };
    const meta = byId.get(src), title = meta.title || 'Conversation';
    if (input.wiki != null && String(input.wiki).trim()) {
      const slugReq = String(input.wiki).trim();
      const target = await getConv(src);
      if (!target || target.trashed) return { error: `Could not load “${title}”.` };
      const pagesObj = (target.wiki && target.wiki.pages && typeof target.wiki.pages === 'object') ? target.wiki.pages : {};
      const order = Array.isArray(target.wiki && target.wiki.order) && target.wiki.order.length
        ? target.wiki.order.filter((id) => pagesObj[id])
        : Object.keys(pagesObj);
      if (!order.length) return { error: `“${title}” does not have any Wiki pages.` };
      if (slugReq === 'list' || slugReq === '?') {
        const lines = order.map((id) => {
          const p = pagesObj[id];
          return `- ${id}: “${p.title || id}” (${p.kind || 'md'}) — link: ${refLink(src, { wiki: id })}`;
        });
        trail.push({ t: 'sread', cid: src, title, wiki: 'list' });
        return { parts: [{ type: 'text', text: `Wiki pages in “${title}” (source: ${src}):\n` + lines.join('\n') }] };
      }
      const lowReq = slugReq.toLowerCase();
      const slug = pagesObj[slugReq] ? slugReq : order.find((id) => id.toLowerCase() === lowReq || String((pagesObj[id] && pagesObj[id].title) || '').toLowerCase() === lowReq);
      if (!slug || !pagesObj[slug]) return { error: `Wiki page "${slugReq}" does not exist in “${title}”. Available pages: ${order.join(', ')}.` };
      const pg = pagesObj[slug];
      const raw = String(pg.content || '');
      const clipped = raw.length > READ_CHARS ? raw.slice(0, READ_CHARS) + '\n\n(… truncated to fit reading budget)' : raw;
      trail.push({ t: 'sread', cid: src, title, wiki: pg.title || slug });
      return { parts: [{ type: 'text', text: `Wiki page “${pg.title || slug}” in “${title}” (source: ${src}, link: ${refLink(src, { wiki: slug })}):\n\n${clipped}` }] };
    }
    if (input.from != null && input.from !== '' && !input.thread) {
      const a = numArg(input.from), bRaw = input.to == null || input.to === '' ? a : numArg(input.to);
      if (!Number.isInteger(a) || a < 1) return { error: 'read_source "from" must be a page number >= 1.' };
      if (!Number.isInteger(bRaw) || bRaw < a) return { error: `"to" must be a number no smaller than "from" (${a}).` };
      const bCap = Math.min(bRaw, a + READ_MAX - 1);
      const res = await getDocPages(src, a, bCap);
      if (!res || !res.total) return { error: `“${title}” has no indexed document pages yet (if it’s a PDF, open it once so Digress extracts its text; if it’s a chat without a document, omit "from" to read its messages).` };
      if (a > res.total) return { error: `“${title}” only has ${res.total} page${res.total === 1 ? '' : 's'}.` };
      const end = Math.min(bCap, res.total);
      let note = '';
      if (bRaw > res.total) note += ` Stopped at p. ${res.total}.`;
      else if (bRaw - a + 1 > READ_MAX) note += ` At most ${READ_MAX} pages per call; ask again from p. ${end + 1}.`;
      const out = [];
      let used = 0, lastP = a;
      for (let p = a; p <= end; p++) {
        const txt = String((res.pages && res.pages[p]) || '').trim() || '(no extracted text on this page)';
        if (p > a && used + txt.length > READ_CHARS) { note += ` Long pages; stopped at p. ${p - 1}.`; break; }
        used += txt.length;
        lastP = p;
        out.push(`[p. ${p} | link: ${refLink(src, { p })}]\n${txt}`);
      }
      trail.push({ t: 'sread', cid: src, title, a, b: lastP });
      return { parts: [{ type: 'text', text: `Document “${title}” (source: ${src}, ${res.total} pages total):${note ? ` (${note.trim()})` : ''}\n\n` + out.join('\n\n') }] };
    }
    const target = await getConv(src);
    if (!target || target.trashed) return { error: `Could not load “${title}”.` };
    const tid = input.thread ? String(input.thread).trim() : 'main';
    if (!target.threads || !target.threads[tid]) return { error: `Thread "${tid}" does not exist in “${title}”.` };
    const tObj = target.threads[tid];
    const seq = [];
    walk(target, tid, (m, pre) => {
      if (m && !m.pending && m.content) seq.push([m, pre]);
    });
    const msgFrom = Math.max(0, Number.isInteger(numArg(input.msgFrom)) ? numArg(input.msgFrom) : 0);
    const lim = Math.min(80, Math.max(1, Number.isInteger(numArg(input.limit)) ? numArg(input.limit) : 40));
    const lines = [];
    let used = 0, nextIdx = msgFrom, cut = false;
    for (let idx = msgFrom; idx < seq.length && lines.length < lim; idx++) {
      const [m, pre] = seq[idx];
      const role = m.role === 'user' ? 'User' : m.role === 'note' ? 'Takeaway' : 'Assistant';
      const head = pre && pre.anchorText ? `[Branched from: “${trunc(pre.anchorText, 120)}”]\n` : '';
      const block = `${head}${role} (${refLink(src, { tid: m.thread, mid: m.id })}):\n${m.content}`;
      if (lines.length && used + block.length > READ_CHARS) { cut = true; break; }
      used += block.length;
      lines.push(block);
      nextIdx = idx + 1;
    }
    const more = nextIdx < seq.length ? ` (showing messages ${msgFrom}–${nextIdx - 1} of ${seq.length}; pass msgFrom: ${nextIdx} for more)` : cut ? ' (truncated to fit reading budget)' : '';
    const branches = Object.values(target.threads || {}).filter((t) => t.parent && !t.hidden).map((t) => `- ${t.id}: “${t.title || 'Untitled'}”${t.alt ? ' (alternate version)' : ''}`);
    const wikiPages = (target.wiki && target.wiki.pages && typeof target.wiki.pages === 'object')
      ? ((Array.isArray(target.wiki.order) && target.wiki.order.length ? target.wiki.order.filter((id) => target.wiki.pages[id]) : Object.keys(target.wiki.pages)).map((id) => `- ${id}: “${(target.wiki.pages[id] && target.wiki.pages[id].title) || id}”`))
      : [];
    const docNote = target.doc ? `\n\nDocument attached: “${target.doc.name || title}”${target.doc.pages ? ` (${target.doc.pages} pages; pass "from"/"to" to read pages)` : ''}.` : '';
    const bTail = branches.length ? `\n\nBranches in “${title}” (pass "thread" to read one):\n` + branches.slice(0, 30).join('\n') : '';
    const wTail = wikiPages.length ? `\n\nWiki pages in “${title}” (pass "wiki" to read one):\n` + wikiPages.slice(0, 20).join('\n') : '';
    trail.push({ t: 'sread', cid: src, title, tid, btitle: tObj.parent ? tObj.title : 'main' });
    return { parts: [{ type: 'text', text: `Conversation “${title}” — ${tObj.parent ? `branch “${tObj.title || tid}”` : 'main thread'} (source: ${src}, link: ${refLink(src, { tid })}):${more}\n(To cite and highlight a specific passage inline, append ?q=exact+verbatim+quote to any #ref=... link below.)\n\n${lines.length ? lines.join('\n\n') : '(No messages in this thread yet.)'}${docNote}${bTail}${wTail}` }] };
  }
  return { error: `There’s no tool called ${name}.` };
}

const quoteWords = (q) => String(q || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const quoteRe = (ws) => new RegExp(ws.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^\\p{L}\\p{N}]+'), 'u');

export function findQuotePure(text, conv, mids, pages = []) {
  const ws = quoteWords(text);
  if (ws.length < 3) return null;
  const re = quoteRe(ws), q = text.trim().replace(/\s+/g, ' ');
  for (const id of [...(mids || [])].reverse()) {
    const m = conv && conv.msgs && conv.msgs[id];
    if (m && (m.role === 'assistant' || m.role === 'note') && re.test(String(m.content || '').toLowerCase())) return { text: q, msg: id };
  }
  for (let i = 0; i < pages.length; i++) if (re.test(String(pages[i] || '').toLowerCase())) return { text: q, page: i + 1 };
  return null;
}

export async function execSuggestCard(input, { conv, msg, existingCards, pages, putCard, enabled, makeId }) {
  if (!enabled) return { error: 'Card suggestions are off in this conversation, so no card was made. Don’t mention it to the learner.' };
  const str = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
  const front = str(input && input.front, 600), back = str(input && input.back, 3000), qt = str(input && input.quote, 600);
  if (!front || !back) return { error: 'A card needs a "front" (the question) and a "back" (the answer).' };
  const norm = (x) => String(x).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  if ((existingCards || []).some((k) => k && k.conv === conv.id && norm(k.front) === norm(front))) {
    return { error: 'This conversation already has a card asking that, so it wasn’t added again.' };
  }
  const tid = msg.thread, t = conv.threads && conv.threads[tid];
  const q = qt ? findQuotePure(qt, conv, (conv.order && conv.order[tid]) || [], pages || []) : null;
  const where = tid === 'main' ? 'Main thread' : trunc((t && (t.title || t.anchorText)) || 'Branch', 70);
  const card = {
    id: makeId(), conv: conv.id, convTitle: conv.title || '', thread: tid, at: { thread: tid, msg: msg.id }, where,
    src: 'suggested', front, back, ...(q ? { quote: q } : {}), status: 'inbox', created: Date.now(), due: null, fsrs: null, reviews: [],
  };
  await putCard(card);
  return { parts: [{ type: 'text', text: 'Added to the learner’s flashcard inbox.' }], card };
}

export const MAX_SUGGESTED_PATHS = 10;
export const MAX_COMPOSER_PATHS = 3;

export function execSuggestPaths(input, { enabled, makeId }) {
  if (!enabled) return { error: 'Path suggestions are off in this conversation, so none were saved. Don’t mention it to the learner.' };
  const raw = input && Array.isArray(input.paths) ? input.paths : null;
  if (!raw || !raw.length) return { error: 'suggest_paths needs "paths": a non-empty list of { question, label?, kind?, quote? } items.' };
  const str = (v, n) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '');
  const norm = (x) => String(x).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const seen = new Set();
  const out = [];
  let unquoted = 0;
  for (const item of raw) {
    if (out.length >= MAX_SUGGESTED_PATHS) break;
    if (!item || typeof item !== 'object') continue;
    const question = str(item.question, 400);
    if (!question) continue;
    const key = norm(question);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const label = str(item.label, 60);
    const rawQuote = str(item.quote, 160);
    const quote = rawQuote && rawQuote.replace(/\s+/g, '').length >= 4 ? rawQuote : '';
    if (!quote) {
      if (unquoted >= MAX_COMPOSER_PATHS) continue;
      unquoted++;
    }
    const kind = quote ? 'branch' : (item.kind === 'branch' ? 'branch' : 'continue');
    out.push({
      id: makeId ? makeId() : 'p' + Math.random().toString(36).slice(2, 10),
      question,
      ...(label ? { label } : {}),
      kind,
      ...(quote ? { quote } : {}),
    });
  }
  if (!out.length) return { error: 'None of the suggested paths had a valid "question".' };
  return {
    parts: [{ type: 'text', text: `Saved ${out.length} path suggestion${out.length === 1 ? '' : 's'} for the learner. Your answer is already shown—stop here without adding more text unless you still have more of your answer to write.` }],
    paths: out,
  };
}
