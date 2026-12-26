// Floating mini-widget drawer: a draggable corner pill that expands into a compact, diagonally
// resizable floating card running any sealed QuickJS widget, fed a read-only `env` snapshot.
// Editing & AI generation reuse the existing Adjust diagram side panel (with document & web tools).
import { runId } from './connectors.js';
import { docPreamble, toolsWantedOf } from './context.js';
import { app, ic, io, rid, settings, state } from './state.js';

const STORE_KEY = 'digress:floatWidgets';
const DOC_TOOL_NAMES = ['search', 'read_pages', 'view_page'];
const CONV_TOOL_NAMES = ['list_branches', 'read_branch', 'search_conversation'];
const WIKI_ONLY_READ_TOOLS = ['wiki_list_pages', 'wiki_read_page'];

const TEMPLATES = [
  {
    id: 'progress',
    label: 'Doc progress bar',
    title: 'Progress',
    src: `// Shows how far along you are in the open document, with optional quick marks.
function init() {
  return { marks: [] };
}

function update(s, ev, env) {
  if (ev.type === 'click' && ev.id === 'mark' && env.doc) {
    const label = env.doc.page ? 'p. ' + env.doc.page : Math.round((env.doc.progress || 0) * 100) + '%';
    if (!s.marks.includes(label)) s.marks.push(label);
    if (s.marks.length > 6) s.marks.shift();
  }
  if (ev.type === 'click' && ev.id === 'clear') s.marks = [];
  return s;
}

function view(s, env) {
  const d = env.doc;
  if (!d) {
    const c = env.conv || {};
    return '<div class="w-col" style="gap:6px">'
      + '<div class="w-row" style="justify-content:space-between;align-items:baseline">'
      + '<strong>' + esc(c.title || 'No document open') + '</strong>'
      + '<span class="w-small w-muted">' + (c.branches || 0) + ' branches</span>'
      + '</div>'
      + '<div class="w-small w-muted">Open a PDF, Markdown file, or article to track reading progress.</div>'
      + '</div>';
  }
  const pct = Math.max(0, Math.min(100, Math.round((d.progress || 0) * 100)));
  const where = d.page && d.pages ? ('p. ' + d.page + ' / ' + d.pages) : (pct + '%');
  const marks = s.marks.length
    ? '<div class="w-row" style="gap:4px;flex-wrap:wrap;margin-top:4px">'
      + s.marks.map((m) => '<span class="w-small w-mono" style="padding:1px 6px;border-radius:99px;border:1px solid var(--line);color:var(--muted)">' + esc(m) + '</span>').join('')
      + '<button data-click="clear" class="w-small" style="margin-left:auto">Clear</button></div>'
    : '';
  return '<div class="w-col" style="gap:6px">'
    + '<div class="w-row" style="justify-content:space-between;align-items:baseline;gap:8px">'
    + '<span class="w-small" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600">' + esc(d.name || 'Document') + '</span>'
    + '<span class="w-small w-mono" style="color:var(--accent);flex:none">' + esc(where) + '</span>'
    + '</div>'
    + '<svg viewBox="0 0 260 12" style="display:block;width:100%">'
    + '<rect x="0" y="2" width="260" height="8" rx="4" style="fill:var(--line)"/>'
    + '<rect x="0" y="2" width="' + Math.max(4, Math.round(2.6 * pct)) + '" height="8" rx="4" style="fill:var(--accent)"/>'
    + '</svg>'
    + '<div class="w-row" style="justify-content:space-between;align-items:center">'
    + '<span class="w-small w-muted">' + pct + '% read · ' + ((env.conv && env.conv.branches) || 0) + ' branches</span>'
    + '<button data-click="mark" class="w-small">+ Mark</button>'
    + '</div>'
    + marks
    + '</div>';
}`,
  },
  {
    id: 'timer',
    label: 'Pomodoro timer',
    title: 'Pomodoro',
    src: `// Pomodoro focus timer (wall-clock accurate even when tucked away).
const MODES = {
  focus: { label: 'Focus', sec: 25 * 60, color: 'var(--accent)' },
  short: { label: 'Short break', sec: 5 * 60, color: 'var(--good)' },
  long:  { label: 'Long break', sec: 15 * 60, color: 'var(--c2)' },
};

function init() {
  return { mode: 'focus', running: false, endAt: null, left: 25 * 60, total: 25 * 60, done: 0, lastSec: 25 * 60 };
}

function tick(s) {
  if (!s.running || !s.endAt) return false;
  const rem = Math.max(0, (s.endAt - Date.now()) / 1000);
  const whole = Math.ceil(rem);
  if (rem <= 0) {
    s.left = 0;
    s.lastSec = 0;
    s.running = false;
    s.endAt = null;
    if (s.mode === 'focus') s.done = (s.done || 0) + 1;
    return s;
  }
  if (whole === s.lastSec) return false;
  s.left = rem;
  s.lastSec = whole;
  return s;
}

function update(s, ev) {
  if (ev.type !== 'click') return s;
  if (ev.id === 'toggle') {
    if (s.running) {
      s.left = s.endAt ? Math.max(0, (s.endAt - Date.now()) / 1000) : s.left;
      s.running = false;
      s.endAt = null;
    } else {
      if (s.left <= 0) s.left = MODES[s.mode].sec;
      s.running = true;
      s.endAt = Date.now() + s.left * 1000;
      s.lastSec = Math.ceil(s.left);
    }
  } else if (ev.id === 'reset') {
    const sec = MODES[s.mode].sec;
    s.running = false;
    s.endAt = null;
    s.total = sec;
    s.left = sec;
    s.lastSec = sec;
  } else if (ev.id.startsWith('mode:')) {
    const m = ev.id.slice(5);
    if (MODES[m]) {
      s.mode = m;
      s.running = false;
      s.endAt = null;
      s.total = MODES[m].sec;
      s.left = MODES[m].sec;
      s.lastSec = MODES[m].sec;
    }
  } else if (ev.id === 'next') {
    const nextMode = s.mode === 'focus' ? ((s.done % 4 === 0 && s.done > 0) ? 'long' : 'short') : 'focus';
    s.mode = nextMode;
    s.total = MODES[nextMode].sec;
    s.left = MODES[nextMode].sec;
    s.lastSec = MODES[nextMode].sec;
    s.running = true;
    s.endAt = Date.now() + s.left * 1000;
  }
  return s;
}

function view(s) {
  const cfg = MODES[s.mode] || MODES.focus;
  const rem = s.running && s.endAt ? Math.max(0, (s.endAt - Date.now()) / 1000) : s.left;
  const shown = Math.ceil(rem);
  const mins = Math.floor(shown / 60);
  const secs = shown % 60;
  const clock = String(mins).padStart(2, '0') + ':' + String(secs).padStart(2, '0');
  const frac = s.total ? Math.max(0, Math.min(1, 1 - rem / s.total)) : 0;
  const r = 46, circ = 2 * Math.PI * r;
  const dash = (circ * frac).toFixed(1);
  const finished = rem <= 0;
  const cycle = s.done % 4;
  const dots = [0, 1, 2, 3].map((i) =>
    '<span style="display:inline-block;width:8px;height:8px;border-radius:99px;background:' + (i < cycle ? 'var(--accent)' : 'var(--line2)') + '"></span>'
  ).join('');
  const modeBtns = ['focus', 'short', 'long'].map((k) => {
    const on = s.mode === k;
    return '<button data-click="mode:' + k + '" class="w-small" style="padding:2px 8px;border-radius:99px;' + (on ? 'border-color:' + MODES[k].color + ';color:' + MODES[k].color + ';font-weight:600' : 'opacity:.75') + '">' + esc(MODES[k].label) + '</button>';
  }).join('');
  return '<div class="w-col" style="gap:10px;align-items:center">'
    + '<div class="w-row" style="gap:4px;justify-content:center;flex-wrap:wrap">' + modeBtns + '</div>'
    + '<svg viewBox="0 0 120 124" style="display:block;width:128px;max-width:100%">'
    + '<path d="M56 14 Q60 6 64 14 M60 14 Q52 10 49 16 M60 14 Q68 10 71 16" style="fill:none;stroke:var(--good);stroke-width:2.4;stroke-linecap:round"/>'
    + '<circle cx="60" cy="68" r="' + r + '" style="fill:var(--panel-2);stroke:var(--line);stroke-width:6"/>'
    + '<circle cx="60" cy="68" r="' + r + '" transform="rotate(-90 60 68)" stroke-dasharray="' + dash + ' ' + circ.toFixed(1) + '" style="fill:none;stroke:' + cfg.color + ';stroke-width:6;stroke-linecap:round"/>'
    + '<text x="60" y="73" text-anchor="middle" style="fill:var(--ink);font:600 22px var(--mono)">' + clock + '</text>'
    + '<text x="60" y="88" text-anchor="middle" style="fill:var(--muted);font:500 9.5px var(--sans)">' + esc(finished ? 'Done!' : s.running ? cfg.label : 'Paused') + '</text>'
    + '</svg>'
    + '<div class="w-row" style="gap:6px;align-items:center">'
    + (finished
      ? '<button data-click="next" style="font-weight:600;border-color:' + cfg.color + ';color:' + cfg.color + '">' + (s.mode === 'focus' ? 'Start break' : 'Back to focus') + '</button>'
      : '<button data-click="toggle" style="font-weight:600;min-width:74px;' + (s.running ? '' : 'border-color:' + cfg.color + ';color:' + cfg.color) + '">' + (s.running ? 'Pause' : 'Start') + '</button>')
    + '<button data-click="reset" class="w-small">Reset</button>'
    + '</div>'
    + '<div class="w-row" style="gap:5px;align-items:center">'
    + dots
    + '<span class="w-small w-muted" style="margin-left:4px">' + (s.done || 0) + ' done</span>'
    + '</div>'
    + '</div>';
}`,
  },
  {
    id: 'blank',
    label: 'Blank custom JS',
    title: 'Custom',
    src: `// Runs sealed in QuickJS. Read env.doc, env.conv, env.view, env.theme.
function init() {
  return { count: 0 };
}

function update(s, ev) {
  if (ev.type === 'click' && ev.id === 'inc') s.count++;
  return s;
}

function view(s) {
  return '<div class="w-row" style="justify-content:space-between;align-items:center">'
    + '<span>Count: <b>' + s.count + '</b></span>'
    + '<button data-click="inc">+1</button>'
    + '</div>';
}`,
  },
];

export function createFloatDrawer({ mountFloating, mountPreview, sweep, setEnv, openSide, closeSide }) {
  let data = loadData();
  let adding = false;
  let mountedId = null;
  let mountedSrc = null;
  let lastConvId = null;
  let lastConvSig = '';
  const drafts = new Map();
  let nextSession = 1;

  const curConv = () => state.conv || null;
  const curConvId = () => (state.conv && state.conv.id) || null;
  const convWidgetSig = (c) => (c && c.floatWidgets ? JSON.stringify(c.floatWidgets) : '');

  function loadData() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
      if (raw && Array.isArray(raw.items)) {
        const pomo = TEMPLATES.find((t) => t.id === 'timer');
        const items = raw.items.filter((x) => x && typeof x.src === 'string').map((x) => {
          const base = pomo && x.src.startsWith('// Simple focus timer. Press Play below') ? { ...x, title: pomo.title, src: pomo.src } : { ...x };
          base.convId = typeof base.convId === 'string' && base.convId ? base.convId : null;
          return base;
        });
        return {
          items,
          activeId: raw.activeId || (items[0] && items[0].id) || null,
          activeByConv: raw.activeByConv && typeof raw.activeByConv === 'object' ? { ...raw.activeByConv } : {},
          open: !!raw.open,
          hidden: !!raw.hidden,
          hiddenByUser: !!raw.hiddenByUser,
          pos: raw.pos && typeof raw.pos.x === 'number' && typeof raw.pos.y === 'number' ? raw.pos : null,
          width: typeof raw.width === 'number' ? raw.width : 310,
          height: typeof raw.height === 'number' ? raw.height : null,
        };
      }
    } catch (_) {}
    const first = TEMPLATES[0];
    return {
      items: [{ id: 'fw-' + rid(), title: first.title, src: first.src, convId: null }],
      activeId: null,
      activeByConv: {},
      open: false,
      hidden: true,
      hiddenByUser: false,
      pos: null,
      width: 310,
      height: null,
    };
  }
  if (!data.activeId && data.items[0]) data.activeId = data.items[0].id;

  function saveData() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(data)); } catch (_) {}
  }

  /* ---------- DOM ---------- */
  const root = document.createElement('div');
  root.id = 'fwRoot';
  root.className = 'fw-root';
  root.innerHTML = `
    <div class="fw-pill" id="fwPill">
      <button type="button" class="fw-pill-main" id="fwPillMain" title="Open floating widgets">
        ${ic('pin')}<span class="fw-pill-label"></span>
      </button>
      <button type="button" class="fw-pill-x" data-fwa="hide" title="Hide floating widgets (bring back in View menu)" aria-label="Hide floating widgets">×</button>
    </div>
    <div class="fw-drawer" id="fwDrawer" hidden>
      <div class="fw-head" id="fwHead">
        <div class="fw-tabs" id="fwTabs"></div>
        <div class="fw-acts">
          <button type="button" class="ib" data-fwa="scope" title="Only in this conversation — click to show in all conversations" aria-label="Toggle widget scope" hidden>${ic('globe')}</button>
          <button type="button" class="ib" data-fwa="edit" title="Edit or ask AI in side panel">${ic('tune')}</button>
          <button type="button" class="ib" data-fwa="tuck" title="Tuck into corner pill">${ic('collapse')}</button>
          <button type="button" class="ib" data-fwa="hide" title="Hide floating widgets (bring back in View menu)">${ic('x')}</button>
        </div>
      </div>
      <div class="fw-add" id="fwAdd" hidden></div>
      <div class="fw-body" id="fwBody">
        <div class="fw-stage" id="fwStage"></div>
      </div>
      <div class="fw-resize" id="fwResize" title="Drag diagonally to resize (double-click to reset)"></div>
    </div>
  `;
  document.body.appendChild(root);

  const pill = root.querySelector('#fwPill');
  const pillMain = root.querySelector('#fwPillMain');
  const pillLabel = root.querySelector('.fw-pill-label');
  const drawer = root.querySelector('#fwDrawer');
  const head = root.querySelector('#fwHead');
  const tabsEl = root.querySelector('#fwTabs');
  const addEl = root.querySelector('#fwAdd');
  const stageEl = root.querySelector('#fwStage');
  const scopeBtn = root.querySelector('[data-fwa=scope]');
  const editBtn = root.querySelector('[data-fwa=edit]');
  const resizeEl = root.querySelector('#fwResize');

  function convWidgetList(c = curConv()) {
    const fw = c && c.floatWidgets;
    if (!fw || typeof fw !== 'object' || !fw.items || typeof fw.items !== 'object') return [];
    const ids = Object.keys(fw.items);
    const ord = (Array.isArray(fw.order) ? fw.order : ids).filter((id) => fw.items[id] && typeof fw.items[id].src === 'string');
    for (const id of ids) if (!ord.includes(id) && fw.items[id] && typeof fw.items[id].src === 'string') ord.push(id);
    return ord.map((id) => ({ id, title: fw.items[id].title || 'Widget', src: fw.items[id].src, local: true }));
  }
  function globalWidgetList() {
    return data.items.filter((x) => !x.convId).map((x) => ({ id: x.id, title: x.title || 'Widget', src: x.src, local: false }));
  }
  function saveConvWidgets(c) {
    if (!c) return;
    if (c.floatWidgets && (!c.floatWidgets.items || !Object.keys(c.floatWidgets.items).length)) delete c.floatWidgets;
    if (c === state.conv) lastConvSig = convWidgetSig(c);
    if (app.save) app.save(c);
  }
  function putConvWidget(c, item, insertIdx = null) {
    if (!c) return;
    if (!c.floatWidgets || typeof c.floatWidgets !== 'object') c.floatWidgets = { items: {}, order: [] };
    if (!c.floatWidgets.items || typeof c.floatWidgets.items !== 'object') c.floatWidgets.items = {};
    if (!Array.isArray(c.floatWidgets.order)) c.floatWidgets.order = Object.keys(c.floatWidgets.items);
    c.floatWidgets.items[item.id] = { id: item.id, title: item.title || 'Widget', src: item.src };
    const idx = c.floatWidgets.order.indexOf(item.id);
    if (idx < 0) {
      if (insertIdx != null && insertIdx >= 0 && insertIdx <= c.floatWidgets.order.length) c.floatWidgets.order.splice(insertIdx, 0, item.id);
      else c.floatWidgets.order.push(item.id);
    }
    saveConvWidgets(c);
  }
  function removeConvWidget(c, id) {
    if (!c || !c.floatWidgets || !c.floatWidgets.items || !c.floatWidgets.items[id]) return -1;
    const ord = Array.isArray(c.floatWidgets.order) ? c.floatWidgets.order : Object.keys(c.floatWidgets.items);
    const idx = ord.indexOf(id);
    delete c.floatWidgets.items[id];
    c.floatWidgets.order = ord.filter((x) => x !== id && !!c.floatWidgets.items[x]);
    saveConvWidgets(c);
    return idx;
  }
  function migrateLegacyConvItems(c) {
    if (!c || !c.id) return false;
    const legacy = data.items.filter((x) => x.convId === c.id);
    if (!legacy.length) return false;
    for (const x of legacy) {
      if (!c.floatWidgets || !c.floatWidgets.items || !c.floatWidgets.items[x.id]) {
        putConvWidget(c, { id: x.id, title: x.title || 'Widget', src: x.src });
      }
    }
    data.items = data.items.filter((x) => x.convId !== c.id);
    saveData();
    return true;
  }

  function visibleItems() {
    return [...convWidgetList(), ...globalWidgetList()];
  }
  function activeItem() {
    const vis = visibleItems();
    if (!vis.length) return null;
    const cid = curConvId();
    if (cid && data.activeByConv && data.activeByConv[cid]) {
      const found = vis.find((x) => x.id === data.activeByConv[cid]);
      if (found) return found;
    }
    const localFirst = vis.find((x) => x.local);
    if (localFirst) return localFirst;
    return vis.find((x) => x.id === data.activeId) || vis[0];
  }
  function setActive(id) {
    data.activeId = id || null;
    const cid = curConvId();
    if (cid) {
      data.activeByConv = data.activeByConv || {};
      if (id) data.activeByConv[cid] = id;
      else delete data.activeByConv[cid];
    }
  }
  function setItemScope(id, makeGlobal) {
    const c = curConv();
    if (makeGlobal) {
      const it = c && c.floatWidgets && c.floatWidgets.items && c.floatWidgets.items[id];
      if (!it) return;
      const copy = { id: it.id, title: it.title || 'Widget', src: it.src, convId: null };
      removeConvWidget(c, id);
      if (!data.items.some((x) => x.id === id)) data.items.push(copy);
      setActive(id);
      saveData();
      render();
      if (app.toast) app.toast(`“${copy.title}” moved to this browser (all conversations)`);
    } else {
      if (!c) return;
      const idx = data.items.findIndex((x) => x.id === id && !x.convId);
      if (idx < 0) return;
      const it = data.items[idx];
      data.items.splice(idx, 1);
      putConvWidget(c, { id: it.id, title: it.title || 'Widget', src: it.src });
      setActive(id);
      saveData();
      render();
      if (app.toast) app.toast(`“${it.title || 'Widget'}” saved with this conversation (syncs & shares)`);
    }
  }

  function applyPos() {
    const w = Math.max(220, Math.min(window.innerWidth - 24, data.width || 310));
    drawer.style.width = w + 'px';
    if (data.height) {
      const maxH = Math.max(140, window.innerHeight - 80);
      drawer.style.height = Math.max(110, Math.min(maxH, data.height)) + 'px';
    } else {
      drawer.style.height = '';
    }
    drawer.classList.toggle('placed', !!data.pos);
    if (data.pos) {
      const pw = pill.offsetWidth || 110;
      const ph = pill.offsetHeight || 30;
      const px = Math.max(8, Math.min(window.innerWidth - pw - 8, data.pos.x));
      const py = Math.max(8, Math.min(window.innerHeight - ph - 8, data.pos.y));
      pill.style.left = px + 'px';
      pill.style.top = py + 'px';
      pill.style.right = 'auto';

      const dh = Math.min(drawer.offsetHeight || 220, window.innerHeight - 16);
      const dx = Math.max(8, Math.min(window.innerWidth - w - 8, data.pos.x));
      const dy = Math.max(8, Math.min(window.innerHeight - dh - 8, data.pos.y));
      drawer.style.left = dx + 'px';
      drawer.style.top = dy + 'px';
      drawer.style.right = 'auto';
    } else {
      pill.style.left = '';
      pill.style.top = '';
      pill.style.right = '';
      drawer.style.left = '';
      drawer.style.top = '';
      drawer.style.right = '';
    }
  }

  function escHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function render() {
    const c = curConv();
    if (c) migrateLegacyConvItems(c);
    root.hidden = !!data.hidden;
    const cid = curConvId();
    lastConvId = cid;
    lastConvSig = convWidgetSig(c);
    const vis = visibleItems();
    const cur = activeItem();
    if (cur && data.activeId !== cur.id) setActive(cur.id);
    pillLabel.textContent = cur ? cur.title : 'Widgets';
    pill.hidden = data.open || data.hidden;
    drawer.hidden = !data.open || data.hidden;
    editBtn.title = cur ? `Edit "${cur.title}" in side panel` : 'Build a widget in side panel';

    if (cur) {
      const global = !cur.local;
      scopeBtn.hidden = false;
      scopeBtn.classList.toggle('on', global);
      scopeBtn.setAttribute('aria-pressed', global ? 'true' : 'false');
      scopeBtn.disabled = global && !cid;
      const tip = global
        ? 'In this browser for all conversations — click to save with this conversation (syncs & shares)'
        : 'Saved with this conversation (syncs & shares) — click to move to this browser for all conversations';
      scopeBtn.title = tip;
      scopeBtn.setAttribute('aria-label', tip);
    } else {
      scopeBtn.hidden = true;
    }

    const localCount = vis.filter((x) => x.local).length;
    const hasGlobal = vis.length > localCount;
    const tabHtml = (it) => {
      const on = cur && it.id === cur.id;
      const global = !it.local;
      const tip = `${it.title || 'Widget'} (${global ? 'this browser · all conversations' : 'saved with this conversation'})`;
      return `<span class="fw-tabw${on ? ' on' : ''}${global ? ' global' : ' local'}"><button type="button" class="fw-tab${on ? ' on' : ''}" data-fwtab="${it.id}" title="${escHtml(tip)}">${global ? `<span class="fw-tab-g" aria-hidden="true">${ic('globe')}</span>` : ''}<span>${escHtml(it.title || 'Widget')}</span></button><button type="button" class="fw-tab-x" data-fwdel="${it.id}" title="Remove ${escHtml(it.title || 'widget')}" aria-label="Remove ${escHtml(it.title || 'widget')}">×</button></span>`;
    };
    const parts = [];
    vis.forEach((it, idx) => {
      if (localCount > 0 && hasGlobal && idx === localCount) parts.push('<span class="fw-tab-sep" aria-hidden="true"></span>');
      parts.push(tabHtml(it));
    });
    tabsEl.innerHTML = parts.join('') + `<button type="button" class="fw-tab fw-tab-add${adding ? ' on' : ''}" data-fwa="add" title="Add a widget">${ic('plus')}</button>`;

    addEl.hidden = !adding;
    if (adding) {
      addEl.innerHTML = `<div class="fw-add-hd">Add a mini-widget</div>`
        + `<button type="button" class="fw-tpl fw-tpl-ai" data-fwa="ainew">${ic('sparkle')}<span>Ask AI to make one…</span></button>`
        + TEMPLATES.map((t) =>
          `<button type="button" class="fw-tpl" data-fwtpl="${t.id}">${escHtml(t.label)}</button>`
        ).join('');
    }

    if (mountedId && !vis.some((x) => x.id === mountedId)) {
      mountedId = null;
      mountedSrc = null;
      stageEl.replaceChildren();
      if (sweep) sweep();
    }

    if (!data.hidden) applyPos();
    if (data.open && !data.hidden) {
      if (cur) {
        if (mountedId !== cur.id || mountedSrc !== cur.src || !stageEl.firstElementChild) {
          mountedId = cur.id;
          mountedSrc = cur.src;
          mountFloating(stageEl, cur.src, 'float:' + cur.id);
          pushEnvNow();
        }
      } else {
        mountedId = null;
        mountedSrc = null;
        stageEl.innerHTML = '<div class="fw-empty">No widgets in this conversation yet. Click <b>+</b> to add one, or click the pin icon on any interactive diagram in chat.</div>';
      }
    }
  }

  function open() {
    data.hidden = false;
    data.hiddenByUser = false;
    data.open = true;
    saveData();
    render();
    pushEnvNow();
  }

  function setVisible(on, openNow = false) {
    data.hidden = !on;
    data.hiddenByUser = !on;
    if (!on) { data.open = false; adding = false; }
    else if (openNow) data.open = true;
    saveData();
    render();
    if (on) pushEnvNow();
  }

  function tuck() {
    if (!data.open) return false;
    data.open = false;
    adding = false;
    saveData();
    render();
    return true;
  }

  function openWorkshop(item) {
    if (!openSide || !mountPreview) return;
    adding = false;
    render();
    const id = item ? item.id : 'new-' + rid();
    const key = 'float:' + id;
    const baseSrc = item ? item.src : '';
    let draft = drafts.get(key);
    if (!draft || draft.base !== baseSrc) {
      draft = { session: nextSession++, base: baseSrc, title: item ? item.title : '', isGlobal: item ? !item.local : !curConvId(), versions: baseSrc ? [baseSrc] : [], at: baseSrc ? 0 : -1, chat: [], input: '' };
      drafts.set(key, draft);
    }
    const panel = document.createElement('section');
    panel.className = 'diagram-editor';
    panel.innerHTML = `<div class="de-ftop"><input type="text" class="de-title" placeholder="Widget title" aria-label="Widget title"><button type="button" class="tb de-scope" data-do="scope"></button><button type="button" class="tb" data-do="code">Code</button></div>
      <div class="de-preview"></div>
      <div class="de-codew" hidden><textarea class="de-code" spellcheck="false" aria-label="Widget JavaScript"></textarea><div class="de-actions"><button type="button" class="tb primary" data-do="run">Run code</button></div></div>
      <div class="de-history" role="log"></div>
      <form><textarea rows="2" aria-label="Describe widget or change" placeholder="Describe a widget or change… (can read this chat, branches & open doc)"></textarea>
      <div class="de-actions"><button class="mbtn" type="submit">Send</button><button class="tb" type="button" data-do="stop" hidden>Stop</button><button class="tb" type="button" data-do="undo">Undo</button><button class="tb" type="button" data-do="redo">Redo</button></div></form>
      <small class="de-caps"></small>
      <div class="de-actions"><button class="mbtn primary" data-do="use">Use in drawer</button><button class="tb" data-do="discard">Discard</button></div>
      <div class="de-status" role="status"></div>`;
    const titleIn = panel.querySelector('.de-title'), preview = panel.querySelector('.de-preview'), history = panel.querySelector('.de-history');
    const codeWrap = panel.querySelector('.de-codew'), codeIn = panel.querySelector('.de-code');
    const field = panel.querySelector('form textarea'), form = panel.querySelector('form'), status = panel.querySelector('[role=status]'), caps = panel.querySelector('.de-caps');
    const btn = (name) => panel.querySelector('[data-do=' + name + ']');
    let busy = false, controller = null, run = null, pendingQuestion = '';
    const observer = new MutationObserver(sync);
    const curSrc = () => (draft.at >= 0 ? draft.versions[draft.at] : '');

    openSide({ el: panel, kind: 'adjust', title: draft.title ? 'Widget · ' + draft.title : 'New floating widget', onClose() {
      if (run) io.llm.stop?.(run).catch(() => {});
      controller?.abort();
      if (pendingQuestion && !draft.input) draft.input = pendingQuestion;
      if (sweep) queueMicrotask(sweep);
      observer.disconnect();
    } });

    function sync() {
      const hasMsgs = !!(state.conv && state.conv.msgs && Object.keys(state.conv.msgs).length);
      const hasDoc = !!(state.conv && state.conv.doc);
      const hasWiki = !!(state.conv && state.conv.wiki && state.conv.wiki.pages && Object.keys(state.conv.wiki.pages).length);
      const tid = app.pickerTid ? app.pickerTid() : 'main';
      const wModel = app.modelFor ? app.modelFor(tid) : settings.model;
      const hasWeb = !!(settings.web && io.llm && (io.llm.supportsWebFor ? io.llm.supportsWebFor(wModel) : io.llm.supportsWeb));
      caps.textContent = [
        hasMsgs ? 'Chat access on' : 'No chat messages yet',
        hasDoc ? 'Document on' : null,
        hasWiki ? 'Wiki on' : null,
        hasWeb ? 'Web search on' : 'Web search off',
      ].filter(Boolean).join(' · ');
      const global = !!draft.isGlobal;
      const sb = btn('scope');
      sb.innerHTML = (global ? ic('globe') : ic('chat')) + `<span>${global ? 'All chats' : 'This chat'}</span>`;
      sb.classList.toggle('on', global);
      sb.disabled = global && !curConvId();
      sb.title = global
        ? 'In this browser for all conversations — click to save with this conversation (syncs & shares)'
        : 'Saved with this conversation (syncs & shares) — click to move to this browser for all conversations';
      btn('undo').disabled = busy || draft.at <= 0;
      btn('redo').disabled = busy || draft.at + 1 >= draft.versions.length;
      btn('use').disabled = busy || !curSrc() || !preview.querySelector('.wg-box:not(.wg-wait,.wg-bad)');
      form.querySelector('button[type=submit]').disabled = busy || !field.value.trim();
      form.querySelector('button[type=submit]').hidden = busy;
      btn('stop').hidden = !busy;
    }
    function watch(box) { observer.disconnect(); if (box) observer.observe(box, { attributes: true, attributeFilter: ['class'] }); }
    function show() {
      const s = curSrc();
      codeIn.value = s;
      if (s) { watch(mountPreview(preview, s, draft.session, null, false, true).box); }
      else { preview.innerHTML = '<div class="fw-empty">Describe what you want below—e.g. “a definitions list from Chapter 2 of this PDF” or “a slim reading progress bar”.</div>'; watch(null); }
      sync();
    }
    function line(role, content) {
      const p = document.createElement('p'), who = document.createElement('strong');
      who.textContent = role === 'user' ? 'You · ' : 'Widget · ';
      p.append(who, content);
      history.append(p);
      history.scrollTop = history.scrollHeight;
    }

    titleIn.value = draft.title;
    titleIn.oninput = () => { draft.title = titleIn.value; };
    for (const m of draft.chat) line(m.role, m.content);
    field.value = draft.input;
    field.oninput = () => { draft.input = field.value; sync(); };
    field.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } };
    btn('scope').onclick = () => {
      draft.isGlobal = !draft.isGlobal;
      sync();
    };
    btn('code').onclick = () => {
      codeWrap.hidden = !codeWrap.hidden;
      btn('code').classList.toggle('on', !codeWrap.hidden);
      if (!codeWrap.hidden) { codeIn.value = curSrc(); codeIn.focus(); }
    };
    btn('run').onclick = () => {
      const next = codeIn.value.trim();
      if (!next) return;
      draft.versions.splice(draft.at + 1, Infinity, next);
      draft.at++;
      show();
    };
    btn('stop').onclick = () => { if (run) io.llm.stop?.(run).catch(() => {}); controller?.abort(); };
    btn('undo').onclick = () => { draft.at--; show(); };
    btn('redo').onclick = () => { draft.at++; show(); };
    btn('discard').onclick = () => { drafts.delete(key); closeSide(); };
    btn('use').onclick = () => {
      const s = curSrc();
      if (!s) return;
      drafts.delete(key);
      closeSide();
      const finalTitle = draft.title.trim() || 'Widget';
      const c = curConv();
      const wantGlobal = !!draft.isGlobal || !c;
      const wid = item ? item.id : 'fw-' + rid();
      if (item && item.local && wantGlobal) {
        removeConvWidget(c, wid);
      } else if (item && !item.local && !wantGlobal) {
        const gi = data.items.findIndex((x) => x.id === wid && !x.convId);
        if (gi >= 0) data.items.splice(gi, 1);
      }
      if (wantGlobal) {
        const existing = data.items.find((x) => x.id === wid && !x.convId);
        if (existing) { existing.title = finalTitle; existing.src = s; }
        else data.items.push({ id: wid, title: finalTitle, src: s, convId: null });
      } else {
        putConvWidget(c, { id: wid, title: finalTitle, src: s });
      }
      setActive(wid);
      mountedSrc = null;
      data.hidden = false;
      data.hiddenByUser = false;
      data.open = true;
      saveData();
      render();
      pushEnvNow();
    };
    show();
    if (!curSrc()) field.focus();

    form.onsubmit = async (e) => {
      e.preventDefault();
      const question = field.value.trim();
      if (busy || !question) return;
      if (!io.llm || io.llm.defaultModel === 'demo') { status.textContent = 'Connect a model first to generate widgets.'; return; }
      pendingQuestion = question;
      busy = true;
      controller = new AbortController();
      run = runId();
      const ask = { role: 'user', content: question };
      const messages = [...draft.chat, { ...ask, content: PROMPTS.floatWidget.ask(question, draft.title, curSrc() || null, readEnv()) }];
      line(ask.role, question);
      field.value = draft.input = '';
      status.textContent = 'Thinking…';
      sync();
      try {
        const c0 = state.conv;
        let system = PROMPTS.floatWidget.system;
        const useDocTools = toolsWantedOf(c0, io, {});
        if (c0 && c0.doc) {
          await app.docReady();
          const pre = docPreamble({ conv: c0, docState: state.docState, docView: app.docView, prompts: PROMPTS }, 'main', question, useDocTools);
          if (pre.text) system += '\n\n' + pre.text;
        }
        const supportsTools = !!(io && io.llm && io.llm.supportsTools);
        const hasDocTools = !!(useDocTools && c0 && c0.doc && state.docState && state.docState.loaded);
        const hasConvMsgs = !!(c0 && c0.msgs && Object.keys(c0.msgs).length > 0);
        const hasWikiPages = !!(c0 && c0.wiki && c0.wiki.pages && Object.keys(c0.wiki.pages).length > 0);
        const toolNames = [
          ...(hasDocTools ? DOC_TOOL_NAMES : []),
          ...(supportsTools && hasConvMsgs ? CONV_TOOL_NAMES : []),
          ...(supportsTools && hasWikiPages ? WIKI_ONLY_READ_TOOLS : []),
        ];
        const tools = toolNames.length ? {
          names: toolNames,
          run: async (name, input) => {
            if (DOC_TOOL_NAMES.includes(name)) {
              await app.docReady();
              return await app.runDocTool(name, input, [], c0.id);
            }
            return await app.runWikiReadTool(name, input, c0);
          },
        } : undefined;
        const tid = app.pickerTid ? app.pickerTid() : 'main';
        const wModel = app.modelFor(tid);
        const web = !!(settings.web && (io.llm.supportsWebFor ? io.llm.supportsWebFor(wModel) : io.llm.supportsWeb));
        const onTool = (call) => {
          status.textContent = call.name === 'search' ? 'Searching document…'
            : call.name === 'read_pages' ? 'Reading document pages…'
            : call.name === 'view_page' ? 'Viewing document page…'
            : call.name === 'list_branches' ? 'Scanning conversation threads…'
            : call.name === 'read_branch' ? 'Reading conversation thread…'
            : call.name === 'search_conversation' ? 'Searching conversation…'
            : call.name === 'wiki_list_pages' ? 'Checking Wiki pages…'
            : call.name === 'wiki_read_page' ? 'Reading Wiki page…'
            : 'Using tool…';
        };
        const onSearch = (x) => { if (x && x.searches && x.searches.length) status.textContent = `Searching web: “${x.searches[x.searches.length - 1]}”…`; };
        const result = await io.llm.complete({ system, messages, model: wModel, web, tools, onTool, onSearch, signal: controller.signal, run });
        run = null;
        if (!panel.isConnected) return;
        const parsed = JSON.parse((result.text || '').trim().replace(/^```(?:json)?\s*|\s*```$/g, ''));
        const explanation = typeof parsed.explanation === 'string' ? parsed.explanation : '';
        const next = typeof parsed.source === 'string' && parsed.source.trim() ? parsed.source.trim() : null;
        if (!explanation && !next) throw new Error('The reply was incomplete. Try again.');
        if (typeof parsed.title === 'string' && parsed.title.trim() && !draft.title) {
          draft.title = parsed.title.trim().slice(0, 22);
          titleIn.value = draft.title;
        }
        if (next && next !== curSrc()) {
          const { box: candidate, ready } = mountPreview(preview, next, draft.session, null, true, true);
          await ready;
          if (candidate.classList.contains('wg-bad')) throw new Error(candidate.dataset.err);
          if (!panel.isConnected) return;
          const buttons = candidate.querySelectorAll('.wg-stage button:enabled');
          if ([...buttons].some((b) => !b.closest('[data-click],[data-drag]'))) {
            throw new Error('The widget has a button without a click action. Ask for buttons wired with data-click.');
          }
          draft.versions.splice(draft.at + 1, Infinity, next);
          draft.at++;
          candidate.hidden = false;
          preview.replaceChildren(candidate);
          codeIn.value = next;
          watch(candidate);
          if (sweep) sweep();
        }
        draft.chat.push(ask, { role: 'assistant', content: explanation || 'Updated widget.' });
        line('assistant', explanation || 'Updated widget.');
        status.textContent = '';
      } catch (err) {
        if (!panel.isConnected) return;
        preview.querySelector('.wg-box[hidden]')?.remove();
        if (sweep) sweep();
        history.lastElementChild?.remove();
        if (!field.value) field.value = draft.input = question;
        status.textContent = err && err.name === 'AbortError' ? 'Stopped.' : 'Couldn’t complete that. ' + err.message;
      } finally { run = null; pendingQuestion = ''; busy = false; sync(); }
    };
  }

  function pinFromReply(src, title) {
    const cleanSrc = String(src || '').trim();
    if (!cleanSrc) return;
    const c = curConv();
    if (c) migrateLegacyConvItems(c);
    const existing = visibleItems().find((x) => x.src.trim() === cleanSrc);
    let pinned = existing;
    if (existing) {
      setActive(existing.id);
    } else {
      const firstComment = (cleanSrc.match(/^\s*\/\/\s*(.+)/) || [])[1];
      const guessed = title || (firstComment ? firstComment.slice(0, 18).trim() : 'Widget ' + (visibleItems().length + 1));
      const id = 'fw-' + rid();
      if (c) {
        putConvWidget(c, { id, title: guessed, src: cleanSrc });
        pinned = { id, title: guessed, src: cleanSrc, local: true };
      } else {
        const g = { id, title: guessed, src: cleanSrc, convId: null };
        data.items.push(g);
        pinned = { ...g, local: false };
      }
      setActive(id);
    }
    adding = false;
    data.hidden = false;
    data.hiddenByUser = false;
    data.open = true;
    saveData();
    render();
    pushEnvNow();
    if (app.toast) {
      if (pinned && pinned.local) {
        const pid = pinned.id;
        app.toast('Pinned to this conversation', { label: 'Show in all', fn: () => setItemScope(pid, true) });
      } else {
        app.toast('Pinned to floating drawer');
      }
    }
  }

  function removeItem(id) {
    const c = curConv();
    const localItem = c && c.floatWidgets && c.floatWidgets.items && c.floatWidgets.items[id];
    const wasActive = activeItem()?.id === id;
    let removed = null, removedLocal = false, idx = -1;
    if (localItem) {
      removed = { id: localItem.id, title: localItem.title, src: localItem.src };
      removedLocal = true;
      idx = removeConvWidget(c, id);
    } else {
      idx = data.items.findIndex((x) => x.id === id);
      if (idx < 0) return;
      removed = data.items[idx];
      data.items.splice(idx, 1);
    }
    if (wasActive) {
      const vis = visibleItems();
      setActive(vis[0] ? vis[0].id : null);
      mountedId = null;
      mountedSrc = null;
    }
    saveData();
    render();
    if (app.toast) {
      const ownerConv = c;
      app.toast(`Removed "${removed.title || 'Widget'}"`, {
        label: 'Undo',
        fn: () => {
          if (removedLocal) {
            putConvWidget(ownerConv, removed, idx);
          } else {
            data.items.splice(Math.min(idx, data.items.length), 0, removed);
          }
          setActive(removed.id);
          mountedId = null;
          mountedSrc = null;
          saveData();
          render();
        },
      });
    }
  }

  /* ---------- interactions ---------- */
  // Never call setPointerCapture on pointerdown of a container holding a <button>:
  // WebKit (iPadOS Safari, touch or trackpad) retargets pointerup to the container and cancels the button's click.
  let pillDrag = null;
  let skipPillClick = false;
  const movePillDrag = (e) => {
    if (!pillDrag || e.pointerId !== pillDrag.pid) return;
    if (!pillDrag.moved && Math.hypot(e.clientX - pillDrag.sx, e.clientY - pillDrag.sy) < 5) return;
    if (!pillDrag.moved) {
      pillDrag.moved = true;
      pill.classList.add('dragging');
      try { pill.setPointerCapture(e.pointerId); } catch (_) {}
    }
    data.pos = { x: Math.round(e.clientX - pillDrag.dx), y: Math.round(e.clientY - pillDrag.dy) };
    applyPos();
  };
  const endPillDrag = (e) => {
    if (!pillDrag || e.pointerId !== pillDrag.pid) return;
    const moved = pillDrag.moved;
    pillDrag = null;
    window.removeEventListener('pointermove', movePillDrag);
    window.removeEventListener('pointerup', endPillDrag);
    window.removeEventListener('pointercancel', endPillDrag);
    pill.classList.remove('dragging');
    if (moved) {
      skipPillClick = true;
      setTimeout(() => { skipPillClick = false; }, 0);
      saveData();
    }
  };
  pill.addEventListener('pointerdown', (e) => {
    if (e.button > 0 || e.target.closest('.fw-pill-x')) return;
    const r = pill.getBoundingClientRect();
    pillDrag = { sx: e.clientX, sy: e.clientY, dx: e.clientX - r.left, dy: e.clientY - r.top, pid: e.pointerId, moved: false };
    window.addEventListener('pointermove', movePillDrag);
    window.addEventListener('pointerup', endPillDrag);
    window.addEventListener('pointercancel', endPillDrag);
  });
  pillMain.addEventListener('click', () => {
    if (skipPillClick) { skipPillClick = false; return; }
    open();
  });

  root.addEventListener('click', (e) => {
    const del = e.target.closest('[data-fwdel]');
    if (del) {
      e.stopPropagation();
      removeItem(del.dataset.fwdel);
      return;
    }
    const tab = e.target.closest('[data-fwtab]');
    if (tab) {
      setActive(tab.dataset.fwtab);
      adding = false;
      saveData();
      render();
      return;
    }
    const tpl = e.target.closest('[data-fwtpl]');
    if (tpl) {
      const t = TEMPLATES.find((x) => x.id === tpl.dataset.fwtpl);
      if (!t) return;
      const c = curConv();
      const id = 'fw-' + rid();
      let item;
      if (t.id === 'blank' && c) {
        putConvWidget(c, { id, title: t.title, src: t.src });
        item = { id, title: t.title, src: t.src, local: true };
      } else {
        const g = { id, title: t.title, src: t.src, convId: null };
        data.items.push(g);
        item = { ...g, local: false };
      }
      setActive(id);
      adding = false;
      saveData();
      render();
      if (t.id === 'blank') openWorkshop(item);
      return;
    }
    const act = e.target.closest('[data-fwa]');
    if (!act) return;
    const k = act.dataset.fwa;
    if (k === 'scope') {
      const cur = activeItem();
      if (cur) setItemScope(cur.id, !!cur.local);
      return;
    }
    if (k === 'tuck') { tuck(); return; }
    if (k === 'hide') {
      setVisible(false);
      if (app.toast) app.toast('Floating widgets hidden. Bring them back in the View menu.', { label: 'Undo', fn: () => setVisible(true, true) });
      return;
    }
    if (k === 'add') { adding = !adding; render(); return; }
    if (k === 'edit') { openWorkshop(activeItem()); return; }
    if (k === 'ainew') { openWorkshop(null); }
  });

  // Drag header to reposition; double-click header to snap back to top-right
  let dragging = null;
  head.addEventListener('dblclick', (e) => {
    if (e.target.closest('button')) return;
    data.pos = null;
    saveData();
    applyPos();
  });
  head.addEventListener('pointerdown', (e) => {
    if (e.button > 0 || e.target.closest('button')) return;
    const r = drawer.getBoundingClientRect();
    dragging = { dx: e.clientX - r.left, dy: e.clientY - r.top, pid: e.pointerId };
    head.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  head.addEventListener('pointermove', (e) => {
    if (!dragging || e.pointerId !== dragging.pid) return;
    data.pos = { x: Math.round(e.clientX - dragging.dx), y: Math.round(e.clientY - dragging.dy) };
    applyPos();
  });
  const endDrag = (e) => {
    if (!dragging || e.pointerId !== dragging.pid) return;
    dragging = null;
    saveData();
  };
  head.addEventListener('pointerup', endDrag);
  head.addEventListener('pointercancel', endDrag);

  // Diagonal resize handle (bottom-left when anchored right, bottom-right when dragged)
  let resizing = null;
  resizeEl.addEventListener('dblclick', () => {
    data.width = 310;
    data.height = null;
    saveData();
    applyPos();
  });
  resizeEl.addEventListener('pointerdown', (e) => {
    if (e.button > 0) return;
    const r = drawer.getBoundingClientRect();
    resizing = { startX: e.clientX, startY: e.clientY, startW: r.width, startH: r.height, rightAnchored: !data.pos, pid: e.pointerId };
    resizeEl.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  resizeEl.addEventListener('pointermove', (e) => {
    if (!resizing || e.pointerId !== resizing.pid) return;
    const dx = resizing.rightAnchored ? (resizing.startX - e.clientX) : (e.clientX - resizing.startX);
    const dy = e.clientY - resizing.startY;
    data.width = Math.max(220, Math.min(window.innerWidth - 24, Math.round(resizing.startW + dx)));
    data.height = Math.max(110, Math.min(window.innerHeight - 80, Math.round(resizing.startH + dy)));
    applyPos();
  });
  const endResize = (e) => {
    if (!resizing || e.pointerId !== resizing.pid) return;
    resizing = null;
    saveData();
  };
  resizeEl.addEventListener('pointerup', endResize);
  resizeEl.addEventListener('pointercancel', endResize);

  window.addEventListener('resize', () => { if (!data.hidden) applyPos(); });

  /* ---------- live read-only env snapshot ---------- */
  function readEnv() {
    const c = state.conv;
    const doc = c && c.doc;
    const ds = state.docState;
    const dv = app.docView;
    let docEnv = null;
    if (doc) {
      const pb = document.querySelector('.docpane .pb');
      let progress = 0;
      if (pb && pb.scrollHeight > pb.clientHeight + 4) {
        progress = Math.max(0, Math.min(1, pb.scrollTop / (pb.scrollHeight - pb.clientHeight)));
      } else if (ds && ds.kind === 'pdf' && ds.n > 0 && dv) {
        progress = Math.max(0, Math.min(1, (dv.current || 1) / ds.n));
      }
      docEnv = {
        kind: doc.kind || (ds && ds.kind) || null,
        name: doc.name || '',
        page: ds && ds.kind === 'pdf' && dv ? (dv.current || 1) : null,
        pages: ds && ds.kind === 'pdf' ? (ds.n || null) : null,
        progress: +progress.toFixed(4),
      };
    }
    const threads = c && c.threads ? Object.values(c.threads) : [];
    const branches = threads.filter((t) => t && t.id !== 'main' && !t.hidden && !t.alt).length;
    const messages = c && c.msgs ? Object.keys(c.msgs).length : 0;
    const de = document.documentElement;
    return {
      conv: c ? { title: c.title || '', branches, messages } : null,
      doc: docEnv,
      view: c && c.ui ? (c.ui.view === 'canvas' ? 'canvas' : (c.ui.layout || 'cols')) : 'cols',
      theme: { name: de.dataset.theme || '', mode: de.dataset.mode || 'light' },
    };
  }

  function syncConv() {
    const c = curConv();
    const cid = curConvId();
    if (c) migrateLegacyConvItems(c);
    const sig = convWidgetSig(c);
    if (cid === lastConvId && sig === lastConvSig) { pushEnvSoon(); return; }
    const switched = cid !== lastConvId;
    lastConvId = cid;
    lastConvSig = sig;
    if (switched) adding = false;
    if (convWidgetList(c).length > 0 && data.hidden && !data.hiddenByUser) {
      data.hidden = false;
      data.open = false;
      saveData();
    } else if (switched && data.open && !data.hidden && visibleItems().length === 0) {
      data.open = false;
      saveData();
    }
    render();
    pushEnvSoon();
  }

  let envRaf = 0;
  function pushEnvNow() {
    envRaf = 0;
    const c = curConv();
    if (curConvId() !== lastConvId || convWidgetSig(c) !== lastConvSig) { syncConv(); return; }
    setEnv(readEnv());
  }
  function pushEnvSoon() {
    if (!envRaf) envRaf = requestAnimationFrame(pushEnvNow);
  }

  document.addEventListener('scroll', (e) => {
    if (data.hidden || !data.open) return;
    if (e.target && e.target.classList && e.target.classList.contains('pb') && e.target.closest('.docpane')) {
      pushEnvSoon();
    }
  }, true);

  setInterval(() => { if (!document.hidden && !data.hidden && data.open) pushEnvSoon(); }, 800);

  render();

  return {
    readEnv,
    pushEnv: pushEnvSoon,
    syncConv,
    pinFromReply,
    isVisible: () => !data.hidden,
    setVisible,
    closeIfPeek: () => {
      if (adding) { adding = false; render(); return true; }
      return false;
    },
  };
}
