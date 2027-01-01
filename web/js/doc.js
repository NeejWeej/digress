// Document mode: PDF.js rendering, Markdown/article reader, reading mark, document tools,
// web article fetching (Readability + Turndown), text-doc image snips, and Browser Clipper ingestion.
import { esc, trunc, pdfTitleOk, plain, stripCiteQuotes, findCitations } from './text.js';
import { articleDefinitions, protectArticleTex } from './article-math.js';
import { drawSnipBoxes, snipBlocks } from './doc-snip-box.js';
import { textWalker, flatLen, charPos, charAt } from './anchors.js';
import {
  isDocBranch, isWholePage, docImgRefOf, pageText as pageTextOf,
  docTooLong as docTooLongOf, pathRefCids,
} from './context.js';
import { normalizePageIndex, formatClipAsDocMarkdown, normalizeTweetClipMarkdown } from './share.js';
import { uploadLimitBytes, uploadLimitLabel } from './connectors.js';
import {
  state, app, io, paneEls, $, ic, qid, rid, memoSet,
  color, hiddenNow, branchNum, isCollapsed, resetThreadIdx, newConv, folderSources, defaultSys,
  readDocMarks, ensureDocMarks, validDocPos,
} from './state.js';
import {
  IMG_MAX, encodeCanvas, imageBlob, imageURL, blobB64,
  fileToImage, storeImages, screenScale, addPending,
} from './media.js';
import { quoteWords, quoteRe } from './cards.js';
import { paneMenu, paneWin, paneWidth, pmi } from './panemenu.js';
import { invalidate } from './redraw.js';
import {
  IMG_MARK, allowedSources, execDocSearch, execReadPages, execSourceTool,
} from './tool-exec.js';

export function createDoc() {
  Object.defineProperty(state, 'docState', {
    get: () => docState,
    set: (v) => { docState = v; },
    enumerable: true,
    configurable: true,
  });
  const applyPaneZoom = (...a) => app.applyPaneZoom(...a);
  const brCount = (...a) => app.brCount(...a);
  const contentScale = (...a) => app.contentScale(...a);
  const curPane = (...a) => app.curPane(...a);
  const cvState = (...a) => app.cvState(...a);
  const descendants = (...a) => app.descendants(...a);
  const docInDock = (...a) => app.docInDock(...a);
  const flushNow = (...a) => app.flushNow(...a);
  const focusCard = (...a) => app.focusCard(...a);
  const hideTip = (...a) => app.hideTip(...a);
  const setDraft = (...a) => app.setDraft(...a);
  const draftOf = (...a) => app.draftOf(...a);
  const idxWrite = (...a) => app.idxWrite(...a);
  const importDigress = (...a) => app.importDigress(...a);
  const isDigressFile = (...a) => app.isDigressFile(...a);
  const isFocused = (...a) => app.isFocused(...a);
  const leaveOk = (...a) => app.leaveOk(...a);
  const markBack = (...a) => app.markBack(...a);
  const openConv = (...a) => app.openConv(...a);
  const openDocImgPop = (...a) => app.openDocImgPop(...a);
  const openThread = (...a) => app.openThread(...a);
  const paneZoom = (...a) => app.paneZoom(...a);
  const rememberSpot = (...a) => app.rememberSpot(...a);
  const hydrateRich = (...a) => app.hydrateRich(...a);
  const renderRich = (...a) => app.renderRich(...a);
  const revealMsg = (...a) => app.revealMsg(...a);
  const revealPane = (...a) => app.revealPane(...a);
  const save = (...a) => app.save(...a);
  const setConv = (...a) => app.setConv(...a);
  const setView = (...a) => app.setView(...a);
  const matchQuote = (...a) => app.matchQuote(...a);
  const showQuote = (...a) => app.showQuote(...a);
  const toast = (...a) => app.toast(...a);
  const updateHeader = (...a) => app.updateHeader(...a);
  const updateJump = (...a) => app.updateJump(...a);
  const wrapText = (...a) => app.wrapText(...a);

/* ---------- document mode (everything here only runs when state.conv.doc exists) ---------- */
const PDFJS='https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/';
const DOC_STARTERS=['Give me an overview of this document','What\'s the main contribution or argument?','Outline the sections with page references','What background do I need to follow this?'];
let docState=null;
const docView={scale:1,width:0,current:1,rendered:new Map(),visible:new Set(),obs:null,ro:null,sharpT:0,built:null,laid:null,w1:0,trimKey:''};   // laid: the docState its pages are laid out for; w1: page 1's width at scale 1
const docViewReady=()=>!!(docState&&(docState.loaded||docState.pdfReady));
const pdfTrimOn=()=>!!(state.conv&&state.conv.doc&&state.conv.doc.kind==='pdf'&&state.conv.ui&&state.conv.ui.pdfTrim);
const TRIM_PAD=0.025,TRIM_MIN_W=0.25;
function detectCanvasHorizontalBounds(cv){
  if(!cv||!cv.width||!cv.height)return null;
  let data;
  try{data=cv.getContext('2d',{willReadFrequently:true}).getImageData(0,0,cv.width,cv.height).data}catch(_){return null}
  const cw=cv.width,ch=cv.height;
  // Estimate background RGB from the page's outer edge (handles white, cream, and tinted/dark pages).
  const rs=[],gs=[],bs=[];
  const sample=(x,y)=>{const o=(y*cw+x)*4;if(data[o+3]>20){rs.push(data[o]);gs.push(data[o+1]);bs.push(data[o+2])}};
  const ix=Math.min(1,cw-1),iy=Math.min(1,ch-1),ex=Math.max(0,cw-1-ix),ey=Math.max(0,ch-1-iy);
  for(let k=0;k<5;k++){
    const px=Math.round(ix+(ex-ix)*k/4),py=Math.round(iy+(ey-iy)*k/4);
    sample(px,iy);sample(px,ey);sample(ix,py);sample(ex,py);
  }
  const med=a=>a.length?a.sort((x,y)=>x-y)[a.length>>1]:255;
  const bgR=med(rs),bgG=med(gs),bgB=med(bs);
  const edgeX=Math.max(2,Math.floor(cw*0.008)),edgeY=Math.max(2,Math.floor(ch*0.008));
  const stepX=Math.max(1,Math.floor(cw/260)),stepY=Math.max(1,Math.floor(ch/340));
  const colHasInk=(x)=>{
    for(let y=edgeY;y<ch-edgeY;y+=stepY){
      const o=(y*cw+x)*4;
      if(data[o+3]>20&&(Math.abs(data[o]-bgR)>18||Math.abs(data[o+1]-bgG)>18||Math.abs(data[o+2]-bgB)>18))return true;
    }
    return false;
  };
  let minX=cw,maxX=-1;
  for(let x=edgeX;x<cw-edgeX;x+=stepX){if(colHasInk(x)){minX=x;break}}
  if(minX>=cw)return null;
  for(let x=cw-1-edgeX;x>=minX;x-=stepX){if(colHasInk(x)){maxX=x;break}}
  if(maxX<minX)return null;
  return [Math.max(0,minX/cw),Math.min(1,(maxX+stepX)/cw)];
}
async function probePageHorizontalBounds(st,pageNum){
  if(!st||!st.pdf||pageNum<1||pageNum>st.n)return null;
  const cache=st.pageBounds||(st.pageBounds=new Map());
  if(cache.has(pageNum))return cache.get(pageNum);
  const existing=docState===st&&docView.rendered.get(pageNum);
  if(existing&&existing.canvas&&existing.canvas.width>0&&!existing.task){
    const b=detectCanvasHorizontalBounds(existing.canvas);
    cache.set(pageNum,b);return b;
  }
  let page=null,cv=null;
  try{
    page=await st.pdf.getPage(pageNum);
    if(docState!==st)return null;
    const v1=page.getViewport({scale:1});
    const sc=Math.min(1,240/Math.max(1,v1.width));
    const vp=page.getViewport({scale:sc});
    cv=document.createElement('canvas');
    cv.width=Math.max(1,Math.round(vp.width));cv.height=Math.max(1,Math.round(vp.height));
    const ctx=cv.getContext('2d',{willReadFrequently:true});
    ctx.fillStyle='#fff';ctx.fillRect(0,0,cv.width,cv.height);
    await page.render({canvasContext:ctx,viewport:vp}).promise;
    if(docState!==st)return null;
    const b=detectCanvasHorizontalBounds(cv);
    cache.set(pageNum,b);
    return b;
  }catch(_){return null}
  finally{
    if(cv){cv.width=0;cv.height=0}
    if(page&&!docView.visible.has(pageNum)&&!docView.rendered.has(pageNum)){try{page.cleanup()}catch(_){}}
  }
}
async function ensurePdfTrim(st){
  if(!st||!st.pdf)return null;
  if(st.trim)return st.trim;
  if(st.trimP)return st.trimP;
  st.trimP=(async()=>{
    const n=st.n||st.pdf.numPages||1,cur=Math.min(n,Math.max(1,docView.current||1));
    const cand=[cur,cur<n?cur+1:cur-1,1,2,3,Math.round(n/3),Math.round(2*n/3),n];
    const sample=[];
    for(const p of cand)if(p>=1&&p<=n&&!sample.includes(p)&&sample.length<8)sample.push(p);
    let oMin=1,oMax=0,eMin=1,eMax=0;
    const checked=new Set();
    for(const p of sample){
      if(docState!==st)return null;
      const b=await probePageHorizontalBounds(st,p);
      checked.add(p);
      if(!b)continue;
      if(p%2===1){oMin=Math.min(oMin,b[0]);oMax=Math.max(oMax,b[1])}
      else{eMin=Math.min(eMin,b[0]);eMax=Math.max(eMax,b[1])}
    }
    if(docState!==st)return null;
    const hasO=oMax>oMin,hasE=eMax>eMin;
    let res;
    if(!hasO&&!hasE){
      res={w:1,odd:[0,1],even:[0,1],pages:new Map(),checked};
    }else{
      const oL=Math.max(0,(hasO?oMin:eMin)-TRIM_PAD),oR=Math.min(1,(hasO?oMax:eMax)+TRIM_PAD);
      const eL=Math.max(0,(hasE?eMin:oMin)-TRIM_PAD),eR=Math.min(1,(hasE?eMax:oMax)+TRIM_PAD);
      const w=Math.min(1,Math.max(TRIM_MIN_W,oR-oL,eR-eL));
      if(w>=0.96){
        res={w:1,odd:[0,1],even:[0,1],pages:new Map(),checked};
      }else{
        const fitWin=(l,r)=>{
          const c=(l+r)/2;let a=c-w/2,b=c+w/2;
          if(a<0){b-=a;a=0}
          if(b>1){a=Math.max(0,a-(b-1));b=1}
          return [Math.round(a*10000)/10000,Math.round(b*10000)/10000];
        };
        res={w:Math.round(w*10000)/10000,odd:fitWin(oL,oR),even:fitWin(eL,eR),pages:new Map(),checked};
      }
    }
    st.trim=res;
    return res;
  })().finally(()=>{st.trimP=null});
  return st.trimP;
}
function pageCrop(st,pageNum){
  if(!pdfTrimOn()||!st||!st.trim)return [0,1];
  const ov=st.trim.pages.get(pageNum);
  if(ov)return ov;
  return pageNum%2===1?st.trim.odd:st.trim.even;
}
function applyPageBox(pg,st,s){
  const fw=+pg.dataset.w1*s,fh=+pg.dataset.h1*s;
  const [cl,cr]=pageCrop(st,+pg.dataset.page),cw=Math.max(0.05,cr-cl);
  pg.style.width=(fw*cw)+'px';pg.style.height=fh+'px';
  const df=pg.querySelector(':scope>.dclip>.dfull');
  if(df){df.style.width=fw+'px';df.style.height=fh+'px';df.style.left=(-cl*fw)+'px'}
}
function togglePdfTrim(){
  if(!state.conv||!state.conv.doc||state.conv.doc.kind!=='pdf')return;
  const ui=state.conv.ui,next=!ui.pdfTrim;
  if(next){
    ui.pdfTrim=true;
    if(paneZoom('doc')!==1&&ui.pz){delete ui.pz.doc;if(!Object.keys(ui.pz).length)delete ui.pz}
  }else{
    delete ui.pdfTrim;
  }
  applyPaneZoom('doc');save();
  const el=paneEls.get('doc');
  if(el&&docViewReady()&&docState&&docState.pdf)buildPdfPages(el,el.querySelector('.docwrap'),{resetX:next});
}
const MAX_PDF_PAGES=16;
const MAX_PDF_PIXELS=24_000_000;   // ~96 MiB raw RGBA canvas backing store across cached offscreen pages
const PDF_CACHE_DB='digress-pdf-cache',PDF_CACHE_VER=1,PDF_CACHE_MAX=40;
const docBlobCache=new Map();
function cacheDocBlob(id,data){memoSet(docBlobCache,id,data,1)}
function cancelPdfEntry(entry,pg){
  if(entry){
    if(entry.task){try{entry.task.cancel()}catch(_){}entry.task=null}
    if(entry.canvas){entry.canvas.width=0;entry.canvas.height=0;entry.canvas=null}
    if(entry.page){try{entry.page.cleanup()}catch(_){}entry.page=null}
  }
  if(pg){pg.querySelectorAll('canvas').forEach(cv=>{cv.width=0;cv.height=0});pg.querySelectorAll('.dlayer,canvas,.textLayer,sup.fn,.dregion').forEach(n=>n.remove())}
}
function clearPdfRendered(){
  for(const entry of docView.rendered.values())cancelPdfEntry(entry,null);
  docView.rendered=new Map();
}
function destroyDoc(st){
  closeMarkMenu();
  if(st&&st===docState)clearPdfRendered();
  if(st&&st.pdf){try{st.pdf.destroy().catch(()=>{})}catch(_){}}
}
// Disposable browser-local cache of extracted PDF text & outline, keyed by immutable assetId.
// Silently no-ops when IndexedDB is unavailable (e.g. restricted private browsing).
const pdfTextCache=(()=>{
  let dbp=null;
  const open=()=>{
    if(typeof indexedDB==='undefined')return Promise.resolve(null);
    return dbp||(dbp=new Promise(res=>{
      try{
        const r=indexedDB.open(PDF_CACHE_DB,1);
        r.onupgradeneeded=()=>{const s=r.result.createObjectStore('text',{keyPath:'id'});s.createIndex('by_at','at')};
        r.onsuccess=()=>res(r.result);
        r.onerror=()=>{dbp=null;res(null)};
      }catch(_){dbp=null;res(null)}
    }));
  };
  return {
    async get(id){
      if(!id)return null;
      const d=await open();if(!d)return null;
      return new Promise(res=>{
        try{
          const t=d.transaction('text','readonly'),req=t.objectStore('text').get(id);
          req.onsuccess=()=>{
            const rec=req.result;
            if(rec&&rec.v===PDF_CACHE_VER&&Array.isArray(rec.pages)){
              try{const tw=d.transaction('text','readwrite');tw.objectStore('text').put({...rec,at:Date.now()})}catch(_){}
              res(rec);
            }else res(null);
          };
          req.onerror=()=>res(null);
        }catch(_){res(null)}
      });
    },
    async put(id,n,pages,outline){
      if(!id||!Array.isArray(pages))return;
      const d=await open();if(!d)return;
      try{
        const t=d.transaction('text','readwrite'),s=t.objectStore('text');
        s.put({id,v:PDF_CACHE_VER,n,pages,outline:outline||null,at:Date.now()});
        const cnt=s.count();
        cnt.onsuccess=()=>{
          let drop=cnt.result-PDF_CACHE_MAX;if(drop<=0)return;
          const cur=s.index('by_at').openKeyCursor();
          cur.onsuccess=()=>{const c=cur.result;if(!c||drop<=0)return;s.delete(c.primaryKey);drop--;c.continue()};
        };
      }catch(_){}
    },
  };
})();
const docPagesLabel=(t,long)=>{const p=normalizePageIndex(t&&t.anchorPage);if(p==null)return '';const pe=t&&t.anchorEnd?normalizePageIndex(t.anchorEnd.page):null;return pe!=null&&pe>p?`${long?'pages':'pp.'} ${p+1}–${pe+1}`:`${long?'page':'p.'} ${p+1}`};   // a passage can run on to the next page
const docBranches=()=>state.conv&&state.conv.doc?Object.values(state.conv.threads).filter(isDocBranch).sort((a,b)=>(a.anchorPage-b.anchorPage)||(a.created-b.created)):[];
// a library (by its CDN address, a key of LIBS): this server's copy, else the CDN's, both checked against its hash;
// resolves with the address it came from
function addScript(src,hash){return new Promise((res,rej)=>{const s=document.createElement('script');s.src=src;if(hash){s.integrity=hash;s.crossOrigin='anonymous'}s.onload=()=>res(src);s.onerror=()=>{s.remove();rej(new Error('Could not load '+src))};document.head.appendChild(s)})}
function loadScript(src){const l=LIBS[src];return l?addScript(l[0],l[1]).catch(()=>addScript(src,l[1])):addScript(src)}
async function fetchWithSri(url,hash){
  const r=await fetch(url,hash?{integrity:hash}:{});
  if(!r.ok)throw new Error('Could not load '+url);
  return await r.blob();
}
let pdfLibP=null;
function loadPdfLib(){
  if(!pdfLibP)pdfLibP=(async()=>{
    const libCdn=PDFJS+'pdf.min.mjs',workerCdn=PDFJS+'pdf.worker.min.mjs';
    const libEntry=LIBS[libCdn],workerEntry=LIBS[workerCdn];
    let fromLocal=false,libBlob;
    if(libEntry){
      try{libBlob=await fetchWithSri(libEntry[0],libEntry[1]);fromLocal=true}
      catch(_){libBlob=await fetchWithSri(libCdn,libEntry[1])}
    }else libBlob=await fetchWithSri(libCdn,'');
    let mod;
    if(fromLocal&&libEntry){
      // Import same-origin packaged module directly so strict CSP (script-src 'self') allows it.
      mod=await import(new URL(libEntry[0],document.baseURI).href);
    }else{
      const u=URL.createObjectURL(new Blob([libBlob],{type:'text/javascript'}));
      try{mod=await import(u)}finally{URL.revokeObjectURL(u)}
    }
    if(workerEntry&&fromLocal){
      mod.GlobalWorkerOptions.workerSrc=new URL(workerEntry[0],document.baseURI).href;
    }else{
      const wb=await fetchWithSri(workerCdn,workerEntry?workerEntry[1]:'');
      mod.GlobalWorkerOptions.workerSrc=URL.createObjectURL(new Blob([wb],{type:'text/javascript'}));
    }
    window.pdfjsLib=mod;
    return mod;
  })().catch(e=>{pdfLibP=null;throw e});
  return pdfLibP;
}
function chunkText(text,starts){
  const paras=text.split(/(\n{2,})/),out=[];let cur='',offset=0;
  // Preserve the existing part numbers; record the source positions alongside them.
  starts.push(0);
  for(let i=0;i<paras.length;i+=2){
    const p=paras[i];
    if(cur&&cur.length+p.length>4000){out.push(cur);starts.push(offset);cur=''}
    cur+=(cur?'\n\n':'')+p;
    offset+=p.replace(/\r\n/g,'\n').length+(paras[i+1]?.length||0);
  }
  if(cur||!out.length)out.push(cur);return out;
}
/* the PDF's first page as a small image for its canvas card. Drawn once from the PDF that's already open
   (docState.pdf): nothing is downloaded or stored again, and the image lives only in memory. */
const docThumb={key:null,url:null,p:null};
function docThumbUrl(){
  if(!docState||!docState.pdf)return Promise.resolve(null);
  if(docThumb.key===docState.key&&docThumb.p)return docThumb.p;
  if(docThumb.url)URL.revokeObjectURL(docThumb.url);
  const st=docState;docThumb.key=st.key;docThumb.url=null;
  docThumb.p=(async()=>{
    const page=await st.pdf.getPage(1),w1=page.getViewport({scale:1}).width;
    const vp=page.getViewport({scale:app.CW*2*Math.min(2,devicePixelRatio||1)/w1});   // sharp up to 200% card zoom
    const c=document.createElement('canvas');c.width=Math.round(vp.width);c.height=Math.round(vp.height);
    await page.render({canvasContext:c.getContext('2d'),viewport:vp}).promise;
    const blob=await new Promise(r=>c.toBlob(r,'image/png'));if(!blob)return null;
    if(docThumb.key!==st.key)return null;
    return docThumb.url=URL.createObjectURL(blob);
  })().catch(e=>{console.warn('preview failed',e);return null});
  return docThumb.p;
}
function startDoc(){
  const d=state.conv.doc,key=state.conv.id;
  if(docState&&docState.key===key)return docState.ready;
  destroyDoc(docState);
  if(docView.obs)docView.obs.disconnect();
  clearPdfRendered();docView.visible=new Set();docView.current=1;docView.width=0;docView.stale=false;docView.built=null;docView.laid=null;docView.trimKey='';
  const st=docState={key,kind:d.kind,name:d.name,pages:null,n:d.pages||0,error:null,loaded:false,pdfReady:false,progress:0};
  st.mathDefs=articleDefinitions(d.mathDefinitions);
  st.ready=(async()=>{
    try{
      let data=docBlobCache.get(key);
      if(data==null){
        if(d.assetId){await io.ready;data=await io.files.fetch(d.assetId,d.kind==='pdf'?'arrayBuffer':'text')}
        else if(d.text!=null)data=d.text;
        else throw {missing:true,message:d.left?`This conversation was shared without its document. Attach your copy of “${d.name||'the document'}” to read it alongside.`:'This document wasn\'t stored, so it needs to be attached again.'};
      }
      if(d.kind==='pdf'){
        const lib=await loadPdfLib();
        const pdf=await lib.getDocument({data:new Uint8Array(data.slice(0)),isEvalSupported:false}).promise;
        if(docState!==st){try{pdf.destroy().catch(()=>{})}catch(_){}return}
        st.pdf=pdf;st.n=pdf.numPages;st.pdfReady=true;
        if(!d.pages||d.pages!==st.n)d.pages=st.n;
        // Render visible pages immediately instead of blocking on full-document text extraction
        renderDocPane(true);updateHeader('doc');
        if(state.conv&&state.conv.id===key&&state.conv.autoTitle!=null)applyPdfTitle(pdf);
        const cached=d.assetId?await pdfTextCache.get(d.assetId):null;
        if(docState!==st)return;
        if(cached&&cached.n===pdf.numPages&&cached.pages.length===pdf.numPages){
          st.pages=cached.pages;st.outline=cached.outline||null;st.progress=pdf.numPages;st.fromCache=true;
        }else{
          const pages=[];
          for(let i=1;i<=pdf.numPages;i++){
            if(docState!==st)return;
            const pg=await pdf.getPage(i);
            const tc=await pg.getTextContent();
            pages.push(tc.items.map(it=>(it.str||'')+(it.hasEOL?'\n':' ')).join('').replace(/[ \t]+/g,' ').trim());
            if(!docView.visible.has(i)&&!docView.rendered.has(i)){try{pg.cleanup()}catch(_){}}
            st.progress=i;
          }
          st.pages=pages;
          try{st.outline=await pdfOutline(pdf)}catch(e){st.outline=null}
          if(docState===st&&d.assetId)pdfTextCache.put(d.assetId,pdf.numPages,pages,st.outline);
        }
      }else{st.text=String(data);st.partStarts=[];st.pages=chunkText(st.text,st.partStarts);st.n=st.pages.length}
      st.loaded=true;
      if(!d.pages||d.pages!==st.n){d.pages=st.n}
      for(const link of document.querySelectorAll('a.pref[data-earlier]'))labelQuoteLink(link);
    }catch(e){st.error=e;console.warn('doc load failed',e)}
    if(docState===st){renderDocPane(st.kind!=='pdf'||!!st.error);updateHeader('doc');if(state.conv.ui.view==='canvas')invalidate('canvas');if(st.loaded&&state.conv.id===key&&(state.conv.order.main.length||Object.keys(state.conv.threads).length>1||state.conv.doc))idxWrite(state.conv,st.pages)}
  })();
  return st.ready;
}
// the PDF's built-in table of contents (bookmarks), flattened: [{title, depth, page}]; null if it has none
async function pdfOutline(pdf){
  const o=await pdf.getOutline();if(!o||!o.length)return null;
  const out=[],pageOf=async(dest)=>{try{if(typeof dest==='string')dest=await pdf.getDestination(dest);if(!Array.isArray(dest))return null;const r=dest[0];return typeof r==='number'?r+1:(await pdf.getPageIndex(r))+1}catch(e){return null}};
  const walk=async(items,d)=>{for(const x of items){if(out.length>=400)return;const title=String(x.title||'').replace(/\s+/g,' ').trim();if(title)out.push({title:title.slice(0,200),depth:d,page:await pageOf(x.dest)});if(x.items&&x.items.length)await walk(x.items,d+1)}};
  await walk(o,0);return out.length?out:null;
}
// name a new conversation after its PDF's own title, if it has a real one and the title is still the automatic one
async function applyPdfTitle(pdf){
  const c=state.conv;let meta;
  try{meta=await pdf.getMetadata()}catch(e){return}
  if(state.conv!==c||c.autoTitle==null)return;
  if(c.title===c.autoTitle&&!c.titleKept){
    let dc=null;try{dc=meta.metadata&&meta.metadata.get('dc:title')}catch(e){}
    if(Array.isArray(dc))dc=dc[0];
    const t=pdfTitleOk(meta.info&&meta.info.Title)||pdfTitleOk(dc);
    if(t){c.title=t;c.titleKept=true;invalidate('title')}
  }
  delete c.autoTitle;save();
}
// pdfTitleOk lives in ./text.js.
async function docReady(){if(state.conv&&state.conv.doc&&docState)await docState.ready}

function docPaneEl(){
  const el=document.createElement('section');el.className='pane docpane';el.dataset.tid='doc';
  el.innerHTML=`<div class="ph"><span class="pgrip" title="Drag to reorder panes"></span><span class="docico">${ic('doc')}</span><div class="ph-main"><div class="ph-title"></div><div class="ph-orow"><div class="ph-origin"></div><button class="pox" data-act="oexp" title="Show the whole line"></button></div></div>
    <div class="ph-act"><button class="ib" data-act="snip" title="Snip: drag a box over part of a page (a figure, a table, an equation) to ask about it. Esc cancels.">${ic('snip')}</button><button class="ib" data-act="jsearch" title="Search this document">${ic('search')}</button><div class="pzoom"><button class="ib" data-act="zout" title="Zoom out">${ic('minus')}</button><button class="pzl" data-act="zedit"></button><button class="ib" data-act="zin" title="Zoom in">${ic('plus')}</button><button class="ib pzt" data-act="ztrim" aria-pressed="false" title="Trim side margins to fit the text">${ic('trim')}</button></div>${paneWidth()}${paneMenu(
      pmi('data-act="newfromdoc"','docnew','New chat from this document','A fresh conversation on the same file','New conversation from this document: a fresh conversation on the same file. This one stays as it is.'))}</div>
    ${paneWin('Close the document’s pane. Its row at the top of Branches in the sidebar brings it back (so do page links and Show in source).')}</div>
    <div class="pb"><div class="docwrap"></div></div>
    <div class="jumpw"><div class="jump"><button class="ib jm" data-act="jmark" aria-haspopup="menu" aria-expanded="false" title="Mark this spot">${ic('mark')}</button><button class="ib jp" data-act="jprev" title="Return to where you were reading before you jumped here">${ic('jprev')}</button><button class="ib jt" data-act="jtop" title="Jump to the very top">${ic('jtop')}</button><button class="ib je" data-act="jend" title="Jump to the very bottom">${ic('jend')}</button></div></div>
    <div class="rail-label"><span class="docico">${ic('doc')}</span><span class="rl"></span></div>`;
  const pb=el.querySelector('.pb');
  pb.addEventListener('scroll',()=>{invalidate('wires-soon');updateJump(el,true);trackDocPage();noteDocSpot()},{passive:true});
  if(docView.ro)docView.ro.disconnect();clearTimeout(docView.sharpT);docView.sharpT=0;
  docView.ro=new ResizeObserver(()=>{
    // a text document re-wraps the moment its width changes (another pane closed, the sidebar went): the same scroll
    // offset is now somewhere else, so put the reading spot back right away
    if(docState&&docState.loaded&&docState.kind!=='pdf'){const w=pb.clientWidth;if(pb.__tw&&w>100&&Math.abs(w-pb.__tw)>1&&!el.__jumping){const sp=docView.spot&&state.conv&&docView.spot.conv===state.conv.id?docView.spot:null;if(sp&&sp.m)putDocSpot(sp.m,sp.y)}pb.__tw=w;return}
    if(!docViewReady()||docState.kind!=='pdf')return;
    // a redraw that was put off while the pane had no width (hidden, mid-move) happens now; otherwise only a real change
    if(pb.clientWidth<100||(!docView.stale&&Math.abs(pb.clientWidth-docView.width)<2))return;
    if(!docState.pdf||paneEls.get('doc')!==el||!el.isConnected)return;
    // laid out at the new width at once, what's drawn scaled to it; drawn sharp once the resize settles (buildPdfPages).
    // A pane that was hidden (its scroll may have been reset) goes back to the last spot noted, not where it is now
    const was=docView.stale,cur=docView.current,sp=was?docSpotNow():null,spx=was?docSpotXNow():undefined;
    buildPdfPages(el,el.querySelector('.docwrap'),{settle:true,noRestoreSpot:!!el.__jumping}).then(()=>{if(was&&!el.__jumping&&!putDocSpot(sp,undefined,spx))scrollDocToPage(cur,false)});
  });
  docView.ro.observe(pb);
  paneEls.set('doc',el);app.originRO.observe(el);return el;
}
let docPageRAF=0;
function trackDocPage(){
  if(docPageRAF)return;docPageRAF=requestAnimationFrame(()=>{docPageRAF=0;
    const el=paneEls.get('doc');if(!el||!docState||docState.kind!=='pdf')return;
    const pb=el.querySelector('.pb');if(!pb.clientHeight)return;   // a queued scroll can run after the document folds
    const y=pb.getBoundingClientRect().top+pb.clientHeight*READ_LINE;   // the mark's line: the page shown is the page a mark would go on
    for(const pg of el.querySelectorAll('.dpage')){const r=pg.getBoundingClientRect();if(r.bottom>=y){if(docView.current!==+pg.dataset.page){docView.current=+pg.dataset.page;updateHeader('doc')}break}}
  });
}
function pdfPageHasNoText(n){
  return !!(docState&&docState.loaded&&docState.kind==='pdf'&&n>=1&&n<=docState.n&&!(docState.pages[n-1]||'').trim());
}
function updateDocHeader(){
  const el=paneEls.get('doc');if(!el||!state.conv.doc)return;
  el.querySelector('.ph-title').textContent=state.conv.doc.name;
  const o=el.querySelector('.ph-origin'),nb=docBranches().filter(b=>!hiddenNow(b.id)).reduce((n,b)=>n+1+descendants(b.id).length,0),bl=brCount('doc',nb,true);   // always a list: it has the main thread
  if(o.querySelector('.pgin'))return;   // typing a page number: don't redraw it out from under you
  if(!docState||(!docState.loaded&&!docState.pdfReady&&!docState.error))o.textContent=docState&&docState.progress?`Reading ${docState.progress} of ${docState.n} pages…`:'Loading…';
  else if(docState.error)o.textContent='Couldn\'t load the document';
  else if(docState.kind==='pdf'){
    const noText=pdfPageHasNoText(docView.current);
    o.innerHTML=`<button type="button" class="pgn" data-gopage="1" title="Go to a page">Page ${docView.current}</button> of ${docState.n} · ${bl}${noText?' · <span class="docnotext" title="This page has no selectable text (scanned image or figure) — quote highlights and text search won’t match here, though Snip still works.">no text layer</span>':''}`;
  }else o.innerHTML=bl;
  // opened from a link: show where it came from
  const src=state.conv.doc.source;if(src&&/^https?:\/\//i.test(src)&&docViewReady()){try{const a=document.createElement('a');a.href=src;a.target='_blank';a.rel='noopener noreferrer';a.className='docsrc';a.textContent=new URL(src).hostname;a.title=src;o.append(' · ',a)}catch(e){}}
  const f=el.querySelector('[data-act="focus"]');const on=isFocused('doc');f.innerHTML=ic('focus');f.setAttribute('aria-pressed',on?'true':'false');f.title=(on?'Restore the other panes':'Collapse the other panes')+' (⌘⌥\\ / Ctrl+Alt+\\'+(on?' or Esc)':')');f.classList.toggle('on',on);
  el.querySelector('.rl').textContent=state.conv.doc.name;
}
function renderDocPane(force,opts={}){
  const el=paneEls.get('doc');if(!el||!state.conv.doc)return;
  if(!docState)startDoc();
  const wrap=el.querySelector('.docwrap');
  const ready=!!(docState.loaded||docState.pdfReady);
  if(!force&&wrap.dataset.key===docState.key+(ready?'L':'')+(docState.error?'E':'')){updateDocHeader();hydrateRich(wrap);return}
  wrap.__clearSnips?.();delete wrap.__clearSnips;
  wrap.dataset.key=docState.key+(ready?'L':'')+(docState.error?'E':'');
  if(docState.error){
    wrap.innerHTML=`<div class="docerr"></div>`;const box=wrap.firstChild;box.textContent=docState.error.message||String(docState.error);
    if(docState.error.missing){
      const src=state.conv.doc&&typeof state.conv.doc.source==='string'&&/^https?:\/\//i.test(state.conv.doc.source)?state.conv.doc.source:'';
      if(src){
        const p=document.createElement('div');p.style.marginTop='8px';
        const a=document.createElement('a');a.href=src;a.target='_blank';a.rel='noopener noreferrer';a.textContent=src;
        p.append('Original link: ',a);box.appendChild(p);
      }
      const i=document.createElement('input');i.type='file';i.accept='.pdf,.md,.markdown,.txt';box.append(document.createElement('br'),i);i.onchange=()=>i.files[0]&&reattachDoc(i.files[0]);
    }
  }else if(!ready){wrap.innerHTML='<div class="docload">Loading the document…</div>'}
  else if(docState.kind==='pdf'){buildPdfPages(el,wrap)}
  else{
    const pb=el.querySelector('.pb');
    const prevMmH=force?[...wrap.querySelectorAll('.docbody .mermaid-box')].map(x=>x.offsetHeight):[];
    let keepSpot=null,keepY=null;
    if(force&&docViewReady()&&pb&&pb.clientHeight&&el.isConnected&&!el.classList.contains('rail')){
      const bt=opts&&opts.anchorTid&&state.conv.threads&&state.conv.threads[opts.anchorTid];
      const oldB=docBodyEl();
      if(oldB&&bt&&bt.anchorRange&&Number.isFinite(bt.anchorRange.s)){
        const at=charAt(oldB,bt.anchorRange.s);
        if(at&&at[0].length){
          const rg=document.createRange(),a=Math.min(at[1],at[0].length-1);
          rg.setStart(at[0],a);rg.setEnd(at[0],a+1);
          const cr=rg.getClientRects()[0]||rg.getBoundingClientRect(),pbRect=pb.getBoundingClientRect();
          if(cr&&cr.height&&cr.bottom>=pbRect.top&&cr.top<=pbRect.bottom){
            keepSpot=['o',bt.anchorRange.s];
            keepY=cr.top-el.getBoundingClientRect().top;
          }
        }
      }
      if(!keepSpot)keepSpot=pb.scrollTop<=2?['o',0]:readingSpot();
    }
    const st=pb.scrollTop;
    wrap.innerHTML='<div class="docbody"></div>';const b=wrap.firstChild;
    const parts=renderRich(b,docState.text,true,{doc:true,partStarts:docState.partStarts,mathDefs:docState.mathDefs,defer:true});
    docState.partLabels=parts.map(({heading,preview})=>({heading,preview}));
    b.__parts=parts;
    const sections=collectDocSections(b);
    docState.sections=sections;b.__sections=sections;
    for(const link of document.querySelectorAll('a.pref[data-part],a.pref[data-doccite]'))labelPartLink(link);
    for(const link of document.querySelectorAll('a.pref[data-earlier]'))labelQuoteLink(link);
    articleFigures(b);docImages(b);wrap.__clearSnips=applyDocAnchorsText(b);
    if(prevMmH.length)b.querySelectorAll('.mermaid-box').forEach((m,i)=>{if(prevMmH[i]>40&&!m.dataset.done)m.style.minHeight=prevMmH[i]+'px'});
    hydrateRich(b);
    articleBar(wrap,b);
    if(keepSpot){
      if(keepSpot[0]==='o'&&keepSpot[1]===0&&!Number.isFinite(keepY)){
        clearTimeout(docSpotT);docSpotT=0;
        const gen=(docView.restGen=(docView.restGen||0)+1);
        docView.restoring=true;pb.scrollTop=0;
        docView.spot={conv:state.conv&&state.conv.id,m:keepSpot,top:0};keepDocSpot(keepSpot);
        requestAnimationFrame(()=>requestAnimationFrame(()=>{if(docView.restGen===gen)docView.restoring=false}));
      }else{
        putDocSpot(keepSpot,keepY);keepDocSpot(keepSpot);
      }
    }else{
      pb.scrollTop=st;
    }
    placeMark();resumeDoc();setTimeout(offerMark,300);
    // the text reflows with the pane's width: put the mark back on its character
    let mt=0;new ResizeObserver(()=>{clearTimeout(mt);mt=setTimeout(()=>{if(b.isConnected&&docMarks().length)placeMark()},150)}).observe(b);
  }
  updateDocHeader();requestAnimationFrame(()=>updateJump(el));invalidate('wires-soon');
}
/* Laying the pages out at a new size (a zoom, a new width: focus, a neighbour collapsing, the window).
   The first time (a new document) the page boxes are made. After that they're resized where they are: each page's
   drawing is scaled to the new size in the same frame (its .dlayer, by CSS), so the page is the right size at once
   and nothing goes blank, then drawn sharp again (sharpenPdf: the page you're on first), once a resize has settled
   (opts.settle, 250 ms) or straight away for a zoom. Drawn pages away from the view are let go meanwhile: keeping
   two drawings of one page is only worth it for the pages you can see. */
function buildPdfPages(el,wrap,opts){
  const st=docState;
  // pages already shown: the same pixel offset is somewhere else once they're resized, so note where the reading line
  // is now, page and how far down it (and horizontal center when overflowing), and put it back on the resized pages
  const pb0=el.querySelector('.pb'),hasPages=!!wrap.querySelector('.dpage');
  const keep=hasPages&&pb0&&pb0.clientHeight?readingSpot():null;
  const sp=docView.spot&&state.conv&&docView.spot.conv===state.conv.id?docView.spot:null;
  const spX=docSpotXNow();
  const reuseZoomX=!!(sp&&Number.isFinite(sp.x)&&pb0&&sp.left!=null&&Math.abs(pb0.scrollLeft-sp.left)<=2);
  const keepX=(opts&&opts.resetX)?null
    :(docView.restoring||docView.stale||reuseZoomX)&&Number.isFinite(spX)?spX
    :(hasPages&&pb0&&pb0.clientHeight?(pb0.scrollWidth>pb0.clientWidth+1?readingSpotX():0.5):spX);
  const rescaleNow=()=>{
    if(!st||docState!==st||!el.isConnected||pb0.clientWidth<100)return;
    docView.width=pb0.clientWidth;docView.stale=false;
    const trim=pdfTrimOn()?st.trim:null;
    const trimW=trim?trim.w:1;
    const trimKey=trim?`${trim.w}:${trim.odd}:${trim.even}`:'';
    const scale=Math.max(260,pb0.clientWidth-44-2)/(docView.w1*trimW)*paneZoom('doc');
    if(Math.abs(scale-docView.scale)>1e-6||trimKey!==docView.trimKey){
      docView.scale=scale;docView.trimKey=trimKey;rescalePdfPages(el);
      if(!(opts&&opts.noRestoreSpot)){
        if(keep)putDocSpot(keep,undefined,keepX);
        else if(opts&&opts.resetX)pb0.scrollLeft=0;
      }
      const curX=pb0.scrollWidth>pb0.clientWidth+1?(Number.isFinite(keepX)?keepX:readingSpotX()):null;
      if(state.conv&&state.conv.ui){
        if(opts&&opts.resetX||curX===null)delete state.conv.ui.dx;
        else if(Number.isFinite(curX))state.conv.ui.dx=curX;
      }
      placeMark();invalidate('wires-soon');
      // the old drawings kept to show meanwhile: only near the view, and within half the pixel budget, nearest the page
      // you're on first (that one always), since each page is drawn a second time before its old drawing goes
      let kept=0;
      const near=[...docView.rendered].sort(([a],[b])=>Math.abs(a-docView.current)-Math.abs(b-docView.current));
      for(const [p,e] of near){
        if(docView.visible.has(p)&&(p===docView.current||kept+(e.pixels||0)<=MAX_PDF_PIXELS/2)){kept+=e.pixels||0;continue}
        docView.rendered.delete(p);cancelPdfEntry(e,el.querySelector(`.dpage[data-page="${p}"]`));
      }
    }
    clearTimeout(docView.sharpT);docView.sharpT=0;
    if(!(opts&&opts.skipSharpen)){
      if(opts&&opts.settle)docView.sharpT=setTimeout(()=>{docView.sharpT=0;sharpenPdf()},250);else sharpenPdf();
    }
  };
  if(st&&st.pdf&&docView.laid===st&&hasPages&&pb0.clientWidth>=100){
    if(pdfTrimOn()&&!st.trim){
      return docView.built=ensurePdfTrim(st).then(()=>{rescaleNow()});
    }
    rescaleNow();
    return docView.built=Promise.resolve();
  }
  const p=(async()=>{
    const pdf=st&&st.pdf,pb=el.querySelector('.pb');if(!pdf)return;
    // never at the width of a pane that's hidden or being moved (0: the pages came out at the 260px minimum and, with
    // the width noted as 0, were never redrawn): put it off, and the resize watcher redraws once it has a real width
    if(pb.clientWidth<100){docView.stale=true;return}
    docView.width=pb.clientWidth;docView.stale=false;
    // Switching chats destroys the old PDF and can reject its pending first page.
    let first;
    try{first=await pdf.getPage(1)}catch(e){if(docState!==st)return;throw e}
    if(docState!==st)return;
    const v1=first.getViewport({scale:1});
    if(pdfTrimOn()&&!st.trim){await ensurePdfTrim(st);if(docState!==st)return}
    if(pb.clientWidth<100){docView.stale=true;return}   // (hidden while the page was fetched)
    docView.stale=false;
    const trim=pdfTrimOn()?st.trim:null;
    const trimW=trim?trim.w:1;
    const W=Math.max(260,pb.clientWidth-44-2);   // the padding, and nothing else: the scrollbar's space is already reserved (scrollbar-gutter)
    docView.scale=W/(v1.width*trimW)*paneZoom('doc');docView.width=pb.clientWidth;docView.w1=v1.width;docView.laid=st;
    docView.trimKey=trim?`${trim.w}:${trim.odd}:${trim.even}`:'';
    clearTimeout(docView.sharpT);docView.sharpT=0;
    if(docView.obs)docView.obs.disconnect();
    clearPdfRendered();docView.visible=new Set();wrap.innerHTML='';
    docView.obs=new IntersectionObserver(ents=>{
      const pr=pb.getBoundingClientRect();
      for(const en of ents){
        const p=+en.target.dataset.page;if(!en.isIntersecting){docView.visible.delete(p);continue}
        docView.visible.add(p);
        // while a resize settles, sharpenPdf draws the pages near the view in order (the one you're on first): only a
        // page actually on screen with nothing drawn on it is drawn straight away
        const r=en.boundingClientRect,onScreen=r.bottom>pr.top&&r.top<pr.bottom;
        if(docView.sharpT&&!(onScreen&&!docView.rendered.has(p)))continue;
        renderPdfPage(p,docView.rendered.has(p)&&docView.rendered.get(p).scale!==docView.scale);
      }
      evictPdfPages();
    },{root:pb,rootMargin:'900px 0px'});
    for(let i=1;i<=pdf.numPages;i++){
      const pg=document.createElement('div');pg.className='dpage';pg.dataset.page=i;
      pg.dataset.w1=v1.width;pg.dataset.h1=v1.height;   // its size at scale 1 (page 1's until it's drawn), so every new size comes from it
      pg.innerHTML=`<div class="dclip"><div class="dfull"></div></div><div class="pnum">${i}</div><button class="pask" data-pask="${i}" title="Open a side branch about this whole page; the AI gets an image of it">Ask about p. ${i}</button>`;
      applyPageBox(pg,st,docView.scale);
      wrap.appendChild(pg);docView.obs.observe(pg);
    }
    if(!(opts&&opts.noRestoreSpot)&&!el.__jumping){
      if(keep)putDocSpot(keep,undefined,keepX);
      placeMark();resumeDoc();setTimeout(offerMark,300);
    }else{
      placeMark();docState.resumed=true;
    }
  })();
  docView.built=p;return p;
}
// every page box at docView.scale, from its size at scale 1; what's drawn on it scaled to match until it's drawn again
function rescalePdfPages(el){
  const s=docView.scale,st=docState;
  for(const pg of el.querySelectorAll('.dpage')){
    applyPageBox(pg,st,s);
    const ly=pg.querySelector('.dfull>.dlayer');
    if(ly){const k=s/+ly.dataset.s,off=Math.abs(k-1)>=1e-4;ly.style.transform=off?`scale(${k})`:'';ly.classList.toggle('scaled',off)}
    for(const f of pg.querySelectorAll(':scope>sup.fn'))if(f.dataset.y1)f.style.top=(+f.dataset.y1*s)+'px';   // a branch's marker, in the margin
  }
}
// draw the pages in view sharp at the new scale: the one you're on first, then the nearest, one at a time
let sharpRun=0;
function sharpenPdf(){
  const run=++sharpRun,want=docView.scale;
  const order=[...docView.visible].sort((a,b)=>Math.abs(a-docView.current)-Math.abs(b-docView.current));
  (async()=>{for(const p of order){
    if(run!==sharpRun||docView.scale!==want)return;
    const e=docView.rendered.get(p);if(e&&e.scale===want)continue;
    await renderPdfPage(p,true);
  }})();
}
// a page whose new drawing is ready while you're selecting text on it keeps the old one until you let go:
// swapping the text layer under a selection would drop it
const pendingSwaps=new Map();
function selectingOn(pg){const s=getSelection();if(!s||!s.rangeCount||s.isCollapsed)return false;try{return s.getRangeAt(0).intersectsNode(pg)}catch(_){return false}}
function runSwaps(){if(!pendingSwaps.size)return;for(const [i,f] of [...pendingSwaps]){const pg=document.querySelector(`.docpane .dpage[data-page="${i}"]`);if(pg&&selectingOn(pg))continue;pendingSwaps.delete(i);f()}}
document.addEventListener('selectionchange',runSwaps);document.addEventListener('pointerup',()=>setTimeout(runSwaps,0));
async function makeTextLayer(page,vp){
  const tl=document.createElement('div');tl.className='textLayer';tl.style.setProperty('--scale-factor',vp.scale);
  const tc=await page.getTextContent();
  await new window.pdfjsLib.TextLayer({textContentSource:tc,container:tl,viewport:vp}).render();
  const end=document.createElement('div');end.className='endOfContent';tl.append(end);   // see pdfSelection below
  return tl;
}
/* Smooth text selection in PDFs, especially with a finger or the phone's selection handles (the approach
   pdf.js 4 takes). The text layer is transparent words placed over the page image, with gaps between
   them. When a finger or the mouse passes over a gap, the browser picks the nearest point in the page's
   text, often its start or end, so the selection jumps to cover half the page. Each text layer holds an
   empty, unselectable block (.endOfContent) that fills the page while you select. It's moved in the
   page's text order to just past the edge you're dragging, so a gap lands on it and the selection stays put. */
(function pdfSelection(){
  if(/firefox/i.test(navigator.userAgent))return;   // Firefox handles gaps fine by itself
  let prev=null;
  const reset=(tl)=>{const end=tl.querySelector('.endOfContent');if(end&&end!==tl.lastElementChild)tl.append(end);tl.classList.remove('selecting')};
  const layers=()=>document.querySelectorAll('.docpane .textLayer');
  document.addEventListener('pointerdown',e=>{
    const tl=e.target.closest&&e.target.closest('.docpane .textLayer');if(!tl)return;
    tl.classList.add('selecting');
    let a=e.target;if(a.nodeType===3)a=a.parentNode;
    if(a!==tl){
      while(a.parentElement&&a.parentElement!==tl&&!a.parentElement.classList.contains('markedContent'))a=a.parentElement;
      const end=tl.querySelector('.endOfContent');
      if(end&&end!==a&&a.parentElement)a.parentElement.insertBefore(end,a.nextSibling);
    }
  },true);
  document.addEventListener('pointerup',()=>{prev=null;layers().forEach(reset)});
  document.addEventListener('selectionchange',()=>{
    const sel=getSelection();
    if(!sel.rangeCount||sel.isCollapsed){prev=null;layers().forEach(reset);return}
    const r=sel.getRangeAt(0);
    for(const tl of layers()){if(r.intersectsNode(tl))tl.classList.add('selecting');else reset(tl)}
    // which edge moved since last time? put the block just past it (before the start, or after the end)
    const atStart=prev&&(r.compareBoundaryPoints(Range.END_TO_END,prev)===0||r.compareBoundaryPoints(Range.START_TO_END,prev)===0);
    prev=r.cloneRange();
    let a=atStart?r.startContainer:r.endContainer;if(a.nodeType===3)a=a.parentNode;
    const tl=a.closest&&a.closest('.docpane .textLayer');if(!tl||a===tl)return;
    // climb out of branch highlights (.anchor) to a word span, so the block is positioned against the page
    while(a.parentElement!==tl&&!a.parentElement.classList.contains('markedContent'))a=a.parentElement;
    const end=tl.querySelector('.endOfContent');if(end&&end!==a)a.parentElement.insertBefore(end,atStart?a:a.nextSibling);
  });
})();
function evictPdfPages(){
  let totalPixels=0;
  for(const e of docView.rendered.values())totalPixels+=e.pixels||0;
  if(docView.rendered.size<=MAX_PDF_PAGES&&totalPixels<=MAX_PDF_PIXELS)return;
  const el=paneEls.get('doc');if(!el)return;
  const sel=getSelection(),rng=sel&&sel.rangeCount&&!sel.isCollapsed?sel.getRangeAt(0):null;
  const cands=[...docView.rendered.keys()].filter(p=>!docView.visible.has(p)).sort((a,b)=>Math.abs(b-docView.current)-Math.abs(a-docView.current));
  for(const p of cands){
    if(docView.rendered.size<=MAX_PDF_PAGES&&totalPixels<=MAX_PDF_PIXELS)break;
    const pg=el.querySelector(`.dpage[data-page="${p}"]`);
    if(pg&&rng){try{if(rng.intersectsNode(pg))continue}catch(_){}}
    const entry=docView.rendered.get(p);
    docView.rendered.delete(p);
    if(entry){totalPixels-=entry.pixels||0;cancelPdfEntry(entry,pg)}
  }
}
function renderPdfPage(i,force){
  const el=paneEls.get('doc');if(!el||!docState||!docState.pdf)return Promise.resolve();
  const pg=el.querySelector(`.dpage[data-page="${i}"]`);if(!pg)return Promise.resolve();
  const prev=docView.rendered.get(i);
  if(prev&&!force)return prev.job;
  // drawing it again (at a new scale): stop the old drawing if it's still going, but leave what's on the page there
  // until the new one replaces it, so the page never goes blank
  if(prev){docView.rendered.delete(i);if(prev.task){try{prev.task.cancel()}catch(_){}prev.task=null}if(prev.canvas&&!prev.canvas.isConnected){prev.canvas.width=0;prev.canvas.height=0;prev.canvas=null}}
  const st=docState,scale=docView.scale;
  const entry={job:null,task:null,pixels:0,canvas:null,page:null,scale};
  const isCurrent=()=>docState===st&&docView.scale===scale&&docView.rendered.get(i)===entry;
  entry.job=(async()=>{
    const page=await st.pdf.getPage(i);
    if(!isCurrent()){try{page.cleanup()}catch(_){}return}
    entry.page=page;
    const vp=page.getViewport({scale});
    const dpr=Math.min(2,window.devicePixelRatio||1);
    const cw=Math.floor(vp.width*dpr),ch=Math.floor(vp.height*dpr);
    entry.pixels=cw*ch;
    const cv=document.createElement('canvas');cv.width=cw;cv.height=ch;cv.style.width=vp.width+'px';cv.style.height=vp.height+'px';
    entry.canvas=cv;
    const task=page.render({canvasContext:cv.getContext('2d'),viewport:vp,transform:dpr!==1?[dpr,0,0,dpr,0,0]:null});
    entry.task=task;
    await task.promise;
    entry.task=null;
    if(!isCurrent()){cv.width=0;cv.height=0;entry.canvas=null;return}
    const tl=await makeTextLayer(page,vp);
    if(!isCurrent()){cv.width=0;cv.height=0;entry.canvas=null;return}
    // the drawing and its text layer in one layer, which records the scale it's drawn at (rescalePdfPages scales it)
    const ly=document.createElement('div');ly.className='dlayer';ly.dataset.s=scale;cv.dataset.s=scale;
    ly.style.width=vp.width+'px';ly.style.height=vp.height+'px';ly.append(cv,tl);
    const swap=()=>{
      if(!isCurrent()||!pg.isConnected){cv.width=0;cv.height=0;entry.canvas=null;return}
      pg.dataset.w1=vp.width/scale;pg.dataset.h1=vp.height/scale;
      // Self-heal horizontal trim on wide figures/tables that weren't in the initial page sample.
      if(pdfTrimOn()&&st.trim&&!st.trim.checked.has(i)){
        st.trim.checked.add(i);
        const b=detectCanvasHorizontalBounds(cv);
        if(b){
          const cache=st.pageBounds||(st.pageBounds=new Map());cache.set(i,b);
          const nl=Math.max(0,b[0]-TRIM_PAD),nr=Math.min(1,b[1]+TRIM_PAD);
          const [cl,cr]=pageCrop(st,i);
          if(nl<cl-0.005||nr>cr+0.005){
            st.trim.pages.set(i,[Math.round(Math.min(cl,nl)*10000)/10000,Math.round(Math.max(cr,nr)*10000)/10000]);
          }
        }
      }
      applyPageBox(pg,st,scale);
      const df=pg.querySelector(':scope>.dclip>.dfull')||pg;
      pg.querySelectorAll('canvas').forEach(c=>{c.width=0;c.height=0});
      df.querySelectorAll(':scope>.dlayer,:scope>canvas,:scope>.textLayer,:scope>.dregion').forEach(n=>n.remove());
      pg.querySelectorAll(':scope>sup.fn').forEach(n=>n.remove());
      df.appendChild(ly);applyDocAnchorsPdf(pg,tl,i-1);invalidate('wires-soon');
      evictPdfPages();
    };
    if(selectingOn(pg))pendingSwaps.set(i,swap);else swap();
  })().catch(e=>{
    entry.task=null;
    if(entry.canvas&&!entry.canvas.isConnected){entry.canvas.width=0;entry.canvas.height=0;entry.canvas=null}
    if(e&&(e.name==='RenderingCancelledException'||/cancel/i.test(e.message||'')))return;
    if(docView.rendered.get(i)===entry)docView.rendered.delete(i);
    console.warn('page render failed',e);
  });
  docView.rendered.set(i,entry);return entry.job;
}
function docMarker(t){const s=document.createElement('sup');s.className='fn';s.dataset.tid=t.id;s.style.setProperty('--c',color(t));setDocMarkerLabel(s,t);return s}
function setDocMarkerLabel(marker,t){const n=branchNum(t);marker.textContent=n;marker.title=`Open branch ${n}: ${t.title||''}`}
function applyDocAnchorsPdf(pg,tl,pageIdx){
  const used=[], passages=new Map();delete pg.dataset.cont;
  let placesChanged=false;
  // the rest of a passage that started on an earlier page: highlighted here, its marker stays where it starts
  for(const t of docBranches().filter(t=>t.anchorEnd&&t.anchorPage<pageIdx&&t.anchorEnd.page>=pageIdx)){
    const lastPg=t.anchorEnd.page===pageIdx,e=lastPg?t.anchorEnd.e:flatLen(tl),s0=lastPg&&t.anchorEnd.s>0?t.anchorEnd.s:0;
    if(e>s0&&wrapText(tl,'',{...t,anchorRange:{s:s0,e}},{noMarker:true,passages}))pg.dataset.cont='1';
  }
  for(const t of docBranches().filter(t=>t.anchorPage===pageIdx)){
    let y=6;
    if(t.anchorRegion){
      const r=t.anchorRegion;
      if(!isWholePage(r)){const d=document.createElement('div');d.className='dregion';d.dataset.tid=t.id;d.style.cssText=`--c:${color(t)};left:${r.x*100}%;top:${r.y*100}%;width:${r.w*100}%;height:${r.h*100}%`;(pg.querySelector(':scope>.dclip>.dfull')||pg).appendChild(d);y=r.y*pg.offsetHeight}
    }else{
      const first=wrapText(tl,t.anchorText,t,{noMarker:true,passages});
      if(first){
        const page=pg.getBoundingClientRect(),start=first.getClientRects()[0];
        if(start&&page.height){
          y=start.top-page.top;
          const fraction=Math.round(10000*y/page.height)/10000;
          const places=docState.pdfTextY??=new Map();
          if(places.get(t.id)!==fraction){places.set(t.id,fraction);placesChanged=true}
        }
      }
    }
    while(used.some(u=>Math.abs(u-y)<18))y+=18;used.push(y);
    const m=docMarker(t);m.style.top=Math.max(0,y)+'px';m.dataset.y1=Math.max(0,y)/docView.scale;pg.appendChild(m);
  }
  if(placesChanged)invalidate('map');
}
// Express non-text Markdown anchors in the same character coordinates as highlights.
function textBranchPlaces(root,branches){
  const places=new Map();
  const blocks=snipBlocks(root);
  let offset=0;
  const bounds=blocks.map(block=>{
    const start=offset;offset+=flatLen(block);
    return {start,end:offset};
  });
  const images=new Map();
  for(const badge of root.querySelectorAll('.dimg sup.fn'))images.set(badge.dataset.tid,badge.closest('.dimg'));
  for(const t of branches){
    const edge=t.anchorBox?.top, block=bounds[edge?.index];
    if(block&&Number.isFinite(edge.fraction)){
      const f=Math.max(0,Math.min(1,edge.fraction));
      places.set(t.id,[block.start+(block.end-block.start)*f,edge.index+f]);
    }else if(images.has(t.id)){
      const image=images.get(t.id);
      const pos=charPos(root,image,0);
      let child=image;while(child.parentElement!==root)child=child.parentElement;
      places.set(t.id,[pos,blocks.indexOf(child)+(t.anchorImg?.y||0)]);
    }
  }
  return places;
}
function applyDocAnchorsText(root){
  const branches=docBranches(), opts={passages:new Map()};
  if(!branches.length){delete docState.branchHeadings;delete docState.textPlaces;return}
  const legacy=branches.filter(t=>!t.anchorRange&&(t.anchorBox||t.anchorAt||t.anchorImg)
    &&!Number.isFinite(t.anchorBox?.top?.offset)&&!Number.isFinite(t.anchorImg?.offset));
  if(legacy.length){
    docState.textPlaces=textBranchPlaces(root,legacy);
    resetThreadIdx();
    // Image markers are already in the document so older image anchors can be located.
    for(const marker of root.querySelectorAll('.dimg sup.fn')){
      const t=state.conv.threads[marker.dataset.tid];
      setDocMarkerLabel(marker,t);
    }
    for(const tid of paneEls.keys())if(state.conv.threads[tid]?.anchorMsg==='DOC')updateHeader(tid);
    invalidate('map');
  }else delete docState.textPlaces;
  // Read heading titles before branch badges add their numbers to the document.
  const stack=[];
  const headings=[...root.querySelectorAll('h1,h2,h3,h4,h5,h6')].map(el=>{
    const level=Number(el.tagName[1]),title=el.textContent.trim();
    while(stack.length&&stack.at(-1).level>=level)stack.pop();
    const label=[stack.at(-1)?.title,title].filter(Boolean).join(' › ');
    stack.push({level,title});
    return {el,label};
  });
  function headingAt(start){
    let lo=0,hi=headings.length;
    while(lo<hi){
      const mid=(lo+hi)>>1,h=headings[mid].el;
      if(h===start||(h.compareDocumentPosition(start)&Node.DOCUMENT_POSITION_FOLLOWING))lo=mid+1;
      else hi=mid;
    }
    return headings[lo-1]?.label||'';
  }
  const blocks=snipBlocks(root),images=new Map();
  for(const badge of root.querySelectorAll('.dimg sup.fn'))images.set(badge.dataset.tid,badge.closest('.dimg'));
  docState.branchHeadings=new Map();
  root.__branchStarts=new Map();
  for(const t of branches){
    let start;
    if(t.anchorShot){
      if(t.anchorRange&&t.regionText)start=wrapText(root,t.regionText,t,opts);
    }else if(t.anchorText&&!t.anchorImg)start=wrapText(root,t.anchorText,t,opts);
    if(start)root.__branchStarts.set(t.id,start);
    start=start||images.get(t.id)||blocks[t.anchorBox?.top?.index];
    if(start)docState.branchHeadings.set(t.id,headingAt(start));
  }
  return drawSnipBoxes(root,branches,docMarker);
}
async function refreshDocAnchors(page,anchorTid){
  if(!state.conv.doc||!docViewReady())return;
  const el=paneEls.get('doc');if(!el)return;
  if(docState.kind!=='pdf'){renderDocPane(true,anchorTid?{anchorTid}:undefined);return}
  let pages=page!=null?[page+1]:[...docView.rendered.keys()];
  if(page!=null){   // passages running on from this page, and pages showing the rest of one (whose branch may be gone)
    const more=new Set(pages);for(const t of docBranches())if(t.anchorPage===page&&t.anchorEnd)for(let i=page+2;i<=t.anchorEnd.page+1;i++)more.add(i);
    el.querySelectorAll('.dpage[data-cont]').forEach(p=>more.add(+p.dataset.page));pages=[...more];
  }
  for(const i of pages){
    const pg=el.querySelector(`.dpage[data-page="${i}"]`),df=pg&&(pg.querySelector(':scope>.dclip>.dfull')||pg),ly=df&&df.querySelector(':scope>.dlayer');if(!ly||!ly.querySelector('.textLayer'))continue;
    const page_=await docState.pdf.getPage(i);const vp=page_.getViewport({scale:+ly.dataset.s});   // the scale its drawing is at
    const tl=await makeTextLayer(page_,vp);if(!ly.isConnected)continue;
    ly.querySelectorAll('.textLayer').forEach(n=>n.remove());df.querySelectorAll(':scope>.dregion').forEach(n=>n.remove());pg.querySelectorAll(':scope>sup.fn').forEach(n=>n.remove());ly.appendChild(tl);applyDocAnchorsPdf(pg,tl,i-1);
  }
  invalidate('wires-soon');
}
function openDocPane(){
  if(!state.conv.doc)return;
  if(app.recordVisit)app.recordVisit({tid:'doc'});
  if(state.conv.ui.view==='canvas'&&!docInDock())setView(state.conv.ui.layout);
  if(!state.conv.ui.open.includes('doc'))state.conv.ui.open.unshift('doc');
  state.conv.ui.collapsed=state.conv.ui.collapsed.filter(x=>x!=='doc');
  invalidate('panes');invalidate('map');save();
}
async function scrollDocToPage(n,flash=true){
  if(docView.built)await docView.built;
  const el=paneEls.get('doc');if(!el)return;const pb=el.querySelector('.pb');
  const pg=el.querySelector(`.dpage[data-page="${n}"]`);if(!pg)return;
  pb.scrollTop+=pg.getBoundingClientRect().top-pb.getBoundingClientRect().top-10;
  if(flash){pg.classList.remove('flash');void pg.offsetWidth;pg.classList.add('flash')}
}
/* ---------- document marks: saved spots in the document (state.conv.doc.marks, synced; legacy doc.mark migrated) ----------
   Each mark stores at: ['p', page, y] (PDF, y: 0-1 down the page) or ['o', offset] (text document, characters
   ignoring whitespace, counted like anchors), plus an auto-grabbed first line (`auto`), optional user rename
   (`label`), and optional cached text percentage (`pct`). Keyed by mark id in `doc.marks` so concurrent adds/edits
   across devices merge cleanly, and `at` is an array so moves replace atomically. Ribbons sit in the margin and
   never touch document text, so anchors stay invariant. */
const READ_LINE=0.15;   // marks go, and are brought back to, this far down the pane
const docMarks=()=>readDocMarks(state.conv&&state.conv.doc);
function markPosLabel(at,savedPct){
  if(!validDocPos(at))return '';
  if(at[0]==='p'){
    const pct=Math.min(100,Math.max(0,Math.round((+at[2]||0)*100)));
    return `p. ${at[1]} · ${pct}%`;
  }
  const body=docBodyEl(),length=body&&flatLen(body);
  if(length)return `${Math.min(100,Math.round(at[1]/length*100))}% in`;
  if(Number.isFinite(savedPct))return `${Math.min(100,Math.max(0,Math.round(savedPct)))}% in`;
  return 'in the text';
}
function markLabel(m){
  if(Array.isArray(m))return markPosLabel(m,null);
  if(m&&typeof m==='object'&&m.at)return markPosLabel(m.at,m.pct);
  return '';
}
function textDocPct(at){
  if(!at||at[0]!=='o')return null;
  const body=docBodyEl(),length=body&&flatLen(body);
  return length?Math.min(100,Math.max(0,Math.round(at[1]/length*100))):null;
}
function docMarkDisplay(rec){
  if(!rec)return {title:'',pos:''};
  const pos=markPosLabel(rec.at,rec.pct);
  const title=(rec.label||'').trim()||(rec.auto||'').trim();
  return title?{title,pos}:{title:pos||'Document mark',pos:''};
}
function sameDocSpot(a,b){
  if(!a||!b||a[0]!==b[0])return false;
  if(a[0]==='p')return a[1]===b[1]&&Math.abs((+a[2]||0)-(+b[2]||0))<0.03;
  return Math.abs(+a[1]-+b[1])<40;
}
function autoDocMarkLabel(at){
  if(!validDocPos(at)||!docViewReady())return '';
  if(at[0]==='p'){
    const el=paneEls.get('doc'),pg=el&&el.querySelector(`.dpage[data-page="${at[1]}"]`);
    if(pg){
      const tl=pg.querySelector('.textLayer'),pr=pg.getBoundingClientRect();
      if(tl&&pr.height){
        const y=pr.top+pr.height*Math.min(1,Math.max(0,+at[2]||0));
        const items=[];
        const w=textWalker(tl),rg=document.createRange();let n;
        while((n=w.nextNode())){
          const txt=(n.nodeValue||'').replace(/\s+/g,' ').trim();
          if(!txt)continue;
          rg.selectNodeContents(n);
          const r=rg.getBoundingClientRect();
          if(r.width>0&&r.height>0)items.push({top:r.top,bottom:r.bottom,left:r.left,h:r.height,txt});
        }
        if(items.length){
          let below=items.filter(x=>x.bottom>=y-6);
          if(!below.length)below=[items.reduce((a,b)=>Math.abs(b.top-y)<Math.abs(a.top-y)?b:a)];
          let first=below[0];
          for(const x of below)if(x.top<first.top)first=x;
          const tol=Math.max(8,first.h*0.6);
          const line=below.filter(x=>Math.abs(x.top-first.top)<=tol).sort((a,b)=>a.left-b.left);
          const joined=line.map(x=>x.txt).join(' ').replace(/\s+/g,' ').trim();
          if(joined)return trunc(joined,80);
        }
      }
    }
    if(docState&&Array.isArray(docState.outline)){
      const hit=docState.outline.find(x=>x.page===at[1]&&x.title);
      if(hit)return trunc(hit.title.replace(/\s+/g,' ').trim(),80);
    }
    return '';
  }
  const b=docBodyEl();if(!b)return '';
  const loc=charAt(b,at[1]);if(!loc)return '';
  const [node,rawOff]=loc;
  let blk=node.parentElement;
  while(blk&&blk!==b&&!/^(H[1-6]|P|LI|BLOCKQUOTE|PRE|TD|TH|FIGCAPTION|DT|DD)$/.test(blk.tagName))blk=blk.parentElement;
  if(!blk||blk===b)blk=node.parentElement||b;
  if(/^H[1-6]$/.test(blk.tagName)){
    const w=textWalker(blk);let s='',n;while((n=w.nextNode()))s+=n.nodeValue;
    return trunc(s.replace(/\s+/g,' ').trim(),80);
  }
  let off=rawOff;
  const nv=node.nodeValue||'';
  while(off>0&&!/\s/.test(nv[off-1]))off--;
  const w=textWalker(blk);let started=false,out='',n;
  while((n=w.nextNode())){
    if(!started){if(n!==node)continue;started=true;out+=nv.slice(off)}
    else out+=n.nodeValue;
    if(out.includes('\n')){out=out.split('\n')[0];break}
    if(out.length>=120)break;
  }
  return trunc(out.replace(/\s+/g,' ').trim(),80);
}
function docBodyEl(){const el=paneEls.get('doc');return el&&el.querySelector('.docbody')}
// the text node and offset at nonWs character k of root (k past the end: the end)
/* Where you are in the document, kept as you scroll (as a mark: page and how far down it, or a character), so the
   view can be put back after the pane moves (Columns <-> the canvas's dock: moving an element resets its scroll)
   or is laid out again at another width (the pixels no longer point at the same place). One spot for both views. */
let docSpotT=0;
const docSpotPending=()=>!!docSpotT;
function docSpotStale(){
  if(docView.restoring)return false;
  const el=paneEls.get('doc'),pb=el&&el.querySelector('.pb'),sp=docView.spot;
  if(!pb||!sp||!state.conv||sp.conv!==state.conv.id)return true;
  if(sp.top!=null&&Math.abs(pb.scrollTop-sp.top)>2)return true;
  if(sp.left!=null&&Math.abs(pb.scrollLeft-sp.left)>2)return true;
  return false;
}
function readingSpotX(){
  const el=paneEls.get('doc');if(!el||!docViewReady()||docState.kind!=='pdf')return null;
  const pb=el.querySelector('.pb');
  if(!pb||pb.clientWidth<100||pb.scrollWidth<=pb.clientWidth+1)return null;
  const pr=pb.getBoundingClientRect(),y=pr.top+pb.clientHeight*READ_LINE;
  let pg=null;for(const p of el.querySelectorAll('.dpage')){if(p.getBoundingClientRect().bottom>=y){pg=p;break}}
  pg=pg||el.querySelector('.dpage');if(!pg)return null;
  const r=pg.getBoundingClientRect();if(!r.width)return null;
  const fx=(pr.left+pb.clientWidth/2-r.left)/r.width;
  return Math.round(Math.min(1,Math.max(0,fx))*10000)/10000;
}
function docSpotXNow(){
  const sp=docView.spot;
  if(sp&&state.conv&&sp.conv===state.conv.id&&Number.isFinite(sp.x))return sp.x;
  const dx=state.conv&&state.conv.ui&&state.conv.ui.dx;
  return Number.isFinite(dx)?dx:null;
}
function putDocScrollX(pb,fx){
  if(!pb)return;
  if(fx===null){pb.scrollLeft=0;return}
  if(!Number.isFinite(fx))return;
  if(pb.scrollWidth<=pb.clientWidth+1){pb.scrollLeft=0;return}
  const el=paneEls.get('doc');if(!el)return;
  const pr=pb.getBoundingClientRect(),y=pr.top+pb.clientHeight*READ_LINE;
  let pg=null;for(const p of el.querySelectorAll('.dpage')){if(p.getBoundingClientRect().bottom>=y){pg=p;break}}
  pg=pg||el.querySelector('.dpage');if(!pg)return;
  const r=pg.getBoundingClientRect();if(!r.width)return;
  const dx=(r.left+fx*r.width)-(pr.left+pb.clientWidth/2);
  if(Math.abs(dx)>=0.5)pb.scrollLeft+=dx;
}
function sampleDocSpot(){
  clearTimeout(docSpotT);docSpotT=0;
  const el=paneEls.get('doc'),pb=el&&el.querySelector('.pb');
  if(docView.restoring||!el?.isConnected||!pb?.clientHeight)return;
  const m=readingSpot();
  if(m){
    const x=readingSpotX();
    docView.spot={conv:state.conv&&state.conv.id,m,top:pb.scrollTop,left:pb.scrollLeft,...(Number.isFinite(x)?{x}:{})};
    keepDocSpot(m,x);
  }
}
function noteDocSpot(){
  const el=paneEls.get('doc'),pb=el&&el.querySelector('.pb');
  if(docView.restoring||(pb&&pb.__tw&&Math.abs(pb.clientWidth-pb.__tw)>1))return;
  clearTimeout(docSpotT);docSpotT=setTimeout(sampleDocSpot,150);
}
/* The same spot is kept in this device's layout (ui.dspot, saved with api/layout, never with the conversation), so
   opening the conversation again, here or after a reload, puts the document back where this screen was: resumeDoc.
   Saved a moment after scrolling stops, and at once when the tab is hidden; a layout-only save, so a long
   conversation's content isn't serialized again for it. A device opening it for the first time takes another
   device's layout, spot included (a page and how far down it doesn't depend on the screen). */
let dspotT=0;
function keepDocSpot(m,x){
  const c=state.conv;if(!c||!c.doc||!c.ui)return;
  const sameM=JSON.stringify(c.ui.dspot)===JSON.stringify(m);
  c.ui.dspot=m;
  let sameX=true;
  if(x!==undefined){
    const nextX=Number.isFinite(x)?x:undefined;
    sameX=c.ui.dx===nextX;
    if(nextX!==undefined)c.ui.dx=nextX;else delete c.ui.dx;
  }
  if(sameM&&sameX)return;
  clearTimeout(dspotT);dspotT=setTimeout(()=>{dspotT=0;app.saveLayoutNow()},2000);
}
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')flushDocSpot()});
// the same before another conversation opens: a save later would be of that one's layout
function flushDocSpot(){
  if(docSpotT)sampleDocSpot();
  if(dspotT){clearTimeout(dspotT);dspotT=0;app.saveLayoutNow()}
}
// once per document opened: back to this device's last spot, unless something already moved the view (a jump)
function resumeDoc(){
  if(!docState||docState.resumed)return;
  const el=paneEls.get('doc'),pb=el&&el.querySelector('.pb'),m=state.conv&&state.conv.ui&&state.conv.ui.dspot;
  if(!pb)return;
  if(!Array.isArray(m)||pb.scrollTop>2||pb.scrollLeft>2||!(m[0]==='p'&&m[1]>=1&&m[1]<=(docState.n||0)||m[0]==='o'&&m[1]>=0&&docState.kind!=='pdf')){docState.resumed=true;return}
  if(putDocSpot(m))docState.resumed=true;   // not yet when the pane has no height (hidden): the next build tries again
}
function docSpotNow(){const sp=docView.spot;return sp&&state.conv&&sp.conv===state.conv.id?sp.m:null}
function putDocSpot(m,y,x){
  const el=paneEls.get('doc');if(!m||!el)return false;const pb=el.querySelector('.pb');
  const sp=markSpot(m);if(!sp||!pb.clientHeight)return false;
  clearTimeout(docSpotT);docSpotT=0;
  const gen=(docView.restGen=(docView.restGen||0)+1);
  docView.restoring=true;
  const prevLeft=docView.spot&&state.conv&&docView.spot.conv===state.conv.id?docView.spot.left:0;
  const pbRect=pb.getBoundingClientRect(),elTop=el.getBoundingClientRect().top,r=sp.host.getBoundingClientRect();
  if(m[0]==='o'&&Number.isFinite(y)){
    const maxY=Math.max(pbRect.top+8,pbRect.bottom-Math.min(80,pbRect.height*0.25));
    const targetY=Math.min(maxY,Math.max(pbRect.top+4,elTop+y));
    const dy=r.top+sp.f*r.height-targetY;
    if(Math.abs(dy)>=0.5)pb.scrollTop+=dy;
  }else{
    const dy=r.top+sp.f*r.height-pbRect.top-pb.clientHeight*READ_LINE;
    if(Math.abs(dy)>=0.5)pb.scrollTop+=dy;
  }
  const fx=x!==undefined?x:docSpotXNow();
  if(docState&&docState.kind==='pdf')putDocScrollX(pb,fx);
  else if(prevLeft>1)pb.scrollLeft=prevLeft;
  const keepX=docState&&docState.kind==='pdf'&&pb.scrollWidth>pb.clientWidth+1&&Number.isFinite(fx)?fx:undefined;
  docView.spot={conv:state.conv.id,m,top:pb.scrollTop,left:pb.scrollLeft,...(keepX!==undefined?{x:keepX}:{}),...(Number.isFinite(y)?{y}:{})};
  requestAnimationFrame(()=>requestAnimationFrame(()=>{if(docView.restGen===gen){docView.restoring=false;if(docView.spot&&docView.spot.conv===state.conv?.id){docView.spot.top=pb.scrollTop;docView.spot.left=pb.scrollLeft}}}));
  return true;
}
function keepDocZoom(apply){
  const el=paneEls.get('doc'),pb=el&&el.querySelector('.pb'),b=docBodyEl();
  const spot=el&&el.isConnected&&!el.classList.contains('rail')&&docViewReady()&&pb&&b?app.captureScrollSpot(pb,b):null;
  apply();
  if(!spot)return;
  clearTimeout(docSpotT);docSpotT=0;
  const gen=(docView.restGen=(docView.restGen||0)+1);
  docView.restoring=true;
  app.restoreScrollSpot(pb,spot,1);
  placeMark();updateJump(el);
  const m=readingSpot();if(m){docView.spot={conv:state.conv&&state.conv.id,m};keepDocSpot(m)}
  requestAnimationFrame(()=>requestAnimationFrame(()=>{if(docView.restGen===gen)docView.restoring=false}));
}
// where the reading line is now, as a mark
function readingSpot(){
  const el=paneEls.get('doc');if(!el||!docViewReady())return null;
  const pb=el.querySelector('.pb'),r0=pb.getBoundingClientRect(),y=r0.top+pb.clientHeight*READ_LINE;
  if(docState.kind==='pdf'){
    let best=null;for(const pg of el.querySelectorAll('.dpage')){const r=pg.getBoundingClientRect();if(r.bottom>=y){best=[pg,r];break}}
    if(!best)return null;const [pg,r]=best;
    return ['p',+pg.dataset.page,Math.round(Math.min(1,Math.max(0,(y-r.top)/r.height))*1000)/1000];
  }
  const b=docBodyEl();if(!b)return null;
  // the first line of text at or below the reading line
  const w=textWalker(b);let n;const rg=document.createRange();
  while((n=w.nextNode())){if(!n.nodeValue.trim())continue;rg.selectNodeContents(n);const rs=[...rg.getClientRects()];
    if(rs.some(q=>q.bottom>=y)){
      // which character on it: the first whose box reaches the line
      let off=0;for(let i=0;i<n.nodeValue.length;i++){if(/\s/.test(n.nodeValue[i]))continue;rg.setStart(n,i);rg.setEnd(n,i+1);const q=rg.getBoundingClientRect();if(q.bottom>=y){off=i;break}}
      return ['o',charPos(b,n,off)];
    }}
  return null;
}
// the mark's box: the element it's drawn in and how far down it (a fraction)
function markSpot(m){
  const el=paneEls.get('doc');if(!el)return null;
  if(m[0]==='p'){const pg=el.querySelector(`.dpage[data-page="${m[1]}"]`);return pg?{host:pg,f:Math.min(1,Math.max(0,+m[2]||0))}:null}
  const b=docBodyEl();if(!b)return null;const at=charAt(b,m[1]);if(!at)return {host:b,f:0};
  const rg=document.createRange();rg.setStart(at[0],at[1]);rg.setEnd(at[0],Math.min(at[0].nodeValue.length,at[1]+1));
  const q=rg.getBoundingClientRect(),br=b.getBoundingClientRect();return {host:b,f:br.height?Math.min(1,Math.max(0,(q.top-br.top)/br.height)):0};
}
let markMenuEl=null,markMenuBtn=null,editingMarkId=null;
function closeMarkMenu(){
  if(!markMenuEl||!markMenuEl.classList.contains('open'))return false;
  editingMarkId=null;
  markMenuEl.classList.remove('open');
  if(markMenuBtn){markMenuBtn.classList.remove('open');markMenuBtn.setAttribute('aria-expanded','false')}
  return true;
}
function renderMarkMenuIfOpen(){
  if(markMenuEl&&markMenuEl.classList.contains('open'))renderMarkMenu();
}
function placeMark(){
  const el=paneEls.get('doc');if(!el)return;
  el.querySelectorAll('.dmark').forEach(x=>x.remove());
  const list=docMarks();
  el.classList.toggle('marked',list.length>0);
  const jm=el.querySelector('.jm');
  if(jm){
    jm.removeAttribute('data-tip');
    if(!list.length){
      jm.classList.remove('has-cnt','open');
      jm.innerHTML=ic('mark');
      jm.title='Mark this spot';
      jm.setAttribute('aria-label','Mark this spot');
      jm.setAttribute('aria-expanded','false');
      closeMarkMenu();
    }else{
      jm.classList.add('has-cnt');
      jm.innerHTML=`${ic('mark')}<span class="jm-n">${list.length}</span>`;
      const d0=docMarkDisplay(list[0]);
      const tip=list.length===1
        ?`1 document mark (${d0.title}${d0.pos?` · ${d0.pos}`:''}) · Click to view or add`
        :`${list.length} document marks · Click to view or add`;
      jm.title=tip;
      jm.setAttribute('aria-label',tip);
    }
  }
  if(!list.length||!docViewReady())return;
  for(const m of list){
    const sp=markSpot(m.at);if(!sp)continue;
    const d=document.createElement('div');d.className='dmark';d.dataset.mkid=m.id;d.style.top=(sp.f*100)+'%';
    const info=docMarkDisplay(m);
    const tip=`${info.title}${info.pos?` (${info.pos})`:''} · Drag to move`;
    d.innerHTML=`<button class="rib" type="button" title="${esc(tip)}"><svg viewBox="0 0 14 22" aria-hidden="true"><path d="M0 0h14v22l-7-5-7 5z"/></svg></button><button class="mx" type="button" title="Remove mark" aria-label="Remove mark">×</button>`;
    d.querySelector('.mx').onclick=(e)=>{e.stopPropagation();removeDocMark(m.id)};
    dragMark(d.querySelector('.rib'),m.id);
    sp.host.appendChild(d);
  }
  renderMarkMenuIfOpen();
}
function addDocMark(at,opts={}){
  if(!state.conv||!state.conv.doc||!validDocPos(at))return null;
  const map=ensureDocMarks(state.conv.doc);
  const id=opts.id||rid();
  const auto=opts.auto!==undefined?opts.auto:autoDocMarkLabel(at);
  const pct=at[0]==='o'?textDocPct(at):null;
  const rec={at,created:Date.now()};
  if(auto)rec.auto=auto;
  if(pct!=null)rec.pct=pct;
  if(opts.label)rec.label=opts.label;
  map[id]=rec;
  placeMark();invalidate('map');save();
  if(!opts.quiet){
    const info=docMarkDisplay({id,...rec});
    toast(info.pos?`Marked “${trunc(info.title,48)}” (${info.pos}).`:`Marked ${info.title}.`);
  }
  return id;
}
function moveDocMark(id,at){
  if(!state.conv||!state.conv.doc||!validDocPos(at))return;
  const map=ensureDocMarks(state.conv.doc);
  const rec=map&&map[id];if(!rec)return;
  rec.at=at;
  if(at[0]==='o'){const p=textDocPct(at);if(p!=null)rec.pct=p;else delete rec.pct}else delete rec.pct;
  if(!rec.label){
    const auto=autoDocMarkLabel(at);
    if(auto)rec.auto=auto;else delete rec.auto;
  }
  placeMark();invalidate('map');save();
}
function renameDocMark(id,nextLabel){
  if(!state.conv||!state.conv.doc)return;
  const map=ensureDocMarks(state.conv.doc);
  const rec=map&&map[id];if(!rec)return;
  const clean=String(nextLabel||'').trim();
  if(clean){
    rec.label=clean;
  }else{
    delete rec.label;
    const auto=autoDocMarkLabel(rec.at);
    if(auto)rec.auto=auto;
  }
  placeMark();invalidate('map');save();
}
function removeDocMark(id,opts={}){
  if(!state.conv||!state.conv.doc)return;
  const conv0=state.conv;
  const map=ensureDocMarks(conv0.doc);
  const rec=map&&map[id];if(!rec)return;
  const snap=JSON.parse(JSON.stringify(rec));
  delete map[id];
  if(!Object.keys(map).length)delete conv0.doc.marks;
  if(editingMarkId===id)editingMarkId=null;
  placeMark();
  if(!docMarks().length)closeMarkMenu();
  invalidate('map');save();
  if(!opts.quiet){
    toast('Mark removed.',{label:'Undo',fn:()=>{
      if(state.conv!==conv0||!conv0.doc)return;
      const m=ensureDocMarks(conv0.doc);
      if(m[id])return;
      m[id]=snap;
      placeMark();invalidate('map');save();
    }});
  }
}
async function goToMark(id){
  const list=docMarks();if(!list.length)return;
  const target=(id&&list.find(x=>x.id===id))||list[0];
  openDocPane();await docReady();
  const el=paneEls.get('doc');if(!el)return;const pb=el.querySelector('.pb');
  const d=el.querySelector(`.dmark[data-mkid="${CSS.escape(target.id)}"]`)||el.querySelector('.dmark');if(!d)return;
  rememberSpot(el);
  pb.scrollTop+=d.getBoundingClientRect().top-pb.getBoundingClientRect().top-pb.clientHeight*READ_LINE;
  d.classList.remove('flash');void d.offsetWidth;d.classList.add('flash');
}
function positionMarkMenu(force){
  if(!markMenuEl||(!force&&!markMenuEl.classList.contains('open'))||!markMenuBtn)return;
  const r=markMenuBtn.getBoundingClientRect();
  const w=Math.min(340,Math.max(260,innerWidth-16));
  markMenuEl.style.width=w+'px';
  markMenuEl.style.left=Math.max(8,Math.min(innerWidth-w-8,r.left-w-8))+'px';
  const bottom=Math.max(8,innerHeight-r.bottom);
  const maxH=Math.max(150,Math.min(440,innerHeight-bottom-12));
  markMenuEl.style.top='';
  markMenuEl.style.bottom=bottom+'px';
  markMenuEl.style.maxHeight=maxH+'px';
}
function renderMarkMenu(){
  if(!markMenuEl)return;
  const list=docMarks();
  if(!list.length){closeMarkMenu();return}
  const h=readingSpot();
  const atSame=!!(h&&list.some(m=>sameDocSpot(m.at,h)));
  const addTip=!h?'Scroll into the document first':atSame?'Already marked here':`Add a mark at ${markPosLabel(h,textDocPct(h))}`;
  const head=`<div class="mkp-head"><span class="mkp-title">${ic('mark')}<span>Marks</span><small>${list.length}</small></span><button type="button" class="dm-add" data-mk="add"${!h||atSame?' disabled':''} title="${esc(addTip)}">${ic('plus')}<span>${atSame?'Marked here':'Mark here'}</span></button></div>`;
  const rows=list.map(m=>{
    const d=docMarkDisplay(m);
    if(editingMarkId===m.id){
      return `<div class="mkp-row editing" data-mkid="${esc(m.id)}">`
        +`<form class="dm-ren" data-mkform="${esc(m.id)}"><input type="text" class="dm-ren-in" value="${esc(m.label||m.auto||'')}" placeholder="Leave blank for auto" aria-label="Mark name">${d.pos?`<span class="mkp-sub">${esc(d.pos)}</span>`:''}</form>`
        +`<button type="button" class="mkp-x dm-ren-ok" data-mk="save" aria-label="Save name" title="Save">${ic('check')}</button>`
        +`</div>`;
    }
    return `<div class="mkp-row" data-mkid="${esc(m.id)}">`
      +`<button type="button" class="mkp-go" role="menuitem" data-mk="go"><span class="mkp-ico">${ic('mark')}</span><span class="mkp-txt"><span class="mkp-lbl">${esc(d.title)}</span>${d.pos?`<span class="mkp-sub">${esc(d.pos)}</span>`:''}</span></button>`
      +`<button type="button" class="mkp-edit" data-mk="edit" aria-label="Rename mark" title="Rename mark">${ic('edit')}</button>`
      +`<button type="button" class="mkp-x" data-mk="rm" aria-label="Remove mark" title="Remove mark">${ic('x')}</button>`
      +`</div>`;
  }).join('');
  markMenuEl.innerHTML=head+`<div class="mkp-list">${rows}</div>`;
  if(editingMarkId){
    const inp=markMenuEl.querySelector('.dm-ren-in');
    const okBtn=markMenuEl.querySelector('.dm-ren-ok');
    if(okBtn)okBtn.addEventListener('pointerdown',e=>e.preventDefault());
    if(inp){
      let done=false;
      const finish=(commit)=>{
        if(done)return;done=true;
        const id=editingMarkId,val=inp.value;
        editingMarkId=null;
        if(commit)renameDocMark(id,val);
        else renderMarkMenu();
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
    }
  }
  positionMarkMenu(true);
}
function ensureMarkMenu(){
  if(markMenuEl)return markMenuEl;
  markMenuEl=document.createElement('div');
  markMenuEl.id='markMenu';
  markMenuEl.className='marks-pop doc-marks-pop';
  markMenuEl.setAttribute('role','menu');
  markMenuEl.setAttribute('aria-label','Document marks');
  document.body.appendChild(markMenuEl);
  document.addEventListener('pointerdown',e=>{
    if(markMenuEl.classList.contains('open')&&!markMenuEl.contains(e.target)&&!e.target.closest('[data-act=jmark]'))closeMarkMenu();
  },true);
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&markMenuEl.classList.contains('open')&&!editingMarkId){
      e.preventDefault();e.stopPropagation();closeMarkMenu();
    }
  },true);
  addEventListener('resize',()=>positionMarkMenu());
  markMenuEl.addEventListener('click',e=>{
    const btn=e.target.closest('[data-mk]');if(!btn)return;
    e.stopPropagation();
    const act=btn.dataset.mk;
    if(act==='add'){
      const h=readingSpot();
      if(h){
        const newId=addDocMark(h);
        const el=paneEls.get('doc'),d=newId&&el&&el.querySelector(`.dmark[data-mkid="${CSS.escape(newId)}"]`);
        if(d){d.classList.remove('flash');void d.offsetWidth;d.classList.add('flash')}
      }
      return;
    }
    const row=btn.closest('.mkp-row[data-mkid]');if(!row)return;
    const id=row.dataset.mkid;
    if(act==='go'){closeMarkMenu();goToMark(id)}
    else if(act==='edit'){editingMarkId=id;renderMarkMenu()}
    else if(act==='save'){
      const inp=row.querySelector('.dm-ren-in');
      const val=inp?inp.value:'';
      editingMarkId=null;
      renameDocMark(id,val);
    }
    else if(act==='rm'){removeDocMark(id)}
  });
  return markMenuEl;
}
// the corner button: no marks yet -> mark here (1 click); otherwise open the document marks popover
function markButton(btn){
  if(!docViewReady())return;
  const list=docMarks();
  if(!list.length){const h=readingSpot();if(h)addDocMark(h);return}
  if(markMenuEl&&markMenuEl.classList.contains('open')){closeMarkMenu();return}
  const menu=ensureMarkMenu();
  markMenuBtn=btn;
  editingMarkId=null;
  btn.classList.add('open');
  btn.setAttribute('aria-expanded','true');
  renderMarkMenu();
  menu.classList.add('open');
  if(!matchMedia('(hover: none)').matches){
    const first=menu.querySelector('.mkp-go');
    if(first)first.focus({preventScroll:true});
  }
}
// drag a ribbon to move its mark (to another page too)
function dragMark(rib,id){
  rib.addEventListener('pointerdown',e=>{
    if(e.button)return;e.preventDefault();e.stopPropagation();
    // listened for on the window: the ribbon moves to another page's element as it goes, which would end a pointer capture
    const el=paneEls.get('doc'),d=rib.closest('.dmark');d.classList.add('drag');let moved=null;
    const at=(y)=>{
      if(docState.kind==='pdf'){for(const pg of el.querySelectorAll('.dpage')){const r=pg.getBoundingClientRect();if(y<=r.bottom+7)return {host:pg,f:Math.min(1,Math.max(0,(y-r.top)/r.height)),m:['p',+pg.dataset.page,Math.round(Math.min(1,Math.max(0,(y-r.top)/r.height))*1000)/1000]}}return null}
      const b=docBodyEl(),r=b.getBoundingClientRect();return {host:b,f:Math.min(1,Math.max(0,(y-r.top)/r.height)),y};
    };
    const mv=(ev)=>{const t=at(ev.clientY);if(!t)return;moved=t;if(d.parentNode!==t.host)t.host.appendChild(d);d.style.top=(t.f*100)+'%'};
    const up=()=>{removeEventListener('pointermove',mv);removeEventListener('pointerup',up);removeEventListener('pointercancel',up);d.classList.remove('drag');
      if(!moved)return;
      if(moved.m)moveDocMark(id,moved.m);
      else{   // a text document: the character nearest the line it was dropped on
        const pb=el.querySelector('.pb'),off=READ_LINE*pb.clientHeight,keep=pb.scrollTop;
        pb.scrollTop+=moved.y-(pb.getBoundingClientRect().top+off);   // put the drop line on the reading line, measure, put it back
        const n=readingSpot();pb.scrollTop=keep;if(n)moveDocMark(id,n);else placeMark();
      }};
    addEventListener('pointermove',mv);addEventListener('pointerup',up);addEventListener('pointercancel',up);
  });
}
// opening a document with a single mark that's out of view: offer to go back to it (once per visit; quiet with 2+ marks)
function offerMark(){
  const list=docMarks();if(list.length!==1||!docViewReady()||docState.markOffered)return;docState.markOffered=true;
  const m=list[0];
  const el=paneEls.get('doc'),d=el&&el.querySelector(`.dmark[data-mkid="${CSS.escape(m.id)}"]`);if(!d)return;
  const pb=el.querySelector('.pb'),r=d.getBoundingClientRect(),pr=pb.getBoundingClientRect();
  if(r.top>pr.top&&r.top<pr.bottom)return;   // already in view
  if(m.at[0]==='p'&&docView.current===m.at[1])return;   // already on the mark's page
  const info=docMarkDisplay(m);
  const msg=info.pos?`You left a mark: “${trunc(info.title,44)}” (${info.pos}).`:`You left a mark at ${info.title}.`;
  toast(msg,{label:'Go back to it',fn:()=>goToMark(m.id)});
}
function isDocPaneVisible(){
  const el=paneEls.get('doc'),pb=el&&el.querySelector('.pb');
  return !!(el&&el.isConnected&&!el.classList.contains('rail')&&pb&&pb.clientWidth>=100&&pb.clientHeight>0);
}
function isThreadPaneVisible(tid){
  const el=paneEls.get(tid),pb=el&&el.querySelector('.pb');
  return !!(state.conv&&state.conv.ui.open.includes(tid)&&!isCollapsed(tid)&&el&&el.isConnected&&!el.classList.contains('rail')&&pb&&pb.clientWidth>=100&&pb.clientHeight>0);
}
// Ensure a PDF pane's page boxes exist and match its live width before a citation/anchor jump scrolls or
// renders a target page (otherwise docView.ro would build/rescale later, cancel the scroll, or swap .textLayer).
async function ensurePdfReadyForJump(el){
  const wrap=el&&el.querySelector('.docwrap'),pb=el&&el.querySelector('.pb');
  if(!wrap||!pb||!docState||docState.kind!=='pdf')return false;
  if(docView.built)await docView.built;
  const needsBuild=docView.stale||!wrap.querySelector('.dpage')||docView.laid!==docState
    ||(pb.clientWidth>=100&&Math.abs(pb.clientWidth-docView.width)>=2);
  if(needsBuild){
    await buildPdfPages(el,wrap,{noRestoreSpot:true,skipSharpen:true});
    return true;
  }
  return false;
}
async function goToPage(n,quote){
  const wasOpen=isDocPaneVisible();
  openDocPane();
  const el0=paneEls.get('doc');
  if(el0){docView.restGen=(docView.restGen||0)+1;docView.restoring=false;app.markJumping(el0,1500)}
  await docReady();if(!docState||!docState.loaded)return;
  const el=paneEls.get('doc');if(!el)return;
  if(docState.kind!=='pdf'){
    if(quote||n>0){return goToDocPart(n||0,quote||'',{wasOpen})}
    revealPane('doc');return;
  }
  docState.resumed=true;
  n=Math.min(Math.max(1,n),docState.n);
  const rebuilt=await ensurePdfReadyForJump(el);
  if(!el.isConnected)return;
  rememberSpot(el);
  if(quote){
    if(app.recordVisit)app.recordVisit({tid:'doc',page:n,sub:`p. ${n}`});
    await scrollDocToPage(n,false);
    const cur=docView.rendered.get(n);
    await renderPdfPage(n,!!(cur&&cur.scale!==docView.scale));
    revealPane('doc');
    const pg=el.querySelector(`.dpage[data-page="${n}"]`),pb=el.querySelector('.pb');
    const ok=!!(pg&&showQuote(pg,pb,quote,1,{exact:true,unique:true,sticky:true,at:READ_LINE,instant:!wasOpen}));
    if(rebuilt)sharpenPdf();
    if(ok)return;
    await scrollDocToPage(n,true);
    toast(pdfPageHasNoText(n)?`Jumped to p. ${n} — this page has no text layer to highlight.`:`Couldn’t locate that exact quote on p. ${n}.`);
    return;
  }
  await scrollDocToPage(n);
  if(rebuilt)sharpenPdf();
  revealPane('doc');
}
function safeHttpUrl(u){
  if(typeof u!=='string')return '';
  const s=u.trim();
  return /^https?:\/\//i.test(s)?s:'';
}
function headingInfo(h){
  let url='';
  const clone=h.cloneNode(true);
  for(const a of [...clone.querySelectorAll('a[href]')]){
    const tx=a.textContent.trim();
    if(!url&&(tx==='#'||tx==='¶'||!tx))url=safeHttpUrl(a.getAttribute('href'));
    if(tx==='#'||tx==='¶')a.remove();
  }
  return {title:clone.textContent.replace(/\s+/g,' ').trim(),url};
}
function collectDocSections(body){
  const hs=[...body.querySelectorAll('h1,h2,h3,h4,h5,h6')];
  if(!hs.length)return [];
  const skipFirstH1=hs.length>1&&hs[0].tagName==='H1'&&hs.slice(1).every(h=>h.tagName!=='H1');
  let num=0;
  return hs.map((el,i)=>{
    const {title,url}=headingInfo(el);
    return {el,num:skipFirstH1&&i===0?0:++num,title,url};
  });
}
function partBounds(body,part){
  const parts=body?.__parts;
  const start=parts?.[part-1]?.target;
  if(!start?.isConnected)return null;
  let end=null;
  for(let i=part;i<parts.length;i++){
    const t=parts[i]?.target;
    if(t?.isConnected&&t!==start){end=t;break}
  }
  return [start,end];
}
function sectionForNode(sections,node){
  if(!sections?.length||!node)return null;
  let found=null;
  for(const sec of sections){
    if(sec.el===node||(sec.el.compareDocumentPosition(node)&Node.DOCUMENT_POSITION_FOLLOWING))found=sec;
    else break;
  }
  return found;
}
function resolveDocCite(part,cite){
  const doc=docState?.key===state.conv?.id?docState:null;
  const body=paneEls.get('doc')?.querySelector('.docbody');
  const sections=body?.__sections||doc?.sections||[];
  let node=null;
  if(body&&cite){
    const bounds=part?partBounds(body,part):null;
    const r=(bounds&&matchQuote(body,cite,{exact:true,unique:true,within:bounds}))
      ||matchQuote(body,cite,{exact:true,unique:true});
    if(r)node=r.startContainer;
  }
  if(!node&&body&&part)node=body.__parts?.[part-1]?.target||null;
  const sec=node?sectionForNode(sections,node):null;
  const partInfo=part?doc?.partLabels?.[part-1]:null;
  const preview=!cite&&part?(partInfo?.preview||(doc?.pages?.[part-1]&&plain(doc.pages[part-1].trimStart().split('\n',1)[0]))):'';
  const docUrl=safeHttpUrl(state.conv?.doc?.source);
  if(sec){
    if(sec.num>0)return {label:`§ ${sec.num}`,loc:sec.title?`§ ${sec.num} · ${sec.title}`:`§ ${sec.num}`,url:sec.url||docUrl,quote:cite||'',preview:preview||''};
    return {label:'doc',loc:sec.title||state.conv?.doc?.name||'Document',url:sec.url||docUrl,quote:cite||'',preview:preview||''};
  }
  if(part){
    const heading=partInfo?.heading||'';
    return {label:`§ ${part}`,loc:heading?`§ ${part} · ${heading}`:`Part ${part}`,url:docUrl,quote:cite||'',preview:preview||''};
  }
  return {label:'doc',loc:state.conv?.doc?.name||'Document',url:docUrl,quote:cite||'',preview:''};
}
async function goToDocPart(part,quote,opts={}){
  const wasOpen=opts.wasOpen!==undefined?opts.wasOpen:isDocPaneVisible();
  openDocPane();
  const el0=paneEls.get('doc');
  if(el0){docView.restGen=(docView.restGen||0)+1;docView.restoring=false;app.markJumping(el0,1500)}
  await docReady();if(!docState||!docState.loaded)return;
  const el=paneEls.get('doc');if(!el)return;
  docState.resumed=true;
  if(!el.querySelector('.docbody'))renderDocPane(true);
  revealPane('doc');
  const body=el.querySelector('.docbody'),pb=el.querySelector('.pb');if(!body||!pb)return;
  rememberSpot(el);
  const scale=screenScale(body),instant=!wasOpen;
  if(quote&&part){
    const bounds=partBounds(body,part);
    if(bounds&&showQuote(body,pb,quote,scale,{exact:true,unique:true,sticky:true,at:READ_LINE,within:bounds,instant}))return;
  }
  if(quote&&showQuote(body,pb,quote,scale,{exact:true,unique:true,sticky:true,at:READ_LINE,instant}))return;
  const target=body.__parts?.[part-1]?.target;
  if(target?.isConnected){
    app.jumpScrollBy(pb,{top:(target.getBoundingClientRect().top-pb.getBoundingClientRect().top)/scale-pb.clientHeight*READ_LINE,behavior:instant?'instant':'smooth'});
  }else toast('Couldn’t locate this passage in the document.');
}
function resolveQuoteHit(fromMid,quote){
  if(!state.conv||!quote)return null;
  const ws=quoteWords(quote);if(ws.length<2)return null;
  const re=quoteRe(ws);
  const matches=(raw)=>{
    const s=stripCiteQuotes(String(raw||''));
    return re.test(s.toLowerCase())||re.test(plain(s).toLowerCase());
  };
  const from=fromMid?state.conv.msgs[fromMid]:null;
  if(from){
    // 1. Check ancestor CLIP branch origin card(s), nearest first, so quoting a clipped item jumps to the clip itself.
    let cur=state.conv.threads?.[from.thread],hops=0;
    while(cur&&hops++<500){
      if(cur.anchorMsg==='CLIP'&&cur.anchorText&&matches(cur.anchorText)){
        return {
          kind:'clip',
          thread:cur.id,
          title:cur.anchorTitle||cur.title||'Clipped item',
          url:safeHttpUrl(cur.anchorUrl),
        };
      }
      cur=cur.parent?state.conv.threads?.[cur.parent]:null;
    }
    // 2. Walk prior messages on this thread's path (most recent first): user, takeaway note, or assistant reply.
    const prior=[];let stop=false;
    ThreadOps.walk(state.conv,from.thread,m=>{if(stop)return;if(m.id===fromMid){stop=true;return}prior.push(m)});
    for(const m of [...prior].reverse()){
      if(m.role!=='assistant'&&m.role!=='user'&&m.role!=='note')continue;
      if(matches(m.content))return {kind:m.role,msg:m,thread:m.thread};
    }
  }
  // 3. Fallback to the conversation's document (handles promoted CLIP / extracted-doc conversations without mutating replies).
  if(state.conv.doc&&docState?.key===state.conv.id&&docState.loaded&&Array.isArray(docState.pages)){
    const pdf=docState.kind==='pdf';
    if(!pdf){
      const body=docBodyEl();
      if(body){
        const r=matchQuote(body,quote,{exact:true,unique:true})||matchQuote(body,quote,{exact:true});
        if(r){
          const parts=body.__parts||[];
          let partNum=1;
          for(let i=0;i<parts.length;i++){
            const bounds=partBounds(body,i+1);
            if(bounds&&matchQuote(body,quote,{exact:true,within:bounds})){partNum=i+1;break}
          }
          return {kind:'doc',pdf:false,part:partNum};
        }
      }
    }
    for(let i=0;i<docState.pages.length;i++){
      if(matches(docState.pages[i])){
        return pdf?{kind:'doc',pdf:true,page:i+1}:{kind:'doc',pdf:false,part:i+1};
      }
    }
  }
  return null;
}
function findEarlierHit(fromMid,quote){
  const h=resolveQuoteHit(fromMid,quote);
  return h&&h.msg?h.msg:null;
}
function labelQuoteLink(link,fromMidOpt){
  if(!link||!link.dataset.earlier)return;
  const fromMid=fromMidOpt||link.closest('.msg')?.dataset.mid||'';
  if(!fromMid)return;
  const cite=link.dataset.cite||'';
  const hit=resolveQuoteHit(fromMid,cite);
  if(!hit)return;
  let label='',qsrc='';
  if(hit.kind==='clip'){label='clip';qsrc='clip'}
  else if(hit.kind==='user'){label='you';qsrc='user'}
  else if(hit.kind==='note'){label='takeaway';qsrc='note'}
  else if(hit.kind==='assistant'){label='earlier';qsrc='assistant'}
  else if(hit.kind==='doc'){
    qsrc='doc';
    if(hit.pdf){label=`p. ${hit.page}`}
    else{label=resolveDocCite(0,cite).label||'doc'}
  }
  if(label){
    link.dataset.label=label;
    link.dataset.qsrc=qsrc;
    const info=citeInfo(link,fromMid);
    if(info)link.setAttribute('aria-label',`${info.loc}: “${cite}”`);
  }
}
function goToEarlier(fromMid,quote){
  if(!state.conv||!quote)return;
  const from=state.conv.msgs[fromMid];if(!from)return;
  const hit=resolveQuoteHit(fromMid,quote);
  if(!hit){toast('Couldn’t find that quoted passage.');return}
  if(hit.kind==='doc'){
    if(hit.pdf)goToPage(hit.page,quote);
    else goToDocPart(hit.part||0,quote);
    return;
  }
  const same=hit.thread===from.thread;
  if(app.recordVisit)app.recordVisit(hit.msg?{tid:hit.thread,mid:hit.msg.id}:{tid:hit.thread});
  const highlightIn=(body,scroller,scale,instant)=>!!(body&&(
    showQuote(body,scroller,quote,scale,{exact:true,sticky:true,at:READ_LINE,instant})||
    showQuote(body,scroller,quote,scale,{exact:false,sticky:true,at:READ_LINE,instant})
  ));
  if(state.conv.ui.view==='canvas'){markBack();
    focusCard(hit.thread,hit.msg?.id);
    setTimeout(()=>{const n=$('#cv').querySelector(`.cnode[data-ctid="${qid(hit.thread)}"]`);if(!n)return;
      const target=hit.kind==='clip'
        ?(n.querySelector('.origin .oq')||n.querySelector('.cq'))
        :n.querySelector(`.cfull .msg[data-mid="${qid(hit.msg.id)}"] .body`);
      const scroller=n.querySelector('.cfull')||n;
      highlightIn(target,scroller,contentScale(n),false)},350);
    return;
  }
  // In another thread (a parent's): show it there and leave the thread you're reading where it is; the top bar's
  // Back puts the panes back. In the same thread: scroll up to it, with a pill in the pane to go back down.
  const wasOpen=isThreadPaneVisible(hit.thread);
  if(!same)markBack();
  openThread(hit.thread);   // opens it, or expands it if it's a strip, and brings it into view
  const pe0=paneEls.get(hit.thread);
  if(pe0){if(pe0.__stopHold)pe0.__stopHold(true);pe0.__restGen=(pe0.__restGen||0)+1;pe0.__restoring=false;app.markJumping(pe0,1500)}
  requestAnimationFrame(()=>{
    const pe=paneEls.get(hit.thread);if(!pe)return;
    if(pe.__stopHold)pe.__stopHold(true);
    pe.__restGen=(pe.__restGen||0)+1;pe.__restoring=false;
    rememberSpot(pe,same);
    const pb=pe.querySelector('.pb');
    if(hit.kind==='clip'){
      const orig=pe.querySelector('.origin');
      if(orig&&orig.__expandOrigin)orig.__expandOrigin();
      const oq=orig&&orig.querySelector('.oq');
      if(highlightIn(oq,pb,oq?screenScale(oq):1,!wasOpen))return;
      if(orig)app.jumpScrollBy(pb,{top:Math.max(0,pb.scrollTop+(orig.getBoundingClientRect().top-pb.getBoundingClientRect().top)-16),behavior:wasOpen?'smooth':'instant'});
      return;
    }
    const b=pe.querySelector(`.msg[data-mid="${qid(hit.msg.id)}"] .body`);
    if(highlightIn(b,pb,b?screenScale(b):1,!wasOpen))return;
    revealMsg(hit.thread,hit.msg.id,{instant:!wasOpen});
  });
}
async function revealDocAnchor(t,quiet,opts={}){
  const keepPane=!!opts.keepPane;
  if(t.anchorShot&&!t.anchorBox&&!t.anchorRange&&!t.anchorAt&&!t.anchorRegion&&!t.anchorImg){
    if(!quiet&&!keepPane)app.toast('This snip was saved without a document location.');
    return;
  }
  const wasOpen=isDocPaneVisible();
  if(!keepPane){
    openDocPane();
    const el0=paneEls.get('doc');
    if(el0){docView.restGen=(docView.restGen||0)+1;docView.restoring=false;app.markJumping(el0,1500)}
  }
  await docReady();if(!docState||!docState.loaded)return;
  const el=paneEls.get('doc');if(!el||!el.isConnected||(keepPane&&isCollapsed('doc')))return;
  const pb=el.querySelector('.pb');
  const findAnchor=()=>el.querySelector('.docbody')?.__branchStarts?.get(t.id)||el.querySelector(`.anchor[data-tid="${t.id}"]`)||el.querySelector(`.dregion[data-tid="${t.id}"]`)||el.querySelector(`sup.fn[data-tid="${t.id}"]`)||el.querySelector(`.dpage[data-page="${t.anchorPage+1}"]`);
  const inView=(a)=>{const ar=a.getBoundingClientRect(),br=pb.getBoundingClientRect();return ar.top>=br.top&&Math.min(ar.bottom,ar.top+br.height*0.7)<=br.bottom};
  const flash=(a)=>{
    if(t.anchorImg&&isWholePage(t.anchorImg)){const w=a.closest('.dimg');if(w){w.classList.remove('flash');void w.offsetWidth;w.classList.add('flash')}}
    el.querySelectorAll(`.anchor[data-tid="${t.id}"],.dregion[data-tid="${t.id}"]`).forEach(s=>{s.classList.remove('flash');void s.offsetWidth;s.classList.add('flash')});
  };
  if(keepPane&&docState.kind==='pdf'){
    const curA=el.querySelector(`.anchor[data-tid="${t.id}"]`)||el.querySelector(`.dregion[data-tid="${t.id}"]`)||el.querySelector(`sup.fn[data-tid="${t.id}"]`);
    if(curA&&inView(curA)){flash(curA);setTimeout(()=>invalidate('wires'),450);return}
  }
  if(!keepPane&&!quiet)rememberSpot(el);
  let rebuilt=false;
  if(docState.kind==='pdf'){
    if(keepPane&&!quiet)rememberSpot(el);
    rebuilt=await ensurePdfReadyForJump(el);
    await scrollDocToPage(t.anchorPage+1,false);
    const cur=docView.rendered.get(t.anchorPage+1);
    await renderPdfPage(t.anchorPage+1,!!(cur&&cur.scale!==docView.scale));
  }
  requestAnimationFrame(()=>{
    const a=findAnchor();if(!a){if(rebuilt)sharpenPdf();return}
    if(!keepPane||!inView(a)){
      if(keepPane&&!quiet&&docState.kind!=='pdf')rememberSpot(el);
      app.jumpScrollBy(pb,{top:a.getBoundingClientRect().top-pb.getBoundingClientRect().top-pb.clientHeight/3,behavior:wasOpen?'smooth':'instant'});
    }
    if(rebuilt)sharpenPdf();
    if(!keepPane)revealPane('doc');
    flash(a);
    setTimeout(() => invalidate('wires'),450);
  });
}
function labelPartLink(link){
  const {part,doccite,cite}=link.dataset;
  if(!part&&!doccite)return;
  const info=resolveDocCite(+(part||0),cite||'');
  if(!info.label)return;
  // CSS supplies the visible label; stored message selections still count "[part N]" / "[doc]".
  link.dataset.label=info.label;
  const aria=cite?`${info.loc}: “${cite}”`:(info.preview?`${info.loc} · ${info.preview}`:info.loc);
  link.removeAttribute('title');link.setAttribute('aria-label',aria);
}
function citeInfo(link,fromMidOpt){
  if(!link)return null;
  const {part,doccite,page,earlier,cite}=link.dataset;
  if(earlier){
    const fromMid=fromMidOpt||link.closest('.msg')?.dataset.mid||'';
    const from=fromMid?state.conv?.msgs?.[fromMid]:null;
    const hit=fromMid?resolveQuoteHit(fromMid,cite||''):null;
    if(hit?.kind==='doc'){
      if(hit.pdf){
        const n=hit.page,doc=docState?.key===state.conv?.id?docState:null;
        let sec='';
        if(doc?.outline?.length){for(const item of doc.outline){if(item.page&&item.page<=n)sec=item.title;else if(item.page>n)break}}
        return {loc:sec?`p. ${n} · ${sec}`:`p. ${n}`,quote:cite||'',url:safeHttpUrl(state.conv?.doc?.source),preview:''};
      }
      return resolveDocCite(0,cite||'');
    }
    if(hit?.kind==='clip'){
      return {loc:`Clipped · ${hit.title}`,quote:cite||'',url:hit.url||'',preview:''};
    }
    const th=hit&&state.conv?.threads?.[hit.thread];
    const sameThread=!!(from&&hit&&hit.thread===from.thread);
    let loc='Quoted passage';
    if(hit?.kind==='user'){
      loc=sameThread?'Your message':(hit.thread==='main'?'Your message in Main thread':`Your message in ${th?.title||'earlier branch'}`);
    }else if(hit?.kind==='note'){
      const srcT=hit.msg?.fromThread&&state.conv?.threads?.[hit.msg.fromThread];
      loc=srcT?`Takeaway from ${srcT.title}`:(hit.thread==='main'?'Takeaway in Main thread':`Takeaway in ${th?.title||'earlier branch'}`);
    }else if(hit?.kind==='assistant'){
      loc=hit.thread==='main'?'Earlier in Main thread':`Earlier in ${th?.title||'earlier branch'}`;
    }
    return {loc,quote:cite||'',url:'',preview:''};
  }
  if(part||doccite)return resolveDocCite(+(part||0),cite||'');
  if(page){
    const n=+page,doc=docState?.key===state.conv?.id?docState:null;
    let sec='';
    if(doc?.outline?.length){
      for(const item of doc.outline){if(item.page&&item.page<=n)sec=item.title;else if(item.page>n)break}
    }
    return {loc:sec?`p. ${n} · ${sec}`:`p. ${n}`,quote:cite||'',url:safeHttpUrl(state.conv?.doc?.source),preview:''};
  }
  return null;
}
function linkPages(root,opts){
  // [p. 4], [p. 4 "exact phrase"], [p. 20–22], lists ([p. 2, 7], [p. 33 "…", p. 34]), [part 4 "exact phrase"], [doc "…"], [quote "…"], and [earlier "…"]
  const hasDoc=opts&&'doc' in opts;
  const citeOpts={allowPdf:!hasDoc||!!(opts.doc&&opts.doc.kind==='pdf'),allowPart:!hasDoc||!!(opts.doc&&opts.doc.kind!=='pdf')};
  const fromMid=root&&root.closest?root.closest('.msg')?.dataset.mid||'':'';
  const w=document.createTreeWalker(root,NodeFilter.SHOW_TEXT,{acceptNode:n=>n.parentElement&&n.parentElement.closest('pre,code,.math,svg,a,mjx-container')?NodeFilter.FILTER_REJECT:NodeFilter.FILTER_ACCEPT});
  const hits=[];let n;while((n=w.nextNode())){const cs=findCitations(n.nodeValue,citeOpts);if(cs.length)hits.push([n,cs])}
  for(const [node,cites] of hits){
    const s=node.nodeValue,frag=document.createDocumentFragment();let last=0;
    const mk=(text,attrs,aria)=>{const a=document.createElement('a');a.className='pref';for(const [k,v] of Object.entries(attrs))a.dataset[k]=v;a.textContent=text;a.setAttribute('aria-label',aria);if(attrs.part||attrs.doccite)labelPartLink(a);else if(attrs.earlier)labelQuoteLink(a,fromMid);return a};
    for(const c of cites){
      frag.append(s.slice(last,c.start));
      if(c.kind==='earlier'||c.kind==='quote'){
        const quote=c.items[0].quote;
        const lbl=c.kind==='quote'?'[quote]':'[earlier]';
        frag.append(mk(lbl,{earlier:'1',...(c.kind==='quote'?{quote:'1'}:{}),cite:quote},`Show the quoted passage “${quote}”`));
      }else if(c.kind==='doc'){
        const quote=c.items[0].quote;
        frag.append(mk('[doc]',{doccite:'1',cite:quote},`Show “${quote}” in the document`));
      }else if(c.kind==='part'){
        c.items.forEach((x,i)=>{
          if(i)frag.append(s.slice(c.items[i-1].end,x.at));
          const label=(i===0?s.slice(c.start,x.at):'')+s.slice(x.at,x.headEnd)+(i===c.items.length-1?s.slice(x.end,c.end).trimStart():'');
          const attrs=x.quote?{part:x.num,cite:x.quote}:{part:x.num};
          const aria=x.quote?`Show “${x.quote}” in part ${x.num}`:`Show part ${x.num} in the document`;
          frag.append(mk(label,attrs,aria));
        });
      }else{
        c.items.forEach((x,i)=>{
          if(i)frag.append(s.slice(c.items[i-1].end,x.at));
          const label=(i===0?s.slice(c.start,x.at):'')+s.slice(x.at,x.headEnd)+(i===c.items.length-1?s.slice(x.end,c.end).trimStart():'');
          const attrs=x.quote?{page:x.num,cite:x.quote}:{page:x.num};
          const aria=x.quote?`Show “${x.quote}” on page ${x.num}`:`Show page ${x.num} in the document`;
          frag.append(mk(label,attrs,aria));
        });
      }
      last=c.end;
    }
    frag.append(s.slice(last));node.replaceWith(frag);
  }
  linkFolderRefs(root);
}
const FREF_RE=/^#ref=c\/([^/?#]+)(?:\/p\/(\d+)|\/w\/([^/?#]+)|\/t\/([^/?#]+)(?:\/m\/([^/?#]+))?)?(?:\?q=([^#]*))?$/;
function linkFolderRefs(root){
  const dec=(s)=>{try{return decodeURIComponent(s||'')}catch(e){return s||''}};
  if(root.classList&&root.classList.contains('wk-md'))return;
  for(const a of [...root.querySelectorAll('a[href^="#ref="]')]){
    const m=FREF_RE.exec(a.getAttribute('href')||'');
    if(!m){a.replaceWith(document.createTextNode(a.textContent));continue}
    const cid=dec(m[1]),p=m[2]?+m[2]:0,wiki=dec(m[3]),tid=dec(m[4]),mid=dec(m[5]),q=dec(m[6]).replace(/\+/g,' ');
    const meta=(state.conv&&state.conv.id===cid&&!state.conv.trashed)?state.conv:state.convList.find(c=>c.id===cid&&!c.trashed);
    if(!meta){a.replaceWith(document.createTextNode(a.textContent));continue}
    a.removeAttribute('target');a.removeAttribute('rel');
    a.href='#c='+encodeURIComponent(cid);
    a.classList.add('pref','fref');
    a.dataset.fcid=cid;
    if(p)a.dataset.fp=String(p);
    if(wiki)a.dataset.fwiki=wiki;
    if(tid)a.dataset.ftid=tid;
    if(mid)a.dataset.fmid=mid;
    if(q)a.dataset.fq=q;
    a.title=`${meta.title||'Conversation'}${p?`, p. ${p}`:wiki?` · Wiki: ${wiki}`:''}${q?` · “${trunc(q,80)}”`:''} · Click to peek beside · ⌘/Ctrl-click for a new window`;
  }
}
async function peekFolderRef(ref,srcEl,opts){
  if(!ref||!ref.cid)return;
  const meta=(state.conv&&state.conv.id===ref.cid)?state.conv:state.convList.find(c=>c.id===ref.cid&&!c.trashed);
  if(!meta){toast('That conversation is no longer available.');return}
  const isSame=!!(state.conv&&state.conv.id===ref.cid);
  const wantDoc=!!(ref.p||(ref.kind==='doc'&&!ref.tid&&!ref.wiki));
  const title=meta.title||'Conversation';
  const box=document.createElement('div');box.className='fpeek';
  const bar=document.createElement('div');bar.className='fpeek-bar';
  const sub=document.createElement('span');sub.className='fpeek-sub';sub.textContent=ref.p?`Page ${ref.p}`:wantDoc?'Document':ref.wiki?`Wiki`:ref.tid&&ref.tid!=='main'?'Branch':'Conversation';
  const onAttach=opts&&typeof opts.onAttach==='function'?opts.onAttach:null;
  const openBtn=document.createElement('button');openBtn.type='button';openBtn.className='fpeek-btn'+(onAttach?'':' primary');
  openBtn.textContent=isSame?(wantDoc?'Jump to document →':ref.wiki?'Open Wiki →':ref.tid==='main'?'Jump to Main →':ref.tid?'Jump to branch →':'Jump there →'):'Open conversation →';
  openBtn.onclick=()=>{app.closeRefPop();app.closeSide();app.openFolderHit(ref)};
  const winBtn=document.createElement('a');winBtn.className='fpeek-btn';winBtn.href='#c='+encodeURIComponent(ref.cid);winBtn.target='_blank';winBtn.rel='noopener';winBtn.textContent='New window';winBtn.title='Open in a new browser window';
  if(onAttach){
    const attBtn=document.createElement('button');attBtn.type='button';attBtn.className='fpeek-btn primary';attBtn.dataset.fpeekAttach='1';attBtn.textContent='Attach';
    attBtn.onclick=()=>onAttach();
    bar.append(sub,attBtn,openBtn,winBtn);
  }else{
    bar.append(sub,openBtn,winBtn);
  }
  const body=document.createElement('div');body.className='fpeek-body';body.innerHTML='<div class="fpeek-load">Loading…</div>';
  box.append(bar,body);
  app.openSide({el:box,title,kind:'peek',src:srcEl});
  const hlText=(text,q)=>{
    const s=String(text||'');
    if(!q)return esc(s);
    const ws=quoteWords(q);
    if(ws.length>=2){
      const m=quoteRe(ws).exec(s.toLowerCase());
      if(m)return esc(s.slice(0,m.index))+`<mark>${esc(s.slice(m.index,m.index+m[0].length))}</mark>`+esc(s.slice(m.index+m[0].length));
    }
    const words=q.trim().split(/\s+/).filter(w=>w.length>2).slice(0,8);
    if(!words.length)return esc(s);
    const re=new RegExp(words.map(w=>w.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|'),'gi');
    return esc(s).replace(re,m=>`<mark>${m}</mark>`);
  };
  if(wantDoc){
    let curP=ref.p||1;
    const drawPage=async(p)=>{
      curP=p;sub.textContent=`Page ${p}`;
      body.innerHTML='<div class="fpeek-load">Loading page…</div>';
      const res=await app.getIndexedDocPages(ref.cid,p,p);
      if(!body.isConnected)return;
      if(!res||!res.total){body.innerHTML='<div class="fpeek-empty">This document hasn’t been indexed yet. Click <b>Open conversation</b> to view it.</div>';return}
      sub.textContent=`Page ${p} of ${res.total}`;
      const nav=document.createElement('div');nav.className='fpeek-nav';
      const prev=document.createElement('button');prev.type='button';prev.className='fpeek-btn';prev.textContent='← Prev';prev.disabled=p<=1;prev.onclick=()=>drawPage(p-1);
      const next=document.createElement('button');next.type='button';next.className='fpeek-btn';next.textContent='Next →';next.disabled=p>=res.total;next.onclick=()=>drawPage(p+1);
      nav.append(prev,next);
      const pre=document.createElement('div');pre.className='fpeek-doc';
      pre.innerHTML=hlText((res.pages&&res.pages[p])||'(no extracted text on this page)',p===ref.p?ref.q:'');
      body.replaceChildren(nav,pre);
      const mk=pre.querySelector('mark');if(mk)mk.scrollIntoView({block:'center'});
    };
    await drawPage(curP);
    return;
  }
  let target=null;
  try{target=state.conv&&state.conv.id===ref.cid?state.conv:await io.store.get(ref.cid)}catch(e){}
  if(!body.isConnected)return;
  if(!target){body.innerHTML='<div class="fpeek-empty">Could not load this conversation.</div>';return}
  if(ref.wiki){
    const pagesObj=(target.wiki&&target.wiki.pages&&typeof target.wiki.pages==='object')?target.wiki.pages:{};
    const order=Array.isArray(target.wiki&&target.wiki.order)&&target.wiki.order.length?target.wiki.order.filter(id=>pagesObj[id]):Object.keys(pagesObj);
    const slug=pagesObj[ref.wiki]?ref.wiki:order[0];
    if(!slug||!pagesObj[slug]){body.innerHTML='<div class="fpeek-empty">No Wiki pages in this conversation.</div>';return}
    const pg=pagesObj[slug];
    sub.textContent=`Wiki · ${pg.title||slug}`;
    const pre=document.createElement('div');pre.className='fpeek-doc';
    pre.innerHTML=hlText(plain(pg.content||''),ref.q||'');
    body.replaceChildren(pre);
    const mk=pre.querySelector('mark');if(mk)mk.scrollIntoView({block:'center'});
    return;
  }
  const tid=ref.tid&&target.threads&&target.threads[ref.tid]?ref.tid:'main';
  const tObj=target.threads&&target.threads[tid];
  sub.textContent=tObj&&tObj.parent?`Branch: ${tObj.title||tid}`:'Main thread';
  const seq=[];
  if(target.threads&&target.threads[tid])ThreadOps.walk(target,tid,(m,pre)=>seq.push([m,pre]));
  body.replaceChildren();
  if(!seq.length){body.innerHTML='<div class="fpeek-empty">No messages in this thread yet.</div>';return}
  let focusEl=null;
  for(const [m,pre] of seq){
    if(m.pending||!m.content)continue;
    const card=document.createElement('div');
    card.className='fpeek-msg '+(m.role==='user'?'u':m.role==='note'?'n':'a')+(ref.mid&&m.id===ref.mid?' hit':'');
    if(pre&&pre.anchorText){const qel=document.createElement('div');qel.className='fpeek-anc';qel.textContent='“'+trunc(pre.anchorText,140)+'”';card.appendChild(qel)}
    const role=document.createElement('div');role.className='fpeek-role';role.textContent=m.role==='user'?'You':m.role==='note'?'Takeaway':'Assistant';
    const txt=document.createElement('div');txt.className='fpeek-txt';
    txt.innerHTML=hlText(plain(m.content),ref.mid&&m.id===ref.mid?ref.q:'');
    card.append(role,txt);
    body.appendChild(card);
    if(ref.mid&&m.id===ref.mid)focusEl=card;
  }
  if(focusEl)requestAnimationFrame(()=>focusEl.scrollIntoView({block:'center'}));
}
let lastDocSeen=null;      // set by buildContext: which pages the request it just built includes, when not all
const pageText=(i)=>pageTextOf(docState,i);
const docTooLong=()=>docTooLongOf(docState);
/* ---------- document & source tools: what runs here when the model calls one ----------
   The definitions the model sees, the rules and the loop are on the server (server/doctools.mjs); pure tool
   execution lives in web/js/tool-exec.js and runs on the server when possible, falling back here (and in demo mode). */
async function runSourceTool(name,input,trail,expectedConvId,tid='main',excludeMid=null){
  const c=state.conv;
  if(expectedConvId&&(!c||c.id!==expectedConvId))return {error:'The reader switched to another conversation, so those sources are no longer open.'};
  if(!c)return {error:'No conversation is open.'};
  const folderOn=folderSources(c);
  const refCids=pathRefCids(c,tid,excludeMid,ThreadOps);
  if(!folderOn&&!refCids.length)return {error:'No external sources (Folder sources or @ references) are accessible for this reply.'};
  const sources=allowedSources(c,{folderSourcesOn:folderOn,refCids,convList:state.convList});
  return execSourceTool(name,input,{
    conv:c,
    sources,
    searchSources:app.searchSources,
    getDocPages:app.getIndexedDocPages,
    getConv:(id)=>(state.conv&&state.conv.id===id?state.conv:io.store.get(id)),
    walk:ThreadOps.walk,
    trail,
  });
}
async function runDocTool(name,input,trail,expectedConvId,tid='main',excludeMid=null){
  if(name==='suggest_card'||name==='suggest_paths')return {error:'Not in this request: it is a task with its own instructions (drafting flashcards or writing a takeaway). Do what it asks instead.'};
  if(name==='list_sources'||name==='search_sources'||name==='read_source')return await runSourceTool(name,input||{},trail,expectedConvId,tid,excludeMid);
  const st=docState;
  if(expectedConvId&&(!state.conv||state.conv.id!==expectedConvId||!st||st.key!==expectedConvId)){
    return {error:'The reader switched to another conversation, so this document is no longer open.'};
  }
  if(!st||!st.loaded)return {error:'The document isn’t loaded in the reader’s browser right now, so it can’t be read. Tell the reader.'};
  const P=st.pages,N=P.length,pdf=st.kind==='pdf';
  const num=(v)=>typeof v==='number'?v:typeof v==='string'&&/^\s*\d+\s*$/.test(v)?+v:NaN;
  if(name==='search')return execDocSearch(input,{st,trail,stopWords:app.STOP});
  if(name==='read_pages')return execReadPages(input,{st,trail,pageText});
  if(name==='view_page'&&!pdf){
    // a web article: the pictures in that part, downloaded now if the reader hasn't loaded them (only the
    // article's own image links, through the server's checks; the model can't name any other address)
    const n=num(input.page);
    if(!Number.isInteger(n)||n<1||n>N)return {error:`There is no part ${input.page}: the document has ${N} parts.`};
    const re=new RegExp(`\\[Image: ([^\\]]*)\\]\\((\\S+) "${IMG_MARK}"\\)`,'g'),found=[...P[n-1].matchAll(re)];
    if(!found.length)return {error:`Part ${n} has no pictures${state.conv.doc.article?'':' (this is a text document)'}; read_pages has its text.`};
    const parts=[{type:'text',text:`Part ${n} has ${found.length} picture${found.length>1?'s':''}${found.length>4?'; here are the first 4':''}:`}];
    for(const [,desc,url] of found.slice(0,4)){
      parts.push({type:'text',text:`[Image: ${desc}]`});
      try{const rec=await loadArticleImage(url,{quiet:true});const bl=await imageBlob(rec);parts.push({type:'image',mediaType:bl.type,data:await blobB64(bl)})}
      catch(e){parts.push({type:'text',text:`(couldn’t be loaded${e&&e.warnings?': it needs the reader’s OK first (an unencrypted or unusual address); ask them to load it in the document':e&&e.message?': '+e.message:''})`})}
    }
    trail.push({t:'view',p:n,part:true});
    return {parts};
  }
  if(name==='view_page'){
    const n=num(input.page);
    if(!Number.isInteger(n)||n<1||n>N)return {error:`There is no page ${input.page}: the document has ${N} pages.`};
    let bl;try{bl=await imageBlob({region:{page:n,x:0,y:0,w:1,h:1}})}catch(e){return {error:`Page ${n} couldn’t be drawn: ${(e&&e.message)||e}`}}
    trail.push({t:'view',p:n});
    return {parts:[{type:'text',text:`Page ${n}:`},{type:'image',mediaType:bl.type,data:await blobB64(bl)}]};
  }
  return {error:`There’s no tool called ${name}.`};
}
const trailText=(x)=>{const pd=!(docState&&docState.kind!=='pdf');
  if(x.t==='flist'||x.t==='slist')return `listed sources (${x.n} accessible item${x.n===1?'':'s'})`;
  if(x.t==='fsearch'||x.t==='ssearch')return `searched sources for “${x.q}”`;
  if(x.t==='fread'||x.t==='sread')return x.wiki?`read “${x.title}” Wiki (${x.wiki})`:x.a?`read “${x.title}” ${x.a===x.b?`p. ${x.a}`:`pp. ${x.a}–${x.b}`}`:`read “${x.title}” (${x.btitle||'main'})`;
  return x.t==='search'?`searched “${x.q}”`:x.t==='read'?(x.a===x.b?`read ${pd?'p.':'part'} ${x.a}`:`read ${pd?'pp.':'parts'} ${x.a}–${x.b}`):pd?`looked at p. ${x.p}`:`looked at the pictures in part ${x.p}`};
// under a reply: what it read of the document beyond what it started with (kept outside .body, so anchors never count it)
// pages as short ranges: [41,42,43,2] → "pp. 2, 41–43" (at most 6 ranges, then …)
function pageList(ps,pd){
  const u=[...new Set(ps)].sort((a,b)=>a-b),r=[];for(const p of u){const l=r[r.length-1];if(l&&l[1]===p-1)l[1]=p;else r.push([p,p])}
  const txt=r.slice(0,6).map(([a,b])=>a===b?`${a}`:`${a}–${b}`).join(', ')+(r.length>6?', …':'');
  return (u.length>1?(pd?'pp. ':'parts '):(pd?'p. ':'part '))+txt;
}
// under a reply: what it had of the document and what it read with its tools (outside .body, so anchors never count it)
function docReads(m){
  const r=m.reads||[],seen=m.docSeen||null;
  if(!r.length&&!seen)return null;
  const pd=!(docState&&docState.kind!=='pdf'),unit=(n)=>pd?`page${n>1?'s':''}`:`part${n>1?'s':''}`;
  const d=document.createElement('details');d.className='wsrc dreads';
  const nS=r.filter(x=>x.t==='search').length;
  const nF=r.filter(x=>x.t==='flist'||x.t==='fsearch'||x.t==='fread'||x.t==='slist'||x.t==='ssearch'||x.t==='sread').length;
  const read=r.filter(x=>x.t==='read').flatMap(x=>{const o=[];for(let p=x.a;p<=x.b&&o.length<400;p++)o.push(p);return o}),viewed=r.filter(x=>x.t==='view').map(x=>x.p);
  const nR=new Set(read).size,nV=new Set(viewed).size;
  const had=!seen?'':seen.all?`had all ${seen.of} ${unit(seen.of)}`:seen.tools?`started from ${seen.pages} of ${seen.of}`:`saw ${seen.n} of ${seen.of} ${unit(seen.of)} (${seen.pages})`;
  const sum=[had,nS&&`searched${nS>1?` ${nS}×`:''}`,nR&&`read ${nR} ${unit(nR)} (${pageList(read,pd)})`,nV&&`looked at ${nV} ${unit(nV)} (${pageList(viewed,pd)})`,nF&&`checked sources (${nF} lookup${nF===1?'':'s'})`].filter(Boolean).join(' · ');
  const onlyF=nF&&!seen&&!nS&&!nR&&!nV;
  d.innerHTML=`<summary>${ic(onlyF?'folder':'doc')}<span></span></summary>`;
  d.querySelector('summary span').textContent=(onlyF?'Sources: ':'Document: ')+sum;
  d.title=seen&&seen.all?'The whole document was sent with this question.':seen&&seen.tools?`The document was too long to send whole. This reply started from ${seen.pages} and read the rest with its tools.`:seen?'The document was too long to send whole, and this connection can’t read more on its own: this reply only had these pages.':'';
  if(!r.length){d.classList.add('flat');return d}
  const ol=document.createElement('ol');
  for(const x of r){const li=document.createElement('li');
    const pg=x.t==='read'?x.a:x.t==='view'?x.p:null;li.textContent=trailText(x)+(x.t==='search'?` → ${x.n?`${x.n} match${x.n>1?'es':''}${x.pages.length?` (p. ${x.pages.slice(0,8).join(', ')}${x.pages.length>8?', …':''})`:''}`:x.near&&x.near.length?`no exact match; close passages (p. ${x.near.join(', ')})`:'no matches'}`:'');
    if(pg&&docState&&docState.kind==='pdf'){const a=document.createElement('a');a.className='pref';a.dataset.page=pg;a.textContent='show';a.title=`Show page ${pg} in the document`;li.append(' ',a)}
    ol.appendChild(li)}
  d.appendChild(ol);
  return d;
}
async function storeDocFile(c,kind,blob,text){
  await io.ready;
  if(io.files.canUpload){
    try{const up=await io.files.upload(kind==='pdf'?blob:new Blob([text],{type:'text/markdown'}),kind==='pdf'?'application/pdf':'text/markdown');c.doc.assetId=up.id;delete c.doc.unsaved;return true}
    catch(e){console.warn('upload failed',e);if(e&&e.code==='too_large')toast(`That file is over the ${uploadLimitLabel(uploadLimitBytes(io.files))} upload limit.`);else if(e&&e.code==='quota_or_state')toast('Document storage is full.')}
  }
  if(kind!=='pdf'&&text.length<150000){c.doc.text=text;delete c.doc.unsaved;return true}
  c.doc.unsaved=true;return false;
}
async function reattachDoc(file){
  const isPdf=/pdf$/i.test(file.type)||/\.pdf$/i.test(file.name);
  const data=isPdf?await file.arrayBuffer():await file.text();
  cacheDocBlob(state.conv.id,data);state.conv.doc.kind=isPdf?'pdf':'text';delete state.conv.doc.left;
  await storeDocFile(state.conv,state.conv.doc.kind,file,isPdf?null:data);
  docState=null;startDoc();renderDocPane(true);save();
}
/* new-from-document dialog */
let docLinkOk=null; // {link, codes}: warnings the reader accepted for this link
function openDocModal(){
  docLinkOk=null;$('#docGo').textContent='Start';
  $('#docFile').value='';$('#docPaste').value='';$('#docName').value='';$('#docFileLbl').textContent='Choose a PDF, Markdown or text file, or drop it here (a .digress file someone shared opens as its conversation)';$('#docMsg').textContent='';$('#docGo').disabled=false;
  hideTip();$('#docModal').classList.add('show');
}
function closeDocModal(){$('#docModal').classList.remove('show')}
/* ---------- web articles: a page from a link, kept as a Markdown document (reader view) ----------
   The server downloads the page (server/fetchdoc.mjs) and hands it over as text. Here it is parsed inertly
   (DOMParser: no scripts run, nothing loads), Readability (Firefox's reader view) keeps the article, and
   Turndown turns it into Markdown, so from then on it is an ordinary text document. Images aren't loaded:
   each becomes a placeholder, [Image: description](url "digress-image"), which the reader can load (the
   server downloads it with the same checks and a copy is kept with the conversation, in state.conv.doc.images)
   and which the model sees as text and can ask to look at with view_page. */
// IMG_MARK imported from ./tool-exec.js
let articleLibs=null;
function loadArticleLibs(){
  if(!articleLibs)articleLibs=Promise.all([loadScript('https://cdn.jsdelivr.net/npm/@mozilla/readability@0.6.0/Readability.js'),loadScript('https://cdn.jsdelivr.net/npm/turndown@7.2.0/dist/turndown.js')])
    .then(()=>loadScript('https://cdn.jsdelivr.net/npm/turndown-plugin-gfm@1.0.2/dist/turndown-plugin-gfm.js')).catch(e=>{articleLibs=null;throw e});
  return articleLibs;
}
// a math element's TeX, {t, d: display?}, or null. Only the outermost element of a formula matches (a .katex inside
// a .katex-display, the <math> inside either), so it's written once
const MATH_CLASSES=['katex','katex-display','mwe-math-element','mwe-math-fallback-image-inline','mwe-math-fallback-image-display'];   // Readability drops every other class
function articleTex(n){
  if(n.nodeType!==1)return null;
  const cl=n.classList,tag=n.nodeName.toUpperCase();
  const outer=cl.contains('katex-display')||cl.contains('mwe-math-element')||tag==='MJX-CONTAINER'||(cl.contains('katex')&&!n.parentElement.closest('.katex-display'))
    ||(tag==='MATH'&&!n.parentElement.closest('.katex,.katex-display,.mwe-math-element,mjx-container'));
  if(!outer)return null;
  const math=tag==='MATH'?n:n.querySelector('math'),ann=n.querySelector('annotation[encoding="application/x-tex"]');
  let t=((ann&&ann.textContent)||(math&&math.getAttribute('alttext'))||'').trim();
  if(!t)return null;
  const wiki=/^\{\\displaystyle\s([\s\S]*)\}$/.exec(t);if(wiki)t=wiki[1].trim();   // Wikipedia wraps every formula in it
  const d=cl.contains('katex-display')||n.getAttribute('display')==='true'||(math&&math.getAttribute('display')==='block')
    ||(cl.contains('mwe-math-element')&&!!n.querySelector('.mwe-math-fallback-image-display'));
  return {t:t.replace(/(^|[^\\])\$/g,'$1\\$'),d};   // a bare $ would end the formula
}
async function articleToMarkdown(html,url){
  await loadArticleLibs();
  const doc=new DOMParser().parseFromString(html,'text/html');
  const base=doc.createElement('base');base.href=url;doc.head.prepend(base);   // so relative links and images resolve against the page
  const tex=protectArticleTex(doc);
  const a=new Readability(doc,{charThreshold:300,classesToPreserve:MATH_CLASSES}).parse();
  if(!a||!a.content||(a.textContent||'').trim().length<200)throw {message:'Couldn’t find an article on that page. If it needs a login or is an app rather than an article, copy the text and paste it instead.'};
  const abs=(u)=>{try{return new URL(u,url).href}catch(e){return ''}},safe=(u)=>u.replace(/[()\s<>]/g,c=>encodeURIComponent(c));
  const td=new TurndownService({headingStyle:'atx',codeBlockStyle:'fenced',bulletListMarker:'-',emDelimiter:'*'});
  td.use(turndownPluginGfm.gfm);
  td.remove(['script','style','iframe','video','audio','object','embed','form','button','noscript','canvas','svg']);
  td.addRule('image',{filter:'img',replacement:(_,n)=>{
    if(/\bmwe-math-fallback/.test(n.className))return '';   // Wikipedia's picture of a formula: the formula is kept as TeX
    const src=abs(n.getAttribute('src')||n.getAttribute('data-src')||(n.getAttribute('srcset')||'').trim().split(/\s+/)[0]||'');
    if(!/^https?:/i.test(src))return '';
    const fig=n.closest('figure'),cap=fig&&fig.querySelector('figcaption');
    const desc=(n.getAttribute('alt')||n.getAttribute('title')||'').replace(/\s+/g,' ').replace(/[\[\]]/g,'').trim();
    return `\n\n[Image: ${desc||(cap?'see the caption below':'no description')}](${safe(src)} "${IMG_MARK}")\n\n`;
  }});
  // math (KaTeX, MathJax, Wikipedia, plain MathML) → $…$ / $$…$$ from the TeX the page keeps beside it, typeset like a
  // reply's. Without this its text came through as the MathML's characters run together, then the TeX with every
  // \ and _ escaped: a table became one unbroken word that ran off the screen
  td.addRule('math',{filter:(n)=>!!articleTex(n),replacement:(_,n)=>{
    const m=articleTex(n);return m.d?`\n\n$$${m.t}$$\n\n`:`$${m.t.replace(/\s+/g,' ')}$`;
  }});
  td.addRule('figcaption',{filter:'figcaption',replacement:(c)=>c.trim()?`\n\n*${c.trim()}*\n\n`:''});
  td.addRule('summary',{filter:(n)=>n.nodeName==='SUMMARY'&&n.parentElement&&n.parentElement.nodeName==='DETAILS',replacement:(c)=>{
    const t=c.replace(/\s+/g,' ').trim();
    return t?`<summary>${t}</summary>\n\n`:'';
  }});
  td.addRule('details',{filter:'details',replacement:(c)=>{
    const b=c.trim();
    return b?`\n\n<details>\n${b}\n\n</details>\n\n`:'';
  }});
  td.addRule('link',{filter:(n)=>n.nodeName==='A'&&!!n.getAttribute('href'),replacement:(c,n)=>{
    if(c.includes(IMG_MARK))return c;   // an image wrapped in a link: keep the image
    const h=abs(n.getAttribute('href'));return /^(https?|mailto):/i.test(h)&&c.trim()?`[${c}](${safe(h)})`:c;
  }});
  let title=(a.title||'').replace(/\s+/g,' ').trim();
  const site=(a.siteName||'').replace(/\s+/g,' ').trim();   // "Post title | Site" → "Post title"
  if(site&&title.length>site.length+3){for(const sep of [' | ',' - ',' – ',' — ',' · ',' :: '])if(title.endsWith(sep+site)){title=title.slice(0,-(sep+site).length).trim();break}}
  let date='';try{if(a.publishedTime){const d=new Date(a.publishedTime);if(!isNaN(d))date=d.toLocaleDateString(undefined,{year:'numeric',month:'short',day:'numeric'})}}catch(e){}
  const meta=[a.byline,a.siteName,date].map(x=>String(x||'').replace(/\s+/g,' ').trim()).filter(Boolean).filter((x,i,l)=>l.indexOf(x)===i);
  let body=td.turndown(a.content).replace(/\n{3,}/g,'\n\n').trim();
  if(title&&body.startsWith('# '+title))body=body.slice(title.length+2).trim();
  body=tex.restore(body).replace(/\n{3,}/g,'\n\n').trim();
  return {mathDefinitions:tex.definitionsFor(body),md:`${title?`# ${title}\n\n`:''}${meta.length?`*${meta.join(' · ')}*\n\n`:''}${body}\n`,title};
}
// A note clipped with a web clipper (Obsidian Web Clipper and the like) starts with YAML front matter:
// title, source, author, published... Read the simple top-level fields, drop the block, and start the text
// with the same heading and byline a web article gets. Returns null when there is no front matter.
function clipFrontMatter(text){
  const m=/^\uFEFF?---[ \t]*\r?\n([\s\S]{0,8000}?)\r?\n---[ \t]*(\r?\n|$)/.exec(text);if(!m)return null;
  const f={};let key=null;
  const val=(v)=>v.trim().replace(/^(["'])(.*)\1$/,'$2').replace(/\[\[([^\]|]*)(\|[^\]]*)?\]\]/g,'$1').trim();
  for(const line of m[1].split(/\r?\n/)){
    const kv=/^([A-Za-z][\w -]*):\s*(.*)$/.exec(line),li=/^\s+-\s+(.*)$/.exec(line);
    if(kv){key=kv[1].trim().toLowerCase();const v=val(kv[2]);f[key]=v?[v]:[]}
    else if(li&&key)f[key].push(val(li[1]));
  }
  const one=(...ks)=>{for(const k of ks)if(f[k]&&f[k].filter(Boolean).length)return f[k].filter(Boolean).join(', ');return ''};
  const title=one('title').replace(/\s+/g,' ').slice(0,300),src=one('source','url','link');
  const source=/^https?:\/\/\S+$/i.test(src)?src:'';
  let host='';try{host=source?new URL(source).hostname.replace(/^www\./,''):''}catch(e){}
  let date='';const pub=one('published','date');if(pub){const d=new Date(pub);date=isNaN(d)?pub:d.toLocaleDateString(undefined,{year:'numeric',month:'short',day:'numeric'})}
  const meta=[one('author','authors'),one('site','site_name')||host,date].map(x=>x.replace(/\s+/g,' ').trim()).filter(Boolean);
  let body=text.slice(m[0].length).replace(/^\s+/,'');
  if(title&&body.startsWith('# '+title))body=body.slice(title.length+2).replace(/^\s+/,'');
  return {md:`${title?`# ${title}\n\n`:''}${meta.length?`*${meta.join(' · ')}*\n\n`:''}${body}`,title,source};
}
// placeholders → figures. The caption's text node is moved, not copied, and the buttons hold only icons,
// so the document's text (which highlights are counted in) is exactly the same as before
function articleFigures(root){
  root.querySelectorAll(`a[title="${IMG_MARK}"]`).forEach(a=>{
    const f=document.createElement('span');f.className='aimg';f.dataset.url=a.getAttribute('href');
    const cap=document.createElement('span');cap.className='acap';while(a.firstChild)cap.appendChild(a.firstChild);
    f.appendChild(cap);a.replaceWith(f);paintFigure(f);
  });
}
/* ---------- images in a text document: branch from one, or snip part of it, as from a PDF's pages ----------
   A Markdown document's own images (![alt](url)) and a web article's loaded figures. Each is wrapped in a .dimg
   (the image plus its boxes and markers: no text, so anchors are unaffected) with a button for the whole image,
   and Snip drags a box on it. The branch keeps which image (t.anchorImg = {key, n, x, y, w, h}: key is its URL, or
   a hash for a data: URL; n which of the images with that key, in order; the box as fractions of the image), and,
   like a PDF snip, the picture is drawn again when needed from a copy kept with the conversation
   (state.conv.doc.images[key], where an article's loaded images go): a remote image is downloaded once, by the server,
   with the same checks as a document from a link (loadArticleImage), never from the page. */
const strHash=(s)=>{let h=0x811c9dc5;for(let i=0;i<s.length;i++){h^=s.charCodeAt(i);h=Math.imul(h,0x01000193)}return (h>>>0).toString(16)};
const docImgKey=(src)=>/^data:/i.test(src)?`data:${src.length}.${strHash(src)}`:src;
const docImgRef=(t,c=state.conv)=>docImgRefOf(c,t);
function docImgAlt(w){const f=w.closest('.aimg'),im=w.querySelector('img');return ((f&&f.querySelector('.acap')&&f.querySelector('.acap').textContent)||(im&&im.getAttribute('alt'))||'').replace(/\s+/g,' ').trim()}
function docImages(root){
  const seen={};
  for(const im of root.querySelectorAll('img')){
    if(im.closest('.mermaid-box,.math'))continue;
    const fig=im.closest('.aimg'),src=fig?fig.dataset.url:(im.getAttribute('src')||'');
    if(!fig&&!/^(https?:|data:image\/)/i.test(src))continue;   // a relative path: nothing Digress can fetch
    const key=docImgKey(src),n=seen[key]||0;seen[key]=n+1;
    if(im.closest('.dimg'))continue;
    const w=document.createElement('span');w.className='dimg';w.dataset.key=key;w.dataset.n=n;w.__src=src;
    const host=fig?im.closest('.aview')||im:im;host.replaceWith(w);w.appendChild(host);
    const ask=document.createElement('button');ask.className='ib iask';ask.dataset.iask='';ask.title='Open a side branch about this image; the AI gets the image';ask.innerHTML=ic('branch');w.appendChild(ask);
    let i=0;for(const t of docBranches()){const a=t.anchorImg||t.anchorAt;if(a&&a.key===key&&a.n===n)imgMarker(w,t,i++)}
  }
  const el=paneEls.get('doc');if(el&&root.isConnected)applyPaneZoom('doc');   // Snip shows once there's an image to snip
}
function imgMarker(w,t,i){
  const r=t.anchorImg||{x:0,y:0,w:1,h:1};
  if(!isWholePage(r)){const d=document.createElement('div');d.className='dregion';d.dataset.tid=t.id;d.style.cssText=`--c:${color(t)};left:${r.x*100}%;top:${r.y*100}%;width:${r.w*100}%;height:${r.h*100}%`;w.appendChild(d)}
  const m=docMarker(t);m.style.top=`calc(${isWholePage(r)?0:r.y*100}% + ${i*18}px)`;w.appendChild(m);
}
/* A picture of part of a text document (Snip anywhere but inside one image). The page has no way to photograph
   itself, so the blocks the box touches are copied into an off-screen .docbody of the same width, with their images
   swapped for the copies kept with the conversation (a remote one fetched by the server, never by the page) and
   the markers, highlights and buttons left out, and html-to-image draws that copy (an SVG foreignObject) onto a
   canvas. Its fonts are embedded once per font setting (docFontCss). The picture is kept as a file when the branch
   is made (t.anchorShot): unlike a PDF, the text re-wraps with the pane's width, theme and font, so it can't be
   drawn again the same. */
const HTML_TO_IMAGE='https://cdn.jsdelivr.net/npm/html-to-image@1.11.13/dist/html-to-image.js';
const BLANK_PX='data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
let rasterizer=null;
function loadRasterizer(){
  if(!rasterizer)rasterizer=loadScript(HTML_TO_IMAGE).catch(e=>{rasterizer=null;throw e});
  return rasterizer;
}
let fontCssMemo=null;
function docFontCss(node){
  const k=(document.documentElement.dataset.font||'default')+(node.querySelector('code,pre')?'+mono':'');   // the families it uses
  if(!fontCssMemo||fontCssMemo.k!==k)fontCssMemo={k,p:htmlToImage.getFontEmbedCSS(node).catch(e=>{fontCssMemo=null;console.warn('fonts not embedded in the snip',e);return ''})};
  return fontCssMemo.p;
}
// Freeze the sanitized stage synchronously, before loading the rasterizer or waiting for fonts.
async function shotDiagram(box){
  const stage=box.querySelector('.wg-stage'),copy=stage.cloneNode(true);
  const width=stage.offsetWidth,height=stage.offsetHeight;
  if(!width||!height)throw new Error('The diagram has no visible area.');
  const backgroundColor=getComputedStyle(box).backgroundColor;
  const shell=document.createElement('div');
  shell.className=box.className;
  shell.dataset.done='1';shell.inert=true;
  shell.style.cssText='position:fixed;top:0;left:0;opacity:0;pointer-events:none;z-index:-1;margin:0;padding:0;border:0';
  shell.style.width=width+'px';
  const frame=document.createElement('div');
  frame.style.cssText='position:relative;overflow:hidden';
  frame.style.width=width+'px';frame.style.height=height+'px';
  copy.style.width=width+'px';copy.style.height=height+'px';
  copy.style.maxHeight='none';copy.style.overflow='visible';copy.style.contain='none';
  copy.style.transform='translate('+(-stage.scrollLeft)+'px,'+(-stage.scrollTop)+'px)';
  // html-to-image deep-clones SVG without resolving descendant styles. Freeze the actual paint and
  // sizes, including theme colors, zoom and fullscreen, before the live widget can draw another step.
  const originals=stage.querySelectorAll('svg,svg *');
  copy.querySelectorAll('svg,svg *').forEach((el,i)=>{
    const style=getComputedStyle(originals[i]);
    for(const prop of ['fill','stroke','color','font-family','font-size','font-weight','stop-color']){
      const value=style.getPropertyValue(prop);
      if(value&&!value.includes('url('))el.style.setProperty(prop,value);
    }
    if(el.tagName.toLowerCase()==='svg'){
      el.style.width=style.width;el.style.height=style.height;el.style.maxWidth='none';el.style.maxHeight='none';
    }
  });
  shell.appendChild(frame);frame.appendChild(copy);document.body.appendChild(shell);
  try{
    await loadRasterizer();
    const cv=await htmlToImage.toCanvas(frame,{pixelRatio:Math.min(2,IMG_MAX/Math.max(width,height)),
      fontEmbedCSS:await docFontCss(copy),backgroundColor});
    const blob=await encodeCanvas(cv);return {blob,type:blob.type,w:cv.width,h:cv.height};
  }finally{shell.remove()}
}
async function shotDocRegion(body,r){
  await loadRasterizer();
  const b=body.getBoundingClientRect(),T_=b.top+r.y,B_=T_+r.h,L=b.left+r.x,R_=L+r.w;
  const hit=(q)=>q.bottom>=T_&&q.top<=B_&&q.right>=L&&q.left<=R_;
  const kids=snipBlocks(body).filter(c=>hit(c.getBoundingClientRect()));
  if(!kids.length)throw new Error('There’s nothing in that box.');
  const swap=new Map();   // img in the document → the kept copy's URL
  for(const w of body.querySelectorAll('.dimg')){
    if(!hit(w.getBoundingClientRect()))continue;const im=w.querySelector('img');if(!im)continue;
    try{const rec=await docImageRec(w);swap.set(im,await imageURL(rec.asset?{asset:rec.asset,type:rec.type}:{data:rec.data}))}catch(e){swap.set(im,BLANK_PX)}
  }
  // the copy sits in a frame the size of the box, which crops it (html-to-image sizes the node it draws, so the copy
  // itself can't be the one drawn: its border would end up across the picture). The frame is on screen but invisible
  // and behind everything: placed off screen, it's drawn blank
  const z=screenScale(body),cw=Math.max(1,Math.round(r.w/z)),ch=Math.max(1,Math.round(r.h/z));   // r is in screen pixels; the copy is laid out in CSS pixels
  const frame=document.createElement('div');frame.style.cssText=`position:fixed;left:0;top:0;width:${cw}px;height:${ch}px;overflow:hidden;opacity:0;pointer-events:none;z-index:-1`;
  const copy=document.createElement('div');copy.className='docbody docshot';
  copy.style.cssText=`position:absolute;left:0;top:0;width:${body.offsetWidth}px;max-width:none;margin:0`;frame.appendChild(copy);
  for(const k of kids){
    const c=k.cloneNode(true),srcImgs=[...k.querySelectorAll('img')],cImgs=[...c.querySelectorAll('img')];
    srcImgs.forEach((im,i)=>{const u=swap.get(im);if(u&&cImgs[i])cImgs[i].src=u;else if(cImgs[i]&&/^https?:/i.test(cImgs[i].getAttribute('src')||''))cImgs[i].src=BLANK_PX});
    c.querySelectorAll('.iask,.snipbox,.dmark,.dregion,sup.fn').forEach(x=>x.remove());
    c.querySelectorAll('.anchor').forEach(x=>{x.className='';x.removeAttribute('style')});
    copy.appendChild(c);
  }
  body.parentElement.appendChild(frame);
  try{
    await Promise.all([...copy.querySelectorAll('img')].map(im=>im.decode().catch(()=>{})));
    const y=(r.y-(kids[0].getBoundingClientRect().top-b.top)+(copy.firstElementChild.getBoundingClientRect().top-copy.getBoundingClientRect().top))/z;
    copy.style.left=-r.x/z+'px';copy.style.top=-y+'px';
    const k=Math.min(2,IMG_MAX/Math.max(cw,ch));
    const cv=await htmlToImage.toCanvas(frame,{pixelRatio:k,fontEmbedCSS:await docFontCss(body),imagePlaceholder:BLANK_PX,
      backgroundColor:getComputedStyle(body).backgroundColor,style:{position:'relative',left:'0',top:'0',opacity:'1',zIndex:'auto'}});
    const blob=await encodeCanvas(cv);return {blob,type:blob.type,w:cv.width,h:cv.height};
  }finally{frame.remove()}
}
// the document's words inside a box (client coordinates), in order; where they are (anchorRange); and, with no
// text, the first image it touched (anchorAt), so the branch still has a place in the document
function docBoxText(body,L,T_,R_,B_){
  const w=textWalker(body),words=[];let n;const rg=document.createRange();
  while((n=w.nextNode())){
    rg.selectNodeContents(n);const q=rg.getBoundingClientRect();if(q.bottom<T_||q.top>B_||q.right<L||q.left>R_)continue;
    const re=/\S+/g,s=n.nodeValue;let m;
    while((m=re.exec(s))){rg.setStart(n,m.index);rg.setEnd(n,m.index+m[0].length);const c=rg.getBoundingClientRect(),cx=c.left+c.width/2,cy=c.top+c.height/2;
      if(c.width&&cx>=L&&cx<=R_&&cy>=T_&&cy<=B_)words.push([n,m.index,m.index+m[0].length,m[0]])}
  }
  let near=null;
  if(!words.length){const im=[...body.querySelectorAll('.dimg')].find(x=>{const q=x.getBoundingClientRect();return q.bottom>=T_&&q.top<=B_&&q.right>=L&&q.left<=R_});if(im)near={key:im.dataset.key,n:+im.dataset.n};return {text:'',range:null,near}}
  const s=charPos(body,words[0][0],words[0][1]),e=charPos(body,words.at(-1)[0],words.at(-1)[2]);
  const t=words.map(x=>x[3]).join(' ');
  return {text:t.length>600?t.slice(0,600)+' …(cut off; the image shows all of it)':t,range:s>=0&&e>s?{s,e}:null,near:null};
}
// the copy of an image kept with the conversation, made the first time it's asked about
async function docImageRec(w){
  const key=w.dataset.key,src=w.__src,c=state.conv;c.doc.images=c.doc.images||{};
  if(c.doc.images[key])return c.doc.images[key];
  if(!/^data:/i.test(src))return loadArticleImage(src);
  const [rec]=await storeImages([await fileToImage(await (await fetch(src)).blob())]);
  c.doc.images[key]=rec;if(c===state.conv)save();return rec;
}
document.addEventListener('click',e=>{
  const b=e.target.closest&&e.target.closest('.dimg [data-iask]');if(!b)return;
  e.preventDefault();e.stopPropagation();openDocImgPop(b.closest('.dimg'),{x:0,y:0,w:1,h:1},b.closest('.dimg'));
},true);
function paintFigure(f){
  f.querySelectorAll('.abtns,.aview,.dimg').forEach(x=>x.remove());
  const url=f.dataset.url,rec=state.conv.doc&&state.conv.doc.images&&state.conv.doc.images[url];
  f.classList.toggle('loaded',!!rec);
  if(rec){const b=document.createElement('button');b.className='aview';b.dataset.zoomref='1';b.__ref=rec;b.title='Show larger';const im=document.createElement('img');im.alt='';b.appendChild(im);f.prepend(b);imageURL(rec).then(u=>{im.src=u}).catch(()=>b.remove());
    const body=f.closest('.docbody');if(body)docImages(body);return}
  const bt=document.createElement('span');bt.className='abtns';
  bt.innerHTML=`<button class="ib" data-aload title="Load this image. Digress downloads it (like the article itself) and keeps a copy with this conversation.">${ic('dl')}</button><a class="ib" target="_blank" rel="noopener noreferrer" title="Open the original image in a new tab">${ic('ext')}</a>`;
  const original=bt.querySelector('a');
  original.href=url;
  if(io.files.canLoadArticleImages===false){
    bt.querySelector('button').remove();original.className='original-image';
    original.dataset.label='Open original image';original.setAttribute('aria-label','Open original image in a new tab');
  }
  f.appendChild(bt);
}
function articleBar(wrap,body){
  if(io.files.canLoadArticleImages===false)return;
  const n=body.querySelectorAll('.aimg').length;if(!n)return;
  const left=body.querySelectorAll('.aimg:not(.loaded)').length;
  if(!left&&!state.conv?.doc?.article)return;
  const bar=document.createElement('div');bar.className='abar';
  bar.innerHTML=`${ic('img')}<span></span>${left?`<button class="mbtn" data-aall>Load ${left===n?'all':'the other'} ${left}</button>`:''}`;
  bar.querySelector('span').textContent=`${n} image${n>1?'s':''} in this article${left?`, ${left===n?'not loaded':`${left} not loaded`}`:', all loaded'}. Images aren’t downloaded until you load them.`;
  wrap.prepend(bar);
}
const imgOk=new Map();   // url -> warning codes the reader has OK'd (http, bare IP, odd port)
async function loadArticleImage(url,o={}){
  const c=state.conv;c.doc.images=c.doc.images||{};if(c.doc.images[url])return c.doc.images[url];
  let blob;
  try{blob=await io.files.fetchImage(url,imgOk.get(url)||[])}
  catch(e){
    if(e&&e.warnings&&e.warnings.length&&!o.quiet){imgOk.set(url,e.warnings.map(w=>w.code));throw {message:`${e.message} ${e.warnings.map(w=>w.text).join('; ')}. Click again to load it anyway.`}}
    throw e;
  }
  const [rec]=await storeImages([await fileToImage(blob)]);
  c.doc.images[url]=rec;
  if(c===state.conv){save();const el=paneEls.get('doc');if(el){el.querySelectorAll('.aimg').forEach(f=>{if(f.dataset.url===url)paintFigure(f)});refreshArticleBar()}}
  return rec;
}
function refreshArticleBar(){const el=paneEls.get('doc');const w=el&&el.querySelector('.docwrap'),b=w&&w.querySelector('.docbody');if(!b)return;w.querySelectorAll('.abar').forEach(x=>x.remove());articleBar(w,b)}
document.addEventListener('click',async e=>{
  const one=e.target.closest&&e.target.closest('.aimg [data-aload]');
  if(one){e.preventDefault();e.stopPropagation();const f=one.closest('.aimg');one.disabled=true;f.classList.add('busy');
    try{await loadArticleImage(f.dataset.url)}catch(err){toast((err&&err.message)||'That image couldn’t be loaded.')}finally{one.disabled=false;f.classList.remove('busy')}return}
  const all=e.target.closest&&e.target.closest('[data-aall]');
  if(all){e.preventDefault();all.disabled=true;let bad=0;
    const urls=[...new Set([...paneEls.get('doc').querySelectorAll('.aimg:not(.loaded)')].map(f=>f.dataset.url))];
    for(const u of urls){try{await loadArticleImage(u,{quiet:true})}catch(err){bad++}}
    refreshArticleBar();if(bad)toast(`${bad} image${bad>1?'s':''} couldn’t be loaded (not a PNG, JPEG, WebP or GIF, unreachable, or needs your OK: load it on its own).`)}
},true);
async function addFilesToFolder(folder,fileList){
  const files=[...(fileList||[])].filter(Boolean);
  if(!folder||!files.length)return 0;
  let added=0,skipped=0;
  for(let i=0;i<files.length;i++){
    const f=files[i];
    if(isDigressFile(f)){skipped++;continue}
    const maxUpload=uploadLimitBytes(io.files);
    if(f.size>maxUpload){skipped++;toast(`Skipped “${f.name}” (over ${uploadLimitLabel(maxUpload)} limit).`);continue}
    const isPdf=/pdf$/i.test(f.type)||/\.pdf$/i.test(f.name);
    const kind=isPdf?'pdf':'text';
    let name=f.name.replace(/\.[^.]+$/,'')||f.name;
    app.setStatus(`Adding ${i+1} of ${files.length}: ${name}…`);
    const c=newConv();c.folder=folder;c.title=name;c.doc={kind,name};c.ui.open=['doc','main'];
    if(kind==='pdf')c.autoTitle=name;
    const fp=app.folderPrompt&&app.folderPrompt(folder).trim();
    if(fp&&fp!==defaultSys().trim())c.system=fp;
    let pages=null;
    try{
      if(isPdf){
        const buf=await f.arrayBuffer();
        await storeDocFile(c,'pdf',f,null);
        cacheDocBlob(c.id,buf);
        try{
          const pdfjs=await loadPdfLib();
          const pdf=await pdfjs.getDocument({data:buf.slice(0)}).promise;
          try{
            try{const meta=await pdf.getMetadata();const t=meta&&meta.info&&meta.info.Title;if(pdfTitleOk(t)){c.title=t.trim();delete c.autoTitle}}catch(e){}
            pages=[];
            for(let p=1;p<=pdf.numPages;p++){
              const pg=await pdf.getPage(p);
              const tc=await pg.getTextContent();
              pages.push(tc.items.map(it=>it.str+(it.hasEOL?'\n':' ')).join('').replace(/ +\n/g,'\n').trim());
            }
          }finally{pdf.destroy()}
        }catch(e){console.warn('PDF text extraction during bulk add failed',e)}
      }else{
        let text=await f.text();
        const clip=clipFrontMatter(text);
        if(clip){text=clip.md;if(clip.title){name=clip.title;c.title=name;c.doc.name=name;c.titleKept=true}if(clip.source)c.doc.source=clip.source}
        await storeDocFile(c,'text',null,text);
        cacheDocBlob(c.id,text);
        pages=chunkText(text,[]);
      }
      const {ui:_ui,...body}=c;
      const r=await io.store.save(c.id,body,0);
      if(r&&r.rev)c.rev=r.rev;
      await idxWrite(c,pages);
      added++;
    }catch(e){console.warn('addFilesToFolder failed for',f.name,e);skipped++}
  }
  await app.loadList();
  app.setStatus(added?`Added ${added} document${added===1?'':'s'} to “${folder}”`:'No documents added');
  if(added)toast(`Added ${added} document${added===1?'':'s'} to “${folder}”${skipped?` (${skipped} skipped)`:''}.`);
  return added;
}
async function startFromDoc(){
  const f=$('#docFile').files[0],pasted=$('#docPaste').value.trim(),msg=(s)=>$('#docMsg').textContent=s;
  if(!f&&!pasted){msg('Choose a file or paste some text.');return}
  let kind,name,blob=null,text=null,source=null,article=null;const typed=$('#docName').value.trim();
  const link=!f&&/^https?:\/\/\S+$/i.test(pasted)?pasted:null;
  if(link){
    if(!io.files.fromLink){msg('Opening a link needs the Digress server. Download the file and choose it above.');return}
    $('#docGo').disabled=true;msg('Downloading…');
    try{
      const d=await io.files.fromLink(link,docLinkOk&&docLinkOk.link===link?docLinkOk.codes:[]);
      kind=d.kind;source=d.url||link;
      const maxUpload=uploadLimitBytes(io.files);
      if(d.blob.size>maxUpload){msg(`That file is over the ${uploadLimitLabel(maxUpload)} upload limit.`);$('#docGo').disabled=false;return}
      name=$('#docName').value.trim()||d.name||new URL(source).hostname;
      if(kind==='html'){   // a web page: keep just the article, as Markdown (reader view)
        msg('Reading the article…');
        const a=await articleToMarkdown(await d.blob.text(),source);
        kind='text';text=a.md;article=a;if(!typed&&a.title)name=a.title;
      }else if(kind==='pdf')blob=d.blob;else text=await d.blob.text();
    }catch(e){
      $('#docGo').disabled=false;$('#docGo').textContent='Start';
      if(e&&e.warnings&&e.warnings.length){
        // ask before fetching anything risky; the server stops before connecting to it
        const prev=docLinkOk&&docLinkOk.link===link?docLinkOk.codes:[];
        docLinkOk={link,codes:[...prev,...e.warnings.map(w=>w.code)]};
        let host='';try{host=new URL(e.url).host}catch(_){}
        msg(`${e.message} ${host?host+': ':''}${e.warnings.map(w=>w.text).join('; ')}. Only continue if you trust it.`);
        $('#docGo').textContent='Open anyway';return;
      }
      msg((e&&e.message)||'Could not download that link.');return;
    }
  }else if(f){
    const isPdf=/pdf$/i.test(f.type)||/\.pdf$/i.test(f.name);kind=isPdf?'pdf':'text';
    const maxUpload=uploadLimitBytes(io.files);
    if(f.size>maxUpload){msg(`That file is over the ${uploadLimitLabel(maxUpload)} upload limit.`);return}
    name=$('#docName').value.trim()||f.name.replace(/\.[^.]+$/,'');
    if(isPdf)blob=f;else text=await f.text();
  }else{kind='text';text=pasted;name=$('#docName').value.trim()||trunc(pasted.split('\n').find(l=>l.trim())||'Pasted text',60).replace(/^#+\s*/,'')}
  const clip=kind==='text'&&!article&&clipFrontMatter(text);
  if(clip){text=clip.md;if(!typed&&clip.title)name=clip.title;if(clip.source&&!source)source=clip.source}
  $('#docGo').disabled=true;msg('Saving the document…');
  if(!await leaveOk()){$('#docGo').disabled=false;msg('');return}
  const c=newConv();c.title=name;c.doc={kind,name};
  // a typed title stays; otherwise a PDF may swap in its own title once pdf.js reads it (startDoc)
  if(typed||(article&&article.title)||(clip&&clip.title))c.titleKept=true;else if(kind==='pdf')c.autoTitle=name;if(source)c.doc.source=source;c.ui.open=['doc','main'];
  if(article){c.doc.article=true;c.doc.images={};if(article.mathDefinitions)c.doc.mathDefinitions=article.mathDefinitions}
  const stored=await storeDocFile(c,kind,blob,text);
  cacheDocBlob(c.id,kind==='pdf'?await blob.arrayBuffer():text);
  closeDocModal();setConv(c);state.dirty=true;save();
  if(!stored)toast('The document couldn\'t be stored here, so you\'ll need to attach it again after a reload.');
}
(()=>{
  const drop=$('#docDrop'),fi=$('#docFile');
  fi.onchange=()=>{const f=fi.files[0];if(!f)return;if(isDigressFile(f)){closeDocModal();importDigress(f);return}$('#docFileLbl').textContent=f.name};
  $('#docPaste').addEventListener('input',()=>{if(docLinkOk){docLinkOk=null;$('#docGo').textContent='Start';$('#docMsg').textContent=''}});
  drop.addEventListener('dragover',e=>{e.preventDefault();drop.classList.add('over')});
  drop.addEventListener('dragleave',()=>drop.classList.remove('over'));
  drop.addEventListener('drop',e=>{e.preventDefault();drop.classList.remove('over');if(e.dataTransfer.files[0]){fi.files=e.dataTransfer.files;fi.onchange()}});
  $('#docCancel').onclick=closeDocModal;$('#docGo').onclick=startFromDoc;
  $('#docModal').addEventListener('mousedown',e=>{if(e.target.id==='docModal')closeDocModal()});
  $('#docModal').addEventListener('keydown',e=>{if(e.key==='Escape'){e.stopPropagation();closeDocModal()}});
})();
// Browser clipper handoff (extension/bridge.js -> window.postMessage on this origin).
// mode: 'doc' (new document conversation from html/text) | 'branch' (new CLIP branch or into an existing branch)
function clipBranchesOf(c){
  if(!c||!c.threads)return [];
  const list=[{id:'main',title:'Main',isClip:false}];
  const kids=Object.values(c.threads).filter(t=>t&&t.id!=='main'&&!t.hidden).sort((a,b)=>(b.created||0)-(a.created||0));
  for(const t of kids)list.push({id:t.id,title:t.title||'Untitled branch',isClip:t.anchorMsg==='CLIP'});
  return list;
}
async function ingestClip(p){
  await io.ready;
  if(!p||typeof p!=='object')throw new Error('Invalid clip payload');
  const safeUrl=typeof p.url==='string'&&/^https?:\/\//i.test(p.url.trim())?p.url.trim():'';
  const mode=p.mode==='branch'?'branch':'doc';
  let title=String(p.title||'').trim();
  const rawText=String(p.text||'').trim();
  const rawHtml=String(p.html||'');
  // the clip's images (a tweet's, up to 4), as data: URLs of the image types we keep, preserving per-tweet placement metadata
  const clipBlobs=async()=>{const out=[];for(const im of (Array.isArray(p.images)?p.images.slice(0,4):[])){
    if(!im||typeof im.data!=='string'||!/^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(im.data))continue;
    try{
      const blob=await (await fetch(im.data)).blob();
      const meta={};
      if(Number.isInteger(im.tweetIdx)&&im.tweetIdx>=0)meta.tweetIdx=im.tweetIdx;
      if(im.inQuote)meta.inQuote=true;
      out.push({blob,meta});
    }catch(_){}}return out};
  if(mode==='doc'){
    let kind='text',text=rawText,name=title,article=null,docImages=null;
    if(!text&&rawHtml){
      const a=await articleToMarkdown(rawHtml,safeUrl||'https://example.invalid/');
      text=a.md;article=a;if(!name&&a.title)name=a.title;
    }
    const items=!article?await clipBlobs():[];
    if(!text&&!items.length)throw new Error('Nothing to clip');
    if(!name)name=trunc(text.split('\n').find(l=>l.trim())||'Clipped page',60).replace(/^#+\s*/,'');
    if(!article){
      const readyImgs=[],metas=[];
      for(const {blob,meta} of items){try{readyImgs.push(await fileToImage(blob));metas.push(meta)}catch(_){}}
      const storedImgs=readyImgs.length?await storeImages(readyImgs):[];
      const withMeta=storedImgs.map((rec,i)=>({...rec,...(metas[i]||{})}));
      const formatted=formatClipAsDocMarkdown({text,title:name,url:safeUrl,images:withMeta});
      text=formatted.text;
      docImages=formatted.docImages;
    }
    const c=newConv();c.title=name;c.titleKept=true;c.doc={kind,name};
    if(safeUrl)c.doc.source=safeUrl;
    if(article){c.doc.article=true;c.doc.images={};if(article.mathDefinitions)c.doc.mathDefinitions=article.mathDefinitions}
    else if(docImages){c.doc.images=docImages}
    c.ui.open=['doc','main'];
    await storeDocFile(c,kind,null,text);
    cacheDocBlob(c.id,text);
    setConv(c);state.dirty=true;await flushNow();
    toast(`Clipped “${trunc(name,40)}”`);
    return {convId:c.id,convTitle:c.title,threadId:'main',branchTitle:''};
  }
  let text=rawText;
  if(!text&&rawHtml){
    try{
      const a=await articleToMarkdown(rawHtml,safeUrl||'https://example.invalid/');
      text=String(a.md||'').trim();
      if(!title&&a.title)title=a.title;
    }catch(_){}
  }
  const convId=typeof p.convId==='string'?p.convId.trim():'';
  const convTitle=String(p.convTitle||'Clippings').trim()||'Clippings';
  if(p.useCurrentThread&&!state.conv)throw new Error('Open a conversation in Digress first: there’s no current thread to add to.');
  if(p.useCurrentConv&&state.conv){
    // stay on the currently open conversation
  }else if(convId){
    const byId=state.convList.find(c=>!c.trashed&&c.id===convId);
    if(byId){if(!state.conv||state.conv.id!==byId.id)await openConv(byId.id)}
    else if(!state.conv||state.conv.id!==convId){
      const c=newConv();c.title=convTitle;c.titleKept=true;setConv(c);state.dirty=true;await flushNow();
    }
  }else{
    const want=convTitle.toLowerCase();
    const hit=state.convList.find(c=>!c.trashed&&String(c.title||'').trim().toLowerCase()===want);
    if(hit){if(!state.conv||state.conv.id!==hit.id)await openConv(hit.id)}
    else{
      const c=newConv();c.title=convTitle;c.titleKept=true;setConv(c);state.dirty=true;await flushNow();
    }
  }
  let targetTid=typeof p.targetThreadId==='string'?p.targetThreadId.trim():'';
  // "Add to current thread": the pane you were last in (on the canvas, the selected card); the document, or
  // nothing, means main. It's drafted there, never sent.
  if(p.useCurrentThread){const cur=state.conv.ui.view==='canvas'?cvState().sel:curPane();targetTid=cur&&cur!=='doc'&&state.conv.threads[cur]?cur:'main'}
  if(targetTid&&state.conv.threads[targetTid]){
    if(!state.conv.ui.open.includes(targetTid))state.conv.ui.open.push(targetTid);
    state.conv.ui.collapsed=state.conv.ui.collapsed.filter(x=>x!==targetTid);
    if(state.conv.ui.view==='canvas'){invalidate('canvas');focusCard(targetTid)}else{invalidate('panes');revealPane(targetTid)}
    // into the thread's draft: its pane's box and its canvas card's box both show it, and it survives a reload
    const parts=[];
    if(title||safeUrl)parts.push(`From ${title?`**${title}**`:'clip'}${safeUrl?` (${safeUrl})`:''}:`);
    if(text)parts.push('> '+text.replace(/\n/g,'\n> '));
    if(p.question)parts.push(String(p.question).trim());
    const block=parts.filter(Boolean).join('\n\n');
    if(block){const cur=draftOf(targetTid);setDraft(targetTid,cur.trim()?cur.trimEnd()+'\n\n'+block:block)}
    const box=state.conv.ui.view==='canvas'?document.querySelector(`#cv .cnode[data-ctid="${CSS.escape(targetTid)}"] .cask textarea`):paneEls.get(targetTid)&&paneEls.get(targetTid).querySelector('.composer textarea');
    if(box)box.focus({preventScroll:true});
    // its images go with the draft, as if pasted (they used to be dropped here)
    const blobs=(await clipBlobs()).map(x=>x.blob);if(blobs.length)await addPending(targetTid,blobs);
    const bt=targetTid==='main'?'Main':(state.conv.threads[targetTid].title||targetTid);
    toast(`Added to “${trunc(bt,32)}”`);
    return {convId:state.conv.id,convTitle:state.conv.title,threadId:targetTid,branchTitle:bt};
  }
  text=normalizeTweetClipMarkdown(text,safeUrl);
  const readyImgs=[],metas=[];
  for(const {blob,meta} of await clipBlobs()){try{readyImgs.push(await fileToImage(blob));metas.push(meta)}catch(_){}}
  const storedImgs=readyImgs.length?await storeImages(readyImgs):[];
  const anchorImages=storedImgs.map((rec,i)=>({...rec,...(metas[i]||{})}));
  const tid='t'+rid();
  const customBranch=String(p.branchTitle||'').trim();
  const bTitle=trunc(customBranch||title||text.split('\n').find(l=>l.trim())||'Clipping',52);
  const t={id:tid,parent:'main',anchorMsg:'CLIP',anchorText:text,anchorTitle:title,anchorUrl:safeUrl,title:bTitle,colorIdx:(state.conv.nextColor++)%6,created:Date.now()};
  if(customBranch)t.titleKept=true;
  if(anchorImages.length)t.anchorImages=anchorImages;
  state.conv.threads[tid]=t;state.conv.order[tid]=[];
  if(!state.conv.ui.open.includes(tid))state.conv.ui.open.push(tid);
  state.conv.ui.collapsed=state.conv.ui.collapsed.filter(x=>x!==tid);
  if(state.conv.ui.view==='canvas'){invalidate('canvas');focusCard(tid)}else{invalidate('panes');revealPane(tid)}
  invalidate('map');state.dirty=true;await flushNow();
  const pe=paneEls.get(tid),ta=pe&&pe.querySelector('textarea');
  if(p.question)setDraft(tid,String(p.question));
  if(ta)ta.focus({preventScroll:true});
  toast(`Clipped to “${trunc(state.conv.title,32)}”`);
  return {convId:state.conv.id,convTitle:state.conv.title,threadId:tid,branchTitle:bTitle};
}
window.addEventListener('message',async e=>{
  if(e.source!==window||!e.data)return;
  if(e.data.digressClip===1){
    const id=e.data.id;
    try{const r=await ingestClip(e.data.payload);window.postMessage({digressClipAck:1,id,ok:true,...r},location.origin)}
    catch(err){window.postMessage({digressClipAck:1,id,ok:false,error:(err&&err.message)||'Could not clip'},location.origin)}
    return;
  }
  if(e.data.digressClipQuery===1){
    const id=e.data.id;
    try{
      await io.ready;
      const reqConvId=typeof e.data.convId==='string'?e.data.convId.trim():'';
      const conversations=state.convList.filter(c=>!c.trashed).slice().sort((a,b)=>(b.updated||0)-(a.updated||0)).slice(0,100)
        .map(c=>({id:c.id,title:c.title||'Untitled',updated:c.updated||0,hasDoc:!!c.doc}));
      let branches=[];
      if(reqConvId){
        if(state.conv&&state.conv.id===reqConvId)branches=clipBranchesOf(state.conv);
        else{const d=await io.store.get(reqConvId).catch(()=>null);branches=clipBranchesOf(d)}
      }else if(state.conv){
        branches=clipBranchesOf(state.conv);
      }
      window.postMessage({
        digressClipQueryAck:1,id,ok:true,
        currentConvId:state.conv?state.conv.id:'',
        currentConvTitle:state.conv?(state.conv.title||'Untitled'):'',
        currentThreadId:state.conv?(curPane()||'main'):'main',
        conversations,branches,
      },location.origin);
    }catch(err){window.postMessage({digressClipQueryAck:1,id,ok:false,error:(err&&err.message)||'Query failed'},location.origin)}
    return;
  }
  if(e.data.digressClipFocus===1){
    const id=e.data.id;
    try{
      await io.ready;
      const cid=typeof e.data.convId==='string'?e.data.convId.trim():'';
      const tid=typeof e.data.threadId==='string'?e.data.threadId.trim():'';
      if(cid&&(!state.conv||state.conv.id!==cid))await openConv(cid);
      if(tid&&state.conv&&state.conv.threads[tid]){
        if(!state.conv.ui.open.includes(tid))state.conv.ui.open.push(tid);
        state.conv.ui.collapsed=state.conv.ui.collapsed.filter(x=>x!==tid);
        if(state.conv.ui.view==='canvas'){invalidate('canvas');focusCard(tid)}else{invalidate('panes');revealPane(tid)}
      }
      window.postMessage({digressClipFocusAck:1,id,ok:true},location.origin);
    }catch(err){window.postMessage({digressClipFocusAck:1,id,ok:false,error:(err&&err.message)||'Focus failed'},location.origin)}
  }
});


async function openPdfFromBlob(blob,name,source){
  const nm=String(name||'Document').trim()||'Document';
  const c=newConv();c.title=nm;c.autoTitle=nm;c.doc={kind:'pdf',name:nm};
  if(source)c.doc.source=source;
  c.ui.open=['doc','main'];
  const stored=await storeDocFile(c,'pdf',blob,null);
  cacheDocBlob(c.id,await blob.arrayBuffer());
  setConv(c);state.dirty=true;await flushNow();
  toast(`Opened “${trunc(nm,40)}”`);
  if(!stored)toast('The document couldn’t be stored here, so you’ll need to attach it again after a reload.');
  return {convId:c.id,convTitle:c.title};
}
  return {
    DOC_STARTERS, get docState() { return docState; }, set docState(v) { docState = v; },
    docView, docViewReady, docBlobCache, cacheDocBlob, destroyDoc, docPagesLabel, docBranches,
    loadScript, docThumbUrl, startDoc, docReady, docPaneEl, updateDocHeader, renderDocPane,
    buildPdfPages, pdfTrimOn, togglePdfTrim, refreshDocAnchors, openDocPane, scrollDocToPage, READ_LINE, noteDocSpot, flushDocSpot,
    sampleDocSpot, docSpotPending, docSpotStale, docSpotNow, putDocSpot, keepDocZoom, placeMark, markButton, closeMarkMenu, goToMark, renameDocMark, removeDocMark, docMarkDisplay, markLabel, goToPage, goToDocPart, goToEarlier, citeInfo,
    revealDocAnchor, linkPages, peekFolderRef, get lastDocSeen() { return lastDocSeen; }, set lastDocSeen(v) { lastDocSeen = v; },
    pageText, docTooLong, runDocTool, trailText,
    docReads, storeDocFile, addFilesToFolder, openDocModal, closeDocModal, docImgRef, docImgAlt, shotDiagram, shotDocRegion,
    docBoxText, docImageRec, ingestClip, clipBranchesOf, articleToMarkdown, openPdfFromBlob,
  };
}
