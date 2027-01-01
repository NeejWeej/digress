// Pane view: message elements, composer, pane headers, per-pane zoom, resize/reorder, and connector wires.
import { esc, trunc, mathPlain, plain, thoughtPreview } from './text.js';
import { isDocBranch, isWikiBranch, isClipBranch, isWholePage, shotRef } from './context.js';
import { normalizePageIndex } from './share.js';
import {
  state, app, io, paneEls, gutEls, msgCache, cvMsgCache, streaming, unread, $, ic, qid, T, takeawaySource, color, ancestors, branchesOn, hiddenNow, shownOn, branchNum, isCollapsed,
  STARTERS, effortLabel, modelLabel, sysPrompt, quickList, resetThreadIdx,
} from './state.js';
import { imageURL, getPending, takePending, userMsgBody, regionRef } from './media.js';
import { getPendingRefs, takePendingRefs, renderPendingRefs, openRefPopFromButton } from './refs.js';
import { invalidate, onRedraw } from './redraw.js';
import { charPos, charAt } from './anchors.js';
import { paneMenu, paneWin, paneWidth, pmi, pmiBody, pmSep, syncConvMenu } from './panemenu.js';
import { setupReplySections, marksKey, isMarked, closedHeadingFor, syncSectionBarsSoon, syncPaneSideOutline, syncMarksButton } from './sections.js';

export function createPanes() {
  // the parts of the page this module draws, for invalidate('…') from the others (web/js/redraw.js)
  onRedraw('panes', layout);
  onRedraw('wires', wires);
  onRedraw('wires-soon', wiresSoon);
  const applyAnchors = (...a) => app.applyAnchors(...a);
  const autosizeCask = (...a) => app.autosizeCask(...a);
  const brCount = (...a) => app.brCount(...a);
  const bringBack = (...a) => app.bringBack(...a);
  const buildPdfPages = (...a) => app.buildPdfPages(...a);
  const createBranch = (...a) => app.createBranch(...a);
  const curPane = (...a) => app.curPane(...a);
  const cvState = (...a) => app.cvState(...a);
  const descendants = (...a) => app.descendants(...a);
  const docImgRef = (...a) => app.docImgRef(...a);
  const docPagesLabel = (...a) => app.docPagesLabel(...a);
  const docPaneEl = (...a) => app.docPaneEl(...a);
  const docReads = (...a) => app.docReads(...a);
  const docSpotNow = (...a) => app.docSpotNow(...a);
  const docViewReady = (...a) => app.docViewReady(...a);
  const editKeep = (...a) => app.editKeep(...a);
  const isFocused = (...a) => app.isFocused(...a);
  const joinable = (...a) => app.joinable(...a);
  const markCardButtons = (...a) => app.markCardButtons(...a);
  const markCur = (...a) => app.markCur(...a);
  const movedOn = (...a) => app.movedOn(...a);
  const ownSys = (...a) => app.ownSys(...a);
  const putDocSpot = (...a) => app.putDocSpot(...a);
  const questionOf = (...a) => app.questionOf(...a);
  const redoBlock = (...a) => app.redoBlock(...a);
  const redoKeep = (...a) => app.redoKeep(...a);
  const refreshDocAnchors = (...a) => app.refreshDocAnchors(...a);
  const renderDocPane = (...a) => app.renderDocPane(...a);
  const renderWikiPane = (...a) => app.renderWikiPane(...a);
  const renderWikiChatPane = (...a) => app.renderWikiChatPane(...a);
  const renderMathText = (...a) => app.renderMathText(...a);
  const hydrateRich = (...a) => app.hydrateRich(...a);
  const renderRich = (...a) => app.renderRich(...a);
  const replyMenuItems = (...a) => app.replyMenuItems(...a);
  const retryBlock = (...a) => app.retryBlock(...a);
  const revealMsg = (...a) => app.revealMsg(...a);
  const save = (...a) => app.save(...a);
  const send = (...a) => app.send(...a);
  const setConvSystem = (...a) => app.setConvSystem(...a);
  const stopReply = (...a) => app.stopReply(...a);
  const syncViewSeg = (...a) => app.syncViewSeg(...a);
  const syncWikiTopBtn = (...a) => app.syncWikiTopBtn(...a);
  const takeawayCuts = (...a) => app.takeawayCuts(...a);
  const tkcutEl = (...a) => app.tkcutEl(...a);
  const toast = (...a) => app.toast(...a);
  const updateDocHeader = (...a) => app.updateDocHeader(...a);
  const versionAfter = (...a) => app.versionAfter(...a);
  const versionPills = (...a) => app.versionPills(...a);
  const versionWhere = (...a) => app.versionWhere(...a);
  const versionsOf = (...a) => app.versionsOf(...a);
  const wikiThreadStatus = (...a) => app.wikiThreadStatus(...a);
/* ---------- message elements ---------- */
function versionBarHtml(m){
  const pills=versionPills(m.id);if(pills.length<2)return '';
  const n=pills.length,idx=Math.max(0,pills.findIndex(p=>p.active));
  const cur=pills[idx],prev=pills[(idx-1+n)%n],next=pills[(idx+1)%n];
  const tip=pills.map((p,i)=>`${i+1}/${n}: ${p.label}${p.active?' (current)':''}`).join('\n');
  return `<div class="vbar" role="group" aria-label="Switch version">`+
    `<button type="button" class="varr" data-vpick="${esc(m.thread)}|${esc(prev.tid)}" title="Previous version (${esc(prev.label)})">${ic('back')}</button>`+
    `<span class="vinfo" title="${esc(tip)}"><b>${idx+1}/${n}</b>${cur.label?` · <span>${esc(cur.label)}</span>`:''}</span>`+
    `<button type="button" class="varr vnext" data-vpick="${esc(m.thread)}|${esc(next.tid)}" title="Next version (${esc(next.label)})">${ic('back')}</button>`+
    `<button type="button" class="vsplit" data-vers="${esc(m.id)}" title="Open all ${n} versions side by side">${ic('cols')}</button></div>`;
}
function anchorsKey(m){return branchesOn(m.id).map(t=>t.id+t.title+(t.marked?'m':'')+(hiddenNow(t.id)?'h':'')).join(',')}
function checksKey(m){
  if(!m||!m.checks||typeof m.checks!=='object')return '';
  const ks=Object.keys(m.checks).sort();
  return ks.length?ks.map(k=>k+':'+(m.checks[k]?1:0)).join(','):'';
}
function enableMsgCheckboxes(body,m){
  if(!body||!m||m.pending)return;
  const boxes=body.querySelectorAll('li > input[type="checkbox"][disabled], li > p:first-child > input[type="checkbox"][disabled]');
  const ov=m.checks&&typeof m.checks==='object'?m.checks:null;
  boxes.forEach((cb,i)=>{
    const def=cb.hasAttribute('checked');
    cb.disabled=false;
    cb.dataset.msgchk=String(i);
    cb.dataset.msgdef=def?'1':'0';
    if(ov&&Object.prototype.hasOwnProperty.call(ov,String(i)))cb.checked=!!ov[String(i)];
    const li=cb.closest('li');
    if(li){li.classList.add('md-task');li.classList.toggle('md-done',cb.checked)}
  });
}
function pathsKey(m){
  if(!m||!Array.isArray(m.paths)||!m.paths.length)return '';
  return m.paths.map(p=>p&&p.id?p.id:'').join(',');
}
function msgKey(m){return `${m.ver}|${m.pending?1:0}|${state.mathReady?1:0}|${checksKey(m)}|${marksKey(m)}|${pathsKey(m)}|${m.role==='user'?editKeep(m.id)+versionPills(m.id).map(p=>p.tid+p.label+(p.active?1:0)).join(','):m.role==='assistant'?redoKeep(m.id):''}|${m.role!=='user'?anchorsKey(m):''}|${m.role==='note'?[takeawaySource(m),T(takeawaySource(m))?.title].join('|'):''}|${m.role==='assistant'?replyMenuItems(m).length+movedOn(m.id).map(t=>t.id+t.title).join(','):''}`}
function msgEl(m){
  const key=msgKey(m);
  const c=msgCache.get(m.id);if(c&&c.key===key)return c.el;
  const openDet=c&&c.el?[...c.el.querySelectorAll('.body details')].map(d=>d.open):null;
  const prevBoxH=c&&c.el?{
    wg:[...c.el.querySelectorAll('.body .wg-box')].map(b=>b.offsetHeight),
    mm:[...c.el.querySelectorAll('.body .mermaid-box')].map(b=>b.offsetHeight),
  }:null;
  const el=document.createElement('div');el.className='msg '+m.role;el.dataset.mid=m.id;
  if(m.role==='user'){userMsgBody(el,m);const eb=editKeep(m.id),vbar=versionBarHtml(m),mkOn=isMarked(m,'q');
    const canExtract=!state.conv.doc&&(((m.content||'').length>=160)||(m.content||'').includes('\n')||(Array.isArray(m.images)&&m.images.length>0));
    if(mkOn)el.classList.add('msg-marked');
    el.insertAdjacentHTML('beforeend',`<div class="uact${vbar?' has-v':''}">${vbar}<button type="button" class="ib mkbtn${mkOn?' on':''}" data-act="markmsg" aria-pressed="${mkOn}" title="${mkOn?'Remove mark':'Mark this question'}">${ic('mark')}</button>${canExtract?`<button type="button" class="ib" data-act="extractdoc" title="Extract into a new document conversation">${ic('doc')}</button>`:''}${eb!=='busy'?`<button class="ib" data-act="edit" title="${eb?'Edit and ask again in a new branch beside this one (this stays as it is)':'Edit this question and ask again'}">${ic('edit')}</button>`:''}</div>`)}
  else if(m.role==='note'){
    const src=T(takeawaySource(m));el.style.setProperty('--c',src?color(src):'var(--faint)');
    el.innerHTML=`<div class="nh"><span class="d"></span>Takeaway from ${src?`<button class="nl" data-tkfrom="${esc(m.id)}" title="Open the branch at the last reply this takeaway saw"></button>`:'<i>deleted branch</i>'}<span style="flex:1"></span>${m.error?`<button class="ib" data-act="retry" title="Retry">${ic('retry')}</button>`:''}<button class="ib" data-act="delnote" title="Remove takeaway">${ic('x')}</button></div><div class="body"></div>`;
    if(src)el.querySelector('.nl').textContent=src.title;
    const body=el.querySelector('.body');
    if(m.pending)streamInto(body,m);else{renderRich(body,m.content,true,{defer:true});enableMsgCheckboxes(body,m);if(m.error){const e=document.createElement('div');e.className='err';e.textContent=m.error;body.appendChild(e)}}
  }else{
    el.innerHTML='<div class="body"></div><div class="mfoot"></div>';
    const body=el.firstChild;
    if(m.pending){streamInto(body,m)}
    else{
      renderRich(body,m.content,true,{defer:true});enableMsgCheckboxes(body,m);applyAnchors(body,m);setupReplySections(el,m);
      if(m.error){const e=document.createElement('div');e.className='err';e.textContent=m.error;body.appendChild(e)}
      const ws=webSources(m);if(ws)el.insertBefore(ws,el.lastChild);
      const dr=docReads(m);if(dr)el.insertBefore(dr,el.lastChild);
      buildFoot(el.lastChild,m);
    }
  }
  if(openDet&&openDet.length)el.querySelectorAll('.body details').forEach((d,i)=>{if(openDet[i])d.open=true});
  if(prevBoxH){
    if(prevBoxH.wg.length)el.querySelectorAll('.body .wg-box').forEach((b,i)=>{if(prevBoxH.wg[i]>40&&!b.dataset.done)b.style.minHeight=prevBoxH.wg[i]+'px'});
    if(prevBoxH.mm.length)el.querySelectorAll('.body .mermaid-box').forEach((b,i)=>{if(prevBoxH.mm[i]>40&&!b.dataset.done)b.style.minHeight=prevBoxH.mm[i]+'px'});
  }
  msgCache.set(m.id,{key,el});return el;
}
// Under a reply: how full the context was when it ended ("52k / 1M context · 75% cached"), from the provider's own count.
// The hover gives the exact numbers; the window is left out when the provider didn't say it.
const ktok=(n)=>n<1000?String(n):n<1e6?(n<1e4?(Math.round(n/100)/10)+'k':Math.round(n/1000)+'k'):(Math.round(n/1e5)/10)+'M';
const tokPc=(a,b)=>{const v=a/b*100;return (v>0&&v<1?v.toFixed(1):Math.round(v))+'%'};
// Prompt cache window for providers with a known TTL (e.g. Anthropic's 5m or 1h ephemeral cache):
// cacheAt is UTC epoch ms from the server (or m.ts); clock formats in the browser's local timezone.
function cacheInfo(u,ts){
  const ttl=u&&+u.cacheTtl>0?+u.cacheTtl:0,at=ttl?(+u.cacheAt||+ts||0):0;
  if(!ttl||!at)return null;
  const until=at+ttl*1000,left=until-Date.now();
  const clock=new Date(until).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'});
  const win=ttl>=3600?Math.round(ttl/3600)+'h':Math.round(ttl/60)+'m';
  return {ttl,until,left,warm:left>0,clock,win,leftText:left<60000?'<1m':Math.ceil(left/60000)+'m'};
}
function ctxLabel(u,ts){
  const ctx=u&&+u.ctx;if(!ctx||!isFinite(ctx))return '';
  const w=+u.window>0?+u.window:0,cached=Math.min(+u.cached||0,ctx),out=+u.out||0,rounds=+u.rounds||1,n=(x)=>Math.round(x).toLocaleString();
  const ci=cacheInfo(u,ts);
  const tip=`Context when this reply ended: ${n(ctx)} tokens`+(w?` of the model’s ${n(w)} (${Math.max(ctx/w*100,0.1).toFixed(ctx/w<0.1?1:0)}%)`:'')+'.'
    +(cached?` ${n(cached)} of them came from the cache (${tokPc(cached,ctx)}).`:'')+(out?` It wrote ${n(out)} tokens.`:'')
    +(rounds>1?` That took ${rounds} requests (reading the document or searching), each sending the whole context again.`:'')
    +(ci&&ci.warm?` Cache warm until ${ci.clock} (${ci.leftText} left).`:'');
  return `<button type="button" class="model ctxu" data-act="ctxinfo" aria-haspopup="dialog" title="${esc(tip+' Click for the breakdown.')}">${ktok(ctx)}${w?` / ${ktok(w)}`:''} context${cached?` · ${tokPc(cached,ctx)} cached`:''}</button>`;
}
// The breakdown behind that label, on click (a tap on a tablet, which has no hover): input (cached and new),
// output, how many requests, how full the window was, and prompt cache warmth when the provider has a known TTL.
function openUsage(btn,mid){
  let el=$('#usagePop');
  if(!el){el=document.createElement('div');el.className='thmenu upop';el.id='usagePop';el.setAttribute('role','dialog');el.setAttribute('aria-label','Tokens for this reply');document.body.appendChild(el);
    document.addEventListener('pointerdown',e=>{if(el.classList.contains('open')&&!el.contains(e.target)&&!e.target.closest('[data-act=ctxinfo]'))el.classList.remove('open')},true);
    document.addEventListener('scroll',e=>{if(el.classList.contains('open')&&!el.contains(e.target))el.classList.remove('open')},true);
    document.addEventListener('keydown',e=>{if(e.key==='Escape'&&el.classList.contains('open')){el.classList.remove('open');e.stopPropagation();e.preventDefault()}},true)}
  if(el.classList.contains('open')&&el.dataset.mid===mid){el.classList.remove('open');return}
  const m=state.conv.msgs[mid],u=m&&m.usage,ctx=u&&+u.ctx;if(!ctx)return;
  const w=+u.window>0?+u.window:0,cached=Math.min(+u.cached||0,ctx),out=+u.out||0,rounds=+u.rounds||1,n=(x)=>Math.round(x).toLocaleString();
  const ci=cacheInfo(u,m.ts);
  const row=(k,v,sub)=>`<div class="ur${sub?' usub':''}"><span>${k}</span><b>${v}</b></div>`;
  el.dataset.mid=mid;
  el.innerHTML=`<div class="thh">Tokens for this reply${m.model?' · '+esc(modelLabel(m.model)):''}</div>`
    +row('Input',n(ctx))+row('from the cache',cached?`${n(cached)} (${tokPc(cached,ctx)})`:'none',1)+row('new',n(ctx-cached),1)
    +row('Output',out?n(out):'not reported')
    +(rounds>1?row('Requests',String(rounds)):'')
    +(w?row('Context window',`${tokPc(ctx,w)} of ${ktok(w)}`):'')
    +(ci?row('Prompt cache',ci.warm?`until ${ci.clock} (${ci.leftText})`:'expired'):'')
    +`<div class="unote">${rounds>1?`Input is the last of the ${rounds} requests (reading the document or searching each sent the whole context again); output counts all of them.`:'Input is everything the model was sent for this reply: the system prompt, the conversation so far and your question.'}${cached?'':' Nothing came from the cache: the provider caches a prefix only when it’s long enough and was sent recently.'}${ci?(ci.warm?` The provider keeps this cached prefix for ${ci.win} from the last request (shown in your local time).`:` This reply’s ${ci.win} cache window has passed unless a later reply refreshed it.`):''}</div>`;
  el.classList.add('open');const r=btn.getBoundingClientRect();
  el.style.left=Math.max(8,Math.min(innerWidth-el.offsetWidth-8,r.left))+'px';
  el.style.top=(r.bottom+4+el.offsetHeight<=innerHeight-8?r.bottom+4:Math.max(8,r.top-4-el.offsetHeight))+'px';
}
const closeUsage=()=>{const m=$('#usagePop');if(m&&m.classList.contains('open')){m.classList.remove('open');return true}return false};
function buildFoot(f,m){
  const sqOn=getBranchTarget(m.thread)===m.id;
  f.innerHTML=`<button class="tb${sqOn?' on':''}" data-act="wbranch" title="Ask a side question about this whole reply (no specific passage)">${ic('branch')}Side question</button><button class="ib" data-act="copy" title="Copy Markdown">${ic('copy')}</button>`+(replyMenuItems(m).length?`<button class="ib" data-act="rmore" title="More">${ic('dots')}</button>`:'')+(m.cut&&!retryBlock(m.id)?`<button class="tb" data-act="continue" title="Ask the model to carry on from where it stopped">${ic('send')}Continue</button>`:'')+(m.error?`<button class="tb" data-act="retry" title="${m.role==='assistant'&&retryBlock(m.id)?'Ask again as another version, next to this one ('+app.REDO_WHY[retryBlock(m.id)]+'). Nothing here changes.':m.cut?'Ask again from the start':'Retry'}">${ic('retry')}Retry</button>`:m.role==='assistant'&&redoBlock(m.id)!=='busy'&&questionOf(m.id)?`<button class="ib" data-act="redo" title="${redoKeep(m.id)?'Redo in a new branch beside this one, with the model and effort selected now. This answer stays as it is.':'Redo: ask again with the model and effort selected now'}">${ic('retry')}</button>`:'')+(m.model?`<span class="model">${esc(modelLabel(m.model))}${m.effort?` · ${esc(effortLabel(m.effort))}`:''}</span>`:'')+ctxLabel(m.usage,m.ts);
  const w=branchChips(m.id);if(w)f.appendChild(w);
}
// a chip under a reply for each branch off it (the only way into a branch about the whole reply, which has no
// highlight to click); the same in a pane and in a canvas card
function makeBranchChip(t){
  const b=document.createElement('span');b.className='bchip'+(t.marked?' marked':'');b.dataset.tid=t.id;b.style.setProperty('--c',color(t));
  b.innerHTML=`<span class="n">${branchNum(t)}</span>${t.marked?`<span class="bmk" title="Marked branch">${ic('mark')}</span>`:''}<span class="bt"></span><button class="bx" data-delb="${esc(t.id)}" title="Delete this branch and everything branched from it">${ic('trash')}</button>`;
  b.querySelector('.bt').textContent=t.title;b.title=`Open branch ${branchNum(t)}`+(t.alt?', what followed this reply until it was moved out':t.anchorDiagram?', about this diagram':t.anchorText?`, from “${trunc(mathPlain(t.anchorText),120)}”`:', about the whole reply');
  return b;
}
function branchChips(mid){
  const bs=[...shownOn(mid).filter(t=>!t.anchorDiagram),...movedOn(mid)];if(!bs.length)return null;
  const wrap=document.createElement('div');wrap.className='bchips';
  for(const t of bs)wrap.appendChild(makeBranchChip(t));
  return wrap;
}
// While a reply is being written: a shimmering line saying what it's doing now (with the time so far) and,
// before any text arrives, the steps so far (searches, pages read), the 10 most recent.
// Decoupled from body rendering so the 1s elapsed-time tick updates .lt in place without re-running renderRich.
function updateLiveTime(headEl,secs){
  if(!headEl||secs<2)return;
  let lt=headEl.querySelector('.lt');
  if(!lt){lt=document.createElement('span');lt.className='lt';headEl.appendChild(lt)}
  const txt=secs+'s';
  if(lt.textContent!==txt)lt.textContent=txt;
}
function streamInto(body,m){
  const st=m.live||[],cur=st.length&&!st[st.length-1].done?st[st.length-1]:null,secs=m.t0?Math.floor((Date.now()-m.t0)/1000):0;
  const cap=(x)=>x[0].toUpperCase()+x.slice(1),now=(x)=>x.replace(/^searched /,'searching ').replace(/^read /,'reading ').replace(/^looked at /,'looking at ');
  const th=!m.reconnecting&&!m.sending&&!cur&&m.thought?thoughtPreview(m.thought):null;
  const what=m.reconnecting?'Waiting for connection':m.sending?'Sending':cur?cap(now(cur.text)):th&&th.head?th.head:!m.content?(st.length?'Thinking about what it found':'Thinking'):th?(st.length?'Thinking about what it found':'Thinking'):'';
  const head=what?`<div class="lhead">${ic(cur?cur.icon:'dots')}<span class="shimmer">${esc(trunc(what,110))}…</span>${secs>=2?`<span class="lt">${secs}s</span>`:''}</div>`:'';
  const thoughtHtml=th&&th.body?`<div class="lthought">${esc(th.body)}</div>`:'';
  if(!m.content){
    const done=st.filter(x=>x!==cur),shown=done.slice(-10),more=done.length-shown.length;
    const stepKey=`${what}\0${cur?cur.icon:''}\0${th?th.body:''}\0${more}\0${shown.map(x=>x.icon+':'+x.text).join('\0')}`;
    if(body.__streamMd===''&&body.__liveKey===stepKey&&body.firstElementChild&&body.firstElementChild.classList.contains('live')){
      updateLiveTime(body.firstElementChild.querySelector('.lhead'),secs);
      return false;
    }
    const list=shown.length?`<ol class="lsteps">${more?`<li class="more"><span>${more} earlier step${more>1?'s':''}</span></li>`:''}${shown.map(x=>`<li>${ic(x.icon)}<span>${esc(trunc(cap(x.text),120))}</span></li>`).join('')}</ol>`:'';
    body.innerHTML=`<div class="live">${head}${thoughtHtml}${list}</div>`;
    body.__streamMd='';body.__liveKey=stepKey;
    return true;
  }
  let changed=false;
  if(body.__streamMd!==m.content){
    renderRich(body,m.content,false);
    body.__streamMd=m.content;body.__liveKey='';
    changed=true;
    if(m.role==='assistant'&&body.querySelector('.mermaid-box:not([data-done]):not([data-open]),.wg-box:not([data-done])')){
      const p=hydrateRich(body);
      if(state.conv&&state.conv.ui&&state.conv.ui.view==='canvas')p.then(()=>invalidate('edges-soon'));
    }
  }
  const liveEl=body.lastElementChild&&body.lastElementChild.classList.contains('live')?body.lastElementChild:null;
  if(!head){
    if(liveEl){liveEl.remove();body.__liveKey='';changed=true}
  }else{
    const liveKey=`${what}\0${cur?cur.icon:''}\0${th?th.body:''}`;
    if(liveEl&&body.__liveKey===liveKey){
      updateLiveTime(liveEl.querySelector('.lhead'),secs);
    }else{
      if(liveEl)liveEl.innerHTML=head+thoughtHtml;
      else body.insertAdjacentHTML('beforeend',`<div class="live">${head}${thoughtHtml}</div>`);
      body.__liveKey=liveKey;changed=true;
    }
  }
  return changed;
}
/* where a reply looked on the web: the searches it ran and the pages they returned (kept outside .body, so anchors never count it) */
function webSources(m){
  const qs=m.searches||[],src=(m.sources||[]).filter(s=>/^https?:\/\//i.test(s.url));
  if(!qs.length&&!src.length)return null;
  const d=document.createElement('details');d.className='wsrc';
  const host=(u)=>{try{return new URL(u).hostname.replace(/^www\./,'')}catch(e){return ''}};
  d.innerHTML=`<summary>${ic('globe')}<span></span></summary>`;
  d.querySelector('summary span').textContent='Searched the web'+(qs.length>1?` ${qs.length} times`:'')+(src.length?` · ${src.length} source${src.length>1?'s':''}`:'');
  if(qs.length){const p=document.createElement('div');p.className='wq';p.textContent=qs.map(q=>'“'+q+'”').join(' · ');d.appendChild(p)}
  if(src.length){const ol=document.createElement('ol');
    for(const s of src){const li=document.createElement('li'),a=document.createElement('a');a.href=s.url;a.target='_blank';a.rel='noopener noreferrer';a.textContent=s.title||s.url;
      const h=document.createElement('span');h.className='wh';h.textContent=host(s.url);li.append(a,' ',h);ol.appendChild(li)}
    d.appendChild(ol)}
  return d;
}
const streamQ=new Set();let streamTimer=0;
function queueStream(mid){
  streamQ.add(mid);
  if(streamTimer)return;
  streamTimer=setTimeout(()=>{
    streamTimer=0;
    const onCv=state.conv&&state.conv.ui.view==='canvas';
    let anyChanged=false;
    if(!onCv){
      for(const id of streamQ){
        const m=state.conv.msgs[id];const c=msgCache.get(id);if(!m||!c||!m.pending)continue;
        const pb=c.el.closest('.pb');const stick=pb&&!pb.__touching&&!pb.__userUp&&pb.scrollHeight-pb.scrollTop-pb.clientHeight<40;
        if(streamInto(c.el.querySelector('.body'),m)){anyChanged=true;if(stick){pb.__autoScroll=true;pb.scrollTop=pb.scrollHeight;pb.__lastTop=pb.scrollTop;pb.__autoScroll=false}}
      }
    }else{
      for(const id of streamQ){const m=state.conv.msgs[id];const b=m&&m.pending&&document.querySelector(`#cv .msg[data-mid="${id}"] .body`);if(b){const f=b.closest('.cfull');const stick=f&&f.scrollHeight-f.scrollTop-f.clientHeight<80;if(streamInto(b,m)){anyChanged=true;if(stick)f.scrollTop=f.scrollHeight}}}
    }
    streamQ.clear();if(anyChanged){if(!onCv)wiresSoon();else invalidate('edges-soon')}
  },70);
}

/* ---------- panes ---------- */
function slotPaneEl(){
  let el=paneEls.get('slot');if(el)return el;
  el=document.createElement('section');el.className='pane slot-pane';el.dataset.tid='slot';
  el.innerHTML=`<div class="ph"><span class="pgrip" title="Drag to reorder panes"></span><span class="slot-ico">${ic('swap')}</span><div class="ph-main"><div class="ph-title">Swap slot</div></div><div class="ph-win"><button class="ib pclose" data-act="close" title="Remove this swap slot (⌘⇧\\ / Ctrl+Shift+\\)">${ic('x')}</button></div></div>
    <div class="pb"><div class="slot-empty"><div class="slot-badge">${ic('swap')}</div><h3>Branches open here</h3><p>Highlight text or open any branch to place it in this slot without resizing your other panes.</p><button type="button" class="slot-rm" data-act="close">Remove slot</button></div></div>
    <div class="rail-label"><span class="slot-ico">${ic('swap')}</span><span class="rl">Swap slot</span></div>`;
  paneEls.set('slot',el);
  return el;
}
function paneEl(tid){
  let el=paneEls.get(tid);if(el)return el;
  if(tid==='doc')return docPaneEl();
  if(tid==='wiki')return app.wikiPaneEl();
  if(tid==='wiki-chat')return app.wikiChatPaneEl();
  if(tid==='slot')return slotPaneEl();
  const isMain=tid==='main';
  el=document.createElement('section');el.className='pane'+(isMain?' main':'');el.dataset.tid=tid;
  el.innerHTML=`<div class="ph"><span class="pgrip" title="Drag to reorder panes"></span>${isMain?'<span class="dot"></span>':`<span class="sdot" data-markbranch="${esc(tid)}">${ic('mark')}</span>`}<div class="ph-main"><div class="ph-title" spellcheck="false"></div><div class="ph-orow"><div class="ph-origin"></div><button class="pox" data-act="oexp" title="Show the whole line"></button></div></div>
    <div class="ph-act"><button type="button" class="swpill" data-act="swap" title="Swap slot is on: opening or creating a branch replaces this pane at the same width. Click to keep this pane instead.">${ic('swap')}<span>Swap</span></button><div class="pjump"><button class="ib jp" data-act="jprev" title="Return to where you were reading before you jumped here">${ic('jprev')}</button><button type="button" class="ib jmbtn" data-act="jmenu" aria-haspopup="menu" aria-expanded="false" title="Jump within this thread (top, latest reply, bottom, or any turn)">${ic('jump')}</button><button type="button" class="ib pmk" data-act="mkmenu" aria-haspopup="menu" aria-expanded="false" title="Marks in this thread"></button></div><button type="button" class="ib psec" data-act="sec-toggle" title="Hide outline">${ic('list')}</button><button class="ib" data-act="jsearch" title="Search this thread">${ic('search')}</button><div class="pzoom"><button class="ib" data-act="zout" title="Zoom out">${ic('minus')}</button><button class="pzl" data-act="zedit"></button><button class="ib" data-act="zin" title="Zoom in">${ic('plus')}</button></div>${paneWidth()}${paneMenu(isMain
      ?pmi('data-act="restart"','restart','Start over','An empty main thread from the document','Start the main thread over: an empty main thread, from just the document. What was in it is kept as another version (Branches in the sidebar), with its branches and flashcards; “Use this version” there brings it back.')
        +'<button type="button" class="pmi" role="menuitem" data-act="swap"></button>'
      :pmi('data-act="take"','take','Takeaway','Stash the key points in the parent thread','Add a short takeaway from this branch to its parent')
        +pmi('data-act="foldwiki"','wiki','Fold into Wiki','Update this chat’s Wiki with what you learned here','Have the Wiki agent read this branch and fold its conclusions into the Wiki')
        +pmi('data-act="mkcards"','cards','Draft flashcards','From this branch, into your inbox','Have the model draft flashcards from this branch into your inbox','kmk')
        +pmi('data-act="promote"','ext','Promote or move','To its own conversation, or into another','Promote this branch to its own conversation, or move it into an existing conversation')
        +pmi('data-act="export"','dl','Export or share','Download, or share a link','Export or share this branch')
        +'<button type="button" class="pmi" role="menuitem" data-act="swap"></button>'
        +'<button type="button" class="pmi" role="menuitem" data-act="markbranch"></button>'
        +'<button type="button" class="pmi" role="menuitem" data-act="pin"></button>'
        +pmSep+pmi(`data-delb="${esc(tid)}"`,'trash','Delete branch','With everything branched from it','Delete this branch and everything branched from it','dz'))}</div>
    ${paneWin(isMain?'Close the main thread’s pane. Main thread, under Branches in the sidebar, brings it back.':'Close this pane. Branches open under it stay open; the branch stays saved.')}</div>
    <div class="pb"><div class="msgs"></div></div>
    <div class="jumpw"><div class="jback"><button class="jb-go" data-act="jback" title="Return to where you were reading before you jumped here">${ic('jprev')}Back to where you were</button><button class="jb-x" data-act="jbackx" title="Dismiss">${ic('x')}</button></div></div>
    ${isMain?'':`<div class="tk"><div class="tkb"><span class="tkl">Takeaway to parent</span><input placeholder="Optional: what to focus on" autocomplete="off"><button class="go" title="Generate 2–4 takeaway bullets and add them to the end of the parent thread">Add</button><button class="ib" data-act="take" title="Cancel">${ic('x')}</button></div></div>`}
    <form class="composer"><div class="cbox"><textarea rows="1"></textarea><button class="ib refb" type="button" data-act="addref" title="Reference another conversation, branch, or mark (@)">${ic('at')}</button><button class="sendb" type="submit"></button></div></form>
    <div class="rail-label"><span class="dot"></span><span class="rl"></span></div>`;
  const ta=el.querySelector('textarea');
  ta.placeholder=io.offline?'Offline — reconnect to ask…':(isMain?'Ask anything…':'Ask a follow-up in this branch…');
  const dv=draftOf(tid);if(dv){ta.value=dv;requestAnimationFrame(()=>{autosize(ta);updateComposer(tid)})}
  ta.addEventListener('input',()=>{autosize(ta);updateComposer(tid);setDraft(tid,ta.value,ta)});
  ta.addEventListener('keydown',e=>{
    if(e.isComposing)return;
    if((e.metaKey||e.ctrlKey)&&e.shiftKey&&e.key==='Enter'){e.preventDefault();branchKeyAction(tid,ta,false);return}
    if(e.key==='Tab'&&!e.shiftKey&&!e.metaKey&&!e.ctrlKey&&!e.altKey&&!ta.value&&acceptFirstComposerPath(tid,ta,false)){e.preventDefault();return}
    if(e.key===' '&&!e.metaKey&&!e.ctrlKey&&!e.altKey&&!ta.value&&acceptFirstComposerPath(tid,ta,false)){e.preventDefault();return}
    if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();submit(tid)}
  });
  ta.addEventListener('beforeinput',e=>{
    if(e.inputType==='insertText'&&e.data===' '&&!ta.value&&acceptFirstComposerPath(tid,ta,false))e.preventDefault();
  });
  el.querySelector('.refb').addEventListener('click',e=>{e.preventDefault();e.stopPropagation();openRefPopFromButton(tid,e.currentTarget,ta)});
  el.querySelector('form').addEventListener('submit',e=>{
    e.preventDefault();
    const target=getBranchTarget(tid);
    if(target&&(ta.value.trim()||getPending(tid).length||getPendingRefs(tid).length)){submit(tid);return}
    const s=streaming.get(tid);if(s){stopReply(s);return}
    submit(tid);
  });
  if(getPendingRefs(tid).length)queueMicrotask(()=>renderPendingRefs(tid));
  if(getBranchTarget(tid))queueMicrotask(()=>renderBranchTarget(tid));
  const tk=el.querySelector('.tk');
  // the takeaway bar goes away with its ✕, Esc, or a swipe (sideways or down; not from inside the text field)
  if(tk){let sw=null;tk.addEventListener('touchstart',e=>{sw=e.target.closest('input,button')?null:{x:e.touches[0].clientX,y:e.touches[0].clientY}},{passive:true});
    tk.addEventListener('touchmove',e=>{if(!sw)return;const dx=e.touches[0].clientX-sw.x,dy=e.touches[0].clientY-sw.y;if(Math.abs(dx)>60||dy>40){sw=null;tk.classList.remove('show')}},{passive:true})}
  if(tk){const inp=tk.querySelector('input');const go=()=>{tk.classList.remove('show');const f=inp.value.trim();inp.value='';bringBack(tid,f)};
    tk.querySelector('.go').addEventListener('click',go);inp.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();go()}else if(e.key==='Escape')tk.classList.remove('show')})}
  const title=el.querySelector('.ph-title');
  title.addEventListener('dblclick',()=>{if(isMain)return;title.contentEditable='true';title.focus();document.getSelection().selectAllChildren(title)});
  title.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();title.blur()}});
  title.addEventListener('blur',()=>{if(title.contentEditable!=='true')return;title.contentEditable='false';const v=title.textContent.trim();if(v&&T(tid)){const ch=v!==T(tid).title;T(tid).title=v;if(ch)T(tid).titleKept=true;delete T(tid).autoTitle;refreshAnchorsFor(tid);invalidate('map');save()}});
  const pb=el.querySelector('.pb');
  const jb=el.querySelector('.jback');
  if(jb){
    jb.addEventListener('mouseenter',()=>clearTimeout(el.__pillT));
    jb.addEventListener('mouseleave',()=>{if(el.classList.contains('backpill')){clearTimeout(el.__pillT);el.__pillT=setTimeout(()=>el.classList.remove('backpill'),1200)}});
  }
  pb.addEventListener('touchstart',()=>{pb.__touching=true},{passive:true});
  pb.addEventListener('touchend',()=>{pb.__touching=false},{passive:true});
  pb.addEventListener('touchcancel',()=>{pb.__touching=false},{passive:true});
  pb.addEventListener('wheel',e=>{if(e.deltaY<0)pb.__userUp=true},{passive:true});
  pb.addEventListener('scroll',()=>{
    const top=pb.scrollTop;
    if(!pb.__autoScroll){
      if(pb.__lastTop!=null&&top<pb.__lastTop-2)pb.__userUp=true;
      else if(pb.scrollHeight-top-pb.clientHeight<8)pb.__userUp=false;
    }
    pb.__lastTop=top;
    wiresSoon();updateJump(el,true);notePaneSpot(el);syncSectionBarsSoon(pb);
  },{passive:true});
  paneRO.observe(pb);
  paneEls.set(tid,el);originRO.observe(el);return el;
}
/* Every thread pane keeps its place when its width changes (another pane collapsed, closed or opened, the sidebar
   went, the window resized): text re-wraps at once, and the same scroll offset would point somewhere else. As you
   scroll, a pane notes what's at its reading line (the message, the paragraph in it, how far into that) or that it's
   at the bottom; a width change puts that back. Safari has no scroll anchoring of its own, and Chrome's misses this. */
const PANE_BLOCKS='p,li,pre,blockquote,h1,h2,h3,h4,h5,h6,table,.mermaid-box,.wg-box,.math.display,mjx-container[display],img,hr';
const ZOOM_BLOCKS=PANE_BLOCKS+',figure,.aimg';
const SPOT_IGNORE='.sec-bar,.sec-side,.dmark,.katex-mathml,.mfoot,.uact,.acts';
// Capture what sits at the reading line before a CSS zoom change (the DOM stays connected, so a live
// text node or block keeps the exact visual spot across reflows in both Chromium and WebKit).
function captureScrollSpot(scroller,root,opts){
  if(!scroller||!root||!scroller.clientHeight||scroller.clientWidth<50)return null;
  const cached=scroller.__zspot;
  if(cached&&Math.abs(scroller.scrollTop-cached.top)<=2){
    const s=cached.spot;
    if(s.top&&scroller.scrollTop<=2)return s;
    if(s.bottom&&opts&&opts.keepBottom&&scroller.scrollHeight-scroller.scrollTop-scroller.clientHeight<4)return s;
    if(s.node&&s.node.isConnected&&root.contains(s.node))return s;
    if(s.el&&s.el.isConnected&&root.contains(s.el))return s;
  }
  scroller.__zspot=null;
  if(scroller.scrollTop<=2)return {top:true};
  if(opts&&opts.keepBottom&&scroller.scrollHeight-scroller.scrollTop-scroller.clientHeight<4)return {bottom:true};
  const sr=scroller.getBoundingClientRect(),y=sr.top+sr.height*app.READ_LINE;
  const rr=root.getBoundingClientRect(),probeX=rr.width>20?Math.max(sr.left+8,Math.min(sr.right-8,rr.left+rr.width/2)):sr.left+sr.width/2;
  const c=caretAt(probeX,y);
  if(c&&root.contains(c.node)&&!c.node.parentElement?.closest(SPOT_IGNORE)){
    const cr=charRect(c.node,c.off);
    if(cr&&cr.height&&cr.bottom>=sr.top&&cr.top<=sr.bottom&&Math.abs((cr.top+cr.bottom)/2-y)<=Math.max(48,cr.height*2)){
      return {node:c.node,off:c.off,y:cr.top-sr.top};
    }
  }
  const blocks=[...root.querySelectorAll(ZOOM_BLOCKS)].filter(b=>!b.parentElement.closest(ZOOM_BLOCKS));
  const host=blocks.find(b=>{const r=b.getBoundingClientRect();return r.height>0&&r.bottom>y})||blocks[blocks.length-1];
  if(!host)return null;
  const r=host.getBoundingClientRect();
  return {el:host,f:r.height?Math.max(0,Math.min(1,(y-r.top)/r.height)):0};
}
function restoreScrollSpot(scroller,spot,scale=1){
  if(!scroller||!spot)return false;
  let ok=false;
  if(spot.top){scroller.scrollTop=0;ok=true}
  else if(spot.bottom){scroller.scrollTop=scroller.scrollHeight;ok=true}
  else{
    const sr=scroller.getBoundingClientRect(),inv=scale>0?scale:1;
    const maxY=spot.clampBottom?Math.max(8,sr.height-Math.min(80,sr.height*0.25)):Infinity;
    const wantY=(y)=>spot.clampBottom?Math.min(maxY,Math.max(4,y)):y;
    if(spot.node&&spot.node.isConnected&&scroller.contains(spot.node)){
      const cr=charRect(spot.node,spot.off);
      if(cr&&cr.height){const dy=(cr.top-sr.top-wantY(spot.y))/inv;if(Math.abs(dy)>=0.5)scroller.scrollTop+=dy;ok=true}
    }
    if(!ok&&spot.el&&spot.el.isConnected&&scroller.contains(spot.el)){
      const r=spot.el.getBoundingClientRect(),y=Number.isFinite(spot.y)?sr.top+wantY(spot.y):sr.top+sr.height*app.READ_LINE;
      const dy=(r.top+(Number.isFinite(spot.y)?0:spot.f*r.height)-y)/inv;if(Math.abs(dy)>=0.5)scroller.scrollTop+=dy;ok=true;
    }
  }
  if(ok)scroller.__zspot={spot,top:scroller.scrollTop};
  return ok;
}
function paneSpotNow(pb,{allowBottom=true}={}){
  const left=pb.scrollLeft>1?pb.scrollLeft:0;
  if(allowBottom&&pb.scrollHeight-pb.scrollTop-pb.clientHeight<4)return left?{bottom:true,left}:{bottom:true};
  const pbRect=pb.getBoundingClientRect(),top=pbRect.top,y=top+pb.clientHeight*app.READ_LINE,msgs=[...pb.querySelectorAll(':scope .msgs>.msg')];
  const m=msgs.find(x=>{const r=x.getBoundingClientRect();return r.bottom>y})||msgs[msgs.length-1];if(!m)return null;
  const blocks=[...m.querySelectorAll(PANE_BLOCKS)].filter(b=>!b.parentElement.closest(PANE_BLOCKS));
  const host=blocks.find(b=>b.getBoundingClientRect().bottom>y)||m,r=host.getBoundingClientRect();
  const sp={mid:m.dataset.mid,i:host===m?-1:blocks.indexOf(host),f:r.height?Math.max(0,Math.min(1,(y-r.top)/r.height)):0};
  if(left)sp.left=left;
  // exactly: the character at the reading line, and how far below its line's top the reading line is
  let probeY=y;
  const bar=m.querySelector(':scope>.sec-bar');
  if(bar){const br=bar.getBoundingClientRect();if(br.height&&br.bottom>probeY&&br.top<=probeY)probeY=Math.min(pbRect.bottom-8,br.bottom+6)}
  const mr=m.getBoundingClientRect();
  const probeX=mr.width>20?Math.max(pbRect.left+8,Math.min(pbRect.right-8,mr.left+mr.width/2)):pbRect.left+pb.clientWidth/2;
  const c=caretAt(probeX,probeY);
  // measured from the top of the pane, not of its scrolling part: the header can change height too (a narrow pane's
  // buttons wrap onto a second row), and the text should stay where it is on screen
  if(c&&pb.contains(c.node)&&!c.node.parentElement?.closest(SPOT_IGNORE)){
    const cr=charRect(c.node,c.off);
    if(cr&&cr.height&&cr.bottom>=pbRect.top&&cr.top<=pbRect.bottom&&Math.abs((cr.top+cr.bottom)/2-probeY)<=Math.max(48,cr.height*2)){
      sp.text={node:c.node,off:c.off,y:cr.top-pb.closest('.pane').getBoundingClientRect().top};
    }
  }
  return sp;
}
function caretAt(x,y){
  if(document.caretRangeFromPoint){const r=document.caretRangeFromPoint(x,y);if(r&&r.startContainer.nodeType===3)return {node:r.startContainer,off:r.startOffset}}
  else if(document.caretPositionFromPoint){const p=document.caretPositionFromPoint(x,y);if(p&&p.offsetNode.nodeType===3)return {node:p.offsetNode,off:p.offset}}
  return null;
}
function charRect(node,off){
  const n=node.length;if(!n)return null;const a=Math.min(off,n-1),r=document.createRange();r.setStart(node,a);r.setEnd(node,a+1);
  const rs=r.getClientRects();return rs.length?rs[0]:r.getBoundingClientRect();
}
// the full spot is worked out once scrolling pauses (120 ms); whether it's at the bottom is noted at once (cheap), so a
// width change right after scrolling to the end keeps it there instead of going back to the spot from before
function notePaneSpot(el){if(el.__restoring)return;const pb=el.querySelector('.pb');
  // a scroll while the width differs from the one last handled is the text re-wrapping (Safari fires one before the
  // resize is handled), not the reader: it mustn't replace the spot that's about to be put back
  if(pb&&pb.__tw&&Math.abs(pb.clientWidth-pb.__tw)>1)return;
  if(pb&&pb.clientWidth>100){el.__lag=true;el.__atEnd=pb.scrollHeight-pb.scrollTop-pb.clientHeight<4}
  clearTimeout(el.__spotT);el.__spotT=setTimeout(()=>{if(pb&&pb.clientWidth>100&&!el.__restoring){el.__spot=paneSpotNow(pb);el.__spotTop=pb.scrollTop;el.__spotLeft=pb.scrollLeft;el.__lag=false;keepPaneSpot(el,el.__spot)}},120)}
function putPaneSpot(el,sp){
  const pb=el.querySelector('.pb');if(!sp||!pb)return;
  if(el.__stopHold)el.__stopHold(true);
  const gen=(el.__restGen=(el.__restGen||0)+1);
  el.__restoring=true;el.__lag=false;clearTimeout(el.__spotT);
  const pbRect=pb.getBoundingClientRect(),elTop=el.getBoundingClientRect().top;
  const maxY=sp.clampBottom?Math.max(pbRect.top+8,pbRect.bottom-Math.min(80,pbRect.height*0.25)):Infinity;
  const targetYOf=(y)=>Math.min(maxY,Math.max(pbRect.top+4,elTop+y));
  const t=sp.text,cr=t&&t.node.isConnected&&pb.contains(t.node)&&charRect(t.node,t.off);
  const se=sp.el&&sp.el.isConnected&&pb.contains(sp.el)?sp.el:null,er=se&&se.getBoundingClientRect();
  if(sp.bottom)pb.scrollTop=pb.scrollHeight;
  else if(cr&&cr.height){
    const dy=cr.top-targetYOf(t.y);if(Math.abs(dy)>=0.5)pb.scrollTop+=dy;
  }else if(er&&er.height&&Number.isFinite(sp.y)){
    const dy=er.top-targetYOf(sp.y);if(Math.abs(dy)>=0.5)pb.scrollTop+=dy;
  }else{const m=pb.querySelector(`.msgs>.msg[data-mid="${CSS.escape(sp.mid)}"]`);if(m){
    const blocks=[...m.querySelectorAll(PANE_BLOCKS)].filter(b=>!b.parentElement.closest(PANE_BLOCKS)),host=sp.i>=0&&blocks[sp.i]||m,r=host.getBoundingClientRect();
    const dy=r.top+sp.f*r.height-pbRect.top-pb.clientHeight*app.READ_LINE;if(Math.abs(dy)>=0.5)pb.scrollTop+=dy}}
  if(Number.isFinite(sp.left))pb.scrollLeft=sp.left;
  pb.__lastTop=pb.scrollTop;el.__spotTop=pb.scrollTop;el.__spotLeft=pb.scrollLeft;
  requestAnimationFrame(()=>requestAnimationFrame(()=>{if(el.__restGen===gen){el.__restoring=false;el.__spotTop=pb.scrollTop;el.__spotLeft=pb.scrollLeft}}));
}
/* Where each pane was, kept per conversation in this window's layout (ui.pspot[tid]: saved with api/layout, never with
   the conversation, so another window or device keeps its own), so coming back to the conversation, here or after a
   reload, puts every pane back where you were reading instead of at its end. Stored as the message, which character in
   it (counted as anchors are: charPos, so math that renders later doesn't shift it) and how far down the pane; a pane
   at its bottom keeps nothing, so it comes back at the bottom, following what's new. A layout-only save a moment after
   scrolling stops, and at once when the tab hides or another conversation opens (flushPaneSpots). */
function savedSpot(el,sp,round=true){
  if(!sp||sp.bottom||!sp.mid)return null;
  const out={mid:sp.mid,i:sp.i,f:Math.round(sp.f*1000)/1000};
  if(Number.isFinite(sp.left)&&sp.left>1)out.l=Math.round(sp.left);
  const m=el.querySelector(`.msgs>.msg[data-mid="${CSS.escape(sp.mid)}"]`),t=sp.text;
  if(m&&t&&t.node.isConnected&&m.contains(t.node)){
    // a character that's there, on this line: the caret can sit at the end of a text node (the reading line past the
    // end of a paragraph's last line) or on a space, and counted from there it would come back as the first character
    // of the next paragraph or line, a line or more lower
    const s=t.node.nodeValue;let off=Math.min(t.off,s.length-1);while(off>0&&/\s/.test(s[off]))off--;
    const at=off>=0?charPos(m,t.node,off):-1,cr=at>=0&&charRect(t.node,off);
    if(cr){const y=cr.top-el.getBoundingClientRect().top;out.at=at;out.y=round?Math.round(y):y}
  }
  return out;
}
let pspotT=0;
function keepPaneSpot(el,sp){
  const c=state.conv,tid=el.dataset.tid;if(!c||!c.ui||!tid||tid==='doc'||tid==='wiki'||tid==='wiki-chat'||c.ui.view!=='panes')return;
  const was=c.ui.pspot||{},next={...was},s=savedSpot(el,sp);
  if(s)next[tid]=s;else delete next[tid];
  for(const k of Object.keys(next))if(!c.ui.open.includes(k))delete next[k];   // only the panes that are open
  if(JSON.stringify(next)===JSON.stringify(was))return;
  if(Object.keys(next).length)c.ui.pspot=next;else delete c.ui.pspot;
  clearTimeout(pspotT);pspotT=setTimeout(()=>{pspotT=0;app.saveLayoutNow()},2000);
}
let pscrollT=0;
function samplePanesScroll(){
  const c=state.conv,box=$('#panes');
  if(!c||!c.ui||c.ui.view!=='panes'||!box)return false;
  const l=Math.round(box.scrollLeft),t=Math.round(box.scrollTop);
  const next=(l>1||t>1)?[l,t]:null,was=c.ui.pscroll||null;
  if(JSON.stringify(next)===JSON.stringify(was))return false;
  if(next)c.ui.pscroll=next;else delete c.ui.pscroll;
  return true;
}
$('#panes').addEventListener('scroll',()=>{
  const c=state.conv;if(!c||!c.ui||c.ui.view!=='panes')return;
  clearTimeout(pscrollT);
  pscrollT=setTimeout(()=>{
    pscrollT=0;
    if(samplePanesScroll()){clearTimeout(pspotT);pspotT=setTimeout(()=>{pspotT=0;app.saveLayoutNow()},2000)}
    if(unread.size)invalidate('badges');
  },120);
},{passive:true});
// leaving the conversation (another one opening: a save later would be of that one's layout) or the tab hiding:
// where every pane is right now, not the spot noted a moment after it last stopped scrolling (the reader may have
// clicked away within that moment), then saved. A pane still being put back keeps the spot it's being put back to.
function flushPaneSpots(){
  let dirty=false;
  for(const [tid,el] of paneEls){
    if(tid==='doc'||tid==='wiki'||tid==='wiki-chat'||el.__restoring||isCollapsed(tid))continue;const pb=el.querySelector(':scope>.pb');
    if(pb&&pb.clientWidth>100&&pb.clientHeight&&el.__lag){clearTimeout(el.__spotT);el.__spot=paneSpotNow(pb);el.__spotTop=pb.scrollTop;el.__spotLeft=pb.scrollLeft;el.__lag=false;keepPaneSpot(el,el.__spot)}
  }
  clearTimeout(pscrollT);pscrollT=0;
  if(samplePanesScroll())dirty=true;
  if(pspotT||dirty){clearTimeout(pspotT);pspotT=0;app.saveLayoutNow()}
}
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')flushPaneSpots()});
// the scroll offset that puts a saved spot back at the same height in the pane, or null when its message isn't there
function spotScroll(el,s){
  if(s.bottom){const pb=el.querySelector('.pb');return pb?pb.scrollHeight-pb.clientHeight:null}
  const pb=el.querySelector('.pb'),m=pb&&pb.querySelector(`.msgs>.msg[data-mid="${CSS.escape(s.mid)}"]`);if(!m)return null;
  if(s.at!=null&&Number.isFinite(s.y)){
    const a=charAt(m,s.at),cr=a&&charRect(a[0],a[1]);
    if(cr&&cr.height){
      const top=pb.getBoundingClientRect().top,bodyY=s.y-(top-el.getBoundingClientRect().top);
      const y=Math.min(pb.clientHeight*0.6,Math.max(8,bodyY));
      return pb.scrollTop+cr.top-top-y;
    }
  }
  const blocks=[...m.querySelectorAll(PANE_BLOCKS)].filter(b=>!b.parentElement.closest(PANE_BLOCKS)),host=s.i>=0&&blocks[s.i]||m,r=host.getBoundingClientRect();
  return pb.scrollTop+r.top+s.f*r.height-pb.getBoundingClientRect().top-pb.clientHeight*app.READ_LINE;
}
// put it back, and keep putting it back for a moment while the pane is still being laid out (math, diagrams and
// pictures render later and move the text), unless the reader scrolls, touches, clicks or types, or something else
// moves the pane meanwhile (a search result, a citation or a card opening the conversation to a message wins)
function holdPaneSpot(el,s,ms=1200){
  const pb=el.querySelector('.pb');if(!pb)return false;
  if(el.__stopHold)el.__stopHold(true);
  const first=spotScroll(el,s);if(first==null)return false;
  el.__restoring=true;clearTimeout(el.__spotT);pb.scrollTop=first;
  const wantLeft=Number.isFinite(s.l)?s.l:(Number.isFinite(s.left)?s.left:null);
  if(wantLeft!=null)pb.scrollLeft=wantLeft;
  let last=pb.scrollTop,aim=first,stopped=false;
  const w0=pb.clientWidth;
  if(w0>100){el.__spot=s.bottom?(wantLeft?{bottom:true,left:wantLeft}:{bottom:true}):paneSpotNow(pb);el.__spotTop=pb.scrollTop;el.__spotLeft=pb.scrollLeft}
  const end=performance.now()+ms,evs=['wheel','touchstart','pointerdown','keydown'];
  const done=(keep)=>{
    if(stopped)return;stopped=true;
    if(el.__stopHold===done)el.__stopHold=null;
    for(const t of evs)pb.removeEventListener(t,quit);
    el.__restoring=false;
    if(!keep&&pb.isConnected&&pb.clientWidth>100){el.__spot=paneSpotNow(pb);el.__spotTop=pb.scrollTop;el.__spotLeft=pb.scrollLeft}
  };
  const quit=()=>done();
  el.__stopHold=done;
  for(const t of evs)pb.addEventListener(t,quit,{passive:true,once:true});
  const tick=()=>{
    if(stopped||performance.now()>end||!pb.isConnected)return done();
    if(Math.abs(pb.clientWidth-w0)>1)return done(true);   // a resize is underway: paneRO puts el.__spot back
    const max=pb.scrollHeight-pb.clientHeight;
    if(Math.abs(pb.scrollTop-last)>2&&!(pb.scrollTop>=max-1&&pb.scrollTop<last))return done();   // moved by something else (not just clamped short)
    // write only when the text it's holding has moved (math or a picture above it laid out): not just because the
    // scroll offset differs, which is also what a smooth scroll starting elsewhere looks like on its first frame, and
    // setting scrollTop would cancel that (a search result opening the conversation was stopped dead this way)
    const t=spotScroll(el,s);if(t!=null&&Math.abs(t-aim)>1){aim=t;pb.scrollTop=t;last=pb.scrollTop}
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);return true;
}
// a conversation just opened (its panes built afresh, at their ends): each pane back to where this window last was;
// one with no spot kept is held at its end while it's laid out (math and diagrams render after it's built and would
// otherwise leave it short of the end, the newest reply partly out of sight)
function restorePaneSpots(atTop){
  const u=state.conv&&state.conv.ui;if(!u||u.view!=='panes')return;
  const ps=u.pspot||{};
  for(const k of Object.keys(ps))if(!u.open.includes(k)||!ps[k]||!ps[k].mid)delete ps[k];
  for(const tid of u.open){
    const el=paneEls.get(tid);if(tid==='doc'||tid==='wiki'||tid==='wiki-chat'||tid==='slot'||!el)continue;
    if(isCollapsed(tid)){el.__wantSpot=ps[tid]||(atTop?null:{bottom:true});continue}
    if(ps[tid]&&holdPaneSpot(el,ps[tid]))continue;
    delete ps[tid];   // none, or its message is gone (deleted, or started over in another window): at its end (or top on fresh share/import)
    if(atTop){const pb=el.querySelector('.pb');if(pb)pb.scrollTop=0;updateJump(el)}
    else holdPaneSpot(el,{bottom:true});
  }
  if(u.pspot&&!Object.keys(u.pspot).length)delete u.pspot;
  const box=$('#panes');
  if(box){
    const sc=!atTop&&Array.isArray(u.pscroll)?u.pscroll:[0,0];
    box.scrollLeft=sc[0]||0;box.scrollTop=sc[1]||0;
    clearTimeout(pscrollT);pscrollT=0;
    wiresSoon();
  }
}
const paneRO=new ResizeObserver(es=>{for(const e of es){
  const pb=e.target,el=pb.closest('.pane');if(!el||el.dataset.tid==='doc'||el.dataset.tid==='wiki'||el.dataset.tid==='wiki-chat'||el.dataset.tid==='slot')continue;const w=pb.clientWidth,h=pb.clientHeight;
  if(w<100)continue;   // a collapsed strip: keep the width it had, so expanding it puts the place back too
  if(el.__jumping){pb.__tw=w;pb.__th=h;continue}   // a jump to a passage while panes open must win over restoring the old spot
  const wChg=pb.__tw&&Math.abs(w-pb.__tw)>1;
  const hShrink=pb.__th&&h<pb.__th-1;
  if(wChg){
    if(el.__lag){   // scrolled moments ago outside layout(): the noted spot is out of date
      clearTimeout(el.__spotT);el.__spot=null;if(el.__atEnd)putPaneSpot(el,{bottom:true});el.__lag=false;pb.__tw=w;pb.__th=h;setTimeout(()=>notePaneSpot(el),60);continue}
    if(el.__spot)putPaneSpot(el,el.__spot);
  }else if(hShrink&&!el.__lag&&el.__spot){
    if(el.__spot.bottom){
      putPaneSpot(el,el.__spot);
    }else if(el.__spot.clampBottom){
      const sp=el.__spot,pbRect=pb.getBoundingClientRect();
      const t=sp.text,cr=t&&t.node.isConnected&&pb.contains(t.node)&&charRect(t.node,t.off);
      const se=sp.el&&sp.el.isConnected&&pb.contains(sp.el)?sp.el:null,er=se&&se.getBoundingClientRect();
      const rect=(cr&&cr.height)?cr:(er&&er.height?er:null);
      if(rect&&rect.bottom>pbRect.bottom-8)putPaneSpot(el,sp);
    }
  }
  pb.__tw=w;pb.__th=h;
}});
function markJumping(pe,ms=900){
  if(!pe)return;
  clearTimeout(pe.__jumping);pe.__jumping=setTimeout(()=>{pe.__jumping=0;if(pe.isConnected)updateJump(pe)},ms);
}
// Programmatic pane/card jumps go through jumpScrollTo/jumpScrollBy so any pane scroller automatically gets
// el.__jumping and ResizeObserver (paneRO / docView.ro) never snaps a jump back to the pre-jump reading spot.
function jumpScrollTo(scroller,opts,ms=900){
  if(!scroller)return;
  const pe=scroller.closest('.pane');
  if(pe)markJumping(pe,ms);
  if(opts&&opts.behavior==='instant'&&(typeof opts.top==='number'||typeof opts.left==='number')){
    if(typeof opts.top==='number')scroller.scrollTop=opts.top;
    if(typeof opts.left==='number')scroller.scrollLeft=opts.left;
  }else scroller.scrollTo(opts);
}
function jumpScrollBy(scroller,opts,ms=900){
  if(!scroller)return;
  const pe=scroller.closest('.pane');
  if(pe)markJumping(pe,ms);
  if(opts&&opts.behavior==='instant'&&typeof opts.top==='number')scroller.scrollTop+=opts.top;
  else scroller.scrollBy(opts);
}
function updateJump(el,fromScroll){
  const pb=el.querySelector('.pb');if(!pb)return;
  el.classList.toggle('away',pb.scrollHeight-pb.scrollTop-pb.clientHeight>100);
  el.classList.toggle('scrolled',pb.scrollTop>100);
  if(fromScroll){el.classList.add('jshow');clearTimeout(el.__jshowT);el.__jshowT=setTimeout(()=>el.classList.remove('jshow'),2200)}
  if(el.__prev!=null&&Math.abs(pb.scrollTop-el.__prev)<40&&!el.__jumping){el.__prev=null;el.classList.remove('hasprev','backpill')}
}
// pill: also float a "Back to where you were" pill over the pane (a jump within the thread you're reading, which
// would otherwise leave you only the small ↩ button to find your way back)
function rememberSpot(pe,pill){
  const pb=pe.querySelector('.pb');pe.__prev=pb.scrollTop;pe.classList.add('hasprev');
  clearTimeout(pe.__pillT);
  if(pill){
    pe.classList.add('backpill');
    pe.__pillT=setTimeout(()=>{if(pe.isConnected&&!pe.querySelector('.jback:hover'))pe.classList.remove('backpill')},3000);
  }
  // A quick return can finish scrolling while the initial jump is still guarded.
  markJumping(pe,900);
}
/* Side-question target bar: clicking "Side question" on any reply (or pressing Mod+Shift+Enter) aims this pane's
   composer at that reply without creating an empty branch until the question is actually sent. In-memory only. */
const branchTargets=new Map();
const branchTargetKey=(tid,cid=state.conv&&state.conv.id)=>cid?cid+'\0'+tid:'';
function lastAssistantMid(tid){
  const o=state.conv&&state.conv.order&&state.conv.order[tid];
  if(!o)return null;
  for(let i=o.length-1;i>=0;i--){
    const m=state.conv.msgs[o[i]];
    if(m&&m.role==='assistant'&&!m.pending)return m.id;
  }
  return null;
}
function getBranchTarget(tid){
  const k=branchTargetKey(tid);
  if(!k)return null;
  const mid=branchTargets.get(k);
  if(!mid)return null;
  const m=state.conv&&state.conv.msgs&&state.conv.msgs[mid];
  if(!m||m.thread!==tid){branchTargets.delete(k);return null}
  return mid;
}
function renderBranchTarget(tid){
  const mid=getBranchTarget(tid);
  const m=mid&&state.conv&&state.conv.msgs?state.conv.msgs[mid]:null;
  const snip=m?trunc(plain(m.content||''),64):'';
  const defPh=io.offline?'Offline — reconnect to ask…':(tid==='main'?'Ask anything…':'Ask a follow-up in this branch…');
  const hosts=[];
  const pe=paneEls.get(tid);
  if(pe){const form=pe.querySelector('.composer');if(form)hosts.push({root:pe,barHost:form,before:form.firstElementChild,ta:form.querySelector('textarea'),box:form,sendb:form.querySelector('.sendb'),canvas:false})}
  const card=document.querySelector(`#cv .cnode[data-ctid="${CSS.escape(tid)}"]`);
  if(card){const ask=card.querySelector('.cask');if(ask)hosts.push({root:card,barHost:card,before:card.querySelector(':scope > .cimgs')||ask,ta:ask.querySelector('textarea'),box:card,sendb:ask.querySelector('.sendb'),canvas:true})}
  for(const h of hosts){
    let bar=h.barHost.querySelector(':scope > .csq');
    if(!m){
      if(bar)bar.remove();
      h.box.classList.remove('branching');
      if(h.ta)h.ta.placeholder=defPh;
      if(h.canvas&&h.sendb){h.sendb.innerHTML=ic('send');h.sendb.title='Send (Enter). Shift+Enter adds a new line.'}
    }else{
      if(!bar){
        bar=document.createElement('div');bar.className='csq';
        bar.innerHTML=`<button type="button" class="csq-go" data-act="csq-jump" title="Show the reply this side question is about"><span class="csq-ico">${ic('branch')}</span><span class="csq-lbl"></span></button><button type="button" class="ib csq-x" data-act="csq-clear" title="Cancel side question (Esc)">${ic('x')}</button>`;
        h.barHost.insertBefore(bar,h.before);
      }
      bar.dataset.tmid=mid;
      const lbl=bar.querySelector('.csq-lbl');
      lbl.innerHTML=`<b>Side question</b>${snip?`<span class="csq-snip"> · ${esc(snip)}</span>`:''}`;
      h.box.classList.add('branching');
      if(h.ta)h.ta.placeholder='Ask a side question…';
      if(h.canvas&&h.sendb){h.sendb.innerHTML=ic('branch');h.sendb.title='Ask side question (Enter)'}
    }
    h.root.querySelectorAll('.msg [data-act="wbranch"]').forEach(b=>{
      const bm=b.closest('.msg');
      b.classList.toggle('on',!!(m&&bm&&bm.dataset.mid===mid));
    });
  }
  updateComposer(tid);
}
function setBranchTarget(tid,mid,{focus=true}={}){
  const m=state.conv&&state.conv.msgs&&state.conv.msgs[mid];
  if(!m||m.thread!==tid)return false;
  branchTargets.set(branchTargetKey(tid),mid);
  renderBranchTarget(tid);
  if(focus){
    const ta=state.conv.ui.view==='canvas'
      ?document.querySelector(`#cv .cnode[data-ctid="${CSS.escape(tid)}"] .cask textarea`)
      :paneEls.get(tid)&&paneEls.get(tid).querySelector('.composer textarea');
    if(ta)ta.focus({preventScroll:true});
  }
  return true;
}
function clearBranchTarget(tid,{focus=false}={}){
  const k=branchTargetKey(tid);
  if(!k||!branchTargets.has(k))return false;
  branchTargets.delete(k);
  renderBranchTarget(tid);
  if(focus){
    const ta=state.conv&&state.conv.ui.view==='canvas'
      ?document.querySelector(`#cv .cnode[data-ctid="${CSS.escape(tid)}"] .cask textarea`)
      :paneEls.get(tid)&&paneEls.get(tid).querySelector('.composer textarea');
    if(ta)ta.focus({preventScroll:true});
  }
  return true;
}
function clearActiveBranchTarget(){
  if(!state.conv)return false;
  const ae=document.activeElement;
  const host=ae&&ae.closest&&ae.closest('.pane[data-tid], .cnode[data-ctid]');
  const tid=(host&&(host.dataset.tid||host.dataset.ctid))||(state.conv.ui.view==='canvas'?cvState().sel:curPane());
  return tid?clearBranchTarget(tid):false;
}
function jumpToBranchTarget(tid){
  const mid=getBranchTarget(tid);if(!mid)return;
  if(state.conv&&state.conv.ui.view==='canvas'){
    const n=document.querySelector(`#cv .cnode[data-ctid="${CSS.escape(tid)}"]`);
    const f=n&&n.querySelector('.cfull'),el=f&&f.querySelector(`.msg[data-mid="${qid(mid)}"]`);
    if(el&&f){f.scrollBy({top:(el.getBoundingClientRect().top-f.getBoundingClientRect().top)/app.contentScale(n)-16,behavior:'smooth'});el.style.setProperty('--c',color(T(tid)));el.classList.remove('flash');void el.offsetWidth;el.classList.add('flash')}
    return;
  }
  revealMsg(tid,mid);
}
const pickedPaths=new Map();
function latestComposerPaths(tid){
  const conv=state.conv;
  if(!conv||!tid||tid==='doc'||tid==='wiki'||tid==='wiki-chat'||tid==='slot'||streaming.has(tid))return null;
  const ord=conv.order&&conv.order[tid];
  if(!Array.isArray(ord)||!ord.length)return null;
  const mid=ord[ord.length-1],m=conv.msgs&&conv.msgs[mid];
  if(!m||m.role!=='assistant'||m.pending||!Array.isArray(m.paths)||!m.paths.length)return null;
  const cached=msgCache.get(mid)||cvMsgCache.get(mid);
  const body=cached&&cached.el&&cached.el.querySelector(':scope>.body');
  const matchedStr=body&&body.dataset?body.dataset.matchedPaths||'':'';
  const matched=new Set(matchedStr?matchedStr.split(',').filter(Boolean):[]);
  const items=m.paths.filter(p=>p&&p.question&&(!p.quote||!matched.has(p.id))).slice(0,3);
  return items.length?{mid,paths:items}:null;
}
function renderComposerPaths(tid){
  const info=latestComposerPaths(tid);
  const picked=pickedPaths.get(branchTargetKey(tid));
  const hosts=[];
  const pe=paneEls.get(tid);
  if(pe){
    const form=pe.querySelector('.composer');
    if(form)hosts.push({barHost:form,before:form.querySelector(':scope>.csq')||form.firstElementChild,ta:form.querySelector('textarea')});
  }
  const card=document.querySelector(`#cv .cnode[data-ctid="${CSS.escape(tid)}"]`);
  if(card){
    const ask=card.querySelector('.cask');
    if(ask)hosts.push({barHost:card,before:card.querySelector(':scope>.csq')||card.querySelector(':scope>.cimgs')||ask,ta:ask.querySelector('textarea')});
  }
  for(const h of hosts){
    let bar=h.barHost.querySelector(':scope>.cpaths');
    if(!info){
      if(bar)bar.remove();
      continue;
    }
    const empty=!(h.ta&&h.ta.value.trim());
    if(!bar){
      bar=document.createElement('div');bar.className='cpaths';
      h.barHost.insertBefore(bar,h.before);
    }else if(bar.nextSibling!==h.before){
      h.barHost.insertBefore(bar,h.before);
    }
    bar.dataset.mid=info.mid;
    const html=info.paths.map((p,idx)=>{
      const isBr=p.kind==='branch';
      const isPicked=!!(picked&&picked.mid===info.mid&&picked.pid===p.id&&!empty);
      const lbl=p.label||trunc(p.question,44);
      const tip=`${p.question}\n${isBr?'Click to fill as side question':'Click to fill composer'}${idx===0&&empty?' (or press Tab / Space)':''}`;
      const kbd=idx===0&&empty?'<kbd class="cpath-key"><span class="k-desk">Tab</span><span class="k-touch">Space</span></kbd>':'';
      return `<div class="cpath${isPicked?' picked':''}" data-pid="${esc(p.id)}" data-kind="${isBr?'branch':'continue'}">`+
        `<button type="button" class="cpath-go" title="${esc(tip)}"><span class="cpath-ico">${isBr?ic('branch'):'→'}</span><span class="cpath-lbl">${esc(lbl)}</span>${kbd}</button>`+
        `<button type="button" class="cpath-x" aria-label="Dismiss suggestion" title="Dismiss suggestion">${ic('x')}</button>`+
        `</div>`;
    }).join('')+(info.paths.length>1?`<button type="button" class="cpaths-clear" title="Clear all follow-up suggestions">Clear</button>`:'');
    if(bar.innerHTML!==html)bar.innerHTML=html;
  }
}
function applyComposerPath(tid,mid,pid,fromCanvas=false){
  const m=state.conv&&state.conv.msgs&&state.conv.msgs[mid];
  const p=m&&Array.isArray(m.paths)&&m.paths.find(x=>x&&x.id===pid);
  if(!m||!p)return false;
  pickedPaths.set(branchTargetKey(tid),{mid,pid});
  setDraft(tid,p.question);
  if(p.kind==='branch'){
    setBranchTarget(tid,mid,{focus:true});
  }else{
    clearBranchTarget(tid,{focus:false});
    const ta=fromCanvas
      ?document.querySelector(`#cv .cnode[data-ctid="${CSS.escape(tid)}"] .cask textarea`)
      :paneEls.get(tid)&&paneEls.get(tid).querySelector('.composer textarea');
    if(ta){ta.focus({preventScroll:true});ta.setSelectionRange(ta.value.length,ta.value.length)}
  }
  const ta=fromCanvas
    ?document.querySelector(`#cv .cnode[data-ctid="${CSS.escape(tid)}"] .cask textarea`)
    :paneEls.get(tid)&&paneEls.get(tid).querySelector('.composer textarea');
  if(ta)ta.setSelectionRange(ta.value.length,ta.value.length);
  renderComposerPaths(tid);
  return true;
}
function acceptFirstComposerPath(tid,ta,fromCanvas=false){
  if(ta&&ta.value)return false;
  const info=latestComposerPaths(tid);
  if(!info||!info.paths.length)return false;
  return applyComposerPath(tid,info.mid,info.paths[0].id,fromCanvas);
}
function dismissPath(mid,pid,opts={}){
  const m=state.conv&&state.conv.msgs&&state.conv.msgs[mid];
  if(!m||!Array.isArray(m.paths))return false;
  const next=m.paths.filter(x=>x&&x.id!==pid);
  if(next.length===m.paths.length)return false;
  if(next.length)m.paths=next;else delete m.paths;
  m.ver=(m.ver||0)+1;
  const k=branchTargetKey(m.thread),pk=pickedPaths.get(k);
  if(pk&&pk.mid===mid&&pk.pid===pid)pickedPaths.delete(k);
  if(paneEls.has(m.thread))renderPane(m.thread,false,{keepPlace:true});
  if(state.conv.ui.view==='canvas')invalidate('canvas');
  if(!opts.silent)save();
  return true;
}
function clearComposerPaths(mid){
  const m=state.conv&&state.conv.msgs&&state.conv.msgs[mid];
  if(!m||!Array.isArray(m.paths))return false;
  const cached=msgCache.get(mid)||cvMsgCache.get(mid);
  const body=cached&&cached.el&&cached.el.querySelector(':scope>.body');
  const matchedStr=body&&body.dataset?body.dataset.matchedPaths||'':'';
  const matched=new Set(matchedStr?matchedStr.split(',').filter(Boolean):[]);
  const keep=m.paths.filter(p=>p&&p.quote&&matched.has(p.id));
  if(keep.length===m.paths.length)return false;
  if(keep.length)m.paths=keep;else delete m.paths;
  m.ver=(m.ver||0)+1;
  pickedPaths.delete(branchTargetKey(m.thread));
  if(paneEls.has(m.thread))renderPane(m.thread,false,{keepPlace:true});
  if(state.conv.ui.view==='canvas')invalidate('canvas');
  save();
  return true;
}
function submitAsBranch(tid,mid,ta,fromCanvas){
  const text=ta.value.trim();
  const imgs=takePending(tid);
  const refs=takePendingRefs(tid);
  if(!text&&!imgs.length&&!refs.length)return false;
  const pkKey=branchTargetKey(tid),pk=pickedPaths.get(pkKey);
  pickedPaths.delete(pkKey);
  if(pk&&pk.mid===mid)dismissPath(mid,pk.pid,{silent:true});
  ta.value='';
  if(fromCanvas)autosizeCask(ta);else autosize(ta);
  setDraft(tid,'');
  clearBranchTarget(tid);
  createBranch(mid,'',text,null,null,null,null,imgs,refs);
  return true;
}
function branchKeyAction(tid,ta,fromCanvas){
  const existing=getBranchTarget(tid);
  const hasContent=!!(ta.value.trim()||getPending(tid).length||getPendingRefs(tid).length);
  if(hasContent){
    const mid=existing||(!streaming.has(tid)?lastAssistantMid(tid):null);
    if(mid){submitAsBranch(tid,mid,ta,fromCanvas);return true}
    if(streaming.has(tid))toast('Wait for this reply to finish, or click Side question on an earlier reply');
    else toast('Ask a question first before starting a side question');
    return false;
  }
  if(existing){clearBranchTarget(tid,{focus:true});return true}
  const mid=!streaming.has(tid)?lastAssistantMid(tid):null;
  if(mid){setBranchTarget(tid,mid,{focus:true});return true}
  if(streaming.has(tid))toast('Wait for this reply to finish, or click Side question on an earlier reply');
  else toast('Ask a question first before starting a side question');
  return false;
}
function autosize(ta){ta.style.height='auto';ta.style.height=Math.min(ta.scrollHeight,200)+'px'}
function submit(tid){
  const el=paneEls.get(tid),form=el.querySelector('.composer'),ta=form.querySelector('textarea');
  const target=getBranchTarget(tid);
  if(target){submitAsBranch(tid,target,ta,false);return}
  if(streaming.has(tid))return;
  const text=ta.value.trim();
  if(!text&&!getPending(tid).length&&!getPendingRefs(tid).length)return;
  const imgs=takePending(tid);
  const refs=takePendingRefs(tid);
  ta.value='';autosize(ta);setDraft(tid,'');
  send(tid,text,imgs,()=>{
    // Attaching images can take time. Keep any newer draft or focus where the reader put it.
    if(form.contains(document.activeElement)&&!ta.value)app.focusReadingPane(el);
  },refs);
}
/* Unsent text in a thread's message box: kept on this device (localStorage, never saved with the conversation or
   synced: a half-typed question belongs to the screen it was typed on), so a reload or another conversation in
   between doesn't lose it. One draft per conversation and thread, shared by the pane's composer and the canvas
   card's box: typing in one fills in the other. Writes are debounced (250 ms idle, 1.25 s max-wait) and merged
   into fresh localStorage on flush (plus immediately on clear, blur, tab hide, or pagehide), so two windows each
   typing in their own thread don't overwrite each other. Drafts untouched for DRAFT_DAYS are dropped. */
const DRAFT_KEY='digress:drafts',DRAFT_DAYS=60,DRAFT_DEBOUNCE_MS=250,DRAFT_MAX_WAIT_MS=1250;
const pendingDrafts=new Map();
let draftDebounceT=0,draftMaxT=0;
function draftsRead(){try{const d=JSON.parse(localStorage.getItem(DRAFT_KEY)||'{}');return d&&typeof d==='object'?d:{}}catch(_){return {}}}
function flushDrafts(){
  clearTimeout(draftDebounceT);draftDebounceT=0;
  clearTimeout(draftMaxT);draftMaxT=0;
  if(!pendingDrafts.size)return;
  const all=draftsRead(),cut=Date.now()-DRAFT_DAYS*864e5;
  for(const c of Object.keys(all)){for(const t of Object.keys(all[c]||{}))if(!(all[c][t]&&all[c][t].at>cut))delete all[c][t];if(!Object.keys(all[c]||{}).length)delete all[c]}
  for(const {cid,tid,v,at} of pendingDrafts.values()){
    if(v.trim())(all[cid]=all[cid]||{})[tid]={v,at};
    else if(all[cid]){delete all[cid][tid];if(!Object.keys(all[cid]).length)delete all[cid]}
  }
  pendingDrafts.clear();
  try{localStorage.setItem(DRAFT_KEY,JSON.stringify(all))}catch(_){}
}
document.addEventListener('focusout',e=>{if(e.target&&e.target.matches&&e.target.matches('textarea'))flushDrafts()},true);
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')flushDrafts()});
window.addEventListener('pagehide',flushDrafts);
function draftOf(tid,cid=state.conv&&state.conv.id){
  if(!cid)return '';
  const p=pendingDrafts.get(cid+'\0'+tid);
  if(p)return p.v;
  const d=draftsRead()[cid];return d&&d[tid]&&typeof d[tid].v==='string'?d[tid].v:'';
}
function draftBoxes(tid){const pe=paneEls.get(tid),c=document.querySelector(`#cv .cnode[data-ctid="${CSS.escape(tid)}"] .cask textarea`);return [pe&&pe.querySelector('.composer textarea'),c].filter(Boolean)}
// set tid's draft to v (from: the box it was typed in, left alone); '' removes it
function setDraft(tid,v,from){
  const cid=state.conv&&state.conv.id;if(!cid||!tid||tid==='doc'||tid==='wiki'||tid==='wiki-chat')return;
  for(const ta of draftBoxes(tid))if(ta!==from&&ta.value!==v){ta.value=v;if(ta.closest('.cask'))app.autosizeCask(ta);else{autosize(ta);updateComposer(tid)}}
  pendingDrafts.set(cid+'\0'+tid,{cid,tid,v,at:Date.now()});
  if(!v.trim()){flushDrafts();return}
  clearTimeout(draftDebounceT);
  draftDebounceT=setTimeout(flushDrafts,DRAFT_DEBOUNCE_MS);
  if(!draftMaxT)draftMaxT=setTimeout(flushDrafts,DRAFT_MAX_WAIT_MS);
}
function updateComposer(tid){
  const el=paneEls.get(tid);if(!el)return;const b=el.querySelector('.sendb');const s=streaming.has(tid);
  const ta=el.querySelector('.composer textarea');const val=ta?ta.value:'';
  const target=getBranchTarget(tid);
  const hasContent=!!(val.trim()||getPending(tid).length||getPendingRefs(tid).length);
  el.querySelectorAll('.empty .chip[data-ask]').forEach(c=>c.classList.toggle('picked',!!val&&val===c.dataset.ask));
  renderComposerPaths(tid);
  if(target&&(hasContent||!s)){b.innerHTML=ic('branch');b.title='Ask side question (Enter)';b.disabled=!hasContent;return}
  b.innerHTML=s?ic('stop'):ic('send');b.title=s?'Stop':'Send';b.disabled=!s&&!hasContent;
}
function fitOrigin(pe){   // show the ⌄ when the origin line is cut off
  const ph=pe&&pe.querySelector(':scope>.ph'),o=ph&&ph.querySelector('.ph-origin');if(!o)return;
  const b=ph.querySelector('.pox');if(b&&!b.firstChild)b.innerHTML=ic('chev');
  if(!ph.classList.contains('oexp'))ph.classList.toggle('cut',o.scrollWidth>o.clientWidth+1);
}
const originRO=new ResizeObserver(es=>{for(const e of es)fitOrigin(e.target)});
function syncFoldWikiButtons(el,tid){
  const st=wikiThreadStatus(tid);
  const folding=!!(st&&st.folding);
  const folded=!!(st&&st.folded);
  const newer=st?st.newer:0;
  const mi=el.querySelector('.pmenu [data-act="foldwiki"]');
  if(mi){
    mi.disabled=folding;
    mi.classList.toggle('busy',folding);
    mi.classList.toggle('folded',!folding&&folded&&newer===0);
    mi.classList.toggle('stale',!folding&&folded&&newer>0);
    const title=folding
      ?'Folding into Wiki…'
      :folded
        ?(newer>0?`Fold into Wiki · ${newer} new`:'Folded into Wiki ✓')
        :'Fold into Wiki';
    const sub=folding
      ?'Reading this branch and updating pages'
      :folded
        ?(newer>0?`${newer} new message${newer===1?'':'s'} since last folded`:'Up to date · click to fold again')
        :'Update this chat’s Wiki with what you learned here';
    mi.innerHTML=pmiBody('wiki',title,sub);
    mi.title=folding
      ?'Folding this branch into the Wiki…'
      :folded
        ?(newer>0?`Fold ${newer} new message${newer===1?'':'s'} from this branch into the Wiki`:'Already folded into the Wiki (up to date). Click to fold again.')
        :'Have the Wiki agent read this branch and fold its conclusions into the Wiki';
  }
  const ob=el.querySelector('.origin [data-act="foldwiki"]');
  if(ob){
    ob.disabled=folding;
    ob.classList.toggle('busy',folding);
    ob.classList.toggle('folded',!folding&&folded&&newer===0);
    ob.classList.toggle('stale',!folding&&folded&&newer>0);
    ob.textContent=folding
      ?'Folding into Wiki…'
      :folded
        ?(newer>0?`Fold into Wiki · ${newer} new`:'Folded into Wiki ✓')
        :'Fold into Wiki';
    ob.title=folding
      ?'Folding this branch into the Wiki…'
      :folded
        ?(newer>0?`Fold ${newer} new message${newer===1?'':'s'} from this branch into the Wiki`:'Already folded into the Wiki (up to date). Click to fold again.')
        :'Have the Wiki agent fold what you learned in this branch back into the Wiki';
  }
}
function syncConvMenus(){
  const conv=state.conv;
  const topMenu=$('#convMenu');
  if(!conv||!topMenu)return;
  let cardCount=0;
  if(app.CARDS)for(const c of app.CARDS.values())if(c.conv===conv.id)cardCount++;
  syncConvMenu(topMenu,{conv,shareSync:state.shareSync,cardCount});
}
function updateHeader(tid){
  if(tid==='doc'){updateDocHeader();const d=paneEls.get('doc');d&&fitOrigin(d);return}
  if(tid==='wiki'){app.updateWikiHeader();return}
  if(tid==='wiki-chat'){app.updateWikiChatHeader();return}
  if(tid==='slot')return;
  const el=paneEls.get(tid);const t=T(tid);if(!el||!t)return;
  el.style.setProperty('--c',color(t));
  const title=el.querySelector('.ph-title');if(title.contentEditable!=='true')title.textContent=tid==='main'?(state.conv.title||'Main thread'):t.title;
  title.title=tid==='main'?'':'Double-click to rename';
  // what branches off this thread (and off those), as the sidebar's tree shows it; in a document conversation main's
  // count leaves out the document's branches, which the document's header counts
  const o=el.querySelector('.ph-origin'),nb=descendants(tid).length;
  if(t.parent){
    const path=ancestors(tid);
    // each crumb is an ancestor; clicking it shows the spot in that ancestor where the path continues
    // the last one (the direct parent) shows where this branch starts, as the quote does
    const crumbs=path.slice(0,-1).map((id,i)=>{const via=path[i+1],vt=T(via),name=id==='main'?(isDocBranch(vt)?'the document':isWikiBranch(vt)?(vt.anchorWikiTitle||vt.anchorWikiPage?`Wiki · ${vt.anchorWikiTitle||vt.anchorWikiPage}`:'the Wiki'):'the main thread'):`“${T(id).title}”`;
      const label=esc(trunc(id==='main'?(isDocBranch(vt)?'Document':isWikiBranch(vt)?'Wiki':'Main'):T(id).title,22));
      // real buttons, not styled spans: a phone's tap goes to the nearest thing that is clickable, which a span isn't (the tap landed on the line around it and did nothing)
      if(via===tid)return `<button type="button" class="crumb" data-crumb="${esc(id)}" data-via="${esc(via)}" title="${esc(`Show where this branch starts in ${name}`)}">${label}</button>`;
      return `<button type="button" class="crumb" data-crumb="${esc(id)}" data-via="${esc(via)}" title="${esc(`Show where “${T(via).title}” branches off ${name}`)}">${label}</button>`}).join(' › ');
    const wst=wikiThreadStatus(tid);
    const wTag=wst&&wst.folding
      ?' · <span class="wk-fbadge busy" title="Folding this branch into the Wiki…"><i class="wk-fdot" aria-hidden="true"></i>Folding into Wiki…</span>'
      :wst&&wst.folded
        ?(wst.newer>0
          ?` · <button type="button" class="wk-fbadge stale" data-act="foldwiki" title="${esc(`${wst.newer} new message${wst.newer===1?'':'s'} since last folded into Wiki — click to fold in`)}">In Wiki (${wst.newer} new)</button>`
          :' · <span class="wk-fbadge done" title="Folded into Wiki — up to date">In Wiki</span>')
        :'';
    o.innerHTML=`↳ ${crumbs} <sup style="font-size:10px;color:${color(t)}">${branchNum(t)}</sup>${t.anchorText?` · <button type="button" class="oqt" data-back="1" title="Show this passage in its source">${esc(trunc(mathPlain(t.anchorText),70))}</button>`:t.alt?` · <button type="button" class="oqt" data-back="1" title="${t.anchorMsg==='START'?'':'Show the message it starts after'}">${joinable(t)?'moved out':'another version'}, ${esc(versionWhere(t,50))}</button>`:isWikiBranch(t)?'':' · whole reply'}${nb?` · ${brCount(tid,nb)}`:''}${wTag}`;
    syncFoldWikiButtons(el,tid);
  }else o.innerHTML=brCount(tid,nb,tid==='main'&&(!!state.conv.doc||!!(state.conv.wiki&&Object.keys(state.conv.wiki.pages||{}).length)));
  if(tid!=='main'){
    const mb_=el.querySelector('[data-act="markbranch"]');if(mb_){const mk=!!t.marked;mb_.innerHTML=pmiBody('mark',mk?'Remove branch mark':'Mark branch',mk?'Take the ribbon off this branch':'Highlight this branch to revisit in this conversation');mb_.classList.toggle('marked',mk);mb_.title=mk?'Remove the ribbon mark from this branch':'Mark this branch with a ribbon so it stands out in Branches'}
    const pb_=el.querySelector('[data-act="pin"]');if(pb_){const pinned=!!t.pinned;pb_.innerHTML=pmiBody('pin',`${pinned?'Unpin':'Pin'} branch`,pinned?'Take it off the top of the sidebar':'Keep it at the top of the sidebar');pb_.classList.toggle('pinned',pinned);pb_.title=pinned?'Unpin this branch':'Pin this branch to the top of the sidebar, so you can jump straight back to it'}
  }
  const sw_=el.querySelector('.pmenu [data-act="swap"]');if(sw_){const swOn=state.conv.ui.swap===tid;sw_.innerHTML=pmiBody('swap',swOn?'Stop reusing pane':'Reuse this pane',swOn?'Keep this pane when opening another':'Opening a branch replaces this pane in place');sw_.classList.toggle('swon',swOn);sw_.title=swOn?'Turn off swap slot mode so new branches open beside this pane':'Make this pane a swap slot: opening or creating a branch replaces it at the same width instead of adding a new pane'}
  el.classList.toggle('is-swap',state.conv.ui.swap===tid);
  const f=el.querySelector('[data-act="focus"]');const on=isFocused(tid);f.innerHTML=ic('focus');f.setAttribute('aria-pressed',on?'true':'false');f.title=(on?'Restore the other panes':'Collapse the other panes')+' (⌘⌥\\ / Ctrl+Alt+\\'+(on?' or Esc)':')');f.classList.toggle('on',on);
  el.querySelector('.rl').textContent=tid==='main'?'Main':t.title;
  const sd=el.querySelector('.sdot');if(sd){sd.classList.toggle('marked',!!t.marked);sd.title=t.marked?'Marked branch. Click to remove mark.':'Click to mark this branch to revisit'}
  el.classList.toggle('marked',!!t.marked);
  fitOrigin(el);
}
// what a version is and where it starts, with the button that uses it: for a pane's first card and a canvas card's line
function altLine(t,n,show){
  const p=T(t.parent),pn=esc(p.parent?'“'+trunc(p.title,30)+'”':'the main thread'),full=esc(p.parent?'“'+p.title+'”':'the main thread'),a=versionAfter(t,n),back=joinable(t),empty=!(state.conv.order[t.id]||[]).length;
  const what=back?(a?`Moved out of ${pn}: what came after ${esc(a)}`:`Moved out of ${pn}: what was in it, from the start`):`Another version of a question in ${pn}, ${a?'after '+esc(a):'at the start'}`;
  const showB=show&&a?`<button data-back="1" title="${back?'Show the message this came after':'Show the version it\'s an alternative to'}">${back?'Show where':'Show other'}</button>`:'';
  const useB=back?`<button class="usev" data-usev="${esc(t.id)}" title="${empty?'Nothing is in this branch: remove it':`Put these messages back at the end of ${full}, where they came from. This branch goes away; nothing is lost.`}">${empty?'Remove':'Move back'}</button>`
    :empty?'':`<button class="usev" data-usev="${esc(t.id)}" title="Make this the version ${full} goes on with. The other one moves here; nothing is lost.">Use this version</button>`;
  return `${show?'<div class="ol">':''}<span>${what}</span>${showB}${useB}${show?'</div>':''}`;
}
const originExpanded=new Set();
function wireOriginExpand(d,t){
  const oq=d.querySelector('.oq');if(!oq)return;
  const key=(state.conv?state.conv.id:'')+':'+t.id;
  const btn=document.createElement('button');btn.type='button';btn.className='oexp';
  const sync=()=>{
    const exp=originExpanded.has(key);
    d.classList.toggle('exp',exp);
    btn.textContent=exp?'Show less':'Show full';
    btn.title=exp?'Collapse back to compact preview':'Expand full clipped passage';
  };
  btn.addEventListener('click',(e)=>{e.stopPropagation();if(originExpanded.has(key))originExpanded.delete(key);else originExpanded.add(key);sync()});
  sync();
  d.__expandOrigin=()=>{originExpanded.add(key);sync();if(!btn.isConnected&&oq.isConnected)oq.after(btn)};
  requestAnimationFrame(()=>{
    if(!oq.isConnected)return;
    if(originExpanded.has(key)||oq.scrollHeight>oq.clientHeight+4){
      oq.after(btn);
    }
  });
}
function originCard(t){
  const d=document.createElement('div');d.className='origin';d.style.setProperty('--c',color(t));
  if((isDocBranch(t)||t.anchorDiagram)&&t.anchorShot){const ref=shotRef(t);d.innerHTML=`<div class="ol"><span>${t.anchorDiagram?'View when you asked':'Branched from a snip of the document'}</span><button data-back="1" title="Show where this branch came from">Show in source</button></div><button class="oimg" data-zoomref="1" title="Show larger"><img alt=""></button>`;const im=d.querySelector('img');im.alt=t.anchorText;imageURL(ref).then(u=>{im.src=u}).catch(()=>{im.replaceWith(Object.assign(document.createElement('span'),{className:'gone',textContent:'The snip isn’t available, so it can’t be shown.'}))});d.querySelector('.oimg').__ref=ref;return d}
  if(isDocBranch(t)&&t.anchorImg){const whole=isWholePage(t.anchorImg),ref=docImgRef(t);d.innerHTML=`<div class="ol"><span>Branched from ${whole?'an image':'a snip of an image'} in the document</span><button data-back="1" title="Scroll the document to this image">Show in source</button></div><button class="oimg" data-zoomref="1" title="Show larger"><img alt=""></button>`;const im=d.querySelector('img');im.alt=t.anchorText;imageURL(ref).then(u=>{im.src=u}).catch(()=>{im.replaceWith(Object.assign(document.createElement('span'),{className:'gone',textContent:'The image isn’t kept with this conversation, so it can’t be shown.'}))});d.querySelector('.oimg').__ref=ref;return d}
  if(isDocBranch(t)&&t.anchorRegion){const p=normalizePageIndex(t.anchorPage);d.innerHTML=`<div class="ol"><span></span><button data-back="1" title="Scroll the document to this ${isWholePage(t.anchorRegion)?'page':'snip'}">Show in source</button></div><button class="oimg" data-zoomref="1" title="Show larger"><img alt=""></button>`;d.querySelector('.ol span').textContent=`Branched from ${isWholePage(t.anchorRegion)?'':'a snip of '}${p!=null?`page ${p+1} of `:''}the document`;const im=d.querySelector('img');im.alt=t.anchorText;imageURL(regionRef(t)).then(u=>{im.src=u}).catch(()=>{im.replaceWith(Object.assign(document.createElement('span'),{className:'gone',textContent:'The document isn’t loaded, so the snip can’t be shown.'}))});d.querySelector('.oimg').__ref=regionRef(t);return d}
  if(isWikiBranch(t)){
    const hasPage=!!(t.anchorWikiPage||t.anchorWikiTitle);
    const pageTitle=t.anchorWikiTitle||(state.conv.wiki&&state.conv.wiki.pages&&state.conv.wiki.pages[t.anchorWikiPage]&&state.conv.wiki.pages[t.anchorWikiPage].title)||t.anchorWikiPage||'';
    d.innerHTML=`<div class="ol"><span></span><button data-back="1" title="${hasPage?'Open this page in the Wiki':'Open the Wiki'}">Show in Wiki</button><button class="usev" data-act="foldwiki" title="Have the Wiki agent fold what you learned in this branch back into the Wiki">Fold into Wiki</button></div>${t.anchorText?'<div class="oq"></div>':''}`;
    d.querySelector('.ol span').textContent=hasPage?`Branched from Wiki · “${pageTitle}”`:'Branched from Wiki';
    if(t.anchorText){const oq0=d.querySelector('.oq');renderMathText(oq0,t.anchorText,{defer:true});oq0.dataset.back='1';oq0.title='Jump to this page in the Wiki';wireOriginExpand(d,t)}
    return d;
  }
  if(isDocBranch(t)){const pl=state.conv.doc&&state.conv.doc.kind==='pdf'?docPagesLabel(t,true):'';d.innerHTML=`<div class="ol"><span></span><button data-back="1" title="Scroll the document to the exact passage this branch came from">Show in source</button></div><div class="oq"></div>`;d.querySelector('.ol span').textContent='Branched from the document'+(pl?`, ${pl}`:'');const oq0=d.querySelector('.oq');renderMathText(oq0,t.anchorText,{mathDefs:state.conv.doc?.mathDefinitions,defer:true});oq0.dataset.back='1';oq0.title='Jump to this passage in the document';wireOriginExpand(d,t);return d}
  if(isClipBranch(t)){
    const safeUrl=t.anchorUrl&&/^https?:\/\//i.test(t.anchorUrl)?t.anchorUrl:'';
    const host=safeUrl?(()=>{try{return new URL(safeUrl).hostname.replace(/^www\./,'')}catch(_){return ''}})():'';
    const label=t.anchorTitle||host||'the web';
    d.innerHTML=`<div class="ol"><span>Clipped from ${esc(label)}</span>${safeUrl?`<a class="clink" href="${esc(safeUrl)}" target="_blank" rel="noopener">Open source ↗</a>`:''}</div>${t.anchorText?'<div class="oq oq-md"></div>':''}`;
    if(t.anchorText){renderRich(d.querySelector('.oq'),t.anchorText,true,{defer:true});wireOriginExpand(d,t)}
    for(const ref of (t.anchorImages||[])){
      const btn=document.createElement('button');btn.className='oimg';btn.dataset.zoomref='1';btn.title='Show larger';btn.__ref=ref;
      const im=document.createElement('img');im.alt=t.anchorTitle||'Clipped image';btn.appendChild(im);d.appendChild(btn);
      imageURL(ref).then(u=>{im.src=u}).catch(()=>{im.replaceWith(Object.assign(document.createElement('span'),{className:'gone',textContent:'The image isn’t available.'}))});
    }
    return d;
  }
  const p=T(t.parent);
  if(t.alt){d.innerHTML=altLine(t,60,'Show');return d}
  d.innerHTML=`<div class="ol"><span>Branched from ${esc(p.parent?p.title:'the main thread')}${t.anchorText?'':' (the whole reply)'}</span><button data-back="1" title="Scroll the parent to the exact passage this branch came from">Show in source</button></div>${t.anchorText?'<div class="oq"></div>':''}`;
  if(t.anchorText){const oq=d.querySelector('.oq');renderMathText(oq,t.anchorText,{defer:true});oq.dataset.back='1';oq.title='Jump to this passage in the reply it came from';wireOriginExpand(d,t)}
  return d;
}
function emptyState(t){
  const d=document.createElement('div');d.className='empty';
  const cur=draftOf(t.id);
  if(t.id==='main'&&state.conv.doc){
    d.innerHTML=`<h2>Ask about the whole document</h2><div>Or highlight any passage in the document to open a branch about just that part. Page references in answers are links.</div><div class="chips"></div>`;
    app.DOC_STARTERS.forEach(s=>{const b=document.createElement('button');b.className='chip'+(cur&&cur===s?' picked':'');b.textContent=s;b.dataset.ask=s;d.lastChild.appendChild(b)});
  }else if(t.id==='main'){
    d.innerHTML=`<h2>What do you want to understand?</h2><div>Ask a question. When a phrase in the answer raises a new question, highlight it to open a side branch next to the main thread.</div><div class="chips"></div>`;
    STARTERS.forEach(s=>{const b=document.createElement('button');b.className='chip'+(cur&&cur===s?' picked':'');b.textContent=s;b.dataset.ask=s;d.lastChild.appendChild(b)});
    d.insertAdjacentHTML('beforeend',`<div class="eor"><button class="elink" data-newdoc="1">${ic('doc')}Or start from something to read: a PDF, a web page, a text file</button></div>`);
    // the very first time (nothing saved yet): the idea in three steps
    if(!state.convList.some(c=>c.id!==state.conv.id))d.insertAdjacentHTML('beforeend',`<ol class="esteps"><li><b>Ask</b><span>anything, or about a document you open.</span></li><li><b>Highlight</b><span>a phrase in the answer to branch off into it, beside the main thread.</span></li><li><b>Keep</b><span>what you learn: carry a takeaway back, or turn on flashcards.</span></li></ol><div class="ekeys">Press <kbd>?</kbd> for keyboard shortcuts.</div>`);
  }else{
    d.innerHTML=`<div>${t.anchorText?'Ask anything about this passage':'Ask a side question about that reply'}, or start with one of these:</div><div class="chips"></div>`;
    quickList().forEach(([l,q])=>{const b=document.createElement('button');b.className='chip'+(cur&&cur===q?' picked':'');b.textContent=l;b.dataset.ask=q;b.title='Fill: '+q;d.lastChild.appendChild(b)});
  }
  if(t.id==='main')d.appendChild(convSysBox());
  return d;
}
// in an empty main thread: the system prompt this conversation starts with, ready to change before the first question
let csysDraft=null;   // {conv:state.conv, v, open}: kept across redraws of the pane
// one system prompt per conversation (one prompt cache): say so, and that a document's branches use it even while main is empty
const sysScope=()=>state.conv.doc?'Every thread of this conversation uses it: this main thread and every branch, including branches from the document, even if nothing is ever asked here.':'Every thread of this conversation uses it: this main thread and every branch off it.';
function convSysBox(){
  const own=ownSys(state.conv),dr=csysDraft&&csysDraft.conv===state.conv.id?csysDraft:null;
  const el=document.createElement('details');el.className='csys';if(dr&&dr.open)el.open=true;
  el.innerHTML=`<summary>${ic('tune')}<span>System prompt: <b>${own?'this conversation’s own':'your default'}</b>${state.conv.doc?'<span class="csyss"> · for every thread, branches from the document too</span>':''}</span></summary><div class="csysb"></div>`;
  // the editor is made only while open, so the pane's composer stays its only textarea otherwise
  const fill=()=>{const w=el.querySelector('.csysb');if(!el.open){w.innerHTML='';return}if(w.firstChild)return;
    w.innerHTML=`<p class="ppnote csysn">${sysScope()}</p><textarea class="pptext" rows="9" spellcheck="false" aria-label="System prompt for this conversation"></textarea>
    <div class="ppbar"><span class="ppmsg"></span><span class="sp"></span>${own?'<button class="mbtn" data-csys="reset">Use my default</button>':''}<button class="mbtn primary" data-csys="save" disabled>Use for this conversation</button></div>`;
    const ta=w.querySelector('textarea'),sv=w.querySelector('[data-csys=save]'),d=csysDraft&&csysDraft.conv===state.conv.id?csysDraft:null;
    ta.value=d&&d.v!=null?d.v:sysPrompt(state.conv);sv.disabled=ta.value.trim()===sysPrompt(state.conv).trim();
    ta.oninput=()=>{csysDraft={conv:state.conv.id,v:ta.value,open:true};sv.disabled=ta.value.trim()===sysPrompt(state.conv).trim()}};
  el.ontoggle=()=>{csysDraft={...(csysDraft&&csysDraft.conv===state.conv.id?csysDraft:{conv:state.conv.id,v:null}),open:el.open};fill()};
  el.onclick=(e)=>{const b=e.target.closest('[data-csys]');if(!b)return;e.stopPropagation();
    setConvSystem(b.dataset.csys==='save'?el.querySelector('.csysb textarea').value:'');csysDraft={conv:state.conv.id,v:null,open:false};
    renderPane('main');toast(ownSys(state.conv)?`This conversation has its own system prompt, ${state.conv.doc?'for main and every branch, those from the document too':'for main and every branch'}.`:'This conversation uses your default system prompt.')};
  if(el.open)fill();
  return el;
}
/* ---- zoom inside a pane (Columns / Rows views). state.conv.ui.pz[tid] = factor.
   Chat and text panes scale their content with CSS zoom (text reflows to the pane). The PDF is re-rendered
   at the new size instead, so it stays sharp: its 100% is "fit the width", and the fit button returns to it.
   (Fitting a whole page was tried and dropped: in a side pane a portrait page ends up small, with wide gray margins.) */
const PZ=[0.5,0.67,0.75,0.8,0.9,1,1.1,1.25,1.5,1.75,2,2.5,3];
function paneZoom(tid){const v=state.conv.ui.pz&&state.conv.ui.pz[tid];return typeof v==='number'&&v>=PZ[0]&&v<=PZ[PZ.length-1]?v:1}
const isPdfPane=(tid)=>tid==='doc'&&state.conv.doc&&state.conv.doc.kind==='pdf';
function applyPaneZoom(tid){
  const el=paneEls.get(tid);if(!el)return;const v=paneZoom(tid),pdf=isPdfPane(tid),trimmed=pdf&&app.pdfTrimOn();
  if(pdf||v===1)el.style.removeProperty('--pz');else el.style.setProperty('--pz',v);
  const l=el.querySelector('.pzl');if(l){l.textContent=Math.round(v*100)+'%';l.title=pdf?(trimmed?'Click to type a zoom level (100% fits the trimmed text width)':'Click to type a zoom level (100% fits the page to the width)'):'Click to type a zoom level'}
  el.classList.toggle('zoomed',v!==1);
  const sn=el.querySelector('[data-act=snip]');if(sn)sn.style.display=tid==='doc'&&state.conv.doc?'':'none';
  const t=el.querySelector('.pzt');if(t){t.style.display=pdf?'':'none';t.classList.toggle('on',trimmed);t.setAttribute('aria-pressed',trimmed?'true':'false');t.title=trimmed?'Showing trimmed side margins · Click to show full page':'Trim side margins to fit the text'}
}
// Click a zoom percentage to type one instead of stepping with − / +: Enter or clicking away applies it
// (kept within 50–300%), Esc cancels.
function editZoom(label,current,apply,lo=50,hi=300){   // lo/hi in percent (a pane's 50–300; diagrams go further)
  if(label.nextElementSibling&&label.nextElementSibling.classList.contains('zin'))return;
  const inp=document.createElement('input');inp.className='zin';inp.type='text';inp.inputMode='numeric';inp.autocomplete='off';
  inp.value=Math.round(current*100);inp.setAttribute('aria-label','Zoom level, in percent');
  label.style.display='none';label.after(inp);inp.focus();inp.select();
  let done=false;
  const finish=(ok)=>{if(done)return;done=true;const n=parseFloat(inp.value.replace(/[^\d.]/g,''));inp.remove();label.style.display='';
    if(ok&&n>0&&Math.round(n)!==Math.round(current*100))apply(Math.min(hi,Math.max(lo,n))/100)};
  inp.addEventListener('keydown',e=>{e.stopPropagation();if(e.key==='Enter'){e.preventDefault();finish(true)}else if(e.key==='Escape'){e.preventDefault();finish(false)}});
  inp.addEventListener('blur',()=>finish(true));
  ['click','pointerdown','mousedown','dblclick'].forEach(t=>inp.addEventListener(t,e=>e.stopPropagation()));
}
function setPaneZoom(tid,v){
  if(typeof v==='number')v=Math.round(v*100)/100;
  const pz=state.conv.ui.pz||(state.conv.ui.pz={});if(v===1)delete pz[tid];else pz[tid]=v;
  if(isPdfPane(tid)){
    applyPaneZoom(tid);
    if(docViewReady()&&state.docState.pdf)rebuildPdf();
    save();
    return;
  }
  if(tid==='doc'){
    app.keepDocZoom(()=>applyPaneZoom(tid));
    save();wiresSoon();return;
  }
  if(tid==='wiki'){
    app.keepWikiZoom(()=>applyPaneZoom(tid));
    save();wiresSoon();return;
  }
  const el=paneEls.get(tid),pb=el&&el.querySelector(':scope>.pb'),msgs=el&&el.querySelector('.msgs');
  const spot=el&&el.isConnected&&!el.classList.contains('rail')&&pb&&msgs?captureScrollSpot(pb,msgs,{keepBottom:true}):null;
  if(spot&&el.__stopHold)el.__stopHold(true);
  applyPaneZoom(tid);
  if(spot){
    const gen=(el.__restGen=(el.__restGen||0)+1);
    el.__restoring=true;clearTimeout(el.__spotT);
    restoreScrollSpot(pb,spot,1);
    pb.__lastTop=pb.scrollTop;
    if(pb.clientWidth>100){el.__spot=paneSpotNow(pb);el.__spotTop=pb.scrollTop;el.__lag=false;keepPaneSpot(el,el.__spot)}
    updateJump(el);
    requestAnimationFrame(()=>requestAnimationFrame(()=>{if(el.__restGen===gen){el.__restoring=false;el.__spotTop=pb.scrollTop}}));
  }
  save();wiresSoon();
}
function stepPaneZoom(tid,dir){
  const cur=paneZoom(tid);
  const next=dir>0?PZ.find(z=>z>cur+1e-3):[...PZ].reverse().find(z=>z<cur-1e-3);
  if(next!=null)setPaneZoom(tid,next);
}
function rebuildPdf(){   // at the new zoom; buildPdfPages keeps the reading spot
  const el=paneEls.get('doc');if(!el||!state.docState||!state.docState.pdf)return;
  return buildPdfPages(el,el.querySelector('.docwrap'));
}
function durableBranchSpot(el,pb,anchorTid){
  const bt=anchorTid&&T(anchorTid);if(!bt||!bt.anchorMsg)return null;
  const am=pb.querySelector(`.msgs>.msg[data-mid="${CSS.escape(bt.anchorMsg)}"]`);if(!am)return null;
  const pbRect=pb.getBoundingClientRect(),elTop=el.getBoundingClientRect().top,body=am.querySelector(':scope>.body');
  if(body&&bt.anchorRange&&Number.isFinite(bt.anchorRange.s)){
    const at=charAt(body,bt.anchorRange.s),cr=at&&charRect(at[0],at[1]);
    if(cr&&cr.height&&cr.bottom>=pbRect.top&&cr.top<=pbRect.bottom){
      return {mid:bt.anchorMsg,bodyAt:bt.anchorRange.s,y:cr.top-elTop,anchorTid:bt.id,clampBottom:true};
    }
  }
  if(body&&Array.isArray(bt.anchorMath)){
    const ms=body.querySelectorAll('span.math')[bt.anchorMath[0]],mr=ms&&ms.getBoundingClientRect();
    if(mr&&mr.height&&mr.bottom>=pbRect.top&&mr.top<=pbRect.bottom){
      return {mid:bt.anchorMsg,mathIdx:bt.anchorMath[0],y:mr.top-elTop,anchorTid:bt.id,clampBottom:true};
    }
  }
  if(bt.anchorDiagram){
    const dg=am.querySelectorAll('.wg-box,.wg-away')[bt.anchorDiagram-1],dr=dg&&dg.getBoundingClientRect();
    if(dr&&dr.height&&dr.bottom>=pbRect.top&&dr.top<=pbRect.bottom){
      return {mid:bt.anchorMsg,diagIdx:bt.anchorDiagram-1,y:dr.top-elTop,anchorTid:bt.id,clampBottom:true};
    }
  }
  return null;
}
function resolveDurableSpot(pb,d){
  if(!d)return null;
  if(d.bottom)return {bottom:true};
  const m=d.mid&&pb.querySelector(`.msgs>.msg[data-mid="${CSS.escape(d.mid)}"]`);if(!m)return null;
  const body=m.querySelector(':scope>.body');
  const sp={mid:d.mid,i:d.i??-1,f:d.f??0,...(d.clampBottom?{clampBottom:true}:{})};
  if(d.bodyAt!=null&&body){
    const a=charAt(body,d.bodyAt);
    if(a){sp.text={node:a[0],off:a[1],y:d.y};if(sp.i<0){const b=a[0].parentElement?.closest(PANE_BLOCKS);if(b){const bs=[...m.querySelectorAll(PANE_BLOCKS)].filter(x=>!x.parentElement.closest(PANE_BLOCKS));sp.i=bs.indexOf(b)}}}
  }else if(d.at!=null){
    const a=charAt(m,d.at);
    if(a)sp.text={node:a[0],off:a[1],y:d.y};
  }else if(d.mathIdx!=null&&body){
    const ms=body.querySelectorAll('span.math')[d.mathIdx];
    if(ms){sp.el=ms;sp.y=d.y}
  }else if(d.diagIdx!=null){
    const dg=m.querySelectorAll('.wg-box,.wg-away')[d.diagIdx];
    if(dg){sp.el=dg;sp.y=d.y}
  }
  if(!sp.text&&!sp.el&&d.anchorTid){
    const an=m.querySelector(`.anchor[data-tid="${CSS.escape(d.anchorTid)}"]`);
    if(an){sp.el=an;sp.y=d.y}
  }
  return sp;
}
function renderPane(tid,toBottom,opts={}){
  if(tid==='slot')return;
  resetThreadIdx();
  applyPaneZoom(tid);
  if(tid==='doc'){renderDocPane();return}
  if(tid==='wiki'){renderWikiPane();return}
  if(tid==='wiki-chat'){renderWikiChatPane();return}
  const el=paneEls.get(tid);if(!el||!T(tid))return;
  if(tid==='main'){const rb=el.querySelector('.ph [data-act=restart]');if(rb)rb.style.display=state.conv.doc&&state.conv.order.main.length?'':'none'}
  // Capture a DOM-independent reading/highlight spot before rebuilding messages: replacing a message
  // temporarily collapses async widgets/diagrams or adds markers/chips, and narrowing a pane at the bottom
  // must keep the highlighted passage (or reading line) in place rather than snapping down to the new bottom.
  const t=T(tid),list=el.querySelector('.msgs'),nodes=[],pb0=el.querySelector('.pb'),top0=pb0.scrollTop;
  let durable=null;
  const keepPlace=!!(opts&&(opts.anchorTid||opts.keepPlace));
  const pendingViewRestore=el.__viewTop!=null&&Math.abs(top0-el.__viewTop)>1;
  if(!toBottom&&!pendingViewRestore&&pb0.clientWidth>100&&pb0.clientHeight){
    if(keepPlace&&el.__stopHold)el.__stopHold(true);
    if(opts&&opts.anchorTid)durable=durableBranchSpot(el,pb0,opts.anchorTid);
    if(!durable&&(keepPlace||!el.__restoring)){
      const live=paneSpotNow(pb0,{allowBottom:!keepPlace});
      durable=live&&(live.bottom?{bottom:true}:savedSpot(el,live,false));
    }
    if(durable){clearTimeout(el.__spotT);el.__lag=false}
  }
  if(t.parent)nodes.push(originCard(t));
  const mids=state.conv.order[tid]||[];
  if(!mids.length)nodes.push(emptyState(t));
  const cuts=takeawayCuts(tid);
  for(const mid of mids)if(state.conv.msgs[mid]){nodes.push(msgEl(state.conv.msgs[mid]));for(const n of cuts.get(mid)||[])nodes.push(tkcutEl(n))}
  list.replaceChildren(...nodes);
  hydrateRich(el);
  if(!toBottom){
    const resolved=durable&&pb0.clientWidth>100&&pb0.clientHeight?resolveDurableSpot(pb0,durable):null;
    if(resolved){
      el.__spot=resolved;
      putPaneSpot(el,resolved);
    }else if(pb0.scrollTop!==top0){
      pb0.scrollTop=top0;
    }
  }
  updateHeader(tid);updateComposer(tid);syncMarksButton(tid);
  if(toBottom){const pb=el.querySelector('.pb');pb.__userUp=false;pb.__autoScroll=true;pb.scrollTop=pb.scrollHeight;pb.__lastTop=pb.scrollTop;pb.__autoScroll=false;clearTimeout(el.__spotT);el.__spot={bottom:true};el.__spotTop=pb.scrollTop;el.__lag=false}
  syncPaneSideOutline(el);
  requestAnimationFrame(()=>updateJump(el));
  wiresSoon();
}
function refreshAnchorsFor(tid){const t0=T(tid);if(isDocBranch(t0))refreshDocAnchors(t0.anchorPage);if(isWikiBranch(t0))renderWikiPane();const t=T(tid);if(t&&t.anchorMsg&&state.conv.msgs[t.anchorMsg]){state.conv.msgs[t.anchorMsg].ver++;renderPane(t.parent)}state.conv.ui.open.forEach(updateHeader)}
function gutEl(tid){
  let g=gutEls.get(tid);if(g)return g;
  g=document.createElement('div');g.className='gut';g.dataset.left=tid;g.title='Drag to resize, double-click to reset';
  // no text selection or native drag while resizing: in Safari, a selection left elsewhere turned the press into a
  // drag of that text, and the handle got no more pointer events
  g.addEventListener('pointerdown',e=>{e.preventDefault();try{getSelection().removeAllRanges()}catch(_){}startDrag(e,g)});
  g.addEventListener('dblclick',()=>{const t=gutTarget(g);if(t){delete state.conv.ui.sizes[t.tid];layout();save()}});
  gutEls.set(tid,g);return g;
}
// the document is docked on the canvas (and the canvas is showing): its pane lives in that card, not in #panes
const docInDock=()=>!!(state.conv&&state.conv.doc&&state.conv.ui.view==='canvas'&&state.conv.ui.cv&&state.conv.ui.cv.dock&&state.conv.ui.cv.dock.doc);
function placeDocPane(){
  if(!docInDock())return;
  const slot=$('#dock .docpanecard .cdocpane');if(!slot)return;
  if(!state.conv.ui.open.includes('doc')){state.conv.ui.open.unshift('doc');state.conv.ui.collapsed=state.conv.ui.collapsed.filter(x=>x!=='doc')}
  const el=paneEl('doc');el.classList.remove('rail');
  const sp=docSpotNow();
  if(el.parentNode!==slot){slot.appendChild(el);renderDocPane();putDocSpot(sp);return}   // moving it resets its scroll
  renderDocPane();
}
let railStackPop=null;
function closeRailStack(){
  if(!railStackPop)return false;
  railStackPop.el.remove();
  if(railStackPop.btn)railStackPop.btn.classList.remove('open');
  railStackPop=null;
  return true;
}
function placeRailStack(){
  if(!railStackPop)return;
  const {el,btn}=railStackPop;
  if(!btn||!btn.isConnected){closeRailStack();return}
  const r=btn.getBoundingClientRect(),w=Math.min(340,innerWidth-16),rows=state.conv&&state.conv.ui.layout==='rows';
  el.style.width=w+'px';
  if(rows){
    el.style.left=Math.max(8,Math.min(r.left,innerWidth-w-8))+'px';
    const below=innerHeight-r.bottom-12,above=r.top-12,up=below<180&&above>below;
    el.style.maxHeight=Math.max(120,Math.min(innerHeight*.6,up?above:below))+'px';
    el.style.top=up?'':(r.bottom+6)+'px';el.style.bottom=up?(innerHeight-r.top+6)+'px':'';
  }else{
    const right=innerWidth-r.right-12,left=r.left-12,goLeft=right<w&&left>right;
    el.style.left=Math.max(8,Math.min(goLeft?r.left-w-6:r.right+6,innerWidth-w-8))+'px';
    el.style.top=Math.max(8,Math.min(r.top,innerHeight-240))+'px';
    el.style.bottom='';
    el.style.maxHeight=Math.max(120,Math.min(innerHeight*.7,innerHeight-parseFloat(el.style.top)-12))+'px';
  }
}
function railRowInfo(tid){
  if(tid==='doc'){
    const n=state.docState&&state.docState.kind==='pdf'&&state.docState.n?`${state.docState.n} pages`:'Document';
    return {title:(state.conv.doc&&state.conv.doc.name)||'Document',sub:n,where:'',quote:'',firstQ:'',qCount:0,hasMore:false};
  }
  if(tid==='wiki'){
    const n=app.wikiPagesList().length;
    return {title:(state.conv.wiki&&state.conv.wiki.title)||'Wiki',sub:n?`${n} page${n===1?'':'s'}`:'Living Wiki',where:'',quote:'',firstQ:'',qCount:0,hasMore:false};
  }
  if(tid==='wiki-chat'){
    return {title:'Wiki editor',sub:'Editor chat',where:'',quote:'',firstQ:'',qCount:0,hasMore:false};
  }
  if(tid==='slot')return {title:'Swap slot',sub:'Branches open here',where:'',quote:'',firstQ:'',qCount:0,hasMore:false};
  const t=T(tid);if(!t)return null;
  const ord=state.conv.order[tid]||[];
  const qs=ord.map(id=>state.conv.msgs[id]).filter(m=>m&&m.role==='user');
  const firstQ=qs[0]?String(qs[0].content||qs[0].text||'').replace(/\s+/g,' ').trim():'';
  const qCount=qs.length;
  if(tid==='main'){
    return {title:'Main thread',sub:qCount?`${qCount} question${qCount===1?'':'s'}`:'',where:'',quote:'',firstQ,qCount,hasMore:!!firstQ};
  }
  const where=isDocBranch(t)
    ?(state.conv.doc&&state.conv.doc.kind==='pdf'&&typeof t.anchorPage==='number'?docPagesLabel(t):'Document')
    :t.anchorMsg==='CLIP'
      ?(t.anchorTitle?`Clipped · ${trunc(t.anchorTitle,36)}`:'Clipping')
      :(t.parent==='main'?'Main thread':((T(t.parent)&&T(t.parent).title)||'Branch'));
  const quote=t.anchorText?mathPlain(t.anchorText):'';
  const sub=[where,quote?`“${trunc(quote,56)}”`:''].filter(Boolean).join(' · ');
  return {title:t.title||'Branch',sub,where,quote,firstQ,qCount,hasMore:!!(firstQ||qCount||quote.length>56)};
}
function openRailStack(btn,tids){
  const same=railStackPop&&railStackPop.btn===btn;
  closeRailStack();
  if(same||!tids.length)return;
  const el=document.createElement('div');
  el.className='rspop';el.setAttribute('role','dialog');
  el.innerHTML=`<div class="rsph"><span>${tids.length} collapsed</span><button type="button" class="shbtn" data-unstack-all="1">Expand all</button></div><div class="rslist"></div>`;
  const list=el.querySelector('.rslist');
  for(const tid of tids){
    const info=railRowInfo(tid);if(!info)continue;
    const isDoc=tid==='doc',isWiki=tid==='wiki',isWikiChat=tid==='wiki-chat',isSlot=tid==='slot',t=isDoc||isWiki||isWikiChat||isSlot?null:T(tid);
    const item=document.createElement('div');
    item.className='rsitem';item.dataset.rstid=tid;
    item.style.setProperty('--c',isSlot||isWiki||isWikiChat?'var(--accent)':isDoc||tid==='main'?'var(--faint)':color(t));
    item.innerHTML=`<div class="rsrow"><button type="button" class="rsgo" data-rsexpand="${esc(tid)}">${isDoc?`<span class="docico">${ic('doc')}</span>`:isWiki?`<span class="docico">${ic('wiki')}</span>`:isWikiChat?`<span class="docico">${ic('sparkle')}</span>`:isSlot?`<span class="docico">${ic('swap')}</span>`:'<span class="dot"></span>'}<span class="rsbody"><span class="rst"></span>${info.sub?'<span class="rssub"></span>':''}</span></button>${info.hasMore?`<button type="button" class="ib rsmore" data-rsmore="${esc(tid)}" aria-expanded="false" title="Show branch details">${ic('back').replace('class="i"','class="i" style="transform:rotate(180deg)"')}</button>`:''}<button type="button" class="ib rsx" data-rsclose="${esc(tid)}" title="Close pane (nothing is deleted)">${ic('x')}</button></div>${info.hasMore?'<div class="rsdet"></div>':''}`;
    item.querySelector('.rst').textContent=info.title;
    if(info.sub)item.querySelector('.rssub').textContent=info.sub;
    if(info.hasMore){
      const det=item.querySelector('.rsdet');
      if(info.where||info.quote){
        const o=document.createElement('div');o.className='rsd-orig';
        o.textContent=(info.where?`From ${info.where}`:'')+(info.quote?(info.where?' · ':'')+`“${trunc(info.quote,180)}”`:'');
        det.appendChild(o);
      }
      if(info.firstQ){
        const q=document.createElement('div');q.className='rsd-q';
        const lbl=document.createElement('b');lbl.textContent='Asked: ';
        q.append(lbl,trunc(info.firstQ,220));
        det.appendChild(q);
      }
      if(info.qCount){
        const m=document.createElement('div');m.className='rsd-meta';
        m.textContent=`${info.qCount} question${info.qCount===1?'':'s'}`;
        det.appendChild(m);
      }
    }
    list.appendChild(item);
  }
  el.addEventListener('click',e=>{
    if(e.target.closest('[data-unstack-all]')){
      state.conv.ui.collapsed=state.conv.ui.collapsed.filter(x=>!tids.includes(x));delete state.conv.ui.focusPrev;
      closeRailStack();layout();save();return;
    }
    const more=e.target.closest('[data-rsmore]');
    if(more){
      const item=more.closest('.rsitem');
      const open=item.classList.toggle('det-open');
      more.setAttribute('aria-expanded',open?'true':'false');
      more.title=open?'Hide branch details':'Show branch details';
      placeRailStack();
      return;
    }
    const cls=e.target.closest('[data-rsclose]');
    if(cls){
      const id=cls.dataset.rsclose;
      const row=cls.closest('.rsitem'),neighbor=row.nextElementSibling||row.previousElementSibling;
      const top=el.scrollTop;
      app.closeThread(id); // layout dismisses the popover and replaces its anchor
      tids=tids.filter(tid=>tid!==id);
      if(!neighbor)return;
      const anchor=tids.length===1?paneEls.get(tids[0]):$('#panes').querySelector(`.rail-stack[data-stack="${CSS.escape(tids.join(','))}"]`);
      if(!anchor?.isConnected)return;
      row.remove();
      el.querySelector('.rsph span').textContent=tids.length+' collapsed';
      mountRailStack(el,anchor);
      el.scrollTop=top;
      if(e.detail===0)neighbor.querySelector('.rsx').focus();
      return;
    }
    const exp=e.target.closest('[data-rsexpand]');
    if(exp){
      const id=exp.dataset.rsexpand;
      state.conv.ui.collapsed=state.conv.ui.collapsed.filter(x=>x!==id);delete state.conv.ui.focusPrev;   // expanded by hand: the layout now
      closeRailStack();layout();save();app.revealPane(id);
    }
  });
  mountRailStack(el,btn);
}
function mountRailStack(el,btn){
  document.body.appendChild(el);
  btn.classList.add('open');
  railStackPop={el,btn};
  placeRailStack();
  invalidate('badges');   // each row's own reply state (the strip shows only the stack's)
}
addEventListener('resize',()=>placeRailStack());
document.addEventListener('pointerdown',e=>{if(railStackPop&&!railStackPop.el.contains(e.target)&&!railStackPop.btn.contains(e.target))closeRailStack()},true);
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&railStackPop){closeRailStack();e.stopPropagation();e.preventDefault()}},true);

function makeRailStackEl(run){
  const el=document.createElement('div');
  el.className='rail-stack';el.setAttribute('role','button');el.tabIndex=0;
  el.dataset.stack=run.join(',');
  const names=run.map(tid=>tid==='doc'?((state.conv.doc&&state.conv.doc.name)||'Document'):tid==='wiki'?'Wiki':tid==='wiki-chat'?'Wiki editor':tid==='slot'?'Swap slot':(tid==='main'?'Main thread':((T(tid)&&T(tid).title)||'Branch')));
  el.title=`${run.length} collapsed panes: ${names.join(', ')}. Click to choose one or expand all · Drag to reorder.`;
  const dots=run.slice(0,5).map(tid=>{
    if(tid==='doc')return `<span class="docico">${ic('doc')}</span>`;
    if(tid==='wiki')return `<span class="docico">${ic('wiki')}</span>`;
    if(tid==='wiki-chat')return `<span class="docico">${ic('sparkle')}</span>`;
    if(tid==='slot')return `<span class="docico">${ic('swap')}</span>`;
    const t=T(tid),c=tid==='main'||!t?'var(--faint)':color(t);
    return `<span class="dot" style="background:${c}"></span>`;
  }).join('');
  el.innerHTML=`<div class="rs-inner"><span class="rs-dots">${dots}</span><span class="rs-count">${run.length} collapsed</span></div>`;
  el.addEventListener('click',()=>openRailStack(el,run));
  el.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();openRailStack(el,run)}});
  return el;
}

// Capture each visible expanded pane's live reading spot before a layout/width change (collapse, expand, close,
// sidebar toggle, Zen, drag resize) so ResizeObservers always restore where the reader actually is right now.
function flushLiveSpots(){
  const wrap=$('#panes');if(!wrap||!state.conv||!state.conv.ui||state.conv.ui.view!=='panes')return;
  const inDock=docInDock(),dEl=paneEls.get('doc'),wEl=paneEls.get('wiki');
  const docWasFolded=dEl&&dEl.classList.contains('rail');
  const wikiWasFolded=wEl&&wEl.classList.contains('rail');
  if(dEl&&!inDock&&!docWasFolded&&dEl.parentNode===wrap&&!dEl.__jumping&&(isCollapsed('doc')||app.docSpotPending()||app.docSpotStale()||!docSpotNow()))app.sampleDocSpot();
  if(wEl&&!wikiWasFolded&&wEl.parentNode===wrap){
    const wv=wEl.querySelector('.wk-view');
    const wkStale=isCollapsed('wiki')||wEl.__wkLag||!wEl.__wkSpot||(!wEl.__wkRestoring&&wv&&(Math.abs(wv.scrollTop-(wEl.__wkSpotTop??-1))>2||Math.abs(wv.scrollLeft-(wEl.__wkSpotLeft??0))>2||(wEl.__wkSpot.node&&!wEl.__wkSpot.node.isConnected)));
    if(wkStale)app.sampleWikiSpot();
    if(isCollapsed('wiki'))app.flushWikiSpot();
  }
  for(const [tid,el] of paneEls){
    if(tid==='doc'||tid==='wiki'||tid==='wiki-chat'||tid==='slot'||el.classList.contains('rail')||el.parentNode!==wrap||el.__restoring||el.__jumping)continue;
    const pb=el.querySelector(':scope>.pb');
    if(!pb||pb.clientWidth<=100||!pb.clientHeight)continue;
    const stale=el.__lag||!el.__spot||Math.abs(pb.scrollTop-(el.__spotTop??-1))>2||Math.abs(pb.scrollLeft-(el.__spotLeft??0))>2||(el.__spot.text&&!el.__spot.text.node.isConnected);
    if(stale){clearTimeout(el.__spotT);el.__spot=paneSpotNow(pb);el.__spotTop=pb.scrollTop;el.__spotLeft=pb.scrollLeft;el.__lag=false;keepPaneSpot(el,el.__spot)}
  }
}

let dragStack=null;
function layout(){
  closeRailStack();
  resetThreadIdx();
  const wrap=$('#panes'),ui=state.conv.ui;
  const scrollL=wrap.scrollLeft,scrollT=wrap.scrollTop;
  const inDock=docInDock(),dEl=paneEls.get('doc'),wEl=paneEls.get('wiki');
  const docWasFolded=dEl&&dEl.classList.contains('rail');
  const wikiWasFolded=wEl&&wEl.classList.contains('rail');
  const restoreDoc=dEl&&(docWasFolded||dEl.parentNode!==wrap);
  // Flush live reading spots BEFORE layout mutates className/children and changes pane widths.
  flushLiveSpots();
  const keepResizing=wrap.classList.contains('resizing'),keepReordering=wrap.classList.contains('reordering');
  wrap.className='panes '+ui.layout+(keepResizing?' resizing':'')+(keepReordering?' reordering':'');
  for(const [tid,el] of paneEls)if(!ui.open.includes(tid)||(!T(tid)&&!(tid==='doc'&&state.conv.doc)&&tid!=='wiki'&&tid!=='wiki-chat'&&tid!=='slot')){el.remove();paneEls.delete(tid);gutEls.get(tid)&&gutEls.get(tid).remove();gutEls.delete(tid)}
  const seq=[],fresh=[],expanded=[];
  // when every pane not collapsed has a width you dragged it to (always so for the only one), the last of them fills
  // the space: its width is kept (it comes back when a pane without one opens) but only as its least, so closing or
  // collapsing the pane that was taking up the rest doesn't leave them all narrow beside empty space
  const shown=ui.open.filter(x=>!isCollapsed(x)&&!(inDock&&x==='doc'));
  wrap.classList.toggle('multi',shown.length>=2);
  const filler=shown.every(x=>ui.sizes[x])?shown.at(-1):null;
  const visible=ui.open.filter(tid=>{
    if(inDock&&tid==='doc'){if(!paneEls.has(tid))fresh.push(tid);paneEl(tid);return false}
    return true;
  });
  for(let i=0;i<visible.length;i++){
    const tid=visible[i];
    if(isCollapsed(tid)){
      // Group 2+ adjacent collapsed panes into a single compact stack strip (never folding a strip or stack currently being dragged)
      const dragged=el=>!!(el&&el.classList.contains('pdrag'));
      const inDragStack=id=>!!(dragStack&&dragStack.tids.includes(id));
      let j=i+1;
      let reuseStackEl=null;
      if(dragStack&&tid===dragStack.tids[0]&&dragStack.tids.every((id,k)=>visible[i+k]===id&&isCollapsed(id))){
        j=i+dragStack.tids.length;
        reuseStackEl=dragStack.el;
      }else if(!dragged(paneEls.get(tid))&&!inDragStack(tid)){
        while(j<visible.length&&isCollapsed(visible[j])&&!dragged(paneEls.get(visible[j]))&&!inDragStack(visible[j]))j++;
      }
      const run=visible.slice(i,j);
      for(const rtid of run){
        const isNew=!paneEls.has(rtid);const el=paneEl(rtid);
        if(!isNew&&!el.classList.contains('rail')&&rtid!=='doc'&&rtid!=='wiki'&&rtid!=='slot'&&!el.__restoring&&el.__lag){
          const pb=el.querySelector(':scope>.pb');
          if(pb&&pb.clientWidth>100&&pb.clientHeight){clearTimeout(el.__spotT);el.__spot=paneSpotNow(pb);el.__spotTop=pb.scrollTop;el.__spotLeft=pb.scrollLeft;el.__lag=false;keepPaneSpot(el,el.__spot)}
        }
        el.classList.add('rail');el.classList.remove('sized');el.style.flex='';el.title='Click to expand · Drag to reorder';
        if(isNew)fresh.push(rtid);else updateHeader(rtid);
      }
      if(reuseStackEl){
        seq.push(reuseStackEl);
      }else if(run.length===1){
        seq.push(paneEl(tid));
      }else{
        seq.push(makeRailStackEl(run));
      }
      if(j<visible.length){const g=gutEl(run[run.length-1]);g.classList.toggle('glast',false);seq.push(g)}
      i=j-1;
      continue;
    }
    const isNew=!paneEls.has(tid);const el=paneEl(tid);
    if(!isNew&&el.classList.contains('rail')&&tid!=='doc'&&tid!=='wiki'&&tid!=='slot')expanded.push(tid);
    el.classList.remove('rail');el.title='';
    const sz=ui.sizes[tid];el.style.flex=sz?`${tid===filler?1:0} 0 ${sz}px`:'';el.classList.toggle('sized',!!sz);
    seq.push(el);if(isNew)fresh.push(tid);else updateHeader(tid);
    const g=gutEl(tid);g.classList.toggle('glast',i===visible.length-1);seq.push(g);   // the last pane gets one too, so its size can be changed
  }
  // Remove obsolete children first, including panes now represented by a stack. Otherwise insertBefore
  // moves the still-visible panes around the obsolete ones, resetting their scroll before the resize observers run.
  for(const n of [...wrap.children])if(!seq.includes(n))n.remove();
  seq.forEach((n,i)=>{if(wrap.children[i]!==n)wrap.insertBefore(n,wrap.children[i]||null)});
  // Replacing a pane in place removes it before inserting its replacement, which temporarily shrinks scrollWidth
  // and clamps scrollLeft/scrollTop to 0 (jarring on mobile/overflowing rows). Restore it before paint.
  if(scrollL&&wrap.scrollLeft!==scrollL)wrap.scrollLeft=scrollL;
  if(scrollT&&wrap.scrollTop!==scrollT)wrap.scrollTop=scrollT;
  // Hydrate newly rendered/expanded visible panes (and sweep any widgets whose panes just collapsed/closed)
  // before restoring reading spots so synchronous KaTeX heights are settled first.
  fresh.forEach(tid=>renderPane(tid,true));
  hydrateRich(wrap);
  // Unfolding at the same width produces no resize to restore the reading line. A document
  // coming back from a stack or the canvas dock may have lost its scroll when it was detached.
  if(restoreDoc&&dEl.parentNode===wrap&&!isCollapsed('doc'))putDocSpot(docSpotNow()||ui.dspot);
  if(wikiWasFolded&&wEl&&wEl.parentNode===wrap&&!isCollapsed('wiki'))app.restoreWikiSpot();
  for(const tid of expanded){
    const el=paneEls.get(tid),pb=el&&el.querySelector(':scope>.pb');
    if(!pb||pb.clientWidth<=100)continue;
    if(el.__wantSpot){
      const s=el.__wantSpot;el.__wantSpot=null;
      if(!holdPaneSpot(el,s)){if(ui.pspot){delete ui.pspot[tid];if(!Object.keys(ui.pspot).length)delete ui.pspot}holdPaneSpot(el,{bottom:true})}
    }else if(el.__spot){
      putPaneSpot(el,el.__spot);
    }
    pb.__tw=pb.clientWidth;
  }
  syncViewSeg();syncWikiTopBtn();if(paneEls.has('wiki'))app.updateWikiHeader();
  syncAllPaneWidthLbls();
  wiresSoon();markCur();invalidate('badges');markCardButtons();
  if(inDock)placeDocPane();
}
const WIDTH_STEPS=[0.55,0.75,1];
const lastPaneSizes=new Map();   // convId:tid -> last custom px width, for double-click reset ⇄ restore
function paneSizeKey(tid){return (state.conv?state.conv.id:'')+':'+tid}
function paneAvailWidth(){
  const w=$('#panes');
  if(!w)return Math.max(220,innerWidth-16);
  if(innerWidth<=760)return Math.max(220,w.clientWidth-16);
  const cs=getComputedStyle(w);
  return Math.max(360,w.clientWidth-parseFloat(cs.paddingLeft)-parseFloat(cs.paddingRight)-10);
}
function syncPaneWidthLbl(tid){
  const el=paneEls.get(tid),pw=el&&el.querySelector(':scope>.ph .pwidth'),lbl=pw&&pw.querySelector('.pwl'),val=lbl&&lbl.querySelector('.pwv');
  if(!lbl||!val||el.classList.contains('rail'))return;
  const sz=state.conv&&state.conv.ui.sizes&&state.conv.ui.sizes[tid],avail=paneAvailWidth(),mobile=innerWidth<=760;
  pw.classList.toggle('sized',!!sz);
  let pct;
  if(!sz&&mobile){pct=100}
  else{
    const w=el.getBoundingClientRect().width||sz||avail;
    pct=Math.round((w/avail)*100);
    if(mobile&&pct>=97&&pct<=103)pct=100;
  }
  val.textContent=pct+'%';
  if(mobile){
    lbl.title='Drag left or right to resize · Tap for 100%';
  }else if(sz){
    lbl.title='Drag left or right to resize (Shift for fine, Esc to cancel) · Double-click to reset';
  }else{
    const last=lastPaneSizes.get(paneSizeKey(tid));
    lbl.title=last
      ?`Drag left or right to resize (Shift for fine, Esc to cancel) · Double-click to restore ${Math.round((last/avail)*100)}%`
      :'Drag left or right to resize (Shift for fine, Esc to cancel)';
  }
}
function syncAllPaneWidthLbls(){
  if(!state.conv)return;
  for(const tid of paneEls.keys())syncPaneWidthLbl(tid);
}
new ResizeObserver(()=>syncAllPaneWidthLbls()).observe($('#panes'));
function resetPaneWidth(tid,allowRestore=false){
  if(!state.conv)return;
  const sizes=state.conv.ui.sizes||(state.conv.ui.sizes={});
  const key=paneSizeKey(tid);
  if(sizes[tid]){
    lastPaneSizes.set(key,sizes[tid]);
    delete sizes[tid];
    layout();save();
  }else if(allowRestore&&lastPaneSizes.has(key)){
    sizes[tid]=lastPaneSizes.get(key);
    layout();save();
    const el=paneEls.get(tid),box=$('#panes');
    if(el&&box&&state.conv.ui.layout==='cols'){
      const pr=el.getBoundingClientRect(),br=box.getBoundingClientRect();
      const over=pr.right-(br.right-12);
      if(over>0)box.scrollLeft+=over;
    }
  }
}
function stepPaneWidth(tid,dir){
  const avail=paneAvailWidth(),sz=state.conv.ui.sizes&&state.conv.ui.sizes[tid];
  const cur=sz?sz/avail:1;
  let target=1;
  if(dir<0){
    const lower=WIDTH_STEPS.filter(f=>f<cur-0.04);
    target=lower.length?lower[lower.length-1]:WIDTH_STEPS[0];
  }else{
    const higher=WIDTH_STEPS.filter(f=>f>cur+0.04);
    target=higher.length?higher[0]:1;
  }
  if(target>=0.99){delete state.conv.ui.sizes[tid]}
  else{state.conv.ui.sizes[tid]=Math.max(220,Math.round(avail*target))}
  layout();save();
}
// Dragging .pwidth .pwl resizes the pane smoothly without needing the screen-edge gutter
$('#panes').addEventListener('pointerdown',e=>{
  const lbl=e.target.closest('.pwidth .pwl');
  if(!lbl||e.button>0)return;
  const pane=lbl.closest('.pane');
  const tid=pane&&pane.dataset.tid;
  if(!tid||state.conv.ui.layout!=='cols')return;
  e.preventDefault();e.stopPropagation();
  const box=$('#panes'),pw=lbl.closest('.pwidth'),mobile=innerWidth<=760;
  const min=mobile?220:360,avail=paneAvailWidth(),max=mobile?avail:Infinity;
  const baseScale=mobile?1:Math.min(2.8,Math.max(1.5,avail/500));
  const x0=e.clientX,w0=pane.getBoundingClientRect().width;
  const hadSize=!!(state.conv.ui.sizes&&state.conv.ui.sizes[tid]);
  const prevSize=hadSize?state.conv.ui.sizes[tid]:null;
  const prevFlex=pane.style.flex,prevSizedCls=pane.classList.contains('sized'),prevScrollL=box.scrollLeft;
  let curW=w0,lastX=x0,moved=false,raf=0,edgeIn=0,edgeGo=0,edgeT=0,snapAt=0,snapArmed=w0<avail-16;
  const edgeDist=()=>Math.min(box.getBoundingClientRect().right,innerWidth)-lastX;
  const stopEdge=()=>{if(raf){cancelAnimationFrame(raf);raf=0}edgeIn=0;edgeGo=0;edgeT=0;snapAt=0};
  const applyW=(next,scrollRight)=>{
    const prevW=pane.getBoundingClientRect().width;
    if(mobile&&next>=avail-4){delete state.conv.ui.sizes[tid];pane.style.flex='';pane.classList.remove('sized')}
    else{state.conv.ui.sizes[tid]=next;pane.style.flex=`0 0 ${next}px`;pane.classList.add('sized')}
    if(scrollRight&&next>prevW){
      const pr=pane.getBoundingClientRect(),br=box.getBoundingClientRect();
      const over=pr.right-(br.right-12);
      if(over>0)box.scrollLeft+=over;
    }
    syncAllPaneWidthLbls();wiresSoon();
  };
  const tick=t=>{
    raf=0;
    const dist=edgeDist();
    if(mobile||!moved||dist>=32){stopEdge();return}
    if(!edgeIn)edgeIn=t;
    if(t-edgeIn<120){raf=requestAnimationFrame(tick);return}
    if(snapAt){
      if(t-snapAt<450){edgeT=0;raf=requestAnimationFrame(tick);return}
      snapAt=0;edgeGo=t;
    }
    if(!edgeGo)edgeGo=t;
    const dt=edgeT?Math.min(.05,(t-edgeT)/1000):1/60;edgeT=t;
    const speed=520*Math.min(1,Math.max(.25,(32-dist)/32))*Math.min(1,.2+(t-edgeGo)/350);
    const prev=curW;
    curW=Math.min(max,curW+speed*dt);
    if(snapArmed&&prev<avail&&curW>=avail){curW=avail;snapArmed=false;snapAt=t}
    applyW(Math.round(curW),true);
    raf=requestAnimationFrame(tick);
  };
  const maybeEdge=()=>{if(!mobile&&!raf&&moved&&edgeDist()<32){edgeIn=0;edgeGo=0;edgeT=0;raf=requestAnimationFrame(tick)}};
  const onMove=ev=>{
    const stepDx=ev.clientX-lastX;lastX=ev.clientX;
    if(!moved&&Math.abs(ev.clientX-x0)<5)return;
    if(!moved){
      flushLiveSpots();
      moved=true;pw.classList.add('drag');box.classList.add('resizing');pane.classList.add('sized');
      getSelection().removeAllRanges();
      curW=w0;
    }
    if(stepDx<-2)stopEdge();
    const scale=(mobile||ev.shiftKey)?1:baseScale;
    curW=Math.max(min,Math.min(max,curW+stepDx*scale));
    if(curW<avail-20)snapArmed=true;
    let next=Math.round(curW);
    if(!mobile&&!ev.shiftKey&&Math.abs(next-avail)<=14)next=Math.round(avail);
    applyW(next,stepDx>0);
    if(stepDx>0)maybeEdge();
  };
  const onKey=ev=>{
    if(ev.key!=='Escape')return;
    ev.preventDefault();ev.stopPropagation();
    if(hadSize)state.conv.ui.sizes[tid]=prevSize;
    else delete state.conv.ui.sizes[tid];
    pane.style.flex=prevFlex;
    pane.classList.toggle('sized',prevSizedCls);
    box.scrollLeft=prevScrollL;
    moved=false;
    lbl.__dragged=Date.now();
    onEnd();
    syncAllPaneWidthLbls();wiresSoon();
  };
  const onEnd=()=>{
    stopEdge();
    document.removeEventListener('keydown',onKey,true);
    lbl.removeEventListener('pointermove',onMove);
    lbl.removeEventListener('pointerup',onEnd);
    lbl.removeEventListener('pointercancel',onEnd);
    try{lbl.releasePointerCapture(e.pointerId)}catch(_){}
    pw.classList.remove('drag');
    box.classList.remove('resizing');
    if(moved){lbl.__dragged=Date.now();layout();save()}
  };
  try{lbl.setPointerCapture(e.pointerId)}catch(_){}
  document.addEventListener('keydown',onKey,true);
  lbl.addEventListener('pointermove',onMove);
  lbl.addEventListener('pointerup',onEnd);
  lbl.addEventListener('pointercancel',onEnd);
});
$('#panes').addEventListener('dblclick',e=>{
  const lbl=e.target.closest('.pwidth .pwl');
  if(!lbl||innerWidth<=760)return;
  const pane=lbl.closest('.pane'),tid=pane&&pane.dataset.tid;
  if(tid)resetPaneWidth(tid,true);
});
/* Reorder panes by dragging the grip at the left of a pane's header, or a collapsed strip / stacked strip itself
   (Columns / Rows). The drag starts after a few pixels, so a click on a strip still expands it (or opens a stack).
   Dragged strips and stacks stay unmerged while held and merge with adjacent strips on drop. The order is state.conv.ui.open. */
const PANE_HOLD_MS=380;   // how long a finger rests on a pane's header or collapsed strip before it comes up to be dragged
(function paneReorder(){
  let st=null,quietUntil=0;
  addEventListener('click',e=>{if(Date.now()<quietUntil){e.stopPropagation();e.preventDefault()}},true);   // the click that ends a drag does nothing
  $('#panes').addEventListener('pointerdown',e=>{
    const grip=e.target.closest('.pane>.ph>.pgrip');
    if(grip){
      if(e.button>0)return;
      const pane=grip.parentElement.parentElement;if(state.conv.ui.open.length<2)return;
      e.preventDefault();
      st={tids:[pane.dataset.tid],el:pane,isRail:false,isStack:false,x:e.clientX,y:e.clientY,cx:e.clientX,cy:e.clientY,id:e.pointerId,touch:false,on:false,timer:0,raf:0};
      return;
    }
    const rail=e.target.closest('.pane.rail, .rail-stack');
    if(rail){
      if(e.button>0)return;
      const isStack=rail.classList.contains('rail-stack');
      const tids=isStack?(rail.dataset.stack||'').split(',').filter(Boolean):[rail.dataset.tid];
      if(!tids.length||state.conv.ui.open.length<=tids.length)return;
      if(e.pointerType==='touch'){
        st={tids,el:rail,isRail:true,isStack,x:e.clientX,y:e.clientY,cx:e.clientX,cy:e.clientY,id:e.pointerId,touch:true,on:false,timer:0,raf:0};
        st.timer=setTimeout(()=>{if(st&&st.touch&&!st.on)begin()},PANE_HOLD_MS);return;
      }
      e.preventDefault();
      st={tids,el:rail,isRail:true,isStack,x:e.clientX,y:e.clientY,cx:e.clientX,cy:e.clientY,id:e.pointerId,touch:false,on:false,timer:0,raf:0};
      return;
    }
    // by touch, a long press anywhere on a pane's header (not its buttons or a title being renamed) picks it up too:
    // the grip alone is a thin strip at the edge, and a press that missed it selected the title instead
    const h=e.pointerType==='touch'&&e.target.closest('.panes>.pane>.ph');
    if(h&&!e.target.closest('button,a,input,textarea,select,[contenteditable=true],.sdot,.dot,.pmenu')){
      if(state.conv.ui.open.length<2)return;
      st={tids:[h.parentElement.dataset.tid],el:h.parentElement,isRail:false,isStack:false,x:e.clientX,y:e.clientY,cx:e.clientX,cy:e.clientY,id:e.pointerId,touch:true,on:false,timer:0,raf:0};
      st.timer=setTimeout(()=>{if(st&&st.touch&&!st.on)begin()},PANE_HOLD_MS);return}
  });
  function begin(){
    st.on=true;
    if(st.isStack){closeRailStack();dragStack={el:st.el,tids:st.tids.slice()}}
    st.el.classList.add('pdrag');$('#panes').classList.add('reordering');getSelection().removeAllRanges();if(navigator.vibrate)try{navigator.vibrate(10)}catch(_){}startScroll();
  }
  function place(){
    if(!st||!st.on)return;
    const wrap=$('#panes'),cols=state.conv.ui.layout==='cols',pos=cols?st.cx:st.cy;
    // Measure every rendered sibling unit in #panes (.pane and .rail-stack); skipping .rail-stack would
    // undercount collapsed stacks and splice the dragged pane into the middle of an off-screen stack.
    const units=[...wrap.querySelectorAll(':scope>.pane, :scope>.rail-stack')]
      .filter(el=>el!==st.el)
      .map(el=>({el,tids:el.classList.contains('rail-stack')?(el.dataset.stack||'').split(',').filter(Boolean):[el.dataset.tid]}))
      .filter(u=>u.tids.length);
    let before=0;
    for(const u of units){const r=u.el.getBoundingClientRect();if((cols?r.left+r.width/2:r.top+r.height/2)<pos)before++}
    const visOrder=[];
    for(let i=0;i<units.length;i++){if(i===before)visOrder.push(...st.tids);visOrder.push(...units[i].tids)}
    if(before>=units.length)visOrder.push(...st.tids);
    // Keep non-rendered open entries (e.g. a docked document pane) in their existing slots.
    const visSet=new Set(visOrder),order=[];
    let vi=0;
    for(const x of state.conv.ui.open)order.push(visSet.has(x)?visOrder[vi++]:x);
    while(vi<visOrder.length)order.push(visOrder[vi++]);
    if(order.join()!==state.conv.ui.open.join()){
      const pb=st.isRail?null:st.el.querySelector(':scope>.pb'),stTop=pb?pb.scrollTop:0,stLeft=pb?pb.scrollLeft:0;
      state.conv.ui.open=order;layout();
      if(pb&&stTop&&pb.scrollTop!==stTop)pb.scrollTop=stTop;
      if(pb&&stLeft&&pb.scrollLeft!==stLeft)pb.scrollLeft=stLeft;
    }
  }
  const EDGE=48,MIN_SPD=180,MAX_SPD=900;
  function startScroll(){
    if(!st||st.raf)return;
    let last=performance.now(),acc=null;
    const tick=(now)=>{
      if(!st||!st.on){if(st)st.raf=0;return}
      const dt=Math.min(0.05,Math.max(0,(now-last)/1000));last=now;
      const wrap=$('#panes'),cols=state.conv.ui.layout==='cols',prop=cols?'scrollLeft':'scrollTop';
      const pos=cols?st.cx:st.cy,wr=wrap.getBoundingClientRect(),edge=cols?[wr.left,wr.right]:[wr.top,wr.bottom];
      let dir=0,depth=0;
      if(pos<edge[0]+EDGE){dir=-1;depth=Math.min(1,Math.max(0,(edge[0]+EDGE-pos)/EDGE))}
      else if(pos>edge[1]-EDGE){dir=1;depth=Math.min(1,Math.max(0,(pos-(edge[1]-EDGE))/EDGE))}
      if(dir){
        const cur=wrap[prop],max=cols?wrap.scrollWidth-wrap.clientWidth:wrap.scrollHeight-wrap.clientHeight;
        if(acc===null||Math.abs(acc-cur)>2)acc=cur;
        const next=Math.max(0,Math.min(max,acc+dir*(MIN_SPD+(MAX_SPD-MIN_SPD)*depth)*dt));
        acc=next;
        if(Math.round(next)!==Math.round(cur)){wrap[prop]=next;place()}
      }else acc=null;
      st.raf=requestAnimationFrame(tick);
    };
    st.raf=requestAnimationFrame(tick);
  }
  document.addEventListener('pointermove',e=>{
    if(!st||e.pointerId!==st.id)return;
    st.cx=e.clientX;st.cy=e.clientY;
    const moved=Math.hypot(e.clientX-st.x,e.clientY-st.y);
    if(!st.on){if(st.touch){if(moved>8){clearTimeout(st.timer);st=null}return}if(moved<6)return;begin()}
    place();
  });
  document.addEventListener('touchmove',e=>{if(st&&st.on)e.preventDefault()},{passive:false});
  const end=(e)=>{
    if(!st||(e&&e.pointerId!==st.id))return;clearTimeout(st.timer);if(st.raf)cancelAnimationFrame(st.raf);
    if(st.on){const wasRail=st.isRail;dragStack=null;st.el.classList.remove('pdrag');$('#panes').classList.remove('reordering');if(wasRail)layout();save();wiresSoon();
      quietUntil=Date.now()+250}
    st=null;
  };
  document.addEventListener('pointerup',end);document.addEventListener('pointercancel',e=>{if(st&&!st.on)end(e);else if(st&&e.pointerId===st.id)end(e)});
  $('#panes').addEventListener('contextmenu',e=>{if(st&&st.touch)e.preventDefault()});
})();
let drag=null;
// Which pane a handle resizes: the one before it, or, when that one is a collapsed strip, the one after it
// (dragging then works the other way round: toward that pane makes it smaller).
function gutTarget(g){
  const prev=g.previousElementSibling;
  if(prev&&prev.classList.contains('pane')&&!prev.classList.contains('rail'))return {tid:prev.dataset.tid,el:prev,sign:1};
  const nx=g.nextElementSibling;if(!nx||!nx.classList.contains('pane')||nx.classList.contains('rail'))return null;
  return {tid:nx.dataset.tid,el:nx,sign:-1};
}
/* Resizing a pane by its handle. Held near the far edge of the panes area (right in Columns, bottom in Rows) the pane
   keeps growing on its own and the row scrolls with it, so the handle stays under the pointer: a pane at the end can
   grow past the screen. Faster the closer to the edge, capped (EDGE_GROW), and easing in (EDGE_EASE).
   The snap: whenever the pane comes up to the size that exactly fills the panes area, by hand or growing at the edge,
   it stops there ("Fits the window": the handle lights up, a phone buzzes). Let go and that's its size. It lets go
   when the pointer moves SNAP_PULL past where it stopped, or, held at the edge, after SNAP_HOLD (then it carries on
   growing, easing in again). Back below the size by SNAP_REARM and it's ready to snap again. */
const EDGE_ZONE=44,EDGE_GROW=700,EDGE_WAIT=400,EDGE_EASE=600,SNAP_HOLD=700,SNAP_PULL=40,SNAP_REARM=24;   // px from the edge where it starts; px per second at most; ms held there first (a drag that merely ends near the edge doesn't grow); ms to reach full speed; ms the snap holds at the edge; px of pointer that pull it out of the snap by hand; px below it that make it ready again
function snapTag(on,x,y,cols){
  let t=$('#snapTag');if(!t){if(!on)return;t=document.createElement('div');t.id='snapTag';t.textContent='Fits the window';document.body.appendChild(t)}
  if(on){const w=t.offsetWidth;t.style.left=Math.max(8,cols?x-w-14:x-w/2)+'px';t.style.top=Math.max(8,cols?y-14:y-40)+'px'}
  t.classList.toggle('on',!!on);
}
function startDrag(e,g){
  const tg=gutTarget(g);if(!tg)return;const {tid,el,sign}=tg;
  flushLiveSpots();
  const cols=state.conv.ui.layout==='cols';const r=el.getBoundingClientRect();
  const initSize=cols?r.width:r.height;
  const hadSize=Object.prototype.hasOwnProperty.call(state.conv.ui.sizes,tid),prevSize=hadSize?state.conv.ui.sizes[tid]:null;
  const prevFlex=el.style.flex,prevSized=el.classList.contains('sized');
  const touch=e.pointerType==='touch';
  drag={tid,el,cols,sign,start:cols?e.clientX:e.clientY,size:initSize,cur:initSize,g,at:cols?e.clientX:e.clientY,raf:0,t:0,moved:false};g.classList.add('drag');(()=>{try{g.setPointerCapture(e.pointerId)}catch(_){}})();
  $('#panes').classList.add('resizing');const min=drag.cols?(innerWidth<=760?220:360):200;   // phones: narrow enough for two side by side
  const d0=drag,box=$('#panes');
  const raw=()=>Math.max(min,d0.size+(d0.at-d0.start)*d0.sign);   // where the pointer puts the handle
  // Only mark the pane .sized once an explicit flex-basis is set: adding .sized (min-width:0) on pointerdown
  // without a flex-basis collapses an unsized pane to its borders when a touch ends or cancels without moving.
  const set=s=>{d0.moved=true;d0.el.classList.add('sized');d0.cur=s;d0.el.style.flex=`0 0 ${s}px`;state.conv.ui.sizes[d0.tid]=Math.round(s);syncAllPaneWidthLbls();wiresSoon();return s};
  const edgeDist=()=>{const b=box.getBoundingClientRect();return (d0.cols?Math.min(b.right,innerWidth):Math.min(b.bottom,innerHeight))-d0.at};
  // the size at which the pane fills the panes area (less its padding and this handle)
  const fit=()=>{const cs=getComputedStyle(box);return d0.cols?box.clientWidth-parseFloat(cs.paddingLeft)-parseFloat(cs.paddingRight)-g.offsetWidth:box.clientHeight-parseFloat(cs.paddingTop)-parseFloat(cs.paddingBottom)-g.offsetHeight};
  const mark=on=>{if(on===!!d0.marked)return;d0.marked=on;g.classList.toggle('snap',on);
    snapTag(on,d0.cols?d0.at:d0.y,d0.cols?d0.y:d0.at,d0.cols);if(on)try{navigator.vibrate&&navigator.vibrate(12)}catch(_){}};
  // the snap: armed (ready), stuck (the pointer position where it stopped, and when), prev (the last size from the pointer)
  d0.armed=true;d0.stuck=null;d0.prev=raw();
  const stopEdge=()=>{if(d0.raf){cancelAnimationFrame(d0.raf);d0.raf=0}d0.t=0;d0.in=0;d0.go=0};
  const size=()=>{
    const r=raw(),f=fit();
    if(d0.stuck!=null){
      if(Math.abs(d0.at-d0.stuck)<=SNAP_PULL){d0.prev=r;return f}
      d0.stuck=null;mark(false);   // pulled out of it
    }
    if(r<f-SNAP_REARM)d0.armed=true;
    if(d0.armed&&d0.prev<f&&r>=f){d0.armed=false;d0.stuck=d0.at;d0.since=performance.now();mark(true);d0.prev=r;return f}
    if(r>f)d0.armed=false;
    d0.prev=r;return r;
  };
  const tick=t=>{
    d0.raf=0;if(drag!==d0)return;
    const dist=edgeDist();if(d0.sign!==1||dist>=EDGE_ZONE){d0.t=0;d0.in=0;return}
    if(!d0.in)d0.in=t;if(t-d0.in<EDGE_WAIT){d0.raf=requestAnimationFrame(tick);return}
    if(d0.stuck!=null){
      if(t-Math.max(d0.since,d0.in+EDGE_WAIT)<SNAP_HOLD){d0.t=0;d0.raf=requestAnimationFrame(tick);return}
      // held past the snap: carry on from it, the handle where the pointer is, easing in again
      d0.start=d0.at-(fit()-d0.size);d0.prev=raw();d0.stuck=null;mark(false);d0.go=t;
    }
    if(!d0.go)d0.go=t;
    const dt=d0.t?Math.min(.05,(t-d0.t)/1000):1/60;d0.t=t;
    const grow=EDGE_GROW*Math.min(1,(EDGE_ZONE-dist)/EDGE_ZONE)*Math.min(1,.15+(t-d0.go)/EDGE_EASE)*dt;
    const was=d0.cur;
    d0.start-=grow;const now=set(size());
    if(d0.stuck!=null)d0.start=d0.at-(now-d0.size);   // stopped at the snap: no overshoot kept for later
    // scroll by as much, kept as an exact number: Safari rounds scrollLeft to whole pixels, so += a fraction each frame
    // fell behind (the handle ended up ~40px past the pointer)
    const moved=now-was;if(moved>0){const k=d0.cols?'scrollLeft':'scrollTop';if(d0.scrollAt==null||Math.abs(box[k]-d0.scrollAt)>1)d0.scrollAt=box[k];d0.scrollAt+=moved;box[k]=d0.scrollAt}
    d0.raf=requestAnimationFrame(tick);
  };
  const edge=()=>{if(!d0.raf&&d0.sign===1&&edgeDist()<EDGE_ZONE){d0.t=0;d0.in=0;d0.go=0;d0.raf=requestAnimationFrame(tick)}};
  d0.y=d0.cols?e.clientY:e.clientX;
  g.onpointermove=ev=>{
    const nextAt=d0.cols?ev.clientX:ev.clientY,prevAt=d0.at;
    if(touch&&!d0.moved&&Math.abs(nextAt-d0.start)<4)return;
    d0.at=nextAt;d0.y=d0.cols?ev.clientY:ev.clientX;
    set(size());
    if(nextAt<prevAt-1)stopEdge();
    else edge();
  };
  const finish=(cancelled)=>{
    stopEdge();mark(false);g.classList.remove('drag');$('#panes').classList.remove('resizing');
    g.onpointermove=g.onpointerup=g.onpointercancel=null;drag=null;
    if(cancelled&&d0.moved){
      if(hadSize)state.conv.ui.sizes[tid]=prevSize;else delete state.conv.ui.sizes[tid];
      el.style.flex=prevFlex;el.classList.toggle('sized',prevSized);
      syncAllPaneWidthLbls();wiresSoon();
      return;
    }
    if(d0.moved)save();
  };
  g.onpointerup=()=>finish(false);
  g.onpointercancel=()=>finish(true);
}

/* ---------- connector wires (pane view) ---------- */
let wireRAF=0;
function wiresSoon(){if(!wireRAF)wireRAF=requestAnimationFrame(()=>{wireRAF=0;wires()})}
/* The lines from a branch's pane to where it came from (Columns and Rows). They're redrawn on every frame of a scroll,
   so each line's elements are kept (wireEls: tid → its <g>) and only their attributes change; a line is added or
   removed only when its pane opens, closes or is scrolled wholly past. Rebuilding the whole <svg> from text each frame made the browser set up
   and draw every line afresh, an overlay the size of the panes area, while they scrolled under it. */
const SVGNS='http://www.w3.org/2000/svg',wireEls=new Map();
const svgEl=(tag,attrs)=>{const e=document.createElementNS(SVGNS,tag);for(const k in attrs)e.setAttribute(k,attrs[k]);return e};
function setAttrs(e,attrs){for(const k in attrs){let v=attrs[k];if(v==null){if(e.hasAttribute(k))e.removeAttribute(k)}else{v=String(v);if(e.getAttribute(k)!==v)e.setAttribute(k,v)}}}
function wireEl(svg,tid){
  let w=wireEls.get(tid);if(w&&w.g.parentNode===svg)return w;
  const g=svgEl('g',{'data-w':tid}),path=svgEl('path',{fill:'none','stroke-width':'1.7','data-wire':tid}),a=svgEl('circle',{r:'3.2'}),b=svgEl('circle',{r:'3.2'});
  g.append(path,a,b);w={g,path,a,b,mask:null};wireEls.set(tid,w);return w;
}
// faint over the panes it crosses: a mask that is white over the line's own bounds and dark over those panes. Its
// region is only as big as the line (and what can show of it), not the 30000px it once was.
function wireMask(w,tid,box,over){
  if(!over.length){if(w.mask){w.mask.remove();w.mask=null}return null}
  const id='wm'+tid.replace(/\W/g,'');
  if(!w.mask){w.mask=svgEl('mask',{id,maskUnits:'userSpaceOnUse'});w.mask.appendChild(svgEl('rect',{fill:'#fff'}));w.g.prepend(w.mask)}
  const m=w.mask,R={x:box.x,y:box.y,width:box.w,height:box.h};setAttrs(m,{id,...R});setAttrs(m.firstChild,R);
  while(m.children.length>over.length+1)m.lastChild.remove();
  while(m.children.length<over.length+1)m.appendChild(svgEl('rect',{fill:'#262626'}));
  over.forEach((r,i)=>setAttrs(m.children[i+1],{x:r.x,y:r.y,width:r.width,height:r.height}));
  return `url(#${id})`;
}
function wires(){
  const svg=$('#wires');
  if(!state.conv||state.conv.ui.view==='canvas'){wireEls.clear();if(svg.firstChild)svg.replaceChildren();return}
  const st=$('#stage').getBoundingClientRect(),pr=$('#panes').getBoundingClientRect();
  const cols=state.conv.ui.layout==='cols',drawn=[];
  for(const tid of state.conv.ui.open){
    const t=T(tid);if(!t||!t.parent)continue;
    const pid=isDocBranch(t)?'doc':isWikiBranch(t)?'wiki':t.parent;
    const pe=paneEls.get(tid),ppe=paneEls.get(pid);
    if(!pe||!ppe||isCollapsed(tid)||isCollapsed(pid))continue;
    const bodyEl=pid==='wiki'?ppe.querySelector('.wk-view'):ppe.querySelector('.pb');if(!bodyEl)continue;
    const c=color(t),hdr=pe.querySelector('.ph').getBoundingClientRect(),body=bodyEl.getBoundingClientRect(),paneBox=pid==='wiki'?ppe.getBoundingClientRect():body;
    let a=ppe.querySelector(`sup.fn[data-tid="${qid(tid)}"]`)||ppe.querySelector(`.bchip[data-tid="${qid(tid)}"]`)||ppe.querySelector(`.msg[data-mid="${qid(t.anchorMsg)}"]`);
    if(!a)continue;
    let det=a.closest('details:not([open])');
    while(det&&det.parentElement&&det.parentElement.closest('details:not([open])'))det=det.parentElement.closest('details:not([open])');
    const sum=det&&det.querySelector(':scope>summary');
    const ch=closedHeadingFor(a);
    const ar=ch?ch.getBoundingClientRect():(det&&!(sum&&sum.contains(a))?(sum||det).getBoundingClientRect():(a.getClientRects()[0]||a.getBoundingClientRect()));
    let ay=ar.top+ar.height/2,off=false;
    if(ay<body.top+4){ay=body.top+4;off=true}if(ay>body.bottom-4){ay=body.bottom-4;off=true}
    const gap=state.conv.ui.open.indexOf(tid)-state.conv.ui.open.indexOf(pid);
    let d,ax,bx,by,xs;
    if(cols){
      ax=paneBox.right;bx=hdr.left;by=hdr.top+hdr.height/2;
      if(bx<pr.left-2||ax>pr.right+2)continue;
      const dx=Math.max(18,(bx-ax)/2);xs=[ax,ax+dx,bx-dx,bx];
      d=`M${ax-st.left} ${ay-st.top} C${ax+dx-st.left} ${ay-st.top},${bx-dx-st.left} ${by-st.top},${bx-st.left} ${by-st.top}`;
    }else{
      ax=paneBox.left;bx=hdr.left;by=hdr.top+hdr.height/2;
      const gx=Math.min(ax,bx)-12-(Math.max(0,gap-1)%3)*3;
      d=`M${ax-st.left} ${ay-st.top} C${gx-st.left} ${ay-st.top},${gx-st.left} ${ay-st.top},${gx-st.left} ${Math.min(ay+18,by)-st.top} L${gx-st.left} ${Math.max(by-18,ay)-st.top} C${gx-st.left} ${by-st.top},${gx-st.left} ${by-st.top},${bx-st.left} ${by-st.top}`;
    }
    const op=off?0.4:0.9,w=wireEl(svg,tid);
    // a line that has to cross other panes (its branch isn't next to where it came from) goes faint over
    // them, so it doesn't strike through their text; it's full strength in the gaps and at both ends
    let mask=null,over=[];
    if(cols){const lo=Math.min(ax,bx),hi=Math.max(ax,bx);
      for(const [id,el] of paneEls){if(id===tid||id===pid||!el.isConnected)continue;const r=el.getBoundingClientRect();if(r.right>lo+1&&r.left<hi-1)over.push({x:r.left-st.left,y:r.top-st.top,width:r.width,height:r.height})}
      // the mask covers the line (a cubic stays inside its control points; a margin for the stroke), cut to the window:
      // nothing outside the window shows anyway
      const M=8,x0=Math.max(Math.min(...xs)-M,-M),x1=Math.min(Math.max(...xs)+M,innerWidth+M),y0=Math.max(Math.min(ay,by)-M,-M),y1=Math.min(Math.max(ay,by)+M,innerHeight+M);
      mask=wireMask(w,tid,{x:x0-st.left,y:y0-st.top,w:Math.max(0,x1-x0),h:Math.max(0,y1-y0)},over)}
    else wireMask(w,tid,null,[]);
    setAttrs(w.path,{d,stroke:c,opacity:op,'stroke-dasharray':off?'4 4':(t.alt?'6 4':null),mask,'data-crossing':mask?over.length:null});
    setAttrs(w.a,{cx:ax-st.left,cy:ay-st.top,fill:c,opacity:op});setAttrs(w.b,{cx:bx-st.left,cy:by-st.top,fill:c});
    drawn.push(w.g);
  }
  // drop the lines no longer drawn, then put the rest in pane order (a move only when it changed)
  for(const [tid,w] of wireEls)if(!drawn.includes(w.g)){w.g.remove();wireEls.delete(tid)}
  for(const n of [...svg.childNodes])if(!drawn.includes(n))n.remove();
  drawn.forEach((g,i)=>{if(svg.childNodes[i]!==g)svg.insertBefore(g,svg.childNodes[i]||null)});
}


document.addEventListener('change', (e) => {
  const cb = e.target && e.target.closest && e.target.closest('.msg[data-mid] .body input[type="checkbox"][data-msgchk]');
  if (!cb || (!cb.closest('#panes') && !cb.closest('#cv'))) return;
  const msgNode = cb.closest('.msg[data-mid]');
  const mid = msgNode && msgNode.dataset.mid;
  const m = mid && state.conv && state.conv.msgs && state.conv.msgs[mid];
  if (!m || m.pending) return;
  const k = String(cb.dataset.msgchk);
  if (!/^\d+$/.test(k)) return;
  const defChecked = cb.dataset.msgdef === '1';
  if (cb.checked === defChecked) {
    if (m.checks && Object.prototype.hasOwnProperty.call(m.checks, k)) {
      delete m.checks[k];
      if (!Object.keys(m.checks).length) delete m.checks;
    }
  } else {
    if (!m.checks || typeof m.checks !== 'object') m.checks = {};
    m.checks[k] = cb.checked;
  }
  const li = cb.closest('li');
  if (li) li.classList.toggle('md-done', cb.checked);
  const nextKey = msgKey(m);
  for (const cache of [msgCache, cvMsgCache]) {
    const hit = cache.get(m.id);
    if (!hit) continue;
    if (hit.el === msgNode) {
      hit.key = nextKey;
    } else {
      const other = hit.el.querySelector(`input[type="checkbox"][data-msgchk="${k}"]`);
      if (other) {
        other.checked = cb.checked;
        const oli = other.closest('li');
        if (oli) oli.classList.toggle('md-done', cb.checked);
        hit.key = nextKey;
      }
    }
  }
  save();
});

$('#panes').addEventListener('toggle',e=>{if(e.target&&e.target.tagName==='DETAILS')wiresSoon()},true);

  return {
    msgKey, enableMsgCheckboxes, versionBarHtml, openUsage, closeUsage, buildFoot, makeBranchChip, branchChips, streamInto, webSources, queueStream, updateJump, markJumping, jumpScrollTo, jumpScrollBy, rememberSpot, autosize, submit, draftOf, setDraft, updateComposer, getBranchTarget, setBranchTarget, clearBranchTarget, clearActiveBranchTarget, renderBranchTarget, jumpToBranchTarget, branchKeyAction, submitAsBranch, renderComposerPaths, applyComposerPath, acceptFirstComposerPath, dismissPath, clearComposerPaths, fitOrigin, originRO, updateHeader, syncConvMenus, altLine, sysScope, paneZoom, applyPaneZoom, editZoom, setPaneZoom, stepPaneZoom, stepPaneWidth, resetPaneWidth, captureScrollSpot, restoreScrollSpot, renderPane, refreshAnchorsFor, docInDock, placeDocPane, layout, closeRailStack, restorePaneSpots, flushPaneSpots, flushLiveSpots, get drag() { return drag; }, set drag(v) { drag = v; }, wiresSoon, wires,
  };
}
