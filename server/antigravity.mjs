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
import { ALL_TOOLS } from './doctools.mjs';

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

// Official headless `/usage` command: returns tab-separated rows like
// "Gemini Models\tFive Hour Limit Remaining\t34%\t2026-12-02T08:27:58Z"
export async function fetchLimits() {
  if (!available()) return null;
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'digress-agy-u-'));
  try {
    const out = await new Promise((resolve, reject) => {
      const child = spawn(agyBin(), ['-p', '/usage', '--output-format', 'text'], {
        cwd: work, stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      const tm = setTimeout(() => { try { child.kill('SIGTERM'); } catch { /* ignore */ } reject(new Error('Timed out')); }, 25000);
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (d) => { stdout += d; });
      child.on('error', (e) => { clearTimeout(tm); reject(e); });
      child.on('close', () => { clearTimeout(tm); resolve(stdout); });
    });
    let h5 = null, d7 = null;
    for (const line of out.split(/\r?\n/)) {
      const cols = line.split('\t').map((s) => s.trim());
      if (cols.length < 3 || !/^gemini/i.test(cols[0])) continue;
      const m = cols[2].match(/(\d+(?:\.\d+)?)\s*%/);
      if (!m) continue;
      const leftPct = Math.max(0, Math.min(100, Math.round(Number(m[1]))));
      const ts = cols[3] ? Date.parse(cols[3]) : NaN;
      const resetsAt = Number.isFinite(ts) && ts > 86400000 ? ts : null;
      if (/five\s*hour|5h/i.test(cols[1])) h5 = { leftPct, resetsAt };
      else if (/week|7d/i.test(cols[1])) d7 = { leftPct, resetsAt };
    }
    return h5 || d7 ? { h5, d7 } : null;
  } catch {
    return null;
  } finally {
    fs.rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

// Locked-down CLI profile so Digress never inherits personal `agentMode: "auto"` or allow-rules from
// `~/.gemini/antigravity-cli/settings.json`. Auth stays in the OS keyring / default app_data_dir.
const LOCK_DIR_NAME = 'digress-acp-lock';
const LOCK_SETTINGS = JSON.stringify({
  agentMode: 'default',
  allowNonWorkspaceAccess: false,
  enableTerminalSandbox: true,
  permissions: {
    deny: [
      'read_file', 'run_command', 'write_file', 'edit_file', 'list_dir',
      'grep_search', 'find_by_name', 'invoke_subagent', 'run_workflow', 'schedule',
    ],
  },
});
async function ensureLockProfile() {
  const dir = path.join(os.homedir(), '.gemini', LOCK_DIR_NAME);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  await fs.writeFile(path.join(dir, 'settings.json'), LOCK_SETTINGS, { mode: 0o600 });
  return LOCK_DIR_NAME;
}

// Spawn one `agy acp` subprocess in an isolated empty folder with a minimal JSON-RPC client.
async function startAcp({ onNotif, onRequest } = {}) {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'digress-agy-'));
  const cliDir = await ensureLockProfile().catch(() => null);
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  delete env.GEMINI_API_KEY;
  delete env.GOOGLE_API_KEY;
  const args = ['acp', '--include-default-customizations=false', ...(cliDir ? ['--cli_dir_name', cliDir] : [])];
  const child = spawn(agyBin(), args, {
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

// Strict permission gate: allow ONLY Digress's ephemeral MCP tools offered to this reply
// (and search_web when Web is on). Matches dynamically against `allowedTools` (defaulting to ALL_TOOLS).
const DEFAULT_MCP_TOOLS = ALL_TOOLS.map((t) => t.name);
const MCP_NAME_RE = /^(?:mcp_+)?digress_+([a-z0-9_]+)$/;
const MCP_TITLE_RE = /(?:^|[^a-z0-9_])(?:mcp_+)?digress_+([a-z0-9_]+)(?:$|[^a-z0-9_])/;
export function decidePermission(params, { allowWeb, hasMcp, allowedTools } = {}) {
  const tc = (params && params.toolCall) || {};
  const name = String(tc.name || '').toLowerCase();
  const title = String(tc.title || tc.name || '').toLowerCase();
  const kind = String(tc.kind || '').toLowerCase();
  const opts = Array.isArray(params && params.options) ? params.options : [];
  const pick = (kinds) => {
    for (const k of kinds) { const o = opts.find((x) => x && x.kind === k); if (o) return { outcome: { outcome: 'selected', optionId: o.optionId } }; }
    return { outcome: { outcome: 'cancelled' } };
  };
  let isDigressMcp = false;
  if (hasMcp) {
    const allowed = new Set(Array.from(allowedTools !== undefined ? allowedTools : DEFAULT_MCP_TOOLS, (t) => String(t || '').toLowerCase()).filter(Boolean));
    const m = name ? name.match(MCP_NAME_RE) : title.match(MCP_TITLE_RE);
    isDigressMcp = !!(m && allowed.has(m[1]));
  }
  const isWeb = allowWeb && (kind === 'search' || /\bsearch_web\b|\bweb\s*search\b/.test(`${name} ${title}`));
  if (isDigressMcp || isWeb) return pick(['allow_once', 'allow_always']);
  return pick(['reject_once', 'reject_always']);
}

// Static note appended to `agy acp`'s system prompt so it knows Digress is a reading/study app
// without shell/file/subagent tools (static so any provider-side prefix cache stays intact).
export const ACP_ENV_NOTE =
  'You are answering inside Digress (a reading and study app), not an IDE or terminal. ' +
  'Built-in shell, terminal, filesystem, subagent, and workflow tools (such as run_command, read_file, write_file, edit_file, list_dir, grep_search, find_by_name, invoke_subagent, run_workflow, schedule) are disabled here — never call them. ' +
  'Use only Digress tools explicitly offered to this reply (and search_web when web search is enabled). ' +
  'Never run curl or shell commands to fetch or unshorten URLs; if search_web returns a redirect URL, link it directly or answer from the search results.';
const MAX_ACP_RECOVERIES = 6;

export async function chat(payload, res, { startStream, sourcesLine, fail, mcpUrl, onLimits }) {
  if (!available()) return fail(res, 503, WHY);
  let acp = null, out = null, stopped = false, text = '', winSize = null;
  const searched = new Set(), calledTools = [], deniedTools = [], failedTools = [], callNames = new Map();
  let deniedThisTurn = [], deniedIds = new Set(), failedThisTurn = [], textAfterFailure = false, needSep = false;
  const allowedTools = payload.session ? payload.session.tools.map((t) => t.name) : [];
  const captureQuota = (obj) => {
    if (!onLimits || !obj || typeof obj !== 'object') return;
    const buckets = obj.quota || obj.quotas || (obj._meta && (obj._meta.quota || (obj._meta.antigravity && obj._meta.antigravity.quota)));
    if (!buckets || typeof buckets !== 'object') return;
    let h5 = null, d7 = null;
    for (const [k, v] of Object.entries(buckets)) {
      if (!v || typeof v !== 'object') continue;
      const frac = typeof v.remaining_fraction === 'number' ? v.remaining_fraction : typeof v.remainingFraction === 'number' ? v.remainingFraction : null;
      if (frac === null) continue;
      const rec = { leftPct: Math.max(0, Math.min(100, Math.round(frac * 100))), resetsAt: v.reset_time ? Date.parse(v.reset_time) || null : null };
      if (/5h/i.test(k)) h5 = rec;
      else if (/week|7d/i.test(k)) d7 = rec;
    }
    if (h5 || d7) onLimits({ h5, d7 });
  };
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
          const decision = decidePermission(params, { allowWeb: !!payload.web, hasMcp: !!payload.session, allowedTools });
          const tc = (params && params.toolCall) || {};
          const opts = Array.isArray(params && params.options) ? params.options : [];
          const picked = decision.outcome && decision.outcome.optionId ? opts.find((x) => x && x.optionId === decision.outcome.optionId) : null;
          if (!picked || !/^allow/.test(String(picked.kind || ''))) {
            const label = String(tc.name || tc.title || 'unknown');
            deniedThisTurn.push(label);
            if (tc.toolCallId) deniedIds.add(tc.toolCallId);
            if (!deniedTools.includes(label)) deniedTools.push(label);
            textAfterFailure = false;
            console.warn('[antigravity] denied tool:', JSON.stringify({ name: tc.name || null, kind: tc.kind || null, title: String(tc.title || '').slice(0, 120), allowWeb: !!payload.web, hasMcp: !!payload.session, allowedTools }));
          }
          return decision;
        }
        return { outcome: { outcome: 'cancelled' } };
      },
      onNotif: (method, params) => {
        if (method !== 'session/update' || !params || !params.update) return;
        const u = params.update;
        if (u.sessionUpdate === 'usage_update' && Number.isFinite(u.size)) winSize = u.size;
        captureQuota(u);
        captureQuota(params);
        if (u.sessionUpdate === 'agent_message_chunk' && u.content && u.content.type === 'text' && u.content.text) {
          if (!out) { out = startStream(res); if (payload.session) payload.session.out = out; }
          if (needSep) { text += '\n\n'; out({ d: '\n\n' }); needSep = false; }
          text += u.content.text;
          out({ d: u.content.text });
          if (u.content.text.trim()) textAfterFailure = true;
        }
        if (u.sessionUpdate === 'tool_call') {
          const tn = String(u.name || u.title || '').slice(0, 120);
          if (u.toolCallId && tn) callNames.set(u.toolCallId, tn);
          if (tn && !calledTools.includes(tn)) calledTools.push(tn);
          if (payload.web && /search_web|web\s*search/i.test(String(u.title || u.name || ''))) {
            const q = String((u.rawInput && (u.rawInput.query || u.rawInput.q)) || u.title || '').slice(0, 500);
            if (q && !searched.has(q)) {
              searched.add(q);
              if (!out) { out = startStream(res); if (payload.session) payload.session.out = out; }
              out({ search: q });
            }
          }
        }
        if (u.sessionUpdate === 'tool_call_update') {
          const st = String(u.status || '').toLowerCase();
          if (st === 'failed' || st === 'error') {
            const label = String(u.name || u.title || (u.toolCallId && callNames.get(u.toolCallId)) || 'tool').slice(0, 120);
            if (!deniedThisTurn.includes(label) && !(u.toolCallId && deniedIds.has(u.toolCallId))) {
              failedThisTurn.push(label);
              if (!failedTools.includes(label)) failedTools.push(label);
              textAfterFailure = false;
            }
          }
        }
      },
    });
    await acp.send('initialize', { protocolVersion: 1, clientCapabilities: {} });
    const mcpServers = payload.session && mcpUrl ? [{ name: 'digress', type: 'http', url: mcpUrl }] : [];
    const sysAppend = [payload.system, ACP_ENV_NOTE].filter(Boolean).join('\n\n');
    const sessParams = {
      cwd: acp.work,
      mcpServers,
      _meta: { antigravity: { systemPrompt: { append: sysAppend } } },
    };
    const sess = await acp.send('session/new', sessParams);
    if (!modelCache) parseGoogleModels(sess);
    const acpModel = pickAcpModel(payload.model, payload.effort);
    try { await acp.send('session/set_model', { sessionId: sess.sessionId, modelId: acpModel }); } catch { /* keep default */ }
    if (stopped) return;
    out = out || startStream(res);
    if (payload.session) payload.session.out = out;
    let prompt = toAcpPrompt(payload.messages);
    let stopReason = null, sawUsage = false, lastIn = 0, lastCached = 0, totalOut = 0, totalThought = 0, rounds = 0;
    for (let round = 0; ; round++) {
      deniedThisTurn = [];
      deniedIds = new Set();
      failedThisTurn = [];
      textAfterFailure = false;
      needSep = round > 0 && !!text && !/\s$/.test(text);
      const result = await acp.send('session/prompt', {
        sessionId: sess.sessionId,
        prompt,
      });
      if (stopped) return;
      rounds++;
      stopReason = (result && result.stopReason) || null;
      const u = (result && result.usage) || null;
      if (u) {
        sawUsage = true;
        lastIn = Number(u.inputTokens || 0);
        lastCached = Number(u.cachedReadTokens || 0);
        const outTok = Number(u.outputTokens || 0);
        const thTok = Number(u.thoughtTokens || 0);
        totalThought += thTok;
        totalOut += outTok + thTok;
      }
      const hadUnrecoveredDeny = deniedThisTurn.length > 0 && !textAfterFailure;
      const hadUnrecoveredFail = failedThisTurn.length > 0 && !textAfterFailure;
      if ((hadUnrecoveredDeny || hadUnrecoveredFail) && round < MAX_ACP_RECOVERIES) {
        const parts = [];
        if (deniedThisTurn.length) {
          const names = [...new Set(deniedThisTurn)].join(', ');
          parts.push(`The tool call (${names}) was blocked because it is disabled in Digress — do not call ${names} again.`);
        }
        if (failedThisTurn.length) {
          const names = [...new Set(failedThisTurn)].join(', ');
          parts.push(`The tool call (${names}) failed.`);
        }
        parts.push('Continue normally using only the tools allowed in this session (or the information you already have) and finish answering the user’s last question.');
        prompt = [{ type: 'text', text: parts.join(' ') }];
        continue;
      }
      break;
    }
    if (payload.web && text) {
      const found = groundedLinks(text);
      if (found.length) { const sl = sourcesLine(found); if (sl) out(sl); }
    }
    const usage = sawUsage ? {
      ctx: lastIn,
      cached: lastCached,
      out: totalOut,
      rounds,
      ...(winSize ? { window: winSize } : {}),
    } : undefined;
    let reason = null;
    if (!text.trim()) {
      if (deniedTools.length) reason = `blocked tool: ${deniedTools.join(', ')}`;
      else if (failedTools.length) reason = `failed tool: ${failedTools.join(', ')}`;
      else if (stopReason && stopReason !== 'end_turn') reason = `stopped: ${stopReason}`;
      else if (totalThought > 0) reason = `spent ${totalThought} thinking tokens with no output`;
      console.warn('[antigravity] empty reply:', JSON.stringify({
        model: acpModel, stopReason, inputTokens: lastIn, outputTokens: totalOut - totalThought, thoughtTokens: totalThought, rounds,
        calledTools, deniedTools, failedTools, stderrTail: acp.stderr().trim().slice(-300) || null,
      }));
    }
    out({
      done: true,
      model: String(payload.model || 'gemini-4-neon').replace(EFFORT_RE, ''),
      truncated: stopReason === 'max_tokens',
      ...(usage ? { usage } : {}),
      ...(reason ? { reason } : {}),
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
