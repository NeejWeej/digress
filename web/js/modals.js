// Modals & secondary panels: Activity, Prompts & skills, Export/Import/Share, and Connections/Model picker.
import { hostedParts, sealSnapshot, openSnapshot } from './hosted-share.js';
import { DAY, fsrsNext } from './fsrs.js';
import { esc, trunc, plain, sigOf, stripCiteQuotes, extractConvLinks } from './text.js';
import {
  formatBytes, FILE_MAX_DECODED, SHARE_MAX_LEN, gunzipBytesCapped, encodeSharePayload, decodeSharePayload,
  buildShareUrl, parseShareHash, shareSizeStatus, sliceBranch, cardInScope, remapConvIds,
  normalizePageIndex, parseInlineImageDataUrl,
  promoteBranchToConv, graftBranchIntoConv, remapCardForMove,
  guessDocAndQuestion, extractMsgToDocConv,
  deterministicRemapConvIds, canonicalConvForSync, convSyncHash,
  preserveLocalDocOnUpdate, applyPersonalFields, mergeSharedUpdate, isCardDuplicate,
} from './share.js';
import { okOrThrow } from './connectors.js';
import {
  state, app, io, settings, CUSTOM, paneEls, streaming, isDesc, EFFORTS, effortLabel,
  defaultSys, sysPrompt, fullSys, quickList, convSkills, skillsPrompt, folderPreamble, folderSources,
  modelLabel, $, ic, rid, T, newConv, } from './state.js';
import { blobB64, storeImages } from './media.js';
import { copyText } from './render.js';
import { invalidate } from './redraw.js';

export function createModals() {
  const mSel = $('#mSel'), eSel = $('#eSel');
  const applyCam = (...a) => app.applyCam(...a);
  const askConfirm = (...a) => app.askConfirm(...a);
  const buildContext = (...a) => app.buildContext(...a);
  const cacheDocBlob = (...a) => app.cacheDocBlob(...a);
  const closeThemes = (...a) => app.closeThemes(...a);
  const contentOf = (...a) => app.contentOf(...a);
  const deleteBranch = (...a) => app.deleteBranch(...a);
  const docPagesLabel = (...a) => app.docPagesLabel(...a);
  const fillModelPicker = (...a) => app.fillModelPicker(...a);
  const fillPopChips = (...a) => app.fillPopChips(...a);
  const flushNow = (...a) => app.flushNow(...a);
  const focusCard = (...a) => app.focusCard(...a);
  const idxWrite = (...a) => app.idxWrite(...a);
  const leaveOk = (...a) => app.leaveOk(...a);
  const loadCards = (...a) => app.loadCards(...a);
  const loadList = (...a) => app.loadList(...a);
  const modelTier = (...a) => app.modelTier(...a);
  const openCards = (...a) => app.openCards(...a);
  const openConv = (...a) => app.openConv(...a);
  const openThread = (...a) => app.openThread(...a);
  const openWikiPane = (...a) => app.openWikiPane(...a);
  const pickerTid = (...a) => app.pickerTid(...a);
  const placeDocked = (...a) => app.placeDocked(...a);
  const putCard = (...a) => app.putCard(...a);
  const renderBack = (...a) => app.renderBack(...a);
  const renderPane = (...a) => app.renderPane(...a);
  const resolvedModel = (...a) => app.resolvedModel(...a);
  const revealPane = (...a) => app.revealPane(...a);
  const save = (...a) => app.save(...a);
  const setConv = (...a) => app.setConv(...a);
  const setStatus = (...a) => app.setStatus(...a);
  const setView = (...a) => app.setView(...a);
  const showBanner = (...a) => app.showBanner(...a);
  const storeDocFile = (...a) => app.storeDocFile(...a);
  const sysScope = (...a) => app.sysScope(...a);
  const tabName = (...a) => app.tabName(...a);
  const toast = (...a) => app.toast(...a);
  const updateHeader = (...a) => app.updateHeader(...a);
/* ---------- Activity: what you did each day, what you remember, where you dug deepest ----------
   All of it is worked out from what's already saved (messages' ts, threads' created, cards' reviews); nothing
   new is recorded. Conversations come from io.store.list() (the open one from memory, which is newer). */
const ACT={kind:'all',day:null,data:null,seq:0};
const dayKey=(t)=>{const d=new Date(t);return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')};
const ACT_KINDS=[['all','Everything'],['q','Questions'],['b','Branches'],['r','Reviews']];
function actCompute(list,cards,conns,limits){
  const convs=list.filter(c=>c&&c.threads&&!c.trashed).map(c=>state.conv&&c.id===state.conv.id?state.conv:c);
  const days=new Map(),bump=(t,k,cid)=>{if(!t)return;const key=dayKey(+t);let d=days.get(key);if(!d)days.set(key,d={q:0,b:0,r:0,convs:new Map()});d[k]++;if(cid){const e=d.convs.get(cid)||{q:0,b:0,r:0};e[k]++;d.convs.set(cid,e)}};
  const now=Date.now(),H5=5*3600e3,D7=7*DAY;
  const mkU=()=>({n:0,ctx:0,cached:0,out:0});
  const usage={claude:{h5:mkU(),d7:mkU()},gpt:{h5:mkU(),d7:mkU()},google:{h5:mkU(),d7:mkU()}};
  const addU=(bucket,m)=>{if(!bucket||!m.usage)return;bucket.n++;bucket.ctx+=Number(m.usage.ctx||0);bucket.cached+=Number(m.usage.cached||0);bucket.out+=Number(m.usage.out||0)};
  for(const c of convs){
    for(const m of Object.values(c.msgs||{})){
      if(!m)continue;
      if(m.role==='user')bump(m.ts,'q',c.id);
      else if(m.role==='assistant'&&m.usage&&m.ts){
        const fam=app.MODEL_FAM(m.model||'');
        const u=usage[fam];
        if(u){const age=now-+m.ts;if(age>=0&&age<=D7){addU(u.d7,m);if(age<=H5)addU(u.h5,m)}}
      }
    }
    for(const t of Object.values(c.threads))if(t.parent&&!t.alt)bump(t.created,'b',c.id);
  }
  for(const k of cards)for(const r of k.reviews||[])bump(r.at,'r',k.conv);
  return {convs,days,cards,byId:new Map(convs.map(c=>[c.id,c])),usage,conns,limits};
}
async function actGather(){
  const [_,rows,connsRes,limRes]=await Promise.all([
    loadCards().catch(()=>{}),
    io.store.list().catch(e=>{console.warn(e);return []}),
    io.llm&&io.llm.connections?io.llm.connections().catch(()=>null):Promise.resolve(null),
    io.llm&&io.llm.limits?io.llm.limits().catch(()=>null):Promise.resolve(null),
  ]);
  const list=(rows||[]).map(x=>x.data);
  const cards=[...app.CARDS.values()];
  const conns=connsRes&&Array.isArray(connsRes.providers)?connsRes.providers:null;
  const limits=(limRes&&limRes.limits)||{};
  return actCompute(list,cards,conns,limits);
}
async function openActivity(){
  $('#activity').classList.add('show');ACT.day=null;
  const seq=++ACT.seq;
  if(ACT.data){
    renderActivity();
  }else{
    $('#activity .acwrap').innerHTML='<div class="achead"><h1>Activity</h1><span class="sp"></span><button class="ib" data-aact="close" title="Close (Esc)">'+ic('x')+'</button></div><div class="acskel" aria-label="Gathering your history…"><i style="height:300px"></i><i style="height:340px"></i><i style="height:260px"></i></div>';
    if(io.cache){
      io.cache.listConvs().then(rows=>{
        if(ACT.seq!==seq||!$('#activity').classList.contains('show')||!rows.length)return;
        if(!ACT.data){ACT.data=actCompute(rows.map(x=>x.data),[...app.CARDS.values()],null,{});renderActivity()}
      }).catch(()=>{});
    }
  }
  const fresh=await actGather();
  if(ACT.seq!==seq)return;
  ACT.data=fresh;
  if($('#activity').classList.contains('show'))renderActivity();
}
function closeActivity(){$('#activity').classList.remove('show')}
const actCount=(d,k)=>!d?0:k==='all'?d.q+d.b+d.r:d[k];
const plural=(n,w)=>n+' '+w+(n===1?'':'s');
function renderActivity(){
  const D=ACT.data;if(!D)return;const w=$('#activity .acwrap');
  w.innerHTML=`<div class="achead"><h1>Activity</h1><span class="sp"></span><button class="ib" data-aact="close" title="Close (Esc)">${ic('x')}</button></div>
    <section class="acsec acgridsec"></section><section class="acsec acusage"></section><section class="acsec acmem"></section><section class="acsec acholes"></section>`;
  actGridSection(w.querySelector('.acgridsec'),D);actUsage(w.querySelector('.acusage'),D);actMemory(w.querySelector('.acmem'),D);actHoles(w.querySelector('.acholes'),D);
}
const USAGE_META=[
  ['claude','Claude / Anthropic'],
  ['gpt','ChatGPT / OpenAI'],
  ['google','Google (Antigravity & Gemini)'],
];
function fmtCheckedAt(ts){
  if(!ts)return 'Not checked yet';
  const sec=Math.max(0,Math.round((Date.now()-ts)/1000));
  const ago=sec<60?'just now':sec<3600?`${Math.round(sec/60)}m ago`:sec<86400?`${Math.round(sec/3600)}h ago`:`${Math.round(sec/86400)}d ago`;
  const t=new Date(ts).toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'});
  return `${ago} · ${t}`;
}
const fmtReset=(ts,wk)=>{
  if(!ts)return '';
  const d=new Date(ts);
  return wk?d.toLocaleString(undefined,{weekday:'short',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}):d.toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'});
};
const routeNote=(conns,fam)=>{
  const on=conns.filter(p=>p.on&&((fam==='claude'&&(p.id==='claude-code'||p.id==='anthropic'))||(fam==='gpt'&&p.id==='chatgpt')||(fam==='google'&&(p.id==='antigravity'||p.id==='gemini'))));
  return on.length?on.map(p=>p.name).join(', '):'Not connected';
};
const canRefreshLim=(conns,fam)=>(fam==='google'&&conns.some(p=>p.id==='antigravity'&&p.on))||(fam==='claude'&&conns.some(p=>p.id==='claude-code'&&p.on))||(fam==='gpt'&&conns.some(p=>p.id==='chatgpt'&&p.on));
function actUsage(el,D){
  const lim=D.limits||{},conns=Array.isArray(D.conns)?D.conns:[];
  const cell=(b,wk)=>{
    if(!b||typeof b.leftPct!=='number')return '<span class="acnone-inline">—</span>';
    const cls=b.leftPct<=15?' low':b.leftPct<=40?' mid':'';
    const rs=fmtReset(b.resetsAt,wk);
    return `<span class="acupct${cls}"><b>${b.leftPct}%</b> left</span>${rs?`<div class="acusub">resets ${esc(rs)}</div>`:''}`;
  };
  const anyRef=USAGE_META.some(([fam])=>canRefreshLim(conns,fam));
  const rows=USAGE_META.map(([fam,label])=>{
    const f=lim[fam]||{};
    const btn=canRefreshLim(conns,fam)?`<button type="button" class="mbtn cnkbtn" data-alimit="${fam}">Refresh</button>`:'';
    return `<tr><td><b>${esc(label)}</b><div class="acusub">${esc(routeNote(conns,fam))}</div></td><td>${cell(f.h5,false)}</td><td>${cell(f.d7,true)}</td><td><div class="acusub">${esc(fmtCheckedAt(f.at))}</div>${btn}</td></tr>`;
  }).join('');
  el.innerHTML=`<div class="acuhd"><h2>Plan limits</h2>${anyRef?'<button type="button" class="mbtn cnkbtn" data-alimit="1">Refresh all</button>':''}</div><p class="acsub">Latest 5-hour and weekly quota remaining reported by each connected CLI.</p><div class="acutblw"><table class="acutbl"><thead><tr><th>Provider</th><th>5-hour limit</th><th>Weekly limit</th><th>Last checked</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}
// --- Quick Plan limits modal (Mod+U) ---
const LIM={conns:null,limits:null,busy:null,seq:0},LIM_STALE_MS=60000;
const LIM_MOD=/Mac|iPhone|iPad/.test(navigator.platform||navigator.userAgent)?'⌘':'Ctrl+';
function renderLimitsModal(loading=false){
  const box=$('#limitsModal .lmbox');if(!box)return;
  const conns=Array.isArray(LIM.conns)?LIM.conns:[],lim=LIM.limits||{};
  const anyRef=!loading&&USAGE_META.some(([fam])=>canRefreshLim(conns,fam));
  const allBusy=LIM.busy==='1';
  const refAllBtn=anyRef?`<button type="button" class="mbtn cnkbtn lmref" data-lmlimit="1"${LIM.busy?' disabled':''}>${allBusy?'Checking…':'Refresh all'}</button>`:'';
  const meter=(title,b,wk)=>{
    if(!b||typeof b.leftPct!=='number')return `<div class="lmm"><div class="lmmh"><span class="lmmlbl">${title}</span><span class="acnone-inline">—</span></div><div class="lmbar"></div></div>`;
    const pct=Math.max(0,Math.min(100,Math.round(b.leftPct)));
    const cls=pct<=15?' low':pct<=40?' mid':'';
    const rs=fmtReset(b.resetsAt,wk);
    return `<div class="lmm"><div class="lmmh"><span class="lmmlbl">${title}</span><span class="lmmval${cls}"><b>${pct}%</b> left</span></div><div class="lmbar"><div class="lmfill${cls}" style="width:${pct}%"></div></div>${rs?`<div class="lmreset">resets ${esc(rs)}</div>`:''}</div>`;
  };
  const body=loading?'<div class="lmload">Checking plan limits…</div>':`<div class="lmlist">${USAGE_META.map(([fam,label])=>{
    const f=lim[fam]||{},route=routeNote(conns,fam),on=route!=='Not connected';
    const canRef=canRefreshLim(conns,fam),isBusy=allBusy||LIM.busy===fam;
    const refBtn=canRef?`<button type="button" class="mbtn cnkbtn lmref" data-lmlimit="${fam}"${LIM.busy?' disabled':''}>${isBusy?'Checking…':'Refresh'}</button>`:'';
    return `<div class="lmcard${on?'':' off'}" data-lmfam="${fam}"><div class="lmtop"><div><span class="lmname">${esc(label)}</span><span class="lmroute">${esc(route)}</span></div><div class="lmmeta"><span class="lmwhen">${esc(fmtCheckedAt(f.at))}</span>${refBtn}</div></div><div class="lmgrid">${meter('5-hour',f.h5,false)}${meter('Weekly',f.d7,true)}</div></div>`;
  }).join('')}</div>`;
  box.innerHTML=`<div class="lmhd"><div class="mt">Plan limits</div>${refAllBtn}<button type="button" class="ib" data-lmact="close" title="Close (Esc)">${ic('x')}</button></div>${body}<div class="lmfoot"><span class="lmkeys"><span><kbd class="k">${LIM_MOD}U</kbd> toggle</span><span><kbd class="k">Esc</kbd> close</span></span><button type="button" class="lmact" data-lmact="activity">Activity →</button></div>`;
}
async function refreshLimits(which='1'){
  if(!io.llm||!io.llm.limits)return;
  const seq=++LIM.seq;LIM.busy=which;
  if($('#limitsModal').classList.contains('show'))renderLimitsModal();
  try{
    const r=await io.llm.limits(which);
    if(seq!==LIM.seq)return;
    if(r&&r.limits)LIM.limits=r.limits;
    if(ACT.data){ACT.data.limits=LIM.limits;if($('#activity').classList.contains('show'))actUsage($('#activity .acusage'),ACT.data)}
  }catch(e){}
  finally{
    if(seq===LIM.seq){LIM.busy=null;if($('#limitsModal').classList.contains('show'))renderLimitsModal()}
  }
}
async function openLimits(){
  const modal=$('#limitsModal');if(!modal)return;
  app.hideTip();modal.classList.add('show');
  const seq=++LIM.seq;LIM.busy=null;
  renderLimitsModal(!LIM.limits);
  let conns=LIM.conns,limits=LIM.limits||{};
  try{
    const [c,l]=await Promise.all([
      io.llm&&io.llm.connections?io.llm.connections().catch(()=>null):null,
      io.llm&&io.llm.limits?io.llm.limits().catch(()=>null):null,
    ]);
    if(seq!==LIM.seq)return;
    if(c&&Array.isArray(c.providers))conns=c.providers;
    if(l&&l.limits)limits=l.limits;
  }catch(e){}
  LIM.conns=conns||[];LIM.limits=limits||{};
  if(!modal.classList.contains('show'))return;
  renderLimitsModal();
  const now=Date.now();
  const stale=USAGE_META.some(([fam])=>canRefreshLim(LIM.conns,fam)&&(!LIM.limits[fam]||!LIM.limits[fam].at||now-LIM.limits[fam].at>LIM_STALE_MS));
  if(stale)refreshLimits('1');
}
function closeLimits(){const modal=$('#limitsModal');if(!modal||!modal.classList.contains('show'))return;modal.classList.remove('show');LIM.seq++;LIM.busy=null}
// --- a year of days ---
function actGridSection(el,D){
  const k=ACT.kind,today=new Date();today.setHours(0,0,0,0);
  // from the week of your first activity (at least 33 weeks, at most a year), Monday first; the squares grow to fill the width
  const first=[...D.days.keys()].sort()[0],since=first?Math.ceil((today-new Date(first+'T00:00'))/(7*DAY))+1:0,weeks=Math.min(53,Math.max(33,since));
  const start=new Date(today);start.setDate(start.getDate()-7*(weeks-1)-((today.getDay()+6)%7));
  const cells=[],vals=[];
  for(const d=new Date(start);d<=today;d.setDate(d.getDate()+1)){const key=dayKey(d),n=actCount(D.days.get(key),k);cells.push([key,n,new Date(d)]);if(n)vals.push(n)}
  vals.sort((a,b)=>a-b);const q=(p)=>vals[Math.min(vals.length-1,Math.floor(p*vals.length))]||1,cuts=[q(.25),q(.5),q(.75)];
  const lvl=(n)=>!n?0:n<=cuts[0]?1:n<=cuts[1]?2:n<=cuts[2]?3:4;
  // the week so far, and the last 7 days (not a streak: a gap doesn't reset anything)
  let last7=0;for(let i=0;i<7;i++){const d=new Date(today);d.setDate(d.getDate()-i);if(actCount(D.days.get(dayKey(d)),'all'))last7++}
  const year=cells.reduce((s,[key])=>{const d=D.days.get(key);if(d){s.q+=d.q;s.b+=d.b;s.r+=d.r;if(d.q+d.b+d.r)s.days++}return s},{q:0,b:0,r:0,days:0});
  let best=null;for(const [key,n] of cells)if(n&&(!best||n>best[1]))best=[key,n];
  const fmt=(dt,o)=>dt.toLocaleDateString(undefined,o||{weekday:'short',month:'short',day:'numeric'});
  const tip=(key,n,dt)=>{const d=D.days.get(key);return fmt(dt)+': '+(d&&(d.q+d.b+d.r)?[d.q&&plural(d.q,'question'),d.b&&plural(d.b,'branch').replace('branchs','branches'),d.r&&plural(d.r,'review')].filter(Boolean).join(', '):'nothing')};
  let months='',lastM=cells[0][2].getMonth();for(let i=0;i<cells.length;i+=7){const m=cells[i][2].getMonth(),w=i/7;   // a month's name over its first week (the first column's only if the month has 2+ weeks left)
    const lab=w===0?(new Date(cells[0][2].getFullYear(),m+1,1)-cells[0][2]>14*DAY):m!==lastM;months+=`<span style="grid-column:${w+1}">${lab?fmt(cells[i][2],{month:'short'}):''}</span>`;lastM=m}
  el.innerHTML=`<div class="actop"><div class="acstat"><b>${last7}</b> of the last 7 days</div><div class="acstat"><b>${year.days}</b> active day${year.days===1?'':'s'}${weeks>=53?' in the last year':''}</div><div class="acstat"><b>${year.q}</b> questions · <b>${year.b}</b> branches · <b>${year.r}</b> reviews</div></div>
    <div class="ackinds">${ACT_KINDS.map(([v,l])=>`<button data-akind="${v}" class="${k===v?'on':''}">${l}</button>`).join('')}</div>
    <div class="acscroll" style="--n:${weeks}"><div class="acmonths">${months}</div><div class="acgrid">${cells.map(([key,n,dt])=>`<button class="acday l${lvl(n)}${ACT.day===key?' sel':''}" data-aday="${key}" title="${esc(tip(key,n,dt))}"></button>`).join('')}</div></div>
    <div class="aclegend"><span>${best?`Busiest day: ${esc(busyText(D,best[0],k))}`:''}</span><span class="sp"></span>Less<i class="acday l0"></i><i class="acday l1"></i><i class="acday l2"></i><i class="acday l3"></i><i class="acday l4"></i>More</div>
    <div class="acdaybox"></div>`;
  const sc=el.querySelector('.acscroll');requestAnimationFrame(()=>{sc.scrollLeft=sc.scrollWidth});
  if(ACT.day)actDay(el.querySelector('.acdaybox'),D,ACT.day);
}
function busyText(D,key,k){const d=D.days.get(key),dt=new Date(key+'T12:00').toLocaleDateString(undefined,{month:'short',day:'numeric'});
  const parts=[(k==='all'||k==='q')&&d.q&&plural(d.q,'question'),(k==='all'||k==='b')&&d.b&&(d.b+' branch'+(d.b>1?'es':'')),(k==='all'||k==='r')&&d.r&&plural(d.r,'review')].filter(Boolean);
  return dt+' · '+parts.join(', ')}
function actDay(box,D,key){
  const d=D.days.get(key),dt=new Date(key+'T12:00');
  if(!d||!(d.q+d.b+d.r)){box.innerHTML=`<div class="acdayh">${dt.toLocaleDateString(undefined,{weekday:'long',month:'long',day:'numeric'})}: a day off.</div>`;return}
  const rows=[...d.convs].sort((a,b)=>(b[1].q+b[1].b+b[1].r)-(a[1].q+a[1].b+a[1].r));
  box.innerHTML=`<div class="acdayh">${dt.toLocaleDateString(undefined,{weekday:'long',month:'long',day:'numeric'})}</div>`+rows.map(([cid,e])=>{const c=D.byId.get(cid),t=c?c.title||'New conversation':(([...app.CARDS.values()].find(k=>k.conv===cid)||{}).convTitle||'A deleted conversation');
    return `<button class="acrow" ${c?`data-aconv="${esc(cid)}"`:'disabled'}><span class="t">${esc(t)}</span><span class="m">${[e.q&&plural(e.q,'question'),e.b&&(e.b+' branch'+(e.b>1?'es':'')),e.r&&plural(e.r,'review')].filter(Boolean).join(' · ')}</span></button>`}).join('');
}
// --- what you remember (FSRS: recall after t days is (1 + 19/81·t/S)^-0.5, 90% at t = S) ---
const knownAt=(f,at,ahead)=>!!f&&f.state==='review'&&f.S>=(at-f.last)/DAY+ahead;
const recallAt=(f,at)=>!f?0:Math.pow(1+19/81*Math.max(0,(at-f.last)/DAY)/f.S,-0.5);   // the odds you'd recall it at that moment
function actMemory(el,D){
  const now=Date.now(),kept=D.cards.filter(c=>c.status==='active'),known=Math.round(kept.reduce((s,c)=>s+recallAt(c.fsrs,now),0)),month=kept.filter(c=>knownAt(c.fsrs,now,30)).length;
  const rev30=D.cards.flatMap(c=>(c.reviews||[]).filter(r=>r.at>now-30*DAY)),pass=rev30.filter(r=>r.g>1).length;
  if(!kept.length&&!rev30.length){el.innerHTML=`<h2>What you remember</h2><div class="acnone">No flashcards yet. Turn them on in a conversation (the cards button in its header) and this fills in as you review.</div>`;return}
  // how many cards you'd recall (the sum of each one's odds), over time: each card's reviews replayed through the scheduler; from your first review
  // (at most 26 weeks back), in at most 26 steps
  const pts=[];const hist=kept.filter(c=>(c.reviews||[]).length).map(c=>{let f=null;return (c.reviews||[]).slice().sort((a,b)=>a.at-b.at).map(r=>{f=fsrsNext(f,r.g,r.at).fsrs;return f})});
  const t0=Math.max(now-182*DAY,Math.min(now,...hist.map(h=>h[0].last))),step=Math.max(DAY,(now-t0)/25);
  for(let at=t0;at<now+step/2;at+=step){const t=Math.min(at,now);let n=0;for(const h of hist){let f=null;for(const s of h){if(s.last>t)break;f=s}n+=recallAt(f,t)}pts.push(Math.round(n))}
  if(pts.length)pts[pts.length-1]=known;   // today as the headline says (the card's own state: a fix may have restarted it)
  const firstUse=hist.length?0:-1;
  // what's coming due: the next 14 days (anything overdue counts as today)
  const today=new Date();today.setHours(0,0,0,0);const due=Array(14).fill(0);
  for(const c of kept){if(c.fix)continue;const i=Math.max(0,Math.floor(((c.due||0)-today)/DAY));if(i<14)due[i]++}
  const hard=D.cards.map(c=>[c,(c.reviews||[]).filter(r=>r.g===1).length]).filter(([c,n])=>n>=2&&c.status!=='inbox').sort((a,b)=>b[1]-a[1]).slice(0,5);
  el.innerHTML=`<h2>What you remember</h2>
    <div class="acnums"><div class="acnum"><b>~${known}</b><span>of your ${kept.length} cards you’d recall right now</span><small>${month?`${month} solid for a month or more · `:''}FSRS’s estimate</small></div>
    <div class="acnum"><b>${rev30.length?Math.round(100*pass/rev30.length)+'%':'–'}</b><span>recalled, over the last 30 days</span><small>${plural(rev30.length,'review')}</small></div></div>
    <div class="accharts"><figure class="acfig"><figcaption>Cards you’d recall, over time</figcaption>${firstUse<0?'<div class="acnone">Review a few cards and this starts to climb.</div>':lineChart(pts,[new Date(t0).toLocaleDateString(undefined,{month:'short',day:'numeric'}),'Today'])}</figure>
    <figure class="acfig"><figcaption>Coming due, next two weeks</figcaption>${barChart(due,today)}</figure></div>
    ${hard.length?`<div class="achard"><div class="acsub">The ones that keep slipping</div>${hard.map(([c,n])=>`<button class="acrow" data-acard="${esc(c.id)}"><span class="t">${esc(trunc(plain(c.front).replace(/\s+/g,' '),110))}</span><span class="m">missed ${n} times</span></button>`).join('')}</div>`:''}`;
}
function lineChart(p,ends){
  const W=320,H=90,max=Math.max(1,...p),x=(i)=>p.length<2?W/2:4+i*(W-8)/(p.length-1),y=(v)=>H-8-(v/max)*(H-22);
  const line=p.map((v,i)=>(i?'L':'M')+x(i).toFixed(1)+' '+y(v).toFixed(1)).join(' ');
  return `<svg class="acline" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Cards known each week, now ${p.at(-1)}"><path class="area" d="${line} L${x(p.length-1).toFixed(1)} ${H} L${x(0).toFixed(1)} ${H} Z"/><path class="ln" d="${line}"/><circle cx="${x(p.length-1)}" cy="${y(p.at(-1))}" r="3"/><text x="${Math.min(W-4,x(p.length-1))}" y="${Math.max(10,y(p.at(-1))-8)}" text-anchor="end">${p.at(-1)}</text>${ends?`<text class="ax" x="2" y="${H+12}">${esc(ends[0])}</text><text class="ax" x="${W-2}" y="${H+12}" text-anchor="end">${ends[1]}</text>`:''}</svg>`;
}
function barChart(v,today){
  const W=320,H=90,max=Math.max(1,...v),bw=(W-4)/v.length;
  return `<svg class="acbars" viewBox="0 0 ${W} ${H}" role="img" aria-label="Cards due each day for two weeks">${v.map((n,i)=>{const h=n?Math.max(3,(n/max)*(H-30)):0,d=new Date(+today+i*DAY);
    return `<g><title>${i===0?'Today':d.toLocaleDateString(undefined,{weekday:'short',month:'short',day:'numeric'})}: ${n} due</title><rect x="${2+i*bw+2}" y="${H-16-h}" width="${bw-4}" height="${h}" rx="2" class="${i===0?'now':''}"/>${n?`<text x="${2+i*bw+bw/2}" y="${H-20-h}" text-anchor="middle">${n}</text>`:''}<text class="ax" x="${2+i*bw+bw/2}" y="${H-3}" text-anchor="middle">${i===0?'T':d.toLocaleDateString(undefined,{weekday:'narrow'})}</text></g>`}).join('')}</svg>`;
}
// --- rabbit holes: how deep and where you dug ---
function actHoles(el,D){
  const branches=(c)=>Object.values(c.threads).filter(t=>t.parent&&!t.alt);
  const nameOf=(t)=>t.id==='main'?'Main':trunc(String(t.title||t.anchorText||'Branch').replace(/\s+/g,' '),48);
  let deep=null;
  for(const c of D.convs)for(const t of branches(c)){const path=[];let x=t;while(x&&x.id!=='main'&&path.length<60){if(!x.alt)path.unshift(x);x=c.threads[x.parent]}if(!deep||path.length>deep.path.length)deep={c,path}}
  const most=D.convs.map(c=>[c,branches(c).length]).filter(x=>x[1]).sort((a,b)=>b[1]-a[1]).slice(0,4);
  const spots=new Map();for(const c of D.convs)for(const t of branches(c)){const a=String(t.anchorText||'').replace(/\s+/g,' ').trim();if(!a||t.anchorMsg==null)continue;const key=c.id+'|'+t.anchorMsg+'|'+a.toLowerCase();const e=spots.get(key)||spots.set(key,{c,a,n:0,t}).get(key);e.n++}
  const again=[...spots.values()].filter(e=>e.n>=2).sort((a,b)=>b.n-a.n).slice(0,3);
  const nb=D.convs.reduce((s,c)=>s+branches(c).length,0),nt=D.convs.reduce((s,c)=>s+Object.values(c.msgs||{}).filter(m=>m&&m.role==='note').length,0),nd=D.convs.filter(c=>c.doc).length;
  if(!nb){el.innerHTML=`<h2>Rabbit holes</h2><div class="acnone">No branches yet. Highlight anything in a reply to ask about it, and your dives show up here.</div>`;return}
  el.innerHTML=`<h2>Rabbit holes</h2>
    <div class="actotal">${[plural(D.convs.length,'conversation'),nb+' branch'+(nb>1?'es':''),nt&&plural(nt,'takeaway'),nd&&plural(nd,'document')].filter(Boolean).join(' · ')}</div>
    ${deep&&deep.path.length>1?`<div class="acsub">Your deepest dive: ${deep.path.length} levels down</div><div class="acpath" style="--c:var(--accent)"><button class="acstep" data-aconv="${esc(deep.c.id)}">${esc(trunc(deep.c.title||'New conversation',40))}</button>${deep.path.map((t,i)=>`<span class="acarr">›</span><button class="acstep" data-aconv="${esc(deep.c.id)}" data-athread="${esc(t.id)}" style="--i:${i}">${esc(nameOf(t))}</button>`).join('')}</div>`:''}
    <div class="acsub">Most branched</div><div class="acmost">${most.map(([c,n])=>`<button class="acrow acbar" data-aconv="${esc(c.id)}" style="--w:${Math.round(100*n/most[0][1])}%"><span class="t">${esc(c.title||'New conversation')}</span><span class="m">${n}</span></button>`).join('')}</div>
    ${again.length?`<div class="acsub">Passages you kept coming back to</div>${again.map(e=>`<button class="acrow" data-aconv="${esc(e.c.id)}" data-athread="${esc(e.t.id)}"><span class="t">“${esc(trunc(e.a,90))}”</span><span class="m">${e.n} branches</span></button>`).join('')}`:''}`;
}
async function actGo(cid,tid){
  const prevTitle=state.conv&&state.conv.id!==cid?(state.conv.title||'previous conversation'):'';
  if(state.conv&&state.conv.id!==cid)app.markBack();
  closeActivity();if(!state.conv||state.conv.id!==cid)await openConv(cid);
  if(prevTitle)toast(`Opened from Activity`,{label:`Back to “${trunc(prevTitle,28)}”`,fn:()=>app.goBack()});
  if(!tid||!state.conv||state.conv.id!==cid||!T(tid))return;
  if(state.conv.ui.view==='canvas'){focusCard(tid);return}
  openThread(tid);state.conv.ui.collapsed=state.conv.ui.collapsed.filter(x=>x!==tid);invalidate('panes');invalidate('map');revealPane(tid);
}
$('#activity').addEventListener('click',async e=>{
  const t=e.target.closest('[data-aact],[data-akind],[data-aday],[data-aconv],[data-acard],[data-alimit]');if(!t)return;
  if(t.dataset.aact==='close')closeActivity();
  else if(t.dataset.alimit){
    if(!io.llm||!io.llm.limits)return;
    const which=t.dataset.alimit;
    t.disabled=true;t.textContent='Checking…';
    try{const r=await io.llm.limits(which);if(ACT.data){ACT.data.limits=(r&&r.limits)||{};actUsage($('#activity .acusage'),ACT.data)}}
    catch{t.disabled=false;t.textContent='Refresh'}
  }
  else if(t.dataset.akind){ACT.kind=t.dataset.akind;renderActivity()}
  else if(t.dataset.aday){ACT.day=ACT.day===t.dataset.aday?null:t.dataset.aday;const sc=$('#activity .acscroll'),l=sc?sc.scrollLeft:0;actGridSection($('#activity .acgridsec'),ACT.data);requestAnimationFrame(()=>{const n=$('#activity .acscroll');if(n)n.scrollLeft=l})}
  else if(t.dataset.aconv)actGo(t.dataset.aconv,t.dataset.athread);
  else if(t.dataset.acard){const c=app.CARDS.get(t.dataset.acard);if(c){closeActivity();app.KS.focus=c.id;openCards(c.conv,'all')}}
});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!e.defaultPrevented&&$('#limitsModal').classList.contains('show')){e.preventDefault();closeLimits()}});
$('#limitsModal').addEventListener('mousedown',e=>{if(e.target.id==='limitsModal')closeLimits()});
$('#limitsModal').addEventListener('click',e=>{
  const t=e.target.closest('[data-lmact],[data-lmlimit]');if(!t)return;
  if(t.dataset.lmact==='close')closeLimits();
  else if(t.dataset.lmact==='activity'){closeLimits();openActivity()}
  else if(t.dataset.lmlimit)refreshLimits(t.dataset.lmlimit);
});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!e.defaultPrevented&&$('#activity').classList.contains('show')&&!$('#cardsModal').classList.contains('show')&&!$('#limitsModal').classList.contains('show')){e.preventDefault();closeActivity()}});
$('#actBtn').addEventListener('click',openActivity);
/* ---------- Prompts & skills (the sidebar's Prompts & skills; the top bar's Skills) ----------
   The reader's own system prompt and quick questions (the store's prompts/custom: {system?, quick?}, only what differs
   from web/prompts.js) and skills: SKILL.md files ({id, name, description, body, text, source}), turned on per
   conversation (state.conv.skills, ids) and added to its system prompt (skillsPrompt), so all its threads share one cache. */
async function loadCustom(){
  if(!io.skills)return;
  try{
    const [list,pr]=await Promise.all([io.skills.list(),io.prompts.get('custom')]);
    CUSTOM.skills=new Map(list.filter(x=>x.data&&typeof x.data.body==='string').sort((a,b)=>(a.data.added||0)-(b.data.added||0)).map(({id,data})=>[id,{...data,id}]));
    CUSTOM.prompts=pr&&typeof pr==='object'&&!Array.isArray(pr)?pr:{};
  }catch(e){console.warn('prompts and skills failed to load',e)}
  fillPopChips();syncSkillT();
  app.SIDEBAR_MOD.convListSig='';invalidate('conv-list');   // folders' prompts are marked in the sidebar
}
const skillLabel=(s)=>String(s.name||'Skill').replace(/[-_]+/g,' ').trim().replace(/^./,c=>c.toUpperCase());
// SKILL.md: an optional header between --- lines (name:, description:), then the instructions
function parseSkill(text){
  text=String(text||'').replace(/^﻿/,'').replace(/\r\n?/g,'\n');
  const head={};let body=text;
  const m=/^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(text);
  if(m){body=text.slice(m[0].length);for(const line of m[1].split('\n')){const k=/^([A-Za-z_-]+):\s*(.*)$/.exec(line);if(!k)continue;let v=k[2].trim();if(/^(["']).*\1$/.test(v))v=v.slice(1,-1);head[k[1].toLowerCase()]=v}}
  body=body.trim();const h1=/^#\s+(.+)$/m.exec(body);
  return {name:String(head.name||(h1&&h1[1])||'').trim().slice(0,80),description:String(head.description||'').trim().slice(0,1000),body,text};
}
async function putSkill(text,o={}){
  if(!io.skills)throw new Error('Adding a skill needs the Digress server.');
  if(text.length>200000)throw new Error('That’s too long for a skill (over 200,000 characters).');
  const p=parseSkill(text);
  if(!p.body)throw new Error('That’s empty.');
  if(/^<(!doctype|html)/i.test(p.body))throw new Error('That’s a web page, not a SKILL.md. Link to the file itself (on GitHub: the skill’s folder, or its SKILL.md).');
  if(!p.name)throw new Error('It needs a name: a header with “name: …”, or a # heading at the top.');
  const id=o.id||('sk-'+(p.name.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,60)||rid()));
  const old=CUSTOM.skills.get(id);
  const rec={id,name:p.name,description:p.description,body:p.body,text:p.text,source:o.source!=null?o.source:(old&&old.source)||'',added:old?old.added:Date.now(),updated:Date.now()};
  await io.skills.put(id,rec);CUSTOM.skills.set(id,rec);syncSkillT();
  return {rec,replaced:!!old};
}
// a GitHub page for a skill's folder or file -> its raw SKILL.md; anything else as it is
function skillLink(u){
  let x;try{x=new URL(u.trim())}catch(e){return null}
  if(!/^https?:$/.test(x.protocol))return null;
  if(x.hostname==='github.com'){
    const p=x.pathname.split('/').filter(Boolean);   // owner/repo[/(tree|blob)/branch/path…]
    if(p.length>=4&&(p[2]==='tree'||p[2]==='blob')){const rest=p.slice(4).join('/');return `https://raw.githubusercontent.com/${p[0]}/${p[1]}/${p[3]}/${p[2]==='blob'?rest:(rest?rest+'/':'')+'SKILL.md'}`}
    if(p.length===2)return `https://raw.githubusercontent.com/${p[0]}/${p[1]}/HEAD/SKILL.md`;
  }
  return x.href;
}
async function skillFromLink(link){
  if(!io.files.fromLink)throw new Error('Opening a link needs the Digress server. Download the file and choose it instead.');
  const raw=skillLink(link);if(!raw)throw new Error('That isn’t a link.');
  let d;try{d=await io.files.fromLink(raw,[])}catch(e){
    const gh=/^https:\/\/raw\.githubusercontent\.com\//.test(raw);
    throw new Error((e.message||'It couldn’t be fetched.')+(gh&&/404|not found/i.test(e.message||'')?' If that repository holds several skills, link to one skill’s folder.':''))}
  if(d.kind!=='text')throw new Error(d.kind==='pdf'?'That’s a PDF, not a SKILL.md.':'That’s a web page, not a SKILL.md. Link to the file itself (on GitHub: the skill’s folder, or its SKILL.md).');
  return putSkill(await d.blob.text(),{source:link.trim()});
}
// the top bar's Skills: which skills this conversation has on
// the top bar's Prompt button: this conversation's system prompt and skills (lit when either isn't the default)
const ownSys=(c)=>!!(c&&typeof c.system==='string'&&c.system.trim());
function syncSkillT(){
  const b=$('#skillT');if(!b)return;const on=convSkills(state.conv),own=ownSys(state.conv),lit=!!on.length||own;
  b.style.display=state.conv?'':'none';
  b.classList.toggle('on',lit);b.setAttribute('aria-pressed',lit?'true':'false');
  b.querySelector('.lbl').textContent=on.length===1?skillLabel(on[0]):on.length?on.length+' skills':own?'Own prompt':'Prompt';
  b.title=[own?'This conversation has its own system prompt.':'This conversation uses your default system prompt.',on.length?`Skills on: ${on.map(skillLabel).join(', ')}.`:CUSTOM.skills.size?'No skills on.':'',' Click to change.'].join(' ').replace(/\s+/g,' ').trim();
}
function openSkillMenu(btn){
  let menu=$('#skillMenu');
  if(!menu){menu=document.createElement('div');menu.className='thmenu';menu.id='skillMenu';menu.setAttribute('role','menu');document.body.appendChild(menu);
    document.addEventListener('pointerdown',e=>{if(menu.classList.contains('open')&&!menu.contains(e.target)&&!e.target.closest('#skillT'))menu.classList.remove('open')},true);
    // Esc closes it (it stayed open, so the next click on Prompt closed it instead of opening it)
    addEventListener('keydown',e=>{if(e.key==='Escape'&&menu.classList.contains('open')){e.stopPropagation();e.preventDefault();menu.classList.remove('open');const t=$('#skillT');t&&t.isConnected&&t.focus({preventScroll:true})}},true);
    menu.onclick=(e)=>{const b=e.target.closest('[data-sk]');if(!b)return;
      if(b.dataset.sk==='-'){menu.classList.remove('open');openPrompts();return}
      if(b.dataset.sk==='='){menu.classList.remove('open');editConvSystem();return}
      if(b.dataset.sk==='?'){menu.classList.remove('open');showModelView();return}
      toggleSkill(b.dataset.sk);fillSkillMenu(menu)}}
  if(menu.classList.contains('open')){menu.classList.remove('open');return}
  fillSkillMenu(menu);menu.classList.add('open');
  const r=btn.getBoundingClientRect();
  menu.style.left=Math.max(8,Math.min(innerWidth-menu.offsetWidth-8,r.right-menu.offsetWidth))+'px';
  menu.style.top=(r.bottom+4+menu.offsetHeight<=innerHeight-8?r.bottom+4:Math.max(8,r.top-4-menu.offsetHeight))+'px';
  const f=menu.querySelector('button');f&&f.focus();
}
function fillSkillMenu(menu){
  const on=new Set((state.conv&&state.conv.skills)||[]);
  const own=ownSys(state.conv);
  menu.innerHTML=`<div class="thh">This conversation</div><button class="skrow" data-sk="="><span class="skchk">${ic('tune')}</span><span class="skt"><b>System prompt</b><small>${own?esc('Its own: “'+trunc(state.conv.system.replace(/\s+/g,' '),70)+'”'):'Your default. Click to see it or give this conversation its own.'}</small></span></button>`+
    `<div class="thh">Skills</div>`+(CUSTOM.skills.size?'':`<div class="sknone">None yet. Add one in Prompts, skills &amp; tools.</div>`)+[...CUSTOM.skills.values()].map(s=>`<button class="skrow" data-sk="${esc(s.id)}" role="menuitemcheckbox" aria-checked="${on.has(s.id)}" title="${esc(s.description||'')}"><span class="skchk">${on.has(s.id)?ic('check'):''}</span><span class="skt"><b>${esc(skillLabel(s))}</b>${s.description?`<small>${esc(trunc(s.description,110))}</small>`:''}</span></button>`).join('')+
    `<div class="thh thsep" style="padding:0"></div><button data-sk="-">${ic('tune')}Prompts, skills &amp; tools…</button><button data-sk="?" class="skdbg" title="Debug: the exact request the next question in this thread sends">What the model sees here…</button>`;
}
function toggleSkill(id){
  if(!state.conv)return;const s=CUSTOM.skills.get(id);if(!s)return;
  const on=new Set(state.conv.skills||[]),was=on.has(id);if(was)on.delete(id);else on.add(id);
  if(on.size)state.conv.skills=[...on];else delete state.conv.skills;
  save();syncSkillT();
  toast(was?`${skillLabel(s)} is off in this conversation.`:`${skillLabel(s)} is on in this conversation, from the next reply, in every thread.`);
}
// this conversation's system prompt, from the top bar's Prompt: a dialog with it filled in
function editConvSystem(){
  if(!state.conv)return;const own=ownSys(state.conv);
  askConfirm('System prompt for this conversation',`<p class="ppnote">${own?'This conversation has its own.':'This conversation follows your default, shown here: change it to give it its own.'} ${sysScope()} A change applies from the next reply on; replies already written keep what they were written with.</p><textarea class="pptext" id="cSysEd" rows="14" spellcheck="false" aria-label="System prompt for this conversation"></textarea>${own?'<button class="elink" id="cSysDef" type="button">Put my default back</button>':''}`,
    ()=>{const was=ownSys(state.conv);setConvSystem($('#cSysEd').value);if(state.conv.order.main.length===0)renderPane('main');
      toast(ownSys(state.conv)?'Saved: this conversation has its own system prompt, from the next reply.':was?'This conversation follows your default again.':'Unchanged: it follows your default.')},{ok:'Save',kind:'primary',focus:'#cSysEd'});
  $('#cSysEd').value=sysPrompt(state.conv);
  const d=$('#cSysDef');if(d)d.onclick=()=>{$('#cSysEd').value=defaultSys();$('#cSysEd').focus()};
}
// a conversation's own system prompt: '' or the default puts it back to following your default
// Debug: the request the next question in this thread would send, exactly as built (buildContext), before images are
// loaded: the tools, the system prompt in its parts, and every message on the path with its markers.
function showModelView(tid){
  if(!state.conv)return;tid=tid||pickerTid();if(!T(tid))tid='main';
  const keep=app.DOC_MOD.lastDocSeen;let ctx;try{ctx=buildContext(tid,null,{captureSources:false})}finally{app.DOC_MOD.lastDocSeen=keep}
  const own=sysPrompt(state.conv),sk=skillsPrompt(state.conv),fp=folderPreamble(state.conv);
  const fSrc=folderSources(state.conv)&&ctx.tools&&ctx.tools.includes('search_sources')&&PROMPTS.folderSources?PROMPTS.folderSources(state.conv.folder):'';
  const baseLen=fullSys(state.conv).length+(fSrc?fSrc.length+2:0);
  const rest=ctx.system.slice(baseLen).replace(/^\n\n/,'');
  const n=(x)=>`${x.length.toLocaleString()} characters`;
  const part=(title,text,open)=>text?`<details class="mvp"${open?' open':''}><summary>${esc(title)} <small>${n(text)}</small></summary><pre>${esc(text)}</pre></details>`:'';
  const msgText=(c)=>typeof c==='string'?c:c.map(p=>p.type==='text'?p.text:`[image: ${p.label||'an image'}]`).join('');
  const t=T(tid),name=tid==='main'?'the main thread':`“${t.title||'a branch'}”`;
  const msgs=ctx.messages.map((m,i)=>`<details class="mvp"${i>=ctx.messages.length-2?' open':''}><summary>${i+1}. ${m.role==='user'?'User':'Assistant'} <small>${n(msgText(m.content))}</small></summary><pre>${esc(msgText(m.content))}</pre></details>`).join('');
  const tModel=app.modelFor?app.modelFor(tid):settings.model;
  const tWeb=!!(settings.web&&io.llm&&(io.llm.supportsWebFor?io.llm.supportsWebFor(tModel):io.llm.supportsWeb));
  askConfirm('What the model sees here',`<div class="mview"><p class="ppnote">The request the next question in ${esc(name)} sends, before your question is added: exactly what the model gets, nothing else. Thread names and labels on screen aren’t sent.</p>
    <h3>Tools</h3><p class="ppnote">${ctx.tools?ctx.tools.map(x=>`<code>${esc(x)}</code>`).join(', '):'None'}${tWeb?', and web search (Web is on)':''}.</p>
    <h3>System prompt</h3>${part(ownSys(state.conv)?'This conversation’s own prompt':'Your default prompt',own,true)}${part('How Digress works (fixed)',PROMPTS.howDigress)}${part('Skills',sk.trim())}${part(`Folder background (“${state.conv.folder||''}”)`,fp.trim())}${part('Folder sources instructions',fSrc.trim())}${part('The document',rest)}
    <h3>Messages, oldest first</h3>${msgs||'<p class="ppnote">None yet.</p>'}</div>`,
    ()=>{copyText(JSON.stringify(ctx,null,2)).then(()=>toast('Copied the request as JSON.'),()=>toast('It couldn’t be copied.'))},
    {ok:'Copy as JSON',kind:'plain',cancel:'Close',wide:true});
}
function setConvSystem(v){
  if(!state.conv)return;v=String(v||'').trim();
  if(!v||v===defaultSys().trim())delete state.conv.system;else state.conv.system=v;
  save();syncSkillT();
}
const closeSkillMenu=()=>{const m=$('#skillMenu');if(m&&m.classList.contains('open')){m.classList.remove('open');return true}return false};

// the page itself
const PP={q:null,editing:null};
function openPrompts(at){
  $('#promptsPage').classList.add('show');closeSkillMenu();renderPrompts();
  if(at){const s=$('#promptsPage .pp'+at);s&&s.scrollIntoView({block:'start'})}
}
function closePrompts(){$('#promptsPage').classList.remove('show')}
const sameJson=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
async function savePrompts(patch){
  if(!io.prompts)throw new Error('Changing these needs the Digress server.');
  const next={...CUSTOM.prompts,...patch};for(const k of Object.keys(next))if(next[k]==null)delete next[k];
  await io.prompts.put('custom',next);CUSTOM.prompts=next;
}
function renderPrompts(){
  const w=$('#promptsPage .acwrap'),cp=CUSTOM.prompts,can=!!io.prompts;
  PP.q=JSON.parse(JSON.stringify(quickList()));PP.editing=null;
  w.innerHTML=`<div class="achead"><h1>Prompts, skills &amp; tools</h1><span class="sp"></span><button class="ib" data-pp="close" title="Close (Esc)">${ic('x')}</button></div>
  <p class="st-sub">AI &amp; model behavior — what the model is told, quick questions, reusable skills, and the tools it can use.</p>
  ${can?'':'<section class="acsec"><div class="acnone">Changing these needs the Digress server; here you can only read them.</div></section>'}
  <section class="acsec ppsys"><h2>Your default system prompt <span class="pptag">${cp.system?'Yours':'Digress’s'}</span></h2>
    <p class="ppnote">Who the tutor is and how it writes: what the model is told before every question, in every conversation that doesn’t have its own (<b>Prompt</b> in the top bar gives one its own), on every device. After it Digress always adds how the app works (below), then the conversation’s skills and its document. A change applies from the next reply.</p>
    <textarea class="pptext" id="ppSys" spellcheck="false" rows="14"></textarea>
    <div class="ppbar"><span class="ppmsg" id="ppSysMsg"></span><span class="sp"></span>${cp.system?'<button class="mbtn" data-pp="sysreset">Reset to default</button>':''}<button class="mbtn primary" data-pp="syssave" disabled>Save</button></div>
    ${cp.system?'<details class="ppdef"><summary>The default</summary><pre class="ppsrc"></pre></details>':''}
    <details class="pphow"><summary>Always added after it: how Digress works</summary><p class="ppnote">Digress adds this after your prompt every time, so nothing you write can remove it: the formatting the page can draw, when the model may search the web, how branches are marked, and what the model sees. It can’t be edited here.</p><pre class="ppsrc"></pre></details>
  </section>
  <section class="acsec ppquick"><h2>Quick questions <span class="pptag">${cp.quick&&cp.quick.length?'Yours':'Default'}</span></h2>
    <p class="ppnote">The chips in the highlight popup and in a new branch: a label, and what it asks.</p>
    <div class="ppq" id="ppQ"></div>
    <div class="ppbar"><button class="mbtn" data-pp="qadd">Add one</button><span class="ppmsg" id="ppQMsg"></span><span class="sp"></span>${cp.quick&&cp.quick.length?'<button class="mbtn" data-pp="qreset">Reset to default</button>':''}<button class="mbtn primary" data-pp="qsave" disabled>Save</button></div>
  </section>
  <section class="acsec ppskills"><h2>Skills</h2>
    <p class="ppnote">A skill is a set of instructions for the model, in the SKILL.md format many AI tools share. Add one here, then turn it on in a conversation with <b>Prompt</b> in the top bar: it’s added to that conversation’s system prompt and applies in every thread of it.</p>
    <div id="ppSkills"></div>
    <div class="ppadd"><textarea class="pptext" id="ppSkIn" rows="3" spellcheck="false" placeholder="Paste a SKILL.md, or a link to one (a GitHub folder or file works)"></textarea>
      <div class="ppbar"><label class="mbtn ppfile">Choose a file<input type="file" id="ppSkFile" accept=".md,.markdown,.txt,text/markdown,text/plain"></label><span class="ppmsg" id="ppSkMsg"></span><span class="sp"></span><button class="mbtn primary" data-pp="skadd">Add</button></div></div>
  </section>
  <section class="acsec pptools"><h2>Tools</h2>
    <p class="ppnote">What the model can do besides write, and what switches each on. Read-only: the page runs them, so their names and what they take are part of the code (<code>server/doctools.mjs</code>).</p>
    <div id="ppTools"><div class="acnone">Loading…</div></div>
  </section>
  <section class="acsec ppall"><h2>Everything else Digress tells the model</h2>
    <p class="ppnote">Read-only here: branch markers, takeaways, flashcards, titles, the document’s preamble. The code relies on their wording or on the shape of the reply they ask for, so they’re changed in <code>web/prompts.js</code>.</p>
    <details id="ppAll"><summary>Show web/prompts.js</summary><pre class="ppsrc">Loading…</pre></details>
  </section>`;
  const sys=$('#ppSys');sys.value=defaultSys();sys.readOnly=!can;
  sys.oninput=()=>{$('[data-pp=syssave]').disabled=sys.value===defaultSys();$('#ppSysMsg').textContent=''};
  renderToolList();
  const def=w.querySelector('.ppdef pre');if(def)def.textContent=PROMPTS.system;
  w.querySelector('.pphow pre').textContent=PROMPTS.howDigress;
  $('#ppAll').addEventListener('toggle',async e=>{const pre=e.target.querySelector('pre');if(!e.target.open||pre.dataset.done)return;
    try{const r=await fetch('prompts.js',{cache:'no-store'});pre.textContent=await (await okOrThrow(r)).text();pre.dataset.done=1}catch(err){pre.textContent='It couldn’t be loaded: '+(err.message||err)}});
  $('#ppSkFile').onchange=async e=>{const f=e.target.files[0];e.target.value='';if(!f)return;await addSkillFrom(()=>f.text().then(t=>putSkill(t,{source:''})))};
  renderQuickRows();renderSkillList();
}
function renderQuickRows(){
  const box=$('#ppQ');if(!box)return;const can=!!io.prompts;
  box.innerHTML=PP.q.map(([l,q],i)=>`<div class="ppqrow" data-i="${i}"><input class="ppql" value="${esc(l)}" placeholder="Label" ${can?'':'readonly'}><input class="ppqq" value="${esc(q)}" placeholder="What it asks" ${can?'':'readonly'}><button class="ib" data-pp="qdel" title="Remove" ${can?'':'disabled'}>${ic('x')}</button></div>`).join('');
}
function quickChanged(){const b=$('[data-pp=qsave]');if(b)b.disabled=sameJson(PP.q,quickList());$('#ppQMsg').textContent=''}
function renderSkillList(){
  const box=$('#ppSkills');if(!box)return;const can=!!io.skills;
  box.innerHTML=CUSTOM.skills.size?[...CUSTOM.skills.values()].map(s=>{const ed=can,open=PP.editing===s.id;return `<div class="ppsk" data-skid="${esc(s.id)}">
    <div class="ppskh"><b>${esc(skillLabel(s))}</b><span class="sp"></span>${ed?`<button class="mbtn" data-pp="skedit">${open?'Close':'View and edit'}</button><button class="mbtn" data-pp="skdel">Delete</button>`:`<button class="mbtn" data-pp="skedit">${open?'Close':'View'}</button>`}</div>
    ${s.description?`<div class="ppskd">${esc(s.description)}</div>`:''}
    ${s.source?`<div class="ppsks">From <a href="${esc(s.source)}" target="_blank" rel="noopener noreferrer">${esc(trunc(s.source.replace(/^https?:\/\//,''),80))}</a></div>`:''}
    ${open?`<div class="ppsked"><textarea class="pptext" rows="18" spellcheck="false" ${ed?'':'readonly'}></textarea>${ed?'<div class="ppbar"><span class="ppmsg"></span><span class="sp"></span><button class="mbtn primary" data-pp="sksave">Save</button></div>':''}</div>`:''}
  </div>`}).join(''):'<div class="acnone">No skills yet.</div>';
  const ed=box.querySelector('.ppsked textarea');if(ed){const s=CUSTOM.skills.get(PP.editing);ed.value=s.text||s.body}
}
async function addSkillFrom(get){
  const msg=$('#ppSkMsg'),btn=$('[data-pp=skadd]');msg.textContent='Adding…';msg.classList.remove('bad');btn.disabled=true;
  try{const {rec,replaced}=await get();$('#ppSkIn').value='';msg.textContent=(replaced?'Updated ':'Added ')+skillLabel(rec)+'. Turn it on in a conversation with Prompt in the top bar.';renderSkillList()}
  catch(e){msg.textContent=e.message||String(e);msg.classList.add('bad')}
  finally{btn.disabled=false}
}
// the Tools section: each tool as the model sees it (GET api/tools), with what turns it on here
const TOOL_INFO=[
  ['Web search',null,'Web in the top bar, per question.','The one that reaches outside (your words go to a search engine), so it’s yours to switch. The provider runs it.'],
  ['Reading the document',['search','read_pages','view_page'],'Always, with a document.','Only reads what you opened, in this browser.'],
  ['Other Digress sources',['list_sources','search_sources','read_source'],'When you @-reference another conversation, branch, or mark on this thread, or when Folder sources is on.','Read-only lookup across referenced conversations and/or sibling items in the same folder.'],
  ['Saved web references',['get_web_refs'],'An earlier reply on this path has web references.','Looks up a saved list of web URLs even when Web is off.'],
  ['Suggesting flashcards',['suggest_card'],'Flashcards on in the conversation.','Adds a card to your inbox when the model judges something has landed.'],
  ['Suggesting paths',['suggest_paths'],'Suggest paths on in the conversation (on by default).','Optionally suggests follow-up questions above the composer and hollow margin detours on specific phrases.'],
  ['Reading the Wiki & branches',['list_branches','read_branch','search_conversation','wiki_list_pages','wiki_read_page'],'Inside the Wiki editor, in branches started from a Wiki page, and when building a floating widget.','Read-only look across this conversation’s threads (including pasted images) and current Wiki pages.'],
  ['Editing the Wiki',['wiki_write_page','wiki_patch_page','wiki_delete_page','wiki_reorder_pages'],'Inside the Wiki editor.','Creates, updates, reorders, or removes pages in this conversation’s Wiki.'],
];
async function renderToolList(){
  const box=$('#ppTools');if(!box)return;
  let d=null;try{if(io.llm&&io.llm.toolList)d=await io.llm.toolList()}catch(e){console.warn(e)}
  if(!box.isConnected)return;
  const lim={search:d&&d.maxCalls,suggest_card:d&&d.maxCards,wiki_write_page:d&&d.maxWikiWrites};
  box.innerHTML=`<table class="pptools"><tr><th>Tool</th><th>On when</th><th>What it does</th></tr>${TOOL_INFO.map(([name,ids,on,what])=>`<tr><td><b>${esc(name)}</b>${ids?`<br><code>${esc(ids.join(', '))}</code>`:''}</td><td>${esc(on)}</td><td>${esc(what)}${ids&&lim[ids[0]]?` Up to ${lim[ids[0]]} calls per answer.`:''}</td></tr>`).join('')}</table>`+
    (d&&d.tools?`<details class="pptool"><summary>What the model reads about each</summary><pre class="ppsrc">${esc(d.tools.map(t=>`${t.name}\n${t.description}\nTakes: ${JSON.stringify(t.schema.properties)}`).join('\n\n'))}</pre></details>`:'<div class="acnone">The descriptions the model reads come from the Digress server, which isn’t answering.</div>');
}
function refreshChips(){fillPopChips();if(state.conv)for(const id of state.conv.ui.open)if(id!=='doc'&&T(id))renderPane(id)}
$('#promptsPage').addEventListener('input',e=>{
  const row=e.target.closest('.ppqrow');if(!row)return;const i=+row.dataset.i;
  PP.q[i]=[row.querySelector('.ppql').value,row.querySelector('.ppqq').value];quickChanged();
});
$('#promptsPage').addEventListener('click',async e=>{
  const b=e.target.closest('[data-pp]');if(!b)return;const a=b.dataset.pp;
  const fail=(el,err)=>{if(el){el.textContent=err.message||String(err);el.classList.add('bad')}};
  if(a==='close')closePrompts();
  else if(a==='syssave'){const v=$('#ppSys').value.trim();
    try{await savePrompts({system:v&&v!==PROMPTS.system.trim()?v:null});renderPrompts();$('#ppSysMsg').textContent='Saved. It applies from the next reply.'}catch(err){fail($('#ppSysMsg'),err)}}
  else if(a==='sysreset')askConfirm('Go back to the default system prompt?','Your version is replaced by the one Digress comes with.',async()=>{try{await savePrompts({system:null});renderPrompts();$('#ppSysMsg').textContent='Back to the default.'}catch(err){toast(err.message||String(err))}},{ok:'Reset',kind:'primary'});
  else if(a==='qadd'){PP.q.push(['','']);renderQuickRows();quickChanged();const r=$('#ppQ').lastElementChild;r&&r.querySelector('input').focus()}
  else if(a==='qdel'){PP.q.splice(+b.closest('.ppqrow').dataset.i,1);renderQuickRows();quickChanged()}
  else if(a==='qsave'){const q=PP.q.map(([l,x])=>[l.trim(),x.trim()]).filter(([l,x])=>l&&x);
    if(!q.length){fail($('#ppQMsg'),new Error('Keep at least one, with a label and a question, or Reset to default.'));return}
    try{await savePrompts({quick:sameJson(q,PROMPTS.quick)?null:q});refreshChips();renderPrompts();$('#ppQMsg').textContent='Saved.'}catch(err){fail($('#ppQMsg'),err)}}
  else if(a==='qreset'){try{await savePrompts({quick:null});refreshChips();renderPrompts();$('#ppQMsg').textContent='Back to the default.'}catch(err){fail($('#ppQMsg'),err)}}
  else if(a==='skadd'){const v=$('#ppSkIn').value.trim();if(!v){fail($('#ppSkMsg'),new Error('Paste a SKILL.md or a link first, or choose a file.'));return}
    await addSkillFrom(()=>/^https?:\/\/\S+$/.test(v)?skillFromLink(v):putSkill(v,{source:''}))}
  else if(a==='skedit'){const id=b.closest('.ppsk').dataset.skid;PP.editing=PP.editing===id?null:id;renderSkillList()}
  else if(a==='sksave'){const el=b.closest('.ppsk'),id=el.dataset.skid,m=el.querySelector('.ppmsg');
    try{await putSkill(el.querySelector('textarea').value,{id});PP.editing=null;renderSkillList();setStatus('Skill saved')}catch(err){fail(m,err)}}
  else if(a==='skdel'){const id=b.closest('.ppsk').dataset.skid,s=CUSTOM.skills.get(id);if(!s)return;
    askConfirm(`Delete the skill “${skillLabel(s)}”?`,'Conversations that had it on carry on without it.',async()=>{
      try{await io.skills.remove(id);CUSTOM.skills.delete(id);if(PP.editing===id)PP.editing=null;renderSkillList();syncSkillT()}catch(err){toast(err.message||String(err))}})}
});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!e.defaultPrevented&&$('#promptsPage').classList.contains('show')&&!$('#modal').classList.contains('show')){e.preventDefault();closePrompts()}});
$('#promptsBtn').addEventListener('click',()=>openPrompts());
$('#skillT').addEventListener('click',e=>{e.stopPropagation();openSkillMenu(e.currentTarget)});


/* ---------- export and import ----------
   A .digress file is one gzipped JSON document: {digress: 1, exported, conversations: [content as saved, without
   layout or version], cards: [...], files: {id: {type, data (base64)}}}. It's made in this browser and saved to this
   device; nothing is sent anywhere (reading the conversation's own files from this server is the only request).
   Left out: the document unless asked (the reader can attach their own copy: doc.left), the reading mark, pins,
   archive/trash state and flashcard schedules (cards, when asked, arrive in the inbox, fresh). Import gives
   everything new ids, so a file can be opened twice or next to the original. Markdown (to read elsewhere) and
   Anki CSV (the kept cards) are export only. */
const DIGRESS_V=1;
const isDigressFile=(f)=>!!f&&/\.digress$/i.test(f.name||'');
const b64Blob=(b64,type)=>{const s=atob(b64),u=new Uint8Array(s.length);for(let i=0;i<s.length;i++)u[i]=s.charCodeAt(i);return new Blob([u],{type})};
async function gzip(text){if(typeof CompressionStream==='undefined')return new Blob([text],{type:'application/json'});return new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).blob()}
async function gunzipText(buf){
  const u=new Uint8Array(buf);
  if(u.length>=2&&u[0]===0x1f&&u[1]===0x8b)return new TextDecoder().decode(await gunzipBytesCapped(u,FILE_MAX_DECODED));
  if(u.byteLength>FILE_MAX_DECODED)throw new Error('That file is too large to open safely.');
  return new TextDecoder().decode(u);
}
function saveFile(blob,name){const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),20000)}
const fileSafe=(t)=>String(t||'').replace(/[\\/:*?"<>|\x00-\x1f]+/g,' ').replace(/\s+/g,' ').trim().slice(0,80)||'conversation';
async function convFull(id){
  if(state.conv&&state.conv.id===id)return contentOf(state.conv);
  const d=await io.store.get(id);if(!d)throw new Error('That conversation couldn’t be loaded.');
  const {rev:_rev,ui:_ui,...rest}=d;return JSON.parse(JSON.stringify({...rest,id}));
}
// every image record in a conversation (pasted into questions, an article's pictures, clipped images): {asset|data, type, w, h}
const imageRecs=(c)=>[...Object.values(c.msgs||{}).flatMap(m=>(m&&m.images)||[]),...Object.values((c.doc&&c.doc.images)||{}),...Object.values(c.threads||{}).map(t=>t&&t.anchorShot),...Object.values(c.threads||{}).flatMap(t=>(t&&t.anchorImages)||[])].filter(Boolean);
function exportScope(raw,branch){
  if(!branch||branch==='main')return raw;
  const c=sliceBranch(raw,branch);
  if(!c)throw new Error('That branch could not be found.');
  return c;
}
async function digressFile(id,o={}){
  const raw=await convFull(id),c=exportScope(raw,o.branch),files={},withImgs=o.images!==false;
  const grab=async(assetId,type)=>{if(!assetId||files[assetId])return;const buf=await io.files.fetch(assetId);files[assetId]={type:type||'application/octet-stream',data:await blobB64(new Blob([buf]))}};
  for(const k of ['trashed','archived','pinned','folder','dropCards','cards','suggestPaths','originShares'])delete c[k];
  for(const t of Object.values(c.threads)){delete t.pinned;delete t.marked;delete t.resolved}
  for(const m of Object.values(c.msgs)){
    delete m.run;delete m.runFrom;delete m.runSourceIds;delete m.checks;delete m.marks;delete m.paths;
    if(!withImgs)delete m.images;
    if(Array.isArray(m.refs)&&m.refs.length){
      m.refs=m.refs.map(r=>({kind:r.kind||'conv',title:r.title||'Referenced source',...(r.sub?{sub:r.sub}:{}),...(r.snap?{snap:r.snap}:{})}));
    }
  }
  if(!withImgs){for(const t of Object.values(c.threads)){delete t.anchorShot;delete t.anchorImages}}
  if(c.doc){
    delete c.doc.mark;delete c.doc.marks;delete c.doc.unsaved;
    if(!o.docSource)delete c.doc.source;
    if(o.doc){
      if(o.inlineText&&c.doc.kind!=='pdf'&&c.doc.assetId){
        c.doc.text=await io.files.fetch(c.doc.assetId,'text');
        delete c.doc.assetId;
      }else if(c.doc.assetId)await grab(c.doc.assetId,c.doc.kind==='pdf'?'application/pdf':'text/markdown');
      if(!withImgs)delete c.doc.images;
    }else{delete c.doc.assetId;delete c.doc.text;delete c.doc.images;c.doc.left=true}
  }
  if(c.wiki){
    if(o.wiki===false)delete c.wiki;
    else{
      delete c.wiki.state;
      if(o.wikiChats===false){delete c.wiki.chats;delete c.wiki.activeChat;delete c.wiki.edits}
    }
  }
  if(c.floatWidgets&&o.floatWidgets===false)delete c.floatWidgets;
  if(withImgs)for(const im of imageRecs(c))if(im.asset)await grab(im.asset,im.type).catch(e=>{console.warn('image left out',e);delete im.asset});
  let cards=[];
  if(o.cards){await loadCards();
    for(const k of app.CARDS.values()){if(k.conv!==id||k.fix)continue;
      if(o.branch&&!cardInScope(k,c))continue;
      const x={front:k.front,back:k.back,thread:k.thread,at:k.at,where:k.where,src:k.src,created:k.created};
      if(k.quote)x.quote=k.quote;if(withImgs&&k.image){x.image={...k.image};if(x.image.asset)await grab(x.image.asset,x.image.type).catch(()=>{delete x.image})}
      cards.push(x)}}
  return {file:{digress:DIGRESS_V,exported:Date.now(),conversations:[c],cards,files},title:c.title};
}
async function exportDigress(id,o){const {file,title}=await digressFile(id,o);saveFile(await gzip(JSON.stringify(file)),fileSafe(title)+'.digress')}
// Markdown: each thread a section; a branch follows the thread it came from, under the passage it was about
function convMarkdown(c){
  const kids=(tid)=>Object.values(c.threads).filter(t=>t.parent===tid&&!t.alt).sort((a,b)=>(a.created||0)-(b.created||0));
  const say=(m)=>stripCiteQuotes(String(m.content||m.text||'')).trim(),out=[`# ${c.title||'Conversation'}`,''];
  const meta=[`Exported from Digress, ${new Date().toLocaleDateString(undefined,{year:'numeric',month:'long',day:'numeric'})}`,c.doc&&`about “${c.doc.name||'a document'}”`].filter(Boolean).join(', ');
  out.push(`*${meta}.*`,'');
  const wPages=c.wiki&&c.wiki.pages&&typeof c.wiki.pages==='object'?(Array.isArray(c.wiki.order)?c.wiki.order:Object.keys(c.wiki.pages)).map(id=>c.wiki.pages[id]).filter(Boolean):[];
  if(wPages.length){
    out.push('## Wiki','');
    for(const p of wPages){
      out.push(`### ${p.title||p.id}`,'');
      if(p.kind==='html'){
        const d=new DOMParser().parseFromString(String(p.content||''),'text/html');
        d.querySelectorAll('script,style').forEach(n=>n.remove());
        const txt=(d.body?d.body.textContent||'':'').replace(/\s+/g,' ').trim();
        out.push('*(Interactive HTML Wiki page)*','',txt,'');
      }else if(p.content){
        out.push(String(p.content).trim(),'');
      }
    }
  }
  const walk=(tid,depth)=>{
    const t=c.threads[tid];if(!t)return;const h='#'.repeat(Math.min(6,2+depth));
    out.push(`${h} ${tid==='main'?'Main thread':(t.title||'Branch')}`,'');
    if(t.parent){const p=c.threads[t.parent],wPg=t.anchorMsg==='WIKI'&&t.anchorWikiPage&&c.wiki&&c.wiki.pages&&c.wiki.pages[t.anchorWikiPage],from=t.anchorMsg==='DOC'?`the document${t.anchorPage!=null?`, ${docPagesLabel(t)}`:''}`:t.anchorMsg==='WIKI'?`Wiki${wPg?` “${wPg.title}”`:t.anchorWikiTitle?` “${t.anchorWikiTitle}”`:''}`:t.anchorMsg==='CLIP'?`${t.anchorTitle?`“${t.anchorTitle}”`:'a clipping'}${t.anchorUrl?` (${t.anchorUrl})`:''}`:(t.parent==='main'?'the main thread':`“${(p&&p.title)||'a branch'}”`);
      out.push(t.anchorText?`> ${String(t.anchorText).replace(/\s+/g,' ').trim()}`:'',`*Branched from ${from}${t.anchorText?'':' (the whole reply)'}.*`,'')}
    for(const id of c.order[tid]||[]){const m=c.msgs[id];if(!m)continue;const x=say(m);
      if(m.role==='user')out.push(`**You:** ${x}${(m.images||[]).length?` *(${m.images.length} image${m.images.length>1?'s':''})*`:''}`,'');
      else if(m.role==='note'){const f=c.threads[m.fromThread];out.push(`> **Takeaway from “${(f&&f.title)||m.fromTitle||'a branch'}”:**`,...x.split('\n').map(l=>'> '+l),'')}
      else if(x)out.push(x,'',m.model?`<sub>${modelLabel(m.model)}</sub>`:'','')}
    for(const k of kids(tid))walk(k.id,depth+1);
  };
  walk('main',0);
  return out.filter((l,i,a)=>!(l===''&&a[i-1]==='')).join('\n').trim()+'\n';
}
async function exportMarkdown(id,branch){const raw=await convFull(id),c=exportScope(raw,branch);saveFile(new Blob([convMarkdown(c)],{type:'text/markdown'}),fileSafe(c.title)+'.md')}
// Anki imports this as is (File → Import): front, back, the sentence it came from, and a tag for the conversation
async function exportAnki(id,branch){
  await loadCards();const raw=await convFull(id),c=exportScope(raw,branch);
  const cards=[...app.CARDS.values()].filter(k=>k.conv===id&&k.status!=='inbox'&&(!branch||cardInScope(k,c)));
  const cell=(v)=>'"'+String(v==null?'':v).replace(/"/g,'""')+'"',tag='digress::'+fileSafe(c.title).replace(/[\s:]+/g,'_');
  const lines=['#separator:comma','#html:false','#columns:Front,Back,Source,Tags','#tags column:4',...cards.map(k=>[k.front,k.back,k.quote?k.quote.text:'',tag].map(cell).join(','))];
  saveFile(new Blob([lines.join('\n')+'\n'],{type:'text/csv'}),fileSafe(c.title)+' (cards).csv');
}
function isQueryFreeUrl(src){
  if(typeof src!=='string'||!/^https?:\/\//i.test(src))return false;
  try{const u=new URL(src);return !u.search&&!u.hash&&!u.username&&!u.password}catch(_){return false}
}
async function openSharedLinks(){
  askConfirm('Shared links','<div id="shareList" aria-live="polite">Loading…</div>',()=>{},{ok:'Done',kind:'primary',wide:true});
  const list=$('#shareList');
  const refresh=async()=>{
    try{
      const shares=await io.sharing.list();
      if(!list.isConnected)return;
      if(!shares.length){list.textContent='No active shares tracked on this server.';return}
      const size=n=>n>=1048576?(n/1048576).toFixed(1)+' MiB':formatBytes(n);
      list.innerHTML='<p>Total for listed shares: '+size(shares.reduce((sum,s)=>sum+s.bytes,0))+'</p>';
      for(const share of shares){
        const row=document.createElement('div');row.className='share-entry';
        const url=share.key?io.sharing.viewerUrl+'#snapshot='+share.id+'.'+share.key:'';
        const canUpdate=!!(share.key&&share.convId&&io.sharing.update);
        const updTxt=share.updated?` · Updated ${new Date(share.updated).toLocaleDateString(undefined,{month:'short',day:'numeric'})}`:'';
        const expBadge=share.expired?'<span class="share-badge">Expired</span>':'';
        const expTxt=share.expired?`Expired ${new Date(share.expires).toLocaleDateString()}`:`Expires ${new Date(share.expires).toLocaleString()}`;
        row.innerHTML='<div><strong>'+esc(share.title)+'</strong>'+expBadge+'<small>'+size(share.bytes)+esc(updTxt)+' · '+esc(expTxt)+'</small></div><div class="share-actions">'+(canUpdate?'<button class="mbtn" data-act="update">'+(share.expired?'Revive':'Update')+'</button>':'')+'<button class="mbtn" data-act="copy"'+(url?'':' disabled title="This older link was created before links could be copied here."')+'>Copy link</button><button class="mbtn" data-act="retire">Retire link</button></div>';
        const updBtn=row.querySelector('[data-act=update]');
        const copyBtn=row.querySelector('[data-act=copy]');
        const retireBtn=row.querySelector('[data-act=retire]');
        if(updBtn)updBtn.onclick=async()=>{
          updBtn.disabled=true;updBtn.textContent='Updating…';
          try{
            const raw=await convFull(share.convId);
            if(share.branchId&&(!raw.threads||!raw.threads[share.branchId])){
              toast('That branch was removed — open the new conversation’s Export menu to update this link, or retire it.');
              updBtn.disabled=false;updBtn.textContent=share.expired?'Revive':'Update';
              return;
            }
            const opts=share.options||{};
            const {file,title:t}=await digressFile(share.convId,{doc:!!opts.doc,docSource:!!opts.docSource,images:!!opts.images,cards:!!opts.cards,wiki:opts.wiki!==false,wikiChats:false,branch:share.branchId||undefined,inlineText:true});
            const snapshot=await sealSnapshot(file,share.key);
            const label=share.branchId&&raw.title?raw.title+' · '+t:t;
            await io.sharing.update(share.id,snapshot.body,label,{convId:share.convId,...(share.branchId?{branchId:share.branchId}:{}),options:opts});
            await refresh();
            toast(share.expired?'Link revived and updated (same URL).':'Hosted link updated (same URL).');
          }catch(e){
            updBtn.disabled=false;updBtn.textContent=share.expired?'Revive':'Update';
            toast((e&&e.message)||'Could not update the link.');
          }
        };
        if(url)copyBtn.onclick=()=>copyText(url).then(()=>toast('Link copied.')).catch(()=>showHostedLink(url,share.expires,'',true,true));
        retireBtn.onclick=()=>{
          row.innerHTML='<div>Stop future downloads of <strong>'+esc(share.title)+'</strong>? Anyone who already imported it keeps their copy.<small>Snapshot ID: <code>'+esc(share.id)+'</code></small></div><div class="share-actions"><button class="mbtn">Cancel</button><button class="mbtn danger">Retire link</button></div>';
          const [cancel,confirm]=row.querySelectorAll('button');
          cancel.focus();
          cancel.onclick=refresh;
          confirm.onclick=async()=>{
            cancel.disabled=confirm.disabled=true;
            try{await io.sharing.retire(share.id);await refresh();toast('Link retired.')}
            catch(e){cancel.disabled=confirm.disabled=false;toast(e.message||'Could not retire the link.')}
          };
        };
        list.append(row);
      }
    }catch(e){list.textContent=e.message||'Could not load shared links.'}
  };
  await refresh();
}

function showHostedLink(url,expires,caption,tracked,manual=false,updated=false){
  const until=new Date(expires).toLocaleString();
  const message=caption?caption+'\n'+url:url;
  askConfirm(updated?'Hosted link updated':'Hosted link ready',`<p>${updated?'Same link, updated snapshot. ':''}Available until ${esc(until)}.</p>
    ${tracked===false?'<p>This link works, but the server could not save it in Shared links. Keep a copy here.</p>':''}
    ${manual?'<p>Select and copy the message below.</p>':''}
    <textarea id="hostedUrl" aria-label="Hosted link to copy" readonly rows="${caption?2:1}" style="width:100%">${esc(message)}</textarea><button class="elink" id="manageShares">Manage shared links</button>`,
    manual?()=>{}:()=>copyText(message).then(()=>toast(updated?'Updated link copied.':'Hosted link copied.')).catch(()=>showHostedLink(url,expires,caption,tracked,true,updated)),
    {ok:manual?'Done':caption?'Copy title and link':'Copy link',cancel:'Close',kind:'primary'});
  $('#manageShares').onclick=openSharedLinks;
  $('#hostedUrl').select();
}
async function openExport(id,branch){
  const m=state.convList.find(x=>x.id===id)||{};let nCards=0,hasDoc=!!m.doc,docName=m.docName||'',docSource='',hasImgs=false,isPdf=false,wikiPages=0,nFloat=0,scope=null,raw=null,title=m.title||'this conversation';
  try{raw=await convFull(id);scope=exportScope(raw,branch);hasImgs=imageRecs(scope).length>0;hasDoc=!!scope.doc;docName=(scope.doc&&scope.doc.name)||docName;docSource=(scope.doc&&typeof scope.doc.source==='string'&&/^https?:\/\//i.test(scope.doc.source))?scope.doc.source:'';isPdf=!!(scope.doc&&scope.doc.kind==='pdf');wikiPages=scope.wiki&&scope.wiki.pages&&typeof scope.wiki.pages==='object'?Object.keys(scope.wiki.pages).length:0;nFloat=scope.floatWidgets&&scope.floatWidgets.items&&typeof scope.floatWidgets.items==='object'?Object.keys(scope.floatWidgets.items).length:0;if(scope.title)title=scope.title}catch(e){if(branch){toast(e.message||'That branch could not be found.');return}}
  try{await loadCards();nCards=[...app.CARDS.values()].filter(k=>k.conv===id&&!k.fix&&(!branch||cardInScope(k,scope))).length}catch(e){}
  const kept=[...app.CARDS.values()].filter(k=>k.conv===id&&k.status!=='inbox'&&(!branch||cardInScope(k,scope))).length;
  let trackedShares=[];
  if(io.sharing.publish&&io.sharing.list){try{trackedShares=(await io.sharing.list()).filter(s=>s&&s.key)}catch(_){}}
  const directShare=trackedShares.find(s=>s.convId===id&&(s.branchId||'')===(branch||''))||null;
  const originIds=!branch&&raw&&Array.isArray(raw.originShares)?raw.originShares:[];
  const originShare=!directShare?trackedShares.find(s=>originIds.includes(s.id))||null:null;
  const otherShares=trackedShares.filter(s=>s!==directShare&&s!==originShare);
  const curBase=location.origin+location.pathname,publicBase=io.sharing.viewerUrl,onPublic=curBase===publicBase;
  const defaultDocSrc=isQueryFreeUrl(docSource);
  let docSrcHost='';try{docSrcHost=docSource?new URL(docSource).hostname:''}catch(_){}
  const srcNote=defaultDocSrc?`${esc(docSrcHost||docSource)}. Lets whoever opens it download their own copy.`:`${esc(docSrcHost||docSource)} — this URL has query parameters or credentials that may grant private access.`;
  const fileOptN=(hasDoc?1:0)+(wikiPages?1:0)+(nFloat?1:0)+(nCards?1:0);
  const linkOptN=(hasDoc?1:0)+(wikiPages?1:0)+(nFloat?1:0)+(hasImgs?1:0)+(nCards?1:0);
  const exportLinksHtml=(()=>{
    const targetConv=scope||raw;
    if(!targetConv)return '';
    const convMap=new Map((state.convList||[]).map(x=>[x.id,x]));
    const allLinks=extractConvLinks(targetConv);
    const extMap=new Map(),sliceMap=new Map();
    for(const l of allLinks){
      if(l.toCid&&l.toCid!==id){
        const cur=extMap.get(l.toCid)||{cid:l.toCid,title:(convMap.get(l.toCid)?.title)||l.toTitle||'Conversation',at:0,snap:0,ref:0};
        if(l.via==='at'){cur.at++;if(l.hasSnap)cur.snap++}else cur.ref++;
        extMap.set(l.toCid,cur);
      }else if(branch&&l.toTid&&l.toTid!=='doc'&&l.toTid!=='wiki'&&scope&&scope.threads&&!scope.threads[l.toTid]){
        const cur=sliceMap.get(l.toTid)||{tid:l.toTid,title:(raw&&raw.threads&&raw.threads[l.toTid]?.title)||l.toTitle||'Branch',n:0};
        cur.n++;
        sliceMap.set(l.toTid,cur);
      }
    }
    const extGroups=[...extMap.values()],sliceGroups=[...sliceMap.values()];
    const total=extGroups.length+sliceGroups.length;
    if(!total)return '';
    const rows=[
      ...extGroups.map(g=>{
        const bits=[];
        if(g.at)bits.push(g.snap?`${g.at} @ ref${g.at===1?'':'s'} (excerpt kept)`:`${g.at} @ ref${g.at===1?'':'s'}`);
        if(g.ref)bits.push(`${g.ref} inline cite${g.ref===1?'':'s'}`);
        return `<li><strong>${esc(trunc(g.title,48))}</strong><span>${esc(bits.join(' · ')||'Other conversation')}</span></li>`;
      }),
      ...sliceGroups.map(g=>`<li><strong>${esc(trunc(g.title,48))}</strong><span>Outside this branch slice (${g.n})</span></li>`),
    ];
    return `<details class="xlinks" id="xLinksBox"${total<=4?' open':''}><summary>${ic('link')}<span>Cross-links in this share · ${total}</span></summary><ul class="xlinks-list">${rows.join('')}</ul><p class="xlinks-note">Other conversations aren’t bundled here: <code>@</code> quotes keep their frozen excerpts, while links to chats or branches outside this share won’t open for recipients.</p></details>`;
  })();
  const hostedSelectHtml=trackedShares.length&&io.sharing.update?`<div class="xhosted-box off" id="xHostedBox">
    <label><span>Hosted link target</span><select id="xHostedMode">
      ${directShare?`<option value="${esc(directShare.id)}" selected>Update existing link — “${esc(trunc(directShare.title,44))}”${directShare.expired?' (expired)':''}</option>`:''}
      <option value="new"${directShare?'':' selected'}>Create a new hosted link</option>
      ${originShare?`<option value="${esc(originShare.id)}">Update original branch link — “${esc(trunc(originShare.title,40))}”${originShare.expired?' (expired)':''}</option>`:''}
      ${otherShares.length?`<optgroup label="Other shared links">${otherShares.map(s=>`<option value="${esc(s.id)}">Update “${esc(trunc(s.title,44))}”${s.expired?' (expired)':''}</option>`).join('')}</optgroup>`:''}
    </select></label>
    ${originShare?`<div class="pm-note">A branch here was originally shared as “${esc(trunc(originShare.title,48))}”. Pick it above to update that link in place, or leave “Create a new hosted link” selected.</div>`:''}
  </div>`:'';
  let linkUrl='',linkOk=false,linkSeq=0,sealed=null;
  const shareById=(sid)=>trackedShares.find(s=>s.id===sid)||null;
  const selectedHostedShare=()=>{const sel=$('#xHostedMode');return sel&&sel.value&&sel.value!=='new'?shareById(sel.value):null};
  askConfirm(`${branch?'Export branch':'Export'} “${trunc(title,60)}”`,`<div class="xopts">
    <label class="xopt"><input type="radio" name="xfmt" value="digress"><span><span><b>Digress file</b> <i class="xext">.digress</i></span><small>${branch?'This branch (its path and any sub-branches). Open it in your Digress, or someone else’s, to read it and carry on.':`Everything: every branch, ${wikiPages?'Wiki, ':''}highlight and takeaway. Open it in your Digress, or someone else’s, to read it and carry on.`}</small></span></label>
    <div class="xsub off" id="xFileSub">${fileOptN>=2?'<div class="xall-row"><button type="button" class="xall" id="xFileAll">Include everything (document, Wiki, flashcards)</button></div>':''}${wikiPages?`<label><input type="checkbox" id="xWiki" checked><span>Include the Wiki <small>${wikiPages} page${wikiPages===1?'':'s'} (Markdown & interactive HTML), with links back into the chats.</small></span></label>`:''}${nFloat?`<label><input type="checkbox" id="xFloat" checked><span>Include floating widgets <small>${nFloat} pinned/custom widget${nFloat===1?'':'s'} saved with this conversation.</small></span></label>`:''}${hasDoc?`<label><input type="checkbox" id="xDoc"><span>Include the document <small>${esc(trunc(docName||'the document',50))}. Without it, whoever opens the file attaches their own copy.</small></span></label>`:''}${hasDoc&&docSource?`<label id="xDocSrcRow"><input type="checkbox" id="xDocSrc"${defaultDocSrc?' checked':''}><span>Include the original link <small>${srcNote}</small></span></label>`:''}${nCards?`<label><input type="checkbox" id="xCards"><span>Include ${nCards>1?`the ${nCards} flashcards`:'its flashcard'} <small>They arrive in the inbox, without your review history.</small></span></label>`:''}</div>
    <label class="xopt"><input type="radio" name="xfmt" value="link"><span><span><b>Shareable link</b> <i class="xext">#share=…</i></span><small>Paste in a message to share with one click. The conversation lives in the URL’s <code>#</code> fragment, which browsers never send to any server.</small></span></label>
    ${io.sharing.publish?'<label class="xopt"><input type="radio" name="xfmt" value="hosted"><span><b>Hosted link</b><small>Upload an encrypted snapshot. Anyone with the complete link can open it until it expires — and you can update it later without changing the URL.</small></span></label>':''}
    <div class="xsub off" id="xLinkSub">
      ${hostedSelectHtml}
      ${linkOptN>=2?'<div class="xall-row"><button type="button" class="xall" id="xLinkAll">Include everything</button></div>':''}
      ${wikiPages?`<label><input type="checkbox" id="xLWiki" checked><span>Include the Wiki <small>${wikiPages} page${wikiPages===1?'':'s'} (Markdown & interactive HTML), with working links into the chats.</small></span></label>`:''}
      ${nFloat?`<label><input type="checkbox" id="xLFloat" checked><span>Include floating widgets <small>${nFloat} pinned/custom widget${nFloat===1?'':'s'} saved with this conversation.</small></span></label>`:''}
      ${hasDoc?`<label><input type="checkbox" id="xLDoc"><span>Include the document <small>${esc(trunc(docName||'the document',50))}${isPdf?' (PDFs are usually too large for a link)':''}. Without it, whoever opens the link attaches their own copy.</small></span></label>`:''}
      ${hasDoc&&docSource?`<label id="xLDocSrcRow"><input type="checkbox" id="xLDocSrc"${defaultDocSrc?' checked':''}><span>Include the original link <small>${srcNote}</small></span></label>`:''}
      ${hasImgs?`<label><input type="checkbox" id="xLImg"><span>Include images <small>Pasted screenshots and snips make links much longer.</small></span></label>`:''}
      ${nCards?`<label><input type="checkbox" id="xLCards"><span>Include ${nCards>1?`the ${nCards} flashcards`:'its flashcard'} <small>They arrive in the inbox, without your review history.</small></span></label>`:''}
      ${onPublic?'':`<label><input type="checkbox" id="xLPub"><span>Use public Digress link <small>Links to <code>${esc(publicBase)}</code> instead of this address, so someone outside your network can open it.</small></span></label>`}
      <label><input type="checkbox" id="xCopyTitle"><span>Copy title above the link</span></label>
      <div class="xsize" id="xLSize">Select Shareable link to estimate size.</div>
    </div>
    <label class="xopt"><input type="radio" name="xfmt" value="md"><span><span><b>Markdown</b> <i class="xext">.md</i></span><small>To read in another app: ${wikiPages?'the Wiki pages plus ':''}each branch a section, under the passage it came from.</small></span></label>
    ${kept?`<label class="xopt"><input type="radio" name="xfmt" value="anki"><span><span><b>Flashcards for Anki</b> <i class="xext">.csv</i></span><small>Your ${kept} kept card${kept>1?'s':''}, with the sentence each came from. In Anki: File → Import.</small></span></label>`:''}
    ${exportLinksHtml}
    <div class="xnote">${ic('check')}Made in your browser and saved to this device. Nothing is uploaded.</div></div>`,
  async()=>{const f=document.querySelector('[name=xfmt]:checked')?.value;
    if(!f)return;
    const caption=$('#xCopyTitle').checked?title.replace(/\s+/g,' ').trim():'';
    try{
      if(f==='md'){await exportMarkdown(id,branch);setStatus('Exported')}
      else if(f==='anki'){await exportAnki(id,branch);setStatus('Exported')}
      else if(f==='hosted'){
        if(!sealed)throw new Error('Snapshot is not ready.');
        const opts={doc:!!($('#xLDoc')||{}).checked,docSource:!!($('#xLDocSrc')||{}).checked,images:!!($('#xLImg')||{}).checked,cards:!!($('#xLCards')||{}).checked,wiki:$('#xLWiki')?$('#xLWiki').checked:true,floatWidgets:$('#xLFloat')?$('#xLFloat').checked:true};
        const label=branch && m.title ? m.title+' · '+title : title;
        const meta={convId:id,...(branch?{branchId:branch}:{}),options:opts};
        const target=selectedHostedShare();
        if(target){
          setStatus('Updating snapshot…');
          const {id:share,expires,tracked}=await io.sharing.update(target.id,sealed.body,label,meta);
          const url=publicBase+'#snapshot='+share+'.'+target.key;
          setStatus('Snapshot updated');
          showHostedLink(url,expires,caption,tracked,false,true);
        }else{
          setStatus('Uploading snapshot…');
          const {id:share,expires,tracked}=await io.sharing.publish(sealed.body,label,sealed.key,meta);
          const url=publicBase+'#snapshot='+share+'.'+sealed.key;
          setStatus('Snapshot ready');
          showHostedLink(url,expires,caption,tracked);
        }
      }else if(f==='link'){
        if(!linkUrl||!linkOk)throw new Error('This conversation is too large for a shareable link. Export it as a .digress file instead.');
        const p=copyText(caption?caption+'\n'+linkUrl:linkUrl);await p;setStatus('Link copied');toast('Share link copied. Nothing was uploaded.');
      }else{
        const doc=!!($('#xDoc')||{}).checked,docSource=!!($('#xDocSrc')||{}).checked,cards=!!($('#xCards')||{}).checked,wiki=$('#xWiki')?$('#xWiki').checked:true,floatWidgets=$('#xFloat')?$('#xFloat').checked:true;
        await exportDigress(id,{doc,docSource,cards,wiki,floatWidgets,branch});setStatus('Exported');
      }
    }catch(e){setStatus('Export failed');console.warn(e);toast('Couldn’t export it: '+((e&&e.message)||'error'))}},{ok:'Export',kind:'primary',wide:true});
  const fileSub=$('#xFileSub'),linkSub=$('#xLinkSub'),sizeEl=$('#xLSize'),okBtn=$('#mOk'),hostedBox=$('#xHostedBox'),hostedSel=$('#xHostedMode');
  okBtn.disabled=true;
  document.querySelector('#mBody [name=xfmt]').focus();
  const applyShareOpts=(share)=>{
    if(!share||!share.options)return;
    const o=share.options;
    if($('#xLDoc')&&typeof o.doc==='boolean')$('#xLDoc').checked=o.doc;
    if($('#xLDocSrc')&&typeof o.docSource==='boolean')$('#xLDocSrc').checked=o.docSource;
    if($('#xLImg')&&typeof o.images==='boolean')$('#xLImg').checked=o.images;
    if($('#xLCards')&&typeof o.cards==='boolean')$('#xLCards').checked=o.cards;
    if($('#xLWiki')&&typeof o.wiki==='boolean')$('#xLWiki').checked=o.wiki;
    if($('#xLFloat')&&typeof o.floatWidgets==='boolean')$('#xLFloat').checked=o.floatWidgets;
  };
  let appliedDirectOpts=false;
  const estimateLink=async(hosted)=>{
    const seq=++linkSeq;linkUrl='';linkOk=false;sealed=null;
    if(sizeEl){sizeEl.className='xsize';sizeEl.textContent=hosted?'Preparing encrypted snapshot…':'Estimating link size…'}
    if(okBtn)okBtn.disabled=true;
    try{
      const doc=!!($('#xLDoc')||{}).checked,docSource=!!($('#xLDocSrc')||{}).checked,images=!!($('#xLImg')||{}).checked,cards=!!($('#xLCards')||{}).checked,wiki=$('#xLWiki')?$('#xLWiki').checked:true,floatWidgets=$('#xLFloat')?$('#xLFloat').checked:true;
      const pub=!!($('#xLPub')||{}).checked;
      const {file}=await digressFile(id,{doc,docSource,images,cards,wiki,floatWidgets,wikiChats:false,branch,inlineText:true});
      if(hosted){
        const target=selectedHostedShare();
        const snapshot=await sealSnapshot(file,target?target.key:null);
        if(seq!==linkSeq||!sizeEl.isConnected)return;
        sealed=snapshot;okBtn.disabled=false;
        const extras=[doc&&'full document',wiki&&wikiPages&&`Wiki (${wikiPages}p)`,floatWidgets&&nFloat&&`${nFloat} widget${nFloat===1?'':'s'}`,images&&'images',cards&&'flashcards'].filter(Boolean);
        sizeEl.textContent=formatBytes(snapshot.body.size)+' encrypted upload'+(target?' (same URL)':'')+(extras.length?' · includes '+extras.join(', '):'');
        return;
      }
      const {token}=await encodeSharePayload(file);
      if(seq!==linkSeq||!sizeEl.isConnected)return;
      const url=buildShareUrl(token,pub?publicBase:curBase);
      const st=shareSizeStatus(url.length);
      linkUrl=url;linkOk=st.ok;
      if(sizeEl){sizeEl.className='xsize '+st.level;sizeEl.textContent=st.text}
      if(okBtn&&document.querySelector('[name=xfmt]:checked')?.value==='link')okBtn.disabled=!st.ok;
    }catch(e){
      if(seq!==linkSeq||!sizeEl.isConnected)return;
      if(sizeEl){sizeEl.className='xsize over';sizeEl.textContent=(e&&e.message)||'Could not build share link.'}
    }
  };
  const syncFmt=()=>{
    const v=(document.querySelector('[name=xfmt]:checked')||{}).value;
    if(fileSub)fileSub.classList.toggle('off',v!=='digress');
    const hosted=v==='hosted',link=hosted||v==='link';
    linkSub.classList.toggle('off',!link);
    if(link)document.querySelector('[name=xfmt]:checked').closest('label').after(linkSub);
    if(hostedBox)hostedBox.classList.toggle('off',!hosted);
    if(hosted&&!appliedDirectOpts&&directShare){appliedDirectOpts=true;applyShareOpts(directShare)}
    if($('#xLPub'))$('#xLPub').closest('label').style.display=hosted?'none':'';
    $('#mBody .xnote').style.display=hosted?'none':'';
    const target=hosted?selectedHostedShare():null;
    if(okBtn){okBtn.textContent=hosted?(target?'Update hosted link':'Create hosted link'):v==='link'?($('#xCopyTitle').checked?'Copy title and link':'Copy link'):'Export';okBtn.disabled=v==='link'&&!linkOk}
    if(link)estimateLink(hosted);else ++linkSeq;
  };
  const wireSelectAll=(btn,sub,ids,onDone)=>{
    if(!btn||!sub)return;
    const boxes=ids.map(k=>sub.querySelector('#'+k)).filter(Boolean);
    const syncBtn=()=>{const all=boxes.every(b=>b.checked);btn.textContent=all?'Everything included ✓':'Include everything';btn.classList.toggle('on',all)};
    btn.onclick=()=>{boxes.forEach(b=>{b.checked=true});syncBtn();if(onDone)onDone()};
    boxes.forEach(b=>b.addEventListener('change',syncBtn));
    syncBtn();
  };
  wireSelectAll($('#xFileAll'),fileSub,['xWiki','xFloat','xDoc','xDocSrc','xCards']);
  wireSelectAll($('#xLinkAll'),linkSub,['xLWiki','xLFloat','xLDoc','xLDocSrc','xLImg','xLCards'],syncFmt);
  document.querySelectorAll('#mBody [name=xfmt]').forEach(r=>r.addEventListener('change',syncFmt));
  linkSub.querySelectorAll('input[type=checkbox]:not(#xCopyTitle)').forEach(cb=>cb.addEventListener('change',syncFmt));
  if(hostedSel)hostedSel.addEventListener('change',()=>{const t=selectedHostedShare();if(t)applyShareOpts(t);syncFmt()});
  $('#xCopyTitle').onchange=e=>{if(document.querySelector('[name=xfmt]:checked')?.value==='link')okBtn.textContent=e.target.checked?'Copy title and link':'Copy link'};
}
// --- promote / move branch ---
async function openPromoteBranch(tid){
  const cur=state.conv;
  if(!cur||!tid||tid==='main'||!cur.threads||!cur.threads[tid])return;
  const sub=[tid,...Object.keys(cur.threads).filter(x=>isDesc(x,tid))];
  if(sub.some(k=>streaming.has(k)||(cur.order[k]||[]).some(mid=>cur.msgs[mid]&&cur.msgs[mid].pending))){
    toast('Wait for this branch’s reply to finish first.');return;
  }
  await flushNow();
  const t=cur.threads[tid],isClip=t.anchorMsg==='CLIP';
  const brOrder=Array.isArray(cur.order[tid])?cur.order[tid]:[];
  const firstUserMid=!isClip?brOrder.find(id=>cur.msgs[id]&&cur.msgs[id].role==='user'):'';
  const firstUserMsg=firstUserMid?cur.msgs[firstUserMid]:null;
  const firstUserIdx=firstUserMid?brOrder.indexOf(firstUserMid):-1;
  const hasRepliesAfter=firstUserIdx>=0&&brOrder.slice(firstUserIdx+1).some(id=>cur.msgs[id]);
  const guessed=firstUserMsg?guessDocAndQuestion(firstUserMsg.content||''):{docText:'',firstQuestion:''};
  const firstImgCount=firstUserMsg&&Array.isArray(firstUserMsg.images)?firstUserMsg.images.length:0;
  const others=state.convList.filter(c=>!c.trashed&&c.id!==cur.id).slice().sort((a,b)=>(b.updated||0)-(a.updated||0));
  await loadCards();
  const scopedCards=[...app.CARDS.values()].filter(k=>k.conv===cur.id&&!k.fix&&(sub.includes(k.thread)||(k.at&&sub.includes(k.at.thread))));
  const defTitle=t.title||cur.title||'Promoted branch';
  askConfirm(`Promote or move “${trunc(defTitle,48)}”`,`<div class="xopts">
    <div class="pm-sec" style="margin-top:0">Destination</div>
    <label class="xopt"><input type="radio" name="pmDest" value="new" checked><span><b>New conversation</b><small>${isClip?'Start a dedicated conversation (with its own Wiki) from this clipping.':'Start a dedicated conversation with this branch and its context.'}</small></span></label>
    <div class="xsub" id="pmNewSub">
      <input type="text" id="pmTitle" class="pm-input" value="${esc(defTitle)}" placeholder="Conversation title">
      ${isClip?'<label><input type="checkbox" id="pmClipDoc" checked><span>Make this clipping the document + main thread <small>Uncheck to keep it as a branch (handy when collecting several related clippings with a Wiki).</small></span></label>':''}
      ${!isClip&&firstUserMsg?`<label><input type="checkbox" id="pmExtractDoc"><span>Extract first message into a Document pane <small>Move pasted source text into a side-by-side document so replies and readers can cite it cleanly.</small></span></label>
      <div id="pmExtractBox" class="pm-extract" hidden>
        <label class="pm-lbl" for="pmDocText">Document text</label>
        <textarea id="pmDocText" class="pm-ta" rows="5" placeholder="Source text for the Document pane"></textarea>
        ${firstImgCount?`<div class="pm-note">Includes ${firstImgCount} attached image${firstImgCount===1?'':'s'} from this message.</div>`:''}
        ${hasRepliesAfter?`<label style="margin-top:6px"><input type="checkbox" id="pmKeepReplies" checked><span>Keep existing replies <small>Uncheck to create a fresh document-only conversation.</small></span></label>
        <div id="pmFirstQWrap">
          <label class="pm-lbl" for="pmFirstQ">First question</label>
          <input type="text" id="pmFirstQ" class="pm-input" placeholder="Short question for the first turn (required to keep replies)">
        </div>`:`<div class="pm-note">Starts a fresh document conversation (no replies in this branch yet).</div>`}
        <div class="pm-note" id="pmExtractNote"></div>
      </div>`:''}
    </div>
    <label class="xopt"><input type="radio" name="pmDest" value="existing"${others.length?'':' disabled'}><span><b>Move into an existing conversation</b><small>${others.length?'Attach this branch (and any sub-branches) into another conversation.':'No other conversations yet.'}</small></span></label>
    <div class="xsub off" id="pmExistSub">
      <input type="text" id="pmFilter" class="pm-input" placeholder="Filter conversations…" autocomplete="off">
      <select id="pmTarget" class="pm-select" size="${Math.min(5,Math.max(2,others.length))}"></select>
      <div class="pm-note" id="pmAnchorNote"></div>
    </div>
    <div class="pm-sec">Original branch</div>
    <label class="xopt"><input type="radio" name="pmOrig" value="keep" checked><span><b>Keep in “${esc(trunc(cur.title||'this conversation',40))}”</b></span></label>
    <label class="xopt"><input type="radio" name="pmOrig" value="remove"><span><b>Remove from “${esc(trunc(cur.title||'this conversation',40))}”</b><small>Deletes the original branch${sub.length>1?` and its ${sub.length-1} sub-branch${sub.length>2?'es':''}`:''} after moving.</small></span></label>
    ${scopedCards.length?`<div id="pmCardsBox" class="xsub" style="margin-left:0;margin-top:6px"></div>`:''}
  </div>`,async()=>{
    const dest=document.querySelector('[name=pmDest]:checked')?.value||'new';
    const orig=document.querySelector('[name=pmOrig]:checked')?.value||'keep';
    const copyCards=orig==='remove'?true:!!($('#pmCopyCards')||{}).checked;
    try{
      const src=contentOf(cur);
      let originShares=[];
      if(io.sharing.publish&&io.sharing.list){
        try{originShares=(await io.sharing.list()).filter(s=>s&&s.key&&s.convId===cur.id&&s.branchId===tid).map(s=>s.id)}catch(_){}
      }
      let destId='',destTitle='',newTid=null,destHasWiki=false,tMap=null,mMap=null,carryCards=true;
      if(dest==='new'){
        const titleInput=($('#pmTitle')&&$('#pmTitle').value.trim())||defTitle;
        const extractChecked=!isClip&&!!firstUserMsg&&!!($('#pmExtractDoc')&&$('#pmExtractDoc').checked);
        const newId='c'+Date.now().toString(36)+rid().slice(0,4);
        let res=null,promotedAsDoc=false;
        if(extractChecked){
          const docTextIn=($('#pmDocText')&&$('#pmDocText').value)||'';
          const keepReplies=hasRepliesAfter&&!!($('#pmKeepReplies')&&$('#pmKeepReplies').checked);
          const firstQuestion=keepReplies?(($('#pmFirstQ')&&$('#pmFirstQ').value.trim())||''):'';
          res=extractMsgToDocConv(src,tid,firstUserMid,{id:newId,title:titleInput,docText:docTextIn,firstQuestion,keepReplies,originShares});
          promotedAsDoc=true;
          carryCards=keepReplies;
        }else{
          const clipAsDoc=isClip?!!($('#pmClipDoc')&&$('#pmClipDoc').checked):false;
          res=promoteBranchToConv(src,tid,{id:newId,title:titleInput,clipAsDoc,originShares});
          promotedAsDoc=!!(res&&res.promotedAsDoc);
        }
        if(!res)throw new Error('Could not promote that branch.');
        if(res.docText!=null){
          const stored=await storeDocFile(res.conv,'text',null,res.docText);
          if(!stored)res.conv.doc.text=res.docText;
          cacheDocBlob(newId,res.docText);
        }
        const saved=await io.store.save(newId,res.conv,0);
        if(!saved||!saved.rev)throw new Error('Could not save the new conversation.');
        const initUi={open:promotedAsDoc?['doc','main']:['main',tid],collapsed:[],sizes:{},layout:'cols',view:'panes'};
        if(io.layout)await io.layout.put(newId,initUi).catch(()=>{});
        await idxWrite(res.conv,res.docText!=null?[res.docText]:null).catch(()=>{});
        destId=newId;destTitle=res.conv.title;tMap=res.tMap;mMap=res.mMap;
      }else{
        const targetId=$('#pmTarget')&&$('#pmTarget').value;
        if(!targetId)throw new Error('Choose a destination conversation.');
        let dst=await io.store.get(targetId);
        if(!dst)throw new Error('Could not load the destination conversation.');
        let grafted=graftBranchIntoConv(src,tid,dst,{makeId:(p)=>p+rid(),originShares});
        if(!grafted)throw new Error('Could not move that branch.');
        let saved=await io.store.save(targetId,grafted.conv,dst.rev||0);
        if(saved&&saved.current){
          dst=saved.current;
          grafted=graftBranchIntoConv(src,tid,dst,{makeId:(p)=>p+rid(),originShares});
          saved=await io.store.save(targetId,grafted.conv,dst.rev||0);
        }
        if(!saved||!saved.rev)throw new Error('Could not save the destination conversation.');
        await idxWrite(grafted.conv,null).catch(()=>{});
        destId=targetId;destTitle=grafted.conv.title;newTid=grafted.newTid;tMap=grafted.tMap;mMap=grafted.mMap;
        destHasWiki=!!(grafted.conv.wiki&&grafted.conv.wiki.pages&&Object.keys(grafted.conv.wiki.pages).length);
      }
      if(scopedCards.length&&copyCards&&carryCards&&tMap&&mMap){
        const mode=orig==='remove'?'move':'copy';
        for(const k of scopedCards){
          const mapped=remapCardForMove(k,destId,destTitle,tMap,mMap,mode,()=>'k'+rid()+rid());
          if(mapped)await putCard(mapped);
        }
      }
      if(orig==='remove'){
        deleteBranch(tid);await flushNow();
      }
      await loadList();invalidate('conv-list');
      await openConv(destId,{atTop:dest==='new'});
      if(newTid)openThread(newTid);
      toast(dest==='new'
        ?`Promoted to “${trunc(destTitle,44)}”.`
        :`Added to “${trunc(destTitle,40)}”${destHasWiki?' — open Wiki to fold it in':''}.`);
    }catch(e){
      console.warn(e);
      toast((e&&e.message)||'Could not move that branch.');
    }
  },{ok:'Promote',kind:'primary',wide:true,focus:'#pmTitle'});
  const newSub=$('#pmNewSub'),existSub=$('#pmExistSub'),filterEl=$('#pmFilter'),targetEl=$('#pmTarget'),noteEl=$('#pmAnchorNote'),cardsBox=$('#pmCardsBox'),okBtn=$('#mOk');
  const extCb=$('#pmExtractDoc'),extBox=$('#pmExtractBox'),docTa=$('#pmDocText'),keepCb=$('#pmKeepReplies'),fqWrap=$('#pmFirstQWrap'),fqIn=$('#pmFirstQ'),extNote=$('#pmExtractNote');
  if(docTa)docTa.value=guessed.docText;
  if(fqIn)fqIn.value=guessed.firstQuestion;
  const renderTargets=()=>{
    if(!targetEl)return;
    const q=((filterEl&&filterEl.value)||'').trim().toLowerCase();
    const curVal=targetEl.value;
    const hits=q?others.filter(c=>(c.title||'').toLowerCase().includes(q)||(c.folder||'').toLowerCase().includes(q)):others;
    targetEl.innerHTML='';
    for(const c of hits){
      const o=document.createElement('option');
      o.value=c.id;
      const tags=[c.wikiPages?'Wiki':'',c.doc?'Doc':'',c.folder?c.folder:''].filter(Boolean);
      o.textContent=(c.title||'Untitled')+(tags.length?` (${tags.join(' · ')})`:'');
      targetEl.append(o);
    }
    if(hits.some(c=>c.id===curVal))targetEl.value=curVal;
    else if(hits.length)targetEl.value=hits[0].id;
    syncNote();
  };
  const syncNote=()=>{
    if(!noteEl)return;
    const sel=others.find(c=>c.id===(targetEl&&targetEl.value));
    const notes=[];
    if(!isClip){
      const sameDoc=t.anchorMsg==='DOC'&&cur.doc&&cur.doc.assetId&&sel&&sel.asset&&sel.asset===cur.doc.assetId;
      if(!sameDoc)notes.push('Attaches as a standalone clipped branch (earlier messages from this conversation stay here).');
    }
    if(sel&&sel.wikiPages)notes.push('This conversation has a Wiki — you can fold this branch into it right after moving.');
    noteEl.textContent=notes.join(' ');
  };
  const syncCards=()=>{
    if(!cardsBox)return;
    const orig=document.querySelector('[name=pmOrig]:checked')?.value||'keep';
    const n=scopedCards.length,lbl=`${n} flashcard${n===1?'':'s'}`;
    if(orig==='remove')cardsBox.innerHTML=`<div class="pm-note">Its ${lbl} will move along (keeping your review history).</div>`;
    else cardsBox.innerHTML=`<label><input type="checkbox" id="pmCopyCards" checked><span>Copy its ${lbl} into the destination’s inbox</span></label>`;
  };
  const syncDest=()=>{
    const dest=document.querySelector('[name=pmDest]:checked')?.value||'new';
    const extOn=dest==='new'&&!!(extCb&&extCb.checked);
    const keepOn=hasRepliesAfter&&!!(keepCb&&keepCb.checked);
    if(newSub)newSub.classList.toggle('off',dest!=='new');
    if(existSub)existSub.classList.toggle('off',dest!=='existing');
    if(extBox)extBox.hidden=!extOn;
    if(fqWrap)fqWrap.hidden=!keepOn;
    let extErr='';
    if(extOn){
      const hasDoc=!!((docTa&&docTa.value.trim())||firstImgCount);
      if(!hasDoc)extErr='Add some document text first.';
      else if(keepOn&&!(fqIn&&fqIn.value.trim()))extErr='Enter a short first question to keep existing replies, or uncheck “Keep existing replies” for a fresh document.';
    }
    if(extNote)extNote.textContent=extErr;
    if(okBtn){
      okBtn.textContent=dest==='new'?(extOn?'Extract to document':'Promote'):'Move branch';
      okBtn.disabled=(dest==='existing'&&!(targetEl&&targetEl.value))||!!extErr;
    }
  };
  renderTargets();syncCards();syncDest();
  document.querySelectorAll('#mBody [name=pmDest]').forEach(r=>r.addEventListener('change',syncDest));
  document.querySelectorAll('#mBody [name=pmOrig]').forEach(r=>r.addEventListener('change',syncCards));
  if(extCb)extCb.addEventListener('change',syncDest);
  if(keepCb)keepCb.addEventListener('change',syncDest);
  if(docTa)docTa.addEventListener('input',syncDest);
  if(fqIn)fqIn.addEventListener('input',syncDest);
  if(filterEl)filterEl.addEventListener('input',()=>{renderTargets();syncDest()});
  if(targetEl)targetEl.addEventListener('change',()=>{syncNote();syncDest()});
}
// --- extract a user message into a standalone document conversation ---
async function openExtractDoc(tid,mid){
  const cur=state.conv;
  if(!cur||!tid||!mid||!cur.threads?.[tid]||!cur.msgs?.[mid])return;
  const msg=cur.msgs[mid];
  if(msg.role!=='user')return;
  const ord=Array.isArray(cur.order[tid])?cur.order[tid]:[];
  const idx=ord.indexOf(mid);
  if(idx<0)return;
  if(streaming.has(tid)||(ord.slice(idx).some(id=>cur.msgs[id]&&cur.msgs[id].pending))){
    toast('Wait for the current reply to finish first.');return;
  }
  await flushNow();
  const hasReplies=ord.slice(idx+1).some(id=>cur.msgs[id]);
  const guessed=guessDocAndQuestion(msg.content||'');
  const imgCount=Array.isArray(msg.images)?msg.images.length:0;
  const firstLine=(guessed.docText||'').split('\n').map(l=>l.trim()).find(Boolean)||'';
  const defTitle=trunc(firstLine.replace(/^#+\s*/,'').replace(/^\*\*|\*\*$/g,'')||cur.title||'Extracted document',60);
  askConfirm('Extract to document conversation',`<div class="xopts">
    <label class="pm-lbl" for="exTitle" style="margin-top:0">Conversation title</label>
    <input type="text" id="exTitle" class="pm-input" value="${esc(defTitle)}" placeholder="Document title">
    <label class="pm-lbl" for="exDocText">Document text</label>
    <textarea id="exDocText" class="pm-ta" rows="7" placeholder="Source text for the Document pane"></textarea>
    ${imgCount?`<div class="pm-note">Includes ${imgCount} attached image${imgCount===1?'':'s'} from this message.</div>`:''}
    ${hasReplies?`<label style="margin-top:8px"><input type="checkbox" id="exKeepReplies" checked><span>Keep existing replies <small>Uncheck to create a fresh document-only conversation.</small></span></label>
    <div id="exFirstQWrap">
      <label class="pm-lbl" for="exFirstQ">First question</label>
      <input type="text" id="exFirstQ" class="pm-input" placeholder="Short question for the first turn (required to keep replies)">
    </div>`:`<div class="pm-note" style="margin-top:6px">Creates a new document conversation with an empty main thread.</div>`}
    <div class="pm-note" id="exNote"></div>
  </div>`,async()=>{
    try{
      const src=contentOf(cur);
      const titleInput=($('#exTitle')&&$('#exTitle').value.trim())||defTitle;
      const docTextIn=($('#exDocText')&&$('#exDocText').value)||'';
      const keepReplies=hasReplies&&!!($('#exKeepReplies')&&$('#exKeepReplies').checked);
      const firstQuestion=keepReplies?(($('#exFirstQ')&&$('#exFirstQ').value.trim())||''):'';
      const newId='c'+Date.now().toString(36)+rid().slice(0,4);
      const res=extractMsgToDocConv(src,tid,mid,{id:newId,title:titleInput,docText:docTextIn,firstQuestion,keepReplies});
      if(!res)throw new Error('Could not extract that message into a document.');
      const stored=await storeDocFile(res.conv,'text',null,res.docText);
      if(!stored)res.conv.doc.text=res.docText;
      cacheDocBlob(newId,res.docText);
      const saved=await io.store.save(newId,res.conv,0);
      if(!saved||!saved.rev)throw new Error('Could not save the new conversation.');
      const initUi={open:['doc','main'],collapsed:[],sizes:{},layout:'cols',view:'panes'};
      if(io.layout)await io.layout.put(newId,initUi).catch(()=>{});
      await idxWrite(res.conv,[res.docText]).catch(()=>{});
      if(keepReplies&&res.tMap&&res.mMap){
        await loadCards();
        const scoped=[...app.CARDS.values()].filter(k=>k.conv===cur.id&&!k.fix&&(res.tMap.has(k.thread)||(k.at&&res.tMap.has(k.at.thread))));
        for(const k of scoped){
          const mapped=remapCardForMove(k,newId,res.conv.title,res.tMap,res.mMap,'copy',()=>'k'+rid()+rid());
          if(mapped)await putCard(mapped);
        }
      }
      await loadList();invalidate('conv-list');
      await openConv(newId,{atTop:true});
      toast(`Created document conversation “${trunc(res.conv.title,44)}”.`);
    }catch(e){
      console.warn(e);
      toast((e&&e.message)||'Could not extract to document.');
    }
  },{ok:'Extract to document',kind:'primary',wide:true,focus:hasReplies&&!guessed.firstQuestion?'#exFirstQ':'#exTitle'});
  const docTa=$('#exDocText'),keepCb=$('#exKeepReplies'),fqWrap=$('#exFirstQWrap'),fqIn=$('#exFirstQ'),noteEl=$('#exNote'),okBtn=$('#mOk');
  if(docTa)docTa.value=guessed.docText;
  if(fqIn)fqIn.value=guessed.firstQuestion;
  const sync=()=>{
    const keepOn=hasReplies&&!!(keepCb&&keepCb.checked);
    if(fqWrap)fqWrap.hidden=!keepOn;
    const hasDoc=!!((docTa&&docTa.value.trim())||imgCount);
    let err='';
    if(!hasDoc)err='Add some document text first.';
    else if(keepOn&&!(fqIn&&fqIn.value.trim()))err='Enter a short first question to keep existing replies, or uncheck “Keep existing replies” for a fresh document.';
    if(noteEl)noteEl.textContent=err;
    if(okBtn)okBtn.disabled=!!err;
  };
  sync();
  if(keepCb)keepCb.addEventListener('change',sync);
  if(docTa)docTa.addEventListener('input',sync);
  if(fqIn)fqIn.addEventListener('input',sync);
}
// --- import & hosted-link sync ---
async function refreshShareSync(convId){
  if(!convId||!io.shareSync||!String(convId).startsWith('cshare-')){state.shareSync=null;return}
  try{
    const rec=await io.shareSync.get(convId);
    if(state.conv&&state.conv.id===convId){
      const next=rec&&rec.shareId&&rec.key?{...rec,convId}:null;
      const changed=!!state.shareSync!==!!next||(next&&state.shareSync&&next.syncedAt!==state.shareSync.syncedAt);
      state.shareSync=next;
      if(changed)app.syncConvMenus();
    }
  }catch(_){
    if(state.conv&&state.conv.id===convId&&state.shareSync){state.shareSync=null;app.syncConvMenus()}
  }
}
function fresh(c){
  const bad=[];if(!c||typeof c!=='object'||!c.threads||!c.msgs||!c.order||typeof c.threads!=='object'||typeof c.msgs!=='object')return ['not a conversation'];
  for(const m of Object.values(c.msgs)){if(!m||!['user','assistant','note'].includes(m.role))bad.push('a message of an unknown kind');else for(const k of ['content','text'])if(m[k]!=null&&typeof m[k]!=='string')bad.push('a message that isn’t text')}
  return bad.concat(ThreadOps.check(c));
}
async function prepareImportedConv(src,files,o={}){
  const c=JSON.parse(JSON.stringify(src)),made=o.made||new Map(),assetMap=o.assetMap||{};
  const restore=async(rec)=>{if(!rec||typeof rec!=='object')return;
    if(rec.asset){const f=files[rec.asset];const old=rec.asset;delete rec.asset;delete rec.data;
      if(assetMap[old]){rec.asset=assetMap[old];return}
      if(!f||typeof f.data!=='string')return;
      if(!made.has(old)){const stored=(await storeImages([{blob:b64Blob(f.data,f.type),type:f.type,w:rec.w,h:rec.h}]))[0];made.set(old,stored);if(stored.asset)assetMap[old]=stored.asset}
      const r=made.get(old);if(r.asset)rec.asset=r.asset;else rec.data=r.data;return}
    if(rec.data!=null){try{parseInlineImageDataUrl(rec.data)}catch(_){delete rec.data}}};
  for(const k of ['rev','ui','trashed','archived','pinned','folder','dropCards','cards','originShares'])delete c[k];
  const {tMap,mMap}=o.salt?await deterministicRemapConvIds(c,o.salt):remapConvIds(c,(p)=>p+rid());
  c.id=o.id;c.title=typeof c.title==='string'&&c.title?c.title:'Shared conversation';c.created=+c.created||Date.now();c.updated=Date.now();c.nextColor=+c.nextColor||0;
  for(const m of Object.values(c.msgs)){if(m.content==null&&typeof m.text==='string'){m.content=m.text;delete m.text}for(const f of [...app.LOCAL_MSG,'run','runFrom','runSourceIds'])delete m[f];for(const im of m.images||[])await restore(im)}
  if(c.doc){
    if(typeof c.doc!=='object'){delete c.doc}
    else{
      const oldDocAsset=c.doc.assetId;
      const a=oldDocAsset&&files[oldDocAsset];delete c.doc.assetId;
      if(oldDocAsset&&assetMap[oldDocAsset]){c.doc.assetId=assetMap[oldDocAsset]}
      else if(a){const blob=b64Blob(a.data,a.type),pdf=c.doc.kind==='pdf';if(!await storeDocFile(c,c.doc.kind,blob,pdf?null:await blob.text()))c.doc.left=true;else if(c.doc.assetId)assetMap[oldDocAsset]=c.doc.assetId}
      else if(typeof c.doc.text==='string'){const txt=c.doc.text;delete c.doc.text;if(!await storeDocFile(c,c.doc.kind,null,txt))c.doc.text=txt}
      else if(c.doc.text==null)c.doc.left=true;
      for(const im of Object.values(c.doc.images||{}))await restore(im);
      for(const t of Object.values(c.threads||{}))if(t&&t.anchorShot)await restore(t.anchorShot);
    }
  }
  for(const t of Object.values(c.threads||{})){
    if(!t)continue;
    if(t.anchorPage!=null){const p=normalizePageIndex(t.anchorPage);if(p==null)delete t.anchorPage;else t.anchorPage=p}
    if(t.anchorEnd!=null){
      const pe=typeof t.anchorEnd==='object'?normalizePageIndex(t.anchorEnd.page):null;
      if(pe==null||t.anchorPage==null||pe<=t.anchorPage)delete t.anchorEnd;
      else t.anchorEnd={...t.anchorEnd,page:pe};
    }
    for(const im of t.anchorImages||[])await restore(im);
  }
  if(c.wiki){
    if(typeof c.wiki!=='object'||!c.wiki.pages||typeof c.wiki.pages!=='object'){delete c.wiki}
    else{
      const cleanPages={};
      for(const [pid,p] of Object.entries(c.wiki.pages)){
        if(!p||typeof p!=='object'||typeof p.content!=='string')continue;
        cleanPages[pid]={id:String(p.id||pid),title:typeof p.title==='string'&&p.title?p.title:pid,kind:p.kind==='html'?'html':'md',content:p.content,updated:+p.updated||Date.now()};
      }
      const ids=Object.keys(cleanPages);
      if(!ids.length){delete c.wiki}
      else{
        const ord=(Array.isArray(c.wiki.order)?c.wiki.order:ids).filter(pid=>!!cleanPages[pid]);
        for(const pid of ids)if(!ord.includes(pid))ord.push(pid);
        const done={};
        if(c.wiki.done&&typeof c.wiki.done==='object'){for(const [k,v] of Object.entries(c.wiki.done))if(c.threads[k]&&c.msgs[v])done[k]=v}
        const chats={};
        if(c.wiki.chats&&typeof c.wiki.chats==='object'){
          for(const [cid,ch] of Object.entries(c.wiki.chats)){
            if(!ch||typeof ch!=='object'||!Array.isArray(ch.msgs))continue;
            const ms=ch.msgs.filter(x=>x&&(x.role==='user'||x.role==='assistant')&&typeof x.content==='string').map(x=>({role:x.role,content:x.content,...(Array.isArray(x.steps)?{steps:x.steps.filter(s=>s&&typeof s.label==='string').map(s=>({label:s.label,done:true}))}:{})}));
            if(ms.length)chats[cid]={id:String(ch.id||cid),title:typeof ch.title==='string'?ch.title:'Wiki edit',created:+ch.created||Date.now(),updated:+ch.updated||Date.now(),msgs:ms};
          }
        }
        const edits=Array.isArray(c.wiki.edits)?c.wiki.edits.filter(ed=>ed&&typeof ed==='object'&&typeof ed.pageId==='string'&&typeof ed.after==='string').slice(0,25).map(ed=>({id:String(ed.id||'we_'+rid()),ts:+ed.ts||Date.now(),pageId:ed.pageId,pageTitle:typeof ed.pageTitle==='string'?ed.pageTitle:ed.pageId,pageKind:ed.pageKind==='html'?'html':'md',quote:typeof ed.quote==='string'?ed.quote:'',label:typeof ed.label==='string'?ed.label:'Updated page',before:typeof ed.before==='string'?ed.before:'',after:ed.after,chatId:typeof ed.chatId==='string'?ed.chatId:''})):[];
        c.wiki={pages:cleanPages,order:ord,done,updated:+c.wiki.updated||Date.now(),...(typeof c.wiki.title==='string'&&c.wiki.title?{title:c.wiki.title}:{}),...(Object.keys(chats).length?{chats,activeChat:chats[c.wiki.activeChat]?c.wiki.activeChat:''}:{}),...(edits.length?{edits}:{})};
      }
    }
  }
  if(c.floatWidgets){
    if(typeof c.floatWidgets!=='object'||!c.floatWidgets.items||typeof c.floatWidgets.items!=='object'){delete c.floatWidgets}
    else{
      const cleanItems={};
      for(const [wid,w] of Object.entries(c.floatWidgets.items)){
        if(!w||typeof w!=='object'||typeof w.src!=='string'||!w.src.trim())continue;
        cleanItems[wid]={id:String(w.id||wid),title:typeof w.title==='string'&&w.title.trim()?w.title.trim().slice(0,40):'Widget',src:w.src};
      }
      const ids=Object.keys(cleanItems);
      if(!ids.length){delete c.floatWidgets}
      else{
        const ord=(Array.isArray(c.floatWidgets.order)?c.floatWidgets.order:ids).filter(wid=>!!cleanItems[wid]);
        for(const wid of ids)if(!ord.includes(wid))ord.push(wid);
        c.floatWidgets={items:cleanItems,order:ord};
      }
    }
  }
  return {conv:c,tMap,mMap,restore,assetMap};
}
async function importCardsForConv(d,oldConvId,newConvId,c,tMap,mMap,restore,dedupeExisting=false){
  let nc=0;
  let existingCards=[];
  if(dedupeExisting){await loadCards();existingCards=[...app.CARDS.values()].filter(k=>k.conv===newConvId)}
  for(const k of Array.isArray(d.cards)?d.cards:[]){
    if(!k||typeof k.front!=='string'||typeof k.back!=='string'||!k.front.trim()||(k.conv&&k.conv!==oldConvId))continue;
    if(dedupeExisting&&isCardDuplicate(k,existingCards))continue;
    const newThread=(k.thread&&tMap.get(k.thread))||'main';
    const newAt=k.at&&typeof k.at==='object'&&mMap.has(k.at.msg)?{...k.at,msg:mMap.get(k.at.msg),thread:tMap.get(k.at.thread)||c.msgs[mMap.get(k.at.msg)].thread}:null;
    const card={id:'k'+rid()+rid(),conv:newConvId,convTitle:c.title,thread:c.threads[newThread]?newThread:'main',at:newAt,where:typeof k.where==='string'?k.where:'',src:typeof k.src==='string'?k.src:'',front:k.front,back:k.back,status:'inbox',created:Date.now(),due:null,fsrs:null,reviews:[]};
    if(k.quote&&typeof k.quote.text==='string')card.quote=k.quote.msg&&mMap.has(k.quote.msg)?{...k.quote,msg:mMap.get(k.quote.msg)}:{...k.quote};
    if(k.image&&typeof k.image==='object'){card.image={...k.image};await restore(card.image);if(!card.image.asset&&!card.image.data)delete card.image}
    await putCard(card);existingCards.push(card);nc++;
  }
  return nc;
}
async function importDigressData(d,kind='file',linkId=null,opts={}){
  if(!d||d.digress!==DIGRESS_V||!Array.isArray(d.conversations)||!d.conversations.length){toast(d&&d.digress>DIGRESS_V?`That ${kind} is from a newer Digress. Update this one to open it.`:`That isn’t a Digress ${kind}.`);return false}
  await io.ready;if(!io.store){toast('Nothing can be saved here, so it can’t be imported.');return false}
  const files=d.files&&typeof d.files==='object'?d.files:{},made=new Map();
  let first=null,n=0,nc=0;
  for(const [i,src] of d.conversations.entries()){
    const problems=fresh(src);
    if(problems.length){console.warn('import: skipped a conversation',problems);toast(`Part of that ${kind} is damaged, so it was left out.`);continue}
    const old=src.id;
    const id=linkId?(i===0?linkId:linkId+'-'+i):'c'+Date.now().toString(36)+rid().slice(0,4);
    const useSync=i===0&&opts.hostedSync&&opts.hostedSync.shareId&&opts.hostedSync.key;
    const salt=useSync?(opts.hostedSync.salt||Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('')):null;
    const remoteHash=useSync?await convSyncHash(src):null;
    const {conv:c,tMap,mMap,restore,assetMap}=await prepareImportedConv(src,files,{id,salt,made,assetMap:{}});
    if(opts.titleSuffix&&i===0)c.title=c.title+opts.titleSuffix;
    try{const r=await io.store.save(id,c,0);if(linkId&&r?.current){toast('This link has already been imported.');continue}if(!r||!r.rev)throw new Error('not saved')}catch(e){console.warn(e);toast('Couldn’t save the imported conversation.');continue}
    if(useSync&&io.shareSync){
      const localBaseHash=await convSyncHash(c);
      await io.shareSync.put(id,{shareId:opts.hostedSync.shareId,key:opts.hostedSync.key,salt,remoteHash,localBaseHash,base:canonicalConvForSync(c),assetMap,syncedAt:Date.now(),expires:opts.hostedSync.expires||0}).catch(()=>{});
    }
    n++;first=first||{id,title:c.title,hasWiki:!!(c.wiki&&c.wiki.pages&&Object.keys(c.wiki.pages).length)};
    nc+=await importCardsForConv(d,old,id,c,tMap,mMap,restore,false);
  }
  if(!first)return false;
  await loadList();invalidate('conv-list');await openConv(first.id,{atTop:true});
  if(first.hasWiki)openWikiPane();
  toast(`Opened “${trunc(first.title,50)}”${n>1?` and ${n-1} more`:''}${nc?`, with ${nc} card${nc>1?'s':''} in your inbox`:''}.${window.DemoReplies?' It’s kept only in this browser; delete it from the sidebar to remove it.':''}`);
  return true;
}
async function applyHostedReplacement(convId,existing,nextConv,d,oldConvId,tMap,mMap,restore,syncMeta){
  const rev=(state.conv&&state.conv.id===convId&&state.conv.rev)||existing.rev||0;
  let saved=await io.store.save(convId,nextConv,rev);
  if(saved&&saved.current){
    saved=await io.store.save(convId,nextConv,saved.current.rev||0);
  }
  if(!saved||!saved.rev)throw new Error('Could not save the updated conversation.');
  nextConv.rev=saved.rev;
  const nc=await importCardsForConv(d,oldConvId,convId,nextConv,tMap,mMap,restore,true);
  if(io.shareSync&&syncMeta){
    await io.shareSync.put(convId,syncMeta).catch(()=>{});
  }
  await idxWrite(nextConv,null).catch(()=>{});
  await loadList();invalidate('conv-list');
  if(state.conv&&state.conv.id===convId){
    const prevUi=state.conv.ui;
    nextConv.ui=prevUi;
    setConv(nextConv);
    if(nextConv.wiki&&Object.keys(nextConv.wiki.pages||{}).length&&!state.conv.ui.open.includes('wiki'))openWikiPane();
  }else{
    await openConv(convId);
    if(nextConv.wiki&&Object.keys(nextConv.wiki.pages||{}).length)openWikiPane();
  }
  return nc;
}
async function handleHostedUpdate(convId,existing,syncRec,d,snapshot,shareId,shareKey,fromManual=false){
  if(!d||d.digress!==DIGRESS_V||!Array.isArray(d.conversations)||!d.conversations.length){toast('That link is damaged and couldn’t be read.');return false}
  const c0=d.conversations[0];
  if(!c0||fresh(c0).length){toast('That share link is damaged and couldn’t be opened.');return false}
  const newRemoteHash=await convSyncHash(c0);
  if(syncRec&&syncRec.remoteHash&&syncRec.remoteHash===newRemoteHash&&!existing.trashed){
    if(io.shareSync)await io.shareSync.put(convId,{...syncRec,syncedAt:Date.now(),expires:snapshot.expires||syncRec.expires||0}).catch(()=>{});
    refreshShareSync(convId);
    if(fromManual){toast('Already up to date.');return true}
    const title=esc(trunc(existing.title||'Shared conversation',80));
    return new Promise(resolve=>askConfirm('Already imported',`<p>You already have the latest version of “${title}”.</p>`,
      async()=>{await openConv(convId);resolve(true)},
      {ok:'Open existing copy',kind:'primary',onCancel:()=>resolve(false)}));
  }
  const files=d.files&&typeof d.files==='object'?d.files:{};
  const salt=(syncRec&&syncRec.salt)||Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');
  const prevAssetMap=(syncRec&&syncRec.assetMap)?{...syncRec.assetMap}:{};
  const {conv:theirs,tMap,mMap,restore,assetMap}=await prepareImportedConv(c0,files,{id:convId,salt,assetMap:prevAssetMap});
  preserveLocalDocOnUpdate(existing,theirs);
  const localHash=await convSyncHash(existing);
  const localEdited=!syncRec||!syncRec.localBaseHash||localHash!==syncRec.localBaseHash;
  const title=esc(trunc(theirs.title||existing.title||'Shared conversation',80));
  const nMsgs=Object.keys(theirs.msgs||{}).length;
  const nBranches=Object.values(theirs.threads||{}).filter(t=>t&&t.parent&&!t.alt).length;
  const nWiki=theirs.wiki&&theirs.wiki.pages?Object.keys(theirs.wiki.pages).length:0;
  const stats=[`${nMsgs} message${nMsgs===1?'':'s'}`];
  if(nBranches)stats.push(`${nBranches} branch${nBranches===1?'':'es'}`);
  if(nWiki)stats.push(`${nWiki} Wiki page${nWiki===1?'':'s'}`);

  const baseSync=canonicalConvForSync(theirs);
  const baseHash=await convSyncHash(theirs);
  const makeSyncMeta=()=>({
    shareId,key:shareKey,salt,remoteHash:newRemoteHash,
    localBaseHash:baseHash,base:baseSync,assetMap,
    syncedAt:Date.now(),expires:snapshot.expires||0,
  });

  if(existing.trashed){
    return new Promise(resolve=>askConfirm('Update available (in Trash)',`<p>Your copy of “${title}” is in Trash, and a newer version is available (${esc(stats.join(' · '))}).</p>
      <div class="xopts">
        <label class="xopt"><input type="radio" name="upAct" value="restore" checked><span><b>Restore and update</b><small>Brings it back from Trash with the latest updates.</small></span></label>
        <label class="xopt"><input type="radio" name="upAct" value="separate"><span><b>Open as a separate copy</b><small>Leaves the trashed copy untouched and imports fresh.</small></span></label>
      </div>`,async()=>{
        const act=document.querySelector('[name=upAct]:checked')?.value||'restore';
        try{
          if(act==='separate'){resolve(await importDigressData(d,'link',null,{titleSuffix:' (updated)'}));return}
          await app.restoreConv(convId);
          const freshExisting=await io.store.get(convId)||existing;
          applyPersonalFields(freshExisting,theirs);
          delete theirs.trashed;
          const sm=makeSyncMeta();
          const nc=await applyHostedReplacement(convId,freshExisting,theirs,d,c0.id,tMap,mMap,restore,sm);
          toast(`Restored and updated “${trunc(theirs.title,44)}”${nc?` (+${nc} card${nc===1?'':'s'})`:''}.`);
          resolve(true);
        }catch(e){toast((e&&e.message)||'Could not update.');resolve(false)}
      },{ok:'Continue',kind:'primary',wide:true,onCancel:()=>resolve(false)}));
  }

  if(!localEdited){
    return new Promise(resolve=>askConfirm('Update available',`<p>A newer version of <b>“${title}”</b> is available (${esc(stats.join(' · '))}).</p>
      <div class="xopts">
        <label class="xopt"><input type="radio" name="upAct" value="update" checked><span><b>Update my copy</b><small>Replaces with the latest version while keeping your layout, reading mark, folder, and any document you attached.</small></span></label>
        <label class="xopt"><input type="radio" name="upAct" value="separate"><span><b>Open as a separate copy</b><small>Keeps your existing copy and imports this version alongside it.</small></span></label>
      </div>`,async()=>{
        const act=document.querySelector('[name=upAct]:checked')?.value||'update';
        try{
          if(act==='separate'){resolve(await importDigressData(d,'link',null,{titleSuffix:' (updated)'}));return}
          applyPersonalFields(existing,theirs);
          const sm=makeSyncMeta();
          const nc=await applyHostedReplacement(convId,existing,theirs,d,c0.id,tMap,mMap,restore,sm);
          toast(`Updated “${trunc(theirs.title,44)}”${nc?` (+${nc} new card${nc===1?'':'s'})`:''}.`);
          resolve(true);
        }catch(e){toast((e&&e.message)||'Could not update.');resolve(false)}
      },{ok:'Update',kind:'primary',wide:true,onCancel:()=>resolve(false)}));
  }

  // Recipient edited locally: test 3-way merge cleanly in memory first.
  const mergeRes=syncRec&&syncRec.base
    ?mergeSharedUpdate(syncRec.base,existing,theirs,ThreadOps,{newId:(k)=>(k==='t'?'t':'m')+rid()})
    :{ok:false,reason:'This copy was imported before sync tracking was added.'};
  const mergeParts=[];
  if(mergeRes.ok){
    if(mergeRes.stats.addedMsgs)mergeParts.push(`+${mergeRes.stats.addedMsgs} message${mergeRes.stats.addedMsgs===1?'':'s'}`);
    if(mergeRes.stats.addedBranches)mergeParts.push(`+${mergeRes.stats.addedBranches} branch${mergeRes.stats.addedBranches===1?'':'es'}`);
    if(mergeRes.stats.addedWikiPages)mergeParts.push(`+${mergeRes.stats.addedWikiPages} Wiki page${mergeRes.stats.addedWikiPages===1?'':'s'}`);
  }
  return new Promise(resolve=>askConfirm('Update available (local changes)',`<p>A newer version of <b>“${title}”</b> is available (${esc(stats.join(' · '))}), and you’ve made local changes to your copy.</p>
    <div class="xopts">
      ${mergeRes.ok
        ?`<label class="xopt"><input type="radio" name="upAct" value="merge" checked><span><b>Merge updates</b><small>Keeps your local branches and edits, and pulls in the author’s updates${mergeParts.length?' ('+esc(mergeParts.join(', '))+')':''}.</small></span></label>`
        :`<div class="pm-note">Automatic merge isn’t available here (${esc(mergeRes.reason)}). Choose how to handle the update:</div>`}
      <label class="xopt"><input type="radio" name="upAct" value="separate"${mergeRes.ok?'':' checked'}><span><b>Open as a separate copy</b><small>Leaves your edited copy untouched and imports the update as a new conversation.</small></span></label>
      <label class="xopt"><input type="radio" name="upAct" value="replace"><span><b>Replace my copy</b><small>Overwrites your copy with the latest version (your local messages and branches here will be replaced; personal folder, reading mark, and card reviews stay).</small></span></label>
    </div>`,async()=>{
      const act=document.querySelector('[name=upAct]:checked')?.value||(mergeRes.ok?'merge':'separate');
      try{
        if(act==='separate'){resolve(await importDigressData(d,'link',null,{titleSuffix:' (updated)'}));return}
        const chosen=act==='merge'&&mergeRes.ok?mergeRes.conv:theirs;
        if(act==='replace')applyPersonalFields(existing,chosen);
        const sm=makeSyncMeta();
        const nc=await applyHostedReplacement(convId,existing,chosen,d,c0.id,tMap,mMap,restore,sm);
        toast(act==='merge'
          ?`Merged updates into “${trunc(chosen.title,44)}”${nc?` (+${nc} new card${nc===1?'':'s'})`:''}.`
          :`Replaced “${trunc(chosen.title,44)}” with the latest version${nc?` (+${nc} new card${nc===1?'':'s'})`:''}.`);
        resolve(true);
      }catch(e){toast((e&&e.message)||'Could not update.');resolve(false)}
    },{ok:mergeRes.ok?'Merge updates':'Continue',kind:'primary',wide:true,onCancel:()=>resolve(false)}));
}
async function checkSharedUpdates(convId){
  if(!convId||!io.shareSync)return;
  await flushNow();
  let syncRec=null;
  try{syncRec=await io.shareSync.get(convId)}catch(_){}
  if(!syncRec||!syncRec.shareId||!syncRec.key){toast('This conversation isn’t linked to a hosted share.');return}
  setStatus('Checking for updates…');
  try{
    const existing=await convFull(convId);
    const snapshot=await io.sharing.read(syncRec.shareId);
    const d=await openSnapshot(snapshot.bytes,syncRec.key);
    setStatus('Ready');
    await handleHostedUpdate(convId,existing,syncRec,d,snapshot,syncRec.shareId,syncRec.key,true);
  }catch(e){
    setStatus('Ready');
    toast((e&&e.message)||'Could not check for updates.');
  }
}
async function importDigress(file){
  let d;
  try{d=JSON.parse(await gunzipText(await file.arrayBuffer()))}catch(e){toast('That file couldn’t be read as a Digress file.');return}
  await importDigressData(d,'file');
}
async function importShareHash(hash){
  const hosted=hostedParts(hash),token=parseShareHash(hash);if(!hosted&&!token)return false;
  // Clear #share= from the address bar immediately so reloading never prompts a second time.
  try{history.replaceState(history.state,'',location.pathname+location.search)}catch(e){}
  let d,expires,updated=0,linkId;
  try{
    await io.ready;
    // Use the entire fragment (including the hosted key) without storing that key for inline links.
    // Inline links also work on plain HTTP, where WebCrypto is unavailable.
    if(token&&token.length>SHARE_MAX_LEN*2)throw new Error('This share link is too large to open.');
    const fragment=hosted?hash:'#share='+token;
    const fingerprint=globalThis.crypto?.subtle
      ? Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(fragment))),b=>b.toString(16).padStart(2,'0')).join('')
      : !hosted && sigOf(token).replace(':','-');
    linkId=fingerprint?'cshare-'+fingerprint:null;
    const existing=linkId&&await io.store.get(linkId);
    if(existing&&!hosted){
      const title=esc(trunc(existing.title||'Shared conversation',80));
      return new Promise(resolve=>askConfirm('Already imported',existing.trashed
        ? `<p>Your copy of “${title}” is in Trash. Restore it to continue reading.</p>`
        : `<p>You already have “${title}” in your library.</p>`,
        async()=>{if(existing.trashed)await app.restoreConv(linkId);await openConv(linkId);resolve(true)},
        {ok:existing.trashed?'Restore and open':'Open existing copy',kind:'primary',onCancel:()=>resolve(false)}));
    }
    if(existing&&hosted){
      let snapshot=null,syncRec=null;
      try{syncRec=io.shareSync?await io.shareSync.get(linkId):null}catch(_){}
      try{
        snapshot=await io.sharing.read(hosted[1]);
        d=await openSnapshot(snapshot.bytes,hosted[2]);
      }catch(_){
        const title=esc(trunc(existing.title||'Shared conversation',80));
        return new Promise(resolve=>askConfirm('Already imported',existing.trashed
          ? `<p>Your copy of “${title}” is in Trash. Restore it to continue reading.</p>`
          : `<p>You already have “${title}” in your library.</p>`,
          async()=>{if(existing.trashed)await app.restoreConv(linkId);await openConv(linkId);resolve(true)},
          {ok:existing.trashed?'Restore and open':'Open existing copy',kind:'primary',onCancel:()=>resolve(false)}));
      }
      return await handleHostedUpdate(linkId,existing,syncRec,d,snapshot,hosted[1],hosted[2],false);
    }
    if(hosted){
      const snapshot=await io.sharing.read(hosted[1]);
      d=await openSnapshot(snapshot.bytes,hosted[2]);expires=snapshot.expires;updated=snapshot.updated||0;
    }else d=await decodeSharePayload(token);
  }catch(e){toast((e&&e.message)||'That share link couldn’t be read.');return false}
  if(!d||d.digress!==DIGRESS_V||!Array.isArray(d.conversations)||!d.conversations.length){toast(d&&d.digress>DIGRESS_V?'That link is from a newer Digress. Update this one to open it.':'That isn’t a Digress link.');return false}
  const c0=d.conversations[0];
  if(!c0||fresh(c0).length){toast('That share link is damaged and couldn’t be opened.');return false}
  const title=typeof c0.title==='string'&&c0.title?c0.title:'Shared conversation';
  const nMsgs=Object.keys(c0.msgs||{}).length;
  const nBranches=Object.values(c0.threads||{}).filter(t=>t&&t.parent&&!t.alt).length;
  const nWiki=c0.wiki&&c0.wiki.pages?Object.keys(c0.wiki.pages).length:0;
  const nCards=Array.isArray(d.cards)?d.cards.length:0;
  const days=expires?Math.max(1,Math.ceil((expires-Date.now())/86400000)):0;
  const expiryNote=expires?`Link expires ${new Date(expires).toLocaleString()} (within ${days} day${days===1?'':'s'}). Opening saves a separate copy.`:'Nothing was uploaded; opening adds a local copy to your Digress.';
  const parts=[`${nMsgs} message${nMsgs===1?'':'s'}`];
  if(nBranches)parts.push(`${nBranches} branch${nBranches===1?'':'es'}`);
  if(nWiki)parts.push(`${nWiki} Wiki page${nWiki===1?'':'s'}`);
  if(c0.doc&&!c0.doc.left)parts.push('with document');
  if(nCards)parts.push(`${nCards} flashcard${nCards===1?'':'s'}`);
  return new Promise((resolve)=>{
    askConfirm('Open shared conversation?',
      `<p><b>${esc(trunc(title,80))}</b></p><p style="color:var(--muted);font-size:13px;margin-top:4px">${esc(parts.join(' · '))}. ${esc(expiryNote)}</p>`,
      async()=>{resolve(await importDigressData(d,'link',linkId,hosted?{hostedSync:{shareId:hosted[1],key:hosted[2],expires,updated}}:{}))},
      {ok:'Open',kind:'primary',onCancel:()=>resolve(false)});
  });
}
window.addEventListener('hashchange',()=>{if(hostedParts(location.hash)||parseShareHash(location.hash))importShareHash(location.hash)});
// a .digress file dropped anywhere (outside a question box) opens as its conversation
document.addEventListener('dragover',e=>{if(e.dataTransfer&&[...(e.dataTransfer.items||[])].some(i=>i.kind==='file'))e.preventDefault()});
document.addEventListener('drop',e=>{const f=e.dataTransfer&&[...e.dataTransfer.files].find(isDigressFile);if(!f||e.target.closest('#docDrop'))return;e.preventDefault();importDigress(f)});


/* ---------- Connections: the model providers, and API keys added or removed here ----------
   A key goes to this computer's Digress server (data/keys.json, readable only by its user), is checked with its
   provider, and is never shown or sent back: only "Connected · key ending …1234". A key set in .env shows as such
   and is changed there. Claude Code and ChatGPT sign in outside the app (their notes say how). */
const connModal=document.createElement('div');connModal.className='modal';connModal.id='connModal';
connModal.innerHTML='<div class="mbox wide conn" role="dialog" aria-modal="true" aria-label="Connections"></div>';document.body.appendChild(connModal);
const CONN_NOTES={
  anthropic:'Calls the Anthropic API with your key (billed to that account); while it’s set, Claude models go through it instead of Claude Code. The key stays on this computer’s Digress server and is sent only to Anthropic.',
  gemini:'Calls Google’s Gemini API with your key. The key stays on this computer’s Digress server and is sent only to Google. Free-tier keys: Google may use what you send to improve its products, and people may read it, so don’t send anything sensitive; web search isn’t available on the free tier. A key made in AI Studio works as it is; restricting it to the Gemini API there (API keys → Restrict to Gemini API only) is good practice. A Google Cloud API key has to be restricted to the Gemini API.',
  'openai-compat':'Calls any service that speaks the OpenAI Chat Completions API (/v1/chat/completions). Enter its Base URL (e.g. https://api.example.com/v1), any extra model names, and your API key, or tick “No API key” for a local server such as Ollama. Models are loaded from /v1/models and merged with the extra names. The endpoint and its key are stored together on this computer’s Digress server (data/keys.json, 0600) and the key is never sent back to the page; changing the Base URL requires re-entering the key.',
};
const CONN_HELP={anthropic:'https://console.anthropic.com/settings/keys',gemini:'https://aistudio.google.com/apikey'};
async function openConnections(){
  const box=connModal.querySelector('.mbox');connModal.classList.add('show');
  box.innerHTML='<div class="mt">Connections</div><div class="cnload">Checking…</div>';
  if(!io.llm||!io.llm.connections){box.innerHTML='<div class="mt">Connections</div><div class="mb">Connections are set on the Digress server, so they need it running. In the demo there’s no server: replies there are written in advance.</div><div class="ma"><button class="mbtn primary" data-cx="close">Close</button></div>';return}
  let list;try{list=(await io.llm.connections()).providers}catch(e){box.innerHTML='<div class="mt">Connections</div><div class="mb"></div><div class="ma"><button class="mbtn primary" data-cx="close">Close</button></div>';box.querySelector('.mb').textContent=(e&&e.message)||'The server didn’t answer.';return}
  renderConnections(list);
}
function renderConnections(list,err){
  const box=connModal.querySelector('.mbox');
  box.innerHTML=`<div class="mt">Connections</div><div class="mb cnsub">Which models Digress can use. A provider you connect here shows up in the model picker at once.</div><div class="cnlist"></div><div class="ma"><button class="mbtn primary" data-cx="close">Done</button></div>`;
  const ul=box.querySelector('.cnlist');
  for(const p of list){
    const row=document.createElement('div');row.className='cnrow'+(p.on?' on':'');row.dataset.cid=p.id;
    const head=`<div class="cnh"><span class="cndot"></span><b></b><span class="cnstate"></span></div>`;
    row.innerHTML=head+'<div class="cnnote"></div>';
    row.querySelector('b').textContent=p.name;
    const state=row.querySelector('.cnstate'),note=row.querySelector('.cnnote');
    if(p.kind==='key'){
      const keys=Array.isArray(p.keys)?p.keys:[];
      const keyDesc=p.last4?`key ending …${p.last4}`:'key saved';
      state.textContent=p.error?'Not connected':p.from==='keyless'?'Connected · no API key (localhost)':p.from?`Connected · ${keyDesc}${p.from==='env'?' (from .env)':p.keyName&&keys.length>1?` (${p.keyName})`:''}`:'Not connected';
      note.textContent=CONN_NOTES[p.id]||'';
      if(p.id!=='openai-compat'&&p.from==='app'&&keys.length){
        const kl=document.createElement('div');kl.className='cnkeys';
        for(const k of keys){
          const isUsing=p.on&&k.active;
          const kr=document.createElement('div');kr.className='cnkrow'+(isUsing?' on':'');kr.dataset.kid=k.id;
          kr.innerHTML=`<span class="cnkname"></span><span class="cnkl4">…${esc(k.last4)}</span>`+
            (isUsing?'<span class="cnkact">Active</span>':`<button class="mbtn cnkbtn" data-cx="use-key" data-cid="${p.id}" data-kid="${esc(k.id)}">Use</button>`)+
            `<button class="mbtn cnkbtn" data-cx="rename-key" data-cid="${p.id}" data-kid="${esc(k.id)}" title="Rename this key">Rename</button>`+
            `<button class="mbtn cnkbtn" data-cx="remove" data-cid="${p.id}" data-kid="${esc(k.id)}">Remove</button>`;
          kr.querySelector('.cnkname').textContent=k.name||'Default';
          kl.appendChild(kr);
        }
        row.appendChild(kl);
      }
      const act=document.createElement('div');act.className='cnact';
      if(p.id==='openai-compat'){
        if(p.from==='env'||p.baseUrlFromEnv)act.innerHTML=`<span class="cnfaint">Set in .env: change or remove it there.${p.baseUrlFromEnv&&p.baseUrl?' Base URL: '+esc(p.baseUrl):''}</span>`;
        else{
          act.innerHTML=`<input type="text" class="cnkey cnurl" placeholder="Base URL (e.g. https://api.example.com/v1)" autocomplete="off" spellcheck="false" aria-label="API base URL"><input type="text" class="cnkey cnmodels" placeholder="Extra model names (comma separated, optional)" autocomplete="off" spellcheck="false" aria-label="Extra model names"><label class="cnkeyless"><input type="checkbox" class="cnkeylessbox"${p.from==='keyless'?' checked':''}> No API key (localhost)</label><input type="password" class="cnkey cnpass" placeholder="${p.from==='app'?'Leave blank to keep current key':'Paste an API key'}" autocomplete="off" spellcheck="false" aria-label="API key"><button class="mbtn primary" data-cx="add" data-cid="${p.id}">${p.from==='app'||p.from==='keyless'?'Save':'Connect'}</button>`+(p.from==='app'||p.from==='keyless'?'<button class="mbtn" data-cx="remove" data-cid="openai-compat">Remove</button>':'');
          act.querySelector('.cnurl').value=p.baseUrl||'';
          act.querySelector('.cnmodels').value=(p.models||[]).join(', ');
        }
      }else if(p.from==='env')act.innerHTML=`<span class="cnfaint">Set in .env: change or remove it there.</span>`;
      else if(p.from==='app'&&!keys.length)act.innerHTML=`<button class="mbtn" data-cx="remove" data-cid="${p.id}">Remove key</button>`;
      else act.innerHTML=`<input type="text" class="cnname" placeholder="Label (optional)" autocomplete="off" spellcheck="false" aria-label="${esc(p.name)} key label"><input type="password" class="cnkey" placeholder="${keys.length?'Add another API key':'Paste an API key'}" autocomplete="off" spellcheck="false" aria-label="${esc(p.name)} API key"><button class="mbtn primary" data-cx="add" data-cid="${p.id}">${keys.length?'Add key':'Connect'}</button>`+(CONN_HELP[p.id]?`<a class="cnget" href="${CONN_HELP[p.id]}" target="_blank" rel="noopener noreferrer">Get a key</a>`:'');
      row.appendChild(act);
    }else{
      state.textContent=p.on?'Connected':p.available?'Available':'Not connected';
      note.textContent=p.note||'';
      if(p.kind==='cli'&&p.available&&!p.on&&p.family){
        const act=document.createElement('div');act.className='cnact';
        act.innerHTML=`<button class="mbtn primary" data-cx="use-cli" data-cid="${p.id}" data-fam="${esc(p.family)}">Use ${esc(p.name)}</button>`;
        row.appendChild(act);
      }
    }
    if((err&&err.id===p.id)||(p.error&&p.id==='openai-compat')){const e=document.createElement('div');e.className='cnerr';e.textContent=(err&&err.message)||p.error;row.appendChild(e)}
    ul.appendChild(row);
  }
}
connModal.addEventListener('click',async e=>{
  if(e.target===connModal)return closeConnections();
  const b=e.target.closest('[data-cx]');if(!b)return;
  if(b.dataset.cx==='close')return closeConnections();
  const id=b.dataset.cid,row=b.closest('.cnrow'),act=b.dataset.cx,kid=b.dataset.kid||'';
  try{
    let j;
    if(act==='add'){
      const keyEl=row.querySelector('.cnpass')||row.querySelector('.cnkey');
      const key=keyEl?keyEl.value.trim():'';
      const nameEl=row.querySelector('.cnname'),name=nameEl?nameEl.value.trim():'';
      const keylessBox=id==='openai-compat'?row.querySelector('.cnkeylessbox'):null;
      const extra=id==='openai-compat'?{baseUrl:row.querySelector('.cnurl').value.trim(),models:row.querySelector('.cnmodels').value.trim(),keyless:!!(keylessBox&&keylessBox.checked)}:null;
      if(!key&&!(extra&&(row.classList.contains('on')||extra.keyless)))return;
      b.disabled=true;b.textContent='Checking…';
      j=await io.llm.setKey(id,key,name,extra);
      setStatus('Connected');
    }else if(act==='remove'){
      j=kid&&io.llm.removeKey?await io.llm.removeKey(id,kid):await io.llm.setKey(id,'');
      setStatus('Key removed');
    }else if(act==='use-key'){
      j=await io.llm.updateKey(id,{keyId:kid,active:true});
      setStatus('Switched active key');
    }else if(act==='rename-key'){
      const kr=b.closest('.cnkrow'),cur=kr?kr.querySelector('.cnkname').textContent:'';
      const next=window.prompt('Key label:',cur);
      if(next===null||!next.trim())return;
      j=await io.llm.updateKey(id,{keyId:kid,name:next.trim()});
      setStatus('Key renamed');
    }else if(act==='use-cli'){
      await io.llm.setRoute(b.dataset.fam,id);
      j=await io.llm.connections();
      setStatus(`Using ${id}`);
    }else return;
    fillModelPicker();showBanner(!(await io.llm.ready()),io.llm.why);
    renderConnections(j.providers);
  }catch(err){let list;try{list=(await io.llm.connections()).providers}catch(_){list=[]}renderConnections(list,{id,message:(err&&err.message)||'That didn’t work.'})}
});
connModal.addEventListener('keydown',e=>{if(e.key==='Enter'&&e.target.classList.contains('cnkey')){e.preventDefault();e.target.closest('.cnrow').querySelector('[data-cx=add]').click()}if(e.key==='Escape'){e.stopPropagation();closeConnections()}});
function closeConnections(){connModal.classList.remove('show');connModal.querySelectorAll('input[type=password]').forEach(i=>{i.value=''})}
/* The model picker: a button that opens a menu of the models grouped by who makes them (Anthropic, OpenAI), each
   group folding like Appearance's sections: opened, the group with the current model is unfolded and the others
   folded, so a long list (OpenAI's) is out of the way. With one family, it's a plain list. The <select> (#mSel)
   stays, hidden, as the source of truth: picking here sets it and fires its change, so everything that reads or
   sets it (the tests, the ⋯ menu moving it) is unchanged. */
const FAMILIES=[['claude','Anthropic'],['gpt','OpenAI'],['google','Google'],['openai-compat','OpenAI-compatible']];
const famOf=(v)=>{const f=app.MODEL_FAM(v);return FAMILIES.some(([k])=>k===f)?f:'other'};
// a model's version, as the numbers in its id (gpt-6.2-sol → [6,2], claude-opus-5-5 → [5,5]); compared part by part
const modelVer=(v)=>(String(v).match(/\d+/g)||[]).map(Number);
const verCmp=(a,b)=>{for(let i=0;i<Math.max(a.length,b.length);i++){const d=(a[i]||0)-(b[i]||0);if(d)return d}return 0};
const mPick=document.createElement('button');mPick.type='button';mPick.id='mPick';mPick.className='mpick';mPick.setAttribute('aria-haspopup','true');mPick.setAttribute('aria-expanded','false');
mSel.after(mPick);mSel.classList.add('mnative');mSel.tabIndex=-1;mSel.setAttribute('aria-hidden','true');
const mLbl=mSel.closest('label');
if(mLbl){
  mLbl.htmlFor='mPick';
  mLbl.addEventListener('click',e=>{
    if(e.target.closest('#mDef,#mPick'))return;
    e.preventDefault();e.stopPropagation();
    if(modelsOpen()&&menuFor===mainPick)closeModels();else openModelMenu(mainPick);
  });
}
const modelMenu=document.createElement('div');modelMenu.className='thmenu mmenu';modelMenu.setAttribute('role','menu');document.body.appendChild(modelMenu);
const EFF_SHORT={low:['Low','L'],medium:['Med','M'],high:['High','H'],xhigh:['XHigh','XH'],max:['Max','Max']};
function effortsForModel(id){
  const lvls=io.llm&&io.llm.effortsFor?io.llm.effortsFor(id):null;
  return Array.isArray(lvls)?lvls:['low','medium','high'];
}
function syncPick(){
  const defId=io.llm&&io.llm.defaultModel;
  const o=mSel.value==='auto'&&defId
    ?([...mSel.options].find(x=>x.value===defId)||mSel.selectedOptions[0])
    :mSel.selectedOptions[0];
  const name=o?o.textContent:'Model';
  const lvls=effortsForModel(mSel.value);
  const eff=io.llm&&io.llm.supportsEffort&&lvls.length&&eSel&&eSel.value&&eSel.value!=='auto'?EFF_SHORT[eSel.value]:null;
  mPick.innerHTML=eff
    ?`<span class="mp-name"></span><span class="mp-eff" data-e="${esc(eSel.value)}" title="${esc(effortLabel(eSel.value))}"><span class="mp-eff-f">${eff[0]}</span><span class="mp-eff-s">${eff[1]}</span></span>`
    :'<span class="mp-name"></span>';
  mPick.querySelector('.mp-name').textContent=name;
}
mSel.addEventListener('change',syncPick);
if(eSel)eSel.addEventListener('change',syncPick);
let menuFor=null;   // {anchor, cur(), pick(id), find}: the top bar's picker, or Describe it instead's
function fillModelMenu(keepFam){
  const find=!!(menuFor&&menuFor.find),cur=menuFor?menuFor.cur():mSel.value;
  const opts=[...mSel.options].map(o=>[o.value,o.textContent]).filter(([v])=>!(find&&v==='auto'));
  const defId=!find&&io.llm&&io.llm.defaultModel;
  const hasDefConcrete=!!(defId&&opts.some(([v])=>v===defId));
  const active=cur==='auto'&&hasDefConcrete?defId:cur;
  const item=(v,l)=>{const b=document.createElement('button');b.type='button';b.dataset.model=v;b.setAttribute('role','menuitemradio');b.setAttribute('aria-checked',v===active?'true':'false');
    b.innerHTML=`<span></span>${!find&&defId&&v===defId?'<span class="mdef-tag">Default</span>':''}<span class="ck">${ic('check')}</span>`;b.firstChild.textContent=l;return b};
  modelMenu.replaceChildren();
  const effLvls=!find&&io.llm&&io.llm.supportsEffort&&eSel?effortsForModel(active):[];
  modelMenu.classList.toggle('mwide',effLvls.length>=4);
  if(effLvls.length){
    const curE=eSel.value||'auto';
    const ew=document.createElement('div');ew.className='meff';ew.setAttribute('role','group');ew.setAttribute('aria-label','Thinking effort');
    ew.innerHTML='<div class="thh">Effort</div><div class="meff-seg"></div>';
    const seg=ew.querySelector('.meff-seg');
    const items=[['auto','Auto'],...effLvls.map(v=>EFFORTS.find(x=>x[0]===v)||[v,v])];
    seg.style.setProperty('--eff-n',String(items.length));
    for(const [v,l] of items){
      const b=document.createElement('button');b.type='button';b.dataset.effort=v;
      const on=v===curE;b.className=on?'on':'';b.setAttribute('aria-pressed',String(on));
      b.textContent=v==='medium'?'Med':l;b.title=effortLabel(v);
      seg.appendChild(b);
    }
    modelMenu.append(ew);
  }
  const head=document.createElement('div');head.className='thh mmenu-mh';
  const hlbl=document.createElement('span');hlbl.textContent=find?'Describe it instead asks':'Model';head.append(hlbl);
  const defOpt=hasDefConcrete?opts.find(([v])=>v===defId):null;
  if(defOpt&&active!==defId){
    const gb=document.createElement('button');gb.type='button';gb.className='mdef-go';gb.dataset.usedef=defId;
    gb.title=`Switch to your default model (${defOpt[1]})`;
    gb.textContent=`Default · ${defOpt[1]}`;
    head.append(gb);
  }
  modelMenu.append(head);
  if(find){const n=document.createElement('div');n.className='mnote';n.textContent='It gets what you typed and your conversations’ titles; short snippets only if you let it pick.';modelMenu.append(n)}
  const auto=!hasDefConcrete?opts.find(([v])=>v==='auto'):null,rest=opts.filter(([v])=>v!=='auto');if(auto)modelMenu.append(item(...auto));
  const fams=[...FAMILIES,['other','Other']].map(([k,n])=>[k,n,rest.filter(([v])=>famOf(v)===k)]).filter(f=>f[2].length);
  const tail=()=>{if(find)return;const c=document.createElement('button');c.type='button';c.className='thwire mconn';c.dataset.conn='1';c.innerHTML=`${ic('plug')}<span>Connections…</span>`;c.title='Which providers are connected; add or remove an API key (Anthropic, Google Gemini, OpenAI-compatible API)';modelMenu.append(c)};
  const routeBar=(fam)=>{
    if(find)return null;
    const rf=io.llm&&io.llm.routes&&io.llm.routes[fam];
    if(!rf||!Array.isArray(rf.options)||rf.options.length<2)return null;
    const d=document.createElement('div');d.className='mroutes';
    d.innerHTML='<span class="mrlbl">via</span>';
    for(const o of rf.options){
      const b=document.createElement('button');b.type='button';b.className='mrchip'+(o.id===rf.active?' on':'');
      b.dataset.route=o.id;b.dataset.rfam=fam;b.textContent=o.label;
      d.appendChild(b);
    }
    return d;
  };
  const appendModels=(box,ms)=>{
    // the newest of each kind first (another Opus, another GPT Sol); earlier versions fold under Older, opened when
    // the current model is one of them
    const newest=new Map();for(const [v] of ms){const t=modelTier(v),n=modelVer(v);if(!newest.has(t)||verCmp(n,newest.get(t))>0)newest.set(t,n)}
    const old=ms.filter(([v])=>verCmp(modelVer(v),newest.get(modelTier(v)))<0);
    for(const [v,l] of ms)if(!old.some(o=>o[0]===v))box.append(item(v,l));
    if(old.length){
      const ob=document.createElement('button');ob.type='button';ob.className='molder';ob.setAttribute('aria-expanded',old.some(([v])=>v===active)?'true':'false');
      ob.innerHTML=`<span class="chev">${ic('chev')}</span><span>Older</span><span class="mcount"></span>`;ob.querySelector('.mcount').textContent=old.length;
      const ol=document.createElement('div');ol.className='molist';ol.setAttribute('role','group');for(const [v,l] of old)ol.append(item(v,l));
      box.append(ob,ol);
    }
  };
  if(fams.length<2){const rb=fams.length?routeBar(fams[0][0]):null;if(rb)modelMenu.append(rb);if(fams.length&&fams[0][0]==='google')modelMenu.append(geminiNote());appendModels(modelMenu,rest);tail();return}
  let open=keepFam&&fams.some(f=>f[0]===keepFam)?keepFam:famOf(active==='auto'?resolvedModel():active);   // Default: the family of the model it stands for
  if(!fams.some(f=>f[0]===open))open=fams[0][0];   // (not known yet: the first)
  for(const [k,n,ms] of fams){
    const g=document.createElement('button');g.type='button';g.className='thgrp';g.dataset.g=k;g.setAttribute('aria-expanded',k===open?'true':'false');
    g.innerHTML=`<span class="chev">${ic('chev')}</span><span class="thgn"></span><span class="thcur"></span><span class="mcount"></span>`;
    const rf=io.llm&&io.llm.routes&&io.llm.routes[k];
    const actOpt=rf&&rf.options&&rf.options.length>=2&&rf.options.find(o=>o.id===rf.active);
    g.querySelector('.thgn').textContent=actOpt?`${n} · ${actOpt.label.split(' · ')[0]}`:n;
    g.querySelector('.mcount').textContent=ms.length;
    const c=ms.find(([v])=>v===active);if(c)g.querySelector('.thcur').textContent=c[1];   // folded, it still says which is picked
    const list=document.createElement('div');list.className='thlist';list.setAttribute('role','group');
    const rb=routeBar(k);if(rb)list.append(rb);
    if(k==='google')list.append(geminiNote());
    appendModels(list,ms);
    modelMenu.append(g,list);
  }
  tail();
}
function geminiNote(){const n=document.createElement('div');n.className='mnote';n.textContent='Free-tier Gemini keys: Google may use what you send to improve its products, and people may read it.';return n}
function placeModels(){
  const r=(menuFor?menuFor.anchor:mPick).getBoundingClientRect(),vh=(window.visualViewport?visualViewport.height:innerHeight);
  modelMenu.style.maxHeight=(vh-16)+'px';const h=modelMenu.offsetHeight;
  modelMenu.style.top=Math.max(8,Math.min(r.bottom+6,vh-h-8))+'px';
  modelMenu.style.left=Math.max(8,Math.min(innerWidth-modelMenu.offsetWidth-8,r.left))+'px';
}
const modelsOpen=()=>modelMenu.classList.contains('open');
const modelMenuAnchor=()=>menuFor&&menuFor.anchor;   // which button the open model menu belongs to
function closeModels(){if(!modelsOpen())return;modelMenu.classList.remove('open');const a=menuFor&&menuFor.anchor;if(a)a.setAttribute('aria-expanded','false')}
function openModelMenu(m){
  menuFor=m;closeThemes();fillModelMenu();modelMenu.classList.toggle('mfind',!!m.find);modelMenu.classList.add('open');m.anchor.setAttribute('aria-expanded','true');modelMenu.scrollTop=0;placeModels();
  const ck=modelMenu.querySelector('button[aria-checked=true]');if(ck&&ck.offsetParent)ck.focus({preventScroll:true});
}
const mainPick={anchor:mPick,cur:()=>mSel.value,pick:(v)=>{if(mSel.value!==v){mSel.value=v;mSel.dispatchEvent(new Event('change'))}}};
mPick.addEventListener('click',e=>{e.preventDefault();e.stopPropagation();if(modelsOpen()&&menuFor===mainPick)return closeModels();openModelMenu(mainPick)});
modelMenu.addEventListener('click',async e=>{e.stopPropagation();
  const eb=e.target.closest('button[data-effort]');
  if(eb&&eSel){
    const v=eb.dataset.effort;
    if(eSel.value!==v){eSel.value=v;eSel.dispatchEvent(new Event('change'))}
    modelMenu.querySelectorAll('.meff-seg button[data-effort]').forEach(x=>{const on=x.dataset.effort===v;x.classList.toggle('on',on);x.setAttribute('aria-pressed',String(on))});
    setStatus(effortLabel(v));
    return;
  }
  const rc=e.target.closest('button[data-route]');
  if(rc&&io.llm&&io.llm.setRoute){
    rc.disabled=true;
    try{const fam=rc.dataset.rfam;await io.llm.setRoute(fam,rc.dataset.route);fillModelPicker();fillModelMenu(fam);placeModels();setStatus(`Switched ${fam} route`)}
    catch(err){toast((err&&err.message)||'Could not switch route.');rc.disabled=false}
    return;
  }
  const o=e.target.closest('.molder');if(o){o.setAttribute('aria-expanded',o.getAttribute('aria-expanded')==='true'?'false':'true');placeModels();return}
  const g=e.target.closest('.thgrp');
  if(g){g.setAttribute('aria-expanded',g.getAttribute('aria-expanded')==='true'?'false':'true');placeModels();
    if(g.getAttribute('aria-expanded')==='true'){const l=g.nextElementSibling;if(l.getBoundingClientRect().bottom>modelMenu.getBoundingClientRect().bottom)g.scrollIntoView({block:'start',behavior:'smooth'})}return}
  if(e.target.closest('[data-conn]')){closeModels();openConnections();return}
  const ud=e.target.closest('button[data-usedef]');
  if(ud){const m=menuFor||mainPick;closeModels();m.pick(ud.dataset.usedef);m.anchor.focus({preventScroll:true});return}
  const b=e.target.closest('button[data-model]');if(!b)return;
  const m=menuFor||mainPick;closeModels();m.pick(b.dataset.model);m.anchor.focus({preventScroll:true})});
document.addEventListener('click',closeModels);
addEventListener('keydown',e=>{if(e.key==='Escape'&&modelsOpen()){e.stopPropagation();e.preventDefault();const a=menuFor&&menuFor.anchor;closeModels();(a&&a.isConnected?a:mPick).focus({preventScroll:true})}},true);
addEventListener('resize',()=>{if(modelsOpen())placeModels()});
$('#tSide').addEventListener('click',()=>{const appEl=$('#app');if(app.zen){appEl.classList.toggle('zenside');return}app.flushLiveSpots();if(innerWidth<760){appEl.classList.toggle('sideopen')}else{appEl.classList.toggle('noside');try{localStorage.setItem('sq:noside',appEl.classList.contains('noside')?'1':'')}catch(e){}}setTimeout(()=>{invalidate('wires');if(state.conv.ui.view==='canvas')applyCam()},50)});
try{if(localStorage.getItem('sq:noside'))$('#app').classList.add('noside')}catch(e){}
(()=>{
  // The sidebar's width, dragged by its edge. A phone's drawer (an overlay under 760px) has a width of its own
  // (--sidew-m, sq:sidew-m): from 220px to all but a sliver of the screen, so widening it there leaves the desktop's alone.
  const appEl=$('#app'),g=$('#sgrip'),phone=()=>innerWidth<760;
  const K={d:{v:'--sidew',k:'sq:sidew',clamp:(w)=>Math.min(Math.max(200,w),Math.min(620,innerWidth-360))},m:{v:'--sidew-m',k:'sq:sidew-m',clamp:(w)=>Math.min(Math.max(220,w),innerWidth-24)}};
  const setW=(m,w)=>{if(w)appEl.style.setProperty(m.v,Math.round(m.clamp(w))+'px');else appEl.style.removeProperty(m.v)};
  const after=()=>{invalidate('wires');if(state.conv&&state.conv.ui.view==='canvas')applyCam()};
  for(const m of Object.values(K))try{const w=+localStorage.getItem(m.k);if(w)setW(m,w)}catch(e){}
  let drag=null;
  g.addEventListener('pointerdown',e=>{app.flushLiveSpots();drag={x:e.clientX,w:$('#side').offsetWidth,m:phone()?K.m:K.d};g.classList.add('on');appEl.classList.add('sizing');try{g.setPointerCapture(e.pointerId)}catch(_){}e.preventDefault()});
  g.addEventListener('pointermove',e=>{if(drag)setW(drag.m,drag.w+e.clientX-drag.x)});
  const end=()=>{if(!drag)return;const m=drag.m;drag=null;g.classList.remove('on');appEl.classList.remove('sizing');try{localStorage.setItem(m.k,String($('#side').offsetWidth))}catch(e){}after()};
  g.addEventListener('pointerup',end);g.addEventListener('pointercancel',end);
  g.addEventListener('dblclick',()=>{app.flushLiveSpots();const m=phone()?K.m:K.d;setW(m,0);try{localStorage.removeItem(m.k)}catch(e){}after()});
})();
$('#viewSeg').addEventListener('click',e=>{const b=e.target.closest('[data-v]');if(b)setView(b.dataset.v)});
$('#newConv').addEventListener('click',async()=>{if(!await leaveOk())return;app.BACK.length=0;renderBack();setConv(newConv());setTimeout(()=>{if(!$('#pal').classList.contains('show'))paneEls.get('main').querySelector('textarea').focus({preventScroll:true})},30)});   // not if search opened meanwhile
const ct=$('#cTitle');
ct.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();ct.blur()}});
ct.addEventListener('blur',()=>{const v=ct.textContent.trim();if(v&&v!==state.conv.title){state.conv.title=v;state.conv.titleKept=true;delete state.conv.autoTitle;updateHeader('main');tabName();save()}else invalidate('title')});
addEventListener('resize',() => invalidate('wires-soon'));
$('#panes').addEventListener('scroll',() => invalidate('wires-soon'),{passive:true});
new ResizeObserver(()=>{invalidate('wires-soon');if(state.conv&&state.conv.ui.view==='canvas'){placeDocked();invalidate('edges-soon')}}).observe($('#stage'));


  return {
    openActivity, closeActivity, openLimits, closeLimits, loadCustom, putSkill, skillLink, ownSys, syncSkillT, setConvSystem, closeSkillMenu, closePrompts, savePrompts, isDigressFile, convMarkdown, openExport, openSharedLinks, openPromoteBranch, openExtractDoc, checkSharedUpdates, refreshShareSync, fresh, importDigress, importShareHash, connModal, openConnections, closeConnections, syncPick, modelMenuAnchor, modelsOpen, closeModels, openModelMenu,
  };
}
