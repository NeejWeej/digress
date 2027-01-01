// Direct Node unit tests for pure client ES modules (web/js/fsrs.js, web/js/text.js, web/js/share.js).
// Runs in milliseconds with no browser; invoked by tests/test_client_modules.py.
import worker from '../demo/shares-worker.mjs';
import { sealSnapshot, openSnapshot, HOSTED_LIMIT } from '../web/js/hosted-share.js';
import assert from 'node:assert/strict';
import { DAY, MIN, fsrsNext, ivlText } from '../web/js/fsrs.js';
import { esc, trunc, texText, stripCiteQuotes, stubTrailingCite, findCitations, plain, pdfTitleOk, passages, indexEntries, idxPages, sigOf, toggleMarkdownCheckbox } from '../web/js/text.js';
import { marked } from 'marked';
import {
  PUBLIC_DEMO_URL, SHARE_GOOD_LEN, SHARE_MAX_LEN,
  encodeSharePayload, decodeSharePayload, buildShareUrl, parseShareHash, shareSizeStatus, sliceBranch, cardInScope, remapConvIds,
  parseInlineImageDataUrl, normalizePageIndex,
  clipBranchMarkdown, formatClipAsDocMarkdown, normalizeTweetClipMarkdown,
  guessDocAndQuestion, extractMsgToDocConv,
  promoteBranchToConv, graftBranchIntoConv, remapCardForMove,
  deterministicRemapConvIds, canonicalConvForSync, convSyncHash,
  preserveLocalDocOnUpdate, applyPersonalFields, mergeSharedUpdate, isCardDuplicate,
} from '../web/js/share.js';
import { offlineCards } from '../web/js/connectors.js';
import fs from 'node:fs';
import vm from 'node:vm';

const ThreadOps = vm.runInNewContext(fs.readFileSync(new URL('../web/threads.js', import.meta.url), 'utf8') + '\nThreadOps;');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log('ok  ', name);
}

// --- fsrs.js ---
test('fsrsNext: new card grades produce monotonic intervals and valid state', () => {
  const now = 1_700_000_000_000;
  const r1 = fsrsNext(null, 1, now);
  const r2 = fsrsNext(null, 2, now);
  const r3 = fsrsNext(null, 3, now);
  const r4 = fsrsNext(null, 4, now);
  assert.equal(r1.fsrs.state, 'learning');
  assert.equal(r1.due, now + MIN);
  assert.equal(r2.fsrs.state, 'learning');
  assert.equal(r2.due, now + 10 * MIN);
  assert.equal(r3.fsrs.state, 'review');
  assert.equal(r4.fsrs.state, 'review');
  assert.ok(r3.due > r2.due && r4.due > r3.due);
  assert.equal(r3.fsrs.reps, 1);
  assert.equal(r3.fsrs.lapses, 0);
});

test('fsrsNext: review card grows stability on Good and lapses on Again', () => {
  const t0 = 1_700_000_000_000;
  const first = fsrsNext(null, 3, t0);
  const t1 = first.due;
  const second = fsrsNext(first.fsrs, 3, t1);
  assert.ok(second.fsrs.S > first.fsrs.S, 'stability should increase after Good');
  assert.equal(second.fsrs.reps, 2);
  assert.equal(second.fsrs.lapses, 0);

  const lapsed = fsrsNext(second.fsrs, 1, second.due);
  assert.equal(lapsed.fsrs.state, 'learning');
  assert.equal(lapsed.fsrs.lapses, 1);
  assert.equal(lapsed.due, second.due + 10 * MIN);
  assert.ok(lapsed.fsrs.S <= second.fsrs.S);
});

test('ivlText formats minutes, hours, days, months, years', () => {
  assert.equal(ivlText(30_000), '1 min');
  assert.equal(ivlText(10 * MIN), '10 min');
  assert.equal(ivlText(3 * 36e5), '3 h');
  assert.equal(ivlText(5 * DAY), '5 d');
  assert.equal(ivlText(60 * DAY), '2 mo');
  assert.equal(ivlText(730 * DAY), '2 y');
});

// --- text.js ---
test('esc escapes HTML entities and trunc normalizes whitespace', () => {
  assert.equal(esc('<a href="x">&\'</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;');
  assert.equal(trunc('  hello   world  ', 20), 'hello world');
  assert.equal(trunc('abcdefghij', 5), 'abcd…');
});

test('texText turns common LaTeX into readable text', () => {
  assert.equal(texText('\\sqrt{d_k}'), '√d_k');
  assert.equal(texText('\\frac{q \\cdot k}{d}'), 'q · k/d');
  assert.equal(texText('\\mathrm{Var}(x) \\le \\infty'), 'Var(x) ≤ ∞');
});

test('stripCiteQuotes and plain clean markdown, math, and exact citations', () => {
  assert.equal(stripCiteQuotes('See [p. 4 "exact phrase"] and [earlier "prior reply"].'), 'See [p. 4] and [earlier].');
  assert.equal(stripCiteQuotes('[part 2 “smart quotes”] and [doc "intro"]'), '[part 2] and [doc]');
  assert.equal(
    stripCiteQuotes('A [p. 33 "higher volume, real time", p. 34, p. 35] and [p. 17–24, p. 25 "same rate!"] and [part 1, part 2 "x"].'),
    'A [p. 33, p. 34, p. 35] and [p. 17–24, p. 25] and [part 1, part 2].',
  );
  const md = '# Heading\n\n- item one\n- item two.\n\nSee [p. 3 "variance"] with $\\sqrt{d}$ and [link](https://example.com).\n\n```js\nconst x = 1;\n```\n';
  const out = plain(md);
  assert.equal(out, 'Heading. item one; item two. See [p. 3] with √d and link. [code]');
});

test('citations handle nested quotes, nested brackets, streaming stubs, and bounds', () => {
  // Nested curly quotes inside straight quotes (and vice versa), plus same-type and escaped quotes
  assert.equal(
    stripCiteQuotes('They [part 3 "summarize this as a “country of geniuses in a datacenter”"].'),
    'They [part 3].',
  );
  assert.deepEqual(
    findCitations('They [part 3 "summarize this as a “country of geniuses in a datacenter”"].').map(c => c.items.map(i => [i.num, i.quote])),
    [[['3', 'summarize this as a “country of geniuses in a datacenter”']]],
  );
  assert.deepEqual(
    findCitations('[part 3 “summarize this as a "country of geniuses"”]').map(c => c.items[0].quote),
    ['summarize this as a "country of geniuses"'],
  );
  assert.deepEqual(
    findCitations('[part 3 "he called it "country of geniuses" in the essay"]').map(c => c.items[0].quote),
    ['he called it "country of geniuses" in the essay'],
  );
  assert.deepEqual(
    findCitations('[part 3 "summarize this as a "country of geniuses""]').map(c => c.items[0].quote),
    ['summarize this as a "country of geniuses"'],
  );
  assert.deepEqual(
    findCitations('[part 3 “he called it “country of geniuses” in the essay”]').map(c => c.items[0].quote),
    ['he called it “country of geniuses” in the essay'],
  );
  assert.deepEqual(
    findCitations('[p. 4 "he said \\"hello\\" loudly"]').map(c => c.items[0].quote),
    ['he said "hello" loudly'],
  );

  // Nested brackets: balanced, unbalanced intervals, brackets with nested quotes, and mixed lists
  assert.deepEqual(
    findCitations('[p. 4 "see [1] and [2] for details"]').map(c => c.items[0].quote),
    ['see [1] and [2] for details'],
  );
  assert.deepEqual(
    findCitations('[p. 4 "the half-open [0, 1) is compact"] and [p. 5 "also (0, 1] works"]').map(c => [c.items[0].num, c.items[0].quote]),
    [['4', 'the half-open [0, 1) is compact'], ['5', 'also (0, 1] works']],
  );
  assert.deepEqual(
    findCitations('[p. 4 "notes [see "Appendix A"] here"] and [p. 5 "next"]').map(c => [c.items[0].num, c.items[0].quote]),
    [['4', 'notes [see "Appendix A"] here'], ['5', 'next']],
  );
  assert.deepEqual(
    findCitations('[p. 3 "he said "yes", 2024"]').map(c => c.items.map(i => [i.num, i.quote])),
    [[['3', 'he said "yes", 2024']]],
  );
  assert.equal(
    stripCiteQuotes('[p. 33 "higher volume [1], “real time”", p. 34, p. 35] and [earlier "she said “hi” [note 2]"]'),
    '[p. 33, p. 34, p. 35] and [earlier]',
  );

  // Bounds: unclosed quote doesn't swallow a following valid citation; overly long quote is rejected
  const unclosed = findCitations('Broken [part 3 "unclosed quote and then [part 4 "real quote"].');
  assert.deepEqual(unclosed.map(c => [c.items[0].num, c.items[0].quote]), [['4', 'real quote']]);
  assert.equal(findCitations(`[p. 4 "${'a'.repeat(450)}"]`).length, 0);

  // Streaming stubs with nested quotes and brackets
  assert.equal(stubTrailingCite('Streaming [part 3 "summarize this as a “country of geniuses”'), 'Streaming [part 3…]');
  assert.equal(stubTrailingCite('Streaming [part 3 "see [1] for'), 'Streaming [part 3…]');
  assert.equal(stubTrailingCite('Streaming [p. 36 "done [1]", p. 37 "half “typed”'), 'Streaming [p. 36, p. 37…]');
  assert.equal(stubTrailingCite('Streaming [p. 12 "done"] and [p. 13 "half'), 'Streaming [p. 12 "done"] and [p. 13…]');
  assert.equal(stubTrailingCite('Streaming [p. 12 "done"] and normal text'), 'Streaming [p. 12 "done"] and normal text');
});

test('pdfTitleOk rejects junk metadata and keeps real titles', () => {
  assert.equal(pdfTitleOk(''), '');
  assert.equal(pdfTitleOk('Untitled'), '');
  assert.equal(pdfTitleOk('Microsoft Word - paper_final_v2.docx'), '');
  assert.equal(pdfTitleOk('/Users/me/Downloads/report.pdf'), '');
  assert.equal(pdfTitleOk('2305.12345v1'), '');
  assert.equal(pdfTitleOk('Slide 1'), '');
  assert.equal(pdfTitleOk('Attention Is All You Need'), 'Attention Is All You Need');
  assert.equal(pdfTitleOk('Microsoft Word - Attention Is All You Need.docx'), 'Attention Is All You Need');
});

test('passages, indexEntries, idxPages, sigOf round-trip cleanly', () => {
  const longPara = Array.from({ length: 40 }, (_, i) => `Sentence number ${i} explains scaled dot-product attention clearly.`).join(' ');
  const ps = passages(longPara);
  assert.ok(ps.length >= 2, 'long paragraph should split into multiple overlapping passages');
  assert.equal(ps[0].o, 0);
  assert.ok(ps[1].o > 0 && ps[1].x.length > ps[1].o);

  const conv = {
    title: 'Transformers',
    threads: { main: { id: 'main', parent: null }, b1: { id: 'b1', parent: 'main', title: 'Scaling', anchorText: 'sqrt(d)' } },
    msgs: { m1: { id: 'm1', thread: 'main', role: 'user', content: 'Why scale?' }, m2: { id: 'm2', thread: 'main', role: 'assistant', content: 'To keep variance at 1.' } },
  };
  const pages = ['Page one intro text.', longPara];
  const entries = indexEntries(conv, pages);
  assert.ok(entries.some(e => e.k === 'ct' && e.x === 'Transformers'));
  assert.ok(entries.some(e => e.k === 'h' && e.x === 'sqrt(d)'));
  assert.ok(entries.some(e => e.k === 'q' && e.x === 'Why scale?'));
  assert.ok(entries.some(e => e.k === 'a' && e.x === 'To keep variance at 1.'));
  const rebuilt = idxPages({ e: entries });
  assert.equal(rebuilt.length, 2);
  assert.equal(rebuilt[0], 'Page one intro text.');
  assert.equal(rebuilt[1], longPara);
  assert.equal(sigOf(entries), sigOf(entries));
});

test('sigOf notices a same-length one-character change at any position', () => {
  const base = Array.from({ length: 30 }, (_, i) => ({ k: 'a', x: `passage number ${i} about attention` }));
  const s0 = sigOf(base);
  for (let at = 0; at < 9; at++) {   // consecutive positions, so every residue mod 3 (the old signature sampled every third character)
    const e = base.map((x) => ({ ...x })); const x = e[7].x; e[7].x = x.slice(0, 5 + at) + (x[5 + at] === 'q' ? 'w' : 'q') + x.slice(6 + at);
    assert.equal(e[7].x.length, base[7].x.length);
    assert.notEqual(sigOf(e), s0, `value change ${at}`);
  }
});

// --- share.js ---
await test('share.js: encode/decode round-trips conversations and parses #share= hashes', async () => {
  const sample = { digress: 1, conversations: [{ id: 'c1', title: 'Hello 🌍', msgs: { m1: { role: 'user', content: 'Hi' } } }], cards: [], files: {} };
  const { token, gzBytes } = await encodeSharePayload(sample);
  assert.ok(token.length > 0 && /^[A-Za-z0-9_-]+$/.test(token) && gzBytes > 0);
  const url = buildShareUrl(token, 'https://box.ts.net/#old');
  assert.ok(url.startsWith('https://box.ts.net/#share='));
  assert.equal(parseShareHash(new URL(url).hash), token);
  assert.equal(parseShareHash('#c=abc123'), null);
  assert.equal(parseShareHash('#share=' + token + '&extra=1'), token);
  const decoded = await decodeSharePayload(token);
  assert.deepEqual(decoded, sample);
  assert.ok(buildShareUrl(token).startsWith(PUBLIC_DEMO_URL + '#share='));
});

await test('share.js: shareSizeStatus classifies good, warn, and over limits', () => {
  assert.equal(shareSizeStatus(1200).level, 'good');
  assert.equal(shareSizeStatus(1200).ok, true);
  assert.equal(shareSizeStatus(SHARE_GOOD_LEN + 500).level, 'warn');
  assert.equal(shareSizeStatus(SHARE_GOOD_LEN + 500).ok, true);
  assert.equal(shareSizeStatus(SHARE_MAX_LEN + 1).level, 'over');
  assert.equal(shareSizeStatus(SHARE_MAX_LEN + 1).ok, false);
});

await test('share.js: decodeSharePayload blocks gzip bombs and rejects invalid tokens', async () => {
  const big = { digress: 1, pad: 'A'.repeat(100_000) };
  const { token } = await encodeSharePayload(big);
  await assert.rejects(() => decodeSharePayload(token, 10_000), /too large/);
  await assert.rejects(() => decodeSharePayload('not valid base64!!!'), /Invalid/);
  await assert.rejects(() => decodeSharePayload('YWJjZA'), /Not a gzipped/);
});

await test('share.js: sliceBranch prunes sibling branches and truncates ancestors cleanly', () => {
  const conv = {
    id: 'c1', title: 'Big chat',
    threads: {
      main: { id: 'main', parent: null, title: 'Main thread', colorIdx: -1 },
      b1: { id: 'b1', parent: 'main', anchorMsg: 'a1', anchorText: 'alpha', title: 'Alpha branch', colorIdx: 0 },
      b1a: { id: 'b1a', parent: 'b1', anchorMsg: 'a2', anchorText: 'sub', title: 'Sub branch', colorIdx: 1 },
      b2: { id: 'b2', parent: 'main', anchorMsg: 'a3', anchorText: 'beta', title: 'Other branch', colorIdx: 2 },
      clip1: { id: 'clip1', parent: 'main', anchorMsg: 'CLIP', anchorText: 'A tweet', anchorUrl: 'https://x.com/1', title: 'Clip 1', colorIdx: 3 },
      clip2: { id: 'clip2', parent: 'main', anchorMsg: 'CLIP', anchorText: 'Another', anchorUrl: 'https://x.com/2', title: 'Clip 2', colorIdx: 4 },
    },
    msgs: {
      u1: { id: 'u1', thread: 'main', role: 'user', content: 'Q1' },
      a1: { id: 'a1', thread: 'main', role: 'assistant', content: 'A1 alpha' },
      u3: { id: 'u3', thread: 'main', role: 'user', content: 'Q2 after fork' },
      a3: { id: 'a3', thread: 'main', role: 'assistant', content: 'A2 beta' },
      u2: { id: 'u2', thread: 'b1', role: 'user', content: 'Why alpha?' },
      a2: { id: 'a2', thread: 'b1', role: 'assistant', content: 'Because sub.' },
      u4: { id: 'u4', thread: 'b1a', role: 'user', content: 'Sub Q' },
      u5: { id: 'u5', thread: 'b2', role: 'user', content: 'Sibling Q' },
      uc1: { id: 'uc1', thread: 'clip1', role: 'user', content: 'Thoughts on tweet' },
      uc2: { id: 'uc2', thread: 'clip2', role: 'user', content: 'Other clip' },
    },
    order: { main: ['u1', 'a1', 'u3', 'a3'], b1: ['u2', 'a2'], b1a: ['u4'], b2: ['u5'], clip1: ['uc1'], clip2: ['uc2'] },
  };
  // Reply branch: keeps main up to a1, b1 and its descendant b1a; drops u3/a3 and sibling branches
  const s1 = sliceBranch(conv, 'b1');
  assert.equal(s1.title, 'Alpha branch');
  assert.deepEqual(Object.keys(s1.threads).sort(), ['b1', 'b1a', 'main']);
  assert.deepEqual(s1.order.main, ['u1', 'a1']);
  assert.deepEqual(s1.order.b1, ['u2', 'a2']);
  assert.deepEqual(s1.order.b1a, ['u4']);
  assert.deepEqual(Object.keys(s1.msgs).sort(), ['a1', 'a2', 'u1', 'u2', 'u4']);

  // CLIP branch: leaves main completely empty and drops all other clips and main chatter
  const sc = sliceBranch(conv, 'clip1');
  assert.equal(sc.title, 'Clip 1');
  assert.deepEqual(Object.keys(sc.threads).sort(), ['clip1', 'main']);
  assert.deepEqual(sc.order.main, []);
  assert.deepEqual(sc.order.clip1, ['uc1']);
  assert.deepEqual(Object.keys(sc.msgs), ['uc1']);
});

await test('share.js: remapConvIds replaces untrusted thread/message IDs and keeps tree valid', () => {
  const evilTid = '"><img src=x onerror=alert(1)>';
  const evilMid = '" onmouseover="alert(2)';
  const c = {
    id: 'c1', title: 'Test',
    threads: {
      main: { id: 'main', parent: null, title: 'Main thread', colorIdx: -1 },
      [evilTid]: { id: evilTid, parent: 'main', anchorMsg: evilMid, anchorText: 'hi', title: 'Evil branch', colorIdx: 0 },
      clip1: { id: 'clip1', parent: 'main', anchorMsg: 'CLIP', anchorText: 'clip', title: 'Clip', colorIdx: 1 },
    },
    msgs: {
      [evilMid]: { id: evilMid, thread: 'main', role: 'assistant', content: 'hi there' },
      u2: { id: 'u2', thread: evilTid, role: 'user', content: 'q' },
      a2: { id: 'a2', thread: evilTid, role: 'assistant', content: 'a' },
      n1: { id: 'n1', thread: 'main', role: 'note', fromThread: evilTid, upTo: 'a2', content: 'takeaway' },
      uc: { id: 'uc', thread: 'clip1', role: 'user', content: 'clip q' },
    },
    order: { main: [evilMid, 'n1'], [evilTid]: ['u2', 'a2'], clip1: ['uc'] },
  };
  const { tMap, mMap } = remapConvIds(c);
  assert.equal(tMap.get('main'), 'main');
  assert.ok(!c.threads[evilTid], 'evil thread id removed');
  assert.ok(!c.msgs[evilMid], 'evil msg id removed');
  for (const tid of Object.keys(c.threads)) assert.match(tid, /^[A-Za-z0-9_-]+$/);
  for (const mid of Object.keys(c.msgs)) assert.match(mid, /^[A-Za-z0-9_-]+$/);
  const newEvilTid = tMap.get(evilTid);
  const newEvilMid = mMap.get(evilMid);
  assert.equal(c.threads[newEvilTid].anchorMsg, newEvilMid);
  assert.equal(c.threads[tMap.get('clip1')].anchorMsg, 'CLIP');
  assert.equal(c.msgs[mMap.get('n1')].fromThread, newEvilTid);
  assert.equal(c.msgs[mMap.get('n1')].upTo, mMap.get('a2'));
  assert.deepEqual([...ThreadOps.check(c)], []);
});

await test('threads.js & share.js: cyclic parent graphs terminate cleanly without hanging', () => {
  const cyc = {
    id: 'c1',
    threads: {
      main: { id: 'main', parent: null, title: 'Main' },
      a: { id: 'a', parent: 'b', anchorMsg: 'm1', title: 'A' },
      b: { id: 'b', parent: 'a', anchorMsg: 'm2', title: 'B' },
    },
    msgs: {
      m1: { id: 'm1', thread: 'b', role: 'assistant', content: 'x' },
      m2: { id: 'm2', thread: 'a', role: 'assistant', content: 'y' },
    },
    order: { main: [], a: ['m2'], b: ['m1'] },
  };
  const problems = ThreadOps.check(cyc);
  assert.ok(problems.some((p) => /cycle|not under main/.test(p)), `expected cycle error, got ${problems}`);
  assert.equal(sliceBranch(cyc, 'a'), cyc);
});

await test('share.js: parseInlineImageDataUrl decodes raster images locally and rejects URLs/SVG/oversized', () => {
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const ok = parseInlineImageDataUrl(png);
  assert.equal(ok.type, 'image/png');
  assert.ok(ok.bytes instanceof Uint8Array && ok.bytes.length > 0);
  assert.throws(() => parseInlineImageDataUrl('/api/store/convs'), /Unsupported|Invalid/);
  assert.throws(() => parseInlineImageDataUrl('https://example.com/a.png'), /Unsupported|Invalid/);
  assert.throws(() => parseInlineImageDataUrl('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='), /Unsupported|Invalid/);
  assert.throws(() => parseInlineImageDataUrl('data:text/plain;base64,aGVsbG8='), /Unsupported|Invalid/);
  assert.throws(() => parseInlineImageDataUrl(png, 10), /too large/);
});

await test('share.js: normalizePageIndex accepts bounded non-negative integers and rejects strings/malformed', () => {
  assert.equal(normalizePageIndex(0), 0);
  assert.equal(normalizePageIndex(42), 42);
  assert.equal(normalizePageIndex(-1), null);
  assert.equal(normalizePageIndex(1.5), null);
  assert.equal(normalizePageIndex('0'), null);
  assert.equal(normalizePageIndex('<img src=x onerror=alert(1)>'), null);
  assert.equal(normalizePageIndex(99999999), null);
});

await test('share.js: sliceBranch returns null for missing branch and cardInScope excludes post-fork parent cards', () => {
  const conv = {
    id: 'c1', title: 'Parent',
    threads: {
      main: { id: 'main', parent: null, title: 'Main' },
      b1: { id: 'b1', parent: 'main', anchorMsg: 'm1', title: 'Branch 1' },
    },
    order: { main: ['m1', 'm2'], b1: ['m3'] },
    msgs: {
      m1: { id: 'm1', thread: 'main', role: 'assistant', content: 'Fork point' },
      m2: { id: 'm2', thread: 'main', role: 'assistant', content: 'Private after fork' },
      m3: { id: 'm3', thread: 'b1', role: 'assistant', content: 'Branch reply' },
    },
  };
  assert.equal(sliceBranch(conv, 'nonexistent'), null);
  const sliced = sliceBranch(conv, 'b1');
  assert.ok(sliced && sliced.msgs.m1 && !sliced.msgs.m2 && sliced.msgs.m3);
  assert.equal(cardInScope({ thread: 'main', at: { thread: 'main', msg: 'm1' } }, sliced), true);
  assert.equal(cardInScope({ thread: 'main', at: { thread: 'main', msg: 'm2' } }, sliced), false);
  assert.equal(cardInScope({ thread: 'main', quote: { msg: 'm2', text: 'Private after fork' } }, sliced), false);
  assert.equal(cardInScope({ thread: 'b1', at: { thread: 'b1', msg: 'm3' } }, sliced), true);
});

await test('connectors.js: offlineCards delivers directly when localStorage quota throws and fails loudly if server is also down', async () => {
  const prevLS = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: () => null,
    setItem: () => { throw new Error('QuotaExceededError'); },
  };
  try {
    const sent = [];
    const okStore = offlineCards({
      list: async () => [],
      put: async (id, card) => { sent.push({ id, card }); },
      remove: async () => {},
    });
    await okStore.put('k1', { id: 'k1', front: 'Q', back: 'A' });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].id, 'k1');
    assert.equal(okStore.pending(), 0);

    const failStore = offlineCards({
      list: async () => [],
      put: async () => { throw new Error('network down'); },
      remove: async () => { throw new Error('network down'); },
    });
    await assert.rejects(() => failStore.put('k2', { id: 'k2', front: 'Q2', back: 'A2' }), /Could not save card/);
    assert.equal(failStore.pending(), 1);
    assert.equal(failStore.stuck, true);
  } finally {
    globalThis.localStorage = prevLS;
  }
});

await test('connectors.js: two offlineCards tabs sharing localStorage never roll back a newer synced card', async () => {
  const prevLS = globalThis.localStorage;
  const bag = new Map();
  globalThis.localStorage = {
    getItem: (k) => (bag.has(k) ? bag.get(k) : null),
    setItem: (k, v) => { bag.set(k, String(v)); },
    removeItem: (k) => { bag.delete(k); },
  };
  try {
    let online = false;
    const writes = [];
    const server = {
      list: async () => [],
      put: async (id, card) => {
        if (!online) throw new Error('offline');
        writes.push({ id, rev: card.rev });
      },
      remove: async () => { if (!online) throw new Error('offline'); },
    };
    const tabA = offlineCards(server);
    const tabB = offlineCards(server);
    // Tab A queues older version while offline
    await tabA.put('k1', { id: 'k1', rev: 1, front: 'Old' });
    await tabA.flush();
    assert.equal(writes.length, 0);
    // Server comes back; Tab B saves newer version and drains shared outbox
    online = true;
    await tabB.put('k1', { id: 'k1', rev: 2, front: 'New' });
    await tabB.flush();
    assert.deepEqual(writes, [{ id: 'k1', rev: 2 }]);
    // Tab A reconnects and flushes: must NOT revive rev 1
    await tabA.flush();
    assert.deepEqual(writes, [{ id: 'k1', rev: 2 }]);
    assert.equal(tabA.pending(), 0);
  } finally {
    globalThis.localStorage = prevLS;
  }
});

await test('encrypted snapshots authenticate contents and expire in storage', async () => {
  const file = { privateText: 'an immutable snapshot' };
  const { body, key } = await sealSnapshot(file);
  let stored;
  const env = { UPLOAD_SECRET: 'unit-test', SHARES: {
    put(id, value, options) { stored = { id, value, ...options }; },
    getWithMetadata(id) { return stored?.id === id ? stored : {}; },
    delete(id) { if (stored?.id === id) stored = undefined; },
  } };
  const root = 'https://example.org/shares';
  const upload = (body, token) => worker.fetch(new Request(root, { method: 'POST', body,
    headers: { 'Content-Type': 'application/octet-stream', Authorization: 'Bearer ' + token } }), env);
  assert.equal((await upload(body, 'wrong')).status, 401);
  assert.equal(stored, undefined);
  assert.equal((await upload(new Uint8Array(15 * 1024 * 1024), 'unit-test')).status, 201);
  assert.equal((await upload(new Uint8Array(HOSTED_LIMIT + 1), 'unit-test')).status, 413);
  const response = await upload(body, 'unit-test');
  const receipt = await response.json();
  assert.equal(receipt.expires, stored.expiration * 1000);
  const read = () => worker.fetch(new Request(root + '/' + receipt.id), env);
  const bytes = new Uint8Array(await (await read()).arrayBuffer());
  assert.deepEqual(await openSnapshot(bytes, key), file);
  await assert.rejects(openSnapshot(bytes, (await sealSnapshot(file)).key), /damaged/);
  bytes[bytes.length - 1] ^= 1;
  await assert.rejects(openSnapshot(bytes, key), /damaged/);
  stored.metadata.expires = Date.now() - 1;
  assert.equal((await read()).status, 404);
  const retire = token => worker.fetch(new Request(root + '/' + receipt.id, {
    method: 'DELETE', headers: {Authorization:'Bearer ' + token},
  }), env);
  assert.equal((await retire('wrong')).status, 401);
  assert.ok(stored);
  assert.equal((await retire('unit-test')).status, 204);
  assert.equal(stored, undefined);
  assert.equal((await retire('unit-test')).status, 204);
  env.SHARES.put = () => { throw new Error('quota'); };
  assert.equal((await upload(body, 'unit-test')).status, 503);
});

await test('share.js: sliceBranch drops wiki for non-wiki branches and keeps it for wiki branches', () => {
  const conv = {
    id: 'c1', title: 'Clippings',
    threads: {
      main: { id: 'main', title: 'Main', colorIdx: 0 },
      clip1: { id: 'clip1', parent: 'main', anchorMsg: 'CLIP', anchorText: 'Tweet', title: 'RL clip', colorIdx: 1 },
      w1: { id: 'w1', parent: 'main', anchorMsg: 'WIKI', anchorWikiPage: 'intro', anchorText: 'Overview', title: 'Wiki Q', colorIdx: 2 },
    },
    order: { main: [], clip1: ['m1'], w1: ['m2'] },
    msgs: {
      m1: { id: 'm1', thread: 'clip1', role: 'user', content: 'Explain RL' },
      m2: { id: 'm2', thread: 'w1', role: 'user', content: 'Explain wiki' },
    },
    wiki: { pages: { intro: { id: 'intro', title: 'Intro', kind: 'md', content: 'Hello' } }, order: ['intro'], done: {} },
  };
  const sc = sliceBranch(conv, 'clip1');
  assert.equal(sc.wiki, undefined);
  assert.deepEqual([...ThreadOps.check(sc)], []);
  const sw = sliceBranch(conv, 'w1');
  assert.ok(sw.wiki && sw.wiki.pages.intro);
  assert.deepEqual([...ThreadOps.check(sw)], []);
});

await test('share.js: promoteBranchToConv converts CLIP branch to doc+main or keeps branch shape', () => {
  const src = {
    id: 'c_tw', title: 'Twitter clippings', nextColor: 3, system: 'Be crisp.',
    threads: {
      main: { id: 'main', title: 'Main', colorIdx: 0 },
      clip1: {
        id: 'clip1', parent: 'main', anchorMsg: 'CLIP', anchorTitle: 'GRPO Explained',
        anchorUrl: 'https://x.com/user/status/123', anchorText: 'Group relative policy optimization removes the critic.',
        anchorImages: [{ asset: 'a'.repeat(32), type: 'image/png', w: 400, h: 300 }],
        title: 'GRPO Explained', colorIdx: 1, llm: ['claude-sonnet-5-5', 'medium'],
      },
      sub1: { id: 'sub1', parent: 'clip1', anchorMsg: 'm2', anchorText: 'critic', title: 'Why no critic?', colorIdx: 2 },
    },
    order: { main: [], clip1: ['m1', 'm2'], sub1: ['m3'] },
    msgs: {
      m1: { id: 'm1', thread: 'clip1', role: 'user', content: 'Break this down' },
      m2: { id: 'm2', thread: 'clip1', role: 'assistant', content: 'GRPO uses group baselines instead of a critic.' },
      m3: { id: 'm3', thread: 'sub1', role: 'user', content: 'How does variance behave?' },
    },
  };
  const asDoc = promoteBranchToConv(src, 'clip1', { id: 'c_rl', title: 'RL Notes', clipAsDoc: true, originShares: ['f'.repeat(32)] });
  assert.ok(asDoc && asDoc.promotedAsDoc);
  assert.deepEqual([...ThreadOps.check(asDoc.conv)], []);
  assert.equal(asDoc.conv.doc.kind, 'text');
  assert.equal(asDoc.conv.doc.source, 'https://x.com/user/status/123');
  assert.ok(asDoc.docText.includes('Group relative policy optimization'));
  assert.ok(asDoc.docText.includes('[Image: Clipped image 1](https://digress.invalid/clip-image/1 "digress-image")'));
  assert.equal(asDoc.conv.doc.images['https://digress.invalid/clip-image/1'].asset, 'a'.repeat(32));
  assert.deepEqual(asDoc.conv.order.main, ['m1', 'm2']);
  assert.equal(asDoc.conv.threads.sub1.parent, 'main');
  assert.deepEqual(asDoc.conv.originShares, ['f'.repeat(32)]);
  assert.deepEqual(asDoc.conv.llm, ['claude-sonnet-5-5', 'medium']);

  const asBranch = promoteBranchToConv(src, 'clip1', { id: 'c_rl2', title: 'RL Collection', clipAsDoc: false });
  assert.ok(asBranch && !asBranch.promotedAsDoc);
  assert.equal(asBranch.conv.doc, undefined);
  assert.deepEqual([...ThreadOps.check(asBranch.conv)], []);
  assert.deepEqual(Object.keys(asBranch.conv.threads).sort(), ['clip1', 'main', 'sub1']);
});

await test('share.js: graftBranchIntoConv handles CLIP, message, DOC, and WIKI branches without ID clashes', () => {
  const src = {
    id: 'c_src', title: 'Twitter clippings',
    doc: { kind: 'pdf', name: 'paper.pdf', assetId: '1'.repeat(32) },
    threads: {
      main: { id: 'main', title: 'Main', colorIdx: 0 },
      clip2: { id: 'clip2', parent: 'main', anchorMsg: 'CLIP', anchorTitle: 'PPO vs GRPO', anchorText: 'Comparison thread', title: 'PPO vs GRPO', colorIdx: 1 },
      msgB: { id: 'msgB', parent: 'main', anchorMsg: 'm0', anchorText: 'KL penalty', title: 'KL branch', colorIdx: 2 },
      docB: { id: 'docB', parent: 'main', anchorMsg: 'DOC', anchorPage: 2, anchorRange: { s: 10, e: 20 }, anchorText: 'Equation 4', anchorShot: { asset: '2'.repeat(32), type: 'image/png', w: 100, h: 50 }, title: 'Eq 4', colorIdx: 3 },
      wikiB: { id: 'wikiB', parent: 'main', anchorMsg: 'WIKI', anchorWikiPage: 'rl', anchorWikiTitle: 'RL', anchorWikiSnap: 'Wiki excerpt', anchorText: 'reward', title: 'Reward Q', colorIdx: 4 },
    },
    order: { main: ['m0'], clip2: ['m1'], msgB: ['m2'], docB: ['m3'], wikiB: ['m4'] },
    msgs: {
      m0: { id: 'm0', thread: 'main', role: 'assistant', content: 'KL penalty keeps policy close.' },
      m1: { id: 'm1', thread: 'clip2', role: 'user', content: 'Compare both' },
      m2: { id: 'm2', thread: 'msgB', role: 'user', content: 'Why KL?' },
      m3: { id: 'm3', thread: 'docB', role: 'user', content: 'Explain eq 4' },
      m4: { id: 'm4', thread: 'wikiB', role: 'user', content: 'Explain reward' },
    },
  };
  const dst = {
    id: 'c_dst', title: 'RL Notes', nextColor: 2,
    doc: { kind: 'text', name: 'RL Notes', assetId: '9'.repeat(32) },
    threads: { main: { id: 'main', title: 'Main', colorIdx: 0 }, clip2: { id: 'clip2', parent: 'main', anchorMsg: 'CLIP', anchorText: 'existing', title: 'Existing', colorIdx: 1 } },
    order: { main: [], clip2: ['m1'] },
    msgs: { m1: { id: 'm1', thread: 'clip2', role: 'user', content: 'existing msg' } },
  };
  const gClip = graftBranchIntoConv(src, 'clip2', dst, { originShares: ['e'.repeat(32)] });
  assert.ok(gClip && !gClip.anchorConverted);
  assert.notEqual(gClip.newTid, 'clip2'); // avoided collision
  assert.deepEqual([...ThreadOps.check(gClip.conv)], []);
  assert.equal(gClip.conv.threads[gClip.newTid].anchorMsg, 'CLIP');
  assert.deepEqual(gClip.conv.originShares, ['e'.repeat(32)]);

  const gMsg = graftBranchIntoConv(src, 'msgB', gClip.conv);
  assert.ok(gMsg && gMsg.anchorConverted);
  assert.equal(gMsg.conv.threads[gMsg.newTid].anchorMsg, 'CLIP');
  assert.deepEqual([...ThreadOps.check(gMsg.conv)], []);

  const gDocDiff = graftBranchIntoConv(src, 'docB', gMsg.conv);
  assert.ok(gDocDiff && gDocDiff.anchorConverted);
  assert.equal(gDocDiff.conv.threads[gDocDiff.newTid].anchorMsg, 'CLIP');
  assert.equal(gDocDiff.conv.threads[gDocDiff.newTid].anchorImages[0].asset, '2'.repeat(32));
  assert.deepEqual([...ThreadOps.check(gDocDiff.conv)], []);

  const dstSameDoc = { ...dst, doc: { kind: 'pdf', name: 'paper.pdf', assetId: '1'.repeat(32) } };
  const gDocSame = graftBranchIntoConv(src, 'docB', dstSameDoc);
  assert.ok(gDocSame && !gDocSame.anchorConverted);
  assert.equal(gDocSame.conv.threads[gDocSame.newTid].anchorMsg, 'DOC');
  assert.deepEqual([...ThreadOps.check(gDocSame.conv)], []);

  const gWiki = graftBranchIntoConv(src, 'wikiB', gDocDiff.conv);
  assert.ok(gWiki && gWiki.anchorConverted);
  assert.equal(gWiki.conv.threads[gWiki.newTid].anchorMsg, 'CLIP');
  assert.deepEqual([...ThreadOps.check(gWiki.conv)], []);

  const movedCard = remapCardForMove({ id: 'k1', conv: 'c_src', thread: 'clip2', at: { thread: 'clip2', msg: 'm1' }, front: 'F', back: 'B', status: 'review', fsrs: { s: 10 }, reviews: [{ g: 3 }] }, 'c_dst', 'RL Notes', gClip.tMap, gClip.mMap, 'move');
  assert.equal(movedCard.id, 'k1');
  assert.equal(movedCard.status, 'review');
  assert.equal(movedCard.thread, gClip.newTid);
  const copiedCard = remapCardForMove({ id: 'k1', conv: 'c_src', thread: 'clip2', at: { thread: 'clip2', msg: 'm1' }, front: 'F', back: 'B', status: 'review', fsrs: { s: 10 }, reviews: [{ g: 3 }] }, 'c_dst', 'RL Notes', gClip.tMap, gClip.mMap, 'copy');
  assert.notEqual(copiedCard.id, 'k1');
  assert.equal(copiedCard.status, 'inbox');
  assert.deepEqual(copiedCard.reviews, []);
});

await test('hosted-share.js & worker: PUT /shares/:id updates ciphertext with same key and fresh IV', async () => {
  const v1 = { v: 1, title: 'RL v1' };
  const v2 = { v: 2, title: 'RL v2' };
  const s1 = await sealSnapshot(v1);
  const s2 = await sealSnapshot(v2, s1.key);
  assert.equal(s2.key, s1.key);
  const b1 = new Uint8Array(await s1.body.arrayBuffer());
  const b2 = new Uint8Array(await s2.body.arrayBuffer());
  assert.notDeepEqual(b1.subarray(0, 12), b2.subarray(0, 12)); // fresh IV every time!
  assert.deepEqual(await openSnapshot(b2, s1.key), v2);
  await assert.rejects(() => sealSnapshot(v2, 'bad-key'), /Invalid snapshot key/);

  const store = new Map();
  const env = { UPLOAD_SECRET: 'sec', SHARES: {
    put(id, value, options) { store.set(id, { id, value, ...options }); },
    getWithMetadata(id) { return store.get(id) || {}; },
    delete(id) { store.delete(id); },
  } };
  const root = 'https://example.org/shares';
  const r1 = await worker.fetch(new Request(root, { method: 'POST', body: s1.body,
    headers: { 'Content-Type': 'application/octet-stream', Authorization: 'Bearer sec' } }), env);
  assert.equal(r1.status, 201);
  const { id } = await r1.json();
  const badAuth = await worker.fetch(new Request(root + '/' + id, { method: 'PUT', body: s2.body,
    headers: { 'Content-Type': 'application/octet-stream', Authorization: 'Bearer wrong' } }), env);
  assert.equal(badAuth.status, 401);
  const r2 = await worker.fetch(new Request(root + '/' + id, { method: 'PUT', body: s2.body,
    headers: { 'Content-Type': 'application/octet-stream', Authorization: 'Bearer sec' } }), env);
  assert.equal(r2.status, 200);
  const got = await worker.fetch(new Request(root + '/' + id), env);
  assert.equal(got.status, 200);
  assert.ok(Number(got.headers.get('X-Share-Updated')) > 0);
  assert.deepEqual(await openSnapshot(new Uint8Array(await got.arrayBuffer()), s1.key), v2);
});

await test('share.js: deterministicRemapConvIds + mergeSharedUpdate support multi-step v1->v2->v3 3-way merge', async () => {
  const salt = '0123456789abcdef0123456789abcdef';
  const makeRemote = (ver) => ({
    id: 'c_author', title: 'RL Study', nextColor: 3,
    doc: { kind: 'pdf', name: 'rl.pdf', left: true },
    threads: {
      main: { id: 'main', title: 'Main', colorIdx: 0 },
      ...(ver >= 2 ? { b_auth: { id: 'b_auth', parent: 'main', anchorMsg: 'm2', anchorText: 'policy', title: 'Author branch', colorIdx: 1 } } : {}),
    },
    order: {
      main: ver === 1 ? ['m1', 'm2'] : ver === 2 ? ['m1', 'm2', 'm3'] : ['m1', 'm2', 'm3', 'm4'],
      ...(ver >= 2 ? { b_auth: ['m_b1'] } : {}),
    },
    msgs: {
      m1: { id: 'm1', thread: 'main', role: 'user', content: 'What is RL?' },
      m2: { id: 'm2', thread: 'main', role: 'assistant', content: 'Learning a policy via reward.' },
      ...(ver >= 2 ? {
        m3: { id: 'm3', thread: 'main', role: 'user', content: 'And PPO?' },
        m_b1: { id: 'm_b1', thread: 'b_auth', role: 'user', content: 'Define policy' },
      } : {}),
      ...(ver >= 3 ? { m4: { id: 'm4', thread: 'main', role: 'assistant', content: 'PPO clips ratios.' } } : {}),
    },
    wiki: {
      pages: {
        intro: { id: 'intro', title: 'Intro', kind: 'md', content: ver >= 2 ? 'Updated intro #ref=t/b_auth' : 'Initial intro' },
        ...(ver >= 3 ? { ppo: { id: 'ppo', title: 'PPO', kind: 'md', content: 'PPO page' } } : {}),
      },
      order: ver >= 3 ? ['intro', 'ppo'] : ['intro'],
      done: {},
    },
  });

  const v1 = makeRemote(1);
  const { mMap: mMap1 } = await deterministicRemapConvIds(v1, salt);
  assert.ok(!v1.msgs.m1 && !v1.msgs.m2); // sender IDs replaced
  const localM2 = mMap1.get('m2');
  const base1 = canonicalConvForSync(v1);

  // Recipient attaches their own PDF, sets folder & mark, and adds a local branch off m2!
  const mine1 = JSON.parse(JSON.stringify(v1));
  mine1.id = 'cshare-test';
  mine1.folder = 'My RL';
  mine1.pinned = true;
  mine1.doc = { kind: 'pdf', name: 'rl.pdf', assetId: '7'.repeat(32), mark: ['p', 3, 0.5], marks: { m1: { at: ['p', 3, 0.5], label: 'Bellman eq' } } };
  mine1.threads.t_local = { id: 't_local', parent: 'main', anchorMsg: localM2, anchorText: 'reward', title: 'My local Q', colorIdx: 2 };
  mine1.order.t_local = ['m_local1'];
  mine1.msgs.m_local1 = { id: 'm_local1', thread: 't_local', role: 'user', content: 'My personal follow-up' };

  // v2 arrives with same salt
  const v2 = makeRemote(2);
  await deterministicRemapConvIds(v2, salt);
  assert.equal(v2.order.main[1], localM2); // deterministic ID match!
  const r2 = mergeSharedUpdate(base1, mine1, v2, ThreadOps);
  assert.equal(r2.ok, true);
  assert.deepEqual([...ThreadOps.check(r2.conv)], []);
  assert.ok(r2.conv.threads.t_local && r2.conv.msgs.m_local1); // recipient branch preserved!
  assert.equal(r2.conv.order.main.length, 3); // author's m3 pulled in!
  assert.equal(r2.conv.doc.assetId, '7'.repeat(32)); // recipient's attached PDF preserved!
  assert.equal(r2.conv.doc.left, undefined);
  assert.equal(r2.conv.folder, 'My RL');
  assert.deepEqual(r2.conv.doc.mark, ['p', 3, 0.5]);
  assert.deepEqual(r2.conv.doc.marks, { m1: { at: ['p', 3, 0.5], label: 'Bellman eq' } });

  // v3 arrives: base is v2 (with recipient's doc kept), mine is r2.conv
  const base2 = canonicalConvForSync(preserveLocalDocOnUpdate(mine1, JSON.parse(JSON.stringify(v2))));
  const v3 = makeRemote(3);
  await deterministicRemapConvIds(v3, salt);
  assert.notEqual(await convSyncHash(r2.conv), await convSyncHash(base2)); // still detects recipient's local branch!
  const r3 = mergeSharedUpdate(base2, r2.conv, v3, ThreadOps);
  assert.equal(r3.ok, true);
  assert.deepEqual([...ThreadOps.check(r3.conv)], []);
  assert.ok(r3.conv.threads.t_local && r3.conv.msgs.m_local1); // still preserved across v2->v3!
  assert.equal(r3.conv.order.main.length, 4);
  assert.ok(r3.conv.wiki.pages.ppo);

  // Card dedup
  assert.equal(isCardDuplicate({ front: '  What is RL? ', back: 'Learning policy' }, [{ front: 'what is rl?', back: 'Learning policy' }]), true);
  assert.equal(isCardDuplicate({ front: 'What is PPO?', back: 'Clipped objective' }, [{ front: 'what is rl?', back: 'Learning policy' }]), false);
});

await test('toggleMarkdownCheckbox toggles exact task items across nested, quoted, ordered, CRLF, and fenced code', () => {
  const lex = (s) => marked.lexer(s);
  const md = [
    '- [ ] parent   ',
    '  - [ ] child',
    '    - [x] grandchild',
    '',
    '> - [ ] quoted',
    '>   - [ ] quoted child',
    '> > - [X] double quoted',
    '',
    '- [ ] dup',
    '- [ ] dup',
    '',
    '```md',
    '- [ ] fake in fence',
    '```',
    '',
    '    - [ ] fake indented',
    '',
    '1. [ ] ordered',
    '2. [x] ordered done',
  ].join('\r\n');

  const statesOf = (s) => [...marked.parse(s).matchAll(/<input([^>]*type="checkbox"[^>]*)>/g)].map((m) => m[1].includes('checked'));
  const init = statesOf(md);
  assert.equal(init.length, 10);
  for (let i = 0; i < init.length; i++) {
    const next = toggleMarkdownCheckbox(md, i, !init[i], lex);
    assert.equal(next.length, md.length);
    const after = statesOf(next);
    const diffs = init.map((v, j) => (v !== after[j] ? j : -1)).filter((j) => j >= 0);
    assert.deepEqual(diffs, [i]);
    assert.ok(next.includes('```md\r\n- [ ] fake in fence\r\n```'));
    assert.ok(next.includes('    - [ ] fake indented'));
  }
  // Out-of-bounds index leaves markdown untouched
  assert.equal(toggleMarkdownCheckbox(md, -1, true, lex), md);
  assert.equal(toggleMarkdownCheckbox(md, 99, true, lex), md);
});

await test('ThreadOps.merge merges wiki.state per key and prunes state for deleted pages', () => {
  const base = {
    id: 'c1', title: 'T', created: 1, updated: 1, rev: 1, nextColor: 1,
    threads: { main: { id: 'main', title: 'Main', colorIdx: 0 } },
    msgs: { m1: { id: 'm1', thread: 'main', role: 'user', content: 'hi' } },
    order: { main: ['m1'] },
    wiki: {
      pages: {
        overview: { id: 'overview', title: 'Overview', kind: 'html', content: '<p>a</p>' },
        extra: { id: 'extra', title: 'Extra', kind: 'html', content: '<p>b</p>' },
      },
      order: ['overview', 'extra'],
      done: {},
      state: { overview: { k0: '0' }, extra: { old: '1' } },
      updated: 1,
    },
  };
  const mine = JSON.parse(JSON.stringify(base));
  mine.wiki.state.overview.k1 = 'mine';
  const theirs = JSON.parse(JSON.stringify(base));
  theirs.wiki.state.overview.k2 = 'theirs';
  delete theirs.wiki.pages.extra;
  theirs.wiki.order = ['overview'];
  const { conv } = ThreadOps.merge(base, mine, theirs);
  assert.deepEqual(JSON.parse(JSON.stringify(conv.wiki.state)), { overview: { k0: '0', k1: 'mine', k2: 'theirs' } });
});

await test('ThreadOps.merge merges m.checks per key without changing signature, and canonicalConvForSync strips checks/wiki.state', () => {
  const base = {
    id: 'c1', title: 'T', created: 1, updated: 1, rev: 1, nextColor: 1,
    threads: { main: { id: 'main', title: 'Main', colorIdx: 0 } },
    msgs: {
      m1: { id: 'm1', thread: 'main', role: 'user', content: 'checklist?' },
      m2: { id: 'm2', thread: 'main', role: 'assistant', content: '- [ ] one\n- [ ] two' },
    },
    order: { main: ['m1', 'm2'] },
    wiki: { pages: { o: { id: 'o', title: 'O', kind: 'html', content: '<p>x</p>' } }, order: ['o'], state: { o: { k: '1' } } },
  };
  const mine = JSON.parse(JSON.stringify(base));
  mine.msgs.m2.checks = { '0': true };
  const theirs = JSON.parse(JSON.stringify(base));
  theirs.msgs.m2.checks = { '1': true };
  const { conv } = ThreadOps.merge(base, mine, theirs);
  assert.deepEqual(JSON.parse(JSON.stringify(conv.msgs.m2.checks)), { '0': true, '1': true });
  assert.equal(conv.msgs.m2.content, '- [ ] one\n- [ ] two');
  assert.equal(ThreadOps.signature(conv, 'm2'), ThreadOps.signature(base, 'm2'));
  const canon = canonicalConvForSync(conv);
  assert.equal(canon.msgs.m2.checks, undefined);
  assert.equal(canon.wiki.state, undefined);
});

await test('ThreadOps.merge merges m.marks per key without changing signature, canonicalConvForSync strips marks, and applyPersonalFields preserves them', () => {
  const base = {
    id: 'c1', title: 'T', created: 1, updated: 1, rev: 1, nextColor: 1,
    threads: { main: { id: 'main', title: 'Main', colorIdx: 0 } },
    msgs: {
      m1: { id: 'm1', thread: 'main', role: 'user', content: 'explain?' },
      m2: { id: 'm2', thread: 'main', role: 'assistant', content: '# A\n\nx\n\n# B\n\ny\n\n# C\n\nz' },
    },
    order: { main: ['m1', 'm2'] },
  };
  const mine = JSON.parse(JSON.stringify(base));
  mine.msgs.m2.marks = { '0': true };
  const theirs = JSON.parse(JSON.stringify(base));
  theirs.msgs.m2.marks = { '2': true };
  const { conv } = ThreadOps.merge(base, mine, theirs);
  assert.deepEqual(JSON.parse(JSON.stringify(conv.msgs.m2.marks)), { '0': true, '2': true });
  assert.equal(conv.msgs.m2.content, base.msgs.m2.content);
  assert.equal(ThreadOps.signature(conv, 'm2'), ThreadOps.signature(base, 'm2'));
  const canon = canonicalConvForSync(conv);
  assert.equal(canon.msgs.m2.marks, undefined);
  const target = JSON.parse(JSON.stringify(base));
  applyPersonalFields(conv, target);
  assert.deepEqual(JSON.parse(JSON.stringify(target.msgs.m2.marks)), { '0': true, '2': true });
});

await test('text.js: [quote "..."] parses, strips, and stubs alongside legacy [earlier "..."]', () => {
  const s = 'Claim [quote "verbatim phrase from clip"] and [earlier "prior reply point"].';
  const cites = findCitations(s);
  assert.equal(cites.length, 2);
  assert.equal(cites[0].kind, 'quote');
  assert.equal(cites[0].items[0].quote, 'verbatim phrase from clip');
  assert.equal(cites[1].kind, 'earlier');
  assert.equal(stripCiteQuotes(s), 'Claim [quote] and [earlier].');
  assert.equal(plain(s), 'Claim [quote] and [earlier].');
  assert.equal(stubTrailingCite('Streaming [quote "half typed'), 'Streaming [quote…]');
});

await test('share.js: normalizeTweetClipMarkdown & formatClipAsDocMarkdown upgrade legacy tweets and place images per tweet', () => {
  const legacy = '**Alice** (@alice)\n\nNice.\n- First item\n- Second item\n\n> **Bob** (@bob): Quoted line 1\n> Quoted line 2\n\n---\n\n**Carol** (@carol)\n\nFollowup line 1\nFollowup line 2';
  const norm = normalizeTweetClipMarkdown(legacy, 'https://x.com/carol/status/999');
  assert.ok(norm.includes('## Alice (@alice)'));
  assert.ok(norm.includes('Nice.\n\n- First item\n- Second item'));
  assert.ok(norm.includes('> **Bob** (@bob)\n>\n> Quoted line 1  \n> Quoted line 2'));
  assert.ok(norm.includes('## Carol (@carol)\n\nFollowup line 1  \nFollowup line 2'));
  assert.equal(normalizeTweetClipMarkdown('Just an ordinary paragraph.\n\n---\n\nAnother one.', 'https://example.com/post'), 'Just an ordinary paragraph.\n\n---\n\nAnother one.');

  const doc = formatClipAsDocMarkdown({
    text: legacy,
    title: '@carol thread (2 tweets)',
    url: 'https://x.com/carol/status/999',
    images: [
      { asset: 'a'.repeat(32), type: 'image/png', w: 100, h: 50, tweetIdx: 0, inQuote: true },
      { asset: 'b'.repeat(32), type: 'image/png', w: 100, h: 50 },
    ],
  });
  const idxImg1 = doc.text.indexOf('[Image: Quoted post image 1](https://digress.invalid/clip-image/1 "digress-image")');
  const idxCarol = doc.text.indexOf('## Carol (@carol)');
  const idxImg2 = doc.text.indexOf('[Image: Clipped image 2](https://digress.invalid/clip-image/2 "digress-image")');
  assert.ok(idxImg1 > 0 && idxCarol > idxImg1 && idxImg2 > idxCarol, 'tweet 0 image sits before tweet 1, unslotted image trails at end');
  assert.equal(doc.docImages['https://digress.invalid/clip-image/1'].tweetIdx, undefined);
  assert.equal(doc.docImages['https://digress.invalid/clip-image/1'].asset, 'a'.repeat(32));
});

await test('share.js: guessDocAndQuestion is conservative and extractMsgToDocConv supports both keepReplies and fresh doc', () => {
  // Plain pasted text without unmistakable structure leaves firstQuestion empty.
  const plainGuess = guessDocAndQuestion('Is this true?\n\nHere is a long pasted article with several paragraphs.\n\nSecond paragraph.');
  assert.equal(plainGuess.firstQuestion, '');
  assert.ok(plainGuess.docText.includes('Is this true?'));

  // Clear blockquote (>=120 chars) + single short question fills firstQuestion.
  const bq = '> ' + 'A detailed architectural claim about convolutional video encoders and compact autoregressive decoders operating in real time. '.repeat(2);
  const bqGuess = guessDocAndQuestion(`Is this actually true?\n\n${bq}`);
  assert.equal(bqGuess.firstQuestion, 'Is this actually true?');
  assert.ok(bqGuess.docText.includes('convolutional video encoders'));

  // Clipper "Add to current thread" format fills both cleanly.
  const clipGuess = guessDocAndQuestion('From **Post** (https://example.com/p):\n\n> Quoted source body.\n\nWhat do you think?');
  assert.equal(clipGuess.firstQuestion, 'What do you think?');
  assert.ok(clipGuess.docText.includes('# Post') && clipGuess.docText.includes('Quoted source body.'));

  const src = {
    id: 'c_chat', title: 'Chat', nextColor: 2, system: 'Be concise.',
    threads: {
      main: { id: 'main', title: 'Main', colorIdx: 0 },
      sub1: { id: 'sub1', parent: 'main', anchorMsg: 'm2', anchorText: 'encoder', title: 'Encoder', colorIdx: 1 },
    },
    order: { main: ['m1', 'm2'], sub1: ['m3'] },
    msgs: {
      m1: { id: 'm1', thread: 'main', role: 'user', content: 'Long pasted source text here.', images: [{ asset: '9'.repeat(32), type: 'image/png', w: 20, h: 20 }] },
      m2: { id: 'm2', thread: 'main', role: 'assistant', content: 'Explains the encoder [quote "Long pasted source text"].' },
      m3: { id: 'm3', thread: 'sub1', role: 'user', content: 'Why encoder?' },
    },
  };
  // Refuses keepReplies=true with empty firstQuestion.
  assert.equal(extractMsgToDocConv(src, 'main', 'm1', { docText: 'Source text', firstQuestion: '', keepReplies: true }), null);

  // keepReplies=false produces clean empty-main document conversation with images preserved.
  const freshDoc = extractMsgToDocConv(src, 'main', 'm1', { id: 'c_doc1', title: 'Fresh Doc', docText: 'Source text', keepReplies: false });
  assert.ok(freshDoc && !freshDoc.keptReplies);
  assert.deepEqual([...ThreadOps.check(freshDoc.conv)], []);
  assert.deepEqual(freshDoc.conv.order.main, []);
  assert.equal(freshDoc.conv.doc.images['https://digress.invalid/clip-image/1'].asset, '9'.repeat(32));

  // keepReplies=true keeps m2 + sub1, trims m1 to firstQuestion, moves m1.images into doc.images.
  const withReplies = extractMsgToDocConv(src, 'main', 'm1', { id: 'c_doc2', title: 'With Replies', docText: 'Source text', firstQuestion: 'Explain this', keepReplies: true });
  assert.ok(withReplies && withReplies.keptReplies);
  assert.deepEqual([...ThreadOps.check(withReplies.conv)], []);
  assert.deepEqual(withReplies.conv.order.main, ['m1', 'm2']);
  assert.equal(withReplies.conv.msgs.m1.content, 'Explain this');
  assert.equal(withReplies.conv.msgs.m1.images, undefined);
  assert.equal(withReplies.conv.doc.images['https://digress.invalid/clip-image/1'].asset, '9'.repeat(32));
  assert.equal(withReplies.conv.threads.sub1.parent, 'main');
});

console.log(`\nall passed (${passed} tests)`);
