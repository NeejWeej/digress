// Sidebar: conversation list, folders, tree map, branch list popover, pins, archive, and trash.
import { esc, trunc, mathPlain, plain, convPreviewStats, clipBodyText, extractConvLinks, extractConvMarks, extractConvPins, extractMarkdownSection, listMessageDiagrams } from './text.js';
import { isDocBranch, isWikiBranch, isClipBranch } from './context.js';
import {
  state, app, io, compareMarkdownPlace, CUSTOM, defaultSys, paneEls, streaming, unread,
  PALETTE, $, ic, qid, T, color, ancestors, hiddenNow, isCollapsed, newConv, readDocMarks,
} from './state.js';
import { invalidate, onRedraw } from './redraw.js';
import { collectThreadMarks, countThreadMarks, countConvMarks, toggleMark, jumpToMark } from './sections.js';
import { imageURL } from './media.js';

export function createSidebar() {
  // the parts of the page this module draws, for invalidate('…') from the others (web/js/redraw.js)
  onRedraw('map', renderMap);
  onRedraw('conv-list', renderConvList);
  onRedraw('title', renderTitle);
  const altKind = (...a) => app.altKind(...a);
  const askConfirm = (...a) => app.askConfirm(...a);
  const cardsChoice = (...a) => app.cardsChoice(...a);
  const convHasMultiModels = (...a) => app.convHasMultiModels(...a);
  const convInfo = (...a) => app.convInfo(...a);
  const deleteConv = (...a) => app.deleteConv(...a);
  const descendants = (...a) => app.descendants(...a);
  const docBranches = (...a) => app.docBranches(...a);
  const docPagesLabel = (...a) => app.docPagesLabel(...a);
  const flushNow = (...a) => app.flushNow(...a);
  const focusCard = (...a) => app.focusCard(...a);
  const inInbox = (...a) => app.inInbox(...a);
  const isDocMainAlt = (...a) => app.isDocMainAlt(...a);
  const kidsOf = (...a) => app.kidsOf(...a);
  const leaveOk = (...a) => app.leaveOk(...a);
  const markBack = (...a) => app.markBack(...a);
  const openConv = (...a) => app.openConv(...a);
  const openThread = (...a) => app.openThread(...a);
  const renderBack = (...a) => app.renderBack(...a);
  const renderPane = (...a) => app.renderPane(...a);
  const revealPane = (...a) => app.revealPane(...a);
  const save = (...a) => app.save(...a);
  const savePrompts = (...a) => app.savePrompts(...a);
  const setConv = (...a) => app.setConv(...a);
  const setConvSystem = (...a) => app.setConvSystem(...a);
  const setStatus = (...a) => app.setStatus(...a);
  const statusDot = (...a) => app.statusDot(...a);
  const stopReply = (...a) => app.stopReply(...a);
  const syncCardsUI = (...a) => app.syncCardsUI(...a);
  const tabName = (...a) => app.tabName(...a);
  const threadModel = (...a) => app.threadModel(...a);
  const toast = (...a) => app.toast(...a);
  const turnNum = (...a) => app.turnNum(...a);
  const updateHeader = (...a) => app.updateHeader(...a);
  Object.defineProperty(state, 'convListLoaded', {
    get: () => convListLoaded,
    set: (v) => { convListLoaded = v; },
    enumerable: true,
    configurable: true,
  });
/* ---------- sidebar ---------- */
function renderTitle(){const el=$('#cTitle');if(document.activeElement!==el)el.textContent=state.conv.title||'New conversation';updateHeader('main');tabName()}
// the branch count in a pane's header opens a list of those branches (the sidebar's tree from that pane down)
const hasWikiPages=()=>!!(state.conv?.wiki&&Object.keys(state.conv.wiki.pages||{}).length);
function brCount(tid,nb,always){
  const l=`${nb} branch${nb===1?'':'es'}`;
  const hw=hasWikiPages(),hd=!!state.conv?.doc;
  const tip=tid==='doc'?(hw?'See the branches off the document, the main thread, and the Wiki':'See the branches off the document, and the main thread')
    :tid==='wiki'?(hd?'See the branches off the Wiki, the document, and the main thread':'See the branches off the Wiki, and the main thread')
    :tid==='main'&&(hd||hw)?`See the branches off the main thread${hd?', the document':''}${hw?', and the Wiki':''}`
    :'See the branches off this';
  return nb||always?`<button type="button" class="bcount" data-brlist="${esc(tid)}" title="${tip}">${l}</button>`:l;
}
let brPop=null;   // {tid, el, btn}
function closeBrList(){if(!brPop)return;brPop.el.remove();brPop.btn&&brPop.btn.classList.remove('on');brPop=null}
function fillBrList(){
  if(!brPop)return;const {tid,el}=brPop;
  if(!state.conv||brPop.conv!==state.conv.id||(tid!=='doc'&&tid!=='wiki'&&!T(tid))||(tid==='doc'&&!state.conv.doc)){closeBrList();return}
  const hasWiki=hasWikiPages();
  const kids=tid==='doc'?docBranches().filter(b=>!hiddenNow(b.id)):tid==='wiki'?app.wikiBranches():kidsOf(tid);
  if(!kids.length&&tid!=='doc'&&tid!=='wiki'&&!(tid==='main'&&(state.conv.doc||hasWiki))){closeBrList();return}
  const n=(tid==='doc'||tid==='wiki')?kids.reduce((n,b)=>n+1+descendants(b.id).length,0):descendants(tid).length;
  const h=document.createElement('div');h.className='brhead';h.textContent=`${n} branch${n===1?'':'es'} off ${tid==='doc'?'the document':tid==='wiki'?'the Wiki':tid==='main'?'the main thread':'“'+trunc(T(tid).title,40)+'”'}`;
  const ul=document.createElement('ul');ul.className='brtop';sortBranches(kids,tid).forEach(c=>ul.appendChild(mapNode(c.id,{lite:true})));
  // The conversation's other heads (main, document, Wiki) sit at the top of each head's branch list,
  // one tap away even when closed or scrolled offscreen. Just each head's own row, not its branches.
  const mainLi=()=>{const li=mapNode('main',{lite:true}),sub=li.querySelector(':scope>ul');if(sub)sub.remove();li.firstChild.title='Open the main thread';return li};
  const docLi=()=>{const li=document.createElement('li'),nd=document.createElement('div');
    nd.className='mnode'+(state.conv.ui.open.includes('doc')&&!isCollapsed('doc')?' open':'');nd.dataset.mapdoc='1';nd.title='Open the document';
    nd.innerHTML=`<span class="docico">${ic('doc')}</span><div class="mbody"><div class="mt"></div></div>`;nd.querySelector('.mt').textContent=state.conv.doc.name||'Document';
    li.appendChild(nd);return li};
  const wikiLi=()=>{const li=document.createElement('li'),nd=document.createElement('div');
    const np=Object.keys(state.conv.wiki.pages).length;
    nd.className='mnode'+(state.conv.ui.open.includes('wiki')&&!isCollapsed('wiki')?' open':'');nd.dataset.mapwiki='1';nd.title='Open this conversation’s living Wiki';
    nd.innerHTML=`<span class="docico" style="color:var(--accent)">${ic('wiki')}</span><div class="mbody"><div class="mt"></div></div><span class="mc">${np}p</span>`;
    nd.querySelector('.mt').textContent=(state.conv.wiki.title)||'Wiki';
    li.appendChild(nd);return li};
  const top=[];
  const heads=document.createElement('ul');heads.className='brtop brmain';
  if(tid==='doc'){heads.appendChild(mainLi());if(hasWiki)heads.appendChild(wikiLi())}
  else if(tid==='main'){if(state.conv.doc)heads.appendChild(docLi());if(hasWiki)heads.appendChild(wikiLi())}
  else if(tid==='wiki'){if(state.conv.doc)heads.appendChild(docLi());heads.appendChild(mainLi())}
  if(heads.childElementCount)top.push(heads);
  const controls=el.querySelector('.brsort');
  // The document's fixed main row and a single chain cannot be reordered.
  controls.hidden=!ul.querySelector('li + li');
  updateSortLabels(controls.firstElementChild,controls.lastElementChild);
  el.querySelector('.brrows').replaceChildren(...top,h,...(kids.length?[ul]:[]));placeBrList();invalidate('badges');
}
function placeBrList(){
  if(!brPop)return;const {el}=brPop;
  if(!brPop.btn.isConnected){   // the header was redrawn (a save, a reply): follow its new button
    const pe=paneEls.get(brPop.tid),nb=pe&&pe.querySelector(`.ph-origin [data-brlist="${CSS.escape(brPop.tid)}"]`);if(!nb){closeBrList();return}
    brPop.btn=nb;nb.classList.add('on')}
  const btn=brPop.btn;
  const r=btn.getBoundingClientRect(),w=Math.min(360,innerWidth-16);el.style.width=w+'px';
  el.style.left=Math.max(8,Math.min(r.left,innerWidth-w-8))+'px';
  const below=innerHeight-r.bottom-12,above=r.top-12,up=below<220&&above>below;
  el.style.maxHeight=Math.max(120,Math.min(innerHeight*.6,up?above:below))+'px';
  el.style.top=up?'':(r.bottom+6)+'px';el.style.bottom=up?(innerHeight-r.top+6)+'px':'';
}
function toggleBrList(tid,btn){
  const same=brPop&&brPop.tid===tid&&brPop.btn===btn;closeBrList();if(same)return;
  const el=document.createElement('div');el.className='brpop tree';el.setAttribute('role','dialog');
  el.innerHTML='<div class="brsort" role="group" aria-label="Branch order"><button type="button" class="shbtn"></button><button type="button" class="shbtn"></button></div><div class="brrows"></div>';
  const controls=el.querySelector('.brsort');
  controls.firstElementChild.onclick=toggleBranchSort;
  controls.lastElementChild.onclick=toggleBranchDir;
  document.body.appendChild(el);brPop={tid,el,btn,conv:state.conv.id};btn.classList.add('on');fillBrList();
  const cur=el.querySelector('.mnode.cur');if(cur)cur.scrollIntoView({block:'nearest'});
}
addEventListener('resize',()=>placeBrList());
document.addEventListener('scroll',e=>{if(brPop&&!brPop.el.contains(e.target))placeBrList()},true);
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&brPop){closeBrList();e.stopPropagation();e.preventDefault()}},true);
let branchSort='place',branchDir='asc';
try{const s=localStorage.getItem('digress:bsort');if(s==='place'||s==='time')branchSort=s}catch(_){}
try{const d=localStorage.getItem('digress:bdir');if(d==='asc'||d==='desc')branchDir=d}catch(_){}
function branchPlaceKey(b,parentTid){
  if(isDocBranch(b)){
    const doc=state.docState?.key===state.conv.id?state.docState:null;
    const offset=b.anchorRange?.s??Infinity;
    const page=b.anchorPage??Infinity;
    const y=b.anchorRegion?.y??doc?.pdfTextY?.get(b.id);
    const length=doc?.pages?.[page]?.length;
    return [page,y??(length?offset/length:offset),offset];
  }
  const ord=state.conv&&state.conv.order&&state.conv.order[parentTid]||[];
  const idx=b.anchorMsg==='START'?-1:ord.indexOf(b.anchorMsg);
  const s=b.anchorRange&&typeof b.anchorRange.s==='number'?b.anchorRange.s:Infinity;
  return [b.anchorMsg==='START'?-1:idx>=0?idx:Infinity,s];
}
function sortBranches(list,parentTid){
  if(!list||list.length<2)return list||[];
  const mainHead=parentTid==='doc'?list.filter(x=>x.id==='main'):[];
  const mainAlts=parentTid==='doc'?list.filter(x=>isDocMainAlt(x)).sort((a,b)=>(a.created||0)-(b.created||0)):[];
  const head=[...mainHead,...mainAlts];
  const rest=parentTid==='doc'?list.filter(x=>x.id!=='main'&&!isDocMainAlt(x)):[...list];
  const mul=branchDir==='desc'?-1:1;
  rest.sort((a,b)=>{
    if(branchSort==='place'){
      if(isDocBranch(a)&&isDocBranch(b)&&state.conv.doc?.kind!=='pdf')return compareMarkdownPlace(a,b)*mul;
      const ka=branchPlaceKey(a,parentTid),kb=branchPlaceKey(b,parentTid);
      if(ka[0]!==kb[0])return (ka[0]-kb[0])*mul;
      if(ka[1]!==kb[1])return (ka[1]-kb[1])*mul;
      if(ka[2]!==kb[2])return (ka[2]-kb[2])*mul;
    }
    const ta=a.created||0,tb=b.created||0;
    if(ta!==tb)return (ta-tb)*mul;
    return String(a.id).localeCompare(String(b.id))*mul;
  });
  return [...head,...rest];
}
function updateSortLabels(mode,direction){
  const time=branchSort==='time',forward=branchDir==='asc';
  mode.textContent=time?'By time':'By place';
  mode.title=time?'Sorted by time created. Click to sort by position in the document or thread.':'Sorted by position in the document or thread. Click to sort by time created.';
  const [first,last]=time?['Oldest first','Newest first']:['From start','From end'];
  direction.textContent=forward?'↓ '+first:'↑ '+last;
  direction.title=(forward?first:last)+'. Switch to '+(forward?last:first).toLowerCase()+'.';
}
function toggleBranchSort(){
  branchSort=branchSort==='place'?'time':'place';
  try{localStorage.setItem('digress:bsort',branchSort)}catch(_){}
  renderMap();
}
function toggleBranchDir(){
  branchDir=branchDir==='asc'?'desc':'asc';
  try{localStorage.setItem('digress:bdir',branchDir)}catch(_){}
  renderMap();
}
const openAlts=new Set();
// one row of the branch tree (and its subtree): the sidebar's, or with o.lite the header's branch list (no fold, no row buttons)
function mapNode(tid,o){
  const fold=o.fold||[],chev=o.chev||(()=>''),hiddenBadge=o.hiddenBadge||(()=>''),noActs=!!o.lite,build=id=>mapNode(id,o);
  const t=T(tid),li=document.createElement('li');
  const kind=altKind(t),isMainAlt=kind==='main-alt',isAlt=!!kind&&!isMainAlt;
  const isCur=tid!=='main'&&state.lastBranch&&state.lastBranch.cid===state.conv.id&&state.lastBranch.tid===tid;
  const n=document.createElement('div');
  n.className='mnode'+(state.conv.ui.open.includes(tid)&&!isCollapsed(tid)?' open':'')+(isCur?' cur':'')+(t.marked?' marked':'')+(t.pinned?' is-pinned':'')+(isMainAlt?' is-main-alt':'')+(isAlt?' is-alt':'');
  n.dataset.map=tid;n.style.setProperty('--c',tid==='main'||isMainAlt?'var(--faint)':color(t));
  const cnt=(state.conv.order[tid]||[]).filter(id=>state.conv.msgs[id]&&state.conv.msgs[id].role==='user').length;
  const mkCnt=countThreadMarks(tid);
  const kids=sortBranches(kidsOf(tid),tid);
  const normalKids=kids.filter(c=>!c.alt||isDocMainAlt(c));
  const altKids=kids.filter(c=>c.alt&&!isDocMainAlt(c));
  const altKey=`${state.conv.id}|${tid}`,altsOpen=altKids.length>0&&openAlts.has(altKey);
  const mod=threadModel(tid),showMod=mod&&(convHasMultiModels()||t.alt);
  const clipSub=isClipBranch(t)&&t.anchorText?clipBodyText(t.anchorText,t.title):'';
  const sub=clipSub?trunc(clipSub,96):t.anchorText?(isDocBranch(t)&&state.conv.doc.kind==='pdf'?`${docPagesLabel(t)} · `:'')+'“'+trunc(mathPlain(t.anchorText),60)+'”':'';
  const lead=tid==='main'||isMainAlt?'<span class="dot"></span>'
    :isAlt?'<span class="alt-dot"></span>'
    :statusDot(t);
  const hasMainAlts=tid==='main'&&state.conv.doc&&Object.values(state.conv.threads).some(x=>isDocMainAlt(x)&&!hiddenNow(x.id));
  const mainFirstQ=hasMainAlts&&(state.conv.order.main||[]).map(id=>state.conv.msgs[id]).find(m=>m&&m.role==='user');
  const label=tid==='main'?(mainFirstQ?trunc(mainFirstQ.content||'Main thread',46):'Main thread')
    :isMainAlt?(t.title||'Earlier main').replace(/^(Earlier main\s*·\s*|↻\s*)/i,'')
    :isAlt?(t.title||'Another version').replace(/^↻\s*/,''):t.title;
  let crumbPath='';
  if(o.showPath&&tid!=='main'){
    const ps=ancestors(tid);
    crumbPath=ps.slice(0,-1).map((id,i)=>{
      const via=ps[i+1],vt=T(via);
      return trunc(id==='main'?(isDocBranch(vt)?'Document':isWikiBranch(vt)?'Wiki':'Main'):(T(id)?.title||''),24);
    }).filter(Boolean).join(' › ');
  }
  n.innerHTML=`${chev(tid,normalKids)}${lead}<div class="mbody"><div class="mt"></div>${crumbPath?'<div class="mpath"></div>':''}${!o.compact&&(sub||showMod||altKids.length)?`<div class="ma">${sub?`<span class="mas"></span>`:''}${showMod?`<span class="mmod"></span>`:''}${altKids.length?`<button type="button" class="malt-pill${altsOpen?' open':''}" title="${altsOpen?'Hide alternate takes':'Show ' + altKids.length + ' additional take' + (altKids.length===1?'':'s') + ' inside this thread'}">${ic('swap')}<span>+${altKids.length} take${altKids.length===1?'':'s'}</span><span class="mpchev">${ic('back')}</span></button>`:''}</div>`:''}</div>${hiddenBadge(tid)}${mkCnt?`<span class="mkm" title="${mkCnt} saved mark${mkCnt===1?'':'s'} in this thread">${ic('mark')}${mkCnt}</span>`:''}<span class="mc" title="Questions asked in this thread">${cnt||''}</span>${t.pinned?`<span class="mpin" title="Pinned to sidebar">${ic('pin')}</span>`:''}${tid==='main'||noActs?'':`<span class="macts"><button class="ib mp${t.pinned?' pinned':''}" data-pinthread="${esc(tid)}" title="${t.pinned?'Unpin this branch':'Pin this branch to the top of the sidebar'}">${ic('pin')}</button><button class="ib mh" data-hideb="${esc(tid)}" title="${t.hidden?'Show this branch in the tree again':'Hide this branch (and what’s under it) from the tree and canvas; nothing is deleted'}">${ic(t.hidden?'eye':'eyeoff')}</button><button class="ib dz mx" data-delb="${esc(tid)}" title="Delete this branch and everything branched from it">${ic('trash')}</button></span>`}`;
  if(t.hidden)n.classList.add('hiddenb');
  if(o.ctx)n.classList.add('ctx');
  n.title=tid==='main'?'Show the main thread':`Open “${label}”`+(t.anchorText?`, from “${trunc(mathPlain(t.anchorText),240)}”`:'');
  n.querySelector('.mt').textContent=label;
  if(crumbPath)n.querySelector('.mpath').textContent=crumbPath;
  if(!o.compact&&sub)n.querySelector('.mas').textContent=sub;
  if(!o.compact&&showMod)n.querySelector('.mmod').textContent=mod;
  const ap=n.querySelector('.malt-pill');
  if(ap)ap.onclick=(e)=>{e.stopPropagation();if(openAlts.has(altKey))openAlts.delete(altKey);else openAlts.add(altKey);renderMap()};
  li.appendChild(n);
  if(altsOpen){li.classList.add('alts-open');const aul=document.createElement('ul');aul.className='malt-list';altKids.forEach(c=>aul.appendChild(build(c.id)));li.appendChild(aul)}
  if(normalKids.length&&!fold.includes(tid)){
    const ul=document.createElement('ul');
    normalKids.forEach(c=>ul.appendChild(build(c.id)));
    li.appendChild(ul);
  }
  return li;
}
// Shared branch tree builder for both the sidebar (#tree) and the ⌘⇧K palette (#brPalList).
function buildBranchTree(){
  const fold=state.conv.ui.tfold=(state.conv.ui.tfold||[]).filter(id=>id==='doc'?state.conv.doc:state.conv.threads[id]);
  const chev=(id,kids)=>{
    if(!kids.length)return '<span class="tchev none"></span>';
    const f=fold.includes(id),n=descendants(id).length;
    return `<button class="tchev${f?'':' open'}" data-tfold="${esc(id)}" title="${f?'Show':'Hide'} the ${n} branch${n===1?'':'es'} under this">${ic('back')}</button>`;
  };
  const hiddenBadge=(id)=>{const n=descendants(id).length;return fold.includes(id)&&n?`<span class="hid" title="${n} hidden branch${n===1?'':'es'}">+${n}</span>`:''};
  const build=tid=>mapNode(tid,{fold,chev,hiddenBadge});
  const ul=document.createElement('ul');
  if(state.conv.wiki&&Object.keys(state.conv.wiki.pages||{}).length){
    const wli=document.createElement('li'),wn=document.createElement('div');
    const np=Object.keys(state.conv.wiki.pages).length;
    wn.className='mnode'+(state.conv.ui.open.includes('wiki')&&!isCollapsed('wiki')?' open':'');wn.dataset.mapwiki='1';wn.title='Open this conversation’s living Wiki';
    wn.innerHTML=`<span class="tchev none"></span><span class="docico" style="color:var(--accent)">${ic('wiki')}</span><div class="mbody"><div class="mt"></div></div><span class="mc">${np}p</span>`;
    wn.querySelector('.mt').textContent=(state.conv.wiki.title)||'Wiki';
    wli.appendChild(wn);ul.appendChild(wli);
  }
  if(state.conv.doc){
    const li=document.createElement('li'),n=document.createElement('div');
    n.className='mnode'+(state.conv.ui.open.includes('doc')&&!isCollapsed('doc')?' open':'');n.dataset.mapdoc='1';n.title='Show the document';
    const kids=sortBranches(kidsOf('doc'),'doc');
    n.innerHTML=`${chev('doc',kids)}<span class="docico">${ic('doc')}</span><div class="mbody"><div class="mt"></div></div>${hiddenBadge('doc')}`;n.querySelector('.mt').textContent=state.conv.doc.name;
    li.appendChild(n);
    if(!fold.includes('doc')&&kids.length){
      const sub=document.createElement('ul');
      const chats=kids.filter(c=>c.id==='main'||isDocMainAlt(c)),rest=kids.filter(c=>c.id!=='main'&&!isDocMainAlt(c));
      if(chats.length>1){const cg=document.createElement('li');cg.className='mchats';const cul=document.createElement('ul');chats.forEach(c=>cul.appendChild(build(c.id)));cg.appendChild(cul);sub.appendChild(cg)}
      else chats.forEach(c=>sub.appendChild(build(c.id)));
      if(chats.length&&rest.length){const sep=document.createElement('li');sep.className='msep';sub.appendChild(sep)}
      rest.forEach(c=>sub.appendChild(build(c.id)));
      li.appendChild(sub);
    }
    ul.appendChild(li);
  }else ul.appendChild(build('main'));
  return {ul,fold};
}
function syncBranchesBtn(){
  const btn=$('#brBtn');if(!btn||!state.conv)return;
  const ts=Object.values(state.conv.threads||{});
  const nb=ts.filter(t=>t.id!=='main'&&!hiddenNow(t.id)).length;
  const mk=countConvMarks(state.conv);
  const nu=ts.filter(t=>!hiddenNow(t.id)&&unread.has(t.id)&&!streaming.has(t.id)).length;
  const cntEl=btn.querySelector('.brcnt');
  if(cntEl){cntEl.textContent=nb?String(nb):'';cntEl.hidden=!nb}
  const mkEl=btn.querySelector('.brmk');
  if(mkEl){
    if(mk.total){mkEl.innerHTML=`${ic('mark')}<span>${mk.total}</span>`;mkEl.hidden=false}
    else{mkEl.innerHTML='';mkEl.hidden=true}
  }
  btn.classList.toggle('has-mk',mk.total>0);
  btn.classList.toggle('has-unread',nu>0);
  const parts=[nb?`${nb} branch${nb===1?'':'es'}`:'Branches'];
  if(mk.total)parts.push(`${mk.total} marked`);
  if(nu)parts.push(`${nu} unread`);
  btn.title=`${parts.join(' · ')} (${app.keyLabel?app.keyLabel('Mod+Shift+K'):'⌘⇧K'})`;
}
function renderMap(){
  const tree=$('#tree');
  const {ul,fold}=buildBranchTree();
  tree.replaceChildren(ul);fillBrList();renderBranchesPop();syncBranchesBtn();invalidate('badges');
  const nh=Object.values(state.conv.threads).filter(t=>t.hidden).length;
  if(nh){const b=document.createElement('button');b.className='showhid';b.dataset.showhid='1';b.textContent=state.conv.ui.showHidden?'Hide the hidden branches again':`Show ${nh} hidden branch${nh>1?'es':''}`;tree.appendChild(b)}
  const nThreads=Object.keys(state.conv.threads).length;
  const any=fold.length>0,ta=$('#treeAll'),ts=$('#treeSort'),td=$('#treeDir'),tp=$('#treePop'),has=nThreads>1,canSort=nThreads>2;
  ts.style.display=td.style.display=canSort?'':'none';
  if(tp)tp.style.display=has?'':'none';
  updateSortLabels(ts,td);
  ta.style.visibility=has?'':'hidden';ta.textContent=any?'Expand all':'Collapse all';
  ta.title=any?'Show every branch':'Collapse every thread to its top level, so the tree is easier to scan';
}
let brPalIdx=-1;
let brPalMode='all';       // 'all' | 'timeline' | 'marked' | 'unread' | 'links' | 'widgets'
let brPalTlSub='exchanges'; // 'exchanges' | 'visited'
let brPalTlDesc=(()=>{try{return localStorage.getItem('digress:tldir')!=='asc'}catch(_){return true}})();
let brPalVisList=[];
let brPalWgList=[];
let brPalLkList=[];
let brPalBacklinks={cid:'',incoming:[],loading:false,source:'',offline:false,seq:0};
let brPalExMap=new Map();
let brPalTlGrpIds=[];
const brPalTlFold=new Set();
const brPalTreeFold=new Set();
const brPalChainExp=new Set();
let brPalEditDocMark=null;
let brPalUnreadSig='';
let inRenderBrPal=false;
function unreadBranchIds(){
  if(!state.conv)return [];
  return Object.values(state.conv.threads).filter(t=>!hiddenNow(t.id)&&unread.has(t.id)&&!streaming.has(t.id)).map(t=>t.id).sort();
}
function writingBranchIds(){
  if(!state.conv)return [];
  return Object.values(state.conv.threads).filter(t=>{
    if(hiddenNow(t.id))return false;
    const s=streaming.get(t.id);
    return !!(s&&s.conv===state.conv);
  }).map(t=>t.id).sort();
}
function tlDayKey(ts){
  if(!ts)return '';
  const d=new Date(ts);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}
function tlFmtClock(ts){
  if(!ts)return '';
  try{return new Date(ts).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})}catch(_){return ''}
}
function tlFmtDay(ts){
  if(!ts)return '';
  const d=new Date(ts),now=new Date();
  const dk=tlDayKey(ts),today=tlDayKey(now.getTime());
  if(dk===today)return 'Today';
  const y=new Date(now.getFullYear(),now.getMonth(),now.getDate()-1);
  if(dk===tlDayKey(y.getTime()))return 'Yesterday';
  try{
    return d.toLocaleDateString([],d.getFullYear()===now.getFullYear()?{month:'short',day:'numeric'}:{month:'short',day:'numeric',year:'numeric'});
  }catch(_){return ''}
}
function tlFmtGap(ms,desc){
  const mins=Math.round(ms/60000);
  const span=mins>=120?`${Math.round(mins/60)} hr`:mins>=60?'1 hr':`${mins} min`;
  return `${span} ${desc?'earlier':'later'}`;
}
function tlFmtRel(ts){
  if(!ts)return '';
  const diff=Date.now()-ts;
  if(diff<45000)return 'just now';
  if(diff<3600000)return `${Math.max(1,Math.round(diff/60000))}m ago`;
  if(diff<86400000)return `${Math.round(diff/3600000)}h ago`;
  return tlFmtDay(ts);
}
function tlFmtStamp(ts){
  if(!ts)return '';
  const day=tlFmtDay(ts),clk=tlFmtClock(ts);
  return day&&clk?`${day} · ${clk}`:(day||clk);
}
function exchangeMarkInfo(uMsg,rMsg){
  const qMarked=!!(uMsg&&uMsg.marks&&typeof uMsg.marks==='object'&&uMsg.marks.q);
  const rKeys=rMsg&&rMsg.marks&&typeof rMsg.marks==='object'?Object.keys(rMsg.marks).filter(k=>rMsg.marks[k]):[];
  const uExtra=uMsg&&uMsg.role!=='user'&&uMsg.marks&&typeof uMsg.marks==='object'?Object.keys(uMsg.marks).filter(k=>uMsg.marks[k]):[];
  const secCount=rKeys.length+uExtra.length;
  const markCount=(qMarked?1:0)+secCount;
  let markBadge='',markTitle='';
  if(qMarked&&secCount){
    markBadge=`Marked Q · ${secCount}§`;
    markTitle=`Marked question and ${secCount} marked section${secCount===1?'':'s'}`;
  }else if(qMarked){
    markBadge='Marked Q';
    markTitle='Marked question';
  }else if(secCount===1){
    markBadge='Marked §';
    markTitle='Marked section in reply';
  }else if(secCount>1){
    markBadge=`${secCount} marked §`;
    markTitle=`${secCount} marked sections in reply`;
  }
  return {qMarked,secCount,markCount,markBadge,markTitle};
}
function collectConvExchanges(conv){
  if(!conv||!conv.threads)return [];
  const out=[];
  let seq=0;
  for(const t of Object.values(conv.threads)){
    if(!t||hiddenNow(t.id))continue;
    const ord=(conv.order&&conv.order[t.id])||[];
    let firstInThread=true;
    for(let i=0;i<ord.length;i++){
      const m=conv.msgs&&conv.msgs[ord[i]];
      if(!m)continue;
      if(m.role==='user'){
        let reply=null;
        if(i+1<ord.length){
          const next=conv.msgs&&conv.msgs[ord[i+1]];
          if(next&&next.role==='assistant'){reply=next;i++}
        }
        const ts=Number(m.ts||reply?.ts||t.created||0);
        const qTxt=mathPlain(plain(m.content||'')).replace(/\s+/g,' ').trim();
        const aTxt=reply&&!reply.pending?mathPlain(plain(reply.content||'')).replace(/\s+/g,' ').trim():'';
        const mkInfo=exchangeMarkInfo(m,reply);
        out.push({
          key:`${t.id}:${m.id}`,
          tid:t.id,
          mid:m.id,
          replyMid:reply?reply.id:'',
          ts,
          seq:seq++,
          q:qTxt,
          a:aTxt,
          pending:!!(reply&&reply.pending),
          model:reply&&reply.model?reply.model:'',
          isFirst:firstInThread,
          marked:mkInfo.markCount>0,
          ...mkInfo,
          hasImgs:Array.isArray(m.images)&&m.images.length>0,
        });
        firstInThread=false;
      }else if(m.role==='assistant'||m.role==='note'){
        const ts=Number(m.ts||t.created||0);
        const aTxt=!m.pending?mathPlain(plain(m.content||'')).replace(/\s+/g,' ').trim():'';
        const mkInfo=exchangeMarkInfo(m,null);
        out.push({
          key:`${t.id}:${m.id}`,
          tid:t.id,
          mid:m.id,
          replyMid:m.role==='assistant'?m.id:'',
          ts,
          seq:seq++,
          q:m.role==='note'?'Takeaway':'',
          a:aTxt,
          pending:!!m.pending,
          model:m.model||'',
          isFirst:firstInThread,
          marked:mkInfo.markCount>0,
          ...mkInfo,
          hasImgs:false,
        });
        firstInThread=false;
      }
    }
  }
  out.sort((a,b)=>(a.ts-b.ts)||(a.seq-b.seq));
  return out;
}
function collectConvWidgets(conv){
  if(!conv||!conv.threads)return [];
  const out=[];
  let seq=0;
  for(const t of Object.values(conv.threads)){
    if(!t||hiddenNow(t.id))continue;
    const ord=(conv.order&&conv.order[t.id])||[];
    let lastQ='';
    for(const mid of ord){
      const m=conv.msgs&&conv.msgs[mid];
      if(!m||m.pending)continue;
      if(m.role==='user'){lastQ=mathPlain(plain(m.content||'')).replace(/\s+/g,' ').trim();continue}
      if(m.role!=='assistant')continue;
      const diags=listMessageDiagrams(m.content||'',{withSrc:true});
      for(const d of diags){
        if(d.kind!=='widget')continue;
        const edited=m.diagramEdits&&m.diagramEdits[d.index];
        const src=edited||d.src||'';
        const hint=d.hint||'';
        const headingMatch=/<(?:h[1-4]|title|b|strong)\b[^>]*>([^<${}]{2,64})<\/(?:h[1-4]|title|b|strong)>/i.exec(src);
        const commentMatch=/^\s*\/\/\s*([^\n]{2,64})/.exec(src);
        const rawTitle=(headingMatch&&headingMatch[1].trim())||(commentMatch&&commentMatch[1].trim())||trunc(lastQ||'',64)||`Interactive widget ${d.index}`;
        const title=trunc(rawTitle.replace(/\s+/g,' ').trim(),68);
        out.push({
          key:`${t.id}:${mid}:${d.index}`,
          tid:t.id,
          mid,
          diagIndex:d.index,
          title,
          hint,
          src,
          question:lastQ,
          branchTitle:t.id==='main'?'Main':(t.title||'Branch'),
          ts:Number(m.ts||t.created||0),
          seq:seq++,
        });
      }
    }
  }
  out.sort((a,b)=>(a.ts-b.ts)||(a.seq-b.seq));
  return out;
}
function buildConvVisitsFallback(conv){
  const list=app.getConvVisits?app.getConvVisits(conv.id):[];
  if(list.length)return list;
  // On a fresh device with no recorded focus history yet, show at most the single currently focused non-collapsed pane
  // rather than dumping every open/collapsed pane as "visited".
  const cur=app.curPane?app.curPane():null;
  if(!cur||cur==='slot'||cur==='wiki-chat'||isCollapsed(cur))return [];
  const now=Date.now();
  if(cur==='doc'&&conv.doc){
    return [{key:'doc',tid:'doc',mid:'',page:0,wikiSlug:'',kind:'doc',title:conv.doc.name||'Document',sub:'',ts:now,count:1}];
  }
  if(cur==='wiki'&&conv.wiki&&Object.keys(conv.wiki.pages||{}).length){
    const slug=conv.ui?.wikiPage||'';
    const pg=slug&&conv.wiki.pages[slug];
    return [{key:slug?`wiki:${slug}`:'wiki',tid:'wiki',mid:'',page:0,wikiSlug:slug,kind:'wiki',title:conv.wiki.title||'Wiki',sub:pg?(pg.title||slug):'',ts:now,count:1}];
  }
  if(T(cur)&&!hiddenNow(cur)){
    const t=T(cur);
    const ord=(conv.order&&conv.order[cur])||[];
    let sub='';
    for(let i=ord.length-1;i>=0;i--){const m=conv.msgs&&conv.msgs[ord[i]];if(m&&m.role==='user'&&(m.content||'').trim()){sub=trunc(mathPlain(plain(m.content)).replace(/\s+/g,' ').trim(),90);break}}
    return [{key:cur,tid:cur,mid:'',page:0,wikiSlug:'',kind:'branch',title:cur==='main'?'Main':(t.title||'Branch'),sub,ts:now,count:1}];
  }
  return [];
}
let brPalPrevPref=null;try{const v=localStorage.getItem('digress:brprev');if(v==='0'||v==='1')brPalPrevPref=v==='1'}catch(_){}
const brPalPrevEnabled=()=>brPalPrevPref===null?innerWidth>=760:brPalPrevPref;
let brPalMax=(()=>{try{return localStorage.getItem('digress:brpal-max')==='1'}catch(_){return false}})();
const clampSplit=(v,lo,hi,def)=>{if(v==null||v==='')return def;const n=Number(v);return Number.isFinite(n)?Math.max(lo,Math.min(hi,Math.round(n*10)/10)):def};
let brPalSplitX=(()=>{try{return clampSplit(localStorage.getItem('digress:brprev-split-x'),24,72,44)}catch(_){return 44}})();
let brPalSplitY=(()=>{try{return clampSplit(localStorage.getItem('digress:brprev-split-y'),22,76,46)}catch(_){return 46}})();
const prevAutoImgsOn=()=>{try{return localStorage.getItem('digress:previmgs')==='1'}catch(_){return false}};
const setPrevAutoImgs=(on)=>{try{localStorage.setItem('digress:previmgs',on?'1':'0')}catch(_){}};
let brPalPrevToken=0,brPalPrevImgTimer=0,brPalPrevWgTimer=0,brPalCurImgs=[];
function applyBrPalSplit(){
  const sp=document.querySelector('#brPal .brpal-split');
  if(!sp)return;
  sp.style.setProperty('--brp-split-x',brPalSplitX+'%');
  sp.style.setProperty('--brp-split-y',brPalSplitY+'%');
}
function syncBrPalMaxLayout(){
  const pal=$('#brPal'),btn=$('#brPalMax');
  if(!pal)return;
  pal.classList.toggle('max',!!brPalMax);
  if(btn){
    btn.innerHTML=ic(brPalMax?'unfocus':'expand');
    btn.setAttribute('aria-pressed',String(!!brPalMax));
    btn.title=brPalMax?'Restore window size':'Expand to full screen';
    btn.setAttribute('aria-label',btn.title);
  }
}
function syncBrPalPrevLayout(){
  const pal=$('#brPal'),prev=$('#brPalPrev'),tog=$('#brPalPrevTog'),res=$('#brPalResizer');
  if(!pal||!prev)return;
  const on=brPalPrevEnabled();
  pal.classList.toggle('with-prev',on);
  prev.hidden=!on;
  if(res)res.hidden=!on;
  applyBrPalSplit();
  syncBrPalMaxLayout();
  if(tog){
    tog.classList.toggle('on',on);
    tog.setAttribute('aria-pressed',String(on));
    tog.innerHTML=`${ic('eye')}<span>Preview</span>`;
  }
}
function safeLinkUrl(u){
  if(!u||typeof u!=='string')return '';
  try{const p=new URL(u);return p.protocol==='http:'||p.protocol==='https:'?p.href:''}catch(_){return ''}
}
function renderBrPalPreview(){
  const prev=$('#brPalPrev');
  if(!prev||prev.hidden||!state.conv)return;
  clearTimeout(brPalPrevImgTimer);
  clearTimeout(brPalPrevWgTimer);
  const tok=++brPalPrevToken;
  const rows=brPalRows(),row=brPalIdx>=0&&brPalIdx<rows.length?rows[brPalIdx]:null;
  if(!row){prev.innerHTML='<div class="brp-empty">Select a branch, exchange, or widget to preview it.</div>';return}
  // 0a. Collapsed Timeline branch burst header
  if(row.dataset.tlFoldGrp){
    const tid=row.dataset.tlGrpTid,t=tid&&T(tid);
    const cnt=Number(row.dataset.tlGrpCnt||0);
    const span=row.dataset.tlGrpSpan||'';
    const firstKey=row.dataset.tlFirstKey||'';
    const ex=firstKey&&brPalExMap.get(firstKey);
    if(!t){prev.innerHTML='';return}
    const pc=tid==='main'?'var(--accent)':color(t);
    prev.innerHTML=`<div class="brp-head" style="--c:${pc}"><div class="brp-ht"><div class="brp-eyebrow"><span class="brp-dot"></span><span>Collapsed burst · ${cnt} turn${cnt===1?'':'s'}${span?' · '+esc(span):''}</span></div><h3>${esc(tid==='main'?'Main thread':(t.title||'Branch'))}</h3></div><div class="brp-acts"><button type="button" class="mbtn primary brp-open" data-brp-open-sel>Expand</button></div></div><div class="brp-body">${ex&&ex.q?`<div class="brp-sec"><div class="brp-lbl">Top turn in burst</div><div class="brp-msg user"><b>You</b><p>${esc(trunc(ex.q,600))}</p></div>${ex.a?`<div class="brp-msg assistant"><b>Reply</b><p>${esc(trunc(ex.a,900))}</p></div>`:''}</div>`:'<div class="brp-note">Click or press Enter to expand this branch burst.</div>'}</div>`;
    return;
  }
  // 0b. Timeline exchange row
  if(row.dataset.tlKey){
    const ex=brPalExMap.get(row.dataset.tlKey);
    const t=ex&&T(ex.tid);
    if(!ex||!t){prev.innerHTML='';return}
    const pc=ex.tid==='main'?'var(--accent)':color(t);
    const uMsg=state.conv.msgs&&state.conv.msgs[ex.mid];
    const rMsg=ex.replyMid&&state.conv.msgs&&state.conv.msgs[ex.replyMid];
    const ps=ancestors(ex.tid).slice(0,-1).map(id=>id==='main'?'Main':trunc(T(id)?.title||'Branch',22));
    const crumb=ps.length?ps.join(' › ')+' › ':'';
    const stamp=tlFmtStamp(ex.ts);
    const imgs=[];
    if(uMsg&&Array.isArray(uMsg.images))for(const im of uMsg.images)if(im&&(im.asset||im.data))imgs.push(im);
    brPalCurImgs=imgs;
    const autoImgs=prevAutoImgsOn();
    const imgHtml=imgs.length
      ?`<div class="brp-imgs" data-brp-imgs><div class="brp-imgbar"><button type="button" class="brp-imgbtn" data-brp-loadimgs>${ic('img')}<span>Load ${imgs.length} image${imgs.length===1?'':'s'}</span></button><label class="brp-imgauto" title="Automatically load images in previews"><input type="checkbox" data-brp-autoimgs${autoImgs?' checked':''}><span>Auto</span></label></div></div>`
      :'';
    const anchorRaw=ex.isFirst&&(t.anchorText||t.regionText||'').trim();
    const anchorHtml=anchorRaw?`<div class="brp-sec"><div class="brp-lbl">Anchored to</div><div class="brp-quote">${esc(trunc(mathPlain(plain(anchorRaw)),900))}</div></div>`:'';
    const qFull=uMsg&&uMsg.role==='user'?mathPlain(plain(uMsg.content||'')):'';
    const aFull=rMsg&&!rMsg.pending?mathPlain(plain(rMsg.content||'')):(uMsg&&uMsg.role!=='user'&&!uMsg.pending?mathPlain(plain(uMsg.content||'')):'');
    const secMarks=ex.replyMid?collectThreadMarks(ex.tid,paneEls.get(ex.tid)).filter(mk=>mk.mid===ex.replyMid&&!mk.isQ):[];
    const secMarksHtml=secMarks.length
      ?`<div class="brp-sec"><div class="brp-lbl">Marked section${secMarks.length===1?'':'s'} in this reply</div><ul class="brp-list">${secMarks.slice(0,6).map(mk=>`<li><strong>${esc(mk.label)}</strong><span>Section</span></li>`).join('')}</ul></div>`
      :'';
    const qMarkPill=ex.qMarked?`<span class="brp-mkpill">${ic('mark')}<span>Marked question</span></span>`:'';
    const aMarkPill=ex.secCount?`<span class="brp-mkpill">${ic('mark')}<span>${ex.secCount===1?'Marked section':`${ex.secCount} marked sections`}</span></span>`:'';
    const actsHtml=ex.tid==='main'
      ?`<button type="button" class="mbtn primary brp-open" data-brp-open-sel>Open turn</button>`
      :`<button type="button" class="ib${t.marked?' marked':''}" data-brp-mark="${esc(ex.tid)}" title="${t.marked?'Remove branch mark':'Mark this branch'}">${ic('mark')}</button><button type="button" class="ib${t.pinned?' pinned':''}" data-brp-pin="${esc(ex.tid)}" title="${t.pinned?'Unpin branch':'Pin branch'}">${ic('pin')}</button><button type="button" class="mbtn primary brp-open" data-brp-open-sel>Open turn</button>`;
    prev.innerHTML=`<div class="brp-head" style="--c:${pc}"><div class="brp-ht"><div class="brp-eyebrow"><span class="brp-dot"></span><span>${esc(crumb)}${esc(stamp||'Exchange')}</span>${ex.model?`<span class="brp-mod">${esc(ex.model)}</span>`:''}</div><h3>${esc(ex.tid==='main'?'Main thread':(t.title||'Branch'))}</h3></div><div class="brp-acts">${actsHtml}</div></div><div class="brp-body">${anchorHtml}${secMarksHtml}<div class="brp-msgs">${qFull?`<div class="brp-msg user"><b class="brp-mb"><span>You</span>${qMarkPill}</b><p>${esc(trunc(qFull,2200))}</p>${imgHtml}</div>`:(imgHtml?`<div class="brp-msg user"><b class="brp-mb"><span>You</span>${qMarkPill}</b>${imgHtml}</div>`:'')}${rMsg&&rMsg.pending?'<div class="brp-msg assistant"><b>Reply</b><p class="brp-note">Writing reply…</p></div>':aFull?`<div class="brp-msg assistant"><b class="brp-mb"><span>${uMsg&&uMsg.role==='note'?'Takeaway':'Reply'}</span>${aMarkPill}</b><p>${esc(trunc(aFull,3200))}</p></div>`:''}</div></div>`;
    if(imgs.length&&autoImgs)brPalPrevImgTimer=setTimeout(()=>loadBrPalImages(tok,imgs),160);
    return;
  }
  // 0b. Recently visited location row
  if(row.dataset.visIdx!=null){
    const v=brPalVisList[Number(row.dataset.visIdx)];
    if(!v){prev.innerHTML='';return}
    const rel=tlFmtRel(v.ts);
    if(v.tid==='doc'){
      const doc=state.conv.doc,dms=readDocMarks(doc);
      prev.innerHTML=`<div class="brp-head" style="--c:var(--accent)"><div class="brp-ht"><div class="brp-eyebrow"><span class="brp-ico">${ic('doc')}</span><span>Visited ${esc(rel)}${v.page?` · p. ${v.page}`:''}</span></div><h3>${esc(doc?.name||v.title||'Document')}</h3></div><div class="brp-acts"><button type="button" class="mbtn primary brp-open" data-brp-open-sel>Jump</button></div></div><div class="brp-body"><div class="brp-note">${v.page?`Jump back to page ${v.page} in the document.`:'Open the document pane.'}</div>${dms.length?`<div class="brp-sec"><div class="brp-lbl">Reading marks</div><ul class="brp-list">${dms.slice(0,6).map(m=>{const d=app.docMarkDisplay?app.docMarkDisplay(m):{title:'Mark',pos:''};return `<li><strong>${esc(d.title)}</strong>${d.pos?`<span>${esc(d.pos)}</span>`:''}</li>`}).join('')}</ul></div>`:''}</div>`;
      return;
    }
    if(v.tid==='wiki'){
      const w=state.conv.wiki||{},pg=v.wikiSlug&&w.pages&&w.pages[v.wikiSlug];
      const excerpt=pg&&pg.kind!=='html'?trunc(mathPlain(plain(pg.content||'')),1600):'';
      prev.innerHTML=`<div class="brp-head" style="--c:var(--accent)"><div class="brp-ht"><div class="brp-eyebrow"><span class="brp-ico">${ic('wiki')}</span><span>Visited ${esc(rel)} · Living Wiki</span></div><h3>${esc(pg?(pg.title||v.wikiSlug):(w.title||'Wiki'))}</h3></div><div class="brp-acts"><button type="button" class="mbtn primary brp-open" data-brp-open-sel>Open</button></div></div><div class="brp-body">${excerpt?`<div class="brp-quote">${esc(excerpt)}</div>`:'<div class="brp-note">Open this Wiki page.</div>'}</div>`;
      return;
    }
    const t=T(v.tid);
    if(!t){prev.innerHTML='';return}
    const pc=v.tid==='main'?'var(--accent)':color(t);
    const ord=(state.conv.order&&state.conv.order[v.tid])||[];
    let pick=[];
    if(v.mid&&state.conv.msgs&&state.conv.msgs[v.mid]){
      const idx=ord.indexOf(v.mid);
      const m0=state.conv.msgs[v.mid];
      pick.push(m0);
      if(m0.role==='user'&&idx>=0&&idx+1<ord.length){
        const nx=state.conv.msgs[ord[idx+1]];
        if(nx&&nx.role==='assistant'&&!nx.pending)pick.push(nx);
      }else if(m0.role==='assistant'&&idx>0){
        const pv=state.conv.msgs[ord[idx-1]];
        if(pv&&pv.role==='user')pick.unshift(pv);
      }
    }else{
      const all=ord.map(id=>state.conv.msgs&&state.conv.msgs[id]).filter(m=>m&&(m.role==='user'||m.role==='assistant'||m.role==='note')&&!m.pending);
      pick=all.slice(-2);
    }
    const ps=ancestors(v.tid).slice(0,-1).map(id=>id==='main'?'Main':trunc(T(id)?.title||'Branch',22));
    const crumb=ps.length?ps.join(' › ')+' · ':'';
    const actsHtml=v.tid==='main'
      ?`<button type="button" class="mbtn primary brp-open" data-brp-open-sel>Return here</button>`
      :`<button type="button" class="ib${t.marked?' marked':''}" data-brp-mark="${esc(v.tid)}" title="${t.marked?'Remove branch mark':'Mark this branch'}">${ic('mark')}</button><button type="button" class="ib${t.pinned?' pinned':''}" data-brp-pin="${esc(v.tid)}" title="${t.pinned?'Unpin branch':'Pin branch'}">${ic('pin')}</button><button type="button" class="mbtn primary brp-open" data-brp-open-sel>Return here</button>`;
    const bodyHtml=pick.length
      ?`<div class="brp-msgs">${pick.map(m=>`<div class="brp-msg ${m.role}"><b>${m.role==='user'?'You':m.role==='note'?'Takeaway':'Reply'}</b><p>${esc(trunc(mathPlain(plain(m.content||'')),1600))}</p></div>`).join('')}</div>`
      :`<div class="brp-note">No messages in this thread yet.</div>`;
    prev.innerHTML=`<div class="brp-head" style="--c:${pc}"><div class="brp-ht"><div class="brp-eyebrow"><span class="brp-dot"></span><span>${esc(crumb)}Last focused ${esc(rel)}</span></div><h3>${esc(v.tid==='main'?'Main thread':(t.title||'Branch'))}</h3></div><div class="brp-acts">${actsHtml}</div></div><div class="brp-body">${bodyHtml}</div>`;
    return;
  }
  // 0c. Cross-link row
  if(row.dataset.lkIdx!=null){
    const lk=brPalLkList[Number(row.dataset.lkIdx)];
    if(!lk){prev.innerHTML='';return}
    const viaLbl=lk.via==='at'?'@ reference':lk.via==='wiki'?'Wiki link':lk.via==='takeaway'?'Takeaway':'Inline citation';
    const dirLbl=lk.dir==='in'?'Backlink from another chat':lk.dir==='out'?'Link to another chat':'Link within this conversation';
    const stamp=tlFmtStamp(lk.ts);
    const localMid=lk.dir==='in'?lk.toMid:lk.fromMid;
    const localTid=lk.dir==='in'?lk.toTid:lk.fromTid;
    const localMsg=localMid&&state.conv.msgs&&state.conv.msgs[localMid];
    let snapTxt='';
    if(lk.dir!=='in'&&lk.via==='at'&&localMsg&&Array.isArray(localMsg.refs)){
      const hit=localMsg.refs.find(r=>r&&(r.cid||state.conv.id)===lk.toCid&&(r.tid||'')===lk.toTid&&(r.mid||'')===lk.toMid);
      if(hit&&hit.snap)snapTxt=String(hit.snap);
    }
    const localTargetMsg=lk.dir==='local'&&lk.toMid&&state.conv.msgs&&state.conv.msgs[lk.toMid];
    const hasSrcJump=lk.dir==='in'
      ?!!(lk.toTid&&(lk.toTid==='doc'||lk.toTid==='wiki'||T(lk.toTid)))
      :!!(lk.fromTid&&(lk.fromTid==='wiki'||T(lk.fromTid)));
    const srcBtnLbl=lk.dir==='in'?'Show target here':'Show source';
    const openBtnLbl=lk.dir==='in'?'Open linking chat':lk.dir==='out'?'Open linked chat':'Open target';
    const srcBtnHtml=hasSrcJump?`<button type="button" class="mbtn brp-side" data-brp-lk-alt="${Number(row.dataset.lkIdx)}">${esc(srcBtnLbl)}</button>`:'';
    const openBtnHtml=lk.missing?'':`<button type="button" class="mbtn primary brp-open" data-brp-open-sel>${esc(openBtnLbl)}</button>`;
    const sections=[];
    if(lk.quote)sections.push(`<div class="brp-sec"><div class="brp-lbl">Cited quote</div><div class="brp-quote">“${esc(trunc(lk.quote,700))}”</div></div>`);
    if(snapTxt)sections.push(`<div class="brp-sec"><div class="brp-lbl">Saved reference snapshot</div><div class="brp-quote">${esc(trunc(mathPlain(plain(snapTxt)),1200))}</div></div>`);
    if(localMsg&&localMsg.content){
      sections.push(`<div class="brp-sec"><div class="brp-lbl">${lk.dir==='in'?'Referenced passage here':'Context where link appears'}</div><div class="brp-msg ${localMsg.role||'user'}"><b>${esc(lk.dir==='in'?(localTid==='main'?'Main':(T(localTid)?.title||'Branch')):(lk.fromLabel||'Source'))}</b><p>${esc(trunc(mathPlain(plain(localMsg.content)),1200))}</p></div></div>`);
    }
    if(localTargetMsg&&localTargetMsg.content&&localTargetMsg!==localMsg){
      sections.push(`<div class="brp-sec"><div class="brp-lbl">Target message</div><div class="brp-msg ${localTargetMsg.role||'assistant'}"><b>${esc(lk.toLabel||'Target')}</b><p>${esc(trunc(mathPlain(plain(localTargetMsg.content)),1200))}</p></div></div>`);
    }
    if(!sections.length){
      sections.push(`<div class="brp-note">${lk.missing?'The linked conversation is no longer in this library.':'Click Open to jump straight there (Back returns here).'}</div>`);
    }
    const routeLine=lk.dir==='in'
      ?`${lk.fromConvTitle}${lk.fromLabel?` · ${lk.fromLabel}`:''} → ${lk.toLabel||'This conversation'}`
      :`${lk.fromLabel||'Main'} → ${lk.toConvTitle||lk.toLabel||'Target'}${lk.toSub?` · ${lk.toSub}`:''}`;
    prev.innerHTML=`<div class="brp-head" style="--c:var(--accent)"><div class="brp-ht"><div class="brp-eyebrow"><span class="brp-ico">${ic('link')}</span><span>${esc(dirLbl)} · ${esc(viaLbl)}${stamp?' · '+esc(stamp):''}</span></div><h3>${esc(lk.primaryTitle)}</h3></div><div class="brp-acts">${srcBtnHtml}${openBtnHtml}</div></div><div class="brp-body"><div class="brp-note">${esc(routeLine)}</div>${sections.join('')}</div>`;
    return;
  }
  // 0c. Widget shelf row
  if(row.dataset.wgIdx!=null){
    const wg=brPalWgList[Number(row.dataset.wgIdx)];
    const t=wg&&T(wg.tid);
    if(!wg||!t){prev.innerHTML='';return}
    const pc=wg.tid==='main'?'var(--accent)':color(t);
    const stamp=tlFmtStamp(wg.ts);
    prev.innerHTML=`<div class="brp-head" style="--c:${pc}"><div class="brp-ht"><div class="brp-eyebrow"><span class="brp-dot"></span><span>${esc(wg.branchTitle)}${stamp?' · '+esc(stamp):''}</span></div><h3>${esc(wg.title)}</h3></div><div class="brp-acts"><button type="button" class="mbtn brp-side" data-brp-wg-beside="${Number(row.dataset.wgIdx)}" title="Open this widget beside the conversation">${ic('side')}<span>Beside</span></button><button type="button" class="mbtn primary brp-open" data-brp-open-sel>Open</button></div></div><div class="brp-body"><div class="brp-wgwrap" data-brp-wghost></div>${wg.question?`<div class="brp-sec"><div class="brp-lbl">Prompt</div><div class="brp-msg user"><p>${esc(trunc(wg.question,600))}</p></div></div>`:''}</div>`;
    if(wg.src&&app.renderRich&&app.hydrateRich){
      brPalPrevWgTimer=setTimeout(()=>{
        if(tok!==brPalPrevToken||prev.hidden)return;
        const host=prev.querySelector('[data-brp-wghost]');
        if(!host||!host.isConnected)return;
        app.renderRich(host,'```widget\n'+wg.src+'\n```',true);
        app.hydrateRich(host);
      },90);
    }
    return;
  }
  // 1. Saved message/section mark row
  if(row.dataset.brJumpTid){
    const tid=row.dataset.brJumpTid,mid=row.dataset.brJumpMid,key=row.dataset.brJumpKey;
    const t=T(tid),m=state.conv.msgs&&state.conv.msgs[mid];
    const lbl=row.querySelector('.mmark-lbl')?.textContent||'Saved mark';
    const pc=tid==='main'?'var(--accent)':color(t);
    let bodyTxt='';
    if(m){
      if(key==='q')bodyTxt=mathPlain(plain(m.content||''));
      else if(key==='reply')bodyTxt=mathPlain(plain(m.content||''));
      else if(/^\d+$/.test(key))bodyTxt=extractMarkdownSection(m.content||'',Number(key))||mathPlain(plain(m.content||''));
    }
    const kindLbl=key==='q'?'Saved question':key==='reply'?'Saved reply':'Saved section';
    prev.innerHTML=`<div class="brp-head" style="--c:${pc}"><div class="brp-ht"><div class="brp-eyebrow"><span class="brp-ico">${ic('mark')}</span><span>${esc(kindLbl)} · ${esc(tid==='main'?'Main thread':(t?.title||'Branch'))}</span></div><h3>${esc(lbl)}</h3></div><div class="brp-acts"><button type="button" class="mbtn primary brp-open" data-brp-open-sel>Open</button></div></div><div class="brp-body">${bodyTxt?`<div class="brp-quote">${esc(trunc(bodyTxt,2200))}</div>`:'<div class="brp-empty">No preview text available.</div>'}</div>`;
    return;
  }
  // 2. Document mark row
  if(row.dataset.brDocmark){
    const id=row.dataset.brDocmark;
    const dm=readDocMarks(state.conv.doc).find(x=>x.id===id);
    const d=dm&&app.docMarkDisplay?app.docMarkDisplay(dm):{title:'Document mark',pos:''};
    prev.innerHTML=`<div class="brp-head" style="--c:var(--accent)"><div class="brp-ht"><div class="brp-eyebrow"><span class="brp-ico">${ic('doc')}</span><span>Document mark${d.pos?' · '+esc(d.pos):''}</span></div><h3>${esc(d.title)}</h3></div><div class="brp-acts"><button type="button" class="mbtn primary brp-open" data-brp-open-sel>Jump</button></div></div><div class="brp-body"><div class="brp-note">Saved place in ${esc(state.conv.doc?.name||'the document')}.</div></div>`;
    return;
  }
  // 3. Collapsed intermediate chain row
  if(row.dataset.mkchain){
    const names=row.querySelector('.mchain-path')?.textContent||'';
    prev.innerHTML=`<div class="brp-head"><div class="brp-ht"><div class="brp-eyebrow">Intermediate path</div><h3>${esc(names)}</h3></div><div class="brp-acts"><button type="button" class="mbtn brp-open" data-brp-open-sel>Expand</button></div></div><div class="brp-body"><div class="brp-note">Pass-through ancestor branches collapsed to keep marked/unread items compact.</div></div>`;
    return;
  }
  // 4. Document row
  if(row.dataset.mapdoc){
    const doc=state.conv.doc;
    const nBr=docBranches().filter(b=>!hiddenNow(b.id)).length;
    const dms=readDocMarks(doc);
    prev.innerHTML=`<div class="brp-head" style="--c:var(--accent)"><div class="brp-ht"><div class="brp-eyebrow"><span class="brp-ico">${ic('doc')}</span><span>Document${doc?.kind==='pdf'?' · PDF':''}</span></div><h3>${esc(doc?.name||'Document')}</h3></div><div class="brp-acts"><button type="button" class="mbtn primary brp-open" data-brp-open-sel>Open</button></div></div><div class="brp-body"><div class="brp-stats"><span>${nBr} branch${nBr===1?'':'es'}</span>${dms.length?`<span>${dms.length} reading mark${dms.length===1?'':'s'}</span>`:''}</div>${dms.length?`<div class="brp-sec"><div class="brp-lbl">Reading marks</div><ul class="brp-list">${dms.slice(0,8).map(m=>{const d=app.docMarkDisplay?app.docMarkDisplay(m):{title:'Mark',pos:''};return `<li><strong>${esc(d.title)}</strong>${d.pos?`<span>${esc(d.pos)}</span>`:''}</li>`}).join('')}</ul></div>`:'<div class="brp-note">Click Open to focus the document pane.</div>'}</div>`;
    return;
  }
  // 5. Wiki row
  if(row.dataset.mapwiki){
    const w=state.conv.wiki||{};
    const pages=(w.order||Object.keys(w.pages||{})).map(s=>w.pages&&w.pages[s]).filter(Boolean);
    prev.innerHTML=`<div class="brp-head" style="--c:var(--accent)"><div class="brp-ht"><div class="brp-eyebrow"><span class="brp-ico">${ic('wiki')}</span><span>Living Wiki · ${pages.length} page${pages.length===1?'':'s'}</span></div><h3>${esc(w.title||'Wiki')}</h3></div><div class="brp-acts"><button type="button" class="mbtn primary brp-open" data-brp-open-sel>Open</button></div></div><div class="brp-body">${pages.length?`<div class="brp-sec"><div class="brp-lbl">Pages</div><ul class="brp-list">${pages.slice(0,12).map(p=>`<li><strong>${esc(p.title||p.slug)}</strong><span>${p.kind==='html'?'HTML':'Markdown'}</span></li>`).join('')}</ul></div>`:'<div class="brp-note">No pages yet.</div>'}</div>`;
    return;
  }
  // 6. Thread / Branch row (0 network!)
  const tid=row.dataset.map,t=tid&&T(tid);
  if(!t){prev.innerHTML='';return}
  const pc=tid==='main'?'var(--accent)':color(t);
  const isClip=isClipBranch(t),isDoc=isDocBranch(t),isWiki=isWikiBranch(t);
  const ps=ancestors(tid).slice(0,-1);
  const fromLbl=tid==='main'?'Main thread'
    :isClip?'Clipped post'
    :isDoc?(state.conv.doc?.kind==='pdf'?`From Document · ${docPagesLabel(t)}`:'From Document')
    :isWiki?`From Wiki${t.anchorWikiTitle?' · '+t.anchorWikiTitle:''}`
    :`From ${ps.length?trunc(ps[ps.length-1]==='main'?'Main':(T(ps[ps.length-1])?.title||'Branch'),36):'Main'}`;
  const mod=threadModel(tid);
  const ord=(state.conv.order&&state.conv.order[tid])||[];
  const msgs=ord.map(id=>state.conv.msgs&&state.conv.msgs[id]).filter(m=>m&&(m.role==='user'||m.role==='assistant'||m.role==='note')&&!m.pending);
  const marks=collectThreadMarks(tid,paneEls.get(tid));
  const linkUrl=safeLinkUrl(t.anchorUrl);
  const anchorRaw=isClip&&t.anchorText?String(t.anchorText).trim()
    :isWiki&&t.anchorWikiSnap?String(t.anchorWikiSnap).trim()
    :(t.anchorText||t.regionText||'').trim();
  const anchorDisplay=anchorRaw?(isClip?anchorRaw.replace(/\*\*([^*]+)\*\*/g,'$1'):mathPlain(plain(anchorRaw))):'';
  const imgs=[];
  if(Array.isArray(t.anchorImages))for(const im of t.anchorImages)if(im&&(im.asset||im.data))imgs.push(im);
  if(t.anchorShot&&(t.anchorShot.asset||t.anchorShot.data))imgs.push(t.anchorShot);
  for(const m of msgs)if(Array.isArray(m.images))for(const im of m.images)if(im&&(im.asset||im.data))imgs.push(im);
  brPalCurImgs=imgs;
  const autoImgs=prevAutoImgsOn();
  const imgControlsHtml=imgs.length
    ?`<div class="brp-imgs" data-brp-imgs><div class="brp-imgbar"><button type="button" class="brp-imgbtn" data-brp-loadimgs>${ic('img')}<span>Load ${imgs.length} image${imgs.length===1?'':'s'}</span></button><label class="brp-imgauto" title="Automatically load images in previews"><input type="checkbox" data-brp-autoimgs${autoImgs?' checked':''}><span>Auto</span></label></div></div>`
    :'';

  let bodyHtml='';
  if(anchorDisplay){
    bodyHtml+=`<div class="brp-sec"><div class="brp-lbl">${isClip?'Clipped text':isWiki?'Wiki excerpt':'Anchor passage'}</div><div class="brp-quote">${esc(trunc(anchorDisplay,2400))}</div>${linkUrl?`<a class="brp-url" href="${esc(linkUrl)}" target="_blank" rel="noopener noreferrer">${esc(linkUrl)}</a>`:''}${imgControlsHtml}</div>`;
  }else if(imgs.length){
    bodyHtml+=`<div class="brp-sec"><div class="brp-lbl">Images (${imgs.length})</div>${imgControlsHtml}</div>`;
  }
  if(marks.length){
    bodyHtml+=`<div class="brp-sec"><div class="brp-lbl">Saved marks (${marks.length})</div><ul class="brp-list">${marks.slice(0,6).map(mk=>`<li><strong>${esc(mk.label)}</strong><span>${mk.isQ?'Question':'Section'}</span></li>`).join('')}</ul></div>`;
  }
  if(msgs.length){
    const pick=msgs.length<=4?msgs:[msgs[0],msgs[1],{role:'gap',n:msgs.length-4},msgs[msgs.length-2],msgs[msgs.length-1]];
    bodyHtml+=`<div class="brp-sec"><div class="brp-lbl">Messages (${msgs.length})</div><div class="brp-msgs">${pick.map(m=>m.role==='gap'?`<div class="brp-gap">··· ${m.n} earlier message${m.n===1?'':'s'} ···</div>`:`<div class="brp-msg ${m.role}"><b>${m.role==='user'?'You':m.role==='note'?'Takeaway':'Reply'}</b><p>${esc(trunc(mathPlain(plain(m.content||'')),420))}</p></div>`).join('')}</div></div>`;
  }else{
    bodyHtml+=`<div class="brp-note">${isClip?'Clipped — no questions asked yet.':'No messages in this thread yet.'}</div>`;
  }
  const actsHtml=tid==='main'
    ?`<button type="button" class="mbtn primary brp-open" data-brp-open-sel>Open</button>`
    :`<button type="button" class="ib${t.marked?' marked':''}" data-brp-mark="${esc(tid)}" title="${t.marked?'Remove branch mark':'Mark this branch'}">${ic('mark')}</button><button type="button" class="ib${t.pinned?' pinned':''}" data-brp-pin="${esc(tid)}" title="${t.pinned?'Unpin branch':'Pin branch'}">${ic('pin')}</button><button type="button" class="mbtn primary brp-open" data-brp-open-sel>Open</button>`;
  prev.innerHTML=`<div class="brp-head" style="--c:${pc}"><div class="brp-ht"><div class="brp-eyebrow"><span class="brp-dot"></span><span>${esc(fromLbl)}</span>${mod?`<span class="brp-mod">${esc(mod)}</span>`:''}</div><h3>${esc(tid==='main'?'Main thread':(t.title||'Branch'))}</h3></div><div class="brp-acts">${actsHtml}</div></div><div class="brp-body">${bodyHtml}</div>`;

  // Images stay zero-network by default until user clicks "Load images" or opts into Auto.
  if(imgs.length&&autoImgs){
    brPalPrevImgTimer=setTimeout(()=>loadBrPalImages(tok,imgs),160);
  }
}
async function loadBrPalImages(tok,imgs){
  const prev=$('#brPalPrev');
  const box=prev&&prev.querySelector('[data-brp-imgs]');
  if(!box||tok!==brPalPrevToken||prev.hidden)return;
  const btn=box.querySelector('[data-brp-loadimgs]');
  if(btn){btn.disabled=true;btn.querySelector('span').textContent='Loading…'}
  const rendered=[];
  let skippedOffline=0;
  for(const rec of imgs.slice(0,6)){
    if(tok!==brPalPrevToken)return;
    if(rec.asset&&io.offline&&io.files&&io.files.isCached&&!io.files.isCached(rec.asset)){skippedOffline++;continue}
    try{
      const url=await imageURL(rec);
      if(url)rendered.push(`<button type="button" class="brp-thumbbtn" data-brp-zoom="${esc(url)}" title="Click to view full size"><img class="brp-thumb" src="${esc(url)}" alt=""></button>`);
    }catch(_){}
  }
  if(tok!==brPalPrevToken||!box.isConnected)return;
  const autoImgs=prevAutoImgsOn();
  const autoHtml=`<label class="brp-imgauto" title="Automatically load images in previews"><input type="checkbox" data-brp-autoimgs${autoImgs?' checked':''}><span>Auto</span></label>`;
  if(rendered.length){
    box.innerHTML=`<div class="brp-thumbs">${rendered.join('')}${imgs.length>6?`<span class="brp-imgnote">+${imgs.length-6} more</span>`:''}</div><div class="brp-imgbar">${skippedOffline?`<span class="brp-imgnote">${skippedOffline} not cached offline</span>`:''}${autoHtml}</div>`;
  }else{
    box.innerHTML=`<div class="brp-imgbar"><span class="brp-imgnote">${skippedOffline?'Images not cached offline.':'Could not load images.'}</span>${autoHtml}</div>`;
  }
}
function brPalRows(){return [...document.querySelectorAll('#brPalList .mnode, #brPalList .mmark-row, #brPalList .mchain, #brPalList .tl-gh.folded, #brPalList .tl-row, #brPalList .tl-vrow, #brPalList .lk-row, #brPalList .wg-srow')]}
function paintBrPalSel(scroll){
  const rows=brPalRows();
  if(!rows.length){brPalIdx=-1;renderBrPalPreview();return}
  if(brPalIdx<0||brPalIdx>=rows.length)brPalIdx=0;
  rows.forEach((r,i)=>r.classList.toggle('sel',i===brPalIdx));
  if(scroll){
    const box=$('#brPalList'),r=rows[brPalIdx];
    if(box&&r&&box.clientHeight){
      const br=box.getBoundingClientRect(),rr=r.getBoundingClientRect();
      if(rr.top<br.top)box.scrollTop-=(br.top-rr.top)+4;
      else if(rr.bottom>br.bottom)box.scrollTop+=(rr.bottom-br.bottom)+4;
    }
  }
  renderBrPalPreview();
}
function updateBrPalFoot(){
  const foot=$('#brPalFoot');if(!foot||!state.conv)return;
  const ts=Object.values(state.conv.threads);
  const total=ts.filter(t=>t.id!=='main'&&!hiddenNow(t.id)).length;
  const mk=countConvMarks(state.conv);
  const nh=ts.filter(t=>t.hidden).length;
  const unIds=unreadBranchIds(),wrIds=writingBranchIds();
  const nu=unIds.length,nw=wrIds.length,nTab=nu+nw;
  const unCnt=$('#brPalUnCnt');
  if(unCnt){unCnt.textContent=nTab?String(nTab):'';unCnt.hidden=!nTab}
  const parts=[];
  if(brPalMode==='timeline'){
    if(brPalTlSub==='visited')parts.push(`${brPalVisList.length} focused location${brPalVisList.length===1?'':'s'}`);
    else parts.push(`${brPalExMap.size} exchange${brPalExMap.size===1?'':'s'}`);
  }else if(brPalMode==='links'){
    parts.push(`${brPalLkList.length} link${brPalLkList.length===1?'':'s'}`);
  }else if(brPalMode==='widgets'){
    parts.push(`${brPalWgList.length} widget${brPalWgList.length===1?'':'s'}`);
  }else{
    parts.push(`${total} branch${total===1?'':'es'}`);
  }
  if(mk.total)parts.push(`${mk.total} marked`);
  if(nw)parts.push(`${nw} writing`);
  if(nu)parts.push(`${nu} unread`);
  if(nh&&!state.conv.ui.showHidden)parts.push(`${nh} hidden`);
  foot.textContent=parts.join(' · ');
  syncBranchesBtn();
  const sig=unIds.join(',')+'|'+wrIds.join(',');
  if(brPalMode==='unread'&&!inRenderBrPal&&sig!==brPalUnreadSig&&$('#brPal')?.classList.contains('show')){
    renderBranchesPop(false);
  }
}
function makeMarkItemsList(tid,items){
  const ul=document.createElement('ul');ul.className='mmark-list';
  for(const it of items){
    const li=document.createElement('li');li.className='mmark-li';
    const row=document.createElement('div');row.className='mmark-row'+(it.isQ?' q':'');
    row.dataset.brJumpTid=tid;row.dataset.brJumpMid=it.mid;row.dataset.brJumpKey=it.key;
    row.title=`Jump to ${it.isQ?'marked question':'marked section'}: ${it.label}`;
    row.innerHTML=`<span class="mmark-ico">${ic('mark')}</span><span class="mmark-txt"><span class="mmark-lbl"></span>${it.isQ?'<span class="mmark-kind">Question</span>':''}</span><button type="button" class="ib mmark-rm" data-br-rm-mid="${esc(it.mid)}" data-br-rm-key="${esc(it.key)}" title="Remove mark" aria-label="Remove mark">${ic('x')}</button>`;
    row.querySelector('.mmark-lbl').textContent=it.label;
    li.appendChild(row);ul.appendChild(li);
  }
  return ul;
}
function makeDocMarkList(items){
  const list=items||readDocMarks(state.conv&&state.conv.doc);
  if(!list.length)return null;
  const ul=document.createElement('ul');ul.className='mmark-list';
  for(const m of list){
    const li=document.createElement('li');li.className='mmark-li';
    const d=app.docMarkDisplay?app.docMarkDisplay(m):{title:app.markLabel?app.markLabel(m):'Document mark',pos:''};
    if(brPalEditDocMark===m.id){
      const row=document.createElement('div');row.className='mmark-row doc-mk editing';
      row.dataset.brDocmark=m.id;
      row.innerHTML=`<form class="dm-ren br-dm-ren" data-br-docform="${esc(m.id)}"><input type="text" class="dm-ren-in" value="${esc(m.label||m.auto||'')}" placeholder="Leave blank for auto" aria-label="Mark name"></form>${d.pos?'<span class="mmark-pos"></span>':''}<button type="button" class="ib mmark-rm dm-ren-ok" data-br-save-doc="${esc(m.id)}" title="Save" aria-label="Save name">${ic('check')}</button>`;
      if(d.pos)row.querySelector('.mmark-pos').textContent=d.pos;
      li.appendChild(row);ul.appendChild(li);
      continue;
    }
    const row=document.createElement('div');row.className='mmark-row doc-mk';
    row.dataset.brDocmark=m.id;
    row.title=`Jump to document mark: ${d.title}${d.pos?` (${d.pos})`:''}`;
    row.innerHTML=`<span class="mmark-ico">${ic('mark')}</span><span class="mmark-txt"><span class="mmark-lbl"></span>${d.pos?'<span class="mmark-pos"></span>':''}</span><button type="button" class="ib mmark-edit" data-br-edit-doc="${esc(m.id)}" title="Rename mark" aria-label="Rename mark">${ic('edit')}</button><button type="button" class="ib mmark-rm" data-br-rm-doc="${esc(m.id)}" title="Remove mark" aria-label="Remove mark">${ic('x')}</button>`;
    row.querySelector('.mmark-lbl').textContent=d.title;
    if(d.pos)row.querySelector('.mmark-pos').textContent=d.pos;
    li.appendChild(row);ul.appendChild(li);
  }
  return ul;
}
function syncBrPalFilt(mk,nu,nWg,nLk){
  const filt=$('#brPalFilt');if(!filt)return;
  filt.querySelectorAll('[data-brf]').forEach(b=>{
    const on=b.dataset.brf===brPalMode;
    b.classList.toggle('on',on);b.setAttribute('aria-pressed',String(on));
  });
  const cnt=$('#brPalMkCnt');
  if(cnt){
    cnt.textContent=mk.total?String(mk.total):'';cnt.hidden=!mk.total;
  }
  const unCnt=$('#brPalUnCnt');
  if(unCnt){
    unCnt.textContent=nu?String(nu):'';unCnt.hidden=!nu;
  }
  const lkCnt=$('#brPalLkCnt');
  if(lkCnt){
    lkCnt.textContent=nLk?String(nLk):'';lkCnt.hidden=!nLk;
  }
  const wgBtn=$('#brPalWgBtn'),wgCnt=$('#brPalWgCnt');
  if(wgBtn)wgBtn.hidden=!nWg&&brPalMode!=='widgets';
  if(wgCnt){wgCnt.textContent=nWg?String(nWg):'';wgCnt.hidden=!nWg}
  const tlSub=$('#brPalTlSub');
  if(tlSub){
    tlSub.hidden=brPalMode!=='timeline';
    tlSub.querySelectorAll('[data-tlsub]').forEach(b=>{
      const on=b.dataset.tlsub===brPalTlSub;
      b.classList.toggle('on',on);b.setAttribute('aria-pressed',String(on));
    });
  }
  const inp=$('#brPalIn');
  if(inp){
    inp.placeholder=brPalMode==='timeline'
      ?(brPalTlSub==='visited'?'Filter focused places…':'Filter exchanges or branches…')
      :brPalMode==='links'?'Filter linked chats or branches…'
      :brPalMode==='widgets'?'Filter widgets or branches…'
      :'Filter branches…';
  }
}
function renderTimelineExchanges(q){
  const wrap=document.createElement('div');wrap.className='tl-wrap';
  brPalExMap.clear();
  brPalTlGrpIds=[];
  let items=collectConvExchanges(state.conv);
  if(q){
    items=items.filter(ex=>{
      const t=T(ex.tid),bt=ex.tid==='main'?'main thread':(t?.title||'');
      return `${bt} ${ex.q} ${ex.a} ${ex.model}`.toLowerCase().includes(q);
    });
  }
  if(brPalTlDesc)items=items.slice().reverse();
  for(const ex of items)brPalExMap.set(ex.key,ex);
  if(!items.length)return wrap;
  const openSet=new Set((state.conv.ui.open||[]).filter(id=>!isCollapsed(id)));
  const unSet=new Set(unreadBranchIds()),wrSet=new Set(writingBranchIds());
  let prevDay='',prevTs=0,curTid=null,curGrp=null,curRail=null,curCnt=0,curMarks=0,curGrpId='',curFirstEx=null,curLastEx=null;
  const finishGrp=()=>{
    if(curGrp&&curCnt>1){
      brPalTlGrpIds.push(curGrpId);
      const folded=brPalTlFold.has(curGrpId);
      const gh=curGrp.querySelector('.tl-gh');
      const cEl=curGrp.querySelector('.tl-gcnt');
      const chevEl=curGrp.querySelector('.tl-chev');
      const spanEl=curGrp.querySelector('.tl-gspan');
      const gmkEl=curGrp.querySelector('.tl-gmk');
      const tA=curFirstEx&&curFirstEx.ts?tlFmtClock(curFirstEx.ts):'';
      const tB=curLastEx&&curLastEx.ts?tlFmtClock(curLastEx.ts):'';
      const spanTxt=tA&&tB&&tA!==tB?(brPalTlDesc?`${tB} – ${tA}`:`${tA} – ${tB}`):(tA||tB);
      if(cEl){cEl.textContent=`${curCnt} turns`;cEl.hidden=false}
      if(chevEl)chevEl.hidden=false;
      if(gh){
        gh.classList.add('can-fold');
        gh.dataset.tlFoldToggle=curGrpId;
        gh.title=folded?`Expand ${curCnt} turns in this branch`:`Collapse ${curCnt} turns in this branch`;
        if(folded){
          curGrp.classList.add('folded');
          gh.classList.add('folded');
          gh.dataset.tlFoldGrp=curGrpId;
          gh.dataset.tlGrpTid=curTid;
          gh.dataset.tlGrpCnt=String(curCnt);
          gh.dataset.tlGrpSpan=spanTxt;
          if(curFirstEx)gh.dataset.tlFirstKey=curFirstEx.key;
          if(gmkEl&&curMarks>0){gmkEl.innerHTML=`${ic('mark')}<span>${curMarks} marked</span>`;gmkEl.hidden=false}
          if(spanEl&&spanTxt){spanEl.textContent=spanTxt;spanEl.hidden=false}
          if(curRail)curRail.remove();
        }
      }
    }
    curTid=null;curGrp=null;curRail=null;curCnt=0;curMarks=0;curGrpId='';curFirstEx=null;curLastEx=null;
  };
  for(const ex of items){
    const dk=tlDayKey(ex.ts);
    if(dk&&dk!==prevDay){
      finishGrp();
      const d=document.createElement('div');d.className='tl-day';
      d.innerHTML=`<span>${esc(tlFmtDay(ex.ts))}</span>`;
      wrap.appendChild(d);
      prevDay=dk;prevTs=ex.ts;
    }else if(prevTs&&ex.ts&&Math.abs(prevTs-ex.ts)>=45*60*1000){
      finishGrp();
      const g=document.createElement('div');g.className='tl-gap';
      g.innerHTML=`<span>${esc(tlFmtGap(Math.abs(prevTs-ex.ts),brPalTlDesc))}</span>`;
      wrap.appendChild(g);
      prevTs=ex.ts;
    }else if(ex.ts){prevTs=ex.ts}
    if(ex.tid!==curTid){
      finishGrp();
      const t=T(ex.tid),pc=ex.tid==='main'?'var(--accent)':color(t);
      curTid=ex.tid;
      curGrpId=`${ex.tid}|${ex.mid}`;
      curFirstEx=ex;
      curGrp=document.createElement('div');curGrp.className='tl-grp';curGrp.style.setProperty('--c',pc);
      const gh=document.createElement('div');gh.className='tl-gh';
      const dotCls=t&&t.marked?'tl-dot marked':'tl-dot';
      const stateTag=wrSet.has(ex.tid)?'<span class="tl-tag writing">Writing</span>':unSet.has(ex.tid)?'<span class="tl-tag ready">Ready</span>':openSet.has(ex.tid)?'<span class="tl-tag open">Open</span>':'';
      gh.innerHTML=`<span class="tl-chev" hidden>${ic('chev')}</span><span class="${dotCls}">${t&&t.marked?ic('mark'):''}</span><span class="tl-gt"></span><span class="tl-gcnt" hidden></span><span class="tl-mkbadge tl-gmk" hidden></span>${stateTag}<span class="tl-gspan" hidden></span>`;
      gh.querySelector('.tl-gt').textContent=ex.tid==='main'?'Main':(t?.title||'Branch');
      curGrp.appendChild(gh);
      curRail=document.createElement('div');curRail.className='tl-rail';
      curGrp.appendChild(curRail);
      wrap.appendChild(curGrp);
    }
    curLastEx=ex;
    curCnt++;
    curMarks+=ex.markCount||0;
    const row=document.createElement('div');row.className='tl-row'+(ex.marked?' marked':'');
    row.dataset.tlKey=ex.key;row.dataset.tlTid=ex.tid;row.dataset.tlMid=ex.mid;
    if(ex.replyMid)row.dataset.tlRmid=ex.replyMid;
    const clk=tlFmtClock(ex.ts);
    const head=ex.q||(ex.hasImgs?'(Image attachment)':ex.a||'(Empty)');
    const snip=ex.pending?'Writing reply…':(ex.q&&ex.a?trunc(ex.a,120):'');
    const mkBadgeHtml=ex.markBadge?`<span class="tl-mkbadge" title="${esc(ex.markTitle)}">${ic('mark')}<span>${esc(ex.markBadge)}</span></span>`:'';
    row.innerHTML=`<span class="tl-time">${esc(clk)}</span><div class="tl-body"><div class="tl-qrow"><div class="tl-q"></div>${mkBadgeHtml}</div>${snip?'<div class="tl-a"></div>':''}</div>`;
    row.querySelector('.tl-q').textContent=trunc(head,130);
    if(snip)row.querySelector('.tl-a').textContent=snip;
    curRail.appendChild(row);
  }
  finishGrp();
  return wrap;
}
function renderTimelineVisited(q){
  const wrap=document.createElement('div');wrap.className='tl-wrap tl-vwrap';
  let items=buildConvVisitsFallback(state.conv);
  if(q){
    items=items.filter(v=>`${v.title||''} ${v.sub||''}`.toLowerCase().includes(q));
  }
  if(!brPalTlDesc)items=items.slice().reverse();
  brPalVisList=items;
  if(!items.length)return wrap;
  const openSet=new Set((state.conv.ui.open||[]).filter(id=>!isCollapsed(id)));
  items.forEach((v,i)=>{
    const t=v.tid!=='doc'&&v.tid!=='wiki'?T(v.tid):null;
    const pc=v.tid==='doc'||v.tid==='wiki'||v.tid==='main'?'var(--accent)':color(t);
    const row=document.createElement('div');row.className='tl-vrow';
    row.style.setProperty('--c',pc);
    row.dataset.visIdx=String(i);
    const ico=v.tid==='doc'?`<span class="tl-vico">${ic('doc')}</span>`
      :v.tid==='wiki'?`<span class="tl-vico">${ic('wiki')}</span>`
      :`<span class="${t&&t.marked?'tl-dot marked':'tl-dot'}">${t&&t.marked?ic('mark'):''}</span>`;
    let visMk='';
    if(v.mid&&state.conv.msgs&&state.conv.msgs[v.mid]){
      const m0=state.conv.msgs[v.mid],ord=(state.conv.order&&state.conv.order[v.tid])||[],mi=ord.indexOf(v.mid);
      const uM=m0.role==='user'?m0:(mi>0&&state.conv.msgs[ord[mi-1]]?.role==='user'?state.conv.msgs[ord[mi-1]]:null);
      const rM=m0.role==='assistant'?m0:(m0.role==='user'&&mi>=0&&mi+1<ord.length&&state.conv.msgs[ord[mi+1]]?.role==='assistant'?state.conv.msgs[ord[mi+1]]:null);
      const mkI=exchangeMarkInfo(uM||m0,rM);
      if(mkI.markBadge)visMk=`<span class="tl-mkbadge" title="${esc(mkI.markTitle)}">${ic('mark')}<span>${esc(mkI.markBadge)}</span></span>`;
    }
    const badge=v.page?`<span class="tl-tag">p. ${v.page}</span>`:openSet.has(v.tid)?'<span class="tl-tag open">Open</span>':'';
    const rel=tlFmtRel(v.ts);
    const tipStamp=tlFmtStamp(v.ts);
    row.title=tipStamp?`Last focused ${tipStamp}`:'Last focused recently';
    row.innerHTML=`${ico}<div class="tl-vbody"><div class="tl-vtop"><span class="tl-vt"></span>${visMk}${badge}<span class="tl-vrel">${esc(rel)}</span></div>${v.sub?'<div class="tl-vsub"></div>':''}</div>`;
    row.querySelector('.tl-vt').textContent=v.title||(v.tid==='main'?'Main':'Branch');
    if(v.sub)row.querySelector('.tl-vsub').textContent=v.sub;
    wrap.appendChild(row);
  });
  return wrap;
}
function ensureBrPalBacklinks(cid){
  if(!cid||!io.links||!io.links.incoming)return;
  const cached=io.links.peek?io.links.peek(cid):null;
  if(brPalBacklinks.cid!==cid){
    brPalBacklinks={
      cid,
      incoming:cached?cached.incoming:[],
      loading:!cached,
      source:cached?(cached.source||''):'',
      offline:cached?!!cached.offline:false,
      seq:brPalBacklinks.seq+1,
    };
  }else if(cached&&brPalBacklinks.loading){
    brPalBacklinks.incoming=cached.incoming;
    brPalBacklinks.source=cached.source||'';
    brPalBacklinks.offline=!!cached.offline;
  }
  const seq=++brPalBacklinks.seq;
  brPalBacklinks.loading=!cached;
  io.links.incoming(cid).then(res=>{
    if(seq!==brPalBacklinks.seq||!state.conv||state.conv.id!==cid)return;
    brPalBacklinks.incoming=Array.isArray(res&&res.incoming)?res.incoming:[];
    brPalBacklinks.loading=false;
    brPalBacklinks.source=(res&&res.source)||'';
    brPalBacklinks.offline=!!(res&&res.offline);
    if($('#brPal')?.classList.contains('show')){
      const outN=extractConvLinks(state.conv).length;
      const tot=outN+brPalBacklinks.incoming.length;
      const lkCnt=$('#brPalLkCnt');
      if(lkCnt){lkCnt.textContent=tot?String(tot):'';lkCnt.hidden=!tot}
      if(brPalMode==='links')renderBranchesPop(false);
    }
  }).catch(()=>{
    if(seq!==brPalBacklinks.seq)return;
    brPalBacklinks.loading=false;
    if($('#brPal')?.classList.contains('show')&&brPalMode==='links')renderBranchesPop(false);
  });
}
function openLinkTarget(lk,alt){
  if(!lk||!state.conv)return;
  if(alt){
    if(lk.dir==='in'){
      if(lk.toTid==='doc'){
        if(!state.conv.doc)return;
        if(lk.toPage&&app.goToPage)app.goToPage(lk.toPage,lk.quote||'');
        else if(app.openDocPane){app.openDocPane();revealPane('doc')}
        return;
      }
      if(lk.toTid==='wiki'){if(app.openWikiPane)app.openWikiPane(lk.toWiki||undefined);return}
      if(lk.toTid&&T(lk.toTid)&&app.openFolderHit){
        app.openFolderHit({cid:state.conv.id,tid:lk.toTid,mid:lk.toMid||undefined,q:lk.quote||undefined});
      }
      return;
    }
    if(lk.fromTid==='wiki'){if(app.openWikiPane)app.openWikiPane(lk.fromWiki||undefined);return}
    if(lk.fromTid&&T(lk.fromTid)&&app.openFolderHit){
      app.openFolderHit({cid:state.conv.id,tid:lk.fromTid,mid:lk.fromMid||undefined});
    }
    return;
  }
  if(lk.missing)return;
  if(lk.dir==='in'){
    if(app.openFolderHit){
      app.openFolderHit({
        cid:lk.fromCid,
        tid:lk.fromTid&&lk.fromTid!=='wiki'?lk.fromTid:undefined,
        mid:lk.fromMid||undefined,
        wiki:lk.fromWiki||undefined,
        q:lk.quote||undefined,
      });
    }
    return;
  }
  if(app.openFolderHit){
    app.openFolderHit({
      cid:lk.toCid,
      tid:lk.toTid&&lk.toTid!=='doc'&&lk.toTid!=='wiki'?lk.toTid:undefined,
      mid:lk.toMid||undefined,
      p:lk.toPage||undefined,
      wiki:lk.toWiki||undefined,
      q:lk.quote||undefined,
    });
  }
}
function renderLinksTab(q){
  const wrap=document.createElement('div');wrap.className='tl-wrap lk-wrap';
  const c=state.conv;
  const convMap=new Map((state.convList||[]).map(x=>[x.id,x]));
  const rawOut=extractConvLinks(c);
  const outExt=[],outLocal=[];
  const localLabel=(tid,wiki,page)=>{
    if(tid==='doc'||page)return page?`${c.doc?.name||'Document'} · p. ${page}`:(c.doc?.name||'Document');
    if(tid==='wiki'||wiki){
      const pg=wiki&&c.wiki?.pages?.[wiki];
      return pg?(pg.title||wiki):(c.wiki?.title||'Wiki');
    }
    if(!tid||tid==='main')return 'Main';
    return T(tid)?.title||'Branch';
  };
  for(const l of rawOut){
    const fromLabel=l.fromTid==='wiki'?(l.fromTitle||l.fromWiki||'Wiki'):localLabel(l.fromTid,l.fromWiki,0);
    if(l.toCid&&l.toCid!==c.id){
      const meta=convMap.get(l.toCid);
      const toConvTitle=(meta&&meta.title)||l.toTitle||'Conversation';
      const missing=!!(state.convList&&state.convList.length&&!meta);
      const subParts=[];
      if(l.toSub)subParts.push(l.toSub);
      else if(l.toPage)subParts.push(`p. ${l.toPage}`);
      else if(l.toWiki)subParts.push(`Wiki: ${l.toWiki}`);
      const item={
        ...l,dir:'out',fromLabel,toConvTitle,toLabel:toConvTitle,toSub:subParts.join(' · '),
        primaryTitle:toConvTitle,missing,
      };
      outExt.push(item);
    }else{
      const toLabel=localLabel(l.toTid,l.toWiki,l.toPage);
      const item={
        ...l,dir:'local',fromLabel,toConvTitle:c.title||'This conversation',toLabel,
        toSub:l.toPage?`p. ${l.toPage}`:'',primaryTitle:toLabel,missing:false,
      };
      outLocal.push(item);
    }
  }
  const incRaw=brPalBacklinks.cid===c.id?brPalBacklinks.incoming:[];
  const incList=incRaw.map(l=>{
    const meta=convMap.get(l.fromCid);
    const fromConvTitle=(meta&&meta.title)||l.fromConvTitle||'Conversation';
    const fromLabel=l.fromWiki?`Wiki: ${l.fromTitle||l.fromWiki}`:(l.fromTitle||(l.fromTid==='main'?'Main':'Branch'));
    const toLabel=l.toPage?`p. ${l.toPage}`:l.toWiki?`Wiki: ${l.toWiki}`:l.toTid?localLabel(l.toTid,'',0):'This conversation';
    return {
      ...l,dir:'in',fromConvTitle,fromLabel,toLabel,primaryTitle:fromConvTitle,missing:false,
    };
  });
  const matchQ=(lk)=>!q||`${lk.primaryTitle} ${lk.fromLabel} ${lk.toLabel} ${lk.toSub||''} ${lk.quote||''} ${lk.via}`.toLowerCase().includes(q);
  const fOutExt=outExt.filter(matchQ);
  const fInc=incList.filter(matchQ);
  const fLocal=outLocal.filter(matchQ);
  brPalLkList=[];

  const viaPill=(via)=>via==='at'?'@':via==='wiki'?'Wiki':via==='takeaway'?'Takeaway':'Cite';
  const addSection=(heading,items,noteHtml='')=>{
    if(!items.length&&!noteHtml)return;
    const h=document.createElement('div');h.className='tl-day lk-sec';
    h.innerHTML=`<span>${esc(heading)}${items.length?` · ${items.length}`:''}</span>`;
    wrap.appendChild(h);
    if(noteHtml){
      const n=document.createElement('div');n.className='lk-status';n.innerHTML=noteHtml;
      wrap.appendChild(n);
    }
    for(const lk of items){
      const idx=brPalLkList.length;
      brPalLkList.push(lk);
      const row=document.createElement('div');row.className='lk-row'+(lk.missing?' missing':'');
      row.dataset.lkIdx=String(idx);
      const icoName=lk.dir==='in'?'back':lk.dir==='out'?'ext':lk.via==='takeaway'?'take':'link';
      const metaLine=lk.dir==='in'
        ?`${lk.fromLabel} → ${lk.toLabel}`
        :lk.dir==='out'
          ?`From ${lk.fromLabel}${lk.toSub?` · ${lk.toSub}`:''}`
          :`From ${lk.fromLabel}`;
      const stamp=tlFmtClock(lk.ts)||tlFmtDay(lk.ts);
      const missTag=lk.missing?'<span class="tl-tag">Deleted</span>':'';
      row.innerHTML=`<span class="tl-vico">${ic(icoName)}</span><div class="tl-vbody"><div class="tl-vtop"><span class="tl-vt"></span><span class="lk-via">${esc(viaPill(lk.via))}</span>${missTag}${stamp?`<span class="tl-vrel">${esc(stamp)}</span>`:''}</div><div class="tl-vsub"></div>${lk.quote?'<div class="lk-quote"></div>':''}</div>`;
      row.querySelector('.tl-vt').textContent=lk.primaryTitle;
      row.querySelector('.tl-vsub').textContent=metaLine;
      if(lk.quote)row.querySelector('.lk-quote').textContent=`“${trunc(lk.quote,120)}”`;
      wrap.appendChild(row);
    }
  };

  addSection('Linked conversations (outgoing)',fOutExt);
  const incNote=brPalBacklinks.cid===c.id&&brPalBacklinks.loading
    ?'Checking other conversations…'
    :(brPalBacklinks.cid===c.id&&brPalBacklinks.offline&&fInc.length
      ?'Showing backlinks from offline cache.'
      :(brPalBacklinks.cid===c.id&&brPalBacklinks.offline&&!fInc.length&&!q
        ?'Offline — checked locally cached conversations for backlinks.'
        :''));
  addSection('Referenced by other conversations (backlinks)',fInc,incNote);
  addSection('Within this conversation',fLocal);
  return wrap;
}
function renderWidgetsShelf(q){
  const wrap=document.createElement('div');wrap.className='tl-wrap wg-shelf';
  let items=collectConvWidgets(state.conv);
  if(q){
    items=items.filter(w=>`${w.title} ${w.hint} ${w.branchTitle} ${w.question}`.toLowerCase().includes(q));
  }
  if(brPalTlDesc)items=items.slice().reverse();
  brPalWgList=items;
  if(!items.length)return wrap;
  items.forEach((w,i)=>{
    const t=T(w.tid),pc=w.tid==='main'?'var(--accent)':color(t);
    const row=document.createElement('div');row.className='wg-srow';
    row.style.setProperty('--c',pc);
    row.dataset.wgIdx=String(i);
    const stamp=tlFmtClock(w.ts)||tlFmtDay(w.ts);
    row.innerHTML=`<span class="wg-sico">${ic('cube')}</span><div class="wg-sbody"><div class="wg-stop"><span class="wg-st"></span><span class="tl-vrel">${esc(stamp)}</span></div><div class="wg-smeta"><span class="tl-dot"></span><span class="wg-sbr"></span></div></div>`;
    row.querySelector('.wg-st').textContent=w.title;
    row.querySelector('.wg-sbr').textContent=w.branchTitle;
    wrap.appendChild(row);
  });
  return wrap;
}
function jumpToDiagram(tid,mid,diagIndex,beside){
  if(!state.conv||!T(tid))return;
  markBack();
  if(app.recordVisit)app.recordVisit({tid,mid});
  if(state.conv.ui.view==='canvas'){
    focusCard(tid,mid);
    setTimeout(()=>{
      const n=$('#cv')?.querySelector(`.cnode[data-ctid="${qid(tid)}"]`);
      const mEl=n&&n.querySelector(`.cfull .msg[data-mid="${qid(mid)}"]`);
      const sc=n&&n.querySelector('.cfull');
      const diag=mEl&&mEl.querySelectorAll('.mermaid-box,.wg-box,.wg-away')[diagIndex-1];
      if(diag&&sc){
        const dr=diag.getBoundingClientRect(),sr=sc.getBoundingClientRect();
        app.jumpScrollBy(sc,{top:(dr.top-sr.top-sr.height/4)/app.contentScale(n),behavior:'smooth'});
        diag.classList.remove('flash');void diag.offsetWidth;diag.classList.add('flash');
        if(beside){const sb=diag.querySelector('[data-wga="side"]');if(sb&&!diag.classList.contains('wg-beside'))sb.click()}
      }
    },350);
    return;
  }
  openThread(tid);
  state.conv.ui.collapsed=state.conv.ui.collapsed.filter(id=>id!==tid);
  invalidate('panes');invalidate('map');
  if(app.setLastPane)app.setLastPane(state.conv.id,tid);
  app.markCur();revealPane(tid);
  const locate=(attempt)=>{
    const pe=paneEls.get(tid),pb=pe&&pe.querySelector('.pb');
    const mEl=pe&&pe.querySelector(`.msg[data-mid="${qid(mid)}"]`);
    if(!pe||!pb||!mEl){app.revealMsg(tid,mid);return}
    if(pe.__stopHold)pe.__stopHold();
    const diag=mEl.querySelectorAll('.mermaid-box,.wg-box,.wg-away')[diagIndex-1];
    if(diag){
      const dr=diag.getBoundingClientRect(),br=pb.getBoundingClientRect();
      app.jumpScrollBy(pb,{top:dr.top-br.top-br.height/4,behavior:'smooth'});
      diag.classList.remove('flash');void diag.offsetWidth;diag.classList.add('flash');
      if(beside){
        const sb=diag.querySelector('[data-wga="side"]');
        if(sb&&!diag.classList.contains('wg-beside'))sb.click();
        else if(attempt<4&&diag.classList.contains('wg-wait'))setTimeout(()=>locate(attempt+1),120);
      }
      return;
    }
    app.revealMsg(tid,mid);
  };
  requestAnimationFrame(()=>locate(0));
}
function renderBranchesPop(resetSel,force){
  const pal=$('#brPal');if(!pal||(!force&&!pal.classList.contains('show'))||!state.conv)return;
  inRenderBrPal=true;
  try{
  const list=$('#brPalList'),q=($('#brPalIn').value||'').trim().toLowerCase();
  const nThreads=Object.keys(state.conv.threads).length,canSort=nThreads>2;
  const sWrap=$('#brPalSort'),sb=$('#brPalSortBy'),sd=$('#brPalSortDir');
  const isChrono=brPalMode==='timeline'||brPalMode==='widgets'||brPalMode==='links';
  if(sWrap){
    const hideSort=brPalMode==='links';
    sWrap.style.display=(!hideSort&&(isChrono||canSort))?'':'none';
    if(sb)sb.style.display=isChrono?'none':'';
    if(isChrono&&sd){
      sd.textContent=brPalTlDesc?'↓ Newest':'↑ Oldest';
      sd.title=brPalTlDesc?'Newest first — click for oldest first':'Oldest first — click for newest first';
    }else updateSortLabels(sb,sd);
  }
  const mk=countConvMarks(state.conv);
  const unIds=unreadBranchIds(),wrIds=writingBranchIds();
  const unSet=new Set([...unIds,...wrIds]);
  brPalUnreadSig=unIds.join(',')+'|'+wrIds.join(',');
  const allWgs=collectConvWidgets(state.conv);
  const outLinksN=extractConvLinks(state.conv).length;
  const cachedBl=brPalBacklinks.cid===state.conv.id?brPalBacklinks.incoming:(io.links&&io.links.peek?io.links.peek(state.conv.id)?.incoming:null)||[];
  syncBrPalFilt(mk,unSet.size,allWgs.length,outLinksN+cachedBl.length);
  const matchThread=(t)=>((t.id==='main'?'main thread':(t.title||''))+' '+(t.anchorText||'')+' '+threadModel(t.id)).toLowerCase().includes(q);
  const matchMark=(it)=>((it.label||'')+' '+(it.qSnip||'')).toLowerCase().includes(q);
  let ul;
  if(brPalMode==='timeline'){
    ul=brPalTlSub==='visited'?renderTimelineVisited(q):renderTimelineExchanges(q);
  }else if(brPalMode==='links'){
    ul=renderLinksTab(q);
  }else if(brPalMode==='widgets'){
    ul=renderWidgetsShelf(q);
  }else if(brPalMode==='all'&&!q){
    ul=buildBranchTree().ul;
  }else if(brPalMode==='marked'||brPalMode==='unread'){
    ul=document.createElement('ul');
    const isUnreadMode=brPalMode==='unread';
    const matchDocMk=(m)=>{
      const d=app.docMarkDisplay?app.docMarkDisplay(m):{title:'',pos:''};
      return (`reading mark document mark ${d.title} ${d.pos}`).toLowerCase().includes(q);
    };
    const prune=(id)=>{
      if(id==='doc'){
        const allDocMks=isUnreadMode?[]:readDocMarks(state.conv&&state.conv.doc);
        const docTitleHit=!q||(state.conv.doc.name||'').toLowerCase().includes(q);
        const shownDocMks=allDocMks.length?(q&&!docTitleHit?allDocMks.filter(matchDocMk):allDocMks):[];
        const kids=sortBranches(kidsOf('doc'),'doc').map(c=>prune(c.id)).filter(Boolean);
        const selfMatch=shownDocMks.length>0;
        if(!selfMatch&&!kids.length)return null;
        const inner=shownDocMks.length+kids.reduce((a,k)=>a+k.count,0);
        return {id:'doc',isDoc:true,selfMatch,items:shownDocMks,kids,count:inner};
      }
      const t=T(id);if(!t)return null;
      const tHit=!q||matchThread(t);
      const kids=sortBranches(kidsOf(id),id).map(c=>prune(c.id)).filter(Boolean);
      if(isUnreadMode){
        const selfMatch=unSet.has(id)&&tHit;
        if(!selfMatch&&!kids.length)return null;
        return {id,isDoc:false,selfMatch,items:[],kids,count:(selfMatch?1:0)+kids.reduce((a,k)=>a+k.count,0)};
      }
      const isBrMarked=!!(t.parent&&t.marked);
      const allItems=collectThreadMarks(id,paneEls.get(id));
      const shownItems=allItems.length?(q&&!tHit?allItems.filter(matchMark):allItems):[];
      const selfMatch=(isBrMarked&&tHit)||shownItems.length>0;
      if(!selfMatch&&!kids.length)return null;
      const selfCnt=(isBrMarked&&tHit?1:0)+shownItems.length;
      return {id,isDoc:false,selfMatch,items:shownItems,kids,count:selfCnt+kids.reduce((a,k)=>a+k.count,0)};
    };
    const isPassThrough=(nd)=>nd&&!nd.isDoc&&!nd.selfMatch&&nd.kids.length===1;
    const nodeTitle=(nd)=>nd.id==='main'?'Main':trunc((T(nd.id)?.title||'Branch'),24);
    const renderPruned=(nd,inExpandedChain)=>{
      let collapseChain=null;
      // Auto-collapse chains of 2+ unmarked/read single-child pass-through ancestors into one compact row
      if(!inExpandedChain&&isPassThrough(nd)&&isPassThrough(nd.kids[0])){
        const chain=[];let cur=nd;
        while(isPassThrough(cur)){chain.push(cur);cur=cur.kids[0]}
        const ids=chain.map(x=>x.id).join(',');
        if(!brPalChainExp.has(nd.id)){
          const li=document.createElement('li');
          const row=document.createElement('div');row.className='mchain';row.dataset.mkchain=ids;
          row.title=`${chain.map(nodeTitle).join(' › ')} · Click to expand ${chain.length} intermediate levels`;
          row.innerHTML=`<span class="mchain-ico">${ic('chev')}</span><span class="mchain-path"></span><span class="mchain-cnt">${chain.length}</span>`;
          row.querySelector('.mchain-path').textContent=chain.map(nodeTitle).join(' › ');
          li.appendChild(row);
          const sub=document.createElement('ul');sub.appendChild(renderPruned(cur,false));li.appendChild(sub);
          return li;
        }
        collapseChain={ids,len:chain.length};
      }
      const hasUnder=nd.items.length>0||nd.kids.length>0;
      const folded=hasUnder&&brPalTreeFold.has(nd.id);
      const mkChev=()=>hasUnder
        ?`<button type="button" class="tchev${folded?'':' open'}" data-mkfold="${esc(nd.id)}" title="${folded?'Expand':'Collapse'}">${ic('back')}</button>`
        :'<span class="tchev none"></span>';
      const mkHid=()=>{
        if(!folded)return '';
        const hiddenCnt=nd.items.length+nd.kids.reduce((a,k)=>a+k.count,0);
        const unit=isUnreadMode?'unread branch':'marked item';
        return hiddenCnt?`<span class="hid" title="${hiddenCnt} ${unit}${hiddenCnt===1?'':isUnreadMode?'es':'s'} hidden">+${hiddenCnt}</span>`:'';
      };
      let li;
      if(nd.isDoc){
        li=document.createElement('li');
        const n=document.createElement('div');
        n.className='mnode'+(state.conv.ui.open.includes('doc')&&!isCollapsed('doc')?' open':'')+(nd.selfMatch?'':' ctx');
        n.dataset.mapdoc='1';n.title='Show the document';
        n.innerHTML=`${mkChev()}<span class="docico">${ic('doc')}</span><div class="mbody"><div class="mt"></div></div>${mkHid()}`;
        n.querySelector('.mt').textContent=state.conv.doc.name;
        li.appendChild(n);
      }else{
        li=mapNode(nd.id,{lite:true,ctx:!nd.selfMatch,compact:!nd.selfMatch,chev:mkChev,hiddenBadge:mkHid});
        const oldSub=li.querySelector(':scope>ul');if(oldSub)oldSub.remove();
        if(collapseChain){
          const btn=document.createElement('button');
          btn.type='button';btn.className='mchain-col';btn.dataset.mkchainCol=collapseChain.ids;
          btn.title=`Collapse ${collapseChain.len} intermediate levels back into one row`;
          btn.textContent=`Collapse ${collapseChain.len}`;
          li.firstChild.appendChild(btn);
        }
      }
      if(!folded){
        if(nd.items.length){
          const ml=nd.isDoc?makeDocMarkList(nd.items):makeMarkItemsList(nd.id,nd.items);
          if(ml)li.appendChild(ml);
        }
        if(nd.kids.length){
          const sub=document.createElement('ul');
          const nextInChain=!!(collapseChain||inExpandedChain)&&isPassThrough(nd.kids[0]);
          nd.kids.forEach(k=>sub.appendChild(renderPruned(k,nextInChain)));
          li.appendChild(sub);
        }
      }
      return li;
    };
    const root=prune(state.conv.doc?'doc':'main');
    if(root)ul.appendChild(renderPruned(root,false));
  }else{
    ul=document.createElement('ul');
    const docRow=()=>{
      const li=document.createElement('li'),n=document.createElement('div');
      n.className='mnode'+(state.conv.ui.open.includes('doc')&&!isCollapsed('doc')?' open':'');n.dataset.mapdoc='1';
      n.innerHTML=`<span class="docico">${ic('doc')}</span><div class="mbody"><div class="mt"></div></div>`;n.querySelector('.mt').textContent=state.conv.doc.name;
      li.appendChild(n);return li;
    };
    const walk=(tid)=>{
      if(tid==='doc'){
        const allDocMks=readDocMarks(state.conv&&state.conv.doc);
        const docTitleHit=!q||(state.conv.doc.name||'').toLowerCase().includes(q);
        const matchDocMk=(m)=>{
          const d=app.docMarkDisplay?app.docMarkDisplay(m):{title:'',pos:''};
          return (`reading mark document mark ${d.title} ${d.pos}`).toLowerCase().includes(q);
        };
        const shownDocMks=allDocMks.length?allDocMks.filter(matchDocMk):[];
        if(docTitleHit||shownDocMks.length>0){
          const li=docRow();
          if(shownDocMks.length){const dm=makeDocMarkList(shownDocMks);if(dm)li.appendChild(dm)}
          ul.appendChild(li);
        }
        sortBranches(kidsOf('doc'),'doc').forEach(c=>walk(c.id));
        return;
      }
      const t=T(tid);if(!t)return;
      const tHit=matchThread(t);
      const allItems=collectThreadMarks(tid,paneEls.get(tid));
      const shownItems=allItems.length?allItems.filter(matchMark):[];
      if(tHit||shownItems.length>0){
        const li=mapNode(tid,{lite:true,showPath:true}),sub=li.querySelector(':scope>ul');if(sub)sub.remove();
        if(shownItems.length)li.appendChild(makeMarkItemsList(tid,shownItems));
        ul.appendChild(li);
      }
      sortBranches(kidsOf(tid),tid).forEach(c=>walk(c.id));
    };
    walk(state.conv.doc?'doc':'main');
  }
  const tf=$('#brPalTlFold');
  if(tf){
    const showFold=brPalMode==='timeline'&&brPalTlSub==='exchanges'&&brPalTlGrpIds.length>0;
    tf.style.display=showFold?'':'none';
    if(showFold){
      const allFolded=brPalTlGrpIds.every(id=>brPalTlFold.has(id));
      tf.textContent=allFolded?'Expand all':'Fold bursts';
      tf.title=allFolded?'Expand all branch bursts':'Collapse multi-turn branch bursts to see branch hops clearly';
    }
  }
  if(!ul.children.length){
    const emp=document.createElement('div');emp.className='brempty';
    emp.textContent=brPalMode==='timeline'
      ?(brPalTlSub==='visited'
        ?(q?'No matching focused places':'No focus history on this device yet — click, scroll, or jump to a branch to track it.')
        :(q?'No matching exchanges':'No messages in this conversation yet.'))
      :brPalMode==='links'
        ?(q?'No matching cross-links':'No cross-links yet — type @ in the composer to reference another branch or conversation.')
        :brPalMode==='widgets'
          ?(q?'No matching widgets':'No interactive widgets in this conversation yet.')
          :brPalMode==='marked'
            ?(q?'No matching marks':'Nothing marked yet — click a branch’s dot, any question/heading ribbon, or the document’s ribbon to mark it.')
            :brPalMode==='unread'
              ?(q?'No matching unread or active branches':'All caught up — no unread or active replies.')
              :'No matching branches';
    list.replaceChildren(emp);
  }else list.replaceChildren(ul);
  const hidBar=$('#brPalHid');
  if(hidBar){
    const nh=Object.values(state.conv.threads).filter(t=>t.hidden).length;
    if(nh){
      hidBar.innerHTML=state.conv.ui.showHidden
        ?`<button type="button" class="brhid-btn" data-showhid="1">${ic('eyeoff')}<span>Hide hidden branches again</span></button><button type="button" class="brhid-btn brhid-all" data-unhideall="1">Unhide all</button>`
        :`<button type="button" class="brhid-btn" data-showhid="1">${ic('eye')}<span>Show ${nh} hidden branch${nh>1?'es':''}</span></button>`;
    }else hidBar.replaceChildren();
  }
  updateBrPalFoot();
  invalidate('badges');
  const rows=brPalRows();
  if(resetSel){
    if(brPalMode==='timeline'||brPalMode==='widgets'||brPalMode==='links'){
      brPalIdx=0;
    }else{
      const cp=app.curPane&&app.curPane();
      const cpi=cp&&cp!=='doc'?rows.findIndex(r=>r.dataset.map===cp&&!r.classList.contains('ctx')):-1;
      const ci=rows.findIndex(r=>r.classList.contains('cur')&&!r.classList.contains('ctx'));
      const mi=brPalMode!=='all'?rows.findIndex(r=>(r.classList.contains('mnode')&&!r.classList.contains('ctx'))||r.classList.contains('mmark-row')):-1;
      const bi=rows.findIndex(r=>r.dataset.map&&r.dataset.map!=='main');
      brPalIdx=cpi>=0?cpi:ci>=0?ci:mi>=0?mi:bi>=0?bi:0;
    }
  }
  paintBrPalSel(!!resetSel);
  if(brPalEditDocMark){
    const inp=list.querySelector('.br-dm-ren .dm-ren-in');
    const okBtn=list.querySelector('[data-br-save-doc]');
    if(okBtn)okBtn.addEventListener('pointerdown',e=>e.preventDefault());
    if(inp){
      let done=false;
      const finish=(commit)=>{
        if(done)return;done=true;
        const id=brPalEditDocMark,val=inp.value;
        brPalEditDocMark=null;
        if(commit&&app.renameDocMark)app.renameDocMark(id,val);
        else renderBranchesPop(false);
      };
      inp.addEventListener('keydown',e=>{
        if(e.key==='Enter'){e.preventDefault();e.stopPropagation();finish(true)}
        else if(e.key==='Escape'){e.preventDefault();e.stopPropagation();finish(false)}
      });
      inp.addEventListener('blur',()=>finish(true));
      const form=inp.closest('form');
      if(form)form.addEventListener('submit',e=>{e.preventDefault();finish(true)});
      inp.focus({preventScroll:true});
      inp.select();
    }else brPalEditDocMark=null;
  }
  }finally{inRenderBrPal=false}
}
function openBranchesPop(opts={}){
  if(!state.conv)return;
  closeBrList();
  $('#app').classList.remove('sideopen','zenside');
  brPalMode=['all','timeline','marked','unread','links','widgets'].includes(opts.mode)?opts.mode:'all';
  if(opts.tlSub==='visited'||opts.tlSub==='exchanges')brPalTlSub=opts.tlSub;
  brPalTreeFold.clear();
  brPalChainExp.clear();
  brPalTlFold.clear();
  brPalEditDocMark=null;
  const pal=$('#brPal'),inp=$('#brPalIn');
  syncBrPalPrevLayout();
  inp.value='';
  ensureBrPalBacklinks(state.conv.id);
  renderBranchesPop(true,true);
  pal.classList.add('show');
  paintBrPalSel(true);
  if(!matchMedia('(hover: none)').matches)inp.focus();
}
function closeBranchesPop(){
  const pal=$('#brPal');if(!pal||!pal.classList.contains('show'))return;
  clearTimeout(brPalPrevImgTimer);clearTimeout(brPalPrevWgTimer);brPalPrevToken++;
  brPalEditDocMark=null;
  pal.classList.remove('show');
  const list=$('#brPalList');if(list)list.replaceChildren();
  const prev=$('#brPalPrev');if(prev)prev.replaceChildren();
  const hid=$('#brPalHid');if(hid)hid.replaceChildren();
}
(() => {
  const pal=$('#brPal'),inp=$('#brPalIn'),x=$('#brPalX');
  if(!pal||!inp)return;
  if(x){x.innerHTML=ic('x');x.onclick=closeBranchesPop}
  const maxB=$('#brPalMax');
  if(maxB){
    syncBrPalMaxLayout();
    maxB.onclick=()=>{
      brPalMax=!brPalMax;
      try{localStorage.setItem('digress:brpal-max',brPalMax?'1':'0')}catch(_){}
      syncBrPalMaxLayout();
    };
  }
  const resizer=$('#brPalResizer');
  if(resizer){
    let dragging=false;
    const isVert=()=>innerWidth<=759;
    const commitSplit=(pct)=>{
      if(isVert()){
        brPalSplitY=clampSplit(pct,22,76,46);
        try{localStorage.setItem('digress:brprev-split-y',String(brPalSplitY))}catch(_){}
      }else{
        brPalSplitX=clampSplit(pct,24,72,44);
        try{localStorage.setItem('digress:brprev-split-x',String(brPalSplitX))}catch(_){}
      }
      applyBrPalSplit();
    };
    const updateFromClient=(cx,cy)=>{
      const sp=resizer.parentElement;if(!sp)return;
      const r=sp.getBoundingClientRect();
      if(isVert()){
        if(r.height>80)commitSplit(((cy-r.top)/r.height)*100);
      }else{
        if(r.width>120)commitSplit(((cx-r.left)/r.width)*100);
      }
    };
    resizer.addEventListener('pointerdown',e=>{
      if(e.button&&e.button!==0)return;
      e.preventDefault();
      dragging=true;
      resizer.classList.add('drag');
      try{resizer.setPointerCapture(e.pointerId)}catch(_){}
    });
    resizer.addEventListener('pointermove',e=>{
      if(!dragging)return;
      e.preventDefault();
      updateFromClient(e.clientX,e.clientY);
    });
    const endDrag=()=>{if(!dragging)return;dragging=false;resizer.classList.remove('drag')};
    resizer.addEventListener('pointerup',endDrag);
    resizer.addEventListener('pointercancel',endDrag);
    resizer.addEventListener('dblclick',()=>{commitSplit(isVert()?46:44)});
    resizer.addEventListener('keydown',e=>{
      const vert=isVert();
      const dec=vert?e.key==='ArrowUp':e.key==='ArrowLeft';
      const inc=vert?e.key==='ArrowDown':e.key==='ArrowRight';
      if(!dec&&!inc&&e.key!=='Home'&&e.key!=='End')return;
      e.preventDefault();
      if(e.key==='Home'){commitSplit(vert?22:24);return}
      if(e.key==='End'){commitSplit(vert?76:72);return}
      commitSplit((vert?brPalSplitY:brPalSplitX)+(inc?5:-5));
    });
  }
  const sb=$('#brPalSortBy'),sd=$('#brPalSortDir'),tf=$('#brPalTlFold');
  if(sb)sb.onclick=toggleBranchSort;
  if(tf)tf.onclick=()=>{
    if(!brPalTlGrpIds.length)return;
    const allFolded=brPalTlGrpIds.every(id=>brPalTlFold.has(id));
    if(allFolded)brPalTlFold.clear();
    else for(const id of brPalTlGrpIds)brPalTlFold.add(id);
    brPalIdx=0;
    renderBranchesPop(true);
  };
  if(sd)sd.onclick=()=>{
    if(brPalMode==='timeline'||brPalMode==='widgets'){
      brPalTlDesc=!brPalTlDesc;
      try{localStorage.setItem('digress:tldir',brPalTlDesc?'desc':'asc')}catch(_){}
      brPalIdx=0;
      renderBranchesPop(true);
      return;
    }
    toggleBranchDir();
  };
  const filt=$('#brPalFilt');
  if(filt){
    filt.addEventListener('click',e=>{
      const sub=e.target.closest('[data-tlsub]');
      if(sub){
        const nextSub=sub.dataset.tlsub==='visited'?'visited':'exchanges';
        if(nextSub===brPalTlSub)return;
        brPalTlSub=nextSub;
        brPalIdx=0;
        renderBranchesPop(true);
        return;
      }
      const b=e.target.closest('[data-brf]');if(!b)return;
      const next=['all','timeline','marked','unread','links','widgets'].includes(b.dataset.brf)?b.dataset.brf:'all';
      if(next===brPalMode)return;
      brPalMode=next;
      brPalTreeFold.clear();
      brPalChainExp.clear();
      brPalEditDocMark=null;
      brPalIdx=0;
      if(next==='links'&&state.conv)ensureBrPalBacklinks(state.conv.id);
      renderBranchesPop(true);
    });
  }
  const prevTog=$('#brPalPrevTog');
  if(prevTog){
    prevTog.onclick=()=>{
      brPalPrevPref=!brPalPrevEnabled();
      try{localStorage.setItem('digress:brprev',brPalPrevPref?'1':'0')}catch(_){}
      syncBrPalPrevLayout();
      renderBrPalPreview();
    };
  }
  const prev=$('#brPalPrev');
  if(prev){
    prev.addEventListener('click',e=>{
      const zm=e.target.closest('[data-brp-zoom]');
      if(zm){e.stopPropagation();if(app.lightbox)app.lightbox({url:zm.dataset.brpZoom});return}
      if(e.target.closest('[data-brp-loadimgs]')){e.stopPropagation();loadBrPalImages(brPalPrevToken,brPalCurImgs);return}
      const mk=e.target.closest('[data-brp-mark]');
      if(mk){e.stopPropagation();if(app.toggleBranchMark)app.toggleBranchMark(mk.dataset.brpMark);renderBrPalPreview();return}
      const pn=e.target.closest('[data-brp-pin]');
      if(pn){e.stopPropagation();toggleBranchPin(pn.dataset.brpPin);renderBrPalPreview();return}
      const wgb=e.target.closest('[data-brp-wg-beside]');
      if(wgb){
        e.stopPropagation();
        const wg=brPalWgList[Number(wgb.dataset.brpWgBeside)];
        if(wg){closeBranchesPop();jumpToDiagram(wg.tid,wg.mid,wg.diagIndex,true)}
        return;
      }
      const lka=e.target.closest('[data-brp-lk-alt]');
      if(lka){
        e.stopPropagation();
        const lk=brPalLkList[Number(lka.dataset.brpLkAlt)];
        if(lk){closeBranchesPop();openLinkTarget(lk,true)}
        return;
      }
      if(e.target.closest('[data-brp-open-sel]')){
        e.stopPropagation();
        const rows=brPalRows(),r=brPalIdx>=0&&brPalIdx<rows.length?rows[brPalIdx]:null;
        if(r){r.dataset.brpForceOpen='1';r.click()}
      }
    });
    prev.addEventListener('change',e=>{
      const auto=e.target.closest('[data-brp-autoimgs]');
      if(!auto)return;
      setPrevAutoImgs(auto.checked);
      if(auto.checked&&brPalCurImgs.length&&prev.querySelector('[data-brp-loadimgs]'))loadBrPalImages(brPalPrevToken,brPalCurImgs);
    });
  }
  const list=$('#brPalList');
  if(list){
    // Preview stays strictly locked to the selected row (never switches on hover or scroll past).
    // When Preview is on, clicking an unselected row selects & previews it; clicking the already-selected row,
    // double-clicking, pressing Enter, or clicking Open in the preview pane opens it.
    const ROW_SEL='.mnode, .mmark-row, .tl-row, .tl-vrow, .lk-row, .wg-srow';
    list.addEventListener('click',e=>{
      if(brPalPrevEnabled()&&!e.target.closest('button,input,a,[data-markbranch]')){
        const r=e.target.closest(ROW_SEL);
        if(r&&!r.dataset.brpForceOpen){
          const idx=brPalRows().indexOf(r);
          if(idx>=0&&idx!==brPalIdx){
            e.stopPropagation();e.preventDefault();
            brPalIdx=idx;paintBrPalSel(false);
            return;
          }
        }
      }
      const rForce=e.target.closest('[data-brp-force-open]');
      if(rForce)delete rForce.dataset.brpForceOpen;
    },true);
    list.addEventListener('dblclick',e=>{
      if(!brPalPrevEnabled()||e.target.closest('button,input,a,[data-markbranch]'))return;
      const r=e.target.closest(ROW_SEL);
      if(!r)return;
      const idx=brPalRows().indexOf(r);
      if(idx>=0){brPalIdx=idx;r.dataset.brpForceOpen='1';r.click()}
    });
    list.addEventListener('click',e=>{
      const tlFold=e.target.closest('[data-tl-fold-toggle]');
      if(tlFold){
        e.stopPropagation();
        const gid=tlFold.dataset.tlFoldToggle;
        if(brPalTlFold.has(gid))brPalTlFold.delete(gid);else brPalTlFold.add(gid);
        renderBranchesPop(false);
        return;
      }
      const tlRow=e.target.closest('.tl-row');
      if(tlRow){
        e.stopPropagation();
        const tid=tlRow.dataset.tlTid,mid=tlRow.dataset.tlMid;
        closeBranchesPop();
        if(!state.conv||!T(tid))return;
        markBack();
        if(state.conv.ui.view==='canvas'){focusCard(tid,mid);return}
        openThread(tid);
        state.conv.ui.collapsed=state.conv.ui.collapsed.filter(id=>id!==tid);
        invalidate('panes');invalidate('map');
        if(app.setLastPane)app.setLastPane(state.conv.id,tid);
        app.markCur();revealPane(tid);
        if(mid&&state.conv.msgs?.[mid])app.revealMsg(tid,mid);
        return;
      }
      const visRow=e.target.closest('.tl-vrow');
      if(visRow){
        e.stopPropagation();
        const v=brPalVisList[Number(visRow.dataset.visIdx)];
        closeBranchesPop();
        if(v&&app.jumpToVisit)app.jumpToVisit(v);
        return;
      }
      const lkRow=e.target.closest('.lk-row');
      if(lkRow){
        e.stopPropagation();
        const lk=brPalLkList[Number(lkRow.dataset.lkIdx)];
        if(lk&&!lk.missing){closeBranchesPop();openLinkTarget(lk,false)}
        return;
      }
      const wgRow=e.target.closest('.wg-srow');
      if(wgRow){
        e.stopPropagation();
        const wg=brPalWgList[Number(wgRow.dataset.wgIdx)];
        closeBranchesPop();
        if(wg)jumpToDiagram(wg.tid,wg.mid,wg.diagIndex,false);
        return;
      }
      const mf=e.target.closest('[data-mkfold]');
      if(mf){
        e.stopPropagation();
        const id=mf.dataset.mkfold;
        if(brPalTreeFold.has(id))brPalTreeFold.delete(id);else brPalTreeFold.add(id);
        renderBranchesPop(false);
        return;
      }
      const mcCol=e.target.closest('[data-mkchain-col]');
      if(mcCol){
        e.stopPropagation();
        for(const id of mcCol.dataset.mkchainCol.split(','))if(id)brPalChainExp.delete(id);
        renderBranchesPop(false);
        return;
      }
      const mc=e.target.closest('[data-mkchain]');
      if(mc){
        e.stopPropagation();
        for(const id of mc.dataset.mkchain.split(','))if(id)brPalChainExp.add(id);
        renderBranchesPop(false);
        return;
      }
      const rm=e.target.closest('[data-br-rm-mid]');
      if(rm){e.stopPropagation();toggleMark(rm.dataset.brRmMid,rm.dataset.brRmKey,{undo:true});return}
      const edDoc=e.target.closest('[data-br-edit-doc]');
      if(edDoc){e.stopPropagation();brPalEditDocMark=edDoc.dataset.brEditDoc;renderBranchesPop(false);return}
      const svDoc=e.target.closest('[data-br-save-doc]');
      if(svDoc){
        e.stopPropagation();
        const id=svDoc.dataset.brSaveDoc,inp=svDoc.closest('.mmark-row')?.querySelector('.dm-ren-in');
        const val=inp?inp.value:'';
        brPalEditDocMark=null;
        if(app.renameDocMark)app.renameDocMark(id,val);
        return;
      }
      if(e.target.closest('.br-dm-ren')){e.stopPropagation();return}
      const rmDoc=e.target.closest('[data-br-rm-doc]');
      if(rmDoc){e.stopPropagation();if(app.removeDocMark)app.removeDocMark(rmDoc.dataset.brRmDoc);return}
      const dm=e.target.closest('[data-br-docmark]');
      if(dm){e.stopPropagation();closeBranchesPop();if(app.goToMark)app.goToMark(dm.dataset.brDocmark);return}
      const jr=e.target.closest('[data-br-jump-tid]');
      if(jr){
        e.stopPropagation();
        const tid=jr.dataset.brJumpTid,mid=jr.dataset.brJumpMid,key=jr.dataset.brJumpKey;
        closeBranchesPop();
        if(!state.conv||!T(tid))return;
        if(state.conv.ui.view==='canvas'){
          focusCard(tid,mid);
          requestAnimationFrame(()=>{
            const card=document.querySelector(`#cv .cnode.exp[data-ctid="${CSS.escape(tid)}"]`);
            if(card)jumpToMark(card,mid,key);
          });
          return;
        }
        openThread(tid);
        state.conv.ui.collapsed=state.conv.ui.collapsed.filter(id=>id!==tid);
        invalidate('panes');revealPane(tid);
        requestAnimationFrame(()=>{
          const pe=paneEls.get(tid);
          if(pe)jumpToMark(pe,mid,key);
        });
      }
    });
  }
  pal.addEventListener('click',e=>{if(e.target===pal)closeBranchesPop()});
  inp.addEventListener('input',()=>{brPalIdx=0;renderBranchesPop(false)});
  document.addEventListener('keydown',e=>{
    if((e.metaKey||e.ctrlKey)&&e.shiftKey&&!e.altKey&&e.key.toLowerCase()==='k'){
      e.preventDefault();
      if(pal.classList.contains('show'))closeBranchesPop();else openBranchesPop();
      return;
    }
    if(!pal.classList.contains('show'))return;
    if(document.querySelector('.lightbox'))return;
    if(e.target&&e.target.closest&&e.target.closest('.dm-ren-in'))return;
    if(e.key==='Escape'){e.preventDefault();e.stopPropagation();closeBranchesPop();return}
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){
      const rows=brPalRows();if(!rows.length)return;
      e.preventDefault();e.stopPropagation();
      brPalIdx=(brPalIdx+(e.key==='ArrowDown'?1:-1)+rows.length)%rows.length;
      paintBrPalSel(true);
      return;
    }
    if(e.key==='Enter'){
      const rows=brPalRows();if(!rows.length||brPalIdx<0||brPalIdx>=rows.length)return;
      e.preventDefault();e.stopPropagation();
      rows[brPalIdx].click();
    }
  },true);
})();
function toggleTreeFold(id){const f=state.conv.ui.tfold||[];state.conv.ui.tfold=f.includes(id)?f.filter(x=>x!==id):[...f,id];renderMap();save()}
function treeAll(){
  if((state.conv.ui.tfold||[]).length){state.conv.ui.tfold=[]}
  else{
    // keep the top level visible: fold every thread that has branches, except the root
    const root=state.conv.doc?'doc':'main';const ids=[root,...descendants(root)];
    state.conv.ui.tfold=ids.filter(id=>id!==root&&kidsOf(id).length);
    if(!state.conv.ui.tfold.length&&kidsOf(root).length)state.conv.ui.tfold=[root];
  }
  renderMap();save();
}
function metaOf(c){
  const st=convPreviewStats(c);
  return {dropCards:!!c.dropCards,id:c.id,title:c.title,updated:c.updated,created:c.created,pinned:!!c.pinned,marked:!!c.marked,archived:!!c.archived,trashed:c.trashed||0,folder:c.folder||'',system:typeof c.system==='string'?c.system:'',doc:!!c.doc,docName:c.doc?c.doc.name||'':'',asset:(c.doc&&c.doc.assetId)||'',
    pins:extractConvPins(c),
    marks:extractConvMarks(c),
    msgCount:st.msgCount,branchCount:st.branchCount,wikiPages:st.wikiPages,model:st.model,snippet:st.snippet};
}
let convFilt='all';try{convFilt=localStorage.getItem('digress:cfilt')||'all'}catch(e){}
let archOpen=false;try{archOpen=localStorage.getItem('sq:arch')==='1'}catch(e){}
let convListSig='';
function renderConvList(){
  if(convRenaming){convRenaming.later=true;return}   // don't rebuild the row being renamed out from under the reader
  const items=state.convList.map(c=>state.conv&&c.id===state.conv.id?metaOf(state.conv):c);
  if(state.conv&&!items.find(c=>c.id===state.conv.id))items.unshift(metaOf(state.conv));
  // every save lands here; rebuild only when something shown changed, so rows don't vanish from under the pointer
  // All · Docs · Chats: only once there's a document conversation to tell apart (pinned ones always show)
  const anyDoc=items.some(c=>c.doc),filt=anyDoc?convFilt:'all';
  const fb=$('#cFilt');fb.classList.toggle('show',anyDoc);fb.querySelectorAll('button').forEach(b=>b.classList.toggle('on',b.dataset.cf===filt));
  const shown=c=>filt==='all'||(filt==='doc')===!!c.doc||(state.conv&&c.id===state.conv.id);   // the open one always shows
  // flashcards per conversation: a badge (due count) and, on hover, a button that opens just its cards
  const kc={},now=Date.now();for(const k of app.CARDS.values()){if(k.status==='suspended')continue;const e=kc[k.conv]||(kc[k.conv]={n:0,due:0,inbox:0});e.n++;if(inInbox(k))e.inbox++;else if((k.due||0)<=now&&!k.fix)e.due++}
  const sig=JSON.stringify([state.conv&&state.conv.id,archOpen,trashOpen,filt,kc,new Date().toDateString(),items.map(c=>[c.id,c.title,c.pinned,c.marked,c.archived,c.trashed,c.dropCards,c.doc,c.pins,c.marks,c.folder]),[...folderFolded]]);
  if(sig===convListSig&&$('#clist').childElementCount+$('#plist').childElementCount+$('#flist').childElementCount+$('#alist').childElementCount+$('#xlist').childElementCount)return;
  // two conversations with the same name (say, two on one document) are told apart by the day they started
  const names={};for(const c of items)if(!c.trashed){const n=c.title||'New conversation';names[n]=(names[n]||0)+1}
  convListSig=sig;
  const row=(c,extra)=>{
    const uncached=!!(io.offline&&io.store&&io.store.isCached&&!io.store.isCached(c.id));
    const d=document.createElement('div');d.className='citem'+(state.conv&&c.id===state.conv.id?' cur':'')+(uncached?' uncached':'');d.dataset.conv=c.id;if(uncached)d.title='Not cached offline yet';
    const k=kc[c.id],kt=k&&`Flashcards from this conversation: ${k.due?k.due+' due':'none due'}${k.inbox?`, ${k.inbox} in the inbox`:''}`;
    // A real tap target keeps touch WebKit from redirecting title taps to a nearby fold button.
    d.innerHTML=`${c.doc?`<span class="docico" style="color:var(--faint)">${ic('doc').replace('class="i"','class="i" style="width:13px;height:13px"')}</span>`:''}<button type="button" class="t"></button>${extra||''}`+
      (c.marked&&!c.archived?`<span class="mmark" title="Marked (Library → Marked)">${ic('mark')}</span>`:'')+
      (k?`<span class="cbadge${k.due?' due':''}" title="${esc(kt)}">${ic('cards')}${k.due||''}</span>`:'')+`<span class="acts">`+
      (k?`<button class="ib${k.due?' kdue':''}" data-cardsconv="${esc(c.id)}" title="${esc(kt+'. Click to review them.')}">${ic('cards')}</button>`:'')+
      (c.archived?'':`<button class="ib${c.pinned?' pinned':''}" data-pinconv="${esc(c.id)}" title="${c.pinned?'Unpin':'Pin to the top of the sidebar'}">${ic('pin')}</button>`)+
      (c.archived||(state.conv&&c.id===state.conv.id&&isBlank(state.conv))?'':`<button class="ib" data-folderconv="${esc(c.id)}" title="${esc(c.folder?`Move to…: in “${c.folder}” now; another folder, out of it, mark, or archive`:'Move to…: a folder, a new one, mark, or archive')}">${ic('folder')}</button>`)+
      `<button class="ib" data-expconv="${esc(c.id)}" title="Export: a .digress file to share or keep, Markdown, or flashcards for Anki">${ic('download')}</button>`+
      (c.archived?`<button class="ib" data-archconv="${esc(c.id)}" title="Move back to your conversations">${ic('archive')}</button>`:'')+
      `<button class="ib dz" data-del="${esc(c.id)}" title="Move to the trash (deleted for good after ${TRASH_DAYS} days; restore it from Trash before then)">${ic('trash')}</button></span>`;
    const tt=d.querySelector('.t');tt.textContent=c.title||'New conversation';d.dataset.tip=tt.textContent;d.dataset.clip='';
    const ft=d.querySelector('.ftag');if(ft){ft.innerHTML=ic('folder')+'<span></span>';ft.lastChild.textContent=c.folder;ft.title='In the folder “'+c.folder+'”';d.dataset.tip+=' · in '+c.folder}
    if(names[tt.textContent]>1&&c.created){const sm=document.createElement('small');sm.className='cday';sm.textContent=' · '+dayLabel(c.created);tt.appendChild(sm);d.dataset.tip+=' · started '+dayLabel(c.created)}
    return d;
  };
  const trash=items.filter(c=>c.trashed).sort((a,b)=>b.trashed-a.trashed),active=items.filter(c=>!c.archived&&!c.trashed),arch=items.filter(c=>c.archived&&!c.trashed);
  // pinned: whole conversations, each with its own pinned branches nested underneath in tree order,
  // then a clear divider and pinned branches of unpinned conversations grouped under a muted parent header.
  const pl=$('#plist');pl.replaceChildren();
  const makeDepthOf=(pins)=>{
    const byId=new Map((pins||[]).map(b=>[b.tid,b]));
    return (b)=>{
      let d=0,cur=b,guard=0;
      while(cur&&cur.pa&&byId.has(cur.pa)&&guard++<8){d++;cur=byId.get(cur.pa)}
      return Math.min(d,2);
    };
  };
  const pinRow=(c,b,depth,loose)=>{
    const d=document.createElement('div');
    const via=b.pt&&b.p!==b.pa?b.pt:'';
    d.className='citem pb psub'+(loose?' ploose':'')+(via?' has-via':'');
    d.dataset.pinb=c.id+'|'+b.tid;
    d.style.setProperty('--c',PALETTE[(b.ci||0)%PALETTE.length]);
    if(depth>0)d.style.setProperty('--pd',String(depth));
    if(via){
      d.innerHTML=`<span class="bd"></span><span class="pb-body"><span class="t"></span><span class="pb-via">↳ <span class="pb-vt"></span></span></span><span class="acts"><button class="ib pinned" data-unpinb="${esc(c.id+'|'+b.tid)}" title="Unpin this branch">${ic('pin')}</button></span>`;
      d.querySelector('.t').textContent=b.title;
      d.querySelector('.pb-vt').textContent=via;
    }else{
      d.innerHTML=`<span class="bd"></span><span class="t"></span><span class="acts"><button class="ib pinned" data-unpinb="${esc(c.id+'|'+b.tid)}" title="Unpin this branch">${ic('pin')}</button></span>`;
      d.querySelector('.t').textContent=b.title;
    }
    d.dataset.tip=b.title+(b.pt?' · from '+b.pt:'')+' · '+(c.title||'New conversation');d.dataset.clip='';
    return d;
  };
  const pinnedConvs=active.filter(c=>c.pinned);
  for(const c of pinnedConvs){
    pl.appendChild(row(c,`<span class="pmark" title="Pinned">${ic('pin')}</span>`));
    const depthOf=makeDepthOf(c.pins);
    for(const b of (c.pins||[]))pl.appendChild(pinRow(c,b,depthOf(b),false));
  }
  const looseGroups=active.filter(c=>!c.pinned&&c.pins&&c.pins.length);
  if(looseGroups.length){
    const sep=document.createElement('div');sep.className='psep';sep.setAttribute('aria-hidden','true');
    sep.innerHTML='<span>Pinned branches</span>';
    pl.appendChild(sep);
    for(const c of looseGroups){
      const grp=document.createElement('div');
      grp.className='pgrp';
      grp.dataset.pgrp=c.id;
      const hd=document.createElement('button');
      hd.type='button';
      hd.className='pgrp-hd'+(state.conv&&c.id===state.conv.id?' cur':'');
      hd.dataset.pgrpConv=c.id;
      hd.innerHTML=`<span class="pgrp-ico">${ic(c.doc?'doc':'branch')}</span><span class="pgrp-t"></span>`;
      hd.querySelector('.pgrp-t').textContent=c.title||'New conversation';
      hd.title=`Open “${c.title||'New conversation'}” (only its branches below are pinned)`;
      grp.appendChild(hd);
      const body=document.createElement('div');
      body.className='pgrp-body';
      const depthOf=makeDepthOf(c.pins);
      for(const b of c.pins)body.appendChild(pinRow(c,b,depthOf(b),true));
      grp.appendChild(body);
      pl.appendChild(grp);
    }
  }
  $('#pinWrap').style.display=pl.children.length?'':'none';
  // folders: every conversation filed in one (pinned ones too: a folder shows all of its own), by name
  const fl=$('#flist');fl.replaceChildren();const byF=new Map();
  for(const c of active)if(c.folder&&shown(c)){if(!byF.has(c.folder))byF.set(c.folder,[]);byF.get(c.folder).push(c)}
  for(const name of folderNames(active)){const cs=byF.get(name);if(!cs)continue;
    const g=document.createElement('div');g.className='fgrp'+(folderFolded.has(name)?' ffolded':'');g.dataset.folder=name;
    const fSet=folderHasSettings(name),fTip=folderSettingsTip(name);
    g.innerHTML=`<div class="citem fhd" data-ftog title="Fold or unfold this folder"><span class="chev">${$('#archToggle .chev').innerHTML}</span><span class="fic">${ic('folder')}</span><span class="t"></span>${fSet?`<span class="fpmark" title="${esc(fTip)}">${ic('tune')}</span>`:''}<span class="fcount">${cs.length}</span><span class="acts"><button class="ib" data-fchat title="New chat in this folder${folderPrompt(name)?', starting with its prompt':''}">${ic('plus')}</button><button class="ib" data-fadd title="Add documents (PDF, Markdown, text) to this folder">${ic('doc')}</button><button class="ib${fSet?' on':''}" data-fprompt title="${esc(fSet?fTip:'Folder settings: background, folder sources, and prompt for new chats')}">${ic('tune')}</button><button class="ib" data-fren title="Rename this folder">${ic('edit')}</button><button class="ib dz" data-fdrop title="Remove this folder: its conversations go back to the list (nothing is deleted)">${ic('x')}</button></span></div><div class="fbody"></div>`;
    g.querySelector('.t').textContent=name;g.querySelector('.fhd').setAttribute('aria-expanded',String(!folderFolded.has(name)));
    const body=g.querySelector('.fbody');for(const c of cs)body.appendChild(row(c,c.pinned?`<span class="pmark" title="Pinned">${ic('pin')}</span>`:''));
    fl.appendChild(g);
  }
  const el=$('#clist');el.replaceChildren();
  for(const c of active.filter(c=>!c.pinned&&shown(c)))el.appendChild(row(c,c.folder?'<span class="ftag"></span>':''));
  // when another conversation opens, bring its row into view inside the global sidebar scroll zone
  if(state.conv&&listCur!==state.conv.id){listCur=state.conv.id;requestAnimationFrame(()=>{
    const sg=$('#sideGlobal');if(!sg)return;
    const r=[el,pl,fl].map(l=>l.querySelector('.citem.cur')).find(x=>x&&x.getClientRects().length);
    if(!r)return;
    const sr=sg.getBoundingClientRect(),rr=r.getBoundingClientRect();
    if(rr.top<sr.top+28||rr.bottom>sr.bottom-4){
      sg.scrollTop+=rr.top-sr.top-sg.clientHeight/3;
    }
  })}
  if(!el.children.length)el.innerHTML=`<div class="citem" style="cursor:default;color:var(--faint)">${filt==='doc'?'No document conversations':filt==='chat'?'No chats without a document':'No other conversations'}</div>`;
  const al=$('#alist');al.replaceChildren();arch.filter(shown).forEach(c=>al.appendChild(row(c)));
  $('#archWrap').style.display=arch.length?'':'none';$('#archLbl').textContent=`Archive · ${arch.length}`;
  $('#archToggle').classList.toggle('open',archOpen);al.classList.toggle('show',archOpen);
  // the trash: restore, or delete for good now; on its own after TRASH_DAYS
  const xl=$('#xlist');xl.replaceChildren();
  for(const c of trash){
    const uncached=!!(io.offline&&io.store&&io.store.isCached&&!io.store.isCached(c.id));
    const d=document.createElement('div');d.className='citem'+(state.conv&&c.id===state.conv.id?' cur':'')+(uncached?' uncached':'');d.dataset.conv=c.id;if(uncached)d.title='Not cached offline yet';
    const left=trashLeft(c),when=left<=1?'goes today':`${left} days left`;
    d.innerHTML=`<span class="t"></span><span class="xleft">${when}</span><span class="acts"><button class="ib" data-restore="${esc(c.id)}" title="Restore: move back to your conversations">${ic('back')}</button><button class="ib dz" data-delnow="${esc(c.id)}" title="Delete for good now">${ic('trash')}</button></span>`;
    d.querySelector('.t').textContent=c.title||'New conversation';const df=docFate(c.id);d.dataset.tip=(c.title||'New conversation')+` · in the trash, deleted for good ${left<=1?'today':'in '+left+' days'}`+(df&&!df.shared?`, with its document “${df.name}”`:'')+(c.dropCards?`, and its flashcards`:'');d.dataset.clip='';
    xl.appendChild(d);
  }
  $('#trashWrap').style.display=trash.length?'':'none';$('#trashLbl').textContent=`Trash · ${trash.length}`;
  $('#trashToggle').classList.toggle('open',trashOpen);xl.classList.toggle('show',trashOpen);
  if(app.syncLibraryUI)app.syncLibraryUI();
}
var listCur=null;   // var: renderConvList may run before this line
/* Folders: state.conv.folder is a name (one per conversation, no nesting). A folder exists while something is in it,
   archived and trashed ones included (restoring one puts it back where it was). Which folders are folded is per device. */
var folderFolded=new Set();try{folderFolded=new Set(JSON.parse(localStorage.getItem('digress:ffold')||'[]'))}catch(e){}
const folderNames=(items)=>[...new Set(items.filter(c=>c.folder&&!c.trashed).map(c=>c.folder))].sort((a,b)=>a.localeCompare(b,undefined,{sensitivity:'base',numeric:true}));
// the folders the sidebar shows (one whose conversations are all archived isn't offered); a name that differs only in case is the same folder
const shownFolders=()=>folderNames(allConvMeta().filter(c=>!c.archived));
const sameFolder=(f,except)=>f&&folderNames(allConvMeta()).find(n=>n!==except&&n.toLowerCase()===f.toLowerCase())||f;
const allConvMeta=()=>{const items=state.convList.map(c=>state.conv&&c.id===state.conv.id?metaOf(state.conv):c);if(state.conv&&!isBlank(state.conv)&&!items.find(c=>c.id===state.conv.id))items.unshift(metaOf(state.conv));return items};
function toggleFolder(name){folderFolded.has(name)?folderFolded.delete(name):folderFolded.add(name);try{localStorage.setItem('digress:ffold',JSON.stringify([...folderFolded]))}catch(e){}renderConvList()}
const cleanFolder=(n)=>String(n||'').replace(/\s+/g,' ').trim().slice(0,60);
async function setFolder(id,name){const f=sameFolder(cleanFolder(name));await setConvFlag(id,{folder:f});
  if(f&&folderFolded.has(f))toggleFolder(f);   // filing into a folded one opens it, so you see where it went
  setStatus(f?`Moved to “${f}”`:'Taken out of its folder');if(f)offerFolderPrompt(f,[id])}
// rename or remove a folder: every conversation in it (archived and trashed too, so none is left behind in the old name)
/* Folder settings live in CUSTOM.prompts:
   - folders: {name: text} — prompt copied into new chats as their own system prompt (never linked afterwards).
   - folderMeta: {name: {preamble?: text, sources?: boolean}} — linked background added after the tutor prompt for
     every chat in the folder, and whether chats here can search/read the folder's other chats and documents. */
const folderPrompts=()=>((CUSTOM.prompts&&CUSTOM.prompts.folders)||{});
const folderPrompt=(f)=>{const m=folderPrompts(),k=f&&Object.keys(m).find(n=>n.toLowerCase()===f.toLowerCase());return k?m[k]:''};
const folderMetas=()=>((CUSTOM.prompts&&CUSTOM.prompts.folderMeta)||{});
const folderMetaFor=(f)=>{const m=folderMetas(),k=f&&Object.keys(m).find(n=>n.toLowerCase()===f.toLowerCase());const v=k&&m[k]&&typeof m[k]==='object'?m[k]:{};return {preamble:typeof v.preamble==='string'?v.preamble:'',sources:!!v.sources}};
const folderHasSettings=(f)=>{const fm=folderMetaFor(f);return !!(folderPrompt(f).trim()||fm.preamble.trim()||fm.sources)};
const folderSettingsTip=(f)=>{const fm=folderMetaFor(f),p=[];if(fm.preamble.trim())p.push('shared background');if(fm.sources)p.push('folder sources on');if(folderPrompt(f).trim())p.push('prompt for new chats');return p.length?`Folder settings: ${p.join(', ')}`:'Folder settings'};
async function setFolderSettings(f,{prompt,preamble,sources},from){
  const fm={...folderPrompts()},mm={...folderMetas()};
  const del=(obj)=>{for(const k of Object.keys(obj))if(k.toLowerCase()===f.toLowerCase()||(from&&k.toLowerCase()===from.toLowerCase()))delete obj[k]};
  if(prompt!==undefined){del(fm);const v=String(prompt||'').trim();if(v)fm[f]=v}
  if(preamble!==undefined||sources!==undefined){
    const cur=folderMetaFor(from||f);del(mm);
    const p=preamble!==undefined?String(preamble||'').trim():cur.preamble.trim();
    const s=sources!==undefined?!!sources:!!cur.sources;
    const rec={};if(p)rec.preamble=p;if(s)rec.sources=true;
    if(Object.keys(rec).length)mm[f]=rec;
  }
  const patch={};
  if(prompt!==undefined)patch.folders=Object.keys(fm).length?fm:null;
  if(preamble!==undefined||sources!==undefined)patch.folderMeta=Object.keys(mm).length?mm:null;
  await savePrompts(patch);
}
const convSys=(id)=>{const c=state.conv&&state.conv.id===id?state.conv:state.convList.find(x=>x.id===id);return ((c&&typeof c.system==='string'&&c.system.trim())||defaultSys()).trim()};
// conversations just moved into a folder with a prompt: switch to it? Keeping theirs is the default (Cancel, Esc)
function offerFolderPrompt(f,ids){const p=folderPrompt(f).trim();if(!p)return;
  const differ=ids.filter(id=>convSys(id)!==p);if(!differ.length)return;
  const n=differ.length,one=n===1;
  askConfirm('Use the folder’s prompt?',`<p class="ppnote"><b>${esc(f)}</b> has its own system prompt for new chats. ${one?'This conversation has a different one':`${n} of these conversations have a different one`}. Switch ${one?'it':'them'} to the folder’s from the next reply, or keep what ${one?'it has':'they have'}?</p><details class="fpview"><summary>The folder’s prompt</summary><pre></pre></details>`,
    async()=>{for(const id of differ){if(state.conv&&state.conv.id===id){setConvSystem(p);continue}await setConvFlag(id,{system:p===defaultSys().trim()?'':p})}
      setStatus(one?'It uses the folder’s prompt now':`${n} conversations use the folder’s prompt now`)},
    {ok:'Use the folder’s',cancel:one?'Keep its own':'Keep their own',kind:'primary'});
  $('#mBody .fpview pre').textContent=p}
function editFolderPrompt(f){
  const cur=folderPrompt(f),meta=folderMetaFor(f),PRE_WARN=4000;
  askConfirm(`Folder settings · “${f}”`,
    `<label class="fplbl" for="fPreEd">Background for every chat in this folder</label>`+
    `<p class="ppnote">Added after the tutor’s prompt for every conversation here, linked live: editing it updates every chat in this folder from its next reply. Keep it short — instructions and context, not reference documents.</p>`+
    `<textarea class="pptext" id="fPreEd" rows="6" spellcheck="false" placeholder="e.g. Studying for the MCAT cardio unit; I know basic physics and chemistry."></textarea>`+
    `<p class="fpre-warn" id="fPreWarn" hidden></p>`+
    `<label class="fsrc-row"><input type="checkbox" id="fSrcOn"><span><b>Let chats reference other chats and documents in this folder</b><small>Gives the model read-only tools to list, search, and read passages from sibling chats and documents here, with clickable citations.</small></span></label>`+
    `<details class="fpadv"${cur?' open':''}><summary>Advanced: prompt for new chats${cur?' (set)':''}</summary>`+
    `<p class="ppnote">Replaces the tutor’s system prompt for new chats started in this folder (copied into each new chat; conversations already here keep theirs). Leave empty to use your default.</p>`+
    `<textarea class="pptext" id="fSysEd" rows="8" spellcheck="false"></textarea></details>`,
    async()=>{
      const pre=$('#fPreEd').value.trim(),src=!!$('#fSrcOn').checked,v=$('#fSysEd').value.trim();
      try{await setFolderSettings(f,{prompt:v,preamble:pre,sources:src})}catch(e){toast(e.message||'It couldn’t be saved.');return}
      convListSig='';renderConvList();
      setStatus(pre||src||v?'Folder settings saved':'Folder settings cleared');
    },
    {ok:'Save',kind:'primary',wide:true,focus:cur&&!meta.preamble?'#fSysEd':'#fPreEd'});
  const preEl=$('#fPreEd'),warnEl=$('#fPreWarn'),srcEl=$('#fSrcOn'),ta=$('#fSysEd');
  preEl.value=meta.preamble;srcEl.checked=meta.sources;ta.value=cur;ta.placeholder=defaultSys();
  const checkWarn=()=>{const n=preEl.value.trim().length;warnEl.hidden=n<=PRE_WARN;if(n>PRE_WARN)warnEl.textContent=`This background is ${n.toLocaleString()} characters — it’s sent with every question in this folder. Consider keeping it brief and putting reference material in documents instead.`};
  preEl.addEventListener('input',checkWarn);checkWarn();
}
function pickFilesForFolder(f){
  let inp=$('#folderFilePick');
  if(!inp){inp=document.createElement('input');inp.type='file';inp.id='folderFilePick';inp.multiple=true;inp.accept='.pdf,.md,.markdown,.txt,application/pdf,text/markdown,text/plain';inp.hidden=true;document.body.appendChild(inp)}
  inp.value='';
  inp.onchange=()=>{const files=[...(inp.files||[])];if(files.length)app.addFilesToFolder(f,files)};
  inp.click();
}
(()=>{
  const fl=$('#flist');if(!fl)return;
  fl.addEventListener('dragover',e=>{const g=e.target.closest('.fgrp');if(!g||!e.dataTransfer||![...e.dataTransfer.types].includes('Files'))return;e.preventDefault();e.stopPropagation();g.classList.add('fdrop')});
  fl.addEventListener('dragleave',e=>{const g=e.target.closest('.fgrp');if(g&&!g.contains(e.relatedTarget))g.classList.remove('fdrop')});
  fl.addEventListener('drop',e=>{const g=e.target.closest('.fgrp');if(!g||!e.dataTransfer||!e.dataTransfer.files||!e.dataTransfer.files.length)return;e.preventDefault();e.stopPropagation();g.classList.remove('fdrop');app.addFilesToFolder(g.dataset.folder,e.dataTransfer.files)});
})();
async function newChatIn(f){if(!await leaveOk())return;if(app.clearNavHistory)app.clearNavHistory();else{app.BACK.length=0;renderBack()}
  const c=newConv();c.folder=f;const p=folderPrompt(f).trim();if(p&&p!==defaultSys().trim())c.system=p;
  if(folderFolded.has(f)){folderFolded.delete(f);try{localStorage.setItem('digress:ffold',JSON.stringify([...folderFolded]))}catch(e){}}
  setConv(c);if(!isBlank(c))save();   // with a prompt of its own it's kept from the start, like one given a prompt by hand
  if(innerWidth<760)$('#app').classList.remove('sideopen');
  setTimeout(()=>{if(!$('#pal').classList.contains('show'))paneEls.get('main').querySelector('textarea').focus({preventScroll:true})},30)}
async function refileFolder(from,to){const ids=allConvMeta().filter(c=>c.folder===from).map(c=>c.id);
  const fp=folderPrompt(from),fm=folderMetaFor(from),hasMeta=!!(fm.preamble.trim()||fm.sources);
  if(fp||hasMeta||to)try{
    if(to){
      const toMeta=folderMetaFor(to),toHasMeta=!!(toMeta.preamble.trim()||toMeta.sources);
      const nextP=fp&&!folderPrompt(to)?fp:undefined;
      const nextPre=hasMeta&&!toHasMeta?fm.preamble:undefined;
      const nextSrc=hasMeta&&!toHasMeta?fm.sources:undefined;
      if(nextP!==undefined||nextPre!==undefined)await setFolderSettings(to,{prompt:nextP,preamble:nextPre,sources:nextSrc},from);
      if(fp&&nextP===undefined||hasMeta&&nextPre===undefined)await setFolderSettings(from,{prompt:fp&&nextP===undefined?'':undefined,preamble:hasMeta&&nextPre===undefined?'':undefined,sources:hasMeta&&nextPre===undefined?false:undefined});
    }else if(fp||hasMeta)await setFolderSettings(from,{prompt:fp?'':undefined,preamble:hasMeta?'':undefined,sources:hasMeta?false:undefined});
  }catch(e){console.warn(e)}
  const wasFolded=folderFolded.has(from);folderFolded.delete(from);if(to&&wasFolded)folderFolded.add(to);try{localStorage.setItem('digress:ffold',JSON.stringify([...folderFolded]))}catch(e){}
  for(const id of ids)await setConvFlag(id,{folder:to||''});return ids.length}
function renameFolder(g){const name=g.dataset.folder,hd=g.querySelector('.fhd'),t=hd.querySelector('.t');
  const inp=document.createElement('input');inp.className='fren';inp.value=name;inp.setAttribute('aria-label','Folder name');t.replaceWith(inp);inp.focus();inp.select();
  convRenaming={later:false};let done=false;
  const end=async(ok)=>{if(done)return;done=true;convRenaming=null;const to=cleanFolder(inp.value);
    const into=sameFolder(to,name);   // renamed onto another folder's name, in any case: the two become one
    if(ok&&into&&into!==name){await refileFolder(name,into);setStatus(into===to?`Renamed to “${into}”`:`Joined “${into}”`)}convListSig='';renderConvList()};
  inp.onkeydown=e=>{e.stopPropagation();if(e.key==='Enter'){e.preventDefault();end(true)}else if(e.key==='Escape'){e.preventDefault();end(false)}};
  inp.onblur=()=>end(true);inp.onclick=e=>e.stopPropagation();inp.onpointerdown=e=>e.stopPropagation()}
function dropFolder(name){const n=allConvMeta().filter(c=>c.folder===name&&!c.trashed).length;
  const hasP=!!folderPrompt(name).trim(),fm=folderMetaFor(name),hasM=!!(fm.preamble.trim()||fm.sources);
  const extra=hasP?'; its prompt for new chats goes, and the conversations keep the prompts they have'+(hasM?' (its shared background and folder-source setting go too)':''):hasM?'; its folder settings go too':'';
  askConfirm('Remove this folder?',`<b>${esc(name)}</b> goes, and its ${n} conversation${n===1?'':'s'} go${n===1?'es':''} back to the list. Nothing is deleted${extra}.`,async()=>{await refileFolder(name,'');setStatus('Folder removed')},{ok:'Remove folder',kind:'primary'})}
// the menu from a row's folder button: the folders there are, a new one, or out of the one it's in
function openFolderMenu(btn,id){
  let menu=$('#folderMenu');if(!menu){menu=document.createElement('div');menu.className='thmenu';menu.id='folderMenu';menu.setAttribute('role','menu');document.body.appendChild(menu);
    document.addEventListener('pointerdown',e=>{if(menu.classList.contains('open')&&!menu.contains(e.target)&&!e.target.closest('[data-folderconv],[data-lfolder]'))menu.classList.remove('open')},true);
    menu.onclick=(e)=>{const b=e.target.closest('[data-fm]');if(!b)return;const cid=menu.dataset.cid,a=b.dataset.fm;menu.classList.remove('open');
      if(a==='new')newFolderDialog([cid]);else if(a==='out')setFolder(cid,'');else if(a==='mark'){const m=allConvMeta().find(c=>c.id===cid)||{};setConvFlag(cid,{marked:!m.marked});setStatus(m.marked?'Removed mark':'Marked (Library → Marked)')}else if(a==='arch')archiveConv(cid);else setFolder(cid,a.slice(2))}}
  if(menu.classList.contains('open')&&menu.dataset.cid===id){menu.classList.remove('open');return}
  const items=allConvMeta(),curObj=items.find(c=>c.id===id)||{},cur=curObj.folder||'',isMarked=!!curObj.marked;menu.dataset.cid=id;
  const names=shownFolders();
  menu.innerHTML=names.map(n=>`<button data-fm="f:${esc(n)}" class="${n===cur?'fmcur':''}" ${n===cur?'aria-current="true"':''}>${ic(n===cur?'check':'folder')}<span></span></button>`).join('')+
    `<button data-fm="new">${ic('plus')}New folder…</button><div class="fmsep"></div>`+(cur?`<button data-fm="out">${ic('x')}Take out of “<span></span>”</button>`:'')+
    `<button data-fm="mark" class="${isMarked?'fmcur':''}" title="Keep in Library → Marked for long-term reference">${ic('mark')}${isMarked?'Remove mark':'Mark conversation'}</button>`+
    `<button data-fm="arch" title="Out of the way, without deleting: it moves to Archive at the bottom of the sidebar">${ic('archive')}Archive</button>`;
  const spans=menu.querySelectorAll('button[data-fm^="f:"] span');names.forEach((n,i)=>spans[i].textContent=n);if(cur)menu.querySelector('[data-fm=out] span').textContent=cur;
  menu.classList.add('open');const r=btn.getBoundingClientRect();
  menu.style.left=Math.max(8,Math.min(innerWidth-menu.offsetWidth-8,r.left))+'px';
  menu.style.top=(r.bottom+4+menu.offsetHeight<=innerHeight-8?r.bottom+4:Math.max(8,r.top-4-menu.offsetHeight))+'px';
  menu.querySelector('button').focus();
}
function archiveConv(id){const m=state.convList.find(c=>c.id===id)||(state.conv.id===id?metaOf(state.conv):{});const a=!m.archived;setConvFlag(id,a?{archived:true,pinned:false}:{archived:false});setStatus(a?'Archived':'Moved back to conversations')}
/* New folder: a dialog, since a name typed into a menu was too cramped to read. A folder only exists while something is
   in it, so it asks for the name and what goes in (the conversation it was opened from is ticked already). */
function newFolderDialog(pre=[]){
  const items=allConvMeta().filter(c=>!c.trashed&&!c.archived),names=shownFolders(),has=(f)=>names.find(n=>n.toLowerCase()===f.toLowerCase());
  const order=[...items.filter(c=>pre.includes(c.id)),...items.filter(c=>!pre.includes(c.id))];
  askConfirm('New folder',`<input class="nfname" id="nfName" maxlength="60" autocomplete="off" spellcheck="false" placeholder="Name it: Statistics, Side projects…" aria-label="Folder name"><div class="nfhint" id="nfHint"></div>
    <div class="nfsub"><span>Put in it</span><span id="nfCount"></span></div><div class="nflist" id="nfList"></div>`,()=>{},{ok:'Create folder',kind:'primary',focus:'#nfName'});
  const list=$('#nfList');
  for(const c of order){const r=document.createElement('label');r.className='nfrow';r.innerHTML=`<input type="checkbox" value="${esc(c.id)}"${pre.includes(c.id)?' checked':''}><span></span>${c.folder?'<small></small>':''}`;
    r.querySelector('span').textContent=c.title||'New conversation';if(c.folder)r.querySelector('small').textContent=c.folder;list.appendChild(r)}
  if(!order.length)list.innerHTML='<div class="nfrow" style="cursor:default;color:var(--faint)">No conversations yet</div>';
  const nm=$('#nfName'),ok=$('#mOk');
  const picked=()=>[...list.querySelectorAll('input:checked')].map(x=>x.value);
  const upd=()=>{const f=cleanFolder(nm.value),n=picked().length;ok.disabled=!f||!n;
    $('#nfCount').textContent=n?`${n} chosen`:'';
    $('#nfHint').textContent=!f?'':has(f)?`There’s already a folder called “${has(f)}”: these join it.`:!n?'Choose at least one conversation: a folder holds something.':'';
    ok.textContent=f&&has(f)?'Add to folder':'Create folder'};
  nm.oninput=upd;list.onchange=upd;upd();
  nm.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();if(!ok.disabled)ok.click()}};
  state.modalOk=async()=>{const f=sameFolder(cleanFolder(nm.value)),ids=picked();if(!f||!ids.length)return;
    for(const cid of ids)await setConvFlag(cid,{folder:f});
    if(folderFolded.has(f))toggleFolder(f);const sf=app.sideFold;if(sf.folders){sf.folders=false;$('#foldWrap').classList.remove('folded');try{localStorage.setItem('sq:fold',JSON.stringify(sf))}catch(e){}}
    setStatus(`${ids.length===1?'Moved':ids.length+' conversations moved'} to “${f}”`);setTimeout(()=>offerFolderPrompt(f,ids),0)};   // after this dialog has closed
}
const closeFolderMenu=()=>{const m=$('#folderMenu');if(m&&m.classList.contains('open')){m.classList.remove('open');return true}return false};
const TRASH_DAYS=7;   // server.mjs TRASH_DAYS empties it
const trashLeft=c=>Math.max(1,Math.ceil((c.trashed+TRASH_DAYS*864e5-Date.now())/864e5));
const dayLabel=t=>{const d=new Date(t);return d.toLocaleDateString(undefined,{month:'short',day:'numeric',...(d.getFullYear()!==new Date().getFullYear()?{year:'numeric'}:{})})};
let convListLoaded=false;   // cardSource says nothing until the list is in
let trashOpen=false;try{trashOpen=localStorage.getItem('digress:trash')==='1'}catch(e){}
/* Deleting moves a conversation to the trash (shared: every device sees it there) for TRASH_DAYS; Restore brings it
   back. An empty conversation, or "Delete for good", is deleted at once (deleteConv). Its flashcards stay either way. */
// a conversation with nothing in it yet (no question, no document): never saved, so there's nothing to keep
const isBlank=(c)=>!!c&&!c.doc&&!(c.order.main||[]).length&&Object.keys(c.threads).length===1&&!c.system&&!(c.skills||[]).length&&!(c.floatWidgets&&c.floatWidgets.items&&Object.keys(c.floatWidgets.items).length);
// after the open conversation goes: the latest other one, else a fresh one
async function openNextAfter(id){state.dirty=false;const next=state.convList.find(c=>c.id!==id&&!c.trashed&&!c.archived);if(next)await openConv(next.id);else setConv(newConv())}
// put away an empty new conversation (✕ on its only pane, or Delete): saved, it's deleted; never saved, just dropped
async function discardBlank(){const id=state.conv.id;if(state.convList.some(c=>c.id===id)){await deleteConv(id);return}await openNextAfter(id);renderConvList()}
async function trashConv(id,o={}){
  const isOpen=state.conv&&state.conv.id===id;
  if(isOpen&&isBlank(state.conv)){discardBlank();return}
  const cards=[...app.CARDS.values()].filter(c=>c.conv===id);
  if(cards.length&&o.drop===undefined){
    const m=convInfo(id)||{};
    askConfirm('Move to the trash?',`<b>${esc(m.title||'This conversation')}</b> goes to the trash. Restore it within ${TRASH_DAYS} days and it’s all back; after that it’s deleted for good.`+cardsChoice(cards,'its')+
      `<div class="kdnote">Ticked, its flashcards leave your review now and are deleted with the conversation. Restore it and they’re back, as they were. Unticked, they stay in your review, but once the conversation is deleted they can’t take you back to where they came from.</div>`,
      ()=>trashConv(id,{drop:!!($('#kdDrop')||{}).checked}),{ok:'Move to trash'});
    return;
  }
  if(isOpen)for(const s of [...streaming.values()])stopReply(s);
  const df=docFate(id);   // before another conversation opens
  await setConvFlag(id,{trashed:Date.now(),pinned:false,dropCards:!!o.drop});
  if(o.drop)syncCardsUI();
  if(isOpen){await flushNow();const next=state.convList.find(c=>c.id!==id&&!c.trashed&&!c.archived);if(next)await openConv(next.id);else{state.dirty=false;setConv(newConv())}}
  toast(`Moved to the trash. It’s deleted for good in ${TRASH_DAYS} days${df&&!df.shared?`, with its document “${trunc(df.name,40)}”`:''}.`,{label:'Undo',fn:()=>restoreConv(id)});
}
// what deleting this conversation for good does to its document: the name, and whether another conversation
// (in the trash or not) still uses the same file, which then stays
function docFate(id){
  const m=(state.conv&&state.conv.id===id)?metaOf(state.conv):state.convList.find(c=>c.id===id);if(!m||!m.doc)return null;
  const shared=!!m.asset&&[...state.convList,...(state.conv?[metaOf(state.conv)]:[])].some(c=>c.id!==id&&c.asset===m.asset);
  return {name:m.docName||'its document',shared};
}
async function restoreConv(id){await setConvFlag(id,{trashed:0,dropCards:false});syncCardsUI();setStatus('Restored')}
/* Rename from the sidebar: double-click a conversation's title. Enter or clicking away keeps it, Esc cancels.
   The title is shared content: the open conversation saves (and merges) as usual, another is PATCHed. */
let convRenaming=null;
function renameInSide(row){
  const id=row.dataset.conv,title=row.querySelector('.t');if(!title||convRenaming)return;
  const m=state.convList.find(c=>c.id===id)||(state.conv&&state.conv.id===id?metaOf(state.conv):null);if(!m)return;
  const was=m.title||'';convRenaming={id};row.classList.add('renaming');
  // Editing needs a plain text host. renderConvList restores the button on finish or cancel.
  const t=document.createElement('span');t.className='t';title.replaceWith(t);
  t.contentEditable='plaintext-only';t.spellcheck=false;t.textContent=was;t.focus();document.getSelection().selectAllChildren(t);
  let done=false;
  const end=async keep=>{
    if(done)return;done=true;const v=t.textContent.replace(/\s+/g,' ').trim().slice(0,200);
    convRenaming=null;t.removeAttribute('contenteditable');row.classList.remove('renaming');
    if(keep&&v&&v!==was){
      if(state.conv&&state.conv.id===id){state.conv.title=v;state.conv.titleKept=true;delete state.conv.autoTitle;renderTitle();save()}
      else await setConvFlag(id,{title:v,titleKept:true});
    }
    if(!keep||!v||v===was)t.textContent=was||'New conversation';
    convListSig='';renderConvList();
  };
  t.addEventListener('keydown',e=>{e.stopPropagation();if(e.key==='Enter'){e.preventDefault();end(true)}else if(e.key==='Escape'){e.preventDefault();end(false)}});
  t.addEventListener('blur',()=>end(true),{once:true});
}
$('#side').addEventListener('dblclick',e=>{const r=e.target.closest('.citem[data-conv]');if(r&&!e.target.closest('.acts')){e.preventDefault();renameInSide(r)}});
async function setConvFlag(id,patch){
  await io.ready;
  const m=state.convList.find(c=>c.id===id);
  if(state.conv&&state.conv.id===id){
    const cur=state.conv;
    Object.assign(cur,patch);
    if(m)Object.assign(m,patch);
    renderConvList();app.syncConvMenus();
    save(cur);await flushNow(cur);
    return;
  }
  try{
    await io.store.update(id,patch);
  }catch(e){console.warn(e);toast('Couldn\'t update that conversation.');return}
  if(m)Object.assign(m,patch);
  renderConvList();app.syncConvMenus();
}
function toggleHidden(tid){
  const t=T(tid);if(!t||!t.parent)return;
  const c0=state.conv;
  t.hidden=!t.hidden;
  if(!t.hidden){
    delete t.hidden;
    if(!Object.values(c0.threads).some(x=>x.hidden))delete c0.ui.showHidden;
  }
  refreshAll();
  if(t.hidden){
    toast(`Hidden “${trunc(t.title||'branch',36)}”.`,{label:'Undo',fn:()=>{if(state.conv!==c0||!T(tid)||!T(tid).hidden)return;toggleHidden(tid)}});
    setStatus('Hidden from the tree and canvas (“Show hidden” brings it back)');
  }else{
    setStatus('Shown again');
  }
}
function unhideAll(){
  if(!state.conv)return;
  const c0=state.conv;
  const ids=Object.values(c0.threads).filter(t=>t.hidden).map(t=>t.id);
  if(!ids.length)return;
  for(const id of ids)delete c0.threads[id].hidden;
  delete c0.ui.showHidden;
  refreshAll();
  toast(`Shown ${ids.length} hidden branch${ids.length>1?'es':''}.`,{label:'Undo',fn:()=>{
    if(state.conv!==c0)return;
    for(const id of ids)if(T(id))T(id).hidden=true;
    refreshAll();
  }});
  setStatus('All hidden branches shown again');
}
// after something changes which branches show: every pane, the tree and the canvas
function refreshAll(){for(const id of state.conv.ui.open)if(id!=='doc'&&T(id)){renderPane(id);updateHeader(id)}if(state.conv.doc)updateHeader('doc');renderMap();if(state.conv.ui.view==='canvas')invalidate('canvas');save()}
function toggleBranchPin(tid){
  const t=T(tid);if(!t||!t.parent)return;
  t.pinned=!t.pinned;if(!t.pinned)delete t.pinned;
  updateHeader(tid);renderMap();renderConvList();save();
  setStatus(t.pinned?'Branch pinned':'Branch unpinned');
}
async function unpinRemoteBranch(cid,tid){
  if(state.conv&&state.conv.id===cid){toggleBranchPin(tid);return}
  try{
    let data=await io.store.get(cid);
    for(let tries=0;tries<3;tries++){
      if(!data||!data.threads||!data.threads[tid])return;
      if(!data.threads[tid].pinned)break;
      const baseRev=data.rev||0;
      const next={...data,threads:{...data.threads,[tid]:{...data.threads[tid]}}};
      delete next.threads[tid].pinned;
      delete next.ui;
      delete next.rev;
      if(io.store.save){
        const r=await io.store.save(cid,next,baseRev||null);
        if(r&&r.rev)break;
        if(r&&r.deleted)return;
        if(r&&r.current&&tries<2){data=r.current;continue}
        throw new Error('conflict');
      }
      await io.store.update(cid,{threads:next.threads});
      break;
    }
  }catch(e){toast('Couldn\'t unpin it.');return}
  const m=state.convList.find(c=>c.id===cid);if(m)m.pins=(m.pins||[]).filter(p=>p.tid!==tid);renderConvList();
}
async function openPinnedBranch(cid,tid){
  markBack();
  if(!state.conv||state.conv.id!==cid)await openConv(cid);
  if(!state.conv||state.conv.id!==cid||!T(tid)){toast('That branch no longer exists.');return}
  if(state.conv.ui.view==='canvas'){focusCard(tid);return}
  openThread(tid);state.conv.ui.collapsed=state.conv.ui.collapsed.filter(x=>x!==tid);invalidate('panes');revealPane(tid);
}
async function openSavedMark(cid,mark){
  if(!cid||!mark)return;
  if(mark.kind==='branch'){await openPinnedBranch(cid,mark.tid);return}
  markBack();
  if(!state.conv||state.conv.id!==cid)await openConv(cid);
  if(!state.conv||state.conv.id!==cid){toast('That conversation could not be opened.');return}
  if(mark.kind==='doc'){
    if(!state.conv.doc){toast('That document mark is no longer available.');return}
    if(app.goToMark)app.goToMark(mark.key);
    return;
  }
  const tid=mark.tid;
  if(!tid||!T(tid)){toast('That branch no longer exists.');return}
  if(state.conv.ui.view==='canvas'){
    focusCard(tid,mark.mid);
    requestAnimationFrame(()=>{
      const card=document.querySelector(`#cv .cnode.exp[data-ctid="${CSS.escape(tid)}"]`);
      if(card&&mark.mid)jumpToMark(card,mark.mid,mark.key);
    });
    return;
  }
  openThread(tid);
  state.conv.ui.collapsed=state.conv.ui.collapsed.filter(x=>x!==tid);
  invalidate('panes');revealPane(tid);
  requestAnimationFrame(()=>{
    const pe=paneEls.get(tid);
    if(pe&&mark.mid)jumpToMark(pe,mark.mid,mark.key);
  });
}


  return {
    renderTitle, brCount, get brPop() { return brPop; }, closeBrList, toggleBrList, openBranchesPop, closeBranchesPop, updateBrPalFoot, syncBranchesBtn, renderMap, toggleTreeFold, treeAll, toggleBranchSort, toggleBranchDir, metaOf, get convFilt() { return convFilt; }, set convFilt(v) { convFilt = v; }, get archOpen() { return archOpen; }, set archOpen(v) { archOpen = v; }, get convListSig() { return convListSig; }, set convListSig(v) { convListSig = v; }, renderConvList, toggleFolder, folderPrompt, folderMetaFor, folderHasSettings, editFolderPrompt, pickFilesForFolder, newChatIn, refileFolder, renameFolder, dropFolder, openFolderMenu, archiveConv, newFolderDialog, closeFolderMenu, trashLeft, get convListLoaded() { return convListLoaded; }, set convListLoaded(v) { convListLoaded = v; }, get trashOpen() { return trashOpen; }, set trashOpen(v) { trashOpen = v; }, isBlank, openNextAfter, discardBlank, trashConv, docFate, restoreConv, setConvFlag, toggleHidden, unhideAll, refreshAll, toggleBranchPin, unpinRemoteBranch, openPinnedBranch, openSavedMark,
  };
}
