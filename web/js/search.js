// Search & navigation: per-conversation index, Cmd+K palette, Describe-it-instead, hit landing, and Back stack.
import { esc, trunc, plain, mathPlain, indexEntries, idxPages, sigOf, linedText, extractMarkdownSection, extractConvMarks, clipBodyText } from './text.js';
import { KIND, reEsc, WB, qWords, foldTerm, foldKeep, MS_OPTIONS, searchMini, matchCards, cardMatchesFront } from './searchrank.js';
import { state, app, io, settings, saveSettings, paneEls, PALETTE, $, ic, qid, T, color, ancestors, hiddenNow } from './state.js';
import { screenScale } from './media.js';
import { invalidate } from './redraw.js';

export function createSearch() {
  Object.defineProperties(state, {
    hitSticky: { get: () => hitSticky, set: (v) => { hitSticky = v; }, enumerable: true, configurable: true },
    hitTimer: { get: () => hitTimer, set: (v) => { hitTimer = v; }, enumerable: true, configurable: true },
  });
  const applyCam = (...a) => app.applyCam(...a);
  const closeModels = (...a) => app.closeModels(...a);
  const contentScale = (...a) => app.contentScale(...a);
  const curPane = (...a) => app.curPane(...a);
  const cvState = (...a) => app.cvState(...a);
  const focusCard = (...a) => app.focusCard(...a);
  const goToPage = (...a) => app.goToPage(...a);
  const hidePop = (...a) => app.hidePop(...a);
  const hideTip = (...a) => app.hideTip(...a);
  const keyClose = (...a) => app.keyClose(...a);
  const loadScript = (...a) => app.loadScript(...a);
  const markCur = (...a) => app.markCur(...a);
  const modelMenuAnchor = (...a) => app.modelMenuAnchor(...a);
  const metaOf = (...a) => app.metaOf(...a);
  const modelsOpen = (...a) => app.modelsOpen(...a);
  const openConv = (...a) => app.openConv(...a);
  const openModelMenu = (...a) => app.openModelMenu(...a);
  const openThread = (...a) => app.openThread(...a);
  const rememberSpot = (...a) => app.rememberSpot(...a);
  const revealAnchor = (...a) => app.revealAnchor(...a);
  const revealMsg = (...a) => app.revealMsg(...a);
  const revealPane = (...a) => app.revealPane(...a);
  const save = (...a) => app.save(...a);
  const setView = (...a) => app.setView(...a);
  const setZen = (...a) => app.setZen(...a);
  const titleModel = (...a) => app.titleModel(...a);
  const toast = (...a) => app.toast(...a);
  const toggleCollapse = (...a) => app.toggleCollapse(...a);
  /* ---------- search: a per-conversation text index (kept separately, updated on save) + BM25 ranking ---------- */
const IDX={map:new Map(),loaded:false,loading:null,ms:null,dirty:true,dirtyIds:new Set(),indexedIds:new Map(),lastSig:new Map(),docSig:new Map(),backfilling:false};
function idxTouch(id){if(id)IDX.dirtyIds.add(id);else IDX.dirty=true}
let miniP=null;
function loadMini(){if(!miniP)miniP=loadScript('https://cdn.jsdelivr.net/npm/minisearch@7.1.0/dist/umd/index.js').catch(e=>{miniP=null;throw e});return miniP}
/* The search index holds passages, not whole messages: each message and document page is split into
   paragraphs packed to about PASS characters (code blocks never split), and each passage after the first
   starts with the last ~OVERLAP characters of the one before (`o` = how many), so a phrase across a boundary
   is still found. Nothing is cut off: every word of every message is searchable, a passage that has all
   the search words is usually the one you want, and a result points at its passage (`n`). IDXV marks the
   format; indexes written by an older one are rebuilt (idxBackfill). */
const IDXV=2;   // passages, indexEntries, idxPages, sigOf live in ./text.js
async function idxWrite(c,pages){
  if(!io.index)return;
  const serverSearch=!!(io.index&&io.index.search);
  let keepDoc=false;
  if(serverSearch&&c.doc){
    if(pages){
      const ds=pages.length+':'+(pages[0]||'').slice(0,80)+':'+pages.reduce((n,p)=>n+p.length,0);
      if(IDX.docSig.get(c.id)===ds){keepDoc=true;pages=null}
      else IDX.docSig.set(c.id,ds);
    }else keepDoc=true;
  }else if(!pages&&c.doc){
    let old=IDX.map.get(c.id);
    if(old)pages=idxPages(old);
  }
  const E=indexEntries(c,pages),sig=(keepDoc?'K:':'')+sigOf(E);
  if(IDX.lastSig.get(c.id)===sig&&(serverSearch||(IDX.map.get(c.id)||{}).v===IDXV))return;
  const d={id:c.id,v:IDXV,rev:c.rev||0,updated:c.updated||Date.now(),sig,e:E,...(keepDoc?{keepDoc:true}:{})};
  IDX.lastSig.set(c.id,sig);
  if(!serverSearch){IDX.map.set(c.id,d);idxTouch(c.id)}
  try{await io.index.put(c.id,d)}
  catch(e){console.warn('index write failed',e);IDX.lastSig.delete(c.id);if(!keepDoc)IDX.docSig.delete(c.id)}
}
async function idxDelete(id){IDX.map.delete(id);IDX.lastSig.delete(id);IDX.docSig.delete(id);idxTouch(id);try{io.index&&await io.index.remove(id)}catch(e){}}
function idxLoadAll(){
  if(IDX.loaded)return Promise.resolve();
  if(!IDX.loading)IDX.loading=(async()=>{
    try{
      await io.ready;
      for(const {id,data} of await io.index.list()){IDX.map.set(id,data);IDX.lastSig.set(id,data.sig)}
    }catch(e){console.warn('index load failed',e)}
    IDX.loaded=true;IDX.dirty=true;
  })();
  return IDX.loading;
}
/* index any conversation that has no entry yet, changed since, or was indexed in an older format */
async function idxBackfill(onProgress){
  if(IDX.backfilling||!io.store)return;IDX.backfilling=true;
  try{
    const stale=state.convList.filter(c=>c.id!==(state.conv&&state.conv.id)&&(!IDX.map.has(c.id)||IDX.map.get(c.id).v!==IDXV||(IDX.map.get(c.id).updated||0)<(c.updated||0)));
    let i=0;
    for(const c of stale){
      onProgress&&onProgress(++i,stale.length);
      let data=null;
      try{data=await io.store.get(c.id)}catch(e){}
      if(data)await idxWrite({...data,id:c.id},null);
    }
  }finally{IDX.backfilling=false}
}
function idxDocsFor(cid){
  const d=(state.conv&&state.conv.id===cid)?{id:cid,e:indexEntries(state.conv,state.docState&&state.docState.key===cid&&state.docState.loaded?state.docState.pages:idxPages(IDX.map.get(cid)))}:IDX.map.get(cid);
  return d&&d.e?d.e.map((en,i)=>({id:cid+'|'+i,cid,...en})):[];
}
async function idxEngine(){
  await loadMini();
  if(state.conv&&!IDX.indexedIds.has(state.conv.id))IDX.dirtyIds.add(state.conv.id);
  if(IDX.ms&&!IDX.dirty){
    if(IDX.dirtyIds.size){
      for(const cid of IDX.dirtyIds){
        const prev=IDX.indexedIds.get(cid);
        if(prev)for(const docId of prev)try{IDX.ms.discard(docId)}catch(_){}
        const docs=idxDocsFor(cid);
        if(docs.length){IDX.ms.addAll(docs);IDX.indexedIds.set(cid,docs.map(x=>x.id))}
        else IDX.indexedIds.delete(cid);
      }
      IDX.dirtyIds.clear();
      if(IDX.ms.dirtCount>500)try{IDX.ms.vacuum()}catch(_){}
    }
    return IDX.ms;
  }
  const ms=new MiniSearch(MS_OPTIONS);   // its rules (and the ranking below) are in ./searchrank.js
  const ids=new Set(IDX.map.keys());if(state.conv)ids.add(state.conv.id);
  IDX.indexedIds.clear();
  const docs=[];
  for(const cid of ids){const ds=idxDocsFor(cid);if(ds.length){IDX.indexedIds.set(cid,ds.map(x=>x.id));for(const x of ds)docs.push(x)}}
  ms.addAll(docs);IDX.ms=ms;IDX.dirty=false;IDX.dirtyIds.clear();return ms;
}
/* ---------- search palette ---------- */
const PAL={
  results:[],sel:0,timer:0,q:'',scope:'all',filter:'recent',drillCid:'',drillFromCid:'',stid:null,
  running:null,ai:null,marked:false,scopeOpen:false,
  runAbort:null,runUnverified:false,
  prevToken:0,prevTimer:0,prevAbort:null,prevMarks:[],
};
const palConvCache=new Map();
let palPrevPref=null;try{const v=localStorage.getItem('digress:palprev');if(v==='0'||v==='1')palPrevPref=v==='1'}catch(_){}
const palPrevEnabled=()=>palPrevPref===null?innerWidth>=760:palPrevPref;
let palMax=(()=>{try{return localStorage.getItem('digress:pal-max')==='1'}catch(_){return false}})();
const clampPalSplit=(v,lo,hi,def)=>{if(v==null||v==='')return def;const n=Number(v);return Number.isFinite(n)?Math.max(lo,Math.min(hi,Math.round(n*10)/10)):def};
let palSplitX=(()=>{try{return clampPalSplit(localStorage.getItem('digress:palprev-split-x'),24,72,44)}catch(_){return 44}})();
let palSplitY=(()=>{try{return clampPalSplit(localStorage.getItem('digress:palprev-split-y'),22,76,46)}catch(_){return 46}})();
function applyPalSplit(){
  const sp=document.querySelector('#pal .brpal-split');
  if(!sp)return;
  sp.style.setProperty('--brp-split-x',palSplitX+'%');
  sp.style.setProperty('--brp-split-y',palSplitY+'%');
}
function syncPalMaxLayout(){
  const pal=$('#pal'),btn=$('#palMax');
  if(!pal)return;
  pal.classList.toggle('max',!!palMax);
  if(btn){
    btn.innerHTML=ic(palMax?'unfocus':'expand');
    btn.setAttribute('aria-pressed',String(!!palMax));
    btn.title=palMax?'Restore window size':'Expand to full screen';
    btn.setAttribute('aria-label',btn.title);
  }
}
function syncPalPrevLayout(){
  const pal=$('#pal'),prev=$('#palPrev'),tog=$('#palPrevTog'),res=$('#palResizer');
  if(!pal||!prev)return;
  const on=palPrevEnabled();
  pal.classList.toggle('with-prev',on);
  prev.hidden=!on;
  if(res)res.hidden=!on;
  applyPalSplit();
  syncPalMaxLayout();
  if(tog){
    tog.classList.toggle('on',on);
    tog.setAttribute('aria-pressed',String(on));
    tog.innerHTML=`${ic('eye')}<span>Preview</span>`;
  }
}
function fmtDayShort(ts){
  if(!ts)return '';
  const d=new Date(ts),now=new Date();
  const dk=`${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  const tk=`${now.getFullYear()}-${now.getMonth()}-${now.getDate()}`;
  if(dk===tk)return 'Today';
  const y=new Date(now.getFullYear(),now.getMonth(),now.getDate()-1);
  if(dk===`${y.getFullYear()}-${y.getMonth()}-${y.getDate()}`)return 'Yesterday';
  try{return d.toLocaleDateString([],d.getFullYear()===now.getFullYear()?{month:'short',day:'numeric'}:{month:'short',day:'numeric',year:'numeric'})}catch(_){return ''}
}
function fmtRelShort(ts){
  if(!ts)return '';
  const diff=Math.max(0,Date.now()-ts);
  if(diff<45000)return 'just now';
  if(diff<3600000)return `${Math.max(1,Math.round(diff/60000))}m ago`;
  if(diff<86400000)return `${Math.round(diff/3600000)}h ago`;
  return fmtDayShort(ts);
}
function fmtStampShort(ts){
  if(!ts)return '';
  const day=fmtDayShort(ts);
  let clk='';
  try{clk=new Date(ts).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})}catch(_){}
  return day&&clk?`${day} · ${clk}`:(day||clk);
}
/* Where a search looks: everywhere, this conversation (or any drilled-in conversation), one thread, or cards.
   Tab cycles scopes; ArrowRight drills into a conversation's branches. */
const scopeTid=()=>{const ok=t=>t&&state.conv&&(t==='doc'?!!state.conv.doc:!!T(t));const lp=app.CANVAS_MOD.lastPane;return lp&&state.conv&&lp.cid===state.conv.id&&ok(lp.tid)?lp.tid:'main'};
const activeScopeCid=()=>PAL.scope==='conv'?(PAL.drillCid||(state.conv&&state.conv.id)||''):(state.conv?state.conv.id:'');
function threadName(tid){return tid==='doc'?'The document':tid==='main'?'Main thread':'Thread “'+trunc((T(tid)&&T(tid).title)||'Branch',32)+'”'}
const hasCards=()=>!!(app.CARDS&&[...app.CARDS.values()].some(c=>!app.cardHeld(c)));
function scopeOpts(){
  const opts=state.conv?[['all','Everywhere','globe'],['conv','This conversation','chat'],['thread',threadName(PAL.stid),PAL.stid==='doc'?'doc':'branch']]:hasCards()?[['all','Everywhere','globe']]:[];
  if(hasCards())opts.push(['cards','Cards','cards']);
  return opts;
}
function closeScopeMenu(){
  PAL.scopeOpen=false;
  const menu=$('#palScope'),btn=$('#palScopeBtn');
  if(menu)menu.hidden=true;
  if(btn)btn.setAttribute('aria-expanded','false');
}
function openScopeMenu(){
  const menu=$('#palScope'),btn=$('#palScopeBtn');
  if(!menu||!btn)return;
  PAL.scopeOpen=true;
  menu.hidden=false;
  btn.setAttribute('aria-expanded','true');
  const r=btn.getBoundingClientRect();
  const mw=Math.min(280,Math.max(190,menu.offsetWidth||210));
  const left=Math.max(8,Math.min(r.left,innerWidth-mw-8));
  const top=Math.min(r.bottom+5,innerHeight-menu.offsetHeight-8);
  menu.style.left=left+'px';
  menu.style.top=Math.max(8,top)+'px';
}
function renderScope(){
  const box=$('#palScope'),btn=$('#palScopeBtn'),xb=$('#palScopeX'),opts=scopeOpts();
  if(!opts.length){
    if(box)box.innerHTML='';
    PAL.scope='all';PAL.drillCid='';
    if(btn){btn.innerHTML=`<span class="pscope-lbl">Everywhere</span>${ic('chev')}`;btn.classList.remove('drilled')}
    if(xb)xb.hidden=true;
    $('#palIn').placeholder='Search conversations, highlights, takeaways, documents…';
    return;
  }
  if(!PAL.drillCid&&!opts.some(([v])=>v===PAL.scope))PAL.scope='all';
  const tips={all:'Search & jump across every conversation',conv:'Search & browse this conversation',thread:'Search only this thread',cards:'Search your flashcards'};
  if(box){
    box.innerHTML=opts.map(([v,,ico])=>{
      const on=!PAL.drillCid&&PAL.scope===v;
      return `<button type="button" role="menuitemradio" aria-checked="${on}" data-pscope="${v}" class="${on?'on':''}">${ic(ico)}<span class="psm-t"></span><span class="psm-chk">${ic('check')}</span></button>`;
    }).join('');
    [...box.children].forEach((b,i)=>{b.querySelector('.psm-t').textContent=opts[i][1];b.title=tips[opts[i][0]]||''});
  }
  const drilled=!!(PAL.scope==='conv'&&PAL.drillCid);
  if(btn){
    let lbl='Everywhere';
    if(drilled){const m=convMeta(PAL.drillCid);lbl=trunc(m.title||'Conversation',24)}
    else{const cur=opts.find(([v])=>v===PAL.scope);lbl=cur?cur[1]:'Everywhere'}
    btn.classList.toggle('drilled',drilled);
    btn.innerHTML=`<span class="pscope-lbl"></span>${drilled?'':ic('chev')}`;
    btn.querySelector('.pscope-lbl').textContent=lbl;
    btn.title=drilled?`Scoped to “${convMeta(PAL.drillCid).title||'Conversation'}” (click to switch scope)`:`Scope: ${lbl} (Tab to cycle)`;
  }
  if(xb){xb.hidden=!drilled;if(drilled)xb.innerHTML=ic('x')}
  $('#palIn').placeholder=PAL.scope==='cards'
    ?'Search flashcards (front, back, quote, conversation)…'
    :PAL.scope==='thread'?(PAL.stid==='doc'?'Search the document…':'Search this thread…')
    :PAL.scope==='conv'?(drilled?`Filter branches or search “${trunc(convMeta(PAL.drillCid).title||'conversation',26)}”…`:'Filter branches or search this conversation…')
    :'Search or jump across conversations…';
}
function convColor(c,t){
  if(!t||!t.parent)return 'var(--accent)';
  const idx=Number.isInteger(t.colorIdx)?t.colorIdx:0;
  return PALETTE[idx%PALETTE.length]||'var(--accent)';
}
function activeConvItems(){
  const items=state.convList.map(c=>state.conv&&c.id===state.conv.id?metaOf(state.conv):c);
  if(state.conv&&!app.isBlank(state.conv)&&!items.find(c=>c.id===state.conv.id))items.unshift(metaOf(state.conv));
  return items.filter(c=>!c.archived&&!c.trashed);
}
function convUnreadInfo(cid,summary){
  const s=(summary||(app.getUnreadSummary?app.getUnreadSummary():{}))[cid];
  if(!s)return {ready:[],writing:[]};
  return s;
}
function renderFilt(){
  const bar=$('#palFilt'),seg=$('#palFiltSeg');
  if(!bar||!seg)return;
  if(PAL.scope==='thread'||PAL.scope==='cards'){
    seg.replaceChildren();
    bar.classList.add('no-seg');
    return;
  }
  bar.classList.remove('no-seg');
  const summary=app.getUnreadSummary?app.getUnreadSummary():{};
  if(PAL.scope==='all'){
    if(!['recent','ready','marked','pinned'].includes(PAL.filter))PAL.filter='recent';
    const act=activeConvItems();
    const readyN=act.filter(c=>{const u=convUnreadInfo(c.id,summary);return u.ready.length||u.writing.length}).length;
    const markedN=act.filter(c=>c.marked||(Array.isArray(c.marks)&&c.marks.length)).length;
    const pinnedN=act.filter(c=>c.pinned||(Array.isArray(c.pins)&&c.pins.length)).length;
    const defs=[
      ['recent','Recent',0],
      ['ready','Ready',readyN],
      ['marked','Marked',markedN],
      ['pinned','Pinned',pinnedN],
    ];
    seg.innerHTML=defs.map(([id,lbl,cnt])=>`<button type="button" class="brf-btn${PAL.filter===id?' on':''}" data-pfilt="${id}" aria-pressed="${PAL.filter===id}">${lbl}${cnt?`<span class="brf-cnt">${cnt}</span>`:''}</button>`).join('');
    return;
  }
  // PAL.scope === 'conv'
  if(!['all','ready','marked'].includes(PAL.filter))PAL.filter='all';
  const cid=activeScopeCid();
  const u=convUnreadInfo(cid,summary);
  const readyN=new Set([...u.ready,...u.writing.map(w=>w.tid)]).size;
  const cached=getCachedConvSync(cid);
  const marks=cached?extractConvMarks(cached):(convMeta(cid).marks||[]);
  const markedN=marks.length;
  const defs=[
    ['all','All',0],
    ['ready','Ready',readyN],
    ['marked','Marked',markedN],
  ];
  seg.innerHTML=defs.map(([id,lbl,cnt])=>`<button type="button" class="brf-btn${PAL.filter===id?' on':''}" data-pfilt="${id}" aria-pressed="${PAL.filter===id}">${lbl}${cnt?`<span class="brf-cnt">${cnt}</span>`:''}</button>`).join('');
}
function setScope(v,opts={}){
  closeScopeMenu();
  if(v!=='conv'||!opts.keepDrill)PAL.drillCid='';
  PAL.scope=v;
  if(v==='all')PAL.filter='recent';
  else if(v==='conv')PAL.filter='all';
  renderScope();renderFilt();runSearch();$('#palIn').focus();
}
function setFilter(f){
  PAL.filter=f;
  renderFilt();
  runSearch();
  $('#palIn').focus();
}
function drillIntoConv(cid){
  if(!cid)return;
  closeScopeMenu();
  PAL.drillFromCid=cid;
  PAL.drillCid=cid;
  PAL.scope='conv';
  PAL.filter='all';
  const inp=$('#palIn');
  if(inp){inp.value='';PAL.q=''}
  renderScope();renderFilt();runSearch();
  inp&&inp.focus();
}
function undrillConv(){
  const backCid=PAL.drillFromCid||PAL.drillCid;
  PAL.drillCid='';
  PAL.scope='all';
  PAL.filter='recent';
  renderScope();renderFilt();
  const p=runSearch();
  Promise.resolve(p).then(()=>{
    if(!backCid||!$('#pal')?.classList.contains('show'))return;
    const idx=PAL.results.findIndex(r=>r&&(r.k==='conv'||r.k==='ct')&&r.cid===backCid);
    if(idx>=0){PAL.sel=idx;markSel()}
  });
  $('#palIn')?.focus();
}
function getCachedConvSync(cid){
  if(!cid)return null;
  if(state.conv&&state.conv.id===cid)return state.conv;
  const hit=palConvCache.get(cid);
  if(hit&&hit.data)return hit.data;
  return null;
}
async function loadConvForPalette(cid,{allowNetwork=false,signal=null}={}){
  if(!cid)return null;
  const sync=getCachedConvSync(cid);
  if(sync)return sync;
  if(io.cache&&io.cache.getConv){
    try{
      const c=await io.cache.getConv(cid);
      if(c&&c.data){palConvCache.set(cid,{data:{...c.data,id:cid},at:Date.now()});return palConvCache.get(cid).data}
    }catch(_){}
  }
  if(!allowNetwork||io.offline||!io.store||!io.store.get)return null;
  if(signal&&signal.aborted)return null;
  try{
    const d=await io.store.get(cid);
    if(signal&&signal.aborted)return null;
    if(d){const full={...d,id:cid};palConvCache.set(cid,{data:full,at:Date.now()});return full}
  }catch(_){}
  return null;
}
function refreshRemoteRunsOnOpen(){
  if(PAL.runAbort){try{PAL.runAbort.abort()}catch(_){}PAL.runAbort=null}
  PAL.runUnverified=false;
  const pending=app.getPendingRemoteRuns?app.getPendingRemoteRuns():[];
  if(!pending.length)return;
  if(io.offline||!io.llm||!io.llm.runStatuses){
    PAL.runUnverified=true;
    return;
  }
  const ctrl=new AbortController();
  PAL.runAbort=ctrl;
  io.llm.runStatuses(pending,{signal:ctrl.signal,timeoutMs:1800}).then(res=>{
    if(PAL.runAbort!==ctrl)return;
    PAL.runAbort=null;
    if(!$('#pal')?.classList.contains('show'))return;
    if(!res||!res.statuses){
      PAL.runUnverified=true;
      renderFilt();
      runSearch({preserveSel:true});
      return;
    }
    const changed=app.applyRunStatuses?app.applyRunStatuses(res.statuses):false;
    if(changed){
      renderFilt();
      runSearch({preserveSel:true});
    }
  }).catch(()=>{
    if(PAL.runAbort!==ctrl)return;
    PAL.runAbort=null;
    if(!$('#pal')?.classList.contains('show'))return;
    PAL.runUnverified=true;
    renderFilt();
    runSearch({preserveSel:true});
  });
}
function openPalette(initial,scope,tid){
  hidePop();hideTip();closeScopeMenu();PAL.marked=false;
  PAL.drillCid='';PAL.drillFromCid='';
  PAL.stid=tid||scopeTid();
  PAL.scope=(scope==='cards'||(state.conv&&scope))?scope:'all';
  PAL.filter=PAL.scope==='conv'?'all':'recent';
  syncPalPrevLayout();
  renderScope();
  refreshRemoteRunsOnOpen();
  renderFilt();
  const p=$('#pal');p.classList.add('show');
  const inp=$('#palIn');inp.value=initial||'';inp.focus();inp.setSelectionRange(inp.value.length,inp.value.length);
  $('#palFoot').textContent='';
  runSearch();
  (async()=>{
    if(io.index&&io.index.search){
      if(state.conv)await idxWrite(state.conv,state.docState&&state.docState.key===state.conv.id&&state.docState.loaded?state.docState.pages:null);
      if($('#pal').classList.contains('show')&&PAL.q)runSearch({preserveSel:true});
      return;
    }
    const wasLoaded=IDX.loaded;
    await idxLoadAll();if(!wasLoaded)IDX.dirty=true;
    await idxBackfill((i,n)=>{$('#palFoot').textContent=`Indexing older conversations: ${i} of ${n}…`});
    $('#palFoot').textContent='';if($('#pal').classList.contains('show')&&PAL.q)runSearch({preserveSel:true});
  })();
}
function closePalette(){
  closeScopeMenu();
  clearTimeout(PAL.prevTimer);PAL.prevTimer=0;
  if(PAL.prevAbort){try{PAL.prevAbort.abort()}catch(_){}PAL.prevAbort=null}
  if(PAL.runAbort){try{PAL.runAbort.abort()}catch(_){}PAL.runAbort=null}
  $('#pal').classList.remove('show');
}
/* Where a result matches. MiniSearch finds the entries (typo-tolerant, any order); these place the match:
   the typed phrase if it's there, else the spot with the most different search words close together.
   Typo matches ("machine" for "matching") count only when a typed word isn't there as such. */
// words too common to point anywhere: never highlighted or landed on (a phrase containing them still counts)
const STOP=new Set('a an and are as at be but by can do does for from had has have how i if in into is it its me my no not of on or our so than that the their them then there these they this those to too two up us was we were what when where which while who why will with you your'.split(' '));
function matchTerms(r,q){
  const qw=qWords(q).filter(w=>!STOP.has(w)),low=foldTerm(r.x),missing=qw.some(w=>!new RegExp(WB+reEsc(w),'u').test(low));
  return [...new Set([...qw,...(missing?(r.terms||[]).map(foldTerm):[])])];   // folded, like the text they're placed in (foldKeep)
}
function bestSpot(low,terms,q){
  const out={hits:[],from:0,to:0};if(!terms.length)return out;
  const re=new RegExp(WB+'('+terms.map(reEsc).sort((a,b)=>b.length-a.length).join('|')+')','gu');
  let m;while((m=re.exec(low))){out.hits.push([m.index,m.index+m[0].length,m[0]]);if(out.hits.length>2000)break}
  if(!out.hits.length)return out;
  const qw=qWords(q),ph=qw.length>1&&new RegExp(WB+qw.map(reEsc).join('[^\\p{L}\\p{N}]+'),'u').exec(low);
  if(ph){out.from=ph.index;out.to=Math.max(ph.index+ph[0].length,ph.index+200);out.phrase=true;return out}
  let best=0,bestN=-1;for(let i=0;i<out.hits.length;i++){const seen=new Set();for(let j=i;j<out.hits.length&&out.hits[j][0]<out.hits[i][0]+200;j++)seen.add(out.hits[j][2]);if(seen.size>bestN){bestN=seen.size;best=i}}
  out.from=out.hits[best][0];out.to=out.from+200;return out;
}
function snippet(x,terms,q=PAL.q){
  let start=0;if(terms.length){const sp=bestSpot(foldKeep(x),terms,q);if(sp.hits.length)start=Math.max(0,sp.from-70)}
  let s=x.slice(start,start+260);if(start>0)s='…'+s.replace(/^\S*\s/,'');if(start+260<x.length)s+='…';
  if(!terms.length)return esc(s);
  // marks found in the folded text (terms are folded: "cafe" marks "Café"), at the same offsets in the original
  const re=new RegExp(terms.map(reEsc).sort((a,b)=>b.length-a.length).join('|'),'gu');
  let out='',at=0,m;const f=foldKeep(s);
  while((m=re.exec(f))){if(!m[0]){re.lastIndex++;continue}out+=esc(s.slice(at,m.index))+'<mark>'+esc(s.slice(m.index,m.index+m[0].length))+'</mark>';at=m.index+m[0].length}
  return out+esc(s.slice(at));
}
function convMeta(cid){return state.conv&&state.conv.id===cid?metaOf(state.conv):(state.convList.find(c=>c.id===cid)||{title:'Conversation'})}
function threadTitle(cid,tid,r){
  if(state.conv&&state.conv.id===cid){const t=T(tid);return t?(t.parent?t.title:'Main thread'):''}
  if(r&&r.bt)return r.bt;
  const p=(IDX.map.get(cid)||{e:[]}).e.find(e=>e.k==='bt'&&e.tid===tid);return p?p.x:(tid==='main'?'Main thread':'')
}
async function searchSources(cids,q,{limit=40}={}){
  const list=[...new Set((cids||[]).map(x=>String(x||'').trim()).filter(Boolean))];
  if(!list.length||!q||!q.trim())return [];
  if(io.index&&io.index.search){
    return await io.index.search(q,{scope:'cids',cids:list,limit});
  }
  await idxLoadAll();
  const allowed=new Set(list);
  let res=searchMini(await idxEngine(),q).filter(r=>allowed.has(r.cid));
  const seen=new Set();
  res=res.filter(r=>{const k=resultKey(r);if(seen.has(k))return false;seen.add(k);return true});
  return res.slice(0,limit).map(r=>{
    if(r.tid&&r.tid!=='main'&&r.k!=='d'&&r.k!=='ct'&&!r.bt){const bt=threadTitle(r.cid,r.tid,r);if(bt)return {...r,bt}}
    return r;
  });
}
async function searchAllForRefs(q,excludeCid,{limit=18}={}){
  if(!q||!q.trim())return [];
  if(io.index&&io.index.search){
    const rows=await io.index.search(q,{scope:'all',limit:limit+8});
    return (rows||[]).filter(r=>r&&r.cid&&(!excludeCid||r.cid!==excludeCid)).slice(0,limit);
  }
  await idxLoadAll();
  const trashed=new Set(state.convList.filter(c=>c.trashed).map(c=>c.id));
  let res=searchMini(await idxEngine(),q).filter(r=>r&&r.cid&&(!excludeCid||r.cid!==excludeCid)&&!trashed.has(r.cid));
  const seen=new Set();
  res=res.filter(r=>{const k=resultKey(r);if(seen.has(k))return false;seen.add(k);return true});
  return res.slice(0,limit).map(r=>{
    if(r.tid&&r.tid!=='main'&&r.k!=='d'&&r.k!=='ct'&&!r.bt){const bt=threadTitle(r.cid,r.tid,r);if(bt)return {...r,bt}}
    return r;
  });
}
async function searchFolder(folder,q,{limit=40}={}){
  if(!folder||!q||!q.trim())return [];
  if(io.index&&io.index.search){
    return await io.index.search(q,{scope:'folder',folder,limit});
  }
  await idxLoadAll();
  const lowF=folder.toLowerCase();
  const inFolder=new Set();
  for(const c of state.convList)if(!c.trashed&&c.folder&&c.folder.toLowerCase()===lowF)inFolder.add(c.id);
  if(state.conv&&!state.conv.trashed&&state.conv.folder&&state.conv.folder.toLowerCase()===lowF)inFolder.add(state.conv.id);
  if(!inFolder.size)return [];
  let res=searchMini(await idxEngine(),q).filter(r=>inFolder.has(r.cid));
  const seen=new Set();
  res=res.filter(r=>{const k=resultKey(r);if(seen.has(k))return false;seen.add(k);return true});
  return res.slice(0,limit).map(r=>{
    if(r.tid&&r.tid!=='main'&&r.k!=='d'&&r.k!=='ct'&&!r.bt){const bt=threadTitle(r.cid,r.tid,r);if(bt)return {...r,bt}}
    return r;
  });
}
async function getIndexedDocPages(cid,from,to){
  const a=Math.max(1,Number(from)||1),b=Math.max(a,Math.min(a+7,Number(to)||a));
  if(state.conv&&state.conv.id===cid&&state.docState&&state.docState.loaded){
    const total=state.docState.pages.length,pages={};
    for(let p=a;p<=Math.min(b,total);p++)pages[p]=state.docState.pages[p-1]||'';
    return {total,pages};
  }
  if(io.index&&io.index.docPages)return await io.index.docPages(cid,a,b);
  await idxLoadAll();
  let d=IDX.map.get(cid);
  if(!d&&io.index&&io.index.get){try{d=await io.index.get(cid)}catch(e){}}
  const all=idxPages(d);
  const total=all.length,pages={};
  for(let p=a;p<=Math.min(b,total);p++)pages[p]=all[p-1]||'';
  return {total,pages};
}
async function openFolderHit(ref){
  if(!ref||!ref.cid)return;
  markBack();
  PAL.marked=true;
  try{
    if(ref.wiki){
      if(!state.conv||state.conv.id!==ref.cid)await openConv(ref.cid);
      if(state.conv&&state.conv.id===ref.cid){app.openWikiPane();if(ref.wiki&&ref.wiki!=='list')app.selectWikiPage(ref.wiki)}
      return;
    }
    if(ref.kind==='doc'&&!ref.p&&!ref.tid){
      if(!state.conv||state.conv.id!==ref.cid)await openConv(ref.cid);
      if(state.conv&&state.conv.id===ref.cid&&state.conv.doc)app.openDocPane();
      return;
    }
    if(ref.p&&ref.q){
      if(!state.conv||state.conv.id!==ref.cid)await openConv(ref.cid);
      if(state.conv&&state.conv.id===ref.cid&&state.conv.doc){
        recordVisit({tid:'doc',page:ref.p,sub:`p. ${ref.p}`});
        await goToPage(ref.p,ref.q);
      }
      return;
    }
    if(ref.tid&&ref.mid&&ref.q){
      if(!state.conv||state.conv.id!==ref.cid)await openConv(ref.cid);
      if(!state.conv||state.conv.id!==ref.cid)return;
      if(!T(ref.tid)){toast('That part of the conversation no longer exists.');return}
      const q=String(ref.q||'').trim();
      const highlightIn=(body,scroller,scale,instant)=>!!(body&&app.showQuote&&(
        app.showQuote(body,scroller,q,scale,{exact:true,sticky:true,at:app.READ_LINE,instant})||
        app.showQuote(body,scroller,q,scale,{exact:false,sticky:true,at:app.READ_LINE,instant})
      ));
      recordVisit({tid:ref.tid,mid:ref.mid});
      if(state.conv.ui.view==='canvas'){
        focusCard(ref.tid,ref.mid);
        setTimeout(()=>{
          const n=$('#cv')?.querySelector(`.cnode[data-ctid="${qid(ref.tid)}"]`);if(!n)return;
          const body=n.querySelector(`.cfull .msg[data-mid="${qid(ref.mid)}"] .body`),sc=n.querySelector('.cfull');
          if(!highlightIn(body,sc,contentScale(n),false)){
            const terms=matchTerms({q},q);
            showHit(body,sc,terms,contentScale(n),null,q);
          }
        },350);
        return;
      }
      const wasOpen=!!(state.conv.ui.open.includes(ref.tid)&&!state.conv.ui.collapsed.includes(ref.tid)&&paneEls.get(ref.tid)?.isConnected&&!paneEls.get(ref.tid).classList.contains('rail'));
      openThread(ref.tid);state.conv.ui.collapsed=state.conv.ui.collapsed.filter(x=>x!==ref.tid);invalidate('panes');
      const pe0=paneEls.get(ref.tid);
      if(pe0){if(pe0.__stopHold)pe0.__stopHold(true);pe0.__restGen=(pe0.__restGen||0)+1;pe0.__restoring=false;app.markJumping(pe0,1500)}
      revealPane(ref.tid);
      requestAnimationFrame(()=>{
        const pe=paneEls.get(ref.tid),b=pe&&pe.querySelector(`.msg[data-mid="${qid(ref.mid)}"] .body`),pb=pe&&pe.querySelector('.pb');
        if(!pe||!pb){revealMsg(ref.tid,ref.mid,{instant:!wasOpen});return}
        if(pe.__stopHold)pe.__stopHold(true);
        pe.__restGen=(pe.__restGen||0)+1;pe.__restoring=false;
        rememberSpot(pe);
        if(highlightIn(b,pb,b?screenScale(b):1,!wasOpen))return;
        const terms=matchTerms({q},q);
        if(b&&showHit(b,pb,terms,b?screenScale(b):1,null,q,{instant:!wasOpen}))return;
        revealMsg(ref.tid,ref.mid,{instant:!wasOpen});
      });
      return;
    }
    const r=ref.p?{cid:ref.cid,k:'d',p:ref.p,q:ref.q||''}:ref.tid?{cid:ref.cid,k:'a',tid:ref.tid,mid:ref.mid||'',q:ref.q||''}:{cid:ref.cid,k:'ct',tid:'main',jump:true};
    await openResult(r,true);
  }finally{
    PAL.marked=false;
  }
}
async function idxLoadOfflineCache(){
  if(!io.cache)return;
  const cached=await io.cache.listConvs();
  let changed=false;
  for(const {id,data} of cached){
    if(!data||data.trashed)continue;
    const prev=IDX.map.get(id);
    if(prev&&prev.v===IDXV&&(prev.updated||0)>=(data.updated||0))continue;
    const entries=indexEntries({...data,id},null);
    const sig=String(data.updated||0);
    IDX.map.set(id,{v:IDXV,sig,updated:data.updated||0,entries});
    IDX.lastSig.set(id,sig);
    changed=true;
  }
  if(changed){IDX.dirty=true;IDX.loaded=true}
}
async function queryIndex(q){
  const scopeCid=activeScopeCid();
  if(io.index&&io.index.search){
    try{
      return await io.index.search(q,{scope:PAL.scope,cid:scopeCid,tid:PAL.stid||''});
    }catch(e){
      if(!io.cache)throw e;
      await idxLoadOfflineCache();
      return searchMini(await idxEngine(),q);
    }
  }
  if(io.offline&&io.cache)await idxLoadOfflineCache();
  // the exact phrase first, then more of the typed words as typed, then BM25 (./searchrank.js; the server's own
  // search, above, follows the same rules in server/db.mjs)
  return searchMini(await idxEngine(),q);
}
function runSearch(opts={}){AIQ.seq++;PAL.ai=null;PAL.running=searchNow(opts);return PAL.running}
function scopeFilter(res){
  if(PAL.scope==='all')return res;
  const id=activeScopeCid();
  if(!id)return res;
  const st=PAL.stid;
  return res.filter(r=>r.cid===id&&(PAL.scope==='conv'||(st==='doc'?r.k==='d':r.k!=='d'&&r.tid===st)));
}
const resultKey=r=>r.cid+'|'+(r.mid||'')+'|'+r.k+'|'+(r.k==='d'?r.p:r.k==='bt'||r.k==='h'?r.tid:'');
async function searchCardsNow(q,box,opts={}){
  await app.loadCards();
  if(q!==PAL.q||PAL.scope!=='cards')return;
  const all=[...app.CARDS.values()].filter(c=>!app.cardHeld(c));
  const list=q?matchCards(all,q):all.sort((a,b)=>((a.status==='suspended')-(b.status==='suspended'))||((a.due||0)-(b.due||0))||((b.created||0)-(a.created||0)));
  const prevSel=opts.preserveSel?PAL.sel:0;
  PAL.results=[];box.replaceChildren();
  if(!list.length){PAL.sel=0;box.innerHTML=q?`<div class="pempty">No flashcards match “${esc(q)}”.</div>`:'<div class="pempty">No flashcards yet.</div>';renderPalPreview();return}
  const g=document.createElement('div');g.className='pgrp';
  g.textContent=`Flashcards (${list.length})`;
  box.appendChild(g);
  const terms=q?qWords(q).filter(w=>!STOP.has(w)):[];
  const effTerms=terms.length?terms:(q?[foldTerm(q)]:[]);
  for(const card of list.slice(0,30)){
    const i=PAL.results.length,r={k:'card',card,q};
    PAL.results.push(r);
    box.appendChild(cardResultRow(card,i,effTerms,q));
  }
  PAL.sel=Math.max(0,Math.min(prevSel,PAL.results.length-1));
  markSel();
}
function cardResultRow(c,i,terms,q){
  const d=document.createElement('div');d.className='pr pcard';d.dataset.i=i;
  const status=app.inInbox(c)?'Inbox':c.status==='suspended'?'Suspended':(c.due||0)<=Date.now()?'Due':'Card';
  const where=[c.convTitle?trunc(c.convTitle,42):'',c.where||''].filter(Boolean).join(' · ');
  const showBack=!!q&&!cardMatchesFront(c,q);
  d.innerHTML=`<span class="pk">${status}</span><div class="pm">${where?'<div class="pt"></div>':''}<div class="ps">${snippet(c.front||'',terms,q)}</div>${showBack?`<div class="psb">${snippet(c.back||'',terms,q)}</div>`:''}</div>`;
  if(where)d.querySelector('.pt').textContent=where;
  return d;
}
function statusPillHtml(u){
  if(u.ready.length){
    const lbl=u.ready.length>1?`${u.ready.length} Ready`:'Ready';
    return `<span class="tl-tag ready pr-st ready" title="Reply ready to read">${lbl}</span>`;
  }
  if(u.writing.length){
    const live=u.writing.some(w=>w.live);
    if(!live&&PAL.runUnverified)return `<span class="tl-tag pr-st unverified" title="Reply was running when you left (offline or unreachable)">Left replying</span>`;
    return `<span class="tl-tag writing pr-st writing" title="Writing a reply…"><i></i><i></i><i></i></span>`;
  }
  return '';
}
function convVisitsRaw(cid){
  const st=loadVisits();
  return Array.isArray(st[cid])?st[cid].filter(v=>v&&v.tid):[];
}
function currentConvPlaceLine(){
  const c=state.conv;
  if(!c)return '';
  const tidLbl=(tid)=>{
    if(tid==='doc'){
      const pg=state.docState&&state.docState.key===c.id&&state.docState.page?state.docState.page:0;
      const nm=(c.doc&&c.doc.name)||'Document';
      return pg?`Document · p. ${pg}`:`Document · ${trunc(nm,40)}`;
    }
    if(tid==='wiki'){
      const sl=c.ui&&c.ui.wikiPage;
      const pg=sl&&c.wiki&&c.wiki.pages&&c.wiki.pages[sl];
      return pg?`Wiki · ${trunc(pg.title||sl,40)}`:'Wiki';
    }
    if(tid==='main')return 'Main thread';
    const t=c.threads&&c.threads[tid];
    return t?`Branch: ${trunc(t.title||'Branch',44)}`:'Branch';
  };
  if(c.ui&&c.ui.view==='canvas'){
    const sel=cvState()&&cvState().sel;
    return sel?`Canvas · ${tidLbl(sel)}`:'Canvas view';
  }
  const col=new Set((c.ui&&c.ui.collapsed)||[]);
  const open=((c.ui&&c.ui.open)||[]).filter(t=>t!=='slot'&&t!=='wiki-chat'&&!col.has(t));
  const active=curPane()||open[0]||'main';
  const base=tidLbl(active);
  const extra=open.filter(t=>t!==active).length;
  return extra?`${base} · +${extra} open`:base;
}
function convLastPlaceLine(c,u,isCur=false){
  if(isCur)return currentConvPlaceLine();
  const cached=getCachedConvSync(c.id);
  const tidTitle=(tid)=>{
    if(tid==='doc')return (cached&&cached.doc&&cached.doc.name)||c.docName||'Document';
    if(tid==='wiki')return (cached&&cached.wiki&&cached.wiki.title)||'Wiki';
    if(tid==='main')return 'Main thread';
    if(cached&&cached.threads&&cached.threads[tid])return cached.threads[tid].title||'Branch';
    const v=convVisitsRaw(c.id).find(x=>x.tid===tid);
    if(v&&v.title)return v.title;
    const p=(c.pins||[]).find(x=>x.tid===tid);
    if(p&&p.t)return p.t;
    const mk=(c.marks||[]).find(x=>x.tid===tid);
    if(mk&&(mk.branchTitle||mk.label))return mk.branchTitle||mk.label;
    return 'Branch';
  };
  if(u.ready.length){
    const tname=tidTitle(u.ready[0]);
    return u.ready.length>1?`Ready in “${trunc(tname,36)}” +${u.ready.length-1} more`:`Ready in “${trunc(tname,44)}”`;
  }
  if(u.writing.length){
    const tname=tidTitle(u.writing[0].tid);
    const live=u.writing.some(w=>w.live);
    return (!live&&PAL.runUnverified)?`Left replying in “${trunc(tname,40)}”`:`Writing in “${trunc(tname,42)}”…`;
  }
  const lastV=convVisitsRaw(c.id)[0];
  if(lastV){
    if(lastV.tid==='doc')return lastV.page?`Document · p. ${lastV.page}`:(c.docName||'Document');
    if(lastV.tid==='wiki')return lastV.sub?`Wiki · ${trunc(lastV.sub,44)}`:'Wiki';
    const nm=tidTitle(lastV.tid);
    return lastV.tid==='main'?(lastV.sub?`Main · ${trunc(lastV.sub,52)}`:'Main thread'):`Branch: ${trunc(nm,46)}`;
  }
  if(c.doc&&c.docName)return `Document · ${trunc(c.docName,46)}`;
  if(c.snippet)return trunc(c.snippet,66);
  return '';
}
function convRow(r,i,summary){
  const c=r.meta||convMeta(r.cid);
  const isCur=!!(r.isCur||(state.conv&&state.conv.id===r.cid));
  const u=convUnreadInfo(r.cid,summary);
  const hasReady=u.ready.length>0;
  const d=document.createElement('div');
  d.className='pr tl-vrow pr-row pr-conv'+(isCur?' cur':'')+(hasReady?' rready':'');
  d.dataset.i=i;
  d.dataset.cid=r.cid;
  const ico=c.doc?`<span class="tl-vico">${ic('doc')}</span>`
    :(Number(c.wikiPages||0)>0?`<span class="tl-vico">${ic('wiki')}</span>`
    :`<span class="tl-dot"></span>`);
  const mkCount=(Array.isArray(c.marks)?c.marks.length:0)+(c.marked?1:0);
  const mkHtml=mkCount?`<span class="tl-mkbadge" title="${mkCount} marked">${ic('mark')}${mkCount>1?`<span>${mkCount}</span>`:''}</span>`:'';
  const pinHtml=c.pinned?`<span class="pr-pin" title="Pinned">${ic('pin')}</span>`:'';
  const curHtml=isCur?'<span class="tl-tag open">Current</span>':'';
  const stHtml=statusPillHtml(u);
  const visTs=getConvVisitTs(r.cid);
  const updTs=c.updated||c.created||0;
  const showTs=r.unvisited?updTs:(visTs||updTs);
  const rel=isCur?'':fmtRelShort(showTs);
  const stamp=fmtStampShort(showTs);
  if(isCur)d.title='Currently open conversation';
  else if(stamp)d.title=(r.unvisited||!visTs)?`Updated ${stamp}`:`Last visited ${stamp}`;
  const sub=convLastPlaceLine(c,u,isCur);
  const brCount=Number(c.branchCount||0);
  d.innerHTML=`${ico}<div class="tl-vbody"><div class="tl-vtop"><span class="tl-vt pr-title"></span>${curHtml}${stHtml}${mkHtml}${pinHtml}${rel?`<span class="tl-vrel">${esc(rel)}</span>`:''}</div>${sub?'<div class="tl-vsub"></div>':''}</div><button type="button" class="pr-drill" data-pal-drill="${esc(r.cid)}" title="Browse branches in this conversation (→)" aria-label="Browse branches">${brCount?`<span>${brCount}</span>`:''}${ic('ar')}</button>`;
  d.querySelector('.tl-vt').textContent=c.title||'New conversation';
  if(sub)d.querySelector('.tl-vsub').textContent=sub;
  return d;
}
function branchRow(r,i){
  const d=document.createElement('div');
  d.className='pr tl-vrow pr-row pr-br'+(r.isReady?' rready':'');
  d.dataset.i=i;
  d.style.setProperty('--c',r.color||'var(--accent)');
  const ico=r.tid==='doc'?`<span class="tl-vico">${ic('doc')}</span>`
    :r.tid==='wiki'?`<span class="tl-vico">${ic('wiki')}</span>`
    :`<span class="${r.marked?'tl-dot marked':'tl-dot'}">${r.marked?ic('mark'):''}</span>`;
  const stHtml=r.isReady?'<span class="tl-tag ready pr-st ready">Ready</span>'
    :r.isWriting?(r.unverified?'<span class="tl-tag pr-st unverified">Left replying</span>':'<span class="tl-tag writing pr-st writing"><i></i><i></i><i></i></span>')
    :r.isCurPane?'<span class="tl-tag open">Current</span>'
    :r.isOpen?'<span class="tl-tag open">Open</span>':'';
  const pinHtml=r.pinned?`<span class="pr-pin" title="Pinned">${ic('pin')}</span>`:'';
  const pageHtml=r.page?`<span class="tl-tag">p. ${r.page}</span>`:'';
  const rel=r.ts?fmtRelShort(r.ts):'';
  d.innerHTML=`${ico}<div class="tl-vbody"><div class="tl-vtop"><span class="tl-vt pr-title"></span>${stHtml}${pageHtml}${pinHtml}${rel?`<span class="tl-vrel">${esc(rel)}</span>`:''}</div>${r.sub?'<div class="tl-vsub"></div>':''}</div>`;
  d.querySelector('.tl-vt').textContent=r.title||'Branch';
  if(r.sub)d.querySelector('.tl-vsub').textContent=r.sub;
  return d;
}
function markItemRow(r,i){
  const mk=r.mark||{};
  const d=document.createElement('div');
  d.className='pr tl-vrow pr-row pr-mkrow';
  d.dataset.i=i;
  d.style.setProperty('--c',r.color||'var(--accent)');
  const kindLbl=mk.kind==='doc'?'Doc mark':mk.kind==='branch'?'Branch':mk.kind==='q'?'Question':mk.kind==='sec'?'Section':'Mark';
  const subParts=[mk.branchTitle&&mk.kind!=='branch'?mk.branchTitle:'',mk.pos||''].filter(Boolean);
  const sub=subParts.join(' · ');
  d.innerHTML=`<span class="tl-dot marked">${ic('mark')}</span><div class="tl-vbody"><div class="tl-vtop"><span class="tl-vt pr-title"></span><span class="tl-tag">${esc(kindLbl)}</span></div>${sub?'<div class="tl-vsub"></div>':''}</div>`;
  d.querySelector('.tl-vt').textContent=mk.label||mk.branchTitle||'Marked spot';
  if(sub)d.querySelector('.tl-vsub').textContent=sub;
  return d;
}
function buildConvPlaces(cid,fullConv,filter,summary){
  const meta=convMeta(cid);
  const u=convUnreadInfo(cid,summary);
  const readySet=new Set(u.ready);
  const writeMap=new Map(u.writing.map(w=>[w.tid,w]));
  const isCur=!!(state.conv&&state.conv.id===cid);
  const openSet=isCur?new Set((state.conv.ui.open||[]).filter(id=>!(state.conv.ui.collapsed||[]).includes(id))):new Set();
  const activeTid=isCur?(state.conv.ui.view==='canvas'?(cvState()&&cvState().sel):curPane()):null;
  const visits=convVisitsRaw(cid);
  const visitTsMap=new Map();
  for(const v of visits){
    const k=v.tid==='doc'?(v.page?`doc:p:${v.page}`:'doc'):v.tid==='wiki'?(v.wikiSlug?`wiki:${v.wikiSlug}`:'wiki'):v.tid;
    if(!visitTsMap.has(k))visitTsMap.set(k,v);
  }
  const threadSub=(cObj,tid,fallback='')=>{
    if(cObj&&cObj.order&&cObj.msgs){
      const ord=cObj.order[tid]||[];
      for(let i=ord.length-1;i>=0;i--){
        const m=cObj.msgs[ord[i]];
        if(m&&m.role==='user'&&(m.content||'').trim())return trunc(mathPlain(plain(m.content)).replace(/\s+/g,' ').trim(),90);
      }
      const t=cObj.threads&&cObj.threads[tid];
      if(t&&t.anchorText)return trunc(mathPlain(plain(t.anchorText)).replace(/\s+/g,' ').trim(),90);
    }
    return fallback;
  };
  if(filter==='marked'){
    const marks=fullConv?extractConvMarks(fullConv):(Array.isArray(meta.marks)?meta.marks:[]);
    return marks.map(mk=>{
      const t=fullConv&&mk.tid&&fullConv.threads&&fullConv.threads[mk.tid];
      return {
        k:'mark',cid,mark:mk,tid:mk.tid||'',mid:mk.mid||'',
        title:mk.label||mk.branchTitle||'Marked spot',
        sub:[mk.branchTitle||'',mk.pos||''].filter(Boolean).join(' · '),
        color:t?convColor(fullConv,t):'var(--accent)',
      };
    });
  }
  const out=[],seen=new Set();
  const pushThread=(tid,extra={})=>{
    const key=extra.key||tid;
    if(seen.has(key))return;
    seen.add(key);
    const t=fullConv&&fullConv.threads&&fullConv.threads[tid];
    if(fullConv&&tid!=='doc'&&tid!=='wiki'&&(!t||t.hidden))return;
    const isReady=readySet.has(tid);
    const w=writeMap.get(tid);
    const isWriting=!!w;
    if(filter==='ready'&&!isReady&&!isWriting)return;
    const v=extra.visit||visitTsMap.get(key)||visitTsMap.get(tid);
    let title=extra.title||'';
    if(!title){
      if(tid==='doc')title=(fullConv&&fullConv.doc&&fullConv.doc.name)||meta.docName||'Document';
      else if(tid==='wiki')title=(fullConv&&fullConv.wiki&&fullConv.wiki.title)||'Wiki';
      else if(tid==='main')title='Main thread';
      else title=(t&&t.title)||(v&&v.title)||'Branch';
    }
    const sub=extra.sub!=null?extra.sub:((v&&v.sub)||threadSub(fullConv,tid,''));
    out.push({
      k:'branch',cid,tid,mid:extra.mid||(v&&v.mid)||'',page:extra.page||(v&&v.page)||0,wikiSlug:extra.wikiSlug||(v&&v.wikiSlug)||'',
      title,sub,
      color:tid==='doc'||tid==='wiki'||tid==='main'?'var(--accent)':convColor(fullConv,t),
      marked:!!(t&&t.marked),pinned:!!(t&&t.pinned),
      isReady,isWriting,unverified:!!(w&&!w.live&&PAL.runUnverified),isOpen:openSet.has(tid),isCurPane:!!(activeTid&&activeTid===tid),
      ts:(v&&v.ts)||(t&&t.created)||0,
    });
  };
  // 1. Ready & Writing branches first
  for(const tid of u.ready)pushThread(tid);
  for(const w of u.writing)pushThread(w.tid,{mid:w.mid});
  if(filter==='ready')return out;
  // 2. Recently visited branches/pages in this conversation
  for(const v of visits){
    const key=v.tid==='doc'?(v.page?`doc:p:${v.page}`:'doc'):v.tid==='wiki'?(v.wikiSlug?`wiki:${v.wikiSlug}`:'wiki'):v.tid;
    pushThread(v.tid,{key,visit:v,page:v.page||0,wikiSlug:v.wikiSlug||'',mid:v.mid||'',title:v.title,sub:v.sub});
  }
  // 3. Remaining heads & branches from full conv (or pins/marks when uncached)
  if(fullConv){
    if(fullConv.doc)pushThread('doc');
    if(fullConv.wiki&&Object.keys(fullConv.wiki.pages||{}).length)pushThread('wiki');
    if(fullConv.threads&&fullConv.threads.main)pushThread('main');
    const rest=Object.values(fullConv.threads||{})
      .filter(t=>t&&t.id!=='main'&&!t.hidden)
      .sort((a,b)=>((b.marked?1:0)-(a.marked?1:0))||((b.pinned?1:0)-(a.pinned?1:0))||((b.created||0)-(a.created||0)));
    for(const t of rest)pushThread(t.id);
  }else{
    if(meta.doc)pushThread('doc');
    if(Number(meta.wikiPages||0)>0)pushThread('wiki');
    pushThread('main');
    for(const p of (meta.pins||[]))if(p&&p.tid)pushThread(p.tid,{title:p.t||'Branch'});
    for(const mk of (meta.marks||[]))if(mk&&mk.tid&&mk.kind==='branch')pushThread(mk.tid,{title:mk.branchTitle||mk.label||'Branch'});
  }
  return out;
}
async function searchConvScope(q,box,opts={}){
  const cid=activeScopeCid();
  const prevSel=opts.preserveSel?PAL.sel:0;
  const summary=app.getUnreadSummary?app.getUnreadSummary():{};
  let fullConv=getCachedConvSync(cid);
  if(!fullConv&&io.cache&&io.cache.getConv){
    fullConv=await loadConvForPalette(cid,{allowNetwork:false});
    if(q!==PAL.q||PAL.scope!=='conv'||activeScopeCid()!==cid)return;
  }
  // If still uncached and online, kick off one quiet background load so remaining branches fill in cleanly.
  if(!fullConv&&!io.offline&&io.store&&io.store.get){
    loadConvForPalette(cid,{allowNetwork:true}).then(loaded=>{
      if(loaded&&$('#pal')?.classList.contains('show')&&PAL.scope==='conv'&&activeScopeCid()===cid){
        renderFilt();
        runSearch({preserveSel:true});
      }
    });
  }
  const places=buildConvPlaces(cid,fullConv,PAL.filter,summary);
  const lowQ=q.toLowerCase();
  const matchedPlaces=q
    ?places.filter(p=>`${p.title||''} ${p.sub||''} ${(p.mark&&p.mark.branchTitle)||''}`.toLowerCase().includes(lowQ))
    :places;

  PAL.results=[];
  box.replaceChildren();
  const wrap=document.createElement('div');wrap.className='tl-wrap tl-vwrap';
  if(!q){
    if(!matchedPlaces.length){
      const msg=PAL.filter==='ready'?'No unread or writing branches in this conversation.'
        :PAL.filter==='marked'?'No marked branches or spots in this conversation.'
        :'No branches in this conversation yet.';
      box.innerHTML=`<div class="pempty">${msg}</div>`;
      PAL.sel=0;renderPalPreview();return;
    }
    const g=document.createElement('div');g.className='tl-day';
    g.textContent=PAL.filter==='ready'?'Ready & writing':PAL.filter==='marked'?'Marked in this conversation':'Branches & places';
    wrap.appendChild(g);
    for(const p of matchedPlaces){
      const i=PAL.results.length;PAL.results.push(p);
      wrap.appendChild(p.k==='mark'?markItemRow(p,i):branchRow(p,i));
    }
    box.appendChild(wrap);
    PAL.sel=Math.max(0,Math.min(prevSel,PAL.results.length-1));
    markSel();return;
  }

  // Query typed inside conversation scope: show matching branches/marks first, then passage matches (when filter is 'all').
  if(matchedPlaces.length){
    const g=document.createElement('div');g.className='tl-day';
    g.textContent=PAL.filter==='marked'?'Matching marks':PAL.filter==='ready'?'Matching ready branches':'Matching branches';
    wrap.appendChild(g);
    for(const p of matchedPlaces.slice(0,20)){
      const i=PAL.results.length;PAL.results.push(p);
      wrap.appendChild(p.k==='mark'?markItemRow(p,i):branchRow(p,i));
    }
  }
  if(PAL.filter==='all'){
    let res=[];
    try{res=await queryIndex(q)}catch(e){res=[]}
    if(q!==PAL.q||PAL.scope!=='conv'||activeScopeCid()!==cid)return;
    res=scopeFilter(res).filter(r=>r.k!=='ct');
    {const seen=new Set();res=res.filter(r=>{const k=resultKey(r);if(seen.has(k))return false;seen.add(k);return true})}
    if(res.length){
      const g=document.createElement('div');g.className='tl-day';
      g.textContent='Passages';
      wrap.appendChild(g);
      for(const r of res.slice(0,40)){
        const i=PAL.results.length;PAL.results.push(r);
        wrap.appendChild(resultRow(r,i,matchTerms(r,q)));
      }
    }
  }
  if(!PAL.results.length){
    box.innerHTML=`<div class="pempty">No matches for “${esc(q)}” in this conversation.</div>`;
    if(PAL.filter==='all')aiExpandRow(box,true);
  }else{
    box.appendChild(wrap);
    if(PAL.filter==='all')aiExpandRow(box,false);
  }
  PAL.sel=Math.max(0,Math.min(prevSel,Math.max(0,PAL.results.length-1)));
  markSel();
}
async function searchNow(opts={}){
  const q=$('#palIn').value.trim();PAL.q=q;const box=$('#palRes');
  const prevSel=opts.preserveSel?PAL.sel:0;
  if(PAL.scope==='cards'){await searchCardsNow(q,box,opts);return}
  if(PAL.scope==='conv'){await searchConvScope(q,box,opts);return}
  if(!q&&PAL.scope==='thread'){
    PAL.results=[];PAL.sel=0;
    box.innerHTML=`<div class="pempty">Type to search ${PAL.stid==='doc'?'the document':'this thread'}.</div>`;
    renderPalPreview();return;
  }
  const summary=app.getUnreadSummary?app.getUnreadSummary():{};
  if(!q){
    const act=activeConvItems();
    const curId=state.conv&&state.conv.id;
    const byVisit=(a,b)=>{
      const ta=getConvVisitTs(a.id),tb=getConvVisitTs(b.id);
      if(ta!==tb)return tb-ta;
      return (b.updated||b.created||0)-(a.updated||a.created||0);
    };
    const byUpdated=(a,b)=>(b.updated||b.created||0)-(a.updated||a.created||0);
    PAL.results=[];box.replaceChildren();
    const wrap=document.createElement('div');wrap.className='tl-wrap tl-vwrap';
    if(PAL.filter==='recent'){
      if(!act.length){
        box.innerHTML='<div class="pempty">No conversations yet.</div>';
        PAL.sel=0;renderPalPreview();return;
      }
      // Show the current conversation first (clearly badged Current + its live place),
      // followed by locally visited conversations in strict visit order, then Recently updated for unvisited chats.
      const curConv=curId?act.find(c=>c.id===curId):null;
      const visitedOthers=act.filter(c=>c.id!==curId&&getConvVisitTs(c.id)>0).sort(byVisit).slice(0,14);
      const visitedList=curConv?[curConv,...visitedOthers]:visitedOthers;
      const unvisitedCap=Math.max(6,15-visitedList.length);
      const unvisited=act.filter(c=>c.id!==curId&&!getConvVisitTs(c.id)).sort(byUpdated).slice(0,unvisitedCap);
      const shownIds=new Set([...visitedList,...unvisited].map(c=>c.id));
      const extraPinned=act.filter(c=>c.pinned&&!shownIds.has(c.id)).sort(byVisit);
      if(visitedList.length){
        const g1=document.createElement('div');g1.className='tl-day';g1.textContent='Recently visited';wrap.appendChild(g1);
        for(const c of visitedList){
          const i=PAL.results.length,r={cid:c.id,k:'conv',x:c.title||'New conversation',meta:c,isCur:c.id===curId,unvisited:false};
          PAL.results.push(r);wrap.appendChild(convRow(r,i,summary));
        }
      }
      if(unvisited.length){
        const gU=document.createElement('div');gU.className='tl-day';gU.textContent='Recently updated';wrap.appendChild(gU);
        for(const c of unvisited){
          const i=PAL.results.length,r={cid:c.id,k:'conv',x:c.title||'New conversation',meta:c,isCur:false,unvisited:true};
          PAL.results.push(r);wrap.appendChild(convRow(r,i,summary));
        }
      }
      if(extraPinned.length){
        const g2=document.createElement('div');g2.className='tl-day';g2.textContent='Pinned';wrap.appendChild(g2);
        for(const c of extraPinned){
          const i=PAL.results.length,r={cid:c.id,k:'conv',x:c.title||'New conversation',meta:c,isCur:c.id===curId,unvisited:!getConvVisitTs(c.id)};
          PAL.results.push(r);wrap.appendChild(convRow(r,i,summary));
        }
      }
      box.appendChild(wrap);
      // When row 0 is the current conversation and there's another conversation below it, pre-select row 1
      // so Cmd+K -> Enter still jumps straight back to your previous chat in one keystroke.
      const defSel=(PAL.results.length>1&&PAL.results[0].isCur)?1:0;
      PAL.sel=opts.preserveSel?Math.max(0,Math.min(prevSel,PAL.results.length-1)):defSel;
      markSel();return;
    }
    if(PAL.filter==='ready'){
      const list=act.filter(c=>{const u=convUnreadInfo(c.id,summary);return u.ready.length||u.writing.length})
        .sort((a,b)=>{
          const ua=convUnreadInfo(a.id,summary),ub=convUnreadInfo(b.id,summary);
          if(!!ub.ready.length!==!!ua.ready.length)return ub.ready.length?1:-1;
          return byVisit(a,b);
        });
      if(!list.length){box.innerHTML='<div class="pempty">No replies waiting or unread across your conversations.</div>';PAL.sel=0;renderPalPreview();return}
      const g=document.createElement('div');g.className='tl-day';g.textContent='Ready & writing';wrap.appendChild(g);
      for(const c of list){const i=PAL.results.length,r={cid:c.id,k:'conv',x:c.title||'New conversation',meta:c,isCur:c.id===curId,unvisited:!getConvVisitTs(c.id)};PAL.results.push(r);wrap.appendChild(convRow(r,i,summary))}
      box.appendChild(wrap);
      PAL.sel=Math.max(0,Math.min(prevSel,PAL.results.length-1));markSel();return;
    }
    if(PAL.filter==='marked'){
      const list=act.filter(c=>c.marked||(Array.isArray(c.marks)&&c.marks.length)).sort(byVisit);
      if(!list.length){box.innerHTML='<div class="pempty">No marked conversations or spots yet.</div>';PAL.sel=0;renderPalPreview();return}
      const g=document.createElement('div');g.className='tl-day';g.textContent='Marked';wrap.appendChild(g);
      for(const c of list){const i=PAL.results.length,r={cid:c.id,k:'conv',x:c.title||'New conversation',meta:c,isCur:c.id===curId,unvisited:!getConvVisitTs(c.id)};PAL.results.push(r);wrap.appendChild(convRow(r,i,summary))}
      box.appendChild(wrap);
      PAL.sel=Math.max(0,Math.min(prevSel,PAL.results.length-1));markSel();return;
    }
    if(PAL.filter==='pinned'){
      const list=act.filter(c=>c.pinned||(Array.isArray(c.pins)&&c.pins.length)).sort((a,b)=>((b.pinned?1:0)-(a.pinned?1:0))||byVisit(a,b));
      if(!list.length){box.innerHTML='<div class="pempty">No pinned conversations or branches yet.</div>';PAL.sel=0;renderPalPreview();return}
      const g=document.createElement('div');g.className='tl-day';g.textContent='Pinned';wrap.appendChild(g);
      for(const c of list){const i=PAL.results.length,r={cid:c.id,k:'conv',x:c.title||'New conversation',meta:c,isCur:c.id===curId,unvisited:!getConvVisitTs(c.id)};PAL.results.push(r);wrap.appendChild(convRow(r,i,summary))}
      box.appendChild(wrap);
      PAL.sel=Math.max(0,Math.min(prevSel,PAL.results.length-1));markSel();return;
    }
  }
  let res;try{res=await queryIndex(q)}catch(e){box.innerHTML='<div class="pempty">Search couldn\'t load. Check your connection and try again.</div>';renderPalPreview();return}
  if(q!==PAL.q)return;
  res=scopeFilter(res);
  {const gone=new Set(state.convList.filter(c=>c.trashed).map(c=>c.id));if(state.conv&&state.conv.trashed)gone.add(state.conv.id);if(gone.size)res=res.filter(r=>!gone.has(r.cid))}   // not what's in the trash
  if(PAL.scope==='all'&&PAL.filter!=='recent'){
    const allowed=new Set(activeConvItems().filter(c=>{
      if(PAL.filter==='ready'){const u=convUnreadInfo(c.id,summary);return u.ready.length||u.writing.length}
      if(PAL.filter==='marked')return c.marked||(Array.isArray(c.marks)&&c.marks.length);
      if(PAL.filter==='pinned')return c.pinned||(Array.isArray(c.pins)&&c.pins.length);
      return true;
    }).map(c=>c.id));
    res=res.filter(r=>allowed.has(r.cid));
  }
  {const seen=new Set();res=res.filter(r=>{const k=resultKey(r);if(seen.has(k))return false;seen.add(k);return true})}   // one row per message: its best passage
  // keep the best few hits per conversation, conversations ordered by their best hit
  const cap=PAL.scope==='all'?4:40;   // one conversation: show its matches, not just the best few
  const by=new Map();for(const r of res){const a=by.get(r.cid)||[];if(a.length<cap)a.push(r);by.set(r.cid,a)}
  const groups=[...by.entries()].slice(0,12);
  PAL.results=[];PAL.sel=0;box.replaceChildren();
  if(!groups.length){box.innerHTML=`<div class="pempty">No matches for “${esc(q)}”${PAL.scope==='thread'?(PAL.stid==='doc'?' in the document':' in this thread'):PAL.scope==='conv'?' in this conversation':''}.</div>`;aiExpandRow(box,true);markSel();return}
  for(const [cid,rs] of groups){
    const m=convMeta(cid);const g=document.createElement('div');g.className='pgrp';
    g.innerHTML=`${m.doc?ic('doc').replace('class="i"','class="i" style="width:12px;height:12px"'):''}<span></span>${m.archived?'<span class="arc">archived</span>':''}`;g.querySelector('span').textContent=m.title||'Conversation';box.appendChild(g);
    for(const r of rs){const i=PAL.results.length;PAL.results.push(r);box.appendChild(resultRow(r,i,matchTerms(r,q)))}
  }
  aiExpandRow(box,false);
  PAL.sel=Math.max(0,Math.min(prevSel,Math.max(0,PAL.results.length-1)));
  markSel();
}
function resultRow(r,i,terms){
  const d=document.createElement('div');d.className='pr';d.dataset.i=i;
  const [label]=KIND[r.k]||['Match'];
  let c='var(--faint)';if(state.conv&&state.conv.id===r.cid&&r.tid&&T(r.tid)&&T(r.tid).parent)c=color(T(r.tid));
  d.style.setProperty('--c',c);
  if(r.ai){d.classList.add('pai');d.innerHTML=`<span class="pk">${ic('sparkle')}</span><div class="pm"><div class="ps"></div><div class="pt"></div></div>`;
    d.querySelector('.ps').textContent=r.label;d.querySelector('.pt').textContent=r.sub||'';d.title=r.tip||'';return d}
  const where0=r.jump?(r.pinned?'Pinned':''):r.k==='d'?`Page ${r.p}`:r.k==='ct'?'':threadTitle(r.cid,r.tid,r);
  const where=r.why?where0+(where0?' · ':'')+r.why:r.q&&r.q!==PAL.q?where0+(where0?' · ':'')+'found with “'+r.q+'”':where0;
  const drillHtml=r.k==='ct'?`<button type="button" class="pr-drill" data-pal-drill="${esc(r.cid)}" title="Browse branches in this conversation (→)" aria-label="Browse branches">${ic('ar')}</button>`:'';
  d.innerHTML=`<span class="pk">${r.jump?'Open':label+(r.k==='d'&&r.p?' p. '+r.p:'')}</span><div class="pm">${where?`<div class="pt"></div>`:''}<div class="ps">${r.jump?esc(r.x):snippet(r.x||'',terms,r.q||PAL.q)}</div></div>${drillHtml}`;
  if(where)d.querySelector('.pt').textContent=where;
  return d;
}
/* ---------- "Describe it instead": find something you half remember ----------
   Step 1 (findExpand): one quick model call with only what you typed and the titles in the search's scope;
   it returns likely search phrases, each searched as usual, results merged (found by more phrases = higher).
   Step 2 (findPick, only when asked): short snippets of the best candidates go to the model, which picks
   the ones that match, with a reason. Both are one-off calls: nothing is added to any conversation or saved. */
const canAskModel=()=>io.llm&&io.llm.kind!=='none'&&!io.offline;
// one-off calls (Describe it instead): the fast model of the family in use, as for titles (Haiku or Terra)
function fastModel(){return titleModel(state.conv||{msgs:{}},settings.model)}
/* Describe it instead is the one thing that reaches across conversations (titles; snippets if you let it pick), so it
   has its own model, picked beside it (settings.findModel). By default the quick model of the family in use, but never
   a Gemini one unless that's all there is: a free-tier Gemini key lets Google use what's sent. */
function findModel(){
  const ids=io.llm?io.llm.models().map(x=>x[0]):[];
  if(settings.findModel&&ids.includes(settings.findModel))return settings.findModel;
  const f=fastModel();if(app.MODEL_FAM(f)!=='google')return f;
  const native=ids.filter(x=>!/^compat:/i.test(x));
  return native.find(x=>app.MODEL_FAM(x)==='claude'&&/haiku/i.test(x))
    ||native.find(x=>app.MODEL_FAM(x)==='gpt'&&/terra/i.test(x))
    ||native.find(x=>app.MODEL_FAM(x)==='gpt'&&/mini|luna/i.test(x))||f;
}
function scopeTitles(){
  if(PAL.scope==='thread'&&state.conv){if(PAL.stid==='doc')return [state.conv.doc?state.conv.doc.name:'The document'];return [state.conv.title,...ancestors(PAL.stid).filter(id=>id!=='main').map(id=>T(id).title)].filter(Boolean)}   // its path: the conversation, then each thread down to this one
  if(PAL.scope==='conv'&&state.conv)return [state.conv.title,...Object.values(state.conv.threads).filter(t=>t.parent).map(t=>t.title),...(state.conv.doc?[state.conv.doc.name]:[])].filter(Boolean);
  const items=state.convList.map(c=>state.conv&&c.id===state.conv.id?metaOf(state.conv):c);if(state.conv&&!items.find(c=>c.id===state.conv.id))items.unshift(metaOf(state.conv));
  return [...items.filter(c=>c.pinned),...items.filter(c=>!c.pinned).sort((a,b)=>(b.updated||0)-(a.updated||0))].slice(0,150).map(c=>c.title).filter(Boolean);
}
const AIQ={seq:0};
async function askFind(text){
  const r=await io.llm.complete({system:PROMPTS.find.system,messages:[{role:'user',content:text}],model:findModel(),effort:'low',web:false});
  return r.text||'';
}
function aiRows(box,rows){for(const r of rows){const i=PAL.results.length;PAL.results.push(r);const el=resultRow(r,i,[]);box.appendChild(el);if(r.ai)el.appendChild(findModelButton())}}
// "Asks: Haiku 5.5 ▾": which model Describe it instead uses; opens the same grouped menu as the top bar's
function findModelButton(){
  const b=document.createElement('button');b.type='button';b.className='paimodel';b.setAttribute('aria-haspopup','true');
  const id=findModel(),l=(io.llm.models().find(x=>x[0]===id)||[0,id])[1];b.textContent='Asks: '+l;b.title='The model Describe it instead asks (what you typed and titles; snippets only if you let it pick)';
  b.addEventListener('click',e=>{e.stopPropagation();e.preventDefault();if(modelsOpen()&&modelMenuAnchor()===b)return closeModels();
    openModelMenu({anchor:b,find:true,cur:()=>findModel(),pick:(v)=>{settings.findModel=v||null;saveSettings();for(const x of document.querySelectorAll('.paimodel'))x.textContent='Asks: '+(io.llm.models().find(m=>m[0]===findModel())||[0,findModel()])[1]}})});
  b.addEventListener('mousedown',e=>e.stopPropagation());
  return b;
}
function aiExpandRow(box,none){
  if(!canAskModel()||PAL.q.length<3)return;
  aiRows(box,[{ai:'expand',label:none?'Nothing matched. Describe it instead: find it with AI':'Describe it instead: find it with AI',
    sub:'Sends what you typed and your '+(PAL.scope==='thread'?'thread’s':PAL.scope==='conv'?'conversation’s':'conversations’')+' titles, nothing else',tip:'The model suggests the words you probably used; Digress searches for them. Your conversations’ text isn’t sent.'}]);
}
async function findExpand(){
  const desc=PAL.q,seq=++AIQ.seq,box=$('#palRes'),row=box.querySelector('.pr.pai');
  if(row){row.querySelector('.ps').textContent='Thinking of the words you might have used…';row.classList.add('busy')}
  let phrases;
  try{phrases=(await askFind(PROMPTS.find.expand({desc,titles:scopeTitles()}))).split('\n').map(x=>x.replace(/^[\s\-*•\d.)]+/,'').replace(/["“”]/g,'').trim()).filter(x=>x&&x.length<60).slice(0,8)}
  catch(e){if(seq===AIQ.seq&&row){row.classList.remove('busy');row.querySelector('.ps').textContent='Couldn’t ask the model: '+((e&&e.message)||'error')}return}
  if(seq!==AIQ.seq||desc!==PAL.q)return;
  const found=new Map();
  for(const ph of [...phrases,desc]){   // the model's phrases first: a passage they find lands on their words, not on yours
    let rs=scopeFilter(await queryIndex(ph));
    rs.slice(0,30).forEach((r,i)=>{const k=resultKey(r),f=found.get(k);if(f){f.score2+=1/(i+2)}else found.set(k,{...r,q:ph,score2:1/(i+2)})});
  }
  const list=[...found.values()].sort((a,b)=>b.score2-a.score2);
  PAL.ai={desc,phrases,list};
  showAiResults(list.slice(0,12),`Found with AI · ${phrases.slice(0,4).map(p=>'“'+p+'”').join(' ')}`);
  if(list.length)aiRows(box,[{ai:'pick',label:'Still not it? Let the model pick from these',sub:'Sends short snippets of '+(list.length===1?'the top match':'the top '+Math.min(25,list.length)+' matches'),tip:'The model reads ~300-character snippets of these passages and picks the ones that fit your description.'}]);
  else box.insertAdjacentHTML('beforeend','<div class="pempty">The model’s words didn’t match anything either.</div>');
  markSel();
}
async function findPick(){
  const ai=PAL.ai;if(!ai)return;const seq=++AIQ.seq,box=$('#palRes'),row=[...box.querySelectorAll('.pr.pai')].pop();
  if(row){row.querySelector('.ps').textContent='Reading the snippets…';row.classList.add('busy')}
  const cand=ai.list.slice(0,25),items=cand.map(r=>{const low=foldKeep(r.x),sp=bestSpot(low,matchTerms(r,r.q),r.q),a=Math.max(0,(sp.hits.length?sp.from:0)-120);
    return {where:(convMeta(r.cid).title||'')+(r.k==='d'?' · p. '+r.p:''),text:(a?'…':'')+r.x.slice(a,a+300).replace(/\s+/g,' ')+'…'}});
  let picks=[];
  try{const t=await askFind(PROMPTS.find.pick({desc:ai.desc,items}));const a=t.indexOf('['),b=t.lastIndexOf(']');picks=JSON.parse(t.slice(a,b+1))}
  catch(e){if(seq===AIQ.seq&&row){row.classList.remove('busy');row.querySelector('.ps').textContent='Couldn’t ask the model: '+((e&&e.message)||'its reply wasn’t a list')}return}
  if(seq!==AIQ.seq||PAL.ai!==ai)return;
  const chosen=(Array.isArray(picks)?picks:[]).map(p=>p&&cand[(p.n|0)-1]&&{...cand[(p.n|0)-1],why:String(p.why||'').slice(0,120)}).filter(Boolean).slice(0,5);
  if(!chosen.length){if(row){row.classList.remove('busy');row.querySelector('.ps').textContent='The model didn’t find it among these.'}return}
  showAiResults(chosen,'Picked by AI');markSel();
}
function showAiResults(list,head){
  const box=$('#palRes');PAL.results=[];PAL.sel=0;box.replaceChildren();
  const g=document.createElement('div');g.className='pgrp';g.textContent=head;box.appendChild(g);
  for(const r of list){const i=PAL.results.length;PAL.results.push(r);box.appendChild(resultRow(r,i,matchTerms(r,r.q)))}
}
function markSel(){
  document.querySelectorAll('#palRes .pr').forEach(el=>el.classList.toggle('sel',+el.dataset.i===PAL.sel));
  const s=document.querySelector('#palRes .pr.sel');
  s&&s.scrollIntoView({block:'nearest'});
  renderPalPreview();
}
function lastExchangeHtml(fullConv,tid,focusMid=''){
  if(!fullConv||!fullConv.order||!fullConv.msgs)return '';
  const ord=fullConv.order[tid]||[];
  if(!ord.length)return '';
  let uMsg=null,rMsg=null;
  if(focusMid&&fullConv.msgs[focusMid]){
    const m0=fullConv.msgs[focusMid],idx=ord.indexOf(focusMid);
    if(m0.role==='user'){uMsg=m0;if(idx>=0&&idx+1<ord.length&&fullConv.msgs[ord[idx+1]]?.role==='assistant')rMsg=fullConv.msgs[ord[idx+1]]}
    else{rMsg=m0;if(idx>0&&fullConv.msgs[ord[idx-1]]?.role==='user')uMsg=fullConv.msgs[ord[idx-1]]}
  }else{
    for(let i=ord.length-1;i>=0;i--){
      const m=fullConv.msgs[ord[i]];if(!m)continue;
      if(!rMsg&&m.role==='assistant')rMsg=m;
      else if(m.role==='user'){uMsg=m;break}
      if(!rMsg&&m.role==='note'){rMsg=m;break}
    }
  }
  const qTxt=uMsg?mathPlain(plain(uMsg.content||'')):'';
  const aTxt=rMsg&&!rMsg.pending?mathPlain(plain(rMsg.content||'')):'';
  if(!qTxt&&!aTxt&&!(rMsg&&rMsg.pending))return '';
  return `<div class="brp-msgs">${qTxt?`<div class="brp-msg user"><b>You</b><p>${esc(trunc(qTxt,1100))}</p></div>`:''}${rMsg&&rMsg.pending?'<div class="brp-msg assistant"><b>Reply</b><p class="brp-note">Writing reply…</p></div>':(aTxt?`<div class="brp-msg assistant"><b>${rMsg&&rMsg.role==='note'?'Takeaway':'Reply'}</b><p>${esc(trunc(aTxt,1800))}</p></div>`:'')}</div>`;
}
function renderPalConvPreview(prev,r,fullConv,loadingNote=''){
  const c=r.meta||convMeta(r.cid);
  const summary=app.getUnreadSummary?app.getUnreadSummary():{};
  const visits=convVisitsRaw(r.cid);
  const marks=fullConv?extractConvMarks(fullConv):(Array.isArray(c.marks)?c.marks:[]);
  PAL.prevMarks=marks;
  const places=buildConvPlaces(r.cid,fullConv,'all',summary);
  const isCur=!!(state.conv&&state.conv.id===r.cid);
  const eyebrowParts=[];
  if(isCur)eyebrowParts.push('Current');
  if(c.folder)eyebrowParts.push(c.folder);
  if(c.doc)eyebrowParts.push(c.docName||'Document');
  if(Number(c.wikiPages||0)>0)eyebrowParts.push(`${c.wikiPages} wiki page${c.wikiPages===1?'':'s'}`);
  if(Number(c.branchCount||0)>0)eyebrowParts.push(`${c.branchCount} branch${c.branchCount===1?'':'es'}`);
  const visTs=getConvVisitTs(r.cid);
  const updTs=c.updated||c.created||0;
  if(!isCur){
    if(visTs)eyebrowParts.push(`Visited ${fmtRelShort(visTs)}`);
    else if(updTs)eyebrowParts.push(`Updated ${fmtRelShort(updTs)}`);
  }

  const readyItems=places.filter(p=>p.isReady||p.isWriting);
  const readyHtml=readyItems.length?`<div class="brp-sec"><div class="brp-lbl">Ready &amp; writing</div><ul class="brp-clicklist">${readyItems.slice(0,5).map(p=>`<li><button type="button" class="${p.isReady?'rready':''}" style="--c:${p.color}" data-palp-branch="${esc(r.cid)}|${esc(p.tid)}|${esc(p.mid||'')}"><span class="pr-dot"></span><span class="bcl-t">${esc(p.title)}</span>${p.isReady?'<span class="tl-tag ready pr-st ready">Ready</span>':(p.unverified?'<span class="tl-tag pr-st unverified">Left replying</span>':'<span class="tl-tag writing pr-st writing"><i></i><i></i><i></i></span>')}</button></li>`).join('')}</ul></div>`:'';

  let lastHtml='';
  if(fullConv){
    const curTid=isCur?(fullConv.ui&&fullConv.ui.view==='canvas'?(cvState()&&cvState().sel):curPane()):'';
    const focusTid=(isCur&&curTid&&curTid!=='doc'&&curTid!=='wiki'?curTid:'')||(readyItems[0]&&readyItems[0].tid)||(visits[0]&&visits[0].tid)||(fullConv.threads&&fullConv.threads.main?'main':'');
    if(focusTid&&focusTid!=='doc'&&focusTid!=='wiki'){
      const t=fullConv.threads&&fullConv.threads[focusTid];
      const lbl=isCur?`Currently reading · ${focusTid==='main'?'Main':trunc((t&&t.title)||'Branch',34)}`
        :readyItems[0]&&readyItems[0].tid===focusTid?`Latest in “${trunc((t&&t.title)||'Main',34)}”`
        :(focusTid==='main'?'Latest in Main':`Where you left off · ${trunc((t&&t.title)||'Branch',34)}`);
      const ex=lastExchangeHtml(fullConv,focusTid,(visits[0]&&visits[0].tid===focusTid&&visits[0].mid)||'');
      if(ex)lastHtml=`<div class="brp-sec"><div class="brp-lbl">${esc(lbl)}</div>${ex}</div>`;
    }
  }else if(c.snippet){
    lastHtml=`<div class="brp-sec"><div class="brp-lbl">Excerpt</div><div class="brp-quote">${esc(c.snippet)}</div></div>`;
  }

  const branchItems=places.filter(p=>!p.isReady&&!p.isWriting).slice(0,6);
  const brHtml=branchItems.length?`<div class="brp-sec"><div class="brp-lbl">Branches &amp; places</div><ul class="brp-clicklist">${branchItems.map(p=>{
    const attr=p.tid==='doc'?`data-palp-doc="${esc(r.cid)}|${p.page||0}"`:p.tid==='wiki'?`data-palp-wiki="${esc(r.cid)}|${esc(p.wikiSlug||'')}"`:`data-palp-branch="${esc(r.cid)}|${esc(p.tid)}|${esc(p.mid||'')}"`;
    return `<li><button type="button" style="--c:${p.color}" ${attr}><span class="pr-dot${p.marked?' marked':''}">${p.marked?ic('mark'):''}</span><span class="bcl-t">${esc(p.title)}</span>${p.sub?`<span class="bcl-sub">${esc(p.sub)}</span>`:''}</button></li>`;
  }).join('')}</ul></div>`:'';

  const mkHtml=marks.length?`<div class="brp-sec"><div class="brp-lbl">Marked (${marks.length})</div><ul class="brp-clicklist">${marks.slice(0,5).map((mk,idx)=>`<li><button type="button" data-palp-mark="${idx}"><span class="pr-dot marked">${ic('mark')}</span><span class="bcl-t">${esc(mk.label||mk.branchTitle||'Marked spot')}</span>${mk.branchTitle&&mk.kind!=='branch'?`<span class="bcl-sub">${esc(mk.branchTitle)}</span>`:''}</button></li>`).join('')}</ul></div>`:'';

  const noteHtml=loadingNote?`<div class="brp-note">${esc(loadingNote)}</div>`:'';
  const actsHtml=isCur
    ?`<button type="button" class="mbtn primary brp-open" data-palp-drill="${esc(r.cid)}">Branches</button>`
    :`<button type="button" class="mbtn brp-open" data-palp-drill="${esc(r.cid)}">Branches</button><button type="button" class="mbtn primary brp-open" data-palp-open>Resume</button>`;
  prev.innerHTML=`<div class="brp-head" style="--c:var(--accent)"><div class="brp-ht"><div class="brp-eyebrow"><span class="brp-ico">${ic(c.doc?'doc':Number(c.wikiPages||0)>0?'wiki':'chat')}</span><span>${esc(eyebrowParts.join(' · ')||'Conversation')}</span></div><h3>${esc(c.title||'New conversation')}</h3></div><div class="brp-acts">${actsHtml}</div></div><div class="brp-body">${readyHtml}${lastHtml}${brHtml}${mkHtml}${noteHtml}</div>`;
}
function renderPalBranchPreview(prev,r,fullConv,loadingNote=''){
  const meta=convMeta(r.cid);
  const pc=r.color||'var(--accent)';
  if(r.tid==='doc'){
    const doc=fullConv&&fullConv.doc;
    prev.innerHTML=`<div class="brp-head" style="--c:var(--accent)"><div class="brp-ht"><div class="brp-eyebrow"><span class="brp-ico">${ic('doc')}</span><span>${esc(meta.title||'Conversation')}${r.page?` · p. ${r.page}`:''}</span></div><h3>${esc((doc&&doc.name)||r.title||'Document')}</h3></div><div class="brp-acts"><button type="button" class="mbtn primary brp-open" data-palp-open>Jump</button></div></div><div class="brp-body"><div class="brp-note">${r.page?`Jump straight to page ${r.page}.`:'Open the document pane.'}</div></div>`;
    return;
  }
  if(r.tid==='wiki'){
    const pg=fullConv&&fullConv.wiki&&r.wikiSlug&&fullConv.wiki.pages&&fullConv.wiki.pages[r.wikiSlug];
    const ex=pg&&pg.kind!=='html'?trunc(mathPlain(plain(pg.content||'')),1800):'';
    prev.innerHTML=`<div class="brp-head" style="--c:var(--accent)"><div class="brp-ht"><div class="brp-eyebrow"><span class="brp-ico">${ic('wiki')}</span><span>${esc(meta.title||'Conversation')} · Living Wiki</span></div><h3>${esc((pg&&pg.title)||r.title||'Wiki')}</h3></div><div class="brp-acts"><button type="button" class="mbtn primary brp-open" data-palp-open>Open</button></div></div><div class="brp-body">${ex?`<div class="brp-quote">${esc(ex)}</div>`:'<div class="brp-note">Open the Living Wiki pane.</div>'}</div>`;
    return;
  }
  const t=fullConv&&fullConv.threads&&fullConv.threads[r.tid];
  const anchorRaw=t&&((t.anchorMsg==='CLIP'?clipBodyText(t.anchorText,t.title):t.anchorText)||t.regionText||'').trim();
  const anchorHtml=anchorRaw?`<div class="brp-sec"><div class="brp-lbl">Anchored to</div><div class="brp-quote">${esc(trunc(mathPlain(plain(anchorRaw)),900))}</div></div>`:'';
  const exHtml=fullConv?lastExchangeHtml(fullConv,r.tid,r.mid||''):(r.sub?`<div class="brp-quote">${esc(r.sub)}</div>`:'');
  const noteHtml=loadingNote?`<div class="brp-note">${esc(loadingNote)}</div>`:'';
  prev.innerHTML=`<div class="brp-head" style="--c:${pc}"><div class="brp-ht"><div class="brp-eyebrow"><span class="brp-dot"></span><span>${esc(meta.title||'Conversation')}</span>${r.isReady?'<span class="tl-tag ready pr-st ready">Ready</span>':r.isWriting?'<span class="tl-tag writing pr-st writing"><i></i><i></i><i></i></span>':''}</div><h3>${esc(r.title||'Branch')}</h3></div><div class="brp-acts"><button type="button" class="mbtn primary brp-open" data-palp-open>Open branch</button></div></div><div class="brp-body">${anchorHtml}${exHtml?`<div class="brp-sec"><div class="brp-lbl">Latest exchange</div>${exHtml}</div>`:''}${noteHtml}</div>`;
}
function renderPalMarkPreview(prev,r,fullConv,loadingNote=''){
  const mk=r.mark||{},meta=convMeta(r.cid);
  let bodyHtml='';
  if(fullConv&&mk.kind==='sec'&&mk.mid&&fullConv.msgs&&fullConv.msgs[mk.mid]){
    const sec=extractMarkdownSection(fullConv.msgs[mk.mid].content||'',Number(mk.key||0));
    if(sec)bodyHtml=`<div class="brp-sec"><div class="brp-lbl">Marked section</div><div class="brp-quote">${esc(trunc(mathPlain(plain(sec)),2200))}</div></div>`;
  }else if(fullConv&&mk.kind==='q'&&mk.mid&&fullConv.msgs&&fullConv.msgs[mk.mid]){
    bodyHtml=`<div class="brp-sec"><div class="brp-lbl">Marked question</div>${lastExchangeHtml(fullConv,mk.tid,mk.mid)}</div>`;
  }else if(fullConv&&mk.kind==='branch'&&mk.tid){
    bodyHtml=lastExchangeHtml(fullConv,mk.tid,'');
  }
  if(!bodyHtml&&mk.pos)bodyHtml=`<div class="brp-note">${esc(mk.pos)}</div>`;
  const noteHtml=loadingNote?`<div class="brp-note">${esc(loadingNote)}</div>`:'';
  prev.innerHTML=`<div class="brp-head" style="--c:${r.color||'var(--accent)'}"><div class="brp-ht"><div class="brp-eyebrow"><span class="brp-ico">${ic('mark')}</span><span>${esc(meta.title||'Conversation')}${mk.branchTitle?` · ${esc(mk.branchTitle)}`:''}</span></div><h3>${esc(mk.label||mk.branchTitle||'Marked spot')}</h3></div><div class="brp-acts"><button type="button" class="mbtn primary brp-open" data-palp-open>Jump</button></div></div><div class="brp-body">${bodyHtml||'<div class="brp-note">Jump straight to this saved mark.</div>'}${noteHtml}</div>`;
}
function renderPalHitPreview(prev,r,fullConv){
  const meta=convMeta(r.cid);
  const terms=hitTerms(r);
  const [label]=KIND[r.k]||['Match'];
  const where=r.k==='d'?`Page ${r.p}`:threadTitle(r.cid,r.tid,r);
  const hitHtml=r.x?`<div class="brp-sec"><div class="brp-lbl">Matched ${esc(label.toLowerCase())}</div><div class="brp-hit">${snippet(r.x,terms,r.q||PAL.q)}</div></div>`:'';
  const ctxHtml=fullConv&&r.tid&&r.k!=='d'?`<div class="brp-sec"><div class="brp-lbl">Context</div>${lastExchangeHtml(fullConv,r.tid,r.mid||'')}</div>`:'';
  prev.innerHTML=`<div class="brp-head" style="--c:var(--accent)"><div class="brp-ht"><div class="brp-eyebrow"><span class="brp-ico">${ic(r.k==='d'?'doc':'search')}</span><span>${esc(meta.title||'Conversation')}${where?` · ${esc(where)}`:''}</span></div><h3>${esc(where||meta.title||'Match')}</h3></div><div class="brp-acts"><button type="button" class="mbtn primary brp-open" data-palp-open>Open match</button></div></div><div class="brp-body">${hitHtml}${ctxHtml}</div>`;
}
function renderPalCardPreview(prev,r){
  const c=r.card;if(!c){prev.innerHTML='';return}
  const status=app.inInbox(c)?'Inbox':c.status==='suspended'?'Suspended':(c.due||0)<=Date.now()?'Due':'Card';
  const where=[c.convTitle||'',c.where||''].filter(Boolean).join(' · ');
  const showBack=!!r.q&&!cardMatchesFront(c,r.q);
  prev.innerHTML=`<div class="brp-head" style="--c:var(--accent)"><div class="brp-ht"><div class="brp-eyebrow"><span class="brp-ico">${ic('cards')}</span><span>${esc(status)}${where?` · ${esc(where)}`:''}</span></div><h3>Flashcard</h3></div><div class="brp-acts"><button type="button" class="mbtn primary brp-open" data-palp-open>Open card</button></div></div><div class="brp-body"><div class="brp-sec"><div class="brp-lbl">Front</div><div class="brp-quote">${esc(mathPlain(plain(c.front||'')))}</div></div>${c.quote?`<div class="brp-sec"><div class="brp-lbl">Source quote</div><div class="brp-note">“${esc(trunc(c.quote,360))}”</div></div>`:''}<div class="brp-sec"><div class="brp-lbl">Back</div>${showBack?`<div class="brp-msg assistant"><p>${esc(mathPlain(plain(c.back||'')))}</p></div>`:`<div data-palp-card-back><button type="button" class="brp-imgbtn" data-palp-reveal-card>${ic('eye')}<span>Reveal answer</span></button></div>`}</div></div>`;
}
function renderPalPreview(){
  const prev=$('#palPrev');
  if(!prev||prev.hidden)return;
  clearTimeout(PAL.prevTimer);PAL.prevTimer=0;
  if(PAL.prevAbort){try{PAL.prevAbort.abort()}catch(_){}PAL.prevAbort=null}
  const tok=++PAL.prevToken;
  const r=PAL.results[PAL.sel];
  if(!r){
    prev.innerHTML='<div class="brp-empty">Select a conversation, branch, or match to preview it.</div>';
    return;
  }
  if(r.ai){
    prev.innerHTML=`<div class="brp-head" style="--c:var(--accent)"><div class="brp-ht"><div class="brp-eyebrow"><span class="brp-ico">${ic('sparkle')}</span><span>Describe it instead</span></div><h3>${esc(r.label)}</h3></div><div class="brp-acts"><button type="button" class="mbtn primary brp-open" data-palp-open>Run</button></div></div><div class="brp-body"><div class="brp-note">${esc(r.tip||r.sub||'')}</div></div>`;
    return;
  }
  if(r.k==='card'){renderPalCardPreview(prev,r);return}
  const draw=(fullConv,note='')=>{
    if(tok!==PAL.prevToken||!$('#pal')?.classList.contains('show'))return;
    if(r.k==='conv'||r.k==='ct')renderPalConvPreview(prev,r,fullConv,note);
    else if(r.k==='branch')renderPalBranchPreview(prev,r,fullConv,note);
    else if(r.k==='mark')renderPalMarkPreview(prev,r,fullConv,note);
    else renderPalHitPreview(prev,r,fullConv);
  };
  const syncConv=getCachedConvSync(r.cid);
  if(syncConv){draw(syncConv);return}
  // Render instant metadata/snippet at t=0ms (0 network)
  draw(null,io.offline?'Not cached offline — open when online for full preview.':'');
  // Check local IndexedDB cache immediately (0 network); only hit network after debounce if online.
  loadConvForPalette(r.cid,{allowNetwork:false}).then(cached=>{
    if(tok!==PAL.prevToken||!$('#pal')?.classList.contains('show'))return;
    if(cached){draw(cached);return}
    if(io.offline)return;
    PAL.prevTimer=setTimeout(()=>{
      if(tok!==PAL.prevToken||!$('#pal')?.classList.contains('show'))return;
      const ctrl=new AbortController();PAL.prevAbort=ctrl;
      loadConvForPalette(r.cid,{allowNetwork:true,signal:ctrl.signal}).then(loaded=>{
        if(tok!==PAL.prevToken||ctrl.signal.aborted||!$('#pal')?.classList.contains('show'))return;
        if(loaded)draw(loaded);
      });
    },150);
  });
}
async function openResult(r,keep){
  if(!r)return;
  if(r.ai){if(r.ai==='expand')findExpand();else findPick();$('#palIn').focus();return}
  if(r.k==='card'&&r.card){
    if(!keep)closePalette();
    const isDue=r.card.status==='active'&&!r.card.fix&&(r.card.due||0)<=Date.now();
    if(isDue){
      app.KS.first=r.card.id;
      await app.openCards('all','review');
    }else{
      app.KS.focus=r.card.id;
      await app.openCards('all',app.inInbox(r.card)?'inbox':'all');
    }
    return;
  }
  if(r.k==='mark'&&r.mark){
    if(!keep)closePalette();
    if(!PAL.marked){PAL.marked=true;markBack()}
    if(app.openSavedMark)await app.openSavedMark(r.cid,r.mark);
    return;
  }
  if(!keep)closePalette();
  if(!PAL.marked){PAL.marked=true;markBack()}   // one Back per search, however many results it opens
  // Conversation-level resume: restore exact saved layout, open/collapsed panes, reading spots, and canvas camera!
  if(r.k==='conv'||r.k==='ct'||r.jump){
    if(!state.conv||state.conv.id!==r.cid)await openConv(r.cid);
    return;
  }
  if(!state.conv||state.conv.id!==r.cid)await openConv(r.cid);
  if(!state.conv||state.conv.id!==r.cid)return;
  if(r.k==='branch'){
    if(r.tid==='doc'){
      if(!state.conv.doc)return;
      if(state.conv.ui.view==='canvas'){focusCard('doc');return}
      if(r.page){recordVisit({tid:'doc',page:r.page,sub:`p. ${r.page}`});await goToPage(r.page);return}
      if(app.openDocPane)app.openDocPane();
      revealPane('doc');
      recordVisit({tid:'doc'});
      return;
    }
    if(r.tid==='wiki'){
      if(!state.conv.wiki)return;
      if(app.openWikiPane)app.openWikiPane();
      if(r.wikiSlug&&app.selectWikiPage)app.selectWikiPage(r.wikiSlug);
      recordVisit({tid:'wiki',wikiSlug:r.wikiSlug||''});
      return;
    }
    if(!T(r.tid)){toast('That branch no longer exists.');return}
    recordVisit({tid:r.tid,mid:r.mid||''});
    if(state.conv.ui.view==='canvas'){focusCard(r.tid,r.mid||undefined);return}
    openThread(r.tid);state.conv.ui.collapsed=state.conv.ui.collapsed.filter(x=>x!==r.tid);invalidate('panes');invalidate('map');
    if(app.setLastPane)app.setLastPane(state.conv.id,r.tid);
    markCur();revealPane(r.tid);
    if(r.mid&&state.conv.msgs&&state.conv.msgs[r.mid])revealMsg(r.tid,r.mid);
    return;
  }
  const terms=hitTerms(r);
  if(r.k==='d'){recordVisit({tid:'doc',page:r.p||1,sub:`p. ${r.p||1}`});await goToPage(r.p||1);setTimeout(()=>{const el=paneEls.get('doc');if(!el)return;
    const root=el.querySelector(`.dpage[data-page="${r.p||1}"]`)||el.querySelector('.pb');showHit(root,el.querySelector('.pb'),terms,1,null,r.x)},450);return}
  const tid=r.tid;if(!T(tid)){toast('That part of the conversation no longer exists.');return}
  recordVisit({tid,mid:r.mid||''});
  if(state.conv.ui.view==='canvas'){focusCard(tid,r.mid);if(r.mid)setTimeout(()=>{const n=$('#cv').querySelector(`.cnode[data-ctid="${tid}"]`);if(!n)return;
    showHit(n.querySelector(`.cfull .msg[data-mid="${r.mid}"] .body`),n.querySelector('.cfull'),terms,contentScale(n),null,r.x)},350);return}
  if(r.k==='h'){openThread(tid);revealAnchor(tid);return}
  const wasOpen=!!(state.conv.ui.open.includes(tid)&&!state.conv.ui.collapsed.includes(tid)&&paneEls.get(tid)?.isConnected&&!paneEls.get(tid).classList.contains('rail'));
  openThread(tid);state.conv.ui.collapsed=state.conv.ui.collapsed.filter(x=>x!==tid);invalidate('panes');
  const pe0=paneEls.get(tid);
  if(pe0){if(pe0.__stopHold)pe0.__stopHold(true);pe0.__restGen=(pe0.__restGen||0)+1;pe0.__restoring=false;app.markJumping(pe0,1500)}
  revealPane(tid);
  if(r.mid)requestAnimationFrame(()=>{const pe=paneEls.get(tid);const b=pe&&pe.querySelector(`.msg[data-mid="${r.mid}"] .body`);
    if(pe&&pe.__stopHold)pe.__stopHold(true);
    if(b&&showHit(b,pe.querySelector('.pb'),terms,1,()=>rememberSpot(pe),r.x,{instant:!wasOpen}))return;revealMsg(tid,r.mid,{instant:!wasOpen})});
}
/* ---------- landing on the words a search found ----------
   The matched words are painted with the CSS Highlight API (no DOM changes, so anchors are untouched) and
   the pane scrolls to the place where most of them sit close together. Without the API it still scrolls. */
function hitTerms(r){return matchTerms(r,r.q||PAL.q)}
let hitTimer=0,hitSticky=false;
function clearHit(){clearTimeout(hitTimer);hitTimer=0;hitSticky=false;try{CSS.highlights.delete('digress-hit')}catch(e){}}
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!e.defaultPrevented&&hitSticky)clearHit()});
// where a passage (plain text from the index) sits in the rendered text: find a run of its words
// (from its start, middle or end, since math and diagrams render differently); null if none matches
function passageAt(low,near){
  const ws=qWords(near);if(ws.length<4)return null;
  for(const at of [0,Math.floor(ws.length/2)-3,ws.length-6]){
    const run=ws.slice(Math.max(0,at),Math.max(0,at)+6);if(run.length<4)continue;
    const re=new RegExp(WB+run.map(reEsc).join('[^\\p{L}\\p{N}]+'),'gu'),ms=[...low.matchAll(re)];
    const m=ms.length===1&&ms[0];   // only a run that occurs once says where the passage is
    if(m){const before=near.length*Math.max(0,at)/ws.length;return [Math.max(0,m.index-before-40),m.index-before+near.length*1.3+80]}
  }
  return null;
}
function showHit(root,scroller,terms,scale,before,near,opts={}){
  if(!root||!scroller||!terms.length)return false;
  const {nodes,text}=linedText(root,el=>el.closest('.acts,button,.math,mjx-container,svg,.pnum'));   // a PDF's lines read with a space between
  // search within the result's passage when it can be found (so a word that's also earlier in the message
  // doesn't win); else the whole text
  const low=foldKeep(text),reg=near&&passageAt(low,foldKeep(near)),a=reg?Math.floor(reg[0]):0;   // folded, offsets kept: café = cafe
  let sp=bestSpot(reg?low.slice(a,Math.ceil(reg[1])):low,terms,PAL.q);
  if(reg&&sp.hits.length){sp.hits=sp.hits.map(h=>[h[0]+a,h[1]+a,h[2]]);sp.from+=a;sp.to+=a}
  if(reg&&!sp.phrase){const whole=bestSpot(low,terms,PAL.q);if(whole.phrase||!sp.hits.length)sp=whole}   // the typed phrase anywhere beats a loose match in the passage
  const hits=sp.hits;   // the typed phrase, else the closest cluster
  if(!hits.length)return false;
  const at=o=>{let lo=0,hi=nodes.length-1;while(lo<hi){const mid=(lo+hi+1)>>1;if(nodes[mid][1]<=o)lo=mid;else hi=mid-1}return [nodes[lo][0],o-nodes[lo][1]]};
  const ranges=[];for(let j=0;j<hits.length;j++){if(hits[j][0]<sp.from||hits[j][0]>=sp.to)continue;
    const r=document.createRange(),[a,ao]=at(hits[j][0]),[b,bo]=at(hits[j][1]-1);r.setStart(a,ao);r.setEnd(b,bo+1);ranges.push(r)}
  before&&before();
  const rr=ranges[0].getBoundingClientRect(),sr=scroller.getBoundingClientRect();
  app.jumpScrollBy(scroller,{top:(rr.top-sr.top-sr.height/3)/scale,behavior:opts.instant?'instant':'smooth'});
  clearHit();try{CSS.highlights.set('digress-hit',new Highlight(...ranges))}catch(e){}
  hitTimer=setTimeout(clearHit,6000);
  return true;
}
/* ---------- Navigation history (Back / Forward) & Recent cognitive visits ---------- */
const BACK=[];
const FWD=[];
const NAV_MAX=25;
let navRestoring=false;
const VISITS_KEY='digress:visits';
const MAX_VISITS_CONV=40;
const MAX_VISITS_CONVS=30;
let visitsStore=null;
const visitSnaps=new Map();

function navLabelFor(conv,tid){
  if(!conv||!tid)return '';
  if(tid==='doc')return (conv.doc&&conv.doc.name)||'Document';
  if(tid==='wiki'||tid==='wiki-chat')return (conv.wiki&&conv.wiki.title)||'Wiki';
  if(tid==='main')return 'Main';
  const t=conv.threads&&conv.threads[tid];
  return (t&&t.title)||'';
}
function captureNav(meta={}){
  if(!state.conv)return null;
  const scroll={};
  for(const [tid,el] of paneEls){
    const pb=el.querySelector('.pb');
    if(pb)scroll[tid]=[pb.scrollTop,pb.scrollLeft];
  }
  const activeTid=meta.tid||(state.conv.ui.view==='canvas'?(cvState().sel||''):(curPane()||''));
  const label=meta.label||navLabelFor(state.conv,activeTid);
  return {
    cid:state.conv.id,
    view:state.conv.ui.view,
    layout:state.conv.ui.layout,
    open:[...state.conv.ui.open],
    collapsed:[...state.conv.ui.collapsed],
    swap:state.conv.ui.swap,
    scroll,
    panesLeft:$('#panes').scrollLeft,
    panesTop:$('#panes').scrollTop,
    cam:{...app.cam},
    cvOpen:[...((state.conv.ui.cv||{}).open||[])],
    tid:activeTid,
    label,
    ts:Date.now(),
  };
}
function sameNavPlace(a,b){
  if(!a||!b)return false;
  if(a.cid!==b.cid||a.view!==b.view||a.layout!==b.layout||a.tid!==b.tid)return false;
  if(a.open.join(',')!==b.open.join(',')||a.collapsed.join(',')!==b.collapsed.join(','))return false;
  if(Math.abs((a.panesLeft||0)-(b.panesLeft||0))>40||Math.abs((a.panesTop||0)-(b.panesTop||0))>40)return false;
  const sa=a.tid&&a.scroll&&a.scroll[a.tid],sb=b.tid&&b.scroll&&b.scroll[b.tid];
  const ta=Array.isArray(sa)?sa[0]:(sa||0),tb=Array.isArray(sb)?sb[0]:(sb||0);
  return Math.abs(ta-tb)<=48;
}
function markBack(meta){
  if(!state.conv||navRestoring)return;
  const snap=captureNav(meta);
  if(!snap)return;
  const prev=BACK.at(-1);
  if(prev&&sameNavPlace(prev,snap)&&(snap.ts-prev.ts)<1500){
    BACK[BACK.length-1]=snap;
  }else if(!(prev&&sameNavPlace(prev,snap))){
    BACK.push(snap);
    if(BACK.length>NAV_MAX)BACK.shift();
  }
  FWD.length=0;
  renderBack();
}
function clearNavHistory(){
  BACK.length=0;
  FWD.length=0;
  renderBack();
}
function pruneNavStack(arr){
  while(arr.length&&!(state.conv&&state.conv.id===arr.at(-1).cid)&&!state.convList.some(c=>c.id===arr.at(-1).cid))arr.pop();
}
function renderBack(){
  const b=$('#backChip'),f=$('#fwdChip');
  pruneNavStack(BACK);
  pruneNavStack(FWD);
  const mac=/Mac|iPhone|iPad/.test(navigator.platform||navigator.userAgent);
  const backK=mac?'⌥←':'Alt+←',fwdK=mac?'⌥→':'Alt+→';
  if(b){
    if(!BACK.length){b.classList.remove('show')}
    else{
      const s=BACK.at(-1),sameConv=!!(state.conv&&state.conv.id===s.cid);
      const cTitle=(sameConv?state.conv.title:(state.convList.find(c=>c.id===s.cid)||{}).title)||'New conversation';
      const curTid=sameConv&&state.conv.ui.view!=='canvas'?(curPane()||''):'';
      const lbl=sameConv
        ?(s.label&&s.tid&&s.tid!==curTid?`Back to “${trunc(s.label,26)}”`:'Back to where you were')
        :`Back to “${trunc(cTitle,36)}”`;
      b.querySelector('.bt').textContent=lbl;
      b.title=`${lbl}${BACK.length>1?` (${BACK.length} steps)`:''} (${backK})`;
      b.classList.add('show');
    }
  }
  if(f){
    if(!FWD.length){f.classList.remove('show')}
    else{
      const s=FWD.at(-1),sameConv=!!(state.conv&&state.conv.id===s.cid);
      const cTitle=(sameConv?state.conv.title:(state.convList.find(c=>c.id===s.cid)||{}).title)||'New conversation';
      const target=sameConv?(s.label||''):cTitle;
      f.querySelector('.bt').textContent=target?`Forward · ${trunc(target,22)}`:'Forward';
      f.title=`Go forward${target?` to “${target}”`:''}${FWD.length>1?` (${FWD.length} steps)`:''} (${fwdK})`;
      f.classList.add('show');
    }
  }
  if(app.fitTop)app.fitTop();
}
async function applyNavSnapshot(s){
  if(!s)return;
  navRestoring=true;
  clearHit();
  try{
    if(!state.conv||state.conv.id!==s.cid){await openConv(s.cid);if(!state.conv||state.conv.id!==s.cid)return}
    const ok=id=>id==='doc'?!!state.conv.doc:id==='wiki'||id==='wiki-chat'?!!state.conv.wiki:id==='slot'?true:!!T(id);
    const open=s.open.filter(ok);if(open.length){state.conv.ui.open=open;state.conv.ui.collapsed=s.collapsed.filter(ok)}
    if(s.swap&&state.conv.ui.open.includes(s.swap))state.conv.ui.swap=s.swap;else delete state.conv.ui.swap;
    if(state.conv.ui.cv&&s.cvOpen)state.conv.ui.cv.open=s.cvOpen.filter(ok);
    if(s.view==='canvas'){if(state.conv.ui.view!=='canvas')setView('canvas');else invalidate('canvas');Object.assign(app.cam,s.cam);applyCam()}
    else{if(state.conv.ui.view==='canvas'||state.conv.ui.layout!==s.layout)setView(s.layout);else invalidate('panes')}
    invalidate('map');save();
    if(s.tid&&state.conv.ui.open.includes(s.tid)&&!state.conv.ui.collapsed.includes(s.tid)){
      if(app.setLastPane)app.setLastPane(state.conv.id,s.tid);
      markCur();
    }
    const put=()=>{
      for(const [tid,pos] of Object.entries(s.scroll||{})){
        const el=paneEls.get(tid),pb=el&&el.querySelector('.pb');
        if(pb){
          const top=Array.isArray(pos)?pos[0]:pos,left=Array.isArray(pos)?pos[1]:undefined;
          app.jumpScrollTo(pb,{top,...(typeof left==='number'?{left}:{}),behavior:'instant'},400);
        }
      }
      $('#panes').scrollLeft=s.panesLeft||0;$('#panes').scrollTop=s.panesTop||0;invalidate('wires-soon');
    };
    requestAnimationFrame(put);setTimeout(put,300);   // again once the document's pages have their sizes
  }finally{
    navRestoring=false;
    renderBack();
  }
}
async function goBack(){
  pruneNavStack(BACK);
  if(!BACK.length){renderBack();return false}
  const cur=captureNav();
  const s=BACK.pop();
  if(cur){
    FWD.push(cur);
    if(FWD.length>NAV_MAX)FWD.shift();
  }
  renderBack();
  await applyNavSnapshot(s);
  return true;
}
async function goForward(){
  pruneNavStack(FWD);
  if(!FWD.length){renderBack();return false}
  const cur=captureNav();
  const s=FWD.pop();
  if(cur){
    BACK.push(cur);
    if(BACK.length>NAV_MAX)BACK.shift();
  }
  renderBack();
  await applyNavSnapshot(s);
  return true;
}

/* ---------- Recent cognitive visits (per-device attention order in localStorage) ---------- */
const CONV_VISITS_KEY='digress:conv-visits';
const MAX_CONV_VISITS=100;
let convVisitsStore=null;
function loadConvVisits(){
  if(convVisitsStore)return convVisitsStore;
  try{
    const raw=JSON.parse(localStorage.getItem(CONV_VISITS_KEY)||'{}');
    convVisitsStore=raw&&typeof raw==='object'&&!Array.isArray(raw)?raw:{};
  }catch(_){convVisitsStore={}}
  return convVisitsStore;
}
function saveConvVisits(){
  if(!convVisitsStore)return;
  const entries=Object.entries(convVisitsStore);
  if(entries.length>MAX_CONV_VISITS){
    entries.sort((a,b)=>(Number(b[1])||0)-(Number(a[1])||0));
    convVisitsStore=Object.fromEntries(entries.slice(0,MAX_CONV_VISITS));
  }
  try{localStorage.setItem(CONV_VISITS_KEY,JSON.stringify(convVisitsStore))}catch(_){}
}
function touchConvVisit(cid,ts=Date.now()){
  if(!cid)return;
  const st=loadConvVisits();
  const prev=Number(st[cid]||0);
  if(ts<prev&&prev-ts<2000)return;
  st[cid]=ts;
  saveConvVisits();
}
function getConvVisitTs(cid){
  if(!cid)return 0;
  const st=loadConvVisits();
  const v=loadVisits()[cid];
  const vTs=Array.isArray(v)&&v[0]?Number(v[0].ts||0):0;
  return Math.max(Number(st[cid]||0),vTs);
}
function getAllConvVisits(){return {...loadConvVisits()}}
function loadVisits(){
  if(visitsStore)return visitsStore;
  try{
    const raw=JSON.parse(localStorage.getItem(VISITS_KEY)||'{}');
    visitsStore=raw&&typeof raw==='object'&&!Array.isArray(raw)?raw:{};
  }catch(_){visitsStore={}}
  return visitsStore;
}
function saveVisits(){
  if(!visitsStore)return;
  const entries=Object.entries(visitsStore);
  if(entries.length>MAX_VISITS_CONVS){
    entries.sort((a,b)=>((b[1]?.[0]?.ts)||0)-((a[1]?.[0]?.ts)||0));
    visitsStore=Object.fromEntries(entries.slice(0,MAX_VISITS_CONVS));
  }
  try{localStorage.setItem(VISITS_KEY,JSON.stringify(visitsStore))}catch(_){}
}
function visitSubOf(conv,tid,mid,page,wikiSlug){
  if(tid==='doc')return page?`p. ${page}`:'';
  if(tid==='wiki'){
    const pg=wikiSlug&&conv.wiki?.pages?.[wikiSlug];
    return pg?(pg.title||wikiSlug):'';
  }
  if(mid&&conv.msgs&&conv.msgs[mid]){
    const m=conv.msgs[mid];
    return trunc(plain(m.content||'').replace(/\s+/g,' ').trim(),90);
  }
  const ord=(conv.order&&conv.order[tid])||[];
  for(let i=ord.length-1;i>=0;i--){
    const m=conv.msgs&&conv.msgs[ord[i]];
    if(m&&m.role==='user'&&(m.content||'').trim())return trunc(plain(m.content).replace(/\s+/g,' ').trim(),90);
  }
  const t=conv.threads&&conv.threads[tid];
  return t&&t.anchorText?trunc(plain(t.anchorText).replace(/\s+/g,' ').trim(),90):'';
}
function recordVisit(info={}){
  if(!state.conv||navRestoring)return;
  const tid=info.tid;
  if(!tid||tid==='slot'||tid==='wiki-chat')return;
  if(tid!=='doc'&&tid!=='wiki'&&!T(tid))return;
  const cid=state.conv.id;
  const mid=info.mid||'';
  const page=Number(info.page||0)||0;
  const wikiSlug=info.wikiSlug||'';
  // Key by branch/document-page/wiki-page so visiting a branch and jumping to a specific message inside it
  // updates one clean entry instead of showing duplicate rows for the same branch.
  const key=tid==='doc'?(page?`doc:p:${page}`:'doc'):tid==='wiki'?(wikiSlug?`wiki:${wikiSlug}`:'wiki'):tid;
  const title=info.title||navLabelFor(state.conv,tid)||(tid==='main'?'Main':'Branch');
  const store=loadVisits();
  const list=Array.isArray(store[cid])?store[cid]:[];
  const ts=Date.now();
  const existingIdx=list.findIndex(x=>x&&x.key===key);
  let count=1,keptMid=mid;
  if(existingIdx>=0){
    const prev=list[existingIdx];
    // Already the most recently focused item and no narrower target arrived: refresh at most every 15s to avoid localStorage thrash.
    if(existingIdx===0&&!mid&&!page&&!wikiSlug&&(ts-(prev.ts||0))<15000){
      const el0=paneEls.get(tid),pb0=el0&&el0.querySelector('.pb');
      if(pb0)visitSnaps.set(`${cid}|${key}`,{top:pb0.scrollTop,left:pb0.scrollLeft});
      return;
    }
    count=(prev.count||1)+(ts-(prev.ts||0)>5000?1:0);
    if(!keptMid&&prev.mid&&(ts-(prev.ts||0))<1500)keptMid=prev.mid;
    list.splice(existingIdx,1);
  }
  const sub=info.sub!=null?String(info.sub):visitSubOf(state.conv,tid,keptMid,page,wikiSlug);
  const kind=info.kind||(tid==='doc'?'doc':tid==='wiki'?'wiki':keptMid?'msg':'branch');
  const item={key,tid,mid:keptMid,page,wikiSlug,kind,title,sub,ts,count};
  list.unshift(item);
  if(list.length>MAX_VISITS_CONV)list.length=MAX_VISITS_CONV;
  store[cid]=list;
  const el=paneEls.get(tid),pb=el&&el.querySelector('.pb');
  if(pb)visitSnaps.set(`${cid}|${key}`,{top:pb.scrollTop,left:pb.scrollLeft});
  saveVisits();
  touchConvVisit(cid,ts);
}
function getConvVisits(cid){
  const c=state.conv;
  if(!c||c.id!==cid)return [];
  const store=loadVisits();
  const list=Array.isArray(store[cid])?store[cid]:[];
  return list.filter(v=>{
    if(!v||!v.tid)return false;
    if(v.tid==='doc')return !!c.doc;
    if(v.tid==='wiki')return !!(c.wiki&&Object.keys(c.wiki.pages||{}).length);
    const t=T(v.tid);
    if(!t||hiddenNow(v.tid))return false;
    if(v.mid&&!c.msgs?.[v.mid])return false;
    return true;
  }).map(v=>({
    ...v,
    title:navLabelFor(c,v.tid)||v.title,
    sub:v.sub||visitSubOf(c,v.tid,v.mid,v.page,v.wikiSlug),
  }));
}
function jumpToVisit(v){
  if(!v||!state.conv)return;
  markBack();
  const c=state.conv;
  if(v.tid==='doc'){
    if(!c.doc)return;
    if(c.ui.view==='canvas'){focusCard('doc');return}
    if(v.page){goToPage(v.page);return}
    if(app.openDocPane)app.openDocPane();
    revealPane('doc');
    return;
  }
  if(v.tid==='wiki'){
    if(!c.wiki)return;
    if(app.openWikiPane)app.openWikiPane();
    if(v.wikiSlug&&app.selectWikiPage)app.selectWikiPage(v.wikiSlug);
    return;
  }
  if(!T(v.tid))return;
  if(c.ui.view==='canvas'){
    focusCard(v.tid,v.mid||undefined);
    recordVisit({tid:v.tid,mid:v.mid||''});
    return;
  }
  openThread(v.tid);
  c.ui.collapsed=c.ui.collapsed.filter(x=>x!==v.tid);
  invalidate('panes');invalidate('map');
  if(app.setLastPane)app.setLastPane(c.id,v.tid);
  markCur();
  revealPane(v.tid);
  if(v.mid&&c.msgs?.[v.mid]){
    revealMsg(v.tid,v.mid);
  }else{
    const snap=visitSnaps.get(`${c.id}|${v.key}`);
    if(snap){
      requestAnimationFrame(()=>{
        const pe=paneEls.get(v.tid),pb=pe&&pe.querySelector('.pb');
        if(pb)app.jumpScrollTo(pb,{top:snap.top,left:snap.left,behavior:'instant'},400);
      });
    }
  }
  recordVisit({tid:v.tid,mid:v.mid||''});
}
(()=>{
  const inp=$('#palIn');
  const palX=$('#palX');if(palX){palX.innerHTML=ic('x');palX.onclick=closePalette}
  const palMaxBtn=$('#palMax');
  if(palMaxBtn){
    syncPalMaxLayout();
    palMaxBtn.addEventListener('mousedown',e=>e.preventDefault());
    palMaxBtn.onclick=()=>{
      palMax=!palMax;
      try{localStorage.setItem('digress:pal-max',palMax?'1':'0')}catch(_){}
      syncPalMaxLayout();
    };
  }
  const palPrevTog=$('#palPrevTog');
  if(palPrevTog){
    syncPalPrevLayout();
    palPrevTog.addEventListener('mousedown',e=>e.preventDefault());
    palPrevTog.onclick=()=>{
      const next=!palPrevEnabled();
      palPrevPref=next;
      try{localStorage.setItem('digress:palprev',next?'1':'0')}catch(_){}
      syncPalPrevLayout();
      if(next)renderPalPreview();
    };
  }
  const palResizer=$('#palResizer');
  if(palResizer){
    let dragging=false;
    const isVert=()=>innerWidth<=759;
    const commitSplit=(pct)=>{
      if(isVert()){
        palSplitY=clampPalSplit(pct,22,76,46);
        try{localStorage.setItem('digress:palprev-split-y',String(palSplitY))}catch(_){}
      }else{
        palSplitX=clampPalSplit(pct,24,72,44);
        try{localStorage.setItem('digress:palprev-split-x',String(palSplitX))}catch(_){}
      }
      applyPalSplit();
    };
    const updateFromClient=(cx,cy)=>{
      const sp=palResizer.parentElement;if(!sp)return;
      const r=sp.getBoundingClientRect();
      if(isVert()){if(r.height>80)commitSplit(((cy-r.top)/r.height)*100)}
      else{if(r.width>120)commitSplit(((cx-r.left)/r.width)*100)}
    };
    palResizer.addEventListener('pointerdown',e=>{
      if(e.button&&e.button!==0)return;
      e.preventDefault();dragging=true;palResizer.classList.add('drag');
      try{palResizer.setPointerCapture(e.pointerId)}catch(_){}
    });
    palResizer.addEventListener('pointermove',e=>{if(!dragging)return;e.preventDefault();updateFromClient(e.clientX,e.clientY)});
    const endDrag=()=>{if(!dragging)return;dragging=false;palResizer.classList.remove('drag')};
    palResizer.addEventListener('pointerup',endDrag);
    palResizer.addEventListener('pointercancel',endDrag);
    palResizer.addEventListener('dblclick',()=>{commitSplit(isVert()?46:44)});
    palResizer.addEventListener('keydown',e=>{
      const vert=isVert(),dec=vert?e.key==='ArrowUp':e.key==='ArrowLeft',inc=vert?e.key==='ArrowDown':e.key==='ArrowRight';
      if(!dec&&!inc&&e.key!=='Home'&&e.key!=='End')return;
      e.preventDefault();
      if(e.key==='Home'){commitSplit(vert?22:24);return}
      if(e.key==='End'){commitSplit(vert?76:72);return}
      commitSplit((vert?palSplitY:palSplitX)+(inc?5:-5));
    });
  }
  inp.addEventListener('input',()=>{clearTimeout(PAL.timer);PAL.timer=setTimeout(()=>{PAL.timer=0;runSearch()},90)});
  inp.addEventListener('keydown',e=>{
    if(e.key==='Tab'){
      const o=scopeOpts().map(([v])=>v);
      if(o.length>1){
        e.preventDefault();
        if(PAL.drillCid){setScope('all');return}
        const i=o.indexOf(PAL.scope);
        setScope(o[(i+(e.shiftKey?o.length-1:1))%o.length]);
        return;
      }
    }
    if(e.key==='ArrowDown'){e.preventDefault();PAL.sel=Math.min(Math.max(0,PAL.results.length-1),PAL.sel+1);markSel()}
    else if(e.key==='ArrowUp'){e.preventDefault();PAL.sel=Math.max(0,PAL.sel-1);markSel()}
    else if(e.key==='ArrowRight'&&PAL.scope==='all'&&inp.selectionStart===inp.value.length&&inp.selectionEnd===inp.value.length){
      const cur=PAL.results[PAL.sel];
      if(cur&&(cur.k==='conv'||cur.k==='ct')&&cur.cid){e.preventDefault();drillIntoConv(cur.cid);return}
    }
    else if((e.key==='ArrowLeft'||e.key==='Backspace')&&PAL.drillCid&&!inp.value){
      e.preventDefault();undrillConv();return;
    }
    else if(e.key==='Enter'){e.preventDefault();const keep=e.metaKey||e.ctrlKey;
      // results for what's typed may still be on their way (debounce, index loading, a redraw): wait for them
      (async()=>{if(PAL.timer||PAL.q!==inp.value.trim()){clearTimeout(PAL.timer);PAL.timer=0;await runSearch()}else await PAL.running;
        openResult(PAL.results[PAL.sel],keep);if(keep)inp.focus()})()}
    else if(e.key==='Escape'){
      e.preventDefault();e.stopPropagation();
      if(PAL.scopeOpen){closeScopeMenu();inp.focus();return}
      closePalette();
    }
  });
  const scopeBtn=$('#palScopeBtn'),scopeX=$('#palScopeX'),scopeMenu=$('#palScope');
  if(scopeBtn){
    scopeBtn.addEventListener('mousedown',e=>e.preventDefault());
    scopeBtn.addEventListener('click',e=>{e.stopPropagation();if(PAL.scopeOpen)closeScopeMenu();else openScopeMenu()});
  }
  if(scopeX){
    scopeX.addEventListener('mousedown',e=>e.preventDefault());
    scopeX.addEventListener('click',e=>{e.stopPropagation();undrillConv()});
  }
  if(scopeMenu){
    scopeMenu.addEventListener('mousedown',e=>e.preventDefault());   // keep the caret in the box
    scopeMenu.addEventListener('click',e=>{const b=e.target.closest('[data-pscope]');if(b)setScope(b.dataset.pscope)});
  }
  $('#palFiltSeg')?.addEventListener('mousedown',e=>e.preventDefault());
  $('#palFiltSeg')?.addEventListener('click',e=>{const b=e.target.closest('[data-pfilt]');if(b)setFilter(b.dataset.pfilt)});
  $('#palRes').addEventListener('mousemove',e=>{const r=e.target.closest('.pr');if(r&&+r.dataset.i!==PAL.sel){PAL.sel=+r.dataset.i;markSel()}});
  $('#palRes').addEventListener('click',e=>{
    const dr=e.target.closest('[data-pal-drill]');
    if(dr){e.stopPropagation();drillIntoConv(dr.dataset.palDrill);return}
    const r=e.target.closest('.pr');
    if(r){const keep=e.metaKey||e.ctrlKey;openResult(PAL.results[+r.dataset.i],keep);if(keep)inp.focus()}
  });
  $('#palPrev')?.addEventListener('click',e=>{
    const op=e.target.closest('[data-palp-open]');
    if(op){openResult(PAL.results[PAL.sel],e.metaKey||e.ctrlKey);return}
    const dr=e.target.closest('[data-palp-drill]');
    if(dr){drillIntoConv(dr.dataset.palpDrill);return}
    const br=e.target.closest('[data-palp-branch]');
    if(br){const [cid,tid,mid='']=br.dataset.palpBranch.split('|');openResult({k:'branch',cid,tid,mid},e.metaKey||e.ctrlKey);return}
    const doc=e.target.closest('[data-palp-doc]');
    if(doc){const [cid,pg='0']=doc.dataset.palpDoc.split('|');openResult({k:'branch',cid,tid:'doc',page:Number(pg)||0},e.metaKey||e.ctrlKey);return}
    const wk=e.target.closest('[data-palp-wiki]');
    if(wk){const [cid,slug='']=wk.dataset.palpWiki.split('|');openResult({k:'branch',cid,tid:'wiki',wikiSlug:slug},e.metaKey||e.ctrlKey);return}
    const mk=e.target.closest('[data-palp-mark]');
    if(mk){
      const cur=PAL.results[PAL.sel],m=PAL.prevMarks[Number(mk.dataset.palpMark)];
      if(cur&&m)openResult({k:'mark',cid:cur.cid,mark:m},e.metaKey||e.ctrlKey);
      return;
    }
    const rv=e.target.closest('[data-palp-reveal-card]');
    if(rv){
      const cur=PAL.results[PAL.sel],box=rv.closest('[data-palp-card-back]');
      if(cur&&cur.card&&box)box.innerHTML=`<div class="brp-msg assistant"><p>${esc(mathPlain(plain(cur.card.back||'')))}</p></div>`;
    }
  });
  $('#pal').addEventListener('mousedown',e=>{
    if(PAL.scopeOpen&&!e.target.closest('#palScopeWrap')&&!e.target.closest('#palScope'))closeScopeMenu();
    if(e.target.id==='pal')closePalette();
  });
  document.addEventListener('keydown',e=>{
    if(e.key!=='Escape'||e.defaultPrevented||!$('#pal')?.classList.contains('show'))return;
    e.preventDefault();e.stopPropagation();
    if(PAL.scopeOpen){closeScopeMenu();inp.focus();return}
    closePalette();
  });
  addEventListener('resize',()=>{if($('#pal')?.classList.contains('show')){closeScopeMenu();syncPalPrevLayout()}});
  const sb=$('#sboxIn');
  sb.addEventListener('focus',()=>{const v=sb.value;sb.value='';sb.blur();openPalette(v)});
  // ⌘B / Ctrl+B: show or hide the sidebar (as in VS Code), from anywhere, even while typing
  document.addEventListener('keydown',e=>{if((e.metaKey||e.ctrlKey)&&!e.shiftKey&&!e.altKey&&e.key==='.'){e.preventDefault();setZen(!app.zen)}},true);
  document.addEventListener('keydown',e=>{if((e.metaKey||e.ctrlKey)&&!e.shiftKey&&!e.altKey&&e.key.toLowerCase()==='b'){e.preventDefault();$('#tSide').click()}});
  document.addEventListener('keydown',e=>{if((e.metaKey||e.ctrlKey)&&!e.shiftKey&&!e.altKey&&e.key.toLowerCase()==='k'){e.preventDefault();if($('#pal').classList.contains('show'))closePalette();else openPalette('')}},true);
  document.addEventListener('keydown',e=>{if((e.metaKey||e.ctrlKey)&&!e.shiftKey&&!e.altKey&&e.key.toLowerCase()==='u'){e.preventDefault();if($('#limitsModal').classList.contains('show'))app.closeLimits();else app.openLimits()}},true);
  // ⌘' / Ctrl+': the canvas, or back to the panes (Columns or Rows, whichever you had); with Shift: Columns ⇄ Rows.
  // e.code, so it's the same key with or without Shift on any layout. Works while typing, like the others.
  document.addEventListener('keydown',e=>{if(!state.conv||!(e.metaKey||e.ctrlKey)||e.altKey||(e.code!=='Quote'&&e.key!=="'"))return;e.preventDefault();
    if(e.shiftKey)setView(state.conv.ui.layout==='rows'?'cols':'rows');else setView(state.conv.ui.view==='canvas'?state.conv.ui.layout:'canvas')},true);
  // ⌘\ / Ctrl+\: collapse the current pane to a strip, or expand it (on the canvas: shrink or expand the selected
  // card); with Shift: close it. With Alt in panes: toggle Collapse others.
  document.addEventListener('keydown',e=>{if(!state.conv||!(e.metaKey||e.ctrlKey)||(e.code!=='Backslash'&&e.key!=='\\'))return;
    if(e.altKey&&(e.shiftKey||e.getModifierState('AltGraph')||state.conv.ui.view==='canvas'||state.conv.ui.open.length<2))return;
    e.preventDefault();
    if(state.conv.ui.view==='canvas'){const sel=cvState().sel,b=!e.shiftKey&&sel&&$(`#cv .cnode[data-ctid="${sel}"] [data-cact=exp]`);if(b)b.click();return}
    const tid=curPane();if(!tid)return;
    if(e.altKey)app.toggleFocus(tid);else if(e.shiftKey)keyClose(tid);else{toggleCollapse(tid);markCur()}},true);
  // Alt+← / Alt+→: Back / Forward in navigation history (yields to text fields and overlays).
  document.addEventListener('keydown',e=>{
    if(!e.altKey||e.metaKey||e.ctrlKey||e.shiftKey)return;
    if(e.key!=='ArrowLeft'&&e.key!=='ArrowRight')return;
    const t=e.target;
    if(t&&t.closest&&t.closest('input,textarea,select,[contenteditable="true"]'))return;
    if(document.querySelector('.pal.show,.modal.show,#activity.show,#cardsModal.show,#libraryModal.show'))return;
    if(e.key==='ArrowLeft'&&BACK.length){e.preventDefault();goBack()}
    else if(e.key==='ArrowRight'&&FWD.length){e.preventDefault();goForward()}
  },true);
  const mac=/Mac|iPhone|iPad/.test(navigator.platform||navigator.userAgent);
  document.querySelectorAll('.kmod').forEach(k=>k.textContent=mac?'⌘':'Ctrl+');
  document.querySelectorAll('.kshift').forEach(k=>k.textContent=mac?'⇧':'Shift+');
  document.querySelectorAll('.kalt').forEach(k=>k.textContent=mac?'⌥':'Alt+');
})();


  return {
    IDX, idxTouch, idxWrite, idxDelete, openPalette, closePalette, STOP, clearHit,
    BACK, FWD, markBack, renderBack, goBack, goForward, clearNavHistory,
    recordVisit, getConvVisits, jumpToVisit, touchConvVisit, getConvVisitTs, getAllConvVisits,
    searchFolder, searchSources, searchAllForRefs, getIndexedDocPages, openFolderHit,
  };
}
