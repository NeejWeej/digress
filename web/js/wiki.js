// Living Wiki pane: agent-maintained multi-page synthesis (Markdown + sandboxed HTML) with deep links
// back into conversation threads/messages/PDF pages, full Digress branching, fold-in from branches, and Undo.
import { esc, trunc, plain, parseWikiRef, listMessageDiagrams, formatBranchMessage, toggleMarkdownCheckbox } from './text.js';
import { charPos, charAt } from './anchors.js';
import { isWikiBranch, DOC_TOOL_NAMES, WIKI_READ_TOOL_NAMES, WIKI_TOOL_NAMES } from './context.js';
import { imageBlob, blobB64, screenScale } from './media.js';
import { runId } from './connectors.js';
import {
  state, app, io, settings, paneEls, $, ic, qid, T, hiddenNow, isCollapsed,
} from './state.js';
import { paneMenu, paneWin, paneWidth, pmi, pmSep } from './panemenu.js';
import { invalidate } from './redraw.js';

export function createWiki() {
  const askConfirm = (...a) => app.askConfirm(...a);
  const autosize = (...a) => app.autosize(...a);
  const brCount = (...a) => app.brCount(...a);
  const clickCite = (...a) => app.clickCite(...a);
  const contentScale = (...a) => app.contentScale(...a);
  const createBranch = (...a) => app.createBranch(...a);
  const descendants = (...a) => app.descendants(...a);
  const focusCard = (...a) => app.focusCard(...a);
  const goToPage = (...a) => app.goToPage(...a);
  const linkPages = (...a) => app.linkPages(...a);
  const makeBranchChip = (...a) => app.makeBranchChip(...a);
  const markBack = (...a) => app.markBack(...a);
  const markCur = (...a) => app.markCur(...a);
  const modelFor = (...a) => app.modelFor(...a);
  const openConv = (...a) => app.openConv(...a);
  const openThread = (...a) => app.openThread(...a);
  const hydrateRich = (...a) => app.hydrateRich(...a);
  const renderRich = (...a) => app.renderRich(...a);
  const resolvedModel = (...a) => app.resolvedModel(...a);
  const revealMsg = (...a) => app.revealMsg(...a);
  const revealPane = (...a) => app.revealPane(...a);
  const runDocTool = (...a) => app.runDocTool(...a);
  const save = (...a) => app.save(...a);
  const setStatus = (...a) => app.setStatus(...a);
  const showQuote = (...a) => app.showQuote(...a);
  const toast = (...a) => app.toast(...a);
  const wrapText = (...a) => app.wrapText(...a);

  const MAX_UNDO = 20;
  const MAX_CHATS = 30;
  const MAX_EDITS = 25;
  const MAX_PAGE_BYTES = 400_000;
  const SNAP_MAX = 6000;
  const SESSIONS = new Map(); // convId -> { open:bool, expanded:bool, histOpen:bool, histTab:'sessions'|'edits', height:number|null, fresh:bool, busy:null|{stop}, undo:[], redo:[], review:null }

  const chatUid = () => 'wc_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  const editUid = () => 'we_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

  function sessionOf(cid = state.conv && state.conv.id) {
    if (!cid) return { open: false, histOpen: false, histTab: 'sessions', searchOpen: false, searchQ: '', height: null, fresh: false, busy: null, undo: [], redo: [], review: null };
    let s = SESSIONS.get(cid);
    if (!s) {
      s = { open: false, histOpen: false, histTab: 'sessions', searchOpen: false, searchQ: '', height: null, fresh: false, busy: null, undo: [], redo: [], review: null };
      SESSIONS.set(cid, s);
    }
    return s;
  }

  const slugify = (s) => String(s || '').toLowerCase().trim()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'page';

  function ensureWiki(c = state.conv) {
    if (!c) return null;
    if (!c.wiki || typeof c.wiki !== 'object') {
      c.wiki = { pages: {}, order: [], done: {}, chats: {}, activeChat: '', updated: Date.now() };
    }
    if (!c.wiki.pages || typeof c.wiki.pages !== 'object') c.wiki.pages = {};
    if (!Array.isArray(c.wiki.order)) c.wiki.order = Object.keys(c.wiki.pages);
    c.wiki.order = c.wiki.order.filter((id) => !!c.wiki.pages[id]);
    for (const id of Object.keys(c.wiki.pages)) if (!c.wiki.order.includes(id)) c.wiki.order.push(id);
    if (!c.wiki.done || typeof c.wiki.done !== 'object') c.wiki.done = {};
    if (!c.wiki.chats || typeof c.wiki.chats !== 'object') c.wiki.chats = {};
    if (typeof c.wiki.activeChat !== 'string') c.wiki.activeChat = '';
    if (!Array.isArray(c.wiki.edits)) c.wiki.edits = [];
    return c.wiki;
  }

  function wikiEditsList(c = state.conv) {
    return (c && c.wiki && Array.isArray(c.wiki.edits)) ? c.wiki.edits : [];
  }

  function recordWikiEdit(c, rec) {
    const w = ensureWiki(c);
    if (!w) return null;
    const entry = { id: editUid(), ts: Date.now(), ...rec };
    w.edits.unshift(entry);
    if (w.edits.length > MAX_EDITS) w.edits.length = MAX_EDITS;
    return entry;
  }

  function jumpToWikiSpot(pageId, quote = '') {
    const c = state.conv;
    if (!c || !c.wiki || !c.wiki.pages || !c.wiki.pages[pageId]) {
      toast('That Wiki page no longer exists (you can still Restore it from Edit History).');
      return;
    }
    const s = sessionOf(c.id);
    if (s.review && s.review.diff) s.review.diff = false;
    openWikiPane(pageId);
    const q = String(quote || '').trim();
    if (!q) return;
    requestAnimationFrame(() => {
      const el = paneEls.get('wiki');
      if (el && el.__stopWkHold) el.__stopWkHold();
      const viewEl = el?.querySelector('.wk-view');
      const md = el?.querySelector('.wk-md');
      if (md && viewEl) showQuote(md, viewEl, q, 1, { exact: false, sticky: true });
    });
  }

  function openHistoricalDiff(editId) {
    const c = state.conv;
    const ed = wikiEditsList(c).find((x) => x.id === editId);
    if (!ed) return;
    const s = sessionOf(c.id);
    if (c.wiki && c.wiki.pages && c.wiki.pages[ed.pageId]) c.ui.wikiPage = ed.pageId;
    s.review = {
      pageId: ed.pageId,
      before: { title: ed.pageTitle, kind: ed.pageKind || 'md', content: ed.before || '' },
      after: { title: ed.pageTitle, kind: ed.pageKind || 'md', content: ed.after || '' },
      diff: true,
      reverted: false,
      label: ed.label || '',
    };
    openWikiPane(ed.pageId);
    renderWikiPane();
  }

  function restoreHistoricalEdit(editId) {
    const c = state.conv;
    const ed = wikiEditsList(c).find((x) => x.id === editId);
    if (!ed || !c) return;
    pushUndo(c);
    const w = ensureWiki(c);
    if (!ed.before && w.pages[ed.pageId]) {
      delete w.pages[ed.pageId];
      w.order = (w.order || []).filter((id) => id !== ed.pageId);
    } else if (ed.before != null) {
      w.pages[ed.pageId] = {
        id: ed.pageId,
        title: ed.pageTitle || ed.pageId,
        kind: ed.pageKind === 'html' ? 'html' : 'md',
        content: ed.before,
        updated: Date.now(),
      };
      if (!w.order.includes(ed.pageId)) w.order.push(ed.pageId);
      c.ui.wikiPage = ed.pageId;
    }
    w.updated = Date.now();
    const s = sessionOf(c.id);
    if (s.review) s.review.diff = false;
    refreshAfterWikiChange();
    setStatus(`Restored “${ed.pageTitle || ed.pageId}” to before that edit (Undo available)`);
  }

  function wikiChatsList(c = state.conv) {
    const ch = c && c.wiki && c.wiki.chats;
    if (!ch || typeof ch !== 'object') return [];
    return Object.values(ch)
      .filter((x) => x && x.id && Array.isArray(x.msgs) && x.msgs.length)
      .sort((a, b) => (b.updated || b.created || 0) - (a.updated || a.created || 0));
  }

  function activeWikiChat(c = state.conv, createTitle = null) {
    if (!c) return null;
    const s = sessionOf(c.id);
    const chats = c.wiki && c.wiki.chats && typeof c.wiki.chats === 'object' ? c.wiki.chats : null;
    if (chats && !s.fresh) {
      const aid = c.wiki.activeChat;
      if (aid && chats[aid]) return chats[aid];
      const list = wikiChatsList(c);
      if (list.length) {
        c.wiki.activeChat = list[0].id;
        return list[0];
      }
    }
    if (!createTitle) return null;
    const w = ensureWiki(c);
    const id = chatUid();
    const now = Date.now();
    const rec = {
      id,
      title: trunc(String(createTitle || 'Wiki edit').replace(/\s+/g, ' ').trim(), 72) || 'Wiki edit',
      created: now,
      updated: now,
      msgs: [],
    };
    w.chats[id] = rec;
    w.activeChat = id;
    s.fresh = false;
    // Cap stored sessions cleanly (keep the newest MAX_CHATS)
    const all = Object.values(w.chats).sort((a, b) => (b.updated || 0) - (a.updated || 0));
    for (const old of all.slice(MAX_CHATS)) delete w.chats[old.id];
    return rec;
  }

  function relTime(ts) {
    if (!ts) return '';
    const d = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (d < 45) return 'Just now';
    if (d < 3600) return `${Math.floor(d / 60)}m ago`;
    if (d < 86400) return `${Math.floor(d / 3600)}h ago`;
    if (d < 86400 * 7) return `${Math.floor(d / 86400)}d ago`;
    return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  function isWikiChatPopped(c = state.conv) {
    return !!(c && c.ui && c.ui.view !== 'canvas' && c.ui.open.includes('wiki-chat'));
  }

  function wikiPagesList(c = state.conv) {
    if (!c || !c.wiki || !c.wiki.pages) return [];
    const ord = Array.isArray(c.wiki.order) ? c.wiki.order : Object.keys(c.wiki.pages);
    const seen = new Set();
    const out = [];
    for (const id of [...ord, ...Object.keys(c.wiki.pages)]) {
      if (seen.has(id) || !c.wiki.pages[id]) continue;
      seen.add(id);
      out.push(c.wiki.pages[id]);
    }
    return out;
  }

  function activeWikiPageId(c = state.conv) {
    const pages = wikiPagesList(c);
    if (!pages.length) return '';
    const want = c && c.ui && c.ui.wikiPage;
    if (want && c.wiki.pages[want]) return want;
    return pages[0].id;
  }

  function wikiBranches(c = state.conv, pageId = null) {
    if (!c || !c.threads) return [];
    return Object.values(c.threads).filter((t) =>
      isWikiBranch(t) && !hiddenNow(t.id) && (!pageId || t.anchorWikiPage === pageId)
    );
  }

  function htmlToText(html) {
    const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
    doc.querySelectorAll('script,style').forEach((n) => n.remove());
    return (doc.body ? doc.body.textContent || '' : '').replace(/\s+/g, ' ').trim();
  }

  function wikiPageSnap(pageId, c = state.conv) {
    const p = c && c.wiki && c.wiki.pages && c.wiki.pages[pageId];
    if (!p) return '';
    const raw = p.kind === 'html' ? htmlToText(p.content) : String(p.content || '');
    return raw.length > SNAP_MAX ? raw.slice(0, SNAP_MAX) + '\n…' : raw;
  }

  function wikiPagesToc(c = state.conv, excludeId = null) {
    const pages = wikiPagesList(c).filter((p) => !excludeId || p.id !== excludeId);
    if (!pages.length) return '';
    return pages.map((p) => `- “${p.title || p.id}” (id: "${p.id}")`).join('\n');
  }

  function wikiThreadStatus(tid, c = state.conv) {
    if (!c || !tid || !c.threads || !c.threads[tid]) return null;
    const s = sessionOf(c.id);
    const folding = !!(s.busy && (s.busy.foldTid === tid || (Array.isArray(s.busy.tids) && s.busy.tids.includes(tid))));
    const pages = wikiPagesList(c);
    const mids = (c.order[tid] || []).filter((id) => {
      const m = c.msgs[id];
      return m && (m.role === 'user' || m.role === 'assistant') && !m.pending && (m.content || '').trim();
    });
    if (!pages.length) return { hasWiki: false, folded: false, newer: mids.length, total: mids.length, folding, busy: !!s.busy };
    const doneMid = c.wiki && c.wiki.done && c.wiki.done[tid];
    if (!doneMid) return { hasWiki: true, folded: false, newer: mids.length, total: mids.length, folding, busy: !!s.busy };
    const idx = mids.indexOf(doneMid);
    const newer = idx >= 0 ? mids.length - 1 - idx : mids.length;
    return { hasWiki: true, folded: idx >= 0, newer, total: mids.length, folding, busy: !!s.busy };
  }

  function syncBranchHeaders(c = state.conv) {
    if (!c || !c.ui || !Array.isArray(c.ui.open)) return;
    for (const tid of c.ui.open) {
      if (tid !== 'wiki' && tid !== 'wiki-chat' && tid !== 'doc' && tid !== 'slot') {
        app.updateHeader(tid);
      }
    }
  }

  // Threads that have new user/assistant messages since conv.wiki.done[tid]
  function unfoldedThreads(c = state.conv) {
    if (!c || !c.threads) return [];
    const done = (c.wiki && c.wiki.done) || {};
    const out = [];
    for (const t of Object.values(c.threads)) {
      if (!t || t.hidden || t.alt) continue;
      const mids = (c.order[t.id] || []).filter((id) => {
        const m = c.msgs[id];
        return m && (m.role === 'user' || m.role === 'assistant') && !m.pending && (m.content || '').trim();
      });
      if (!mids.length) continue;
      const lastDone = done[t.id];
      const idx = lastDone ? mids.indexOf(lastDone) : -1;
      const newer = idx >= 0 ? mids.length - 1 - idx : mids.length;
      if (newer > 0) out.push({ tid: t.id, title: t.id === 'main' ? 'Main thread' : (t.title || 'Branch'), count: newer, lastMid: mids[mids.length - 1] });
    }
    return out;
  }

  function snapWiki(c) {
    if (!c || !c.wiki) return null;
    return JSON.parse(JSON.stringify({
      pages: c.wiki.pages || {},
      order: c.wiki.order || [],
      done: c.wiki.done || {},
      title: c.wiki.title,
      updated: c.wiki.updated,
    }));
  }

  function applyWikiSnap(c, snap) {
    const keepChats = c.wiki && c.wiki.chats;
    const keepActive = c.wiki && c.wiki.activeChat;
    const keepEdits = c.wiki && Array.isArray(c.wiki.edits) ? c.wiki.edits : null;
    const keepState = c.wiki && c.wiki.state && typeof c.wiki.state === 'object' ? c.wiki.state : null;
    const extras = {
      ...(keepChats ? { chats: keepChats, activeChat: keepActive || '' } : {}),
      ...(keepEdits && keepEdits.length ? { edits: keepEdits } : {}),
      ...(keepState && Object.keys(keepState).length ? { state: keepState } : {}),
    };
    if (snap) {
      c.wiki = { ...JSON.parse(JSON.stringify(snap)), ...extras };
    } else if (Object.keys(extras).length) {
      c.wiki = { pages: {}, order: [], done: {}, ...extras, updated: Date.now() };
    } else {
      delete c.wiki;
    }
  }

  function pushUndo(c = state.conv) {
    if (!c) return;
    const s = sessionOf(c.id);
    s.undo.push(snapWiki(c));
    s.redo = [];
    if (s.undo.length > MAX_UNDO) s.undo.shift();
  }

  function undoWiki() {
    const c = state.conv;
    if (!c) return;
    const s = sessionOf(c.id);
    if (!s.undo.length) { toast('Nothing to undo.'); return; }
    s.redo.push(snapWiki(c));
    if (s.redo.length > MAX_UNDO) s.redo.shift();
    const prev = s.undo.pop();
    applyWikiSnap(c, prev);
    if (s.review) {
      s.review.reverted = true;
      s.review.diff = false;
    }
    renderWikiPane();
    renderWikiChatPane();
    invalidate('map');
    invalidate('conv-list');
    if (c.ui.view === 'canvas') invalidate('canvas');
    save();
    setStatus('Reverted Wiki edit');
  }

  function redoWiki() {
    const c = state.conv;
    if (!c) return;
    const s = sessionOf(c.id);
    if (!s.redo.length) { toast('Nothing to redo.'); return; }
    s.undo.push(snapWiki(c));
    if (s.undo.length > MAX_UNDO) s.undo.shift();
    const next = s.redo.pop();
    applyWikiSnap(c, next);
    if (s.review) {
      s.review.reverted = false;
    }
    renderWikiPane();
    renderWikiChatPane();
    invalidate('map');
    invalidate('conv-list');
    if (c.ui.view === 'canvas') invalidate('canvas');
    save();
    setStatus('Restored Wiki edit');
  }

  // ---- Pure JS inline word + line diff (for Google Docs-style Wiki review) ----
  function lcsDiff(a, b) {
    const m = a.length, n = b.length;
    if (m * n > 90000) {
      return [...a.map((v) => ({ t: -1, v })), ...b.map((v) => ({ t: 1, v }))];
    }
    const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    const out = [];
    let i = 0, j = 0;
    while (i < m && j < n) {
      if (a[i] === b[j]) { out.push({ t: 0, v: a[i] }); i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ t: -1, v: a[i] }); i++; }
      else { out.push({ t: 1, v: b[j] }); j++; }
    }
    while (i < m) out.push({ t: -1, v: a[i++] });
    while (j < n) out.push({ t: 1, v: b[j++] });
    return out;
  }

  function renderInlineWordDiff(oldLine, newLine) {
    const tok = (s) => String(s || '').match(/\S+|\s+/g) || [];
    const ops = lcsDiff(tok(oldLine), tok(newLine));
    return ops.map((o) => {
      const h = esc(o.v);
      if (o.t === 0) return h;
      return o.t < 0 ? `<del class="wk-del">${h}</del>` : `<ins class="wk-ins">${h}</ins>`;
    }).join('');
  }

  function renderWikiDiffHtml(beforeText, afterText, isHtml = false) {
    const aLines = String(beforeText || '').split('\n');
    const bLines = String(afterText || '').split('\n');
    const ops = lcsDiff(aLines, bLines);
    const rows = [];
    let added = 0, removed = 0;
    for (let i = 0; i < ops.length; i++) {
      const o = ops[i];
      if (o.t === 0) {
        rows.push(`<div class="wk-dl eq">${esc(o.v) || '&nbsp;'}</div>`);
      } else if (o.t === -1 && i + 1 < ops.length && ops[i + 1].t === 1) {
        removed++; added++;
        rows.push(`<div class="wk-dl mod">${renderInlineWordDiff(o.v, ops[i + 1].v) || '&nbsp;'}</div>`);
        i++;
      } else if (o.t === -1) {
        removed++;
        rows.push(`<div class="wk-dl rem"><del class="wk-del">${esc(o.v) || '&nbsp;'}</del></div>`);
      } else {
        added++;
        rows.push(`<div class="wk-dl add"><ins class="wk-ins">${esc(o.v) || '&nbsp;'}</ins></div>`);
      }
    }
    const stat = `<div class="wk-dstat"><span class="wk-dadd">+${added} line${added === 1 ? '' : 's'}</span><span class="wk-drem">−${removed} line${removed === 1 ? '' : 's'}</span><span class="sp"></span><span class="wk-dhint">${isHtml ? 'HTML source diff · close Compare to preview live HTML with Undo / Redo' : 'Inline diff · green added, red removed'}</span></div>`;
    return `<div class="wk-diff${isHtml ? ' mono' : ''}">${stat}<div class="wk-dlines">${rows.join('')}</div></div>`;
  }

  // ---- Theme CSS variables bridged into sandboxed HTML pages ----
  const THEME_VAR_KEYS = [
    '--bg', '--panel', '--panel-2', '--ink', '--muted', '--faint', '--line', '--line2',
    '--user-bg', '--code-bg', '--accent', '--danger',
    '--hk', '--hs', '--hn', '--ht', '--hy', '--hm',
    '--sans', '--serif', '--uiserif', '--mono',
  ];

  function currentThemePayload() {
    const cs = getComputedStyle(document.documentElement);
    const vars = {};
    for (const k of THEME_VAR_KEYS) {
      const v = cs.getPropertyValue(k).trim();
      if (v) vars[k] = v;
    }
    // Semantic aliases matching Digress widget/theme tokens
    vars['--surface'] = vars['--panel'] || '#fffdf9';
    vars['--fg'] = vars['--ink'] || '#1f1d19';
    vars['--border'] = vars['--line'] || '#e7e2d8';
    vars['--c1'] = vars['--accent'] || '#c4643c';
    vars['--c2'] = vars['--ht'] || '#2d6cb5';
    vars['--c3'] = vars['--hs'] || '#3b7d3b';
    vars['--c4'] = vars['--hk'] || '#a0439a';
    vars['--c5'] = vars['--hy'] || '#9a6a00';
    vars['--good'] = vars['--hs'] || '#3b7d3b';
    vars['--bad'] = vars['--danger'] || '#c0392b';
    const z = app.paneZoom ? app.paneZoom('wiki') : 1;
    vars['--pz'] = String(z && z !== 1 ? z : 1);
    return { vars, mode: document.documentElement.dataset.mode || 'light' };
  }

  function syncWikiTheme() {
    const el = paneEls.get('wiki');
    const iframe = el && el.querySelector('iframe.wiki-frame');
    const theme = currentThemePayload();
    if (pendingFrameRender) Object.assign(pendingFrameRender, theme);
    if (!iframe || !iframe.contentWindow) return;
    try { iframe.contentWindow.postMessage({ type: 'wiki:theme', ...theme }, '*'); } catch (e) {}
  }

  function keepWikiZoom(apply) {
    const el = paneEls.get('wiki');
    const viewEl = el && el.querySelector('.wk-view');
    const mdBody = viewEl && viewEl.querySelector('.wk-md-body');
    const md = viewEl && viewEl.querySelector('.wk-md');
    const pageId = md && md.dataset.wikipage;
    const spot = el && el.isConnected && !el.classList.contains('rail') && viewEl && mdBody
      ? app.captureScrollSpot(viewEl, mdBody)
      : null;
    if (spot && el.__stopWkHold) el.__stopWkHold();
    apply();
    if (spot) {
      clearTimeout(el.__wkSpotT);
      el.__wkSpotT = 0;
      const gen = (el.__wkRestGen = (el.__wkRestGen || 0) + 1);
      el.__wkRestoring = true;
      app.restoreScrollSpot(viewEl, spot, 1);
      el.__wkSpot = app.captureScrollSpot(viewEl, mdBody);
      el.__wkSpotTop = viewEl.scrollTop;
      el.__wkLag = false;
      if (pageId) keepWikiSpot(pageId, viewEl.scrollTop);
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (el.__wkRestGen === gen) el.__wkRestoring = false;
      }));
    }
    syncWikiTheme();
  }

  // ---- Deep link navigation (#ref=t/<tid>[/m/<mid>[/d/<n>]][?q=...] and #wiki/<slug>) ----
  function flashEl(el) {
    if (!el) return;
    el.classList.remove('flash');
    void el.offsetWidth;
    el.classList.add('flash');
  }

  function wikiRefInfo(href) {
    const r = parseWikiRef(href);
    const c = state.conv;
    if (!r || !c) return null;
    if (r.kind === 'thread') {
      const t = T(r.tid);
      if (!t) return null;
      const baseLoc = t.id === 'main' ? 'Main thread' : (t.title || 'Branch');
      const m = r.mid && c.msgs[r.mid];
      if (r.diagram) {
        const d = m ? listMessageDiagrams(m.content || '').find((x) => x.index === r.diagram) : null;
        const label = d ? `${d.kind === 'widget' ? 'Interactive' : 'Mermaid'} diagram ${r.diagram}` : `Diagram ${r.diagram}`;
        return { loc: `${baseLoc} · ${label}`, quote: r.q || '', preview: d?.hint || '' };
      }
      const preview = m ? trunc(plain(m.content || ''), 180) : '';
      return { loc: baseLoc, quote: r.q || '', preview };
    }
    if (r.kind === 'doc') {
      return { loc: `${(c.doc && c.doc.name) || 'Document'} · p. ${r.page}`, quote: r.q || '', preview: '' };
    }
    return null;
  }

  async function openWikiRef(href, newWin = false) {
    const r = parseWikiRef(href);
    const c = state.conv;
    if (!r || !c) return false;
    if (r.kind === 'wiki') {
      if (newWin) {
        openWikiWindow(c.id, r.slug);
        return true;
      }
      selectWikiPage(r.slug);
      return true;
    }
    if (r.kind === 'doc') {
      if (c.doc) goToPage(r.page, r.q || '');
      return true;
    }
    if (r.kind === 'thread') {
      if (!T(r.tid)) { toast('That thread is no longer in this conversation.'); return true; }
      if (newWin) {
        const extra = `&t=${encodeURIComponent(r.tid)}${r.mid ? `&m=${encodeURIComponent(r.mid)}` : ''}`;
        window.open(location.pathname + location.search + '#c=' + encodeURIComponent(c.id) + extra, '_blank', 'noopener');
        return true;
      }
      markBack();
      if (c.ui.view === 'canvas') {
        focusCard(r.tid, r.mid || undefined);
        if (r.mid && c.msgs[r.mid] && (r.diagram || r.q)) {
          setTimeout(() => {
            const n = $('#cv')?.querySelector(`.cnode[data-ctid="${qid(r.tid)}"]`);
            if (!n) return;
            const scroller = n.querySelector('.cfull');
            const msgEl = n.querySelector(`.cfull .msg[data-mid="${qid(r.mid)}"]`);
            if (!scroller || !msgEl) return;
            if (r.diagram) {
              const diag = msgEl.querySelectorAll('.mermaid-box,.wg-box,.wg-away')[r.diagram - 1];
              if (diag) {
                const dr = diag.getBoundingClientRect(), sr = scroller.getBoundingClientRect();
                app.jumpScrollBy(scroller, { top: (dr.top - sr.top - sr.height / 4) / contentScale(n), behavior: 'smooth' });
                flashEl(diag);
              } else {
                toast('Couldn’t find that diagram in the message.');
              }
            } else if (r.q) {
              const msgBody = msgEl.querySelector('.body');
              const sc = contentScale(n);
              if (msgBody) {
                showQuote(msgBody, scroller, r.q, sc, { exact: true, sticky: true })
                  || showQuote(msgBody, scroller, r.q, sc, { exact: false, sticky: true });
              }
            }
          }, 350);
        }
        return true;
      }
      const wasOpen = !!(c.ui.open.includes(r.tid) && !c.ui.collapsed.includes(r.tid)
        && paneEls.get(r.tid)?.isConnected && !paneEls.get(r.tid).classList.contains('rail'));
      openThread(r.tid, 'wiki');
      c.ui.collapsed = c.ui.collapsed.filter((x) => x !== r.tid);
      invalidate('panes');
      invalidate('map');
      const pe0 = paneEls.get(r.tid);
      if (pe0) {
        if (pe0.__stopHold) pe0.__stopHold(true);
        pe0.__restGen = (pe0.__restGen || 0) + 1;
        pe0.__restoring = false;
        app.markJumping(pe0, 1500);
      }
      revealPane(r.tid);
      if (r.mid && c.msgs[r.mid]) {
        if (r.diagram || r.q) {
          requestAnimationFrame(() => {
            const pe = paneEls.get(r.tid);
            const pb = pe && pe.querySelector('.pb');
            const msgEl = pe && pe.querySelector(`.msg[data-mid="${qid(r.mid)}"]`);
            if (!pe || !pb || !msgEl) { revealMsg(r.tid, r.mid, { instant: !wasOpen }); return; }
            if (pe.__stopHold) pe.__stopHold(true);
            pe.__restGen = (pe.__restGen || 0) + 1;
            pe.__restoring = false;
            if (r.diagram) {
              const diag = msgEl.querySelectorAll('.mermaid-box,.wg-box,.wg-away')[r.diagram - 1];
              if (diag) {
                const dr = diag.getBoundingClientRect(), br = pb.getBoundingClientRect();
                app.jumpScrollBy(pb, { top: dr.top - br.top - br.height / 4, behavior: wasOpen ? 'smooth' : 'instant' });
                flashEl(diag);
                return;
              }
              revealMsg(r.tid, r.mid, { instant: !wasOpen });
              toast('Couldn’t find that diagram in the message.');
              return;
            }
            const msgBody = msgEl.querySelector('.body');
            const sc = msgBody ? screenScale(msgBody) : 1;
            if (msgBody && (showQuote(msgBody, pb, r.q, sc, { exact: true, sticky: true, instant: !wasOpen })
              || showQuote(msgBody, pb, r.q, sc, { exact: false, sticky: true, instant: !wasOpen }))) return;
            revealMsg(r.tid, r.mid, { instant: !wasOpen });
          });
        } else {
          revealMsg(r.tid, r.mid, { instant: !wasOpen });
        }
      }
      return true;
    }
    if (r.kind === 'conv') {
      if (newWin) {
        const extra = r.tid ? `&t=${encodeURIComponent(r.tid)}${r.mid ? `&m=${encodeURIComponent(r.mid)}` : ''}` : '';
        window.open(location.pathname + location.search + '#c=' + encodeURIComponent(r.cid) + extra, '_blank', 'noopener');
        return true;
      }
      if (c.id !== r.cid) {
        markBack();
        await openConv(r.cid);
      }
      if (r.tid && state.conv && state.conv.id === r.cid && T(r.tid)) {
        const dPart = r.mid && r.diagram ? `/d/${r.diagram}` : '';
        openWikiRef(`#ref=t/${encodeURIComponent(r.tid)}${r.mid ? `/m/${encodeURIComponent(r.mid)}${dPart}` : ''}${r.q ? `?q=${encodeURIComponent(r.q)}` : ''}`, false);
      }
      return true;
    }
    return false;
  }

  function openWikiWindow(cid, slug) {
    const extra = `&wiki=${encodeURIComponent(slug || '')}`;
    window.open(location.pathname + location.search + '#c=' + encodeURIComponent(cid) + extra, '_blank', 'noopener');
  }

  function linkWikiRefs(root) {
    if (!root) return;
    for (const a of [...root.querySelectorAll('a[href]')]) {
      const href = a.getAttribute('href') || '';
      if (href.startsWith('#wiki/')) {
        a.classList.add('wpage');
        a.dataset.wikipage = decodeURIComponent(href.slice(6));
        a.removeAttribute('target');
      } else if (href.startsWith('#ref=')) {
        const parsed = parseWikiRef(href);
        if (!parsed) continue;
        a.classList.add('wref');
        a.dataset.wikiref = href;
        if (parsed.q) a.dataset.wcite = '1';
        if (parsed.diagram) a.dataset.wdiag = String(parsed.diagram);
        a.removeAttribute('target');
        const info = wikiRefInfo(href);
        if (info) {
          a.removeAttribute('title');
          a.setAttribute('aria-label', `${info.loc}${info.quote ? `: “${trunc(info.quote, 120)}”` : ''}`);
        }
      }
    }
  }

  // Highlight active WIKI branches on a Markdown page; fall back to chips if text moved/was rewritten.
  function applyWikiAnchors(body, pageId) {
    const bs = wikiBranches(state.conv, pageId);
    const unmatched = [];
    const passages = new Map();
    for (const t of bs) {
      if (t.anchorText) {
        const el = wrapText(body, t.anchorText, t, { noMarker: false, passages });
        if (!el) unmatched.push(t);
      } else {
        unmatched.push(t);
      }
    }
    return unmatched;
  }

  // ---- Wiki scroll spot persistence (per window, per page) ----
  let wspotT = 0;
  function keepWikiSpot(pageId, top) {
    const c = state.conv;
    if (!c || !c.ui || !pageId || !c.wiki || !c.wiki.pages || !c.wiki.pages[pageId]) return false;
    const was = c.ui.wspot || {};
    const next = { ...was };
    const y = Math.round(Number(top) || 0);
    if (y > 2) next[pageId] = y;
    else delete next[pageId];
    for (const k of Object.keys(next)) if (!c.wiki.pages[k]) delete next[k];
    if (JSON.stringify(next) === JSON.stringify(was)) return false;
    if (Object.keys(next).length) c.ui.wspot = next;
    else delete c.ui.wspot;
    clearTimeout(wspotT);
    wspotT = setTimeout(() => { wspotT = 0; app.saveLayoutNow(); }, 2000);
    return true;
  }
  function sampleWikiSpot() {
    const el = paneEls.get('wiki');
    if (!state.conv || !el || el.__wkRestoring || el.classList.contains('rail')) return;
    const viewEl = el.querySelector('.wk-view');
    const mdBody = viewEl && viewEl.querySelector('.wk-md-body');
    const md = viewEl && viewEl.querySelector('.wk-md');
    const pageId = md && md.dataset.wikipage;
    if (!pageId || !viewEl.clientHeight || !mdBody) return;
    clearTimeout(el.__wkSpotT);
    el.__wkSpotT = 0;
    el.__wkLag = false;
    el.__wkSpot = app.captureScrollSpot(viewEl, mdBody);
    el.__wkSpotTop = viewEl.scrollTop;
    el.__wkSpotLeft = viewEl.scrollLeft;
    keepWikiSpot(pageId, viewEl.scrollTop);
  }
  function noteWikiSpot(el) {
    const c = state.conv;
    if (!c || !el || el.__wkRestoring || el.classList.contains('rail')) return;
    const viewEl = el.querySelector('.wk-view');
    if (viewEl && viewEl.__tw && Math.abs(viewEl.clientWidth - viewEl.__tw) > 1) return;
    const md = viewEl && viewEl.querySelector('.wk-md');
    const pageId = md && md.dataset.wikipage;
    if (!pageId || !viewEl.clientHeight) return;
    el.__wkLag = true;
    clearTimeout(el.__wkSpotT);
    el.__wkSpotT = setTimeout(() => {
      el.__wkSpotT = 0;
      if (el.__wkRestoring || el.classList.contains('rail')) return;
      el.__wkLag = false;
      const mdBody = viewEl.querySelector('.wk-md-body');
      if (mdBody && viewEl.clientWidth > 100) {
        el.__wkSpot = app.captureScrollSpot(viewEl, mdBody);
        el.__wkSpotTop = viewEl.scrollTop;
        el.__wkSpotLeft = viewEl.scrollLeft;
      }
      keepWikiSpot(pageId, viewEl.scrollTop);
    }, 120);
  }
  function flushWikiSpot() {
    const el = paneEls.get('wiki');
    let dirty = false;
    if (el && !el.__wkRestoring && !el.classList.contains('rail')) {
      const viewEl = el.querySelector('.wk-view');
      const md = viewEl && viewEl.querySelector('.wk-md');
      const pageId = md && md.dataset.wikipage;
      if (pageId && viewEl.clientHeight) {
        clearTimeout(el.__wkSpotT);
        el.__wkSpotT = 0;
        el.__wkLag = false;
        el.__wkSpotLeft = viewEl.scrollLeft;
        if (keepWikiSpot(pageId, viewEl.scrollTop)) dirty = true;
      }
    }
    if (wspotT || dirty) {
      clearTimeout(wspotT);
      wspotT = 0;
      app.saveLayoutNow();
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushWikiSpot();
  });
  function restoreWikiSpot(pageId) {
    const c = state.conv;
    const el = paneEls.get('wiki');
    if (!c || !el || el.classList.contains('rail')) return;
    const viewEl = el.querySelector('.wk-view');
    if (!viewEl) return;
    const pid = pageId || activeWikiPageId(c);
    if (!pid) return;
    if (el.__stopWkHold) el.__stopWkHold();
    const targetLeft = Number(el.__wkSpotLeft) || 0;
    const target = Number(c.ui && c.ui.wspot && c.ui.wspot[pid]) || 0;
    if (target <= 2) {
      viewEl.scrollTop = 0;
      if (targetLeft > 1) viewEl.scrollLeft = targetLeft;
      return;
    }
    el.__wkRestoring = true;
    clearTimeout(el.__wkSpotT);
    viewEl.scrollTop = target;
    if (targetLeft > 1) viewEl.scrollLeft = targetLeft;
    let last = viewEl.scrollTop;
    let stopped = false;
    const end = performance.now() + 900;
    const evs = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
    const done = () => {
      if (stopped) return;
      stopped = true;
      if (el.__stopWkHold === done) el.__stopWkHold = null;
      for (const t of evs) viewEl.removeEventListener(t, done);
      el.__wkRestoring = false;
    };
    el.__stopWkHold = done;
    for (const t of evs) viewEl.addEventListener(t, done, { passive: true, once: true });
    const tick = () => {
      if (stopped || performance.now() > end || !viewEl.isConnected || el.classList.contains('rail')) return done();
      const max = Math.max(0, viewEl.scrollHeight - viewEl.clientHeight);
      if (Math.abs(viewEl.scrollTop - last) > 2 && !(viewEl.scrollTop >= max - 1 && viewEl.scrollTop < last)) return done();
      const want = Math.min(target, max);
      if (Math.abs(viewEl.scrollTop - want) > 1) {
        viewEl.scrollTop = want;
        last = viewEl.scrollTop;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  // ---- Per-page persistent state for sandboxed HTML Wiki pages ----
  const BAD_STATE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
  const MAX_STATE_KEYS = 200;
  const MAX_STATE_KEY_LEN = 200;
  const MAX_STATE_BYTES = 65536;

  function wikiPageState(c, pageId) {
    const raw = c && c.wiki && c.wiki.state && c.wiki.state[pageId];
    const out = {};
    if (!raw || typeof raw !== 'object') return out;
    for (const k of Object.keys(raw)) {
      if (!BAD_STATE_KEYS.has(k) && typeof raw[k] === 'string') out[k] = raw[k];
    }
    return out;
  }

  function wikiStateSig(st) {
    const keys = Object.keys(st || {}).sort();
    if (!keys.length) return '{}';
    const norm = {};
    for (const k of keys) norm[k] = st[k];
    return JSON.stringify(norm);
  }

  function applyWikiStorageMsg(iframe, d) {
    const c = state.conv;
    const pid = iframe && iframe.__wkPageId;
    if (!c || !pid || !c.wiki || !c.wiki.pages || !c.wiki.pages[pid]) return;
    const op = d.op;
    let changed = false;
    if (op === 'set') {
      const k = String(d.key ?? '');
      if (!k || k.length > MAX_STATE_KEY_LEN || BAD_STATE_KEYS.has(k)) return;
      const v = String(d.value ?? '');
      const cur = wikiPageState(c, pid);
      if (cur[k] === v) return;
      const next = { ...cur, [k]: v };
      const keys = Object.keys(next);
      if (keys.length > MAX_STATE_KEYS || JSON.stringify(next).length > MAX_STATE_BYTES) return;
      if (!c.wiki.state || typeof c.wiki.state !== 'object') c.wiki.state = {};
      c.wiki.state[pid] = next;
      changed = true;
    } else if (op === 'remove') {
      const k = String(d.key ?? '');
      if (!k || BAD_STATE_KEYS.has(k)) return;
      if (c.wiki.state && c.wiki.state[pid] && Object.prototype.hasOwnProperty.call(c.wiki.state[pid], k)) {
        delete c.wiki.state[pid][k];
        if (!Object.keys(c.wiki.state[pid]).length) delete c.wiki.state[pid];
        if (!Object.keys(c.wiki.state).length) delete c.wiki.state;
        changed = true;
      }
    } else if (op === 'clear') {
      if (c.wiki.state && c.wiki.state[pid]) {
        delete c.wiki.state[pid];
        if (!Object.keys(c.wiki.state).length) delete c.wiki.state;
        changed = true;
      }
    }
    if (!changed) return;
    c.wiki.updated = Date.now();
    iframe.__wkStateSig = wikiStateSig(wikiPageState(c, pid));
    save();
  }

  // ---- Interactive checkboxes on Markdown Wiki pages ----
  function enableWikiCheckboxes(md) {
    if (!md) return;
    const boxes = md.querySelectorAll('li > input[type="checkbox"][disabled], li > p:first-child > input[type="checkbox"][disabled]');
    boxes.forEach((cb, i) => {
      cb.disabled = false;
      cb.dataset.wkchk = String(i);
      const li = cb.closest('li');
      if (li) {
        li.classList.add('wk-task');
        li.classList.toggle('wk-done', cb.checked);
      }
    });
  }

  function onWikiPaneChange(e) {
    const cb = e.target && e.target.closest && e.target.closest('.wk-md input[type="checkbox"][data-wkchk]');
    if (!cb) return;
    const c = state.conv;
    const md = cb.closest('.wk-md');
    const pid = md && md.dataset.wikipage;
    const page = pid && c && c.wiki && c.wiki.pages && c.wiki.pages[pid];
    if (!page || page.kind === 'html') return;
    const s = sessionOf(c.id);
    if (s.busy) {
      cb.checked = !cb.checked;
      toast('Wait for the Wiki editor to finish before changing checkboxes.');
      return;
    }
    const idx = Number(cb.dataset.wkchk);
    if (!Number.isInteger(idx) || idx < 0) return;
    const prev = page.content || '';
    const next = toggleMarkdownCheckbox(prev, idx, cb.checked);
    if (next === prev) {
      cb.checked = !cb.checked;
      return;
    }
    page.content = next;
    page.updated = Date.now();
    c.wiki.updated = page.updated;
    const li = cb.closest('li');
    if (li) li.classList.toggle('wk-done', cb.checked);
    save();
  }

  // ---- Sandboxed HTML frame message listener ----
  let pendingFrameRender = null;

  window.addEventListener('message', (e) => {
    const d = e.data;
    if (!d || !d.wikiFrame) return;
    const el = paneEls.get('wiki');
    const iframe = el && el.querySelector('iframe.wiki-frame');
    if (!iframe || e.source !== iframe.contentWindow) return;
    if (d.type === 'ready') {
      if (pendingFrameRender) {
        const msg = pendingFrameRender;
        pendingFrameRender = null;
        try { iframe.contentWindow.postMessage(msg, '*'); } catch (err) {}
      }
    } else if (d.type === 'storage') {
      applyWikiStorageMsg(iframe, d);
    } else if (d.type === 'goPage') {
      if (d.newWindow && state.conv) openWikiWindow(state.conv.id, d.slug);
      else selectWikiPage(d.slug);
    } else if (d.type === 'openRef') {
      openWikiRef(d.href, !!d.newWindow);
    } else if ((d.type === 'askSel' || d.type === 'editSel') && d.text) {
      const ir = iframe.getBoundingClientRect();
      const rr = d.rect || { left: 40, top: 80, right: 200, bottom: 100, width: 160, height: 20 };
      app.openWikiSelPop(d.pageId || activeWikiPageId(), d.text, d.type === 'editSel' ? 'edit' : 'branch', {
        left: ir.left + rr.left,
        top: ir.top + rr.top,
        right: ir.left + rr.right,
        bottom: ir.top + rr.bottom,
        width: rr.width,
        height: rr.height,
      });
    } else if (d.type === 'ask' && d.text) {
      askAboutWiki(d.pageId || activeWikiPageId(), d.text, d.question || '');
    } else if (d.type === 'scroll') {
      if (d.pageId) keepWikiSpot(String(d.pageId), Number(d.top) || 0);
    } else if (d.type === 'externalBlocked') {
      toast('External links are blocked inside sandboxed Wiki pages.');
    }
  });

  function askAboutWiki(pageId, quoteText = '', initialQ = '') {
    const c = state.conv;
    if (!c || !c.wiki || !c.wiki.pages[pageId]) return;
    const p = c.wiki.pages[pageId];
    const cleanQ = String(quoteText || '').replace(/\s+/g, ' ').trim().slice(0, 1200);
    askConfirm(
      `Ask about “${p.title}”`,
      `${cleanQ ? `<blockquote class="wk-askq">${esc(trunc(cleanQ, 260))}</blockquote>` : ''}<textarea class="pptext" id="wkAskIn" rows="3" placeholder="What would you like to dig into? Opens a real branch beside the Wiki…">${esc(initialQ)}</textarea>`,
      () => {
        const q = ($('#wkAskIn') && $('#wkAskIn').value || '').trim();
        if (!q) return;
        createBranch('WIKI', cleanQ || p.title, q, null, null, 0, {
          wikiPage: pageId,
          wikiTitle: p.title,
          wikiSnap: wikiPageSnap(pageId),
          wikiToc: wikiPagesToc(c, pageId),
        });
      },
      { ok: 'Open branch', kind: 'primary', focus: '#wkAskIn' }
    );
    const ta = $('#wkAskIn');
    if (ta) ta.onkeydown = (ev) => { if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); $('#mOk').click(); } };
  }

  function askAboutWholeWiki(initialQ = '') {
    const c = state.conv;
    const pages = wikiPagesList(c);
    if (!c || !pages.length) return;
    const activeId = activeWikiPageId(c);
    const cur = activeId && c.wiki.pages[activeId];
    const wikiName = (c.wiki && c.wiki.title) || 'Wiki';
    askConfirm(
      wikiName === 'Wiki' ? 'Ask about Wiki' : `Ask about “${wikiName}”`,
      `<textarea class="pptext" id="wkAskIn" rows="3" placeholder="Ask anything across this Wiki (${pages.length} page${pages.length === 1 ? '' : 's'})… Opens a real branch with access to the whole Wiki.">${esc(initialQ)}</textarea>`,
      () => {
        const q = ($('#wkAskIn') && $('#wkAskIn').value || '').trim();
        if (!q) return;
        createBranch('WIKI', '', q, null, null, 0, {
          wikiToc: wikiPagesToc(c),
          wikiViewed: cur ? `“${cur.title || cur.id}” (id: "${cur.id}")` : '',
        });
      },
      { ok: 'Open branch', kind: 'primary', focus: '#wkAskIn' }
    );
    const ta = $('#wkAskIn');
    if (ta) ta.onkeydown = (ev) => { if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); $('#mOk').click(); } };
  }

  // ---- Wiki Pane DOM & Rendering ----
  function syncWikiTopBtn() {
    const btn = $('#wikiB');
    if (!btn) return;
    const c = state.conv;
    const pages = wikiPagesList(c);
    const s = c ? sessionOf(c.id) : null;
    const busy = !!(s && s.busy);
    const open = !!(c && c.ui && c.ui.view !== 'canvas' && c.ui.open.includes('wiki') && !isCollapsed('wiki'));
    btn.style.display = c ? '' : 'none';
    btn.classList.toggle('on', open);
    btn.classList.toggle('busy', busy);
    btn.setAttribute('aria-pressed', String(open));
    const lbl = btn.querySelector('.lbl');
    if (lbl) lbl.textContent = busy
      ? `Wiki · ${(s.busy.label || 'Updating…').toLowerCase()}`
      : (pages.length ? `Wiki · ${pages.length}` : 'Wiki');
    btn.title = busy
      ? `Wiki editor is working (${s.busy.label || 'Updating…'})`
      : (pages.length
        ? `Open this conversation’s living Wiki (${pages.length} page${pages.length === 1 ? '' : 's'})`
        : 'Create a living Wiki synthesized from this conversation');
  }

  function updateWikiHeader() {
    syncWikiTopBtn();
    const el = paneEls.get('wiki');
    if (!el || !state.conv) return;
    const c = state.conv;
    const pages = wikiPagesList(c);
    const s = sessionOf(c.id);
    const nb = wikiBranches(c).reduce((n, b) => n + 1 + descendants(b.id).length, 0);
    const unfolded = pages.length ? unfoldedThreads(c) : [];
    const newN = unfolded.reduce((n, x) => n + x.count, 0);
    const activeId = activeWikiPageId(c);
    const titleEl = el.querySelector('.ptitle');
    if (titleEl) titleEl.textContent = (c.wiki && c.wiki.title) || 'Wiki';
    const rl = el.querySelector('.rail-label .rl');
    if (rl) rl.textContent = pages.length ? `Wiki · ${pages.length}p` : 'Wiki';
    const orig = el.querySelector('.ph-origin');
    if (orig) {
      orig.innerHTML = pages.length
        ? `<span>${pages.length} page${pages.length === 1 ? '' : 's'}</span> · ${brCount('wiki', nb, true)}`
        : '<span>Living reference</span>';
    }
    const busyBtn = el.querySelector('[data-wkact="showbusy"]');
    if (busyBtn) {
      busyBtn.hidden = !s.busy;
      const bl = busyBtn.querySelector('.wk-blbl');
      if (bl && s.busy) bl.textContent = s.busy.label || 'Updating…';
    }
    const updBtn = el.querySelector('[data-wkact="catchup"]');
    if (updBtn) {
      updBtn.hidden = !pages.length || !newN || !!s.busy;
      if (unfolded.length) {
        const hasMain = unfolded.some((x) => x.tid === 'main');
        const branchN = unfolded.filter((x) => x.tid !== 'main').length;
        updBtn.textContent = unfolded.length === 1 && hasMain
          ? 'Fold in · main'
          : !hasMain
            ? `Fold in · ${branchN} branch${branchN === 1 ? '' : 'es'}`
            : `Fold in · ${unfolded.length} threads`;
        const names = unfolded.slice(0, 4).map((x) => x.title).join(', ') + (unfolded.length > 4 ? ` +${unfolded.length - 4} more` : '');
        updBtn.title = `Fold ${newN} new message${newN === 1 ? '' : 's'} from ${unfolded.length} thread${unfolded.length === 1 ? '' : 's'} (${names}) into the Wiki`;
      }
    }
    const undoBtn = el.querySelector('[data-wkact="undo"]');
    if (undoBtn) undoBtn.hidden = !s.undo.length || !!s.busy;
    const redoBtn = el.querySelector('[data-wkact="redo"]');
    if (redoBtn) redoBtn.hidden = !s.redo.length || !!s.busy;
    const agBtn = el.querySelector('[data-wkact="agent"]');
    const edOpen = isWikiChatPopped(c) || !!s.open;
    if (agBtn) {
      agBtn.classList.toggle('on', edOpen || !!s.busy);
      agBtn.setAttribute('aria-pressed', String(edOpen));
    }
    const srchBtn = el.querySelector('[data-wkact="search"]');
    if (srchBtn) {
      srchBtn.hidden = !pages.length;
      srchBtn.classList.toggle('on', !!s.searchOpen);
      srchBtn.setAttribute('aria-pressed', String(!!s.searchOpen));
    }
    app.applyPaneZoom && app.applyPaneZoom('wiki');
    const delPageBtn = el.querySelector('.pmenu [data-wkact="delpage"]');
    if (delPageBtn) delPageBtn.disabled = !activeId;
    const askWikiBtn = el.querySelector('.pmenu [data-wkact="askwiki"]');
    if (askWikiBtn) askWikiBtn.disabled = !pages.length;
    const newWinBtn = el.querySelector('.pmenu [data-wkact="newwin"]');
    if (newWinBtn) newWinBtn.disabled = !activeId;
    const delWikiBtn = el.querySelector('.pmenu [data-wkact="delwiki"]');
    if (delWikiBtn) delWikiBtn.disabled = !pages.length;
    const foc = el.querySelector('[data-act="focus"]');
    if (foc) {
      const on = app.isFocused('wiki');
      foc.innerHTML = ic('focus');
      foc.classList.toggle('on', on);
      foc.setAttribute('aria-pressed', String(on));
      foc.title = on ? 'Restore other panes (⌘⌥\\ / Ctrl+Alt+\\)' : 'Collapse other panes so the Wiki fills the window (⌘⌥\\ / Ctrl+Alt+\\)';
    }
  }

  function wikiPaneEl() {
    let el = paneEls.get('wiki');
    if (el) return el;
    el = document.createElement('section');
    el.className = 'pane wikipane';
    el.dataset.tid = 'wiki';
    const menuHtml = paneMenu(
      pmi('data-wkact="askwiki"', 'branch', 'Ask about Wiki', 'Open a branch with access to the whole Wiki', 'Open a Digress branch that can read any page of this Wiki') +
      pmi('data-wkact="catchup"', 'retry', 'Fold in new chats', 'Update Wiki from new branches & replies', 'Let the Wiki agent read new messages and fold them into the Wiki') +
      pmi('data-wkact="newwin"', 'ext', 'Open in new window', 'View this Wiki page standalone', 'Open this Wiki page in a synced browser window') +
      pmSep +
      pmi('data-wkact="delpage"', 'trash', 'Delete this page', 'Remove the current Wiki tab', 'Delete only the active page (undoable)') +
      pmi('data-wkact="delwiki"', 'trash', 'Delete Wiki', 'Remove all Wiki pages for this chat', 'Delete the Wiki for this conversation (chat branches stay)', 'dz')
    );
    el.innerHTML = `
      <div class="rail-label" title="Expand Wiki"><span class="docico">${ic('wiki')}</span><span class="rl">Wiki</span></div>
      <header class="ph">
        <span class="pgrip" title="Drag to reorder"></span>
        <div class="ph-main">
          <div class="ph-top">
            <span class="docico wk-ico">${ic('wiki')}</span>
            <span class="ptitle">Wiki</span>
          </div>
          <div class="ph-origin"></div>
        </div>
        <div class="ph-act">
          <button type="button" class="wk-pill wk-busy" data-wkact="showbusy" title="Wiki editor is working — click to view progress" hidden><span class="wk-spin" aria-hidden="true"></span><span class="wk-blbl">Updating…</span></button>
          <button type="button" class="wk-pill wk-upd" data-wkact="catchup" hidden></button>
          <button type="button" class="ib" data-wkact="undo" title="Undo last Wiki edit" hidden>${ic('jprev')}</button>
          <button type="button" class="ib wk-redo" data-wkact="redo" title="Redo Wiki edit" hidden>${ic('jprev')}</button>
          <button type="button" class="wk-pill wk-edbtn" data-wkact="agent" aria-pressed="false" title="Edit or update this Wiki with the agent">${ic('sparkle')}<span>Edit</span></button>
          <button type="button" class="ib" data-wkact="search" aria-pressed="false" title="Search across all Wiki pages" hidden>${ic('search')}</button>
          <div class="pzoom"><button class="ib" data-act="zout" title="Zoom out">${ic('minus')}</button><button class="pzl" data-act="zedit"></button><button class="ib" data-act="zin" title="Zoom in">${ic('plus')}</button></div>
          ${paneWidth()}
          ${menuHtml}
        </div>
        ${paneWin('Close the Wiki pane (nothing is deleted)')}
      </header>
      <div class="wk-tabs" role="tablist" aria-label="Wiki pages"></div>
      <div class="wk-search" hidden></div>
      <div class="wk-review" hidden></div>
      <div class="wk-stage">
        <div class="wk-view"></div>
        <div class="wk-agent" hidden></div>
      </div>
    `;
    el.addEventListener('click', onWikiPaneClick);
    el.addEventListener('change', onWikiPaneChange);
    const viewEl = el.querySelector('.wk-view');
    if (viewEl) {
      viewEl.addEventListener('scroll', () => { invalidate('wires-soon'); noteWikiSpot(el); }, { passive: true });
      new ResizeObserver(() => {
        const w = viewEl.clientWidth;
        if (w < 100) return;
        if (viewEl.__tw && Math.abs(w - viewEl.__tw) > 1 && el.__wkSpot) {
          const mdBody = viewEl.querySelector('.wk-md-body');
          const md = viewEl.querySelector('.wk-md');
          const pageId = md && md.dataset.wikipage;
          if (mdBody) {
            if (el.__stopWkHold) el.__stopWkHold();
            clearTimeout(el.__wkSpotT);
            el.__wkSpotT = 0;
            const gen = (el.__wkRestGen = (el.__wkRestGen || 0) + 1);
            el.__wkRestoring = true;
            app.restoreScrollSpot(viewEl, el.__wkSpot, 1);
            el.__wkSpot = app.captureScrollSpot(viewEl, mdBody);
            el.__wkSpotTop = viewEl.scrollTop;
            el.__wkLag = false;
            if (pageId) keepWikiSpot(pageId, viewEl.scrollTop);
            requestAnimationFrame(() => requestAnimationFrame(() => {
              if (el.__wkRestGen === gen) el.__wkRestoring = false;
            }));
          }
        }
        viewEl.__tw = w;
      }).observe(viewEl);
    }
    paneEls.set('wiki', el);
    renderWikiPane();
    return el;
  }

  function startDrawerResize(e, box, s) {
    const stage = box.closest('.wk-stage');
    if (!stage || stage.clientWidth >= 760) return;
    e.preventDefault();
    const y0 = e.clientY;
    const h0 = box.getBoundingClientRect().height;
    const maxH = Math.max(220, stage.clientHeight - 100);
    box.classList.add('resizing');
    const mv = (ev) => {
      const h = Math.max(170, Math.min(maxH, Math.round(h0 + (y0 - ev.clientY))));
      s.height = h;
      box.style.height = h + 'px';
    };
    const up = () => {
      box.classList.remove('resizing');
      window.removeEventListener('pointermove', mv);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  function renderEditorInto(box, c, opts = {}) {
    if (!box || !c) return;
    const popped = !!opts.popped;
    const s = sessionOf(c.id);
    const pages = wikiPagesList(c);
    const chats = wikiChatsList(c);
    const edits = wikiEditsList(c);
    const curChat = activeWikiChat(c, null);
    const msgs = curChat ? (curChat.msgs || []) : [];
    const hTab = s.histTab === 'edits' ? 'edits' : 'sessions';

    const histBody = hTab === 'edits'
      ? (edits.length
        ? `<div class="wka-hl-items">${edits.map((ed) => {
            const hasBefore = typeof ed.before === 'string' && ed.before.length > 0;
            return `<div class="wka-erow">
              <div class="wka-etop">
                <button type="button" class="wka-epage" data-wkeditgo="${esc(ed.id)}" title="Jump to ${esc(ed.pageTitle || ed.pageId)}${ed.quote ? `: “${esc(trunc(ed.quote, 90))}”` : ''}">${ic('wiki')}<span>${esc(ed.pageTitle || ed.pageId)}</span></button>
                <span class="wka-hm">${esc(relTime(ed.ts))}</span>
                <span class="sp"></span>
                ${hasBefore ? `<button type="button" class="wk-mini" data-wkeditdiff="${esc(ed.id)}" title="Compare exact before/after diff of this edit">Diff</button>` : ''}
                ${hasBefore ? `<button type="button" class="wk-mini" data-wkeditrestore="${esc(ed.id)}" title="Restore page to before this edit (undoable)">Restore</button>` : ''}
              </div>
              ${ed.quote ? `<button type="button" class="wka-equote" data-wkeditgo="${esc(ed.id)}" title="Jump to this passage in ${esc(ed.pageTitle || ed.pageId)}">“${esc(trunc(ed.quote, 110))}”</button>` : ''}
              <div class="wka-elbl">${esc(trunc(ed.label || 'Updated page', 120))}</div>
            </div>`;
          }).join('')}</div>`
        : '<div class="wka-hl-empty">No recorded page edits yet. Every Wiki edit (including highlight → Edit Wiki) is saved here with its page link, diff, and restore point.</div>')
      : (chats.length
        ? `<div class="wka-hl-items">${chats.map((ch) => {
            const isCur = curChat && ch.id === curChat.id;
            const n = (ch.msgs || []).length;
            return `<div class="wka-hrow${isCur ? ' on' : ''}">
              <button type="button" class="wka-hgo" data-wkchat="${esc(ch.id)}" title="${esc(ch.title || 'Wiki edit')}">
                <span class="wka-ht">${esc(ch.title || 'Wiki edit')}</span>
                <span class="wka-hm">${n} msg${n === 1 ? '' : 's'} · ${esc(relTime(ch.updated || ch.created))}</span>
              </button>
              <button type="button" class="ib dz wka-hdel" data-wkdelchat="${esc(ch.id)}" title="Delete this editor session">${ic('trash')}</button>
            </div>`;
          }).join('')}</div>`
        : '<div class="wka-hl-empty">No saved editor sessions yet. Your conversations with the Wiki editor are saved here automatically.</div>');

    const histHtml = s.histOpen
      ? `<div class="wka-hlist" role="region" aria-label="Wiki editor history">
          <div class="wka-hl-hd">
            <div class="wka-htabs" role="tablist">
              <button type="button" role="tab" aria-selected="${hTab === 'sessions'}" class="wka-htab${hTab === 'sessions' ? ' on' : ''}" data-wkhtab="sessions">Sessions${chats.length ? ` · ${chats.length}` : ''}</button>
              <button type="button" role="tab" aria-selected="${hTab === 'edits'}" class="wka-htab${hTab === 'edits' ? ' on' : ''}" data-wkhtab="edits">Edits${edits.length ? ` · ${edits.length}` : ''}</button>
            </div>
            <button type="button" class="wk-mini" data-wkact="newchat" title="Start a fresh Wiki editor chat">${ic('plus')}<span>New chat</span></button>
          </div>
          ${histBody}
        </div>`
      : '';

    const editById = new Map(edits.map((x) => [x.id, x]));
    const msgsHtml = msgs.length
      ? msgs.map((m) => {
          if (m.role === 'user') {
            const locHtml = m.pageId
              ? `<button type="button" class="wka-uloc" data-wkjump="${esc(m.pageId)}" data-wkjq="${esc(m.quote || '')}" title="Jump to this passage on ${esc(m.pageTitle || m.pageId)}">${ic('wiki')}<span>${esc(m.pageTitle || m.pageId)}${m.quote ? ` · “${esc(trunc(m.quote, 56))}”` : ''}</span></button>`
              : '';
            return `<div class="wka-m u">${locHtml}<div>${esc(m.content)}</div></div>`;
          }
          const stepsHtml = (m.steps && m.steps.length)
            ? `<div class="wka-steps">${m.steps.map((st) => `<div class="wka-step${st.done ? ' done' : ''}"><i></i><span>${esc(st.label)}</span></div>`).join('')}</div>`
            : '';
          const ed = m.editId && editById.get(m.editId);
          const editFoot = ed && !m.pending
            ? `<div class="wka-efoot">
                <button type="button" class="wk-mini" data-wkeditgo="${esc(ed.id)}" title="Jump to edited spot on ${esc(ed.pageTitle || ed.pageId)}">${ic('wiki')}<span>${esc(ed.pageTitle || ed.pageId)}</span></button>
                ${ed.before ? `<button type="button" class="wk-mini" data-wkeditdiff="${esc(ed.id)}" title="Compare exact diff of this edit">${ic('eye')}<span>Diff</span></button>` : ''}
                ${ed.before ? `<button type="button" class="wk-mini" data-wkeditrestore="${esc(ed.id)}" title="Restore page to before this edit">${ic('jprev')}<span>Restore</span></button>` : ''}
              </div>`
            : '';
          return `<div class="wka-m a${m.error ? ' err' : ''}${m.pending ? ' wait' : ''}">${stepsHtml}<div class="wka-txt">${m.error ? esc(m.error) : ''}</div>${editFoot}</div>`;
        }).join('')
      : `<div class="wka-empty">
          <p>${pages.length ? 'Tell the Wiki editor what to refine, reorganize, or visualize.' : 'Ask the Wiki editor to synthesize this conversation into clean, linked pages.'}</p>
          <div class="wka-chips">
            ${pages.length
              ? `<button type="button" class="chip" data-wkchip="Update the Wiki with anything new from my branches." title="Fill: Update the Wiki with anything new from my branches.">Catch up on branches</button>
                 <button type="button" class="chip" data-wkchip="Turn the overview into a clean, theme-native interactive HTML visual map linking into each topic page." title="Fill: Turn the overview into a clean, theme-native interactive HTML visual map linking into each topic page.">Visual HTML overview</button>
                 <button type="button" class="chip" data-wkchip="Tighten the wording and make sure every key claim links back to its source branch." title="Fill: Tighten the wording and make sure every key claim links back to its source branch.">Tighten & add links</button>`
              : `<button type="button" class="chip" data-wkchip="Build a clean starter Wiki synthesizing our main ideas and branches." title="Fill: Build a clean starter Wiki synthesizing our main ideas and branches.">Build starter Wiki</button>
                 <button type="button" class="chip" data-wkchip="Build a bespoke visual HTML overview page plus clean Markdown reference pages for each major topic." title="Fill: Build a bespoke visual HTML overview page plus clean Markdown reference pages for each major topic.">Visual HTML overview + reference pages</button>`}
          </div>
        </div>`;

    const oldIn = box.querySelector('#wkAgentIn');
    const draft = oldIn ? oldIn.value : '';
    const hadFocus = oldIn && document.activeElement === oldIn;
    const oldList = box.querySelector('.wka-msgs');
    const wasNearBottom = !oldList || (oldList.scrollHeight - oldList.scrollTop - oldList.clientHeight < 60);
    const prevScroll = oldList ? oldList.scrollTop : 0;

    const hdHtml = popped
      ? ''
      : `<div class="wka-drag" title="Drag to resize editor"></div>
         <div class="wka-hd">
           <span class="wka-title">${ic('sparkle')}<span>Wiki editor</span></span>
           <button type="button" class="wk-mini${s.histOpen ? ' on' : ''}" data-wkact="hist" aria-expanded="${!!s.histOpen}" title="View and continue previous Wiki editor conversations">${ic('list')}<span>History${chats.length ? ` · ${chats.length}` : ''}</span></button>
           ${msgs.length && !s.busy ? `<button type="button" class="ib" data-wkact="newchat" title="Start a new Wiki editor conversation (keeps history)">${ic('plus')}</button>` : ''}
           <span class="sp"></span>
           <button type="button" class="ib" data-wkact="popout" title="Pop Wiki editor out to its own side pane">${ic('side')}</button>
           <button type="button" class="ib" data-wkact="closeagent" title="Hide editor">${ic('x')}</button>
         </div>`;

    box.innerHTML = `
      ${hdHtml}
      ${histHtml}
      <div class="wka-msgs">${msgsHtml}</div>
      <div class="wka-comp">
        <textarea id="wkAgentIn" rows="1" placeholder="${pages.length ? 'Tell the agent what to add, change, or visualize…' : 'Optional direction, or press Enter to build…'}"></textarea>
        <button type="button" class="sendb" data-wkact="${s.busy ? 'stopagent' : 'sendagent'}" title="${s.busy ? 'Stop' : 'Send'}">${ic(s.busy ? 'stop' : 'send')}</button>
      </div>
    `;

    const dragBar = box.querySelector('.wka-drag');
    if (dragBar) dragBar.addEventListener('pointerdown', (e) => startDrawerResize(e, box, s));

    // Render assistant markdown messages cleanly (including Mermaid/widgets if any)
    const aEls = box.querySelectorAll('.wka-m.a .wka-txt');
    let ai = 0;
    for (const m of msgs) {
      if (m.role !== 'assistant') continue;
      const target = aEls[ai++];
      if (target && !m.error && m.content) {
        renderRich(target, m.content, !m.pending, m.pending ? undefined : { defer: true });
        linkWikiRefs(target);
        if (!m.pending) hydrateRich(target);
      }
    }

    const list = box.querySelector('.wka-msgs');
    if (list) list.scrollTop = wasNearBottom ? list.scrollHeight : prevScroll;
    const ta = box.querySelector('#wkAgentIn');
    if (ta) {
      const syncWkChips = () => {
        const v = ta.value;
        box.querySelectorAll('.wka-chips .chip[data-wkchip]').forEach((b) => b.classList.toggle('picked', !!v && b.dataset.wkchip === v));
      };
      ta.value = draft;
      autosize(ta);
      syncWkChips();
      ta.addEventListener('input', () => { autosize(ta); syncWkChips(); });
      ta.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          sendWikiPrompt();
        }
      });
      if (hadFocus) ta.focus();
    }
  }

  function renderAgentDrawer(el) {
    const c = state.conv;
    if (!c) return;
    const popped = isWikiChatPopped(c);
    if (popped) {
      if (el) {
        const box = el.querySelector('.wk-agent');
        if (box) box.hidden = true;
        el.classList.remove('wk-agent-open');
      }
      renderWikiChatPane();
      return;
    }
    if (!el) return;
    const s = sessionOf(c.id);
    const box = el.querySelector('.wk-agent');
    if (!box) return;
    box.hidden = !s.open;
    el.classList.toggle('wk-agent-open', !!s.open);
    if (!s.open) return;
    if (s.height && box.closest('.wk-stage')?.clientWidth < 760) {
      box.style.height = s.height + 'px';
    } else {
      box.style.height = '';
    }
    renderEditorInto(box, c, { popped: false });
  }

  function updateWikiChatHeader() {
    const el = paneEls.get('wiki-chat');
    const c = state.conv;
    if (!el || !c) return;
    const s = sessionOf(c.id);
    const chats = wikiChatsList(c);
    const cur = activeWikiChat(c, null);
    const orig = el.querySelector('.ph-origin');
    if (orig) orig.textContent = cur ? cur.title : 'New session';
    const rl = el.querySelector('.rail-label .rl');
    if (rl) rl.textContent = 'Wiki editor';
    const histBtn = el.querySelector('[data-wkact="hist"]');
    if (histBtn) {
      histBtn.classList.toggle('on', !!s.histOpen);
      histBtn.setAttribute('aria-expanded', String(!!s.histOpen));
      const sp = histBtn.querySelector('span');
      if (sp) sp.textContent = chats.length ? `History · ${chats.length}` : 'History';
    }
    const undoBtn = el.querySelector('[data-wkact="undo"]');
    if (undoBtn) undoBtn.hidden = !s.undo.length || !!s.busy;
    const redoBtn = el.querySelector('[data-wkact="redo"]');
    if (redoBtn) redoBtn.hidden = !s.redo.length || !!s.busy;
    const newBtn = el.querySelector('[data-wkact="newchat"]');
    if (newBtn) newBtn.hidden = !(cur && cur.msgs && cur.msgs.length) || !!s.busy;
    const foc = el.querySelector('[data-act="focus"]');
    if (foc) {
      const on = app.isFocused('wiki-chat');
      foc.innerHTML = ic('focus');
      foc.classList.toggle('on', on);
      foc.setAttribute('aria-pressed', String(on));
    }
  }

  function wikiChatPaneEl() {
    let el = paneEls.get('wiki-chat');
    if (el) return el;
    el = document.createElement('section');
    el.className = 'pane wikichatpane';
    el.dataset.tid = 'wiki-chat';
    el.innerHTML = `
      <div class="rail-label" title="Expand Wiki editor"><span class="docico">${ic('sparkle')}</span><span class="rl">Wiki editor</span></div>
      <header class="ph">
        <span class="pgrip" title="Drag to reorder"></span>
        <div class="ph-main">
          <div class="ph-top">
            <span class="docico wk-ico">${ic('sparkle')}</span>
            <span class="ptitle">Wiki editor</span>
          </div>
          <div class="ph-origin"></div>
        </div>
        <div class="ph-act">
          <button type="button" class="wk-mini" data-wkact="hist" aria-expanded="false" title="View and continue previous Wiki editor conversations">${ic('list')}<span>History</span></button>
          <button type="button" class="ib" data-wkact="newchat" title="Start a new Wiki editor conversation" hidden>${ic('plus')}</button>
          <button type="button" class="ib" data-wkact="undo" title="Undo last Wiki edit" hidden>${ic('jprev')}</button>
          <button type="button" class="ib wk-redo" data-wkact="redo" title="Redo Wiki edit" hidden>${ic('jprev')}</button>
          <button type="button" class="ib" data-wkact="dockin" title="Dock editor back inside the Wiki pane">${ic('unfocus')}</button>
          ${paneWidth()}
        </div>
        ${paneWin('Close the Wiki editor pane (history is saved)')}
      </header>
      <div class="wk-chat-body"></div>
    `;
    el.addEventListener('click', onWikiPaneClick);
    el.addEventListener('change', onWikiPaneChange);
    paneEls.set('wiki-chat', el);
    renderWikiChatPane();
    return el;
  }

  function renderWikiChatPane() {
    const el = paneEls.get('wiki-chat');
    const c = state.conv;
    if (!el || !c) return;
    updateWikiChatHeader();
    const body = el.querySelector('.wk-chat-body');
    if (body) renderEditorInto(body, c, { popped: true });
  }

  function openWikiChatPane() {
    const c = state.conv;
    if (!c) return;
    if (c.ui.view === 'canvas') {
      app.setView(c.ui.layout || 'cols');
    }
    if (!c.ui.open.includes('wiki')) {
      const di = c.ui.open.indexOf('doc');
      c.ui.open.splice(di >= 0 ? di + 1 : 0, 0, 'wiki');
    }
    if (!c.ui.open.includes('wiki-chat')) {
      const wi = c.ui.open.indexOf('wiki');
      c.ui.open.splice(wi >= 0 ? wi + 1 : c.ui.open.length, 0, 'wiki-chat');
    }
    c.ui.collapsed = c.ui.collapsed.filter((x) => x !== 'wiki-chat');
    const s = sessionOf(c.id);
    s.open = false;
    invalidate('panes');
    renderWikiPane();
    renderWikiChatPane();
    if (app.CANVAS_MOD) app.CANVAS_MOD.lastPane = { cid: c.id, tid: 'wiki-chat' };
    revealPane('wiki-chat');
    save();
    app.saveLayoutNow && app.saveLayoutNow();
    setTimeout(() => {
      const ta = paneEls.get('wiki-chat')?.querySelector('#wkAgentIn');
      if (ta) ta.focus();
    }, 30);
  }

  function dockWikiChatIn() {
    const c = state.conv;
    if (!c) return;
    const s = sessionOf(c.id);
    s.open = true;
    if (c.ui.open.includes('wiki-chat')) {
      c.ui.open = c.ui.open.filter((x) => x !== 'wiki-chat');
      c.ui.collapsed = c.ui.collapsed.filter((x) => x !== 'wiki-chat');
    }
    if (!c.ui.open.includes('wiki')) openWikiPane();
    else {
      invalidate('panes');
      renderWikiPane();
      revealPane('wiki');
      save();
      app.saveLayoutNow && app.saveLayoutNow();
    }
    setTimeout(() => {
      const ta = paneEls.get('wiki')?.querySelector('#wkAgentIn');
      if (ta) ta.focus();
    }, 30);
  }

  function searchWikiPages(c, query) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return [];
    const out = [];
    for (const p of wikiPagesList(c)) {
      const txt = p.kind === 'html' ? htmlToText(p.content) : plain(p.content || '');
      const low = txt.toLowerCase();
      let pos = 0, hits = 0;
      while ((pos = low.indexOf(q, pos)) >= 0 && hits < 4) {
        const s0 = Math.max(0, pos - 42), e0 = Math.min(txt.length, pos + q.length + 72);
        const snip = (s0 > 0 ? '…' : '') + txt.slice(s0, e0).replace(/\s+/g, ' ').trim() + (e0 < txt.length ? '…' : '');
        const exact = txt.slice(pos, Math.min(txt.length, pos + q.length + 30)).replace(/\s+/g, ' ').trim();
        out.push({ pageId: p.id, pageTitle: p.title || p.id, snip, exact });
        pos += q.length;
        hits++;
      }
      if (!hits && (p.title || '').toLowerCase().includes(q)) {
        out.push({ pageId: p.id, pageTitle: p.title || p.id, snip: p.title, exact: '' });
      }
    }
    return out.slice(0, 24);
  }

  function renderWikiSearch(el, c) {
    const box = el && el.querySelector('.wk-search');
    if (!box || !c) return;
    const s = sessionOf(c.id);
    const pages = wikiPagesList(c);
    if (!s.searchOpen || !pages.length) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    let inp = box.querySelector('#wkSearchIn');
    if (!inp) {
      box.innerHTML = `<div class="wk-srow">${ic('search')}<input id="wkSearchIn" type="search" placeholder="Find across all Wiki pages…" autocomplete="off" spellcheck="false"><span class="wk-scnt"></span><button type="button" class="ib" data-wkact="closesearch" title="Close search (Esc)">${ic('x')}</button></div><div class="wk-sres"></div>`;
      inp = box.querySelector('#wkSearchIn');
      inp.addEventListener('input', () => {
        s.searchQ = inp.value;
        fillWikiSearchRes(box, c, s.searchQ);
      });
      inp.addEventListener('keydown', (ev) => {
        if (ev.key === 'Escape') {
          ev.stopPropagation();
          s.searchOpen = false;
          s.searchQ = '';
          renderWikiSearch(el, c);
          updateWikiHeader();
        } else if (ev.key === 'Enter') {
          const first = box.querySelector('.wk-shit');
          if (first) first.click();
        }
      });
    }
    if (inp.value !== (s.searchQ || '')) inp.value = s.searchQ || '';
    fillWikiSearchRes(box, c, s.searchQ || '');
  }

  function fillWikiSearchRes(box, c, q) {
    const resEl = box.querySelector('.wk-sres');
    const cntEl = box.querySelector('.wk-scnt');
    if (!resEl || !cntEl) return;
    const trimmed = String(q || '').trim();
    if (!trimmed) {
      cntEl.textContent = '';
      resEl.innerHTML = '';
      return;
    }
    const hits = searchWikiPages(c, trimmed);
    cntEl.textContent = hits.length ? `${hits.length} match${hits.length === 1 ? '' : 'es'}` : 'No matches';
    resEl.innerHTML = hits.length
      ? hits.map((h) => `<button type="button" class="wk-shit" data-wkjump="${esc(h.pageId)}" data-wkjq="${esc(h.exact)}"><span class="wk-shpg">${esc(h.pageTitle)}</span><span class="wk-shsn">${esc(h.snip)}</span></button>`).join('')
      : '';
  }

  function renderWikiPane(opts = {}) {
    const c = state.conv;
    syncWikiTopBtn();
    const el = paneEls.get('wiki');
    if (!el || !c) return;
    const pages = wikiPagesList(c);
    const activeId = activeWikiPageId(c);
    if (c.ui && activeId) c.ui.wikiPage = activeId;
    updateWikiHeader();

    // Multi-page tabs
    const tabsEl = el.querySelector('.wk-tabs');
    if (tabsEl) {
      tabsEl.hidden = !pages.length;
      tabsEl.innerHTML = pages.map((p) => {
        const on = p.id === activeId;
        return `<button type="button" role="tab" aria-selected="${on}" class="wk-tab${on ? ' on' : ''}" data-wktab="${esc(p.id)}" title="${esc(p.title)} (⌘/Ctrl-click to open in a new window)">
          ${p.kind === 'html' ? `<span class="wk-tkind" title="Interactive HTML page">${ic('sparkle')}</span>` : ''}
          <span>${esc(p.title)}</span>
        </button>`;
      }).join('');
    }

    // Google Docs-style Review bar (shown after an agent edit so the reader can Compare / Undo / Redo / Keep)
    renderWikiSearch(el, c);
    const s = sessionOf(c.id);
    const revEl = el.querySelector('.wk-review');
    const rev = s.review && !s.busy ? s.review : null;
    if (revEl) {
      if (!rev || !pages.length) {
        revEl.hidden = true;
        revEl.innerHTML = '';
      } else {
        const pg = c.wiki && c.wiki.pages && c.wiki.pages[rev.pageId];
        const pgTitle = (pg && pg.title) || (rev.after && rev.after.title) || (rev.before && rev.before.title) || rev.pageId;
        const onEditedPage = activeId === rev.pageId;
        const hasBefore = !!(rev.before && rev.before.content);
        const canCompare = hasBefore && !!(rev.after && rev.after.content);
        revEl.hidden = false;
        revEl.classList.toggle('reverted', !!rev.reverted);
        revEl.innerHTML = `
          <span class="wk-rev-tag">${ic(rev.reverted ? 'jprev' : 'sparkle')}<span>${rev.reverted ? 'Viewing previous version' : 'Edited'} · <b>${esc(pgTitle)}</b></span></span>
          ${!onEditedPage && pg ? `<button type="button" class="wk-mini" data-wktab="${esc(rev.pageId)}">View page</button>` : ''}
          <span class="sp"></span>
          ${canCompare && onEditedPage ? `<button type="button" class="wk-mini${rev.diff ? ' on' : ''}" data-wkact="diff" aria-pressed="${!!rev.diff}" title="Highlight exact additions and removals">${ic('eye')}<span>${rev.diff ? 'Hide diff' : 'Compare'}</span></button>` : ''}
          ${s.undo.length ? `<button type="button" class="wk-mini" data-wkact="undo" title="Revert to previous version">${ic('jprev')}<span>Undo</span></button>` : ''}
          ${s.redo.length ? `<button type="button" class="wk-mini" data-wkact="redo" title="Re-apply edited version"><span class="wk-rflip">${ic('jprev')}</span><span>Redo</span></button>` : ''}
          <button type="button" class="wk-mini wk-keep" data-wkact="keepreview" title="Keep this version and dismiss review bar">${ic('check')}<span>Keep</span></button>
        `;
      }
    }

    // Active page viewport
    const viewEl = el.querySelector('.wk-view');
    if (viewEl) {
      if (!pages.length) {
        const hasAnyMsgs = Object.values(c.msgs || {}).some((m) => m && (m.role === 'user' || m.role === 'assistant'));
        viewEl.innerHTML = `<div class="wk-empty">
          <div class="wk-eico">${ic('wiki')}</div>
          <h2>Living Wiki</h2>
          <p>Distill what you’ve figured out across this conversation into clean, interlinked pages — Markdown reference pages and optional interactive HTML views — with deep links back into the exact chats.</p>
          ${s.busy
            ? `<div class="wk-building">Building your Wiki… watch progress in the editor panel.</div>`
            : `<div class="wk-starter">
                <textarea id="wkStartNote" rows="2" placeholder="Optional direction (e.g. “Make an interactive HTML overview + Markdown pages per concept”)…"></textarea>
                <div class="wk-sacts">
                  <button type="button" class="mbtn primary" data-wkact="buildstarter"${hasAnyMsgs || c.doc ? '' : ' disabled'}>${ic('sparkle')}<span>Build Wiki from this conversation</span></button>
                </div>
                ${!hasAnyMsgs && !c.doc ? '<div class="wk-shint">Ask a question or attach a document first so the Wiki has something to synthesize.</div>' : ''}
              </div>`}
        </div>`;
      } else {
        const page = c.wiki.pages[activeId];
        if (rev && rev.diff && rev.pageId === activeId && rev.before && rev.after) {
          viewEl.innerHTML = renderWikiDiffHtml(rev.before.content || '', rev.after.content || '', page.kind === 'html');
          requestAnimationFrame(() => {
            const hunk = viewEl.querySelector('.wk-dl.mod, .wk-dl.add, .wk-dl.rem');
            if (hunk) hunk.scrollIntoView({ block: 'center', behavior: 'instant' });
          });
        } else if (page.kind === 'html') {
          const branches = wikiBranches(c, page.id);
          let wrap = viewEl.querySelector('.wk-html-wrap');
          if (!wrap) {
            viewEl.innerHTML = `<div class="wk-html-wrap"><div class="wk-hchips"></div></div>`;
            wrap = viewEl.querySelector('.wk-html-wrap');
          }
          const chipsEl = wrap.querySelector('.wk-hchips');
          if (chipsEl) {
            chipsEl.replaceChildren();
            if (branches.length) {
              for (const b of branches) chipsEl.appendChild(makeBranchChip(b));
              chipsEl.hidden = false;
            } else {
              chipsEl.hidden = true;
            }
          }
          const pageState = wikiPageState(c, page.id);
          const wantKey = `${c.id}\0${page.id}\0${page.content || ''}`;
          const wantStateSig = wikiStateSig(pageState);
          let iframe = wrap.querySelector('iframe.wiki-frame');
          if (!iframe || iframe.__wkKey !== wantKey || iframe.__wkStateSig !== wantStateSig) {
            // Mount a fresh iframe whenever the page/content/synced state changes so top-level const/let and
            // listeners start in a clean JS realm, while redundant pane redraws leave live page DOM intact.
            if (iframe) iframe.remove();
            iframe = document.createElement('iframe');
            iframe.className = 'wiki-frame';
            iframe.setAttribute('sandbox', 'allow-scripts');
            iframe.setAttribute('src', 'wiki-frame.html');
            iframe.setAttribute('aria-label', 'Wiki interactive page');
            iframe.__wkPageId = page.id;
            iframe.__wkKey = wantKey;
            iframe.__wkStateSig = wantStateSig;
            wrap.appendChild(iframe);
            const savedY = Number(c.ui && c.ui.wspot && c.ui.wspot[page.id]) || 0;
            pendingFrameRender = {
              type: 'wiki:render',
              pageId: page.id,
              html: page.content || '',
              state: pageState,
              scrollTop: savedY,
              ...currentThemePayload(),
            };
          }
        } else {
          // Markdown page: full Digress renderRich + doc citations + wiki/ref links + branch highlights!
          const prevMd = viewEl.querySelector('.wk-md');
          const samePage = !!(prevMd && prevMd.dataset.wikipage === page.id && prevMd.dataset.wkconv === c.id && prevMd.dataset.wkseen === '1' && viewEl.clientHeight > 0 && !el.classList.contains('rail'));
          const keepTop = samePage ? viewEl.scrollTop : 0;
          const prevMmH = samePage ? [...prevMd.querySelectorAll('.mermaid-box')].map((b) => b.offsetHeight) : [];
          let durable = null;
          if (samePage) {
            const charRectOf = (node, off) => {
              if (!node || !node.length) return null;
              const rg = document.createRange(), a = Math.min(off, node.length - 1);
              rg.setStart(node, a); rg.setEnd(node, a + 1);
              return rg.getClientRects()[0] || rg.getBoundingClientRect();
            };
            const vr = viewEl.getBoundingClientRect();
            const bt = opts && opts.anchorTid && T(opts.anchorTid);
            if (bt && bt.anchorRange && Number.isFinite(bt.anchorRange.s)) {
              const at = charAt(prevMd, bt.anchorRange.s), cr = at && charRectOf(at[0], at[1]);
              if (cr && cr.height && cr.bottom >= vr.top && cr.top <= vr.bottom) {
                durable = { at: bt.anchorRange.s, y: cr.top - vr.top, clampBottom: true };
              }
            }
            if (!durable) {
              if (keepTop <= 2) durable = { top: true };
              else {
                const cap = app.captureScrollSpot(viewEl, prevMd);
                if (cap && cap.node && cap.node.isConnected && prevMd.contains(cap.node)) {
                  const s = cap.node.nodeValue || '';
                  let off = Math.min(cap.off, Math.max(0, s.length - 1));
                  while (off > 0 && /\s/.test(s[off])) off--;
                  const pos = charPos(prevMd, cap.node, off);
                  if (pos >= 0) durable = { at: pos, y: cap.y };
                }
              }
            }
          }
          const pb = document.createElement('div');
          pb.className = 'wk-md-body';
          const md = document.createElement('div');
          md.className = 'body wk-md';
          md.dataset.wikipage = page.id;
          md.dataset.wkconv = c.id;
          if (el.isConnected && viewEl.clientHeight > 0 && !el.classList.contains('rail')) md.dataset.wkseen = '1';
          renderRich(md, page.content || '', true, { defer: true });
          enableWikiCheckboxes(md);
          if (c.doc) linkPages(md);
          linkWikiRefs(md);
          const unmatched = applyWikiAnchors(md, page.id);
          if (prevMmH.length) md.querySelectorAll('.mermaid-box').forEach((m, i) => { if (prevMmH[i] > 40 && !m.dataset.done) m.style.minHeight = prevMmH[i] + 'px'; });
          pb.appendChild(md);
          if (unmatched.length) {
            const cw = document.createElement('div');
            cw.className = 'bchips wk-uchips';
            for (const t of unmatched) cw.appendChild(makeBranchChip(t));
            pb.appendChild(cw);
          }
          if (samePage) {
            if (el.__stopWkHold) el.__stopWkHold();
            clearTimeout(el.__wkSpotT);
            el.__wkSpotT = 0;
            const gen = (el.__wkRestGen = (el.__wkRestGen || 0) + 1);
            el.__wkRestoring = true;
            viewEl.replaceChildren(pb);
            hydrateRich(md);
            if (durable && durable.top) {
              viewEl.scrollTop = 0;
              el.__wkSpot = { top: true };
            } else if (durable && durable.at != null) {
              const a = charAt(md, durable.at);
              if (a) {
                el.__wkSpot = { node: a[0], off: a[1], y: durable.y, ...(durable.clampBottom ? { clampBottom: true } : {}) };
                app.restoreScrollSpot(viewEl, el.__wkSpot, 1);
              } else {
                viewEl.scrollTop = keepTop;
                el.__wkSpot = app.captureScrollSpot(viewEl, pb);
              }
            } else {
              viewEl.scrollTop = keepTop;
              el.__wkSpot = app.captureScrollSpot(viewEl, pb);
            }
            el.__wkSpotTop = viewEl.scrollTop;
            el.__wkLag = false;
            keepWikiSpot(page.id, viewEl.scrollTop);
            requestAnimationFrame(() => requestAnimationFrame(() => {
              if (el.__wkRestGen === gen) { el.__wkRestoring = false; el.__wkSpotTop = viewEl.scrollTop; }
            }));
          } else {
            el.__wkSpot = null;
            viewEl.replaceChildren(pb);
            hydrateRich(md);
            restoreWikiSpot(page.id);
          }
        }
      }
    }

    renderAgentDrawer(el);
    invalidate('wires-soon');
  }

  function selectWikiPage(slug) {
    const c = state.conv;
    if (!c || !c.wiki || !c.wiki.pages) return;
    const clean = slugify(slug);
    const id = c.wiki.pages[slug] ? slug : (c.wiki.pages[clean] ? clean : null);
    if (!id) { toast(`Wiki page “${slug}” not found.`); return; }
    flushWikiSpot();
    c.ui.wikiPage = id;
    if (app.recordVisit) app.recordVisit({ tid: 'wiki', wikiSlug: id });
    renderWikiPane();
    save();
  }

  function openWikiPane(pageId) {
    const c = state.conv;
    if (!c) return;
    if (pageId && c.wiki && c.wiki.pages && c.wiki.pages[pageId]) {
      c.ui.wikiPage = pageId;
    }
    if (app.recordVisit) app.recordVisit({ tid: 'wiki', wikiSlug: c.ui.wikiPage || '' });
    if (c.ui.view === 'canvas') {
      if (!c.ui.open.includes('wiki')) c.ui.open.push('wiki');
      c.ui.collapsed = c.ui.collapsed.filter((x) => x !== 'wiki');
      invalidate('canvas');
      focusCard('wiki');
      syncWikiTopBtn();
      save();
      return;
    }
    if (!c.ui.open.includes('wiki')) {
      const di = c.ui.open.indexOf('doc');
      c.ui.open.splice(di >= 0 ? di + 1 : 0, 0, 'wiki');
    }
    c.ui.collapsed = c.ui.collapsed.filter((x) => x !== 'wiki');
    invalidate('panes');
    invalidate('map');
    if (app.CANVAS_MOD) app.CANVAS_MOD.lastPane = { cid: c.id, tid: 'wiki' };
    markCur();
    revealPane('wiki');
    renderWikiPane();
    save();
  }

  function toggleWikiPane() {
    const c = state.conv;
    if (!c) return;
    if (c.ui.open.includes('wiki') && !isCollapsed('wiki') && c.ui.view === 'panes') {
      revealPane('wiki');
      return;
    }
    openWikiPane();
  }

  // ---- Tool execution for the Wiki Agent ----
  function toolStepLabel(name, inp) {
    const i = inp || {};
    if (name === 'list_branches') return 'Scanning conversation branches…';
    if (name === 'read_branch') {
      const t = T(i.thread);
      return `Reading ${i.thread === 'main' ? 'main thread' : `branch “${trunc((t && t.title) || i.thread || '', 36)}”`}…`;
    }
    if (name === 'search_conversation') return `Searching conversation for ${(i.queries || []).slice(0, 2).map((q) => `“${q}”`).join(', ')}…`;
    if (name === 'wiki_list_pages') return 'Checking existing Wiki pages…';
    if (name === 'wiki_read_page') return `Reading Wiki page “${i.id || ''}”…`;
    if (name === 'wiki_write_page') return `Writing ${i.kind === 'html' ? 'HTML' : 'Markdown'} page “${i.title || i.id || ''}”…`;
    if (name === 'wiki_patch_page') return `Updating Wiki page “${i.id || ''}”…`;
    if (name === 'wiki_delete_page') return `Deleting Wiki page “${i.id || ''}”…`;
    if (name === 'wiki_reorder_pages') return 'Reordering Wiki pages…';
    return `Running ${name}…`;
  }

  async function runWikiTool(name, input, ctx) {
    const c = ctx.conv;
    const inp = input && typeof input === 'object' ? input : {};
    const ok = (text) => ({ parts: [{ type: 'text', text }] });
    const err = (text) => ({ error: text });

    if (DOC_TOOL_NAMES.includes(name)) {
      if (!c.doc) return err('This conversation has no attached document.');
      return await runDocTool(name, inp, 'main', c.id);
    }

    if (name === 'list_branches') {
      const done = (c.wiki && c.wiki.done) || {};
      const lines = [];
      for (const t of Object.values(c.threads || {})) {
        if (!t || t.hidden) continue;
        const mids = (c.order[t.id] || []).filter((id) => {
          const m = c.msgs[id];
          return m && (m.role === 'user' || m.role === 'assistant');
        });
        const ld = done[t.id];
        const idx = ld ? mids.indexOf(ld) : -1;
        const newN = idx >= 0 ? mids.length - 1 - idx : mids.length;
        const origin = t.id === 'main' ? 'root'
          : t.anchorMsg === 'DOC' ? 'from document'
          : t.anchorMsg === 'WIKI' ? (t.anchorWikiPage ? `from Wiki page "${t.anchorWikiPage}"` : 'from Wiki')
          : `from ${t.parent}`;
        lines.push(`- id: "${t.id}" | title: "${t.id === 'main' ? 'Main thread' : (t.title || 'Branch')}" | ${origin}${t.alt ? ' (alt version)' : ''} | msgs: ${mids.length} (${newN} new)${t.anchorText ? ` | passage: "${trunc(t.anchorText, 120)}"` : ''}`);
      }
      if (c.doc) lines.unshift(`Attached document: "${c.doc.name || 'Document'}" (kind: ${c.doc.kind || 'text'}) — use search / read_pages / view_page to inspect it.`);
      return ok(lines.length ? lines.join('\n') : 'No threads or messages in this conversation yet.');
    }

    if (name === 'read_branch') {
      const tid = String(inp.thread || 'main');
      const t = c.threads[tid];
      if (!t) return err(`No thread with id "${tid}". Call list_branches to see valid thread ids.`);
      const allIds = c.order[tid] || [];
      const from = Math.max(0, Number(inp.from || 0) | 0);
      const limit = Math.min(40, Math.max(1, Number(inp.limit || 20) | 0));
      const charOffset = Math.max(0, Number(inp.charOffset || 0) | 0);
      const slice = allIds.slice(from, from + limit);
      if (slice.length) ctx.readThreads.add(tid);
      const out = [`Thread "${tid}" (${tid === 'main' ? 'Main thread' : (t.title || 'Branch')}) — messages ${from + 1}..${from + slice.length} of ${allIds.length}`];
      if (t.anchorText) out.push(`Anchored to: “${trunc(t.anchorText, 240)}”`);
      const imgParts = [];
      const MAX_TOOL_IMGS = 4;
      const canImages = !!(io.llm && io.llm.supportsImages);
      for (let idx = 0; idx < slice.length; idx++) {
        const mid = slice[idx];
        const m = c.msgs[mid];
        if (!m) continue;
        const role = m.role === 'note' ? 'takeaway' : m.role;
        const link = `#ref=t/${encodeURIComponent(tid)}/m/${encodeURIComponent(mid)}`;
        const body = formatBranchMessage(m.content || '', link, {
          maxChars: 12000,
          charOffset: idx === 0 ? charOffset : 0,
          msgIndex: from + idx,
          thread: tid,
        });
        const imgs = Array.isArray(m.images) ? m.images : [];
        let imgNote = '';
        if (imgs.length) {
          const attached = [];
          for (const ref of imgs) {
            if (canImages && imgParts.length < MAX_TOOL_IMGS) {
              try {
                const b = await imageBlob(ref);
                imgParts.push({ type: 'image', mediaType: b.type, data: await blobB64(b) });
                attached.push(`image ${imgParts.length}`);
              } catch (_) {
                attached.push('image unavailable');
              }
            } else {
              attached.push(canImages ? 'additional image omitted' : 'image omitted: model route does not accept images');
            }
          }
          imgNote = `\n[Attached images in this message: ${attached.join(', ')}]`;
        }
        const citeHint = (m.content || '').trim() ? `${link}?q=<5-to-10-verbatim-words>` : link;
        out.push(`\n[${role} ${mid}] (cite as ${citeHint})${imgNote}\n${body}`);
      }
      if (from + slice.length < allIds.length) {
        out.push(`\n(${allIds.length - from - slice.length} more messages follow; call read_branch with from=${from + slice.length}.)`);
      }
      return { parts: [{ type: 'text', text: out.join('\n') }, ...imgParts] };
    }

    if (name === 'search_conversation') {
      const queries = Array.isArray(inp.queries) ? inp.queries.map((q) => String(q || '').trim()).filter(Boolean).slice(0, 6) : [];
      if (!queries.length) return err('Provide at least one search query.');
      const blocks = [];
      for (const q of queries) {
        const ql = q.toLowerCase();
        const toks = ql.split(/\s+/).filter(Boolean);
        const hits = [];
        for (const [tid, mids] of Object.entries(c.order || {})) {
          const t = c.threads[tid];
          if (!t || t.hidden) continue;
          for (const mid of mids) {
            const m = c.msgs[mid];
            if (!m || !m.content) continue;
            const txt = plain(m.content);
            const low = txt.toLowerCase();
            const pos = low.indexOf(ql);
            const score = pos >= 0 ? 10 : toks.filter((w) => low.includes(w)).length;
            if (score <= 0) continue;
            const at = pos >= 0 ? pos : Math.max(0, low.indexOf(toks.find((w) => low.includes(w)) || ''));
            const snip = txt.slice(Math.max(0, at - 80), Math.min(txt.length, at + 220)).replace(/\s+/g, ' ').trim();
            const link = `#ref=t/${encodeURIComponent(tid)}/m/${encodeURIComponent(mid)}`;
            hits.push({ score, line: `- [${tid === 'main' ? 'Main' : (t.title || tid)}] (${link}): …${snip}…` });
          }
        }
        hits.sort((a, b) => b.score - a.score);
        blocks.push(`Query "${q}":\n` + (hits.length ? hits.slice(0, 8).map((h) => h.line).join('\n') : '(no matches in chat messages)'));
      }
      return ok(blocks.join('\n\n'));
    }

    if (name === 'wiki_list_pages') {
      const pages = wikiPagesList(c);
      if (!pages.length) return ok('The Wiki currently has no pages yet.');
      return ok(pages.map((p, idx) =>
        `${idx + 1}. id: "${p.id}" | title: "${p.title}" | kind: "${p.kind}" | ${(p.content || '').length} chars`
      ).join('\n'));
    }

    if (name === 'wiki_read_page') {
      const id = String(inp.id || '');
      const p = c.wiki && c.wiki.pages && c.wiki.pages[id];
      if (!p) return err(`No Wiki page with id "${id}". Call wiki_list_pages to see existing pages.`);
      return ok(`# ${p.title} (id: ${p.id}, kind: ${p.kind})\n\n${p.content || ''}`);
    }

    // ---- Write tools (snapshot once per agent turn before first mutation) ----
    const beforeMutate = () => {
      if (!ctx.snapshotted) {
        pushUndo(c);
        ctx.snapshotted = true;
      }
      ctx.mutated = true;
    };

    if (name === 'wiki_write_page') {
      const id = slugify(inp.id || inp.title);
      const title = String(inp.title || id).replace(/\s+/g, ' ').trim().slice(0, 80) || id;
      const kind = inp.kind === 'html' ? 'html' : 'md';
      const content = String(inp.content || '');
      if (!content.trim()) return err('Page content cannot be empty.');
      if (content.length > MAX_PAGE_BYTES) return err(`Page content exceeds the ${MAX_PAGE_BYTES} character limit.`);
      beforeMutate();
      const w = ensureWiki(c);
      const existed = !!w.pages[id];
      w.pages[id] = { id, title, kind, content, updated: Date.now() };
      if (!w.order.includes(id)) w.order.push(id);
      w.updated = Date.now();
      if (!c.ui.wikiPage || !w.pages[c.ui.wikiPage]) c.ui.wikiPage = id;
      ctx.touchedPages.push(id);
      refreshAfterWikiChange();
      return ok(`${existed ? 'Updated' : 'Created'} ${kind} page "${title}" (id: "${id}", ${content.length} chars).`);
    }

    if (name === 'wiki_patch_page') {
      const id = String(inp.id || '');
      const w = c.wiki;
      const p = w && w.pages && w.pages[id];
      if (!p) return err(`No Wiki page with id "${id}". Call wiki_list_pages first.`);
      const oldText = String(inp.old_text || '');
      const newText = String(inp.new_text ?? '');
      if (!oldText) return err('old_text must be non-empty.');
      const idx = p.content.indexOf(oldText);
      if (idx < 0) return err(`old_text was not found verbatim in page "${id}". Call wiki_read_page("${id}") to check its exact text.`);
      beforeMutate();
      const updated = p.content.slice(0, idx) + newText + p.content.slice(idx + oldText.length);
      if (updated.length > MAX_PAGE_BYTES) return err('Patched page exceeds size limit.');
      p.content = updated;
      if (typeof inp.title === 'string' && inp.title.trim()) p.title = inp.title.trim().slice(0, 80);
      p.updated = w.updated = Date.now();
      ctx.touchedPages.push(id);
      refreshAfterWikiChange();
      return ok(`Patched page "${p.title}" (id: "${id}", now ${p.content.length} chars).`);
    }

    if (name === 'wiki_delete_page') {
      const id = String(inp.id || '');
      const w = c.wiki;
      if (!w || !w.pages || !w.pages[id]) return err(`No Wiki page with id "${id}".`);
      beforeMutate();
      const title = w.pages[id].title;
      delete w.pages[id];
      if (w.state && Object.prototype.hasOwnProperty.call(w.state, id)) {
        delete w.state[id];
        if (!Object.keys(w.state).length) delete w.state;
      }
      w.order = (w.order || []).filter((x) => x !== id);
      w.updated = Date.now();
      if (c.ui.wikiPage === id) c.ui.wikiPage = w.order[0] || '';
      refreshAfterWikiChange();
      return ok(`Deleted Wiki page "${title}" (id: "${id}").`);
    }

    if (name === 'wiki_reorder_pages') {
      const w = c.wiki;
      if (!w || !w.pages) return err('Wiki has no pages yet.');
      const req = Array.isArray(inp.order) ? inp.order.map(String) : [];
      const next = [];
      for (const id of req) if (w.pages[id] && !next.includes(id)) next.push(id);
      for (const id of Object.keys(w.pages)) if (!next.includes(id)) next.push(id);
      beforeMutate();
      w.order = next;
      w.updated = Date.now();
      refreshAfterWikiChange();
      return ok(`Reordered Wiki pages: ${next.join(', ')}.`);
    }

    return err(`Unknown Wiki tool "${name}".`);
  }

  function refreshAfterWikiChange() {
    const c = state.conv;
    if (!c) return;
    renderWikiPane();
    renderWikiChatPane();
    syncBranchHeaders(c);
    if (c.doc) app.updateHeader('doc');
    invalidate('map');
    invalidate('conv-list');
    if (c.ui.view === 'canvas') invalidate('canvas');
    save();
  }

  // ---- Running the Wiki Agent ----
  async function runWikiAgent(promptText, opts = {}) {
    const c = state.conv;
    if (!c) return;
    const s = sessionOf(c.id);
    if (s.busy) { toast('The Wiki editor is already working.'); return; }
    await io.ready;
    if (!io.llm || !io.llm.ready || !(await io.llm.ready().catch(() => false))) {
      toast('Building or editing a Wiki needs a connected model.');
      return;
    }
    if (!io.llm.supportsTools) {
      toast('The connected model route does not support tools, which the Wiki editor needs.');
      return;
    }
    if (!isWikiChatPopped(c)) s.open = true;
    s.histOpen = false;
    const displayUser = opts.display || promptText;
    const chat = activeWikiChat(c, displayUser);
    const uMsg = { role: 'user', content: displayUser };
    if (opts.reviewPage) {
      uMsg.pageId = opts.reviewPage;
      uMsg.pageTitle = opts.reviewTitle || (c.wiki && c.wiki.pages && c.wiki.pages[opts.reviewPage] && c.wiki.pages[opts.reviewPage].title) || opts.reviewPage;
    }
    if (opts.quote) uMsg.quote = trunc(opts.quote, 240);
    chat.msgs.push(uMsg);
    const a = { role: 'assistant', content: '', pending: true, steps: [] };
    chat.msgs.push(a);
    chat.updated = Date.now();

    const ctrl = new AbortController();
    const run = runId();
    let stopped = false;
    const busyKind = opts.foldTid ? 'fold' : (opts.catchupTids ? 'catchup' : (opts.switchToFirst ? 'build' : 'edit'));
    const busyLabel = opts.busyLabel || (busyKind === 'fold' ? 'Folding…' : busyKind === 'catchup' ? 'Folding in…' : busyKind === 'build' ? 'Building…' : 'Updating…');
    s.busy = {
      kind: busyKind,
      label: busyLabel,
      foldTid: opts.foldTid || null,
      tids: opts.catchupTids || (opts.foldTid ? [opts.foldTid] : null),
      stop: () => {
        stopped = true;
        io.llm.stop && io.llm.stop(run).catch(() => {});
        ctrl.abort();
      },
    };
    if (opts.startToast) toast(opts.startToast);
    renderWikiPane();
    renderWikiChatPane();
    syncBranchHeaders(c);

    const ctx = { conv: c, snapshotted: false, mutated: false, readThreads: new Set(), touchedPages: [] };
    const toolNames = [...WIKI_TOOL_NAMES, ...(c.doc ? DOC_TOOL_NAMES : [])];
    const system = PROMPTS.wiki.system(c.title, !!c.doc, c.doc && c.doc.name);
    const model = modelFor('main', c) || resolvedModel();
    const web = !!(settings.web && io.llm && (io.llm.supportsWebFor ? io.llm.supportsWebFor(model) : io.llm.supportsWeb));
    const promptWithWeb = web ? promptText + PROMPTS.webOn : promptText;
    // Build multi-turn messages from the active persistent editor session (last 16 messages)
    const history = chat.msgs.filter((m) => m !== a && !m.error).slice(-16).map((m, idx, arr) => ({
      role: m.role,
      content: (idx === arr.length - 1 && m.role === 'user') ? promptWithWeb : m.content,
    }));

    const effort = settings.effort || 'auto';
    let raf = 0;
    const redrawSoon = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (state.conv === c) renderAgentDrawer(paneEls.get('wiki'));
      });
    };

    const stepMap = new Map();
    let seenSearches = 0;
    const finishSearchSteps = () => {
      for (const st of a.steps) if (st.search && !st.done) st.done = true;
    };
    const tools = {
      names: toolNames,
      run: async (name, input) => {
        const res = await runWikiTool(name, input, ctx);
        for (let i = a.steps.length - 1; i >= 0; i--) {
          if (!a.steps[i].done) { a.steps[i].done = true; break; }
        }
        redrawSoon();
        return res;
      },
    };
    const onSearch = (x) => {
      if (x && Array.isArray(x.searches) && x.searches.length > seenSearches) {
        finishSearchSteps();
        for (; seenSearches < x.searches.length; seenSearches++) {
          a.steps.push({ label: `Searching the web for “${trunc(x.searches[seenSearches], 60)}”…`, done: false, search: true });
        }
        redrawSoon();
      }
    };
    const onTool = (call, done) => {
      finishSearchSteps();
      const id = call && call.id;
      if (done) {
        const st = (id && stepMap.get(id)) || a.steps.find((x) => !x.done);
        if (st) st.done = true;
      } else {
        const st = { label: toolStepLabel(call.name, call.input), done: false };
        a.steps.push(st);
        if (id) stepMap.set(id, st);
      }
      redrawSoon();
    };

    try {
      const r = await io.llm.complete({
        system,
        messages: history,
        model,
        effort,
        web,
        tools,
        run,
        signal: ctrl.signal,
        onText: (t) => { finishSearchSteps(); a.content = t; redrawSoon(); },
        onSearch,
        onTool,
      });
      a.content = r.text || (ctx.mutated ? 'Updated the Wiki.' : '');
      if (c.wiki && (ctx.mutated || (opts.foldTid && ctx.readThreads.has(opts.foldTid)))) {
        // Record checkpoints for threads read during this update (plus explicitly folded thread)
        if (opts.foldTid) ctx.readThreads.add(opts.foldTid);
        for (const tid of ctx.readThreads) {
          const mids = (c.order[tid] || []).filter((id) => {
            const m = c.msgs[id];
            return m && (m.role === 'user' || m.role === 'assistant') && !m.pending;
          });
          if (mids.length) c.wiki.done[tid] = mids[mids.length - 1];
        }
      }
      if (ctx.mutated && c.wiki) {
        // Switch to the first newly touched page if active page was deleted or starter just ran
        if (ctx.touchedPages.length && (!c.ui.wikiPage || !c.wiki.pages[c.ui.wikiPage] || opts.switchToFirst)) {
          c.ui.wikiPage = c.wiki.order[0] || ctx.touchedPages[0];
        }
        // Set up Google Docs-style Review Bar AND record a persistent Edit History entry
        const targetId = opts.reviewPage && c.wiki.pages[opts.reviewPage]
          ? opts.reviewPage
          : (ctx.touchedPages.find((id) => c.wiki.pages[id]) || '');
        if (targetId && s.undo.length) {
          const prevSnap = s.undo[s.undo.length - 1];
          const prevPg = prevSnap && prevSnap.pages && prevSnap.pages[targetId];
          const nowPg = c.wiki.pages[targetId];
          if (nowPg && (!prevPg || prevPg.content !== nowPg.content)) {
            const ed = recordWikiEdit(c, {
              pageId: targetId,
              pageTitle: nowPg.title || targetId,
              pageKind: nowPg.kind || 'md',
              quote: opts.quote ? trunc(opts.quote, 240) : '',
              label: opts.editLabel || displayUser,
              before: prevPg ? (prevPg.content || '') : '',
              after: nowPg.content || '',
              chatId: chat.id,
            });
            if (ed) a.editId = ed.id;
            if (prevPg || opts.reviewPage) {
              c.ui.wikiPage = targetId;
              s.review = {
                pageId: targetId,
                before: prevPg ? { title: prevPg.title, kind: prevPg.kind, content: prevPg.content || '' } : null,
                after: { title: nowPg.title, kind: nowPg.kind, content: nowPg.content || '' },
                diff: false,
                reverted: false,
              };
            }
          }
        }
      }
      if (state.conv === c) {
        if (opts.foldTid) {
          toast(ctx.mutated
            ? `Folded “${trunc(opts.foldTitle || 'branch', 40)}” into Wiki`
            : `Checked “${trunc(opts.foldTitle || 'branch', 40)}” — Wiki already up to date`);
        } else if (opts.catchupTids) {
          toast(ctx.mutated ? 'Folded new chats into Wiki' : 'Wiki is already up to date');
        }
      }
    } catch (e) {
      if (e && e.text) a.content = e.text;
      a.error = stopped || ctrl.signal.aborted ? 'Stopped.' : ((e && e.message) || 'Something went wrong.');
    } finally {
      delete a.pending;
      if (a.steps) a.steps.forEach((st) => { st.done = true; });
      chat.updated = Date.now();
      s.busy = null;
      if (state.conv === c) {
        save();
        renderWikiPane();
        renderWikiChatPane();
        syncBranchHeaders(c);
        invalidate('map');
        invalidate('conv-list');
      }
    }
  }

  function sendWikiPrompt() {
    const host = isWikiChatPopped(state.conv) ? paneEls.get('wiki-chat') : paneEls.get('wiki');
    const ta = host && host.querySelector('#wkAgentIn');
    if (!ta) return;
    const text = ta.value.trim();
    const pages = wikiPagesList(state.conv);
    if (!text && pages.length) return;
    ta.value = '';
    autosize(ta);
    if (!pages.length) {
      runWikiAgent(PROMPTS.wiki.starter(text), { display: text || 'Build starter Wiki from this conversation', switchToFirst: true });
    } else {
      runWikiAgent(text);
    }
  }

  function catchUpWiki() {
    const c = state.conv;
    if (!c) return;
    const items = unfoldedThreads(c);
    if (!items.length) { toast('The Wiki is already caught up with all branches.'); return; }
    const summary = items.map((x) => `- ${x.title} (id: ${x.tid}): ${x.count} new message${x.count === 1 ? '' : 's'}`).join('\n');
    openWikiPane();
    runWikiAgent(PROMPTS.wiki.catchUp(summary), {
      display: `Fold in ${items.reduce((n, x) => n + x.count, 0)} new messages across ${items.length} thread${items.length === 1 ? '' : 's'}`,
      catchupTids: items.map((x) => x.tid),
      busyLabel: 'Folding in…',
      startToast: `Folding ${items.length} thread${items.length === 1 ? '' : 's'} into Wiki…`,
    });
  }

  function foldBranchIntoWiki(tid, note = '') {
    const c = state.conv;
    const t = c && T(tid);
    if (!c || !t) return;
    const title = tid === 'main' ? 'Main thread' : (t.title || 'Branch');
    openWikiPane();
    const pages = wikiPagesList(c);
    if (!pages.length) {
      const dir = `Focus especially on branch “${title}” (thread id: ${tid}).${note ? ' ' + note : ''}`;
      runWikiAgent(PROMPTS.wiki.starter(dir), {
        display: `Build Wiki from “${title}”`,
        foldTid: tid,
        foldTitle: title,
        busyLabel: 'Building…',
        startToast: `Building Wiki from “${trunc(title, 40)}”…`,
        switchToFirst: true,
      });
      return;
    }
    runWikiAgent(
      PROMPTS.wiki.foldBranch(tid, title, note, isWikiBranch(t)),
      {
        display: `Fold “${title}” into Wiki${note ? `: ${note}` : ''}`,
        foldTid: tid,
        foldTitle: title,
        busyLabel: 'Folding…',
        startToast: `Folding “${trunc(title, 40)}” into Wiki…`,
      }
    );
  }

  function editWikiPassage(pageId, quote, instruction) {
    const c = state.conv;
    if (!c || !c.wiki || !c.wiki.pages || !c.wiki.pages[pageId]) return;
    const p = c.wiki.pages[pageId];
    const cleanQ = String(quote || '').replace(/\s+/g, ' ').trim();
    const instr = String(instruction || '').trim();
    if (!instr) return;
    openWikiPane(pageId);
    runWikiAgent(
      PROMPTS.wiki.editPassage(pageId, p.title || pageId, cleanQ, instr),
      { display: instr, editLabel: instr, reviewPage: pageId, reviewTitle: p.title || pageId, quote: cleanQ }
    );
  }

  function onWikiPaneClick(e) {
    const c = state.conv;
    if (!c) return;

    // Wiki internal page link inside Markdown
    const wp = e.target.closest('a.wpage[data-wikipage]');
    if (wp) {
      e.preventDefault();
      e.stopPropagation();
      if (e.metaKey || e.ctrlKey) openWikiWindow(c.id, wp.dataset.wikipage);
      else selectWikiPage(wp.dataset.wikipage);
      return;
    }

    // Source citation link (#ref=...) inside Markdown or editor summary
    const wr = e.target.closest('a.wref[data-wikiref]');
    if (wr) {
      e.preventDefault();
      e.stopPropagation();
      clickCite(wr, !!(e.metaKey || e.ctrlKey));
      return;
    }

    // Multi-page tab click
    const tab = e.target.closest('[data-wktab]');
    if (tab) {
      e.stopPropagation();
      if (e.metaKey || e.ctrlKey) openWikiWindow(c.id, tab.dataset.wktab);
      else selectWikiPage(tab.dataset.wktab);
      return;
    }

    // Quick chip in agent drawer: prefill the editor composer so the learner can review or edit before sending
    const chip = e.target.closest('[data-wkchip]');
    if (chip) {
      e.stopPropagation();
      const v = chip.dataset.wkchip || '';
      const host = chip.closest('.wk-agent, .pane[data-tid="wiki-chat"]') || (isWikiChatPopped(c) ? paneEls.get('wiki-chat') : paneEls.get('wiki'));
      const ta = host && host.querySelector('#wkAgentIn');
      if (ta) {
        ta.value = v;
        autosize(ta);
        host.querySelectorAll('.wka-chips .chip[data-wkchip]').forEach((b) => b.classList.toggle('picked', b === chip));
        ta.focus({ preventScroll: true });
        ta.setSelectionRange(ta.value.length, ta.value.length);
      }
      return;
    }

    // History tab switcher (Sessions | Edits) & Edit History actions (jump, diff, restore)
    const htab = e.target.closest('[data-wkhtab]');
    if (htab) {
      e.stopPropagation();
      const s = sessionOf(c.id);
      s.histTab = htab.dataset.wkhtab === 'edits' ? 'edits' : 'sessions';
      renderAgentDrawer(paneEls.get('wiki'));
      return;
    }
    const jumpBtn = e.target.closest('[data-wkjump]');
    if (jumpBtn) {
      e.stopPropagation();
      jumpToWikiSpot(jumpBtn.dataset.wkjump, jumpBtn.dataset.wkjq || '');
      return;
    }
    const edGo = e.target.closest('[data-wkeditgo]');
    if (edGo) {
      e.stopPropagation();
      const ed = wikiEditsList(c).find((x) => x.id === edGo.dataset.wkeditgo);
      if (ed) jumpToWikiSpot(ed.pageId, ed.quote || '');
      return;
    }
    const edDiff = e.target.closest('[data-wkeditdiff]');
    if (edDiff) {
      e.stopPropagation();
      openHistoricalDiff(edDiff.dataset.wkeditdiff);
      return;
    }
    const edRest = e.target.closest('[data-wkeditrestore]');
    if (edRest) {
      e.stopPropagation();
      restoreHistoricalEdit(edRest.dataset.wkeditrestore);
      return;
    }

    // Saved editor session selection / deletion
    const pickChat = e.target.closest('[data-wkchat]');
    if (pickChat) {
      e.stopPropagation();
      const cid = pickChat.dataset.wkchat;
      const s = sessionOf(c.id);
      if (s.busy) { toast('Wait for the current edit to finish before switching sessions.'); return; }
      if (c.wiki && c.wiki.chats && c.wiki.chats[cid]) {
        c.wiki.activeChat = cid;
        s.fresh = false;
        s.histOpen = false;
        renderAgentDrawer(paneEls.get('wiki'));
        save();
      }
      return;
    }

    const delChat = e.target.closest('[data-wkdelchat]');
    if (delChat) {
      e.stopPropagation();
      const cid = delChat.dataset.wkdelchat;
      const s = sessionOf(c.id);
      if (s.busy && c.wiki && c.wiki.activeChat === cid) { toast('Stop the active edit first.'); return; }
      if (c.wiki && c.wiki.chats && c.wiki.chats[cid]) {
        delete c.wiki.chats[cid];
        if (c.wiki.activeChat === cid) c.wiki.activeChat = '';
        renderAgentDrawer(paneEls.get('wiki'));
        save();
      }
      return;
    }

    const actBtn = e.target.closest('[data-wkact]');
    if (!actBtn) return;
    e.stopPropagation();
    const act = actBtn.dataset.wkact;
    const s = sessionOf(c.id);
    if (act === 'agent') {
      if (isWikiChatPopped(c)) {
        if (isCollapsed('wiki-chat')) {
          c.ui.collapsed = c.ui.collapsed.filter((x) => x !== 'wiki-chat');
          invalidate('panes');
        }
        revealPane('wiki-chat');
        const ta = paneEls.get('wiki-chat')?.querySelector('#wkAgentIn');
        if (ta) setTimeout(() => ta.focus(), 20);
      } else {
        s.open = !s.open;
        renderWikiPane();
        if (s.open) {
          const ta = paneEls.get('wiki')?.querySelector('#wkAgentIn');
          if (ta) setTimeout(() => ta.focus(), 20);
        }
      }
    } else if (act === 'search') {
      s.searchOpen = !s.searchOpen;
      if (!s.searchOpen) s.searchQ = '';
      renderWikiSearch(paneEls.get('wiki'), c);
      updateWikiHeader();
      if (s.searchOpen) {
        const inp = paneEls.get('wiki')?.querySelector('#wkSearchIn');
        if (inp) setTimeout(() => { inp.focus(); inp.select(); }, 15);
      }
    } else if (act === 'closesearch') {
      s.searchOpen = false;
      s.searchQ = '';
      renderWikiSearch(paneEls.get('wiki'), c);
      updateWikiHeader();
    } else if (act === 'closeagent') {
      s.open = false;
      renderWikiPane();
    } else if (act === 'popout') {
      openWikiChatPane();
    } else if (act === 'dockin') {
      dockWikiChatIn();
    } else if (act === 'hist') {
      s.histOpen = !s.histOpen;
      renderAgentDrawer(paneEls.get('wiki'));
    } else if (act === 'newchat') {
      if (s.busy) return;
      s.fresh = true;
      s.histOpen = false;
      if (c.wiki) c.wiki.activeChat = '';
      renderAgentDrawer(paneEls.get('wiki'));
      const host = isWikiChatPopped(c) ? paneEls.get('wiki-chat') : paneEls.get('wiki');
      const ta = host && host.querySelector('#wkAgentIn');
      if (ta) setTimeout(() => ta.focus(), 20);
    } else if (act === 'sendagent') {
      sendWikiPrompt();
    } else if (act === 'stopagent') {
      if (s.busy) s.busy.stop();
    } else if (act === 'undo') {
      undoWiki();
    } else if (act === 'redo') {
      redoWiki();
    } else if (act === 'diff') {
      if (s.review) {
        s.review.diff = !s.review.diff;
        renderWikiPane();
      }
    } else if (act === 'keepreview') {
      s.review = null;
      renderWikiPane();
      setStatus('Kept Wiki edit');
    } else if (act === 'showbusy') {
      if (isWikiChatPopped(c)) {
        if (isCollapsed('wiki-chat')) {
          c.ui.collapsed = c.ui.collapsed.filter((x) => x !== 'wiki-chat');
          invalidate('panes');
        }
        revealPane('wiki-chat');
      } else if (!s.open) {
        s.open = true;
        renderWikiPane();
      }
    } else if (act === 'catchup') {
      catchUpWiki();
    } else if (act === 'buildstarter') {
      const note = (paneEls.get('wiki')?.querySelector('#wkStartNote')?.value || '').trim();
      runWikiAgent(PROMPTS.wiki.starter(note), { display: note || 'Build starter Wiki from this conversation', switchToFirst: true });
    } else if (act === 'askwiki' || act === 'askpage') {
      askAboutWholeWiki();
    } else if (act === 'newwin') {
      const pid = activeWikiPageId(c);
      if (pid) openWikiWindow(c.id, pid);
    } else if (act === 'delpage') {
      const pid = activeWikiPageId(c);
      const p = pid && c.wiki && c.wiki.pages[pid];
      if (!p) return;
      askConfirm('Delete Wiki page?', `Delete <b>${esc(p.title)}</b> from this Wiki? You can still undo right after.`, () => {
        pushUndo(c);
        delete c.wiki.pages[pid];
        if (c.wiki.state && Object.prototype.hasOwnProperty.call(c.wiki.state, pid)) {
          delete c.wiki.state[pid];
          if (!Object.keys(c.wiki.state).length) delete c.wiki.state;
        }
        c.wiki.order = (c.wiki.order || []).filter((x) => x !== pid);
        c.wiki.updated = Date.now();
        c.ui.wikiPage = c.wiki.order[0] || '';
        refreshAfterWikiChange();
        setStatus(`Deleted page “${p.title}”`);
      });
    } else if (act === 'delwiki') {
      if (!c.wiki) return;
      askConfirm('Delete this Wiki?', 'Remove all Wiki pages for this conversation? Your conversation threads and branches will not be touched.', () => {
        pushUndo(c);
        delete c.wiki;
        delete c.ui.wikiPage;
        delete c.ui.wspot;
        refreshAfterWikiChange();
        setStatus('Wiki deleted');
      });
    }
  }

  function revealWikiAnchor(t) {
    if (!t) return;
    openWikiPane(t.anchorWikiPage || undefined);
    requestAnimationFrame(() => {
      const el = paneEls.get('wiki');
      if (!el) return;
      if (el.__stopWkHold) el.__stopWkHold();
      const view = el.querySelector('.wk-view');
      const spans = el.querySelectorAll(`.anchor[data-tid="${qid(t.id)}"]`);
      if (spans.length && view) {
        const ar = spans[0].getBoundingClientRect();
        const vr = view.getBoundingClientRect();
        app.jumpScrollBy(view, { top: ar.top - vr.top - vr.height / 3, behavior: 'smooth' });
        spans.forEach((s) => { s.classList.remove('flash'); void s.offsetWidth; s.classList.add('flash'); });
        setTimeout(() => invalidate('wires'), 450);
      }
    });
  }

  async function runWikiReadTool(name, input, conv = state.conv) {
    if (!WIKI_READ_TOOL_NAMES.includes(name)) return { error: `Tool "${name}" is not available in this branch.` };
    if (!conv) return { error: 'No conversation is open.' };
    return await runWikiTool(name, input, { conv, snapshotted: false, mutated: false, readThreads: new Set(), touchedPages: [] });
  }

  return {
    wikiPaneEl,
    renderWikiPane,
    updateWikiHeader,
    wikiChatPaneEl,
    renderWikiChatPane,
    updateWikiChatHeader,
    openWikiChatPane,
    openWikiPane,
    toggleWikiPane,
    selectWikiPage,
    syncWikiTopBtn,
    syncWikiTheme,
    keepWikiZoom,
    wikiBranches,
    wikiPagesList,
    wikiPageSnap,
    wikiPagesToc,
    wikiThreadStatus,
    wikiRefInfo,
    openWikiRef,
    foldBranchIntoWiki,
    editWikiPassage,
    undoWiki,
    redoWiki,
    revealWikiAnchor,
    flushWikiSpot,
    sampleWikiSpot,
    restoreWikiSpot,
    runWikiReadTool,
  };
}
