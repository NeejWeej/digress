// Direct Node unit tests for web/js/context.js against the real web/prompts.js and web/threads.js.
// Focuses on high-value invariants: prompt-cache prefix stability, over-budget doc handling
// (tools vs. page-picking), CLIP branch isolation, takeaways/images merging, and system/skill precedence.
import { SOURCE_CASES, sourceFixture } from '../evals/source_cases.mjs';
import { ACTIVITY_CASES, activityFixture } from '../evals/activity_cases.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {
  DOC_FIRST, DOC_TOOL_NAMES, SOURCE_TOOL_NAMES,
  fullSysOf, buildContext, cardToolOf, cardsAuto, cardsSuggest, pathToolOf, pathsSuggest, getWebRefs, pathRefCids, resumeSourceLists, joinParts, appendText, safeDocSource,
} from '../web/js/context.js';
import { execSuggestPaths, MAX_SUGGESTED_PATHS, MAX_COMPOSER_PATHS } from '../web/js/tool-exec.js';

// Load real web/prompts.js and web/threads.js (classic browser globals) into a sandboxed VM.
const sandbox = { window: {} };
sandbox.globalThis = sandbox;
const PROMPTS = vm.runInNewContext(fs.readFileSync(new URL('../web/prompts.js', import.meta.url), 'utf8') + '\n;PROMPTS;', sandbox);
const ThreadOps = vm.runInNewContext(fs.readFileSync(new URL('../web/threads.js', import.meta.url), 'utf8') + '\n;ThreadOps;', sandbox);

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('ok  ', name);
}

function makeEnv(overrides = {}) {
  return {
    conv: {
      id: 'c1',
      title: 'Test conv',
      threads: { main: { id: 'main', parent: null, title: 'Main' } },
      order: { main: [] },
      msgs: {},
    },
    docState: null,
    docView: { current: 1 },
    custom: { prompts: {}, skills: new Map() },
    prompts: PROMPTS,
    threadOps: ThreadOps,
    settings: { web: false },
    io: { llm: { supportsTools: true, supportsWeb: true } },
    ...overrides,
  };
}

test('prompt-cache prefix stability: system prompt is identical across main, reply branch, doc branch, and CLIP branch', () => {
  const pages = ['Page 1 intro about transformers.', 'Page 2 details about scaling.', 'Page 3 experiments.'];
  const env = makeEnv({
    conv: {
      id: 'c1',
      title: 'Paper',
      doc: { name: 'paper.pdf', kind: 'pdf' },
      cards: { on: true },
      threads: {
        main: { id: 'main', parent: null, title: 'Main' },
        bReply: { id: 'bReply', parent: 'main', anchorMsg: 'm2', anchorText: 'dot product', title: 'Dot product' },
        bDoc: { id: 'bDoc', parent: 'main', anchorMsg: 'DOC', anchorPage: 1, anchorText: 'scaling', title: 'Scaling' },
        bClip: { id: 'bClip', parent: 'main', anchorMsg: 'CLIP', anchorText: 'Clipped tweet text', anchorTitle: 'X post', anchorUrl: 'https://x.com/u/status/1', title: 'X post' },
      },
      order: {
        main: ['m1', 'm2'],
        bReply: ['m3'],
        bDoc: ['m4'],
        bClip: ['m5'],
      },
      msgs: {
        m1: { id: 'm1', thread: 'main', role: 'user', content: 'Summarize this paper.' },
        m2: { id: 'm2', thread: 'main', role: 'assistant', content: 'It uses scaled dot product attention.' },
        m3: { id: 'm3', thread: 'bReply', role: 'user', content: 'Why dot product?' },
        m4: { id: 'm4', thread: 'bDoc', role: 'user', content: 'Explain scaling on page 2.' },
        m5: { id: 'm5', thread: 'bClip', role: 'user', content: 'What do you think of this tweet?' },
      },
    },
    docState: { loaded: true, kind: 'pdf', name: 'paper.pdf', pages },
  });

  const cMain = buildContext(env, 'main');
  const cReply = buildContext(env, 'bReply');
  const cDoc = buildContext(env, 'bDoc');
  const cClip = buildContext(env, 'bClip');

  assert.equal(cMain.system, cReply.system);
  assert.equal(cMain.system, cDoc.system);
  assert.equal(cMain.system, cClip.system);
  assert.deepEqual(cMain.docSeen, { of: 3, all: true, tools: true });
  assert.deepEqual(cMain.tools, [...DOC_TOOL_NAMES, 'suggest_card', 'suggest_paths']);
});

test('a frozen diagram view enters only its branch and the general question names the same widget', () => {
  const env = makeEnv(), c = env.conv;
  c.order.main = ['u', 'r'];
  c.msgs.u = {id:'u', role:'user', thread:'main', content:'Explain.'};
  c.msgs.r = {id:'r', role:'assistant', thread:'main', content:'Two diagrams.'};
  for (const id of ['frozen', 'general']) {
    c.threads[id] = {id, parent:'main', anchorMsg:'r', anchorDiagram:2};
    c.order[id] = [id];
    c.msgs[id] = {id, role:'user', thread:id, content:'Why?'};
  }
  Object.assign(c.threads.frozen, {anchorShot:{asset:'saved-view',type:'image/png'},regionText:'Step 4'});
  const context = id => buildContext(env, id).messages;
  const frozen = context('frozen').at(-1).content;
  assert.equal(frozen.find(p => p.type === 'image').ref.asset, 'saved-view');
  assert.match(frozen[0].text, /diagram 2.*Step 4/s);
  assert.match(context('general').at(-1).content, /diagram 2/);
  for (const id of ['main', 'general']) assert.doesNotMatch(JSON.stringify(context(id)), /saved-view|Step 4/);
});

test('cardToolOf: suggest_card only with cards on, suggest not off (missing = on; auto is independent) and a tool-capable model', () => {
  const io = { llm: { supportsTools: true } };
  assert.deepEqual(cardToolOf({ cards: { on: true } }, io), ['suggest_card']);
  assert.deepEqual(cardToolOf({ cards: { on: true, suggest: true } }, io), ['suggest_card']);
  assert.deepEqual(cardToolOf({ cards: { on: true, auto: false } }, io), ['suggest_card']);
  assert.deepEqual(cardToolOf({ cards: { on: true, auto: true, suggest: false } }, io), []);
  assert.deepEqual(cardToolOf({ cards: { on: true, suggest: false } }, io), []);
  assert.deepEqual(cardToolOf({ cards: { on: true, auto: false, suggest: false } }, io), []);
  assert.deepEqual(cardToolOf({ cards: { on: false } }, io), []);
  assert.deepEqual(cardToolOf({ cards: { on: false, suggest: true } }, io), []);
  assert.deepEqual(cardToolOf({}, io), []);
  assert.deepEqual(cardToolOf(null, io), []);
  assert.deepEqual(cardToolOf({ cards: { on: true } }, { llm: { supportsTools: false } }), []);
  assert.deepEqual(cardToolOf({ cards: { on: true } }, io, { tools: false }), []);
});

test('cardsAuto and cardsSuggest: each needs cards on and its own field not false; they ignore each other', () => {
  const T = [undefined, true, false];
  for (const auto of T) for (const suggest of T) {
    const cards = { on: true }; if (auto !== undefined) cards.auto = auto; if (suggest !== undefined) cards.suggest = suggest;
    assert.equal(cardsAuto({ cards }), auto !== false, JSON.stringify(cards));
    assert.equal(cardsSuggest({ cards }), suggest !== false, JSON.stringify(cards));
    assert.equal(cardsAuto({ cards: { ...cards, on: false } }), false);
    assert.equal(cardsSuggest({ cards: { ...cards, on: false } }), false);
  }
  for (const c of [{}, { cards: {} }, null, undefined]) { assert.equal(cardsAuto(c), false); assert.equal(cardsSuggest(c), false); }
});

test('pathToolOf & pathsSuggest: on by default for tool-capable models, off when suggestPaths === false or tools:false', () => {
  const io = { llm: { supportsTools: true } };
  assert.equal(pathsSuggest({}), true);
  assert.equal(pathsSuggest({ suggestPaths: true }), true);
  assert.equal(pathsSuggest({ suggestPaths: false }), false);
  assert.equal(pathsSuggest(null), false);
  assert.deepEqual(pathToolOf({}, io), ['suggest_paths']);
  assert.deepEqual(pathToolOf({ suggestPaths: true }, io), ['suggest_paths']);
  assert.deepEqual(pathToolOf({ suggestPaths: false }, io), []);
  assert.deepEqual(pathToolOf({}, { llm: { supportsTools: false } }), []);
  assert.deepEqual(pathToolOf({}, io, { tools: false }), []);
});

test('execSuggestPaths: validates, dedupes, caps unquoted composer pills at 3 and total paths at 10', () => {
  assert.ok(execSuggestPaths({ paths: [{ question: 'Next?' }] }, { enabled: false }).error);
  assert.ok(execSuggestPaths({ paths: [] }, { enabled: true }).error);
  const input = {
    paths: [
      { question: 'First continuation?', label: 'Next step', kind: 'continue' },
      { question: 'First continuation?', label: 'Duplicate' },
      { question: 'Second branch?', label: 'Side check', kind: 'branch' },
      { question: 'Third pill?' },
      { question: 'Fourth unquoted pill should be dropped?' },
      ...Array.from({ length: 10 }, (_, i) => ({ question: `Detour ${i}?`, quote: `exact phrase ${i}` })),
    ],
  };
  let n = 0;
  const r = execSuggestPaths(input, { enabled: true, makeId: () => `p${++n}` });
  assert.equal(r.error, undefined);
  assert.equal(r.paths.length, MAX_SUGGESTED_PATHS);
  assert.equal(r.paths.filter((p) => !p.quote).length, MAX_COMPOSER_PATHS);
  assert.equal(r.paths[0].kind, 'continue');
  assert.equal(r.paths[1].kind, 'branch');
  assert.equal(r.paths[3].kind, 'branch');
  assert.equal(r.paths[3].quote, 'exact phrase 0');
});

test('prompt-cache stability: toggling Web only affects excludeMid, never earlier turns', () => {
  const env = makeEnv({
    conv: {
      id: 'c1',
      title: 'Web cache',
      threads: { main: { id: 'main', parent: null, title: 'Main' } },
      order: { main: ['u1', 'a1', 'u2', 'a2', 'u3', 'a3'] },
      msgs: {
        u1: { id: 'u1', thread: 'main', role: 'user', content: 'First question', lookAt: 2 },
        a1: { id: 'a1', thread: 'main', role: 'assistant', content: 'First answer', web: true },
        u2: { id: 'u2', thread: 'main', role: 'user', content: 'Second question' },
        a2: { id: 'a2', thread: 'main', role: 'assistant', content: 'Second answer', web: false },
        u3: { id: 'u3', thread: 'main', role: 'user', content: 'Third question' },
        a3: { id: 'a3', thread: 'main', role: 'assistant', content: '', pending: true },
      },
    },
    docView: { current: 9 },   // must NOT affect u1's saved lookAt: 2
  });

  env.settings.web = false;
  const off = buildContext(env, 'main', 'a3');
  env.settings.web = true;
  const on = buildContext(env, 'main', 'a3');

  // Earlier turns are byte-for-byte identical regardless of current settings.web or docView.current
  assert.deepEqual(off.messages.slice(0, 4), on.messages.slice(0, 4));
  assert.ok(off.messages[0].content.includes(PROMPTS.webOn), 'u1 keeps webOn from saved a1.web=true');
  assert.ok(off.messages[0].content.includes(PROMPTS.lookingAt(2)), 'u1 keeps saved lookAt=2');
  assert.ok(!off.messages[2].content.includes(PROMPTS.webOn), 'u2 stays without webOn from saved a2.web=false');
  assert.ok(!off.messages[4].content.includes(PROMPTS.webOn), 'u3 has no webOn when settings.web=false');
  assert.ok(on.messages[4].content.includes(PROMPTS.webOn), 'u3 gets webOn when settings.web=true');
});

test('over-budget document with tools: system stays fixed (TOC + first pages) and branch gets aroundParts in its first message', () => {
  const pages = Array.from({ length: 10 }, (_, i) => `Page ${i + 1}: ` + 'x'.repeat(200));
  const outline = [{ depth: 0, title: 'Intro', page: 1 }, { depth: 0, title: 'Method', page: 7 }];
  const env = makeEnv({
    budget: 500,   // force over-budget without allocating 200KB
    conv: {
      id: 'c1',
      title: 'Big PDF',
      doc: { name: 'big.pdf', kind: 'pdf' },
      threads: {
        main: { id: 'main', parent: null, title: 'Main' },
        b7: { id: 'b7', parent: 'main', anchorMsg: 'DOC', anchorPage: 6, anchorText: 'key passage', title: 'Page 7' },
      },
      order: { main: ['m1'], b7: ['m2'] },
      msgs: {
        m1: { id: 'm1', thread: 'main', role: 'user', content: 'Overview?' },
        m2: { id: 'm2', thread: 'b7', role: 'user', content: 'Explain this part.' },
      },
    },
    docState: { loaded: true, kind: 'pdf', name: 'big.pdf', pages, outline },
  });

  const cMain = buildContext(env, 'main');
  const cBranch = buildContext(env, 'b7');

  assert.equal(cMain.system, cBranch.system, 'system prompt must stay identical across threads');
  assert.ok(cMain.system.includes('<contents>\nIntro … p. 1\nMethod … p. 7\n</contents>'));
  assert.ok(cMain.system.includes(`[p. ${DOC_FIRST}]`));
  assert.ok(!cMain.system.includes('[p. 7]'), 'page 7 must not be in system prompt');
  assert.ok(cMain.system.includes('pp. 4–10'));
  assert.deepEqual(cMain.docSeen, { of: 10, tools: true, pages: `the contents and pp. 1–${DOC_FIRST}` });

  // Branch at page 7 (0-indexed 6) gets pages 6, 7, 8 in its own first user message
  assert.ok(cBranch.messages[0].content.includes('[p. 6]'));
  assert.ok(cBranch.messages[0].content.includes('[p. 7]'));
  assert.ok(cBranch.messages[0].content.includes('[p. 8]'));
  assert.ok(!cBranch.messages[0].content.includes('[p. 5]'));
});

test('over-budget document without tools: page-picking respects budget, includes anchor/keyword pages, and marks every gap', () => {
  const pages = Array.from({ length: 8 }, (_, i) => `Page ${i + 1} ${i === 5 ? 'eigenvalue spectral' : 'filler'} ` + 'a'.repeat(120));
  const env = makeEnv({
    budget: 500,   // fits ~3 pages of ~140 chars each
    io: { llm: { supportsTools: false, supportsWeb: false } },
    conv: {
      id: 'c1',
      title: 'No tools',
      doc: { name: 'book.pdf', kind: 'pdf' },
      threads: { main: { id: 'main', parent: null, title: 'Main' } },
      order: { main: ['m1'] },
      msgs: { m1: { id: 'm1', thread: 'main', role: 'user', content: 'Explain eigenvalue spectral theory' } },
    },
    docState: { loaded: true, kind: 'pdf', name: 'book.pdf', pages },
  });

  const ctx = buildContext(env, 'main');
  assert.equal(ctx.tools, false);
  assert.ok(ctx.system.includes('[p. 1]'), 'always includes p. 1');
  assert.ok(ctx.system.includes('[p. 2]'), 'always includes p. 2');
  assert.ok(ctx.system.includes('[p. 6]'), 'picks keyword-matching p. 6');
  assert.ok(ctx.system.includes('[pp. 3–5 not included]'), 'marks gap before p. 6');
  assert.ok(ctx.system.includes('[pp. 7–8 not included]'), 'marks trailing gap');
  assert.equal(ctx.docSeen.n, 3);
  assert.equal(ctx.docSeen.of, 8);
});

test('CLIP branch isolation: excludes main history and preserves clipped metadata + images', () => {
  const imgRef = { asset: 'abc123', type: 'image/png' };
  const env = makeEnv({
    conv: {
      id: 'c1',
      title: 'Clippings',
      threads: {
        main: { id: 'main', parent: null, title: 'Main' },
        clip1: {
          id: 'clip1', parent: 'main', anchorMsg: 'CLIP',
          anchorText: 'A sharp claim about caching.',
          anchorTitle: 'Alice on X',
          anchorUrl: 'https://x.com/alice/status/42',
          anchorImages: [imgRef],
          title: 'Alice on X',
        },
      },
      order: { main: ['m1', 'm2'], clip1: ['c1q'] },
      msgs: {
        m1: { id: 'm1', thread: 'main', role: 'user', content: 'Unrelated main topic SECRET_MAIN' },
        m2: { id: 'm2', thread: 'main', role: 'assistant', content: 'Unrelated main reply' },
        c1q: { id: 'c1q', thread: 'clip1', role: 'user', content: 'Is this true?' },
      },
    },
  });

  const ctx = buildContext(env, 'clip1');
  assert.equal(ctx.messages.length, 1);
  assert.ok(Array.isArray(ctx.messages[0].content), 'clipped image makes message multipart');
  const allText = ctx.messages[0].content.filter(p => p.type === 'text').map(p => p.text).join('');
  const expectedPrefix = PROMPTS.branch.clip('> A sharp claim about caching.', 'Alice on X', 'https://x.com/alice/status/42', true);
  assert.ok(!allText.includes('SECRET_MAIN'), 'main history must not leak into CLIP branch');
  assert.ok(allText.startsWith(expectedPrefix), 'CLIP prefix includes title, URL, and quoted passage');
  assert.ok(allText.includes('Is this true?'));
  assert.deepEqual(ctx.messages[0].content.find(p => p.type === 'image').ref, imgRef);
});

test('takeaways, pending replies, and images merge cleanly without dropping parts', () => {
  const env = makeEnv({
    conv: {
      id: 'c1',
      title: 'Notes',
      threads: {
        main: { id: 'main', parent: null, title: 'Main' },
        b1: { id: 'b1', parent: 'main', anchorMsg: 'a1', title: 'Side topic' },
      },
      order: { main: ['u1', 'a1', 'n1', 'u2', 'a2'] },
      msgs: {
        u1: { id: 'u1', thread: 'main', role: 'user', content: 'Start' },
        a1: { id: 'a1', thread: 'main', role: 'assistant', content: 'Reply' },
        n1: { id: 'n1', thread: 'main', role: 'note', fromThread: 'b1', content: 'Key takeaway.' },
        u2: { id: 'u2', thread: 'main', role: 'user', content: 'Follow-up', images: [{ asset: 'img1', type: 'image/png' }] },
        a2: { id: 'a2', thread: 'main', role: 'assistant', content: '', pending: true },
      },
    },
  });

  const ctx = buildContext(env, 'main');
  assert.equal(ctx.messages.length, 3);   // u1, a1, merged(n1 + u2); pending a2 skipped
  assert.equal(ctx.messages[2].role, 'user');
  assert.ok(Array.isArray(ctx.messages[2].content));
  const texts = ctx.messages[2].content.filter(p => p.type === 'text').map(p => p.text).join('');
  assert.ok(texts.includes('Side topic') && texts.includes('Key takeaway.') && texts.includes('Follow-up'));
  assert.equal(ctx.messages[2].content.filter(p => p.type === 'image').length, 1);

  appendText(ctx.messages[2], '\nExtra');
  assert.equal(ctx.messages[2].content.at(-1).text, '\nExtra');
  assert.equal(joinParts([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }]), 'ab');
});

test('system prompt & skills precedence: conv.system > custom > default, howDigress always present, deleted skills ignored', () => {
  const skills = new Map([['sk1', { id: 'sk1', name: 'Socratic', description: 'Ask questions', body: 'Guide with questions.' }]]);
  const custom = { prompts: { system: 'Custom default tutor.' }, skills };

  const cDefault = { skills: ['sk1', 'deleted_id'] };
  const s1 = fullSysOf(cDefault, custom, PROMPTS);
  assert.ok(s1.startsWith('Custom default tutor.'));
  assert.ok(s1.includes(PROMPTS.howDigress), 'howDigress is always included');
  assert.ok(s1.includes('Socratic') && s1.includes('Guide with questions.'));
  assert.ok(!s1.includes('deleted_id'));

  const cOwn = { system: 'Conversation-specific tutor.', skills: [] };
  const s2 = fullSysOf(cOwn, custom, PROMPTS);
  assert.ok(s2.startsWith('Conversation-specific tutor.'));
  assert.ok(!s2.includes('Custom default tutor.'));
  assert.ok(s2.includes(PROMPTS.howDigress));
});

test('docPreamble strips query strings, fragments, and credentials from doc.source', () => {
  assert.equal(safeDocSource('https://user:pass@private.example/docs/report.pdf?X-Amz-Signature=secret#page=2'), 'https://private.example/docs/report.pdf');
  assert.equal(safeDocSource('https://arxiv.org/pdf/2401.12345.pdf'), 'https://arxiv.org/pdf/2401.12345.pdf');
  assert.equal(safeDocSource('javascript:alert(1)'), '');

  const env = makeEnv({
    conv: {
      id: 'c_sec',
      title: 'Signed doc',
      doc: { name: 'report.pdf', kind: 'pdf', source: 'https://user:pass@private.example/docs/report.pdf?token=topsecret#frag' },
      threads: { main: { id: 'main', parent: null, title: 'Main' } },
      order: { main: ['m1'] },
      msgs: { m1: { id: 'm1', thread: 'main', role: 'user', content: 'Summarize.' } },
    },
    docState: { loaded: true, kind: 'pdf', name: 'report.pdf', pages: ['Page 1 content.'] },
  });
  const withTools = buildContext(env, 'main');
  assert.ok(withTools.system.includes('https://private.example/docs/report.pdf'));
  assert.ok(!withTools.system.includes('topsecret') && !withTools.system.includes('user:pass'));

  const noTools = buildContext(env, 'main', null, { tools: false });
  assert.ok(noTools.system.includes('https://private.example/docs/report.pdf'));
  assert.ok(!noTools.system.includes('topsecret') && !noTools.system.includes('user:pass'));
});

for (const c of ACTIVITY_CASES) {
  test('reply activity: ' + c.id, () => {
    const { conv, tid } = activityFixture(c), original = structuredClone(conv);
    const docState = c.id === 'figure-tool' ? { loaded: true, kind: 'pdf', name: 'Pilot report', pages: Array(47).fill('Pilot study notes') } : null;
    const env = makeEnv({ conv, docState });
    const ctx = buildContext(env, tid);
    const baseline = buildContext({ ...env, conv: activityFixture(c, false).conv }, tid);
    if (docState) assert.ok(ctx.tools.includes('view_page'));
    if (c.id === 'sibling-page') {
      assert.deepEqual(ctx, baseline);
      assert.ok(!JSON.stringify(ctx.messages).includes('47'));
    } else {
      const receipt = c.id === 'web-source' ? 'web search returned 1 reference (S1)' : 'viewed an image of p. 47';
      if (c.id === 'web-source') baseline.tools = ['suggest_paths', 'get_web_refs'];
      const reply = baseline.messages.find(m => m.content === conv.msgs.reply.content);
      reply.content += '\n\n[Digress activity for this reply: ' + receipt + ']';
      assert.deepEqual(ctx, baseline);
    }
    assert.deepEqual(buildContext(env, tid), ctx);
    assert.deepEqual(conv, original);
  });
}

test('activity distinguishes retrieved text, requested pictures, and search hits; keeps references out of message text', () => {
  const { conv, tid } = activityFixture(ACTIVITY_CASES[0]);
  conv.doc.kind = 'text';
  conv.msgs.reply.reads = [{ t: 'read', a: 2, b: 4 }, { t: 'view', part: true, p: 7 }, { t: 'search', pages: [99] }];
  const urls = Array.from({ length: 21 }, (_, i) => 'https://example.org/' + (i + 1));
  conv.msgs.reply.sources = [urls[0], ...urls].map(url => ({ url }));
  const { messages, sourceLists:lists } = buildContext(makeEnv({ conv }), tid, null, {captureSources:true});
  const { content } = messages.at(-2);
  assert.match(content, /read parts 2–4; requested pictures from part 7/);
  assert.ok(!content.includes('99'));
  assert.ok(!content.includes('https://'));
  assert.ok(content.includes('21 references (S1)'));
  assert.deepEqual(JSON.parse(getWebRefs(lists).parts[0].text).references, urls);
});

function sourceCase(id) {
  return sourceFixture(SOURCE_CASES.find(c => c.id === id));
}

test('source lookup defaults across empty turns, resolves earlier origins, and rejects unknown handles', () => {
  for (const id of ['source-gap', 'source-earlier']) {
    const { conv, tid } = sourceCase(id);
    const env = makeEnv({conv});
    const {sourceLists:lists} = buildContext(env, tid, null, {captureSources:true});
    const ctx = buildContext(env, tid);
    assert.deepEqual(ctx.tools, ['suggest_paths', 'get_web_refs']);
    // Changing every source title and URL must leave the visible request identical.
    const alternate = structuredClone(conv);
    for (const m of Object.values(alternate.msgs)) {
      if (m.sources) m.sources = m.sources.map((_, i) => ({ title: 'Alternate ' + i, url: 'https://example.net/' + i }));
    }
    assert.deepEqual(buildContext(makeEnv({conv: alternate}), tid), ctx);
    assert.equal(Object.hasOwn(ctx, 'sourceLists'), false);
    const first = JSON.parse(getWebRefs(lists, { reply: 'S1' }).parts[0].text);
    assert.equal(first.question, 'How was the Larch study organized?');
    assert.equal(first.references.length, 8);
    assert.ok(first.references[2].endsWith('/r7x-p14'));
    const last = JSON.parse(getWebRefs(lists).parts[0].text);
    assert.equal(last.reply, id === 'source-gap' ? 'S1' : 'S2');
    assert.ok(last.references[2].endsWith(id === 'source-gap' ? '/r7x-p14' : '/j2v-p06'));
    for (const args of [{ reply: 'S3' }, { reply: null }, { reply:'' }, { page:1 }, null]) {
      assert.ok(getWebRefs(lists, args).error);
    }
  }
});

test('source lists follow the fork boundary and skip pending and excluded replies', () => {
  const {conv, tid} = sourceCase('source-sibling');
  const env = makeEnv({conv});
  const sibling = buildContext(env, tid, null, {captureSources:true});
  assert.deepEqual(sibling.tools, ['suggest_paths']);
  assert.ok(getWebRefs(sibling.sourceLists, {reply:'S1'}).error);
  const id = conv.order.left.at(-1);
  conv.threads.child = { id:'child', parent:'left', anchorMsg:id };
  conv.order.child = [];
  const {sourceLists:lists} = buildContext(env, 'child', null, {captureSources:true});
  assert.equal(lists.length, 1);
  // Later parent history and its references stay beyond the child's fork.
  conv.order.left.push('later');
  conv.msgs.later = { id:'later', thread:'left', role:'assistant', content:'Later answer', sources:[{url:'https://later.example/'}] };
  assert.deepEqual(buildContext(env, 'child', null, {captureSources:true}).sourceLists, lists);
  assert.deepEqual(buildContext(env, 'child', id).tools, ['suggest_paths']);
  conv.msgs[id].pending = true;
  assert.deepEqual(buildContext(env, 'child').tools, ['suggest_paths']);
});

test('handles are request scoped, exact URLs survive, and tool-free connections get count only', () => {
  const {conv, tid} = sourceCase('source-gap'), env = makeEnv({conv});
  const msg = Object.values(conv.msgs).find(m => m.sources?.length);
  const root = 'https://example.org/doc?key=', url = root + 'x'.repeat(400);
  msg.sources = [null, {url:'file:///x'}, {url:'https://'}, {url, title:url}, {url, title:'Methods'}, {url:root+'2'}];
  const {sourceLists:lists} = buildContext(env, tid, null, {captureSources:true});
  msg.sources.splice(0);
  assert.deepEqual(JSON.parse(getWebRefs(lists).parts[0].text).references, ['Methods — ' + url, root+'2']);
  msg.sources = [{url}];
  for (const opts of [{tools:false}, {}]) {
    if (!('tools' in opts)) env.io.llm.supportsTools = false;
    const ctx = buildContext(env, tid, null, opts);
    assert.equal(ctx.tools, false);
    assert.ok(JSON.stringify(ctx).includes('web search returned 1 reference]'));
    assert.ok(!JSON.stringify(ctx).includes(url));
  }
});

test('reconnect keeps original handle order and fails closed when the requested list disappeared', () => {
  const {conv,tid} = sourceCase('source-earlier');
  const {sourceLists:lists} = buildContext(makeEnv({conv}), tid, null, {captureSources:true});
  const ids = lists.map(x => x.id);
  const missing = resumeSourceLists(ids, [lists[0]]);
  assert.ok(getWebRefs(missing).error);
  assert.ok(getWebRefs(missing, {reply:'S2'}).error);
  assert.equal(JSON.parse(getWebRefs(missing,{reply:'S1'}).parts[0].text).question, lists[0].question);
  assert.equal(JSON.parse(getWebRefs(resumeSourceLists(ids,[...lists].reverse())).parts[0].text).question, lists[1].question);
});

test('whole-Wiki branch gets compact TOC + active page note and read tools without dumping page snapshot; main stays tool-free', () => {
  const toc = '- “Overview” (id: "overview")\n- “Travel Phone” (id: "travel-phone")';
  const viewed = '“Travel Phone” (id: "travel-phone")';
  const env = makeEnv({
    conv: {
      id: 'c_wiki',
      title: 'Travel Kit',
      wiki: {
        pages: {
          overview: { id: 'overview', title: 'Overview', kind: 'md', content: 'SECRET_OVERVIEW_BODY' },
          'travel-phone': { id: 'travel-phone', title: 'Travel Phone', kind: 'md', content: 'SECRET_PHONE_BODY' },
        },
        order: ['overview', 'travel-phone'],
      },
      threads: {
        main: { id: 'main', parent: null, title: 'Main' },
        wWhole: { id: 'wWhole', parent: 'main', anchorMsg: 'WIKI', anchorText: '', anchorWikiToc: toc, anchorWikiViewed: viewed, title: 'Whole wiki Q' },
        wPass: { id: 'wPass', parent: 'main', anchorMsg: 'WIKI', anchorText: 'Lockable phone', anchorWikiPage: 'travel-phone', anchorWikiTitle: 'Travel Phone', anchorWikiSnap: 'SECRET_PHONE_BODY', anchorWikiToc: '- “Overview” (id: "overview")', title: 'Passage Q' },
      },
      order: { main: ['u1'], wWhole: ['wq1'], wPass: ['wp1'] },
      msgs: {
        u1: { id: 'u1', thread: 'main', role: 'user', content: 'General chat' },
        wq1: { id: 'wq1', thread: 'wWhole', role: 'user', content: 'What gaps am I missing?' },
        wp1: { id: 'wp1', thread: 'wPass', role: 'user', content: 'Does this work with eSIM?' },
      },
    },
  });

  const mainCtx = buildContext(env, 'main');
  assert.deepEqual(mainCtx.tools, ['suggest_paths'], 'main thread does not receive Wiki tools');

  const wholeCtx = buildContext(env, 'wWhole');
  assert.ok(Array.isArray(wholeCtx.tools) && wholeCtx.tools.includes('wiki_read_page') && wholeCtx.tools.includes('wiki_list_pages'));
  const wholeText = wholeCtx.messages[0].content;
  assert.ok(wholeText.includes('Overview') && wholeText.includes('travel-phone'), 'whole-Wiki branch includes TOC');
  assert.ok(wholeText.includes('currently had “Travel Phone” (id: "travel-phone") open'), 'whole-Wiki branch notes active page');
  assert.ok(!wholeText.includes('SECRET_PHONE_BODY') && !wholeText.includes('SECRET_OVERVIEW_BODY'), 'whole-Wiki branch does not dump full page snapshots');
  assert.equal(ThreadOps.signature(env.conv, 'wq1'), ThreadOps.signature(env.conv, 'wq1'));

  const passCtx = buildContext(env, 'wPass');
  assert.ok(passCtx.messages[0].content.includes('SECRET_PHONE_BODY'), 'passage branch keeps active page excerpt');
  assert.ok(passCtx.messages[0].content.includes('Other Wiki pages in this conversation:'), 'passage branch also sees other pages list');
});

test('cross-conversation @ references unlock unified source tools without mutating system prompt and respect branch boundaries', () => {
  const env = makeEnv({
    conv: {
      id: 'c_cur',
      title: 'Current chat',
      threads: {
        main: { id: 'main', parent: null, title: 'Main' },
        bRef: { id: 'bRef', parent: 'main', anchorMsg: 'a1', anchorText: 'reply', title: 'With ref' },
        bOther: { id: 'bOther', parent: 'main', anchorMsg: 'a1', anchorText: 'reply', title: 'Sibling without ref' },
      },
      order: { main: ['u1', 'a1'], bRef: ['u2'], bOther: ['u3'] },
      msgs: {
        u1: { id: 'u1', thread: 'main', role: 'user', content: 'Hello' },
        a1: { id: 'a1', thread: 'main', role: 'assistant', content: 'Hi there' },
        u2: {
          id: 'u2', thread: 'bRef', role: 'user', content: 'Compare with “Trust and Enforcement”',
          refs: [{ cid: 'c_coase', kind: 'branch', tid: 'b9', title: 'Trust and Enforcement', sub: 'Coase 1937', snap: 'User:\nWhy foundries?\n\nAssistant:\nTransaction costs.' }],
        },
        u3: { id: 'u3', thread: 'bOther', role: 'user', content: 'Unrelated follow-up' },
      },
    },
  });

  const mainCtx = buildContext(env, 'main');
  const refCtx = buildContext(env, 'bRef');
  const sibCtx = buildContext(env, 'bOther');

  assert.equal(refCtx.system, mainCtx.system, 'system prompt stays cache-identical when @ refs are used');
  assert.deepEqual(refCtx.tools, [...SOURCE_TOOL_NAMES, 'suggest_paths'], 'unified source tools enabled on ref path');
  assert.deepEqual(sibCtx.tools, ['suggest_paths'], 'sibling branch without @ refs does not get source tools');
  assert.deepEqual(pathRefCids(env.conv, 'bRef', null, ThreadOps), ['c_coase']);
  assert.deepEqual(pathRefCids(env.conv, 'bOther', null, ThreadOps), []);

  const userTurn = refCtx.messages.at(-1).content;
  assert.ok(userTurn.includes('<referenced-source source="c_coase"'), 'referenced source block included inline');
  assert.ok(userTurn.includes('Transaction costs.'), 'frozen snapshot included inline');
  assert.ok(userTurn.includes('#ref=c/c_coase/t/b9'), 'exact peek link target provided');
  assert.ok(userTurn.includes('read_source'), 'tool guidance included when tools enabled');

  // Tool-free connection keeps inline snapshot and omits source tools
  const noToolsCtx = buildContext(env, 'bRef', null, { tools: false });
  assert.equal(noToolsCtx.tools, false);
  assert.ok(noToolsCtx.messages.at(-1).content.includes('Transaction costs.'));
  assert.ok(!noToolsCtx.messages.at(-1).content.includes('read_source'));

  // Same-conversation @ ref (e.g., referencing another branch in this conv) also enables source tools on that path
  env.conv.msgs.u3.refs = [{ cid: 'c_cur', kind: 'branch', tid: 'bRef', title: 'With ref', sub: 'This conversation', snap: 'User:\nCompare with Coase' }];
  const sameCtx = buildContext(env, 'bOther');
  assert.equal(sameCtx.system, mainCtx.system, 'same-conversation @ ref keeps system prompt cache-identical');
  assert.deepEqual(sameCtx.tools, [...SOURCE_TOOL_NAMES, 'suggest_paths'], 'same-conversation @ ref enables unified source tools');
  assert.deepEqual(pathRefCids(env.conv, 'bOther', null, ThreadOps), ['c_cur']);
  assert.ok(sameCtx.messages.at(-1).content.includes('<referenced-source source="c_cur"'));
});

test('buildContext checks per-model supportsWebFor(opts.model) instead of live picker supportsWeb', () => {
  const conv = {
    id: 'c_web',
    title: 'Web test',
    threads: { main: { id: 'main', parent: null, title: 'Main' } },
    order: { main: ['u1', 'a1'] },
    msgs: {
      u1: { id: 'u1', thread: 'main', role: 'user', content: 'Latest news?' },
      a1: { id: 'a1', thread: 'main', role: 'assistant', content: '', pending: true },
    },
  };
  const env = makeEnv({
    conv,
    settings: { web: true },
    io: {
      llm: {
        supportsTools: true,
        supportsWeb: true, // e.g., picker is currently on Claude
        supportsWebFor: (id) => !String(id || '').startsWith('compat:'),
      },
    },
  });
  const compatCtx = buildContext(env, 'main', 'a1', { model: 'compat:llama3.2' });
  assert.ok(!compatCtx.messages[0].content.includes(PROMPTS.webOn), 'compat model omits webOn even when picker supportsWeb is true');

  env.io.llm.supportsWeb = false; // e.g., picker is currently on compat
  const nativeCtx = buildContext(env, 'main', 'a1', { model: 'claude-opus-5-5' });
  assert.ok(nativeCtx.messages[0].content.includes(PROMPTS.webOn), 'native model keeps webOn even when picker supportsWeb is false');
});

console.log(`\nall passed (${passed} tests)`);
