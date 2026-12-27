import { captureSnipBox } from './doc-snip-box.js';
import { esc, trunc, plain, mathPlain } from './text.js';
import { textWalker, charPos, selectionInfo } from './anchors.js';
import { isDocBranch, isWholePage, cropRef } from './context.js';
import { hostedParts } from './hosted-share.js';
import { parseShareHash } from './share.js';
import {
  shareConnector, memoryStore, noLlm, noFiles, findServer, okOrThrow, offlineCards, serverStore,
  otherScreen, DEVICE, layoutKey, serverLayout, WINDOWS, toldWindows,
  serverFiles, serverStorage, runId, serverLlm,
  cachedStore, cachedFiles, cachedLayout, cachedSimpleStore,
} from './connectors.js';
import { openLocalCache, FILE_CAP_PRESETS_MB } from './localcache.js';
import {
  state, app, io, settings, saveSettings, CUSTOM, quickList,
  MODELS, EFFORTS, modelLabel, PALETTE, ic, $, rid, qid,
  msgCache, cvMsgCache, paneEls, gutEls, streaming, unread,
  newConv, T, color, isDesc, resetThreadIdx, shownOn, branchNum,
} from './state.js';
import { createRenderer } from './render.js';
import { createCards } from './cards.js';
import { regionRef, imageBlob, imageURL, clearImgMemo, storeImages, lightbox, setSnip, regionText, initMediaListeners } from './media.js';
import { createDoc } from './doc.js';
import { createShareTarget, parseSharedQuery, stripSharedQuery } from './share-target.js';
import { createPanes } from './panes.js';
import { togglePaneMenu, closePaneMenu, convMenuItems } from './panemenu.js';
import { toggleHeadingFold, toggleFoldAll, stepSection, openSectionPop, closeSectionPop, setSecHidden, toggleSecHidden, toggleMark, openMarksPop, closeMarksPop, openJumpPop, closeJumpPop } from './sections.js';
import { createCanvas } from './canvas.js';
import { createGeneration } from './generation.js';
import { createSearch } from './search.js';
import {
  POP_REF_TID, initRefs, hydrateRefs, closeRefPop, renderPendingRefs, openRefPopFromButton, takePendingRefs,
} from './refs.js';
import { createSidebar } from './sidebar.js';
import { createModals } from './modals.js';
import { createLibrary } from './library.js';
import { createWiki } from './wiki.js';

/* ---------- state bindings (live bridge into state.js S while app.js is being split) ---------- */
let conv = null, convList = [];
let mathReady = false;
let popState = null;
Object.defineProperties(state, {
  conv: { get: () => conv, set: (v) => { conv = v; }, enumerable: true, configurable: true },
  convList: { get: () => convList, set: (v) => { convList = v; }, enumerable: true, configurable: true },
  mathReady: { get: () => mathReady, set: (v) => { mathReady = v; }, enumerable: true, configurable: true },
  popState: { get: () => popState, set: (v) => { popState = v; }, enumerable: true, configurable: true },
  dirty: { get: () => { const j = conv && saveJobs.get(conv.id); return !!(j && j.dirty); }, set: (v) => { const j = activeJob(); if (j) j.dirty = !!v; }, enumerable: true, configurable: true },
  cvTook: { get: () => cvTook, set: (v) => { cvTook = v; }, enumerable: true, configurable: true },
  modalOk: { get: () => modalOk, set: (v) => { modalOk = v; }, enumerable: true, configurable: true },
});
window.__digressBusy = () => streaming.size > 0 || unsaved(); // read by dev tools / reload guards
window.__digress = { get conv() { return conv; }, get sync() { return (conv && saveJobs.get(conv.id)) || emptySync; }, deleteConv: (id) => deleteConv(id), refresh: () => refreshAll(), get convList() { return convList; }, get keys() { return KEYS; }, get custom() { return CUSTOM; }, skillLink: (u) => skillLink(u), putSkill: (t, o) => putSkill(t, o), get cards() { return CARDS; }, runDocTool: (n, i, t, cid) => runDocTool(n, i, t, cid), get docState() { return state.docState; }, set docState(v) { DOC_MOD.docState = v; }, get docView() { return docView; }, linkPages: (r, o) => linkPages(r, o), renderRich: (el, md, f, o) => renderRich(el, md, f, o), plain, convMarkdown: (c) => convMarkdown(c), ingestClip: (p) => ingestClip(p), widgetsIdle: () => widgetsIdle(), openWikiRef: (h, w) => openWikiRef(h, w) };   // for tests and the console

/* ---------- connectors: the only code that knows where the app is running ----------
   io.llm    complete({system, messages, model, effort, web, signal, onText, onSearch})
               -> {text, model, truncated, searches:[query], sources:[{title, url}]}
               web: may search the web for this reply (only pass true when supportsWeb). onSearch({searches, sources}) reports progress.
             ready() -> bool, why (reason it's unavailable), models() -> [[id, label]], supportsEffort, supportsWeb
   io.store  conversations: list() -> [{id, data}], get(id), put(id, data), update(id, patch), remove(id)
   io.index  search index entries, same shape as io.store
   io.files  upload(blob, type) -> {id}, fetch(id, 'text'|'arrayBuffer'), remove(id), canUpload
   They come from the Digress server (server/server.mjs); nothing else in the app should call the server directly. */
function mergeOfflineConv(base,mine,theirs){
  if(!base)return null;
  const t={...theirs};delete t.ui;
  try{
    const res=ThreadOps.merge(base,mine,t,{newId:(k)=>(k==='t'?'b':'m')+rid()+rid().slice(0,3)});
    return res&&res.conv?res.conv:null;
  }catch(e){return null}
}
let offlineBack=false;
function offlinePendingCount(){
  const convs=io.store&&io.store.pending?io.store.pending():0;
  const cards=io.cards&&io.cards.pending?io.cards.pending():0;
  return convs+cards;
}
function syncOfflineUI(){
  const off=!!io.offline,back=off&&offlineBack;
  const appEl=$('#app');
  if(appEl){appEl.classList.toggle('offline',off&&!back);appEl.classList.toggle('back-online',back)}
  const pill=$('#offlinePill');
  if(pill){
    pill.style.display=off?'':'none';
    pill.classList.toggle('back',back);
    const lbl=pill.querySelector('.offlbl');
    const n=offlinePendingCount();
    if(back){
      if(lbl)lbl.textContent='Back online · Reload';
      pill.title='Server is back online. Click to reload and chat again.';
    }else if(off){
      if(lbl)lbl.textContent=n?`Offline · ${n}`:'Offline';
      pill.title=n
        ?`Offline: ${n} pending edit${n===1?'':'s'} waiting to sync. Click for offline storage and sync.`
        :'Offline: showing cached copy. Edits sync automatically once the server is back. Click for offline storage and sync.';
    }
  }
  const zx=$('#zenX');
  if(zx){
    zx.classList.toggle('is-offline',off&&!back);
    zx.classList.toggle('is-back',back);
    const key=keyLabel(IS_IPAD?'Ctrl+.':'Mod+.');
    if(back){
      zx.innerHTML='<span class="offdot" aria-hidden="true"></span><span>Zen · Back online</span>';
      zx.title=`Server is back online. Click to leave Zen and reload (${key})`;
    }else if(off){
      zx.innerHTML='<span class="offdot" aria-hidden="true"></span><span>Zen · Offline</span>';
      zx.title=`Offline (reading from cache). Click to leave Zen (${key})`;
    }else{
      zx.textContent='Zen';
      zx.title=`Leave Zen: show the top bar and sidebar again (${key})`;
    }
  }
  const sb=$('#settingsBtn');
  if(sb){sb.classList.toggle('is-offline',off&&!back);sb.classList.toggle('is-back',back)}
  for(const ta of document.querySelectorAll('.pane .composer textarea, #cv .cask textarea')){
    const p=ta.closest('.pane,.cnode');
    if(!p||p.querySelector(':scope > .csq, .composer > .csq'))continue;
    const tid=p.dataset.tid||p.dataset.ctid||'';
    ta.placeholder=off?'Offline — reconnect to ask…':(tid==='main'?'Ask anything…':'Ask a follow-up in this branch…');
  }
  if(typeof fitTop==='function')fitTop();
}
function offlineSyncChanged(pending){
  if(io.offline){
    syncOfflineUI();
    if(pending>0)setStatus(`${pending} offline edit${pending===1?'':'s'} pending`);
  }
  if($('#settingsPage').classList.contains('show'))renderSettingsPage();
}
async function initConnectors(){
  const srv=await findServer();
  io.sharing=shareConnector(srv?.sharing);
  if(srv){
    io.llm=serverLlm(srv);
    const useCache=!srv.demo;
    const cache=useCache?openLocalCache():null;
    io.cache=cache;
    const baseConvs=serverStore('convs','Saved');
    io.store=toldWindows(cache?cachedStore(baseConvs,cache,{offline:()=>!!io.offline,onSyncChange:offlineSyncChanged}):baseConvs);
    io.layout=cache?cachedLayout(serverLayout(),cache,{offline:()=>!!io.offline}):serverLayout();
    io.index=srv.search?Object.assign(serverStore('index'),{
      search:async(q,o={})=>{
        const p=new URLSearchParams({q});
        if(o.scope&&o.scope!=='all')p.set('scope',o.scope);
        if(o.cid)p.set('cid',o.cid);
        if(o.tid)p.set('tid',o.tid);
        if(o.folder)p.set('folder',o.folder);
        if(Array.isArray(o.cids)&&o.cids.length)p.set('cids',o.cids.join(','));
        if(o.limit)p.set('limit',String(o.limit));
        const j=await (await okOrThrow(await fetch('api/search?'+p))).json();
        return Array.isArray(j.results)?j.results:[];
      },
      docPages:async(cid,from,to)=>{
        const p=new URLSearchParams({from:String(from||1),to:String(to||from||1)});
        return await (await okOrThrow(await fetch(`api/doc-pages/${encodeURIComponent(cid)}?`+p))).json();
      },
    }):serverStore('index');
    io.cards=offlineCards(serverStore('cards','',{timeout:8000}));io.cards.onchange=cardsSyncChanged;
    io.files=cache?cachedFiles(serverFiles(srv),cache,{offline:()=>!!io.offline}):serverFiles(srv);
    io.skills=cache?cachedSimpleStore(serverStore('skills'),cache,'skills:all',{offline:()=>!!io.offline}):serverStore('skills');
    io.prompts=cache?cachedSimpleStore(serverStore('prompts'),cache,'prompts:all',{offline:()=>!!io.offline}):serverStore('prompts');
    io.shareSync=serverStore('share_sync');
    io.storage=serverStorage();
    if(cache&&io.store.flushDirty){
      const drain=()=>io.store.flushDirty(mergeOfflineConv).then((ok)=>{if(ok)loadList()}).catch(()=>{});
      drain();
      addEventListener('online',()=>{if(!io.offline&&io.store.pending())drain()});
      document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&!io.offline&&io.store.pending())drain()});
    }
    await Promise.all([io.llm.loadModels(),loadCustom()]);
    if(!srv.llm)showBanner(true,io.llm.why);
    return;
  }
  if(/^https?:$/.test(location.protocol))await offlineMode();else noServer();
}
// served over http(s) but the server can't be reached: cached conversations + flashcards from this browser's copy
const OFFLINE='You’re offline: the Digress server can’t be reached. Your flashcards still work (Review, in the sidebar); changes are sent once it’s back.';
async function offlineMode(){
  const cache=openLocalCache();
  io.cache=cache;
  const hasCached=await cache.hasData();
  offlineBack=false;
  io.offline=true;io.llm=noLlm(OFFLINE);
  io.store=toldWindows(cachedStore(serverStore('convs','Saved offline'),cache,{offline:()=>!!io.offline,onSyncChange:offlineSyncChanged}));
  io.layout=cachedLayout(serverLayout(),cache,{offline:()=>!!io.offline});
  io.index=memoryStore();
  io.cards=offlineCards(serverStore('cards','',{timeout:8000}));io.cards.onchange=()=>{cardsSyncChanged();if(io.offline)syncOfflineUI()};
  io.files=cachedFiles(serverFiles(),cache,{offline:()=>!!io.offline});
  io.skills=cachedSimpleStore(serverStore('skills'),cache,'skills:all',{offline:()=>!!io.offline});
  io.prompts=cachedSimpleStore(serverStore('prompts'),cache,'prompts:all',{offline:()=>!!io.offline});
  io.shareSync=memoryStore();
  io.storage=null;
  syncOfflineUI();
  toast(
    hasCached?'Offline — showing cached copy. Edits sync when back.':'Offline — flashcards still work from Review.',
    hasCached?[{label:'Storage',fn:()=>openSettingsPage('storage')},{label:'Dismiss',fn:()=>{}}]:[{label:'Dismiss',fn:()=>{}}],
    5000
  );
  const tryBack=async()=>{
    if(!await findServer())return;
    clearInterval(t);
    removeEventListener('online',tryBack);
    const hadPending=offlinePendingCount()>0;
    await Promise.all([
      io.cards.flush(),
      io.store.flushDirty?io.store.flushDirty(mergeOfflineConv):Promise.resolve(),
    ]);
    offlineBack=true;
    syncOfflineUI();
    toast(
      hadPending?'Back online — edits synced.':'Back online — reload to chat again.',
      [{label:'Reload',fn:reloadSafe},{label:'Dismiss',fn:()=>{}}],
      15000
    );
  };
  const t=setInterval(tryBack,15000);addEventListener('online',tryBack);
}
// opened without its server (e.g. the HTML file on its own): nothing is saved and there's no model
function noServer(){io.llm=noLlm(NO_SERVER);io.store=io.store||memoryStore();io.index=io.index||memoryStore();io.cards=io.cards||memoryStore();io.shareSync=io.shareSync||memoryStore();io.storage=null;io.files=noFiles;showBanner(true,NO_SERVER)}
const NO_SERVER='Digress needs its server: run `npm start` in the digress folder and open the address it prints.';

/* ---------- images (web/js/media.js) & @ references (web/js/refs.js) ---------- */
initMediaListeners();
initRefs();

/* ---------- flashcards (web/js/cards.js) ---------- */
const {
  CARDS, KS, loadCards, putCard, dropCard, cardsSyncChanged, syncCardsUI, cardsOn,
  inInbox, cardHeld, convInfo, cardsChoice, cardsAfterReply, makeCardsFor, suggestCard,
  openCards, closeCards, showQuote, matchQuote, renderCards, markCardButtons,
} = createCards();

/* ---------- modals & panels (web/js/modals.js) ---------- */
const {
  openActivity, closeActivity, openLimits, closeLimits, loadCustom, putSkill, skillLink, ownSys,
  syncSkillT, setConvSystem, closeSkillMenu, closePrompts, savePrompts,
  isDigressFile, convMarkdown, openExport, openSharedLinks, openPromoteBranch, checkSharedUpdates, refreshShareSync,
  importDigress, importShareHash,
  connModal, openConnections, closeConnections, syncPick, modelMenuAnchor, modelsOpen, closeModels, openModelMenu,
} = createModals();

/* ---------- full-screen library (web/js/library.js) ---------- */
const {
  openLibrary, closeLibrary, closeLibraryPeek, closeLibraryMenu, renderLibrary, syncLibraryUI,
} = createLibrary();

/* ---------- living Wiki (web/js/wiki.js) ---------- */
const {
  wikiPaneEl, renderWikiPane, updateWikiHeader, wikiChatPaneEl, renderWikiChatPane, updateWikiChatHeader,
  openWikiChatPane, openWikiPane, toggleWikiPane,
  selectWikiPage, syncWikiTopBtn, syncWikiTheme, keepWikiZoom, wikiBranches, wikiPagesList,
  wikiPageSnap, wikiPagesToc, wikiThreadStatus, wikiRefInfo, openWikiRef, foldBranchIntoWiki, editWikiPassage, undoWiki, redoWiki, revealWikiAnchor, flushWikiSpot, sampleWikiSpot, restoreWikiSpot, runWikiReadTool,
} = createWiki();

/* ---------- generation & branching (web/js/generation.js) ---------- */
const {
  buildContext, resolveContext, send, MODEL_FAM, titleModel, stopReply, resumeRuns,
  continueReply, retry, redoBlock, retryBlock, REDO_WHY, questionOf, redoKeep, editKeep,
  versionsOf, openVersions, useVersion, switchVersion, isDocMainAlt, threadModel, convHasMultiModels, turnNum, altKind, versionPills, redo, startMainOver, movedOn, joinable,
  versionAfter, versionWhere, replyMenuItems, openReplyMenu, closeReplyMenu, newFromDoc,
  startEdit, takeawayCuts, tkcutEl, goToTakeaway, goToTakeawaySource, bringBack,
  crossPageText, createBranch, deleteBranch, openThread, closeThread, toggleSwap, markReplies, restoreUnread, noteUnread, syncUnreadStore,
  toggleCollapse, isFocused, toggleFocus, unfocus, revealPane, revealAnchor, syncVisibleSource, revealMsg,
} = createGeneration();

/* ---------- markdown / math / mermaid (web/js/render.js) ---------- */
const {
  renderRich, renderMathText, openDetailsFor, hydrateRich, mermaidTheme, mermaidSrc, isMermaidOk, mmAct, openSide, closeSide, closeFloatPeek, floatVisible, setFloatVisible, syncFloatConv, widgetsIdle,
} = createRenderer();

/* anchors: wrap the highlighted text and add a numbered footnote marker after it */
function applyAnchors(root,m){
  const byDiag=new Map();
  for(const t of shownOn(m.id)){
    if(t.anchorDiagram){let arr=byDiag.get(t.anchorDiagram);if(!arr){arr=[];byDiag.set(t.anchorDiagram,arr)}arr.push(t)}
    else if(t.anchorText)wrapText(root,t.anchorText,t);
  }
  if(byDiag.size){
    const boxes=root.querySelectorAll('.wg-box,.wg-away');
    for(const [k,ts] of byDiag){
      const box=boxes[k-1];if(!box)continue;
      const old=box.querySelector(':scope>.wg-bchips');if(old)old.remove();
      const wrap=document.createElement('div');wrap.className='bchips wg-bchips';
      for(const t of ts)wrap.appendChild(makeBranchChip(t));
      box.appendChild(wrap);
    }
  }
}
// Anchor offset measurement (textWalker, nonWs, flatLen, charPos) lives in ./anchors.js.
function wrapText(root,needle,t,opts){
  const w=textWalker(root);
  let flat='',map=[],n;
  while((n=w.nextNode())){const s=n.nodeValue;for(let i=0;i<s.length;i++){if(/\s/.test(s[i]))continue;flat+=s[i];map.push([n,i])}}
  const maths=[...root.querySelectorAll('span.math')];
  const am=Array.isArray(t.anchorMath)&&t.anchorMath.length===2?t.anchorMath:null;
  let idx=-1,len=0;
  const ar=t.anchorRange;
  if(ar&&ar.e>ar.s&&ar.e<=flat.length){idx=ar.s;len=ar.e-ar.s}
  else if(!am){
    const nd=(needle||'').replace(/\s+/g,'');if(!nd)return;
    idx=flat.indexOf(nd);len=nd.length;
    if(idx<0){
      // Older branches only stored the passage's text, and some browsers include equation
      // symbols in it that aren't part of the visible text. Match the passage by its start
      // and end instead, allowing anything (e.g. math) in between.
      const lo=flat.toLowerCase(),ln=nd.toLowerCase();let st=-1,en=-1;
      for(let L=Math.min(40,ln.length);L>=6&&st<0;L--){const k=lo.indexOf(ln.slice(0,L));if(k>=0)st=k}
      if(st>=0)for(let L=Math.min(40,ln.length);L>=6&&en<0;L--){const k=lo.indexOf(ln.slice(-L),st);if(k>=0)en=k+L}
      if(st>=0&&en>st&&(en-st)<=ln.length*1.5+20){idx=st;len=en-st}
    }
  }
  const mathEls=[];
  if(am){
    for(let i=Math.max(0,am[0]);i<=Math.min(maths.length-1,am[1]);i++)mathEls.push(maths[i]);
  }
  const c=color(t);
  const marker=()=>{const s=document.createElement('sup');s.className='fn';s.dataset.tid=t.id;s.style.setProperty('--c',c);s.textContent=branchNum(t);s.title=`Open branch ${branchNum(t)}: ${t.title||''}`;return s};
  if(idx<0&&!mathEls.length){
    // passage couldn't be located: put the marker at the end of the reply
    if(opts&&opts.noMarker)return null;
    const last=root.lastElementChild||root;last.appendChild(marker());return null;
  }
  const key=am?`${idx}:${len}:${am[0]}-${am[1]}`:`${idx}:${len}`, shared=opts?.passages?.get(key);
  if(shared){
    if(!opts.noMarker){const next=marker();shared.tail.after(next);shared.tail=next}
    return shared.first;
  }
  let firstSpan=null,lastSpan=null;
  if(idx>=0&&len>0){
    const segs=new Map();
    for(let k=idx;k<idx+len;k++){const [node,off]=map[k];const s=segs.get(node);if(s){s.to=off+1}else segs.set(node,{from:off,to:off+1})}
    let first=true;
    for(const [node,{from,to}] of segs){
      if(!node.nodeValue.slice(from,to).trim())continue;
      const r=document.createRange();r.setStart(node,from);r.setEnd(node,to);
      const sp=document.createElement('span');sp.className='anchor';sp.dataset.tid=t.id;sp.style.setProperty('--c',c);
      sp.title='Open branch: '+(t.title||'');if(first){sp.dataset.first='1';first=false}
      try{r.surroundContents(sp);lastSpan=sp;if(!firstSpan)firstSpan=sp}catch(e){}
    }
  }
  if(!mathEls.length&&firstSpan&&lastSpan&&firstSpan!==lastSpan){
    for(const m of maths){
      if((firstSpan.compareDocumentPosition(m)&Node.DOCUMENT_POSITION_FOLLOWING)&&(m.compareDocumentPosition(lastSpan)&Node.DOCUMENT_POSITION_FOLLOWING))mathEls.push(m);
    }
  }
  let firstMath=null,lastMath=null;
  for(const m of mathEls){
    m.classList.add('anchor');
    m.dataset.tid=t.id;m.style.setProperty('--c',c);m.title='Open branch: '+(t.title||'');
    if(!firstMath)firstMath=m;
    lastMath=m;
  }
  const before=(a,b)=>!!(a.compareDocumentPosition(b)&Node.DOCUMENT_POSITION_FOLLOWING);
  const firstEl=firstSpan&&firstMath?(before(firstSpan,firstMath)?firstSpan:firstMath):(firstSpan||firstMath);
  const lastEl=lastSpan&&lastMath?(before(lastSpan,lastMath)?lastMath:lastSpan):(lastSpan||lastMath);
  if(firstEl&&!firstEl.dataset.first)firstEl.dataset.first='1';
  if(lastEl){
    let tail=lastEl;
    if(!opts?.noMarker){tail=marker();lastEl.after(tail)}
    opts?.passages?.set(key,{first:firstEl,tail});
  }
  return firstEl;
}

/* ---------- panes (web/js/panes.js) ---------- */
const PANES_MOD = createPanes();
const {
  msgKey, enableMsgCheckboxes, versionBarHtml, openUsage, closeUsage, buildFoot, makeBranchChip, branchChips, streamInto,
  webSources, queueStream, updateJump, markJumping, jumpScrollTo, jumpScrollBy, rememberSpot, autosize,
  updateComposer, getBranchTarget, setBranchTarget, clearBranchTarget, clearActiveBranchTarget, renderBranchTarget, jumpToBranchTarget, branchKeyAction, submitAsBranch, fitOrigin, originRO, updateHeader, syncConvMenus, altLine, sysScope,
  paneZoom, applyPaneZoom, editZoom, setPaneZoom, stepPaneZoom, stepPaneWidth, resetPaneWidth,
  captureScrollSpot, restoreScrollSpot, renderPane, refreshAnchorsFor, docInDock, placeDocPane, layout,
  wiresSoon, closeRailStack, draftOf, setDraft, restorePaneSpots, flushPaneSpots, flushLiveSpots,
} = PANES_MOD;

/* ---------- canvas view (web/js/canvas.js) ---------- */
const CANVAS_MOD = createCanvas();
const {
  cam, CW, kidsOf, cvState, descendants, applyCam, replyAct, statusDot,
  renderCanvas, fitCanvas, focusCard,
  clearHere, curPane, markCur, keyClose, contentScale, REGIONS,
  placeDocked, dockCard, restoreCard, canvasRevealSource, canvasAction,
  syncViewsUI, closeViews, setView, tabName, syncViewSeg, autosizeCask,
} = CANVAS_MOD;

/* ---------- branch ribbon mark ---------- */
function toggleBranchMark(tid){
  const t=T(tid);if(!t||!t.parent)return;
  t.marked=!t.marked;if(!t.marked)delete t.marked;
  if(conv.msgs[t.anchorMsg])conv.msgs[t.anchorMsg].ver++;
  renderPane(t.parent);updateHeader(tid);renderMap();
  if(conv.ui.view==='canvas')renderCanvas();
  setStatus(t.marked?'Branch marked':'Branch mark removed');save();
}

/* ---------- document mode (web/js/doc.js) ---------- */
const DOC_MOD = createDoc();
const {
  DOC_STARTERS, docView, docViewReady, docBlobCache, cacheDocBlob, destroyDoc, docPagesLabel, docBranches,
  loadScript, docThumbUrl, startDoc, docReady, docPaneEl, updateDocHeader, renderDocPane,
  buildPdfPages, refreshDocAnchors, openDocPane, scrollDocToPage, READ_LINE, flushDocSpot,
  sampleDocSpot, docSpotPending, docSpotStale, docSpotNow, putDocSpot, keepDocZoom, placeMark, markButton, closeMarkMenu, goToMark, renameDocMark, removeDocMark, docMarkDisplay, markLabel, goToPage, goToDocPart, goToEarlier, citeInfo,
  revealDocAnchor, linkPages, peekFolderRef, runDocTool, trailText,
  docReads, storeDocFile, addFilesToFolder, openDocModal, closeDocModal, docImgRef, docImgAlt, shotDiagram, shotDocRegion,
  docBoxText, docImageRec, ingestClip, clipBranchesOf, articleToMarkdown, openPdfFromBlob,
} = DOC_MOD;
const { openShareClip, closeShareClip } = createShareTarget();

/* ---------- search (web/js/search.js) ---------- */
const {
  IDX, idxTouch, idxWrite, idxDelete, openPalette, closePalette, STOP,
  clearHit, BACK, markBack, renderBack, goBack, searchFolder, searchSources, searchAllForRefs, getIndexedDocPages, openFolderHit,
} = createSearch();

/* ---------- keyboard shortcuts: one list, shown in a small panel in a corner ----------
   The panel has no backdrop and doesn't take focus, so the keys still work with it open (the row of a key you
   press lights up). ? toggles it (not while typing), Esc or ✕ closes it; ⇆ moves it to the other corner. On a
   phone it's a sheet at the bottom. Keys: Mod is ⌘ on a Mac, else Ctrl; `m` are KeyboardEvent codes it lights up
   for. README.md's table must list each of them (tests/test_keys_panel.py). */
const IS_MAC=/Mac|iPhone|iPad/.test(navigator.platform||navigator.userAgent);
const IS_IPAD=/iPad/.test(navigator.userAgent)||(/Mac/.test(navigator.platform||'')&&navigator.maxTouchPoints>1);   // iPadOS says it's a Mac
const KEYS=[
  ['Anywhere',[
    [['Mod+K'],'Search',['Mod+KeyK']],
    [['Mod+Shift+K'],'Branches popup',['Mod+Shift+KeyK']],
    [['Mod+Shift+L'],'Library',['Mod+Shift+KeyL']],
    [['Mod+B'],'Show or hide the sidebar',['Mod+KeyB']],
    [['Mod+U'],'Plan limits popup',['Mod+KeyU']],
    [[IS_IPAD?'Ctrl+.':'Mod+.'],'Zen: just the panes'+(IS_IPAD?' (on an iPad, ⌘. is taken by iPadOS)':''),['Mod+Period']],
    [["Mod+'"],'Canvas, or back to the panes',['Mod+Quote']],
    [["Mod+Shift+'"],'Switch Columns and Rows',['Mod+Shift+Quote']],
    [['Mod+\\'],'Collapse the pane you’re in, or expand it again',['Mod+Backslash']],
    [['Mod+Alt+\\'],'Collapse the other panes, or restore them',['Mod+Alt+Backslash']],
    [['Mod+Shift+\\'],'Close the pane you’re in (the toast can undo it)',['Mod+Shift+Backslash']],
    [['?'],'Show or hide this list',['Shift+Slash']],
  ]],
  ['In Columns and Rows',[
    [['Alt+1–9'],'Select an expanded pane in layout order, including offscreen panes',Array.from({length:9},(_,i)=>'Alt+Digit'+(i+1))],
    [['/'],'Start typing in the selected thread’s reply box',['Slash']],
    [['Esc'],'Leave the reply box and keep the draft',['Escape']],
  ]],
  ['Asking',[
    [['Enter'],'Send',['Enter']],
    [['Shift+Enter'],'A new line',['Shift+Enter']],
    [['Mod+Shift+Enter'],'Send as a side question (or toggle the side-question bar)',['Mod+Shift+Enter']],
    [['Esc'],'Close the question box; put back the panes “Collapse others” folded, as they were',['Escape']],
  ]],
  ['In search',[
    [['↑','↓','Enter'],'Pick and open a result',['ArrowUp','ArrowDown']],
    [['Mod+Enter'],'Open it, keep searching',['Mod+Enter']],
    [['Tab'],'Everywhere / this conversation / this pane',['Tab']],
  ]],
  ['Reviewing flashcards',[
    [['Space'],'Show the answer',['Space']],
    [['1','2','3','4'],'Again, Hard, Good, Easy',['Digit1','Digit2','Digit3','Digit4']],
    [['S'],'Skip: it comes back at the end',['KeyS']],
    [['O'],'Open where the card came from',['KeyO']],
    [['E'],'Edit the card',['KeyE']],
    [['F'],'Fix…: have the model check it',['KeyF']],
  ]],
  ['On the canvas',[
    [['Space'],'Read the selected card full screen (again or Esc: back)',[]],
    [['Mod+\\'],'Expand the selected card, or shrink it',[]],
    [['Mod+Alt+←','Mod+Alt+→'],'Dock it left or right',['Mod+Alt+ArrowLeft','Mod+Alt+ArrowRight']],
    [['Mod+Alt+↑','Mod+Alt+↓'],'Full screen; undock',['Mod+Alt+ArrowUp','Mod+Alt+ArrowDown']],
    [['Alt+scroll'],'Zoom one card',[]],
  ]],
  ['In the sidebar',[
    [['Mod+click'],'Open a conversation in a new window',[]],
  ]],
];
const KP={el:$('#keysPanel'),q:'',side:(()=>{try{return localStorage.getItem('sq:keysSide')||'right'}catch(e){return 'right'}})()};
const keyLabel=(k)=>k.split('+').map(p=>p==='Mod'?(IS_MAC?'⌘':'Ctrl'):p==='Ctrl'?(IS_MAC?'⌃':'Ctrl'):p==='Shift'?(IS_MAC?'⇧':'Shift'):p==='Alt'?(IS_MAC?'⌥':'Alt'):p).join(IS_MAC?'':'+');
function renderKeys(){
  const q=KP.q.trim().toLowerCase();
  const secs=KEYS.map(([sec,rows])=>[sec,rows.filter(([ks,what])=>!q||what.toLowerCase().includes(q)||sec.toLowerCase().includes(q)||ks.some(k=>keyLabel(k).toLowerCase().includes(q)))]).filter(x=>x[1].length);
  KP.el.querySelector('.kpbody').innerHTML=secs.length?secs.map(([sec,rows])=>`<div class="kpsec">${esc(sec)}</div>`+rows.map(([ks,what,m])=>`<div class="kprow" data-m="${esc(m.join(' '))}"><span class="kpk">${ks.map(k=>`<kbd>${esc(keyLabel(k))}</kbd>`).join('')}</span><span class="kpw">${esc(what)}</span></div>`).join('')).join(''):'<div class="kpnone">No shortcut matches.</div>';
}
function openKeys(){
  if(!KP.el.firstChild){
    KP.el.innerHTML=`<div class="kphead"><b>Keyboard shortcuts</b><span class="sp"></span><button class="ib" data-kp="side" title="Move to the other corner">${ic('swap')}</button><button class="ib" data-kp="close" title="Close (? or Esc)">${ic('x')}</button></div><input class="kpq" placeholder="Filter: pane, canvas, search…" aria-label="Filter shortcuts" autocomplete="off"><div class="kpbody"></div>`;
    const inp=KP.el.querySelector('.kpq');inp.addEventListener('input',()=>{KP.q=inp.value;renderKeys()});
    inp.addEventListener('keydown',e=>{if(e.key==='Escape'){e.stopPropagation();e.preventDefault();if(inp.value){inp.value='';KP.q='';renderKeys()}else{inp.blur()}}});
    KP.el.addEventListener('click',e=>{const b=e.target.closest('[data-kp]');if(!b)return;if(b.dataset.kp==='close')closeKeys();else{KP.side=KP.side==='right'?'left':'right';try{localStorage.setItem('sq:keysSide',KP.side)}catch(e){}KP.el.dataset.side=KP.side}});
    // on a phone: swipe the sheet down to put it away
    let y0=null;KP.el.addEventListener('touchstart',e=>{y0=e.target.closest('.kphead')?e.touches[0].clientY:null},{passive:true});
    KP.el.addEventListener('touchmove',e=>{if(y0!=null&&e.touches[0].clientY-y0>60){y0=null;closeKeys()}},{passive:true});
  }
  KP.el.dataset.side=KP.side;renderKeys();KP.el.classList.add('show');
}
function closeKeys(){KP.el.classList.remove('show')}
const keysOpen=()=>KP.el.classList.contains('show');
const typingIn=(t)=>t&&(t.isContentEditable||/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
document.addEventListener('keydown',e=>{
  if(e.key==='?'&&!e.metaKey&&!e.ctrlKey&&!e.altKey&&!typingIn(e.target)){e.preventDefault();keysOpen()?closeKeys():openKeys();return}
  if(!keysOpen())return;
  if(e.key==='Escape'&&!e.defaultPrevented&&!typingIn(e.target)&&!document.querySelector('.modal.show,.pal.show,#activity.show')){closeKeys();return}
  // light up the row of the key just pressed (it still does what it does)
  const code=[(e.metaKey||e.ctrlKey)&&'Mod',e.altKey&&'Alt',e.shiftKey&&'Shift',e.code].filter(Boolean).join('+');
  KP.el.querySelectorAll('.kprow').forEach(r=>{if(r.dataset.m.split(' ').includes(code)){r.classList.remove('hit');void r.offsetWidth;r.classList.add('hit')}});
},true);
document.addEventListener('click',e=>{if(e.target.closest('[data-keys]')){e.preventDefault();keysOpen()?closeKeys():openKeys()}});

/* ---------- sidebar (web/js/sidebar.js) ---------- */
const SIDEBAR_MOD = createSidebar();
const {
  renderTitle, brCount, closeBrList, toggleBrList, openBranchesPop, closeBranchesPop, updateBrPalFoot, syncBranchesBtn, renderMap,
  toggleTreeFold, treeAll, toggleBranchSort, toggleBranchDir, metaOf, renderConvList, toggleFolder,
  folderPrompt, folderMetaFor, folderHasSettings, editFolderPrompt, pickFilesForFolder, newChatIn, refileFolder, renameFolder, dropFolder, openFolderMenu,
  archiveConv, newFolderDialog, closeFolderMenu, trashLeft, isBlank,
  openNextAfter, discardBlank, trashConv, docFate, restoreConv, setConvFlag,
  toggleHidden, unhideAll, refreshAll, toggleBranchPin, unpinRemoteBranch, openPinnedBranch, openSavedMark,
} = SIDEBAR_MOD;

/* ---------- persistence, and the same conversation on several devices ----------
   Only a conversation's content is saved with it; its layout (open panes, sizes, view, zoom, canvas) is per
   device (saveLayout: api/layout). Each save says which version (rev) it started from. If another device saved
   in between, the server refuses and sends its copy, and this page merges the two (ThreadOps.merge in
   threads.js: nothing either side added is lost, and every message keeps what it saw) and saves that. If they
   can't be combined, this page's version is kept as a separate conversation. Coming back to the tab (catchUp)
   fetches whatever changed elsewhere, so switching devices finds everything where it was left. */
/* Each conversation owns its own save queue (saveJobs), so switching conversations during a slow write never
   drops pending edits or mixes revisions across conversations. A save that fails (no connection) stays pending
   and retries with backoff (2 s up to 30 s), and at once when the connection comes back or the tab is shown.
   Leaving a conversation with a failed save asks first (leaveOk), and beforeunload warns if any job failed. */
const emptySync={id:null,rev:0,base:null,sent:'',ui:'',uiSaving:0};
const saveJobs=new Map();
const LOCAL_MSG=['pending','ver','live','t0','toolNow','reconnecting'];   // per page, never saved
const plainMsg=(m)=>{const x={...m};for(const f of LOCAL_MSG)delete x[f];if(m.pending&&m.run)x.content=String(m.content||'').slice(0,m.runFrom||0);return x};
function serialize(c){const msgs={};for(const [k,m] of Object.entries(c.msgs))msgs[k]=plainMsg(m);return {...c,msgs}}
function contentOf(c){const {ui:_ui,rev:_rev,...rest}=serialize(c);return JSON.parse(JSON.stringify(rest))}
const contentKey=(x)=>JSON.stringify({...x,updated:0});
function jobOf(c,create=false){
  if(!c)return null;
  let j=saveJobs.get(c.id);
  if(!j&&create){
    const base=contentOf(c);
    j={id:c.id,conv:c,rev:c.rev||0,base,sent:c.rev?contentKey(base):'',ui:JSON.stringify(c.ui||{}),uiSaving:0,dirty:false,saving:false,failed:false,tries:0,timer:0,retryT:0,promise:null};
    saveJobs.set(c.id,j);
  }
  if(j)j.conv=c;
  return j;
}
const activeJob=()=>conv?jobOf(conv,true):null;
function maybePruneJob(j){if(j&&!j.saving&&!j.dirty&&!j.failed&&(!conv||conv.id!==j.id)&&saveJobs.get(j.id)===j)saveJobs.delete(j.id)}
function dropJob(id){const j=saveJobs.get(id);if(!j)return;clearTimeout(j.timer);clearTimeout(j.retryT);j.timer=0;j.retryT=0;j.dirty=false;j.failed=false;saveJobs.delete(id)}
function retryJob(j){clearTimeout(j.retryT);j.retryT=setTimeout(()=>{if(j.dirty&&j.conv&&saveJobs.get(j.id)===j){j.tries++;flushJob(j)}},Math.min(30000,2000*Math.pow(2,j.tries)))}
function saveSoon(){for(const j of [...saveJobs.values()])if(j.dirty&&j.conv&&!j.saving){clearTimeout(j.timer);clearTimeout(j.retryT);j.timer=0;j.retryT=0;flushJob(j)}}
addEventListener('online',saveSoon);
document.addEventListener('visibilitychange',saveSoon);   // hidden: don't wait the 0.7 s; shown again: retry now
addEventListener('pagehide',saveSoon);
/* Leaving (closing, reloading) while a change isn't saved yet, or couldn't be: the browser asks first. A save started
   at pagehide is too late (the browser drops a request made as the page goes, and the demo's store never gets to
   write), so the save starts here, before the dialog shows: on a server it usually lands while the dialog is up.
   The dialog's text is the browser's own and can't change; if the reader stays, a toast says when it's safe to close
   (leaveWatch). Not on iOS Safari, which doesn't reliably show this dialog. */
const unsaved=()=>[...saveJobs.values()].some(j=>j.conv&&(j.dirty||j.saving)&&!(j.dirty&&!j.saving&&isBlank(j.conv)));
let leaveT=0;
function leaveWatch(){clearTimeout(leaveT);leaveT=setTimeout(()=>{
  if([...saveJobs.values()].some(j=>j.failed&&j.dirty))return;   // it failed: the save's own message says so, and leaving still asks
  if(unsaved()){leaveWatch();return}
  toast('Saved. It’s safe to close or reload now.');setStatus('Saved');
},250)}
addEventListener('beforeunload',e=>{
  try{flushPaneSpots();flushDocSpot();flushWikiSpot()}catch(_){}
  if(!unsaved())return;
  saveSoon();e.preventDefault();e.returnValue='';leaveWatch();
});
function save(c=conv){if(!c)return;const j=jobOf(c,true);j.dirty=true;if(typeof IDX!=='undefined')idxTouch(c.id);clearTimeout(j.timer);j.timer=setTimeout(()=>flushJob(j),700)}
function syncReset(c){
  const j=jobOf(c,true),base=contentOf(c);
  j.rev=c.rev||0;j.base=base;j.sent=c.rev?contentKey(base):'';j.ui=JSON.stringify(c.ui||{});
  j.dirty=false;j.failed=false;j.tries=0;clearTimeout(j.timer);clearTimeout(j.retryT);j.timer=0;j.retryT=0;
}
function flushJob(j){
  if(!j||!j.dirty||!j.conv||saveJobs.get(j.id)!==j)return Promise.resolve();
  if(j.saving)return j.promise||Promise.resolve();
  if(isBlank(j.conv)){j.dirty=false;maybePruneJob(j);return Promise.resolve()}   // the one rule for "nothing to keep": a prompt or skills of its own count
  if(!io.store){clearTimeout(j.timer);j.timer=setTimeout(()=>flushJob(j),400);return Promise.resolve()}
  j.saving=true;
  j.promise=(async()=>{
    try{
      while(j.dirty&&j.conv&&saveJobs.get(j.id)===j){
        const c=j.conv;
        if(isBlank(c)){j.dirty=false;break}
        clearTimeout(j.timer);j.timer=0;j.dirty=false;
        let savedOk=true;
        try{
          const content=contentOf(c);
          const changed=contentKey(content)!==j.sent;
          if(changed){
            c.updated=content.updated=Date.now();
            savedOk=await saveContent(j,c,content);
            if(savedOk&&io.store.label&&c===conv)setStatus(io.store.label);
          }
          if(savedOk)await saveLayout(j,c);
          if(savedOk&&changed)await idxWrite(c,state.docState&&state.docState.key===c.id&&state.docState.loaded?state.docState.pages:null);
        }catch(e){
          console.warn('save failed',e);
          if(e&&e.code==='quota_exceeded'){if(c===conv)toast('Storage is full. Delete an old conversation.');break}
          // too large for the server (413): trying again won't help, so no retry loop; it stays unsaved (failed),
          // so leaving it asks first, and the next change tries again (deleting branches can bring it under)
          if(e&&e.status===413){j.dirty=true;j.failed=true;if(c===conv){if(!j.tooBig)toast('This conversation is too large to save (over 64 MB). Delete some branches, or move on to a new conversation; until then, changes here stay only in this window.');setStatus('Not saved: too large')}j.tooBig=true;break}
          if(c===conv&&!j.failed)toast('Couldn’t save just now. It keeps trying in the background.');
          j.dirty=true;j.failed=true;retryJob(j);
          if(c===conv)setStatus('Not saved yet: retrying');
          break;
        }
        if(!savedOk)break;
        if(!j.dirty&&j.failed){j.failed=false;j.tooBig=false;j.tries=0;clearTimeout(j.retryT);j.retryT=0;if(c===conv){setStatus('Saved');toast('Saved. All caught up.')}}
        if(convList.length||c===conv){
          const i=convList.findIndex(x=>x.id===c.id);const meta=metaOf(c);
          if(i>=0)convList[i]=meta;else if(c===conv)convList.unshift(meta);
          convList.sort((a,b)=>b.updated-a.updated);renderConvList();
        }
      }
    }finally{
      j.saving=false;j.promise=null;maybePruneJob(j);
    }
  })();
  return j.promise;
}
// -> true once saved. Merges and tries again when another device saved first.
async function saveContent(j,c,content){
  for(let tries=0;tries<4;tries++){
    const r=await io.store.save(c.id,content,j.rev||null,{base:j.base});
    if(r.offline){j.sent=contentKey(content);if(c===conv)setStatus('Saved offline');return true}
    if(r.rev){c.rev=r.rev;j.rev=r.rev;j.base=content;j.sent=contentKey(content);if(c===conv)showInUrl();return true}
    if(r.deleted){await deletedElsewhere(j,c,contentOf(c));return false}
    if(!r.current)throw new Error('unexpected answer from the store');
    // Use current live content on c so edits made while the save was in flight are never lost.
    const liveMine=contentOf(c);
    const next=await mergeRemote(j,c,r.current,liveMine);
    if(!next){j.dirty=true;return false}   // a reply here is still being written: saved once it's done
    if(contentKey(next)===j.sent)return true;   // nothing of ours left to add
    content=next;c.updated=content.updated=Math.max(Date.now(),content.updated||0);
  }
  throw new Error('This conversation kept changing on another device.');
}
// Merge `theirs` (the server's copy) into conversation c, whose content is `mine`. Returns c's content after,
// or null when it has to wait (see ThreadOps.merge: later). The page shows the result.
async function mergeRemote(j,c,theirs,mine){
  const t={...theirs};delete t.ui;
  const base=j.base;let res=null;
  if(base){
    try{res=ThreadOps.merge(base,mine,t,{newId:(k)=>(k==='t'?'b':'m')+rid()+rid().slice(0,3),keep:[...streaming.values()].filter(s=>s.conv===c).map(s=>s.mid)})}
    catch(e){if(e&&e.later)return null;if(!(e&&e.conflict))console.warn('merge failed',e);else console.info('not merged:',e.message)}
  }
  if(!res){
    const copy=await keepCopy(c,mine);
    if(!copy){
      j.dirty=true;j.failed=true;retryJob(j);
      if(c===conv)setStatus('Not saved yet: conflict copy failed');
      return null;
    }
    res={conv:JSON.parse(JSON.stringify(t))};
  }
  applyContent(c,res.conv);
  j.rev=theirs.rev||0;j.base=JSON.parse(JSON.stringify(t));delete j.base.rev;j.sent=contentKey(j.base);
  if(c===conv)refreshAfterSync();
  return contentOf(c);
}
// put merged content into the live conversation, keeping the objects of replies still being written here
function applyContent(c,next){
  const liveByMid=new Map();
  for(const [lockTid,s] of streaming)if(s.conv===c&&s.mid)liveByMid.set(s.mid,[lockTid,s]);
  const msgs={},freshReplies=[],detachedTids=[];
  for(const [id,x] of Object.entries(next.msgs||{})){
    const old=c.msgs[id];
    const liveEntry=old&&liveByMid.get(id);
    if(liveEntry){
      if(!old.run||(x.run&&x.run===old.run)){old.thread=x.thread;msgs[id]=old;continue}
      const [lockTid,s]=liveEntry;
      s.detached=true;s.ctrl.abort();
      if(streaming.get(lockTid)===s)streaming.delete(lockTid);
      detachedTids.push(lockTid);
    }
    if(old&&JSON.stringify(plainMsg(old))===JSON.stringify(x)){msgs[id]=old;continue}
    if(x.role==='assistant'&&!x.pending&&!x.run&&(!old||old.pending||old.run))freshReplies.push(x.thread);
    msgs[id]={...x,ver:((old&&old.ver)||0)+1};msgCache.delete(id);cvMsgCache.delete(id);
  }
  for(const id of Object.keys(c.msgs))if(!msgs[id]){for(const s of streaming.values())if(s.mid===id&&s.conv===c)stopReply(s);msgCache.delete(id);cvMsgCache.delete(id)}
  for(const k of Object.keys(c))if(!['id','ui','msgs','rev'].includes(k)&&!(k in next))delete c[k];
  for(const [k,v] of Object.entries(next))if(k!=='msgs'&&k!=='ui'&&k!=='rev')c[k]=v;
  c.msgs=msgs;
  for(const tid of freshReplies)noteUnread(c.id,tid);
  if(detachedTids.length){
    syncUnreadStore(c.id);
    if(c===conv){for(const tid of detachedTids)updateComposer(tid);markReplies()}
  }
  // flashcards drafted from messages that now sit in another thread follow them
  for(const card of CARDS.values()){
    if(card.conv!==c.id||!card.at)continue;const m=msgs[card.at.msg];
    if(m&&card.at.thread!==m.thread){if(card.thread===card.at.thread)card.thread=m.thread;card.at.thread=m.thread;putCard(card)}
  }
  if(c===conv)tabName();   // a rename on another device
}
// redraw the panes without losing where each was scrolled: Safari resets a pane's scroll to the top when the layout
// moves it (Chrome keeps it), so a pane that came back at the top is put back where it was
function keepPaneTops(f){
  const tops=[];for(const [tid,el] of paneEls){if(tid==='doc')continue;const pb=el.querySelector(':scope>.pb');if(pb&&pb.scrollTop>0)tops.push([el,pb,pb.scrollTop])}
  f();for(const [el,pb,t] of tops)if(el.isConnected&&pb.scrollTop===0)holdScroll(pb,t);
}
// put a pane's scroll back to `top`, and keep it there for a moment while the pane is still being laid out (content
// that renders a frame later, math, would otherwise leave it short: the first try is clamped to a shorter pane).
// Stops at once if the reader scrolls, touches, clicks or types.
function holdScroll(pb,top,ms=1000){
  pb.scrollTop=top;let last=pb.scrollTop;const end=performance.now()+ms;let stop=false;
  const quit=()=>{stop=true};const evs=['wheel','touchstart','pointerdown','keydown'];
  for(const t of evs)pb.addEventListener(t,quit,{passive:true,once:true});
  const tick=()=>{if(stop||performance.now()>end||!pb.isConnected){for(const t of evs)pb.removeEventListener(t,quit);return}
    const max=pb.scrollHeight-pb.clientHeight;
    if(pb.scrollTop>0&&Math.abs(pb.scrollTop-last)>24&&!(pb.scrollTop>=max-1&&pb.scrollTop<last)){for(const t of evs)pb.removeEventListener(t,quit);return}
    if(Math.abs(pb.scrollTop-top)>1&&max>=top-1){pb.scrollTop=top;last=pb.scrollTop}
    requestAnimationFrame(tick)};
  requestAnimationFrame(tick);
}
// redraw the open conversation after it changed underneath (layout stays as it is on this device)
function refreshAfterSync(){
  const ui=conv.ui,keep=x=>conv.threads[x]||(x==='doc'&&conv.doc)||x==='wiki'||x==='slot';
  ui.open=ui.open.filter(keep);if(!ui.open.length)ui.open=['main'];ui.collapsed=(ui.collapsed||[]).filter(keep);
  if(ui.swap&&!ui.open.includes(ui.swap))delete ui.swap;
  if(ui.open.includes('slot')&&ui.swap!=='slot')ui.open=ui.open.filter(x=>x!=='slot');
  for(const [tid,el] of paneEls)if(!ui.open.includes(tid)){el.remove();paneEls.delete(tid)}
  keepPaneTops(()=>{layout();for(const id of ui.open)if(id!=='doc'&&id!=='wiki'&&T(id))renderPane(id)});
  if(ui.open.includes('wiki'))renderWikiPane();else syncWikiTopBtn();
  renderTitle();renderMap();renderConvList();syncCardsUI();syncViewsUI();syncFloatConv();if(ui.view==='canvas')renderCanvas();
  placeMark();applyConvLlm();resumeRuns();
}
// this page's version, as its own conversation (when it couldn't be combined with another device's)
async function keepCopy(c,mine,why){
  const id='c'+Date.now().toString(36)+rid().slice(0,4),copy={...JSON.parse(JSON.stringify(mine)),id,title:(mine.title||'Conversation')+' (from this device)',titleKept:true,updated:Date.now(),ui:JSON.parse(JSON.stringify(c.ui||{}))};
  for(const m of Object.values(copy.msgs))delete m.run;
  try{
    await io.store.put(id,copy);
    convList.unshift(metaOf(copy));renderConvList();
    if(why!=='deleted')toast(`This conversation changed on another device in a way that couldn’t be combined with yours, so yours was kept as “${copy.title}”.`);
    return copy;
  }catch(e){
    console.warn('copy not saved',e);
    toast('This conversation changed on another device and your local copy could not be saved.');
    return null;
  }
}
async function deletedElsewhere(j,c,content){
  const base=j.base,added=!base||Object.keys(content.msgs).some(id=>!base.msgs[id]);
  const copy=added?await keepCopy(c,content,'deleted'):null;
  if(added&&!copy){
    j.dirty=true;j.failed=true;retryJob(j);
    if(c===conv)setStatus('Not saved yet: recovery copy failed');
    toast('This conversation was deleted on another device and your local copy could not be saved.');
    return;
  }
  dropJob(c.id);
  convList=convList.filter(x=>x.id!==c.id);
  if(c===conv)setConv(copy?JSON.parse(JSON.stringify(copy)):newConv());
  renderConvList();
  toast(copy?'This conversation was deleted on another device. What you added here was kept as a copy.':'This conversation was deleted on another device.');
}
// just this device's layout, now (the reading spot: ui.dspot), without a content save
function saveLayoutNow(){if(conv)saveLayout(jobOf(conv,true),conv)}
async function saveLayout(j,c){
  if(!io.layout||c!==conv||!c.rev)return;
  const k=JSON.stringify(c.ui);if(k===j.ui)return;
  j.ui=k;j.uiSaving++;   // set before it's sent, so a second change doesn't send it twice; uiSaving: still on its way
  try{await io.layout.put(c.id,c.ui)}catch(e){j.ui='';console.warn('layout not saved',e)}finally{j.uiSaving--}
}
// Back to this tab (or online again): whatever changed on other devices
let catching=null,lastCatch=0;
function catchUp(force){
  if(!conv||!io.store||!io.store.rev||document.visibilityState==='hidden')return Promise.resolve();
  if(catching){if(force)catchUp.again=true;return catching}
  if(!force&&Date.now()-lastCatch<1500)return Promise.resolve();
  lastCatch=Date.now();
  catching=(async()=>{
    try{
      loadList();
      const c=conv,j=saveJobs.get(c.id);if(!j||!j.rev)return;
      const rev=await io.store.rev(c.id);
      if(c!==conv)return;
      if(rev===null){await deletedElsewhere(j,c,contentOf(c));return}
      if(rev===j.rev)return;
      if(j.dirty||j.saving){await flushNow(c);return}   // saving finds the newer version and merges
      const cur=await io.store.get(c.id);if(!cur||c!==conv)return;
      const next=await mergeRemote(j,c,cur,contentOf(c));
      if(next&&contentKey(next)!==j.sent)save(c);
    }catch(e){console.warn('catching up failed',e)}
  })().finally(()=>{catching=null;if(catchUp.again){catchUp.again=false;catchUp(true)}});
  return catching;
}
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')catchUp()});
addEventListener('focus',()=>catchUp());
if(WINDOWS)WINDOWS.onmessage=e=>{const id=e.data&&e.data.conv;if(!id||!conv)return;
  if(id===conv.id)catchUp(true);else{clearTimeout(WINDOWS.t);WINDOWS.t=setTimeout(loadList,300)}};   // another window saved
addEventListener('online',()=>catchUp(true));
addEventListener('pageshow',e=>{if(e.persisted)catchUp(true)});
async function loadList(){
  await io.ready;
  try{
    const rows=await (io.store.listMeta?io.store.listMeta():io.store.list());
    convList=rows.map(({id,data})=>(data&&data._meta?{...data,id}:{...metaOf(data),id}));
    convList.sort((a,b)=>(b.updated||0)-(a.updated||0));SIDEBAR_MOD.convListLoaded=true;
  }catch(e){console.warn('list failed',e)}
  renderConvList();
}
// before leaving the open conversation: flush what's pending; if a save has failed (no connection), ask first
async function leaveOk(){
  await flushNow();
  const j=conv&&saveJobs.get(conv.id);
  if(!j||!j.dirty||!j.failed||!conv||isBlank(conv))return true;
  return new Promise(ok=>askConfirm('This change isn’t saved yet','The last change to this conversation couldn’t be saved (no connection?). It’s still trying. If you leave now, the change is lost.',()=>ok(true),{ok:'Leave anyway',cancel:'Stay',onCancel:()=>ok(false)}));
}
async function openConv(id,o={}){
  if(conv&&conv.id===id)return;
  await io.ready;
  if(!await leaveOk())return;
  // If we navigated away from `id` while its save queue was still draining, wait for it before reading from store.
  const pending=saveJobs.get(id);
  if(pending&&(pending.saving||pending.dirty)){
    clearTimeout(pending.timer);pending.timer=0;clearTimeout(pending.retryT);pending.retryT=0;
    if(pending.saving&&pending.promise)await pending.promise;
    if(!pending.saving&&pending.dirty)await flushJob(pending);
  }
  // If the pending write still failed or remains unsaved, reopen the in-memory copy instead of clobbering it with stale storage.
  if(pending&&saveJobs.get(id)===pending&&(pending.dirty||pending.failed||pending.saving)){
    if(conv&&conv.id===id)return;
    clearHit();
    setConv(pending.conv,{keepPending:true});
    if(pending.failed)setStatus('Not saved yet: retrying');
    if(conv.trashed)toast(`This conversation is in the trash: it’s deleted for good in ${trashLeft(conv)} day${trashLeft(conv)>1?'s':''}.`,{label:'Restore',fn:()=>restoreConv(id)});
    return;
  }
  let data=null;
  const layoutP=io.layout?io.layout.get(id).catch(()=>null):null;
  try{
    data=o.prefetched?await o.prefetched:await io.store.get(id);
  }catch(e){console.warn(e)}
  if(!data){toast('Couldn\'t open that conversation.');return}
  // this window's layout for it; the first time here, the one last used on another device or window
  if(io.layout){try{
    const lay=await layoutP;
    const d=(lay&&lay.devices)||{},key=await layoutKey();
    // none of this window's own: another window of this device as it is, or else the latest from another device, but
    // without what's sized for that screen (a desktop's 800px panes are wider than a phone)
    const pick=d[key]?[key,d[key]]:Object.entries(d).sort((a,b)=>(b[1].at||0)-(a[1].at||0)).sort((a,b)=>(b[0].startsWith(DEVICE)?1:0)-(a[0].startsWith(DEVICE)?1:0))[0];
    if(pick&&pick[1].ui)data.ui=pick[0].startsWith(DEVICE)?pick[1].ui:otherScreen(pick[1].ui);
  }catch(e){console.warn('layout not loaded',e)}}
  if(conv&&conv.id===id)return;
  clearHit();
  setConv(data,o);
  if(conv.trashed)toast(`This conversation is in the trash: it’s deleted for good in ${trashLeft(conv)} day${trashLeft(conv)>1?'s':''}.`,{label:'Restore',fn:()=>restoreConv(id)});
}
async function flushNow(c=conv){
  const j=c&&saveJobs.get(c.id);
  if(!j)return;
  clearTimeout(j.timer);j.timer=0;clearTimeout(j.retryT);j.retryT=0;
  if(j.saving&&j.promise)await Promise.race([j.promise,new Promise(ok=>setTimeout(ok,5000))]);
  if(!j.saving&&j.dirty)await Promise.race([flushJob(j),new Promise(ok=>setTimeout(ok,5000))]);
}
async function deleteConv(id){
  await io.ready;
  dropJob(id);
  if(conv&&conv.id===id)for(const s of [...streaming.values()])stopReply(s);
  // its document's file isn't deleted here: another conversation may use it. The server deletes files nothing uses.
  const dropK=!!(convInfo(id)||{}).dropCards;
  try{await io.store.remove(id)}catch(e){toast('Couldn\'t delete it.');return}
  if(dropK)for(const k of [...CARDS.values()].filter(k=>k.conv===id))await dropCard(k.id);
  idxDelete(id);
  convList=convList.filter(c=>c.id!==id);
  if(conv&&conv.id===id)await openNextAfter(id);else renderConvList();
}
function setConv(c,o={}){
  CANVAS_MOD.closeExplorer();
  const prev=conv;
  if(prev&&prev!==c){flushPaneSpots();flushDocSpot();flushWikiSpot()}   // the spots noted in the one being left: saved as its layout, before conv changes
  clearHere();closeCitePop();   // "You were here" belongs to this conversation's canvas visit
  for(const s of streaming.values()){s.detached=true;s.ctrl.abort()}streaming.clear();unread.clear();   // replies carry on on the server; back here, resumeRuns picks them up
  conv=c;
  state.shareSync=null;
  if(c&&c.id&&String(c.id).startsWith('cshare-'))refreshShareSync(c.id);
  if(prev&&prev!==c){
    const pj=saveJobs.get(prev.id);
    if(pj){
      if(pj.dirty&&!pj.saving&&!pj.failed&&!isBlank(prev)){clearTimeout(pj.timer);pj.timer=0;flushJob(pj)}
      else maybePruneJob(pj);
    }
  }
  const ui=conv.ui=conv.ui||{};
  ui.open=(ui.open||[]).filter(id=>conv.threads[id]||(id==='doc'&&conv.doc)||id==='wiki'||id==='wiki-chat'||id==='slot');   // main, document, or wiki may have been closed here
  if(ui.swap&&!ui.open.includes(ui.swap))delete ui.swap;
  if(ui.open.includes('slot')&&ui.swap!=='slot')ui.open=ui.open.filter(x=>x!=='slot');
  if(!ui.open.length)ui.open=conv.doc?['doc','main']:['main'];
  ui.collapsed=(ui.collapsed||[]).filter(id=>ui.open.includes(id));
  if(ui.focus){ui.collapsed=ui.open.filter(x=>x!==ui.focus);delete ui.focus}
  ui.layout=ui.layout==='rows'?'rows':'cols';ui.view=ui.view==='canvas'?'canvas':'panes';ui.sizes=ui.sizes||{};
  // after ui is complete: a document already loaded draws straight away, and its header reads ui.collapsed
  destroyDoc(state.docState);if(docView.obs)docView.obs.disconnect();state.docState=null;if(conv.doc)startDoc();
  for(const m of Object.values(conv.msgs)){m.ver=m.ver||0;if(m.pending){delete m.pending;if(!m.content)m.error='Interrupted.'}}
  msgCache.clear();cvMsgCache.clear();clearImgMemo();CANVAS_MOD.cvNodes.clear();$('#cv').querySelectorAll('.cnode').forEach(n=>n.remove());resetThreadIdx();   /* the old conversation's cards: renderCanvas would carry their scroll and unsent text over by thread id */
  for(const el of paneEls.values())el.remove();paneEls.clear();for(const g of gutEls.values())g.remove();gutEls.clear();
  CANVAS_MOD.camFitted=false;
  layout();renderTitle();renderMap();renderConvList();hidePop();syncCardsUI();syncWikiTopBtn();syncConvMenus();syncFloatConv();
  $('#stage').classList.toggle('canvas',ui.view==='canvas');if(ui.view==='canvas')renderCanvas();
  syncViewSeg();
  if(!o.keepPending)syncReset(conv);
  else jobOf(conv,true);
  closeViews();syncViewsUI();
  applyConvLlm();showInUrl();resumeRuns();syncSkillT();
  restorePaneSpots(o.atTop);
  restoreUnread();
}
// The address names the open conversation (#c=ID) once it's saved, so a window can be opened, reloaded or
// bookmarked straight to it. replaceState: switching conversations doesn't add Back steps.
const urlConv=()=>{const m=/^#c=([^&]+)/.exec(location.hash);try{return m?decodeURIComponent(m[1]):null}catch(e){return null}};
const urlParams=()=>{const h=location.hash.slice(1);return new URLSearchParams(h)};
function applyUrlTarget(params){
  if(!params||!conv)return;
  const wk=params.get('wiki');
  if(wk!==null){openWikiPane(wk||undefined);return}
  const tid=params.get('t');
  if(tid&&T(tid)){
    const mid=params.get('m')||'';
    openWikiRef(`#ref=t/${encodeURIComponent(tid)}${mid?`/m/${encodeURIComponent(mid)}`:''}`,false);
  }
}
let urlOn=false;   // not until startup has read the address (maybeOpenLatest)
function showInUrl(){
  if(!urlOn)return;
  const h=conv&&conv.rev?'#c='+encodeURIComponent(conv.id):'';
  if(location.hash!==h)try{history.replaceState(history.state,'',location.pathname+location.search+h)}catch(e){}
}
addEventListener('hashchange',()=>{const id=urlConv(),p=urlParams();if(!id)return;
  if(conv&&conv.id===id){applyUrlTarget(p);return}
  if(!convList.some(x=>x.id===id)){toast('That conversation isn’t here (it may have been deleted).');showInUrl();return}
  BACK.length=0;renderBack();openConv(id).then(()=>applyUrlTarget(p))});
function setStatus(s){const el=$('#status');el.textContent=s;el.style.visibility='';if(s)requestAnimationFrame(()=>{if(el.scrollWidth>el.clientWidth+1)el.style.visibility='hidden'});   // whole or not at all, never "Sa…"
clearTimeout(setStatus.t);setStatus.t=setTimeout(()=>el.textContent='',2500)}
// toast(text) shows a note for 3 s; toast(text,{label,fn}) adds a button and stays 6 s (the button hides it)
// act: one {label,fn} or a list of them, each a button after the message
function toast(s,act,ms){const el=$('#toast'),acts=act?[].concat(act):[];el.textContent=s;el.classList.toggle('act',acts.length>0);
  for(const a of acts){const b=document.createElement('button');b.className='tact';b.textContent=a.label;
    b.onclick=()=>{el.classList.remove('show');clearTimeout(toast.t);a.fn()};el.append(' · ',b)}
  el.classList.add('show');clearTimeout(toast.t);toast.t=setTimeout(()=>el.classList.remove('show'),ms??(acts.length?6000:3000))}

/* ---------- selection popover ---------- */
const pop=$('#pop'),popIn=$('#popIn');
const WIKI_EDIT_CHIPS=[
  ['Clarify','Make this passage clearer and more intuitive without losing precision.'],
  ['Tighten','Make this passage more concise and scannable.'],
  ['Add example','Add a concrete, illuminating example right here.'],
  ['Make visual','Add a crisp Mermaid diagram or visual breakdown to illustrate this.'],
];
function fillPopChips(wikiEdit){
  const box=$('#popChips');box.replaceChildren();
  const list=wikiEdit?WIKI_EDIT_CHIPS:quickList();
  list.forEach(([l,q])=>{
    const b=document.createElement('button');b.className='chip';b.textContent=l;b.dataset.q=q;
    b.title=(wikiEdit?'Tell the Wiki editor: ':'Opens a branch asking: ')+q;
    box.appendChild(b);
  });
}
function syncPopMode(){
  const pm=$('#popMode');if(!pm)return;
  const isWiki=!!(popState&&popState.wiki);
  pm.hidden=!isWiki;
  pop.classList.toggle('wiki-edit',!!(isWiki&&popState.wikiEdit));
  if(!isWiki){
    popIn.placeholder='Ask about this…';
    $('#popGo').title='Ask this in a new branch (Enter). Shift+Enter adds a new line.';
    fillPopChips(false);
    return;
  }
  const ed=!!popState.wikiEdit;
  pm.innerHTML=`<button type="button" class="pmode-b${ed?'':' on'}" data-pmode="branch">${ic('branch')}<span>Ask branch</span></button><button type="button" class="pmode-b${ed?' on':''}" data-pmode="edit">${ic('sparkle')}<span>Edit Wiki</span></button>`;
  popIn.placeholder=ed?'How should the Wiki editor change this passage…':'Ask about this Wiki passage…';
  $('#popGo').title=ed?'Send edit instruction to the Wiki editor (Enter)':'Ask this in a new branch (Enter). Shift+Enter adds a new line.';
  $('#popHint').textContent=ed
    ?'Sends this exact passage to the Wiki editor — compare changes, Undo/Redo, or Keep right on the page.'
    :'Opens a side branch grounded in this Wiki page (with read-only tools to check main & branches).';
  fillPopChips(ed);
}
function openWikiSelPop(pageId,text,mode,rect){
  if(!conv||!conv.wiki||!conv.wiki.pages||!conv.wiki.pages[pageId])return;
  const pTitle=conv.wiki.pages[pageId].title||pageId;
  const clean=String(text||'').replace(/\s+/g,' ').trim().slice(0,1500);
  if(!clean)return;
  popState={wiki:true,wikiPage:pageId,wikiTitle:pTitle,wikiEdit:mode==='edit',text:clean,range:null};
  renderMathText($('#popQ'),clean,{});
  popIn.value='';popIn.style.height='';
  pop.style.setProperty('--c',PALETTE[conv.nextColor%PALETTE.length]);
  syncPopMode();
  showPopAt(rect||{left:innerWidth/2-180,top:180,right:innerWidth/2+180,bottom:200,width:360,height:20});
  if(!matchMedia('(hover:none)').matches)popIn.focus();
}
$('#popMode').addEventListener('click',e=>{
  const b=e.target.closest('[data-pmode]');if(!b||!popState||!popState.wiki)return;
  popState.wikiEdit=b.dataset.pmode==='edit';
  syncPopMode();
  popIn.focus();
});
fillPopChips(false);
$('#popGo').innerHTML=ic('send');
$('#popRef').innerHTML=ic('at');
$('#popRef').addEventListener('click',e=>{e.preventDefault();e.stopPropagation();openRefPopFromButton(POP_REF_TID,e.currentTarget,popIn)});
let cvTook=false;   // the current press was taken by a canvas drag (see cvTake)
function checkSelection(){
  if(cvTook)return;   // the press was a canvas drag (pan, move, resize): whatever it swept over isn't a highlight
  const sel=window.getSelection();
  if(!sel||sel.isCollapsed||!sel.rangeCount)return;
  const elOf=n=>n&&(n.nodeType===1?n:n.parentElement);
  const rng=sel.getRangeAt(0);
  let raw=sel.toString().trim();
  // a PDF passage that runs on to the next page(s): each page has its own text layer. Its text is taken from
  // the text layers only, not the page numbers and buttons between them
  const tl1=conv.doc&&elOf(rng.startContainer)&&elOf(rng.startContainer).closest('.textLayer'),tl2=conv.doc&&elOf(rng.endContainer)&&elOf(rng.endContainer).closest('.textLayer');
  const p1=tl1&&+tl1.closest('.dpage').dataset.page,p2=tl2&&+tl2.closest('.dpage').dataset.page;
  const across=!!(tl1&&tl2&&p2>p1&&tl1.closest('.pane')===tl2.closest('.pane'));
  const cross=across&&crossPageText(rng,tl1,p1,p2);
  if(across&&!cross)return;   // nothing of it sits on the pages' text (it was all header, footer or out of place)
  if(cross)raw=cross.text;
  const d1=conv.doc&&elOf(sel.anchorNode)&&elOf(sel.anchorNode).closest('.textLayer,.docbody');
  const d2=conv.doc&&elOf(sel.focusNode)&&elOf(sel.focusNode).closest('.textLayer,.docbody');
  const w1=!across&&!(d1&&d1===d2)&&elOf(sel.anchorNode)&&elOf(sel.anchorNode).closest('.wk-md');
  const w2=w1&&elOf(sel.focusNode)&&elOf(sel.focusNode).closest('.wk-md');
  const b1=!across&&!(d1&&d1===d2)&&!(w1&&w1===w2)&&elOf(sel.anchorNode)&&elOf(sel.anchorNode).closest('.msg.assistant .body');
  const b2=b1&&elOf(sel.focusNode)&&elOf(sel.focusNode).closest('.msg.assistant .body');
  const root=across?null:(d1&&d1===d2?d1:(w1&&w1===w2?w1:(b1&&b1===b2?b1:null)));
  if(!across&&!root)return;
  let mid=null;
  if(b1){mid=b1.closest('.msg').dataset.mid;const m=conv.msgs[mid];if(!m||m.pending)return;}
  const info=root&&!root.classList.contains('textLayer')?selectionInfo(root,rng):{raw:null,math:null};
  if(info.raw!=null)raw=info.raw;
  const txt=raw.replace(/\s+/g,' ');if(txt.length<2)return;
  if(across){
    const {s,e1,s2,e2}=cross;
    popState={doc:true,page:p1-1,text:txt.slice(0,1500),range:s>=0&&e1>s?{s,e:e1}:null,end:e2>s2?{page:p2-1,e:e2,...(s2>0?{s:s2}:{})}:null};
  }else if(d1&&d1===d2){
    const page=d1.classList.contains('textLayer')?(+d1.closest('.dpage').dataset.page-1):0;
    const s=charPos(d1,rng.startContainer,rng.startOffset),e2=charPos(d1,rng.endContainer,rng.endOffset);
    popState={doc:true,page,text:txt.slice(0,1500),range:s>=0&&(e2>s||(info.math&&e2>=s))?{s,e:e2}:null,math:info.math};
  }else if(w1&&w1===w2){
    const pageId=w1.dataset.wikipage||'';
    const pTitle=(conv.wiki&&conv.wiki.pages&&conv.wiki.pages[pageId]&&conv.wiki.pages[pageId].title)||pageId||'Wiki';
    const s=charPos(w1,rng.startContainer,rng.startOffset),e2=charPos(w1,rng.endContainer,rng.endOffset);
    popState={wiki:true,wikiPage:pageId,wikiTitle:pTitle,text:txt.slice(0,1500),range:s>=0&&(e2>s||(info.math&&e2>=s))?{s,e:e2}:null,math:info.math};
  }else{
    const s=charPos(b1,rng.startContainer,rng.startOffset),e2=charPos(b1,rng.endContainer,rng.endOffset);
    popState={mid,text:txt.slice(0,1500),range:s>=0&&(e2>s||(info.math&&e2>=s))?{s,e:e2}:null,math:info.math};
  }
  renderMathText($('#popQ'),raw.slice(0,1500),popState.doc?{mathDefs:conv.doc?.mathDefinitions}:{});$('#popHint').textContent='Opens a side branch. The AI sees the whole conversation so far, with this passage marked as your focus.';popIn.value='';popIn.style.height='';
  pop.style.setProperty('--c',PALETTE[conv.nextColor%PALETTE.length]);
  syncPopMode();
  const r=sel.getRangeAt(0).getBoundingClientRect();
  showPopAt(r);
}
function showPopAt(r){
  if(!popState||!popState.wiki){const pm=$('#popMode');if(pm)pm.hidden=true;pop.classList.remove('wiki-edit');if($('#popChips').firstElementChild&&$('#popChips').firstElementChild.dataset.q===WIKI_EDIT_CHIPS[0][1])fillPopChips(false)}
  pop.classList.add('show');$('#popQ').scrollTop=0;
  const pw=pop.offsetWidth,ph=pop.offsetHeight;
  let left=Math.min(Math.max(8,r.left+r.width/2-pw/2),innerWidth-pw-8);
  let top=r.bottom+10;if(top+ph>innerHeight-8)top=Math.max(8,r.top-ph-10);
  pop.style.left=left+'px';pop.style.top=Math.max(8,top)+'px';
}
// the same popover, for a snip or a whole page: shows the image the AI will get
function openImagePop(pageNo,reg,anchorEl){
  const whole=isWholePage(reg),txt=whole?'':regionText(pageNo,reg);
  const label=whole?`Page ${pageNo}`:`Snip from p. ${pageNo}`+(txt?`: ${trunc(txt,60)}`:'');
  popState={doc:true,page:pageNo-1,region:reg,regionText:txt,text:label};
  const q=$('#popQ');q.innerHTML='<img class="pimg" alt=""><div class="pimgcap"></div>';q.querySelector('.pimgcap').textContent=whole?`The whole of page ${pageNo}`:`From page ${pageNo}`+(txt?` · “${trunc(txt,80)}”`:'');
  const im=q.querySelector('img');im.alt=label;
  $('#popHint').textContent='Opens a side branch. The AI gets this image along with the conversation so far.';
  popIn.value='';popIn.style.height='';
  pop.style.setProperty('--c',PALETTE[conv.nextColor%PALETTE.length]);
  imageURL({region:{page:pageNo,...reg}}).then(u=>{im.src=u;if(pop.classList.contains('show'))requestAnimationFrame(()=>showPopAt(anchorEl.getBoundingClientRect()))}).catch(e=>{q.querySelector('.pimgcap').textContent='The image couldn’t be drawn: '+((e&&e.message)||e)});
  showPopAt(anchorEl.getBoundingClientRect());
  if(!matchMedia('(hover:none)').matches)popIn.focus();
}
// the same popover, for an image in a text document (all of it, or a box on it). The image is fetched and kept
// with the conversation first (docImageRec), so what's shown is exactly what the AI will get
function openDocImgPop(w,reg,anchorEl){
  const whole=isWholePage(reg),alt=docImgAlt(w);
  const label=(whole?'Image':'Snip of an image')+(alt?`: ${trunc(alt,60)}`:'');
  const st=popState={doc:true,page:0,image:{key:w.dataset.key,n:+w.dataset.n,offset:charPos(w.closest('.docbody'),w,0),...reg},text:label};
  const q=$('#popQ');q.innerHTML='<img class="pimg" alt=""><div class="pimgcap"></div>';const cap=q.querySelector('.pimgcap');
  cap.textContent=(whole?'The whole image':'Part of the image')+(alt?` · “${trunc(alt,80)}”`:'');
  const im=q.querySelector('img');im.alt=label;
  $('#popHint').textContent='Opens a side branch. The AI gets this image along with the conversation so far.';
  popIn.value='';popIn.style.height='';
  pop.style.setProperty('--c',PALETTE[conv.nextColor%PALETTE.length]);
  st.imgP=docImageRec(w).then(rec=>imageURL(cropRef(rec,reg))).then(u=>{im.src=u;if(popState===st)requestAnimationFrame(()=>showPopAt(anchorEl.getBoundingClientRect()))});
  st.imgP.catch(e=>{cap.textContent='The image couldn’t be loaded: '+((e&&e.message)||e)});
  showPopAt(anchorEl.getBoundingClientRect());
  if(!matchMedia('(hover:none)').matches)popIn.focus();
}
// …and for any other box on a text document: a picture of that part, with the text found inside it
function openDocShotPop(body,r,anchorEl){
  const b=body.getBoundingClientRect(),found=docBoxText(body,b.left+r.x,b.top+r.y,b.left+r.x+r.w,b.top+r.y+r.h);
  const label='Snip of the document'+(found.text?`: ${trunc(found.text,60)}`:'');
  const st=popState={doc:true,page:0,shot:true,regionText:found.text,range:found.range,near:found.near,box:captureSnipBox(body,r,!found.range),text:label};
  const q=$('#popQ');q.innerHTML='<img class="pimg" alt=""><div class="pimgcap"></div>';const cap=q.querySelector('.pimgcap');
  cap.textContent='From the document'+(found.text?` · “${trunc(found.text,80)}”`:'');
  const im=q.querySelector('img');im.alt=label;
  $('#popHint').textContent='Opens a side branch. The AI gets this image along with the conversation so far.';
  popIn.value='';popIn.style.height='';
  pop.style.setProperty('--c',PALETTE[conv.nextColor%PALETTE.length]);
  st.imgP=shotDocRegion(body,r).then(shot=>{st.shotImg=shot;im.src=URL.createObjectURL(shot.blob);if(popState===st)requestAnimationFrame(()=>showPopAt(anchorEl.getBoundingClientRect()))});
  st.imgP.catch(e=>{cap.textContent='The picture couldn’t be made: '+((e&&e.message)||e)});
  showPopAt(anchorEl.getBoundingClientRect());
  if(!matchMedia('(hover:none)').matches)popIn.focus();
}
function openDiagramPop(box,button){
  const stage=box.querySelector('.wg-stage'),diagram=Number(box.dataset.diagram);
  const values=[...stage.querySelectorAll('input,select')].filter(el=>el.getClientRects().length && (el.type!=='radio'||el.checked)).map(el=>{
    const label=el.getAttribute('aria-label')||el.closest('label')?.innerText||el.dataset.input||el.type;
    return label.trim()+': '+(el.type==='checkbox'?el.checked:el.value);
  });
  hidePop();
  const st=popState={cid:conv.id,mid:box.dataset.sourceMid,diagram,diagramEdits:conv.msgs[box.dataset.sourceMid].diagramEdits && {...conv.msgs[box.dataset.sourceMid].diagramEdits},text:'Interactive diagram '+diagram,shot:true,
    regionText:[stage.innerText.trim(),...values].filter(Boolean).join('\n').slice(0,2500)};
  const rect=button.getBoundingClientRect(),q=$('#popQ');
  q.innerHTML='<div class="pimgcap">View when you asked · <button type="button" class="tb">Remove snapshot</button></div><img class="pimg" alt="View when you asked">';
  const im=q.querySelector('img');
  q.querySelector('button').onclick=()=>{
    st.shot=false;st.regionText='';q.textContent=st.text;
    $('#popHint').textContent='Ask about this diagram in general.';
  };
  $('#popHint').textContent='This branch includes the diagram as it looks now.';
  popIn.value='';popIn.style.height='';pop.style.setProperty('--c',PALETTE[conv.nextColor%PALETTE.length]);
  st.imgP=shotDiagram(box).then(shot=>{
    if(popState!==st||!st.shot)return;
    st.shotImg=shot;st.preview=URL.createObjectURL(shot.blob);im.src=st.preview;
    im.onload=()=>{if(popState===st&&st.shot)showPopAt(rect)};
  }).catch(()=>{
    if(popState!==st||!st.shot)return;
    im.hidden=true;
    $('#popHint').textContent='The snapshot could not be drawn. Remove it to ask about the diagram in general.';
  });
  showPopAt(rect);
  if(!matchMedia('(hover:none)').matches)popIn.focus();
}
function hidePop(){if(popState?.preview)URL.revokeObjectURL(popState.preview);takePendingRefs(POP_REF_TID);closeRefPop();pop.classList.remove('show');popState=null;document.querySelectorAll('.snipbox').forEach(b=>b.remove())}
async function popSubmit(q,chip){
  if(!popState)return;const st=popState,{mid,text,range,doc,page,region,regionText:rt,image,imgP,shot,near}=st;
  if(st.diagram){
    if(st.sending)return;
    st.sending=true;
    try{
      if(st.shot)await imgP;
      if(popState!==st||conv?.id!==st.cid||!conv.msgs[mid])return;
      if(st.shot&&!st.shotImg)return;
      const kept=st.shot?(await storeImages([st.shotImg]))[0]:null;
      if(popState!==st||conv?.id!==st.cid||!conv.msgs[mid])return;
      const refs=takePendingRefs(POP_REF_TID);
      hidePop();createBranch(mid,text,q||'',null,null,null,{diagram:st.diagram,diagramEdits:st.diagramEdits,shot:st.shot?kept:null,regionText:st.regionText},null,refs);
    }catch(e){toast('Could not save the diagram snapshot: '+e.message)}finally{st.sending=false}
    return;
  }
  if(imgP){try{await imgP}catch(e){toast('That image couldn’t be loaded, so there’s nothing to ask about yet. '+((e&&e.message)||''));return}}
  const refs=takePendingRefs(POP_REF_TID);
  hidePop();window.getSelection().removeAllRanges();
  let kept=null;   // a picture of part of a text document is kept as a file (it can't be drawn again: the text re-wraps)
  if(shot){try{[kept]=await storeImages([st.shotImg])}catch(e){toast('The picture couldn’t be saved: '+((e&&e.message)||e));return}}
  if(st.wiki){
    if(st.wikiEdit){
      const instr=(q||'').trim();
      if(!instr){toast('Type how you want the Wiki editor to change this passage (or pick a chip).');return}
      editWikiPassage(st.wikiPage,text,instr);
      return;
    }
    createBranch('WIKI',text,q||'',q&&chip?trunc(mathPlain(text),40):null,range,0,{wikiPage:st.wikiPage,wikiTitle:st.wikiTitle,wikiSnap:wikiPageSnap(st.wikiPage),wikiToc:wikiPagesToc(conv,st.wikiPage),...(st.math?{math:st.math}:{})},null,refs);
    return;
  }
  createBranch(doc?'DOC':mid,text,q||'',q&&chip?trunc(mathPlain(text),40):null,range,page,region?{region,regionText:rt}:image?{image}:shot?{shot:kept,regionText:rt,near,box:st.box}:st.end&&range?{end:st.end}:st.math?{math:st.math}:null,null,refs);
}
popIn.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();popSubmit(popIn.value.trim())}else if(e.key==='Escape'){hidePop()}});
popIn.addEventListener('input',()=>{
  popIn.style.height='auto';popIn.style.height=Math.min(popIn.scrollHeight+2,200)+'px';
  // keep the whole popup on screen as it grows
  const r=pop.getBoundingClientRect();if(r.bottom>innerHeight-8)pop.style.top=Math.max(8,innerHeight-8-r.height)+'px';
});
$('#popGo').addEventListener('click',()=>popSubmit(popIn.value.trim()));
$('#popChips').addEventListener('click',e=>{const b=e.target.closest('[data-q]');if(b)popSubmit(b.dataset.q,true)});
const inRefPop=(t)=>!!(t&&t.closest&&(t.closest('#refPop')||t.closest('.dg-side.dg-peek')));
document.addEventListener('mouseup',e=>{if(pop.contains(e.target)||inRefPop(e.target))return;setTimeout(checkSelection,0)});
let mouseHeld=false,selT=0;
document.addEventListener('mousedown',()=>{mouseHeld=true},true);document.addEventListener('mouseup',()=>{mouseHeld=false},true);
document.addEventListener('selectionchange',()=>{
  if(mouseHeld||pop.contains(document.activeElement)||inRefPop(document.activeElement))return;
  clearTimeout(selT);selT=setTimeout(()=>{if(!mouseHeld&&!pop.classList.contains('show'))checkSelection()},450);
});
document.addEventListener('mousedown',e=>{if(!pop.contains(e.target)&&!inRefPop(e.target))hidePop()});
// Focus the scrollable body so native reading keys work. focusin updates the current-pane outline.
function focusReadingPane(pane){
  const body=pane.querySelector(':scope > .pb');
  body.tabIndex=-1;
  if(document.activeElement!==body)body.focus({preventScroll:true});
  else{CANVAS_MOD.lastPane={cid:conv.id,tid:pane.dataset.tid};markCur()} // wheel may have selected another pane
}
function paneReadingKey(e){
  if(!conv||conv.ui.view==='canvas'||e.defaultPrevented||e.isComposing||e.metaKey||e.ctrlKey||e.shiftKey)return false;
  const paneSelector='#panes > .pane[data-tid]:not(.rail)';
  let pane,reply;
  if(e.altKey){
    // macOS Option can put a symbol in key. code identifies the physical number key.
    if(!/^Digit[1-9]$/.test(e.code)||typingIn(e.target)||e.getModifierState('AltGraph'))return false;
    pane=document.querySelectorAll(paneSelector)[Number(e.code.slice(-1))-1];
  }else if(e.key==='/'&&!typingIn(e.target)){
    const cur=e.target.closest(paneSelector)||paneEls.get(curPane());
    if(cur&&!cur.classList.contains('rail'))reply=cur.querySelector('.composer textarea:enabled');
  }else if(e.key==='Escape'&&e.target.matches('.composer textarea')){
    const cur=e.target.closest(paneSelector);
    if(cur&&clearBranchTarget(cur.dataset.tid,{focus:true})){e.preventDefault();return true}
    pane=cur;
  }
  if(!pane&&!reply)return false;
  if(document.querySelector('.modal.show,.pal.show,[role="dialog"].show,[role="dialog"].open,[role="menu"].open,.brpop,.rspop,.sec-pop.open,.lightbox,#pop.show'))return false;
  e.preventDefault();
  if(reply)reply.focus({preventScroll:true});
  else{
    focusReadingPane(pane);
    if(e.altKey)pane.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
  }
  return true;
}
document.addEventListener('keydown',e=>{
  if(paneReadingKey(e))return;
  if(e.key==='Tab'&&pop.classList.contains('show')&&document.activeElement!==popIn){e.preventDefault();popIn.focus();return}
  if(conv&&conv.ui.view==='canvas'&&!e.target.closest('input,textarea,select,[contenteditable="true"]')&&!$('#pal').classList.contains('show')&&!pop.classList.contains('show')&&!$('#libraryPage').classList.contains('show')){
    const S=cvState(),tid=S.sel,isD=tid&&S.dock&&S.dock[tid];
    if(tid&&(e.ctrlKey||e.metaKey)&&e.altKey&&/^Arrow/.test(e.key)){
      e.preventDefault();
      if(e.key==='ArrowLeft')dockCard(tid,REGIONS.left);else if(e.key==='ArrowRight')dockCard(tid,REGIONS.right);else if(e.key==='ArrowUp')dockCard(tid,REGIONS.fill);else if(isD)restoreCard(tid);
      return;
    }
    if(tid&&e.key===' '){e.preventDefault();if(isD)restoreCard(tid);else dockCard(tid,REGIONS.fill);return}
    if(isD&&(e.key==='Escape'||e.key==='ArrowDown')){e.preventDefault();restoreCard(tid);return}
  }
  if(e.key==='Escape'){
    if(closeFolderMenu())return;
    if(closeLibraryMenu())return;
    if($('#settingsPage').classList.contains('show')&&!$('#modal').classList.contains('show')&&!connModal.classList.contains('show')){closeSettingsPage();return}
    if(document.querySelector('.lightbox'))return;
    if($('#libraryPage').classList.contains('show')&&!e.defaultPrevented&&!$('#modal').classList.contains('show')&&!$('#docModal').classList.contains('show')&&!$('#pal').classList.contains('show')&&!$('#cardsModal').classList.contains('show')&&!$('#limitsModal').classList.contains('show')&&!$('#activity').classList.contains('show')&&!$('#promptsPage').classList.contains('show')){if(!closeLibraryPeek())closeLibrary();return}
    if($('#guide').classList.contains('open')){closeGuide();return}
    if(pop.classList.contains('show')){hidePop();return}
    if(conv.ui.view==='panes'&&conv.ui.open.some(isFocused)){unfocus();layout();save()}
  }
});
document.addEventListener('keyup',e=>{if(e.shiftKey&&/Arrow/.test(e.key))checkSelection()});

/* ---------- global clicks ---------- */
document.addEventListener('click',e=>{
  if(SIDEBAR_MOD.brPop&&!e.target.closest('.brpop')&&!e.target.closest('[data-brlist]'))closeBrList();
  const brl=e.target.closest('[data-brlist]');if(brl){e.stopPropagation();toggleBrList(brl.dataset.brlist,brl);return}
  const delb=e.target.closest('[data-delb]');
  if(delb){e.stopPropagation();confirmDeleteBranch(delb.dataset.delb);return}
  const uref=e.target.closest('a.uref');
  if(uref&&uref.dataset.rcid){
    if(e.metaKey||e.ctrlKey||e.shiftKey||e.button===1)return;
    e.preventDefault();
    peekFolderRef({cid:uref.dataset.rcid,kind:uref.dataset.rkind||'',p:+(uref.dataset.rp||0),wiki:uref.dataset.rwiki||'',tid:uref.dataset.rtid||'',mid:uref.dataset.rmid||'',q:uref.dataset.rq||''},uref);
    return;
  }
  const pref=e.target.closest('a.pref');
  if(pref){
    if(pref.dataset.fcid){
      if(e.metaKey||e.ctrlKey||e.shiftKey||e.button===1)return;   // let the browser open #c=<id> in a new window
      e.preventDefault();
      peekFolderRef({cid:pref.dataset.fcid,p:+(pref.dataset.fp||0),wiki:pref.dataset.fwiki||'',tid:pref.dataset.ftid||'',mid:pref.dataset.fmid||'',q:pref.dataset.fq||''},pref);
      return;
    }
    e.preventDefault();
    clickCite(pref);
    return;
  }
  if(state.hitSticky&&e.target.closest('.docpane')&&window.getSelection().isCollapsed)clearHit();
  const tf=e.target.closest('[data-tfold]');if(tf){e.stopPropagation();toggleTreeFold(tf.dataset.tfold);return}
  const md=e.target.closest('[data-mapdoc]');if(md){closeBrList();if(md.closest('#brPal'))closeBranchesPop();if(conv.ui.view==='canvas')focusCard('doc');else{openDocPane();CANVAS_MOD.lastPane={cid:conv.id,tid:'doc'};markCur();revealPane('doc')}return}
  const mw=e.target.closest('[data-mapwiki]');if(mw){closeBrList();if(mw.closest('#brPal'))closeBranchesPop();openWikiPane();return}
  const ph=e.target.closest('.pane:not(.rail)>.ph');
  if(ph&&matchMedia('(max-width:760px)').matches){
    const pane=ph.parentElement;
    if(pane.classList.contains('hfold')||(!e.target.closest('button,a,input,[contenteditable="true"],.sdot,.pgrip,.pmenu,.ph-act,.ph-win')&&!pane.classList.contains('dragging'))){
      pane.classList.toggle('hfold');wiresSoon();return;
    }
  }
  const mb=e.target.closest('[data-markbranch]');if(mb){e.stopPropagation();toggleBranchMark(mb.dataset.markbranch);return}
  const mz=e.target.closest('.mm-bar [data-mmz]');if(mz){e.stopPropagation();mmAct(mz);return}
  let cnode=e.target.closest('.cnode');
  if(cnode&&e.target.closest('.cdocpane')){   // the document pane docked in a card: branch links go to their cards; the rest is the pane's own
    const fn=e.target.closest('sup.fn,.anchor');if(fn&&window.getSelection().isCollapsed){
      const r=cvState().dock.doc;if(r&&r.w>=.99&&r.h>=.99)dockCard('doc',REGIONS.left);   // filling the canvas: make room beside it for the card
      focusCard(fn.dataset.tid);return}
    cnode=null;
  }
  const secBtn=e.target.closest('.sec-bar [data-sec]');
  if(secBtn){
    const msg=secBtn.closest('.msg[data-mid]');
    if(msg){
      const a=secBtn.dataset.sec;
      if(a==='toc')openSectionPop(msg,secBtn);
      else if(a==='fold')toggleFoldAll(msg);
      else if(a==='prev')stepSection(msg,-1);
      else if(a==='next')stepSection(msg,1);
      else if(a==='hide')setSecHidden(true);
    }
    return;
  }
  const secMk=e.target.closest('.msg .body > .sec-h > .sec-mk');
  if(secMk){
    const msg=secMk.closest('.msg[data-mid]');
    if(msg)toggleMark(msg.dataset.mid,secMk.dataset.secmk);
    return;
  }
  const secH=e.target.closest('.msg .body > .sec-h');
  if(secH&&window.getSelection().isCollapsed&&!e.target.closest('a,button,sup.fn,.anchor')){
    toggleHeadingFold(secH);
    return;
  }
  const csqAct=e.target.closest('.csq [data-act]');
  if(csqAct){
    const host=csqAct.closest('.pane[data-tid], .cnode[data-ctid]');
    const tid=host&&(host.dataset.tid||host.dataset.ctid);
    if(tid){
      if(csqAct.dataset.act==='csq-clear')clearBranchTarget(tid,{focus:true});
      else if(csqAct.dataset.act==='csq-jump')jumpToBranchTarget(tid);
    }
    return;
  }
  if(cnode){
    const tid=cnode.dataset.ctid;
    const ca=e.target.closest('[data-cact]');if(ca){canvasAction(ca.dataset.cact,tid,ca);return}
    const uv=e.target.closest('[data-usev]');if(uv){useVersion(uv.dataset.usev);return}
    const ra=e.target.closest('.msg [data-act]');if(ra){replyAct(ra.dataset.act,ra.closest('.msg').dataset.mid,ra);return}
    const tkf=e.target.closest('[data-tkfrom]');if(tkf){goToTakeawaySource(tkf.dataset.tkfrom);return}
    const tkc=e.target.closest('[data-tknote]');if(tkc){goToTakeaway(tkc.dataset.tknote);return}
    const fn=e.target.closest('sup.fn,.anchor,.bchip');if(fn&&window.getSelection().isCollapsed){focusCard(fn.dataset.tid);return}
    const cq=e.target.closest('.cq');if(cq&&window.getSelection().isCollapsed){canvasRevealSource(tid);return}
    const drow=e.target.closest('[data-cdocrow]');if(drow){focusCard(drow.dataset.cdocrow);return}
    const row=e.target.closest('[data-cmid]');if(row){focusCard(tid,row.dataset.cmid);return}
    return;
  }
  const fn=e.target.closest('sup.fn');if(fn){openThread(fn.dataset.tid,fn.closest('.pane').dataset.tid);return}
  const a=e.target.closest('.anchor');if(a&&window.getSelection().isCollapsed){openThread(a.dataset.tid,a.closest('.pane').dataset.tid);return}
  const chip=e.target.closest('.bchip');if(chip){openThread(chip.dataset.tid,chip.closest('.pane').dataset.tid);return}
  const crumb=e.target.closest('[data-crumb]');if(crumb){e.stopPropagation();revealAnchor(crumb.dataset.via);return}
  const back=e.target.closest('[data-back]');if(back&&window.getSelection().isCollapsed){revealAnchor(back.closest('.pane').dataset.tid);return}
  const tkf=e.target.closest('[data-tkfrom]');if(tkf){goToTakeawaySource(tkf.dataset.tkfrom);return}
  const tkc=e.target.closest('[data-tknote]');if(tkc){goToTakeaway(tkc.dataset.tknote);return}
  const op=e.target.closest('[data-open]');if(op){openThread(op.dataset.open);return}
  if(e.target.closest('[data-newdoc]')){$('#newDoc').click();return}
  const ask=e.target.closest('[data-ask]');if(ask){send(ask.closest('.pane').dataset.tid,ask.dataset.ask);return}
  const act=e.target.closest('[data-act]');
  if(act){
    const pane=act.closest('.pane'),tid=pane&&pane.dataset.tid,msg=act.closest('.msg'),mid=msg&&msg.dataset.mid;
    switch(act.dataset.act){
      case 'pmenu':togglePaneMenu(act);break;
      case 'focus':toggleFocus(tid);break;
      case 'oexp':{const ph=act.closest('.ph'),on=ph.classList.toggle('oexp');act.title=on?'Back to one line':'Show the whole line';fitOrigin(pane);wiresSoon();break}
      case 'markbranch':if(tid&&tid!=='main'&&tid!=='doc'&&tid!=='wiki'&&tid!=='wiki-chat'&&tid!=='slot')toggleBranchMark(tid);break;
      case 'pin':if(tid&&tid!=='main'&&tid!=='doc'&&tid!=='wiki'&&tid!=='wiki-chat'&&tid!=='slot')toggleBranchPin(tid);break;
      case 'swap':toggleSwap(tid);break;
      case 'collapse':toggleCollapse(tid);break;
      case 'close':closeThread(tid);break;
      case 'restart':startMainOver();break;
      case 'newfromdoc':newFromDoc();break;
      case 'back':revealAnchor(tid);break;
      case 'export':if(tid&&tid!=='main'&&tid!=='doc'&&tid!=='wiki'&&tid!=='wiki-chat'&&tid!=='slot')openExport(conv.id,tid);break;
      case 'promote':if(tid&&tid!=='main'&&tid!=='doc'&&tid!=='wiki'&&tid!=='wiki-chat'&&tid!=='slot')openPromoteBranch(tid);break;
      case 'jmenu':openJumpPop(pane,act);break;
      case 'mkmenu':openMarksPop(pane,act);break;
      case 'jend':{const pb=pane.querySelector('.pb');rememberSpot(pane,tid!=='doc');jumpScrollTo(pb,{top:pb.scrollHeight,behavior:'smooth'});break}
      case 'jtop':{const pb=pane.querySelector('.pb');rememberSpot(pane,tid!=='doc');jumpScrollTo(pb,{top:0,behavior:'smooth'});break}
      case 'sec-toggle':toggleSecHidden();break;
      case 'jsearch':openPalette('','thread',tid);break;
      case 'jmark':markButton(act);break;
      case 'jlast':{const pb=pane.querySelector('.pb');const ms=pane.querySelectorAll('.msgs>.msg');let m=ms[ms.length-1];if(m&&m.classList.contains('assistant')&&ms.length>1&&ms[ms.length-2].classList.contains('user'))m=ms[ms.length-2];if(m){rememberSpot(pane,true);jumpScrollTo(pb,{top:pb.scrollTop+m.getBoundingClientRect().top-pb.getBoundingClientRect().top-12,behavior:'smooth'})}break}
      case 'jprev':case 'jback':{const pb=pane.querySelector('.pb');if(pane.__prev!=null)jumpScrollTo(pb,{top:pane.__prev,behavior:'smooth'});pane.__prev=null;pane.classList.remove('hasprev','backpill');break}
      case 'jbackx':pane.classList.remove('backpill');break;
      case 'zin':stepPaneZoom(tid,1);break;
      case 'zout':stepPaneZoom(tid,-1);break;
      case 'zedit':editZoom(act,paneZoom(tid),z=>setPaneZoom(tid,Math.abs(z-1)<.005?1:z));break;
      case 'wnarrow':stepPaneWidth(tid,-1);break;
      case 'wwide':stepPaneWidth(tid,1);break;
      case 'wreset':if(innerWidth<=760&&!(act.__dragged&&Date.now()-act.__dragged<250))resetPaneWidth(tid);break;
      case 'zfit':setPaneZoom(tid,1);break;
      case 'snip':setSnip(!pane.classList.contains('snipping'));break;
      case 'foldwiki':if(tid&&tid!=='doc'&&tid!=='wiki'&&tid!=='wiki-chat'&&tid!=='slot')foldBranchIntoWiki(tid);break;
      case 'mkcards':makeCardsFor(tid);break;
      case 'take':{const tk=pane.querySelector('.tk');tk.classList.toggle('show');if(tk.classList.contains('show'))tk.querySelector('input').focus();break}
      case 'wbranch':case 'markmsg':case 'rmore':case 'ctxinfo':case 'copy':case 'retry':case 'continue':case 'redo':replyAct(act.dataset.act,mid,act);break;
      case 'edit':startEdit(act.closest('.msg'),mid);break;
      case 'delnote':{const m=conv.msgs[mid];if(!m)break;const s=streaming.get(m.thread);if(s&&s.mid===mid)stopReply(s);try{ThreadOps.removeNote(conv,mid)}catch(e){toast('This takeaway can’t be deleted: '+e.message+'.');break}msgCache.delete(mid);renderPane(m.thread);renderMap();save();break}
    }
    return;
  }
  const rail=e.target.closest('.pane.rail');if(rail){toggleCollapse(rail.dataset.tid);return}
  // buttons on a tree row, before the row itself opens its thread
  const pt=e.target.closest('[data-pinthread]');if(pt){e.stopPropagation();toggleBranchPin(pt.dataset.pinthread);return}
  const hb=e.target.closest('[data-hideb]');if(hb){e.stopPropagation();toggleHidden(hb.dataset.hideb);return}
  const mn=e.target.closest('[data-map]');if(mn){const id=mn.dataset.map;if(mn.closest('.brpop'))closeBrList();if(mn.closest('#brPal'))closeBranchesPop();if(conv.ui.view==='canvas'){focusCard(id);return}
    let fromSwap=null;
    const sw=conv.ui.swap;
    if(sw&&sw!=='slot'&&conv.ui.open.includes(sw)&&!conv.ui.collapsed.includes(sw)&&!conv.ui.open.includes(id)){
      let v=sw;while(v&&T(v)&&!isDocBranch(T(v))&&T(v).parent&&T(v).parent!==id)v=T(v).parent;
      if(v&&T(v)&&!isDocBranch(T(v))&&T(v).parent===id)fromSwap=v;
    }
    if(fromSwap){revealAnchor(fromSwap,true);renderMap();CANVAS_MOD.lastPane={cid:conv.id,tid:id};markCur();return}
    openThread(id);conv.ui.collapsed=conv.ui.collapsed.filter(x=>x!==id);layout();renderMap();CANVAS_MOD.lastPane={cid:conv.id,tid:id};markCur();revealPane(id);syncVisibleSource(id);
    return}
  const del=e.target.closest('[data-del]');if(del){e.stopPropagation();trashConv(del.dataset.del);return}
  const rsb=e.target.closest('[data-restore]');if(rsb){e.stopPropagation();restoreConv(rsb.dataset.restore);return}
  const dn=e.target.closest('[data-delnow]');if(dn){e.stopPropagation();confirmDeleteConvNow(dn.dataset.delnow);return}
  const pc=e.target.closest('[data-pinconv]');if(pc){e.stopPropagation();const id=pc.dataset.pinconv;const m=convList.find(c=>c.id===id)||(conv.id===id?metaOf(conv):{});setConvFlag(id,{pinned:!m.pinned});return}
  const pgh=e.target.closest('[data-pgrp-conv]');if(pgh){e.stopPropagation();const id=pgh.dataset.pgrpConv;if(e.ctrlKey||e.metaKey){openWindow(id);return}BACK.length=0;renderBack();openConv(id);if(innerWidth<760)$('#app').classList.remove('sideopen');$('#app').classList.remove('zenside');return}
  const fc=e.target.closest('[data-folderconv]');if(fc){e.stopPropagation();openFolderMenu(fc,fc.dataset.folderconv);return}
  const fr=e.target.closest('[data-fren]');if(fr){e.stopPropagation();renameFolder(fr.closest('.fgrp'));return}
  const fch=e.target.closest('[data-fchat]');if(fch){e.stopPropagation();newChatIn(fch.closest('.fgrp').dataset.folder);return}
  const fad=e.target.closest('[data-fadd]');if(fad){e.stopPropagation();pickFilesForFolder(fad.closest('.fgrp').dataset.folder);return}
  const fpr=e.target.closest('[data-fprompt]');if(fpr){e.stopPropagation();editFolderPrompt(fpr.closest('.fgrp').dataset.folder);return}
  const fd=e.target.closest('[data-fdrop]');if(fd){e.stopPropagation();dropFolder(fd.closest('.fgrp').dataset.folder);return}
  const ft=e.target.closest('[data-ftog]');if(ft){if(ft.querySelector('.fren'))return;toggleFolder(ft.closest('.fgrp').dataset.folder);return}
  const xc=e.target.closest('[data-expconv]');if(xc){e.stopPropagation();openExport(xc.dataset.expconv);return}
  const ac=e.target.closest('[data-archconv]');if(ac){e.stopPropagation();archiveConv(ac.dataset.archconv);return}
  const ub=e.target.closest('[data-unpinb]');if(ub){e.stopPropagation();const [c,t]=ub.dataset.unpinb.split('|');unpinRemoteBranch(c,t);return}
  const pbr=e.target.closest('[data-pinb]');if(pbr){const [c,t]=pbr.dataset.pinb.split('|');openPinnedBranch(c,t);return}
  const sh=e.target.closest('[data-showhid]');if(sh){e.stopPropagation();conv.ui.showHidden=!conv.ui.showHidden;if(!conv.ui.showHidden)delete conv.ui.showHidden;refreshAll();return}
  const uh=e.target.closest('[data-unhideall]');if(uh){e.stopPropagation();unhideAll();return}
  const uv=e.target.closest('[data-usev]');if(uv){e.stopPropagation();useVersion(uv.dataset.usev);return}
  const vp=e.target.closest('[data-vpick]');if(vp){e.stopPropagation();const [from,to]=vp.dataset.vpick.split('|');switchVersion(from,to);return}
  const vc=e.target.closest('[data-vers]');if(vc){e.stopPropagation();openVersions(vc.dataset.vers);return}
  const mf=e.target.closest('[data-mmfix]');if(mf){const box=mf.closest('.mermaid-box'),pane=mf.closest('.pane[data-tid]'),ta=pane&&pane.querySelector('.composer textarea');
    if(ta){setDraft(pane.dataset.tid,`The diagram that starts “${trunc((mermaidSrc.get(box)||'').trim().split('\n')[0],40)}” has a syntax error and can’t be drawn:\n${box.dataset.err||''}\nPlease send a corrected version of just that diagram.`);ta.focus();ta.setSelectionRange(ta.value.length,ta.value.length)}return}
  // the PDF's "Page N": click to type a page and jump there (Enter), Esc or clicking away to leave it
  const gp=e.target.closest('[data-gopage]');if(gp){e.stopPropagation();
    const inp=document.createElement('input');inp.className='pgin';inp.type='number';inp.min=1;inp.max=state.docState.n;inp.value=docView.current;inp.setAttribute('aria-label','Page number');
    const lbl=document.createTextNode('Page ');gp.replaceWith(lbl,inp);inp.focus();inp.select();
    let done=false;const end=go=>{if(done)return;done=true;const n=Math.round(+inp.value);inp.remove();lbl.remove();updateDocHeader();if(go&&n>=1)goToPage(Math.min(n,state.docState.n))};
    inp.addEventListener('keydown',ev=>{ev.stopPropagation();if(ev.key==='Enter'){ev.preventDefault();end(true)}else if(ev.key==='Escape'){ev.preventDefault();end(false)}});
    inp.addEventListener('blur',()=>end(false));return}
  const kb=e.target.closest('[data-cardsconv]');if(kb){e.stopPropagation();const id=kb.dataset.cardsconv;(async()=>{if(!conv||conv.id!==id)await openConv(id);if(conv&&conv.id===id){if(innerWidth<760)$('#app').classList.remove('sideopen');openCards('conv')}})();return}
  const ci=e.target.closest('[data-conv]');if(ci&&ci.classList.contains('renaming'))return;
  if(ci&&(e.ctrlKey||e.metaKey)&&ci.matches('.citem')&&!e.target.closest('.acts')){openWindow(ci.dataset.conv);return}
  if(ci){BACK.length=0;renderBack();openConv(ci.dataset.conv);if(innerWidth<760)$('#app').classList.remove('sideopen');$('#app').classList.remove('zenside');return}
});
// ⌘/Ctrl-click or middle-click a conversation in the sidebar: open it in a new window (#c=ID)
function openWindow(id){window.open(location.pathname+location.search+'#c='+encodeURIComponent(id),'_blank','noopener')}
function confirmDeleteConvNow(id){
  const c=convList.find(x=>x.id===id)||(conv.id===id?conv:null);
  const nk=[...CARDS.values()].filter(k=>k.conv===id).length,dropK=!!(convInfo(id)||{}).dropCards;
  const df=docFate(id),dt=!df?'':df.shared?` Its document <b>${esc(df.name)}</b> stays: another conversation uses it.`:` <b>Its document, ${esc(df.name)}, is deleted too</b>: no other conversation uses it.`;
  askConfirm('Delete for good?',`<b>${esc((c&&c.title)||'This conversation')}</b> and all of its branches will be permanently deleted.${dt}${nk?(dropK?` <b>Its ${nk} flashcard${nk>1?'s are':' is'} deleted too</b>, as you chose when you moved it to the trash.`:` Its ${nk} flashcard${nk>1?'s stay':' stays'} in your review, as you chose when you moved it to the trash.`):''} This can’t be undone.`,()=>deleteConv(id));
}
document.addEventListener('auxclick',e=>{const ci=e.button===1&&!e.target.closest('.acts')&&e.target.closest('.citem[data-conv]');if(ci&&!ci.classList.contains('renaming')){e.preventDefault();openWindow(ci.dataset.conv)}});
document.addEventListener('mouseover',e=>{
  document.querySelectorAll('.pane.hl').forEach(p=>p.classList.remove('hl'));
  document.querySelectorAll('.anchor.hot,sup.fn.hot').forEach(p=>p.classList.remove('hot'));
  const a=e.target.closest('.anchor,.bchip,sup.fn');
  if(a&&!a.closest('.cnode')){const p=paneEls.get(a.dataset.tid);p&&p.classList.add('hl');return}
  const o=e.target.closest('[data-back],.origin,[data-act="back"]');
  if(o&&o.closest('.pane')){const tid=o.closest('.pane').dataset.tid;document.querySelectorAll(`.anchor[data-tid="${qid(tid)}"],sup.fn[data-tid="${qid(tid)}"]`).forEach(s=>s.classList.add('hot'))}
});

/* ---------- confirm dialog ---------- */
let modalOk=null;
let modalCancel=null;
let modalFocusT=0;
function askConfirm(title,html,onOk,o={}){
  clearTimeout(modalFocusT);
  if(modalCancel){const f=modalCancel;modalCancel=null;f()}   // (one still open: it's answered as cancelled)
  $('#mTitle').textContent=title;$('#mBody').innerHTML=html;modalOk=onOk;modalCancel=o.onCancel||null;$('#mCancel').textContent=o.cancel||'Cancel';hideTip();$('#mOk').textContent=o.ok||'Delete';$('#mOk').disabled=false;$('#mOk').className='mbtn '+(o.kind||'danger');$('#modal .mbox').classList.toggle('wide',!!o.wide);
  $('#modal').classList.add('show');
  modalFocusT=setTimeout(()=>{
    if(!$('#modal').classList.contains('show'))return;
    const ae=document.activeElement;
    if(ae&&ae!==document.body&&$('#modal').contains(ae))return;
    const target=typeof o.focus==='string'?$(o.focus):o.focus;
    (target||$('#mOk')).focus();
  },20);
}
function closeModal(){clearTimeout(modalFocusT);$('#modal').classList.remove('show');modalOk=null;const f=modalCancel;modalCancel=null;f&&f()}
$('#mCancel').onclick=closeModal;
$('#mOk').onclick=()=>{const f=modalOk;modalCancel=null;closeModal();f&&f()};
$('#modal').addEventListener('mousedown',e=>{if(e.target.id==='modal')closeModal()});
$('#modal').addEventListener('keydown',e=>{if(e.key==='Escape'){e.stopPropagation();closeModal()}});
function confirmDeleteBranch(tid){
  const t=T(tid);if(!t||!t.parent)return;
  const sub=Object.keys(conv.threads).filter(x=>isDesc(x,tid));
  const all=[tid,...sub];
  const msgs=all.reduce((n,k)=>n+(conv.order[k]||[]).filter(id=>conv.msgs[id]&&conv.msgs[id].role==='user').length,0);
  const notes=Object.values(conv.msgs).filter(m=>m.role==='note'&&all.includes(m.fromThread)).length;
  let html=`<b>${esc(t.title)}</b> will be permanently deleted`;
  html+=sub.length?`, along with <b>${sub.length} sub-branch${sub.length===1?'':'es'}</b> branched from it:`:'.';
  if(sub.length)html+='<ul>'+sub.slice(0,6).map(x=>`<li>${esc(T(x).title)}</li>`).join('')+(sub.length>6?`<li>and ${sub.length-6} more</li>`:'')+'</ul>';
  html+=`<div style="margin-top:8px">That's ${msgs} question${msgs===1?'':'s'} and their answers.${notes?` Takeaways already added to a parent stay, labeled as from a deleted branch.`:''}</div>`;
  const cards=[...CARDS.values()].filter(c=>c.conv===conv.id&&(all.includes(c.thread)||(c.at&&all.includes(c.at.thread))));
  if(cards.length)html+=cardsChoice(cards,sub.length?'their':'its')+`<div class="kdnote">Unticked, they stay in your review, but they can’t take you back to where they came from any more.</div>`;
  askConfirm(sub.length?'Delete branch and its sub-branches?':'Delete branch?',html,()=>{const drop=!!($('#kdDrop')||{}).checked;deleteBranch(tid);if(drop){for(const c of cards)dropCard(c.id);toast(`Branch deleted, with ${cards.length} flashcard${cards.length>1?'s':''}`)}});
}

/* ---------- tooltips ---------- */
const tipbox=$('#tipbox');let tipFor=null,tipTimer=0;
function hideTip(){clearTimeout(tipTimer);tipbox.classList.remove('show');tipFor=null}
// the element whose tooltip applies at this point (converts title= to data-tip= so the browser's own tooltip stays away)
function tipTarget(from){
  if(from&&from.closest('a.pref:not([data-fcid]),a.wref[data-wikiref]'))return null;   // citations have their own rich hover card
  const el=from&&from.closest('[title],[data-tip]');if(!el||el.tagName==='IFRAME')return null;
  if(el.hasAttribute('title')){const t=el.getAttribute('title');el.removeAttribute('title');if(t)el.dataset.tip=t;else delete el.dataset.tip}
  if(!el.dataset.tip)return null;
  if('clip' in el.dataset){const t=el.querySelector('.t')||el;if(t.scrollWidth<=t.clientWidth+1)return null}   // data-clip: only when the title (.t) is cut off
  return el;
}
function showTip(el){
  if(tipHeld)return;
  if(!el.isConnected){   // re-rendered while we waited: use whatever now sits under the pointer
    const h=[...document.querySelectorAll(':hover')].pop();el=tipTarget(h);if(!el)return;tipFor=el;
  }
  tipbox.textContent=el.dataset.tip;tipbox.classList.add('show');
  const r=el.getBoundingClientRect(),w=tipbox.offsetWidth,h=tipbox.offsetHeight;
  let top=r.bottom+8;if(top+h>innerHeight-6)top=r.top-h-8;
  const left=Math.min(Math.max(6,r.left+r.width/2-w/2),innerWidth-w-6);
  tipbox.style.left=left+'px';tipbox.style.top=Math.max(6,top)+'px';
}
let tipHeld=false;   // a button is down (dragging a card, resizing, selecting): no tooltips until it's let go
document.addEventListener('mouseover',e=>{
  if(tipHeld||e.buttons)return;
  const el=e.target.closest('[title],[data-tip]');
  if(el===tipFor)return;
  hideTip();if(!el||!tipTarget(el))return;
  tipFor=el;tipTimer=setTimeout(()=>showTip(el),380);
});
// pointerdown too: a drag that calls preventDefault on it (canvas cards) never sends mousedown
for(const t of ['mousedown','pointerdown'])document.addEventListener(t,()=>{tipHeld=true;hideTip()},true);
for(const t of ['pointerup','pointercancel','mouseup'])addEventListener(t,()=>{tipHeld=false},true);
document.addEventListener('scroll',hideTip,true);
document.addEventListener('mouseleave',hideTip);

/* ---------- citation hover card (desktop hover + touch long-press) ---------- */
const citePop=document.createElement('div');citePop.className='citepop';citePop.id='citepop';citePop.setAttribute('role','tooltip');document.body.appendChild(citePop);
const CITE_HOLD_MS=400;
let citeFor=null,citePinned=false,citeShowT=0,citeHideT=0,citeHoldT=0,citeHoldPt=null,citeSuppressClick=null,citeSuppressAt=0;
function closeCitePop(){
  clearTimeout(citeShowT);clearTimeout(citeHideT);citeShowT=0;citeHideT=0;
  const was=citePop.classList.contains('show');
  citePop.classList.remove('show','pinned');citeFor=null;citePinned=false;
  return was;
}
const CITE_SEL='a.pref:not([data-fcid]),a.wref[data-wikiref]';
function jumpPref(pref,newWin=false){
  closeCitePop();
  clearHit();   // the last citation's highlight goes, even when this one falls back to its page
  if(pref.dataset.wikiref){openWikiRef(pref.dataset.wikiref,newWin);return}
  if(pref.dataset.earlier){const msg=pref.closest('.msg');if(msg)goToEarlier(msg.dataset.mid,pref.dataset.cite||'')}
  else if(pref.dataset.part||pref.dataset.doccite)goToDocPart(+(pref.dataset.part||0),pref.dataset.cite||'');
  else goToPage(+pref.dataset.page,pref.dataset.cite||'');
}
function clickCite(el,newWin=false){
  if(citeSuppressClick===el&&Date.now()-citeSuppressAt<600){citeSuppressClick=null;return}
  jumpPref(el,newWin);
}
function showCitePop(el,pinned=false){
  if(!el||!el.isConnected)return;
  const info=el.dataset.wikiref?wikiRefInfo(el.dataset.wikiref):citeInfo(el);if(!info)return;
  clearTimeout(citeShowT);clearTimeout(citeHideT);citeShowT=0;citeHideT=0;hideTip();
  citeFor=el;citePinned=pinned;
  citePop.replaceChildren();
  const head=document.createElement('div');head.className='cp-head';
  const loc=document.createElement('span');loc.className='cp-loc';loc.textContent=info.loc;
  head.appendChild(loc);
  if(info.url){
    const ext=document.createElement('a');ext.className='cp-ext';ext.href=info.url;
    ext.target='_blank';ext.rel='noopener noreferrer';ext.textContent='↗';
    ext.setAttribute('aria-label','Open source link');
    head.appendChild(ext);
  }
  citePop.appendChild(head);
  const bodyText=info.quote?`“${info.quote}”`:info.preview;
  if(bodyText){
    const q=document.createElement('div');q.className=info.quote?'cp-quote':'cp-prev';
    q.textContent=bodyText;
    citePop.appendChild(q);
  }
  citePop.classList.toggle('pinned',pinned);
  citePop.classList.add('show');
  const r=el.getBoundingClientRect(),w=citePop.offsetWidth,h=citePop.offsetHeight;
  let top=r.bottom+8;if(top+h>innerHeight-8)top=r.top-h-8;
  const left=Math.min(Math.max(8,r.left+r.width/2-w/2),innerWidth-w-8);
  citePop.style.left=left+'px';citePop.style.top=Math.max(8,top)+'px';
}
document.addEventListener('mouseover',e=>{
  if(tipHeld||e.buttons||citePinned)return;
  if(e.target.closest('.citepop')){clearTimeout(citeHideT);citeHideT=0;return}
  const pref=e.target.closest(CITE_SEL);
  if(pref){
    clearTimeout(citeHideT);citeHideT=0;
    if(pref===citeFor&&citePop.classList.contains('show'))return;
    clearTimeout(citeShowT);citeShowT=setTimeout(()=>showCitePop(pref,false),150);
    return;
  }
  if(citeFor||citeShowT){
    clearTimeout(citeShowT);citeShowT=0;
    clearTimeout(citeHideT);citeHideT=setTimeout(()=>{if(!citePinned)closeCitePop()},180);
  }
});
citePop.addEventListener('pointerenter',()=>{clearTimeout(citeHideT);citeHideT=0});
citePop.addEventListener('pointerleave',()=>{if(!citePinned){clearTimeout(citeHideT);citeHideT=setTimeout(()=>{if(!citePinned)closeCitePop()},180)}});
citePop.addEventListener('click',e=>{
  if(e.target.closest('a.cp-ext')){e.stopPropagation();closeCitePop();return}
  e.stopPropagation();
  if(citeFor)jumpPref(citeFor,!!(e.metaKey||e.ctrlKey));
});
document.addEventListener('pointerdown',e=>{
  if(citePop.classList.contains('show')&&!e.target.closest('.citepop')&&!e.target.closest(CITE_SEL))closeCitePop();
  if(e.pointerType==='touch'){
    const pref=e.target.closest(CITE_SEL);
    if(pref){
      clearTimeout(citeHoldT);citeHoldPt=[e.clientX,e.clientY];
      citeHoldT=setTimeout(()=>{citeHoldT=0;citeSuppressClick=pref;citeSuppressAt=Date.now();showCitePop(pref,true)},CITE_HOLD_MS);
    }
  }
},true);
document.addEventListener('pointermove',e=>{
  if(citeHoldT&&citeHoldPt&&Math.hypot(e.clientX-citeHoldPt[0],e.clientY-citeHoldPt[1])>8){clearTimeout(citeHoldT);citeHoldT=0;citeHoldPt=null}
},true);
for(const t of ['pointerup','pointercancel'])addEventListener(t,()=>{clearTimeout(citeHoldT);citeHoldT=0;citeHoldPt=null},true);
document.addEventListener('scroll',e=>{if(citePop.classList.contains('show')&&!citePop.contains(e.target))closeCitePop()},true);
document.addEventListener('mouseleave',()=>{if(!citePinned)closeCitePop()});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&citePop.classList.contains('show')){closeCitePop();e.stopPropagation();e.preventDefault()}},true);

/* ---------- top bar ---------- */
$('#tSide').innerHTML=ic('side');$('#logo').innerHTML=`<svg class="i logo" viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 20.5C8 16 12 12 15 4.8"/><path class="a" d="M10.6 13.7c3-.4 5.7.3 8.9 2"/><path class="a" d="M15.2 14c1.1-1.6 2.7-2.6 5-3.1"/><circle class="fi" cx="15.2" cy="4.3" r="1.9"/><circle class="fa" cx="19.8" cy="15.9" r="1.7"/><circle class="fa" cx="20.4" cy="10.5" r="1.4"/></svg>`;   // the Digress mark (web/icon.svg)
{const brand=$('.brand');if(brand){brand.title=`Digress · Branches (${keyLabel('Mod+Shift+K')})`;brand.onclick=()=>openBranchesPop()}}
$('#brBtn .wi').outerHTML=ic('branch');
$('#brBtn').onclick=()=>openBranchesPop();
$('#cFilt').addEventListener('click',e=>{const b=e.target.closest('[data-cf]');if(!b)return;e.stopPropagation();SIDEBAR_MOD.convFilt=b.dataset.cf;try{localStorage.setItem('digress:cfilt',SIDEBAR_MOD.convFilt)}catch(e){}renderConvList()});
$('#backChip .bi').innerHTML=ic('back');
$('#backGo').addEventListener('click',goBack);$('#backX').addEventListener('click',()=>{BACK.length=0;renderBack()});
// How it works: closed until opened; remembered on this device
{const h=$('#help');h.querySelector('.chev').innerHTML=ic('back').replace('class="i"','class="i" style="width:12px;height:12px;transform:rotate(180deg)"');
  try{h.open=localStorage.getItem('digress:help')==='1'}catch(e){}
  h.addEventListener('toggle',()=>{try{localStorage.setItem('digress:help',h.open?'1':'0')}catch(e){}})}
$('#archToggle').querySelector('.chev').innerHTML=ic('back').replace('class="i"','class="i" style="width:12px;height:12px;transform:rotate(180deg)"');
$('#treeAll').onclick=treeAll;
$('#treeSort').onclick=toggleBranchSort;
$('#treeDir').onclick=toggleBranchDir;
$('#treePop').innerHTML=ic('expand');
$('#treePop').title=`Open branches popup (${keyLabel('Mod+Shift+K')})`;
$('#treePop').onclick=openBranchesPop;
$('#newFolder').innerHTML=ic('plus')+'<span>New folder</span>';$('#newFolder').onclick=(e)=>{e.stopPropagation();newFolderDialog(conv&&!isBlank(conv)&&!conv.folder?[conv.id]:[])};
// Pinned / Folders / Conversations / Branches fold (this device remembers which) + resizable Branches dock
let sideFold={};try{sideFold=JSON.parse(localStorage.getItem('sq:fold')||'{}')||{}}catch(e){}
const sideEl=$('#side'),sideSplit=$('#sideSplit');
const syncBranchSplit=()=>{if(sideSplit)sideSplit.hidden=!!sideFold.branches};
for(const w of document.querySelectorAll('.sfoldw')){const k=w.dataset.fold,b=w.querySelector('.sfold');
  b.querySelector('.chev').innerHTML=$('#archToggle').querySelector('.chev').innerHTML;w.classList.toggle('folded',!!sideFold[k]);b.setAttribute('aria-expanded',String(!sideFold[k]));
  b.onclick=()=>{sideFold[k]=!sideFold[k];w.classList.toggle('folded',sideFold[k]);b.setAttribute('aria-expanded',String(!sideFold[k]));if(k==='branches')syncBranchSplit();try{localStorage.setItem('sq:fold',JSON.stringify(sideFold))}catch(e){}}}
syncBranchSplit();
if(sideEl&&sideSplit){
  const LS_BRH='digress:sidebrh';
  const clampBrH=(px)=>{
    const topH=(sideEl.querySelector('.side-top')?.offsetHeight||0);
    const helpH=($('#help')?.offsetHeight||0);
    const avail=Math.max(220,sideEl.clientHeight-topH-helpH-12);
    return Math.round(Math.min(Math.max(112,px),Math.max(150,avail*0.72)));
  };
  const applyBrH=(px)=>{if(px)sideEl.style.setProperty('--side-br-h',clampBrH(px)+'px');else sideEl.style.removeProperty('--side-br-h')};
  try{const savedH=+localStorage.getItem(LS_BRH);if(savedH>=80)sideEl.style.setProperty('--side-br-h',Math.round(savedH)+'px')}catch(e){}
  let sdrag=null;
  sideSplit.addEventListener('pointerdown',e=>{
    const bw=$('#branchWrap');if(!bw||bw.classList.contains('folded'))return;
    sdrag={y:e.clientY,h:bw.getBoundingClientRect().height};
    sideSplit.classList.add('on');
    try{sideSplit.setPointerCapture(e.pointerId)}catch(_){}
    e.preventDefault();
  });
  sideSplit.addEventListener('pointermove',e=>{if(sdrag)applyBrH(sdrag.h+(sdrag.y-e.clientY))});
  const endBrDrag=()=>{
    if(!sdrag)return;
    sdrag=null;sideSplit.classList.remove('on');
    const bw=$('#branchWrap');
    if(bw)try{localStorage.setItem(LS_BRH,String(Math.round(bw.getBoundingClientRect().height)))}catch(e){}
  };
  sideSplit.addEventListener('pointerup',endBrDrag);
  sideSplit.addEventListener('pointercancel',endBrDrag);
  sideSplit.addEventListener('dblclick',()=>{applyBrH(0);try{localStorage.removeItem(LS_BRH)}catch(e){}});
}
$('#archToggle').onclick=()=>{SIDEBAR_MOD.archOpen=!SIDEBAR_MOD.archOpen;try{localStorage.setItem('sq:arch',SIDEBAR_MOD.archOpen?'1':'')}catch(e){}renderConvList()};
$('#trashToggle').querySelector('.chev').innerHTML=$('#archToggle').querySelector('.chev').innerHTML;
$('#trashToggle').onclick=()=>{SIDEBAR_MOD.trashOpen=!SIDEBAR_MOD.trashOpen;try{localStorage.setItem('digress:trash',SIDEBAR_MOD.trashOpen?'1':'')}catch(e){}renderConvList()};
$('#newConv').innerHTML=ic('plus')+'New chat';$('#libraryBtn').innerHTML=ic('library')+'<span>Library</span><span class="lib-btncnt"></span>';$('#libraryBtn').onclick=()=>openLibrary();$('#foldLibBtn').innerHTML=ic('expand');$('#foldLibBtn').onclick=(e)=>{e.stopPropagation();openLibrary()};$('#actBtn').innerHTML=ic('activity')+'Activity';$('#promptsBtn').innerHTML=ic('tune')+'Prompts';$('#settingsBtn').innerHTML=ic('gear')+'Settings';$('#settingsBtn').onclick=()=>openSettingsPage();$('#skillT .wi').outerHTML=ic('tune');$('#wikiB .wi').outerHTML=ic('wiki');$('#wikiB').onclick=toggleWikiPane;$('#newDoc').innerHTML=ic('doc')+'Chat with a document';$('#newDoc').onclick=openDocModal;
$('#status').classList.add('clickable');$('#status').title='App & data: offline storage and sync';$('#status').onclick=()=>openSettingsPage('storage');
['cols','canvas'].forEach(v=>{document.querySelector(`[data-v="${v}"] span`).outerHTML=ic(v)});
const mSel=$('#mSel'),eSel=$('#eSel'),webT=$('#webT');
const WEB_TIP=webT.getAttribute('title')||'Web search: let new replies look things up online. Only search queries leave; your chats and documents stay on this server. You can switch this any time.';
MODELS.forEach(([v,l])=>mSel.add(new Option(l,v)));EFFORTS.forEach(([v,l])=>eSel.add(new Option(l,v)));
function webWhyOff(){
  const id=resolvedModel();
  if(/^compat:/i.test(id||''))return 'Web search is disabled for this model — OpenAI-compatible endpoints use the generic Chat Completions API without a built-in web search tool.';
  return 'Web search isn’t enabled for this model or server.';
}
function syncWebBtn(){
  const hasLlm=!!(io.llm&&io.llm.kind!=='none'&&resolvedModel()!=='demo');
  webT.style.display=hasLlm?'':'none';
  if(!hasLlm)return;
  const can=!!io.llm.supportsWeb;
  webT.classList.toggle('off',!can);
  if(can)webT.removeAttribute('aria-disabled');else webT.setAttribute('aria-disabled','true');
  const iconName=can?'globe':'globeoff';
  const cur=webT.querySelector('svg.i,.wi');
  if(cur&&webT.dataset.wicon!==iconName){cur.outerHTML=ic(iconName);webT.dataset.wicon=iconName}
  webT.removeAttribute('title');webT.dataset.tip=can?WEB_TIP:webWhyOff();
  showWeb();
}
function fillModelPicker(){
  const list=io.llm?io.llm.models():MODELS;mSel.replaceChildren();list.forEach(([v,l])=>mSel.add(new Option(l,v)));
  applyConvLlm();syncPick();
  syncWebBtn();
}
webT.querySelector('.wi').outerHTML=ic('globe');webT.dataset.wicon='globe';
/* theme menu: hovering a theme previews it, clicking keeps it (the menu stays open to try others) */
// Zen (per window, kept across reloads in sessionStorage): only the panes. Selecting, branching and Back work as
// usual; the tab at the top of the screen (#zenX), the Zen button or ⌘/Ctrl+. switch it.
let zen=false;
const zenB=$('#zenB');
function setZen(on){
  flushLiveSpots();
  zen=!!on;$('#app').classList.toggle('zen',zen);$('#app').classList.remove('zenside');
  if(zenB){zenB.setAttribute('aria-pressed',String(zen));zenB.classList.toggle('on',zen)}
  try{if(zen)sessionStorage.setItem('digress:zen','1');else sessionStorage.removeItem('digress:zen')}catch(e){}
  closeMore();if(themeMenu.classList.contains('open'))themeMenu.classList.remove('open');
}
zenB.innerHTML=ic('zen')+'<b class="mlbl">Zen</b>';
zenB.title=`Zen: hide everything but the panes, for reading (${keyLabel(IS_IPAD?'Ctrl+.':'Mod+.')})`;
zenB.onclick=()=>setZen(!zen);
$('#zenX').onclick=()=>setZen(false);
$('#zenS').innerHTML=ic('side');$('#zenS').onclick=()=>$('#app').classList.add('zenside');
const zenSideAway=()=>$('#app').classList.remove('zenside');
document.addEventListener('pointerdown',e=>{if(zen&&$('#app').classList.contains('zenside')&&!e.target.closest('#side,#zenS,#sgrip'))zenSideAway()},true);
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&zen&&$('#app').classList.contains('zenside'))zenSideAway()});
/* ---------- installed as an app (Install app on Android; manifest.webmanifest) ---------- */
// installed: opened from the home screen in its own window, not in a browser tab
const installedApp=()=>matchMedia('(display-mode: standalone), (display-mode: fullscreen), (display-mode: minimal-ui)').matches;
if(IS_IPAD && (navigator.standalone || installedApp())){
  const edge=document.createElement('div');
  edge.className='ipad-status-edge';
  document.body.appendChild(edge);
}
/* Android's back gesture, in the installed app. A browser tab goes back a page; here that would close the app.
   So back closes whatever is open on top (a dialog, a menu, search, flashcards, the sidebar, the branch popup),
   never a pane or anything you'd lose; with nothing open, the first back says how to leave and only a second
   one, right after, closes the app. It works by keeping one extra history entry (BACK_GUARD) on top. */
const BACK_GUARD={digressBack:1},BACK_AGAIN_MS=2500;
function closeTopmost(){
  if(CANVAS_MOD.closeExplorer())return true;
  const tree=document.querySelector('dialog.tree-overview[open]');if(tree){tree.close();return true}
  const lb=document.querySelector('.lightbox');if(lb){lb.click();return true}
  const fo=document.querySelector('.dg-over,.wg-over');if(fo&&fo.__close){fo.__close();return true}
  if($('#modal').classList.contains('show')){closeModal();return true}
  if($('#limitsModal').classList.contains('show')){closeLimits();return true}
  if($('#shareClipModal').classList.contains('show')){closeShareClip();return true}
  if($('#docModal').classList.contains('show')){closeDocModal();return true}
  if($('#pal').classList.contains('show')){closePalette();return true}
  if($('#brPal').classList.contains('show')){closeBranchesPop();return true}
  if(themeMenu.classList.contains('open')){closeThemes();return true}
  if(closeViewMenu())return true;
  if(modelsOpen()){closeModels();return true}
  if(connModal.classList.contains('show')){closeConnections();return true}
  if(moreMenu.classList.contains('open')){closeMore();return true}
  const vw=$('#cvViews');if(vw&&vw.classList.contains('open')){closeViews();return true}
  if(SIDEBAR_MOD.brPop){closeBrList();return true}
  if(closeCitePop())return true;
  if(closeRailStack())return true;
  if(closePaneMenu())return true;
  if(closeReplyMenu())return true;
  if(closeUsage())return true;
  if(closeSectionPop())return true;
  if(closeMarksPop())return true;
  if(closeMarkMenu())return true;
  if(closeJumpPop())return true;
  if(closeFolderMenu())return true;
  if(closeLibraryMenu())return true;
  if(closeRefPop({dismiss:true}))return true;
  if(clearActiveBranchTarget())return true;
  if(pop.classList.contains('show')){hidePop();return true}
  if(document.querySelector('.docpane.snipping')){setSnip(false);return true}
  if($('#cardsModal').classList.contains('show')){closeCards();return true}
  if(closeSkillMenu())return true;
  if($('#promptsPage').classList.contains('show')){closePrompts();return true}
  if($('#settingsPage').classList.contains('show')){closeSettingsPage();return true}
  if($('#activity').classList.contains('show')){closeActivity();return true}
  if($('#libraryPage').classList.contains('show')){if(!closeLibraryPeek())closeLibrary();return true}
  if($('#guide').classList.contains('open')){closeGuide();return true}
  if(keysOpen()){closeKeys();return true}
  if(closeFloatPeek())return true;
  const app=$('#app');
  if(app.classList.contains('zenside')){zenSideAway();return true}
  if(app.classList.contains('sideopen')){app.classList.remove('sideopen');return true}
  if(state.hitSticky){clearHit();return true}
  return false;
}
let backArmed=0;
function guardBack(){if(!installedApp())return;if(!(history.state&&history.state.digressBack))history.pushState(BACK_GUARD,'',location.href)}
addEventListener('popstate',()=>{
  if(!installedApp())return;
  showInUrl();   // the entry under the guard may name the conversation you had open before; keep this one
  if(closeTopmost()){guardBack();return}
  if(Date.now()-backArmed<BACK_AGAIN_MS)return;   // never armed this time round: the guard is already gone
  // nothing open: say so, and leave the guard off for a moment, so a second back closes the app
  backArmed=Date.now();toast('Swipe back again to leave Digress');
  setTimeout(()=>{if(Date.now()-backArmed>=BACK_AGAIN_MS-50)guardBack()},BACK_AGAIN_MS);
});
/* Ask about Digress (the ? beside How it works): a one-off chat with Digress's own documentation in its system
   prompt (GET api/guide, the files listed in GUIDE_DOCS in server.mjs). Kept only in this page's memory: never
   saved, never in a conversation, gone on reload. It uses the model picked in the top bar. */
const GUIDE={msgs:[],docs:null,busy:null};
function openGuide(){
  const g=$('#guide');g.classList.add('open');renderGuide();setTimeout(()=>$('#guideIn').focus(),30);
}
function closeGuide(){$('#guide').classList.remove('open');if(GUIDE.busy)GUIDE.busy.stop()}
function renderGuide(){
  const box=$('#guideMsgs');box.innerHTML='';
  if(!GUIDE.msgs.length){
    const e=document.createElement('div');e.className='gempty';e.textContent='Ask anything about how Digress works: branches, documents, search, flashcards, phones, where things are saved.';box.appendChild(e);
    const c=document.createElement('div');c.className='gchips';
    for(const q of PROMPTS.guide.chips){const b=document.createElement('button');b.className='chip';b.textContent=q;b.onclick=()=>askGuide(q);c.appendChild(b)}
    box.appendChild(c);
  }
  for(const m of GUIDE.msgs){
    const d=document.createElement('div');d.className='gm '+(m.role==='user'?'u':'a')+(m.error?' err':'')+(m.pending&&!m.content?' wait':'');
    if(m.role==='user'){const t=document.createElement('div');t.textContent=m.content;d.appendChild(t)}
    else if(m.error)d.textContent=(m.content?m.content+'\n\n':'')+m.error;
    else renderRich(d,m.content||'',!m.pending);
    box.appendChild(d);m.el=d;
  }
  syncGuideSend();
}
function syncGuideSend(){const b=$('#guideSend');b.innerHTML=GUIDE.busy?ic('stop'):ic('send');b.title=GUIDE.busy?'Stop':'Send';b.disabled=!GUIDE.busy&&!$('#guideIn').value.trim()}
async function askGuide(q){
  q=(q||'').trim();if(!q||GUIDE.busy)return;
  await io.ready;
  if(!io.llm||!io.llm.ready||!(await io.llm.ready().catch(()=>false))){toast('Ask about Digress needs a model, and none is connected.');return}
  const ta=$('#guideIn');ta.value='';autosize(ta);
  const box=$('#guideMsgs'),stick=()=>{box.scrollTop=box.scrollHeight};
  GUIDE.msgs.push({role:'user',content:q});const a={role:'assistant',content:'',pending:true};GUIDE.msgs.push(a);
  const ctrl=new AbortController(),run=runId();let stopped=false;
  GUIDE.busy={stop:()=>{stopped=true;io.llm.stop&&io.llm.stop(run).catch(()=>{});ctrl.abort()}};
  renderGuide();stick();
  try{
    if(!GUIDE.docs){const r=await fetch('api/guide');if(!r.ok)throw {message:'Couldn’t load Digress’s documentation from the server.'};GUIDE.docs=(await r.json()).docs||[]}
    let raf=0;
    const r=await io.llm.complete({system:PROMPTS.guide.system(GUIDE.docs),
      messages:GUIDE.msgs.filter(m=>m!==a&&!m.error).map(m=>({role:m.role,content:m.content})),
      model:settings.model,effort:'low',web:false,signal:ctrl.signal,run,
      onText:(t)=>{a.content=t;if(!raf)raf=requestAnimationFrame(()=>{raf=0;if(a.el&&a.el.isConnected){a.el.classList.remove('wait');renderRich(a.el,a.content,false);stick()}})}});
    a.content=r.text;
  }catch(e){
    if(e&&e.text)a.content=e.text;
    a.error=stopped||ctrl.signal.aborted?'Stopped.':(e&&e.message)||'Something went wrong.';
  }
  a.pending=false;GUIDE.busy=null;
  if($('#guide').classList.contains('open')){renderGuide();stick()}
}
$('#guideB').onclick=(e)=>{e.preventDefault();e.stopPropagation();$('#guide').classList.contains('open')?closeGuide():openGuide()};
$('#guideX').innerHTML=ic('x');$('#guideX').onclick=closeGuide;
$('#guideNew').innerHTML=ic('retry');$('#guideNew').onclick=()=>{if(GUIDE.busy)GUIDE.busy.stop();GUIDE.msgs=[];renderGuide();$('#guideIn').focus()};
$('#guideIn').addEventListener('input',()=>{autosize($('#guideIn'));syncGuideSend()});
$('#guideIn').addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();askGuide($('#guideIn').value)}});
$('#guideSend').onclick=()=>{if(GUIDE.busy)GUIDE.busy.stop();else askGuide($('#guideIn').value)};
$('#guide').addEventListener('keydown',e=>{if(e.key==='Escape'){e.stopPropagation();closeGuide()}});
const themeB=$('#themeB');themeB.innerHTML=ic('palette')+'<b class="mlbl">Appearance</b>';
const themeMenu=document.createElement('div');themeMenu.className='thmenu thapp';themeMenu.setAttribute('role','menu');themeMenu.innerHTML='<div class="thh">Appearance</div>';
const sw=(id)=>`<span class="thsw" data-theme="${id}"><i></i><i></i><i></i></span>`;
// a section: its header (folds the list; folded, it shows a dot per choice and which one is picked) and its list
function themeGroup(g,name,items,dot){
  const h=document.createElement('button');h.className='thgrp';h.dataset.g=g;h.setAttribute('aria-expanded','false');
  h.innerHTML=`<span class="chev">${ic('chev')}</span><span class="thgn"></span><span class="thcur"></span><span class="thmini">${items.map(dot).join('')}</span>`;
  h.querySelector('.thgn').textContent=name;
  const list=document.createElement('div');list.className='thlist';list.setAttribute('role','group');
  themeMenu.append(h,list);return list;
}
const THEME_TIPS={
  system:'Follows your device’s light or dark setting',
  light:'Warm off-white paper with terracotta accents',
  columbia:'Bright sky backdrop, ivory marble panes, and brass edges',
  'solarpunk-light':'Sunlit parchment with deep forest green accents',
  'map-room':'Tea-stained expedition map grid with sepia ink',
  greenhouse:'Afternoon sage glass with sunlight and warm amber',
  'rainforest-day':'Dappled noon sunlight over pale green pages',
  'reading-room':'Lamplight over warm parchment, walnut ink, and brass',
  sand:'Warm beach sand with muted sea-glass teal',
  seaglass:'Soft pale sea-glass green with warm coral',
  dawn:'Rosé Pine Dawn — muted blush parchment and dusty rose',
  latte:'Catppuccin Latte — soft cool grey-white with crisp pastels',
  'kanagawa-lotus':'Warm golden-ivory paper with slate-blue ink',
  eink:'High-contrast black on white, almost no color',
  'github-light':'Clean crisp white with familiar cool blue accents',
  'flexoki-dark':'Warm inky charcoal — crisp, low glare with Night Light / Night Shift',
  melange:'Warm espresso stone, ochre and sage — stays balanced on warm displays',
  'warm-ash':'Near-monochrome warm stone — calmest for long reading and math',
  candlelight:'Clean warm umber and parchment amber — easy on the eyes in a dark room',
  darkroom:'Low-glare warm obsidian and soft rose-bone — built for very late reading',
  dark:'Default warm charcoal with cream ink and terracotta',
  atompunk:'Deep midnight slate with atomic orange and cyan',
  'rainforest-night':'Dim leafy green evening with lantern gold and soft backdrop',
  canopy:'Very dark forest green with firefly glow and yellow accents',
  speakeasy:'Art Deco after hours — deep oxblood with brass sunburst',
  phosphor:'Retro amber CRT terminal with scanlines and glow',
  kanagawa:'Deep Japanese ink-navy with warm parchment text',
  everforest:'Soft low-contrast mossy green-slate with sage accents',
  mocha:'Catppuccin Mocha — cozy dark indigo-charcoal with soft pastels',
  gruvbox:'Retro warm dark grey with bold orange and gold',
  purple:'Bold deep violet with bright canary-yellow accents',
  nord:'Frosty arctic blue-grey with muted icy cyan',
  black:'True #000 black for OLED screens',
  'github-dark':'High-contrast dark navy-black with crisp blue accents',
  'rose-pine':'Muted midnight plum with soft rose and gold',
};
const themeButton=(id,name)=>{const b=document.createElement('button');b.dataset.theme=id;b.setAttribute('role','menuitemradio');
  if(THEME_TIPS[id])b.title=THEME_TIPS[id];
  b.innerHTML=(id==='system'?`<span class="thsys">${sw('light')}${sw('dark')}</span>`:sw(id))+`<span></span><span class="ck">${ic('check')}</span>`;
  b.children[1].textContent=name;return b};
const themeSub=(label,tip)=>{const d=document.createElement('div');d.className='thsub';d.textContent=label;if(tip)d.title=tip;return d};
themeMenu.appendChild(themeButton('system',THEMES[0][1]));
for(const [mode,label] of [['light','Light'],['dark','Dark']]){
  const ts=THEMES.filter(t=>t[2]===mode),night=ts.filter(t=>t[3]==='night'),rest=ts.filter(t=>t[3]!=='night');
  const ordered=night.length?[...night,...rest]:ts;
  const list=themeGroup(mode,label,ordered,([id])=>`<span class="thsw thdot" data-theme="${id}"></span>`);
  if(night.length){
    list.appendChild(themeSub('Night light friendly','Warm and neutral darks that stay clean with Night Light, Night Shift, or f.lux'));
    for(const [id,name] of night)list.appendChild(themeButton(id,name));
    if(rest.length)list.appendChild(themeSub('More dark'));
    for(const [id,name] of rest)list.appendChild(themeButton(id,name));
  }else{
    for(const [id,name] of ts)list.appendChild(themeButton(id,name));
  }
}
const pdfList=themeGroup('pdf','PDF pages',PDF_LOOKS,([id])=>`<span class="pdsw thdot" data-p="${id}"></span>`);
for(const [id,name] of PDF_LOOKS){
  const b=document.createElement('button');b.dataset.pdf=id;b.setAttribute('role','menuitemradio');
  b.title={original:'As the PDF is printed',match:'Dark pages with a dark theme, as printed with a light one',dark:'Light text on dark pages (pictures look like negatives)',dim:'Less bright, colors unchanged',sepia:'Warm paper'}[id];
  b.innerHTML=`<span class="pdsw" data-p="${id}">Aa</span><span></span><span class="ck">${ic('check')}</span>`;b.children[1].textContent=name;pdfList.appendChild(b);
}
const FONT_TIPS={default:'Sans for the app, serif for replies',sans:'Inter everywhere, replies too',serif:'Source Serif everywhere, the app too',system:'Your device’s own font',mono:'JetBrains Mono everywhere',
  lexend:'Lexend: made to make reading easier, often suggested for dyslexia',atkinson:'Atkinson Hyperlegible: letters that are hard to mistake for each other (I l 1, O 0)',literata:'Literata for replies (made for reading books on screens), Inter for the app',newsreader:'Newsreader for replies (a calm newspaper serif), Inter for the app',
  plex:'IBM Plex: Plex Sans for the app, Plex Serif for replies',inclusive:'Inclusive Sans: clear letter shapes, designed for accessibility',sourcesans:'Source Sans: a plain, open sans-serif, the app and replies alike',
  comicneue:'Comic Neue: a cleaned-up Comic Sans; some dyslexic readers find this style easiest'};
const fontList=themeGroup('font','Font',FONTS,([id])=>`<span class="fnsw thdot" data-f="${id}"></span>`);
for(const [id,name] of FONTS){
  const b=document.createElement('button');b.dataset.font=id;b.setAttribute('role','menuitemradio');b.title=FONT_TIPS[id]||'';
  b.innerHTML=`<span class="fnsw" data-f="${id}">Aa</span><span></span><span class="ck">${ic('check')}</span>`;b.children[1].textContent=name;fontList.appendChild(b);
}
/* The view menu: the caret at the end of Columns · Rows · Canvas (#viewMore). How the panes are laid out, not how
   things look, so it's beside the views and not in Appearance: Fit to this screen, Expand all panes, the lines
   between panes and Zen. */
const viewMore=$('#viewMore');viewMore.innerHTML=ic('chev');
const viewMenu=document.createElement('div');viewMenu.className='thmenu thview';viewMenu.setAttribute('role','menu');viewMenu.innerHTML='<div class="thh">View</div>';
// the lines from a branch's pane to where it came from (Columns and Rows; the canvas keeps its own lines).
// On unless turned off; kept on this device with the theme.
const wireRow=document.createElement('button');wireRow.className='thwire';wireRow.dataset.wires='';wireRow.setAttribute('role','menuitemcheckbox');
wireRow.title='The lines from each branch’s pane to where it came from, in Columns and Rows (the canvas always shows its own)';
wireRow.innerHTML=`${ic('branch')}<span>Lines between panes</span><span class="ck">${ic('check')}</span>`;
function setWires(on,keep){$('#app').classList.toggle('nowires',!on);wireRow.setAttribute('aria-checked',on?'true':'false');
  if(keep){settings.wires=on;saveSettings()}if(on)wiresSoon()}
setWires(settings.wires!==false);
// and one action: fit this conversation to this screen. Pane widths set by dragging go back to sharing the
// window, each pane's zoom (the PDF's too) back to 100%, and on the canvas each card's own zoom; the canvas fits the tree
const fitRow=document.createElement('button');fitRow.className='thfit';fitRow.dataset.fitscreen='';fitRow.setAttribute('role','menuitem');
fitRow.title='Undo the pane widths and zoom levels in this conversation, so it fits this screen (after a bigger screen, say)';
fitRow.innerHTML=`${ic('fit')}<span>Fit to this screen</span>`;
// every collapsed pane expanded at once: two clicks away on purpose (a strip's own Expand all is for the strips in it),
// and undoable, since at a normal width it usually leaves panes running past the edge
const expandRow=document.createElement('button');expandRow.className='thexp';expandRow.dataset.expandall='';expandRow.setAttribute('role','menuitem');
expandRow.innerHTML=`${ic('expand')}<span>Expand all panes</span>`;
const floatRow=document.createElement('button');floatRow.className='thwire';floatRow.dataset.floatwg='';floatRow.setAttribute('role','menuitemcheckbox');
floatRow.title='Show or hide the floating mini-widget corner pill';
floatRow.innerHTML=`${ic('pin')}<span>Floating widgets</span><span class="ck">${ic('check')}</span>`;
const rowsRow=document.createElement('button');rowsRow.className='thwire';rowsRow.dataset.v='rows';rowsRow.setAttribute('role','menuitemcheckbox');rowsRow.setAttribute('aria-checked','false');
rowsRow.title="Show threads as panes stacked top to bottom (⌘⇧' / Ctrl+Shift+' switches Columns and Rows)";
rowsRow.innerHTML=`${ic('rows')}<span>Rows</span><kbd class="thkey">${keyLabel("Mod+Shift+'")}</kbd><span class="ck">${ic('check')}</span>`;
const spaceRow=document.createElement('button');spaceRow.className='thexp';spaceRow.dataset.canvas3d='';spaceRow.setAttribute('role','menuitem');
spaceRow.title='Explore branches and versions in 3D. Escape returns to this view.';
spaceRow.innerHTML=`${ic('cube')}<span>3D Canvas</span>`;
viewMenu.append(fitRow,expandRow,rowsRow,spaceRow,wireRow,floatRow);
function expandAll(){
  if(!conv)return;const ui=conv.ui,was=ui.collapsed.slice();if(!was.length)return;
  ui.collapsed=[];delete ui.focusPrev;layout();save();
  toast(`Expanded ${was.length} pane${was.length>1?'s':''}.`,{label:'Undo',fn:()=>{ui.collapsed=was.filter(x=>ui.open.includes(x));layout();save()}});
}
function syncViewMenu(){
  const can=!!conv&&conv.ui.view==='panes'&&conv.ui.collapsed.length>0;
  expandRow.disabled=!can;expandRow.title=!conv||conv.ui.view!=='panes'?'In Columns and Rows: expand every collapsed pane':can?`Expand the ${conv.ui.collapsed.length} collapsed pane${conv.ui.collapsed.length>1?'s':''} (Undo in the note that follows)`:'No pane is collapsed';
  rowsRow.setAttribute('aria-checked',conv&&conv.ui.view==='panes'&&conv.ui.layout==='rows'?'true':'false');
  floatRow.setAttribute('aria-checked',floatVisible()?'true':'false');
}
function placeViewMenu(){
  const r=viewMore.getBoundingClientRect(),vh=(window.visualViewport?visualViewport.height:innerHeight);
  viewMenu.style.maxHeight=(vh-16)+'px';
  viewMenu.style.top=Math.max(8,Math.min(r.bottom+6,vh-viewMenu.offsetHeight-8))+'px';
  viewMenu.style.left=Math.max(8,Math.min(innerWidth-viewMenu.offsetWidth-8,r.right-viewMenu.offsetWidth))+'px';
}
function closeViewMenu(){if(!viewMenu.classList.contains('open'))return false;viewMenu.classList.remove('open');viewMore.setAttribute('aria-expanded','false');return true}
viewMore.onclick=(e)=>{e.stopPropagation();if(closeViewMenu())return;closeThemes();if(!moreMenu.contains(viewMore))closeMore();syncViewMenu();viewMenu.classList.add('open');viewMore.setAttribute('aria-expanded','true');placeViewMenu()};
viewMenu.addEventListener('click',e=>{e.stopPropagation();
  if(e.target.closest('button[data-wires]'))return setWires(settings.wires===false,true);
  if(e.target.closest('button[data-floatwg]')){const on=!floatVisible();setFloatVisible(on,on);floatRow.setAttribute('aria-checked',on?'true':'false');return}
  const done=(fn)=>{closeViewMenu();if(moreMenu.classList.contains('open'))closeMore();fn()};
  if(e.target.closest('button[data-v="rows"]'))return done(()=>setView(conv&&conv.ui.view==='panes'&&conv.ui.layout==='rows'?'cols':'rows'));
  if(e.target.closest('button[data-canvas3d]'))return done(()=>{(viewMore.offsetWidth?viewMore:moreB).focus({preventScroll:true});CANVAS_MOD.openExplorer()});
  if(e.target.closest('button[data-fitscreen]'))return done(fitScreen);
  const x=e.target.closest('button[data-expandall]');if(x&&!x.disabled)return done(expandAll);
});
document.addEventListener('click',closeViewMenu);
addEventListener('keydown',e=>{if(e.key==='Escape'&&viewMenu.classList.contains('open')){e.stopPropagation();closeViewMenu()}},true);
function fitScreen(){
  if(!conv)return;const u=conv.ui;
  u.sizes={};for(const t of Object.keys(u.pz||{}))setPaneZoom(t,1);
  if(u.cv)delete u.cv.cz;
  if(u.view==='canvas'){renderCanvas();fitCanvas();save();setStatus('Fitted to this screen');return}
  layout();
  // the widths and zoom are reset, but more panes are open than the window holds (each is at least 360 px): collapse
  // just enough of them that the rest fit. Not by what's past the edge now (that depends on where you scrolled):
  // the pane you're in stays, and then its nearest neighbours, alternating sides, while they still fit.
  const was=u.collapsed.slice(),open=u.open.filter(x=>!was.includes(x));
  if(!panesOverflow()||open.length<2){save();setStatus(panesOverflow()?'Pane widths and zoom reset':'Fitted to this screen');return}
  const cur=open.includes(curPane())?curPane():open[0],at=open.indexOf(cur),near=[];
  for(let d=1;near.length<open.length-1;d++){if(open[at+d])near.push(open[at+d]);if(open[at-d])near.push(open[at-d])}
  const keep=[cur],shut=(k)=>{u.collapsed=[...was,...open.filter(x=>!k.includes(x))];layout()};
  for(const tid of near){shut([...keep,tid]);if(panesOverflow())break;keep.push(tid)}
  shut(keep);delete u.focusPrev;save();
  const n=open.length-keep.length;
  toast(`Collapsed ${n} pane${n>1?'s':''} so the rest fit this screen.`,{label:'Undo',fn:()=>{u.collapsed=was.filter(x=>u.open.includes(x));layout();save()}});
}
// more panes than the panes area holds, across (Columns) or down (Rows)
function panesOverflow(){const w=$('#panes');return conv.ui.layout==='rows'?w.scrollHeight>w.clientHeight+1:w.scrollWidth>w.clientWidth+1}
document.body.appendChild(themeMenu);document.body.appendChild(viewMenu);
// each folded header names the choice in it ("Nord"), so you can see what's picked without opening it
function themeHeads(){
  for(const h of themeMenu.querySelectorAll('.thgrp')){
    const ck=h.nextElementSibling.querySelector('button[aria-checked=true]');h.querySelector('.thcur').textContent=ck?ck.children[1].textContent:'';
  }
}
// opened, the section holding the current theme is unfolded and the others folded, so the menu stays short;
// it fits under its button or, short of room (a phone, or opened from ⋯), moves up and scrolls inside
function placeThemes(){
  const r=themeB.getBoundingClientRect(),vh=(window.visualViewport?visualViewport.height:innerHeight);
  themeMenu.style.maxHeight=(vh-16)+'px';
  const h=themeMenu.offsetHeight;
  themeMenu.style.top=Math.max(8,Math.min(r.bottom+6,vh-h-8))+'px';
  themeMenu.style.left=Math.max(8,Math.min(innerWidth-themeMenu.offsetWidth-8,r.right-themeMenu.offsetWidth))+'px';
}
function setPdfLook(id,keep){applyPdfLook(id);if(keep){settings.pdf=document.documentElement.dataset.pdf;saveSettings();themeMenu.querySelectorAll('button[data-pdf]').forEach(b=>b.setAttribute('aria-checked',b.dataset.pdf===settings.pdf?'true':'false'));themeHeads()}}
setPdfLook(settings.pdf||'original',true);
function setFont(id,keep){applyFont(id);if(keep){settings.font=document.documentElement.dataset.font;saveSettings();themeMenu.querySelectorAll('button[data-font]').forEach(b=>b.setAttribute('aria-checked',b.dataset.font===settings.font?'true':'false'));themeHeads()}syncWikiTheme()}
setFont(settings.font||'default',true);
function setTheme(id,keep){
  const was=document.documentElement.dataset.theme+'|'+document.documentElement.dataset.mode;id=applyTheme(id);
  if(keep){settings.theme=id;saveSettings();themeMenu.querySelectorAll('button[data-theme]').forEach(b=>b.setAttribute('aria-checked',b.dataset.theme===settings.theme?'true':'false'));themeHeads()}
  const changed=(document.documentElement.dataset.theme+'|'+document.documentElement.dataset.mode)!==was;
  if(changed&&document.querySelector('.dg-side .dg-node'))closeSide();   // a copy of a diagram can't follow the new colors
  if(changed){if(isMermaidOk())mermaidTheme();hydrateRich(document)}
  syncWikiTheme();
}
setTheme(settings.theme,true);
function closeThemes(){if(!themeMenu.classList.contains('open'))return;themeMenu.classList.remove('open');themeB.setAttribute('aria-expanded','false');setTheme(settings.theme);setPdfLook(settings.pdf);setFont(settings.font)}
themeB.onclick=(e)=>{e.stopPropagation();if(themeMenu.classList.contains('open'))return closeThemes();
  const cur=THEMES.find(t=>t[0]===settings.theme),g=cur&&cur[2]!=='auto'?cur[2]:document.documentElement.dataset.mode;
  for(const h of themeMenu.querySelectorAll('.thgrp'))h.setAttribute('aria-expanded',h.dataset.g===g?'true':'false');
  themeMenu.classList.add('open');themeB.setAttribute('aria-expanded','true');themeMenu.scrollTop=0;placeThemes()};
// hovering previews (a theme, or how PDF pages look); leaving puts back what's chosen; clicking keeps it
// anything else in the menu (a section's header, the gaps, the rows below) shows what's chosen again, so a preview
// doesn't stay on after the pointer has moved off its row
const unpreview=()=>{setTheme(settings.theme);setPdfLook(settings.pdf);setFont(settings.font)};
themeMenu.addEventListener('mouseover',e=>{const b=e.target.closest('button[data-theme],button[data-pdf],button[data-font]');if(!b)return unpreview();
  if(b.dataset.font){setTheme(settings.theme);setPdfLook(settings.pdf);setFont(b.dataset.font);return}setFont(settings.font);if(b.dataset.pdf){setTheme(settings.theme);setPdfLook(b.dataset.pdf)}else{setTheme(b.dataset.theme);setPdfLook(settings.pdf)}});
themeMenu.addEventListener('mouseleave',unpreview);
themeMenu.addEventListener('click',e=>{e.stopPropagation();
  const h=e.target.closest('.thgrp');
  if(h){h.setAttribute('aria-expanded',h.getAttribute('aria-expanded')==='true'?'false':'true');placeThemes();
    if(h.getAttribute('aria-expanded')==='true'){const l=h.nextElementSibling;if(l.getBoundingClientRect().bottom>themeMenu.getBoundingClientRect().bottom)h.scrollIntoView({block:'start',behavior:'smooth'})}return}
  const b=e.target.closest('button[data-theme],button[data-pdf],button[data-font]');if(!b)return;if(b.dataset.font)setFont(b.dataset.font,true);else if(b.dataset.pdf)setPdfLook(b.dataset.pdf,true);else setTheme(b.dataset.theme,true)});
document.addEventListener('click',closeThemes);
addEventListener('keydown',e=>{if(e.key==='Escape'&&themeMenu.classList.contains('open')){e.stopPropagation();closeThemes()}},true);
matchMedia('(prefers-color-scheme: dark)').addEventListener('change',()=>{if(settings.theme==='system')setTheme('system')});
/* The top bar keeps what fits. The rest moves, in this order, into the "more" menu (⋯): the same controls,
   moved, not copied, so they keep working the same way. Rechecked whenever the bar's size or contents change. */
function runConvAct(actName){
  if(!conv)return false;
  switch(actName){
    case 'wiki':openWikiPane();return true;
    case 'cards':openCards('conv');return true;
    case 'export':openExport(conv.id,undefined);return true;
    case 'checkupdate':if(conv.id)checkSharedUpdates(conv.id);return true;
    case 'pin':setConvFlag(conv.id,{pinned:!conv.pinned});return true;
    case 'mark':setConvFlag(conv.id,{marked:!conv.marked});return true;
    case 'delconv':conv.trashed?confirmDeleteConvNow(conv.id):trashConv(conv.id);return true;
    default:return false;
  }
}
const convMore=$('#convMore'),convMenu=document.createElement('div');
convMenu.id='convMenu';convMenu.className='pmenu conv-menu';convMenu.setAttribute('role','menu');
convMenu.innerHTML=convMenuItems();
document.body.appendChild(convMenu);
convMore.querySelector('.ci').innerHTML=ic('chev');
convMore.onclick=()=>{syncConvMenus();togglePaneMenu(convMore,convMenu)};
convMenu.addEventListener('click',e=>{const b=e.target.closest('[data-act]');if(b){closeMore();runConvAct(b.dataset.act)}});
const topBar=$('.top'),moreB=$('#moreB'),moreMenu=document.createElement('div');moreMenu.className='tmore';moreMenu.setAttribute('role','menu');document.body.appendChild(moreMenu);
moreB.innerHTML=ic('dots');
const brBtn=$('#brBtn'),offlinePill=$('#offlinePill');
if(offlinePill)offlinePill.onclick=()=>{if(offlineBack)reloadSafe();else openSettingsPage('storage')};
const TOP_MOVABLE=[$('#resetOrder'),themeB,$('#wikiB'),$('#skillT'),webT,convMore,$('#viewSeg'),zenB,brBtn,mSel.closest('.sel'),offlinePill];
const MENU_ORDER=new Map([[offlinePill,0],[brBtn,1],[convMore,2],[mSel.closest('.sel'),3],[webT,4],[$('#skillT'),5],[$('#wikiB'),6],[$('#viewSeg'),7],[zenB,8],[themeB,9],[$('#resetOrder'),10]]);
for(const el of TOP_MOVABLE){el.__home=document.createComment('');el.before(el.__home)}
let fitting=false;
function fitTop(){
  if(fitting)return;fitting=true;
  try{
    for(const el of TOP_MOVABLE)if(el.parentNode!==topBar)el.__home.after(el);
    moreB.style.display='';
    const over=()=>topBar.scrollWidth>topBar.clientWidth+1;
    const moved=[];
    for(const el of TOP_MOVABLE){if(!over())break;if(el.style.display==='none')continue;moreMenu.appendChild(el);moved.push(el)}
    moved.sort((a,b)=>MENU_ORDER.get(a)-MENU_ORDER.get(b)).forEach(el=>moreMenu.appendChild(el));
    moreB.style.display=moved.length?'':'none';
    if(!moved.length)closeMore();
  }finally{fitting=false;if(typeof topObs!=='undefined')topObs.takeRecords()}   // its own moves aren't a reason to run again
}
function closeMore(){moreMenu.classList.remove('open');moreB.setAttribute('aria-expanded','false')}
moreB.onclick=(e)=>{e.stopPropagation();if(moreMenu.classList.contains('open'))return closeMore();
  moreMenu.classList.add('open');moreB.setAttribute('aria-expanded','true');const r=moreB.getBoundingClientRect();
  moreMenu.style.top=(r.bottom+6)+'px';moreMenu.style.left=Math.max(8,Math.min(innerWidth-moreMenu.offsetWidth-8,r.right-moreMenu.offsetWidth))+'px'};
document.addEventListener('click',e=>{if(moreMenu.classList.contains('open')&&!moreMenu.contains(e.target)&&!themeMenu.contains(e.target)&&!viewMenu.contains(e.target)&&!convMenu.contains(e.target))closeMore()});
addEventListener('keydown',e=>{if(e.key==='Escape'&&moreMenu.classList.contains('open')&&!themeMenu.classList.contains('open')){closeMore()}});
new ResizeObserver(()=>fitTop()).observe(topBar);
const topObs=new MutationObserver(()=>fitTop());topObs.observe(topBar,{subtree:true,childList:true,attributes:true,attributeFilter:['style','class'],characterData:true});
function showWeb(){
  const on=!webT.classList.contains('off')&&!!settings.web;
  webT.setAttribute('aria-pressed',on?'true':'false');
  webT.classList.toggle('on',on);
}
showWeb();
webT.onclick=()=>{
  if(webT.classList.contains('off')){toast(webWhyOff());return}
  settings.web=!settings.web;saveSettings();showWeb();setStatus(settings.web?'Web search on for new replies':'Web search off');
};
mSel.value=settings.model;eSel.value=settings.effort;if(!mSel.value)mSel.value=settings.model='auto';if(!eSel.value)eSel.value=settings.effort='auto';
/* Each conversation keeps its model and effort (conv.llm = [model, effort], synced; an array so a merge takes one
   side's pair whole). It's the actual model, never "Default", so changing the default later doesn't switch old
   conversations. Set by the first question, or by changing the picker while the conversation is open; opening it
   puts the picker back to it. Older conversations use their latest reply's model. A new one starts at Default.
   A model that isn't offered right now (signed out of ChatGPT) leaves the picker on Default without forgetting
   it. Web is not kept: it's off until turned on, every time. */
let llmMissing=null,llmSub=null,llmMissSaid='',pickerFor=null;
const modelsKnown=()=>!!io.llm&&io.llm.models().length>1;
const resolvedModel=()=>settings.model!=='auto'?settings.model:(io.llm&&io.llm.defaultModel)||'auto';
function convLlm(c){
  if(Array.isArray(c.llm))return c.llm;
  const last=Object.values(c.msgs).filter(m=>m.role==='assistant'&&m.model&&!m.pending).sort((a,b)=>(b.ts||0)-(a.ts||0))[0];
  return last?[typeof last.model==='string'?last.model:'',last.effort||'auto',true]:null;
}
/* A model per branch: a thread asks with its own model (t.llm, the same [model, effort] pair; main's is conv.llm),
   else the one of the thread it branched from, up to main. It's stamped on the thread's first question, so a branch
   keeps its model even if its parent switches later. The picker shows and changes the model of the thread you're
   in (the pane last used; on the canvas, the selected card). */
const llmTid=(tid,c=conv)=>!tid||tid==='doc'||tid==='wiki'||tid==='wiki-chat'||!c||!c.threads||!c.threads[tid]?'main':tid;
function threadLlm(tid,c=conv){
  if(!c||!c.threads)return null;
  let t=c.threads[llmTid(tid,c)],n=0;
  while(t&&t.id!=='main'&&n++<500){if(Array.isArray(t.llm))return t.llm;t=c.threads[t.parent]||c.threads.main}
  return convLlm(c);
}
const ownLlm=(tid)=>{tid=llmTid(tid);return tid==='main'?conv.llm:T(tid).llm};
const pickerTid=()=>!conv?'main':llmTid(conv.ui.view==='canvas'?cvState().sel:curPane());
// a model that isn't offered here (another provider, signed out, retired): the newest of the same kind (another Opus,
// another GPT Sol), else the same family (Claude or GPT), else Default
const modelTier=(id)=>String(id||'').toLowerCase().replace(/[\d.]+/g,'').replace(/-+/g,'-').replace(/^-|-$/g,'');
function closestModel(id,ids){const tier=modelTier(id),fam=MODEL_FAM(id);return ids.find(x=>modelTier(x)===tier)||(fam&&ids.find(x=>MODEL_FAM(x)===fam))||null}
function clampEffort(effort,modelId){
  if(!effort||effort==='auto')return 'auto';
  const lvls=io.llm&&io.llm.effortsFor?io.llm.effortsFor(modelId):null;
  if(!Array.isArray(lvls))return effort;
  if(!lvls.length)return 'auto';
  if(lvls.includes(effort))return effort;
  const order=EFFORTS.map(x=>x[0]).filter(x=>x!=='auto');
  const want=order.indexOf(effort);
  for(let i=want-1;i>=0;i--)if(lvls.includes(order[i]))return order[i];
  return lvls[0];
}
function applyConvLlm(tid,quiet){
  if(!conv)return;tid=llmTid(tid||pickerTid());pickerFor=conv.id+'|'+tid;
  const want=threadLlm(tid),ids=io.llm?io.llm.models().map(x=>x[0]):[];
  let model='auto',effort='auto';llmMissing=null;llmSub=null;
  if(want){
    if(ids.includes(want[0]))model=want[0];
    else if(!want[2]&&modelsKnown()){llmMissing=want[0];const c=closestModel(want[0],ids);if(c)model=llmSub=c}   // only a model it was set to counts as missing
    if(EFFORTS.some(e=>e[0]===want[1]))effort=want[1];
  }
  if(!llmMissing)effort=clampEffort(effort,model);
  settings.model=model;settings.effort=effort;mSel.value=model;if(!mSel.value)mSel.value=settings.model='auto';eSel.value=effort;
  syncDefStar();syncPick();syncWebBtn();
  const lbl=mSel.closest('.sel');if(lbl)lbl.title=`Which model answers in ${tid==='main'?'the main thread':'this branch'}. A new branch starts with the model of the one it came from; each reply shows the model that answered.`;
  const said=conv.id+'|'+llmMissing;
  if(llmMissing&&llmMissSaid!==said&&!quiet){llmMissSaid=said;
    toast(`This ${tid==='main'?'conversation':'branch'} used ${modelLabel(llmMissing)}, which isn’t available here, so new replies use ${llmSub?modelLabel(llmSub):'the default'}. It switches back once ${modelLabel(llmMissing)} is available again.`)}
}
// the pane or card you're in changed: the picker shows its model
// the model to call for a thread's own work (cards, fixes): its model if offered here, else the closest one, else the picker's
function modelFor(tid,c=conv){const w=threadLlm(tid,c),ids=io.llm?io.llm.models().map(x=>x[0]):[],fallback=c===conv?settings.model:'auto';if(!w||!w[0])return fallback;return ids.includes(w[0])?w[0]:closestModel(w[0],ids)||fallback}
function syncPicker(){if(!conv||!io.llm)return;const k=conv.id+'|'+pickerTid();if(k!==pickerFor)applyConvLlm()}
// the picker changed (force), or a thread's first question is being sent: the thread keeps what the picker says
function stickLlm(tid,force=true,concrete){
  tid=llmTid(tid||pickerTid());if(!force&&Array.isArray(ownLlm(tid)))return false;
  const model=llmMissing&&(settings.model==='auto'||settings.model===llmSub)?llmMissing:(concrete||resolvedModel());
  if(model==='auto')return false;
  const next=[model,settings.effort];if(JSON.stringify(ownLlm(tid))===JSON.stringify(next))return false;
  if(tid==='main')conv.llm=next;else T(tid).llm=next;return true;
}
const hasMsgs=()=>Object.keys(conv.msgs).length>0;
mSel.onchange=()=>{settings.model=mSel.value;llmMissing=null;llmSub=null;
  const prevEff=settings.effort,nextEff=clampEffort(prevEff,settings.model);
  if(nextEff!==prevEff){settings.effort=eSel.value=nextEff}
  syncDefStar();syncPick();syncWebBtn();const tid=pickerTid();
  if(stickLlm(tid)&&hasMsgs())save();
  const adj=nextEff!==prevEff?` (effort adjusted to ${nextEff==='auto'?'Auto':(EFFORTS.find(x=>x[0]===nextEff)||[0,nextEff])[1]})`:'';
  setStatus((tid==='main'?'The main thread':'This branch')+' now uses '+modelLabel(resolvedModel())+adj)};
/* ☆ beside the picker: make the model picked here what "Default" means, on every device. It shows only when
   a specific model is picked (not "Default" itself); afterwards the picker goes back to following Default. */
const mDef=$('#mDef');mDef.innerHTML=ic('star');
function syncDefStar(){
  const on=!!(io.llm&&io.llm.setDefault)&&settings.model!=='auto'&&settings.model!==io.llm.defaultModel;
  mDef.style.display=on?'':'none';if(on)mDef.title=`Make ${modelLabel(settings.model)} the default, on all your devices`;
}
mDef.onclick=async(e)=>{e.preventDefault();e.stopPropagation();const id=settings.model,name=modelLabel(id);
  try{await io.llm.setDefault(id)}catch(err){toast('Couldn’t change the default: '+((err&&err.message)||'error'));return}
  if(!Object.keys(conv.msgs).length)delete conv.llm;   // a conversation not started yet follows Default; one already going keeps its model
  settings.model='auto';saveSettings();fillModelPicker();setStatus(name+' is now the default');toast(`${name} is now the default model, on all your devices.`)};
// another device may have changed the default: refresh the list when this tab comes back
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&io.llm&&io.llm.setDefault)io.llm.loadModels().then(fillModelPicker)});
eSel.onchange=()=>{settings.effort=eSel.value;syncPick();if(stickLlm(pickerTid())&&hasMsgs())save()};
/* ---------- cross-module action registry ---------- */
Object.assign(app, {
  focusReadingPane, toggleFocus, toast, lightbox, loadScript, linkPages, renderRich, renderMathText, hydrateRich, openDetailsFor,
  imageBlob, imageURL, storeImages, openActivity, openLimits, closeLimits,
  cvState, REGIONS, contentScale, save, catchUp, docReady,
  buildContext, resolveContext, modelFor, runDocTool,
  trashLeft, openConv, restoreConv, dockCard, openDocPane, goToPage, focusCard,
  revealAnchor, openThread, revealPane, revealMsg,
  clearHit, docImgRef, regionRef,
  updateComposer, getBranchTarget, setBranchTarget, clearBranchTarget, clearActiveBranchTarget, renderBranchTarget, jumpToBranchTarget, branchKeyAction, submitAsBranch, hidePop, openDiagramPop, openImagePop, openDocImgPop, openDocShotPop,
  CW, STOP, applyPaneZoom, captureScrollSpot, restoreScrollSpot, brCount, updateBrPalFoot, syncBranchesBtn, keyLabel, goToMark, renameDocMark, removeDocMark, docMarkDisplay, markLabel, curPane, descendants, docInDock, flushNow,
  hideTip, idxWrite, importDigress, isDigressFile, isFocused, leaveOk, markBack, goBack,
  searchFolder, searchSources, searchAllForRefs, getIndexedDocPages, openFolderHit, openSide, closeSide, peekFolderRef, addFilesToFolder, folderPrompt,
  hydrateRefs, closeRefPop, renderPendingRefs, openRefPopFromButton,
  originRO, paneZoom, markJumping, jumpScrollTo, jumpScrollBy, rememberSpot, flushLiveSpots,
  setConv, setView, showQuote, matchQuote, citeInfo, clickCite, updateHeader, syncConvMenus, updateJump, wrapText,
  DOC_STARTERS, READ_LINE, REDO_WHY, altLine, applyAnchors, askConfirm, branchChips,
  bringBack, buildFoot, buildPdfPages, closeThread, continueReply, createBranch,
  docBranches, docPagesLabel, docPaneEl, docReads, sampleDocSpot, docSpotPending, docSpotStale, docSpotNow, docThumbUrl, docView,
  docViewReady, editKeep, editZoom, holdScroll, joinable, markCardButtons,
  markCur, movedOn, msgKey, enableMsgCheckboxes, versionBarHtml, openReplyMenu, openUsage, ownSys, placeDocPane,
  putDocSpot, keepDocZoom, questionOf, redo, redoBlock, redoKeep, refreshDocAnchors, renderDocPane,
  renderPane, replyMenuItems, retry, retryBlock, revealDocAnchor, scrollDocToPage, send,
  setConvSystem, setStatus, stopReply, streamInto, syncPicker, syncViewSeg, takeawayCuts,
  tkcutEl, updateDocHeader, versionAfter, versionWhere, versionsOf, versionPills, switchVersion, isDocMainAlt, threadModel, convHasMultiModels, turnNum, altKind, webSources,
  CANVAS_MOD, CARDS, DOC_MOD, MODEL_FAM, applyCam, applyConvLlm, cacheDocBlob,
  cam, cardsAfterReply, cardsOn, closeModels, confirmDeleteBranch, discardBlank,
  docBlobCache, isBlank, keyClose, modelMenuAnchor, metaOf, modelsOpen, openCards,
  openModelMenu, putCard, queueStream, refreshAll, refreshAnchorsFor, setZen,
  stickLlm, suggestCard, tabName, titleModel, toggleCollapse, trailText,
  BACK, KS, LOCAL_MSG, SIDEBAR_MOD, cardHeld, cardsChoice, closeThemes, contentOf, convInfo,
  deleteConv, fillModelPicker, fillPopChips, inInbox, kidsOf, loadCards, loadList,
  mSel, modelTier, pickerTid, placeDocked, renderBack, resolvedModel,
  savePrompts, showBanner, sideFold, statusDot, storeDocFile, syncCardsUI, sysScope,
  draftOf, setDraft, autosize, autosizeCask, makeBranchChip, saveLayoutNow,
  openLibrary, closeLibrary, closeLibraryPeek, closeLibraryMenu, renderLibrary, syncLibraryUI, openWindow, openDocModal, openExport, openPromoteBranch, checkSharedUpdates, refreshShareSync, deleteBranch,
  ingestClip, clipBranchesOf, articleToMarkdown, openPdfFromBlob, openShareClip, closeShareClip,
  confirmDeleteConvNow, folderMetaFor, folderHasSettings, editFolderPrompt, pickFilesForFolder,
  newChatIn, refileFolder, dropFolder, openFolderMenu, archiveConv, newFolderDialog, trashConv,
  setConvFlag, openPinnedBranch, openSavedMark, unpinRemoteBranch, toggleBranchMark,
  wikiPaneEl, renderWikiPane, updateWikiHeader, wikiChatPaneEl, renderWikiChatPane, updateWikiChatHeader,
  openWikiChatPane, openWikiPane, toggleWikiPane, selectWikiPage,
  syncWikiTopBtn, syncWikiTheme, keepWikiZoom, wikiBranches, wikiPagesList, wikiPageSnap, wikiPagesToc, wikiThreadStatus, wikiRefInfo, openWikiRef,
  foldBranchIntoWiki, editWikiPassage, undoWiki, redoWiki, revealWikiAnchor, flushWikiSpot, sampleWikiSpot, restoreWikiSpot, runWikiReadTool, openWikiSelPop,
});
Object.defineProperty(app, 'zen', { get: () => zen, enumerable: true, configurable: true });
syncPick();

/* ---------- boot ---------- */
window.__mathReady=()=>{
  if(mathReady)return;mathReady=true;
  if(conv&&conv.doc&&state.docState&&state.docState.loaded&&state.docState.kind!=='pdf')renderDocPane(true);
  if(conv&&conv.ui.open.includes('wiki'))renderWikiPane();
  if($('#cardsModal').classList.contains('show'))renderCards();
  // Replacing pane or canvas children here drops native text selections.
  // While restoring a reading spot, don't let the browser's own scroll
  // anchoring look like a user scroll and cancel holdPaneSpot.
  const restoring=[];
  for(const el of paneEls.values())if(el.__restoring){
    const pb=el.querySelector(':scope>.pb');
    if(pb)restoring.push([pb,pb.scrollTop]);
  }
  hydrateRich();
  for(const [pb,top] of restoring)if(pb.scrollTop!==top)pb.scrollTop=top;
};
// Keep #app sized to the real visual viewport when unzoomed (catches stale 100dvh after Android Chrome PWA
// reloads or resuming from background, as well as soft keyboards on browsers without interactive-widget).
// While pinch-zoomed (scale > 1), leave 100dvh and scroll offsets untouched so pinch-zooming never squishes
// or fights panning.
try{if('scrollRestoration' in history)history.scrollRestoration='manual'}catch(e){}
let vvhT=0,vvhScrollReset=false;
function resetViewportScroll(){
  const vv=window.visualViewport;
  if(vv&&vv.scale>1.01)return;
  if(vvhScrollReset)return;
  const root=document.documentElement,body=document.body;
  const offY=(vv&&vv.offsetTop>0.5)||window.scrollY>0||root.scrollTop>0||(body&&body.scrollTop>0);
  const offX=(vv&&vv.offsetLeft>0.5)||window.scrollX>0||root.scrollLeft>0||(body&&body.scrollLeft>0);
  if(!offY&&!offX)return;
  vvhScrollReset=true;
  try{
    window.scrollTo(0,0);
    if(root.scrollTop)root.scrollTop=0;
    if(root.scrollLeft)root.scrollLeft=0;
    if(body&&body.scrollTop)body.scrollTop=0;
    if(body&&body.scrollLeft)body.scrollLeft=0;
  }finally{vvhScrollReset=false}
}
function syncViewportHeight(){
  const vv=window.visualViewport,root=document.documentElement;
  if(!vv||!vv.height||vv.scale>1.01){
    if(root.style.getPropertyValue('--vvh'))root.style.removeProperty('--vvh');
    return;
  }
  const vh=Math.floor(vv.height);
  if(vh<=0)return;
  const appEl=$('#app'),prevH=appEl?appEl.getBoundingClientRect().height:0;
  const want=vh+'px',cur=root.style.getPropertyValue('--vvh');
  const atEnd=vh<prevH-1?[...paneEls.values()].filter(el=>{
    if(el.classList.contains('rail'))return false;
    const pb=el.querySelector(':scope>.pb');
    return pb&&pb.scrollHeight-pb.scrollTop-pb.clientHeight<8;
  }):[];
  if(cur!==want)root.style.setProperty('--vvh',want);
  resetViewportScroll();
  if(atEnd.length){
    for(const el of atEnd){
      const pb=el.querySelector(':scope>.pb');
      if(pb){pb.__autoScroll=true;pb.scrollTop=pb.scrollHeight;pb.__lastTop=pb.scrollTop;pb.__autoScroll=false}
    }
  }
}
function syncViewportSoon(){
  syncViewportHeight();
  requestAnimationFrame(syncViewportHeight);
  clearTimeout(vvhT);vvhT=setTimeout(syncViewportHeight,250);
}
syncViewportSoon();
window.visualViewport&&window.visualViewport.addEventListener('resize',syncViewportHeight);
window.visualViewport&&window.visualViewport.addEventListener('scroll',resetViewportScroll);
window.addEventListener('resize',syncViewportHeight);
window.addEventListener('pageshow',syncViewportSoon);
window.addEventListener('load',syncViewportSoon);
window.addEventListener('focus',syncViewportSoon);
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')syncViewportSoon()});

try{if(sessionStorage.getItem('digress:zen')==='1')setZen(true)}catch(e){}
setConv(newConv());
if(window.katex&&document.querySelector('link[href*="katex"]'))window.__mathReady();
// On a zoomed reload, scrolling to the initial composer can push the top bar or Zen tab offscreen;
// on touch screens, skip the initial auto-focus altogether (the soft keyboard won't open without a tap).
if(!matchMedia('(hover:none)').matches)paneEls.get('main')?.querySelector('textarea')?.focus({preventScroll:true});

let updateToastAt=0,swRegP=null,swSyncP=null,reloading=false;
// Before showing a dev-reload toast or reloading, pull any new sw.js build and wait for it to claim
// this tab. Otherwise location.reload() serves the previous cacheFirst build from the old worker,
// triggering a background SW update and a second "Update ready" toast right after reload.
const syncSwUpdate=(timeoutMs=4000)=>{
  if(swSyncP)return swSyncP;
  swSyncP=(async()=>{
    if(!('serviceWorker' in navigator)||!navigator.serviceWorker.controller||!swRegP)return false;
    const reg=await Promise.race([swRegP,new Promise(r=>setTimeout(()=>r(null),1000))]);
    if(!reg)return false;
    const prevCtrl=navigator.serviceWorker.controller;
    let ctrlChanged=false;
    const onEarlyCtrl=()=>{ctrlChanged=true};
    navigator.serviceWorker.addEventListener('controllerchange',onEarlyCtrl);
    try{
      await Promise.race([reg.update().catch(()=>{}),new Promise(r=>setTimeout(r,timeoutMs))]);
    }finally{
      navigator.serviceWorker.removeEventListener('controllerchange',onEarlyCtrl);
    }
    if(ctrlChanged||navigator.serviceWorker.controller!==prevCtrl)return true;
    const tracked=reg.installing||reg.waiting;
    if(!tracked)return false;
    return await new Promise(resolve=>{
      let done=false;
      const finish=(changed)=>{
        if(done)return;
        done=true;
        clearTimeout(timer);
        navigator.serviceWorker.removeEventListener('controllerchange',onCtrl);
        tracked.removeEventListener('statechange',onState);
        resolve(changed);
      };
      const onCtrl=()=>finish(true);
      const onState=()=>{
        if(navigator.serviceWorker.controller!==prevCtrl)finish(true);
        else if(tracked.state==='redundant')finish(false);
      };
      const timer=setTimeout(()=>finish(navigator.serviceWorker.controller!==prevCtrl),timeoutMs);
      navigator.serviceWorker.addEventListener('controllerchange',onCtrl);
      tracked.addEventListener('statechange',onState);
      if(navigator.serviceWorker.controller!==prevCtrl||tracked.state==='redundant')finish(navigator.serviceWorker.controller!==prevCtrl);
    });
  })().finally(()=>{swSyncP=null});
  return swSyncP;
};
const reloadSafe=async()=>{
  if(reloading)return;
  reloading=true;
  try{flushPaneSpots();flushDocSpot();flushWikiSpot()}catch(_){}
  const waits=[syncSwUpdate(3000).catch(()=>{})];
  if(unsaved())waits.push(Promise.race([flushNow(),new Promise(r=>setTimeout(r,1500))]).catch(()=>{}));
  try{await Promise.all(waits)}catch(_){}
  location.reload();
};
const notifyUpdate=()=>{
  if(reloading)return;
  const now=Date.now();
  if(now-updateToastAt<15000&&$('#toast')?.classList.contains('show'))return;
  updateToastAt=now;
  toast('Update ready',{label:'Reload',fn:reloadSafe},15000);
};
const onDevUpdate=async()=>{
  if(reloading)return;
  await syncSwUpdate();
  notifyUpdate();
};
if('serviceWorker' in navigator&&window.isSecureContext&&/^https?:$/.test(location.protocol)){
  const hadController=!!navigator.serviceWorker.controller;
  const onSwUpdate=()=>{if(hadController&&!reloading)notifyUpdate()};
  navigator.serviceWorker.addEventListener('controllerchange',onSwUpdate);
  swRegP=navigator.serviceWorker.register('sw.js').then(reg=>{if(hadController&&reg.waiting)onSwUpdate();return reg}).catch(e=>{console.warn('offline support unavailable',e);return null});
}
window.__digressUpdateToast=onDevUpdate;
if(window.__digressUpdatePending){window.__digressUpdatePending=false;onDevUpdate()}
const pendingShare = parseSharedQuery(location.search);
if (pendingShare) stripSharedQuery();
io.ready=initConnectors().catch(e=>{console.warn('connector setup failed',e);noServer()});
io.ready.then(async()=>{
  try{
    fillModelPicker();
    const cardsP=loadCards();
    const want=urlConv();
    const prefetched=want&&io.store&&!hostedParts(location.hash)&&!parseShareHash(location.hash)?io.store.get(want).catch(()=>null):null;
    await loadList();
    await maybeOpenLatest(prefetched);
    await cardsP;
    guardBack();
    if(pendingShare)openShareClip(pendingShare);
  }finally{window.__booted=true}
});
async function maybeOpenLatest(prefetched){
  const shareHash=(hostedParts(location.hash)||parseShareHash(location.hash))?location.hash:'';
  if(shareHash)try{history.replaceState(history.state,'',location.pathname+location.search)}catch(e){}
  const initParams=urlParams();
  try{
    if(!conv.order.main.length&&convList.length){
      const want=urlConv();
      if(want&&convList.some(x=>x.id===want)){await openConv(want,{prefetched});applyUrlTarget(initParams)}
      else{
        if(want)toast('That conversation isn’t here (it may have been deleted), so here’s the latest.');
        const latest=(io.offline&&io.store&&io.store.isCached?convList.find(c=>!c.trashed&&io.store.isCached(c.id)):null)||convList.find(c=>!c.trashed);
        if(latest)await openConv(latest.id);
      }
    }
  }finally{urlOn=true;showInUrl()}
  if(shareHash)await importShareHash(shareHash);
}
function showBanner(on,msg){
  const b=$('#banner');
  if(!on){b.style.display='none';b.textContent='';return}
  b.replaceChildren();
  const span=document.createElement('span');span.className='bmsg';span.textContent=msg||NO_SERVER;
  const x=document.createElement('button');x.type='button';x.className='bx';x.setAttribute('aria-label','Dismiss');x.title='Dismiss';x.innerHTML=ic('x');
  x.onclick=()=>{b.style.display='none'};
  b.append(span,x);
  b.style.display='flex';
}

/* ---------- Settings page (App & data: offline storage, sync, server storage, connections, shared links) ---------- */
const fmtMB=(b)=>b<1024*1024?`${Math.max(0,Math.round(b/1024))} KB`:`${(b/(1024*1024)).toFixed(1)} MB`;
const fmtSize=(b)=>b>=1024*1024?`${(b/(1024*1024)).toFixed(1)} MB`:b>0&&b<1024?`${b} B`:`${Math.max(0,Math.round(b/1024))} KB`;
const fmtShortDate=(ts)=>{if(!ts)return '';const d=new Date(ts),now=new Date(),sameYr=d.getFullYear()===now.getFullYear();return d.toLocaleDateString(undefined,sameYr?{month:'short',day:'numeric'}:{month:'short',day:'numeric',year:'numeric'})};
const stUI={cacheOpen:false,cacheTab:'convs',cacheSort:'size',cacheDir:'desc',cacheAll:false,cacheFilt:'',cacheData:{convs:[],files:[]},srvOpen:false,srvTab:'convs',srvSort:'size',srvDir:'desc',srvAll:false,srvFilt:'',srvData:null,srvErr:'',srvLoading:false};
const ST_LIMIT=15;
function matchStorageQuery(q,fields){
  const s=String(q||'').trim().toLowerCase();
  if(!s)return true;
  const hay=fields.filter(Boolean).join(' ').toLowerCase();
  return s.split(/\s+/).every(tok=>hay.includes(tok));
}
function sortStorageList(list,mode,dir,sizeOf,timeOf){
  const mul=dir==='asc'?1:-1;
  return [...list].sort((a,b)=>{
    const va=mode==='time'?timeOf(a):sizeOf(a),vb=mode==='time'?timeOf(b):sizeOf(b);
    if(va!==vb)return (va-vb)*mul;
    const ta=mode==='time'?sizeOf(a):timeOf(a),tb=mode==='time'?sizeOf(b):timeOf(b);
    return (tb-ta);
  });
}
function renderStorageSort(scope,mode,dir){
  const isTime=mode==='time',desc=dir!=='asc';
  const modeLbl=isTime?'By time':'By size';
  const modeTip=isTime?'Sorted by time. Click to sort by size.':'Sorted by size. Click to sort by time.';
  const [hi,lo]=isTime?['Newest first','Oldest first']:['Largest first','Smallest first'];
  const dirLbl=(desc?'↓ ':'↑ ')+(desc?hi:lo);
  const dirTip=(desc?hi:lo)+'. Switch to '+(desc?lo:hi).toLowerCase()+'.';
  return `<div class="st-sort" role="group" aria-label="Sort order">
    <button type="button" class="st-sbtn" data-st-sort="${scope}" title="${modeTip}">${modeLbl}</button>
    <button type="button" class="st-sbtn" data-st-dir="${scope}" title="${dirTip}">${dirLbl}</button>
  </div>`;
}
function closeSettingsPage(){$('#settingsPage').classList.remove('show')}
async function refreshServerStorage(){
  if(!io.storage||io.offline){stUI.srvData=null;stUI.srvErr='';stUI.srvLoading=false;return}
  stUI.srvLoading=true;stUI.srvErr='';
  try{
    stUI.srvData=await io.storage.usage();
  }catch(e){
    stUI.srvData=null;
    stUI.srvErr=(e&&e.message)||'Couldn’t load storage breakdown.';
  }finally{
    stUI.srvLoading=false;
  }
}
async function openSettingsPage(section){
  stUI.cacheAll=false;stUI.srvAll=false;stUI.cacheFilt='';stUI.srvFilt='';
  await Promise.all([refreshServerStorage(),renderSettingsPage()]);
  await renderSettingsPage();
  $('#settingsPage').classList.add('show');
  if(section){const el=$('#settingsPage .st-'+section);el&&el.scrollIntoView({block:'start'})}
}
function fileLabel(f){
  if(f.name)return f.name;
  const t=String(f.type||'');
  if(t==='application/pdf')return 'PDF document';
  if(t.startsWith('image/'))return 'Image';
  if(t.startsWith('text/'))return 'Text document';
  return 'Uploaded file';
}
function resolveCachedFileMeta(f,cachedConvs,srvData){
  const srvFile=srvData&&Array.isArray(srvData.files)?srvData.files.find(x=>x.id===f.id):null;
  if(srvFile)return {name:srvFile.name||'',kind:srvFile.kind,convs:srvFile.convs||[]};
  const convs=[];
  const seen=new Set();
  let name='';
  for(const c of convList){
    if(c&&c.asset===f.id&&!seen.has(c.id)){
      seen.add(c.id);
      if(!name&&c.docName)name=c.docName;
      convs.push({id:c.id,title:c.title||'',trashed:c.trashed||0});
    }
  }
  for(const c of cachedConvs){
    if(c&&(c.docAsset===f.id||(Array.isArray(c.assets)&&c.assets.includes(f.id)))&&!seen.has(c.id)){
      seen.add(c.id);
      if(!name&&c.docAsset===f.id&&c.docName)name=c.docName;
      convs.push({id:c.id,title:c.title||'',trashed:c.trashed||0});
    }
  }
  const t=String(f.type||'');
  const kind=name||t==='application/pdf'||t.startsWith('text/')?'doc':t.startsWith('image/')?'image':'file';
  return {name,kind,convs};
}
function renderRefLinks(convs){
  if(!convs||!convs.length)return '<span class="st-muted">Not linked to a conversation</span>';
  const prefix=convs.length>1?`Shared by ${convs.length} chats: `:'Used in ';
  const links=convs.map(c=>`<span class="st-ref"><button type="button" class="st-link" data-st-open="${esc(c.id)}">${esc(c.title||'Untitled')}</button>${c.trashed?'<span class="st-tag warn">Trashed</span>':''}<button type="button" class="ib st-mini" data-st-tab="${esc(c.id)}" title="Open in a new tab">${ic('ext')}</button></span>`).join('<span class="st-sep">·</span>');
  return `<span class="st-refs">${prefix}${links}</span>`;
}
function renderCacheBody(u,srvData){
  const convs=u.convs||[],files=u.files||[];
  const rawList=stUI.cacheTab==='files'?files:convs;
  const filt=stUI.cacheFilt.trim();
  const filtered=filt
    ? (stUI.cacheTab==='files'
      ? rawList.filter(f=>{
        const info=resolveCachedFileMeta(f,convs,srvData);
        return matchStorageQuery(filt,[info.name,fileLabel({name:info.name,type:f.type}),f.type,...info.convs.map(c=>c.title)]);
      })
      : rawList.filter(c=>matchStorageQuery(filt,[c.title,c.docName])))
    : rawList;
  const list=sortStorageList(filtered,stUI.cacheSort,stUI.cacheDir,(x)=>stUI.cacheTab==='files'?(x.bytes||0):(x.totalBytes??x.bytes??0),(x)=>x.lastUsed||x.updated||0);
  const shown=stUI.cacheAll?list:list.slice(0,ST_LIMIT);
  const showDate=stUI.cacheSort==='time';
  const rows=stUI.cacheTab==='files'
    ? shown.map(f=>{
      const info=resolveCachedFileMeta(f,convs,srvData);
      const primary=info.convs[0];
      const lbl=fileLabel({name:info.name,type:f.type});
      const dt=showDate?fmtShortDate(f.lastUsed):'';
      return `<div class="st-item" data-cache-file="${esc(f.id)}">
        <span class="st-ico">${ic(info.kind==='image'?'img':'doc')}</span>
        <div class="st-main">
          <div class="st-line">
            ${primary?`<button type="button" class="st-title" data-st-open="${esc(primary.id)}" title="Open conversation">${esc(lbl)}</button>`:`<span class="st-title st-plain">${esc(lbl)}</span>`}
            ${f.pinned?'<span class="st-tag">Pinned</span>':''}
          </div>
          <div class="st-meta">${renderRefLinks(info.convs)}${dt?` <span class="st-sep">·</span> <span>${esc(dt)}</span>`:''}</div>
        </div>
        <span class="st-size">${fmtSize(f.bytes)}</span>
        <div class="st-btns">
          ${primary?`<button type="button" class="ib" data-st-tab="${esc(primary.id)}" title="Open in a new tab">${ic('ext')}</button>`:''}
          <button type="button" class="ib" data-st-evict-file="${esc(f.id)}" title="Remove from this device’s cache">${ic('x')}</button>
        </div>
      </div>`;
    }).join('')
    : shown.map(c=>{
      const parts=[];
      if(c.docName)parts.push(c.docName);
      if(c.cachedFileBytes)parts.push(`${fmtSize(c.cachedFileBytes)} cached file${c.cachedFileCount>1?'s':''}`);
      parts.push(`${fmtSize(c.bytes)} chat`);
      const uncachedFiles=(c.assets?c.assets.length:0)-(c.cachedFileCount||0);
      if(uncachedFiles>0)parts.push(`${uncachedFiles} file${uncachedFiles===1?'':'s'} not cached`);
      if(showDate&&(c.lastUsed||c.updated))parts.push(fmtShortDate(c.lastUsed||c.updated));
      return `<div class="st-item" data-cache-conv="${esc(c.id)}">
        <span class="st-ico">${ic(c.docName?'doc':'chat')}</span>
        <div class="st-main">
          <div class="st-line">
            <button type="button" class="st-title" data-st-open="${esc(c.id)}" title="Open conversation">${esc(c.title||'Untitled')}</button>
            ${c.trashed?'<span class="st-tag warn">Trashed</span>':''}
            ${c.dirty?'<span class="st-tag warn">Unsynced</span>':''}
          </div>
          <div class="st-meta">${esc(parts.join(' · '))}</div>
        </div>
        <span class="st-size">${fmtSize(c.totalBytes??c.bytes)}</span>
        <div class="st-btns">
          <button type="button" class="ib" data-st-tab="${esc(c.id)}" title="Open in a new tab">${ic('ext')}</button>
          <button type="button" class="ib" data-st-evict-conv="${esc(c.id)}" ${c.dirty?'disabled title="Sync pending edits before removing from cache"':'title="Remove conversation and its unpinned cached files from this device"'}>${ic('x')}</button>
        </div>
      </div>`;
    }).join('');
  const empty=filt
    ? `<p class="st-empty">No cached ${stUI.cacheTab==='files'?'documents or files':'conversations'} matching “${esc(filt)}”.</p>`
    : `<p class="st-empty">No cached ${stUI.cacheTab==='files'?'documents or files':'conversations'} on this device.</p>`;
  return `${list.length?`<div class="st-list">${rows}</div>`:empty}${list.length>ST_LIMIT?`<button type="button" class="mbtn st-more" data-st="cacheAll">${stUI.cacheAll?'Show fewer':`Show all ${list.length}`}</button>`:''}`;
}
function renderCacheBreakdown(u,srvData){
  const convs=u.convs||[],files=u.files||[];
  const totalCount=convs.length+files.length;
  if(!totalCount)return '';
  const rawList=stUI.cacheTab==='files'?files:convs;
  const showFilt=rawList.length>1||!!stUI.cacheFilt;
  return `<details class="st-details" data-stdet="cache"${stUI.cacheOpen?' open':''}>
    <summary>What’s cached on this device (${totalCount} item${totalCount===1?'':'s'})</summary>
    <p class="cm-note" style="margin:8px 0 8px">Removing an item here only clears this browser’s local copy; it stays on the server.</p>
    <div class="st-bar">
      <div class="st-tabs" role="tablist">
        <button type="button" class="cm-cap${stUI.cacheTab==='convs'?' on':''}" data-st-ctab="convs">Conversations (${convs.length})</button>
        <button type="button" class="cm-cap${stUI.cacheTab==='files'?' on':''}" data-st-ctab="files">Documents &amp; files (${files.length})</button>
      </div>
      ${rawList.length>1?renderStorageSort('cache',stUI.cacheSort,stUI.cacheDir):''}
    </div>
    ${showFilt?`<div class="st-fwrap"><input type="search" class="st-filt" data-st-filt="cache" value="${esc(stUI.cacheFilt)}" placeholder="Filter cached ${stUI.cacheTab==='files'?'documents & files':'conversations'}…" aria-label="Filter cached items"></div>`:''}
    <div class="st-body" data-st-body="cache">${renderCacheBody(u,srvData)}</div>
  </details>`;
}
function renderSrvBody(d,cachedConvMap,cachedFileMap){
  const convs=d.convs||[],files=d.files||[];
  const rawList=stUI.srvTab==='files'?files:convs;
  const filt=stUI.srvFilt.trim();
  const filtered=filt
    ? (stUI.srvTab==='files'
      ? rawList.filter(f=>matchStorageQuery(filt,[f.name,fileLabel(f),f.type,...(f.convs||[]).map(c=>c.title)]))
      : rawList.filter(c=>matchStorageQuery(filt,[c.title,c.docName,c.folder])))
    : rawList;
  const list=sortStorageList(filtered,stUI.srvSort,stUI.srvDir,(x)=>stUI.srvTab==='files'?(x.bytes||0):(x.totalBytes||0),(x)=>x.updated||0);
  const shown=stUI.srvAll?list:list.slice(0,ST_LIMIT);
  const showDate=stUI.srvSort==='time';
  const rows=stUI.srvTab==='files'
    ? shown.map(f=>{
      const primary=(f.convs||[])[0];
      const lbl=fileLabel(f);
      const cf=cachedFileMap.get(f.id);
      const dt=showDate?fmtShortDate(f.updated):'';
      return `<div class="st-item" data-srv-file="${esc(f.id)}">
        <span class="st-ico">${ic(f.kind==='image'?'img':'doc')}</span>
        <div class="st-main">
          <div class="st-line">
            ${primary?`<button type="button" class="st-title" data-st-open="${esc(primary.id)}" title="Open conversation">${esc(lbl)}</button>`:`<span class="st-title st-plain">${esc(lbl)}</span>`}
            ${cf?`<button type="button" class="st-tag st-tag-btn" data-st-jump-cache="files" data-st-jump-q="${esc(lbl)}" title="${esc(fmtSize(cf.bytes))} cached on this device. Click to view in local cache.">Cached · ${esc(fmtSize(cf.bytes))}</button>`:''}
          </div>
          <div class="st-meta">${renderRefLinks(f.convs||[])}${dt?` <span class="st-sep">·</span> <span>${esc(dt)}</span>`:''}</div>
        </div>
        <span class="st-size">${fmtSize(f.bytes)}</span>
        <div class="st-btns">
          ${primary?`<button type="button" class="ib" data-st-tab="${esc(primary.id)}" title="Open in a new tab">${ic('ext')}</button>`:''}
        </div>
      </div>`;
    }).join('')
    : shown.map(c=>{
      const parts=[];
      if(c.docName)parts.push(c.docName);
      if(c.exclusiveFileBytes)parts.push(`${fmtSize(c.exclusiveFileBytes)} file${c.fileCount>1?'s':''}`);
      if(c.sharedFileBytes)parts.push(`${fmtSize(c.sharedFileBytes)} shared`);
      parts.push(`${fmtSize(c.chatBytes)} chat`);
      if(showDate&&c.updated)parts.push(fmtShortDate(c.updated));
      const cc=cachedConvMap.get(c.id);
      const cf=c.docAsset?cachedFileMap.get(c.docAsset):null;
      let cacheTag='';
      if(cc){
        const localSz=fmtSize(cc.totalBytes??cc.bytes);
        if(!c.fileCount||(cc.cachedFileCount||0)>=c.fileCount){
          cacheTag=`<button type="button" class="st-tag st-tag-btn" data-st-jump-cache="convs" data-st-jump-q="${esc(c.title||'')}" title="${esc(localSz)} cached on this device. Click to view in local cache.">Cached · ${esc(localSz)}</button>`;
        }else if(cc.cachedFileCount>0){
          cacheTag=`<button type="button" class="st-tag st-tag-btn" data-st-jump-cache="convs" data-st-jump-q="${esc(c.title||'')}" title="Chat + ${esc(fmtSize(cc.cachedFileBytes))} of ${esc(fmtSize(c.exclusiveFileBytes+c.sharedFileBytes))} files cached on this device. Click to view in local cache.">Partially cached · ${esc(localSz)}</button>`;
        }else{
          cacheTag=`<button type="button" class="st-tag st-tag-btn" data-st-jump-cache="convs" data-st-jump-q="${esc(c.title||'')}" title="Only the ${esc(fmtSize(cc.bytes))} chat is cached on this device; its files aren’t cached. Click to view in local cache.">Chat cached · ${esc(fmtSize(cc.bytes))}</button>`;
        }
      }else if(cf){
        cacheTag=`<button type="button" class="st-tag st-tag-btn" data-st-jump-cache="files" data-st-jump-q="${esc(c.docName||c.title||'')}" title="Document file (${esc(fmtSize(cf.bytes))}) is cached on this device, not the chat. Click to view in local cache.">File cached · ${esc(fmtSize(cf.bytes))}</button>`;
      }
      return `<div class="st-item" data-srv-conv="${esc(c.id)}">
        <span class="st-ico">${ic(c.docName?'doc':'chat')}</span>
        <div class="st-main">
          <div class="st-line">
            <button type="button" class="st-title" data-st-open="${esc(c.id)}" title="Open conversation">${esc(c.title||'Untitled')}</button>
            ${c.trashed?'<span class="st-tag warn">Trashed</span>':''}
            ${c.archived?'<span class="st-tag">Archived</span>':''}
            ${cacheTag}
          </div>
          <div class="st-meta">${esc(parts.join(' · '))}</div>
        </div>
        <span class="st-size">${fmtSize(c.totalBytes)}</span>
        <div class="st-btns">
          <button type="button" class="ib" data-st-tab="${esc(c.id)}" title="Open in a new tab">${ic('ext')}</button>
        </div>
      </div>`;
    }).join('');
  const empty=filt
    ? `<p class="st-empty">No ${stUI.srvTab==='files'?'documents or files':'conversations'} matching “${esc(filt)}”.</p>`
    : `<p class="st-empty">No ${stUI.srvTab==='files'?'uploaded documents or files':'conversations'} stored yet.</p>`;
  return `${list.length?`<div class="st-list">${rows}</div>`:empty}${list.length>ST_LIMIT?`<button type="button" class="mbtn st-more" data-st="srvAll">${stUI.srvAll?'Show fewer':`Show all ${list.length}`}</button>`:''}`;
}
function renderServerStorageSection(cachedConvMap,cachedFileMap){
  if(!io.storage&&!io.offline)return '';
  const isDemo=!io.cache&&!!io.storage;
  const heading=isDemo?'Storage breakdown':'Server storage (synced)';
  if(io.offline){
    return `<section class="acsec st-server-storage">
      <h2>${heading}</h2>
      <p class="cm-note">You’re offline. Reconnect to the server to inspect synced storage usage across all conversations and documents.</p>
    </section>`;
  }
  if(stUI.srvLoading&&!stUI.srvData){
    return `<section class="acsec st-server-storage">
      <h2>${heading}</h2>
      <p class="cm-note">Measuring storage…</p>
    </section>`;
  }
  if(stUI.srvErr&&!stUI.srvData){
    return `<section class="acsec st-server-storage">
      <h2>${heading}</h2>
      <p class="cm-note">${esc(stUI.srvErr)}</p>
      <div class="st-acts"><button type="button" class="mbtn" data-st="refreshStorage">Try again</button></div>
    </section>`;
  }
  const d=stUI.srvData;
  if(!d)return '';
  const convs=d.convs||[],files=d.files||[];
  const rawList=stUI.srvTab==='files'?files:convs;
  const showFilt=rawList.length>1||!!stUI.srvFilt;
  const totalItems=convs.length+files.length;
  const breakdown=totalItems?`<details class="st-details" data-stdet="srv"${stUI.srvOpen?' open':''}>
    <summary>Browse conversations &amp; files (${convs.length} conversation${convs.length===1?'':'s'} · ${files.length} file${files.length===1?'':'s'})</summary>
    <div class="st-bar">
      <div class="st-tabs" role="tablist">
        <button type="button" class="cm-cap${stUI.srvTab==='convs'?' on':''}" data-st-stab="convs">Conversations (${convs.length})</button>
        <button type="button" class="cm-cap${stUI.srvTab==='files'?' on':''}" data-st-stab="files">Documents &amp; files (${files.length})</button>
      </div>
      ${rawList.length>1?renderStorageSort('srv',stUI.srvSort,stUI.srvDir):''}
    </div>
    ${showFilt?`<div class="st-fwrap"><input type="search" class="st-filt" data-st-filt="srv" value="${esc(stUI.srvFilt)}" placeholder="Filter ${stUI.srvTab==='files'?'documents & files':'conversations'}…" aria-label="Filter synced storage items"></div>`:''}
    <div class="st-body" data-st-body="srv">${renderSrvBody(d,cachedConvMap,cachedFileMap)}</div>
  </details>`:'';
  return `<section class="acsec st-server-storage">
    <h2>${heading}</h2>
    <p class="cm-note">${isDemo
      ?'Space used by conversations and documents in this browser’s IndexedDB. Expand below to browse and open items.'
      :'Space used by all synced conversations and uploaded documents on the server. Shared files are counted once in the total.'}</p>
    <div class="cm-grid">
      <span class="cm-k">Total used</span>
      <span class="cm-v">${fmtSize(d.totalBytes)}</span>
      <span class="cm-k">Conversations</span>
      <span class="cm-v">${convs.length} · ${fmtSize(d.convBytes)}</span>
      <span class="cm-k">Documents &amp; files</span>
      <span class="cm-v">${files.length} · ${fmtSize(d.fileBytes)}${d.unreferencedFileBytes?` (incl. ${fmtSize(d.unreferencedFileBytes)} pending cleanup)`:''}</span>
    </div>
    ${breakdown}
  </section>`;
}
async function renderSettingsPage(){
  const w=$('#settingsPage .acwrap');
  if(!w)return;
  const [s,u]=io.cache?await Promise.all([io.cache.stats(),io.cache.listUsage()]):[null,{convs:[],files:[]}];
  stUI.cacheData=u;
  const cachedConvMap=new Map((u.convs||[]).map(c=>[c.id,c]));
  const cachedFileMap=new Map((u.files||[]).map(f=>[f.id,f]));
  const curCapMB=s?Math.round(s.files.cap/(1024*1024)):0;
  const pending=s?(s.dirtyCount+s.tombstoneCount):0;
  const hasShares=!!(io.sharing&&io.sharing.list);
  const canConns=!!(io.llm&&io.llm.connections);
  w.innerHTML=`
    <div class="achead"><h1>Settings</h1><span class="sp"></span><button class="ib" data-st="close" title="Close (Esc)">${ic('x')}</button></div>
    <p class="st-sub">App &amp; data — offline storage, sync, connections, and shared links. For AI &amp; model behavior, open <b>Prompts</b>.</p>
    <section class="acsec st-storage">
      <h2>Offline storage &amp; sync (this device)</h2>
      ${s?`
        <p class="cm-note">Digress keeps a bounded copy of recent conversations and opened documents in this browser’s disk storage (IndexedDB) so reading and edits keep working on flaky connections.</p>
        <div class="cm-grid">
          <span class="cm-k">Conversations cached</span>
          <span class="cm-v">${s.convs.count} · ${fmtMB(s.convs.bytes)} / ${Math.round(s.convs.cap/(1024*1024))} MB</span>
          <span class="cm-k">Documents &amp; files cached</span>
          <span class="cm-v">${s.files.count} · ${fmtMB(s.files.bytes)} / ${curCapMB} MB${s.files.pinnedCount?` (+${s.files.pinnedCount} pinned, ${fmtMB(s.files.pinnedBytes)})`:''}</span>
          <span class="cm-k">Sync status</span>
          <span class="cm-v">${pending?`${pending} change${pending===1?'':'s'} waiting to sync`:(io.offline?'Offline (reading from cache)':'All caught up')}</span>
        </div>
        <div class="cm-k" style="font-size:12.5px">Document cache limit (this device)</div>
        <div class="cm-caps">${FILE_CAP_PRESETS_MB.map(mb=>`<button type="button" class="cm-cap${mb===curCapMB?' on':''}" data-cap="${mb}">${mb} MB</button>`).join('')}</div>
        <div class="st-acts">
          ${pending&&!io.offline?'<button type="button" class="mbtn primary" data-st="sync">Sync now</button>':''}
          <button type="button" class="mbtn" data-st="clearFiles">Clear cached files</button>
          <button type="button" class="mbtn danger" data-st="clearAll">Clear cache</button>
        </div>
        ${renderCacheBreakdown(u,stUI.srvData)}
      `:`<p class="cm-note">This browser demo already stores all your data locally in IndexedDB.</p>`}
    </section>
    ${renderServerStorageSection(cachedConvMap,cachedFileMap)}
    ${canConns?`
    <section class="acsec st-conns">
      <h2>Model connections</h2>
      <div class="st-row">
        <p class="cm-note" style="margin:0">Manage connected providers, API keys, and active model routes.</p>
        <button type="button" class="mbtn" data-st="conns">Manage connections</button>
      </div>
    </section>`:''}
    ${hasShares?`
    <section class="acsec st-shares">
      <h2>Shared links</h2>
      <div class="st-row">
        <p class="cm-note" style="margin:0">View, copy, or retire hosted conversation snapshots published from this server.</p>
        <button type="button" class="mbtn" id="sharedLinks" data-st="shares">${ic('link')} Manage shared links</button>
      </div>
    </section>`:''}`;
}
$('#settingsPage').addEventListener('toggle',(e)=>{
  const d=e.target;
  if(!d||!d.matches)return;
  if(d.matches('[data-stdet="cache"]'))stUI.cacheOpen=!!d.open;
  else if(d.matches('[data-stdet="srv"]'))stUI.srvOpen=!!d.open;
},true);
$('#settingsPage').addEventListener('auxclick',(e)=>{
  if(e.button!==1)return;
  const openBtn=e.target.closest('[data-st-open]');
  if(openBtn){e.preventDefault();openWindow(openBtn.dataset.stOpen)}
});
$('#settingsPage').addEventListener('input',(e)=>{
  const inp=e.target.closest&&e.target.closest('[data-st-filt]');
  if(!inp)return;
  const scope=inp.dataset.stFilt;
  if(scope==='cache'){
    stUI.cacheFilt=inp.value;stUI.cacheAll=false;
    const b=$('#settingsPage [data-st-body="cache"]');
    if(b)b.innerHTML=renderCacheBody(stUI.cacheData,stUI.srvData);
  }else if(scope==='srv'&&stUI.srvData){
    stUI.srvFilt=inp.value;stUI.srvAll=false;
    const u=stUI.cacheData||{convs:[],files:[]};
    const b=$('#settingsPage [data-st-body="srv"]');
    if(b)b.innerHTML=renderSrvBody(stUI.srvData,new Map((u.convs||[]).map(c=>[c.id,c])),new Map((u.files||[]).map(f=>[f.id,f])));
  }
});
$('#settingsPage').addEventListener('keydown',(e)=>{
  if(e.key!=='Escape')return;
  const inp=e.target.closest&&e.target.closest('[data-st-filt]');
  if(inp&&inp.value){
    e.preventDefault();e.stopPropagation();
    inp.value='';
    inp.dispatchEvent(new Event('input',{bubbles:true}));
  }
},true);
$('#settingsPage').addEventListener('click',async(e)=>{
  const jumpBtn=e.target.closest('[data-st-jump-cache]');
  if(jumpBtn&&io.cache){
    stUI.cacheOpen=true;
    stUI.cacheTab=jumpBtn.dataset.stJumpCache==='files'?'files':'convs';
    stUI.cacheFilt=jumpBtn.dataset.stJumpQ||'';
    stUI.cacheAll=false;
    await renderSettingsPage();
    const det=$('#settingsPage [data-stdet="cache"]');
    if(det)det.scrollIntoView({behavior:'smooth',block:'start'});
    return;
  }
  const tabBtn=e.target.closest('[data-st-tab]');
  if(tabBtn){openWindow(tabBtn.dataset.stTab);return}
  const openBtn=e.target.closest('[data-st-open]');
  if(openBtn){
    const id=openBtn.dataset.stOpen;
    if(e.metaKey||e.ctrlKey||e.shiftKey){openWindow(id);return}
    if(!leaveOk())return;
    closeSettingsPage();
    BACK.length=0;renderBack();
    if(innerWidth<760)$('#app').classList.remove('sideopen');
    $('#app').classList.remove('zenside');
    openConv(id);
    return;
  }
  const ctab=e.target.closest('[data-st-ctab]');
  if(ctab){stUI.cacheTab=ctab.dataset.stCtab;stUI.cacheOpen=true;stUI.cacheAll=false;await renderSettingsPage();return}
  const stab=e.target.closest('[data-st-stab]');
  if(stab){stUI.srvTab=stab.dataset.stStab;stUI.srvOpen=true;stUI.srvAll=false;await renderSettingsPage();return}
  const sortBtn=e.target.closest('[data-st-sort]');
  if(sortBtn){
    if(sortBtn.dataset.stSort==='cache'){stUI.cacheSort=stUI.cacheSort==='size'?'time':'size';stUI.cacheDir='desc';stUI.cacheOpen=true}
    else{stUI.srvSort=stUI.srvSort==='size'?'time':'size';stUI.srvDir='desc';stUI.srvOpen=true}
    await renderSettingsPage();
    return;
  }
  const dirBtn=e.target.closest('[data-st-dir]');
  if(dirBtn){
    if(dirBtn.dataset.stDir==='cache'){stUI.cacheDir=stUI.cacheDir==='desc'?'asc':'desc';stUI.cacheOpen=true}
    else{stUI.srvDir=stUI.srvDir==='desc'?'asc':'desc';stUI.srvOpen=true}
    await renderSettingsPage();
    return;
  }
  const evConv=e.target.closest('[data-st-evict-conv]');
  if(evConv&&io.cache){
    const id=evConv.dataset.stEvictConv;
    const ok=io.store&&io.store.evictCached?await io.store.evictCached(id,{withFiles:true}):await io.cache.evictConv(id,{withFiles:true});
    toast(ok?'Removed from this device’s cache.':'Sync pending edits before removing this conversation from cache.');
    if(ok)renderConvList();
    stUI.cacheOpen=true;
    await renderSettingsPage();
    return;
  }
  const evFile=e.target.closest('[data-st-evict-file]');
  if(evFile&&io.cache){
    await io.cache.deleteFile(evFile.dataset.stEvictFile);
    toast('Removed file from this device’s cache.');
    stUI.cacheOpen=true;
    await renderSettingsPage();
    return;
  }
  const capBtn=e.target.closest('[data-cap]');
  if(capBtn&&io.cache){
    await io.cache.setFileCapBytes(Number(capBtn.dataset.cap)*1024*1024);
    await renderSettingsPage();
    return;
  }
  const act=e.target.closest('[data-st]');
  if(!act)return;
  const k=act.dataset.st;
  if(k==='close')closeSettingsPage();
  else if(k==='conns'){openConnections()}
  else if(k==='shares'){openSharedLinks()}
  else if(k==='cacheAll'){stUI.cacheAll=!stUI.cacheAll;stUI.cacheOpen=true;await renderSettingsPage()}
  else if(k==='srvAll'){stUI.srvAll=!stUI.srvAll;stUI.srvOpen=true;await renderSettingsPage()}
  else if(k==='refreshStorage'){await refreshServerStorage();await renderSettingsPage()}
  else if(k==='clearFiles'&&io.cache){await io.cache.clearFiles({keepPinned:false});toast('Cleared cached documents.');await renderSettingsPage()}
  else if(k==='clearAll'&&io.cache){await io.cache.clearAll({includeDirty:false});if(io.store&&io.store.refreshCached)await io.store.refreshCached();renderConvList();toast('Cleared offline cache (pending edits kept).');await renderSettingsPage()}
  else if(k==='sync'&&io.store&&io.store.flushDirty){
    const ok=await io.store.flushDirty(mergeOfflineConv);
    toast(ok?'All offline changes synced.':'Couldn’t reach the server yet.');
    if(ok){loadList();await refreshServerStorage()}
    await renderSettingsPage();
  }
});
