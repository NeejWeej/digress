// Full-screen Library view: browse folders, documents, and conversations in a calm, spacious layout.
// Structured with type filters and grouped sections so future item types (e.g. Wikis) slot in cleanly.
import { esc, trunc, plain, mathPlain, clipBodyText, extractConvMarks, extractMarkdownSection } from './text.js';
import {
  state, app, io, PALETTE, $, ic, newConv, modelLabel,
} from './state.js';
import { imageURL } from './media.js';

export function createLibrary() {
  const addFilesToFolder = (...a) => app.addFilesToFolder(...a);
  const archiveConv = (...a) => app.archiveConv(...a);
  const askConfirm = (...a) => app.askConfirm(...a);
  const confirmDeleteConvNow = (...a) => app.confirmDeleteConvNow(...a);
  const dropFolder = (...a) => app.dropFolder(...a);
  const editFolderPrompt = (...a) => app.editFolderPrompt(...a);
  const folderHasSettings = (...a) => app.folderHasSettings(...a);
  const folderMetaFor = (...a) => app.folderMetaFor(...a);
  const folderPrompt = (...a) => app.folderPrompt(...a);
  const hideTip = (...a) => app.hideTip(...a);
  const inInbox = (...a) => app.inInbox(...a);
  const isBlank = (...a) => app.isBlank(...a);
  const leaveOk = (...a) => app.leaveOk(...a);
  const metaOf = (...a) => app.metaOf(...a);
  const newChatIn = (...a) => app.newChatIn(...a);
  const newFolderDialog = (...a) => app.newFolderDialog(...a);
  const openCards = (...a) => app.openCards(...a);
  const openConv = (...a) => app.openConv(...a);
  const openDocModal = (...a) => app.openDocModal(...a);
  const openExport = (...a) => app.openExport(...a);
  const openFolderMenu = (...a) => app.openFolderMenu(...a);
  const openPinnedBranch = (...a) => app.openPinnedBranch(...a);
  const openSavedMark = (...a) => app.openSavedMark(...a);
  const openWikiPane = (...a) => app.openWikiPane(...a);
  const unpinRemoteBranch = (...a) => app.unpinRemoteBranch(...a);
  const openWindow = (...a) => app.openWindow(...a);
  const pickFilesForFolder = (...a) => app.pickFilesForFolder(...a);
  const refileFolder = (...a) => app.refileFolder(...a);
  const renderBack = (...a) => app.renderBack(...a);
  const restoreConv = (...a) => app.restoreConv(...a);
  const setConv = (...a) => app.setConv(...a);
  const setConvFlag = (...a) => app.setConvFlag(...a);
  const setStatus = (...a) => app.setStatus(...a);
  const trashConv = (...a) => app.trashConv(...a);
  const trashLeft = (...a) => app.trashLeft(...a);

  const LS_VIEW = 'digress:libview';
  const LS_SORT = 'digress:libsort';
  const LS_GRP = 'digress:libgrp';
  const LS_PREV = 'digress:libprev';
  const LS_PREV_IMGS = 'digress:previmgs';
  const LS_NAV = 'digress:libnav';
  const LS_SECFOLD = 'digress:libsecfold';

  const LIB = {
    scope: 'all',      // 'all' | 'pinned' | 'saved' | 'unfiled' | 'archive' | 'trash' | 'folder:<name>'
    type: 'all',       // 'all' | 'wiki' | 'doc' | 'chat'
    q: '',
    sort: 'recent',    // 'recent' | 'created' | 'title'
    view: 'grid',      // 'grid' | 'list'
    grouped: true,
    prevPref: null,    // null (auto: on >=960px) | boolean
    navHidden: false,  // desktop left rail collapsed
    foldedSecs: new Set(),
    tempPeek: false,   // narrow/off-mode slide-over peek open
    selKey: '',        // stable key of selected card for seamless preview
    built: false,
    peek: null,        // { cid, tid, mark? } | null
    peekToken: 0,
    peekTimer: 0,
    peekImgTimer: 0,
    peekImgs: [],
  };
  let savedMarkLookup = new Map();
  let rowMenuAnchor = null;
  let rowMenuSpec = '';
  let rowMenuScrollTop = 0;
  const isWide = () => innerWidth >= 960;
  const prevEnabled = () => (LIB.prevPref === null ? isWide() : LIB.prevPref);
  const autoImgsOn = () => { try { return localStorage.getItem(LS_PREV_IMGS) === '1'; } catch (_) { return false; } };
  const setAutoImgs = (on) => { try { localStorage.setItem(LS_PREV_IMGS, on ? '1' : '0'); } catch (_) {} };
  const saveFoldedSecs = () => { try { localStorage.setItem(LS_SECFOLD, JSON.stringify([...LIB.foldedSecs])); } catch (_) {} };
  const stableMarkKey = (cid, m) => `m:${cid}|${m.kind || ''}|${m.tid || ''}|${m.mid || ''}|${m.key || ''}`;
  try {
    const v = localStorage.getItem(LS_VIEW);
    if (v === 'grid' || v === 'list') LIB.view = v;
    const s = localStorage.getItem(LS_SORT);
    if (s === 'recent' || s === 'created' || s === 'title') LIB.sort = s;
    const g = localStorage.getItem(LS_GRP);
    if (g === '0' || g === '1') LIB.grouped = g === '1';
    const p = localStorage.getItem(LS_PREV);
    if (p === '0' || p === '1') LIB.prevPref = p === '1';
    if (localStorage.getItem(LS_NAV) === '1') LIB.navHidden = true;
    const fs = JSON.parse(localStorage.getItem(LS_SECFOLD) || '[]');
    if (Array.isArray(fs)) LIB.foldedSecs = new Set(fs.filter((x) => typeof x === 'string'));
  } catch (e) {}

  // Extensible type definitions: Wikis, Documents, and Chats can be filtered and grouped cleanly apart.
  const TYPE_DEFS = [
    { id: 'all', label: 'All', match: () => true },
    { id: 'wiki', label: 'Wikis', icon: 'wiki', match: (c) => Number(c.wikiPages || 0) > 0 },
    { id: 'doc', label: 'Documents', icon: 'doc', match: (c) => !!c.doc },
    { id: 'chat', label: 'Chats', icon: 'chat', match: (c) => !c.doc },
  ];

  const pageEl = () => $('#libraryPage');
  const isOpen = () => !!(pageEl() && pageEl().classList.contains('show'));

  function allItems() {
    const items = state.convList.map((c) => (state.conv && c.id === state.conv.id ? metaOf(state.conv) : c));
    if (state.conv && !isBlank(state.conv) && !items.find((c) => c.id === state.conv.id)) {
      items.unshift(metaOf(state.conv));
    }
    return items;
  }

  function cardStatsMap() {
    const kc = {}, now = Date.now();
    for (const k of app.CARDS.values()) {
      if (k.status === 'suspended') continue;
      const e = kc[k.conv] || (kc[k.conv] = { n: 0, due: 0, inbox: 0 });
      e.n++;
      if (inInbox(k)) e.inbox++;
      else if ((k.due || 0) <= now && !k.fix) e.due++;
    }
    return kc;
  }

  function activeFolders(active) {
    const map = new Map();
    for (const c of active) {
      if (!c.folder) continue;
      if (!map.has(c.folder)) map.set(c.folder, []);
      map.get(c.folder).push(c);
    }
    const names = [...map.keys()].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true }));
    return names.map((name) => ({ name, items: map.get(name) }));
  }

  function docKindLabel(c) {
    const n = (c.docName || '').trim().toLowerCase();
    if (n.endsWith('.pdf')) return 'PDF';
    if (n.endsWith('.md') || n.endsWith('.markdown')) return 'Markdown';
    if (n.endsWith('.txt')) return 'Text';
    return 'Document';
  }

  function relTime(ts) {
    if (!ts) return '';
    const diff = Date.now() - ts;
    if (diff < 60e3) return 'Just now';
    if (diff < 3600e3) return `${Math.floor(diff / 60e3)}m ago`;
    if (diff < 86400e3) return `${Math.floor(diff / 3600e3)}h ago`;
    const d = new Date(ts), now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    if (ts >= startOfToday - 86400e3 && ts < startOfToday) return 'Yesterday';
    if (diff < 7 * 86400e3) return `${Math.floor(diff / 86400e3)}d ago`;
    return d.toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
    });
  }

  function sortItems(list) {
    const out = list.slice();
    if (LIB.sort === 'title') {
      out.sort((a, b) => (a.title || 'New conversation').localeCompare(b.title || 'New conversation', undefined, { sensitivity: 'base', numeric: true }));
    } else if (LIB.sort === 'created') {
      out.sort((a, b) => (b.created || b.updated || 0) - (a.created || a.updated || 0));
    } else {
      out.sort((a, b) => (b.updated || b.created || 0) - (a.updated || a.created || 0));
    }
    return out;
  }

  function matchesQuery(c, q) {
    if (!q) return true;
    const mod = c.model ? modelLabel(c.model) : '';
    const hay = [
      c.title || 'New conversation',
      c.docName || '',
      c.folder || '',
      c.snippet || '',
      c.model || '',
      mod,
      ...(c.pins || []).map((p) => p.title || ''),
      ...(c.marks || []).flatMap((m) => [m.label || '', m.snip || '', m.threadTitle || '']),
    ].join(' ').toLowerCase();
    return q.split(/\s+/).every((tok) => hay.includes(tok));
  }

  function scopeFolderName() {
    return LIB.scope.startsWith('folder:') ? LIB.scope.slice(7) : '';
  }

  function ensureShell() {
    const root = pageEl();
    if (!root || LIB.built) return;
    LIB.built = true;
    root.innerHTML = `
      <div class="lib-shell">
        <aside class="lib-rail" aria-label="Library shelves">
          <div class="lib-brand">
            <span class="lib-bico">${ic('library')}</span>
            <span class="lib-btxt">Library</span>
            <button type="button" class="ib lib-rail-close" id="libNavClose" data-lact="togglenav" aria-label="Hide Library sidebar" title="Hide sidebar (⌘B / Ctrl+B)">${ic('side')}</button>
          </div>
          <nav class="lib-nav" id="libNav"></nav>
          <button type="button" class="lib-newfold" data-lact="newfolder">${ic('plus')}<span>New folder</span></button>
          <div class="lib-rail-foot" id="libRailFoot"></div>
        </aside>
        <div class="lib-main">
          <header class="lib-head">
            <div class="lib-hleft">
              <button type="button" class="lib-navtog" id="libNavTog" data-lact="togglenav" aria-label="Show shelves sidebar" title="Show shelves sidebar (⌘B / Ctrl+B)">${ic('side')}<span>Shelves</span></button>
              <div class="lib-htitle">
                <h1 id="libTitle">Library</h1>
                <p class="lib-sub" id="libSub"></p>
              </div>
            </div>
            <div class="lib-hacts">
              <button type="button" class="mbtn lib-actbtn" data-lact="newchat" title="Start a new chat">${ic('plus')}<span>New chat</span></button>
              <button type="button" class="mbtn lib-actbtn" data-lact="newdoc" title="Start from a document or add documents">${ic('doc')}<span>Document</span></button>
              <button type="button" class="ib lib-close" data-lact="close" title="Close Library (Esc)" aria-label="Close Library">${ic('x')}</button>
            </div>
          </header>
          <div class="lib-mobile-shelves" id="libMobShelves"></div>
          <div class="lib-fbanner" id="libFBanner" hidden></div>
          <div class="lib-bar">
            <div class="lib-types" id="libTypes" role="tablist" aria-label="Filter by type"></div>
            <div class="lib-bar-right">
              <label class="lib-search" title="Filter items in this view (press /)">
                ${ic('search')}
                <input id="libSearch" type="search" placeholder="Filter titles, docs, folders…" autocomplete="off" spellcheck="false">
                <button type="button" class="lib-sclear" data-lact="clearq" aria-label="Clear filter" hidden>${ic('x')}</button>
              </label>
              <button type="button" class="lib-pill" id="libGroupBtn" data-lact="togglegroup" title="Separate documents and chats into their own sections">Grouped</button>
              <button type="button" class="lib-pill lib-prevbtn" id="libPrevBtn" data-lact="toggleprev" title="Show live preview pane beside cards">${ic('eye')}<span>Preview</span></button>
              <label class="lib-sortw" title="Sort order">
                <select id="libSort" aria-label="Sort items">
                  <option value="recent">Recent</option>
                  <option value="created">Created</option>
                  <option value="title">Title A–Z</option>
                </select>
              </label>
              <div class="lib-vseg" role="group" aria-label="Layout">
                <button type="button" data-lview="grid" title="Card grid">${ic('grid')}</button>
                <button type="button" data-lview="list" title="Compact list">${ic('list')}</button>
              </div>
            </div>
          </div>
          <div class="lib-body" id="libBody"></div>
        </div>
        <div class="lib-peek-scrim" id="libPeekScrim" hidden></div>
        <aside class="lib-peek" id="libPeek" aria-label="Quick peek" hidden></aside>
      </div>
    `;

    // Wire events once on the shell
    const searchEl = $('#libSearch', root);
    searchEl.addEventListener('input', () => {
      LIB.q = searchEl.value;
      renderBody();
    });
    searchEl.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const cards = visibleCards();
        if (!cards.length) return;
        e.preventDefault();
        stepSelection(e.key === 'ArrowDown' ? 1 : -1, { openPreview: true });
        return;
      }
      if (e.key === 'Enter') {
        const cards = visibleCards();
        const cur = cards.find((c) => cardKeyOf(c) === LIB.selKey) || cards[0];
        if (cur) {
          e.preventDefault();
          openCardDirectly(cur);
        }
        return;
      }
      if (e.key === 'Escape') {
        e.stopPropagation();
        if (closeLibraryMenu()) return;
        if (LIB.q) {
          LIB.q = '';
          searchEl.value = '';
          renderBody();
        } else if (!closeLibraryPeek()) {
          closeLibrary();
        }
      }
    });

    const sortEl = $('#libSort', root);
    sortEl.value = LIB.sort;
    sortEl.addEventListener('change', () => {
      LIB.sort = sortEl.value;
      try { localStorage.setItem(LS_SORT, LIB.sort); } catch (err) {}
      renderBody();
    });

    root.addEventListener('click', onLibraryClick);
    const mainEl = $('.lib-main', root);
    if (mainEl) mainEl.addEventListener('scroll', () => {
      if (rowMenuSpec && Math.abs(mainEl.scrollTop - rowMenuScrollTop) > 8) closeLibraryMenu();
    }, { passive: true });
    root.addEventListener('dblclick', (e) => {
      if (e.target.closest('.lib-cacts,button,a,.lib-peek')) return;
      const card = e.target.closest('.lib-card[data-lconv],.lib-card[data-lpinb],.lib-card[data-lmark]');
      if (!card) return;
      e.preventDefault();
      openCardDirectly(card);
    });
    root.addEventListener('change', (e) => {
      const auto = e.target.closest('[data-lpk-autoimgs]');
      if (!auto) return;
      setAutoImgs(auto.checked);
      if (auto.checked && LIB.peekImgs.length && $('#libPeek [data-lpk-loadimgs]', root)) {
        loadPeekImages(LIB.peekToken, LIB.peekImgs);
      }
    });
    root.addEventListener('auxclick', (e) => {
      if (e.button !== 1) return;
      const card = e.target.closest('[data-lconv]');
      if (!card || e.target.closest('.lib-cacts,button,a')) return;
      e.preventDefault();
      openWindow(card.dataset.lconv);
    });

    // Drag & drop files onto folder shelves or into an open folder view
    root.addEventListener('dragover', (e) => {
      if (!e.dataTransfer || ![...e.dataTransfer.types].includes('Files')) return;
      const shelf = e.target.closest('[data-lscope^="folder:"]');
      const f = shelf ? shelf.dataset.lscope.slice(7) : scopeFolderName();
      if (!f) return;
      e.preventDefault();
      e.stopPropagation();
      root.querySelectorAll('.lib-drop').forEach((x) => x.classList.remove('lib-drop'));
      (shelf || $('#libBody', root)).classList.add('lib-drop');
    });
    root.addEventListener('dragleave', (e) => {
      if (!root.contains(e.relatedTarget)) {
        root.querySelectorAll('.lib-drop').forEach((x) => x.classList.remove('lib-drop'));
      }
    });
    root.addEventListener('drop', (e) => {
      root.querySelectorAll('.lib-drop').forEach((x) => x.classList.remove('lib-drop'));
      if (!e.dataTransfer || !e.dataTransfer.files || !e.dataTransfer.files.length) return;
      const shelf = e.target.closest('[data-lscope^="folder:"]');
      const f = shelf ? shelf.dataset.lscope.slice(7) : scopeFolderName();
      if (!f) return;
      e.preventDefault();
      e.stopPropagation();
      addFilesToFolder(f, e.dataTransfer.files);
    });
  }

  function renameFolderDialog(name) {
    askConfirm(`Rename folder`, `<input class="nfname" id="libRenName" maxlength="60" autocomplete="off" spellcheck="false" aria-label="Folder name">`, async () => {
      const inp = $('#libRenName');
      const to = String((inp && inp.value) || '').replace(/\s+/g, ' ').trim().slice(0, 60);
      if (!to || to === name) return;
      await refileFolder(name, to);
      if (LIB.scope === 'folder:' + name) LIB.scope = 'folder:' + to;
      setStatus(`Renamed to “${to}”`);
      renderLibrary();
    }, { ok: 'Rename', kind: 'primary', focus: '#libRenName' });
    const inp = $('#libRenName');
    if (inp) {
      inp.value = name;
      inp.select();
      inp.onkeydown = (e) => {
        if (e.key === 'Enter') { e.preventDefault(); $('#mOk').click(); }
      };
    }
  }

  async function onLibraryClick(e) {
    const root = pageEl();
    if (!root) return;

    const actBtn = e.target.closest('[data-lact]');
    if (actBtn) {
      const act = actBtn.dataset.lact;
      const folder = scopeFolderName();
      if (act === 'close') { closeLibrary(); return; }
      if (act === 'clearq') {
        LIB.q = '';
        const inp = $('#libSearch', root);
        if (inp) { inp.value = ''; inp.focus(); }
        renderBody();
        return;
      }
      if (act === 'togglegroup') {
        LIB.grouped = !LIB.grouped;
        try { localStorage.setItem(LS_GRP, LIB.grouped ? '1' : '0'); } catch (err) {}
        renderBody();
        return;
      }
      if (act === 'toggleprev') {
        LIB.prevPref = !prevEnabled();
        LIB.tempPeek = false;
        try { localStorage.setItem(LS_PREV, LIB.prevPref ? '1' : '0'); } catch (err) {}
        syncPreviewPane({ debounce: false });
        return;
      }
      if (act === 'togglenav') {
        toggleNavRail();
        return;
      }
      if (act === 'newfolder') {
        newFolderDialog(state.conv && !isBlank(state.conv) && !state.conv.folder ? [state.conv.id] : []);
        return;
      }
      if (act === 'newchat') {
        if (folder) {
          closeLibrary();
          await newChatIn(folder);
          return;
        }
        if (!await leaveOk()) return;
        closeLibrary();
        app.BACK.length = 0;
        renderBack();
        setConv(newConv());
        if (innerWidth < 760) $('#app').classList.remove('sideopen');
        const mainPane = document.querySelector('.pane[data-tid="main"] textarea');
        if (mainPane) setTimeout(() => mainPane.focus({ preventScroll: true }), 30);
        return;
      }
      if (act === 'newdoc') {
        if (folder) { pickFilesForFolder(folder); return; }
        closeLibrary();
        openDocModal();
        return;
      }
      if (act === 'fsettings' && folder) { editFolderPrompt(folder); return; }
      if (act === 'frename' && folder) { renameFolderDialog(folder); return; }
      if (act === 'fdrop' && folder) { dropFolder(folder); return; }
      return;
    }

    const secBtn = e.target.closest('[data-lsec]');
    if (secBtn) {
      e.stopPropagation();
      const key = secBtn.dataset.lsec;
      const sec = secBtn.closest('.lib-sec');
      const nowFolded = !LIB.foldedSecs.has(key);
      if (nowFolded) LIB.foldedSecs.add(key);
      else LIB.foldedSecs.delete(key);
      saveFoldedSecs();
      if (sec) sec.classList.toggle('folded', nowFolded);
      secBtn.setAttribute('aria-expanded', String(!nowFolded));
      syncPreviewPane({ debounce: false });
      return;
    }

    const scopeBtn = e.target.closest('[data-lscope]');
    if (scopeBtn) {
      LIB.scope = scopeBtn.dataset.lscope;
      renderLibrary();
      return;
    }

    const typeBtn = e.target.closest('[data-ltype]');
    if (typeBtn) {
      LIB.type = typeBtn.dataset.ltype;
      renderBody();
      return;
    }

    const viewBtn = e.target.closest('[data-lview]');
    if (viewBtn) {
      LIB.view = viewBtn.dataset.lview;
      try { localStorage.setItem(LS_VIEW, LIB.view); } catch (err) {}
      renderBody();
      return;
    }

    const fchip = e.target.closest('[data-lgofolder]');
    if (fchip) {
      e.stopPropagation();
      LIB.scope = 'folder:' + fchip.dataset.lgofolder;
      renderLibrary();
      return;
    }

    if (e.target.closest('#libPeekScrim')) {
      closeLibraryPeek();
      return;
    }

    if (e.target.closest('[data-lpeek-close]')) {
      if (isWide() && prevEnabled() && !LIB.tempPeek) {
        LIB.prevPref = false;
        try { localStorage.setItem(LS_PREV, '0'); } catch (_) {}
        syncPreviewPane({ debounce: false });
      } else {
        closeLibraryPeek();
      }
      return;
    }

    const zm = e.target.closest('[data-lpk-zoom]');
    if (zm) {
      e.stopPropagation();
      if (app.lightbox) app.lightbox({ url: zm.dataset.lpkZoom });
      return;
    }

    if (e.target.closest('[data-lpk-loadimgs]')) {
      e.stopPropagation();
      loadPeekImages(LIB.peekToken, LIB.peekImgs);
      return;
    }

    const menuBtn = e.target.closest('[data-lmenu]');
    if (menuBtn) {
      e.stopPropagation();
      openRowMenu(menuBtn, menuBtn.dataset.lmenu);
      return;
    }

    const peekBtn = e.target.closest('[data-lpeek]');
    if (peekBtn) {
      e.stopPropagation();
      const [cid, tid] = peekBtn.dataset.lpeek.split('|');
      const card = peekBtn.closest('.lib-card');
      if (card) LIB.selKey = cardKeyOf(card);
      if (isWide()) {
        if (!prevEnabled()) {
          LIB.prevPref = true;
          try { localStorage.setItem(LS_PREV, '1'); } catch (_) {}
        }
        LIB.tempPeek = false;
        syncPreviewShell();
        paintSelectedCard();
        openLibraryPeek(cid, tid || '', { mark: card && card.dataset.lmark ? savedMarkLookup.get(card.dataset.lmark)?.mark : null });
      } else {
        LIB.tempPeek = true;
        openLibraryPeek(cid, tid || '', { mark: card && card.dataset.lmark ? savedMarkLookup.get(card.dataset.lmark)?.mark : null });
      }
      return;
    }

    // Inside the preview pane, clicking Open / branch / mark / wiki always jumps immediately.
    const inPeek = !!e.target.closest('#libPeek');

    const markCard = e.target.closest('[data-lmark]');
    if (markCard && !e.target.closest('.lib-cacts,[data-lgofolder],[data-lpeek]')) {
      e.stopPropagation();
      if (!inPeek && prevEnabled() && isWide() && cardKeyOf(markCard) !== LIB.selKey) {
        selectCard(markCard, { debounce: false });
        return;
      }
      const rec = savedMarkLookup.get(markCard.dataset.lmark);
      if (rec) {
        closeLibrary();
        openSavedMark(rec.conv.id, rec.mark);
      }
      return;
    }

    const pbr = e.target.closest('[data-lpinb]');
    if (pbr) {
      e.stopPropagation();
      if (!inPeek && pbr.classList.contains('lib-card') && prevEnabled() && isWide() && cardKeyOf(pbr) !== LIB.selKey) {
        selectCard(pbr, { debounce: false });
        return;
      }
      const [cid, tid] = pbr.dataset.lpinb.split('|');
      closeLibrary();
      openPinnedBranch(cid, tid);
      return;
    }

    const wkbtn = e.target.closest('[data-lwiki]');
    if (wkbtn) {
      e.stopPropagation();
      const id = wkbtn.dataset.lwiki;
      closeLibrary();
      app.BACK.length = 0;
      renderBack();
      if (!state.conv || state.conv.id !== id) await openConv(id);
      if (state.conv && state.conv.id === id) {
        if (innerWidth < 760) $('#app').classList.remove('sideopen');
        openWikiPane();
      }
      return;
    }

    const kbtn = e.target.closest('[data-lcards]');
    if (kbtn) {
      e.stopPropagation();
      const id = kbtn.dataset.lcards;
      closeLibrary();
      if (!state.conv || state.conv.id !== id) await openConv(id);
      if (state.conv && state.conv.id === id) {
        if (innerWidth < 760) $('#app').classList.remove('sideopen');
        openCards('conv');
      }
      return;
    }

    const pinBtn = e.target.closest('[data-lpin]');
    if (pinBtn) {
      e.stopPropagation();
      const id = pinBtn.dataset.lpin;
      const m = allItems().find((c) => c.id === id);
      if (m) setConvFlag(id, { pinned: !m.pinned });
      return;
    }

    const markConvBtn = e.target.closest('[data-lmarkconv]');
    if (markConvBtn) {
      e.stopPropagation();
      const id = markConvBtn.dataset.lmarkconv;
      const m = allItems().find((c) => c.id === id);
      if (m) setConvFlag(id, { marked: !m.marked });
      return;
    }

    const card = e.target.closest('[data-lconv]');
    if (card) {
      const id = card.dataset.lconv;
      if (e.metaKey || e.ctrlKey) {
        openWindow(id);
        return;
      }
      if (!inPeek && card.classList.contains('lib-card') && prevEnabled() && isWide() && cardKeyOf(card) !== LIB.selKey) {
        selectCard(card, { debounce: false });
        return;
      }
      closeLibrary();
      app.BACK.length = 0;
      renderBack();
      await openConv(id);
      if (innerWidth < 760) $('#app').classList.remove('sideopen');
      $('#app').classList.remove('zenside');
    }
  }

  function closeLibraryMenu() {
    const menu = $('#libRowMenu');
    if (rowMenuAnchor) {
      rowMenuAnchor.classList.remove('open');
      rowMenuAnchor.setAttribute('aria-expanded', 'false');
      rowMenuAnchor = null;
    }
    rowMenuSpec = '';
    if (menu && menu.classList.contains('open')) {
      menu.classList.remove('open');
      return true;
    }
    return false;
  }

  function triggerPreviewForCard(card, cid, tid = '', mark = null) {
    if (card) LIB.selKey = cardKeyOf(card);
    if (isWide()) {
      if (!prevEnabled()) {
        LIB.prevPref = true;
        try { localStorage.setItem(LS_PREV, '1'); } catch (_) {}
      }
      LIB.tempPeek = false;
      syncPreviewShell();
      paintSelectedCard();
      openLibraryPeek(cid, tid, { mark });
    } else {
      LIB.tempPeek = true;
      openLibraryPeek(cid, tid, { mark });
    }
  }

  function openRowMenu(btn, spec) {
    let menu = $('#libRowMenu');
    if (!menu) {
      menu = document.createElement('div');
      menu.className = 'thmenu lib-rowmenu';
      menu.id = 'libRowMenu';
      menu.setAttribute('role', 'menu');
      document.body.appendChild(menu);
      document.addEventListener('pointerdown', (ev) => {
        if (menu.classList.contains('open') && !menu.contains(ev.target) && !ev.target.closest('[data-lmenu]')) {
          closeLibraryMenu();
        }
      }, true);
      menu.onclick = async (ev) => {
        const b = ev.target.closest('[data-lm]');
        if (!b) return;
        const act = b.dataset.lm;
        const anchor = rowMenuAnchor;
        const card = anchor && anchor.closest('.lib-card');
        const kind = menu.dataset.kind || '';
        const val = menu.dataset.val || '';
        closeLibraryMenu();
        if (kind === 'conv') {
          const m = allItems().find((x) => x.id === val);
          if (!m) return;
          if (act === 'preview') { triggerPreviewForCard(card, val, ''); return; }
          if (act === 'pin') { setConvFlag(val, { pinned: !m.pinned }); return; }
          if (act === 'mark') { setConvFlag(val, { marked: !m.marked }); return; }
          if (act === 'folder') { if (anchor) openFolderMenu(anchor, val); return; }
          if (act === 'export') { openExport(val); return; }
          if (act === 'newwin') { openWindow(val); return; }
          if (act === 'archive') { archiveConv(val); return; }
          if (act === 'trash') { trashConv(val); return; }
        } else if (kind === 'trash') {
          if (act === 'restore') { restoreConv(val); return; }
          if (act === 'delnow') { confirmDeleteConvNow(val); return; }
        } else if (kind === 'pinb') {
          const [cid, tid] = val.split('|');
          if (act === 'preview') { triggerPreviewForCard(card, cid, tid || ''); return; }
          if (act === 'openpinb') { closeLibrary(); openPinnedBranch(cid, tid); return; }
          if (act === 'unpinb') { unpinRemoteBranch(cid, tid); return; }
        } else if (kind === 'mark') {
          const rec = savedMarkLookup.get(val);
          if (!rec) return;
          const tid = rec.mark.tid && rec.mark.tid !== 'main' ? rec.mark.tid : '';
          if (act === 'preview') { triggerPreviewForCard(card, rec.conv.id, tid, rec.mark); return; }
          if (act === 'openmark') { closeLibrary(); openSavedMark(rec.conv.id, rec.mark); return; }
          if (act === 'openconv') {
            closeLibrary();
            app.BACK.length = 0;
            renderBack();
            await openConv(rec.conv.id);
            if (innerWidth < 760) $('#app').classList.remove('sideopen');
            $('#app').classList.remove('zenside');
          }
        }
      };
    }

    if (menu.classList.contains('open') && rowMenuSpec === spec) {
      closeLibraryMenu();
      btn.focus();
      return;
    }
    closeLibraryMenu();

    const sep = spec.indexOf(':');
    const kind = sep > 0 ? spec.slice(0, sep) : '';
    const val = sep > 0 ? spec.slice(sep + 1) : '';
    const docked = prevEnabled() && isWide();
    const rows = [];

    if (kind === 'conv') {
      const c = allItems().find((x) => x.id === val);
      if (!c) return;
      if (!docked) rows.push(`<button type="button" data-lm="preview">${ic('eye')}Preview</button>`);
      if (c.archived) {
        rows.push(`<button type="button" data-lm="archive">${ic('archive')}Restore from archive</button>`);
      } else {
        rows.push(`<button type="button" data-lm="pin" class="${c.pinned ? 'fmcur' : ''}">${ic('pin')}${c.pinned ? 'Unpin' : 'Pin to sidebar'}</button>`);
        rows.push(`<button type="button" data-lm="mark" class="${c.marked ? 'fmcur' : ''}">${ic('mark')}${c.marked ? 'Remove mark' : 'Mark conversation'}</button>`);
        rows.push(`<button type="button" data-lm="folder">${ic('folder')}${c.folder ? `Move from “${esc(trunc(c.folder, 22))}”…` : 'Move to folder / Archive…'}</button>`);
      }
      rows.push(`<button type="button" data-lm="export">${ic('download')}Export or share</button>`);
      rows.push(`<button type="button" data-lm="newwin">${ic('ext')}Open in new window</button>`);
      rows.push('<div class="fmsep"></div>');
      rows.push(`<button type="button" data-lm="trash" class="dz">${ic('trash')}Move to trash</button>`);
    } else if (kind === 'trash') {
      rows.push(`<button type="button" data-lm="restore">${ic('back')}Restore from trash</button>`);
      rows.push('<div class="fmsep"></div>');
      rows.push(`<button type="button" data-lm="delnow" class="dz">${ic('trash')}Delete permanently</button>`);
    } else if (kind === 'pinb') {
      if (!docked) rows.push(`<button type="button" data-lm="preview">${ic('eye')}Preview</button>`);
      rows.push(`<button type="button" data-lm="openpinb">${ic('branch')}Open branch</button>`);
      rows.push(`<button type="button" data-lm="unpinb" class="fmcur">${ic('pin')}Unpin branch</button>`);
    } else if (kind === 'mark') {
      if (!docked) rows.push(`<button type="button" data-lm="preview">${ic('eye')}Preview</button>`);
      rows.push(`<button type="button" data-lm="openmark">${ic('mark')}Jump to mark</button>`);
      rows.push(`<button type="button" data-lm="openconv">${ic('ext')}Open conversation</button>`);
    } else {
      return;
    }

    menu.dataset.kind = kind;
    menu.dataset.val = val;
    menu.innerHTML = rows.join('');
    menu.classList.add('open');
    rowMenuAnchor = btn;
    rowMenuSpec = spec;
    const mainEl = $('.lib-main', pageEl());
    rowMenuScrollTop = mainEl ? mainEl.scrollTop : 0;
    btn.classList.add('open');
    btn.setAttribute('aria-expanded', 'true');

    const r = btn.getBoundingClientRect();
    const mw = menu.offsetWidth || 200;
    const mh = menu.offsetHeight || 160;
    menu.style.left = Math.max(8, Math.min(innerWidth - mw - 8, r.right - mw)) + 'px';
    menu.style.top = (r.bottom + 4 + mh <= innerHeight - 8 ? r.bottom + 4 : Math.max(8, r.top - 4 - mh)) + 'px';
    const first = menu.querySelector('button');
    if (first) first.focus({ preventScroll: true });
  }

  function renderCard(c, kc, opts) {
    const { inTrash, inFolder } = opts;
    const isCur = !!(state.conv && c.id === state.conv.id);
    const uncached = !!(io.offline && io.store && io.store.isCached && !io.store.isCached(c.id));
    const k = kc[c.id];
    const title = c.title || 'New conversation';
    const showDocSub = !!(c.doc && c.docName && c.docName.trim().toLowerCase() !== title.trim().toLowerCase());
    const snippet = (c.snippet || '').trim();
    const msgN = Number(c.msgCount || 0);
    const brN = Number(c.branchCount || 0);
    const wikiN = Number(c.wikiPages || 0);
    const kind = wikiN ? (c.doc ? `Wiki · ${docKindLabel(c)}` : 'Wiki') : (c.doc ? docKindLabel(c) : 'Chat');
    const kindIcon = wikiN ? 'wiki' : (c.doc ? 'doc' : 'chat');
    const kindCls = wikiN ? 'wiki' : (c.doc ? 'doc' : 'chat');
    const modLbl = c.model ? modelLabel(c.model) : '';
    const when = inTrash ? `${trashLeft(c) <= 1 ? 'Deletes today' : `${trashLeft(c)}d left in trash`}` : relTime(c.updated || c.created);
    const cardTip = k ? `Flashcards: ${k.n} total${k.due ? `, ${k.due} due` : ''}${k.inbox ? `, ${k.inbox} in inbox` : ''}` : '';
    const menuSpec = `${inTrash ? 'trash' : 'conv'}:${c.id}`;
    const actsHtml = `<div class="lib-cacts"><button type="button" class="ib lib-more" data-lmenu="${esc(menuSpec)}" aria-haspopup="menu" aria-expanded="false" aria-label="More actions" title="More actions">${ic('dots')}</button></div>`;
    const folderTag = c.folder && !inFolder && !inTrash
      ? `<button type="button" class="lib-ftag" data-lgofolder="${esc(c.folder)}" title="Open folder “${esc(c.folder)}”">${ic('folder')}<span>${esc(c.folder)}</span></button>` : '';
    const wikiTag = wikiN && !inTrash
      ? `<button type="button" class="lib-wbadge" data-lwiki="${esc(c.id)}" title="Open this conversation’s living Wiki (${wikiN} page${wikiN === 1 ? '' : 's'})">${ic('wiki')}<span>Wiki · ${wikiN}p</span></button>` : '';
    const marksTag = !inTrash && c.marks && c.marks.length
      ? `<button type="button" class="lib-mbadge" data-lpeek="${esc(c.id)}" title="${c.marks.length} saved mark${c.marks.length === 1 ? '' : 's'} — click to peek">${ic('mark')}<span>${c.marks.length}</span></button>` : '';
    const cardsTag = k && !inTrash
      ? `<button type="button" class="lib-kbadge${k.due ? ' due' : ''}" data-lcards="${esc(c.id)}" title="${esc(cardTip)}">${ic('cards')}<span>${k.due ? `${k.due} due` : `${k.n} card${k.n === 1 ? '' : 's'}`}</span></button>` : '';

    if (LIB.view === 'list') {
      const subParts = [`<span class="lib-rkind">${esc(kind)}</span>`];
      if (showDocSub) subParts.push(`<span class="lib-cdoc">${ic('doc')}<span>${esc(c.docName)}</span></span>`);
      if (msgN) subParts.push(`<span class="lib-stat" title="${msgN} message${msgN === 1 ? '' : 's'}">${ic('chat')}<span>${msgN} ${msgN === 1 ? 'msg' : 'msgs'}</span></span>`);
      if (brN) subParts.push(`<span class="lib-stat" title="${brN} branch${brN === 1 ? '' : 'es'}">${ic('branch')}<span>${brN}</span></span>`);
      if (folderTag) subParts.push(folderTag);
      if (wikiTag) subParts.push(wikiTag);
      if (marksTag) subParts.push(marksTag);
      if (cardsTag) subParts.push(cardsTag);
      return `<article class="lib-card is-row${c.doc ? ' is-doc' : ' is-chat'}${isCur ? ' is-cur' : ''}${c.pinned ? ' is-pin' : ''}${c.marked ? ' is-marked' : ''}${uncached ? ' uncached' : ''}" data-lconv="${esc(c.id)}" tabindex="0" role="button" aria-label="${esc(title)}"${uncached ? ' title="Not cached offline yet"' : ''}>
        <div class="lib-rmain">
          <span class="lib-kind ${kindCls}" title="${esc(kind)}">${ic(kindIcon)}</span>
          <div class="lib-ctitle">${esc(title)}</div>
          <div class="lib-rright">
            ${isCur ? '<span class="lib-open">Open</span>' : ''}
            ${c.pinned && !inTrash ? `<span class="lib-pinmark" title="Pinned">${ic('pin')}</span>` : ''}
            ${c.marked && !inTrash ? `<span class="lib-markbadge" title="Marked">${ic('mark')}</span>` : ''}
            <span class="lib-when">${esc(when)}</span>
            ${actsHtml}
          </div>
        </div>
        <div class="lib-rsub">${subParts.join('')}</div>
      </article>`;
    }

    const statBits = [];
    if (msgN) statBits.push(`<span class="lib-stat" title="${msgN} message${msgN === 1 ? '' : 's'}">${ic('chat')}<span>${msgN} ${msgN === 1 ? 'msg' : 'msgs'}</span></span>`);
    if (brN) statBits.push(`<span class="lib-stat" title="${brN} branch${brN === 1 ? '' : 'es'}">${ic('branch')}<span>${brN}</span></span>`);
    const statsHtml = (statBits.length || modLbl)
      ? `<div class="lib-cstats">${statBits.join('')}${modLbl ? `<span class="lib-model" title="Model: ${esc(modLbl)}">${esc(modLbl)}</span>` : ''}</div>`
      : '';

    const pinsHtml = !inTrash && c.pins && c.pins.length
      ? `<div class="lib-pins">${c.pins.slice(0, 2).map((p) =>
          `<button type="button" class="lib-pchip" data-lpinb="${esc(c.id + '|' + p.tid)}" style="--pc:${PALETTE[(p.ci || 0) % PALETTE.length]}" title="Open pinned branch: ${esc(p.title)}"><i></i><span>${esc(p.title)}</span></button>`
        ).join('')}${c.pins.length > 2 ? `<span class="lib-pmore">+${c.pins.length - 2}</span>` : ''}</div>`
      : '';

    return `<article class="lib-card${c.doc ? ' is-doc' : ' is-chat'}${isCur ? ' is-cur' : ''}${c.pinned ? ' is-pin' : ''}${c.marked ? ' is-marked' : ''}${uncached ? ' uncached' : ''}" data-lconv="${esc(c.id)}" tabindex="0" role="button" aria-label="${esc(title)}"${uncached ? ' title="Not cached offline yet"' : ''}>
      <div class="lib-ctop">
        <span class="lib-kind ${kindCls}" title="${esc(kind)}">${ic(kindIcon)}<span>${esc(kind)}</span></span>
        ${isCur ? '<span class="lib-open">Open</span>' : ''}
        ${c.pinned && !inTrash ? `<span class="lib-pinmark" title="Pinned">${ic('pin')}</span>` : ''}
        ${c.marked && !inTrash ? `<span class="lib-markbadge" title="Marked">${ic('mark')}</span>` : ''}
      </div>
      ${actsHtml}
      <div class="lib-ctitle">${esc(title)}</div>
      ${showDocSub ? `<div class="lib-cdoc">${ic('doc')}<span>${esc(c.docName)}</span></div>` : ''}
      ${snippet ? `<p class="lib-csnip">${esc(snippet)}</p>` : ''}
      ${pinsHtml}
      ${statsHtml}
      <div class="lib-cfoot">
        ${folderTag}
        ${wikiTag}
        ${marksTag}
        ${cardsTag}
        <span class="sp"></span>
        <span class="lib-when">${esc(when)}</span>
      </div>
    </article>`;
  }

  function standalonePinnedBranches(active) {
    const out = [];
    for (const c of active) {
      if (c.pinned || !c.pins || !c.pins.length) continue;
      for (const b of c.pins) out.push({ conv: c, pin: b });
    }
    return out;
  }

  function renderPinnedBranchCard(c, b) {
    const pc = PALETTE[(b.ci || 0) % PALETTE.length];
    const title = b.title || 'Pinned branch';
    const from = c.title || 'New conversation';
    const key = c.id + '|' + b.tid;
    const when = relTime(c.updated || c.created);
    const actsHtml = `<div class="lib-cacts"><button type="button" class="ib lib-more" data-lmenu="${esc('pinb:' + key)}" aria-haspopup="menu" aria-expanded="false" aria-label="More actions" title="More actions">${ic('dots')}</button></div>`;
    const folderTag = c.folder
      ? `<button type="button" class="lib-ftag" data-lgofolder="${esc(c.folder)}" title="Open folder “${esc(c.folder)}”">${ic('folder')}<span>${esc(c.folder)}</span></button>` : '';
    if (LIB.view === 'list') {
      return `<article class="lib-card is-row is-pbranch" data-lpinb="${esc(key)}" style="--pc:${pc}" tabindex="0" role="button" aria-label="${esc(title)}">
        <div class="lib-rmain">
          <span class="lib-kind pbranch" title="Pinned branch">${ic('branch')}</span>
          <div class="lib-ctitle">${esc(title)}</div>
          <div class="lib-rright">
            <span class="lib-pinmark" title="Pinned">${ic('pin')}</span>
            <span class="lib-when">${esc(when)}</span>
            ${actsHtml}
          </div>
        </div>
        <div class="lib-rsub">
          <span class="lib-rkind">Pinned branch</span>
          <span class="lib-cdoc">${ic(c.doc ? 'doc' : 'chat')}<span>From ${esc(from)}</span></span>
          ${folderTag}
        </div>
      </article>`;
    }
    return `<article class="lib-card is-pbranch" data-lpinb="${esc(key)}" style="--pc:${pc}" tabindex="0" role="button" aria-label="${esc(title)}">
      <div class="lib-ctop">
        <span class="lib-kind pbranch" title="Pinned branch">${ic('branch')}<span>Pinned branch</span></span>
      </div>
      ${actsHtml}
      <div class="lib-ctitle">${esc(title)}</div>
      <div class="lib-cdoc">${ic(c.doc ? 'doc' : 'chat')}<span>From ${esc(from)}</span></div>
      <div class="lib-cfoot">
        ${folderTag}
        <span class="sp"></span>
        <span class="lib-when">${esc(when)}</span>
      </div>
    </article>`;
  }

  function allSavedMarks(list) {
    const out = [];
    for (const c of list) {
      if (!c.marks || !c.marks.length) continue;
      for (const m of c.marks) out.push({ conv: c, mark: m });
    }
    return out;
  }

  function markKindLabel(kind) {
    if (kind === 'branch') return 'Marked branch';
    if (kind === 'doc') return 'Document mark';
    if (kind === 'q') return 'Saved question';
    if (kind === 'reply') return 'Saved reply';
    return 'Saved section';
  }

  function markKindIcon(kind) {
    if (kind === 'branch') return 'branch';
    if (kind === 'doc') return 'doc';
    if (kind === 'q') return 'chat';
    return 'mark';
  }

  function renderSavedMarkCard(c, m, opts = {}) {
    const idx = savedMarkLookup.size;
    const mkId = 'm' + idx;
    savedMarkLookup.set(mkId, { conv: c, mark: m });
    const pc = m.kind === 'doc' ? 'var(--accent)' : PALETTE[(m.ci || 0) % PALETTE.length];
    const fromConv = c.title || 'New conversation';
    const subWhere = m.kind === 'doc'
      ? (m.pos ? `${fromConv} · ${m.pos}` : fromConv)
      : (m.kind === 'branch' || !m.threadTitle || m.threadTitle === 'Main thread')
        ? fromConv
        : `${fromConv} › ${m.threadTitle}`;
    const when = relTime(c.updated || c.created);
    const kindLbl = markKindLabel(m.kind);
    const kindIco = markKindIcon(m.kind);
    const actsHtml = `<div class="lib-cacts"><button type="button" class="ib lib-more" data-lmenu="${esc('mark:' + mkId)}" aria-haspopup="menu" aria-expanded="false" aria-label="More actions" title="More actions">${ic('dots')}</button></div>`;
    const folderTag = c.folder && !opts.inFolder
      ? `<button type="button" class="lib-ftag" data-lgofolder="${esc(c.folder)}" title="Open folder “${esc(c.folder)}”">${ic('folder')}<span>${esc(c.folder)}</span></button>` : '';
    if (LIB.view === 'list') {
      return `<article class="lib-card is-row is-mark" data-lmark="${mkId}" style="--pc:${pc}" tabindex="0" role="button" aria-label="${esc(m.label || 'Saved mark')}">
        <div class="lib-rmain">
          <span class="lib-kind mark" title="${esc(kindLbl)}">${ic(kindIco)}</span>
          <div class="lib-ctitle">${esc(m.label || 'Saved mark')}</div>
          <div class="lib-rright">
            <span class="lib-when">${esc(when)}</span>
            ${actsHtml}
          </div>
        </div>
        <div class="lib-rsub">
          <span class="lib-rkind">${esc(kindLbl)}</span>
          <span class="lib-cdoc">${ic(c.doc ? 'doc' : 'chat')}<span>${esc(subWhere)}</span></span>
          ${folderTag}
        </div>
      </article>`;
    }
    return `<article class="lib-card is-mark" data-lmark="${mkId}" style="--pc:${pc}" tabindex="0" role="button" aria-label="${esc(m.label || 'Saved mark')}">
      <div class="lib-ctop">
        <span class="lib-kind mark" title="${esc(kindLbl)}">${ic(kindIco)}<span>${esc(kindLbl)}</span></span>
      </div>
      ${actsHtml}
      <div class="lib-ctitle">${esc(m.label || 'Saved mark')}</div>
      ${m.snip ? `<p class="lib-csnip">${esc(m.snip)}</p>` : ''}
      <div class="lib-cdoc">${ic(c.doc ? 'doc' : 'chat')}<span>${esc(subWhere)}</span></div>
      <div class="lib-cfoot">
        ${folderTag}
        <span class="sp"></span>
        <span class="lib-when">${esc(when)}</span>
      </div>
    </article>`;
  }

  function visibleCards() {
    const root = pageEl();
    if (!root) return [];
    return [...root.querySelectorAll('#libBody .lib-card[data-lconv],#libBody .lib-card[data-lpinb],#libBody .lib-card[data-lmark]')]
      .filter((c) => !c.closest('.lib-sec.folded'));
  }

  function cardKeyOf(el) {
    if (!el) return '';
    if (el.dataset.lconv) return 'c:' + el.dataset.lconv;
    if (el.dataset.lpinb) return 'p:' + el.dataset.lpinb;
    if (el.dataset.lmark) {
      const rec = savedMarkLookup.get(el.dataset.lmark);
      if (rec) return stableMarkKey(rec.conv.id, rec.mark);
      return 'm:' + el.dataset.lmark;
    }
    return '';
  }

  function paintSelectedCard(scroll = false) {
    const cards = visibleCards();
    const showSel = prevEnabled() && isWide();
    let selEl = null;
    for (const c of cards) {
      const on = showSel && cardKeyOf(c) === LIB.selKey;
      c.classList.toggle('is-sel', on);
      if (on) selEl = c;
    }
    if (scroll && selEl) selEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    return selEl;
  }

  function selectCard(card, opts = {}) {
    if (!card) return;
    LIB.selKey = cardKeyOf(card);
    paintSelectedCard(!!opts.scroll);
    if (card.dataset.lconv) {
      openLibraryPeek(card.dataset.lconv, '', { debounce: !!opts.debounce });
    } else if (card.dataset.lpinb) {
      const [cid, tid] = card.dataset.lpinb.split('|');
      openLibraryPeek(cid, tid || '', { debounce: !!opts.debounce });
    } else if (card.dataset.lmark) {
      const rec = savedMarkLookup.get(card.dataset.lmark);
      if (rec) openLibraryPeek(rec.conv.id, rec.mark.tid || '', { mark: rec.mark, debounce: !!opts.debounce });
    }
  }

  async function openCardDirectly(card) {
    if (!card) return;
    if (card.dataset.lmark) {
      const rec = savedMarkLookup.get(card.dataset.lmark);
      if (rec) { closeLibrary(); openSavedMark(rec.conv.id, rec.mark); }
      return;
    }
    if (card.dataset.lpinb) {
      const [cid, tid] = card.dataset.lpinb.split('|');
      closeLibrary();
      openPinnedBranch(cid, tid);
      return;
    }
    if (card.dataset.lconv) {
      const id = card.dataset.lconv;
      closeLibrary();
      app.BACK.length = 0;
      renderBack();
      await openConv(id);
      if (innerWidth < 760) $('#app').classList.remove('sideopen');
      $('#app').classList.remove('zenside');
    }
  }

  function stepSelection(delta, opts = {}) {
    const cards = visibleCards();
    if (!cards.length) return;
    let idx = cards.findIndex((c) => cardKeyOf(c) === LIB.selKey);
    if (idx < 0) idx = delta > 0 ? 0 : cards.length - 1;
    else idx = (idx + delta + cards.length) % cards.length;
    if (opts.openPreview && isWide() && !prevEnabled()) {
      LIB.prevPref = true;
      try { localStorage.setItem(LS_PREV, '1'); } catch (_) {}
      syncPreviewShell();
    }
    selectCard(cards[idx], { scroll: true, debounce: true });
  }

  function syncPreviewShell() {
    const root = pageEl();
    if (!root || !LIB.built) return;
    const shell = root.querySelector('.lib-shell');
    const peek = $('#libPeek', root);
    const scrim = $('#libPeekScrim', root);
    const btn = $('#libPrevBtn', root);
    const docked = prevEnabled() && isWide();
    const showing = docked || LIB.tempPeek;
    if (btn) {
      const on = prevEnabled();
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', String(on));
    }
    if (shell) shell.classList.toggle('with-peek', docked);
    root.classList.toggle('has-peek', showing);
    if (peek) {
      peek.hidden = !showing;
      peek.classList.toggle('show', showing);
      peek.classList.toggle('docked', docked);
    }
    if (scrim) scrim.hidden = !(LIB.tempPeek && !docked);
  }

  function syncPreviewPane(opts = {}) {
    syncPreviewShell();
    const docked = prevEnabled() && isWide();
    if (!docked) {
      paintSelectedCard(false);
      if (!LIB.tempPeek) {
        clearTimeout(LIB.peekTimer);
        clearTimeout(LIB.peekImgTimer);
        LIB.peek = null;
        LIB.peekToken++;
        LIB.peekImgs = [];
      }
      return;
    }
    const cards = visibleCards();
    if (!cards.length) {
      LIB.selKey = '';
      LIB.peek = null;
      LIB.peekImgs = [];
      const peek = $('#libPeek', pageEl());
      if (peek) peek.innerHTML = '<div class="lib-pk-empty">Nothing here to preview.</div>';
      return;
    }
    const cur = cards.find((c) => cardKeyOf(c) === LIB.selKey) || cards[0];
    selectCard(cur, { debounce: !!opts.debounce });
  }

  function closeLibraryPeek() {
    const root = pageEl();
    const peek = root && $('#libPeek', root);
    const scrim = root && $('#libPeekScrim', root);
    const docked = prevEnabled() && isWide();
    // On wide docked mode, Esc closes Library cleanly in one press; on narrow/overlay mode, Esc closes Peek first.
    if (docked && !LIB.tempPeek) return false;
    if (!LIB.tempPeek && (!peek || peek.hidden)) return false;
    LIB.tempPeek = false;
    LIB.peek = null;
    LIB.peekToken++;
    clearTimeout(LIB.peekTimer);
    clearTimeout(LIB.peekImgTimer);
    LIB.peekImgs = [];
    if (peek) { peek.hidden = true; peek.classList.remove('show', 'docked'); peek.innerHTML = ''; }
    if (scrim) scrim.hidden = true;
    if (root) root.classList.remove('has-peek');
    return true;
  }

  function collectPeekImages(fullConv, focusThread) {
    if (!fullConv) return [];
    const out = [];
    const seen = new Set();
    const add = (im) => {
      if (!im || (!im.asset && !im.data)) return;
      const k = im.asset ? 'a:' + im.asset : 'd:' + String(im.data).slice(0, 64) + ':' + String(im.data).length;
      if (seen.has(k)) return;
      seen.add(k);
      out.push(im);
    };
    const scanThread = (t) => {
      if (!t) return;
      if (Array.isArray(t.anchorImages)) for (const im of t.anchorImages) add(im);
      if (t.anchorShot) add(t.anchorShot);
      const ord = (fullConv.order && fullConv.order[t.id]) || [];
      for (const mid of ord) {
        const m = fullConv.msgs && fullConv.msgs[mid];
        if (m && Array.isArray(m.images)) for (const im of m.images) add(im);
      }
    };
    if (focusThread) {
      scanThread(focusThread);
    } else {
      scanThread(fullConv.threads && fullConv.threads.main);
      const branches = Object.values(fullConv.threads || {})
        .filter((t) => t && t.parent && !t.hidden)
        .sort((a, b) => (b.created || 0) - (a.created || 0));
      for (const b of branches.slice(0, 12)) {
        scanThread(b);
        if (out.length >= 8) break;
      }
    }
    return out;
  }

  async function loadPeekImages(token, imgs) {
    const root = pageEl();
    const box = root && root.querySelector('#libPeek [data-lpk-imgs]');
    if (!box || token !== LIB.peekToken || !isOpen()) return;
    const btn = box.querySelector('[data-lpk-loadimgs]');
    if (btn) { btn.disabled = true; btn.querySelector('span').textContent = 'Loading…'; }
    const rendered = [];
    let skippedOffline = 0;
    for (const rec of imgs.slice(0, 6)) {
      if (token !== LIB.peekToken) return;
      if (rec.asset && io.offline && io.files && io.files.isCached && !io.files.isCached(rec.asset)) {
        skippedOffline++;
        continue;
      }
      try {
        const url = await imageURL(rec);
        if (url) rendered.push(`<button type="button" class="lib-pk-thumbbtn" data-lpk-zoom="${esc(url)}" title="Click to view full size"><img class="lib-pk-thumb" src="${esc(url)}" alt=""></button>`);
      } catch (_) {}
    }
    if (token !== LIB.peekToken || !box.isConnected) return;
    const autoImgs = autoImgsOn();
    const autoHtml = `<label class="lib-pk-imgauto" title="Automatically load images in previews"><input type="checkbox" data-lpk-autoimgs${autoImgs ? ' checked' : ''}><span>Auto</span></label>`;
    if (rendered.length) {
      box.innerHTML = `<div class="lib-pk-thumbs">${rendered.join('')}${imgs.length > 6 ? `<span class="lib-pk-note">+${imgs.length - 6} more</span>` : ''}</div><div class="lib-pk-imgbar">${skippedOffline ? `<span class="lib-pk-note">${skippedOffline} not cached offline</span>` : ''}${autoHtml}</div>`;
    } else {
      box.innerHTML = `<div class="lib-pk-imgbar"><span class="lib-pk-note">${skippedOffline ? 'Images not cached offline.' : 'Could not load images.'}</span>${autoHtml}</div>`;
    }
  }

  function renderPeekBody(meta, fullConv, tid, statusMsg, focusMark = null) {
    const title = meta ? (meta.title || 'New conversation') : (fullConv && fullConv.title) || 'Conversation';
    const folder = (fullConv && fullConv.folder) || (meta && meta.folder) || '';
    const docName = (fullConv && fullConv.doc && fullConv.doc.name) || (meta && meta.docName) || '';
    const marks = fullConv ? extractConvMarks(fullConv) : (meta && meta.marks) || [];
    const pins = fullConv
      ? Object.values(fullConv.threads || {}).filter((t) => t && t.pinned).map((t) => ({ tid: t.id, title: t.title, ci: t.colorIdx }))
      : (meta && meta.pins) || [];
    const focusThread = tid && fullConv && fullConv.threads && fullConv.threads[tid] ? fullConv.threads[tid] : null;
    const imgs = collectPeekImages(fullConv, focusThread);
    LIB.peekImgs = imgs;
    const autoImgs = autoImgsOn();
    const imgSecHtml = imgs.length
      ? `<div class="lib-pk-sec"><div class="lib-pk-lbl">Images (${imgs.length})</div><div class="lib-pk-imgs" data-lpk-imgs><div class="lib-pk-imgbar"><button type="button" class="lib-pk-imgbtn" data-lpk-loadimgs>${ic('img')}<span>Load ${imgs.length} image${imgs.length === 1 ? '' : 's'}</span></button><label class="lib-pk-imgauto" title="Automatically load images in previews"><input type="checkbox" data-lpk-autoimgs${autoImgs ? ' checked' : ''}><span>Auto</span></label></div></div></div>`
      : '';

    let openBtnAttr = `data-lconv="${esc(meta.id)}"`;
    let openBtnLbl = 'Open';
    let headTitle = title;
    if (focusMark) {
      const mkId = 'm' + savedMarkLookup.size;
      savedMarkLookup.set(mkId, { conv: meta, mark: focusMark });
      openBtnAttr = `data-lmark="${mkId}"`;
      openBtnLbl = 'Jump to mark';
      headTitle = focusMark.label || 'Saved mark';
    } else if (focusThread) {
      openBtnAttr = `data-lpinb="${esc(meta.id + '|' + focusThread.id)}"`;
      openBtnLbl = 'Open branch';
      headTitle = focusThread.title || 'Branch';
    }

    let sectionsHtml = '';
    if (focusMark && focusMark.kind !== 'branch') {
      let bodyTxt = '';
      if (fullConv && focusMark.mid && fullConv.msgs && fullConv.msgs[focusMark.mid]) {
        const m = fullConv.msgs[focusMark.mid];
        if (focusMark.kind === 'sec' && /^\d+$/.test(String(focusMark.key))) {
          bodyTxt = extractMarkdownSection(m.content || '', Number(focusMark.key)) || mathPlain(plain(m.content || ''));
        } else {
          bodyTxt = mathPlain(plain(m.content || ''));
        }
      }
      sectionsHtml += `<div class="lib-pk-sec">
        <div class="lib-pk-lbl">${esc(markKindLabel(focusMark.kind))}${focusMark.pos ? ' · ' + esc(focusMark.pos) : focusMark.threadTitle ? ' · ' + esc(focusMark.threadTitle) : ''}</div>
        ${bodyTxt ? `<div class="lib-pk-quote">${esc(trunc(bodyTxt, 2000))}</div>` : focusMark.snip ? `<div class="lib-pk-quote">${esc(focusMark.snip)}</div>` : `<div class="lib-pk-note">Saved place in ${esc(title)}.</div>`}
      </div>`;
      if (imgSecHtml) sectionsHtml += imgSecHtml;
    } else if (focusThread) {
      const isClip = focusThread.anchorMsg === 'CLIP';
      const anchorBody = focusThread.anchorText
        ? (isClip ? clipBodyText(focusThread.anchorText, focusThread.title) : mathPlain(plain(focusThread.anchorText)))
        : '';
      if (anchorBody) {
        sectionsHtml += `<div class="lib-pk-sec">
          <div class="lib-pk-lbl">${isClip ? 'Clipped passage' : 'Highlighted passage'}</div>
          <div class="lib-pk-quote">${esc(trunc(anchorBody, 1600))}</div>
          ${focusThread.anchorUrl ? `<a class="lib-pk-url" href="${esc(focusThread.anchorUrl)}" target="_blank" rel="noopener noreferrer">${esc(focusThread.anchorUrl)}</a>` : ''}
        </div>`;
      }
      if (imgSecHtml) sectionsHtml += imgSecHtml;
      const ord = (fullConv.order && fullConv.order[focusThread.id]) || [];
      const msgs = ord.map((id) => fullConv.msgs && fullConv.msgs[id]).filter((m) => m && (m.role === 'user' || m.role === 'assistant') && !m.pending);
      if (msgs.length) {
        const shown = msgs.slice(0, 6);
        sectionsHtml += `<div class="lib-pk-sec">
          <div class="lib-pk-lbl">Messages (${msgs.length})</div>
          <div class="lib-pk-msgs">${shown.map((m) => `<div class="lib-pk-msg ${m.role}"><b>${m.role === 'user' ? 'You' : 'Reply'}</b><p>${esc(trunc(mathPlain(plain(m.content || '')), 380))}</p></div>`).join('')}</div>
          ${msgs.length > shown.length ? `<div class="lib-pk-note">+ ${msgs.length - shown.length} more messages in this branch</div>` : ''}
        </div>`;
      } else {
        sectionsHtml += `<div class="lib-pk-note">No messages in this branch yet.</div>`;
      }
    } else {
      if (docName) {
        sectionsHtml += `<div class="lib-pk-doc">${ic('doc')}<span>${esc(docName)}</span></div>`;
      }
      if (!fullConv && meta && meta.snippet) {
        sectionsHtml += `<div class="lib-pk-sec"><div class="lib-pk-lbl">Overview</div><p class="lib-pk-snip">${esc(meta.snippet)}</p></div>`;
      }
      if (imgSecHtml) sectionsHtml += imgSecHtml;
      if (marks.length) {
        sectionsHtml += `<div class="lib-pk-sec">
          <div class="lib-pk-lbl">Saved marks (${marks.length})</div>
          <div class="lib-pk-list">${marks.slice(0, 12).map((m) => {
            const mkId = 'm' + savedMarkLookup.size;
            savedMarkLookup.set(mkId, { conv: meta, mark: m });
            const pc = m.kind === 'doc' ? 'var(--accent)' : PALETTE[(m.ci || 0) % PALETTE.length];
            return `<button type="button" class="lib-pk-row" data-lmark="${mkId}" style="--pc:${pc}">
              <span class="lib-pk-ico mark">${ic(markKindIcon(m.kind))}</span>
              <span class="lib-pk-rt"><strong>${esc(m.label || 'Saved mark')}</strong><small>${esc(markKindLabel(m.kind))}${m.threadTitle && m.kind !== 'branch' ? ' · ' + esc(m.threadTitle) : m.pos ? ' · ' + esc(m.pos) : ''}</small></span>
            </button>`;
          }).join('')}</div>
        </div>`;
      }
      if (fullConv && fullConv.wiki && fullConv.wiki.pages && Object.keys(fullConv.wiki.pages).length) {
        const wPages = (fullConv.wiki.order || Object.keys(fullConv.wiki.pages)).map((slug) => fullConv.wiki.pages[slug]).filter(Boolean);
        sectionsHtml += `<div class="lib-pk-sec">
          <div class="lib-pk-lbl">Living Wiki (${wPages.length} page${wPages.length === 1 ? '' : 's'})</div>
          <button type="button" class="lib-pk-row" data-lwiki="${esc(meta.id)}">
            <span class="lib-pk-ico">${ic('wiki')}</span>
            <span class="lib-pk-rt"><strong>${esc(fullConv.wiki.title || 'Open Wiki')}</strong><small>${esc(wPages.slice(0, 4).map((p) => p.title || p.slug).join(' · '))}</small></span>
          </button>
        </div>`;
      }
      if (fullConv) {
        const branches = Object.values(fullConv.threads || {})
          .filter((t) => t && t.parent && !t.alt && !t.hidden)
          .sort((a, b) => (b.created || 0) - (a.created || 0));
        if (branches.length) {
          sectionsHtml += `<div class="lib-pk-sec">
            <div class="lib-pk-lbl">Branches (${branches.length})</div>
            <div class="lib-pk-list">${branches.slice(0, 24).map((b) => {
              const pc = PALETTE[(b.colorIdx || 0) % PALETTE.length];
              const sub = b.anchorText
                ? (b.anchorMsg === 'CLIP' ? clipBodyText(b.anchorText, b.title) : mathPlain(plain(b.anchorText)))
                : '';
              const nq = (fullConv.order && fullConv.order[b.id] || []).filter((id) => fullConv.msgs && fullConv.msgs[id] && fullConv.msgs[id].role === 'user').length;
              return `<button type="button" class="lib-pk-row" data-lpinb="${esc(meta.id + '|' + b.id)}" style="--pc:${pc}">
                <span class="lib-pk-dot"></span>
                <span class="lib-pk-rt"><strong>${esc(b.title || 'Branch')}</strong>${sub ? `<small>${esc(trunc(sub, 95))}</small>` : ''}</span>
                ${nq ? `<span class="lib-pk-cnt">${nq}</span>` : ''}
              </button>`;
            }).join('')}</div>
            ${branches.length > 24 ? `<div class="lib-pk-note">Showing 24 newest of ${branches.length} branches.</div>` : ''}
          </div>`;
        }
        const mainOrd = (fullConv.order && fullConv.order.main) || [];
        const mainMsgs = mainOrd.map((id) => fullConv.msgs && fullConv.msgs[id]).filter((m) => m && (m.role === 'user' || m.role === 'assistant') && !m.pending);
        if (mainMsgs.length) {
          const shown = mainMsgs.slice(0, 4);
          sectionsHtml += `<div class="lib-pk-sec">
            <div class="lib-pk-lbl">Main thread (${mainMsgs.length} message${mainMsgs.length === 1 ? '' : 's'})</div>
            <div class="lib-pk-msgs">${shown.map((m) => `<div class="lib-pk-msg ${m.role}"><b>${m.role === 'user' ? 'You' : 'Reply'}</b><p>${esc(trunc(mathPlain(plain(m.content || '')), 320))}</p></div>`).join('')}</div>
          </div>`;
        }
      } else if (pins.length) {
        sectionsHtml += `<div class="lib-pk-sec">
          <div class="lib-pk-lbl">Pinned branches (${pins.length})</div>
          <div class="lib-pk-list">${pins.map((p) => `<button type="button" class="lib-pk-row" data-lpinb="${esc(meta.id + '|' + p.tid)}" style="--pc:${PALETTE[(p.ci || 0) % PALETTE.length]}"><span class="lib-pk-dot"></span><span class="lib-pk-rt"><strong>${esc(p.title)}</strong></span></button>`).join('')}</div>
        </div>`;
      }
    }
    if (statusMsg) sectionsHtml += `<div class="lib-pk-note">${esc(statusMsg)}</div>`;

    const closeTip = (prevEnabled() && isWide() && !LIB.tempPeek) ? 'Hide preview pane' : 'Close peek (Esc)';
    return `
      <header class="lib-pk-head">
        <div class="lib-pk-ht">
          <h2>${esc(headTitle)}</h2>
          <div class="lib-pk-meta">
            ${focusThread || focusMark ? `<span>From ${esc(title)}</span>` : ''}
            ${folder ? `<button type="button" class="lib-ftag" data-lgofolder="${esc(folder)}">${ic('folder')}<span>${esc(folder)}</span></button>` : ''}
            ${meta && (meta.updated || meta.created) ? `<span>${esc(relTime(meta.updated || meta.created))}</span>` : ''}
          </div>
        </div>
        <div class="lib-pk-hacts">
          ${!focusThread && !focusMark && meta && !meta.archived && !meta.trashed ? `<button type="button" class="ib${meta.marked ? ' marked' : ''}" data-lmarkconv="${esc(meta.id)}" title="${meta.marked ? 'Remove mark' : 'Mark conversation'}">${ic('mark')}</button><button type="button" class="ib${meta.pinned ? ' pinned' : ''}" data-lpin="${esc(meta.id)}" title="${meta.pinned ? 'Unpin' : 'Pin to sidebar'}">${ic('pin')}</button>` : ''}
          <button type="button" class="mbtn primary lib-pk-open" ${openBtnAttr}>${esc(openBtnLbl)}</button>
          <button type="button" class="ib" data-lpeek-close aria-label="${esc(closeTip)}" title="${esc(closeTip)}">${ic('x')}</button>
        </div>
      </header>
      <div class="lib-pk-body">${sectionsHtml || '<div class="lib-pk-note">Empty conversation.</div>'}</div>
    `;
  }

  function maybeAutoLoadPeekImgs(token) {
    clearTimeout(LIB.peekImgTimer);
    if (LIB.peekImgs.length && autoImgsOn()) {
      LIB.peekImgTimer = setTimeout(() => loadPeekImages(token, LIB.peekImgs), 140);
    }
  }

  async function openLibraryPeek(cid, tid = '', opts = {}) {
    const root = pageEl();
    if (!root || !LIB.built) return;
    const peek = $('#libPeek', root);
    if (!peek) return;
    const meta = allItems().find((c) => c.id === cid);
    if (!meta) return;

    clearTimeout(LIB.peekTimer);
    clearTimeout(LIB.peekImgTimer);
    const token = ++LIB.peekToken;
    const mark = opts.mark || null;
    LIB.peek = { cid, tid, mark };
    syncPreviewShell();

    // Tier 0: instant, 0 network — use in-memory active conversation if it matches, else metadata.
    if (state.conv && state.conv.id === cid) {
      peek.innerHTML = renderPeekBody(meta, state.conv, tid, '', mark);
      maybeAutoLoadPeekImgs(token);
      return;
    }
    const uncachedOffline = !!(io.offline && io.store && io.store.isCached && !io.store.isCached(cid));
    peek.innerHTML = renderPeekBody(
      meta,
      null,
      tid,
      uncachedOffline ? 'Not cached offline — open when back online to see all branches and messages.' : 'Loading branches & messages…',
      mark
    );
    if (uncachedOffline) return;

    const hydrate = async () => {
      if (token !== LIB.peekToken || !isOpen()) return;
      try {
        const full = await io.store.get(cid);
        if (token !== LIB.peekToken || !isOpen()) return;
        if (full) {
          peek.innerHTML = renderPeekBody(meta, full, tid, '', mark);
          maybeAutoLoadPeekImgs(token);
        } else {
          peek.innerHTML = renderPeekBody(meta, null, tid, 'Could not load full details.', mark);
        }
      } catch (err) {
        if (token !== LIB.peekToken || !isOpen()) return;
        peek.innerHTML = renderPeekBody(meta, null, tid, io.offline ? 'Not cached offline.' : 'Could not load preview right now.', mark);
      }
    };
    // Debounce slightly when rapidly arrowing through cards so shaky connections aren't flooded.
    if (opts.debounce) LIB.peekTimer = setTimeout(hydrate, 120);
    else hydrate();
  }

  function syncNavShell() {
    const root = pageEl();
    if (!root || !LIB.built) return;
    const shell = root.querySelector('.lib-shell');
    if (shell) shell.classList.toggle('nav-off', LIB.navHidden);
    const openBtn = $('#libNavTog', root);
    if (openBtn) openBtn.setAttribute('aria-expanded', String(!LIB.navHidden));
    const closeBtn = $('#libNavClose', root);
    if (closeBtn) closeBtn.setAttribute('aria-expanded', String(!LIB.navHidden));
  }

  function toggleNavRail() {
    LIB.navHidden = !LIB.navHidden;
    try { localStorage.setItem(LS_NAV, LIB.navHidden ? '1' : '0'); } catch (_) {}
    syncNavShell();
  }

  function renderSection(title, iconName, items, kc, opts, extraCards = []) {
    const cls = LIB.view === 'list' ? 'lib-list' : 'lib-grid';
    const total = items.length + extraCards.length;
    const secKey = String(title || '');
    const folded = LIB.foldedSecs.has(secKey);
    return `<section class="lib-sec${folded ? ' folded' : ''}">
      <button type="button" class="lib-sech" data-lsec="${esc(secKey)}" aria-expanded="${!folded}" title="${folded ? 'Expand' : 'Collapse'} ${esc(title)}">
        <span class="lib-sech-tag">
          <span class="lib-secchev">${ic('chev')}</span>
          ${iconName ? `<span class="lib-secico">${ic(iconName)}</span>` : ''}
          <h2>${esc(title)}</h2>
          <span class="lib-seccnt">${total}</span>
        </span>
      </button>
      <div class="lib-secb ${cls}">${items.map((c) => renderCard(c, kc, opts)).join('')}${extraCards.join('')}</div>
    </section>`;
  }

  function getScopedPool(items) {
    const active = items.filter((c) => !c.archived && !c.trashed);
    const archived = items.filter((c) => c.archived && !c.trashed);
    const trashed = items.filter((c) => c.trashed).sort((a, b) => (b.trashed || 0) - (a.trashed || 0));
    const folders = activeFolders(active);
    const pinBranches = standalonePinnedBranches(active);
    const markedConvs = active.filter((c) => c.marked);
    const saved = allSavedMarks(active);

    // If the currently viewed folder disappeared (renamed/removed/emptied), fall back cleanly to All.
    if (LIB.scope.startsWith('folder:') && !folders.some((f) => f.name === scopeFolderName())) {
      LIB.scope = 'all';
    }
    if (LIB.scope === 'pinned' && !active.some((c) => c.pinned) && !pinBranches.length) LIB.scope = 'all';
    if (LIB.scope === 'saved' && !markedConvs.length && !saved.length) LIB.scope = 'all';
    if (LIB.scope === 'archive' && !archived.length) LIB.scope = 'all';
    if (LIB.scope === 'trash' && !trashed.length) LIB.scope = 'all';

    let pool = active;
    if (LIB.scope === 'pinned') pool = active.filter((c) => c.pinned);
    else if (LIB.scope === 'saved') pool = markedConvs;
    else if (LIB.scope === 'unfiled') pool = active.filter((c) => !c.folder);
    else if (LIB.scope === 'archive') pool = archived;
    else if (LIB.scope === 'trash') pool = trashed;
    else if (LIB.scope.startsWith('folder:')) {
      const fn = scopeFolderName();
      pool = active.filter((c) => c.folder === fn);
    }

    return { active, archived, trashed, folders, pinBranches, markedConvs, saved, pool };
  }

  function renderBody() {
    const root = pageEl();
    if (!root || !LIB.built) return;
    closeLibraryMenu();
    savedMarkLookup = new Map();
    const items = allItems();
    const { active, folders, pinBranches, markedConvs, saved, pool } = getScopedPool(items);
    const kc = cardStatsMap();
    const folder = scopeFolderName();
    const inTrash = LIB.scope === 'trash';
    const inPinned = LIB.scope === 'pinned';
    const inSaved = LIB.scope === 'saved';
    const q = LIB.q.trim().toLowerCase();

    const branchMatchesQuery = (entry) => {
      if (!q) return true;
      const hay = [entry.pin.title || '', entry.conv.title || '', entry.conv.folder || '', entry.conv.docName || ''].join(' ').toLowerCase();
      return q.split(/\s+/).every((tok) => hay.includes(tok));
    };
    const markMatchesQuery = (entry) => {
      if (!q) return true;
      const m = entry.mark;
      const hay = [m.label || '', m.snip || '', m.threadTitle || '', m.pos || '', entry.conv.title || '', entry.conv.folder || '', entry.conv.docName || ''].join(' ').toLowerCase();
      return q.split(/\s+/).every((tok) => hay.includes(tok));
    };

    // Update search clear button
    const clearBtn = root.querySelector('.lib-sclear');
    if (clearBtn) clearBtn.hidden = !LIB.q;

    // Header title & subtitle
    const titleEl = $('#libTitle', root);
    const subEl = $('#libSub', root);
    if (folder) {
      titleEl.textContent = folder;
    } else if (inPinned) {
      titleEl.textContent = 'Pinned';
    } else if (inSaved) {
      titleEl.textContent = 'Marked';
    } else if (LIB.scope === 'unfiled') {
      titleEl.textContent = 'Unfiled';
    } else if (LIB.scope === 'archive') {
      titleEl.textContent = 'Archive';
    } else if (LIB.scope === 'trash') {
      titleEl.textContent = 'Trash';
    } else {
      titleEl.textContent = 'Library';
    }
    const nWikis = pool.filter((c) => Number(c.wikiPages || 0) > 0).length;
    const nDocs = pool.filter((c) => c.doc).length;
    const nChats = pool.length - nDocs;
    const subParts = [];
    if (inSaved) {
      const nBr = saved.filter((e) => e.mark.kind === 'branch').length;
      const nSec = saved.filter((e) => e.mark.kind !== 'branch' && e.mark.kind !== 'doc').length;
      const nDoc = saved.filter((e) => e.mark.kind === 'doc').length;
      if (markedConvs.length) subParts.push(`${markedConvs.length} marked conversation${markedConvs.length === 1 ? '' : 's'}`);
      if (nBr) subParts.push(`${nBr} marked branch${nBr === 1 ? '' : 'es'}`);
      if (nSec) subParts.push(`${nSec} marked spot${nSec === 1 ? '' : 's'}`);
      if (nDoc) subParts.push(`${nDoc} document mark${nDoc === 1 ? '' : 's'}`);
    } else {
      if (nWikis) subParts.push(`${nWikis} wiki${nWikis === 1 ? '' : 's'}`);
      if (nDocs) subParts.push(`${nDocs} document${nDocs === 1 ? '' : 's'}`);
      if (nChats) subParts.push(`${nChats} chat${nChats === 1 ? '' : 's'}`);
      if (inPinned && pinBranches.length) subParts.push(`${pinBranches.length} pinned branch${pinBranches.length === 1 ? '' : 'es'}`);
      if (LIB.scope === 'all' && folders.length) subParts.push(`${folders.length} folder${folders.length === 1 ? '' : 's'}`);
    }
    subEl.textContent = subParts.length ? subParts.join(' · ') : (inTrash ? 'Trash is empty' : 'Nothing here yet');

    // Update top action button labels when inside a folder
    const newChatBtn = root.querySelector('[data-lact="newchat"] span');
    const newDocBtn = root.querySelector('[data-lact="newdoc"] span');
    if (newChatBtn) newChatBtn.textContent = folder ? 'New chat here' : 'New chat';
    if (newDocBtn) newDocBtn.textContent = folder ? 'Add documents' : 'Document';

    // Folder banner
    const fb = $('#libFBanner', root);
    if (folder) {
      const fm = folderMetaFor(folder);
      const fp = folderPrompt(folder).trim();
      const badges = [];
      if (fm.sources) badges.push(`<span class="lib-fbadge on">${ic('search')}<span>Folder sources on</span></span>`);
      if (fp) badges.push(`<span class="lib-fbadge">${ic('tune')}<span>Custom starter prompt</span></span>`);
      fb.hidden = false;
      fb.innerHTML = `
        <div class="lib-fb-info">
          ${fm.preamble.trim() ? `<p class="lib-fb-pre">${esc(fm.preamble.trim())}</p>` : `<p class="lib-fb-pre muted">Add a shared background or turn on folder sources so chats in this folder can reference each other.</p>`}
          ${badges.length ? `<div class="lib-fbadges">${badges.join('')}</div>` : ''}
        </div>
        <div class="lib-fb-acts">
          <button type="button" class="mbtn" data-lact="fsettings">${ic('tune')}<span>Folder settings</span></button>
          <button type="button" class="mbtn" data-lact="frename">${ic('edit')}<span>Rename</span></button>
          <button type="button" class="mbtn" data-lact="fdrop" title="Remove this folder (keeps all conversations)">${ic('x')}<span>Remove</span></button>
        </div>
      `;
    } else {
      fb.hidden = true;
      fb.innerHTML = '';
    }

    // Filter pool by query first so type counts reflect the search
    const qPool = q ? pool.filter((c) => matchesQuery(c, q)) : pool;
    const qPinBranches = inPinned ? pinBranches.filter(branchMatchesQuery) : [];
    const qSaved = inSaved ? saved.filter(markMatchesQuery) : [];

    // Type filter pills
    const typesEl = $('#libTypes', root);
    typesEl.innerHTML = TYPE_DEFS.map((td) => {
      const cnt = inSaved
        ? qPool.filter(td.match).length + qSaved.filter((e) => td.match(e.conv)).length
        : qPool.filter(td.match).length + (inPinned ? qPinBranches.filter((e) => td.match(e.conv)).length : 0);
      const on = LIB.type === td.id;
      return `<button type="button" role="tab" aria-selected="${on}" class="lib-type${on ? ' on' : ''}" data-ltype="${td.id}">${td.icon ? ic(td.icon) : ''}<span>${esc(td.label)}</span><b>${cnt}</b></button>`;
    }).join('');

    // Group toggle & view buttons
    const grpBtn = $('#libGroupBtn', root);
    const canGroup = LIB.type === 'all' && !inTrash;
    if (grpBtn) {
      grpBtn.hidden = !canGroup;
      grpBtn.classList.toggle('on', LIB.grouped);
      grpBtn.setAttribute('aria-pressed', String(LIB.grouped));
    }
    root.querySelectorAll('[data-lview]').forEach((b) => {
      const on = b.dataset.lview === LIB.view;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    });
    const sortEl = $('#libSort', root);
    if (sortEl) sortEl.value = LIB.sort;

    // Apply type filter + sort
    const typeDef = TYPE_DEFS.find((td) => td.id === LIB.type) || TYPE_DEFS[0];
    const shown = inTrash ? qPool.filter(typeDef.match) : sortItems(qPool.filter(typeDef.match));
    const shownPinBranches = inPinned ? qPinBranches.filter((e) => typeDef.match(e.conv)) : [];
    const shownSaved = inSaved ? qSaved.filter((e) => typeDef.match(e.conv)) : [];
    if (shownSaved.length) {
      if (LIB.sort === 'title') shownSaved.sort((a, b) => (a.mark.label || '').localeCompare(b.mark.label || '', undefined, { sensitivity: 'base', numeric: true }));
      else if (LIB.sort === 'created') shownSaved.sort((a, b) => (b.conv.created || b.conv.updated || 0) - (a.conv.created || a.conv.updated || 0));
      else shownSaved.sort((a, b) => (b.conv.updated || b.conv.created || 0) - (a.conv.updated || a.conv.created || 0));
    }
    const bodyEl = $('#libBody', root);
    const opts = { inTrash, inFolder: !!folder };

    if (!shown.length && !shownPinBranches.length && !shownSaved.length) {
      const emptyMsg = q
        ? `Nothing matches “${LIB.q.trim()}” here.`
        : LIB.type === 'doc'
          ? 'No documents in this shelf yet.'
          : LIB.type === 'chat'
            ? 'No chats in this shelf yet.'
            : active.length === 0
              ? 'Your library is quiet so far. Start a chat or drop in a PDF, Markdown file, or web article.'
              : 'Nothing in this shelf yet.';
      bodyEl.innerHTML = `<div class="lib-empty">
        <div class="lib-eico">${ic(LIB.type === 'doc' ? 'doc' : 'library')}</div>
        <p>${esc(emptyMsg)}</p>
        ${q ? `<button type="button" class="mbtn" data-lact="clearq">Clear filter</button>` : ''}
      </div>`;
      syncPreviewPane({ debounce: false });
      return;
    }

    if (inSaved) {
      if (canGroup && LIB.grouped) {
        const sections = [];
        const brs = shownSaved.filter((e) => e.mark.kind === 'branch');
        const spots = shownSaved.filter((e) => e.mark.kind !== 'branch' && e.mark.kind !== 'doc');
        const docs = shownSaved.filter((e) => e.mark.kind === 'doc');
        if (shown.length) sections.push(renderSection('Marked conversations', 'mark', shown, kc, opts));
        if (brs.length) sections.push(renderSection('Marked branches', 'branch', [], kc, opts, brs.map((e) => renderSavedMarkCard(e.conv, e.mark, opts))));
        if (spots.length) sections.push(renderSection('Marked questions & sections', 'mark', [], kc, opts, spots.map((e) => renderSavedMarkCard(e.conv, e.mark, opts))));
        if (docs.length) sections.push(renderSection('Document marks', 'doc', [], kc, opts, docs.map((e) => renderSavedMarkCard(e.conv, e.mark, opts))));
        bodyEl.innerHTML = sections.join('');
      } else {
        const cls = LIB.view === 'list' ? 'lib-list' : 'lib-grid';
        bodyEl.innerHTML = `<div class="${cls}">${shown.map((c) => renderCard(c, kc, opts)).join('')}${shownSaved.map((e) => renderSavedMarkCard(e.conv, e.mark, opts)).join('')}</div>`;
      }
      syncPreviewPane({ debounce: true });
      return;
    }

    if (canGroup && LIB.grouped) {
      const sections = [];
      let rest = shown;
      // On the main "All" shelf without an active search query, give Pinned conversations and standalone pinned branches a front row.
      if (LIB.scope === 'all' && !q) {
        const pinned = rest.filter((c) => c.pinned);
        const pbCards = pinBranches.map(({ conv: c, pin: b }) => renderPinnedBranchCard(c, b));
        if (pinned.length || pbCards.length) {
          sections.push(renderSection('Pinned', 'pin', pinned, kc, opts, pbCards));
          rest = rest.filter((c) => !c.pinned);
        }
      }
      const wikis = rest.filter((c) => Number(c.wikiPages || 0) > 0);
      const nonWiki = rest.filter((c) => !Number(c.wikiPages || 0));
      const docs = nonWiki.filter((c) => c.doc);
      const chats = nonWiki.filter((c) => !c.doc);
      if (wikis.length) sections.push(renderSection('Wikis', 'wiki', wikis, kc, opts));
      if (docs.length) sections.push(renderSection('Documents', 'doc', docs, kc, opts));
      if (chats.length) sections.push(renderSection('Chats', 'chat', chats, kc, opts));
      if (folder) {
        const folderMarks = allSavedMarks(shown).filter(markMatchesQuery);
        if (folderMarks.length) {
          sections.push(renderSection('Marked items', 'mark', [], kc, opts, folderMarks.map((e) => renderSavedMarkCard(e.conv, e.mark, opts))));
        }
      }
      if (inPinned && shownPinBranches.length) {
        const pbCards = shownPinBranches.map(({ conv: c, pin: b }) => renderPinnedBranchCard(c, b));
        sections.push(renderSection('Pinned branches', 'branch', [], kc, opts, pbCards));
      }
      bodyEl.innerHTML = sections.join('');
    } else {
      const cls = LIB.view === 'list' ? 'lib-list' : 'lib-grid';
      const pbCards = shownPinBranches.map(({ conv: c, pin: b }) => renderPinnedBranchCard(c, b));
      bodyEl.innerHTML = `<div class="${cls}">${shown.map((c) => renderCard(c, kc, opts)).join('')}${pbCards.join('')}</div>`;
    }
    syncPreviewPane({ debounce: true });
  }

  function renderLibrary() {
    const root = pageEl();
    if (!root) return;
    ensureShell();
    syncNavShell();
    const items = allItems();
    const { active, archived, trashed, folders, pinBranches, markedConvs, saved } = getScopedPool(items);
    const pinnedCount = active.filter((c) => c.pinned).length + pinBranches.length;
    const savedCount = markedConvs.length + saved.length;
    const unfiledCount = active.filter((c) => !c.folder).length;

    const shelfBtn = (scope, iconName, label, count, extra = '') => {
      const on = LIB.scope === scope;
      return `<button type="button" class="lib-shelf${on ? ' on' : ''}" data-lscope="${esc(scope)}"${on ? ' aria-current="page"' : ''}>
        <span class="lib-sico">${ic(iconName)}</span>
        <span class="lib-slbl">${esc(label)}</span>
        ${extra}
        <span class="lib-scnt">${count}</span>
      </button>`;
    };

    // Desktop left rail
    const nav = $('#libNav', root);
    let navHtml = `<div class="lib-rgrp">
      ${shelfBtn('all', 'library', 'All items', active.length)}
      ${pinnedCount ? shelfBtn('pinned', 'pin', 'Pinned', pinnedCount) : ''}
      ${savedCount ? shelfBtn('saved', 'mark', 'Marked', savedCount) : ''}
      ${folders.length ? shelfBtn('unfiled', 'list', 'Unfiled', unfiledCount) : ''}
    </div>`;

    navHtml += `<div class="lib-rsec">Folders</div><div class="lib-rgrp">`;
    if (folders.length) {
      for (const f of folders) {
        const hasSet = folderHasSettings(f.name);
        navHtml += shelfBtn(
          'folder:' + f.name,
          'folder',
          f.name,
          f.items.length,
          hasSet ? `<span class="lib-fdot" title="Folder has settings">${ic('tune')}</span>` : ''
        );
      }
    } else {
      navHtml += `<div class="lib-rnone">No folders yet</div>`;
    }
    navHtml += `</div>`;
    nav.innerHTML = navHtml;

    const foot = $('#libRailFoot', root);
    const footBtns = [];
    if (archived.length) footBtns.push(shelfBtn('archive', 'archive', 'Archive', archived.length));
    if (trashed.length) footBtns.push(shelfBtn('trash', 'trash', 'Trash', trashed.length));
    foot.innerHTML = footBtns.join('');
    foot.hidden = !footBtns.length;

    // Mobile horizontal shelf pills (visible below 860px)
    const mob = $('#libMobShelves', root);
    const mobItems = [
      ['all', 'All', active.length],
      ...(pinnedCount ? [['pinned', 'Pinned', pinnedCount]] : []),
      ...(savedCount ? [['saved', 'Marked', savedCount]] : []),
      ...folders.map((f) => ['folder:' + f.name, f.name, f.items.length]),
      ...(folders.length && unfiledCount ? [['unfiled', 'Unfiled', unfiledCount]] : []),
      ...(archived.length ? [['archive', 'Archive', archived.length]] : []),
      ...(trashed.length ? [['trash', 'Trash', trashed.length]] : []),
    ];
    mob.innerHTML = mobItems.map(([sc, lbl, cnt]) =>
      `<button type="button" class="lib-mpill${LIB.scope === sc ? ' on' : ''}" data-lscope="${esc(sc)}"><span>${esc(lbl)}</span><b>${cnt}</b></button>`
    ).join('');

    renderBody();
  }

  function syncLibraryUI() {
    const btn = $('#libraryBtn');
    if (btn) {
      const items = allItems().filter((c) => !c.archived && !c.trashed);
      const cnt = btn.querySelector('.lib-btncnt');
      if (cnt) cnt.textContent = items.length ? String(items.length) : '';
    }
    if (isOpen()) renderLibrary();
  }

  function openLibrary(opts = {}) {
    const root = pageEl();
    if (!root) return;
    hideTip();
    if (opts.folder) LIB.scope = 'folder:' + opts.folder;
    else if (opts.scope) LIB.scope = opts.scope;
    if (opts.type) LIB.type = opts.type;
    $('#app').classList.remove('sideopen', 'zenside');
    ensureShell();
    renderLibrary();
    root.classList.add('show');
    root.scrollTop = 0;
  }

  function closeLibrary() {
    const root = pageEl();
    if (!root || !root.classList.contains('show')) return;
    closeLibraryMenu();
    LIB.tempPeek = false;
    clearTimeout(LIB.peekTimer);
    clearTimeout(LIB.peekImgTimer);
    LIB.peekToken++;
    root.classList.remove('show');
  }

  addEventListener('resize', () => { if (isOpen()) syncPreviewPane({ debounce: false }); });

  // Capture Mod+B while Library is open so it toggles the Library rail instead of the main sidebar underneath.
  document.addEventListener('keydown', (e) => {
    if (isOpen() && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b' && innerWidth > 860) {
      e.preventDefault();
      e.stopPropagation();
      toggleNavRail();
    }
  }, true);

  // Global Mod+Shift+L toggles Library; inside Library, `/` focuses filter, arrows browse seamlessly,
  // Space peeks/toggles preview, and Enter opens the selected or focused card.
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'l') {
      e.preventDefault();
      if (isOpen()) closeLibrary();
      else openLibrary();
      return;
    }
    if (!isOpen()) return;
    if (document.querySelector('.lightbox')) return;
    if ($('#modal').classList.contains('show') || $('#docModal').classList.contains('show') || $('#pal').classList.contains('show')) return;
    const tag = document.activeElement && document.activeElement.tagName;
    const inField = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (document.activeElement && document.activeElement.isContentEditable);
    if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey && !inField) {
      e.preventDefault();
      const inp = $('#libSearch', pageEl());
      if (inp) { inp.focus(); inp.select(); }
      return;
    }
    if (!inField && (e.key === 'ArrowDown' || e.key === 'ArrowRight')) {
      e.preventDefault();
      stepSelection(1, { openPreview: true });
      return;
    }
    if (!inField && (e.key === 'ArrowUp' || e.key === 'ArrowLeft')) {
      e.preventDefault();
      stepSelection(-1, { openPreview: true });
      return;
    }
    if (e.key === ' ' && !inField && document.activeElement && document.activeElement.matches('.lib-card[data-lconv],.lib-card[data-lpinb],.lib-card[data-lmark]')) {
      e.preventDefault();
      if (isWide()) {
        if (!prevEnabled()) {
          LIB.prevPref = true;
          try { localStorage.setItem(LS_PREV, '1'); } catch (_) {}
          syncPreviewShell();
        }
        selectCard(document.activeElement, { debounce: false });
      } else {
        LIB.tempPeek = true;
        selectCard(document.activeElement, { debounce: false });
      }
      return;
    }
    if (e.key === 'Enter' && !inField) {
      const focused = document.activeElement && document.activeElement.matches('.lib-card[data-lconv],.lib-card[data-lpinb],.lib-card[data-lmark]')
        ? document.activeElement
        : visibleCards().find((c) => cardKeyOf(c) === LIB.selKey);
      if (focused) {
        e.preventDefault();
        openCardDirectly(focused);
      }
    }
  });

  return {
    openLibrary,
    closeLibrary,
    closeLibraryPeek,
    closeLibraryMenu,
    renderLibrary,
    syncLibraryUI,
  };
}
