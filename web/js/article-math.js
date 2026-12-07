// Preserve raw TeX before Readability and Turndown normalize whitespace and escape punctuation.
// The random placeholders exist only during this import; the saved article contains the original math.
export const TEX_DELIMITERS = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|(?<!\\)\$(?![\s$])((?:\\[^\n]|[^$\\\n])+?)(?<!\s)\$(?!\d)/g;
const DECLARATION = /^\\(?:newcommand|renewcommand|DeclareMathOperator|DeclarePairedDelimiters(?:X|XPP)?)\*?\s*(?:\{(\\[A-Za-z]+)\}|(\\[A-Za-z]+))/;
const LIMIT = 32768;

export function protectArticleTex(doc) {
  const prefix = 'DigressTex' + crypto.getRandomValues(new Uint32Array(4)).join('Z') + 'Z';
  const formulas = [];
  const definitions = [];
  let size = 0;
  for (const el of doc.querySelectorAll('[hidden], [style], #mathjax-macros')) {
    if (!(el.hidden || el.style?.display === 'none' || el.id === 'mathjax-macros') || el.childElementCount) continue;
    const block = el.textContent.trim();
    if (block.length > LIMIT - size) continue;
    const content = block.replace(/^(?:\\\[|\$\$)|(?:\\\]|\$\$)$/g, '');
    const lines = content.split('\n').map(line => line.replace(/(?<!\\)%.*/, '').trim())
      .filter(Boolean);
    if (!lines.length || !lines.every(line => DECLARATION.test(line))) continue;
    definitions.push(...lines);
    size += block.length;
    el.remove();
  }
  for (const el of doc.querySelectorAll('mjx-container[data-digress-tex]')) {
    const tex = (el.getAttribute('data-digress-tex') || '').trim();
    if (!tex) continue;
    const escaped = tex.replace(/(^|[^\\])\$/g, '$1\\$');
    const display = el.getAttribute('data-digress-display') === '1' || el.getAttribute('display') === 'true';
    const raw = display ? `\n\n$$${escaped}$$\n\n` : `$${escaped.replace(/\s+/g, ' ')}$`;
    formulas.push(raw);
    el.replaceWith(doc.createTextNode(prefix + formulas.length + 'Z'));
  }
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  for (let node; (node = walker.nextNode());) {
    if (!/[$\\]/.test(node.data) || node.parentElement.closest('pre,code,script,style,textarea,math,mjx-container,.katex,.katex-display,.mwe-math-element')) continue;
    node.data = node.data.replace(TEX_DELIMITERS, raw => {
      formulas.push(raw);
      return prefix + formulas.length + 'Z';
    });
  }
  return {
    definitionsFor(md) {
      const defs = articleDefinitions(definitions.join('\n'));
      return referencedDefinitions(md, defs).map(def => def.line).join('\n');
    },
    restore: md => md.replace(new RegExp(prefix + '(\\d+)Z', 'g'), (_, n) => formulas[n - 1]),
  };
}

// Pass only declarations reached by this formula to the native TeX engines. No expansion here.
// This keeps ordinary formulas on their original path and identical definitions share cache entries.
export function articleDefinitions(source) {
  const defs = new Map();
  if (typeof source !== 'string' || source.length > LIMIT) return defs;
  for (const line of source.split('\n')) {
    const match = DECLARATION.exec(line);
    if (match) {
      const name = match[1] || match[2];
      defs.set(name, {name, line, body: line.slice(match[0].length)});
    }
  }
  return defs;
}

function referencedDefinitions(tex, defs) {
  if (!defs?.size) return [];
  const needed = new Set();
  const scan = text => {
    for (const [cmd] of text.matchAll(/\\(?:[A-Za-z]+|[^\n])/g)) {
      if (defs.has(cmd)) needed.add(cmd);
    }
  };
  scan(tex);
  // Set iteration also visits dependencies added during the walk, once even for recursive macros.
  for (const name of needed) scan(defs.get(name).body);
  if (!needed.size) return [];
  return [...defs.values()].filter(def => needed.has(def.name));
}

export function formulaDefinitions(tex, defs) {
  if (!defs?.size) return null;
  const referenced = referencedDefinitions(tex, defs);
  if (!referenced.length) return null;
  const lines = [];
  let optionalDefault = false;
  for (const {name, line, body} of referenced) {
    // KaTeX already defines some author names (e.g. \reals). Use a local TeX definition for
    // required arguments so the author's meaning wins in either engine. Optional defaults
    // and mathtools declarations retain their original syntax for MathJax.
    const simple = /^\\(?:re)?newcommand\*?\s*\{/.test(line) && /^\s*(?:\[([0-9])\])?\s*(\{.*\})$/.exec(body);
    if (simple) {
      const args = Array.from({length: Number(simple[1] || 0)}, (_, i) => '#' + (i + 1)).join('');
      lines.push('\\def' + name + args + simple[2]);
    } else {
      if (/^\s*\[\d\]\s*\[/.test(body)) optionalDefault = true;
      lines.push(line);
    }
  }
  return {prefix: lines.join('\n') + '\n', optionalDefault};
}
