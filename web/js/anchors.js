import { mathSource } from './text.js';

/* Positions are counted in non-whitespace characters of the reply's visible text (skipping math,
   diagrams and markers), so they survive re-rendering and don't depend on how the browser
   turns a selection into text. */
export const textWalker = (root) => document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
  acceptNode: n => n.parentElement && n.parentElement.closest('svg,.math,.mermaid-box,.wg-box,.wg-away,mjx-container,sup.fn,.dmark') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
});
export const nonWs = (s) => s.replace(/\s+/g, '').length;
export const flatLen = (root) => { const w = textWalker(root); let n, c = 0; while ((n = w.nextNode())) c += nonWs(n.nodeValue); return c; };
export function charPos(root, cont, off) {
  const r = document.createRange(); r.setStart(root, 0); try { r.setEnd(cont, off); } catch (e) { return -1; }
  const w = textWalker(root); let n, c = 0;
  while ((n = w.nextNode())) {
    if (n === cont) { c += nonWs(n.nodeValue.slice(0, off)); break; }
    if (r.comparePoint(n, 0) > 0) break;
    if (r.comparePoint(n, n.nodeValue.length) <= 0) c += nonWs(n.nodeValue); else break;
  }
  return c;
}
// the other way: the text node and offset of the k-th non-whitespace character (counted as charPos counts), or the end
export function charAt(root, k) {
  const w = textWalker(root); let n, c = 0, last = null;
  while ((n = w.nextNode())) { last = n; const s = n.nodeValue; for (let i = 0; i < s.length; i++) { if (/\s/.test(s[i])) continue; if (c === k) return [n, i]; c++; } }
  return last ? [last, last.nodeValue.length] : null;
}

const SEL_BLOCK = 'p,li,div,h1,h2,h3,h4,h5,h6,blockquote,pre,tr';
const SEL_SKIP = '.mermaid-box,.wg-box,.wg-away,sup.fn,.dmark,.acts,button';

// True when rng actually covers part (or all) of a rendered span.math, ignoring zero-width touches at its edges.
function mathSelected(el, rng) {
  if (!rng.intersectsNode(el)) return false;
  const startIn = el.contains(rng.startContainer), endIn = el.contains(rng.endContainer);
  if (startIn && endIn) return !rng.collapsed;
  const hasText = !!el.textContent.trim();
  if (startIn && hasText) {
    const r = document.createRange();
    try { r.setStart(rng.startContainer, rng.startOffset); r.setEnd(el, el.childNodes.length); } catch (_) { return false; }
    if (!r.toString().trim()) return false;
  }
  if (endIn && hasText) {
    const r = document.createRange();
    try { r.setStart(el, 0); r.setEnd(rng.endContainer, rng.endOffset); } catch (_) { return false; }
    if (!r.toString().trim()) return false;
  }
  return true;
}

/* Extract clean selection text (substituting raw TeX from mathSource for touched span.math elements)
   and the [first, last] indices of touched span.math elements within root. Returns { raw: null, math: null }
   when no rendered math is touched so callers can keep the browser's own selection string. */
export function selectionInfo(root, rng) {
  const maths = [...root.querySelectorAll('span.math')];
  if (!maths.length) return { raw: null, math: null };
  const picked = new Set();
  let first = -1, last = -1;
  maths.forEach((m, i) => {
    if (mathSource.has(m) && mathSelected(m, rng)) {
      picked.add(m);
      if (first < 0) first = i;
      last = i;
    }
  });
  if (first < 0) return { raw: null, math: null };
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode(n) {
      if (n.nodeType === 1) {
        if (n.matches(SEL_SKIP)) return NodeFilter.FILTER_REJECT;
        if (n.parentElement && n.parentElement.closest('.math')) return NodeFilter.FILTER_REJECT;
        if (n.matches('span.math') && mathSource.has(n)) return NodeFilter.FILTER_ACCEPT;
        if (n.tagName === 'BR') return NodeFilter.FILTER_ACCEPT;
        if (n.matches('svg,mjx-container')) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_SKIP;
      }
      if (n.parentElement && n.parentElement.closest(SEL_SKIP + ',.math,svg,mjx-container')) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  let out = '', prevBlock = null, n;
  const blockOf = (el) => el && el.closest ? el.closest(SEL_BLOCK) : null;
  while ((n = w.nextNode())) {
    if (n.nodeType === 1) {
      if (n.tagName === 'BR') {
        if (rng.intersectsNode(n) && out && !out.endsWith('\n')) out += '\n';
        continue;
      }
      if (!picked.has(n)) continue;
      const disp = n.classList.contains('display');
      const blk = disp ? n : blockOf(n.parentElement);
      if (out && (disp || (prevBlock && blk !== prevBlock))) {
        if (!out.endsWith('\n')) out += '\n';
      }
      out += mathSource.get(n);
      prevBlock = blk;
      continue;
    }
    if (!rng.intersectsNode(n)) continue;
    const a = n === rng.startContainer ? rng.startOffset : 0;
    const b = n === rng.endContainer ? rng.endOffset : n.nodeValue.length;
    if (b <= a) continue;
    const piece = n.nodeValue.slice(a, b);
    if (!piece) continue;
    const blk = blockOf(n.parentElement);
    if (out && prevBlock && blk !== prevBlock && !out.endsWith('\n')) out += '\n';
    out += piece;
    prevBlock = blk;
  }
  return { raw: out.trim(), math: [first, last] };
}
