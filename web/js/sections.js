// Reply section folding, sticky top bar, Outline popover, and responsive Left/Right side outline
// for long multi-heading assistant replies.
// Folding uses pure CSS classes (.sec-closed on headings, .sec-folded on hidden sibling blocks)
// with zero extra DOM text inside .body, so textWalker anchor offsets stay completely invariant.
import { esc, mathPlain, plain, trunc, markdownHeadingLabels } from './text.js';
import { state, app, ic, T, color, hiddenNow, paneEls, msgCache, cvMsgCache, readDocMarks } from './state.js';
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
  const pane = msgEl.closest('.pane');
  const scroller = scrollerOf(msgEl);
  if (pane && scroller) pinPaneSectionMsg(pane, msgEl, scroller.scrollTop);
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
  const pane = msg.closest('.pane');
  const scroller = scrollerOf(msg);
  if (pane && scroller) pinPaneSectionMsg(pane, msg, scroller.scrollTop);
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

export function marksKey(m) {
  if (!m || !m.marks || typeof m.marks !== 'object') return '';
  const ks = Object.keys(m.marks).filter((k) => m.marks[k]).sort();
  return ks.length ? ks.join(',') : '';
}

export function isMarked(m, key) {
  return !!(m && m.marks && typeof m.marks === 'object' && m.marks[String(key)]);
}

function syncHeadingMarkBtn(h, i, on) {
  h.classList.toggle('sec-marked', on);
  let mk = h.querySelector(':scope > .sec-mk');
  if (!mk) {
    mk = document.createElement('button');
    mk.type = 'button';
    mk.className = 'sec-mk';
    mk.innerHTML = ic('mark');
    h.appendChild(mk);
  }
  mk.dataset.secmk = String(i);
  mk.classList.toggle('on', on);
  mk.setAttribute('aria-label', on ? 'Remove section mark' : 'Mark this section');
  mk.setAttribute('aria-pressed', String(on));
  mk.title = on ? 'Remove mark' : 'Mark this section';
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
    syncHeadingMarkBtn(h, i, isMarked(m, i));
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
    pinPaneSectionMsg(pane, msgEl, null);
    const finish = () => {
      if (!pane.__secJumping) return;
      pane.__secJumping = false;
      pane.__secPinTop = scroller.scrollTop;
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
  app.jumpScrollBy(scroller, { top: delta, behavior: 'smooth' });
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
    tb.textContent = chOnly ? 'Top level' : 'All levels';
    tb.title = chOnly ? 'Showing top level only · Click for all levels' : 'Showing all levels · Click for top level only';
    tb.classList.toggle('on', chOnly);
    tb.setAttribute('aria-pressed', String(chOnly));
    tb.hidden = !anyNested;
  }

  const list = container.querySelector('.sec-pop-list');
  if (!list) return;
  const m = state.conv && state.conv.msgs ? state.conv.msgs[msgEl.dataset.mid] : null;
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
    const mkOn = isMarked(m, i);
    let subMarked = false;

    // Aggregate branch dots (and marked state) from hidden descendants when this outline node is collapsed.
    let tids = brs[i];
    if (isCollapsed) {
      const seen = new Set(tids);
      const agg = [...tids];
      for (let j = i + 1; j < hs.length && lvls[j] > lvl; j++) {
        if (isMarked(m, j)) subMarked = true;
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
    const omk = `<button type="button" class="sec-omk${mkOn ? ' on' : ''}${!mkOn && subMarked ? ' sub' : ''}" data-omk="${i}" aria-label="${mkOn ? 'Remove mark' : 'Mark section'}" aria-pressed="${mkOn}" title="${mkOn ? 'Remove mark' : subMarked ? 'Contains marked subsection · Click to mark this section' : 'Mark this section'}">${ic('mark')}</button>`;
    rows.push(`<div class="sec-item d${depth}${isCur ? ' cur' : ''}${isClosed ? ' folded' : ''}${mkOn ? ' marked' : ''}">${tog}<button type="button" class="sec-pop-row" data-secp-i="${i}"><span class="sec-pop-l">${esc(lbl)}</span>${subCnt}${dots}</button>${omk}</div>`);
  }
  list.innerHTML = rows.length ? rows.join('') : '<div class="sec-pop-none">No matching sections.</div>';
  container.dataset.activeH = String(active);
}

function railItemsFor(body, hs, m) {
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
        marked: isMarked(m, i),
      })),
    };
  }
  const { chaps } = chaptersOf(body);
  const chapIdxs = chaps.map((h) => hs.indexOf(h)).filter((i) => i >= 0);
  const items = chapIdxs.map((idx, pos) => {
    const end = pos + 1 < chapIdxs.length ? chapIdxs[pos + 1] : hs.length;
    const seen = new Set();
    const tids = [];
    let marked = false;
    for (let j = idx; j < end; j++) {
      if (isMarked(m, j)) marked = true;
      for (const tid of brs[j]) {
        if (!seen.has(tid)) { seen.add(tid); tids.push(tid); }
      }
    }
    return { i: idx, h: hs[idx], depth: 0, tids, marked };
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
  const m = state.conv && state.conv.msgs ? state.conv.msgs[msgEl.dataset.mid] : null;
  const { items } = railItemsFor(body, hs, m);
  const active = activeRailIdx(msgEl, body, hs);
  const total = items.length;
  ticksEl.innerHTML = items.map((it, pos) => {
    const lbl = headingLabel(it.h) || `Section ${pos + 1}`;
    const isCur = it.i === active;
    const isClosed = it.h.classList.contains('sec-closed');
    const dot = it.tids.length ? `<span class="sec-tdot" style="background:${color(T(it.tids[0]))}"></span>` : '';
    const mk = it.marked ? `<span class="sec-tmk" aria-hidden="true">${ic('mark')}</span>` : '';
    return `<button type="button" class="sec-tick d${it.depth}${isCur ? ' cur' : ''}${isClosed ? ' folded' : ''}${it.marked ? ' marked' : ''}" data-secp-i="${it.i}" data-lbl="${esc(lbl)}" data-pos="${pos + 1} / ${total}"${it.marked ? ' data-mk="1"' : ''} aria-label="${esc(lbl)}">${mk}${dot}<span class="sec-tbar"></span></button>`;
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
  const mkIco = tick.dataset.mk ? `<span class="sec-rtip-mk">${ic('mark')}</span>` : '';
  tip.innerHTML = `${mkIco}<span class="sec-rtip-l">${esc(lbl)}</span>${pos ? `<span class="sec-rtip-p">${esc(pos)}</span>` : ''}`;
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
    const act = e.target.closest('[data-secp]');
    if (act) {
      const a = act.dataset.secp;
      if (a === 'flip') { flipSecDock(); return; }
      if (a === 'mini') { setSecMini(true); return; }
      if (a === 'expand') { setSecMini(false); return; }
      if (a === 'hide') { setSecHidden(true); return; }
      const msg = getMsg();
      if (!msg) return;
      if (a === 'fold') toggleFoldAll(msg);
      else if (a === 'tree') toggleAllOutlineSubtrees(msg);
      return;
    }
    const msg = getMsg();
    if (!msg) return;
    const otog = e.target.closest('[data-otog]');
    if (otog) {
      e.stopPropagation();
      toggleOutlineNode(msg, Number(otog.dataset.otog));
      return;
    }
    const omk = e.target.closest('[data-omk]');
    if (omk) {
      e.stopPropagation();
      toggleMark(msg.dataset.mid, omk.dataset.omk);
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
function paneTurns(pb) {
  const els = [...pb.querySelectorAll(':scope > .msgs > .msg')];
  const turns = [];
  for (let i = 0; i < els.length; i++) {
    const el = els[i];
    if (el.classList.contains('user')) {
      const next = i + 1 < els.length && els[i + 1].classList.contains('assistant') ? els[i + 1] : null;
      if (next) i++;
      turns.push({ startEl: el, endEl: next || el, secMsg: next && next.classList.contains('has-sec') ? next : null });
    } else if (el.classList.contains('assistant')) {
      turns.push({ startEl: el, endEl: el, secMsg: el.classList.contains('has-sec') ? el : null });
    } else {
      turns.push({ startEl: el, endEl: el, secMsg: null });
    }
  }
  return turns;
}

function pinPaneSectionMsg(pane, msgEl, scrollTop) {
  if (!pane || !msgEl) return;
  const pb = pane.querySelector(':scope > .pb');
  pane.__secPinMid = msgEl.dataset.mid;
  pane.__secPinTop = scrollTop;
  pane.__secPinTurns = pb ? paneTurns(pb).length : 0;
}

function pickPaneSectionMsg(pe) {
  const pb = pe && pe.querySelector(':scope > .pb');
  if (!pb) return null;
  const turns = paneTurns(pb);
  if (!turns.length) return null;

  if (pe.__secPinMid) {
    const pinnedTurn = turns.find((t) => t.secMsg && t.secMsg.dataset.mid === pe.__secPinMid);
    const sameScroll = pe.__secJumping || (pe.__secPinTop != null && Math.abs(pb.scrollTop - pe.__secPinTop) <= 4);
    if (pinnedTurn && sameScroll && pe.__secPinTurns === turns.length) return pinnedTurn.secMsg;
    pe.__secPinMid = null;
    pe.__secPinTop = null;
    pe.__secPinTurns = 0;
  }

  const sr = pb.getBoundingClientRect();
  if (sr.height <= 0) return turns[turns.length - 1].secMsg;

  const last = turns[turns.length - 1];
  const atBottom = pb.scrollHeight > pb.clientHeight + 20 && pb.scrollTop + pb.clientHeight >= pb.scrollHeight - 8;
  if (atBottom && last.startEl.getBoundingClientRect().top < sr.bottom - 24) {
    return last.secMsg;
  }

  let best = turns[0], bestVis = -1;
  for (const t of turns) {
    const top = t.startEl.getBoundingClientRect().top;
    const bot = t.endEl.getBoundingClientRect().bottom;
    const vis = Math.max(0, Math.min(sr.bottom, bot) - Math.max(sr.top, top));
    if (vis > bestVis || (vis === bestVis && vis > 0)) {
      bestVis = vis;
      best = t;
    }
  }
  return best.secMsg;
}

export function syncPaneSideOutline(pe, scrollOnly = false) {
  if (!pe || !pe.classList.contains('pane') || pe.classList.contains('docpane') || pe.classList.contains('wikipane')) return;
  const pb = pe.querySelector(':scope > .pb');
  if (!pb) return;
  const hasAnySec = !!pb.querySelector(':scope > .msgs > .msg.has-sec');
  const hidden = isSecHidden();

  pe.classList.toggle('has-sec', hasAnySec);
  pe.classList.toggle('sec-off', hidden);
  const pbtn = pe.querySelector(':scope > .ph .psec');
  if (pbtn) {
    pbtn.title = hidden ? 'Show outline' : 'Hide outline';
    pbtn.setAttribute('aria-pressed', String(!hidden));
  }

  if (!hasAnySec || hidden) {
    pe.classList.remove('sec-dock-right', 'sec-dock-left', 'sec-mini');
    const old = pb.querySelector(':scope > .sec-side');
    if (old) old.remove();
    return;
  }

  const msg = pickPaneSectionMsg(pe);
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
      return mid ? pb.querySelector(`:scope > .msgs > .msg[data-mid="${CSS.escape(mid)}"]`) : null;
    }, { isSide: true });
  }
  side.classList.toggle('mini', mini);
  side.classList.toggle('sec-empty', !msg);

  if (!msg) {
    const needBuild = side.dataset.mid !== '' || side.dataset.hcount !== '0' || side.dataset.mode !== modeKey;
    if (scrollOnly && !needBuild) return;
    side.dataset.mid = '';
    side.dataset.hcount = '0';
    side.dataset.mode = modeKey;
    side.dataset.activeH = '';
    hideRailTip();
    if (mini) {
      const expIco = dock === 'left' ? ic('ar') : ic('al');
      side.style.removeProperty('--secw');
      side.innerHTML = `<button type="button" class="ib sec-rb sec-rexp" data-secp="expand" title="Expand outline">${expIco}</button>`
        + `<div class="sec-ticks sec-ticks-empty" title="No sections in this reply"><span class="sec-tempty" aria-hidden="true"></span></div>`
        + `<button type="button" class="ib sec-rb sec-rhide" data-secp="hide" title="Hide outline">${ic('x')}</button>`;
      return;
    }
    const flipTip = dock === 'left' ? 'Move outline to right side' : 'Move outline to left side';
    const colIco = dock === 'left' ? ic('al') : ic('ar');
    side.innerHTML = `<div class="sec-sgrip" title="Drag to resize outline (double-click to reset)"></div>`
      + `<div class="sec-side-hd"><span class="sec-pop-t">Outline</span><span class="sec-side-acts"><button type="button" class="ib sec-sb" data-secp="mini" title="Collapse to side strip">${colIco}</button><button type="button" class="ib sec-sb" data-secp="flip" title="${flipTip}">${ic('swap')}</button><button type="button" class="ib sec-sb" data-secp="hide" title="Hide outline">${ic('x')}</button></span></div>`
      + `<div class="sec-side-empty">No sections in this reply</div>`;
    const sw = savedSideWidth();
    if (sw) side.style.setProperty('--secw', `${sw}px`);
    wireSideGrip(side.querySelector('.sec-sgrip'), side, pb);
    return;
  }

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
      + `<div class="sec-side-ctl"><button type="button" class="sec-fold" data-secp="fold">Fold all</button><button type="button" class="sec-fold" data-secp="tree"${anyNested ? '' : ' hidden'}>All levels</button></div>`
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
  pop.innerHTML = `<div class="sec-pop-hd"><span class="sec-pop-t">Outline <small>${hs.length}</small></span><span class="sec-pop-acts"><button type="button" class="sec-fold" data-secp="tree"${anyNested ? '' : ' hidden'}>All levels</button></span></div>`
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
  if (inp && !matchMedia('(hover: none), (pointer: coarse)').matches) inp.focus({ preventScroll: true });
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

// ---------- Persistent question & section marks (m.marks, synced; header .pmk button + #marksPop) ----------
function syncMsgElMarks(el, m) {
  if (!el || !m) return;
  if (m.role === 'user') {
    const on = isMarked(m, 'q');
    el.classList.toggle('msg-marked', on);
    const btn = el.querySelector(':scope > .uact [data-act="markmsg"]');
    if (btn) {
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', String(on));
      btn.title = on ? 'Remove mark' : 'Mark this question';
    }
    return;
  }
  if (el.classList.contains('has-sec')) {
    const body = el.querySelector(':scope > .body');
    if (body) {
      directHeadings(body).forEach((h, i) => syncHeadingMarkBtn(h, i, isMarked(m, i)));
    }
    refreshOutlinesForMsg(el);
  }
}

export function syncMsgMarks(m) {
  if (!m) return;
  const nextKey = app.msgKey ? app.msgKey(m) : null;
  const seen = new Set();
  for (const cache of [msgCache, cvMsgCache]) {
    const hit = cache.get(m.id);
    if (!hit || !hit.el) continue;
    syncMsgElMarks(hit.el, m);
    if (nextKey != null) hit.key = nextKey;
    seen.add(hit.el);
  }
  document.querySelectorAll(`.msg[data-mid="${CSS.escape(m.id)}"]`).forEach((el) => {
    if (seen.has(el)) return;
    syncMsgElMarks(el, m);
  });
}

export function toggleMark(mid, key, opts) {
  const m = state.conv && state.conv.msgs ? state.conv.msgs[mid] : null;
  if (!m || m.pending) return false;
  const k = String(key);
  const exists = !!(m.marks && typeof m.marks === 'object' && m.marks[k]);
  if (!exists) {
    if (m.role === 'user') {
      if (k !== 'q') return false;
    } else if (m.role === 'assistant') {
      if (!/^\d+$/.test(k)) return false;
    } else {
      return false;
    }
  }
  const conv0 = state.conv;
  let on;
  if (exists) {
    delete m.marks[k];
    if (!Object.keys(m.marks).length) delete m.marks;
    on = false;
  } else {
    if (!m.marks || typeof m.marks !== 'object') m.marks = {};
    m.marks[k] = true;
    on = true;
  }
  syncMsgMarks(m);
  syncMarksButton(m.thread);
  invalidate('map');
  app.save();
  if (!on && opts && opts.undo && app.toast) {
    app.toast('Mark removed.', {
      label: 'Undo',
      fn: () => {
        if (state.conv !== conv0) return;
        const msg = conv0.msgs && conv0.msgs[mid];
        if (!msg || (msg.marks && msg.marks[k])) return;
        toggleMark(mid, k);
      },
    });
  }
  return on;
}

export function countThreadMarks(tid, c = state.conv) {
  const order = c && c.order && c.order[tid];
  if (!order || !order.length) return 0;
  let n = 0;
  for (const mid of order) {
    const m = c.msgs && c.msgs[mid];
    if (!m || m.pending || !m.marks || typeof m.marks !== 'object') continue;
    for (const v of Object.values(m.marks)) if (v) n++;
  }
  return n;
}

export function countConvMarks(c = state.conv) {
  if (!c || !c.threads) return { branches: 0, sections: 0, doc: 0, total: 0 };
  let branches = 0, sections = 0;
  for (const t of Object.values(c.threads)) {
    if (!t || hiddenNow(t.id)) continue;
    if (t.parent && t.marked) branches++;
    sections += countThreadMarks(t.id, c);
  }
  const doc = readDocMarks(c.doc).length;
  return { branches, sections, doc, total: branches + sections + doc };
}

export function collectThreadMarks(tid, host) {
  const c = state.conv;
  const order = c && c.order && c.order[tid];
  if (!order || !order.length) return [];
  const items = [];
  let turnNum = 0;
  let lastQ = '';
  let curTurnId = '';
  for (const mid of order) {
    const m = c.msgs && c.msgs[mid];
    if (!m) continue;
    if (m.role === 'user') {
      turnNum++;
      curTurnId = m.id;
      lastQ = trunc(m.content || '', 72);
      if (m.marks && typeof m.marks === 'object' && m.marks.q) {
        items.push({
          mid, key: 'q', turnId: curTurnId, turnNum, isQ: true,
          label: trunc(m.content || '', 140) || 'Question', qSnip: '',
        });
      }
      continue;
    }
    if (m.role === 'note') {
      turnNum++;
      curTurnId = '';
      lastQ = '';
      continue;
    }
    if (m.role !== 'assistant' || m.pending) continue;
    if (!curTurnId) {
      turnNum++;
      curTurnId = m.id;
    }
    const turnId = curTurnId;
    const prevQ = lastQ;
    curTurnId = '';
    lastQ = '';
    if (!m.marks || typeof m.marks !== 'object') continue;
    const keys = Object.keys(m.marks).filter((k) => m.marks[k]);
    if (!keys.length) continue;
    keys.sort((a, b) => {
      if (a === 'reply') return -1;
      if (b === 'reply') return 1;
      return Number(a) - Number(b);
    });
    const el = (host && host.querySelector(`.msg[data-mid="${CSS.escape(mid)}"]`))
      || (msgCache.get(mid) && msgCache.get(mid).el)
      || (cvMsgCache.get(mid) && cvMsgCache.get(mid).el)
      || null;
    const body = el && el.querySelector(':scope > .body');
    const hs = body ? directHeadings(body) : [];
    const mdHs = hs.length ? null : markdownHeadingLabels(m.content || '');
    for (const k of keys) {
      if (k === 'reply') {
        const label = trunc(plain(m.content || ''), 140) || prevQ || 'Marked reply';
        items.push({ mid, key: 'reply', turnId, turnNum, isQ: false, label, qSnip: prevQ });
      } else if (/^\d+$/.test(k)) {
        const idx = Number(k);
        if (hs.length && idx >= hs.length) continue;
        const label = (hs[idx] && headingLabel(hs[idx])) || (mdHs && mdHs[idx]) || `Section ${idx + 1}`;
        items.push({ mid, key: k, turnId, turnNum, isQ: false, label, qSnip: prevQ });
      }
    }
  }
  return items;
}

// Vertical #marksPop popover for thread marks
let marksPop = null, marksPopHost = null, marksPopAnchor = null;

function fillMarksBtn(host, tid) {
  const btn = host && host.querySelector('.pmk');
  if (!btn) return;
  const n = collectThreadMarks(tid, host).length;
  if (!n) {
    btn.classList.remove('show', 'open');
    btn.innerHTML = '';
    btn.setAttribute('aria-expanded', 'false');
    if (marksPop && marksPop.classList.contains('open') && marksPopHost === host) closeMarksPop();
    return;
  }
  btn.innerHTML = `<span class="pmk-ico">${ic('mark')}</span><span class="pmk-n">${n}</span>`;
  btn.title = `${n} mark${n === 1 ? '' : 's'} in this thread`;
  btn.setAttribute('aria-label', `${n} mark${n === 1 ? '' : 's'} in this thread`);
  btn.classList.add('show');
  if (marksPop && marksPop.classList.contains('open') && marksPopHost === host) {
    renderMarksPopContent();
  }
}

export function syncMarksButton(tid) {
  if (!tid || tid === 'doc' || tid === 'wiki' || tid === 'wiki-chat' || tid === 'slot') return;
  const pe = paneEls.get(tid);
  if (pe) fillMarksBtn(pe, tid);
  const card = document.querySelector(`#cv .cnode.exp[data-ctid="${CSS.escape(tid)}"]`);
  if (card) fillMarksBtn(card, tid);
}

function renderMarksPopContent() {
  if (!marksPop || !marksPopHost) return;
  const tid = marksPopHost.dataset.tid || marksPopHost.dataset.ctid;
  const items = collectThreadMarks(tid, marksPopHost);
  if (!items.length) {
    closeMarksPop();
    return;
  }
  const multiTurn = new Set(items.map((it) => it.turnId)).size > 1;
  const headHtml = `<div class="mkp-head"><span class="mkp-title">${ic('mark')}<span>Marks</span><small>${items.length}</small></span></div>`;
  const hasMixed = items.some((it) => it.isQ) && items.some((it) => !it.isQ);
  const parts = [];
  let prevTurn = null;
  for (const it of items) {
    if (multiTurn && prevTurn && prevTurn !== it.turnId) {
      parts.push('<div class="mkp-sep" aria-hidden="true"></div>');
    }
    prevTurn = it.turnId;
    let sub = '';
    if (multiTurn) {
      sub = it.isQ
        ? `Turn ${it.turnNum} · Question`
        : (it.qSnip ? `Turn ${it.turnNum} · ${it.qSnip}` : `Turn ${it.turnNum}`);
    } else if (hasMixed && it.isQ) {
      sub = 'Question';
    }
    parts.push(
      `<div class="mkp-row${it.isQ ? ' q' : ''}" data-mkmid="${esc(it.mid)}" data-mkkey="${esc(it.key)}">`
      + `<button type="button" class="mkp-go" role="menuitem" data-mkact="go"><span class="mkp-ico">${ic('mark')}</span><span class="mkp-txt"><span class="mkp-lbl">${esc(it.label)}</span>${sub ? `<span class="mkp-sub">${esc(sub)}</span>` : ''}</span></button>`
      + `<button type="button" class="mkp-x" data-mkact="rm" aria-label="Remove mark" title="Remove mark">${ic('x')}</button>`
      + `</div>`
    );
  }
  marksPop.innerHTML = headHtml + `<div class="mkp-list">${parts.join('')}</div>`;
}

function ensureMarksPop() {
  if (marksPop) return marksPop;
  marksPop = document.createElement('div');
  marksPop.id = 'marksPop';
  marksPop.className = 'marks-pop';
  marksPop.setAttribute('role', 'menu');
  marksPop.setAttribute('aria-label', 'Marks in this thread');
  document.body.appendChild(marksPop);
  marksPop.addEventListener('click', (e) => {
    if (!marksPopHost) return;
    const btn = e.target.closest('[data-mkact]');
    if (!btn) return;
    e.stopPropagation();
    const a = btn.dataset.mkact;
    const host = marksPopHost;
    const row = btn.closest('.mkp-row[data-mkmid]');
    if (!row) return;
    if (a === 'rm') {
      toggleMark(row.dataset.mkmid, row.dataset.mkkey, { undo: true });
    } else if (a === 'go') {
      const mid = row.dataset.mkmid;
      const key = row.dataset.mkkey;
      closeMarksPop();
      jumpToMark(host, mid, key);
    }
  });
  return marksPop;
}

export function openMarksPop(host, anchorBtn) {
  if (!host || !anchorBtn) return;
  if (marksPop && marksPop.classList.contains('open') && marksPopHost === host) {
    closeMarksPop();
    return;
  }
  closeJumpPop();
  closeMarksPop();
  const tid = host.dataset.tid || host.dataset.ctid;
  if (!tid || !collectThreadMarks(tid, host).length) return;
  const pop = ensureMarksPop();
  marksPopHost = host;
  marksPopAnchor = anchorBtn;
  anchorBtn.setAttribute('aria-expanded', 'true');
  anchorBtn.classList.add('open');
  renderMarksPopContent();
  pop.classList.add('open');

  const r = anchorBtn.getBoundingClientRect();
  const w = Math.min(320, Math.max(250, innerWidth - 16));
  pop.style.width = w + 'px';
  const left = Math.max(8, Math.min(innerWidth - w - 8, r.left));
  const below = innerHeight - r.bottom - 12;
  const above = r.top - 12;
  const openBelow = below >= 200 || below >= above;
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
}

export function closeMarksPop() {
  if (!marksPop || !marksPop.classList.contains('open')) return false;
  marksPop.classList.remove('open');
  if (marksPopAnchor) {
    marksPopAnchor.setAttribute('aria-expanded', 'false');
    marksPopAnchor.classList.remove('open');
  }
  marksPopHost = null;
  marksPopAnchor = null;
  return true;
}

document.addEventListener('pointerdown', (e) => {
  if (!marksPop || !marksPop.classList.contains('open')) return;
  if (marksPop.contains(e.target) || (marksPopAnchor && marksPopAnchor.contains(e.target))) return;
  closeMarksPop();
}, true);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && marksPop && marksPop.classList.contains('open')) {
    e.stopPropagation();
    e.preventDefault();
    closeMarksPop();
  }
}, true);

export function jumpToMark(host, mid, key) {
  if (!host || !mid) return;
  const msgEl = host.querySelector(`.msg[data-mid="${CSS.escape(mid)}"]`);
  if (!msgEl) return;
  if (/^\d+$/.test(String(key))) {
    const body = msgEl.querySelector(':scope > .body');
    const hs = directHeadings(body);
    const h = hs[Number(key)];
    if (h) {
      jumpToHeading(msgEl, h);
      return;
    }
  }
  const scroller = scrollerOf(msgEl);
  if (!scroller) return;
  const pane = msgEl.closest('.pane');
  if (pane) app.rememberSpot(pane, true);
  const card = msgEl.closest('.cnode');
  const scale = card ? app.contentScale(card) : 1;
  const mr = msgEl.getBoundingClientRect(), sr = scroller.getBoundingClientRect();
  const delta = (mr.top - sr.top - 12) / scale;
  app.jumpScrollBy(scroller, { top: delta, behavior: 'smooth' });
  msgEl.classList.remove('mk-flash');
  void msgEl.offsetWidth;
  msgEl.classList.add('mk-flash');
}

// ---------- Thread Jump Popover (#jumpPop): quick jumps + flat per-turn list with ribbon counts ----------
let jumpPop = null, jumpPopPane = null, jumpPopAnchor = null, jumpTurnsCollapsed = false;
const jumpExpandedTurns = new Set();

function countMsgMarks(m) {
  if (!m || !m.marks || typeof m.marks !== 'object') return 0;
  return Object.values(m.marks).filter(Boolean).length;
}

function collectThreadTurns(tid) {
  const c = state.conv;
  const order = c && c.order && c.order[tid];
  if (!order || !order.length) return [];
  const turns = [];
  for (let i = 0; i < order.length; i++) {
    const m = c.msgs && c.msgs[order[i]];
    if (!m) continue;
    if (m.role === 'user') {
      const next = i + 1 < order.length ? c.msgs && c.msgs[order[i + 1]] : null;
      const reply = next && next.role === 'assistant' ? next : null;
      if (reply) i++;
      const qTxt = trunc(m.content || '', 360);
      const rTxt = reply ? trunc(plain(reply.content || ''), 360) : '';
      turns.push({
        targetMid: m.id,
        replyMid: reply ? reply.id : null,
        label: qTxt || rTxt || 'Question',
        isNote: false,
        markCount: countMsgMarks(m) + (reply ? countMsgMarks(reply) : 0),
      });
    } else if (m.role === 'assistant') {
      turns.push({
        targetMid: m.id,
        replyMid: m.id,
        label: trunc(plain(m.content || ''), 360) || 'Reply',
        isNote: false,
        markCount: countMsgMarks(m),
      });
    } else if (m.role === 'note') {
      turns.push({
        targetMid: m.id,
        replyMid: null,
        label: 'Takeaway: ' + (trunc(plain(m.content || ''), 320) || 'Note'),
        isNote: true,
        markCount: 0,
      });
    }
  }
  return turns;
}

function activeTurnIdx(pane, turns) {
  const pb = pane && pane.querySelector(':scope > .pb');
  if (!pb || !turns.length) return -1;
  const sr = pb.getBoundingClientRect();
  const cut = sr.top + sr.height * 0.35;
  let active = 0;
  for (let i = 0; i < turns.length; i++) {
    const el = pb.querySelector(`.msg[data-mid="${CSS.escape(turns[i].targetMid)}"]`);
    if (!el) continue;
    const r = el.getBoundingClientRect();
    if (r.top <= cut) active = i;
    else break;
  }
  return active;
}

function syncJumpTurnOverflow() {
  if (!jumpPop || !jumpPop.classList.contains('open')) return;
  jumpPop.querySelectorAll('.jp-trow').forEach((row) => {
    if (row.classList.contains('exp')) {
      row.classList.add('can-exp');
      return;
    }
    const lbl = row.querySelector('.jp-lbl');
    if (!lbl) return;
    row.classList.toggle('can-exp', lbl.scrollHeight > lbl.clientHeight + 1);
  });
}

function renderJumpPopContent() {
  if (!jumpPop || !jumpPopPane) return;
  const tid = jumpPopPane.dataset.tid;
  const pb = jumpPopPane.querySelector(':scope > .pb');
  const scrolled = jumpPopPane.classList.contains('scrolled') || (pb && pb.scrollTop > 100);
  const away = jumpPopPane.classList.contains('away') || (pb && pb.scrollHeight - pb.scrollTop - pb.clientHeight > 100);
  const hasMsgs = !!(pb && pb.querySelector('.msgs > .msg'));
  const turns = collectThreadTurns(tid);
  const activeIdx = activeTurnIdx(jumpPopPane, turns);
  const totalMarks = turns.reduce((acc, t) => acc + t.markCount, 0);

  const quickHtml = `<div class="jp-quick">`
    + `<button type="button" class="jpi" role="menuitem" data-jact="jtop"${scrolled ? '' : ' disabled'}>${ic('jtop')}<span class="jpt"><b>Top</b><span>Beginning of this thread</span></span></button>`
    + `<button type="button" class="jpi" role="menuitem" data-jact="jlast"${hasMsgs && away ? '' : ' disabled'}>${ic('jlast')}<span class="jpt"><b>Latest reply</b><span>Start of the newest answer</span></span></button>`
    + `<button type="button" class="jpi" role="menuitem" data-jact="jend"${away ? '' : ' disabled'}>${ic('jend')}<span class="jpt"><b>Bottom</b><span>End of this thread</span></span></button>`
    + `</div>`;

  let turnsHtml = '';
  if (turns.length) {
    const smk = totalMarks ? `<span class="jp-smk" title="${totalMarks} mark${totalMarks === 1 ? '' : 's'} in this thread">${ic('mark')}${totalMarks}</span>` : '';
    const rows = turns.map((t, idx) => {
      const mk = t.markCount
        ? `<span class="jp-mk" title="${t.markCount} mark${t.markCount === 1 ? '' : 's'}">${ic('mark')}${t.markCount > 1 ? `<em>${t.markCount}</em>` : ''}</span>`
        : '';
      const isExp = jumpExpandedTurns.has(t.targetMid);
      return `<div class="jp-trow${idx === activeIdx ? ' cur' : ''}${t.markCount ? ' marked' : ''}${t.isNote ? ' note' : ''}${isExp ? ' exp can-exp' : ''}">`
        + `<button type="button" class="jp-turn" role="menuitem" data-jmid="${esc(t.targetMid)}"><span class="jp-num">${idx + 1}</span><span class="jp-lbl">${esc(t.label)}</span>${mk}</button>`
        + `<button type="button" class="jp-texp" data-jexp="${esc(t.targetMid)}" aria-expanded="${isExp}" aria-label="${isExp ? 'Show less' : 'Show more'}" title="${isExp ? 'Show less' : 'Show more'}">${ic('chev')}</button>`
        + `</div>`;
    }).join('');
    turnsHtml = `<div class="jp-sec${jumpTurnsCollapsed ? ' folded' : ''}">`
      + `<button type="button" class="jp-stog" data-jp-fold aria-expanded="${!jumpTurnsCollapsed}"><span class="jp-chev">${ic('chev')}</span><span class="jp-st">Turns <small>${turns.length}</small></span>${smk}</button>`
      + `<div class="jp-list">${rows}</div>`
      + `</div>`;
  }
  jumpPop.innerHTML = quickHtml + turnsHtml;
  syncJumpTurnOverflow();
}

function ensureJumpPop() {
  if (jumpPop) return jumpPop;
  jumpPop = document.createElement('div');
  jumpPop.id = 'jumpPop';
  jumpPop.className = 'jump-pop';
  jumpPop.setAttribute('role', 'menu');
  jumpPop.setAttribute('aria-label', 'Jump within thread');
  document.body.appendChild(jumpPop);
  jumpPop.addEventListener('click', (e) => {
    if (!jumpPopPane) return;
    const expBtn = e.target.closest('[data-jexp]');
    if (expBtn) {
      e.stopPropagation();
      const mid = expBtn.dataset.jexp;
      const row = expBtn.closest('.jp-trow');
      if (jumpExpandedTurns.has(mid)) jumpExpandedTurns.delete(mid);
      else jumpExpandedTurns.add(mid);
      const isExp = jumpExpandedTurns.has(mid);
      if (row) {
        row.classList.toggle('exp', isExp);
        row.classList.add('can-exp');
      }
      expBtn.setAttribute('aria-expanded', String(isExp));
      expBtn.setAttribute('aria-label', isExp ? 'Show less' : 'Show more');
      expBtn.title = isExp ? 'Show less' : 'Show more';
      return;
    }
    const fold = e.target.closest('[data-jp-fold]');
    if (fold) {
      e.stopPropagation();
      jumpTurnsCollapsed = !jumpTurnsCollapsed;
      renderJumpPopContent();
      return;
    }
    const jact = e.target.closest('[data-jact]');
    if (jact && !jact.disabled) {
      const pane = jumpPopPane;
      const pb = pane.querySelector(':scope > .pb');
      const a = jact.dataset.jact;
      closeJumpPop();
      if (!pb) return;
      if (a === 'jtop') {
        app.rememberSpot(pane, true);
        app.jumpScrollTo(pb, { top: 0, behavior: 'smooth' });
      } else if (a === 'jend') {
        app.rememberSpot(pane, true);
        app.jumpScrollTo(pb, { top: pb.scrollHeight, behavior: 'smooth' });
      } else if (a === 'jlast') {
        const ms = pane.querySelectorAll('.msgs > .msg');
        let m = ms[ms.length - 1];
        if (m && m.classList.contains('assistant') && ms.length > 1 && ms[ms.length - 2].classList.contains('user')) m = ms[ms.length - 2];
        if (m) {
          app.rememberSpot(pane, true);
          app.jumpScrollTo(pb, { top: pb.scrollTop + m.getBoundingClientRect().top - pb.getBoundingClientRect().top - 12, behavior: 'smooth' });
        }
      }
      return;
    }
    const turn = e.target.closest('[data-jmid]');
    if (turn) {
      const pane = jumpPopPane;
      const mid = turn.dataset.jmid;
      closeJumpPop();
      const pb = pane.querySelector(':scope > .pb');
      const el = pb && pb.querySelector(`.msg[data-mid="${CSS.escape(mid)}"]`);
      if (el && pb) {
        app.rememberSpot(pane, true);
        app.jumpScrollTo(pb, { top: pb.scrollTop + el.getBoundingClientRect().top - pb.getBoundingClientRect().top - 12, behavior: 'smooth' });
        el.classList.remove('mk-flash');
        void el.offsetWidth;
        el.classList.add('mk-flash');
      }
    }
  });
  return jumpPop;
}

export function openJumpPop(pane, anchorBtn) {
  if (!pane || !anchorBtn) return;
  if (jumpPop && jumpPop.classList.contains('open') && jumpPopPane === pane) {
    closeJumpPop();
    return;
  }
  closeMarksPop();
  closeJumpPop();
  const pop = ensureJumpPop();
  jumpPopPane = pane;
  jumpPopAnchor = anchorBtn;
  anchorBtn.setAttribute('aria-expanded', 'true');
  anchorBtn.classList.add('open');
  renderJumpPopContent();
  pop.classList.add('open');

  const r = anchorBtn.getBoundingClientRect();
  const w = Math.min(310, Math.max(250, innerWidth - 16));
  pop.style.width = w + 'px';
  const left = Math.max(8, Math.min(innerWidth - w - 8, r.left));
  const below = innerHeight - r.bottom - 12;
  const above = r.top - 12;
  const openBelow = below >= 220 || below >= above;
  const maxH = Math.max(160, Math.min(460, (openBelow ? below : above) - 4));
  pop.style.left = left + 'px';
  pop.style.maxHeight = maxH + 'px';
  if (openBelow) {
    pop.style.top = (r.bottom + 4) + 'px';
    pop.style.bottom = '';
  } else {
    pop.style.top = '';
    pop.style.bottom = (innerHeight - r.top + 4) + 'px';
  }
  syncJumpTurnOverflow();
  const curEl = pop.querySelector('.jp-trow.cur');
  if (curEl) requestAnimationFrame(() => curEl.scrollIntoView({ block: 'nearest' }));
}

export function closeJumpPop() {
  if (!jumpPop || !jumpPop.classList.contains('open')) return false;
  jumpPop.classList.remove('open');
  jumpExpandedTurns.clear();
  if (jumpPopAnchor) {
    jumpPopAnchor.setAttribute('aria-expanded', 'false');
    jumpPopAnchor.classList.remove('open');
  }
  jumpPopPane = null;
  jumpPopAnchor = null;
  return true;
}

document.addEventListener('pointerdown', (e) => {
  if (!jumpPop || !jumpPop.classList.contains('open')) return;
  if (jumpPop.contains(e.target) || (jumpPopAnchor && jumpPopAnchor.contains(e.target))) return;
  closeJumpPop();
}, true);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && jumpPop && jumpPop.classList.contains('open')) {
    e.stopPropagation();
    e.preventDefault();
    closeJumpPop();
  }
}, true);
