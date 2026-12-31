// Search & navigation: per-conversation index, Cmd+K palette, Describe-it-instead, hit landing, and Back stack.
import { esc, trunc, plain, indexEntries, idxPages, sigOf, linedText } from './text.js';
import { KIND, reEsc, WB, qWords, foldTerm, foldKeep, MS_OPTIONS, searchMini, matchCards, cardMatchesFront } from './searchrank.js';
import { state, app, io, settings, saveSettings, paneEls, $, ic, qid, T, color, ancestors, hiddenNow } from './state.js';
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
const PAL={results:[],sel:0,timer:0,q:'',scope:'all',stid:null};
/* Where a search looks: everywhere, this conversation, or one thread (the pane you were last in, or the one
   whose magnifier opened it; 'doc' = the document). Tab moves between them. */
const scopeTid=()=>{const ok=t=>t&&state.conv&&(t==='doc'?!!state.conv.doc:!!T(t));const lp=app.CANVAS_MOD.lastPane;return lp&&state.conv&&lp.cid===state.conv.id&&ok(lp.tid)?lp.tid:'main'};
function threadName(tid){return tid==='doc'?'The document':tid==='main'?'Main thread':'Thread “'+trunc(T(tid).title,32)+'”'}
const hasCards=()=>!!(app.CARDS&&[...app.CARDS.values()].some(c=>!app.cardHeld(c)));
function scopeOpts(){
  const opts=state.conv?[['all','Everywhere'],['conv','This conversation'],['thread',threadName(PAL.stid)]]:hasCards()?[['all','Everywhere']]:[];
  if(hasCards())opts.push(['cards','Cards']);
  return opts;
}
function renderScope(){
  const box=$('#palScope'),opts=scopeOpts();
  if(!opts.length){box.innerHTML='';PAL.scope='all';$('#palIn').placeholder='Search conversations, highlights, takeaways, documents…';return}
  if(!opts.some(([v])=>v===PAL.scope))PAL.scope='all';
  box.innerHTML=opts.map(([v])=>`<button type="button" data-pscope="${v}" class="${PAL.scope===v?'on':''}"></button>`).join('');
  const tips={all:'Search every conversation',conv:'Search only this conversation',thread:'Search only this thread',cards:'Search your flashcards'};
  [...box.children].forEach((b,i)=>{b.textContent=opts[i][1];b.title=tips[opts[i][0]]||''});
  $('#palIn').placeholder=PAL.scope==='cards'?'Search flashcards (front, back, quote, conversation)…':PAL.scope==='thread'?(PAL.stid==='doc'?'Search the document…':'Search this thread…'):PAL.scope==='conv'?'Search this conversation…':'Search conversations, highlights, takeaways, documents…';
}
function setScope(v){PAL.scope=v;renderScope();runSearch();$('#palIn').focus()}
function openPalette(initial,scope,tid){
  hidePop();hideTip();PAL.marked=false;
  PAL.stid=tid||scopeTid();PAL.scope=(scope==='cards'||(state.conv&&scope))?scope:'all';renderScope();
  const p=$('#pal');p.classList.add('show');const inp=$('#palIn');inp.value=initial||'';inp.focus();inp.setSelectionRange(inp.value.length,inp.value.length);
  $('#palFoot').textContent='';
  runSearch();
  (async()=>{
    if(io.index&&io.index.search){
      if(state.conv)await idxWrite(state.conv,state.docState&&state.docState.key===state.conv.id&&state.docState.loaded?state.docState.pages:null);
      if($('#pal').classList.contains('show'))runSearch();
      return;
    }
    const wasLoaded=IDX.loaded;
    await idxLoadAll();if(!wasLoaded)IDX.dirty=true;
    await idxBackfill((i,n)=>{$('#palFoot').textContent=`Indexing older conversations: ${i} of ${n}…`});
    $('#palFoot').textContent='';if($('#pal').classList.contains('show'))runSearch();
  })();
}
function closePalette(){$('#pal').classList.remove('show')}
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
  if(io.index&&io.index.search){
    try{
      return await io.index.search(q,{scope:PAL.scope,cid:state.conv?state.conv.id:'',tid:PAL.stid||''});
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
function runSearch(){AIQ.seq++;PAL.ai=null;PAL.running=searchNow();return PAL.running}
function scopeFilter(res){if(PAL.scope==='all'||!state.conv)return res;const id=state.conv.id,st=PAL.stid;return res.filter(r=>r.cid===id&&(PAL.scope==='conv'||(st==='doc'?r.k==='d':r.k!=='d'&&r.tid===st)))}
const resultKey=r=>r.cid+'|'+(r.mid||'')+'|'+r.k+'|'+(r.k==='d'?r.p:r.k==='bt'||r.k==='h'?r.tid:'');
async function searchCardsNow(q,box){
  await app.loadCards();
  if(q!==PAL.q||PAL.scope!=='cards')return;
  const all=[...app.CARDS.values()].filter(c=>!app.cardHeld(c));
  const list=q?matchCards(all,q):all.sort((a,b)=>((a.status==='suspended')-(b.status==='suspended'))||((a.due||0)-(b.due||0))||((b.created||0)-(a.created||0)));
  PAL.results=[];PAL.sel=0;box.replaceChildren();
  if(!list.length){box.innerHTML=q?`<div class="pempty">No flashcards match “${esc(q)}”.</div>`:'<div class="pempty">No flashcards yet.</div>';return}
  const g=document.createElement('div');g.className='pgrp';
  g.textContent=q?`Flashcards (${list.length})`:`Flashcards (${list.length})`;
  box.appendChild(g);
  const terms=q?qWords(q).filter(w=>!STOP.has(w)):[];
  const effTerms=terms.length?terms:(q?[foldTerm(q)]:[]);
  for(const card of list.slice(0,30)){
    const i=PAL.results.length,r={k:'card',card,q};
    PAL.results.push(r);
    box.appendChild(cardResultRow(card,i,effTerms,q));
  }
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
async function searchNow(){
  const q=$('#palIn').value.trim();PAL.q=q;const box=$('#palRes');
  if(PAL.scope==='cards'){await searchCardsNow(q,box);return}
  if(!q&&PAL.scope!=='all'){PAL.results=[];box.innerHTML=`<div class="pempty">Type to search ${PAL.scope==='thread'?(PAL.stid==='doc'?'the document':'this thread'):'this conversation'}.</div>`;return}
  if(!q){
    const items=[...state.convList.map(c=>state.conv&&c.id===state.conv.id?metaOf(state.conv):c)];if(state.conv&&!items.find(c=>c.id===state.conv.id))items.unshift(metaOf(state.conv));
    const act=items.filter(c=>!c.archived&&!c.trashed);const list=[...act.filter(c=>c.pinned),...act.filter(c=>!c.pinned).sort((a,b)=>(b.updated||0)-(a.updated||0))].slice(0,8);
    PAL.results=list.map(c=>({cid:c.id,k:'ct',tid:'main',x:c.title||'New conversation',jump:true,pinned:c.pinned}));PAL.sel=0;
    box.innerHTML=list.length?'<div class="pgrp">Pinned and recent</div>':'<div class="pempty">No conversations yet.</div>';
    PAL.results.forEach((r,i)=>box.appendChild(resultRow(r,i,[])));markSel();return;
  }
  let res;try{res=await queryIndex(q)}catch(e){box.innerHTML='<div class="pempty">Search couldn\'t load. Check your connection and try again.</div>';return}
  if(q!==PAL.q)return;
  res=scopeFilter(res);
  {const gone=new Set(state.convList.filter(c=>c.trashed).map(c=>c.id));if(state.conv&&state.conv.trashed)gone.add(state.conv.id);if(gone.size)res=res.filter(r=>!gone.has(r.cid))}   // not what's in the trash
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
  d.innerHTML=`<span class="pk">${r.jump?'Open':label+(r.k==='d'&&r.p?' p. '+r.p:'')}</span><div class="pm">${where?`<div class="pt"></div>`:''}<div class="ps">${r.jump?esc(r.x):snippet(r.x||'',terms,r.q||PAL.q)}</div></div>`;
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
function markSel(){document.querySelectorAll('#palRes .pr').forEach(el=>el.classList.toggle('sel',+el.dataset.i===PAL.sel));const s=document.querySelector('#palRes .pr.sel');s&&s.scrollIntoView({block:'nearest'})}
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
  if(!keep)closePalette();
  if(!PAL.marked){PAL.marked=true;markBack()}   // one Back per search, however many results it opens
  if(!state.conv||state.conv.id!==r.cid)await openConv(r.cid);
  if(!state.conv||state.conv.id!==r.cid)return;
  const terms=hitTerms(r);
  if(r.k==='d'){recordVisit({tid:'doc',page:r.p||1,sub:`p. ${r.p||1}`});await goToPage(r.p||1);setTimeout(()=>{const el=paneEls.get('doc');if(!el)return;
    const root=el.querySelector(`.dpage[data-page="${r.p||1}"]`)||el.querySelector('.pb');showHit(root,el.querySelector('.pb'),terms,1,null,r.x)},450);return}
  if(r.k==='ct'||r.jump){recordVisit({tid:state.conv.doc?'doc':'main'});if(state.conv.ui.view==='canvas')focusCard(state.conv.doc?'doc':'main');else revealPane('main');return}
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
  inp.addEventListener('input',()=>{clearTimeout(PAL.timer);PAL.timer=setTimeout(()=>{PAL.timer=0;runSearch()},90)});
  inp.addEventListener('keydown',e=>{
    if(e.key==='Tab'){const o=scopeOpts().map(([v])=>v);if(o.length>1){e.preventDefault();const i=o.indexOf(PAL.scope);setScope(o[(i+(e.shiftKey?o.length-1:1))%o.length]);return}}
    if(e.key==='ArrowDown'){e.preventDefault();PAL.sel=Math.min(PAL.results.length-1,PAL.sel+1);markSel()}
    else if(e.key==='ArrowUp'){e.preventDefault();PAL.sel=Math.max(0,PAL.sel-1);markSel()}
    else if(e.key==='Enter'){e.preventDefault();const keep=e.metaKey||e.ctrlKey;
      // results for what's typed may still be on their way (debounce, index loading, a redraw): wait for them
      (async()=>{if(PAL.timer||PAL.q!==inp.value.trim()){clearTimeout(PAL.timer);PAL.timer=0;await runSearch()}else await PAL.running;
        openResult(PAL.results[PAL.sel],keep);if(keep)inp.focus()})()}
    else if(e.key==='Escape'){e.preventDefault();e.stopPropagation();closePalette()}
  });
  $('#palScope').addEventListener('mousedown',e=>e.preventDefault());   // keep the caret in the box
  $('#palScope').addEventListener('click',e=>{const b=e.target.closest('[data-pscope]');if(b)setScope(b.dataset.pscope)});
  $('#palRes').addEventListener('mousemove',e=>{const r=e.target.closest('.pr');if(r&&+r.dataset.i!==PAL.sel){PAL.sel=+r.dataset.i;markSel()}});
  $('#palRes').addEventListener('click',e=>{const r=e.target.closest('.pr');if(r){const keep=e.metaKey||e.ctrlKey;openResult(PAL.results[+r.dataset.i],keep);if(keep)inp.focus()}});
  $('#pal').addEventListener('mousedown',e=>{if(e.target.id==='pal')closePalette()});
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
    recordVisit, getConvVisits, jumpToVisit,
    searchFolder, searchSources, searchAllForRefs, getIndexedDocPages, openFolderHit,
  };
}
