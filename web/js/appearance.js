import { ic } from './icons.js';

// Digress and the tour use the same menu and pre-paint functions. The host owns
// the settings object, persistence and any content that needs re-rendering.
export function createAppearance({ settings, saveSettings, syncWikiTheme, onThemeChange }) {
  const themeB=document.querySelector('#themeB');themeB.innerHTML=ic('palette')+'<b class="mlbl">Appearance</b>';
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
  document.body.appendChild(themeMenu);
  // each folded header names the choice in it ("Nord"), so you can see what's picked without opening it
  function themeHeads(){
    for(const h of themeMenu.querySelectorAll('.thgrp')){
      const ck=h.nextElementSibling.querySelector('button[aria-checked=true]');h.querySelector('.thcur').textContent=ck?ck.children[1].textContent:'';
    }
  }
  // Keep the palette button reachable when several groups are open on a phone.
  // Opened farther down from ⋯, the menu can move up to use the whole viewport.
  function placeThemes(){
    const r=themeB.getBoundingClientRect(),vh=(window.visualViewport?visualViewport.height:innerHeight);
    const top=r.bottom+6;
    themeMenu.style.maxHeight=(vh-8-(top<=vh/3?top:8))+'px';
    const h=themeMenu.offsetHeight;
    themeMenu.style.top=Math.max(8,Math.min(top,vh-h-8))+'px';
    themeMenu.style.left=Math.max(8,Math.min(innerWidth-themeMenu.offsetWidth-8,r.right-themeMenu.offsetWidth))+'px';
  }
  addEventListener('resize',()=>{if(themeMenu.classList.contains('open'))placeThemes()});
  function setPdfLook(id,keep){applyPdfLook(id);if(keep){settings.pdf=document.documentElement.dataset.pdf;saveSettings();themeMenu.querySelectorAll('button[data-pdf]').forEach(b=>b.setAttribute('aria-checked',b.dataset.pdf===settings.pdf?'true':'false'));themeHeads()}}
  setPdfLook(settings.pdf||'original',true);
  function setFont(id,keep){applyFont(id);if(keep){settings.font=document.documentElement.dataset.font;saveSettings();themeMenu.querySelectorAll('button[data-font]').forEach(b=>b.setAttribute('aria-checked',b.dataset.font===settings.font?'true':'false'));themeHeads()}syncWikiTheme()}
  setFont(settings.font||'default',true);
  function setTheme(id,keep){
    const was=document.documentElement.dataset.theme+'|'+document.documentElement.dataset.mode;id=applyTheme(id);
    if(keep){settings.theme=id;saveSettings();themeMenu.querySelectorAll('button[data-theme]').forEach(b=>b.setAttribute('aria-checked',b.dataset.theme===settings.theme?'true':'false'));themeHeads()}
    const changed=(document.documentElement.dataset.theme+'|'+document.documentElement.dataset.mode)!==was;
    if(changed)onThemeChange();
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
  // Touch browsers can synthesize mouseover at an earlier pointer position
  // just after a tap, previewing a different row from the one just selected.
  const canHover = matchMedia('(any-hover: hover)');
  themeMenu.addEventListener('mouseover',e=>{
    if(!canHover.matches)return;
    const b=e.target.closest('button[data-theme],button[data-pdf],button[data-font]');if(!b)return unpreview();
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
  return { themeB, themeMenu, closeThemes };
}
