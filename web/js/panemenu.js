// A pane header's ⋯ menu and its window controls (collapse, collapse others, close), shared by thread panes
// (panes.js) and the document pane (doc.js). The window controls act on the pane as a box, so they sit together
// at the header's end, apart from the tools that act on what's in it; the less used tools live in the menu.
// The menu is inside the header (absolutely placed, not fixed: a pane is a size container and the document pane
// can sit on the canvas's transformed layer), so the usual [data-act] click handler finds its pane as before.
import { esc } from './text.js';
import { ic } from './state.js';

// a menu row: a title, a short line saying what it does, and the full explanation on hover (`title`)
export const pmiBody = (icon, label, desc) => `${ic(icon)}<span class="pmt"><b>${esc(label)}</b><small>${esc(desc)}</small></span>`;
export const pmi = (attrs, icon, label, desc, tip, cls = '') =>
  `<button type="button" class="pmi${cls ? ' ' + cls : ''}" role="menuitem" ${attrs} title="${esc(tip)}">${pmiBody(icon, label, desc)}</button>`;
export const pmSep = '<div class="pmsep" role="separator"></div>';

export const paneMenu = (items) =>
  `<div class="ph-more"><button type="button" class="ib pmore" data-act="pmenu" aria-haspopup="menu" aria-expanded="false" title="More for this pane">${ic('dots')}</button><div class="pmenu" role="menu">${items}</div></div>`;

export const paneWidth = () =>
  `<div class="pwidth"><button type="button" class="ib pw-step" data-act="wnarrow" title="Make pane narrower">‹</button><button type="button" class="pwl" data-act="wreset" title="Drag left or right to resize · Double-click to reset">${ic('width')}<span class="pwv">100%</span></button><button type="button" class="ib pw-step" data-act="wwide" title="Make pane wider">›</button></div>`;

const KEYS = { collapse: '⌘\\ / Ctrl+\\', close: '⌘⇧\\ / Ctrl+Shift+\\' };
export const paneWin = (closeTip) =>
  `<div class="ph-win"><button class="ib" data-act="collapse" title="Collapse this pane to a thin strip. Click the strip to expand it. (${KEYS.collapse} for the pane you’re in)">${ic('collapse')}</button><button class="ib" data-act="focus"></button><button class="ib pclose" data-act="close" title="${esc(closeTip)} (${KEYS.close} for the pane you’re in)">${ic('x')}</button></div>`;

let openBtn = null;
export function closePaneMenu() {
  if (!openBtn) return false;
  const b = openBtn; openBtn = null;
  b.setAttribute('aria-expanded', 'false');
  const m = b.parentElement && b.parentElement.querySelector('.pmenu');
  if (m) m.classList.remove('open');
  return true;
}
export function togglePaneMenu(btn) {
  if (openBtn === btn) { closePaneMenu(); return; }
  closePaneMenu();
  const m = btn.parentElement.querySelector('.pmenu');
  if (!m) return;
  openBtn = btn; btn.setAttribute('aria-expanded', 'true'); m.classList.add('open');
  const first = [...m.querySelectorAll('button')].find((b) => b.offsetParent && !b.disabled);
  if (first) first.focus({ preventScroll: true });
}
// a tap anywhere else closes it; so does a choice in it (it closes as the click goes on to the handler that acts on it)
document.addEventListener('pointerdown', (e) => {
  if (openBtn && !e.target.closest('.ph-more')) closePaneMenu();
}, true);
document.addEventListener('click', (e) => {
  if (openBtn && e.target.closest('.pmenu button')) closePaneMenu();
});
// Esc closes it (and only it: not also "Collapse others"), back to its button; arrow keys move between its rows
addEventListener('keydown', (e) => {
  if (!openBtn || e.key !== 'Escape') return;
  e.stopPropagation(); e.preventDefault();
  const b = openBtn; closePaneMenu(); b.focus({ preventScroll: true });
}, true);
document.addEventListener('keydown', (e) => {
  if (!openBtn || !/^Arrow(Up|Down)$/.test(e.key)) return;
  const m = openBtn.parentElement.querySelector('.pmenu');
  if (!m || !m.contains(document.activeElement)) return;
  const bs = [...m.querySelectorAll('button')].filter((b) => b.offsetParent && !b.disabled);
  const i = bs.indexOf(document.activeElement);
  const n = bs[(i + (e.key === 'ArrowDown' ? 1 : -1) + bs.length) % bs.length];
  if (n) { e.preventDefault(); n.focus(); }
});
