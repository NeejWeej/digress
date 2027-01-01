// A pane header's ⋯ menu and its window controls (collapse, collapse others, close), shared by thread panes
// (panes.js), the document pane (doc.js), the Wiki pane (wiki.js), and the top-bar conversation menu (app.js).
// The window controls act on the pane as a box, so they sit together at the header's end, apart from the tools
// that act on what's in it; the less used tools live in the menu.
// Pane menus sit inside the header (absolutely placed, not fixed: a pane is a size container and the document
// pane can sit on the canvas's transformed layer), so the usual [data-act] click handler finds its pane as before.
import { esc } from './text.js';
import { ic } from './state.js';

// a menu row: a title, a short line saying what it does, and the full explanation on hover (`title`)
export const pmiBody = (icon, label, desc) => `${ic(icon)}<span class="pmt"><b>${esc(label)}</b><small>${esc(desc)}</small></span>`;
export const pmi = (attrs, icon, label, desc, tip, cls = '') =>
  `<button type="button" class="pmi${cls ? ' ' + cls : ''}" role="menuitem" ${attrs} title="${esc(tip)}">${pmiBody(icon, label, desc)}</button>`;
export const pmSep = '<div class="pmsep" role="separator"></div>';

// Conversation-wide rows shown in the top-bar conversation menu (#convMenu, right next to #cTitle).
export function convMenuItems() {
  return pmi('data-act="wiki"', 'wiki', 'Wiki', 'Open or build this chat’s living Wiki', 'Open or build the living Wiki for this conversation')
    + pmi('data-act="cards"', 'cards', 'Flashcards', 'Review, draft or turn them on', 'Flashcards for this conversation', 'kicon')
    + '<button type="button" class="pmi" role="menuitem" data-act="paths"></button>'
    + pmi('data-act="export"', 'dl', 'Export or share', 'Download, or share a link', 'Export or share this entire conversation (document, Wiki, and chats)')
    + pmi('data-act="extractdoc"', 'doc', 'Extract to document', 'Turn a pasted message into a Document pane', 'Extract the first message into a new standalone document conversation', 'off')
    + pmi('data-act="checkupdate"', 'versions', 'Check for updates', 'Pull updates from the shared link', 'Check whether the shared link for this conversation has newer updates', 'off')
    + '<button type="button" class="pmi" role="menuitem" data-act="pin"></button>'
    + '<button type="button" class="pmi" role="menuitem" data-act="mark"></button>'
    + pmSep
    + '<button type="button" class="pmi dz" role="menuitem" data-act="delconv"></button>';
}

// Keep dynamic conversation-wide menu rows (flashcards count, update sync status, pin state) in sync inside #convMenu.
export function syncConvMenu(root, { conv, shareSync, cardCount = 0 } = {}) {
  if (!root || !conv) return;
  const menu = root.classList && root.classList.contains('pmenu') ? root : root.querySelector('.pmenu');
  if (!menu) return;
  const cb = menu.querySelector('[data-act="cards"]');
  if (cb) {
    cb.innerHTML = pmiBody('cards',
      cardCount ? `Flashcards · ${cardCount}` : 'Flashcards',
      cardCount ? 'Review, search, draft or manage' : 'Review, draft or turn them on');
  }
  const sp = menu.querySelector('[data-act="paths"]');
  if (sp) {
    const on = conv.suggestPaths !== false;
    sp.innerHTML = pmiBody('branch',
      on ? 'Suggest paths · On' : 'Suggest paths · Off',
      on ? 'AI can offer follow-ups & margin detours' : 'Turn on so the AI can offer follow-ups & detours');
    sp.classList.toggle('on', on);
    sp.setAttribute('aria-checked', on ? 'true' : 'false');
    sp.title = on
      ? 'Turn off AI path suggestions for future replies in this conversation (existing ones stay until dismissed)'
      : 'Allow the AI to suggest follow-up questions and hollow margin detours in this conversation';
  }
  const ed = menu.querySelector('[data-act="extractdoc"]');
  if (ed) {
    const canExt = !conv.doc && Array.isArray(conv.order?.main) && conv.order.main.some((id) => conv.msgs?.[id]?.role === 'user');
    ed.classList.toggle('off', !canExt);
  }
  const cu = menu.querySelector('[data-act="checkupdate"]');
  if (cu) {
    const sync = shareSync && shareSync.convId === conv.id ? shareSync : null;
    cu.classList.toggle('off', !sync);
    if (sync) {
      const when = sync.syncedAt
        ? `Last checked ${new Date(sync.syncedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`
        : 'Pull updates from the shared link';
      const sm = cu.querySelector('small');
      if (sm) sm.textContent = when;
    }
  }
  const pb = menu.querySelector('[data-act="pin"]');
  if (pb) {
    const pinned = !!conv.pinned;
    pb.innerHTML = pmiBody('pin', `${pinned ? 'Unpin' : 'Pin'} conversation`,
      pinned ? 'Take it off the top of the sidebar' : 'Keep it at the top of the sidebar');
    pb.classList.toggle('pinned', pinned);
    pb.title = pinned ? 'Unpin this conversation' : 'Pin this conversation to the top of the sidebar';
  }
  const mb = menu.querySelector('[data-act="mark"]');
  if (mb) {
    const marked = !!conv.marked;
    mb.innerHTML = pmiBody('mark', `${marked ? 'Remove mark' : 'Mark conversation'}`,
      marked ? 'Remove from Library → Marked' : 'Save for long-term reference in Library → Marked');
    mb.classList.toggle('marked', marked);
    mb.title = marked ? 'Remove mark from this conversation' : 'Mark this conversation for long-term reference (Library → Marked)';
  }
  const db = menu.querySelector('[data-act="delconv"]');
  if (db) {
    const trashed = !!conv.trashed;
    db.innerHTML = pmiBody('trash',
      trashed ? 'Delete for good' : 'Move to trash',
      trashed ? 'Permanently remove this conversation' : 'Kept in Trash for 7 days');
    db.title = trashed
      ? 'Permanently delete this conversation and its branches'
      : 'Move this conversation to the trash';
  }
}

export const paneMenu = (items) =>
  `<div class="ph-more"><button type="button" class="ib pmore" data-act="pmenu" aria-haspopup="menu" aria-expanded="false" title="More for this pane">${ic('dots')}</button><div class="pmenu" role="menu">${items}</div></div>`;

export const paneWidth = () =>
  `<div class="pwidth"><button type="button" class="ib pw-step" data-act="wnarrow" title="Make pane narrower">‹</button><button type="button" class="pwl" data-act="wreset" title="Drag left or right to resize · Double-click to reset">${ic('width')}<span class="pwv">100%</span></button><button type="button" class="ib pw-step" data-act="wwide" title="Make pane wider">›</button></div>`;

const KEYS = { collapse: '⌘\\ / Ctrl+\\', close: '⌘⇧\\ / Ctrl+Shift+\\' };
export const paneWin = (closeTip) =>
  `<div class="ph-win"><button class="ib" data-act="collapse" title="Collapse this pane to a thin strip. Click the strip to expand it. (${KEYS.collapse} for the pane you’re in)">${ic('collapse')}</button><button class="ib" data-act="focus"></button><button class="ib pclose" data-act="close" title="${esc(closeTip)} (${KEYS.close} for the pane you’re in)">${ic('x')}</button></div>`;

let openBtn = null;
let openMenu = null;
let inMenuClick = false;
export function closePaneMenu() {
  inMenuClick = false;
  if (!openBtn) return false;
  const b = openBtn; const m = openMenu;
  openBtn = null; openMenu = null;
  b.setAttribute('aria-expanded', 'false');
  if (m) { m.classList.remove('open'); m.style.maxHeight = ''; }
  return true;
}
function fitMenuBounds(btn, m) {
  m.style.maxHeight = '';
  if (m.classList.contains('conv-menu')) {
    const r = btn.getBoundingClientRect();
    const top = Math.round(r.bottom + 6);
    m.style.top = `${top}px`;
    m.style.left = `${Math.max(8, Math.min(innerWidth - m.offsetWidth - 8, Math.round(r.left)))}px`;
    m.style.maxHeight = `${Math.max(48, Math.floor(innerHeight - top - 10))}px`;
    return;
  }
  const pane = m.closest('.pane');
  const bottom = pane ? Math.min(pane.getBoundingClientRect().bottom, innerHeight) : innerHeight;
  const top = m.getBoundingClientRect().top;
  if (bottom > top + 40) {
    m.style.maxHeight = `${Math.max(48, Math.floor(bottom - top - 10))}px`;
  }
}
export function togglePaneMenu(btn, menuEl = null) {
  if (openBtn === btn) { closePaneMenu(); return; }
  closePaneMenu();
  const m = menuEl || (btn.parentElement && btn.parentElement.querySelector('.pmenu'));
  if (!m) return;
  openBtn = btn; openMenu = m;
  btn.setAttribute('aria-expanded', 'true');
  m.classList.add('open');
  fitMenuBounds(btn, m);
  m.scrollTop = 0;
  const first = [...m.querySelectorAll('button')].find((b) => b.offsetParent && !b.disabled);
  if (first) first.focus({ preventScroll: true });
}
// a tap anywhere else closes it; so does a choice in it (capture checks before handlers can rewrite innerHTML)
document.addEventListener('pointerdown', (e) => {
  if (openBtn && !openBtn.contains(e.target) && !(openMenu && openMenu.contains(e.target))) closePaneMenu();
}, true);
document.addEventListener('click', (e) => {
  inMenuClick = !!(openBtn && openMenu && e.target.closest('button') && openMenu.contains(e.target));
}, true);
document.addEventListener('click', () => {
  if (inMenuClick) { inMenuClick = false; closePaneMenu(); }
});
// Esc closes it (and only it: not also "Collapse others"), back to its button; arrow keys move between its rows
addEventListener('keydown', (e) => {
  if (!openBtn || e.key !== 'Escape') return;
  e.stopPropagation(); e.preventDefault();
  const b = openBtn; closePaneMenu(); b.focus({ preventScroll: true });
}, true);
document.addEventListener('keydown', (e) => {
  if (!openBtn || !openMenu || !/^Arrow(Up|Down)$/.test(e.key)) return;
  if (!openMenu.contains(document.activeElement)) return;
  const bs = [...openMenu.querySelectorAll('button')].filter((b) => b.offsetParent && !b.disabled);
  const i = bs.indexOf(document.activeElement);
  const n = bs[(i + (e.key === 'ArrowDown' ? 1 : -1) + bs.length) % bs.length];
  if (n) { e.preventDefault(); n.focus(); }
});
