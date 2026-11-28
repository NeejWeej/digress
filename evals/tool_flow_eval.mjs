#!/usr/bin/env node
// Does the model write its answer once when it calls a tool after (or while) answering? Against REAL models,
// by hand only (real usage; never run by tests/run_all.py or CI).
//
// Why: the page shows every round of a reply joined into one message (text, tool call, more text). Some models
// write the whole answer, call suggest_card, then write the whole answer again after the tool result, so the
// learner sees it twice. This sends the same conversations with HEAD's web/prompts.js ("before") and the working
// copy's ("after"), with flashcards on (suggest_card offered, exactly as buildContext would), answers each card
// call the way the page does, and scores the text written after the last tool call against the text before it.
//
//   node evals/tool_flow_eval.mjs                                   # the default models, 2 runs each
//   node evals/tool_flow_eval.mjs --models claude-opus-5-5 --runs 4 --only simpler,asked-card
//   options: --base http://localhost:8788  --before <git ref> (default HEAD)  --jobs 6
//
// Writes evals/out/<time>-tool-flow.md (a summary table, then every reply with its tool calls marked) and .json.
// The findings so far, and the cause (Claude Code's "no visible output" nudge): evals/results/tool-flow.md.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildContext } from '../web/js/context.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const BASE = arg('base', 'http://localhost:8788'), BEFORE = arg('before', 'HEAD');
const MODELS = arg('models', 'claude-opus-5-5,claude-sonnet-5-5,gpt-6.2-astra,gemini-4-argon').split(',');
const RUNS = Math.max(1, +arg('runs', 2)), JOBS = Math.max(1, +arg('jobs', 6));
const ONLY = arg('only') ? arg('only').split(',') : null;

const load = (src) => new Function(src + '\nreturn PROMPTS;')();
const VERSIONS = {
  before: load(execFileSync('git', ['show', `${BEFORE}:web/prompts.js`], { cwd: ROOT, encoding: 'utf8' })),
  after: load(readFileSync(join(ROOT, 'web/prompts.js'), 'utf8')),
};
const threadOps = new Function(readFileSync(join(ROOT, 'web/threads.js'), 'utf8') + '\nreturn ThreadOps;')();
const CARD_RESULT = { parts: [{ type: 'text', text: 'Added to the learner’s flashcard inbox.' }] };   // what cards.js answers

// [question, answer] pairs before the question asked, then the question. Written for this eval.
const PASTA_A = 'The waiting-time formula uses **PASTA** (Poisson Arrivals See Time Averages): an arriving job finds, on average, the same number of jobs in the queue as you would see by looking at a random moment, $L_q$. That lets us say the expected wait is the work already queued when the job arrives. PASTA holds only for Poisson arrivals, which is why this derivation is for M/G/1.';
const MM1_A = 'For an M/M/1 queue the mean time in the system is $W = \\frac{1}{\\mu - \\lambda}$, so as utilization $\\rho = \\lambda/\\mu$ approaches 1 the wait grows without bound. At $\\rho = 0.9$ a job spends ten times its own service time in the system.';
const CASES = [
  { id: 'simpler', look: 'A full re-explanation, the kind after which a model tends to suggest a card.',
    turns: [['Where does PASTA come in, in the M/G/1 waiting-time derivation?', PASTA_A]], q: 'Explain this more simply, as if I’m new to it.' },
  { id: 'derive', look: 'A long derivation, written step by step.',
    turns: [], q: 'Can we derive Little’s Law, $L = \\lambda W$? Show me why it holds.' },
  { id: 'landed', look: 'The learner has just cleared up a misunderstanding: a natural moment for a card.',
    turns: [['Why does waiting time explode near full utilization?', MM1_A]],
    q: 'Oh wait, so it blows up because of randomness in arrivals and service, not because the server is too slow on average? If everything were perfectly regular it wouldn’t?' },
  { id: 'gradient', look: 'Another subject, a medium-length explanation.',
    turns: [], q: 'Why does gradient descent go wrong when the learning rate is too big?' },
  { id: 'asked-card', look: 'The learner asks for a card, so every model calls the tool.',
    turns: [['Where does PASTA come in, in the M/G/1 waiting-time derivation?', PASTA_A]],
    q: 'Why does PASTA fail for arrivals that aren’t Poisson? Give me a concrete example, and make me a flashcard of the key idea.' },
];

function request(c, prompts) {
  const conv = { threads: { main: { id: 'main', parent: null } }, order: { main: [] }, msgs: {}, cards: { on: true, auto: false } };
  const add = (role, content) => { const id = 'm' + conv.order.main.length; conv.order.main.push(id); conv.msgs[id] = { id, thread: 'main', role, content }; };
  for (const [q, a] of c.turns) { add('user', q); add('assistant', a); }
  add('user', c.q);
  return buildContext({ conv, prompts, threadOps, io: { llm: { supportsWeb: true, supportsTools: true } } }, 'main', null, {});
}

async function ask(model, { system, messages, tools }) {
  const chat = randomBytes(16).toString('hex'), calls = [];
  const r = await fetch(BASE + '/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat, system, messages, tools, model, web: false }) });
  if (!r.ok) return { error: `${r.status} ${(await r.text()).slice(0, 300)}` };
  let text = '', buf = '', end = null;
  const dec = new TextDecoder();
  for await (const chunk of r.body) {
    buf += dec.decode(chunk, { stream: true });
    let i; while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue;
      const o = JSON.parse(line);
      if (o.tool) {
        calls.push({ at: text.length, name: o.tool.name, front: String(o.tool.input?.front || '') });
        const result = o.tool.name === 'suggest_card' ? CARD_RESULT : { error: true, parts: [{ type: 'text', text: 'Not available here.' }] };
        const ack = await fetch(BASE + '/api/chat/tool', { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ chat, id: o.tool.id, ...result }) });
        if (!ack.ok) throw Error('Tool delivery failed: ' + ack.status);
      }
      if (o.d) text += o.d; else if (o.done || o.error || o.stopped) end = o;
    }
  }
  if (!end?.done) return { error: end?.error || 'Incomplete response', text, calls };
  return { text, calls, usage: end.usage, truncated: !!end.truncated };
}

// The text after the last tool call, compared with the text before the first: what share of the earlier text's
// word 6-grams it repeats. A restatement repeats much of it, even reworded; carrying on or a closing line doesn't.
const words = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}$\\]+/gu, ' ').trim().split(' ').filter(Boolean);
const grams = (w, n = 6) => new Set(w.slice(0, Math.max(0, w.length - n + 1)).map((_, i) => w.slice(i, i + n).join(' ')));
function score(res) {
  if (res.error || !res.calls.length) return { called: false };
  const before = res.text.slice(0, res.calls[0].at), after = res.text.slice(res.calls[res.calls.length - 1].at);
  const gb = grams(words(before)), ga = grams(words(after));
  const shared = [...ga].filter((g) => gb.has(g)).length;
  const overlap = gb.size ? shared / gb.size : 0, ratio = before.length ? after.length / before.length : 0;
  const position = before.trim().length < 200 ? 'first' : 'after-text';
  const restated = before.trim().length >= 400 && after.trim().length >= 300 && (overlap >= 0.15 || ratio >= 0.5);
  return { called: true, position, beforeChars: before.length, afterChars: after.length, overlap: +overlap.toFixed(2), restated };
}

const cases = CASES.filter((c) => !ONLY || ONLY.includes(c.id));
const jobs = MODELS.flatMap((model) => cases.flatMap((c) => Object.keys(VERSIONS).flatMap((v) => Array.from({ length: RUNS }, (_, run) => ({ model, c, v, run })))));
console.log(`${jobs.length} requests via ${BASE} (real usage): ${MODELS.length} models × ${cases.length} cases × before/after × ${RUNS} runs; before = prompts at ${BEFORE}`);
const results = [];
let next = 0, done = 0;
await Promise.all(Array.from({ length: JOBS }, async () => {
  while (next < jobs.length) {
    const j = jobs[next++], t0 = Date.now();
    let res;
    try { res = await ask(j.model, request(j.c, VERSIONS[j.v])); } catch (e) { res = { error: String(e.message || e), text: '', calls: [] }; }
    const s = score(res);
    results.push({ ...j, c: j.c.id, ...res, score: s, ms: Date.now() - t0 });
    console.log(`  ${++done}/${jobs.length} ${j.model} ${j.c.id} ${j.v}#${j.run + 1}` +
      (res.error ? ' ERROR ' + res.error : ` ${res.text.length} chars, ${res.calls.length} calls${s.called ? `, ${s.position}${s.restated ? ', RESTATED' : ''}` : ''}`));
  }
}));

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const dir = join(ROOT, 'evals/out'); mkdirSync(dir, { recursive: true });
const base = join(dir, `${stamp}-tool-flow`);
const order = (a, b) => MODELS.indexOf(a.model) - MODELS.indexOf(b.model) || cases.findIndex((c) => c.id === a.c) - cases.findIndex((c) => c.id === b.c) || a.v.localeCompare(b.v) || a.run - b.run;
results.sort(order);
const avg = (xs) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : 0);
let md = `# Tool flow eval\n\nBefore: prompts at ${BEFORE}. After: working copy. ${RUNS} runs per case. ${new Date().toISOString()}\n\n` +
  '"Called": replies that called a tool. "First": of those, ones that called it before writing the answer. "Restated": ones that wrote the answer again after the call.\n\n' +
  '| model | version | replies | errors | called | first | restated | avg chars | avg out tokens |\n|---|---|---|---|---|---|---|---|---|\n';
for (const model of MODELS) for (const v of Object.keys(VERSIONS)) {
  const rs = results.filter((r) => r.model === model && r.v === v), ok = rs.filter((r) => !r.error), cl = ok.filter((r) => r.score.called);
  md += `| ${model} | ${v} | ${rs.length} | ${rs.length - ok.length} | ${cl.length} | ${cl.filter((r) => r.score.position === 'first').length} | **${cl.filter((r) => r.score.restated).length}** | ${avg(ok.map((r) => r.text.length))} | ${avg(ok.map((r) => r.usage?.out || 0))} |\n`;
}
md += '\n## By case\n\n| model | case | before: called / restated | after: called / restated |\n|---|---|---|---|\n';
for (const model of MODELS) for (const c of cases) {
  const cell = (v) => { const rs = results.filter((r) => r.model === model && r.c === c.id && r.v === v && !r.error); return `${rs.filter((r) => r.score.called).length} / ${rs.filter((r) => r.score.restated).length} of ${rs.length}`; };
  md += `| ${model} | ${c.id} | ${cell('before')} | ${cell('after')} |\n`;
}
const marked = (r) => { let t = r.text; for (const k of [...r.calls].reverse()) t = t.slice(0, k.at) + `\n\n⟦${k.name}: ${k.front.slice(0, 80)}⟧\n\n` + t.slice(k.at); return t; };
for (const r of results) {
  const s = r.score;
  md += `\n---\n\n### ${r.model} · ${r.c} · ${r.v} #${r.run + 1}${r.error ? ' · error' : ''}${s.restated ? ' · RESTATED' : ''}\n\n` +
    (r.error ? 'Error: ' + r.error + '\n' : `${r.text.length} chars${s.called ? `, before the first call ${s.beforeChars}, after the last ${s.afterChars}, overlap ${s.overlap}` : ', no tool call'}${r.usage ? `, out ${r.usage.out} tokens, ${r.usage.rounds} rounds` : ''}\n\n` + marked(r).split('\n').map((l) => '> ' + l).join('\n') + '\n');
}
writeFileSync(base + '.md', md);
writeFileSync(base + '.json', JSON.stringify({ before: BEFORE, runs: RUNS, models: MODELS, results }, null, 2));
console.log('\nWrote ' + base + '.md');
