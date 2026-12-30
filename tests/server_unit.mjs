// Direct Node unit tests for server storage (server/db.mjs) and SSRF/link validation (server/fetchdoc.mjs).
// Runs in milliseconds with no browser; invoked by tests/test_server_unit.py.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { EventEmitter } from 'node:events';
import { openDb } from '../server/db.mjs';
import { publicAddress, looksLikeHtml } from '../server/fetchdoc.mjs';
import {
  decidePermission, chat as antigravityChat, ACP_ENV_NOTE,
  listModels as antigravityListModels, resetModels as antigravityResetModels,
  fetchLimits as antigravityFetchLimits, lockProfileDir,
} from '../server/antigravity.mjs';
import { thoughtPreview } from '../web/js/text.js';

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('ok  ', name);
}
async function testAsync(name, fn) {
  await fn();
  passed++;
  console.log('ok  ', name);
}

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'digress-db-unit-'));
}

// --- server/db.mjs ---
test('db: conversation CRUD, metadata extraction, and optimistic concurrency (409/410)', () => {
  const dir = makeTempDir();
  try {
    const db = openDb(dir);
    const conv = {
      id: 'c1', title: 'Attention', created: 1000, updated: 2000, folder: 'ML', pinned: true,
      threads: {
        main: { id: 'main', parent: null, title: 'Main' },
        b1: { id: 'b1', parent: 'main', title: 'Softmax', colorIdx: 0, pinned: true },
      },
      msgs: { m1: { id: 'm1', role: 'user', content: 'hi' } },
      order: { main: ['m1'], b1: [] },
      doc: { name: 'paper.pdf', assetId: 'a'.repeat(32) },
    };

    const r1 = db.saveConv('c1', conv, '0');
    assert.equal(r1.status, 200);
    assert.equal(r1.rev, 1);

    // Metadata listing matches extracted columns
    const metas = db.listConvMeta();
    assert.equal(metas.length, 1);
    assert.equal(metas[0].id, 'c1');
    assert.equal(metas[0].data.title, 'Attention');
    assert.equal(metas[0].data.folder, 'ML');
    assert.equal(metas[0].data.pinned, true);
    assert.equal(metas[0].data.doc, true);
    assert.equal(metas[0].data.docName, 'paper.pdf');
    assert.equal(metas[0].data.pins.length, 1);
    assert.equal(metas[0].data.pins[0].tid, 'b1');

    // Stale base rev -> 409 Conflict with current snapshot
    const rConflict = db.saveConv('c1', { ...conv, title: 'Stale' }, '0');
    assert.equal(rConflict.status, 409);
    assert.equal(rConflict.current.title, 'Attention');

    // Matching base rev -> 200 and rev increments
    const r2 = db.saveConv('c1', { ...conv, title: 'Attention v2' }, '1');
    assert.equal(r2.status, 200);
    assert.equal(r2.rev, 2);
    assert.equal(db.getRev('convs', 'c1'), 2);

    // Delete then attempt save with non-zero base rev -> 410 Gone
    db.deleteDoc('convs', 'c1');
    const rGone = db.saveConv('c1', conv, '2');
    assert.equal(rGone.status, 410);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('db: FTS5 search ranking, scope filtering, trashed exclusion, and typo fallback', () => {
  const dir = makeTempDir();
  try {
    const db = openDb(dir);
    db.saveConv('c1', { id: 'c1', title: 'Transformers', threads: {}, msgs: {} });
    db.saveConv('c2', { id: 'c2', title: 'Trashed Conv', trashed: Date.now(), threads: {}, msgs: {} });

    db.putDoc('index', 'c1', {
      e: [
        { k: 'ct', x: 'Transformers' },
        { k: 'bt', tid: 'b1', x: 'Scaled dot product' },
        { k: 'a', tid: 'main', mid: 'm1', x: 'Self-attention computes weighted sums over value vectors.' },
        { k: 'a', tid: 'b1', mid: 'm2', x: 'Dividing by square root of dimension stabilizes softmax gradients.' },
        { k: 'd', p: 3, n: 0, o: 0, x: 'Multi-head attention projects queries keys and values linearly.' },
      ],
    });
    db.putDoc('index', 'c2', {
      e: [{ k: 'a', tid: 'main', mid: 'm9', x: 'Stabilizes softmax gradients in trashed conversation.' }],
    });

    // Trashed conversation must never appear in results
    const res1 = db.searchPassages('stabilizes softmax');
    assert.equal(res1.length, 1);
    assert.equal(res1[0].cid, 'c1');
    assert.equal(res1[0].tid, 'b1');
    assert.equal(res1[0].bt, 'Scaled dot product');

    // Thread scope: doc vs specific branch
    const docHits = db.searchPassages('attention', { scope: 'thread', cid: 'c1', tid: 'doc' });
    assert.equal(docHits.length, 1);
    assert.equal(docHits[0].k, 'd');
    assert.equal(docHits[0].p, 3);

    const branchHits = db.searchPassages('attention', { scope: 'thread', cid: 'c1', tid: 'main' });
    assert.equal(branchHits.length, 1);
    assert.equal(branchHits[0].mid, 'm1');

    // Typo-tolerant fallback via fts5vocab (edit distance 1 on >=5 char word)
    const typoHits = db.searchPassages('stabllizes');
    assert.equal(typoHits.length, 1);
    assert.equal(typoHits[0].mid, 'm2');

    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('db: a typo in a multi-word query still needs every word (fuzzy terms are ANDed, not a syntax error)', () => {
  const dir = makeTempDir();
  try {
    const db = openDb(dir);
    const conv = {
      id: 'c1', title: 'Notes', created: 1, updated: 2,
      threads: { main: { id: 'main', parent: null, title: 'Notes' } },
      msgs: {
        m1: { id: 'm1', thread: 'main', role: 'assistant', content: 'attention mechanisms explained' },
        m2: { id: 'm2', thread: 'main', role: 'assistant', content: 'attention only here' },
        m3: { id: 'm3', thread: 'main', role: 'assistant', content: 'mechanisms only here' },
      },
      order: { main: ['m1', 'm2', 'm3'] },
    };
    db.saveConv('c1', conv, '0');
    db.putDoc('index', 'c1', { e: [
      { k: 'a', x: 'attention mechanisms explained', tid: 'main', mid: 'm1' },
      { k: 'a', x: 'attention only here', tid: 'main', mid: 'm2' },
      { k: 'a', x: 'mechanisms only here', tid: 'main', mid: 'm3' },
    ] });
    const hits = db.searchPassages('attention mecanisms');
    assert.deepEqual(hits.map((r) => r.mid), ['m1']);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('db: purgeTrash removes expired convs, layouts, index, and dropCards', () => {
  const dir = makeTempDir();
  try {
    const db = openDb(dir);
    const oldTs = Date.now() - 10 * 864e5;
    db.saveConv('old1', { id: 'old1', title: 'Old', trashed: oldTs, dropCards: true, threads: {}, msgs: {} });
    db.saveConv('keep1', { id: 'keep1', title: 'Fresh', trashed: Date.now() - 864e5, dropCards: true, threads: {}, msgs: {} });
    db.putLayout('old1', 'dev1', { view: 'panes' }, 90);
    db.putDoc('index', 'old1', { e: [{ k: 'a', tid: 'main', mid: 'm1', x: 'old text' }] });
    db.putDoc('cards', 'card1', { id: 'card1', conv: 'old1', front: 'Q', back: 'A' });
    db.putDoc('cards', 'card2', { id: 'card2', conv: 'keep1', front: 'Q2', back: 'A2' });

    const gone = db.purgeTrash(7);
    assert.equal(gone, 1);
    assert.equal(db.hasConv('old1'), false);
    assert.equal(db.hasConv('keep1'), true);
    assert.equal(db.readDoc('cards', 'card1'), null);
    assert.ok(db.readDoc('cards', 'card2'));
    assert.deepEqual(db.getLayout('old1'), { devices: {} });
    assert.equal(db.searchPassages('old text').length, 0);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('db: legacy JSON folder migration moves backups into _legacy_json/', () => {
  const dir = makeTempDir();
  try {
    fs.mkdirSync(path.join(dir, 'convs'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'cards'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'convs', 'c1.json'), JSON.stringify({ id: 'c1', title: 'Legacy', rev: 3, threads: {}, msgs: {} }));
    fs.writeFileSync(path.join(dir, 'cards', 'k1.json'), JSON.stringify({ id: 'k1', conv: 'c1', front: 'F', back: 'B' }));

    const db = openDb(dir);
    assert.equal(db.migratedCount, 2);
    assert.equal(db.readDoc('convs', 'c1').title, 'Legacy');
    assert.equal(db.readDoc('cards', 'k1').front, 'F');
    assert.equal(fs.existsSync(path.join(dir, 'convs')), false);
    assert.equal(fs.existsSync(path.join(dir, '_legacy_json', 'convs', 'c1.json')), true);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('db: allUsedAssets collects referenced 32-hex assets from convs and cards', () => {
  const dir = makeTempDir();
  try {
    const db = openDb(dir);
    const a1 = '1'.repeat(32), a2 = '2'.repeat(32), a3 = '3'.repeat(32);
    db.saveConv('c1', { id: 'c1', title: 'Docs', doc: { assetId: a1 }, msgs: { m1: { images: [{ asset: a2 }] } }, threads: {} });
    db.putDoc('cards', 'k1', { id: 'k1', conv: 'c1', image: { asset: a3 } });
    const used = db.allUsedAssets();
    assert.equal(used.has(a1), true);
    assert.equal(used.has(a2), true);
    assert.equal(used.has(a3), true);
    assert.equal(used.size, 3);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --- server/fetchdoc.mjs ---
test('fetchdoc: publicAddress blocks loopback, private, Tailscale CGNAT, metadata, and IPv4-mapped IPv6', () => {
  for (const ip of [
    '127.0.0.1', '10.0.0.1', '172.16.0.1', '192.168.1.1',
    '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1',
    '::1', '::', 'fc00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:8.8.8.8', '64:ff9b::1',
  ]) {
    assert.equal(publicAddress(ip), false, `should block ${ip}`);
  }
  for (const ip of ['8.8.8.8', '1.1.1.1', '93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946']) {
    assert.equal(publicAddress(ip), true, `should allow ${ip}`);
  }
});

test('fetchdoc: looksLikeHtml handles comments without catastrophic backtracking', () => {
  assert.equal(looksLikeHtml('<!doctype html><html>'), true);
  assert.equal(looksLikeHtml('  <!-- a --><!-- b --><html>'), true);
  assert.equal(looksLikeHtml('<!-- unclosed comment'), false);
  assert.equal(looksLikeHtml('# Markdown heading'), false);
  assert.equal(looksLikeHtml('<!-- x -->'.repeat(5000) + '<html>'), true);
});

test('db: putDoc index preserves doc passages on keepDoc and ignores stale lower-rev writes', () => {
  const dir = makeTempDir();
  try {
    const db = openDb(dir);
    db.saveConv('c1', { id: 'c1', title: 'Doc', threads: {}, msgs: {} });
    db.putDoc('index', 'c1', {
      id: 'c1', v: 2, rev: 2,
      e: [
        { k: 'd', p: 1, n: 0, o: 0, x: 'quantum entanglement document passage' },
        { k: 'a', tid: 'main', mid: 'm1', n: 0, o: 0, x: 'first answer text' },
      ],
    });
    // keepDoc update replaces only non-doc passages while preserving existing 'd' passages
    db.putDoc('index', 'c1', {
      id: 'c1', v: 2, rev: 3, keepDoc: true,
      e: [{ k: 'a', tid: 'main', mid: 'm1', n: 0, o: 0, x: 'revised answer text' }],
    });
    assert.ok(db.searchPassages('entanglement').some((r) => r.cid === 'c1' && r.k === 'd'), 'doc passage preserved');
    assert.ok(db.searchPassages('revised').some((r) => r.cid === 'c1' && r.k === 'a'), 'new answer indexed');
    assert.equal(db.searchPassages('first').length, 0, 'old answer removed');
    // Stale lower-rev index write must be ignored
    db.putDoc('index', 'c1', {
      id: 'c1', v: 2, rev: 1,
      e: [{ k: 'a', tid: 'main', mid: 'm1', n: 0, o: 0, x: 'stale overwritten answer' }],
    });
    assert.equal(db.searchPassages('stale').length, 0, 'stale rev ignored');
    assert.ok(db.searchPassages('revised').some((r) => r.cid === 'c1'), 'newer rev preserved');
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('db: putDoc index changes only the passages that changed', () => {
  const dir = makeTempDir();
  try {
    const db = openDb(dir);
    db.saveConv('c2', { id: 'c2', title: 'Clips', threads: {}, msgs: {} });
    const raw = new DatabaseSync(path.join(dir, 'digress.db'));
    const rows = () => raw.prepare("SELECT rowid, k, mid, x FROM passages WHERE cid = 'c2' ORDER BY rowid").all().map((r) => ({ ...r }));
    const a = { k: 'a', tid: 'b1', mid: 'm1', n: 0, o: 0, x: 'walrus answer' };
    const twice = { k: 'q', tid: 'b2', mid: 'm2', n: 0, o: 0, x: 'repeated narwhal' };
    db.putDoc('index', 'c2', { id: 'c2', v: 2, rev: 1, e: [a, twice, { ...twice }, { k: 'd', p: 1, n: 0, o: 0, x: 'page one manatee' }] });
    const first = rows();
    assert.equal(first.length, 4);
    // one message added, one copy of a repeated passage gone, the document dropped (no keepDoc)
    const added = { k: 'q', tid: 'b3', mid: 'm3', n: 0, o: 0, x: 'new dugong question' };
    db.putDoc('index', 'c2', { id: 'c2', v: 2, rev: 2, e: [a, twice, added] });
    const second = rows();
    assert.equal(second.length, 3);
    assert.equal(second.find((r) => r.mid === 'm1').rowid, first.find((r) => r.mid === 'm1').rowid, 'unchanged row kept, not re-added');
    assert.equal(second.filter((r) => r.mid === 'm2').length, 1, 'one copy of the repeated passage left');
    assert.ok(db.searchPassages('dugong').some((r) => r.mid === 'm3'), 'added passage searchable');
    assert.equal(db.searchPassages('manatee').length, 0, 'removed document passage gone from search');
    assert.ok(db.searchPassages('narwhal').some((r) => r.mid === 'm2'), 'kept passage still searchable');
    // an edited message: its old text leaves search, its new text enters
    db.putDoc('index', 'c2', { id: 'c2', v: 2, rev: 3, e: [{ ...a, x: 'walrus edited' }, twice, added] });
    assert.equal(db.searchPassages('answer').length, 0);
    assert.ok(db.searchPassages('edited').some((r) => r.mid === 'm1'));
    raw.close();
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('db: folder-scoped search and getDocPages reassemble indexed pages', () => {
  const dir = makeTempDir();
  try {
    const db = openDb(dir);
    db.saveConv('c1', { id: 'c1', title: 'Cardio 1', folder: 'Cardio', threads: {}, msgs: {} });
    db.saveConv('c2', { id: 'c2', title: 'Physics 1', folder: 'Physics', threads: {}, msgs: {} });
    db.putDoc('index', 'c1', {
      id: 'c1', v: 2, rev: 1,
      e: [
        { k: 'd', p: 1, n: 0, o: 0, x: 'First chunk of page one.' },
        { k: 'd', p: 1, n: 1, o: 10, x: 'page one. Second chunk of page one.' },
        { k: 'd', p: 2, n: 0, o: 0, x: 'Venous return on page two.' },
      ],
    });
    db.putDoc('index', 'c2', {
      id: 'c2', v: 2, rev: 1,
      e: [{ k: 'a', tid: 'main', mid: 'm1', n: 0, o: 0, x: 'Venous return in physics folder.' }],
    });
    const hits = db.searchPassages('venous return', { scope: 'folder', folder: 'cardio' });
    assert.equal(hits.length, 1);
    assert.equal(hits[0].cid, 'c1');
    const dp = db.getDocPages('c1', 1, 2);
    assert.equal(dp.total, 2);
    assert.equal(dp.pages[1], 'First chunk of page one. Second chunk of page one.');
    assert.equal(dp.pages[2], 'Venous return on page two.');
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('antigravity: decidePermission dynamically allows offered Digress MCP tools and blocks everything else', () => {
  const options = [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }];
  const pick = (toolCall, flags) => decidePermission({ toolCall, options }, flags).outcome.optionId;
  // Default (omitted allowedTools) allows all ALL_TOOLS via mcp_digress_* / mcp__digress__*
  for (const name of ['mcp_digress_view_page', 'mcp_digress_search', 'mcp_digress_read_pages', 'mcp_digress_suggest_card', 'mcp__digress__read_source']) {
    assert.equal(pick({ name, title: `Run ${name}`, kind: 'other' }, { allowWeb: false, hasMcp: true }), 'allow', name);
    assert.equal(pick({ name, title: `Run ${name}`, kind: 'other' }, { allowWeb: false, hasMcp: false }), 'deny', `${name} without MCP`);
  }
  // Dynamic allowedTools restricts to only the tools offered to that reply
  assert.equal(pick({ name: 'mcp_digress_view_page', title: 'Run mcp_digress_view_page', kind: 'other' }, { allowWeb: false, hasMcp: true, allowedTools: ['view_page'] }), 'allow');
  assert.equal(pick({ name: 'mcp_digress_suggest_card', title: 'Run mcp_digress_suggest_card', kind: 'other' }, { allowWeb: false, hasMcp: true, allowedTools: ['view_page'] }), 'deny');
  assert.equal(pick({ name: 'mcp_digress_view_page', title: 'Run mcp_digress_view_page', kind: 'other' }, { allowWeb: false, hasMcp: true, allowedTools: [] }), 'deny');
  // Title fallback only when tc.name is absent; never tricks a shell tool whose title mentions an MCP tool
  assert.equal(pick({ title: 'Run mcp_digress_view_page', kind: 'other' }, { allowWeb: false, hasMcp: true, allowedTools: ['view_page'] }), 'allow');
  assert.equal(pick({ name: 'run_command', title: 'Run mcp_digress_view_page', kind: 'other' }, { allowWeb: true, hasMcp: true, allowedTools: ['view_page'] }), 'deny');
  assert.equal(pick({ name: 'run_command', title: 'Run ls digress', kind: 'other' }, { allowWeb: true, hasMcp: true }), 'deny');
  assert.equal(pick({ name: 'read_file', title: 'Read digress/server/server.mjs', kind: 'read' }, { allowWeb: true, hasMcp: true }), 'deny');
  assert.equal(pick({ name: 'search_web', title: 'Search the web', kind: 'search' }, { allowWeb: true, hasMcp: false }), 'allow');
  assert.equal(pick({ name: 'search_web', title: 'Search the web', kind: 'search' }, { allowWeb: false, hasMcp: true }), 'deny');
  // Lazy-loaded MCP meta-tool wrapper (`call_mcp_tool`) allows ONLY ServerName === 'digress' and an offered ToolName
  assert.equal(pick({ name: 'call_mcp_tool', kind: 'execute', title: 'MCP Tool search', rawInput: { ServerName: 'digress', ToolName: 'search', Arguments: { query: 'x' } } }, { allowWeb: false, hasMcp: true, allowedTools: ['search'] }), 'allow');
  assert.equal(pick({ name: 'call_mcp_tool', kind: 'execute', title: 'MCP Tool view_page', args: { ServerName: 'digress', ToolName: 'view_page' } }, { allowWeb: false, hasMcp: true, allowedTools: ['view_page'] }), 'allow');
  assert.equal(pick({ name: 'call_mcp_tool', kind: 'execute', title: 'MCP Tool search', rawInput: { ServerName: 'digress', ToolName: 'suggest_card' } }, { allowWeb: false, hasMcp: true, allowedTools: ['search'] }), 'deny');
  assert.equal(pick({ name: 'call_mcp_tool', kind: 'execute', title: 'MCP Tool search', rawInput: { ServerName: 'other_server', ToolName: 'search' } }, { allowWeb: false, hasMcp: true, allowedTools: ['search'] }), 'deny');
  assert.equal(pick({ name: 'call_mcp_tool', kind: 'execute', title: 'MCP Tool search', rawInput: { ToolName: 'search' } }, { allowWeb: false, hasMcp: true, allowedTools: ['search'] }), 'deny');
  assert.equal(pick({ name: 'call_mcp_tool', kind: 'execute', title: 'MCP Tool search', rawInput: { ServerName: 'digress', ToolName: 'search' } }, { allowWeb: false, hasMcp: false, allowedTools: ['search'] }), 'deny');
});

await testAsync('antigravity: chat appends ACP_ENV_NOTE and continues across multiple tool denials/failures', async () => {
  const dir = makeTempDir();
  const prevBin = process.env.AGY_BIN;
  const fakeScript = path.join(dir, 'fake-agy.mjs');
  const scriptBody = `#!/usr/bin/env node
import readline from 'node:readline';
if (process.argv.includes('--version')) { console.log('0.0.0-test'); process.exit(0); }
const mode = process.env.FAKE_ACP_MODE || 'multi';
const rl = readline.createInterface({ input: process.stdin });
let nextId = 1, turn = 0, sysAppend = '';
const wait = new Map();
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
const req = (method, params) => new Promise((res) => { const id = 's' + (nextId++); wait.set(id, res); send({ jsonrpc: '2.0', id, method, params }); });
const upd = (update) => send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update } });
rl.on('line', async (line) => {
  if (!line.trim()) return;
  const m = JSON.parse(line);
  if (m.id != null && wait.has(m.id)) { const r = wait.get(m.id); wait.delete(m.id); r(m.result); return; }
  if (m.method === 'initialize') return send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1 } });
  if (m.method === 'session/new') {
    sysAppend = m.params?._meta?.antigravity?.systemPrompt?.append || '';
    return send({ jsonrpc: '2.0', id: m.id, result: { sessionId: 's1', models: { availableModels: [{ modelId: 'gemini-4-neon-medium', name: 'Gemini 4 Neon (Medium)' }] } } });
  }
  if (m.method === 'session/set_model') return send({ jsonrpc: '2.0', id: m.id, result: {} });
  if (m.method === 'session/prompt') {
    turn++;
    if (mode === 'multi') {
      if (turn === 1) {
        upd({ sessionUpdate: 'tool_call', toolCallId: 'tc1', name: 'search_web', title: 'search_web', rawInput: { query: 'openai update-aware reasoning' } });
        await req('session/request_permission', { toolCall: { toolCallId: 'tc1', name: 'search_web', kind: 'search', title: 'search_web' }, options: [{ optionId: 'a', kind: 'allow_once' }, { optionId: 'd', kind: 'reject_once' }] });
        upd({ sessionUpdate: 'tool_call', toolCallId: 'tc2', name: 'run_command', title: 'curl -sI https://example.com' });
        await req('session/request_permission', { toolCall: { toolCallId: 'tc2', name: 'run_command', kind: 'execute', title: 'curl -sI https://example.com' }, options: [{ optionId: 'a', kind: 'allow_once' }, { optionId: 'd', kind: 'reject_once' }] });
        upd({ sessionUpdate: 'tool_call_update', toolCallId: 'tc2', status: 'failed', title: 'curl -sI https://example.com' });
        return send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn', usage: { inputTokens: 100, outputTokens: 20, thoughtTokens: 10 } } });
      }
      if (turn === 2) {
        upd({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '**Checking another route**\\n\\nNeed a cleaner proof.' } });
        upd({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Checking another way.' } });
        upd({ sessionUpdate: 'tool_call', toolCallId: 'tc3', name: 'read_file', title: 'read_file' });
        await req('session/request_permission', { toolCall: { toolCallId: 'tc3', name: 'read_file', kind: 'read', title: 'read_file' }, options: [{ optionId: 'a', kind: 'allow_once' }, { optionId: 'd', kind: 'reject_once' }] });
        return send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn', usage: { inputTokens: 150, outputTokens: 25, thoughtTokens: 5 } } });
      }
      upd({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Here is the post: ' + (sysAppend.includes('never call them') ? 'ENV_OK' : 'NO_ENV') } });
      return send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn', usage: { inputTokens: 200, outputTokens: 30, thoughtTokens: 0 } } });
    }
    if (mode === 'tool_fail_unrecovered') {
      if (turn === 1) {
        upd({ sessionUpdate: 'tool_call', toolCallId: 'f1', name: 'search_web', title: 'search_web', rawInput: { query: 'test' } });
        upd({ sessionUpdate: 'tool_call_update', toolCallId: 'f1', status: 'failed' });
        return send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn', usage: { inputTokens: 50, outputTokens: 10, thoughtTokens: 0 } } });
      }
      upd({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Recovered from tool failure.' } });
      return send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn', usage: { inputTokens: 80, outputTokens: 15, thoughtTokens: 0 } } });
    }
    if (mode === 'tool_fail_self_recovered') {
      upd({ sessionUpdate: 'tool_call', toolCallId: 'f2', name: 'search_web', title: 'search_web', rawInput: { query: 'test' } });
      upd({ sessionUpdate: 'tool_call_update', toolCallId: 'f2', status: 'failed' });
      upd({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Already answered in round ' + turn } });
      return send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn', usage: { inputTokens: 50, outputTokens: 10, thoughtTokens: 0 } } });
    }
    if (mode === 'loop_forever') {
      await req('session/request_permission', { toolCall: { toolCallId: 'lp' + turn, name: 'run_command', kind: 'execute', title: 'curl' }, options: [{ optionId: 'a', kind: 'allow_once' }, { optionId: 'd', kind: 'reject_once' }] });
      return send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn', usage: { inputTokens: 50, outputTokens: 10, thoughtTokens: 0 } } });
    }
  }
});
`;
  fs.writeFileSync(fakeScript, scriptBody, { mode: 0o755 });
  const runCase = async (mode) => {
    process.env.AGY_BIN = fakeScript;
    process.env.FAKE_ACP_MODE = mode;
    const events = [];
    const res = new EventEmitter();
    res.writableFinished = false;
    res.end = () => { res.writableFinished = true; };
    await antigravityChat(
      { system: 'User system prompt.', messages: [{ role: 'user', parts: [{ type: 'text', text: 'Link the post' }] }], model: 'gemini-4-neon', effort: 'medium', web: true },
      res,
      { startStream: () => (ev) => events.push(ev), sourcesLine: () => null, fail: (_r, c, m) => events.push({ fail: c, msg: m }) },
    );
    const text = events.filter((e) => e.d).map((e) => e.d).join('');
    const done = events.find((e) => e.done);
    return { events, text, done };
  };
  try {
    assert.ok(ACP_ENV_NOTE.includes('never call them'));
    // 1. Multi-round recovery across two different blocked tools + partial text separation + summed usage
    const r1 = await runCase('multi');
    assert.equal(r1.text, 'Checking another way.\n\nHere is the post: ENV_OK');
    assert.equal(r1.events.filter((e) => e.thought).map((e) => e.thought).join(''), '**Checking another route**\n\nNeed a cleaner proof.');
    assert.equal(r1.done.usage.rounds, 3);
    assert.equal(r1.done.usage.ctx, 200);
    assert.equal(r1.done.usage.out, 90);
    assert.equal(r1.done.reason, undefined);
    // 2. Tool failure (status: 'failed') with no text after it triggers recovery
    const r2 = await runCase('tool_fail_unrecovered');
    assert.equal(r2.text, 'Recovered from tool failure.');
    assert.equal(r2.done.usage.rounds, 2);
    // 3. Tool failure where model already emitted text afterward does NOT trigger an extra round
    const r3 = await runCase('tool_fail_self_recovered');
    assert.equal(r3.text, 'Already answered in round 1');
    assert.equal(r3.done.usage.rounds, 1);
    // 4. Stubborn model hitting blocked tool repeatedly terminates cleanly after cap
    const r4 = await runCase('loop_forever');
    assert.equal(r4.text, '');
    assert.equal(r4.done.usage.rounds, 7);
    assert.equal(r4.done.reason, 'blocked tool: run_command');
  } finally {
    delete process.env.FAKE_ACP_MODE;
    if (prevBin === undefined) delete process.env.AGY_BIN; else process.env.AGY_BIN = prevBin;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await testAsync('antigravity: listModels uses agy models (no ACP session), deduplicates concurrent calls, and fetchLimits uses agy usage --json', async () => {
  const dir = makeTempDir();
  const prevBin = process.env.AGY_BIN;
  const logFile = path.join(dir, 'calls.jsonl');
  const fakeScript = path.join(dir, 'fake-agy-cli.mjs');
  const scriptBody = `#!/usr/bin/env node
import fs from 'node:fs';
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('1.5.30-test'); process.exit(0); }
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(args) + '\\n');
if (args.includes('models')) {
  setTimeout(() => {
    process.stderr.write('\\r⠋ Fetching available models...\\r');
    process.stdout.write([
      'gemini-4-neon-high             Gemini 4 Neon (High)',
      'gemini-4-neon-medium           Gemini 4 Neon (Medium)',
      'gemini-4-carbon-low            Gemini 4 Carbon (Low)',
      'gemini-pro-orchestrator-neon   Orchestrator (Neon)',
      'claude-opus-5-5-high           Claude Opus 5.5 (High)',
    ].join('\\n') + '\\n');
    process.exit(0);
  }, 40);
} else if (args.includes('usage')) {
  if (process.env.FAKE_USAGE_MODE === 'text') {
    process.stdout.write('Gemini Models\\tFive Hour Limit Remaining\\t62%\\t2026-12-14T02:55:00Z\\nGemini Models\\tWeekly Limit Remaining\\t77%\\t2026-12-19T21:51:00Z\\n');
  } else {
    process.stdout.write(JSON.stringify({
      conversation_id: '',
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [{
            name: 'Gemini Models',
            buckets: [
              { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 0.881, reset_time: '2026-12-14T02:55:43Z' },
              { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.876, reset_time: '2026-12-19T21:51:43Z' },
            ],
          }],
        },
      },
    }));
  }
  process.exit(0);
} else {
  process.stderr.write('unexpected subcommand: ' + args.join(' '));
  process.exit(1);
}
`;
  fs.writeFileSync(fakeScript, scriptBody, { mode: 0o755 });
  try {
    process.env.AGY_BIN = fakeScript;
    antigravityResetModels();
    // Three concurrent calls should deduplicate into a single `agy --log-file <devNull> models` spawn
    const [a, b, c] = await Promise.all([antigravityListModels(), antigravityListModels(), antigravityListModels()]);
    assert.deepEqual(a, [['gemini-4-neon', 'Gemini 4 Neon'], ['gemini-4-carbon', 'Gemini 4 Carbon']]);
    assert.deepEqual(b, a);
    assert.deepEqual(c, a);
    // Subsequent call comes from cache
    const d = await antigravityListModels();
    assert.deepEqual(d, a);
    let calls = fs.readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(calls.length, 1, 'concurrent + cached listModels should spawn agy only once');
    assert.deepEqual(calls[0], ['--log-file', os.devNull, 'models']);

    // fetchLimits parses structured JSON output and passes --log-file <devNull>
    const lim1 = await antigravityFetchLimits();
    assert.equal(lim1.h5.leftPct, 88);
    assert.equal(lim1.h5.resetsAt, Date.parse('2026-12-14T02:55:43Z'));
    assert.equal(lim1.d7.leftPct, 88);
    assert.equal(lim1.d7.resetsAt, Date.parse('2026-12-19T21:51:43Z'));

    // fetchLimits also supports tab-separated text fallback
    process.env.FAKE_USAGE_MODE = 'text';
    const lim2 = await antigravityFetchLimits();
    assert.equal(lim2.h5.leftPct, 62);
    assert.equal(lim2.d7.leftPct, 77);

    calls = fs.readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(calls[1], ['--log-file', os.devNull, 'usage', '--json']);
    assert.ok(!calls.some((argv) => argv.includes('acp')), 'neither listModels nor fetchLimits should spawn agy acp');
  } finally {
    delete process.env.FAKE_USAGE_MODE;
    antigravityResetModels();
    if (prevBin === undefined) delete process.env.AGY_BIN; else process.env.AGY_BIN = prevBin;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await testAsync('antigravity: lock profile resolves under .gemini/antigravity-cli/digress-acp-lock, logs to ephemeral work/acp.log (dumped on error), and cleans up ephemeral session UUIDs after exit', async () => {
  const dir = makeTempDir();
  const fakeHome = path.join(dir, 'home');
  fs.mkdirSync(fakeHome, { recursive: true });
  const prevBin = process.env.AGY_BIN;
  const prevHome = process.env.HOME;
  const eventsFile = path.join(dir, 'events.jsonl');
  const fakeScript = path.join(dir, 'fake-agy-lifecycle.mjs');
  const uuid1 = '11111111-2222-4333-8444-555555555555';
  const uuid2 = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const uuid3 = '22222222-3333-4444-8555-666666666666';
  const scriptBody = `#!/usr/bin/env node
import fs from 'node:fs';
import readline from 'node:readline';
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('1.5.30-test'); process.exit(0); }
const rec = (ev) => fs.appendFileSync(${JSON.stringify(eventsFile)}, JSON.stringify(ev) + '\\n');
if (args.includes('conversations')) {
  rec({ kind: 'clean', args });
  process.exit(0);
}
const logIdx = args.indexOf('--log-file');
const logPath = logIdx >= 0 ? args[logIdx + 1] : null;
const logLine = (s) => { if (logPath) fs.appendFileSync(logPath, s + '\\n'); };
logLine('I0000 acp boot ok');
rec({ kind: 'acp_start', args, logPath });
const sid = process.env.FAKE_SID || ${JSON.stringify(uuid1)};
const mode = process.env.FAKE_LIFE_MODE || 'ok';
const rl = readline.createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
process.on('SIGTERM', () => {
  setTimeout(() => { rec({ kind: 'acp_exit', sid }); process.exit(0); }, 25);
});
rl.on('line', (line) => {
  if (!line.trim()) return;
  const m = JSON.parse(line);
  if (m.method === 'initialize') return send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1 } });
  if (m.method === 'session/new') return send({ jsonrpc: '2.0', id: m.id, result: { sessionId: sid, models: { availableModels: [{ modelId: 'gemini-4-neon-medium', name: 'Gemini 4 Neon (Medium)' }] } } });
  if (m.method === 'session/set_model') return send({ jsonrpc: '2.0', id: m.id, result: {} });
  if (m.method === 'session/prompt') {
    if (mode === 'hang') return; // wait for client abort / SIGTERM
    if (mode === 'crash') {
      logLine('E0000 simulated-acp-crash-marker');
      rec({ kind: 'acp_exit', sid });
      process.exit(1);
    }
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok' } } } });
    return send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 2 } } });
  }
});
`;
  fs.writeFileSync(fakeScript, scriptBody, { mode: 0o755 });
  const waitForEvents = async (pred) => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if (fs.existsSync(eventsFile)) {
        const list = fs.readFileSync(eventsFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
        if (pred(list)) return list;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error('Timed out waiting for lifecycle events');
  };
  const origWarn = console.warn;
  const warns = [];
  console.warn = (...a) => warns.push(a.join(' '));
  try {
    process.env.HOME = fakeHome;
    process.env.AGY_BIN = fakeScript;
    assert.equal(lockProfileDir(), path.join(fakeHome, '.gemini', 'antigravity-cli', 'digress-acp-lock'));

    // 1. Normal chat completion writes settings.json in the right path, logs to ephemeral work/acp.log (deleted on dispose), and cleans up uuid1 + brain dir AFTER acp exits
    const brain1 = path.join(fakeHome, '.gemini', 'antigravity-cli', 'brain', uuid1);
    const otherBrain = path.join(fakeHome, '.gemini', 'antigravity-cli', 'brain', '99999999-9999-4999-8999-999999999999');
    fs.mkdirSync(brain1, { recursive: true });
    fs.mkdirSync(otherBrain, { recursive: true });
    process.env.FAKE_SID = uuid1;
    process.env.FAKE_LIFE_MODE = 'ok';
    const res1 = new EventEmitter();
    res1.writableFinished = false;
    res1.end = () => { res1.writableFinished = true; };
    await antigravityChat(
      { system: 'Sys', messages: [{ role: 'user', parts: [{ type: 'text', text: 'hi' }] }], model: 'gemini-4-neon', effort: 'medium', web: false },
      res1,
      { startStream: () => () => {}, sourcesLine: () => null, fail: () => {} },
    );
    const ev1 = await waitForEvents((list) => {
      const s = list.find((e) => e.kind === 'acp_start');
      return s && list.some((e) => e.kind === 'clean' && e.args.includes(uuid1)) && !fs.existsSync(brain1) && !fs.existsSync(s.logPath);
    });
    assert.ok(fs.existsSync(path.join(fakeHome, '.gemini', 'antigravity-cli', 'digress-acp-lock', 'settings.json')), 'settings.json written under antigravity-cli/digress-acp-lock');
    assert.ok(!fs.existsSync(path.join(fakeHome, '.gemini', 'digress-acp-lock')), 'old misplaced ~/.gemini/digress-acp-lock dir must not be created');
    assert.ok(!fs.existsSync(brain1), 'ephemeral brain/<uuid> dir is removed');
    assert.ok(fs.existsSync(otherBrain), 'unrelated brain dirs are untouched');
    const startEv = ev1.find((e) => e.kind === 'acp_start');
    assert.ok(startEv.logPath && startEv.logPath.endsWith(path.sep + 'acp.log'), 'acp receives ephemeral work/acp.log');
    assert.ok(!fs.existsSync(path.dirname(startEv.logPath)), 'ephemeral work dir and acp.log are deleted after exit');
    assert.equal(warns.length, 0, 'normal reply logs nothing to console.warn');
    assert.ok(startEv.args.includes('--cli_dir_name') && startEv.args.includes('digress-acp-lock'), 'acp receives --cli_dir_name digress-acp-lock');
    const exitIdx = ev1.findIndex((e) => e.kind === 'acp_exit' && e.sid === uuid1);
    const cleanIdx = ev1.findIndex((e) => e.kind === 'clean' && e.args.includes(uuid1));
    assert.ok(exitIdx >= 0 && cleanIdx > exitIdx, 'session cleanup runs strictly after acp subprocess exits');
    assert.deepEqual(ev1[cleanIdx].args, ['--log-file', os.devNull, 'conversations', 'clean', '--yes', uuid1]);

    // 2. Client abort mid-prompt still cleans up uuid2
    process.env.FAKE_SID = uuid2;
    process.env.FAKE_LIFE_MODE = 'hang';
    const res2 = new EventEmitter();
    res2.writableFinished = false;
    res2.end = () => { res2.writableFinished = true; };
    const chatP = antigravityChat(
      { system: 'Sys', messages: [{ role: 'user', parts: [{ type: 'text', text: 'abort me' }] }], model: 'gemini-4-neon', effort: 'medium', web: false },
      res2,
      {
        startStream: () => {
          setTimeout(() => res2.emit('close'), 20);
          return () => {};
        },
        sourcesLine: () => null,
        fail: () => {},
      },
    );
    await chatP;
    const ev2 = await waitForEvents((list) => list.some((e) => e.kind === 'clean' && e.args.includes(uuid2)));
    const exitIdx2 = ev2.findIndex((e) => e.kind === 'acp_exit' && e.sid === uuid2);
    const cleanIdx2 = ev2.findIndex((e) => e.kind === 'clean' && e.args.includes(uuid2));
    assert.ok(exitIdx2 >= 0 && cleanIdx2 > exitIdx2, 'aborted session cleanup runs strictly after acp subprocess exits');

    // 3. ACP crash dumps tail of ephemeral work/acp.log to console.warn before deleting work dir
    process.env.FAKE_SID = uuid3;
    process.env.FAKE_LIFE_MODE = 'crash';
    const res3 = new EventEmitter();
    res3.writableFinished = false;
    res3.end = () => { res3.writableFinished = true; };
    const errOut = [];
    await antigravityChat(
      { system: 'Sys', messages: [{ role: 'user', parts: [{ type: 'text', text: 'crash me' }] }], model: 'gemini-4-neon', effort: 'medium', web: false },
      res3,
      { startStream: () => (ev) => errOut.push(ev), sourcesLine: () => null, fail: () => {} },
    );
    const ev3 = await waitForEvents((list) => {
      const starts = list.filter((e) => e.kind === 'acp_start');
      return starts.length >= 3 && list.some((e) => e.kind === 'clean' && e.args.includes(uuid3)) && !fs.existsSync(starts[2].logPath);
    });
    assert.ok(errOut.some((e) => e.error), 'crash streams an error event');
    assert.ok(warns.some((w) => w.includes('chat failed') && w.includes('simulated-acp-crash-marker')), 'crash dumps acp.log tail to console.warn');
    assert.ok(!fs.existsSync(path.dirname(ev3.filter((e) => e.kind === 'acp_start')[2].logPath)), 'crashed work dir is still deleted');
  } finally {
    console.warn = origWarn;
    delete process.env.FAKE_SID;
    delete process.env.FAKE_LIFE_MODE;
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
    if (prevBin === undefined) delete process.env.AGY_BIN; else process.env.AGY_BIN = prevBin;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('db: marks_json extraction on save and backfill migration on legacy DBs', () => {
  const dir = makeTempDir();
  try {
    const db = openDb(dir);
    const conv = {
      id: 'cm1', title: 'Systems', created: 1000, updated: 2000,
      doc: { kind: 'pdf', name: 'paper.pdf', marks: { dm1: { at: ['p', 3, 0.4], label: 'Key lemma', created: 10 } } },
      threads: {
        main: { id: 'main', parent: null, title: 'Main', colorIdx: 0 },
        b1: { id: 'b1', parent: 'main', title: 'Quorums', colorIdx: 2, marked: true, anchorText: 'quorum overlap' },
        bhid: { id: 'bhid', parent: 'main', title: 'Hidden', colorIdx: 3, marked: true, hidden: true },
      },
      msgs: {
        q1: { id: 'q1', role: 'user', content: 'Explain safety', marks: { q: true } },
        a1: { id: 'a1', role: 'assistant', content: '## Intro\n\nHi\n\n## Proof\n\nDetails\n\n## Summary\n\nDone', marks: { '1': true } },
      },
      order: { main: ['q1', 'a1'], b1: [], bhid: [] },
    };
    db.saveConv('cm1', conv, null);
    const meta = db.listConvMeta().find((r) => r.id === 'cm1');
    assert.ok(meta && Array.isArray(meta.data.marks));
    const kinds = meta.data.marks.map((m) => [m.kind, m.label]);
    assert.deepStrictEqual(kinds, [
      ['doc', 'Key lemma'],
      ['q', 'Explain safety'],
      ['sec', 'Proof'],
      ['branch', 'Quorums'],
    ]);
    db.close();

    // Simulate a pre-marks_json database by recreating convs without marks_json, then reopening via openDb.
    const legacyDir = makeTempDir();
    try {
      const legacy = new DatabaseSync(path.join(legacyDir, 'digress.db'));
      legacy.exec(`
        CREATE TABLE convs (
          id TEXT PRIMARY KEY, rev INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL DEFAULT 0,
          created INTEGER NOT NULL DEFAULT 0, title TEXT NOT NULL DEFAULT '', pinned INTEGER NOT NULL DEFAULT 0,
          archived INTEGER NOT NULL DEFAULT 0, trashed INTEGER NOT NULL DEFAULT 0, drop_cards INTEGER NOT NULL DEFAULT 0,
          folder TEXT NOT NULL DEFAULT '', has_doc INTEGER NOT NULL DEFAULT 0, doc_name TEXT NOT NULL DEFAULT '',
          asset TEXT NOT NULL DEFAULT '', system_text TEXT NOT NULL DEFAULT '', pins_json TEXT NOT NULL DEFAULT '[]',
          msg_count INTEGER NOT NULL DEFAULT 0, branch_count INTEGER NOT NULL DEFAULT 0,
          wiki_pages INTEGER NOT NULL DEFAULT 0, model_id TEXT NOT NULL DEFAULT '', snippet TEXT NOT NULL DEFAULT '',
          data TEXT NOT NULL
        );
      `);
      legacy.prepare('INSERT INTO convs (id, rev, updated, created, title, data) VALUES (?, 1, 2000, 1000, ?, ?)').run('cm1', 'Systems', JSON.stringify(conv));
      legacy.close();
      const migrated = openDb(legacyDir);
      const m2 = migrated.listConvMeta().find((r) => r.id === 'cm1');
      assert.deepStrictEqual(m2.data.marks.map((m) => [m.kind, m.label]), [
        ['doc', 'Key lemma'],
        ['q', 'Explain safety'],
        ['sec', 'Proof'],
        ['branch', 'Quorums'],
      ]);
      migrated.close();
    } finally {
      fs.rmSync(legacyDir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('text: thoughtPreview extracts latest bold heading and bounded plain-text tail', () => {
  assert.deepStrictEqual(thoughtPreview(''), { head: '', body: '' });
  assert.deepStrictEqual(thoughtPreview('**Preparing the proof:**'), { head: 'Preparing the proof', body: '' });
  assert.deepStrictEqual(
    thoughtPreview('**First step**\n\nCheck mod 4.\n\n**Edge cases:**\n\nNotice `1 mod 4` fails.'),
    { head: 'Edge cases', body: 'Notice 1 mod 4 fails.' },
  );
  assert.deepStrictEqual(
    thoughtPreview('Thinking in **plain** prose without headings.'),
    { head: '', body: 'Thinking in plain prose without headings.' },
  );
  assert.deepStrictEqual(
    thoughtPreview('**Done heading**\n\nStill streaming **partial'),
    { head: 'Done heading', body: 'Still streaming partial' },
  );
  const long = Array.from({ length: 80 }, (_, i) => `word${i}`).join(' ');
  const p = thoughtPreview(long);
  assert.equal(p.head, '');
  assert.ok(p.body.startsWith('…') && p.body.length <= 320 && p.body.endsWith('word79'));
});

console.log(`server_unit: ${passed} passed`);
