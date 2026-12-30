// A generic OpenAI Chat Completions provider: any service exposing /v1/models and streaming /v1/chat/completions
// (OpenAI itself, relays, OpenRouter, Ollama, ...). It speaks standard Chat Completions, not the Responses API
// that chatgpt.mjs uses, so its message, tool and SSE conversions live here. The base URL and extra model names
// come from the connection's configuration (or .env), not from this file.
//
// Like other coding agents, it sends its own user-agent and a stable per-conversation x-session-id header; some
// services require that for routing and prompt caching. Nothing here is vendor-specific.
import net from 'node:net';
import { isSilentTool, MAX_TOOL_ROUNDS } from './doctools.mjs';
import { publicAddress } from './fetchdoc.mjs';

export const DEFAULT_BASE = 'https://api.openai.com/v1';
export const MODEL_PREFIX = 'compat:';
export const WHY = 'The server has no OpenAI-compatible connection. Add a base URL, model names and a key (or keyless localhost) in Connections, or OPENAI_COMPAT_API_KEY with OPENAI_COMPAT_BASE_URL in .env.';
const EFFORT = { low: 'low', medium: 'medium', high: 'high', xhigh: 'high', max: 'high' };
const LOOKUP_MS = 8000;    // /models must not hang Connections' "Checking…" or delay other providers
const CONNECT_MS = 30000;  // waiting for response headers only; a long reply stream is not capped
const SPECIAL = /embedding|image|imagen|dall-e|nano-banana|omni|tts|audio|live|transcribe|aqa|veo|lyria|genie|robotics|computer-use/i;
const MODEL_ID = /^[A-Za-z0-9_.:/@+-]{1,120}$/;

// Only public HTTPS, or localhost for a local model server; the server fetches this URL with the user's key.
export function normalizeBaseUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return DEFAULT_BASE;
  if (raw.length > 300) throw new Error('That API address is too long.');
  let u;
  try { u = new URL(raw); } catch { throw new Error('That API address is not a valid URL.'); }
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const local = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new Error('The API address must be an https:// URL (http:// is allowed only for localhost).');
  if (u.username || u.password || u.search || u.hash) throw new Error('The API address must be a clean base URL without credentials, query or fragment.');
  if (!u.pathname || u.pathname === '/') throw new Error('Include the /v1 path in the API address (for example https://api.example.com/v1).');
  // Reject private/link-local IP literals (reusing fetchdoc's blocklist), but don't check DNS results:
  // local proxies and VPNs commonly resolve public hostnames to fake-IP ranges like 198.18.x.x.
  if (!local && net.isIP(host) && !publicAddress(host)) throw new Error('The API address must be a public https:// address (or http://localhost for a local server).');
  return u.href.replace(/\/+$/, '');
}
export const isLocalBase = (baseUrl) => {
  try {
    const u = new URL(String(baseUrl || ''));
    const h = u.hostname.replace(/^\[|\]$/g, '');
    return (u.protocol === 'http:' || u.protocol === 'https:') && (h === 'localhost' || h === '127.0.0.1' || h === '::1');
  } catch { return false; }
}
// Internal IDs are namespaced so an upstream model named like another provider's model never collides with it.
export const internalId = (wireId) => MODEL_PREFIX + wireId;
export const wireId = (id) => String(id || '').startsWith(MODEL_PREFIX) ? String(id).slice(MODEL_PREFIX.length) : String(id || '');
// Manual model names: comma or newline separated; they are used verbatim as the model id in /chat/completions.
export function parseModels(value) {
  const parts = Array.isArray(value) ? value : String(value || '').split(/[,\n]+/);
  const out = [];
  for (const raw of parts) {
    const m = String(raw || '').trim();
    if (!m) continue;
    if (!MODEL_ID.test(m)) throw new Error('A model name contains unsupported characters: ' + m.slice(0, 40));
    if (!out.includes(m)) out.push(m);
    if (out.length >= 100) break;
  }
  return out;
}

const headers = (key, sessionId, keyless = false) => ({
  'content-type': 'application/json',
  ...(keyless ? {} : { authorization: 'Bearer ' + key }),
  'user-agent': 'digress/1.0',
  'x-session-id': sessionId,
});
// A stable session id for routing and prompt caching: one conversation over its replies, including tool rounds.
const sessionId = (payload) => 'ses_' + String(payload.sessionKey || 'default').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'ses_default';

// ---- models ----------------------------------------------------------------------------------
const windows = new Map();   // model id -> context window
let cache = null;
export const resetModels = () => { cache = null; };
export async function listModels(key, baseUrl, manual = [], keyless = false) {
  let base;
  try { base = normalizeBaseUrl(baseUrl); } catch { return manual.map((m) => [internalId(m), m]); }
  const ck = `${base}|${keyless ? '' : key}|${keyless}|${manual.join(',')}`;
  if (cache && cache.ck === ck && Date.now() - cache.at < 10 * 60 * 1000) return cache.list;
  const list = [], seen = new Set();
  let cacheable = false;
  try {
    const r = await fetch(base + '/models', { headers: headers(key, 'ses_digress_models', keyless), redirect: 'error', signal: AbortSignal.timeout(LOOKUP_MS) });
    if (r.ok) {
      const body = await r.json();
      if (body && Array.isArray(body.data)) {
        for (const m of body.data) {
          if (!m || typeof m.id !== 'string' || (m.type !== undefined && m.type !== 'chat') || SPECIAL.test(m.id) || seen.has(m.id)) continue;
          seen.add(m.id);
          const id = internalId(m.id);
          list.push([id, m.name || m.display_name || m.id]);
          const w = m.context && m.context.context !== undefined ? m.context.context : (m.context_window ?? m.max_input_tokens);
          if (Number.isFinite(w)) windows.set(id, w);
        }
        cacheable = true;
      } else {
        console.warn('OpenAI-compatible model list returned unexpected payload');
      }
    } else {
      await r.body?.cancel();
      if ((r.status === 404 || r.status === 405) && manual.length) cacheable = true;
    }
  } catch (e) { console.warn('OpenAI-compatible model list failed:', e.message); }
  // Manually named models work even without a /models directory, or to add models it doesn't list.
  for (const m of manual) if (!seen.has(m)) { seen.add(m); list.push([internalId(m), m]); }
  if (cacheable) cache = { ck, at: Date.now(), list };
  return list;
}
export function defaultModel(list, chosen) {
  if (chosen && chosen !== 'auto' && list.some(([id]) => id === chosen)) return chosen;
  return list.length ? list[0][0] : null;
}
export async function checkKey(key, baseUrl, opts = {}) {
  let base;
  try { base = normalizeBaseUrl(baseUrl); } catch (e) { return { error: e.message }; }
  const keyless = opts.keyless === true;
  if (!keyless && !key) return { error: 'An API key is required.' };
  try {
    const r = await fetch(base + '/models', { headers: headers(key, 'ses_digress_check', keyless), redirect: 'error', signal: AbortSignal.timeout(LOOKUP_MS) });
    await r.body?.cancel();
    if (r.ok) return { ok: true };
    // A service without a /models directory may answer 404/405; with manual models that is an explicit unverified exception.
    if ((r.status === 404 || r.status === 405) && opts.manual && opts.manual.length) return { ok: true, unverified: true };
    if (r.status === 401 || r.status === 403) return { error: 'The API rejected that key.' };
    return { error: `The API answered ${r.status} while checking the connection.` };
  } catch (e) {
    if (e && e.name === 'TimeoutError') return { error: `Could not reach the API within ${LOOKUP_MS / 1000} seconds. Check the Base URL or try again.` };
    return { error: 'Could not reach the API: ' + e.message };
  }
}

// ---- conversions -----------------------------------------------------------------------------
// payload.messages is already normalized by server/content.mjs
export const toChatCompletions = (msgs) => msgs.map((m) => {
  const parts = m.parts.filter((p) => p.type !== 'text' || p.text !== '');
  const plain = parts.length === 1 && parts[0].type === 'text';
  return {
    role: m.role,
    content: plain ? parts[0].text : parts.map((p) => (p.type === 'text'
      ? { type: 'text', text: p.text }
      : { type: 'image_url', image_url: { url: `data:${p.mediaType};base64,${p.data}` } })),
  };
}).filter((m) => m.content.length);

const toolsForChatCompletions = (s) => s.tools.map((t) => ({
  type: 'function', function: { name: t.name, description: t.description, parameters: t.schema, strict: false },
}));
// OpenAI documents only text content in role:'tool' messages, so images from view_page are sent as a
// following role:'user' message (all tool results still come before it, paired with the assistant's tool_calls).
function resultForChatCompletions(r, callId) {
  const texts = [], images = [];
  for (const [i, p] of r.parts.entries()) {
    if (p.type === 'text') texts.push({ type: 'text', text: (r.error && i === 0 ? 'Error: ' : '') + (p.text || '(empty)') });
    else images.push({ type: 'image_url', image_url: { url: `data:${p.mediaType};base64,${p.data}` } });
  }
  const content = texts.length === 1 ? texts[0].text : (texts.length ? texts : [{ type: 'text', text: '(image result attached)' }]);
  return { message: { role: 'tool', tool_call_id: callId, content }, images };
}
const requestBody = ({ messages, model, effort, session, final }, withEffort, withUsage = true) => {
  const body = { model: wireId(model), stream: true, messages };
  if (withUsage) body.stream_options = { include_usage: true };
  if (withEffort && EFFORT[effort]) body.reasoning_effort = EFFORT[effort];
  const tools = session ? toolsForChatCompletions(session) : [];
  if (tools.length) { body.tools = tools; if (final) body.tool_choice = 'none'; }
  return body;
};
function errorText(txt, status) {
  let msg = '';
  try { const j = JSON.parse(txt); msg = (j.error && (j.error.message || j.error)) || (j.message || ''); } catch { /* not JSON */ }
  if (typeof msg === 'object') msg = '';
  if (status === 401) return 'The OpenAI-compatible API key was rejected. Check it in Connections (or OPENAI_COMPAT_API_KEY in .env).';
  return msg ? 'The model request failed (' + status + '): ' + msg : 'The model request failed (' + status + ').';
}

// ---- the reply ----------------------------------------------------------------------------------
// h = {startStream, fail} from server.mjs. The reply is written as NDJSON lines into the run (res).
export async function chat(payload, res, h) {
  let base;
  try { base = normalizeBaseUrl(payload.baseUrl); } catch (e) { return h.fail(res, 400, e.message); }
  const ctrl = new AbortController();
  res.on('close', () => { if (!res.writableFinished) ctrl.abort(); });
  const connectTimedOut = () => ctrl.signal.aborted && ctrl.signal.reason && ctrl.signal.reason.message === 'connect timeout';
  const slowConnect = () => `The model did not start replying within ${CONNECT_MS / 1000} seconds.`;
  const sid = sessionId(payload);
  // Only cap the wait for response headers: a signal passed to fetch also aborts the body stream, so a
  // stream-wide timeout would cut off long reasoning replies. Clear the timer as soon as headers arrive.
  const send = (body) => {
    const timer = setTimeout(() => ctrl.abort(new Error('connect timeout')), CONNECT_MS);
    return fetch(base + '/chat/completions', {
      method: 'POST', signal: ctrl.signal, redirect: 'error',
      headers: headers(payload.key, sid, payload.keyless === true), body: JSON.stringify(body),
    }).finally(() => clearTimeout(timer));
  };
  let messages = [{ role: 'system', content: payload.system || '' }, ...toChatCompletions(payload.messages)];
  let withEffort = true, withUsage = true, final = false, upstream;
  try {
    upstream = await send(requestBody({ ...payload, messages, final }, withEffort, withUsage));
    for (let tries = 0; tries < 2 && upstream.status === 400; tries++) {
      const txt = await upstream.text();
      if (withEffort && EFFORT[payload.effort] && /effort|reasoning/i.test(txt)) {
        withEffort = false;
        upstream = await send(requestBody({ ...payload, messages, final }, withEffort, withUsage));
        continue;
      }
      if (withUsage && /stream_options|include_usage/i.test(txt)) {
        withUsage = false;
        upstream = await send(requestBody({ ...payload, messages, final }, withEffort, withUsage));
        continue;
      }
      return h.fail(res, 400, errorText(txt, 400));
    }
  } catch (e) {
    if (ctrl.signal.aborted) return connectTimedOut() ? h.fail(res, 504, slowConnect()) : undefined;
    return h.fail(res, 502, 'Could not reach the API: ' + e.message);
  }
  if (!upstream.ok) return h.fail(res, upstream.status === 401 ? 502 : upstream.status, errorText(await upstream.text(), upstream.status));

  const out = h.startStream(res);
  if (payload.session) payload.session.out = out;
  const st = { any: false, hasText: false, truncated: false, usage: null, lastUsage: null, error: null };
  const dec = new TextDecoder();
  const readRound = async (up) => {
    const calls = new Map();
    let text = '', finish = null, complete = false;
    try {
      let buf = '';
      for await (const chunk of up.body) {
        buf += dec.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (data === '[DONE]') return { calls, text, finish, complete: true };
          let ev; try { ev = JSON.parse(data); } catch { continue; }
          if (ev.error) { st.error = errorText(JSON.stringify(ev.error), 500); return { calls, text, finish, complete: true }; }
          if (ev.usage) st.lastUsage = ev.usage;
          const ch = (ev.choices || [])[0];
          if (!ch) continue;
          if (ch.finish_reason) { finish = ch.finish_reason; complete = true; }
          const delta = ch.delta || {};
          const th = typeof delta.reasoning_content === 'string' ? delta.reasoning_content : (typeof delta.reasoning === 'string' ? delta.reasoning : '');
          if (th) out({ thought: th });
          if (typeof delta.content === 'string' && delta.content) {
            st.any = true; st.hasText = true; text += delta.content; out({ d: delta.content });
          }
          for (const tc of delta.tool_calls || []) {
            const at = tc.index === undefined ? calls.size : tc.index;
            const c = calls.get(at) || { id: '', type: 'function', function: { name: '', arguments: '' } };
            if (tc.id) c.id = tc.id;
            if (tc.function && tc.function.name && !c.function.name) c.function.name = tc.function.name;
            if (tc.function && tc.function.arguments) c.function.arguments += tc.function.arguments;
            calls.set(at, c);
          }
        }
      }
    } catch (e) {
      if (connectTimedOut()) st.error = slowConnect();
      else if (!ctrl.signal.aborted) st.error = 'The connection to the model was interrupted.';
    }
    return { calls, text, finish, complete };
  };
  try {
    for (let round = 0; ; round++) {
      const { calls, text, finish, complete } = await readRound(upstream);
      if (finish === 'length') st.truncated = true;
      if (st.lastUsage) {
        const u = st.lastUsage, g = st.usage || (st.usage = { ctx: 0, cached: 0, out: 0, rounds: 0 });
        g.rounds++; g.ctx = u.prompt_tokens || 0; g.cached = (u.prompt_tokens_details && u.prompt_tokens_details.cached_tokens) || 0;
        g.out += u.completion_tokens || 0;
        st.lastUsage = null;
      }
      if (!st.error && !complete && !ctrl.signal.aborted) st.error = 'The connection to the model was interrupted.';
      if (st.error) break;
      const list = [...calls.values()].filter((c) => c.function.name);
      if (list.length && payload.session && !final) {
        const results = [], images = [];
        let anyErr = false;
        for (const c of list) {
          let input = {};
          try { input = JSON.parse(c.function.arguments || '{}'); } catch { /* bad arguments: let the tool report it */ }
          const r = await payload.session.call(c.function.name, input);
          if (r.error) anyErr = true;
          const res = resultForChatCompletions(r, c.id);
          results.push(res.message);
          images.push(...res.images);
        }
        if (ctrl.signal.aborted) break;
        if (st.hasText && !anyErr && list.every((c) => isSilentTool(c.function.name))) break;
        messages = [...messages, { role: 'assistant', content: text || '', tool_calls: list }, ...results];
        if (images.length) messages.push({ role: 'user', content: [{ type: 'text', text: 'Images from the tool results above:' }, ...images] });
        if (round + 1 >= MAX_TOOL_ROUNDS) final = true;
        try { upstream = await send(requestBody({ ...payload, messages, final }, withEffort, withUsage)); }
        catch (e) {
          if (connectTimedOut()) st.error = slowConnect();
          else if (!ctrl.signal.aborted) st.error = 'The connection to the model was interrupted.';
          break;
        }
        if (!upstream.ok) { st.error = errorText(await upstream.text(), upstream.status); break; }
        continue;
      }
      if (!st.any && finish && finish !== 'stop') st.error = `stopped: ${finish}`;
      break;
    }
  } catch (e) {
    if (connectTimedOut()) st.error = slowConnect();
    else if (!ctrl.signal.aborted) st.error = 'The connection to the model was interrupted.';
  }
  if (st.error) out({ error: st.error });
  else {
    const w = windows.get(payload.model);
    out({ done: true, model: payload.model, truncated: st.truncated, ...(st.usage ? { usage: { ...st.usage, ...(w ? { window: w } : {}) } } : {}) });
  }
  res.end();
}
