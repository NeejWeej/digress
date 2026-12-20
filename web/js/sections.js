// Reply section folding, sticky top bar, Outline popover, and responsive Left/Right side outline
// for long multi-heading assistant replies.
// Folding uses pure CSS classes (.sec-closed on headings, .sec-folded on hidden sibling blocks)
// with zero extra DOM text inside .body, so textWalker anchor offsets stay completely invariant.
import { esc, mathPlain } from './text.js';
import { state, app, ic, T, color } from './state.js';
import { invalidate } from './redraw.js';

const MIN_HEADINGS = 3;
const FILTER_AT = 10;
const RAIL_ALL_MAX = 18;
const DOCK_KEY = 'digress:secDock';
const MINI_KEY = 'digress:secMini';
const HIDE_KEY = 'digress:secHide';
const WIDTH_KEY = 'digress:secW';
const MIN_SIDE_W = 200;
const MAX_SIDE_W = 520;

// Per-session folded prose headings and collapsed outline subtrees, keyed by cid + '\0' + mid.
const foldedMap = new Map();
const outlineCollapsedMap = new Map();
const foldKey = (mid, cid = state.conv && state.conv.id) => (cid && mid ? cid + '\0' + mid : '');

function readLS(k, def) {
  try { return localStorage.getItem(k) || def; } catch (_) { return def; }
}
function writeLS(k, v) {
  try {
    if (v) localStorage.setItem(k, v);
    else localStorage.removeItem(k);
  } catch (_) {}
}

export function getSecDock() {
  return readLS(DOCK_KEY, 'right') === 'left' ? 'left' : 'right';
}
export function setSecDock(mode) {
  writeLS(DOCK_KEY, mode === 'left' ? 'left' : 'right');
  hideRailTip();
  syncAllPaneSideOutlines();
  invalidate('wires-soon');
}
export function flipSecDock() {
  setSecDock(getSecDock() === 'left' ? 'right' : 'left');
}

export function isSecMini() {
  return readLS(MINI_KEY, '') === '1';
}
export function setSecMini(mini) {
  writeLS(MINI_KEY, mini ? '1' : '');
  hideRailTip();
  syncAllPaneSideOutlines();
  invalidate('wires-soon');
}

export function isSecHidden() {
  return readLS(HIDE_KEY, '') === '1';
}
export function setSecHidden(hidden) {
  writeLS(HIDE_KEY, hidden ? '1' : '');
  if (hidden) closeSectionPop();
  hideRailTip();
  syncAllPaneSideOutlines();
  invalidate('wires-soon');
}
export function toggleSecHidden() {
  setSecHidden(!isSecHidden());
}

function savedSideWidth() {
  const n = Number(readLS(WIDTH_KEY, ''));
  return Number.isFinite(n) && n >= MIN_SIDE_W && n <= MAX_SIDE_W ? Math.round(n) : 0;
}
function applySideWidth(w) {
  const val = w ? `${Math.round(w)}px` : '';
  document.querySelectorAll('#panes > .pane > .pb > .sec-side').forEach((el) => {
    if (val) el.style.setProperty('--secw', val);
    else el.style.removeProperty('--secw');
  });
}
function setSideWidth(w) {
  if (w) writeLS(WIDTH_KEY, String(Math.round(w)));
  else { try { localStorage.removeItem(WIDTH_KEY); } catch (_) {} }
  applySideWidth(w);
  invalidate('wires-soon');
}

function wireSideGrip(grip, side, pb) {
  if (!grip || grip.__wired) return;
  grip.__wired = true;
  grip.addEventListener('dblclick', (e) => {
    e.preventDefault();
    e.stopPropagation();
    setSideWidth(0);
  });
  grip.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const pe = pb.closest('.pane');
    const isLeft = !!(pe && pe.classList.contains('sec-dock-left'));
    const startX = e.clientX;
    const startW = side.getBoundingClientRect().width;
    const maxW = Math.max(MIN_SIDE_W, Math.min(MAX_SIDE_W, Math.floor(pb.clientWidth * 0.45)));
    let curW = startW;
    grip.classList.add('on');
    document.documentElement.classList.add('sec-resizing');
    try { grip.setPointerCapture(e.pointerId); } catch (_) {}
    const move = (ev) => {
      const dx = ev.clientX - startX;
      curW = Math.max(MIN_SIDE_W, Math.min(maxW, Math.round(isLeft ? startW + dx : startW - dx)));
      applySideWidth(curW);
      invalidate('wires-soon');
    };
    const end = () => {
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', end);
      grip.removeEventListener('pointercancel', end);
      grip.classList.remove('on');
      document.documentElement.classList.remove('sec-resizing');
      setSideWidth(curW);
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', end);
    grip.addEventListener('pointercancel', end);
  });
}

export function directHeadings(body) {
  if (!body) return [];
  const out = [];
  for (const el of body.children) {
    if (/^H[1-4]$/.test(el.tagName)) out.push(el);
  }
  return out;
}

export function headingLabel(h) {
  if (!h) return '';
  const w = document.createTreeWalker(h, NodeFilter.SHOW_TEXT, {
    acceptNode(n) {
      const p = n.parentElement;
      if (p && p.closest('.katex-mathml, sup.fn, .acts, button, svg')) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  let s = '', n;
  while ((n = w.nextNode())) s += n.nodeValue;
  return mathPlain(s);
}

// Choose the "chapter" heading level for Fold all and ↑/↓ stepping: the highest heading level that appears at
// least twice (so a reply with one # title and six ## sections steps through the six ## sections), else min level.
function chapterLevel(hs) {
  const counts = new Map();
  let minLvl = 6;
  for (const h of hs) {
    const lvl = Number(h.tagName[1]);
    if (lvl < minLvl) minLvl = lvl;
    counts.set(lvl, (counts.get(lvl) || 0) + 1);
  }
  for (let l = minLvl; l <= 4; l++) {
    if ((counts.get(l) || 0) >= 2) return l;
  }
  return minLvl;
}

function saveFoldState(mid, body) {
  const k = foldKey(mid);
  if (!k || !body) return;
  const closed = new Set();
  for (const h of directHeadings(body)) {
    if (h.classList.contains('sec-closed')) closed.add(Number(h.dataset.seci));
  }
  if (closed.size) foldedMap.set(k, closed);
  else foldedMap.delete(k);
}

function getOutlineCollapsed(mid) {
  const k = foldKey(mid);
  if (!k) return new Set();
  let s = outlineCollapsedMap.get(k);
  if (!s) { s = new Set(); outlineCollapsedMap.set(k, s); }
  return s;
}

export function applySectionFolds(body) {
  if (!body) return;
  const hs = directHeadings(body);
  if (hs.length < MIN_HEADINGS) return;

  let hideBelow = Infinity;
  for (const ch of body.children) {
    const isH = ch.classList.contains('sec-h');
    const lvl = isH ? Number(ch.dataset.secl) : 99;
    if (isH && lvl <= hideBelow) hideBelow = Infinity;
    const hidden = hideBelow !== Infinity;
    ch.classList.toggle('sec-folded', hidden);
    if (!hidden && isH && ch.classList.contains('sec-closed')) hideBelow = lvl;
  }

  // Compact CSS attr(data-secn) badge on closed headings (adds no DOM text).
  const kids = [...body.children];
  for (let i = 0; i < kids.length; i++) {
    const ch = kids[i];
    if (!ch.classList.contains('sec-h')) continue;
    if (!ch.classList.contains('sec-closed')) {
      ch.removeAttribute('data-secn');
      continue;
    }
    const lvl = Number(ch.dataset.secl);
    let subs = 0, blocks = 0;
    for (let j = i + 1; j < kids.length; j++) {
      const nx = kids[j];
      if (nx.classList.contains('sec-h') && Number(nx.dataset.secl) <= lvl) break;
      if (nx.classList.contains('sec-h')) subs++;
      else blocks++;
    }
    ch.dataset.secn = subs ? `${subs} subsection${subs === 1 ? '' : 's'}` : blocks ? 'folded' : '';
  }
}

// Find the outermost collapsed heading governing a hidden node inside .body, or null if visible.
export function closedHeadingFor(node) {
  const el = node && node.nodeType === 1 ? node : node && node.parentElement;
  if (!el) return null;
  const body = el.closest('.msg .body');
  if (!body) return null;
  let top = el;
  while (top && top.parentElement !== body) top = top.parentElement;
  if (!top || !top.classList.contains('sec-folded')) return null;
  let best = null, curLvl = top.classList.contains('sec-h') ? Number(top.dataset.secl) : 99;
  for (let p = top.previousElementSibling; p; p = p.previousElementSibling) {
    if (!p.classList.contains('sec-h')) continue;
    const lvl = Number(p.dataset.secl);
    if (lvl < curLvl) {
      curLvl = lvl;
      if (p.classList.contains('sec-closed')) best = p;
    }
  }
  return best;
}

// Unfold any closed heading section(s) containing `node`. Returns true if anything changed.
export function unfoldSectionsFor(node) {
  const el = node && node.nodeType === 1 ? node : node && node.parentElement;
  if (!el) return false;
  const body = el.closest('.msg .body');
  if (!body) return false;
  let top = el;
  while (top && top.parentElement !== body) top = top.parentElement;
  if (!top) return false;
  let changed = false;
  if (top.classList.contains('sec-folded')) {
    let curLvl = top.classList.contains('sec-h') ? Number(top.dataset.secl) : 99;
    for (let p = top.previousElementSibling; p; p = p.previousElementSibling) {
      if (!p.classList.contains('sec-h')) continue;
      const lvl = Number(p.dataset.secl);
      if (lvl < curLvl) {
        curLvl = lvl;
        if (p.classList.contains('sec-closed')) {
          p.classList.remove('sec-closed');
          changed = true;
        }
      }
    }
  }
  if (changed) {
    applySectionFolds(body);
    const msg = body.closest('.msg[data-mid]');
    if (msg) {
      saveFoldState(msg.dataset.mid, body);
      syncBarForMsg(msg);
      refreshOutlinesForMsg(msg);
    }
    notifyLayoutChange(body);
  }
  return changed;
}

function notifyLayoutChange(el) {
  if (!el) return;
  if (el.closest('#cv')) invalidate('edges-soon');
  else invalidate('wires-soon');
}

function chaptersOf(body) {
  const hs = directHeadings(body);
  if (hs.length < MIN_HEADINGS) return { hs: [], chapLvl: 0, chaps: [] };
  const chapLvl = chapterLevel(hs);
  const chaps = hs.filter((h) => Number(h.dataset.secl || h.tagName[1]) === chapLvl);
  return { hs, chapLvl, chaps: chaps.length ? chaps : hs };
}

function allChapsFolded(body) {
  const { chaps } = chaptersOf(body);
  return chaps.length > 0 && chaps.every((h) => h.classList.contains('sec-closed'));
}

export function toggleFoldAll(msgEl) {
  const body = msgEl && msgEl.querySelector(':scope > .body');
  if (!body) return;
  const { hs, chaps } = chaptersOf(body);
  if (hs.length < MIN_HEADINGS) return;
  const expand = allChapsFolded(body);
  if (expand) {
    for (const h of hs) h.classList.remove('sec-closed');
  } else {
    for (const h of hs) h.classList.remove('sec-closed');
    for (const h of chaps) h.classList.add('sec-closed');
  }
  applySectionFolds(body);
  saveFoldState(msgEl.dataset.mid, body);
  syncBarForMsg(msgEl);
  syncMirrorMsg(msgEl);
  refreshOutlinesForMsg(msgEl);
  notifyLayoutChange(msgEl);
}

export function toggleHeadingFold(h) {
  if (!h || !h.classList.contains('sec-h')) return;
  const body = h.parentElement;
  const msg = body && body.closest('.msg[data-mid]');
  if (!body || !msg) return;
  h.classList.toggle('sec-closed');
  applySectionFolds(body);
  saveFoldState(msg.dataset.mid, body);
  syncBarForMsg(msg);
  syncMirrorMsg(msg);
  refreshOutlinesForMsg(msg);
  notifyLayoutChange(msg);
}

// Keep folded state synced if the same message exists in the other view cache (panes vs canvas).
function syncMirrorMsg(msgEl) {
  const mid = msgEl.dataset.mid;
  const k = foldKey(mid);
  const closed = k ? foldedMap.get(k) : null;
  document.querySelectorAll(`.msg[data-mid="${CSS.escape(mid)}"]`).forEach((other) => {
    if (other === msgEl) return;
    const body = other.querySelector(':scope > .body');
    if (!body) return;
    for (const h of directHeadings(body)) {
      h.classList.toggle('sec-closed', !!(closed && closed.has(Number(h.dataset.seci))));
    }
    applySectionFolds(body);
    syncBarForMsg(other);
  });
}

function scrollerOf(msgEl) {
  return msgEl && (msgEl.closest('.pb') || msgEl.closest('.cfull'));
}

function barOffsetFor(msgEl) {
  const bar = msgEl && msgEl.querySelector(':scope > .sec-bar');
  if (!bar) return 0;
  const r = bar.getBoundingClientRect();
  return r.height > 0 ? r.height : 0;
}

function currentChapterIdx(msgEl, chaps, scroller) {
  if (!chaps.length || !scroller) return 0;
  const sr = scroller.getBoundingClientRect();
  const cut = sr.top + barOffsetFor(msgEl) + 36;
  let active = 0;
  for (let i = 0; i < chaps.length; i++) {
    const r = chaps[i].getBoundingClientRect();
    if (r.height === 0 && r.width === 0) continue;
    if (r.top <= cut) active = i;
    else break;
  }
  return active;
}

export function syncBarForMsg(msgEl) {
  const bar = msgEl && msgEl.querySelector(':scope > .sec-bar');
  const body = msgEl && msgEl.querySelector(':scope > .body');
  if (!bar || !body) return;
  const { chaps } = chaptersOf(body);
  if (!chaps.length) return;
  const scroller = scrollerOf(msgEl);
  const idx = currentChapterIdx(msgEl, chaps, scroller);
  const h = chaps[idx] || chaps[0];
  const nameEl = bar.querySelector('.sec-name');
  const posEl = bar.querySelector('.sec-pos');
  const lbl = headingLabel(h) || `Section ${idx + 1}`;
  if (nameEl && nameEl.textContent !== lbl) nameEl.textContent = lbl;
  const pos = `${idx + 1} / ${chaps.length}`;
  if (posEl && posEl.textContent !== pos) posEl.textContent = pos;
  const prevBtn = bar.querySelector('[data-sec="prev"]');
  const nextBtn = bar.querySelector('[data-sec="next"]');
  if (prevBtn) prevBtn.disabled = idx <= 0;
  if (nextBtn) nextBtn.disabled = idx >= chaps.length - 1;
  const foldBtn = bar.querySelector('[data-sec="fold"]');
  if (foldBtn) {
    const folded = allChapsFolded(body);
    foldBtn.textContent = folded ? 'Expand all' : 'Fold all';
    foldBtn.title = folded ? 'Expand all sections in this reply' : 'Fold all top-level sections in this reply';
    foldBtn.classList.toggle('on', folded);
  }
  bar.dataset.active = String(idx);
}

const syncRAFs = new WeakMap();
export function syncSectionBarsSoon(scroller) {
  if (!scroller || syncRAFs.has(scroller)) return;
  const id = requestAnimationFrame(() => {
    syncRAFs.delete(scroller);
    if (!scroller.isConnected) return;
    const sr = scroller.getBoundingClientRect();
    scroller.querySelectorAll('.msg.assistant > .sec-bar').forEach((bar) => {
      const msg = bar.parentElement;
      const mr = msg.getBoundingClientRect();
      if (mr.bottom < sr.top - 40 || mr.top > sr.bottom + 40) return;
      syncBarForMsg(msg);
    });
    const pe = scroller.closest('.pane');
    if (pe) syncPaneSideOutline(pe, true);
  });
  syncRAFs.set(scroller, id);
}

export function setupReplySections(msgEl, m) {
  if (!msgEl || !m || m.role !== 'assistant' || m.pending) return;
  const body = msgEl.querySelector(':scope > .body');
  if (!body) return;
  const hs = directHeadings(body);
  if (hs.length < MIN_HEADINGS) return;

  const k = foldKey(m.id);
  const closed = k ? foldedMap.get(k) : null;
  hs.forEach((h, i) => {
    h.classList.add('sec-h');
    h.dataset.seci = String(i);
    h.dataset.secl = String(Number(h.tagName[1]));
    if (closed && closed.has(i)) h.classList.add('sec-closed');
  });
  applySectionFolds(body);

  msgEl.classList.add('has-sec');
  let bar = msgEl.querySelector(':scope > .sec-bar');
  if (!bar) {
    bar = document.createElement('div');
    bar.className = 'sec-bar';
    bar.dataset.secmid = m.id;
    bar.innerHTML = `<button type="button" class="sec-cur" data-sec="toc" title="Open section outline for this reply"><span class="sec-ico">${ic('list')}</span><span class="sec-name"></span><span class="sec-pos"></span><span class="sec-chev">${ic('chev')}</span></button><button type="button" class="sec-fold" data-sec="fold" title="Fold all top-level sections in this reply">Fold all</button><div class="sec-navs"><button type="button" class="ib sec-nav" data-sec="prev" title="Previous section">${ic('au')}</button><button type="button" class="ib sec-nav" data-sec="next" title="Next section">${ic('ad')}</button><button type="button" class="ib sec-nav sec-hide" data-sec="hide" title="Hide outline">${ic('x')}</button></div>`;
    msgEl.insertBefore(bar, body);
  }
  syncBarForMsg(msgEl);
}

export function jumpToHeading(msgEl, h, { recordSpot = true } = {}) {
  if (!msgEl || !h) return;
  if (h.classList.contains('sec-folded')) unfoldSectionsFor(h);
  if (h.classList.contains('sec-closed')) toggleHeadingFold(h);
  const scroller = scrollerOf(msgEl);
  if (!scroller) return;
  const pane = msgEl.closest('.pane');
  if (recordSpot && pane) app.rememberSpot(pane, true);
  const barH = barOffsetFor(msgEl);
  const card = msgEl.closest('.cnode');
  const scale = card ? app.contentScale(card) : 1;
  const hr = h.getBoundingClientRect(), sr = scroller.getBoundingClientRect();
  const delta = (hr.top - sr.top - barH - 12) / scale;
  if (pane) {
    if (pane.__endSecJump) pane.__endSecJump();
    pane.__secJumping = true;
    const finish = () => {
      if (!pane.__secJumping) return;
      pane.__secJumping = false;
      clearTimeout(pane.__secJumpT);
      scroller.removeEventListener('scrollend', finish);
      scroller.removeEventListener('wheel', finish);
      scroller.removeEventListener('pointerdown', finish);
      scroller.removeEventListener('touchstart', finish);
      if (pane.__endSecJump === finish) pane.__endSecJump = null;
      syncBarForMsg(msgEl);
      syncPaneSideOutline(pane, true);
    };
    pane.__endSecJump = finish;
    scroller.addEventListener('scrollend', finish, { once: true });
    scroller.addEventListener('wheel', finish, { passive: true, once: true });
    scroller.addEventListener('pointerdown', finish, { passive: true, once: true });
    scroller.addEventListener('touchstart', finish, { passive: true, once: true });
    pane.__secJumpT = setTimeout(finish, 1800);
  }
  scroller.scrollBy({ top: delta, behavior: 'smooth' });
  h.classList.remove('sec-flash');
  void h.offsetWidth;
  h.classList.add('sec-flash');
  setTimeout(() => {
    syncBarForMsg(msgEl);
    if (pane) syncPaneSideOutline(pane, true);
  }, 260);
}

export function stepSection(msgEl, dir) {
  const body = msgEl && msgEl.querySelector(':scope > .body');
  if (!body) return;
  const { chaps } = chaptersOf(body);
  if (!chaps.length) return;
  const scroller = scrollerOf(msgEl);
  const cur = currentChapterIdx(msgEl, chaps, scroller);
  const next = Math.max(0, Math.min(chaps.length - 1, cur + dir));
  if (next === cur && dir !== 0) return;
  jumpToHeading(msgEl, chaps[next]);
}

// ---------- Shared Outline tree helpers (popover + docked side outline) ----------
function headingMeta(hs) {
  const lvls = hs.map((h) => Number(h.tagName[1]));
  const hasKids = hs.map((_, i) => i + 1 < hs.length && lvls[i + 1] > lvls[i]);
  const descCount = hs.map((_, i) => {
    let c = 0;
    for (let j = i + 1; j < hs.length; j++) {
      if (lvls[j] <= lvls[i]) break;
      c++;
    }
    return c;
  });
  const anyNested = hasKids.some(Boolean);
  return { lvls, hasKids, descCount, anyNested };
}

function sectionBranches(body, hs) {
  const kids = [...body.children];
  const hPos = new Map(hs.map((h, i) => [h, i]));
  const res = hs.map(() => []);
  let cur = -1;
  for (const ch of kids) {
    if (hPos.has(ch)) cur = hPos.get(ch);
    if (cur < 0) continue;
    const seen = new Set(res[cur]);
    ch.querySelectorAll('.anchor[data-tid], sup.fn[data-tid]').forEach((el) => {
      const tid = el.dataset.tid;
      if (tid && T(tid) && !seen.has(tid)) { seen.add(tid); res[cur].push(tid); }
    });
  }
  return res;
}

function activeHeadingIdx(msgEl, hs, scroller) {
  if (!hs.length || !scroller) return 0;
  const sr = scroller.getBoundingClientRect();
  const cut = sr.top + barOffsetFor(msgEl) + 36;
  let active = 0;
  for (let i = 0; i < hs.length; i++) {
    if (hs[i].classList.contains('sec-folded')) continue;
    const r = hs[i].getBoundingClientRect();
    if (r.height === 0 && r.width === 0) continue;
    if (r.top <= cut) active = i;
    else break;
  }
  return active;
}

function visibleActiveIdx(active, hs, lvls, collapsedSet, filtering) {
  if (filtering || !collapsedSet.size) return active;
  // Walk backwards if `active` is hidden under a collapsed outline ancestor.
  let cur = active, curLvl = lvls[active];
  let vis = active;
  for (let i = active - 1; i >= 0; i--) {
    if (lvls[i] < curLvl) {
      curLvl = lvls[i];
      if (collapsedSet.has(i)) vis = i;
    }
  }
  return cur === active ? vis : active;
}

function allOutlineSubtreesCollapsed(msgEl) {
  const body = msgEl && msgEl.querySelector(':scope > .body');
  if (!body) return false;
  const hs = directHeadings(body);
  const { lvls, hasKids } = headingMeta(hs);
  const chapLvl = chapterLevel(hs);
  const col = getOutlineCollapsed(msgEl.dataset.mid);
  const parents = hs.map((_, i) => i).filter((i) => hasKids[i] && lvls[i] === chapLvl);
  return parents.length > 0 && parents.every((i) => col.has(i));
}

function toggleAllOutlineSubtrees(msgEl) {
  const body = msgEl && msgEl.querySelector(':scope > .body');
  if (!body) return;
  const hs = directHeadings(body);
  const { lvls, hasKids } = headingMeta(hs);
  const chapLvl = chapterLevel(hs);
  const col = getOutlineCollapsed(msgEl.dataset.mid);
  if (allOutlineSubtreesCollapsed(msgEl)) {
    col.clear();
  } else {
    col.clear();
    hs.forEach((_, i) => { if (hasKids[i] && lvls[i] === chapLvl) col.add(i); });
  }
  refreshOutlinesForMsg(msgEl);
}

function toggleOutlineNode(msgEl, idx) {
  if (!msgEl) return;
  const col = getOutlineCollapsed(msgEl.dataset.mid);
  if (col.has(idx)) col.delete(idx);
  else col.add(idx);
  refreshOutlinesForMsg(msgEl);
}

function renderOutlineList(container, msgEl, filter = '', { isSide = false } = {}) {
  const body = msgEl && msgEl.querySelector(':scope > .body');
  if (!body) return;
  const hs = directHeadings(body);
  if (!hs.length) return;
  const minLvl = Math.min(...hs.map((h) => Number(h.tagName[1])));
  const { lvls, hasKids, descCount, anyNested } = headingMeta(hs);
  const scroller = scrollerOf(msgEl);
  const rawActive = activeHeadingIdx(msgEl, hs, scroller);
  const brs = sectionBranches(body, hs);
  const col = getOutlineCollapsed(msgEl.dataset.mid);
  const q = filter.trim().toLowerCase();
  const active = visibleActiveIdx(rawActive, hs, lvls, col, !!q);

  const folded = allChapsFolded(body);
  const fb = container.querySelector('[data-secp="fold"]');
  if (fb) {
    fb.textContent = folded ? 'Expand all' : 'Fold all';
    fb.title = folded ? 'Expand all sections in this reply' : 'Fold all top-level sections in this reply';
    fb.classList.toggle('on', folded);
  }
  const tb = container.querySelector('[data-secp="tree"]');
  if (tb) {
    const chOnly = allOutlineSubtreesCollapsed(msgEl);
    tb.textContent = chOnly ? 'All levels' : 'Top level';
    tb.title = chOnly ? 'Show all subsections in the outline' : 'Collapse subsections in the outline';
    tb.classList.toggle('on', chOnly);
    tb.hidden = !anyNested;
  }

  const list = container.querySelector('.sec-pop-list');
  if (!list) return;
  const rows = [];
  let skipBelow = Infinity;
  for (let i = 0; i < hs.length; i++) {
    const lvl = lvls[i];
    if (!q) {
      if (lvl <= skipBelow) skipBelow = Infinity;
      if (skipBelow !== Infinity) continue;
    }
    const lbl = headingLabel(hs[i]) || `Section ${i + 1}`;
    const isCollapsed = !q && hasKids[i] && col.has(i);
    if (isCollapsed) skipBelow = lvl;
    if (q && !lbl.toLowerCase().includes(q)) continue;

    const depth = Math.max(0, Math.min(3, lvl - minLvl));
    const isClosed = hs[i].classList.contains('sec-closed');
    const isCur = i === active;

    // Aggregate branch dots from hidden descendants when this outline node is collapsed.
    let tids = brs[i];
    if (isCollapsed) {
      const seen = new Set(tids);
      const agg = [...tids];
      for (let j = i + 1; j < hs.length && lvls[j] > lvl; j++) {
        for (const tid of brs[j]) {
          if (!seen.has(tid)) { seen.add(tid); agg.push(tid); }
        }
      }
      tids = agg;
    }
    const dots = tids.length
      ? `<span class="sec-dots" title="${tids.length} branch${tids.length === 1 ? '' : 'es'}">${tids.slice(0, 3).map((tid) => `<i style="background:${color(T(tid))}"></i>`).join('')}${tids.length > 3 ? `<em>+${tids.length - 3}</em>` : ''}</span>`
      : '';
    const subCnt = isCollapsed && descCount[i] ? `<span class="sec-subc" aria-label="${descCount[i]} hidden subsection${descCount[i] === 1 ? '' : 's'}">${descCount[i]}</span>` : '';
    const tog = !q && hasKids[i]
      ? `<button type="button" class="sec-otog${isCollapsed ? ' shut' : ''}" data-otog="${i}" aria-label="${isCollapsed ? 'Show subsections' : 'Hide subsections'}" aria-expanded="${!isCollapsed}"></button>`
      : (!q && anyNested ? '<span class="sec-ogap"></span>' : '');
    rows.push(`<div class="sec-item d${depth}${isCur ? ' cur' : ''}${isClosed ? ' folded' : ''}">${tog}<button type="button" class="sec-pop-row" data-secp-i="${i}"><span class="sec-pop-l">${esc(lbl)}</span>${subCnt}${dots}</button></div>`);
  }
  list.innerHTML = rows.length ? rows.join('') : '<div class="sec-pop-none">No matching sections.</div>';
  container.dataset.activeH = String(active);
}

function railItemsFor(body, hs) {
  const minLvl = Math.min(...hs.map((h) => Number(h.tagName[1])));
  const { lvls } = headingMeta(hs);
  const brs = sectionBranches(body, hs);
  if (hs.length <= RAIL_ALL_MAX) {
    return {
      chapsOnly: false,
      items: hs.map((h, i) => ({
        i,
        h,
        depth: Math.max(0, Math.min(3, lvls[i] - minLvl)),
        tids: brs[i],
      })),
    };
  }
  const { chaps } = chaptersOf(body);
  const chapIdxs = chaps.map((h) => hs.indexOf(h)).filter((i) => i >= 0);
  const items = chapIdxs.map((idx, pos) => {
    const end = pos + 1 < chapIdxs.length ? chapIdxs[pos + 1] : hs.length;
    const seen = new Set();
    const tids = [];
    for (let j = idx; j < end; j++) {
      for (const tid of brs[j]) {
        if (!seen.has(tid)) { seen.add(tid); tids.push(tid); }
      }
    }
    return { i: idx, h: hs[idx], depth: 0, tids };
  });
  return { chapsOnly: true, chaps, items };
}

function activeRailIdx(msgEl, body, hs) {
  const scroller = scrollerOf(msgEl);
  if (hs.length <= RAIL_ALL_MAX) return activeHeadingIdx(msgEl, hs, scroller);
  const { chaps } = chaptersOf(body);
  if (!chaps.length) return 0;
  const cIdx = currentChapterIdx(msgEl, chaps, scroller);
  const idx = hs.indexOf(chaps[cIdx]);
  return idx >= 0 ? idx : 0;
}

function renderRailTicks(side, msgEl) {
  const body = msgEl && msgEl.querySelector(':scope > .body');
  if (!body) return;
  const hs = directHeadings(body);
  if (!hs.length) return;
  const ticksEl = side.querySelector('.sec-ticks');
  if (!ticksEl) return;
  const { items } = railItemsFor(body, hs);
  const active = activeRailIdx(msgEl, body, hs);
  const total = items.length;
  ticksEl.innerHTML = items.map((it, pos) => {
    const lbl = headingLabel(it.h) || `Section ${pos + 1}`;
    const isCur = it.i === active;
    const isClosed = it.h.classList.contains('sec-closed');
    const dot = it.tids.length ? `<span class="sec-tdot" style="background:${color(T(it.tids[0]))}"></span>` : '';
    return `<button type="button" class="sec-tick d${it.depth}${isCur ? ' cur' : ''}${isClosed ? ' folded' : ''}" data-secp-i="${it.i}" data-lbl="${esc(lbl)}" data-pos="${pos + 1} / ${total}" aria-label="${esc(lbl)}">${dot}<span class="sec-tbar"></span></button>`;
  }).join('');
  side.dataset.activeH = String(active);
}

let railTip = null;
function ensureRailTip() {
  if (railTip) return railTip;
  railTip = document.createElement('div');
  railTip.id = 'secRtip';
  railTip.className = 'sec-rtip';
  railTip.setAttribute('aria-hidden', 'true');
  document.body.appendChild(railTip);
  return railTip;
}
function showRailTip(tick, side) {
  if (!tick || !side || !side.isConnected) return;
  const lbl = tick.dataset.lbl || '';
  if (!lbl) return;
  const tip = ensureRailTip();
  const pos = tick.dataset.pos || '';
  tip.innerHTML = `<span class="sec-rtip-l">${esc(lbl)}</span>${pos ? `<span class="sec-rtip-p">${esc(pos)}</span>` : ''}`;
  tip.classList.add('open');
  const pe = side.closest('.pane');
  const isLeft = !!(pe && pe.classList.contains('sec-dock-left'));
  const sr = side.getBoundingClientRect();
  const tr = tick.getBoundingClientRect();
  const tw = tip.offsetWidth;
  const th = tip.offsetHeight;
  const rawLeft = isLeft ? sr.right + 10 : sr.left - tw - 10;
  const left = Math.max(8, Math.min(innerWidth - tw - 8, rawLeft));
  const top = Math.max(8, Math.min(innerHeight - th - 8, tr.top + tr.height / 2 - th / 2));
  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = `${Math.round(top)}px`;
}
function hideRailTip() {
  if (railTip) railTip.classList.remove('open');
}

function keepChildVisible(list, item, pad = 8) {
  if (!list || !item || list.scrollHeight <= list.clientHeight) return;
  const ir = item.getBoundingClientRect(), lr = list.getBoundingClientRect();
  if (ir.top < lr.top + pad) list.scrollTop += ir.top - lr.top - pad;
  else if (ir.bottom > lr.bottom - pad) list.scrollTop += ir.bottom - lr.bottom + pad;
}

function updateActiveRowOnly(container, msgEl) {
  const body = msgEl && msgEl.querySelector(':scope > .body');
  if (!body) return;
  const hs = directHeadings(body);
  if (!hs.length) return;
  const pane = msgEl.closest('.pane');
  const jumping = !!(pane && pane.__secJumping);
  if (container.classList.contains('mini')) {
    const active = activeRailIdx(msgEl, body, hs);
    if (container.dataset.activeH === String(active)) return;
    container.dataset.activeH = String(active);
    const prev = container.querySelector('.sec-tick.cur');
    if (prev) prev.classList.remove('cur');
    const cur = container.querySelector(`.sec-tick[data-secp-i="${active}"]`);
    if (cur) {
      cur.classList.add('cur');
      if (!jumping) keepChildVisible(container.querySelector('.sec-ticks'), cur, 6);
    }
    return;
  }
  const { lvls } = headingMeta(hs);
  const inp = container.querySelector('.sec-pop-q');
  const q = inp ? inp.value.trim() : '';
  const col = getOutlineCollapsed(msgEl.dataset.mid);
  const rawActive = activeHeadingIdx(msgEl, hs, scrollerOf(msgEl));
  const active = visibleActiveIdx(rawActive, hs, lvls, col, !!q);
  if (container.dataset.activeH === String(active)) return;
  container.dataset.activeH = String(active);
  const prev = container.querySelector('.sec-item.cur');
  if (prev) prev.classList.remove('cur');
  const btn = container.querySelector(`.sec-pop-row[data-secp-i="${active}"]`);
  const item = btn && btn.closest('.sec-item');
  if (item) {
    item.classList.add('cur');
    if (!jumping) keepChildVisible(container.querySelector('.sec-pop-list'), item, 8);
  }
}

function wireOutlineContainer(container, getMsg, { isSide = false } = {}) {
  container.addEventListener('click', (e) => {
    const msg = getMsg();
    if (!msg) return;
    const otog = e.target.closest('[data-otog]');
    if (otog) {
      e.stopPropagation();
      toggleOutlineNode(msg, Number(otog.dataset.otog));
      return;
    }
    const act = e.target.closest('[data-secp]');
    if (act) {
      const a = act.dataset.secp;
      if (a === 'fold') toggleFoldAll(msg);
      else if (a === 'tree') toggleAllOutlineSubtrees(msg);
      else if (a === 'flip') flipSecDock();
      else if (a === 'mini') setSecMini(true);
      else if (a === 'expand') setSecMini(false);
      else if (a === 'hide') setSecHidden(true);
      return;
    }
    const row = e.target.closest('[data-secp-i]');
    if (row) {
      const body = msg.querySelector(':scope > .body');
      const hs = directHeadings(body);
      const h = hs[Number(row.dataset.secpI)];
      hideRailTip();
      if (!isSide) closeSectionPop();
      if (h) jumpToHeading(msg, h);
    }
  });
  if (isSide) {
    container.addEventListener('pointerover', (e) => {
      const tick = e.target.closest('.sec-tick');
      if (tick) showRailTip(tick, container);
    });
    container.addEventListener('pointerout', (e) => {
      const tick = e.target.closest('.sec-tick');
      if (!tick) return;
      const to = e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('.sec-tick');
      if (!to || !container.contains(to)) hideRailTip();
    });
    container.addEventListener('focusin', (e) => {
      const tick = e.target.closest('.sec-tick');
      if (tick) showRailTip(tick, container);
    });
    container.addEventListener('focusout', (e) => {
      const to = e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('.sec-tick');
      if (!to || !container.contains(to)) hideRailTip();
    });
  }
}

function attachFilterInput(container, getMsg, isSide) {
  const inp = container.querySelector('.sec-pop-q');
  if (!inp || inp.__wired) return;
  inp.__wired = true;
  inp.addEventListener('input', () => {
    const msg = getMsg();
    if (msg) renderOutlineList(container, msg, inp.value, { isSide });
  });
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      e.preventDefault();
      if (inp.value) {
        inp.value = '';
        const msg = getMsg();
        if (msg) renderOutlineList(container, msg, '', { isSide });
      } else if (!isSide) {
        closeSectionPop();
      } else {
        inp.blur();
      }
    } else if (e.key === 'Enter') {
      const first = container.querySelector('.sec-pop-row');
      if (first) { e.preventDefault(); first.click(); }
    }
  });
}

// ---------- Docked Side Outline inside .pane > .pb ----------
function pickPaneSectionMsg(pe) {
  const pb = pe && pe.querySelector(':scope > .pb');
  if (!pb) return null;
  const msgs = [...pb.querySelectorAll(':scope > .msgs > .msg.has-sec')];
  if (!msgs.length) return null;
  if (msgs.length === 1) return msgs[0];
  const sr = pb.getBoundingClientRect();
  const midY = sr.top + sr.height * 0.35;
  for (const m of msgs) {
    const r = m.getBoundingClientRect();
    if (r.top <= midY && r.bottom >= sr.top + 20) return m;
  }
  for (const m of msgs) {
    const r = m.getBoundingClientRect();
    if (r.bottom > sr.top) return m;
  }
  return msgs[msgs.length - 1];
}

export function syncPaneSideOutline(pe, scrollOnly = false) {
  if (!pe || !pe.classList.contains('pane') || pe.classList.contains('docpane') || pe.classList.contains('wikipane')) return;
  const pb = pe.querySelector(':scope > .pb');
  if (!pb) return;
  const msg = pickPaneSectionMsg(pe);
  const hidden = isSecHidden();

  pe.classList.toggle('has-sec', !!msg);
  pe.classList.toggle('sec-off', hidden);
  const pbtn = pe.querySelector(':scope > .ph .psec');
  if (pbtn) {
    pbtn.title = hidden ? 'Show outline' : 'Hide outline';
    pbtn.setAttribute('aria-pressed', String(!hidden));
  }

  if (!msg || hidden) {
    pe.classList.remove('sec-dock-right', 'sec-dock-left', 'sec-mini');
    const old = pb.querySelector(':scope > .sec-side');
    if (old) old.remove();
    return;
  }

  const dock = getSecDock();
  const mini = isSecMini();
  const modeKey = `${dock}:${mini ? 'mini' : 'full'}`;

  pe.classList.toggle('sec-dock-right', dock === 'right');
  pe.classList.toggle('sec-dock-left', dock === 'left');
  pe.classList.toggle('sec-mini', mini);

  let side = pb.querySelector(':scope > .sec-side');
  if (!side) {
    side = document.createElement('aside');
    side.className = 'sec-side';
    side.setAttribute('aria-label', 'Reply outline');
    pb.appendChild(side);
    wireOutlineContainer(side, () => {
      const mid = side.dataset.mid;
      return mid ? pb.querySelector(`:scope > .msgs > .msg[data-mid="${CSS.escape(mid)}"]`) : pickPaneSectionMsg(pe);
    }, { isSide: true });
  }
  side.classList.toggle('mini', mini);

  const mid = msg.dataset.mid;
  const body = msg.querySelector(':scope > .body');
  const hs = directHeadings(body);
  const { anyNested } = headingMeta(hs);

  if (scrollOnly && side.dataset.mid === mid && side.dataset.hcount === String(hs.length) && side.dataset.mode === modeKey) {
    updateActiveRowOnly(side, msg);
    return;
  }

  const prevFilter = !mini && side.dataset.mid === mid ? (side.querySelector('.sec-pop-q')?.value || '') : '';
  const needBuild = side.dataset.mid !== mid || side.dataset.hcount !== String(hs.length) || side.dataset.mode !== modeKey;
  side.dataset.mid = mid;
  side.dataset.hcount = String(hs.length);
  side.dataset.mode = modeKey;

  if (mini) {
    const expIco = dock === 'left' ? ic('ar') : ic('al');
    if (needBuild) {
      side.style.removeProperty('--secw');
      side.innerHTML = `<button type="button" class="ib sec-rb sec-rexp" data-secp="expand" title="Expand outline">${expIco}</button>`
        + `<div class="sec-ticks"></div>`
        + `<button type="button" class="ib sec-rb sec-rhide" data-secp="hide" title="Hide outline">${ic('x')}</button>`;
    }
    renderRailTicks(side, msg);
    return;
  }

  const flipTip = dock === 'left' ? 'Move outline to right side' : 'Move outline to left side';
  const colIco = dock === 'left' ? ic('al') : ic('ar');
  if (needBuild) {
    side.innerHTML = `<div class="sec-sgrip" title="Drag to resize outline (double-click to reset)"></div>`
      + `<div class="sec-side-hd"><span class="sec-pop-t">Outline <small>${hs.length}</small></span><span class="sec-side-acts"><button type="button" class="ib sec-sb" data-secp="mini" title="Collapse to side strip">${colIco}</button><button type="button" class="ib sec-sb" data-secp="flip" title="${flipTip}">${ic('swap')}</button><button type="button" class="ib sec-sb" data-secp="hide" title="Hide outline">${ic('x')}</button></span></div>`
      + `<div class="sec-side-ctl"><button type="button" class="sec-fold" data-secp="fold">Fold all</button><button type="button" class="sec-fold" data-secp="tree"${anyNested ? '' : ' hidden'}>Top level</button></div>`
      + (hs.length >= FILTER_AT ? `<div class="sec-pop-f"><input class="sec-pop-q" type="search" placeholder="Filter sections…" autocomplete="off" aria-label="Filter sections"></div>` : '')
      + `<div class="sec-pop-list"></div>`;
    const sw = savedSideWidth();
    if (sw) side.style.setProperty('--secw', `${sw}px`);
    wireSideGrip(side.querySelector('.sec-sgrip'), side, pb);
    const inp = side.querySelector('.sec-pop-q');
    if (inp && prevFilter) inp.value = prevFilter;
    attachFilterInput(side, () => pb.querySelector(`:scope > .msgs > .msg[data-mid="${CSS.escape(side.dataset.mid || '')}"]`), true);
  }

  const q = side.querySelector('.sec-pop-q')?.value || '';
  renderOutlineList(side, msg, q, { isSide: true });
}

export function syncAllPaneSideOutlines() {
  document.querySelectorAll('#panes > .pane[data-tid]').forEach((pe) => syncPaneSideOutline(pe, false));
}

function refreshOutlinesForMsg(msgEl) {
  if (!msgEl) return;
  if (secPop && secPop.classList.contains('open') && secPopMsg === msgEl) {
    const q = secPop.querySelector('.sec-pop-q')?.value || '';
    renderOutlineList(secPop, msgEl, q, { isSide: false });
  }
  const pe = msgEl.closest('.pane');
  if (pe) syncPaneSideOutline(pe, false);
}

// ---------- Outline popover (#secPop) ----------
let secPop = null, secPopMsg = null, secPopAnchor = null;

function ensurePop() {
  if (secPop) return secPop;
  secPop = document.createElement('div');
  secPop.id = 'secPop';
  secPop.className = 'sec-pop';
  secPop.setAttribute('role', 'dialog');
  secPop.setAttribute('aria-label', 'Reply outline');
  document.body.appendChild(secPop);
  wireOutlineContainer(secPop, () => secPopMsg, { isSide: false });
  return secPop;
}

export function openSectionPop(msgEl, anchorBtn) {
  if (secPop && secPop.classList.contains('open') && secPopMsg === msgEl) {
    closeSectionPop();
    return;
  }
  const pop = ensurePop();
  secPopMsg = msgEl;
  secPopAnchor = anchorBtn;
  const body = msgEl.querySelector(':scope > .body');
  const hs = directHeadings(body);
  const { anyNested } = headingMeta(hs);
  pop.innerHTML = `<div class="sec-pop-hd"><span class="sec-pop-t">Outline <small>${hs.length}</small></span><span class="sec-pop-acts"><button type="button" class="sec-fold" data-secp="fold">Fold all</button><button type="button" class="sec-fold" data-secp="tree"${anyNested ? '' : ' hidden'}>Top level</button></span></div>`
    + (hs.length >= FILTER_AT ? `<div class="sec-pop-f"><input class="sec-pop-q" type="search" placeholder="Filter sections…" autocomplete="off" aria-label="Filter sections"></div>` : '')
    + `<div class="sec-pop-list"></div>`;
  attachFilterInput(pop, () => secPopMsg, false);
  renderOutlineList(pop, msgEl, '', { isSide: false });
  pop.classList.add('open');

  const r = anchorBtn.getBoundingClientRect();
  const w = Math.min(380, Math.max(270, Math.min(r.width + 80, innerWidth - 16)));
  pop.style.width = w + 'px';
  const left = Math.max(8, Math.min(innerWidth - w - 8, r.left));
  const below = innerHeight - r.bottom - 12;
  const above = r.top - 12;
  const openBelow = below >= 220 || below >= above;
  const maxH = Math.max(140, Math.min(440, (openBelow ? below : above) - 4));
  pop.style.left = left + 'px';
  pop.style.maxHeight = maxH + 'px';
  if (openBelow) {
    pop.style.top = (r.bottom + 4) + 'px';
    pop.style.bottom = '';
  } else {
    pop.style.top = '';
    pop.style.bottom = (innerHeight - r.top + 4) + 'px';
  }
  const curEl = pop.querySelector('.sec-item.cur');
  if (curEl) requestAnimationFrame(() => curEl.scrollIntoView({ block: 'nearest' }));
  const inp = pop.querySelector('.sec-pop-q');
  if (inp) inp.focus({ preventScroll: true });
}

export function closeSectionPop() {
  if (!secPop || !secPop.classList.contains('open')) return false;
  secPop.classList.remove('open');
  secPopMsg = null;
  secPopAnchor = null;
  return true;
}

// Global click-outside and Escape handling for #secPop
document.addEventListener('pointerdown', (e) => {
  if (!secPop || !secPop.classList.contains('open')) return;
  if (secPop.contains(e.target) || (secPopAnchor && secPopAnchor.contains(e.target))) return;
  closeSectionPop();
}, true);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && secPop && secPop.classList.contains('open')) {
    const inp = secPop.querySelector('.sec-pop-q');
    e.stopPropagation();
    e.preventDefault();
    if (inp && document.activeElement === inp && inp.value) {
      inp.value = '';
      if (secPopMsg) renderOutlineList(secPop, secPopMsg, '', { isSide: false });
      return;
    }
    closeSectionPop();
  }
}, true);
