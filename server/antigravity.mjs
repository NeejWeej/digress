// Google Antigravity CLI (`agy acp`, Agent Client Protocol v1) as a local Google-only provider.
//
// Runs the unmodified `agy acp` subprocess over stdio JSON-RPC in an empty temp working directory with
// `--include-default-customizations=false` (no personal skills/rules/hooks). Every tool call goes through
// `session/request_permission`: Digress approves only its own ephemeral MCP tools (document/folder/card/source)
// and `search_web` when the reader turned Web on, and denies all shell, file, and browser tools.
import { spawn, execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { groundedLinks } from './gemini.mjs';

const agyBin = () => process.env.AGY_BIN || 'agy';
const EFFORT_RE = /-(low|medium|high|xhigh|max)$/;
const EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

let binOk = null, binCheckedFor = null;
export function available() {
  const bin = agyBin();
  if (binCheckedFor === bin && binOk !== null) return binOk;
  binCheckedFor = bin;
  try {
    execFileSync(bin, ['--version'], { stdio: 'ignore', timeout: 3000 });
    binOk = true;
  } catch {
    binOk = false;
  }
  return binOk;
}
export const WHY = 'Antigravity CLI ("agy") was not found on PATH. Install Antigravity CLI and sign in with `agy` to use your subscription.';

const windows = new Map();
const variants = new Map(); // baseModelId -> Set<effortSuffix>
let modelCache = null;
export const resetModels = () => { modelCache = null; };
export const contextWindow = (id) => windows.get(String(id || '').replace(EFFORT_RE, '')) || null;

// Spawn one `agy acp` subprocess in an isolated empty folder with a minimal JSON-RPC client.
async function startAcp({ onNotif, onRequest } = {}) {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'digress-agy-'));
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  delete env.GEMINI_API_KEY;
  delete env.GOOGLE_API_KEY;
  const child = spawn(agyBin(), ['acp', '--include-default-customizations=false'], {
    cwd: work, env, stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buf = '', nextId = 1, closed = false, stderr = '';
  const pending = new Map();
  const cleanup = () => {
    if (!closed) {
      closed = true;
      for (const p of pending.values()) p.rej(new Error(stderr.trim() || 'Antigravity CLI closed unexpectedly.'));
      pending.clear();
    }
    if (child.exitCode === null) try { child.kill('SIGTERM'); } catch { /* ignore */ }
    fs.rm(work, { recursive: true, force: true }).catch(() => {});
  };
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m.id != null && m.method) {
        Promise.resolve(onRequest ? onRequest(m.method, m.params || {}) : { outcome: { outcome: 'cancelled' } })
          .then((result) => { if (!closed) child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\n'); })
          .catch((err) => { if (!closed) child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: String(err && err.message || err) } }) + '\n'); });
      } else if (m.id != null && pending.has(m.id)) {
        const p = pending.get(m.id); pending.delete(m.id);
        if (m.error) p.rej(new Error(m.error.message || JSON.stringify(m.error)));
        else p.res(m.result);
      } else if (m.method && onNotif) {
        onNotif(m.method, m.params || {});
      }
    }
  });
  child.on('exit', cleanup);
  child.on('error', (e) => { stderr = e.message; cleanup(); });
  const send = (method, params) => new Promise((res, rej) => {
    if (closed) return rej(new Error('Antigravity CLI is not running.'));
    const id = nextId++;
    pending.set(id, { res, rej });
    try { child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); } catch (e) { pending.delete(id); rej(e); }
  });
  return { work, child, send, cleanup, stderr: () => stderr };
}

// Parse available Google/Gemini models from ACP session/new (Google-only, grouped by base model id).
function parseGoogleModels(sess) {
  const list = [];
  const seen = new Set();
  const avail = (sess && sess.models && sess.models.availableModels) || [];
  for (const m of avail) {
    const id = String(m && m.modelId || '');
    if (!/^gemini-/i.test(id) || /orchestrator/i.test(id)) continue;
    const em = id.match(EFFORT_RE);
    const base = em ? id.slice(0, -em[0].length) : id;
    if (em) {
      if (!variants.has(base)) variants.set(base, new Set());
      variants.get(base).add(em[1]);
    }
    if (!seen.has(base)) {
      seen.add(base);
      const label = String(m.name || base).replace(/\s*\((Low|Medium|High|XHigh|Max)\)\s*$/i, '').trim() || base;
      list.push([base, label]);
    }
  }
  return list;
}

export async function listModels() {
  if (!available()) return [];
  if (modelCache && Date.now() - modelCache.at < 10 * 60 * 1000) return modelCache.list;
  let acp = null;
  try {
    let win = null;
    acp = await startAcp({
      onNotif: (_m, p) => { if (p && p.update && p.update.sessionUpdate === 'usage_update' && Number.isFinite(p.update.size)) win = p.update.size; },
    });
    await acp.send('initialize', { protocolVersion: 1, clientCapabilities: {} });
    const sess = await acp.send('session/new', { cwd: acp.work, mcpServers: [] });
    const list = parseGoogleModels(sess);
    if (win) for (const [id] of list) windows.set(id, win);
    modelCache = { at: Date.now(), list };
    return list;
  } catch (e) {
    console.warn('Antigravity model list failed:', e.message);
    return modelCache ? modelCache.list : [];
  } finally {
    if (acp) acp.cleanup();
  }
}

export function defaultModel(list, chosen) {
  if (chosen && chosen !== 'auto' && list.some(([id]) => id === chosen)) return chosen;
  return list.length ? list[0][0] : null;
}

function pickAcpModel(model, effort) {
  const base = String(model || 'gemini-4-neon').replace(EFFORT_RE, '');
  const effs = variants.get(base);
  const want = EFFORTS.has(effort) ? effort : 'medium';
  if (effs && effs.size) {
    if (effs.has(want)) return `${base}-${want}`;
    for (const fb of ['medium', 'high', 'low']) if (effs.has(fb)) return `${base}-${fb}`;
    return `${base}-${[...effs][0]}`;
  }
  return `${base}-${want}`;
}

// Convert Digress's normalized messages ({role, parts}) into ACP prompt content blocks (text + inline images).
function toAcpPrompt(messages) {
  const blocks = [];
  const pushText = (text) => {
    if (!text) return;
    const last = blocks[blocks.length - 1];
    if (last && last.type === 'text') last.text += text;
    else blocks.push({ type: 'text', text });
  };
  if (messages.length === 1 && messages[0].role === 'user') {
    for (const p of messages[0].parts) {
      if (p.type === 'text') pushText(p.text);
      else if (p.type === 'image') blocks.push({ type: 'image', mimeType: p.mediaType, data: p.data });
    }
    return blocks;
  }
  pushText('Continue this conversation as the assistant. Answer only the last User message.\n\n');
  for (const m of messages) {
    pushText(m.role === 'assistant' ? 'Assistant:\n' : 'User:\n');
    for (const p of m.parts) {
      if (p.type === 'text') pushText(p.text);
      else if (p.type === 'image') blocks.push({ type: 'image', mimeType: p.mediaType, data: p.data });
    }
    pushText('\n\n');
  }
  return blocks;
}

// Strict permission gate: allow ONLY Digress's ephemeral MCP tools (and search_web when Web is on).
function decidePermission(params, { allowWeb, hasMcp }) {
  const tc = (params && params.toolCall) || {};
  const title = String(tc.title || tc.name || '').toLowerCase();
  const kind = String(tc.kind || '').toLowerCase();
  const opts = Array.isArray(params && params.options) ? params.options : [];
  const pick = (kinds) => {
    for (const k of kinds) { const o = opts.find((x) => x && x.kind === k); if (o) return { outcome: { outcome: 'selected', optionId: o.optionId } }; }
    return { outcome: { outcome: 'cancelled' } };
  };
  const isDigressMcp = hasMcp && /\b(digress|search_folder|list_folder|read_source|read_pages|view_page|suggest_card|list_sources)\b/.test(title);
  const isWeb = allowWeb && (kind === 'search' || /\bsearch_web\b|\bweb\s*search\b/.test(title));
  if (isDigressMcp || isWeb) return pick(['allow_once', 'allow_always']);
  return pick(['reject_once', 'reject_always']);
}

export async function chat(payload, res, { startStream, sourcesLine, fail, mcpUrl }) {
  if (!available()) return fail(res, 503, WHY);
  let acp = null, out = null, stopped = false, text = '', winSize = null;
  const searched = new Set();
  res.on('close', () => {
    if (!res.writableFinished) {
      stopped = true;
      if (acp) acp.cleanup();
    }
  });
  try {
    acp = await startAcp({
      onRequest: (method, params) => {
        if (method === 'session/request_permission') {
          return decidePermission(params, { allowWeb: !!payload.web, hasMcp: !!payload.session });
        }
        return { outcome: { outcome: 'cancelled' } };
      },
      onNotif: (method, params) => {
        if (method !== 'session/update' || !params || !params.update) return;
        const u = params.update;
        if (u.sessionUpdate === 'usage_update' && Number.isFinite(u.size)) winSize = u.size;
        if (u.sessionUpdate === 'agent_message_chunk' && u.content && u.content.type === 'text' && u.content.text) {
          if (!out) { out = startStream(res); if (payload.session) payload.session.out = out; }
          text += u.content.text;
          out({ d: u.content.text });
        }
        if (u.sessionUpdate === 'tool_call' && payload.web && /search_web|web\s*search/i.test(String(u.title || ''))) {
          const q = String((u.rawInput && (u.rawInput.query || u.rawInput.q)) || u.title || '').slice(0, 500);
          if (q && !searched.has(q)) {
            searched.add(q);
            if (!out) { out = startStream(res); if (payload.session) payload.session.out = out; }
            out({ search: q });
          }
        }
      },
    });
    await acp.send('initialize', { protocolVersion: 1, clientCapabilities: {} });
    const mcpServers = payload.session && mcpUrl ? [{ name: 'digress', type: 'http', url: mcpUrl }] : [];
    const sessParams = {
      cwd: acp.work,
      mcpServers,
      ...(payload.system ? { _meta: { antigravity: { systemPrompt: { append: payload.system } } } } : {}),
    };
    const sess = await acp.send('session/new', sessParams);
    if (!modelCache) parseGoogleModels(sess);
    const acpModel = pickAcpModel(payload.model, payload.effort);
    try { await acp.send('session/set_model', { sessionId: sess.sessionId, modelId: acpModel }); } catch { /* keep default */ }
    if (stopped) return;
    out = out || startStream(res);
    if (payload.session) payload.session.out = out;
    const result = await acp.send('session/prompt', {
      sessionId: sess.sessionId,
      prompt: toAcpPrompt(payload.messages),
    });
    if (stopped) return;
    if (payload.web && text) {
      const found = groundedLinks(text);
      if (found.length) { const sl = sourcesLine(found); if (sl) out(sl); }
    }
    const u = (result && result.usage) || null;
    const usage = u ? {
      ctx: Number(u.inputTokens || 0),
      cached: Number(u.cachedReadTokens || 0),
      out: Number(u.outputTokens || 0) + Number(u.thoughtTokens || 0),
      rounds: 1,
      ...(winSize ? { window: winSize } : {}),
    } : undefined;
    out({
      done: true,
      model: String(payload.model || 'gemini-4-neon').replace(EFFORT_RE, ''),
      truncated: result && result.stopReason === 'max_tokens',
      ...(usage ? { usage } : {}),
    });
    res.end();
  } catch (e) {
    if (stopped) return;
    const msg = (e && e.message) || 'Antigravity CLI failed.';
    if (out) { out({ error: msg }); res.end(); }
    else fail(res, 502, msg);
  } finally {
    if (acp) acp.cleanup();
  }
}
