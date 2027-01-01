// Pure client-side shareable link helpers (#share=<base64url(gzip(json))>).
// The entire conversation lives in the URL #fragment, which browsers never send to any server.
// Works identically in the browser and in Node unit tests (zero DOM dependencies).

export const PUBLIC_DEMO_URL = 'https://digress.neejweej.workers.dev/';
export const SHARE_PREFIX = '#share=';
export const SHARE_GOOD_LEN = 8000;          // comfortable in almost every chat/email app
export const SHARE_MAX_LEN = 65536;          // 64 KB URL cap; larger conversations use .digress files
export const SHARE_MAX_DECODED = 2 * 1024 * 1024;   // 2 MiB uncompressed cap for links (gzip-bomb protection)
export const FILE_MAX_DECODED = 100 * 1024 * 1024;  // 100 MiB uncompressed cap for .digress files (allows PDFs/images)
export const MAX_INLINE_IMAGE_BYTES = 16 * 1024 * 1024;  // 16 MiB cap for inline data:image/*;base64,… payloads
const INLINE_IMG_RE = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/i;

// Decode and validate a supported inline raster image data URL locally (never via fetch()).
export function parseInlineImageDataUrl(dataUrl, maxBytes = MAX_INLINE_IMAGE_BYTES) {
  if (typeof dataUrl !== 'string') throw new Error('Invalid inline image data.');
  const m = INLINE_IMG_RE.exec(dataUrl);
  if (!m) throw new Error('Unsupported or invalid inline image data.');
  const b64 = m[2];
  const approxBytes = Math.floor((b64.length * 3) / 4);
  if (approxBytes > maxBytes) throw new Error('Inline image is too large.');
  let bin;
  try { bin = atob(b64); } catch { throw new Error('Invalid inline image encoding.'); }
  if (bin.length > maxBytes) throw new Error('Inline image is too large.');
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { type: m[1].toLowerCase(), bytes };
}

// Validate a 0-based document page index as a bounded non-negative integer.
export function normalizePageIndex(v, max = 100000) {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max ? v : null;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

export function toBase64Url(bytes) {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = '';
  for (let i = 0; i < u.length; i += 0x8000) {
    bin += String.fromCharCode(...u.subarray(i, i + 0x8000));
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(str) {
  if (typeof str !== 'string' || !str || !/^[A-Za-z0-9_-]+$/.test(str)) {
    throw new Error('Invalid share link encoding.');
  }
  const pad = (4 - (str.length % 4)) % 4;
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(pad);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function gzipBytes(text) {
  if (typeof CompressionStream === 'undefined') {
    throw new Error('This browser does not support CompressionStream.');
  }
  const stream = new Blob([enc.encode(text)]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// Decompress gzip bytes while enforcing a hard upper bound on output size (gzip-bomb defense).
export async function gunzipBytesCapped(bytes, maxBytes = SHARE_MAX_DECODED) {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u.length < 2 || u[0] !== 0x1f || u[1] !== 0x8b) {
    throw new Error('Not a gzipped share link.');
  }
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser does not support DecompressionStream.');
  }
  const stream = new Blob([u]).stream().pipeThrough(new DecompressionStream('gzip'));
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error('This share link is too large to open safely.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const ch of chunks) { out.set(ch, off); off += ch.byteLength; }
  return out;
}

export async function encodeSharePayload(fileObj) {
  const gz = await gzipBytes(JSON.stringify(fileObj));
  const token = toBase64Url(gz);
  return { token, gzBytes: gz.byteLength };
}

export async function decodeSharePayload(token, maxBytes = SHARE_MAX_DECODED) {
  if (typeof token !== 'string' || !token) throw new Error('Empty share link.');
  if (token.length > SHARE_MAX_LEN * 2) throw new Error('This share link is too large to open.');
  const gz = fromBase64Url(token);
  const raw = await gunzipBytesCapped(gz, maxBytes);
  return JSON.parse(dec.decode(raw));
}

export function buildShareUrl(token, baseUrl) {
  const clean = String(baseUrl || PUBLIC_DEMO_URL).split('#')[0];
  return clean + SHARE_PREFIX + token;
}

export function parseShareHash(hash) {
  if (typeof hash !== 'string' || !hash.startsWith(SHARE_PREFIX)) return null;
  const rest = hash.slice(SHARE_PREFIX.length);
  const amp = rest.indexOf('&');
  const token = (amp >= 0 ? rest.slice(0, amp) : rest).trim();
  return token || null;
}

export function formatBytes(n) {
  return n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`;
}

export function shareSizeStatus(urlLen) {
  const size = formatBytes(urlLen);
  if (urlLen <= SHARE_GOOD_LEN) {
    return { ok: true, level: 'good', size, text: `${size} link — works in most chat apps.` };
  }
  if (urlLen <= SHARE_MAX_LEN) {
    return { ok: true, level: 'warn', size, text: `${size} link — long URL; some chat apps may truncate it.` };
  }
  return { ok: false, level: 'over', size, text: `${size} — too large for a link. Uncheck items above, or export as a .digress file.` };
}

// Prune a conversation down to one branch (tid), its descendants, and the ancestor path leading up to it
// (each ancestor truncated at the fork message; empty for CLIP/DOC/START branches). Always preserves a valid tree.
// Returns null if a specific non-main branch ID does not exist in the conversation.
export function sliceBranch(c, tid) {
  if (!c || !tid || tid === 'main') return c;
  if (!c.threads || !c.threads[tid]) return null;
  const anc = [], seen = new Set();
  let cur = c.threads[tid];
  while (cur) {
    if (seen.has(cur.id)) return c;
    seen.add(cur.id);
    anc.unshift(cur.id);
    cur = cur.parent ? c.threads[cur.parent] : null;
  }
  if (anc[0] !== 'main') return c;
  const subtree = new Set([tid]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const t of Object.values(c.threads)) {
      if (t && !subtree.has(t.id) && t.parent && subtree.has(t.parent)) { subtree.add(t.id); grew = true; }
    }
  }
  const keep = new Set([...anc, ...subtree]);
  const threads = {}, order = {}, msgs = {};
  for (const id of keep) threads[id] = JSON.parse(JSON.stringify(c.threads[id]));
  for (let i = 0; i < anc.length - 1; i++) {
    const a = anc[i], child = c.threads[anc[i + 1]], ids = c.order[a] || [];
    if (!child || !child.anchorMsg || child.anchorMsg === 'DOC' || child.anchorMsg === 'WIKI' || child.anchorMsg === 'CLIP' || child.anchorMsg === 'START') {
      order[a] = [];
    } else {
      const idx = ids.indexOf(child.anchorMsg);
      order[a] = idx >= 0 ? ids.slice(0, idx + 1) : [];
    }
  }
  for (const id of subtree) order[id] = [...(c.order[id] || [])];
  for (const ids of Object.values(order)) {
    for (const mid of ids) {
      if (!c.msgs[mid]) continue;
      const m = JSON.parse(JSON.stringify(c.msgs[mid]));
      if (m.role === 'note' && m.fromThread && !keep.has(m.fromThread)) {
        m.fromTitle = (c.threads[m.fromThread] && c.threads[m.fromThread].title) || m.fromTitle || 'a branch';
      }
      msgs[mid] = m;
    }
  }
  const out = { ...JSON.parse(JSON.stringify(c)), threads, order, msgs };
  const hasWikiBranch = Object.values(threads).some((t) => t && t.anchorMsg === 'WIKI');
  if (!hasWikiBranch) delete out.wiki;
  delete out.floatWidgets;
  out.title = c.threads[tid].title || c.title || 'Shared branch';
  return out;
}

// Whether a flashcard belongs inside an exported scope (full conversation or sliced branch).
// Checks both thread survival AND that any message anchor / quote message survived pruning beyond the fork.
export function cardInScope(card, scope) {
  if (!card || !scope || !scope.threads || !scope.threads[card.thread]) return false;
  if (card.at) {
    if (card.at.thread && !scope.threads[card.at.thread]) return false;
    if (card.at.msg && card.at.msg !== 'DOC' && card.at.msg !== 'WIKI' && card.at.msg !== 'CLIP' && (!scope.msgs || !scope.msgs[card.at.msg])) return false;
  }
  if (card.quote && card.quote.msg && card.quote.msg !== 'DOC' && card.quote.msg !== 'WIKI' && card.quote.msg !== 'CLIP' && (!scope.msgs || !scope.msgs[card.quote.msg])) return false;
  return true;
}

// Replace all non-'main' thread IDs and all message IDs in an imported conversation with fresh safe IDs,
// updating every internal reference so sender-supplied IDs never enter local storage or the DOM.
export function remapConvIds(c, makeId) {
  let seq = 0;
  const gen = typeof makeId === 'function' ? makeId : (p) => p + (++seq).toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  const tMap = new Map([['main', 'main']]);
  const mMap = new Map();
  for (const tid of Object.keys(c.threads || {})) {
    if (tid !== 'main') tMap.set(tid, gen('t', tid));
  }
  for (const mid of Object.keys(c.msgs || {})) {
    mMap.set(mid, gen('m', mid));
  }
  const threads = {}, order = {}, msgs = {};
  for (const [oldTid, t] of Object.entries(c.threads || {})) {
    const newTid = tMap.get(oldTid);
    const nt = { ...t, id: newTid };
    if (nt.parent != null) nt.parent = tMap.get(nt.parent) || null;
    if (nt.anchorMsg && mMap.has(nt.anchorMsg)) nt.anchorMsg = mMap.get(nt.anchorMsg);
    threads[newTid] = nt;
  }
  for (const [oldTid, ids] of Object.entries(c.order || {})) {
    const newTid = tMap.get(oldTid);
    if (!newTid) continue;
    order[newTid] = (ids || []).map((id) => mMap.get(id)).filter(Boolean);
  }
  for (const [oldMid, m] of Object.entries(c.msgs || {})) {
    const newMid = mMap.get(oldMid);
    const nm = { ...m, id: newMid, thread: tMap.get(m.thread) || 'main' };
    if (nm.fromThread != null) {
      if (tMap.has(nm.fromThread)) nm.fromThread = tMap.get(nm.fromThread);
      else delete nm.fromThread;
    }
    if (nm.upTo != null) {
      if (mMap.has(nm.upTo)) nm.upTo = mMap.get(nm.upTo);
      else delete nm.upTo;
    }
    msgs[newMid] = nm;
  }
  c.threads = threads;
  c.order = order;
  c.msgs = msgs;
  // Remap thread & message IDs inside Wiki deep links (#ref=t/<tid>[/m/<mid>]) and catch-up checkpoints (wiki.done)
  if (c.wiki && typeof c.wiki === 'object') {
    const rewriteRefs = (text) => typeof text !== 'string' ? text : text.replace(/#ref=t\/([^/?#"'`\s)]+)(?:\/m\/([^/?#"'`\s)]+)(?:\/d\/(\d+))?)?/g, (full, rawTid, rawMid, diag) => {
      let tid = rawTid, mid = rawMid;
      try { tid = decodeURIComponent(rawTid); } catch (_) {}
      if (rawMid) { try { mid = decodeURIComponent(rawMid); } catch (_) {} }
      const nt = tMap.get(tid);
      if (!nt) return full;
      if (mid) {
        const nm = mMap.get(mid);
        if (!nm) return `#ref=t/${encodeURIComponent(nt)}`;
        return `#ref=t/${encodeURIComponent(nt)}/m/${encodeURIComponent(nm)}${diag ? `/d/${diag}` : ''}`;
      }
      return `#ref=t/${encodeURIComponent(nt)}`;
    });
    if (c.wiki.pages && typeof c.wiki.pages === 'object') {
      for (const p of Object.values(c.wiki.pages)) {
        if (p && typeof p.content === 'string') p.content = rewriteRefs(p.content);
      }
    }
    if (c.wiki.chats && typeof c.wiki.chats === 'object') {
      for (const ch of Object.values(c.wiki.chats)) {
        if (!ch || !Array.isArray(ch.msgs)) continue;
        for (const m of ch.msgs) {
          if (m && typeof m.content === 'string') m.content = rewriteRefs(m.content);
        }
      }
    }
    if (c.wiki.done && typeof c.wiki.done === 'object') {
      const done = {};
      for (const [oldTid, oldMid] of Object.entries(c.wiki.done)) {
        const nt = tMap.get(oldTid), nm = mMap.get(oldMid);
        if (nt && nm) done[nt] = nm;
      }
      c.wiki.done = done;
    }
  }
  return { tMap, mMap };
}

const TRANSIENT_MSG_FIELDS = ['pending', 'ver', 'live', 't0', 'toolNow', 'reconnecting', 'sending', 'run', 'runFrom', 'runSourceIds'];
const PERSONAL_CONV_FIELDS = ['rev', 'ui', 'trashed', 'archived', 'pinned', 'folder', 'dropCards', 'cards', 'suggestPaths', 'originShares'];
const cloneJson = (v) => JSON.parse(JSON.stringify(v));

function collectSubtreeIds(c, tid) {
  const subtree = new Set([tid]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const t of Object.values(c.threads || {})) {
      if (t && !subtree.has(t.id) && t.parent && subtree.has(t.parent)) {
        subtree.add(t.id);
        grew = true;
      }
    }
  }
  return subtree;
}

function mergeOriginShares(existing, extra) {
  const out = [];
  const seen = new Set();
  for (const list of [existing, extra]) {
    if (!Array.isArray(list)) continue;
    for (const id of list) {
      if (typeof id === 'string' && id && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
  }
  return out;
}

const TWEET_LIST_RE = /^(?:[-*•]\s+|\d+[.)]\s+)/;
const LEGACY_TWEET_HEAD_RE = /^\*\*([^\n*]+)\*\*(?: \((@[A-Za-z0-9_]+)\))?$/;
const MODERN_TWEET_HEAD_RE = /^## [^\n]+ \(@[A-Za-z0-9_]+\)$/;

function preserveTweetBreaks(raw) {
  const s = String(raw || '').replace(/\r\n?/g, '\n').trim();
  if (!s) return '';
  return s.split(/\n{2,}/).map((para) => {
    const lines = para.split('\n').map((l) => l.replace(/[ \t]+$/g, ''));
    const out = [];
    for (const line of lines) {
      if (!line.trim()) continue;
      const isList = TWEET_LIST_RE.test(line.trimStart());
      const norm = isList && line.trimStart().startsWith('•')
        ? line.replace(/^(\s*)•\s+/, '$1- ')
        : line;
      if (!out.length) { out.push(norm); continue; }
      const prevIsList = TWEET_LIST_RE.test(out[out.length - 1].trimStart());
      if (isList && !prevIsList) out.push('\n\n' + norm);
      else if (isList || prevIsList) out.push('\n' + norm);
      else out.push('  \n' + norm);
    }
    return out.join('');
  }).filter(Boolean).join('\n\n');
}

// Upgrade legacy X/Twitter clip markdown (**Author** (@handle) separated by ---) into structured
// ## headings with preserved line breaks and clean quote-tweet blocks, while leaving non-X clips intact.
export function normalizeTweetClipMarkdown(raw, url = '') {
  const s = String(raw || '').replace(/\r\n?/g, '\n').trim();
  if (!s) return '';
  const blocks = s.split(/\n{2,}---\n{2,}/);
  const isXUrl = /^https?:\/\/(?:(?:www|mobile)\.)?(?:x|twitter|fxtwitter|vxtwitter|fixupx|fixvx)\.com\//i.test(String(url || '').trim());
  const looksLikeTweets = blocks.every((b) => {
    const first = b.trim().split('\n')[0].trim();
    return MODERN_TWEET_HEAD_RE.test(first)
      || (LEGACY_TWEET_HEAD_RE.test(first) && (isXUrl || /\(@[A-Za-z0-9_]+\)$/.test(first)));
  });
  if (!looksLikeTweets) return s;

  return blocks.map((block) => {
    const trimmed = block.trim();
    const nl = trimmed.indexOf('\n');
    const first = (nl >= 0 ? trimmed.slice(0, nl) : trimmed).trim();
    let rest = nl >= 0 ? trimmed.slice(nl + 1).trim() : '';
    let head = first;
    if (LEGACY_TWEET_HEAD_RE.test(first)) {
      const m = LEGACY_TWEET_HEAD_RE.exec(first);
      head = `## ${m[1]}${m[2] ? ` (${m[2]})` : ''}`;
    } else if (MODERN_TWEET_HEAD_RE.test(first)) {
      return trimmed;
    }
    if (!rest) return head;
    const paras = rest.split(/\n{2,}/).map((p) => {
      const tp = p.trim();
      if (!tp) return '';
      if (/^>/.test(tp)) {
        const unq = tp.split('\n').map((l) => l.replace(/^>\s?/, '')).join('\n');
        const qm = /^\*\*([^\n*]+)\*\*(?: \((@[A-Za-z0-9_]+)\))?:\s*([\s\S]*)$/.exec(unq);
        const body = qm
          ? `**${qm[1]}**${qm[2] ? ` (${qm[2]})` : ''}\n\n${preserveTweetBreaks(qm[3])}`
          : preserveTweetBreaks(unq);
        return body.split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n');
      }
      return preserveTweetBreaks(tp);
    }).filter(Boolean);
    return [head, ...paras].join('\n\n');
  }).join('\n\n---\n\n');
}

// Convert clipped text + optional images into a Markdown document + doc.images map
// reusing Digress's existing article-figure ("digress-image") representation so
// rendering, snipping, view_page, export, and import all work without new image types.
// When image records carry `tweetIdx`, each image is placed inline under its own tweet section.
export function formatClipAsDocMarkdown({ text = '', title = '', url = '', images = [], imageLabel = 'Clipped image' } = {}) {
  const cleanTitle = typeof title === 'string' ? title.trim() : '';
  const cleanUrl = typeof url === 'string' && /^https?:\/\//i.test(url.trim()) ? url.trim() : '';
  const normalizedBody = normalizeTweetClipMarkdown(typeof text === 'string' ? text.trim() : '', cleanUrl);
  const imgs = Array.isArray(images) ? images.filter(Boolean) : [];

  let docImages = null;
  const byTweet = new Map();
  const trailing = [];
  if (imgs.length) {
    docImages = {};
    imgs.forEach((im, i) => {
      const key = `https://digress.invalid/clip-image/${i + 1}`;
      const stored = cloneJson(im);
      delete stored.tweetIdx;
      delete stored.inQuote;
      docImages[key] = stored;
      const lbl = im.inQuote ? `Quoted post image ${i + 1}` : `${imageLabel} ${i + 1}`;
      const md = `[Image: ${lbl}](${key} "digress-image")`;
      if (Number.isInteger(im.tweetIdx) && im.tweetIdx >= 0) {
        if (!byTweet.has(im.tweetIdx)) byTweet.set(im.tweetIdx, []);
        byTweet.get(im.tweetIdx).push(md);
      } else {
        trailing.push(md);
      }
    });
  }

  let bodyOut = normalizedBody;
  if (byTweet.size && normalizedBody) {
    const blocks = normalizedBody.split(/\n{2,}---\n{2,}/);
    const placed = new Set();
    const rebuilt = blocks.map((b, idx) => {
      const slotImgs = byTweet.get(idx);
      if (!slotImgs || !slotImgs.length) return b;
      placed.add(idx);
      return `${b}\n\n${slotImgs.join('\n\n')}`;
    });
    for (const [idx, slotImgs] of byTweet.entries()) {
      if (!placed.has(idx)) trailing.push(...slotImgs);
    }
    bodyOut = rebuilt.join('\n\n---\n\n');
  }

  const parts = [];
  if (cleanTitle && !bodyOut.startsWith('# ' + cleanTitle)) parts.push(`# ${cleanTitle}`);
  if (cleanUrl) {
    let host = cleanUrl;
    try { host = new URL(cleanUrl).hostname.replace(/^www\./, ''); } catch (_) {}
    parts.push(`*Source: [${host}](${cleanUrl})*`);
  }
  if (bodyOut) parts.push(bodyOut);
  if (trailing.length) parts.push(trailing.join('\n\n'));
  const docText = parts.join('\n\n').trim() || cleanTitle || 'Clipped note';
  return { text: docText, docImages, source: cleanUrl };
}

// Convert a CLIP branch's source material into a Markdown document + doc.images map.
export function clipBranchMarkdown(t) {
  return formatClipAsDocMarkdown({
    text: typeof t?.anchorText === 'string' ? t.anchorText : '',
    title: typeof t?.anchorTitle === 'string' ? t.anchorTitle : '',
    url: typeof t?.anchorUrl === 'string' ? t.anchorUrl : '',
    images: Array.isArray(t?.anchorImages) ? t.anchorImages : [],
  });
}

// Ultra-conservative split of a user message into { docText, firstQuestion }.
// Only populates `firstQuestion` when the boundary is structurally unmistakable (e.g. a clipper
// blockquote or one clear long blockquote + one short non-quoted question). Otherwise leaves
// `firstQuestion` empty so the user decides.
export function guessDocAndQuestion(rawText) {
  const s = String(rawText || '').replace(/\r\n?/g, '\n').trim();
  if (!s) return { docText: '', firstQuestion: '' };

  // Pattern 1: Digress clipper "Add to current thread" format:
  //   From **Title** (https://...):\n\n> quoted text...\n\nOptional trailing question
  const clipM = /^From (?:\*\*([^\n*]+)\*\*|clip)(?: \((https?:\/\/[^)\s]+)\))?:\n\n((?:>[^\n]*(?:\n|$))+)(?:\n+([\s\S]*))?$/.exec(s);
  if (clipM) {
    const [, title, url, quoted, tail] = clipM;
    const unquoted = quoted.replace(/\n+$/, '').split('\n').map((l) => l.replace(/^>\s?/, '')).join('\n').trim();
    const q = (tail || '').trim();
    if (unquoted && (!q || !/^>/.test(q))) {
      const { text } = formatClipAsDocMarkdown({ text: unquoted, title: title || '', url: url || '' });
      return { docText: text, firstQuestion: q };
    }
  }

  // Pattern 2: One long Markdown blockquote (>= 120 chars) with one short non-quoted paragraph
  // (<= 240 chars) strictly before it or strictly after it.
  const paras = s.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  if (paras.length >= 2) {
    const isQuote = (p) => p.split('\n').every((l) => /^>/.test(l.trimStart()));
    const qFlags = paras.map(isQuote);
    const quoteCount = qFlags.filter(Boolean).length;
    if (quoteCount >= 1) {
      const firstQ = qFlags.indexOf(true);
      const lastQ = qFlags.lastIndexOf(true);
      const contiguous = qFlags.slice(firstQ, lastQ + 1).every(Boolean);
      const before = paras.slice(0, firstQ);
      const after = paras.slice(lastQ + 1);
      if (contiguous && ((before.length === 1 && after.length === 0) || (before.length === 0 && after.length === 1))) {
        const quotedRaw = paras.slice(firstQ, lastQ + 1)
          .map((p) => p.split('\n').map((l) => l.replace(/^>\s?/, '')).join('\n'))
          .join('\n\n').trim();
        const other = (before.length ? before[0] : after[0]).trim();
        if (quotedRaw.length >= 120 && other.length <= 240 && !other.includes('\n')) {
          return { docText: quotedRaw, firstQuestion: other };
        }
      }
    }
  }

  return { docText: s, firstQuestion: '' };
}

// Create a standalone document conversation from a user message (and optionally the replies &
// sub-branches from that message onwards). When keepReplies=false, creates a clean document-only
// conversation with an empty main thread.
export function extractMsgToDocConv(src, tid, mid, opts = {}) {
  if (!src || !tid || !mid || !src.threads?.[tid] || !src.msgs?.[mid]) return null;
  const origMsg = src.msgs[mid];
  if (origMsg.role !== 'user') return null;

  const keepReplies = !!opts.keepReplies;
  const firstQuestion = typeof opts.firstQuestion === 'string' ? opts.firstQuestion.trim() : '';
  if (keepReplies && !firstQuestion) return null;

  const now = typeof opts.now === 'number' ? opts.now : Date.now();
  const id = typeof opts.id === 'string' && opts.id ? opts.id : 'c' + now.toString(36) + Math.random().toString(36).slice(2, 6);
  const title = (typeof opts.title === 'string' && opts.title.trim())
    || (tid !== 'main' && src.threads[tid].title)
    || src.title
    || 'Extracted document';
  const rawDocText = typeof opts.docText === 'string' ? opts.docText.trim() : String(origMsg.content || '').trim();
  const msgImgs = Array.isArray(origMsg.images) ? origMsg.images.filter(Boolean) : [];
  if (!rawDocText && !msgImgs.length) return null;

  const { text: docText, docImages, source } = formatClipAsDocMarkdown({
    text: rawDocText,
    title: opts.includeTitleHeading ? title : '',
    url: typeof opts.source === 'string' ? opts.source : '',
    images: msgImgs,
    imageLabel: 'Attached image',
  });

  const threads = { main: { id: 'main', title: 'Main', colorIdx: 0 } };
  const order = { main: [] };
  const msgs = {};
  const tMap = new Map([[tid, 'main']]);
  const mMap = new Map();

  if (keepReplies) {
    const srcOrder = Array.isArray(src.order?.[tid]) ? src.order[tid] : [];
    const startIdx = srcOrder.indexOf(mid);
    if (startIdx < 0) return null;
    const keptRootMids = new Set(srcOrder.slice(startIdx));

    // Include descendant threads anchored on any kept message in `tid` (and their own subtrees).
    const keptThreads = new Set([tid]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const t of Object.values(src.threads || {})) {
        if (!t || keptThreads.has(t.id) || !t.parent || !keptThreads.has(t.parent)) continue;
        if (t.parent === tid && !keptRootMids.has(t.anchorMsg)) continue;
        keptThreads.add(t.id);
        grew = true;
      }
    }

    for (const oldTid of keptThreads) {
      if (oldTid === tid) continue;
      tMap.set(oldTid, oldTid);
      const nt = cloneJson(src.threads[oldTid]);
      delete nt.pinned;
      if (nt.parent === tid) nt.parent = 'main';
      threads[oldTid] = nt;
      order[oldTid] = [];
    }

    for (const oldTid of keptThreads) {
      const newTid = tMap.get(oldTid);
      const ids = oldTid === tid ? srcOrder.slice(startIdx) : (Array.isArray(src.order?.[oldTid]) ? src.order[oldTid] : []);
      order[newTid] = [];
      for (const cid of ids) {
        const rawM = src.msgs?.[cid];
        if (!rawM) continue;
        const m = cloneJson(rawM);
        for (const f of TRANSIENT_MSG_FIELDS) delete m[f];
        m.thread = newTid;
        if (cid === mid) {
          m.content = firstQuestion;
          delete m.images; // moved into conv.doc.images
        }
        if (m.role === 'note' && m.fromThread) {
          if (tMap.has(m.fromThread)) m.fromThread = tMap.get(m.fromThread);
          else {
            m.fromTitle = (src.threads[m.fromThread] && src.threads[m.fromThread].title) || m.fromTitle || 'a branch';
            delete m.fromThread;
          }
        }
        msgs[cid] = m;
        order[newTid].push(cid);
        mMap.set(cid, cid);
      }
    }
  }

  const originShares = mergeOriginShares(null, opts.originShares);
  const conv = {
    id,
    title,
    titleKept: true,
    created: now,
    updated: now,
    nextColor: Math.max(1, Number(src.nextColor) || 1),
    threads,
    order,
    msgs,
    doc: {
      kind: 'text',
      name: title,
      ...(source ? { source } : {}),
      ...(docImages ? { images: docImages } : {}),
    },
  };
  if (typeof src.system === 'string' && src.system.trim()) conv.system = src.system;
  if (Array.isArray(src.skills) && src.skills.length) conv.skills = [...src.skills];
  const llm = (src.threads[tid] && src.threads[tid].llm) || src.llm;
  if (Array.isArray(llm) && llm.length) conv.llm = [...llm];
  if (originShares.length) conv.originShares = originShares;

  return { conv, docText, tMap, mMap, keptReplies: keepReplies };
}

// Promote a branch (and its descendants) into a standalone conversation object.
// For CLIP branches with clipAsDoc=true, the clipped content becomes conv.doc (Markdown)
// and the branch's messages become main; otherwise sliceBranch preserves the branch & ancestor path.
export function promoteBranchToConv(src, tid, opts = {}) {
  if (!src || !tid || tid === 'main' || !src.threads || !src.threads[tid]) return null;
  const root = src.threads[tid];
  const now = typeof opts.now === 'number' ? opts.now : Date.now();
  const title = (typeof opts.title === 'string' && opts.title.trim()) || root.title || src.title || 'Promoted branch';
  const id = typeof opts.id === 'string' && opts.id ? opts.id : 'c' + now.toString(36) + Math.random().toString(36).slice(2, 6);
  const originShares = mergeOriginShares(null, opts.originShares);

  if (root.anchorMsg === 'CLIP' && opts.clipAsDoc !== false) {
    const subtree = collectSubtreeIds(src, tid);
    const { text: docText, docImages, source } = clipBranchMarkdown(root);
    const tMap = new Map([[tid, 'main']]);
    const mMap = new Map();
    const threads = { main: { id: 'main', title: 'Main', colorIdx: 0 } };
    const order = { main: [] };
    const msgs = {};

    for (const oldTid of subtree) {
      if (oldTid === tid) continue;
      tMap.set(oldTid, oldTid);
      const nt = cloneJson(src.threads[oldTid]);
      delete nt.pinned;
      if (nt.parent === tid) nt.parent = 'main';
      threads[oldTid] = nt;
      order[oldTid] = [];
    }

    for (const oldTid of subtree) {
      const newTid = tMap.get(oldTid);
      const ids = Array.isArray(src.order && src.order[oldTid]) ? src.order[oldTid] : [];
      order[newTid] = [];
      for (const mid of ids) {
        const rawM = src.msgs && src.msgs[mid];
        if (!rawM) continue;
        const m = cloneJson(rawM);
        for (const f of TRANSIENT_MSG_FIELDS) delete m[f];
        m.thread = newTid;
        if (m.role === 'note' && m.fromThread) {
          if (tMap.has(m.fromThread)) m.fromThread = tMap.get(m.fromThread);
          else {
            m.fromTitle = (src.threads[m.fromThread] && src.threads[m.fromThread].title) || m.fromTitle || 'a branch';
            delete m.fromThread;
          }
        }
        msgs[mid] = m;
        order[newTid].push(mid);
        mMap.set(mid, mid);
      }
    }

    const conv = {
      id,
      title,
      titleKept: true,
      created: now,
      updated: now,
      nextColor: Math.max(1, Number(src.nextColor) || 1),
      threads,
      order,
      msgs,
      doc: {
        kind: 'text',
        name: title,
        ...(source ? { source } : {}),
        ...(docImages ? { images: docImages } : {}),
      },
    };
    if (typeof src.system === 'string' && src.system.trim()) conv.system = src.system;
    if (Array.isArray(src.skills) && src.skills.length) conv.skills = [...src.skills];
    const llm = root.llm || src.llm;
    if (Array.isArray(llm) && llm.length) conv.llm = [...llm];
    if (originShares.length) conv.originShares = originShares;
    return { conv, docText, tMap, mMap, promotedAsDoc: true };
  }

  const sliced = sliceBranch(src, tid);
  if (!sliced) return null;
  for (const k of [...PERSONAL_CONV_FIELDS, 'views']) delete sliced[k];
  for (const t of Object.values(sliced.threads || {})) if (t) delete t.pinned;
  for (const m of Object.values(sliced.msgs || {})) {
    if (!m) continue;
    for (const f of TRANSIENT_MSG_FIELDS) delete m[f];
  }
  if (root.anchorMsg === 'CLIP') {
    delete sliced.doc;
  } else if (sliced.doc) {
    delete sliced.doc.mark;
    delete sliced.doc.marks;
    delete sliced.doc.unsaved;
  }
  sliced.id = id;
  sliced.title = title;
  sliced.titleKept = true;
  sliced.created = now;
  sliced.updated = now;
  if (originShares.length) sliced.originShares = originShares;

  const tMap = new Map(Object.keys(sliced.threads || {}).map((k) => [k, k]));
  const mMap = new Map(Object.keys(sliced.msgs || {}).map((k) => [k, k]));
  return { conv: sliced, docText: null, tMap, mMap, promotedAsDoc: false };
}

// Graft a branch (and its descendants) from src into an existing destination conversation dst.
// Allocates collision-free thread/message IDs and converts incompatible root anchors to CLIP anchors
// so the destination always satisfies ThreadOps.check().
export function graftBranchIntoConv(src, tid, dst, opts = {}) {
  if (!src || !dst || !tid || tid === 'main' || !src.threads || !src.threads[tid] || !dst.threads || !dst.threads.main) {
    return null;
  }
  const out = cloneJson(dst);
  const now = typeof opts.now === 'number' ? opts.now : Date.now();
  const subtree = collectSubtreeIds(src, tid);
  const usedT = new Set(Object.keys(out.threads || {}));
  const usedM = new Set(Object.keys(out.msgs || {}));
  let seq = 0;
  const rawGen = typeof opts.makeId === 'function'
    ? opts.makeId
    : (p) => p + (++seq).toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  const alloc = (p, used) => {
    let cand = rawGen(p);
    while (used.has(cand)) cand = p + (++seq).toString(36) + '_' + Math.random().toString(36).slice(2, 8);
    used.add(cand);
    return cand;
  };

  const tMap = new Map();
  const mMap = new Map();
  for (const oldTid of subtree) tMap.set(oldTid, alloc('t', usedT));
  for (const oldTid of subtree) {
    for (const mid of (src.order && src.order[oldTid]) || []) {
      if (src.msgs && src.msgs[mid]) mMap.set(mid, alloc('m', usedM));
    }
  }

  let nextColor = Number(out.nextColor) || 0;
  let anchorConverted = false;
  const sameDoc = !!(src.doc && out.doc && src.doc.assetId && src.doc.assetId === out.doc.assetId);

  for (const oldTid of subtree) {
    const newTid = tMap.get(oldTid);
    const nt = cloneJson(src.threads[oldTid]);
    nt.id = newTid;
    nt.colorIdx = (nextColor++) % 6;
    delete nt.pinned;

    if (oldTid === tid) {
      nt.parent = 'main';
      if (nt.anchorMsg === 'CLIP') {
        // Already standalone; keep as-is.
      } else if (nt.anchorMsg === 'DOC' && sameDoc) {
        // Same underlying document: preserve DOC anchor & copy any referenced doc.images entry.
        if (nt.anchorImg && nt.anchorImg.key && src.doc.images && src.doc.images[nt.anchorImg.key]) {
          out.doc.images = out.doc.images || {};
          if (!out.doc.images[nt.anchorImg.key]) {
            out.doc.images[nt.anchorImg.key] = cloneJson(src.doc.images[nt.anchorImg.key]);
          }
        }
      } else {
        // Message-anchored, WIKI, START, or different-doc DOC branch: convert root to a clean CLIP anchor.
        anchorConverted = true;
        const fallbackText = nt.anchorText || nt.anchorWikiSnap || nt.regionText || '';
        const fallbackTitle = nt.anchorTitle
          || nt.anchorWikiTitle
          || (src.title ? `From “${src.title}”` : 'Moved branch');
        const imgs = Array.isArray(nt.anchorImages) ? nt.anchorImages.slice() : [];
        if (nt.anchorShot) imgs.push(nt.anchorShot);
        for (const k of [
          'alt', 'anchorPage', 'anchorEnd', 'anchorRange', 'anchorRegion', 'anchorBox', 'anchorMath',
          'anchorImg', 'anchorAt', 'anchorShot', 'regionText',
          'anchorWikiPage', 'anchorWikiTitle', 'anchorWikiSnap', 'anchorWikiToc', 'anchorWikiViewed',
        ]) delete nt[k];
        nt.anchorMsg = 'CLIP';
        nt.anchorText = fallbackText;
        nt.anchorTitle = fallbackTitle;
        if (imgs.length) nt.anchorImages = imgs;
      }
    } else {
      nt.parent = tMap.get(nt.parent) || 'main';
      if (nt.anchorMsg && mMap.has(nt.anchorMsg)) nt.anchorMsg = mMap.get(nt.anchorMsg);
    }

    out.threads[newTid] = nt;
    out.order[newTid] = [];
  }

  for (const oldTid of subtree) {
    const newTid = tMap.get(oldTid);
    for (const oldMid of (src.order && src.order[oldTid]) || []) {
      const newMid = mMap.get(oldMid);
      if (!newMid || !src.msgs || !src.msgs[oldMid]) continue;
      const nm = cloneJson(src.msgs[oldMid]);
      for (const f of TRANSIENT_MSG_FIELDS) delete nm[f];
      nm.id = newMid;
      nm.thread = newTid;
      if (nm.fromThread != null) {
        if (tMap.has(nm.fromThread)) nm.fromThread = tMap.get(nm.fromThread);
        else {
          nm.fromTitle = (src.threads[nm.fromThread] && src.threads[nm.fromThread].title) || nm.fromTitle || 'a branch';
          delete nm.fromThread;
        }
      }
      if (nm.upTo != null) {
        if (mMap.has(nm.upTo)) nm.upTo = mMap.get(nm.upTo);
        else delete nm.upTo;
      }
      out.msgs[newMid] = nm;
      out.order[newTid].push(newMid);
    }
  }

  out.nextColor = nextColor;
  out.updated = now;
  const mergedShares = mergeOriginShares(out.originShares, opts.originShares);
  if (mergedShares.length) out.originShares = mergedShares;
  return { conv: out, newTid: tMap.get(tid), tMap, mMap, anchorConverted };
}

// Remap a flashcard when promoting or moving a branch into another conversation.
// mode === 'move' keeps review history & id; mode === 'copy' creates a fresh inbox card.
export function remapCardForMove(card, newConvId, newConvTitle, tMap, mMap, mode = 'copy', makeId) {
  if (!card || typeof card !== 'object') return null;
  const next = cloneJson(card);
  next.conv = newConvId;
  next.convTitle = newConvTitle || next.convTitle || '';
  if (next.thread && tMap.has(next.thread)) next.thread = tMap.get(next.thread);
  else next.thread = 'main';
  if (next.at && typeof next.at === 'object') {
    const mappedMsg = next.at.msg && mMap.has(next.at.msg) ? mMap.get(next.at.msg) : next.at.msg;
    const mappedThread = next.at.thread && tMap.has(next.at.thread) ? tMap.get(next.at.thread) : next.thread;
    if (mappedMsg && (mappedMsg === 'DOC' || mappedMsg === 'WIKI' || mappedMsg === 'CLIP' || mMap.has(card.at.msg))) {
      next.at = { ...next.at, msg: mappedMsg, thread: mappedThread };
    } else {
      next.at = null;
    }
  }
  if (next.quote && typeof next.quote === 'object' && next.quote.msg && mMap.has(next.quote.msg)) {
    next.quote = { ...next.quote, msg: mMap.get(next.quote.msg) };
  }
  if (mode !== 'move') {
    next.id = typeof makeId === 'function' ? makeId() : 'k' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
    next.status = 'inbox';
    next.due = null;
    next.fsrs = null;
    next.reviews = [];
    next.created = Date.now();
  }
  return next;
}

// Deterministic local-salted ID remapping for hosted-link sync.
// Sender-supplied IDs never enter local storage or DOM, yet subsequent updates from the
// same hosted link map the author's threads/messages to the exact same local IDs.
export async function deterministicRemapConvIds(c, salt) {
  if (typeof salt !== 'string' || !salt) throw new Error('A non-empty salt is required.');
  if (!globalThis.crypto?.subtle) throw new Error('WebCrypto is required for deterministic ID remapping.');
  const hashId = async (prefix, oldId) => {
    const digest = await crypto.subtle.digest('SHA-256', enc.encode(`${salt}:${prefix}:${oldId}`));
    const hex = Array.from(new Uint8Array(digest).subarray(0, 8), (b) => b.toString(16).padStart(2, '0')).join('');
    return prefix + hex;
  };
  const preT = new Map();
  const preM = new Map();
  for (const tid of Object.keys(c.threads || {})) {
    if (tid !== 'main') preT.set(tid, await hashId('t', tid));
  }
  for (const mid of Object.keys(c.msgs || {})) {
    preM.set(mid, await hashId('m', mid));
  }
  return remapConvIds(c, (p, oldId) => (p === 't' ? preT.get(oldId) : preM.get(oldId)) || (p + Math.random().toString(36).slice(2, 10)));
}

function stableStringify(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
  const keys = Object.keys(v).filter((k) => v[k] !== undefined).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(v[k])).join(',') + '}';
}

// Strip personal/volatile fields so two snapshots or local vs. base can be compared accurately.
export function canonicalConvForSync(c) {
  if (!c || typeof c !== 'object') return null;
  const out = cloneJson(c);
  for (const k of [...PERSONAL_CONV_FIELDS, 'id', 'updated', 'created']) delete out[k];
  if (out.doc && typeof out.doc === 'object') {
    delete out.doc.mark;
    delete out.doc.marks;
    delete out.doc.unsaved;
  }
  for (const t of Object.values(out.threads || {})) if (t) { delete t.pinned; delete t.marked; delete t.resolved; }
  for (const m of Object.values(out.msgs || {})) {
    if (!m) continue;
    for (const f of TRANSIENT_MSG_FIELDS) delete m[f];
    delete m.checks;
    delete m.marks;
    delete m.paths;
  }
  if (out.wiki && typeof out.wiki === 'object') delete out.wiki.state;
  return out;
}

export async function convSyncHash(c) {
  const s = stableStringify(canonicalConvForSync(c));
  if (globalThis.crypto?.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', enc.encode(s));
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  }
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(16) + ':' + s.length;
}

// If an updated hosted snapshot omits the document (doc.left) but the recipient already attached
// their own copy locally, preserve the recipient's attached document.
export function preserveLocalDocOnUpdate(mine, theirs) {
  if (!mine || !theirs || !theirs.doc || !theirs.doc.left) return theirs;
  if (mine.doc && !mine.doc.left && (mine.doc.assetId || typeof mine.doc.text === 'string')) {
    if (mine.doc.assetId) theirs.doc.assetId = mine.doc.assetId;
    if (typeof mine.doc.text === 'string') theirs.doc.text = mine.doc.text;
    if (mine.doc.images && !theirs.doc.images) theirs.doc.images = cloneJson(mine.doc.images);
    delete theirs.doc.left;
  }
  return theirs;
}

// Apply personal fields from the recipient's existing copy onto an updated/merged conversation.
export function applyPersonalFields(mine, target) {
  if (!mine || !target) return target;
  for (const k of ['folder', 'pinned', 'archived', 'cards', 'suggestPaths']) {
    if (mine[k] !== undefined) target[k] = cloneJson(mine[k]);
  }
  if (mine.doc && mine.doc.mark && target.doc) target.doc.mark = cloneJson(mine.doc.mark);
  if (mine.doc && mine.doc.marks && target.doc) target.doc.marks = cloneJson(mine.doc.marks);
  if (mine.threads && target.threads) {
    for (const [id, t] of Object.entries(mine.threads)) {
      if (t && t.marked && target.threads[id]) target.threads[id].marked = true;
    }
  }
  if (mine.msgs && target.msgs) {
    for (const [id, m] of Object.entries(mine.msgs)) {
      if (m && m.marks && target.msgs[id] && !target.msgs[id].marks) target.msgs[id].marks = cloneJson(m.marks);
    }
  }
  return target;
}

// 3-way merge of an updated hosted snapshot into a locally modified recipient copy using ThreadOps.merge.
export function mergeSharedUpdate(base, mine, theirs, threadOps, opts = {}) {
  if (!base || !mine || !theirs || !threadOps || typeof threadOps.merge !== 'function') {
    return { ok: false, reason: 'Missing base snapshot for merge.' };
  }
  const B = cloneJson(base);
  const M = cloneJson(mine);
  const Th = cloneJson(theirs);
  preserveLocalDocOnUpdate(M, Th);
  if (B.doc && B.doc.left && M.doc && !M.doc.left) {
    preserveLocalDocOnUpdate(M, B);
  }
  for (const obj of [B, M, Th]) {
    delete obj.ui;
    delete obj.rev;
    if (obj.doc) { delete obj.doc.mark; delete obj.doc.marks; delete obj.doc.unsaved; }
  }
  // Keep recipient's personal fields constant across B/M/Th so merge3 never conflicts on them.
  for (const k of ['folder', 'pinned', 'archived', 'trashed', 'dropCards', 'cards', 'suggestPaths', 'originShares']) {
    for (const obj of [B, M, Th]) delete obj[k];
  }
  // Detect incompatible reorganization (zero shared message IDs with base) or same-page Wiki edit conflicts
  // before running ThreadOps.merge, so we never silently drop a recipient's Wiki rewrite or anchored branches.
  const baseMsgIds = Object.keys(B.msgs || {});
  if (baseMsgIds.length && Object.keys(Th.msgs || {}).length) {
    const shared = baseMsgIds.some((id) => !!(Th.msgs && Th.msgs[id]));
    if (!shared) {
      return { ok: false, reason: 'The author replaced or reorganized this conversation.' };
    }
  }
  const bPages = (B.wiki && B.wiki.pages) || {};
  const mPages = (M.wiki && M.wiki.pages) || {};
  const tPages = (Th.wiki && Th.wiki.pages) || {};
  for (const pid of new Set([...Object.keys(mPages), ...Object.keys(tPages)])) {
    const bp = bPages[pid] ? bPages[pid].content : null;
    const mp = mPages[pid] ? mPages[pid].content : null;
    const tp = tPages[pid] ? tPages[pid].content : null;
    if (mp !== null && tp !== null && mp !== tp && mp !== bp && tp !== bp) {
      return { ok: false, reason: `Both copies edited the Wiki page “${(mPages[pid] && mPages[pid].title) || pid}”.` };
    }
  }
  let merged;
  try {
    const res = threadOps.merge(B, M, Th, {
      newId: typeof opts.newId === 'function'
        ? opts.newId
        : (k) => (k === 't' ? 't' : 'm') + Math.random().toString(36).slice(2, 10),
    });
    merged = res && res.conv;
  } catch (e) {
    const reason = (e && (e.conflict || e.message)) || 'Local changes conflict with the updated snapshot.';
    return { ok: false, reason: String(reason) };
  }
  if (!merged) return { ok: false, reason: 'Could not merge updates.' };
  merged.id = mine.id;
  merged.updated = Date.now();
  applyPersonalFields(mine, merged);
  const addedMsgs = Object.keys(merged.msgs || {}).filter((id) => !(mine.msgs || {})[id]).length;
  const addedBranches = Object.keys(merged.threads || {}).filter((id) => id !== 'main' && !(mine.threads || {})[id]).length;
  const wikiNow = Object.keys((merged.wiki && merged.wiki.pages) || {}).length;
  const wikiPrev = Object.keys((mine.wiki && mine.wiki.pages) || {}).length;
  return { ok: true, conv: merged, stats: { addedMsgs, addedBranches, addedWikiPages: Math.max(0, wikiNow - wikiPrev) } };
}

export function isCardDuplicate(incoming, existingCards) {
  if (!incoming || !Array.isArray(existingCards)) return false;
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const f = norm(incoming.front), b = norm(incoming.back);
  return existingCards.some((k) => k && norm(k.front) === f && norm(k.back) === b);
}
