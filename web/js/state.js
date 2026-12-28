// Shared client state, constants, DOM/icon/thread helpers, and cross-module action registry.
// Imported by every UI subsystem under web/js/ so modules stay decoupled without large callback bags.
import {
  defaultSysOf, sysPromptOf, convSkillsOf, skillsPromptOf, folderMetaOf, folderPreambleOf, folderSourcesOf, fullSysOf,
} from './context.js';

/* ---------- constants & icons ---------- */
export const PALETTE = ['#d9774b', '#3f8fd2', '#3fa077', '#9d6ad6', '#cc9a2e', '#d65a8a', '#2a9ea3', '#7f8f36'];
export const qid = (v) => CSS.escape(String(v));
export const STARTERS = [
  'How does self-attention in transformers work?',
  'Explain the Raft consensus algorithm',
  'What is a Fourier transform, intuitively?',
  'How does a B-tree index speed up queries?',
];
// Shown until the server's own model list (/api/models) arrives
export const MODELS = [
  ['auto', 'Auto'],
  ['claude-opus-5-5', 'Opus 5.5'],
  ['claude-sonnet-5-5', 'Sonnet 5.5'],
  ['claude-haiku-5-5', 'Haiku 5.5'],
  ['claude-fable-5-2', 'Fable 5.2'],
];
export const EFFORTS = [['auto', 'Auto'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['xhigh', 'XHigh'], ['max', 'Max']];
export const DEFAULT_EFFORTS = ['low', 'medium', 'high'];
export const effortLabel = (e) => {
  if (e === 'auto') return 'auto effort';
  const found = EFFORTS.find((x) => x[0] === e);
  return (found ? found[1] : String(e || '').replace(/^./, (c) => c.toUpperCase())) + ' effort';
};

export { I, ic } from './icons.js';
export const $ = (s, r = document) => r.querySelector(s);
export const rid = () => Math.random().toString(36).slice(2, 10);

export function memoSet(map, k, v, max, onEvict) {
  if (map.has(k)) map.delete(k);
  map.set(k, v);
  while (map.size > max) {
    const fk = map.keys().next().value;
    const fv = map.get(fk);
    map.delete(fk);
    onEvict && onEvict(fv, fk);
  }
}

/* ---------- settings & prompts ---------- */
export const settings = { model: 'auto', effort: 'auto', web: false, theme: 'system', pdf: 'original', wires: true };
try { Object.assign(settings, JSON.parse(localStorage.getItem('sq:settings') || '{}')); } catch (e) {}
export function saveSettings() {
  try { localStorage.setItem('sq:settings', JSON.stringify(settings)); } catch (e) {}
}

export const CUSTOM = { prompts: {}, skills: new Map() };
export const defaultSys = () => defaultSysOf(CUSTOM, PROMPTS);
export const sysPrompt = (c) => sysPromptOf(c, CUSTOM, PROMPTS);
export const fullSys = (c) => fullSysOf(c, CUSTOM, PROMPTS);
export const quickList = () => (CUSTOM.prompts.quick && CUSTOM.prompts.quick.length ? CUSTOM.prompts.quick : PROMPTS.quick);
export const convSkills = (c) => convSkillsOf(c, CUSTOM);
export const skillsPrompt = (c) => skillsPromptOf(c, CUSTOM, PROMPTS);
export const folderMeta = (f) => folderMetaOf(f, CUSTOM);
export const folderPreamble = (c) => folderPreambleOf(c, CUSTOM, PROMPTS);
export const folderSources = (c) => folderSourcesOf(c, CUSTOM);

/* ---------- shared mutable runtime state ---------- */
export const io = { llm: null, store: null, layout: null, index: null, files: null, cards: null, shareSync: null, storage: null, ready: null };
export const modelLabel = (v) => {
  if (!v) return '';
  if (typeof v === 'object') v = v.model || v.id || '';
  const list = (io.llm && io.llm.models()) || MODELS;
  const m = list.find((x) => x[0] === v) || MODELS.find((x) => x[0] === v);
  return m ? m[1] : String(v).replace(/^compat:/, '').replace(/^claude-/, '');
};

export const msgCache = new Map();
export const cvMsgCache = new Map();
export const paneEls = new Map();
export const gutEls = new Map();
export const streaming = new Map();
export const unread = new Set();

export const state = {
  conv: null,
  convList: [],
  convListLoaded: false,
  shareSync: null,
  docState: null,
  mathReady: false,
  popState: null,
  hitSticky: false,
  hitTimer: null,
  dirty: false,
  cvTook: false,
  lastBranch: null,
  modalOk: null,
};

// Cross-module action registry: each subsystem attaches its public hooks here so modules
// can call across boundaries without circular imports or giant callback bags.
export const app = {};

/* ---------- conversation & thread tree helpers ---------- */
export function newConv() {
  return {
    id: 'c' + Date.now().toString(36) + rid().slice(0, 4),
    title: 'New conversation',
    created: Date.now(),
    updated: Date.now(),
    threads: { main: { id: 'main', parent: null, title: 'Main thread', colorIdx: -1 } },
    msgs: {},
    order: { main: [] },
    ui: { open: ['main'], collapsed: [], layout: 'cols', view: 'panes', sizes: {} },
    nextColor: 0,
  };
}

export const T = (id) => state.conv.threads[id];
// A version swap can move the summarized reply. Follow it for navigation; keep the
// recorded fromThread for the historical conversation context and older takeaways.
export const takeawaySource = note => note.upTo ? state.conv.msgs[note.upTo]?.thread : note.fromThread;
export const color = (t) => (t && t.parent ? PALETTE[t.colorIdx % PALETTE.length] : 'var(--faint)');
export function ancestors(tid) {
  const p = [];
  let t = T(tid);
  while (t) { p.unshift(t.id); t = t.parent ? T(t.parent) : null; }
  return p;
}
export function isDesc(a, b) {
  let t = T(a);
  while (t && t.parent) { if (t.parent === b) return true; t = T(t.parent); }
  return false;
}

export const EMPTY_ARR = Object.freeze([]);
let _tidx = null, _tidxQueued = false;
export function resetThreadIdx() { _tidx = null; }
// Markdown footnotes and the sidebar's By place sort use the same coordinates.
function markdownPlace(t) {
  const edge = t.anchorBox?.top;
  if (Number.isFinite(edge?.offset)) return [edge.offset, edge.index + edge.fraction];
  if (Number.isFinite(t.anchorImg?.offset)) return [t.anchorImg.offset, t.anchorImg.y];
  const doc = state.docState;
  return (doc?.key === state.conv.id && doc.textPlaces?.get(t.id)) || [t.anchorRange?.s ?? Infinity, Infinity];
}
export function compareMarkdownPlace(a, b) {
  const [ax, ay] = markdownPlace(a), [bx, by] = markdownPlace(b);
  return ax - bx || ay - by || (a.created || 0) - (b.created || 0) || a.id.localeCompare(b.id);
}
export function threadIdx() {
  const conv = state.conv;
  if (_tidx && _tidx.conv === conv) return _tidx;
  const byParent = new Map(), byAnchor = new Map(), numOf = new Map();
  const all = Object.values(conv.threads).sort((a, b) => (a.created || 0) - (b.created || 0));
  for (const t of all) {
    if (t.parent != null) {
      let l = byParent.get(t.parent);
      if (!l) { l = []; byParent.set(t.parent, l); }
      l.push(t);
    }
    if (t.anchorMsg != null) {
      let l = byAnchor.get(t.anchorMsg);
      if (!l) { l = []; byAnchor.set(t.anchorMsg, l); }
      l.push(t);
      numOf.set(t.id, l.length);
    }
  }
  const docBranches = byAnchor.get('DOC');
  if (docBranches && conv.doc && conv.doc.kind !== 'pdf') {
    [...docBranches].sort(compareMarkdownPlace).forEach((t, i) => numOf.set(t.id, i + 1));
  }
  _tidx = { conv, byParent, byAnchor, numOf };
  if (!_tidxQueued) {
    _tidxQueued = true;
    queueMicrotask(() => { _tidx = null; _tidxQueued = false; });
  }
  return _tidx;
}
export const children = (tid) => threadIdx().byParent.get(tid) || EMPTY_ARR;
export const branchesOn = (mid) => threadIdx().byAnchor.get(mid) || EMPTY_ARR;
export function hiddenNow(tid) {
  if (state.conv.ui.showHidden) return false;
  let t = T(tid);
  while (t) { if (t.hidden) return true; t = t.parent ? T(t.parent) : null; }
  return false;
}
export const shownOn = (mid) => branchesOn(mid).filter((t) => !t.alt && !hiddenNow(t.id));
export const branchNum = (t) => threadIdx().numOf.get(t.id) || 0;
export const isCollapsed = (tid) => state.conv.ui.collapsed.includes(tid);
export function noteBranch(tid) {
  if (!state.conv || !tid || tid === 'main' || tid === 'doc') return;
  state.lastBranch = { cid: state.conv.id, tid };
  if (typeof document !== 'undefined') {
    for (const n of document.querySelectorAll('#tree .mnode[data-map], .brpop .mnode[data-map]')) {
      n.classList.toggle('cur', n.dataset.map === tid);
    }
  }
}

export function validDocPos(at) {
  return Array.isArray(at) && (
    (at[0] === 'p' && Number.isFinite(+at[1]) && +at[1] >= 1) ||
    (at[0] === 'o' && Number.isFinite(+at[1]) && +at[1] >= 0)
  );
}
export function compareDocPos(a, b) {
  if (a[0] !== b[0]) return a[0] === 'p' ? -1 : 1;
  if (a[0] === 'p') return (+a[1] - +b[1]) || ((+a[2] || 0) - (+b[2] || 0));
  return +a[1] - +b[1];
}
export function readDocMarks(doc) {
  if (!doc || typeof doc !== 'object') return [];
  const list = [];
  if (doc.marks && typeof doc.marks === 'object' && !Array.isArray(doc.marks)) {
    for (const [id, rec] of Object.entries(doc.marks)) {
      if (!rec || typeof rec !== 'object' || !validDocPos(rec.at)) continue;
      list.push({
        id,
        at: rec.at,
        auto: typeof rec.auto === 'string' ? rec.auto : '',
        label: typeof rec.label === 'string' ? rec.label : '',
        pct: Number.isFinite(rec.pct) ? rec.pct : null,
        created: Number.isFinite(rec.created) ? rec.created : 0,
      });
    }
  }
  if (!list.length && validDocPos(doc.mark)) {
    list.push({ id: 'dm0', at: doc.mark, auto: '', label: '', pct: null, created: 0, legacy: true });
  }
  list.sort((a, b) => compareDocPos(a.at, b.at) || (a.created - b.created) || String(a.id).localeCompare(String(b.id)));
  return list;
}
export function ensureDocMarks(doc) {
  if (!doc || typeof doc !== 'object') return null;
  if (!doc.marks || typeof doc.marks !== 'object' || Array.isArray(doc.marks)) doc.marks = {};
  if (validDocPos(doc.mark)) {
    if (!Object.keys(doc.marks).length) doc.marks.dm0 = { at: doc.mark, created: 0 };
    delete doc.mark;
  }
  return doc.marks;
}
