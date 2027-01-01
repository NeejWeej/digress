// Pure text, Markdown-to-plain, citation-stripping, PDF-title, and search-passage helpers.
// No DOM or application state; safe to import directly from Node tests.
import { TEX_DELIMITERS } from './article-math.js';

export const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const trunc = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

// Extracts the latest bold heading (if any) and a muted trailing plain-text snippet from a live thinking stream.
export function thoughtPreview(raw) {
  const src = String(raw || '').trim();
  if (!src) return { head: '', body: '' };
  let head = '', rest = src;
  const re = /(?:^|\n)\s*\*\*([^*\n]{2,100})\*\*\s*(?=\n|$)/g;
  let m, last = null;
  while ((m = re.exec(src))) last = m;
  if (last) {
    head = last[1].replace(/[:.…]+$/, '').trim();
    rest = src.slice(last.index + last[0].length).trim();
  }
  let body = rest
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/\*\*/g, '')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  if (body.length > 320) body = '…' + body.slice(-319).replace(/^\S*\s+/, '');
  return { head, body };
}

// inline LaTeX as readable text: \sqrt{d_k} → √d_k, q \cdot k → q · k, \mathrm{Var} → Var
export const TEXW = { cdot: '·', times: '×', sqrt: '√', le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠', approx: '≈', to: '→', rightarrow: '→', infty: '∞', pm: '±', sum: 'Σ', int: '∫', in: '∈', iddots: '⋰', adots: '⋰', alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', theta: 'θ', vartheta: 'θ', lambda: 'λ', mu: 'μ', pi: 'π', varpi: 'ϖ', rho: 'ρ', varrho: 'ρ', sigma: 'σ', varsigma: 'ς', tau: 'τ', phi: 'φ', varphi: 'φ', omega: 'ω', Delta: 'Δ', Sigma: 'Σ', Omega: 'Ω', partial: '∂', nabla: '∇' };
export const texText = (t) => t.replace(/\\(?:mathrm|text|mathbf|mathit|operatorname|left|right|big|Big)\b/g, '').replace(/\\frac\{([^{}]*)\}\{([^{}]*)\}/g, '$1/$2').replace(/\\([a-zA-Z]+)/g, (m, w) => TEXW[w] ?? w).replace(/[{}]/g, '').replace(/\\[,;! ]/g, ' ');
export const mathPlain = (s) => String(s || '')
  .replace(TEX_DELIMITERS, (_, a, b, c, d) => texText((a ?? b ?? c ?? d).trim()))
  .replace(/\s+/g, ' ')
  .trim();

const MAX_CITE_QUOTE = 400;
const MAX_CITE_ITEMS = 20;
const CITE_HEAD_RE = /^(earlier|quote|doc)\s+(?=["“])|^((?:pp?\.|pages?)\s*)(?=\d)|^(parts?\s*)(?=\d)/i;
const PDF_ITEM_HEAD_RE = /^(?:(?:pp?\.|pages?)\s*)?\d+(?:\s*[–-]\s*\d+)?/i;
const PART_ITEM_HEAD_RE = /^(?:parts?\s*)?\d+(?:\s*[–-]\s*\d+)?/i;
const CITE_SEP_RE = /^\s*[,;]\s*/;
const CITE_WS_QUOTE_RE = /^\s+(?=["“])/;

function parseQuoteAndTail(src, qStart, parseTail, allowMismatch = false) {
  const openCh = src[qStart];
  const exactClose = openCh === '“' ? '”' : '"';
  const altClose = openCh === '“' ? '"' : '”';
  const limit = Math.min(src.length, qStart + 1 + MAX_CITE_QUOTE);
  let bracketDepth = 0, curlyDepth = 0, fallback = null;
  for (let i = qStart + 1; i < limit; i++) {
    const ch = src[i];
    if (ch === '\n') break;
    if (ch === '\\' && i + 1 < limit && (src[i + 1] === '"' || src[i + 1] === '”' || src[i + 1] === '\\')) {
      i++;
      continue;
    }
    const isClose = allowMismatch
      ? (ch === altClose && curlyDepth === 0)
      : (ch === exactClose && (openCh !== '“' || curlyDepth === 0));
    if (isClose && i > qStart + 1) {
      const tail = parseTail(i + 1);
      if (tail) {
        const res = { quoteEnd: i, quote: src.slice(qStart + 1, i), ...tail };
        if (bracketDepth === 0) return res;
        if (!fallback) fallback = res;
      }
    }
    if (ch === '“') curlyDepth++;
    else if (ch === '”' && curlyDepth > 0) curlyDepth--;
    if (ch === '[') {
      if (CITE_HEAD_RE.test(src.slice(i + 1))) break;
      bracketDepth++;
    } else if (ch === ']' && bracketDepth > 0) {
      bracketDepth--;
    }
  }
  return fallback;
}

function parseListItems(src, pos, itemRe, failed, depth) {
  if (depth >= MAX_CITE_ITEMS || failed.has(pos)) return null;
  const hm = itemRe.exec(src.slice(pos));
  if (!hm) { failed.add(pos); return null; }
  const headEnd = pos + hm[0].length;
  const num = hm[0].match(/\d+/)[0];
  const afterHead = src.slice(headEnd);
  const wq = CITE_WS_QUOTE_RE.exec(afterHead);
  if (wq) {
    const qStart = headEnd + wq[0].length;
    const tryTail = (afterQ) => {
      const sp = /^[ \t]*/.exec(src.slice(afterQ))[0].length;
      if (src[afterQ + sp] === ']') return { end: afterQ + sp + 1, items: [] };
      const sm = CITE_SEP_RE.exec(src.slice(afterQ));
      if (!sm) return null;
      return parseListItems(src, afterQ + sm[0].length, itemRe, failed, depth + 1);
    };
    const q = parseQuoteAndTail(src, qStart, tryTail, false)
      || parseQuoteAndTail(src, qStart, tryTail, true);
    if (q) {
      return {
        end: q.end,
        items: [{ at: pos, headEnd, end: q.quoteEnd + 1, num, quote: q.quote.replace(/\\"/g, '"').trim() }, ...q.items],
      };
    }
    failed.add(pos);
    return null;
  }
  if (src[headEnd] === ']') {
    return { end: headEnd + 1, items: [{ at: pos, headEnd, end: headEnd, num, quote: '' }] };
  }
  const sm = CITE_SEP_RE.exec(afterHead);
  if (sm) {
    const tail = parseListItems(src, headEnd + sm[0].length, itemRe, failed, depth + 1);
    if (tail) {
      return { end: tail.end, items: [{ at: pos, headEnd, end: headEnd, num, quote: '' }, ...tail.items] };
    }
  }
  failed.add(pos);
  return null;
}

export function parseCitationAt(src, start, opts = {}) {
  if (!src || src[start] !== '[') return null;
  const allowPdf = opts.allowPdf !== false;
  const allowPart = opts.allowPart !== false;
  const allowEarlier = opts.allowEarlier !== false;
  const hm = CITE_HEAD_RE.exec(src.slice(start + 1));
  if (!hm) return null;
  if (hm[1]) {
    const isQuote = /^quote$/i.test(hm[1]);
    const isEarlier = /^earlier$/i.test(hm[1]);
    if ((isEarlier || isQuote) ? !allowEarlier : !allowPart) return null;
    const qStart = start + 1 + hm[0].length;
    const tryEnd = (afterQ) => {
      const sp = /^[ \t]*/.exec(src.slice(afterQ))[0].length;
      return src[afterQ + sp] === ']' ? { end: afterQ + sp + 1 } : null;
    };
    const q = parseQuoteAndTail(src, qStart, tryEnd, false)
      || parseQuoteAndTail(src, qStart, tryEnd, true);
    if (!q) return null;
    const item = { at: start + 1, headEnd: start + 1 + hm[1].length, end: q.quoteEnd + 1, num: '', quote: q.quote.replace(/\\"/g, '"').trim() };
    return { start, end: q.end, kind: isQuote ? 'quote' : isEarlier ? 'earlier' : 'doc', hasQuote: true, items: [item] };
  }
  const isPdf = !!hm[2];
  if (isPdf ? !allowPdf : !allowPart) return null;
  const prefix = hm[2] || hm[3];
  const itemRe = isPdf ? PDF_ITEM_HEAD_RE : PART_ITEM_HEAD_RE;
  const parsed = parseListItems(src, start + 1 + prefix.length, itemRe, new Set(), 0);
  if (!parsed) return null;
  const hasQuote = parsed.items.some((x) => x.end > x.headEnd);
  if (opts.quotedOnly && !hasQuote) return null;
  return { start, end: parsed.end, kind: isPdf ? 'pdf' : 'part', hasQuote, items: parsed.items };
}

export function findCitations(src, opts = {}) {
  const s = String(src || ''), out = [];
  let pos = 0;
  while ((pos = s.indexOf('[', pos)) !== -1) {
    const c = parseCitationAt(s, pos, opts);
    if (c) { out.push(c); pos = c.end; }
    else pos++;
  }
  return out;
}

export function findQuotedCiteStart(src) {
  const s = String(src || '');
  let pos = 0;
  while ((pos = s.indexOf('[', pos)) !== -1) {
    if (parseCitationAt(s, pos, { quotedOnly: true })) return pos;
    pos++;
  }
  return -1;
}

export function stripCiteQuotes(s) {
  const src = String(s || '');
  const cites = findCitations(src, { quotedOnly: true });
  if (!cites.length) return src;
  let out = '', last = 0;
  for (const c of cites) {
    out += src.slice(last, c.start);
    out += src.slice(c.start, c.items[0].at);
    c.items.forEach((x, i) => {
      if (i) out += src.slice(c.items[i - 1].end, x.at);
      out += src.slice(x.at, x.headEnd);
    });
    out += src.slice(c.items[c.items.length - 1].end, c.end).trimStart();
    last = c.end;
  }
  return out + src.slice(last);
}

function parseIncompleteListTail(src, pos, itemRe, depth) {
  if (depth >= MAX_CITE_ITEMS) return null;
  const im = itemRe.exec(src.slice(pos));
  if (!im) return null;
  const headEnd = pos + im[0].length;
  const wq = CITE_WS_QUOTE_RE.exec(src.slice(headEnd));
  if (wq) {
    const qStart = headEnd + wq[0].length;
    const tryNext = (afterQ) => {
      const sm = CITE_SEP_RE.exec(src.slice(afterQ));
      if (!sm) return null;
      const tail = parseIncompleteListTail(src, afterQ + sm[0].length, itemRe, depth + 1);
      return tail ? { sep: sm[0], tail } : null;
    };
    const next = parseQuoteAndTail(src, qStart, tryNext, false)
      || parseQuoteAndTail(src, qStart, tryNext, true);
    if (next) return im[0] + next.sep + next.tail;
    if (src.length - qStart > MAX_CITE_QUOTE + 1 || src.indexOf('\n', qStart) !== -1) return null;
    return im[0];
  }
  const sm = CITE_SEP_RE.exec(src.slice(headEnd));
  if (!sm) return null;
  const tail = parseIncompleteListTail(src, headEnd + sm[0].length, itemRe, depth + 1);
  return tail ? im[0] + sm[0] + tail : null;
}

function parseIncompleteCiteAt(src, start) {
  if (src[start] !== '[') return null;
  const hm = CITE_HEAD_RE.exec(src.slice(start + 1));
  if (!hm) return null;
  if (hm[1]) {
    const qStart = start + 1 + hm[0].length;
    if (src.length - qStart > MAX_CITE_QUOTE + 1 || src.indexOf('\n', qStart) !== -1) return null;
    return `[${hm[1]}…]`;
  }
  const prefix = hm[2] || hm[3];
  const itemRe = hm[2] ? PDF_ITEM_HEAD_RE : PART_ITEM_HEAD_RE;
  const tail = parseIncompleteListTail(src, start + 1 + prefix.length, itemRe, 0);
  return tail ? `[${prefix}${tail}…]` : null;
}

export function stubTrailingCite(src) {
  const s = String(src || '');
  const lineStart = s.lastIndexOf('\n') + 1;
  let pos = lineStart;
  while ((pos = s.indexOf('[', pos)) !== -1) {
    const full = parseCitationAt(s, pos);
    if (full) { pos = full.end; continue; }
    const stub = parseIncompleteCiteAt(s, pos);
    if (stub) return s.slice(0, pos) + stub;
    pos++;
  }
  return s;
}

export const plain = (md) => stripCiteQuotes(md)
  .replace(/<\/?(?:details|summary)(?:\s[^>]*)?>/gi, ' ')
  .replace(/^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$/gm, '')                     // --- rules
  .replace(/^[ \t]*\|?[ \t]*:?-{2,}[-:| \t]*$/gm, '')                        // table separator rows
  .replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+(.*?)[ \t]*$/gm, (m, x) => /[.?!:;,]$/.test(x) ? x : x + ';')   // list markers go; items stay apart
  .replace(/^#{1,6}[ \t]+(.+?)[ \t#]*$/gm, (m, h) => /[.?!:;]$/.test(h) ? h : h + '.')   // a heading reads as a sentence
  .replace(/```mermaid[\s\S]*?(```|$)/g, ' [diagram] ').replace(/```widget[\s\S]*?(```|$)/g, ' [interactive diagram] ').replace(/```[\s\S]*?(```|$)/g, ' [code] ').replace(/\$\$[\s\S]*?\$\$/g, ' [equation] ').replace(/\$([^$\n]+)\$/g, (m, t) => texText(t)).replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[#*_`>|]/g, '').replace(/\s+/g, ' ').trim();

// a PDF's Title metadata, cleaned, or '' when it's missing or junk (a file name, "Untitled", "Microsoft Word - x.docx", "Slide 1"...)
export function pdfTitleOk(raw) {
  if (typeof raw !== 'string') return '';
  let s = raw.replace(/[\u0000-\u001f\u007f\ufeff\u200b]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^["'“‘]+|["'”’]+$/g, '').trim();
  s = s.replace(/^(microsoft\s+)?(word|powerpoint|excel|publisher)\s*-\s*/i, '');
  if (/^[a-z]:[\\/]|^\/|^\\\\|^(https?|file):/i.test(s) || /[\\/][^ ]*\.[a-z0-9]{2,5}$/i.test(s)) return '';
  const ext = /\.(pdf|docx?|dotx?|odt|rtf|txt|md|tex|dvi|ps|eps|pptx?|odp|key|xlsx?|pages|indd|html?|qxd|wpd|png|jpe?g|tiff?)$/i;
  if (ext.test(s)) { s = s.slice(0, s.search(ext)).trim(); if (!/\s/.test(s)) return ''; }
  if (!/\s/.test(s) && /[_.]|\d{3}/.test(s)) return '';
  if (s.length < 3 || (s.match(/\p{L}/gu) || []).length < 2) return '';
  if (/^(untitled|no title|title|none|null|unknown|default|blank|draft|document|new document|presentation|slide|page|layout|doc|file|pdf|print|microsoft word|powerpoint presentation|title of (the )?(paper|document|thesis)|your title here|insert title here|template|output|scan|scanned document|image)(\s*[-_#:]?\s*\d+)?$/i.test(s)) return '';
  if (/^untitled\b/i.test(s)) return '';
  return trunc(s, 120);
}

export const PASS = 900;
export const OVERLAP = 120;

export function passages(md) {
  const blocks = []; let cur = [], fence = false;
  for (const line of String(md || '').split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (!fence && !line.trim()) { if (cur.length) { blocks.push(cur.join('\n')); cur = []; } continue; }
    cur.push(line);
  }
  if (cur.length) blocks.push(cur.join('\n'));
  const out = []; let buf = '';
  const add = t => { if (!t) return; if (buf && buf.length + t.length + 1 > PASS) { out.push(buf); buf = t; } else buf = buf ? buf + ' ' + t : t; };
  for (const b of blocks) {
    let t = plain(b);
    while (t.length > PASS * 1.5) {   // one long paragraph: split at a sentence end (or a space) near PASS
      let cut = t.lastIndexOf('. ', PASS); if (cut < PASS / 2) cut = t.indexOf(' ', PASS); if (cut < 0) break;
      add(t.slice(0, cut + 1).trim()); t = t.slice(cut + 1).trim();
    }
    add(t);
  }
  if (buf) out.push(buf);
  return out.map((x, i) => { if (!i) return { x, o: 0 }; const prev = out[i - 1], tail = prev.slice(Math.max(0, prev.length - OVERLAP)).replace(/^\S*\s/, ''); return { x: tail + ' ' + x, o: tail.length + 1 }; });
}

export function indexEntries(c, pages) {
  const E = [], push = (k, x, o) => { x = plain(x); if (x) E.push({ k, x, ...o }); };
  const pass = (k, md, o) => passages(md).forEach((p, n) => E.push({ k, x: p.x, ...o, n, o: p.o }));
  push('ct', c.title, { tid: 'main' });
  for (const t of Object.values(c.threads || {})) { if (!t.parent) continue; push('bt', t.title, { tid: t.id }); if (t.anchorText) push('h', t.anchorText, { tid: t.id }); }
  for (const m of Object.values(c.msgs || {})) { if (!m.content) continue; pass(m.role === 'user' ? 'q' : m.role === 'note' ? 'n' : 'a', m.content, { tid: m.thread, mid: m.id }); }
  if (pages) pages.forEach((p, i) => pass('d', p, { p: i + 1 }));
  return E;
}

// a document's page texts, put back together from its index (for when the document itself isn't loaded)
export function idxPages(d) {
  const by = new Map(); for (const e of (d && d.e) || []) if (e.k === 'd') { const a = by.get(e.p) || []; a.push(e); by.set(e.p, a); }
  const n = Math.max(0, ...by.keys()); return Array.from({ length: n }, (_, i) => (by.get(i + 1) || []).sort((a, b) => (a.n || 0) - (b.n || 0)).map(e => e.x.slice(e.o || 0)).join(' '));
}

// a signature of the index entries, to skip writing an unchanged index: every character counts (it once sampled
// every third, so a one-letter edit could keep the signature and leave search stale), in two 32-bit hashes
export function sigOf(E) { const s = JSON.stringify(E); let h = 0, g = 0x811c9dc5; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h = (h * 31 + c) | 0; g = Math.imul(g ^ c, 16777619); } return s.length + ':' + (h >>> 0).toString(36) + (g >>> 0).toString(36); }

// The original formula for each rendered math span, including its delimiters.
export const mathSource = new WeakMap();

/* The text of root as one string, with each text node's offset in it, for finding a quote and putting a Range on
   it. A PDF's text layer is a span per line with a <br> between them and no space at the line's end, so read
   naively "the failure⏎message" is "the failuremessage" and a quote across a line never matches. A <br> becomes a
   space here (one character that belongs to no node; an offset on it falls at the end of the node before). With
   hyphens, a line ending in a letter and "-" keeps its hyphen but as a soft hyphen (U+00AD, the same length, so
   offsets don't move), which quoteRe lets sit inside a word: "be-⏎cause" matches both "because" and "be-cause".
   skip(el): leave that element's text out. */
export function linedText(root, skip, hyphens, sourceMath = false) {
  const nodes = [], w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode(n) {
      if (sourceMath && mathSource.has(n.parentNode)) return NodeFilter.FILTER_REJECT;
      if (skip?.(n.nodeType === 1 ? n : n.parentElement)) return NodeFilter.FILTER_REJECT;
      if (n.nodeType === 3 || n.tagName === 'BR' || (sourceMath && mathSource.has(n))) return NodeFilter.FILTER_ACCEPT;
      return NodeFilter.FILTER_SKIP;
    },
  });
  let text = '', n, br = false;
  while ((n = w.nextNode())) {
    if (n.tagName === 'BR') { br = true; continue; }
    if (br && text) { if (hyphens && /\p{L}-$/u.test(text)) text = text.slice(0, -1) + '\u00AD'; else if (!/\s$/.test(text)) text += ' '; }
    br = false; nodes.push([n, text.length]); text += n.nodeType === 3 ? n.data : mathSource.get(n);
  }
  return { nodes, text };
}

// Lightweight conversation preview stats for metadata lists (Library cards, sidebar): message count,
// visible non-alt branch count, primary model id, and a brief opening snippet that avoids repeating the title.
export function convPreviewStats(c) {
  const msgsObj = (c && c.msgs) || {};
  const threadsObj = (c && c.threads) || {};
  const orderObj = (c && c.order) || {};
  let msgCount = 0;
  let lastModel = '';
  let lastModelTs = -1;
  for (const m of Object.values(msgsObj)) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant')) continue;
    msgCount++;
    if (m.role === 'assistant' && m.model && !m.pending) {
      const ts = Number(m.ts || 0);
      if (ts >= lastModelTs) { lastModelTs = ts; lastModel = String(m.model); }
    }
  }
  const branchCount = Object.values(threadsObj).filter((t) => t && t.parent && !t.alt && !t.hidden).length;
  const wikiPages = (c && c.wiki && c.wiki.pages && typeof c.wiki.pages === 'object') ? Object.keys(c.wiki.pages).length : 0;
  const model = (Array.isArray(c && c.llm) && c.llm[0] && typeof c.llm[0] === 'string') ? c.llm[0] : lastModel;
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const titleN = norm(c && c.title);
  const cleanText = (s) => trunc(plain(s || ''), 180);
  const mainIds = Array.isArray(orderObj.main) ? orderObj.main : [];
  let firstUser = null, firstAsst = null;
  for (const mid of mainIds) {
    const m = msgsObj[mid];
    if (!m) continue;
    if (!firstUser && m.role === 'user' && (m.content || '').trim()) firstUser = m;
    if (!firstAsst && m.role === 'assistant' && (m.content || '').trim()) firstAsst = m;
    if (firstUser && firstAsst) break;
  }
  if (!firstUser) {
    const allUsers = Object.values(msgsObj)
      .filter((m) => m && m.role === 'user' && (m.content || '').trim())
      .sort((a, b) => (a.ts || 0) - (b.ts || 0));
    firstUser = allUsers[0] || null;
  }
  let snippet = '';
  if (firstUser) {
    const u = cleanText(firstUser.content);
    const uN = norm(u);
    const dup = !!titleN && (uN === titleN || (uN.length <= titleN.length + 6 && titleN.startsWith(uN)));
    if (!dup) snippet = u;
    else if (firstAsst) snippet = cleanText(firstAsst.content);
  } else if (firstAsst) {
    snippet = cleanText(firstAsst.content);
  }
  return { msgCount, branchCount, wikiPages, model, snippet };
}

// Parse ATX headings (h1-h4) out of raw Markdown, ignoring fenced code blocks and <details> blocks.
// Shared between sections.js (unmounted mark labels) and extractConvMarks (global metadata).
export function markdownHeadingLabels(md) {
  if (!md || typeof md !== 'string') return [];
  const out = [];
  let fence = '';
  let detailsDepth = 0;
  for (const rawLine of md.split(/\r?\n/)) {
    const line = rawLine.trim();
    const fm = line.match(/^(`{3,}|~{3,})/);
    if (fm) {
      if (!fence) fence = fm[1][0].repeat(fm[1].length);
      else if (line.startsWith(fence) && line.slice(fence.length).trim() === '') fence = '';
      continue;
    }
    if (fence) continue;
    const opens = (line.match(/<details\b/gi) || []).length;
    const closes = (line.match(/<\/details>/gi) || []).length;
    if (opens) detailsDepth += opens;
    if (detailsDepth > 0) {
      if (closes) detailsDepth = Math.max(0, detailsDepth - closes);
      continue;
    }
    const hm = rawLine.match(/^ {0,3}(#{1,4})\s+(.+?)\s*#*\s*$/);
    if (hm) {
      const txt = mathPlain(plain(hm[2])).replace(/\s+/g, ' ').trim();
      out.push(txt || `Section ${out.length + 1}`);
    }
  }
  return out;
}

// Extract the body text of the idx-th ATX heading (h1-h4) up to the next heading of same/higher level.
export function extractMarkdownSection(md, idx) {
  if (!md || typeof md !== 'string' || !Number.isInteger(idx) || idx < 0) return '';
  let fence = '', detailsDepth = 0, curIdx = -1, targetLvl = 0;
  const collected = [];
  for (const rawLine of md.split(/\r?\n/)) {
    const line = rawLine.trim();
    const fm = line.match(/^(`{3,}|~{3,})/);
    if (fm) {
      if (!fence) fence = fm[1][0].repeat(fm[1].length);
      else if (line.startsWith(fence) && line.slice(fence.length).trim() === '') fence = '';
      if (targetLvl) collected.push(rawLine);
      continue;
    }
    if (fence) { if (targetLvl) collected.push(rawLine); continue; }
    const opens = (line.match(/<details\b/gi) || []).length;
    const closes = (line.match(/<\/details>/gi) || []).length;
    if (opens) detailsDepth += opens;
    if (detailsDepth > 0) {
      if (targetLvl) collected.push(rawLine);
      if (closes) detailsDepth = Math.max(0, detailsDepth - closes);
      continue;
    }
    const hm = rawLine.match(/^ {0,3}(#{1,4})\s+(.+?)\s*#*\s*$/);
    if (hm) {
      curIdx++;
      const lvl = hm[1].length;
      if (curIdx === idx) { targetLvl = lvl; continue; }
      if (targetLvl && lvl <= targetLvl) break;
    }
    if (targetLvl) collected.push(rawLine);
  }
  return mathPlain(plain(collected.join('\n'))).trim();
}

// Strip redundant leading "**Display Name** (@handle)" / "@handle:" header lines from clipped X/web posts
// so branch subtitles and previews start with the actual post text instead of repeating the handle.
export function clipBodyText(anchorText, title = '') {
  const raw = String(anchorText || '').trim();
  if (!raw) return '';
  const lines = raw.split(/\r?\n/);
  let i = 0;
  while (i < lines.length && !lines[i].trim()) i++;
  if (i < lines.length) {
    const first = lines[i].trim();
    const looksLikeXAuthor = /^(?:##\s+[^(\n]{1,80}\s*|\*\*[^*]{1,80}\*\*\s*)?\(@[A-Za-z0-9_.]{1,40}\)\s*$/.test(first)
      || /^@[A-Za-z0-9_.]{1,40}\s*:?\s*$/.test(first)
      || (title && first.toLowerCase() === String(title).trim().toLowerCase());
    if (looksLikeXAuthor) {
      i++;
      while (i < lines.length && !lines[i].trim()) i++;
    }
  }
  const body = lines.slice(i).join('\n').trim() || raw;
  return mathPlain(plain(body)).replace(/\s+/g, ' ').trim();
}

// Compact saved-marks projection for metadata lists (Library "Saved" shelf, folder marks, offline cache).
// Returns pinned branches of a conversation in deterministic DFS tree order.
// Optional p/pt identify an immediate non-root parent branch; pa identifies the nearest pinned ancestor.
export function extractConvPins(c) {
  if (!c || typeof c !== 'object') return [];
  const threads = c.threads || {};
  const pinnedIds = new Set();
  for (const [id, t] of Object.entries(threads)) {
    if (t && t.pinned && id !== 'main') pinnedIds.add(id);
  }
  if (!pinnedIds.size) return [];
  const kids = new Map();
  const roots = [];
  const sortIds = (arr) => arr.sort((a, b) => (Number(threads[a]?.created || 0) - Number(threads[b]?.created || 0)) || a.localeCompare(b));
  for (const [id, t] of Object.entries(threads)) {
    if (!t) continue;
    const p = t.parent;
    if (!p || !threads[p] || p === id) {
      roots.push(id);
    } else {
      if (!kids.has(p)) kids.set(p, []);
      kids.get(p).push(id);
    }
  }
  sortIds(roots);
  if (roots.includes('main')) {
    roots.splice(roots.indexOf('main'), 1);
    roots.unshift('main');
  }
  for (const list of kids.values()) sortIds(list);

  const out = [];
  const visited = new Set();
  const walk = (id, nearestPinned) => {
    if (visited.has(id)) return;
    visited.add(id);
    const t = threads[id];
    let nextPinned = nearestPinned;
    if (t && pinnedIds.has(id)) {
      const rec = { tid: id, title: t.title || '', ci: Number(t.colorIdx || 0) };
      const pt = t.parent && t.parent !== 'main' && t.parent !== 'doc' ? threads[t.parent] : null;
      if (pt) {
        rec.p = pt.id;
        rec.pt = trunc(pt.title || 'Branch', 60);
      }
      if (nearestPinned) rec.pa = nearestPinned;
      out.push(rec);
      nextPinned = id;
    }
    for (const cid of (kids.get(id) || [])) walk(cid, nextPinned);
  };
  for (const r of roots) walk(r, '');
  for (const id of sortIds([...pinnedIds])) {
    if (!visited.has(id)) walk(id, '');
  }
  return out;
}

// Captures marked branches, marked user questions / replies / reply sections, and document marks,
// omitting hidden branches and subtrees.
export function extractConvMarks(c) {
  if (!c || typeof c !== 'object') return [];
  const threads = c.threads || {};
  const msgs = c.msgs || {};
  const order = c.order || {};
  const hiddenMemo = new Map();
  const isHid = (tid) => {
    if (!tid || !threads[tid]) return false;
    if (hiddenMemo.has(tid)) return hiddenMemo.get(tid);
    const seen = new Set();
    let cur = threads[tid], hid = false;
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      if (cur.hidden) { hid = true; break; }
      cur = cur.parent ? threads[cur.parent] : null;
    }
    hiddenMemo.set(tid, hid);
    return hid;
  };
  const out = [];
  // Document marks (matching readDocMarks in state.js)
  if (c.doc && typeof c.doc === 'object') {
    const dmList = [];
    const validPos = (at) => Array.isArray(at) && (
      (at[0] === 'p' && Number.isInteger(at[1]) && at[1] >= 1 && Number.isFinite(+at[2]))
      || (at[0] === 't' && Number.isFinite(+at[1]) && +at[1] >= 0)
    );
    if (c.doc.marks && typeof c.doc.marks === 'object' && !Array.isArray(c.doc.marks)) {
      for (const [id, rec] of Object.entries(c.doc.marks)) {
        if (!rec || typeof rec !== 'object' || !validPos(rec.at)) continue;
        dmList.push({ id, at: rec.at, auto: typeof rec.auto === 'string' ? rec.auto : '', label: typeof rec.label === 'string' ? rec.label : '', pct: Number.isFinite(rec.pct) ? rec.pct : null, created: Number.isFinite(rec.created) ? rec.created : 0 });
      }
    }
    if (!dmList.length && validPos(c.doc.mark)) {
      dmList.push({ id: 'dm0', at: c.doc.mark, auto: '', label: '', pct: null, created: 0 });
    }
    dmList.sort((a, b) => {
      if (a.at[0] === 'p' && b.at[0] === 'p') {
        if (a.at[1] !== b.at[1]) return a.at[1] - b.at[1];
        if ((+a.at[2] || 0) !== (+b.at[2] || 0)) return (+a.at[2] || 0) - (+b.at[2] || 0);
      } else if (a.at[0] === 't' && b.at[0] === 't' && (+a.at[1] || 0) !== (+b.at[1] || 0)) {
        return (+a.at[1] || 0) - (+b.at[1] || 0);
      }
      return (a.created - b.created) || String(a.id).localeCompare(String(b.id));
    });
    for (const dm of dmList) {
      const pos = dm.at[0] === 'p'
        ? `p. ${dm.at[1]} · ${Math.min(100, Math.max(0, Math.round((+dm.at[2] || 0) * 100)))}%`
        : (Number.isFinite(dm.pct) ? `${Math.min(100, Math.max(0, Math.round(dm.pct)))}% in` : 'in the text');
      const label = trunc((dm.label || '').trim() || (dm.auto || '').trim() || pos || 'Document mark', 120);
      out.push({ kind: 'doc', key: dm.id, label, pos: label === pos ? '' : pos });
    }
  }
  // Threads: marked branches + message marks in order (main first, then branches by creation time)
  const tids = Object.keys(threads).sort((a, b) => {
    if (a === 'main') return -1;
    if (b === 'main') return 1;
    return (Number(threads[a]?.created || 0) - Number(threads[b]?.created || 0)) || a.localeCompare(b);
  });
  for (const tid of tids) {
    const t = threads[tid];
    if (!t || isHid(tid)) continue;
    const threadTitle = tid === 'main' ? 'Main thread' : trunc(t.title || 'Branch', 90);
    const ci = Number(t.colorIdx || 0);
    if (t.parent && t.marked) {
      let snip = '';
      if (t.anchorText) snip = t.anchorMsg === 'CLIP' ? clipBodyText(t.anchorText, t.title) : mathPlain(plain(t.anchorText));
      if (!snip) {
        const firstM = (order[tid] || []).map((id) => msgs[id]).find((m) => m && m.role === 'user' && (m.content || '').trim());
        if (firstM) snip = mathPlain(plain(firstM.content || ''));
      }
      out.push({ kind: 'branch', tid, label: trunc(t.title || 'Branch', 110), ci, snip: trunc(snip, 140) });
    }
    const ord = Array.isArray(order[tid]) ? order[tid] : [];
    let lastQ = '';
    for (const mid of ord) {
      const m = msgs[mid];
      if (!m) continue;
      if (m.role === 'user') {
        lastQ = trunc(mathPlain(plain(m.content || '')), 90);
        if (m.marks && typeof m.marks === 'object' && m.marks.q) {
          out.push({ kind: 'q', tid, mid, key: 'q', label: trunc(mathPlain(plain(m.content || '')), 120) || 'Question', threadTitle, ci });
        }
        continue;
      }
      if (m.role === 'note') { lastQ = ''; continue; }
      if (m.role !== 'assistant' || m.pending) continue;
      const prevQ = lastQ;
      lastQ = '';
      if (!m.marks || typeof m.marks !== 'object') continue;
      const keys = Object.keys(m.marks).filter((k) => m.marks[k]);
      if (!keys.length) continue;
      keys.sort((a, b) => (a === 'reply' ? -1 : b === 'reply' ? 1 : Number(a) - Number(b)));
      let mdHs = null;
      for (const k of keys) {
        if (k === 'reply') {
          const label = trunc(mathPlain(plain(m.content || '')), 120) || prevQ || 'Marked reply';
          out.push({ kind: 'reply', tid, mid, key: 'reply', label, threadTitle, ci, snip: prevQ });
        } else if (/^\d+$/.test(k)) {
          const idx = Number(k);
          if (!mdHs) mdHs = markdownHeadingLabels(m.content || '');
          const label = trunc((mdHs[idx] || `Section ${idx + 1}`), 120);
          out.push({ kind: 'sec', tid, mid, key: k, label, threadTitle, ci, snip: prevQ });
        }
      }
    }
  }
  return out;
}

const safeDecode = (s) => { try { return decodeURIComponent(s || ''); } catch (_) { return s || ''; } };

// Deep link parser shared by Wiki Markdown/HTML pages and tests:
// #wiki/<slug>, #ref=t/<tid>[/m/<mid>[/d/<n>]][?q=...], #ref=p/<page>[?q=...], #ref=c/<cid>[/t/<tid>[/m/<mid>[/d/<n>]]][?q=...]
export function parseWikiRef(href) {
  if (typeof href !== 'string') return null;
  if (href.startsWith('#wiki/')) {
    return { kind: 'wiki', slug: safeDecode(href.slice(6)) };
  }
  if (!href.startsWith('#ref=')) return null;
  const raw = href.slice(5);
  const qi = raw.indexOf('?');
  const pathPart = qi >= 0 ? raw.slice(0, qi) : raw;
  const params = new URLSearchParams(qi >= 0 ? raw.slice(qi + 1) : '');
  const q = params.get('q') || '';
  const parseDiag = (pathNum) => {
    const n = pathNum ? Number(pathNum) : (params.get('d') ? Number(params.get('d')) : 0);
    return Number.isInteger(n) && n > 0 ? n : 0;
  };
  const tm = /^t\/([^/]+)(?:\/m\/([^/]+)(?:\/d\/(\d+))?)?$/.exec(pathPart);
  if (tm) {
    return {
      kind: 'thread',
      tid: safeDecode(tm[1]),
      mid: tm[2] ? safeDecode(tm[2]) : '',
      diagram: tm[2] ? parseDiag(tm[3]) : 0,
      q,
    };
  }
  const pm = /^p\/(\d+)$/.exec(pathPart);
  if (pm) return { kind: 'doc', page: Number(pm[1]), q };
  const cpm = /^c\/([^/]+)\/p\/(\d+)$/.exec(pathPart);
  if (cpm) return { kind: 'conv', cid: safeDecode(cpm[1]), page: Number(cpm[2]), tid: '', mid: '', diagram: 0, q };
  const cwm = /^c\/([^/]+)\/w\/([^/]+)$/.exec(pathPart);
  if (cwm) return { kind: 'conv', cid: safeDecode(cwm[1]), wiki: safeDecode(cwm[2]), tid: '', mid: '', diagram: 0, q };
  const cm = /^c\/([^/]+)(?:\/t\/([^/]+)(?:\/m\/([^/]+)(?:\/d\/(\d+))?)?)?$/.exec(pathPart);
  if (cm) {
    return {
      kind: 'conv',
      cid: safeDecode(cm[1]),
      tid: cm[2] ? safeDecode(cm[2]) : '',
      mid: cm[3] ? safeDecode(cm[3]) : '',
      diagram: cm[3] ? parseDiag(cm[4]) : 0,
      q,
    };
  }
  return null;
}

const INLINE_REF_RE = /#ref=([ctp]\/[^\s)"'<>`]+)/g;

function cleanRefToken(raw) {
  let s = String(raw || '');
  while (s.length && /[.,;!?]$/.test(s)) s = s.slice(0, -1);
  return s;
}

// Extract all structured cross-links from a conversation (explicit `@` refs, inline `#ref=...` links in
// replies and Wiki pages, and takeaway `fromThread` notes). Pure and zero-DOM so server SQLite, client
// Links tab, offline cache fallback, and Share/Export inspection stay 100% in sync.
export function extractConvLinks(conv, opts = {}) {
  if (!conv || typeof conv !== 'object') return [];
  const externalOnly = !!opts.externalOnly;
  const fromCid = String(conv.id || '');
  const threads = conv.threads || {};
  const msgs = conv.msgs || {};
  const order = conv.order || {};
  const out = [];
  const seen = new Map();

  const branchTitleOf = (tid) => {
    if (!tid || tid === 'main') return 'Main';
    if (tid === 'doc') return (conv.doc && conv.doc.name) || 'Document';
    if (tid === 'wiki') return (conv.wiki && conv.wiki.title) || 'Wiki';
    const t = threads[tid];
    return (t && t.title) || 'Branch';
  };

  const add = (entry) => {
    const toCid = String(entry.toCid || fromCid);
    if (externalOnly && (!toCid || toCid === fromCid)) return;
    const key = [
      entry.fromTid || '', entry.fromMid || '', entry.fromWiki || '',
      toCid, entry.toTid || '', entry.toMid || '', entry.toPage || 0, entry.toWiki || '', entry.via || '',
    ].join('|');
    const prev = seen.get(key);
    if (prev) {
      if (!prev.quote && entry.quote) prev.quote = entry.quote;
      if (!prev.hasSnap && entry.hasSnap) prev.hasSnap = true;
      if (!prev.toTitle && entry.toTitle) prev.toTitle = entry.toTitle;
      if (!prev.toSub && entry.toSub) prev.toSub = entry.toSub;
      prev.count = (prev.count || 1) + 1;
      return;
    }
    const item = {
      fromCid,
      fromTid: String(entry.fromTid || ''),
      fromMid: String(entry.fromMid || ''),
      fromWiki: String(entry.fromWiki || ''),
      fromTitle: String(entry.fromTitle || ''),
      toCid,
      toTid: String(entry.toTid || ''),
      toMid: String(entry.toMid || ''),
      toPage: Number(entry.toPage || 0) || 0,
      toWiki: String(entry.toWiki || ''),
      toKind: String(entry.toKind || 'conv'),
      toTitle: String(entry.toTitle || ''),
      toSub: String(entry.toSub || ''),
      via: String(entry.via || 'ref'),
      quote: trunc(String(entry.quote || ''), 240),
      hasSnap: !!entry.hasSnap,
      ts: Number(entry.ts || 0) || 0,
      count: 1,
    };
    seen.set(key, item);
    out.push(item);
  };

  const scanTextRefs = (text, ctx) => {
    if (typeof text !== 'string' || !text.includes('#ref=')) return;
    INLINE_REF_RE.lastIndex = 0;
    let m;
    while ((m = INLINE_REF_RE.exec(text))) {
      const parsed = parseWikiRef('#ref=' + cleanRefToken(m[1]));
      if (!parsed) continue;
      if (parsed.kind === 'conv') {
        const toCid = parsed.cid || '';
        if (!toCid) continue;
        const sameConv = toCid === fromCid;
        if (sameConv && !parsed.page && !parsed.wiki && parsed.tid && parsed.tid === ctx.fromTid) continue;
        if (sameConv && !parsed.page && !parsed.wiki && !parsed.tid) continue;
        const toKind = parsed.page ? 'doc' : parsed.wiki ? 'wiki' : parsed.mid ? 'msg' : parsed.tid ? 'branch' : 'conv';
        add({
          ...ctx,
          toCid,
          toTid: parsed.tid || '',
          toMid: parsed.mid || '',
          toPage: parsed.page || 0,
          toWiki: parsed.wiki || '',
          toKind,
          toTitle: sameConv ? branchTitleOf(parsed.page ? 'doc' : parsed.wiki ? 'wiki' : parsed.tid) : '',
          toSub: parsed.page ? `p. ${parsed.page}` : parsed.wiki ? parsed.wiki : '',
          quote: parsed.q || '',
        });
      } else if (!externalOnly && parsed.kind === 'thread') {
        if (!parsed.tid || parsed.tid === ctx.fromTid) continue;
        add({
          ...ctx,
          toCid: fromCid,
          toTid: parsed.tid,
          toMid: parsed.mid || '',
          toKind: parsed.mid ? 'msg' : 'branch',
          toTitle: branchTitleOf(parsed.tid),
          quote: parsed.q || '',
        });
      } else if (!externalOnly && parsed.kind === 'doc') {
        add({
          ...ctx,
          toCid: fromCid,
          toTid: 'doc',
          toPage: parsed.page || 0,
          toKind: 'doc',
          toTitle: branchTitleOf('doc'),
          toSub: parsed.page ? `p. ${parsed.page}` : '',
          quote: parsed.q || '',
        });
      }
    }
  };

  for (const [tid, mids] of Object.entries(order)) {
    const t = threads[tid];
    if (tid !== 'main' && (!t || t.alt || t.hidden)) continue;
    const fromTitle = branchTitleOf(tid);
    for (const mid of Array.isArray(mids) ? mids : []) {
      const m = msgs[mid];
      if (!m) continue;
      const ts = Number(m.ts || 0) || 0;
      if (Array.isArray(m.refs) && m.refs.length) {
        for (const r of m.refs) {
          if (!r || typeof r !== 'object') continue;
          const toCid = String(r.cid || fromCid);
          const sameConv = toCid === fromCid;
          if (sameConv && r.kind !== 'doc' && r.kind !== 'wiki' && r.kind !== 'conv' && r.tid === tid) continue;
          add({
            fromTid: tid,
            fromMid: mid,
            fromTitle,
            toCid,
            toTid: r.tid || (r.kind === 'doc' ? 'doc' : r.kind === 'wiki' ? 'wiki' : ''),
            toMid: r.mid || '',
            toPage: Number(r.p || 0) || 0,
            toWiki: r.wiki || '',
            toKind: r.kind || 'conv',
            toTitle: r.title || (sameConv ? branchTitleOf(r.tid || r.kind) : ''),
            toSub: r.sub || (r.p ? `p. ${r.p}` : ''),
            via: 'at',
            quote: r.q || '',
            hasSnap: !!r.snap,
            ts,
          });
        }
      }
      if (!externalOnly && m.role === 'note' && m.fromThread && m.fromThread !== tid) {
        add({
          fromTid: tid,
          fromMid: mid,
          fromTitle,
          toCid: fromCid,
          toTid: m.fromThread,
          toKind: 'branch',
          toTitle: branchTitleOf(m.fromThread),
          toSub: 'Takeaway',
          via: 'takeaway',
          quote: trunc(plain(m.content || ''), 140),
          ts,
        });
      }
      if (typeof m.content === 'string') {
        scanTextRefs(m.content, { fromTid: tid, fromMid: mid, fromTitle, via: 'ref', ts });
      }
    }
  }

  const wikiPages = conv.wiki && conv.wiki.pages && typeof conv.wiki.pages === 'object' ? conv.wiki.pages : null;
  if (wikiPages) {
    for (const [slug, pg] of Object.entries(wikiPages)) {
      if (!pg || typeof pg !== 'object') continue;
      const fromTitle = pg.title || slug || 'Wiki';
      const ts = Number(pg.updated || conv.updated || 0) || 0;
      if (typeof pg.content === 'string') {
        scanTextRefs(pg.content, { fromTid: 'wiki', fromWiki: slug, fromTitle, via: 'wiki', ts });
      }
      if (typeof pg.html === 'string') {
        scanTextRefs(pg.html, { fromTid: 'wiki', fromWiki: slug, fromTitle, via: 'wiki', ts });
      }
    }
  }

  out.sort((a, b) => (b.ts - a.ts));
  return out;
}

function widgetHint(src) {
  const s = String(src || '');
  const seen = new Set(), items = [];
  const add = (raw) => {
    const t = String(raw || '')
      .replace(/\$\{[^}]*\}/g, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&(?:nbsp|amp|lt|gt|quot|#39);/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!t || t.length < 2 || t.length > 48 || /^[^a-zA-Z0-9]+$/.test(t)) return;
    const key = t.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    items.push(t);
  };
  for (const m of s.matchAll(/<(?:h[1-4]|label|button|text)\b[^>]*>([^<]{2,80})<\//gi)) add(m[1]);
  for (const m of s.matchAll(/data-(?:input|click)\s*=\s*["']([^"']{2,32})["']/gi)) add(m[1].replace(/[_-]+/g, ' '));
  const parts = [];
  if (/\bfunction\s+step\s*\(|\bstep\s*\(\s*[a-zA-Z_$]/.test(s)) parts.push('step-through');
  if (items.length) parts.push('labels: ' + trunc(items.slice(0, 5).join(', '), 120));
  return parts.join('; ');
}

function scanDiagramBlocks(md, onBlock) {
  const lines = String(md || '').split('\n');
  const out = [];
  let fence = null, buf = [], diagCount = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!fence) {
      const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (m) {
        const ch = m[1][0], len = m[1].length, info = m[2] || '';
        if (ch !== '`' || !info.includes('`')) {
          const lang = (info.trim().split(/\s+/)[0] || '').toLowerCase();
          fence = { ch, len, lang, openLine: line };
          buf = [];
          continue;
        }
      }
      out.push(line);
    } else {
      const closeRe = new RegExp(`^ {0,3}${fence.ch}{${fence.len},}[ \\t]*$`);
      if (closeRe.test(line)) {
        const src = buf.join('\n');
        if (fence.lang === 'mermaid' || fence.lang === 'widget') {
          diagCount++;
          const rep = onBlock({ index: diagCount, kind: fence.lang, src, openLine: fence.openLine, closeLine: line });
          if (rep !== null && rep !== undefined) out.push(rep);
        } else {
          out.push(fence.openLine, ...buf, line);
        }
        fence = null;
        buf = [];
      } else {
        buf.push(line);
      }
    }
  }
  if (fence) {
    const src = buf.join('\n');
    if (fence.lang === 'mermaid' || fence.lang === 'widget') {
      diagCount++;
      const rep = onBlock({ index: diagCount, kind: fence.lang, src, openLine: fence.openLine, closeLine: '' });
      if (rep !== null && rep !== undefined) out.push(rep);
    } else {
      out.push(fence.openLine, ...buf);
    }
  }
  return out.join('\n');
}

export function listMessageDiagrams(md, opts = {}) {
  const list = [];
  scanDiagramBlocks(md, (b) => {
    const item = { index: b.index, kind: b.kind, hint: b.kind === 'widget' ? widgetHint(b.src) : '' };
    if (opts && opts.withSrc) item.src = b.src;
    list.push(item);
    return null;
  });
  return list;
}

export function formatBranchMessage(md, link, opts = {}) {
  const maxChars = Math.max(1000, Number(opts.maxChars || 12000));
  const charOffset = Math.max(0, Number(opts.charOffset || 0) | 0);
  const formatted = scanDiagramBlocks(md, ({ index, kind, src }) => {
    const dLink = `${link}/d/${index}`;
    if (kind === 'widget') {
      const hint = widgetHint(src);
      return `[Interactive diagram ${index} — cite as ${dLink}${hint ? ` (${hint})` : ''}]`;
    }
    const body = src.length > 500 ? src.slice(0, 500) + '\n…' : src;
    return `[Mermaid diagram ${index} — cite as ${dLink}]\n\`\`\`mermaid\n${body}\n\`\`\``;
  });
  if (charOffset > 0 && charOffset >= formatted.length) {
    return `[end of message; total length is ${formatted.length} chars]`;
  }
  const slice = formatted.slice(charOffset, charOffset + maxChars);
  const rem = formatted.length - (charOffset + slice.length);
  if (rem > 0) {
    const nextOffset = charOffset + slice.length;
    const more = opts.thread
      ? `; call read_branch({thread: ${JSON.stringify(opts.thread)}, from: ${opts.msgIndex | 0}, limit: 1, charOffset: ${nextOffset}}) to continue`
      : '';
    return `${slice}\n[… truncated: ${rem} chars remaining${more}]`;
  }
  return slice;
}

function mapChildText(raw, rawMap, childText) {
  const rLines = raw.split('\n');
  const cLines = childText.split('\n');
  const rStarts = [];
  let off = 0;
  for (const l of rLines) { rStarts.push(off); off += l.length + 1; }
  const out = [];
  let ri = 0;
  for (let ci = 0; ci < cLines.length; ci++) {
    const cl = cLines[ci];
    let col = -1;
    while (ri < rLines.length) {
      const rl = rLines[ri];
      if (rl.endsWith(cl)) { col = rl.length - cl.length; break; }
      const tr = rl.replace(/[ \t]+$/, '');
      if (tr.endsWith(cl)) { col = tr.length - cl.length; break; }
      ri++;
    }
    if (ri >= rLines.length || col < 0) return null;
    const base = rStarts[ri] + col;
    for (let k = 0; k < cl.length; k++) out.push(rawMap ? rawMap[base + k] : base + k);
    if (ci < cLines.length - 1) {
      const nlPos = rStarts[ri] + rLines[ri].length;
      out.push(rawMap ? rawMap[nlPos] : nlPos);
    }
    ri++;
  }
  return out;
}

// Toggle the 0-based targetIdx-th GFM task-list checkbox in Markdown source (`- [ ]` <-> `- [x]`),
// skipping fenced/indented code blocks and preserving all surrounding text, line endings, and anchors.
export function toggleMarkdownCheckbox(md, targetIdx, checked, lexer) {
  if (typeof md !== 'string' || !Number.isInteger(targetIdx) || targetIdx < 0) return md;
  const lex = lexer || (typeof globalThis.marked !== 'undefined' && typeof globalThis.marked.lexer === 'function'
    ? (s) => globalThis.marked.lexer(s)
    : null);
  if (!lex) return md;
  const norm = md.replace(/\r\n/g, '\n');
  let normMap = null;
  if (norm.length !== md.length) {
    normMap = [];
    for (let i = 0; i < md.length; i++) {
      if (md[i] === '\r' && md[i + 1] === '\n') continue;
      normMap.push(i);
    }
  }
  let seen = 0;
  let found = -1;
  const at = (map, i) => (map ? map[i] : i);
  const subMap = (map, start, len) => (map ? map.slice(start, start + len) : Array.from({ length: len }, (_, k) => start + k));
  function walk(tokens, src, map) {
    let cur = 0;
    for (const tok of tokens || []) {
      if (found >= 0) return;
      const raw = tok.raw || '';
      const start = raw ? src.indexOf(raw, cur) : cur;
      if (start < 0) continue;
      cur = start + raw.length;
      if (tok.type === 'list') {
        walk(tok.items, raw, subMap(map, start, raw.length));
      } else if (tok.type === 'list_item') {
        if (tok.task) {
          if (seen === targetIdx) {
            const m = raw.match(/^([ \t]*(?:[-+*]|\d+[.)])[ \t]+\[)([ xX])(\])/);
            if (m) found = at(map, start + m[1].length);
            return;
          }
          seen++;
        }
        if (tok.tokens && tok.tokens.length && typeof tok.text === 'string') {
          const cm = mapChildText(raw, subMap(map, start, raw.length), tok.text);
          if (cm) walk(tok.tokens, tok.text, cm);
        }
      } else if (tok.type === 'blockquote' && tok.tokens && tok.tokens.length && typeof tok.text === 'string') {
        const cm = mapChildText(raw, subMap(map, start, raw.length), tok.text);
        if (cm) walk(tok.tokens, tok.text, cm);
      }
    }
  }
  walk(lex(norm), norm, normMap);
  if (found < 0 || !/[ xX]/.test(md[found])) return md;
  const ch = checked ? 'x' : ' ';
  return md.slice(0, found) + ch + md.slice(found + 1);
}
