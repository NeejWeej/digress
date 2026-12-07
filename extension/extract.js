// Injected on demand into non-X tabs to grab either the active selection or the full page HTML.
// When MathJax nodes were tagged by the MAIN-world pre-pass, this preserves their TeX for both
// full-page clips and math-containing selections, then cleans up the temporary attributes.
(() => {
  const MATH_SEL = 'mjx-container[data-digress-tex], .katex-display, .katex, .mwe-math-element, math';
  const BLOCK_TAGS = new Set([
    'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DETAILS', 'DIV', 'DL', 'DT',
    'FIGCAPTION', 'FIGURE', 'FOOTER', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER',
    'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'SUMMARY', 'TABLE', 'TR', 'UL',
  ]);

  function mathFromEl(el) {
    if (!el || el.nodeType !== 1) return null;
    const tag = el.nodeName.toUpperCase();
    const cl = el.classList;
    if (tag === 'MJX-CONTAINER' && el.hasAttribute('data-digress-tex')) {
      const t = (el.getAttribute('data-digress-tex') || '').trim();
      if (!t) return null;
      const d = el.getAttribute('data-digress-display') === '1' || el.getAttribute('display') === 'true';
      return { t: t.replace(/(^|[^\\])\$/g, '$1\\$'), d };
    }
    const math = tag === 'MATH' ? el : el.querySelector('math');
    const ann = el.querySelector('annotation[encoding="application/x-tex"]');
    let t = ((ann && ann.textContent) || (math && math.getAttribute('alttext')) || '').trim();
    if (!t) return null;
    const wiki = /^\{\\displaystyle\s([\s\S]*)\}$/.exec(t);
    if (wiki) t = wiki[1].trim();
    const d = cl.contains('katex-display') || el.getAttribute('display') === 'true'
      || (math && math.getAttribute('display') === 'block')
      || (cl.contains('mwe-math-element') && !!el.querySelector('.mwe-math-fallback-image-display'));
    return { t: t.replace(/(^|[^\\])\$/g, '$1\\$'), d };
  }

  function formatTex(m) {
    return m.d ? `\n\n$$${m.t}$$\n\n` : `$${m.t.replace(/\s+/g, ' ')}$`;
  }

  function fragmentToText(root) {
    const out = [];
    const walk = (node) => {
      if (node.nodeType === 3) {
        out.push(node.nodeValue);
        return;
      }
      if (node.nodeType !== 1) return;
      const tag = node.nodeName.toUpperCase();
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') return;
      if (tag === 'BR') { out.push('\n'); return; }
      const m = mathFromEl(node);
      if (m) { out.push(formatTex(m)); return; }
      const isBlock = BLOCK_TAGS.has(tag);
      if (isBlock && out.length && !/\n$/.test(out[out.length - 1])) out.push('\n');
      for (let c = node.firstChild; c; c = c.nextSibling) walk(c);
      if (isBlock && out.length && !/\n$/.test(out[out.length - 1])) out.push('\n');
    };
    walk(root);
    return out.join('')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n[ \t]+/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function extractSelection() {
    const sel = window.getSelection();
    const raw = String(sel || '').trim();
    if (!raw || !sel || !sel.rangeCount) return '';
    let hasMath = false;
    const wrap = document.createElement('div');
    for (let i = 0; i < sel.rangeCount; i++) {
      const r = sel.getRangeAt(i);
      const anc = r.commonAncestorContainer;
      const ancEl = anc && anc.nodeType === 1 ? anc : anc && anc.parentElement;
      const enclosing = ancEl && ancEl.closest ? ancEl.closest(MATH_SEL) : null;
      if (enclosing) {
        const m = mathFromEl(enclosing);
        if (m) {
          hasMath = true;
          wrap.appendChild(document.createTextNode(formatTex(m)));
          continue;
        }
      }
      const frag = r.cloneContents();
      if (frag.querySelector && frag.querySelector(MATH_SEL)) hasMath = true;
      wrap.appendChild(frag);
    }
    if (!hasMath) return raw;
    return fragmentToText(wrap) || raw;
  }

  function cleanup() {
    for (const el of document.querySelectorAll('[data-digress-tex]')) {
      el.removeAttribute('data-digress-tex');
      el.removeAttribute('data-digress-display');
    }
    const holder = document.getElementById('digress-mjx-macros');
    if (holder) holder.remove();
  }

  try {
    const selText = extractSelection();
    if (selText) {
      return { title: document.title || location.hostname, url: location.href, text: selText, hasSelection: true };
    }
    return {
      title: document.title || location.hostname,
      url: location.href,
      html: document.documentElement.outerHTML,
      hasSelection: false,
    };
  } finally {
    cleanup();
  }
})();
