// Cross-conversation and same-conversation @ references: pending composer chips, floating @ picker,
// zero-network metadata search + debounced FTS/MiniSearch lookup, and send-time snapshot hydration.
import { esc, trunc, plain, extractConvMarks, extractMarkdownSection } from './text.js';
import { state, app, io, paneEls, $, ic } from './state.js';

export const POP_REF_TID = '__pop__';
export const pendingRefs = new Map();
const pendingRefKey = (tid, cid = state.conv && state.conv.id) => (cid && tid ? cid + '\0' + tid : null);
const refDedupKey = (r) => [r.cid || '', r.kind || '', r.tid || '', r.mid || '', r.sec ?? '', r.dmid || '', r.p || '', r.wiki || ''].join('|');

export function refIconName(kind) {
  if (kind === 'mark') return 'mark';
  if (kind === 'branch') return 'branch';
  if (kind === 'doc') return 'doc';
  if (kind === 'wiki') return 'wiki';
  return 'chat';
}

export function getPendingRefs(tid, cid) {
  const k = pendingRefKey(tid, cid);
  return (k && pendingRefs.get(k)) || [];
}

export function addPendingRef(tid, ref) {
  const cid = state.conv && state.conv.id;
  if (!cid || !tid || !ref || !ref.cid) return false;
  const k = pendingRefKey(tid, cid);
  const list = pendingRefs.get(k) || [];
  const dk = refDedupKey(ref);
  if (list.some((x) => refDedupKey(x) === dk)) return false;
  if (list.length >= 8) { app.toast('Up to 8 references per message.'); return false; }
  list.push({ ...ref });
  pendingRefs.set(k, list);
  renderPendingRefs(tid);
  return true;
}

export function removePendingRef(tid, idx, cid) {
  const k = pendingRefKey(tid, cid || (state.conv && state.conv.id));
  const list = (k && pendingRefs.get(k)) || [];
  if (idx < 0 || idx >= list.length) return;
  list.splice(idx, 1);
  if (k && !list.length) pendingRefs.delete(k);
  if (!cid || (state.conv && state.conv.id === cid)) renderPendingRefs(tid);
}

export function takePendingRefs(tid, cid) {
  const k = pendingRefKey(tid, cid);
  const list = (k && pendingRefs.get(k)) || [];
  if (k) pendingRefs.delete(k);
  if (!cid || (state.conv && state.conv.id === cid)) renderPendingRefs(tid);
  return list;
}

export function renderPendingRefs(tid) {
  const cid = (state.conv && state.conv.id) || '';
  const list = getPendingRefs(tid, cid);
  const hosts = [];
  if (tid === POP_REF_TID) {
    const pop = $('#pop');
    if (pop && pop.querySelector('.prow')) hosts.push([pop, pop.querySelector('.prow')]);
  } else {
    const pe = paneEls.get(tid);
    if (pe && pe.querySelector('.composer')) {
      const comp = pe.querySelector('.composer');
      hosts.push([comp, comp.querySelector(':scope > .cimgs') || comp.querySelector('.cbox')]);
    }
    const ck = document.querySelector(`#cv .cnode[data-ctid="${CSS.escape(tid)}"] .cask`);
    if (ck) hosts.push([ck.parentElement, ck.parentElement.querySelector(':scope > .cimgs') || ck]);
  }
  for (const [host, before] of hosts) {
    let st = host.querySelector(':scope > .crefs');
    if (!list.length) { if (st) st.remove(); continue; }
    if (!st) { st = document.createElement('div'); st.className = 'crefs'; host.insertBefore(st, before); }
    st.innerHTML = list.map((r, i) =>
      `<span class="cref">`
      + `<button type="button" class="cref-go" data-peekref="${i}" data-rtid="${esc(tid)}" data-rcid="${esc(cid)}" title="${esc((r.sub ? `${r.title} · ${r.sub}` : r.title) + ' · Click to preview beside')}">`
      + `<span class="cref-ico">${ic(refIconName(r.kind))}</span>`
      + `<span class="cref-t">${esc(trunc(r.title || 'Untitled', 44))}</span>`
      + (r.sub ? `<span class="cref-s">${esc(trunc(r.sub, 30))}</span>` : '')
      + `</button>`
      + `<button type="button" class="crefx" data-unref="${i}" data-rtid="${esc(tid)}" data-rcid="${esc(cid)}" title="Remove reference">${ic('x')}</button>`
      + `</span>`
    ).join('');
  }
  if (tid === POP_REF_TID) {
    const pop = $('#pop');
    if (pop && pop.classList.contains('show')) {
      const r = pop.getBoundingClientRect();
      if (r.bottom > innerHeight - 8) pop.style.top = Math.max(8, innerHeight - 8 - r.height) + 'px';
    }
  } else {
    app.updateComposer(tid);
  }
}

/* ---------- Send-time snapshot hydration ---------- */
const MARK_SNAP_MAX = 2400;
const BRANCH_SNAP_MAX = 3500;
const CONV_SNAP_MAX = 2600;

function formatMsgBlock(m) {
  const role = m.role === 'user' ? 'User' : m.role === 'note' ? 'Takeaway' : 'Assistant';
  return `${role}:\n${String(m.content || '').trim()}`;
}

async function buildRefSnap(r) {
  const cid = r.cid;
  if (!cid) return r.q ? String(r.q) : '';
  if ((r.kind === 'mark' || r.kind === 'doc') && r.p > 0) {
    try {
      const res = await app.getIndexedDocPages(cid, r.p, r.p);
      const pg = res && res.pages && String(res.pages[r.p] || '').trim();
      if (pg) return `[Document p. ${r.p}]\n${trunc(pg, MARK_SNAP_MAX)}`;
    } catch (_) {}
    return r.q ? `[Document p. ${r.p}]\n${trunc(r.q, MARK_SNAP_MAX)}` : `[Document p. ${r.p}; use read_source with from=${r.p} to read it.]`;
  }
  const isSame = !!(state.conv && state.conv.id === cid);
  let target = isSame ? state.conv : null;
  if (!target) {
    try { target = await io.store.get(cid); } catch (_) {}
  }
  if (!target || target.trashed) {
    return r.q ? trunc(r.q, MARK_SNAP_MAX) : '(Could not load excerpt; use read_source if available.)';
  }
  if (r.kind === 'mark' && r.mid && target.msgs && target.msgs[r.mid]) {
    const m = target.msgs[r.mid];
    if (Number.isInteger(r.sec)) {
      const sec = extractMarkdownSection(m.content || '', r.sec);
      const body = (sec && sec.text) ? sec.text : (m.content || '');
      return trunc(body.trim(), MARK_SNAP_MAX);
    }
    const parts = [formatMsgBlock(m)];
    const ord = (target.order && target.order[m.thread]) || [];
    const idx = ord.indexOf(m.id);
    if (m.role === 'user' && idx >= 0 && ord[idx + 1]) {
      const reply = target.msgs[ord[idx + 1]];
      if (reply && reply.role === 'assistant' && !reply.pending && reply.content) parts.push(formatMsgBlock(reply));
    }
    return trunc(parts.join('\n\n'), MARK_SNAP_MAX);
  }
  if (r.kind === 'wiki' && target.wiki && target.wiki.pages) {
    const pages = target.wiki.pages;
    const order = Array.isArray(target.wiki.order) && target.wiki.order.length ? target.wiki.order.filter((id) => pages[id]) : Object.keys(pages);
    if (r.wiki && pages[r.wiki]) {
      return trunc(String(pages[r.wiki].content || '').trim(), BRANCH_SNAP_MAX);
    }
    if (order.length) {
      const toc = order.slice(0, 15).map((id) => `- ${id}: “${(pages[id] && pages[id].title) || id}”`).join('\n');
      return `Wiki pages (${order.length}):\n${toc}`;
    }
  }
  if ((r.kind === 'branch' || (r.kind === 'mark' && r.tid)) && r.tid && target.threads && target.threads[r.tid]) {
    const tObj = target.threads[r.tid];
    const ids = (target.order && target.order[r.tid]) || [];
    const msgs = ids.map((id) => target.msgs && target.msgs[id]).filter((m) => m && !m.pending && m.content);
    const anc = tObj.anchorText ? `[Branched from: “${trunc(tObj.anchorText, 240)}”]\n\n` : '';
    const blocks = msgs.map(formatMsgBlock);
    const full = anc + blocks.join('\n\n');
    if (full.length <= BRANCH_SNAP_MAX) return full || '(No messages in this branch yet.)';
    const head = blocks.slice(0, 2).join('\n\n');
    const tail = blocks.length > 2 ? blocks.slice(-1)[0] : '';
    const omitted = Math.max(0, blocks.length - (tail ? 3 : 2));
    const joined = anc + trunc(head, 2000) + (tail ? `\n\n(… ${omitted} earlier/middle message${omitted === 1 ? '' : 's'} omitted; use read_source with source="${cid}" and thread="${r.tid}" to read the full branch.)\n\n` + trunc(tail, 1200) : '');
    return trunc(joined, BRANCH_SNAP_MAX);
  }
  // Whole conversation / document overview
  const lines = [];
  if (target.doc) {
    const pageCount = target.doc.pages || (isSame && state.docState && state.docState.loaded ? state.docState.pages.length : 0);
    lines.push(`Document: “${target.doc.name || target.title || 'Document'}”${pageCount ? ` (${pageCount} pages)` : ''}.`);
    try {
      const res = await app.getIndexedDocPages(cid, 1, 1);
      const p1 = res && res.pages && String(res.pages[1] || '').trim();
      if (p1) lines.push(`[p. 1 excerpt]\n${trunc(p1, isSame ? 1200 : 900)}`);
    } catch (_) {}
    if (isSame && r.kind === 'doc') return lines.join('\n\n');
  }
  const branches = Object.values(target.threads || {}).filter((t) => t && t.parent && !t.hidden && !t.alt);
  if (branches.length) {
    lines.push(`Branches (${branches.length}):\n` + branches.slice(0, 15).map((t) => `- ${t.id}: “${t.title || 'Untitled'}”`).join('\n') + (branches.length > 15 ? `\n- … (+${branches.length - 15} more)` : ''));
  }
  const wPages = (target.wiki && target.wiki.pages && typeof target.wiki.pages === 'object') ? target.wiki.pages : null;
  if (wPages && Object.keys(wPages).length) {
    const ord = Array.isArray(target.wiki.order) && target.wiki.order.length ? target.wiki.order.filter((id) => wPages[id]) : Object.keys(wPages);
    lines.push(`Wiki pages (${ord.length}):\n` + ord.slice(0, 10).map((id) => `- ${id}: “${(wPages[id] && wPages[id].title) || id}”`).join('\n'));
  }
  const mainIds = (target.order && target.order.main) || [];
  const mainMsgs = mainIds.map((id) => target.msgs && target.msgs[id]).filter((m) => m && !m.pending && m.content);
  if (mainMsgs.length) {
    const mainTxt = mainMsgs.map(formatMsgBlock).join('\n\n');
    if (mainTxt.length <= CONV_SNAP_MAX && !target.doc && branches.length <= 2) {
      lines.push('Main thread:\n' + mainTxt);
    } else {
      lines.push(`Main thread (${mainMsgs.length} messages). Latest exchange:\n` + trunc(mainMsgs.slice(-2).map(formatMsgBlock).join('\n\n'), 1000));
    }
  }
  if (isSame && r.kind === 'conv') {
    lines.push(`(This refers to the whole current conversation “${target.title || 'This conversation'}”. Use list_sources, search_sources, or read_source with source="${cid}" to inspect any branch or Wiki page, and cite passages inline with #ref=c/${encodeURIComponent(cid)}/t/<tid>/m/<mid>?q=exact+verbatim+quote.)`);
  }
  return lines.join('\n\n') || '(Empty conversation)';
}

export async function hydrateRefs(rawRefs) {
  const out = [];
  for (const r of rawRefs || []) {
    if (!r || !r.cid) continue;
    const snap = await buildRefSnap(r);
    const clean = {
      cid: r.cid,
      kind: r.kind || 'conv',
      title: String(r.title || 'Untitled').slice(0, 140),
    };
    if (r.sub) clean.sub = String(r.sub).slice(0, 140);
    if (r.tid) clean.tid = r.tid;
    if (r.mid) clean.mid = r.mid;
    if (Number.isInteger(r.sec)) clean.sec = r.sec;
    if (r.p > 0) clean.p = r.p;
    if (r.dmid) clean.dmid = r.dmid;
    if (r.wiki) clean.wiki = r.wiki;
    if (r.q) clean.q = String(r.q).slice(0, 140);
    if (snap) clean.snap = snap;
    out.push(clean);
  }
  return out;
}

/* ---------- Floating @ Picker ---------- */
const RP = {
  el: null,
  open: false,
  mode: 'at',        // 'at' (typed in textarea) | 'btn' (opened via @ button)
  tid: null,
  ta: null,
  anchor: null,
  atStart: -1,
  atEnd: -1,
  query: '',
  items: [],
  remoteItems: [],
  sel: 0,
  timer: 0,
  seq: 0,
  prevKey: '',
  prevSeq: 0,
  prevCache: new Map(),
  dismissed: null,   // { ta, atStart }
};

function composerInfo(el) {
  if (!el || !el.closest) return null;
  if (el.id === 'popIn' || el.closest('#pop')) return { tid: POP_REF_TID, ta: $('#popIn'), canvas: false, pop: true };
  const pane = el.closest('.pane[data-tid]');
  if (pane) return { tid: pane.dataset.tid, ta: pane.querySelector('.composer textarea'), canvas: false };
  const card = el.closest('.cnode[data-ctid]');
  if (card) return { tid: card.dataset.ctid, ta: card.querySelector('.cask textarea'), canvas: true };
  return null;
}

function detectAtTrigger(ta) {
  if (!ta || ta.selectionStart !== ta.selectionEnd) return null;
  const pos = ta.selectionStart;
  const v = ta.value || '';
  const lineStart = v.lastIndexOf('\n', pos - 1) + 1;
  const before = v.slice(lineStart, pos);
  // Find the last '@' on the current line preceded by start-of-line, whitespace, '(' or '['
  let at = -1;
  for (let i = before.length - 1; i >= 0; i--) {
    if (before[i] === '@') {
      if (i === 0 || /[\s([\u201c"']/.test(before[i - 1])) { at = lineStart + i; break; }
      return null;
    }
  }
  if (at < 0) return null;
  const query = v.slice(at + 1, pos);
  if (query.length > 60) return null;
  if (RP.dismissed && RP.dismissed.ta === ta && RP.dismissed.atStart === at) return null;
  return { atStart: at, atEnd: pos, query };
}

function scoreMatch(item, words) {
  if (!words.length) return 1;
  const t = String(item.title || '').toLowerCase();
  const s = String(item.sub || '').toLowerCase();
  const extra = String(item.searchBlob || '').toLowerCase();
  const hay = `${t} ${s} ${extra}`;
  for (const w of words) if (!hay.includes(w)) return 0;
  let sc = 1;
  if (t.startsWith(words[0])) sc += 4;
  else if (t.includes(words.join(' '))) sc += 3;
  else if (words.every((w) => t.includes(w))) sc += 2;
  return sc;
}

function buildLocalCandidates(query) {
  const cur = state.conv && !state.conv.trashed ? state.conv : null;
  const curId = cur && cur.id;
  const active = (state.convList || []).filter((c) => c && !c.trashed && c.id !== curId);
  const words = String(query || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  const here = [], marked = [], pinned = [], recent = [];
  const seen = new Set();
  const pushTo = (arr, item) => {
    const dk = refDedupKey(item);
    if (seen.has(dk)) return;
    const sc = scoreMatch(item, words);
    if (!sc) return;
    seen.add(dk);
    arr.push({ ...item, _sc: sc });
  };

  // Items inside the current conversation: all branches (whole conversation), document, marks, other branches, and Wiki pages
  if (cur) {
    const curTitle = cur.title || 'This conversation';
    const otherThreads = Object.values(cur.threads || {}).filter((t) => t && !t.hidden && !t.alt && t.id !== RP.tid);
    if (otherThreads.length) {
      pushTo(here, {
        cid: cur.id, kind: 'conv',
        title: 'All branches',
        sub: `${curTitle} · ${otherThreads.length + 1} threads`,
        updated: (cur.updated || 0) + 950,
        searchBlob: [curTitle, 'this conversation', 'all branches', 'whole conversation', 'other branches'].filter(Boolean).join(' '),
        _badge: 'Conversation', _prio: 5, _same: true,
      });
    }
    if (cur.doc) {
      const docName = cur.doc.name || curTitle || 'Document';
      const nPages = cur.doc.pages || (state.docState && state.docState.loaded ? state.docState.pages.length : 0);
      pushTo(here, {
        cid: cur.id, kind: 'doc', title: docName,
        sub: 'This document' + (nPages ? ` · ${nPages} pages` : ''),
        updated: (cur.updated || 0) + 1000,
        searchBlob: [curTitle, docName, 'document', 'doc', 'pdf'].filter(Boolean).join(' '),
        _badge: 'Document', _prio: 5, _same: true,
      });
    }
    const curMarks = extractConvMarks(cur);
    for (const mk of curMarks) {
      if (!mk) continue;
      if (mk.kind === 'doc') {
        pushTo(here, {
          cid: cur.id, kind: 'mark', dmid: mk.dmid, p: mk.p || 0,
          title: mk.label || (mk.p ? `Page ${mk.p}` : 'Document mark'),
          sub: 'This document', q: mk.label || '',
          updated: mk.ts || cur.updated || 0,
          searchBlob: [curTitle, cur.doc && cur.doc.name, 'document', 'mark'].filter(Boolean).join(' '),
          _badge: mk.p ? `p. ${mk.p}` : 'Doc mark', _prio: 4, _same: true,
        });
      } else if ((mk.kind === 'q' || mk.kind === 'sec') && mk.mid) {
        pushTo(here, {
          cid: cur.id, kind: 'mark', tid: mk.tid || 'main', mid: mk.mid,
          ...(Number.isInteger(mk.sec) ? { sec: mk.sec } : {}),
          title: mk.label || 'Saved mark', sub: 'This conversation', q: mk.label || '',
          updated: mk.ts || cur.updated || 0,
          searchBlob: [curTitle, 'mark'].filter(Boolean).join(' '),
          _badge: mk.kind === 'sec' ? 'Section' : 'Question', _prio: 3, _same: true,
        });
      }
    }
    if (RP.tid !== 'main' && cur.order && Array.isArray(cur.order.main) && cur.order.main.length) {
      pushTo(here, {
        cid: cur.id, kind: 'branch', tid: 'main',
        title: 'Main thread', sub: curTitle,
        updated: cur.updated || 0,
        searchBlob: [curTitle, 'main', 'thread'].filter(Boolean).join(' '),
        _badge: 'Main', _prio: 3, _same: true,
      });
    }
    for (const t of Object.values(cur.threads || {})) {
      if (!t || !t.parent || t.hidden || t.alt || t.id === RP.tid) continue;
      pushTo(here, {
        cid: cur.id, kind: 'branch', tid: t.id,
        title: t.title || 'Untitled branch', sub: 'This conversation',
        updated: t.created || cur.updated || 0,
        searchBlob: [curTitle, t.anchorText || '', 'branch'].filter(Boolean).join(' '),
        _badge: t.pinned ? 'Pinned' : t.marked ? 'Marked' : 'Branch',
        _prio: t.pinned ? 4 : t.marked ? 3 : 2, _same: true,
      });
    }
    const wPages = (cur.wiki && cur.wiki.pages && typeof cur.wiki.pages === 'object') ? cur.wiki.pages : null;
    if (wPages) {
      const ord = Array.isArray(cur.wiki.order) && cur.wiki.order.length ? cur.wiki.order.filter((id) => wPages[id]) : Object.keys(wPages);
      for (const slug of ord) {
        const pg = wPages[slug];
        if (!pg) continue;
        pushTo(here, {
          cid: cur.id, kind: 'wiki', wiki: slug,
          title: pg.title || slug, sub: 'This Wiki',
          updated: cur.updated || 0,
          searchBlob: [curTitle, slug, 'wiki'].filter(Boolean).join(' '),
          _badge: 'Wiki', _prio: 2, _same: true,
        });
      }
    }
  }

  for (const c of active) {
    const cTitle = c.title || 'Untitled';
    const docName = c.docName || (c.doc && c.doc.name) || '';
    const baseBlob = [docName, c.folder, c.snippet].filter(Boolean).join(' ');
    const cKind = c.wikiPages > 0 ? 'wiki' : c.doc ? 'doc' : 'conv';
    const cItem = { cid: c.id, kind: cKind, title: cTitle, sub: c.folder || docName, updated: c.updated || 0, searchBlob: baseBlob };
    if (c.marked) pushTo(marked, cItem);
    // Saved marks inside the conversation
    for (const mk of (Array.isArray(c.marks) ? c.marks : [])) {
      if (!mk) continue;
      if (mk.kind === 'branch' && mk.tid) {
        pushTo(marked, { cid: c.id, kind: 'branch', tid: mk.tid, title: mk.label || 'Marked branch', sub: cTitle, updated: mk.ts || c.updated || 0, searchBlob: baseBlob, _badge: 'Marked' });
      } else if (mk.kind === 'doc') {
        pushTo(marked, { cid: c.id, kind: 'mark', dmid: mk.dmid, p: mk.p || 0, title: mk.label || (mk.p ? `Page ${mk.p}` : 'Document mark'), sub: cTitle, q: mk.label || '', updated: mk.ts || c.updated || 0, searchBlob: baseBlob, _badge: mk.p ? `p. ${mk.p}` : 'Doc mark' });
      } else if ((mk.kind === 'q' || mk.kind === 'sec') && mk.mid) {
        pushTo(marked, { cid: c.id, kind: 'mark', tid: mk.tid || 'main', mid: mk.mid, ...(Number.isInteger(mk.sec) ? { sec: mk.sec } : {}), title: mk.label || 'Saved mark', sub: cTitle, q: mk.label || '', updated: mk.ts || c.updated || 0, searchBlob: baseBlob, _badge: mk.kind === 'sec' ? 'Section' : 'Question' });
      }
    }
    if (c.pinned) pushTo(pinned, cItem);
    // Pinned branches
    for (const p of (Array.isArray(c.pins) ? c.pins : [])) {
      if (!p || !p.tid) continue;
      pushTo(pinned, { cid: c.id, kind: 'branch', tid: p.tid, title: p.title || 'Pinned branch', sub: cTitle, updated: c.updated || 0, searchBlob: baseBlob, _badge: 'Pinned' });
    }
    pushTo(recent, cItem);
  }

  const byScore = (a, b) => (b._sc - a._sc) || ((b.updated || 0) - (a.updated || 0));
  const byHere = (a, b) => (words.length ? (b._sc - a._sc) : 0) || ((b._prio || 0) - (a._prio || 0)) || ((b.updated || 0) - (a.updated || 0));
  here.sort(byHere);
  marked.sort(byScore);
  pinned.sort(byScore);
  recent.sort(byScore);

  const out = [];
  const cap = words.length ? 8 : 5;
  for (const x of here.slice(0, words.length ? 8 : 6)) out.push({ ...x, _grp: 'In this conversation' });
  for (const x of marked.slice(0, cap)) out.push({ ...x, _grp: 'Marked' });
  for (const x of pinned.slice(0, cap)) out.push({ ...x, _grp: 'Pinned' });
  for (const x of recent.slice(0, words.length ? 10 : 8)) out.push({ ...x, _grp: 'Recent' });
  return out;
}

function ensurePop() {
  if (RP.el) return RP.el;
  const el = document.createElement('div');
  el.id = 'refPop';
  el.className = 'refpop';
  el.setAttribute('role', 'listbox');
  el.setAttribute('aria-label', 'Reference another conversation, branch, or mark');
  el.innerHTML = `<div class="refp-head"><input type="search" class="refp-in" placeholder="Filter conversations, branches, marks…" autocomplete="off" spellcheck="false"><span class="refp-hint">Reference a mark, branch, or conversation</span></div><div class="refp-list"></div><div class="refp-prev" hidden></div><div class="refp-foot">↑↓ navigate · Enter insert · Esc close</div>`;
  document.body.appendChild(el);
  const inp = el.querySelector('.refp-in');
  inp.addEventListener('input', () => {
    if (!RP.open || RP.mode !== 'btn') return;
    RP.query = inp.value;
    RP.sel = 0;
    refreshRefPop();
  });
  el.addEventListener('mousedown', (e) => {
    const eye = e.target.closest('[data-rprev]');
    if (eye) {
      e.preventDefault();
      e.stopPropagation();
      const idx = +eye.dataset.rprev;
      const items = allItems();
      if (idx >= 0 && idx < items.length) toggleRefPreview(items[idx], idx);
      return;
    }
    const act = e.target.closest('[data-rpact]');
    if (act) {
      e.preventDefault();
      e.stopPropagation();
      const items = allItems();
      const cur = items.find((x) => refDedupKey(x) === RP.prevKey);
      if (act.dataset.rpact === 'attach' && cur) pickRefItem(cur);
      else if (act.dataset.rpact === 'peek' && cur) {
        const picked = cur;
        const ref = { cid: picked.cid, kind: picked.kind || '', p: picked.p || 0, wiki: picked.wiki || '', tid: picked.tid || '', mid: picked.mid || '', q: picked.q || '' };
        app.peekFolderRef(ref, RP.anchor || RP.ta, {
          onAttach: () => {
            app.closeSide();
            pickRefItem(picked);
          },
        });
        requestAnimationFrame(() => { if (RP.open) positionPop(); });
      } else if (act.dataset.rpact === 'close') {
        clearRefPreview();
      }
      return;
    }
    const pick = e.target.closest('[data-ri]');
    if (pick) {
      e.preventDefault();
      const idx = +pick.dataset.ri;
      if (idx >= 0 && idx < allItems().length) pickRefItem(allItems()[idx]);
    }
  });
  RP.el = el;
  return el;
}

function clearRefPreview() {
  RP.prevKey = '';
  RP.prevSeq++;
  if (!RP.el) return;
  const pv = RP.el.querySelector('.refp-prev');
  if (pv) { pv.hidden = true; pv.innerHTML = ''; }
  RP.el.querySelectorAll('.refp-eye.on').forEach((b) => b.classList.remove('on'));
  positionPop();
}

async function toggleRefPreview(item, idx) {
  const el = ensurePop();
  const pv = el.querySelector('.refp-prev');
  const dk = refDedupKey(item);
  if (RP.prevKey === dk && !pv.hidden) { clearRefPreview(); return; }
  RP.sel = idx;
  RP.prevKey = dk;
  const seq = ++RP.prevSeq;
  drawRefList();
  const title = trunc(item.title || 'Untitled', 60);
  const sub = item.sub ? trunc(item.sub.split(' · ')[0], 48) : '';
  const renderBox = (bodyHtml) => {
    pv.hidden = false;
    pv.innerHTML = `<div class="refp-pvh"><span class="refp-pvt">${esc(title)}${sub ? ` <span class="refp-pvs">· ${esc(sub)}</span>` : ''}</span>`
      + `<button type="button" class="refp-pvb primary" data-rpact="attach" title="Attach this reference">Attach</button>`
      + `<button type="button" class="refp-pvb" data-rpact="peek" title="Open full read-only side peek">Full peek</button>`
      + `<button type="button" class="ib refp-pvx" data-rpact="close" title="Close preview">${ic('x')}</button></div>`
      + `<div class="refp-pvbod">${bodyHtml}</div>`;
    positionPop();
  };
  if (RP.prevCache.has(dk)) {
    renderBox(RP.prevCache.get(dk));
    return;
  }
  renderBox('<span class="refp-pvload">Loading preview…</span>');
  let txt = '';
  try { txt = await buildRefSnap(item); } catch (_) {}
  if (!RP.open || RP.prevSeq !== seq) return;
  const clean = plain(txt || '').trim();
  const bodyHtml = clean ? esc(trunc(clean, 700)) : '<span class="refp-pvload">No preview text available.</span>';
  RP.prevCache.set(dk, bodyHtml);
  renderBox(bodyHtml);
}

function allItems() {
  if (!RP.remoteItems.length) return RP.items;
  const seen = new Set(RP.items.map(refDedupKey));
  const extra = RP.remoteItems.filter((x) => !seen.has(refDedupKey(x)));
  return [...RP.items, ...extra];
}

function positionPop() {
  const el = RP.el, anchor = RP.anchor || RP.ta;
  if (!el || !anchor || !anchor.isConnected) return;
  const r = anchor.getBoundingClientRect();
  const w = Math.min(410, Math.max(290, Math.min(r.width, innerWidth - 16)));
  el.style.width = w + 'px';
  const maxH = Math.min(460, innerHeight - 24);
  el.style.maxHeight = maxH + 'px';
  const h = Math.min(maxH, el.offsetHeight || 260);
  const left = Math.max(8, Math.min(innerWidth - w - 8, r.left));
  const above = r.top - h - 8;
  const top = above >= 8 ? above : Math.min(innerHeight - h - 8, r.bottom + 6);
  el.style.left = left + 'px';
  el.style.top = Math.max(8, top) + 'px';
}

function drawRefList() {
  const el = ensurePop();
  const listEl = el.querySelector('.refp-list');
  const items = allItems();
  if (RP.sel >= items.length) RP.sel = Math.max(0, items.length - 1);
  if (!items.length) {
    listEl.innerHTML = `<div class="refp-empty">${RP.query.trim() ? 'No matching conversations, branches, or marks.' : 'No other conversations yet.'}</div>`;
    positionPop();
    return;
  }
  let html = '', lastGrp = '';
  items.forEach((it, i) => {
    if (it._grp && it._grp !== lastGrp) {
      lastGrp = it._grp;
      html += `<div class="refp-grp">${esc(lastGrp)}</div>`;
    }
    const pvOn = RP.prevKey && RP.prevKey === refDedupKey(it);
    html += `<div class="refp-row${i === RP.sel ? ' on' : ''}" role="option" aria-selected="${i === RP.sel}">`
      + `<button type="button" class="refp-pick" data-ri="${i}">`
      + `<span class="refp-ico">${ic(refIconName(it.kind))}</span>`
      + `<span class="refp-body"><span class="refp-t">${esc(trunc(it.title || 'Untitled', 60))}</span>`
      + (it.sub ? `<span class="refp-s">${esc(trunc(it.sub, 52))}</span>` : '')
      + `</span>`
      + (it._badge ? `<span class="refp-tag">${esc(it._badge)}</span>` : '')
      + `</button>`
      + `<button type="button" class="ib refp-eye${pvOn ? ' on' : ''}" data-rprev="${i}" aria-pressed="${pvOn}" title="Preview what this refers to">${ic('eye')}</button>`
      + `</div>`;
  });
  listEl.innerHTML = html;
  const selEl = listEl.querySelector('.refp-row.on');
  if (selEl) selEl.scrollIntoView({ block: 'nearest' });
  positionPop();
}

function refreshRefPop() {
  RP.items = buildLocalCandidates(RP.query);
  RP.remoteItems = [];
  drawRefList();
  clearTimeout(RP.timer);
  const q = String(RP.query || '').trim();
  if (q.length < 2 || !app.searchAllForRefs) return;
  const seq = ++RP.seq;
  RP.timer = setTimeout(async () => {
    try {
      const hits = await app.searchAllForRefs(q, null, { limit: 12 });
      if (!RP.open || RP.seq !== seq) return;
      const cur = state.conv && !state.conv.trashed ? state.conv : null;
      const curId = cur && cur.id;
      const byId = new Map((state.convList || []).map((c) => [c.id, c]));
      const out = [];
      for (const h of hits || []) {
        const isSame = !!(curId && h.cid === curId);
        const meta = isSame ? cur : byId.get(h.cid);
        if (!meta || meta.trashed) continue;
        if (isSame && h.k !== 'd' && h.tid === RP.tid) continue;
        const cTitle = meta.title || 'Untitled';
        const snip = trunc(String(h.x || '').replace(/\s+/g, ' ').trim(), 48);
        if (h.k === 'd' && h.p) {
          const docLabel = (isSame && cur.doc && cur.doc.name) || meta.docName || cTitle;
          out.push({ cid: h.cid, kind: 'doc', p: h.p, title: docLabel, sub: `${isSame ? 'This document · ' : ''}p. ${h.p} · ${snip}`, q: String(h.x || '').slice(0, 60), _grp: 'Matches in notes', _badge: `p. ${h.p}`, _same: isSame });
        } else if (h.tid && h.tid !== 'main') {
          const bTitle = h.bt || (isSame && cur.threads && cur.threads[h.tid] && cur.threads[h.tid].title) || 'Branch';
          out.push({ cid: h.cid, kind: 'branch', tid: h.tid, mid: h.mid || '', title: bTitle, sub: `${isSame ? 'This conversation' : cTitle} · ${trunc(snip, 40)}`, q: String(h.x || '').slice(0, 60), _grp: 'Matches in notes', _badge: 'Branch', _same: isSame });
        } else if (isSame) {
          out.push({ cid: h.cid, kind: 'branch', tid: 'main', mid: h.mid || '', title: 'Main thread', sub: `This conversation · ${trunc(snip, 40)}`, q: String(h.x || '').slice(0, 60), _grp: 'Matches in notes', _badge: 'Main', _same: true });
        } else {
          out.push({ cid: h.cid, kind: meta.doc ? 'doc' : 'conv', tid: h.tid || 'main', mid: h.mid || '', title: cTitle, sub: trunc(snip, 56), q: String(h.x || '').slice(0, 60), _grp: 'Matches in notes' });
        }
      }
      RP.remoteItems = out.slice(0, 6);
      drawRefList();
    } catch (_) {}
  }, 180);
}

function pickRefItem(item) {
  if (!item || !RP.tid) { closeRefPop(); return; }
  const tid = RP.tid, ta = RP.ta, mode = RP.mode, atStart = RP.atStart, atEnd = RP.atEnd;
  const clean = { cid: item.cid, kind: item.kind || 'conv', title: item.title || 'Untitled' };
  if (item.kind === 'doc' && item.p > 0) clean.sub = item._same ? `This document · p. ${item.p}` : `p. ${item.p}`;
  else if (item._same) clean.sub = item.sub ? item.sub.split(' · ')[0] : 'This conversation';
  else if (item.sub && item.kind !== 'conv' && item.kind !== 'doc' && item.kind !== 'wiki') clean.sub = item.sub.split(' · ')[0];
  if (item.tid) clean.tid = item.tid;
  if (item.mid) clean.mid = item.mid;
  if (Number.isInteger(item.sec)) clean.sec = item.sec;
  if (item.p > 0) clean.p = item.p;
  if (item.dmid) clean.dmid = item.dmid;
  if (item.wiki) clean.wiki = item.wiki;
  if (item.q) clean.q = item.q;
  addPendingRef(tid, clean);
  closeRefPop();
  if (ta && ta.isConnected) {
    if (mode === 'at' && atStart >= 0 && atEnd >= atStart) {
      const v = ta.value || '';
      const ins = `“${clean.title}” `;
      ta.value = v.slice(0, atStart) + ins + v.slice(atEnd);
      const caret = atStart + ins.length;
      ta.focus({ preventScroll: true });
      ta.setSelectionRange(caret, caret);
      if (tid === POP_REF_TID) {
        ta.style.height = 'auto';
        ta.style.height = Math.min(ta.scrollHeight + 2, 200) + 'px';
      } else {
        if (ta.closest('.cask')) app.autosizeCask(ta); else app.autosize(ta);
        app.setDraft(tid, ta.value, ta);
        app.updateComposer(tid);
      }
    } else {
      ta.focus({ preventScroll: true });
      if (tid !== POP_REF_TID) app.updateComposer(tid);
    }
  }
}

export function openRefPopFromButton(tid, btn, ta) {
  if (!tid || !state.conv) return;
  if (RP.open && RP.mode === 'btn' && RP.tid === tid) { closeRefPop(); return; }
  const el = ensurePop();
  RP.open = true;
  RP.mode = 'btn';
  RP.tid = tid;
  RP.ta = ta || null;
  RP.anchor = btn || ta;
  RP.atStart = -1;
  RP.atEnd = -1;
  RP.query = '';
  RP.sel = 0;
  RP.dismissed = null;
  el.classList.add('open', 'with-in');
  const inp = el.querySelector('.refp-in');
  inp.value = '';
  refreshRefPop();
  requestAnimationFrame(() => { positionPop(); inp.focus({ preventScroll: true }); });
}

function openRefPopAt(tid, ta, trigger) {
  const el = ensurePop();
  const changed = !RP.open || RP.mode !== 'at' || RP.tid !== tid || RP.ta !== ta || RP.query !== trigger.query;
  RP.open = true;
  RP.mode = 'at';
  RP.tid = tid;
  RP.ta = ta;
  RP.anchor = ta.closest('.cbox') || ta.closest('.cask') || ta.closest('.prow') || ta;
  RP.atStart = trigger.atStart;
  RP.atEnd = trigger.atEnd;
  RP.query = trigger.query;
  if (changed) RP.sel = 0;
  el.classList.add('open');
  el.classList.remove('with-in');
  if (changed) refreshRefPop();
  else positionPop();
}

export function refPopOpen() { return RP.open; }

export function closeRefPop({ dismiss = false } = {}) {
  if (!RP.open) return false;
  if (dismiss && RP.mode === 'at' && RP.ta && RP.atStart >= 0) {
    RP.dismissed = { ta: RP.ta, atStart: RP.atStart };
  }
  clearTimeout(RP.timer);
  RP.open = false;
  RP.seq++;
  RP.prevKey = '';
  RP.prevSeq++;
  RP.prevCache.clear();
  if (RP.el) {
    RP.el.classList.remove('open', 'with-in');
    const pv = RP.el.querySelector('.refp-prev');
    if (pv) { pv.hidden = true; pv.innerHTML = ''; }
  }
  return true;
}

export function initRefs() {
  const refTaSel = '.composer textarea, .cask textarea, #popIn';
  document.addEventListener('input', (e) => {
    const ta = e.target && e.target.matches && e.target.matches(refTaSel) ? e.target : null;
    if (!ta || !state.conv) return;
    const info = composerInfo(ta);
    if (!info) return;
    if (RP.dismissed && RP.dismissed.ta === ta) {
      const v = ta.value || '';
      if (ta.selectionStart <= RP.dismissed.atStart || v[RP.dismissed.atStart] !== '@') RP.dismissed = null;
    }
    const trig = detectAtTrigger(ta);
    if (trig) openRefPopAt(info.tid, ta, trig);
    else if (RP.open && RP.mode === 'at' && RP.ta === ta) closeRefPop();
  });

  document.addEventListener('click', (e) => {
    const pk = e.target.closest('[data-peekref]');
    if (pk) {
      e.preventDefault();
      e.stopPropagation();
      const list = getPendingRefs(pk.dataset.rtid, pk.dataset.rcid);
      const r = list[+pk.dataset.peekref];
      if (r && r.cid) app.peekFolderRef({ cid: r.cid, kind: r.kind || '', p: r.p || 0, wiki: r.wiki || '', tid: r.tid || '', mid: r.mid || '', q: r.q || '' }, pk);
      return;
    }
    const un = e.target.closest('[data-unref]');
    if (un) {
      e.preventDefault();
      e.stopPropagation();
      removePendingRef(un.dataset.rtid, +un.dataset.unref, un.dataset.rcid);
      return;
    }
    if (RP.open && e.target.closest && e.target.closest('.dg-side')) {
      requestAnimationFrame(() => { if (RP.open) positionPop(); });
      return;
    }
    if (RP.open && RP.el && !RP.el.contains(e.target) && !e.target.closest('.refb') && e.target !== RP.ta) {
      closeRefPop();
      return;
    }
    const ta = e.target && e.target.matches && e.target.matches(refTaSel) ? e.target : null;
    if (ta && RP.open && RP.mode === 'at' && RP.ta === ta) {
      const trig = detectAtTrigger(ta);
      if (trig) openRefPopAt(RP.tid, ta, trig);
      else closeRefPop();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (!RP.open) return;
    const items = allItems();
    if (e.key === 'ArrowDown') {
      e.preventDefault(); e.stopPropagation();
      if (items.length) { RP.sel = (RP.sel + 1) % items.length; drawRefList(); }
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault(); e.stopPropagation();
      if (items.length) { RP.sel = (RP.sel - 1 + items.length) % items.length; drawRefList(); }
      return;
    }
    if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
      if (items.length) {
        e.preventDefault(); e.stopPropagation();
        pickRefItem(items[RP.sel] || items[0]);
      } else if (e.key === 'Tab') {
        closeRefPop({ dismiss: true });
      }
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation();
      if (document.querySelector('.dg-side.dg-peek')) {
        app.closeSide();
        requestAnimationFrame(() => { if (RP.open) positionPop(); });
        return;
      }
      const ta = RP.ta;
      closeRefPop({ dismiss: true });
      if (ta && ta.isConnected) ta.focus({ preventScroll: true });
    }
  }, true);

  addEventListener('resize', () => { if (RP.open) positionPop(); });
}
