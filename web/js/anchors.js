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
