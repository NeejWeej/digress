#!/usr/bin/env node
// Digress server: serves the app, keeps your data on disk, and relays model calls to Claude
// (through the Claude Code CLI on your subscription, or the Anthropic API with a key).
// No dependencies; needs Node 22.5 or newer (uses built-in node:sqlite). Configuration comes from the environment or a .env file.
//
//   GET  /api/health                   {app:'digress', search:true, maxUploadBytes, llm:bool, provider, providers, web:bool, why}
//   POST /api/share                    encrypted snapshot -> {id, expires} (when publishing is configured)
//   GET  /api/models                   {models:[[id,label]], efforts:{[id]:string[]}, defaultLabel, default, chosen, routes}
//   GET|PUT /api/prefs                 {defaultModel}: preferences shared by every device
//   GET /api/connections               the model providers and how each is connected (never a key, only its last 4)
//   PUT|DELETE /api/connections/:id    {key}: add (checked with the provider first) or remove an API key (anthropic, gemini, openai-compat)
//   GET /api/limits                    latest passively captured 5h/7d plan usage percentages per provider family
//   GET  /api/guide                    {docs:[{name,file,text}]}: Digress's own documentation (Ask about Digress)
//   GET  /api/tools                    {tools:[{name,description,schema}], maxCalls, maxCards, maxWikiWrites}: what the model can be given
//   POST /api/chat                     {system, messages, model, effort, web} -> streamed lines: {d}, {search}, {sources},
//                                      then {done,model,truncated} or {error}  (see PROVIDERS)
//   GET  /api/store/:coll              [{id, data}]          (coll: convs | index | cards | skills | prompts)
//   GET|PUT|PATCH|DELETE /api/store/:coll/:id   (convs: PUT with x-base-rev -> 409 {current} / 410; GET ?rev -> {rev})
//   GET /api/chat/run/:id?from=N       reattach to a reply (runs.mjs);  POST /api/chat/stop {chat}
//   GET /api/chat/runs?checks=...      lightweight status of tracked runs + active server runs
//   POST /api/chat/tool                {chat, id, parts|error}: the page's answer to a tool call it was sent ({tool})
//   * /api/mcp/:token                  Claude Code calling those tools, for one reply (doctools.mjs)
//   POST /api/fetch-doc                {url} -> a document from a link, fetched strictly (fetchdoc.mjs)
//   POST /api/fetch-x                  {url} -> an X/Twitter thread upward from a status link (xclip.mjs)
//   GET  /api/search?q=&scope=&cid=&tid=&folder=&limit=   {results}: FTS5 search (db.mjs), ranked by web/js/searchrank.js,
//                                      as the page's own search is (tests/search_parity.mjs keeps them agreeing)
//   GET  /api/doc-pages/:id?from=&to=  {total, pages}: reassembled indexed document pages (db.mjs)
//   GET  /api/links/:id                {incoming}: cross-conversation backlinks targeting :id (db.mjs)
//   GET|PUT /api/layout/:conv[?device=]  per-device layout
//   POST /api/files?type=...           raw body -> {id}
//   GET|DELETE /api/files/:id
//   GET  /api/storage                  {totalBytes, convBytes, fileBytes, unreferencedFileBytes, convs, files}

import { boundedBytes, HOSTED_LIMIT, shareId, shareKey } from '../web/js/hosted-share.js';
import http from 'node:http';
import { promises as fs, createReadStream, readFileSync, existsSync, watch } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
const gzipAsync = promisify(zlib.gzip);
import { spawn, spawnSync } from 'node:child_process';
import os from 'node:os';
import * as chatgpt from './chatgpt.mjs';
import * as openaiCompat from './openai-compat.mjs';
import * as gemini from './gemini.mjs';
import * as antigravity from './antigravity.mjs';
import { fetchDocument, WARNINGS } from './fetchdoc.mjs';
import { fetchXThread } from './xclip.mjs';
import { normalizeMessages, toAnthropic, toClaudeCodeBlocks, IMAGE_TYPES, MAX_IMAGE_BYTES, MAX_IMAGES, isImage, sourcesLine } from './content.mjs';
import { createRun, getRun, runState, listActiveRuns, DETACH_MS } from './runs.mjs';
import { guideDocs } from './guide.mjs';
import { libFile, libType } from './libs.mjs';
import { openSession, deliverResult, handleMcp, toolsForAnthropic, resultForAnthropic, claudeCodeToolNames, pickTools, isSilentTool, ALL_TOOLS, MAX_TOOL_CALLS, MAX_CARD_CALLS, MAX_SUGGESTED_PATHS, MAX_WIKI_WRITES, MAX_TOOL_ROUNDS } from './doctools.mjs';
import { openDb } from './db.mjs';
import { makeServerToolExec } from './server-tools.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---- config ---------------------------------------------------------------
function loadDotEnv(file) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
}
loadDotEnv(path.join(ROOT, '.env'));

// Deployment settings are trusted operator inputs. Keep the upload credential out of provider subprocesses.
function sharingUrl(value) {
  if (!value) return undefined;
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.search) {
    throw new Error('Sharing endpoints require a clean HTTPS URL.');
  }
  return url.href;
}
const viewerUrl = sharingUrl(process.env.DIGRESS_PUBLIC_URL);
const uploadUrl = sharingUrl(process.env.DIGRESS_SHARE_UPLOAD_URL);
const uploadSecret = process.env.DIGRESS_SHARE_UPLOAD_SECRET;
delete process.env.DIGRESS_SHARE_UPLOAD_SECRET;
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1'; // localhost only by default; expose it with `tailscale serve`
const DATA = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
// API keys: from .env, or pasted in the app (Connections) and kept in data/keys.json, which only this server's user
// can read (0600). .env wins. A key is never sent back to the page: only whether one is set, where from, and its
// last 4 characters.
const ENV_KEYS = { anthropic: process.env.ANTHROPIC_API_KEY || '', gemini: process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '', 'openai-compat': process.env.OPENAI_COMPAT_API_KEY || '' };
const COMPAT_ENV_BASE = process.env.OPENAI_COMPAT_BASE_URL || '';
// Capture once and scrub: a credential for the model server must never reach child processes (claude, agy, pdftoppm, ...).
delete process.env.OPENAI_COMPAT_API_KEY;
delete process.env.OPENAI_COMPAT_BASE_URL;
const API_BASE = (process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/$/, '');
const DEFAULT_MODEL = process.env.DEFAULT_MODEL || 'claude-opus-5-5';
const MAX_TOKENS = Number(process.env.MAX_TOKENS || 16000);
const rawMaxUploadMb = Number(process.env.MAX_UPLOAD_MB);
const MAX_UPLOAD = Math.round((Number.isFinite(rawMaxUploadMb) && rawMaxUploadMb > 0 ? rawMaxUploadMb : 50) * 1024 * 1024);
const MAX_JSON = 8 * 1024 * 1024;
const MAX_CHAT_JSON = 64 * 1024 * 1024; // a conversation can carry images (snips, pages, screenshots), each up to 5 MB
const MAX_STORE_JSON = 64 * 1024 * 1024; // a saved conversation and its search index grow with it (~20 KB a clipped branch: 8 MB was ~390 branches)
const WEB = path.join(ROOT, 'web', 'index.html');
const COLLECTIONS = new Set(['convs', 'index', 'cards', 'skills', 'prompts', 'share_sync']); // cards: flashcards, kept apart from conversations because review spans all of them; skills: SKILL.md files added in the app; prompts: the reader's own system prompt and quick questions ('custom'); share_sync: per-conversation hosted-link sync state
const FILE_TYPES = new Set(['application/pdf', 'text/markdown', 'text/plain', ...IMAGE_TYPES]); // images: pasted screenshots (no SVG: it can carry scripts)

// ---- helpers --------------------------------------------------------------
const validId = (id) => typeof id === 'string' && /^[A-Za-z0-9_.:@+-]{1,200}$/.test(id) && id !== '.' && id !== '..';

const acceptsGzip = (req) => !!(req && /\bgzip\b/i.test(req.headers['accept-encoding'] || ''));
const COMPRESSIBLE = /^(text\/|application\/(json|javascript|manifest\+json)|image\/svg\+xml)/i;

function send(res, status, body, headers = {}) {
  const data = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, { 'content-type': typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json', 'cache-control': 'no-store', ...headers });
  res.end(data);
}
async function sendJson(req, res, status, body, headers = {}) {
  const raw = Buffer.from(JSON.stringify(body), 'utf8');
  if (raw.length >= 1024 && acceptsGzip(req)) {
    const gz = await gzipAsync(raw, { level: 1 });
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'content-encoding': 'gzip', 'vary': 'accept-encoding', 'content-length': gz.length, ...headers });
    return res.end(gz);
  }
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'content-length': raw.length, ...headers });
  res.end(raw);
}
async function sendStatic(req, res, file, contentType, headers = {}, transform = null) {
  let st;
  try { st = await fs.stat(file); } catch { return fail(res, 404, 'Not found'); }
  const etag = `W/"${st.size}-${Math.trunc(st.mtimeMs)}${transform ? '-t' : ''}"`;
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { etag, ...headers });
    return res.end();
  }
  const canGz = st.size >= 1024 && COMPRESSIBLE.test(contentType) && acceptsGzip(req);
  if (transform) {
    const out = Buffer.from(transform(await fs.readFile(file, 'utf8')), 'utf8');
    if (canGz) {
      const gz = await gzipAsync(out, { level: 1 });
      res.writeHead(200, { 'content-type': contentType, etag, 'content-encoding': 'gzip', 'vary': 'accept-encoding', 'content-length': gz.length, ...headers });
      return res.end(gz);
    }
    res.writeHead(200, { 'content-type': contentType, etag, 'content-length': out.length, ...headers });
    return res.end(out);
  }
  if (canGz) {
    res.writeHead(200, { 'content-type': contentType, etag, 'content-encoding': 'gzip', 'vary': 'accept-encoding', ...headers });
    return createReadStream(file).pipe(zlib.createGzip({ level: 1 })).pipe(res);
  }
  res.writeHead(200, { 'content-type': contentType, etag, 'content-length': st.size, ...headers });
  return createReadStream(file).pipe(res);
}
async function swBuildInfo() {
  const webDir = path.join(ROOT, 'web');
  const jsDir = path.join(webDir, 'js');
  const jsFiles = (await fs.readdir(jsDir)).filter((f) => f.endsWith('.js')).sort();
  const entries = [
    ['./', path.join(webDir, 'index.html')],
    ['styles.css', path.join(webDir, 'styles.css')],
    ['prompts.js', path.join(webDir, 'prompts.js')],
    ['threads.js', path.join(webDir, 'threads.js')],
    ...jsFiles.map((f) => [`js/${f}`, path.join(jsDir, f)]),
  ];
  const swPath = path.join(webDir, 'sw.js');
  const hash = crypto.createHash('sha256');
  hash.update(DEV ? 'dev:' : 'prod:');
  for (const [, fp] of [...entries, ['sw.js', swPath]]) {
    const st = await fs.stat(fp);
    hash.update(`${fp}:${st.size}:${Math.trunc(st.mtimeMs)}\n`);
  }
  const build = hash.digest('hex').slice(0, 12);
  const assets = entries.map(([u]) => u);
  return { build, assets, swPath };
}
async function sendSw(req, res) {
  let info;
  try { info = await swBuildInfo(); } catch { return fail(res, 404, 'Not found'); }
  const etag = `W/"sw-${info.build}"`;
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { etag, 'cache-control': 'no-cache' });
    return res.end();
  }
  let src = await fs.readFile(info.swPath, 'utf8');
  src = src
    .replace("const BUILD = 'dev';", `const BUILD = ${JSON.stringify(info.build)};`)
    .replace('const APP_ASSETS = [];', `const APP_ASSETS = ${JSON.stringify(info.assets)};`);
  const out = Buffer.from(src, 'utf8');
  if (out.length >= 1024 && acceptsGzip(req)) {
    const gz = await gzipAsync(out, { level: 1 });
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', etag, 'cache-control': 'no-cache', 'content-encoding': 'gzip', 'vary': 'accept-encoding', 'content-length': gz.length });
    return res.end(gz);
  }
  res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', etag, 'cache-control': 'no-cache', 'content-length': out.length });
  return res.end(out);
}
const fail = (res, status, error) => send(res, status, { error });
function failRun(res, status, error) {
  if (res.headersSent) {
    if (!res.writableFinished && !res.destroyed) {
      res.write(JSON.stringify({ error: String(error || 'Server error') }) + '\n');
      res.end();
    }
    return;
  }
  return fail(res, status, error);
}

// Past the limit the rest is read and thrown away, so the 413 reaches the page (destroying the socket at once
// left it a dropped connection, which the page took for being offline and retried for ever); past twice the
// limit, it's cut off anyway. Supports Content-Encoding: gzip with the same cap enforced on both compressed
// and uncompressed bytes so a compressed payload can't expand past the limit in memory.
function readBody(req, limit) {
  const enc = String(req.headers['content-encoding'] || '').trim().toLowerCase();
  if (enc && enc !== 'identity' && enc !== 'gzip') {
    return Promise.reject(Object.assign(new Error('Unsupported content encoding'), { status: 415 }));
  }
  const raw = new Promise((resolve, reject) => {
    const chunks = []; let size = 0, over = false;
    const tooLarge = () => Object.assign(new Error('too large'), { status: 413 });
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { over = true; chunks.length = 0; if (size > limit * 2 + (1 << 20)) { reject(tooLarge()); req.destroy(); } }
      else chunks.push(c);
    });
    req.on('end', () => (over ? reject(tooLarge()) : resolve(Buffer.concat(chunks))));
    req.on('error', reject);
  });
  if (enc !== 'gzip') return raw;
  return raw.then((buf) => new Promise((resolve, reject) => {
    const out = []; let size = 0, settled = false;
    const done = (err, val) => { if (settled) return; settled = true; err ? reject(err) : resolve(val); };
    const gz = zlib.createGunzip();
    gz.on('data', (c) => {
      size += c.length;
      if (size > limit) { gz.destroy(); done(Object.assign(new Error('too large'), { status: 413 })); }
      else out.push(c);
    });
    gz.on('end', () => done(null, Buffer.concat(out)));
    gz.on('error', () => done(Object.assign(new Error('Invalid gzip body'), { status: 400 })));
    gz.end(buf);
  }));
}
async function readJson(req, limit = MAX_JSON) {
  const buf = await readBody(req, limit);
  try { return JSON.parse(buf.toString('utf8') || 'null'); } catch { throw Object.assign(new Error('Invalid JSON'), { status: 400 }); }
}

// write via a temp file + rename, so a crash never leaves half a conversation on disk
async function writeAtomic(file, data, mode) {
  const tmp = file + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
  await fs.writeFile(tmp, data, mode ? { mode } : undefined);
  await fs.rename(tmp, file);
}
const KEYS_FILE = path.join(DATA, 'keys.json');
const PREFS_FILE = path.join(DATA, 'prefs.json');
let appKeys = { keys: {}, active: {} };
// One replaceable OpenAI-compatible connection: its endpoint and credential (or keyless flag) live together in
// keys.json (0600), so a failed write can never leave a key paired with the wrong URL.
const compatRecord = (raw) => {
  if (!raw || typeof raw !== 'object') return null;
  const keyless = raw.keyless === true;
  const key = typeof raw.key === 'string' ? raw.key.trim() : '';
  if (!keyless && !key) return null;
  return {
    baseUrl: typeof raw.baseUrl === 'string' ? raw.baseUrl.trim() : '',
    models: Array.isArray(raw.models) ? raw.models : [],
    ...(keyless ? { keyless: true } : { key }),
  };
};
function normalizeKeys(raw) {
  const out = { keys: {}, active: {} };
  if (!raw || typeof raw !== 'object') return out;
  for (const p of ['anthropic', 'gemini']) {
    const arr = Array.isArray(raw.keys && raw.keys[p])
      ? raw.keys[p].filter((x) => x && typeof x.key === 'string' && x.key.trim()).map((x) => ({
          id: String(x.id || crypto.randomBytes(6).toString('hex')),
          name: String(x.name || 'Default').trim().slice(0, 40) || 'Default',
          key: x.key.trim(),
        }))
      : (typeof raw[p] === 'string' && raw[p].trim() ? [{ id: 'default', name: 'Default', key: raw[p].trim() }] : []);
    if (arr.length) {
      out.keys[p] = arr;
      const act = raw.active && raw.active[p];
      out.active[p] = arr.some((x) => x.id === act) ? act : arr[0].id;
      out[p] = (arr.find((x) => x.id === out.active[p]) || arr[0]).key;
    }
  }
  const compat = compatRecord(raw.openaiCompat);
  if (compat) out.openaiCompat = compat;
  return out;
}
try { appKeys = normalizeKeys(JSON.parse(readFileSync(KEYS_FILE, 'utf8'))); } catch { /* none yet */ }
const appKeyList = (k) => (appKeys.keys && appKeys.keys[k]) || [];
const activeAppKeyEntry = (k) => { const list = appKeyList(k); return list.find((x) => x.id === (appKeys.active && appKeys.active[k])) || list[0] || null; };
const apiKey = (k) => ENV_KEYS[k] || (k === 'openai-compat'
  ? (appKeys.openaiCompat && !appKeys.openaiCompat.keyless ? appKeys.openaiCompat.key : '')
  : (activeAppKeyEntry(k) && activeAppKeyEntry(k).key)) || '';
async function writeKeys(next) {
  const norm = normalizeKeys(next);
  await fs.mkdir(DATA, { recursive: true });
  await writeAtomic(KEYS_FILE, JSON.stringify(norm), 0o600);
  await fs.chmod(KEYS_FILE, 0o600).catch(() => {});
  appKeys = norm;
}
async function addAppKey(k, key, name) {
  return withLock(KEYS_FILE, async () => {
    const list = appKeyList(k).map((x) => ({ ...x }));
    const cleanName = String(name || '').trim().slice(0, 40) || (list.length ? `Key ${list.length + 1}` : 'Default');
    const id = 'k_' + crypto.randomBytes(6).toString('hex');
    list.push({ id, name: cleanName, key });
    const next = { keys: { ...appKeys.keys, [k]: list }, active: { ...appKeys.active, [k]: id }, ...(appKeys.openaiCompat ? { openaiCompat: appKeys.openaiCompat } : {}) };
    await writeKeys(next);
    return id;
  });
}
async function removeAppKey(k, keyId) {
  return withLock(KEYS_FILE, async () => {
    const list = keyId ? appKeyList(k).filter((x) => x.id !== keyId) : [];
    const keys = { ...appKeys.keys }, active = { ...appKeys.active };
    if (list.length) {
      keys[k] = list;
      if (!list.some((x) => x.id === active[k])) active[k] = list[0].id;
    } else {
      delete keys[k];
      delete active[k];
    }
    await writeKeys({ keys, active, ...(appKeys.openaiCompat ? { openaiCompat: appKeys.openaiCompat } : {}) });
  });
}
async function updateAppKey(k, keyId, { name, active } = {}) {
  return withLock(KEYS_FILE, async () => {
    const list = appKeyList(k).map((x) => ({ ...x }));
    const item = list.find((x) => x.id === keyId);
    if (!item) return false;
    if (typeof name === 'string') item.name = name.trim().slice(0, 40) || item.name;
    const act = { ...appKeys.active };
    if (active) act[k] = keyId;
    await writeKeys({ keys: { ...appKeys.keys, [k]: list }, active: act, ...(appKeys.openaiCompat ? { openaiCompat: appKeys.openaiCompat } : {}) });
    return true;
  });
}
async function setCompatConn(rec, expectedPrev) {
  return withLock(KEYS_FILE, async () => {
    if (expectedPrev !== undefined) {
      const live = appKeys.openaiCompat || null;
      const same = (live === null && expectedPrev === null)
        || (live && expectedPrev && live.baseUrl === expectedPrev.baseUrl
          && (live.key || '') === (expectedPrev.key || '') && !!live.keyless === !!expectedPrev.keyless);
      if (!same) return false;
    }
    const next = { keys: { ...appKeys.keys }, active: { ...appKeys.active } };
    if (rec) next.openaiCompat = rec;
    await writeKeys(next);
    return true;
  });
}
// one write at a time per file
const locks = new Map();
function withLock(key, fn) {
  const prev = locks.get(key) || Promise.resolve();
  const next = prev.then(fn, fn);
  locks.set(key, next.catch(() => {}));
  return next;
}

// ---- storage: SQLite + FTS5 (server/db.mjs) ---------------------------------
const db = openDb(DATA);
if (db.migratedCount) console.log(`Migrated ${db.migratedCount} legacy JSON records into SQLite (backup kept in _legacy_json/).`);
const listConvMeta = () => db.listConvMeta();
const listDocs = (coll) => db.listDocs(coll);
const readDoc = (coll, id) => db.readDoc(coll, id);
const updateConv = (id, fn) => db.updateConv(id, fn);
const LAYOUT_DAYS = Number(process.env.LAYOUT_DAYS || 90);

// Uploaded files (documents, pasted images, article images, card snips) are referenced from conversations and
// cards as "asset" / "assetId". Delete the ones nothing references any more. Files younger than minAgeMs are
// left alone (a page uploads before it saves the conversation that points at it).
async function sweepFiles(minAgeMs = 24 * 3600e3) {
  const dir = path.join(DATA, 'files');
  let names; try { names = await fs.readdir(dir); } catch { return 0; }
  let used;
  try { used = db.allUsedAssets(); } catch { return 0; }
  let gone = 0;
  for (const n of names) {
    const m = n.match(/^([a-f0-9]{32})$/); if (!m || used.has(m[1])) continue;
    let created = 0; try { created = JSON.parse(await fs.readFile(path.join(dir, n + '.meta.json'), 'utf8')).created || 0; } catch { /* no meta: old */ }
    if (Date.now() - created < minAgeMs) continue;
    await fs.rm(path.join(dir, n), { force: true }); await fs.rm(path.join(dir, n + '.meta.json'), { force: true }); gone++;
  }
  return gone;
}

async function storageUsage() {
  const dir = path.join(DATA, 'files');
  const fileMap = new Map();
  let names = [];
  try { names = await fs.readdir(dir); } catch { /* no files dir yet */ }
  for (const n of names) {
    if (!/^[a-f0-9]{32}$/.test(n)) continue;
    let type = '', bytes = 0, created = 0;
    try {
      const meta = JSON.parse(await fs.readFile(path.join(dir, n + '.meta.json'), 'utf8'));
      type = String(meta.type || '');
      bytes = Number(meta.size || 0);
      created = Number(meta.created || 0);
    } catch { /* fall back to stat */ }
    if (!bytes || !created) {
      try {
        const st = await fs.stat(path.join(dir, n));
        if (!bytes) bytes = st.size || 0;
        if (!created) created = Math.round(st.mtimeMs || 0);
      } catch { continue; }
    }
    fileMap.set(n, { id: n, type, bytes, created });
  }
  const rows = db.listConvStorage();
  const assetConvs = new Map();
  const assetDocName = new Map();
  for (const c of rows) {
    if (c.docAsset && c.docName && !assetDocName.has(c.docAsset)) assetDocName.set(c.docAsset, c.docName);
    for (const a of c.assets) {
      if (!assetConvs.has(a)) assetConvs.set(a, []);
      assetConvs.get(a).push({ id: c.id, title: c.title, trashed: c.trashed, updated: c.updated });
    }
  }
  let convBytes = 0;
  const convs = rows.map((c) => {
    convBytes += c.chatBytes;
    let exclusiveFileBytes = 0, sharedFileBytes = 0, fileCount = 0;
    for (const a of c.assets) {
      const f = fileMap.get(a);
      if (!f) continue;
      fileCount++;
      if ((assetConvs.get(a) || []).length > 1) sharedFileBytes += f.bytes;
      else exclusiveFileBytes += f.bytes;
    }
    return {
      id: c.id,
      title: c.title,
      updated: c.updated,
      trashed: c.trashed,
      archived: c.archived,
      folder: c.folder,
      docName: c.docName,
      docAsset: c.docAsset,
      chatBytes: c.chatBytes,
      exclusiveFileBytes,
      sharedFileBytes,
      totalBytes: c.chatBytes + exclusiveFileBytes + sharedFileBytes,
      fileCount,
    };
  }).sort((a, b) => (b.totalBytes - a.totalBytes) || (b.updated - a.updated));
  let fileBytes = 0, unreferencedFileBytes = 0;
  const files = [];
  for (const f of fileMap.values()) {
    fileBytes += f.bytes;
    const refs = assetConvs.get(f.id) || [];
    if (!refs.length) { unreferencedFileBytes += f.bytes; continue; }
    const name = assetDocName.get(f.id) || '';
    const kind = name || f.type === 'application/pdf' || f.type.startsWith('text/') ? 'doc'
      : f.type.startsWith('image/') ? 'image' : 'file';
    const updated = refs.reduce((m, r) => Math.max(m, r.updated || 0), f.created || 0);
    files.push({ id: f.id, type: f.type, bytes: f.bytes, updated, name, kind, convs: refs.map(({ id, title, trashed }) => ({ id, title, trashed })) });
  }
  files.sort((a, b) => b.bytes - a.bytes);
  return { totalBytes: convBytes + fileBytes, convBytes, fileBytes, unreferencedFileBytes, convs, files };
}

// The trash: a deleted conversation is kept, marked `trashed` (when, ms), for TRASH_DAYS, so it can be restored;
// then it goes for good, with its layouts, its search index and any file nothing else uses. Checked at startup
// and every hour.
const TRASH_DAYS = 7;   // the page says so too (index.html TRASH_DAYS)
async function purgeTrash() {
  const gone = db.purgeTrash(TRASH_DAYS);
  if (gone) await sweepFiles(10 * 60e3);
  return gone;
}
function trashTick() { purgeTrash().then((n) => { if (n) console.log(`Emptied ${n} conversation${n > 1 ? 's' : ''} from the trash (deleted over ${TRASH_DAYS} days ago).`); }).catch((e) => console.warn('trash:', e.message)); }

// ---- model providers ----------------------------------------------------------
// claude-code: runs the Claude Code CLI (`claude -p`) signed in with your Claude subscription. Personal use only.
// anthropic:   calls the Anthropic API with ANTHROPIC_API_KEY.
// chatgpt:     ChatGPT models on your ChatGPT plan, via "Sign in with ChatGPT" (server/chatgpt.mjs).
// One Claude provider is used (the CLI, or the API when there's a key), and ChatGPT joins it once you've
// signed in, so both sets of models show in the picker. Each reply goes to the provider that owns its model.
const CLAUDE_BIN = process.env.CLAUDE_BIN || 'claude';
let cliFound = null;
function hasClaudeCli() {
  if (cliFound === null) { try { cliFound = spawnSync(CLAUDE_BIN, ['--version'], { timeout: 15000, stdio: 'ignore' }).status === 0; } catch { cliFound = false; } }
  return cliFound;
}
// Every provider has the same shape, so adding one means adding an entry here:
//   label        shown in the server log
//   available()  can it run at all (key present, CLI installed, signed in)?   why: what to do when it can't
//   models()     [[id, label]] it offers
//   web          can it search the web when a request asks for it?
//   chat(payload, res)  streams the reply as NDJSON lines (see startStream / relayEvent):
//       {d:"text"}                    reply text, in order
//       {search:"query"}              the model ran a web search
//       {sources:[{title, url}]}      pages that search returned
//       then {done:true, model, truncated} or {error}
//       {tool:{id, name, input}}      (from doctools.mjs) the model called a document tool; the page runs it
//     payload = {system, messages:[{role, content}], model, effort, web, session}
//     web is only true when the reader turned web access on for this message. Off means the provider
//     must not reach the internet at all. Keep it to search: no page fetching from this machine, no code.
//   tools        can it use the page's tools (server/doctools.mjs: the document tools, suggest_card)? The page
//     names the ones this reply gets (tools: [names]; true is the document tools). When payload.session is set, it offers
//     them and runs the loop: while the model stops on tool calls, run each through session.call and send
//     the results back. Set session.out once the stream starts.
const EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh', 'max'];
const DEFAULT_EFFORTS = ['low', 'medium', 'high'];
const claudeDefaultEfforts = (id) => (/opus/i.test(id || '') ? EFFORT_ORDER : DEFAULT_EFFORTS);
const PROVIDERS = {
  'claude-code': {
    label: 'Claude Code CLI (your Claude subscription)', web: true, tools: true, available: hasClaudeCli, models: claudeCodeModels, efforts: (id) => (ccEfforts.has(id) ? ccEfforts.get(id) : claudeDefaultEfforts(id)), chat: chatViaClaudeCode,
    why: `The server could not find the Claude Code CLI ("${CLAUDE_BIN}"). Install it, run \`claude\` once to sign in, then restart the server.`,
  },
  anthropic: {
    label: 'Anthropic API', web: true, tools: true, available: () => !!apiKey('anthropic'), models: anthropicModels, efforts: (id) => (apiEfforts.has(id) ? apiEfforts.get(id) : claudeDefaultEfforts(id)), chat: chatViaApi,
    why: 'The server has no Anthropic API key. Add one in Connections (or ANTHROPIC_API_KEY in .env).',
  },
  gemini: {
    label: 'Google Gemini API', web: true, tools: true, available: () => !!apiKey('gemini'), models: () => gemini.listModels(apiKey('gemini')), efforts: gemini.efforts,
    chat: (payload, res) => gemini.chat(payload, resIo(res), apiKey('gemini')),
    why: 'The server has no Gemini API key. Add one in Connections (or GEMINI_API_KEY in .env).',
  },
  antigravity: {
    label: 'Antigravity CLI (your Google subscription)', web: true, tools: true, available: antigravity.available, models: antigravity.listModels, efforts: antigravity.efforts,
    chat: (payload, res) => antigravity.chat(payload, res, { startStream, sourcesLine, fail: failRun, mcpUrl: payload.session ? `${selfUrl()}/api/mcp/${payload.session.token}` : null, onLimits: (p) => recordLimits('google', p) }),
    why: antigravity.WHY,
  },
  chatgpt: {
    label: 'ChatGPT (your ChatGPT plan)', web: true, tools: true, available: chatgpt.available, why: chatgpt.WHY, models: chatgpt.listModels, efforts: chatgpt.efforts,
    chat: (payload, res) => chatgpt.chat(payload, res, { startStream, sourcesLine, fail: failRun, onLimits: (p) => recordLimits('gpt', p) }),
  },
  'openai-compat': {
    label: 'OpenAI-compatible API', web: false, tools: true,
    available: () => { const c = compatConfig(); return !c.error && (c.keyless || !!c.key); }, why: openaiCompat.WHY,
    models: () => { const c = compatConfig(); return openaiCompat.listModels(c.key, c.baseUrl, c.models, c.keyless); },
    chat: (payload, res) => { const c = compatConfig(); return openaiCompat.chat({ ...payload, key: c.key, keyless: c.keyless, baseUrl: c.baseUrl }, res, { startStream, fail: failRun }); },
  },
};
// LLM_PROVIDER picks the default (used when the picker says "Default"); the others still work when available.
// Route preferences (prefs.json: routes.{google,claude}) let the reader switch between subscription CLI and API keys.
const LIMITS_FILE = path.join(DATA, 'limits.json');
let limitsCache = null;
function readLimitsSync() {
  if (!limitsCache) { try { limitsCache = JSON.parse(readFileSync(LIMITS_FILE, 'utf8')); } catch { limitsCache = {}; } }
  return limitsCache;
}
function recordLimits(fam, patch) {
  if (!fam || !patch || (!patch.h5 && !patch.d7)) return;
  const cur = readLimitsSync();
  const prev = cur[fam] || {};
  const next = {
    ...cur,
    [fam]: {
      h5: patch.h5 || prev.h5 || null,
      d7: patch.d7 || prev.d7 || null,
      at: Date.now(),
    },
  };
  limitsCache = next;
  withLock(LIMITS_FILE, async () => {
    await fs.mkdir(DATA, { recursive: true });
    await writeAtomic(LIMITS_FILE, JSON.stringify(next));
  }).catch(() => {});
}
let prefsCache = null;
function readPrefsSync() {
  if (!prefsCache) { try { prefsCache = JSON.parse(readFileSync(PREFS_FILE, 'utf8')); } catch { prefsCache = {}; } }
  return prefsCache;
}
const routePref = (fam) => { const r = readPrefsSync().routes; return (r && typeof r[fam] === 'string') ? r[fam] : ''; };
// Fail closed: an endpoint and its credential are always paired. .env's OPENAI_COMPAT_BASE_URL and
// OPENAI_COMPAT_API_KEY are a pair; neither is ever combined with a setting from the other source.
function compatConfig() {
  const conn = appKeys.openaiCompat || null;
  if (COMPAT_ENV_BASE || ENV_KEYS['openai-compat']) {
    // An .env base URL alone must never inherit an app key; an .env key alone goes only to DEFAULT_BASE.
    if (COMPAT_ENV_BASE && !ENV_KEYS['openai-compat']) return {
      baseUrl: '', models: [], key: '', keyless: false, from: 'env',
      error: 'OPENAI_COMPAT_BASE_URL is set in .env without OPENAI_COMPAT_API_KEY; add the matching key in .env (a Connections key will not be sent there).',
    };
    try {
      return {
        baseUrl: openaiCompat.normalizeBaseUrl(COMPAT_ENV_BASE || openaiCompat.DEFAULT_BASE), models: [], key: ENV_KEYS['openai-compat'],
        keyless: false, from: 'env', error: null,
      };
    } catch (e) { return { baseUrl: '', models: [], key: '', keyless: false, from: 'env', error: 'OPENAI_COMPAT_BASE_URL: ' + e.message }; }
  }
  if (!conn) return { baseUrl: '', models: [], key: '', keyless: false, from: null, error: null };
  try {
    const baseUrl = openaiCompat.normalizeBaseUrl(conn.baseUrl);
    const models = openaiCompat.parseModels(conn.models);
    const keyless = conn.keyless === true;
    if (keyless && !openaiCompat.isLocalBase(baseUrl)) throw new Error('A keyless connection is only allowed for localhost.');
    return { baseUrl, models, key: keyless ? '' : conn.key, keyless, from: 'app', error: null };
  } catch (e) { return { baseUrl: '', models: [], key: '', keyless: false, from: 'app', error: e.message }; }
}
const primary = () => (process.env.LLM_PROVIDER || (apiKey('anthropic') ? 'anthropic' : 'claude-code')).toLowerCase();
const claudeSide = () => {
  const rp = routePref('claude');
  if (rp === 'claude-code' && PROVIDERS['claude-code'].available()) return 'claude-code';
  if ((rp === 'anthropic' || rp.startsWith('anthropic:')) && apiKey('anthropic')) return 'anthropic';
  const p = primary();
  return ['anthropic', 'claude-code'].includes(p) ? p : apiKey('anthropic') ? 'anthropic' : 'claude-code';
};
const googleSide = () => {
  const rp = routePref('google');
  if (rp === 'antigravity' && antigravity.available()) return 'antigravity';
  if ((rp === 'gemini' || rp.startsWith('gemini:')) && apiKey('gemini')) return 'gemini';
  const p = primary();
  if (p === 'gemini' || p === 'antigravity') return p;
  return antigravity.available() ? 'antigravity' : 'gemini';
};
const primarySlot = () => {
  const p = primary();
  if (p === 'claude-code' || p === 'anthropic') return claudeSide();
  if (p === 'antigravity' || p === 'gemini') return googleSide();
  return p;
};
const candidates = () => [...new Set([primarySlot(), claudeSide(), 'chatgpt', googleSide(), 'openai-compat'])].filter((k) => PROVIDERS[k]);
const enabled = () => candidates().filter((k) => PROVIDERS[k].available()); // checked per request: signing in or adding a key needs no restart
const llmWhy = () => { const p = primary(); return PROVIDERS[p] ? PROVIDERS[p].why : `Unknown LLM_PROVIDER "${p}". Use ${Object.keys(PROVIDERS).join(', ')}.`; };
const WEB_ALLOWED = !/^(0|false|no|off)$/i.test(process.env.WEB_SEARCH || '');
const webOk = (k) => WEB_ALLOWED && !!(PROVIDERS[k] && PROVIDERS[k].web);
const MAX_SEARCHES = Number(process.env.MAX_SEARCHES || 5);

const CC_MODELS = [['claude-opus-5-5', 'Opus 5.5'], ['claude-sonnet-5-5', 'Sonnet 5.5'], ['claude-haiku-5-5', 'Haiku 5.5']];
const CC_MODEL_CACHE_MS = 60 * 60 * 1000;
let ccCache = null, ccInflight = null;
const ccEfforts = new Map();
function parseClaudeCodeModels(models) {
  if (!Array.isArray(models)) return { list: [], efforts: new Map() };
  const list = [], seen = new Set(), efforts = new Map();
  for (const m of models) {
    if (!m || typeof m !== 'object' || m.value === 'default') continue;
    const id = typeof m.resolvedModel === 'string' && m.resolvedModel.trim()
      ? m.resolvedModel.trim()
      : (typeof m.value === 'string' ? m.value.trim() : '');
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const label = typeof m.displayName === 'string' && m.displayName.trim() ? m.displayName.trim() : id;
    list.push([id, label]);
    if (Array.isArray(m.supportedEffortLevels)) {
      efforts.set(id, EFFORT_ORDER.filter((e) => m.supportedEffortLevels.includes(e)));
    } else if (!m.supportsEffort) {
      efforts.set(id, []);
    }
  }
  return { list, efforts };
}
async function fetchClaudeCodeModels() {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'digress-cc-m-'));
  const env = { ...process.env, CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' };
  delete env.ANTHROPIC_API_KEY; delete env.GEMINI_API_KEY; delete env.GOOGLE_API_KEY;
  delete env.OPENAI_COMPAT_API_KEY; delete env.OPENAI_COMPAT_BASE_URL;
  try {
    return await new Promise((resolve) => {
      const child = spawn(CLAUDE_BIN, [
        '-p', '--input-format', 'stream-json', '--output-format', 'stream-json',
        '--verbose', '--no-session-persistence', '--strict-mcp-config', '--safe-mode',
        '--disable-slash-commands', '--tools', '',
      ], { cwd: work, env, stdio: ['pipe', 'pipe', 'ignore'] });
      let buf = '', done = false;
      const finish = (models) => {
        if (done) return;
        done = true;
        clearTimeout(tm);
        try { child.kill('SIGTERM'); } catch { /* ignore */ }
        resolve(models || null);
      };
      const tm = setTimeout(() => finish(null), 10000);
      child.on('error', () => finish(null));
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        buf += chunk;
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          try {
            const m = JSON.parse(line);
            if (m && m.type === 'control_response' && m.response && m.response.request_id === 'init') {
              const models = m.response.response && m.response.response.models;
              return finish(Array.isArray(models) ? models : null);
            }
          } catch { /* ignore non-JSON lines */ }
        }
      });
      child.on('close', () => finish(null));
      child.stdin.on('error', () => {});
      child.stdin.end(JSON.stringify({ type: 'control_request', request_id: 'init', request: { subtype: 'initialize' } }) + '\n');
    });
  } finally {
    fs.rm(work, { recursive: true, force: true }).catch(() => {});
  }
}
async function claudeCodeModels() {
  if (!hasClaudeCli()) return [];
  if (ccCache && Date.now() - ccCache.at < CC_MODEL_CACHE_MS) return ccCache.list;
  if (ccInflight) return ccInflight;
  const gen = ccInflight = (async () => {
    const raw = await fetchClaudeCodeModels();
    const parsed = parseClaudeCodeModels(raw);
    if (parsed.list.length) {
      if (ccInflight === gen) {
        ccEfforts.clear();
        for (const [id, lvls] of parsed.efforts) ccEfforts.set(id, lvls);
        ccCache = { at: Date.now(), list: parsed.list };
      }
      return parsed.list;
    }
    return ccCache ? ccCache.list : CC_MODELS;
  })();
  try { return await gen; } finally { if (ccInflight === gen) ccInflight = null; }
}
// all models from every available provider, remembering which provider each belongs to
const owner = new Map();
async function listModels() {
  const ks = enabled();
  const lists = await Promise.all(ks.map((k) => PROVIDERS[k].models()));
  const all = [];
  for (let i = 0; i < ks.length; i++) {
    for (const m of lists[i]) { owner.set(m[0], ks[i]); all.push(m); }
  }
  return all;
}
function modelEfforts(models) {
  const out = {};
  for (const [id] of models) {
    const k = owner.get(id);
    const fn = k && PROVIDERS[k] && PROVIDERS[k].efforts;
    const lvls = fn ? fn(id) : null;
    out[id] = Array.isArray(lvls) ? lvls : DEFAULT_EFFORTS;
  }
  return out;
}
// Preferences shared by every device (data/prefs.json): defaultModel and per-family routes.
async function getPrefs() {
  return readPrefsSync();
}
async function setPrefs(patch) {
  return withLock(PREFS_FILE, async () => {
    const next = { ...(await getPrefs()), ...patch };
    for (const k of Object.keys(next)) if (next[k] == null) delete next[k];
    await fs.mkdir(DATA, { recursive: true }); await writeAtomic(PREFS_FILE, JSON.stringify(next)); prefsCache = next; return next;
  });
}
// "Default" means: the default chosen in the app (if a connected provider still offers it), else DEFAULT_MODEL
// if set, else the default provider's first choice
async function defaultModel(preloaded = null) {
  const chosen = (await getPrefs()).defaultModel;
  if (chosen) {
    const ids = (preloaded || await listModels()).map((m) => m[0]);
    if (ids.includes(chosen)) return chosen;
  }
  return builtinDefault(preloaded);
}
async function builtinDefault(preloaded = null) {
  const compatFirst = async () => {
    if (preloaded) {
      const hit = preloaded.find(([id]) => owner.get(id) === 'openai-compat');
      return hit ? hit[0] : null;
    }
    const c = compatConfig();
    const m = await openaiCompat.listModels(c.key, c.baseUrl, c.models, c.keyless);
    return m.length ? m[0][0] : null;
  };
  if (primary() === 'openai-compat') {
    if (!enabled().includes('openai-compat')) return null;
    if (process.env.DEFAULT_MODEL) return openaiCompat.internalId(openaiCompat.wireId(process.env.DEFAULT_MODEL));
    return compatFirst();
  }
  if (process.env.DEFAULT_MODEL) return process.env.DEFAULT_MODEL;
  const k = enabled()[0];
  if (k === 'claude-code') {
    const hit = preloaded && preloaded.find(([id]) => owner.get(id) === 'claude-code');
    if (hit) return hit[0];
    const m = await claudeCodeModels(); if (m.length) return m[0][0];
  }
  if (k === 'chatgpt') { const m = await chatgpt.listModels(); if (m.length) return m[0][0]; }
  if (k === 'gemini') { const m = gemini.defaultModel(await gemini.listModels(apiKey('gemini'))); if (m) return m; }
  if (k === 'antigravity') { const m = antigravity.defaultModel(await antigravity.listModels()); if (m) return m; }
  if (k === 'anthropic') { const m = await anthropicModels(); if (m.length) return m[0][0]; }
  if (k === 'openai-compat') return compatFirst();
  return DEFAULT_MODEL;
}
async function providerFor(model, { refresh = true } = {}) {
  const on = enabled();
  if (String(model).startsWith(openaiCompat.MODEL_PREFIX)) return on.includes('openai-compat') ? 'openai-compat' : null;
  if (refresh && !owner.has(model)) await listModels();
  const k = owner.get(model);
  if (k && on.includes(k)) return k;
  // Known model families only route to their own provider; never silently send one provider's model to another.
  if (/^gemini/i.test(model)) { const k = googleSide(); if (on.includes(k)) return k; }
  else if (/^claude/i.test(model)) { const k = claudeSide(); if (on.includes(k)) return k; }
  else if (/^(?:gpt|o\d|chatgpt)/i.test(model)) { if (on.includes('chatgpt')) return 'chatgpt'; }
  return null;
}
// ---- Connections ----
const KEY_CHECKS = {
  anthropic: async (key) => {
    try {
      const r = await fetch(API_BASE + '/v1/models?limit=1', { headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' } });
      return r.ok ? { ok: true } : { error: r.status === 401 ? 'Anthropic rejected that key.' : 'Anthropic answered ' + r.status + '.' };
    } catch (e) { return { error: 'Could not reach Anthropic: ' + e.message }; }
  },
  gemini: (key) => gemini.checkKey(key),
  'openai-compat': (key, baseUrl, opts) => openaiCompat.checkKey(key, baseUrl || compatConfig().baseUrl, opts),
};
function resetModelLists() { anthropicCache = null; apiEfforts.clear(); ccCache = null; ccInflight = null; ccEfforts.clear(); gemini.resetModels(); antigravity.resetModels(); openaiCompat.resetModels(); owner.clear(); }
const safeLast4 = (v) => (typeof v === 'string' && v.length >= 8 ? v.slice(-4) : '');
const keyInfo = (k) => {
  const v = apiKey(k);
  const envOnly = !!ENV_KEYS[k];
  const act = activeAppKeyEntry(k);
  const keys = envOnly ? [] : appKeyList(k).map((x) => ({ id: x.id, name: x.name, ...(safeLast4(x.key) ? { last4: safeLast4(x.key) } : {}), active: !!(act && x.id === act.id) }));
  const l4 = safeLast4(v);
  return v ? { from: envOnly ? 'env' : 'app', ...(l4 ? { last4: l4 } : {}), keyName: envOnly ? '.env' : (act ? act.name : 'Default'), keys } : { from: null, keys: [] };
};
function routeOptions() {
  const mkKeyOpts = (p) => {
    if (ENV_KEYS[p]) return [{ id: p, label: '.env key · …' + ENV_KEYS[p].slice(-4) }];
    return appKeyList(p).map((x) => ({ id: `${p}:${x.id}`, label: `${x.name} · …${x.key.slice(-4)}` }));
  };
  const gOpts = [...(antigravity.available() ? [{ id: 'antigravity', label: 'Antigravity' }] : []), ...mkKeyOpts('gemini')];
  const gSide = googleSide();
  const gAct = gSide === 'antigravity' ? 'antigravity' : (ENV_KEYS.gemini ? 'gemini' : (activeAppKeyEntry('gemini') ? `gemini:${activeAppKeyEntry('gemini').id}` : 'gemini'));
  const cOpts = [...(PROVIDERS['claude-code'].available() ? [{ id: 'claude-code', label: 'Claude Code' }] : []), ...mkKeyOpts('anthropic')];
  const cSide = claudeSide();
  const cAct = cSide === 'claude-code' ? 'claude-code' : (ENV_KEYS.anthropic ? 'anthropic' : (activeAppKeyEntry('anthropic') ? `anthropic:${activeAppKeyEntry('anthropic').id}` : 'anthropic'));
  return {
    google: { active: gOpts.some((o) => o.id === gAct) ? gAct : (gOpts[0] && gOpts[0].id) || null, options: gOpts },
    claude: { active: cOpts.some((o) => o.id === cAct) ? cAct : (cOpts[0] && cOpts[0].id) || null, options: cOpts },
  };
}
const compatInfo = () => {
  const c = compatConfig();
  return {
    baseUrl: c.baseUrl, baseUrlFromEnv: c.from === 'env', models: c.models, keyless: c.keyless,
    ...(c.error ? { from: null, on: false, error: c.error } : (c.keyless ? { from: 'keyless', on: true } : {})),
  };
};
async function connections() {
  const on = enabled();
  const list = [
    { id: 'claude-code', name: 'Claude Code', kind: 'cli', family: 'claude', on: on.includes('claude-code'), available: PROVIDERS['claude-code'].available(), note: on.includes('claude-code') ? 'Your Claude subscription, through the Claude Code CLI' : (apiKey('anthropic') ? 'Available (currently routed to Anthropic API key)' : PROVIDERS['claude-code'].why) },
    { id: 'anthropic', name: 'Anthropic API', kind: 'key', family: 'claude', on: on.includes('anthropic'), ...keyInfo('anthropic') },
    { id: 'chatgpt', name: 'ChatGPT', kind: 'login', family: 'gpt', on: on.includes('chatgpt'), note: on.includes('chatgpt') ? 'Your ChatGPT plan' : chatgpt.WHY },
    ...(antigravity.available() ? [{ id: 'antigravity', name: 'Antigravity CLI', kind: 'cli', family: 'google', on: on.includes('antigravity'), available: true, note: on.includes('antigravity') ? 'Your Google subscription, through Antigravity CLI (ACP)' : 'Available (currently routed to Gemini API key)' }] : []),
    { id: 'gemini', name: 'Google Gemini', kind: 'key', family: 'google', on: on.includes('gemini'), ...keyInfo('gemini') },
    { id: 'openai-compat', name: 'OpenAI-compatible API', kind: 'key', family: 'openai-compat', on: on.includes('openai-compat'), ...keyInfo('openai-compat'), ...compatInfo() },
  ];
  return list;
}
let anthropicCache = null;
const apiWindows = new Map();   // model id -> context window (max_input_tokens, from the Models API)
const apiEfforts = new Map();   // model id -> supported effort levels (capabilities.effort, when advertised)
async function anthropicModels() {
  if (anthropicCache && Date.now() - anthropicCache.at < 10 * 60 * 1000) return anthropicCache.list;
  let list = [];
  if (apiKey('anthropic')) {
    try {
      const r = await fetch(API_BASE + '/v1/models?limit=100', { headers: { 'x-api-key': apiKey('anthropic'), 'anthropic-version': '2023-06-01' } });
      if (r.ok) {
        const data = (await r.json()).data || [];
        list = data.map((m) => [m.id, m.display_name || m.id]);
        for (const m of data) {
          if (Number.isFinite(m.max_input_tokens)) apiWindows.set(m.id, m.max_input_tokens);
          const ce = m.capabilities && m.capabilities.effort;
          if (ce && typeof ce === 'object') {
            if (ce.supported === false) apiEfforts.set(m.id, []);
            else {
              const lvls = EFFORT_ORDER.filter((e) => ce[e] && ce[e].supported);
              if (lvls.length) apiEfforts.set(m.id, lvls);
            }
          }
        }
      }
    } catch (e) { console.warn('model list failed:', e.message); }
  }
  if (!list.length) list = [[DEFAULT_MODEL, DEFAULT_MODEL]];
  anthropicCache = { at: Date.now(), list };
  return list;
}
// how Claude Code, running on this machine, reaches this server (for the document tools' MCP endpoint)
const selfUrl = () => { const h = hostOf(HOST); return `http://${!h || ['0.0.0.0', '[::]', 'localhost'].includes(h) ? '127.0.0.1' : h}:${server.address().port}`; };
const pickModel = (model) => (!model || model === 'auto' ? DEFAULT_MODEL : model);
const EFFORTS = new Set(EFFORT_ORDER);

// Resolve server-stored image references ({type:'imageRef', asset, mediaType?}) straight from data/files/
// so the page doesn't have to download and re-upload multi-MB images over mobile/Tailscale on every turn.
// Produces the exact same {type:'image', mediaType, data(base64)} parts before normalizeMessages runs.
async function resolveServerImages(list, filesDir) {
  if (!Array.isArray(list)) return list;
  const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
  const cache = new Map();
  let refCount = 0;
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    if (!m || !Array.isArray(m.content)) { out.push(m); continue; }
    const parts = [];
    for (let j = 0; j < m.content.length; j++) {
      const p = m.content[j];
      if (!p || p.type !== 'imageRef') { parts.push(p); continue; }
      if (m.role !== 'user') throw bad(`message ${i + 1}: only your own messages can carry images`);
      if (typeof p.asset !== 'string' || !/^[a-f0-9]{32}$/.test(p.asset)) throw bad(`message ${i + 1}: image ${j + 1} has an invalid asset reference`);
      if (++refCount > MAX_IMAGES) throw bad(`too many images in one conversation (over ${MAX_IMAGES})`);
      let resolved = cache.get(p.asset);
      if (!resolved) {
        const file = path.join(filesDir, p.asset);
        let buf, meta = null;
        try {
          buf = await fs.readFile(file);
        } catch {
          throw bad('An image in this conversation couldn’t be loaded on the server, so nothing was sent.');
        }
        try { meta = JSON.parse(await fs.readFile(file + '.meta.json', 'utf8')); } catch { /* fall back to hint */ }
        if (buf.length > MAX_IMAGE_BYTES) throw bad(`message ${i + 1}: image ${j + 1} is over 5 MB`);
        const mediaType = (meta && typeof meta.type === 'string' && meta.type) || (typeof p.mediaType === 'string' ? p.mediaType : '');
        if (!IMAGE_TYPES.has(mediaType) || !isImage(mediaType, buf)) throw bad(`message ${i + 1}: image ${j + 1} isn't a valid image file`);
        resolved = { type: 'image', mediaType, data: buf.toString('base64') };
        cache.set(p.asset, resolved);
      }
      parts.push(resolved);
    }
    out.push({ ...m, content: parts });
  }
  return out;
}

async function handleChat(req, res) {
  if (!enabled().length) return fail(res, 503, llmWhy());
  const payload = await readJson(req, MAX_CHAT_JSON);
  if (!payload) return fail(res, 400, 'messages are required');
  // checked here, once, for every provider: anything not understood is refused, never silently dropped
  try {
    payload.messages = await resolveServerImages(payload.messages, path.join(DATA, 'files'));
    payload.messages = normalizeMessages(payload.messages);
  } catch (e) { return fail(res, e.status || 400, e.message); }
  payload.model = !payload.model || payload.model === 'auto' ? await defaultModel() : String(payload.model);
  if (!payload.model) return fail(res, 400, 'No model is available from any connected provider.');
  const k = await providerFor(payload.model);
  if (!k) return fail(res, 400, `Model "${payload.model}" is not available from any connected provider.`);
  payload.web = payload.web === true && webOk(k); // the one place web access gets switched on, for every provider
  // whether the search tool is listed at all: always where the provider could search, so Web on or off sends the
  // same tools and the prompt cache survives the switch (Claude Code, ChatGPT); `web` is whether it may run
  payload.webListed = webOk(k);
  // document tools: only when the page asked for them (a conversation with a document open) and the provider can
  // The reply is a run (runs.mjs): the provider writes into it, and this request is only the first page
  // watching it. If the connection drops, the model keeps going and the page can reattach.
  const id = typeof payload.chat === 'string' && /^[a-f0-9]{32}$/.test(payload.chat) ? payload.chat : crypto.randomBytes(16).toString('hex');
  if (getRun(id)) return fail(res, 409, 'That reply is already running.');
  const target = payload.save && validId(payload.save.conv) && validId(payload.save.msg) ? { conv: payload.save.conv, msg: payload.save.msg } : null;
  const serverExec = target ? makeServerToolExec({ db, filesDir: path.join(DATA, 'files'), convId: target.conv, msgId: target.msg }) : null;
  payload.session = PROVIDERS[k].tools ? openSession(id, pickTools(payload.tools), serverExec ? { exec: serverExec } : {}) : null;
  payload.sessionKey = (target && target.conv) || id; // stable per conversation, for providers that need a session header
  if (k === 'openai-compat') { const c = compatConfig(); payload.baseUrl = c.baseUrl; payload.keyless = c.keyless; }
  delete payload.tools; delete payload.chat; delete payload.save;
  const run = createRun(id, { session: payload.session, meta: target, onOrphan: target ? (r) => saveOrphan(target, id, r) : null });
  // Acknowledge the run immediately (200 NDJSON + heartbeat) so the client knows the prompt reached the server
  // and is running in the background even before the upstream provider answers.
  startStream(run);
  run.attach(res, 0);
  Promise.resolve().then(() => PROVIDERS[k].chat(payload, run)).catch((e) => {
    console.error('chat:', e);
    if (run.ended) return;
    failRun(run, 500, 'The server failed while writing this reply.');
  });
}
// A reply that finished (or was given up on) while no page was watching: write it into its conversation, the
// way the page would have, so it's there when you come back. Only if that message is still waiting for this
// run: if it was deleted or asked again meanwhile, the result is dropped.
async function saveOrphan({ conv, msg }, runId, r) {
  await updateConv(conv, (d) => {
    const m = d.msgs && d.msgs[msg];
    if (!m || m.run !== runId) return false;
    const prefix = Number.isInteger(m.runFrom) && m.runFrom > 0 ? String(m.content || '').slice(0, m.runFrom) : '';
    m.content = prefix + (r.text || '');
    if (r.model) m.model = r.model;
    if (r.usage) m.usage = r.usage;
    if (r.searches.length) m.searches = r.searches;
    if (r.sources.length) m.sources = r.sources.slice(0, 30);
    if (r.reads && r.reads.length) m.reads = [...(m.reads || []), ...r.reads];
    if (r.paths && r.paths.length) m.paths = r.paths;
    if (r.error) m.error = r.error;
    else if (r.cut) { m.cut = true; m.error = 'Cut off before it finished: no page came back to it within ' + Math.round(DETACH_MS / 60000) + ' minutes.'; }
    else if (r.truncated) m.error = 'Reply was cut off (length limit).';
    else if (!String(r.text || '').trim()) m.error = r.reason ? `No answer came back from the model (${r.reason}). Retry, or ask something narrower.` : 'No answer came back from the model. Retry, or ask something narrower.';
    delete m.run;
    delete m.runFrom; delete m.runSourceIds;
    return true;
  });
}
// an HTTP response as the io gemini.mjs writes a reply through (the demo gives it a stream in the page instead)
const resIo = (res) => ({
  onClose: (fn) => res.on('close', () => { if (!res.writableFinished) fn(); }),
  fail: (status, msg) => failRun(res, status, msg),
  start: () => startStream(res),
  end: () => res.end(),
});
function startStream(res) {
  if (!res.headersSent) res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
  return (o) => res.write(JSON.stringify(o) + '\n');
}
// Both Claude providers speak Anthropic's streaming events; this turns them into our lines.
// It also rebuilds the content blocks of the current message (st.blocks), which the API needs
// to resume a turn the server paused in the middle of searching.
const SEARCH_TOOLS = new Set(['web_search', 'WebSearch']);
// Token counts, from each request's message_start / message_delta (the API and Claude Code's stream events alike).
// usage.ctx is the last request's whole input (new + written to cache + read from cache): how full the context
// was when the reply ended. With document tools or a paused search a reply is several requests, each resending
// everything, so adding them up would overstate it. out is everything written across them; rounds, how many.
// cacheTtl (seconds) and cacheAt (UTC epoch ms) record Anthropic's ephemeral prompt-cache window when tokens
// were read from or written to cache (5m default, or 1h when cache_creation reports ephemeral_1h_input_tokens).
function useRound(st, u, first) {
  if (!u) return;
  const ctx = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
  const g = st.usage || (st.usage = { ctx: 0, cached: 0, out: 0, rounds: 0 });
  if (first) { g.rounds++; g.lastOut = 0; }
  if (ctx) {
    g.ctx = ctx; g.cached = u.cache_read_input_tokens || 0;
    const cc = u.cache_creation;
    const ttl = cc && cc.ephemeral_1h_input_tokens > 0 ? 3600
      : cc && cc.ephemeral_5m_input_tokens > 0 ? 300
      : (u.cache_read_input_tokens || 0) > 0 || (u.cache_creation_input_tokens || 0) > 0 ? 300 : 0;
    if (ttl) { g.cacheTtl = ttl === 3600 || !g.cacheTtl ? ttl : g.cacheTtl; g.cacheAt = Date.now(); }
  }
  if (typeof u.output_tokens === 'number') { g.out += u.output_tokens - (g.lastOut || 0); g.lastOut = u.output_tokens; }   // a request's output count only grows
}
// the {usage} on a reply's done line, with the model's context window when the provider says it
function usageLine(st, window) {
  if (!st.usage || !st.usage.ctx) return {};
  const { ctx, cached, out, rounds, cacheTtl, cacheAt } = st.usage;
  return { usage: { ctx, cached, out, rounds, ...(window ? { window } : {}), ...(cacheTtl ? { cacheTtl, cacheAt } : {}) } };
}
function relayEvent(ev, out, st) {
  if (ev.type === 'message_start') { st.model = ev.message && ev.message.model; st.blocks = []; st.roundCalls = new Map(); useRound(st, ev.message && ev.message.usage, true); }
  else if (ev.type === 'content_block_start' && ev.content_block) {
    const b = { ...ev.content_block };
    (st.blocks || (st.blocks = []))[ev.index] = b;
    if (b.type === 'tool_use' || b.type === 'server_tool_use') b._json = '';
    if (b.type === 'tool_use' && b.id && st.roundCalls) st.roundCalls.set(b.id, { name: String(b.name || '').replace(/^mcp__digress__/, ''), done: false, error: false });
    if (b.type === 'text' && st.any) st.sep = true; // text again after a search: start a new paragraph
    if (b.type === 'web_search_tool_result') { const s = sourcesLine(b.content); if (s) out(s); }
  } else if (ev.type === 'content_block_delta' && ev.delta) {
    const d = ev.delta, b = st.blocks && st.blocks[ev.index];
    if (d.type === 'text_delta') {
      if (b) b.text = (b.text || '') + d.text;
      let t = d.text;
      if (st.sep) { t = t.replace(/^\s+/, ''); if (!t) return; t = '\n\n' + t; st.sep = false; }
      st.any = true; if (t.trim()) st.hasText = true; out({ d: t });
    } else if (!b) return;
    else if (d.type === 'input_json_delta') b._json += d.partial_json || '';
    else if (d.type === 'thinking_delta') {
      const th = d.thinking || '';
      b.thinking = (b.thinking || '') + th;
      if (th) out({ thought: th });
    }
    else if (d.type === 'signature_delta') b.signature = d.signature;
    else if (d.type === 'citations_delta') (b.citations || (b.citations = [])).push(d.citation);
  } else if (ev.type === 'content_block_stop') {
    const b = st.blocks && st.blocks[ev.index];
    if (b && '_json' in b) {
      try { b.input = b._json ? JSON.parse(b._json) : b.input || {}; } catch { b.input = {}; }
      delete b._json;
      if (SEARCH_TOOLS.has(b.name) && b.input && b.input.query) out({ search: String(b.input.query).slice(0, 500) });
    }
  } else if (ev.type === 'message_delta' && ev.delta) {
    useRound(st, ev.usage, false);
    st.stop = ev.delta.stop_reason;
    if (st.stop === 'max_tokens') st.truncated = true;
  } else if (ev.type === 'error') { st.failed = true; out({ error: (ev.error && ev.error.message) || 'The model returned an error.' }); }
}
const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => (b && b.type === 'text' ? b.text : '')).join('') : '');

// ---- provider: Claude Code CLI (your subscription) ----
// When a turn's last response has no text, the CLI tells the model so and lets it go on. It looks only at that last
// response, not the turn, so a model that answered, called a tool (suggest_card, say) and then had nothing to add is
// told it wrote nothing, and writes its answer again, which the page shows twice. Once the reply has text, this line
// ends it instead. (A reply with no text yet lets it through: there the nudge is right.)
const NO_OUTPUT_NUDGE = /^\[Your previous response had no visible output\b/;
const ccWindow = new Map(); // model → context window, from the last result that said: a reply ended at a nudge gets no result
async function chatViaClaudeCode(payload, res) {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'digress-'));
  const sysFile = path.join(work, 'system.txt');
  // the system prompt can carry a whole paper, too long for a command-line argument, so it goes in a file
  await fs.writeFile(sysFile, payload.system || 'You are a helpful tutor.');
  // The only built-in tool is WebSearch, which runs on Anthropic's side. Never WebFetch: it fetches from this
  // machine, so a page could steer it at this server (127.0.0.1, no login) or the local network.
  // WebSearch is always listed (where web access is allowed at all) but only *allowed* when the reader turned
  // Web on: unallowed, a call is refused (-p has no one to ask). Listing it either way keeps the tool list, the
  // front of the prompt, the same, so switching Web doesn't throw away the conversation's prompt cache
  // (--disallowedTools would take it out of the list, which does). Each question says whether it may search
  // (PROMPTS.webOn), so the model doesn't try.
  // The document tools come from this server, as an MCP server made for this one reply (doctools.mjs).
  const s = payload.session;
  const allowed = [...(payload.web ? ['WebSearch'] : []), ...(s ? claudeCodeToolNames(s) : [])];
  const tools = ['--tools', payload.webListed ? 'WebSearch' : '', ...(allowed.length ? ['--allowedTools', allowed.join(',')] : [])];
  // And none of your own Claude Code setup: no MCP servers, hooks, CLAUDE.md, memory, skills or plugins.
  // --safe-mode does all of that, but it also turns off --mcp-config servers, so with document tools the
  // same is done piece by piece: no settings files (hooks, plugins, permissions), hooks off anyway, only our
  // MCP server, no slash commands or skills, and no CLAUDE.md or auto-memory (the two env switches below).
  const isolate = s
    ? ['--mcp-config', JSON.stringify({ mcpServers: { digress: { type: 'http', url: `${selfUrl()}/api/mcp/${s.token}` } } }), '--strict-mcp-config',
      '--setting-sources', '', '--settings', '{"disableAllHooks":true,"showThinkingSummaries":true}', '--disable-slash-commands', '--max-turns', String(MAX_TOOL_ROUNDS)]
    : ['--strict-mcp-config', '--safe-mode', '--settings', '{"showThinkingSummaries":true}', '--disable-slash-commands'];
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    ...tools, ...isolate, '--no-session-persistence', '--system-prompt-file', sysFile, '--model', pickModel(payload.model)];
  if (EFFORTS.has(payload.effort)) args.push('--effort', payload.effort);
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY; // make the CLI use your subscription sign-in, not an API key
  delete env.GEMINI_API_KEY; delete env.GOOGLE_API_KEY; // another provider's key (.env puts it in our environment): not the CLI's business
  delete env.OPENAI_COMPAT_API_KEY; delete env.OPENAI_COMPAT_BASE_URL;
  if (s) Object.assign(env, { CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' });
  // run in an empty folder so no project files or CLAUDE.md get pulled in
  const child = spawn(CLAUDE_BIN, args, { cwd: work, env, stdio: ['pipe', 'pipe', 'pipe'] });
  const cleanup = () => fs.rm(work, { recursive: true, force: true }).catch(() => {});
  res.on('close', () => { if (!res.writableFinished && child.exitCode === null) child.kill('SIGTERM'); });
  // the conversation goes in as one stream-json user message: a transcript with any images in place (server/content.mjs)
  child.stdin.end(JSON.stringify({ type: 'user', message: { role: 'user', content: toClaudeCodeBlocks(payload.messages) } }) + '\n');

  const out = startStream(res), st = { model: null, truncated: false, any: false, hasText: false, failed: false, roundCalls: new Map() };
  if (s) s.out = out;
  let stderr = '', buf = '', resultErr = null;
  // decode as UTF-8 across chunk boundaries: a character split between two chunks would otherwise turn into �
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
  child.stderr.on('data', (c) => { stderr = (stderr + c).slice(-4000); });
  child.stdout.on('data', (c) => {
    buf += c; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (st.endedEarly) continue;
      if (m.type === 'rate_limit_event' && m.rate_limit_info) {
        const uw = m.rate_limit_info.unifiedWindows || {};
        const mk = (w) => w && typeof w.utilization === 'number' ? { leftPct: Math.max(0, Math.min(100, Math.round((1 - w.utilization) * 100))), resetsAt: w.resetsAt ? Number(w.resetsAt) * 1000 : null } : null;
        const h5 = mk(uw.five_hour), d7 = mk(uw.seven_day);
        if (h5 || d7) recordLimits('claude', { h5, d7 });
      }
      if (m.type === 'stream_event' && m.event) relayEvent(m.event, out, st);
      else if (m.type === 'assistant' && m.message) {
        if (!st.any) {
          // no partial chunks arrived (older CLI): send the whole reply at once
          const t = textOf(m.message.content); if (t) { st.any = true; if (t.trim()) st.hasText = true; out({ d: t }); }
        }
        if (Array.isArray(m.message.content) && st.roundCalls.size === 0) {
          for (const b of m.message.content) if (b && b.type === 'tool_use' && b.id) st.roundCalls.set(b.id, { name: String(b.name || '').replace(/^mcp__digress__/, ''), done: false, error: false });
        }
        st.model = st.model || m.message.model;
      } else if (m.type === 'user' && m.message && Array.isArray(m.message.content)) {
        if (st.any && m.message.content.some((b) => b && b.type === 'text' && NO_OUTPUT_NUDGE.test(b.text || ''))) {
          st.endedEarly = true; child.kill('SIGTERM'); continue;   // the answer is written: end here (see NO_OUTPUT_NUDGE)
        }
        // WebSearch results come back as a tool result: "Web search results for query: ...\n\nLinks: [{title,url},...]\n..."
        for (const b of m.message.content) {
          if (b && b.type === 'tool_result' && b.tool_use_id) {
            const rec = st.roundCalls.get(b.tool_use_id);
            if (rec) { rec.done = true; rec.error = !!b.is_error; }
          }
          const txt = b && b.type === 'tool_result' ? textOf(b.content) : '';
          if (!txt.startsWith('Web search results for query')) continue; // a document tool's result can contain anything
          const at = txt.indexOf('Links: [');
          if (at < 0) continue;
          const end = txt.indexOf('\n', at), raw = txt.slice(at + 7, end < 0 ? undefined : end);
          try { const s = sourcesLine(JSON.parse(raw)); if (s) out(s); } catch { /* not the shape we know: skip the sources */ }
        }
        // Silent post-answer tools (e.g. suggest_card) all succeeded after visible text: skip the unnecessary next round.
        if (st.hasText && st.roundCalls.size > 0 && [...st.roundCalls.values()].every((r) => r.done && isSilentTool(r.name) && !r.error)) {
          st.endedEarly = true; child.kill('SIGTERM'); continue;
        }
      } else if (m.type === 'result') {
        if (m.is_error) resultErr = m.subtype === 'error_max_turns' ? 'The model ran out of steps before answering (it kept reading the document). Retry, or ask something narrower.' : String(m.result || m.subtype || 'The model returned an error.');
        // the context window of the model that answered (the CLI reports it per model it used)
        const mu = m.modelUsage && typeof m.modelUsage === 'object' ? m.modelUsage : {};
        const e = mu[st.model] || Object.values(mu).find((x) => x && x.contextWindow);
        if (e && Number.isFinite(e.contextWindow)) { st.window = e.contextWindow; if (st.model) ccWindow.set(st.model, st.window); }
      }
    }
  });
  await new Promise((resolve) => child.on('close', resolve).on('error', (e) => { stderr += e.message; resolve(); }));
  cleanup();
  if (res.destroyed) return;
  if (st.endedEarly) out({ done: true, model: st.model, truncated: st.truncated, ...usageLine(st, ccWindow.get(st.model)) });
  else if (resultErr || (child.exitCode !== 0 && !st.failed)) {
    let msg = resultErr || stderr.trim().split('\n').pop() || 'Claude Code exited with code ' + child.exitCode;
    if (/log ?in|auth|credential|api key/i.test(msg)) msg += ' — run `claude` on the server once and sign in with your Claude account.';
    out({ error: msg });
  } else if (!st.failed) {
    let reason = null;
    if (!st.any) {
      if (st.stop && st.stop !== 'end_turn') reason = `stopped: ${st.stop}`;
      console.warn('[claude-code] empty reply:', JSON.stringify({ model: st.model, stop: st.stop || null, exitCode: child.exitCode, stderrTail: stderr.trim().slice(-300) || null }));
    }
    out({ done: true, model: st.model, truncated: st.truncated, ...usageLine(st, st.window), ...(reason ? { reason } : {}) });
  }
  res.end();
}

// ---- provider: Anthropic API ----
function anthropicRequest({ system, messages, model, effort, web, session, final }, withEffort, signal) {
  const body = { model: pickModel(model), max_tokens: MAX_TOKENS, stream: true, messages };
  // cache the system prompt (which carries any document text), so follow-ups about the same paper are cheaper
  if (system) body.system = [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }];
  if (withEffort && EFFORTS.has(effort)) body.output_config = { effort };
  // web search runs on Anthropic's servers; nothing is fetched from this machine
  const tools = [...(web ? [{ type: 'web_search_20260209', name: 'web_search', max_uses: MAX_SEARCHES }] : []), ...(session ? toolsForAnthropic(session) : [])];
  if (tools.length) body.tools = tools;
  if (final && tools.length) body.tool_choice = { type: 'none' }; // the tool loop ran out of rounds: answer from what was read
  return fetch(API_BASE + '/v1/messages', {
    method: 'POST', signal,
    headers: { 'content-type': 'application/json', 'x-api-key': apiKey('anthropic'), 'anthropic-version': '2023-06-01' },
    body: JSON.stringify(body),
  });
}
async function chatViaApi(payload, res) {
  payload = { ...payload, messages: toAnthropic(payload.messages) };
  const ctrl = new AbortController();
  res.on('close', () => { if (!res.writableFinished) ctrl.abort(); }); // the reader pressed Stop or left
  let upstream = await anthropicRequest(payload, true, ctrl.signal), withEffort = true;
  if (upstream.status === 400 && EFFORTS.has(payload.effort)) {
    // some models don't take an effort setting: ask again without it
    const txt = await upstream.text();
    if (/effort|output_config/i.test(txt)) { withEffort = false; upstream = await anthropicRequest(payload, false, ctrl.signal); }
    else return failRun(res, 400, errorText(txt, 400));
  }
  if (!upstream.ok) return failRun(res, upstream.status === 401 ? 502 : upstream.status, errorText(await upstream.text(), upstream.status));
  const out = startStream(res), st = { model: null, truncated: false, any: false, hasText: false, failed: false };
  if (payload.session) payload.session.out = out;
  const dec = new TextDecoder();
  let messages = payload.messages, pauses = 0, rounds = 0, final = false;
  try {
    // The agentic loop: one request per round. The model's reply streams to the page; if it stopped to call
    // document tools, run them (in the page, via session.call), add its reply and the results to the
    // conversation, and ask again. It ends when the model answers without calling a tool.
    for (let turn = 0; ; turn++) {
      if (turn > 0) {
        upstream = await anthropicRequest({ ...payload, messages, final }, withEffort, ctrl.signal);
        if (!upstream.ok) { st.failed = true; out({ error: errorText(await upstream.text(), upstream.status) }); break; }
      }
      let buf = '';
      st.stop = null;
      for await (const chunk of upstream.body) {
        buf += dec.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
          if (!line.startsWith('data:')) continue;
          let ev; try { ev = JSON.parse(line.slice(5)); } catch { continue; }
          relayEvent(ev, out, st);
        }
      }
      if (st.failed) break;
      const blocks = (st.blocks || []).filter(Boolean);
      // a long search turn can pause; send back what came so far and the model carries on
      if (st.stop === 'pause_turn' && pauses++ < 4) { messages = [...messages, { role: 'assistant', content: blocks }]; continue; }
      const calls = blocks.filter((b) => b.type === 'tool_use');
      if (st.stop === 'tool_use' && payload.session && calls.length && !final) {
        const results = [];
        let anyErr = false;
        for (const b of calls) {
          const r = await payload.session.call(b.name, b.input);
          if (r.error) anyErr = true;
          results.push(resultForAnthropic(r, b.id));
        }
        if (st.hasText && !anyErr && calls.every((b) => isSilentTool(b.name))) break;
        messages = [...messages, { role: 'assistant', content: blocks }, { role: 'user', content: results }];
        if (++rounds >= MAX_TOOL_ROUNDS) final = true; // still calling tools at the limit: one more request, tools off, to get an answer
        continue;
      }
      break;
    }
    if (!st.failed) {
      if (!apiWindows.size) await anthropicModels().catch(() => {});
      let reason = null;
      if (!st.any) {
        if (st.stop && st.stop !== 'end_turn') reason = `stopped: ${st.stop}`;
        console.warn('[anthropic] empty reply:', JSON.stringify({ model: st.model || pickModel(payload.model), stop: st.stop || null, usage: st.usage || null }));
      }
      out({ done: true, model: st.model, truncated: st.truncated, ...usageLine(st, apiWindows.get(st.model) || apiWindows.get(pickModel(payload.model))), ...(reason ? { reason } : {}) });
    }
  } catch (e) {
    if (!ctrl.signal.aborted) out({ error: 'The connection to the model was interrupted.' });
  }
  res.end();
}
function errorText(txt, status) {
  try { const j = JSON.parse(txt); if (j.error && j.error.message) return j.error.message; } catch { /* not JSON */ }
  if (status === 401) return 'The Anthropic API key was rejected. Check it in Connections (or ANTHROPIC_API_KEY in .env).';
  return 'The model request failed (' + status + ').';
}

// ---- dev live reload (DEV=1, `npm run dev`) ---------------------------------------
// The page keeps an EventSource open. When web/ changes or the server restarts (node --watch,
// after a server edit), we notify the page so it can show a non-intrusive "Update ready · Reload"
// toast instead of forcibly reloading mid-read or mid-edit.
const DEV = /^(1|true|yes)$/i.test(process.env.DEV || '');
const BOOT = crypto.randomBytes(6).toString('hex');
const devClients = new Set();
function devEvents(req, res) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
  res.write(`event: hello\ndata: ${BOOT}\n\n`);
  devClients.add(res);
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => { clearInterval(ping); devClients.delete(res); });
}
if (DEV) {
  let t = null;
  const onWebChange = () => {
    clearTimeout(t);
    t = setTimeout(() => { for (const c of devClients) c.write('event: reload\ndata: web\n\n'); console.log('[dev] web changed, notifying', devClients.size, 'page(s)'); }, 120);
  };
  try { watch(path.dirname(WEB), { recursive: true }, onWebChange); }
  catch { watch(path.dirname(WEB), onWebChange); }
}
const DEV_CLIENT = `<script>(()=>{
  let boot=null;
  function show(){if(window.__digressUpdateToast)window.__digressUpdateToast();else window.__digressUpdatePending=true}
  const es=new EventSource('/__dev/events');
  es.addEventListener('hello',e=>{if(boot&&boot!==e.data)show();boot=e.data});
  es.addEventListener('reload',show);
})();</script>
`;

// ---- open a document from a link (see server/fetchdoc.mjs for what is and isn't fetched) -------------
// POST {url, confirm:[warning codes the reader accepted]} -> the file's bytes, with x-doc-kind, x-doc-name
// and x-doc-url (final address, after redirects) headers; or {error} / 409 {error, warnings:[{code,text}], url}.
// Nothing is stored here: the page stores it the same way as an uploaded file.
async function handleFetchDoc(req, res) {
  const p = await readJson(req);
  if (!p || typeof p.url !== 'string' || p.url.length > 4000) return fail(res, 400, 'A link is required.');
  const ctrl = new AbortController();
  req.on('close', () => { if (!res.writableFinished) ctrl.abort(); });
  try {
    const d = await fetchDocument(p.url, { confirmed: Array.isArray(p.confirm) ? p.confirm.map(String) : [], maxBytes: MAX_UPLOAD, signal: ctrl.signal, testAllow: process.env.DOC_FETCH_TEST_ALLOW || '', want: p.image === true ? 'image' : 'doc' });
    res.writeHead(200, { 'content-type': d.type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-disposition': 'attachment',
      'x-doc-kind': d.kind, 'x-doc-name': encodeURIComponent(d.name), 'x-doc-url': encodeURIComponent(d.url) });
    res.end(d.body);
  } catch (e) {
    if (ctrl.signal.aborted) return res.destroy();
    if (!e.status) { console.error('fetch-doc:', e); return fail(res, 502, 'Could not download that link.'); }
    if (e.warnings) return send(res, 409, { error: e.message, url: e.url, warnings: e.warnings.map((code) => ({ code, text: WARNINGS[code] })) });
    return fail(res, e.status, e.message);
  }
}

async function handleFetchX(req, res) {
  const p = await readJson(req);
  if (!p || typeof p.url !== 'string' || p.url.length > 4000) return fail(res, 400, 'An X/Twitter link is required.');
  const ctrl = new AbortController();
  req.on('close', () => { if (!res.writableFinished) ctrl.abort(); });
  try {
    const out = await fetchXThread(p.url, { signal: ctrl.signal, testBase: process.env.XCLIP_TEST_BASE || '' });
    return send(res, 200, out);
  } catch (e) {
    if (ctrl.signal.aborted) return res.destroy();
    if (!e.status) { console.error('fetch-x:', e); return fail(res, 502, 'Could not fetch that post from X.'); }
    return fail(res, e.status, e.message);
  }
}

// ---- who may talk to this server ----------------------------------------------
// The server has no login: anything that can reach it can read and change every conversation.
// Listening on 127.0.0.1 keeps other machines out, but not web pages open in your own browser.
// Two browser tricks need closing:
//
//  1. DNS rebinding. A site you visit (evil.example) briefly points its own name at 127.0.0.1.
//     Your browser then treats this server as "evil.example", the same origin as the attacker's
//     page, so the page may read every response. The request still says `Host: evil.example`,
//     so we only answer requests addressed to a name we expect.
//  2. Cross-site requests. Any page can send a form-style POST here (to start a model call on your
//     subscription, or upload a file) even though it can't read the answer. Browsers mark those
//     with an Origin header naming the other site, so we refuse requests whose Origin isn't us.
//
// Expected names, all configurable in .env without code changes:
//   - localhost and the loopback addresses: always.
//   - the address in HOST, if you bound the server to a specific one (HOST=192.168.1.20).
//   - ALLOWED_HOSTS, comma separated. An entry starting with a dot matches any name under it.
//     Default ".ts.net", for Tailscale Serve (see README); only Tailscale controls DNS for those names.
//     Setting ALLOWED_HOSTS replaces the default, so add ".ts.net" yourself if you still want it,
//     or set it to "none" to allow only localhost.
const ALLOWED_HOSTS = (process.env.ALLOWED_HOSTS ?? '.ts.net').split(',').map((h) => h.trim().toLowerCase()).filter((h) => h && h !== 'none');
function hostOf(value) {
  try { return new URL(value.includes('://') ? value : 'http://' + value).hostname.toLowerCase(); } catch { return null; }
}
const EXACT = new Set(['localhost', '127.0.0.1', '[::1]', ...ALLOWED_HOSTS.filter((h) => !h.startsWith('.'))]);
const bound = hostOf(HOST);
if (bound && !['0.0.0.0', '[::]'].includes(bound)) EXACT.add(bound); // 0.0.0.0 means "every address": list the names you use
const SUFFIXES = ALLOWED_HOSTS.filter((h) => h.startsWith('.'));
const knownHost = (h) => !!h && (EXACT.has(h) || SUFFIXES.some((s) => h.endsWith(s)));
function parseOrigin(value) {
  try {
    const u = new URL(value);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const port = u.port || (u.protocol === 'https:' ? '443' : '80');
    return { proto: u.protocol, host: u.hostname.toLowerCase(), port };
  } catch { return null; }
}
function parseHostHeader(value, req) {
  try {
    const u = new URL('http://' + value);
    const host = u.hostname.toLowerCase();
    const fwd = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
    const proto = fwd === 'https' || (!u.port && SUFFIXES.some((s) => host.endsWith(s))) ? 'https:' : 'http:';
    const port = u.port || (proto === 'https:' ? '443' : '80');
    return { proto, host, port };
  } catch { return null; }
}
function requestAllowed(req) {
  const h = parseHostHeader(req.headers.host || '', req);
  if (!h || !knownHost(h.host)) return false; // rebinding: the browser thinks it's talking to some other site
  const origin = req.headers.origin;
  // no Origin: not a cross-site browser request (same-origin GETs, curl, the tests).
  // "null" comes from sandboxed frames and file:// pages; they don't get in either.
  if (!origin) return true;
  const o = parseOrigin(origin);
  return !!o && o.host === h.host && o.proto === h.proto && o.port === h.port;
}

// ---- routes -----------------------------------------------------------------
async function route(req, res) {
  // checked before anything else, so a refused request can't read or change data or start a model call
  if (!requestAllowed(req)) return fail(res, 403, 'This server only answers its own page (see ALLOWED_HOSTS in .env.example).');
  const url = new URL(req.url, 'http://x');
  let parts;
  try { parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent); } catch { return fail(res, 400, 'Bad URL'); }

  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
    const inject = DEV ? (html) => { const i = html.lastIndexOf('</body>'); return i < 0 ? html + DEV_CLIENT : html.slice(0, i) + DEV_CLIENT + html.slice(i); } : null;
    return sendStatic(req, res, WEB, 'text/html; charset=utf-8', { 'cache-control': 'no-cache' }, inject);
  }
  // sw.js: the service worker that lets you review flashcards offline; prompts.js: what the page tells the
  // model; threads.js: how a conversation's threads fit together; js/*.js: client ES modules
  if (req.method === 'GET' && url.pathname === '/sw.js') {
    return sendSw(req, res);
  }
  if (req.method === 'GET' && ['/prompts.js', '/threads.js', '/styles.css'].includes(url.pathname)) {
    const type = url.pathname.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8';
    return sendStatic(req, res, path.join(ROOT, 'web', url.pathname.slice(1)), type, { 'cache-control': 'no-cache' });
  }
  // the interactive diagrams' sandboxed engine room (web/js/widget.js): its policy, from its own meta tag (the one place
  // it's written), goes out as a header too: no connections at all, inherited by the worker it starts
  if (req.method === 'GET' && (url.pathname === '/widget-frame.html' || url.pathname === '/wiki-frame.html')) {
    const f = path.join(ROOT, 'web', url.pathname.slice(1));
    const csp = (readFileSync(f, 'utf8').match(/http-equiv="Content-Security-Policy" content="([^"]+)"/) || [])[1];
    if (!csp) return fail(res, 500, url.pathname.slice(1) + ' has no policy');
    return sendStatic(req, res, f, 'text/html; charset=utf-8', { 'cache-control': 'no-cache', 'content-security-policy': csp + "; frame-ancestors 'self'", 'x-frame-options': 'SAMEORIGIN', 'x-content-type-options': 'nosniff' });
  }
  if (req.method === 'GET' && /^\/js\/[a-z0-9_-]+\.js$/i.test(url.pathname)) {
    const f = path.join(ROOT, 'web', url.pathname.slice(1));
    if (!existsSync(f)) return fail(res, 404, 'Not found');
    return sendStatic(req, res, f, 'text/javascript; charset=utf-8', { 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' });
  }
  // the logo: the browser tab icon (follows light/dark), the phone home-screen icons, and the manifest that makes
  // the page installable as an app (Install app on Android)
  if (req.method === 'GET' && ['/icon.svg', '/apple-touch-icon.png', '/icon-192.png', '/icon-512.png', '/icon-maskable-512.png', '/manifest.webmanifest'].includes(url.pathname)) {
    const type = url.pathname.endsWith('.svg') ? 'image/svg+xml' : url.pathname.endsWith('.webmanifest') ? 'application/manifest+json' : 'image/png';
    return sendStatic(req, res, path.join(ROOT, 'web', url.pathname.slice(1)), type, { 'cache-control': url.pathname.endsWith('.webmanifest') ? 'no-cache' : 'public, max-age=86400', 'x-content-type-options': 'nosniff' });
  }
  // the page's libraries (marked, MathJax, pdf.js, …) and fonts, from node_modules when installed (server/libs.mjs); the page
  // falls back to a CDN on a 404. Versioned paths, so they're cached for good.
  if (req.method === 'GET' && url.pathname.startsWith('/lib/')) {
    let f = null;
    try { f = libFile(decodeURIComponent(url.pathname.slice(5))); } catch { /* a malformed path */ }
    if (!f) return fail(res, 404, 'Not found');
    return sendStatic(req, res, f, libType(f), { 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' });
  }
  if (DEV && url.pathname === '/__dev/events') return devEvents(req, res);
  if (parts[0] !== 'api') return fail(res, 404, 'Not found');

  if (parts[1] === 'health' && req.method === 'GET') {
    const on = enabled();
    return send(res, 200, { app: 'digress', sharing: { viewerUrl, publish: !!(uploadUrl && uploadSecret) }, search: true, gzipReq: true, imageRefs: true, maxUploadBytes: MAX_UPLOAD, llm: on.length > 0, provider: on[0] || primary(), providers: on, web: on.some(webOk), tools: on.length > 0 && on.every((k) => PROVIDERS[k].tools), why: on.length ? undefined : llmWhy() });
  }
  function parseShareMetaHeader(raw) {
    if (!raw) return {};
    if (String(raw).length > 2048) return null;
    try {
      const parsed = JSON.parse(decodeURIComponent(String(raw)));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
      const out = {};
      if (typeof parsed.convId === 'string' && parsed.convId.length <= 160) out.convId = parsed.convId;
      if (typeof parsed.branchId === 'string' && parsed.branchId.length <= 160) out.branchId = parsed.branchId;
      if (parsed.options && typeof parsed.options === 'object' && !Array.isArray(parsed.options)) {
        const clean = {};
        for (const k of ['doc', 'docSource', 'images', 'cards', 'wiki']) {
          if (typeof parsed.options[k] === 'boolean') clean[k] = parsed.options[k];
        }
        if (Object.keys(clean).length) out.options = clean;
      }
      if (Object.keys(out).length) out.updated = Date.now();
      return out;
    } catch { return null; }
  }
  if (url.pathname === '/api/share' && req.method === 'POST') {
    if (!uploadUrl || !uploadSecret) return fail(res, 503, 'Hosted sharing is disabled.');
    if (req.headers['content-type'] !== 'application/octet-stream') return fail(res, 415, 'Expected encrypted bytes.');
    let title;
    try { title = decodeURIComponent(req.headers['x-share-title'] || '').trim().slice(0, 300) || 'Untitled snapshot'; }
    catch { return fail(res, 400, 'Invalid snapshot title.'); }
    const key = String(req.headers['x-share-key'] || '').trim();
    if (key && !shareKey.test(key)) return fail(res, 400, 'Invalid snapshot key.');
    const meta = parseShareMetaHeader(req.headers['x-share-meta']);
    if (meta === null) return fail(res, 400, 'Invalid snapshot metadata.');
    const body = await readBody(req, HOSTED_LIMIT);
    if (body.length <= 28) return fail(res, 400, 'Empty snapshot.');
    try {
      const reply = await fetch(uploadUrl, { method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(30000),
        headers: { 'Content-Type': 'application/octet-stream', Authorization: 'Bearer ' + uploadSecret } });
      if (!reply.ok) { await reply.body?.cancel(); return fail(res, 502, 'Snapshot host refused the upload (' + reply.status + ').'); }
      const receipt = JSON.parse(new TextDecoder().decode(await boundedBytes(reply.body, 1024)));
      if (!shareId.test(receipt.id) || !Number.isSafeInteger(receipt.expires) || receipt.expires <= Date.now() || receipt.expires > 8.64e15) throw new Error();
      // A completed upload still needs to give the publisher their link if the local disk is full.
      try { db.recordShare(uploadUrl, receipt.id, title, body.length, receipt.expires, key, meta); }
      catch { return send(res, 201, { id: receipt.id, expires: receipt.expires, tracked: false }); }
      return send(res, 201, { id: receipt.id, expires: receipt.expires });
    } catch { return fail(res, 502, 'Snapshot host did not confirm the upload.'); }
  }
  if (parts[1] === 'share' && req.method === 'PUT' && parts.length === 3) {
    if (!uploadUrl || !uploadSecret) return fail(res, 503, 'Hosted sharing is disabled.');
    const id = parts[2];
    if (!shareId.test(id) || !db.hasShare(uploadUrl, id)) return fail(res, 404, 'Unknown snapshot.');
    if (req.headers['content-type'] !== 'application/octet-stream') return fail(res, 415, 'Expected encrypted bytes.');
    let title;
    try { title = decodeURIComponent(req.headers['x-share-title'] || '').trim().slice(0, 300) || 'Untitled snapshot'; }
    catch { return fail(res, 400, 'Invalid snapshot title.'); }
    const meta = parseShareMetaHeader(req.headers['x-share-meta']);
    if (meta === null) return fail(res, 400, 'Invalid snapshot metadata.');
    const body = await readBody(req, HOSTED_LIMIT);
    if (body.length <= 28) return fail(res, 400, 'Empty snapshot.');
    try {
      const reply = await fetch(uploadUrl.replace(/\/$/, '') + '/' + id, { method: 'PUT', body, redirect: 'error', signal: AbortSignal.timeout(30000),
        headers: { 'Content-Type': 'application/octet-stream', Authorization: 'Bearer ' + uploadSecret } });
      if (!reply.ok) { await reply.body?.cancel(); return fail(res, 502, 'Snapshot host refused the update (' + reply.status + ').'); }
      const receipt = JSON.parse(new TextDecoder().decode(await boundedBytes(reply.body, 1024)));
      if (receipt.id !== id || !Number.isSafeInteger(receipt.expires) || receipt.expires <= Date.now() || receipt.expires > 8.64e15) throw new Error();
      try { db.updateShare(uploadUrl, id, title, body.length, receipt.expires, { ...meta, updated: Date.now() }); }
      catch { return send(res, 200, { id, expires: receipt.expires, tracked: false }); }
      return send(res, 200, { id, expires: receipt.expires });
    } catch { return fail(res, 502, 'Snapshot host did not confirm the update.'); }
  }
  if (parts[1] === 'share' && (req.method === 'GET' || req.method === 'DELETE')) {
    if (!uploadUrl || !uploadSecret) return fail(res, 503, 'Hosted sharing is disabled.');
    if (req.method === 'GET' && parts.length === 2) return send(res, 200, db.listShares(uploadUrl));
    const id = parts[2];
    if (req.method !== 'DELETE' || parts.length !== 3 || !shareId.test(id) || !db.hasShare(uploadUrl, id)) return fail(res, 404, 'Unknown snapshot.');
    try {
      const reply = await fetch(uploadUrl.replace(/\/$/, '') + '/' + id, { method: 'DELETE', redirect: 'error',
        signal: AbortSignal.timeout(15000), headers: { Authorization: 'Bearer ' + uploadSecret } });
      await reply.body?.cancel();
      if (reply.status !== 204) return fail(res, 502, 'Snapshot host did not confirm retirement (' + reply.status + ').');
    } catch { return fail(res, 502, 'Snapshot host could not be reached.'); }
    db.forgetShare(uploadUrl, id);
    return send(res, 200, { ok: true });
  }
  if (parts[1] === 'models' && req.method === 'GET') {
    const models = await listModels(), def = await defaultModel(models);
    const d = models.find((m) => m[0] === def);
    const webModels = models.filter(([id]) => webOk(owner.get(id))).map(([id]) => id);
    if (def && !webModels.includes(def) && webOk(await providerFor(def, { refresh: false }))) webModels.push(def);
    return send(res, 200, { models, efforts: modelEfforts(models), defaultLabel: d ? d[1] : def, default: def, chosen: (await getPrefs()).defaultModel || null, routes: routeOptions(), webModels });
  }
  // GET /api/guide: Digress's own documentation, for "Ask about Digress" (the page puts it in a one-off chat's
  // system prompt). A fixed list of files from this repository, read fresh each time so it's as current as they are.
  if (parts[1] === 'guide' && req.method === 'GET') {
    const docs = [];
    for (const [file, name] of guideDocs()) { try { docs.push({ name, file, text: await fs.readFile(path.join(ROOT, file), 'utf8') }); } catch { /* not in this copy */ } }
    return send(res, 200, { docs });
  }
  // GET /api/tools: the tools the model can be given (doctools.mjs), as it sees them, for the Prompts page
  if (parts[1] === 'tools' && req.method === 'GET') {
    return send(res, 200, { tools: ALL_TOOLS.map((t) => ({ name: t.name, description: t.description, schema: t.schema })), maxCalls: MAX_TOOL_CALLS, maxCards: MAX_CARD_CALLS, maxPaths: MAX_SUGGESTED_PATHS, maxWikiWrites: MAX_WIKI_WRITES });
  }
  // PUT /api/prefs {defaultModel?: id | null, routes?: {google?, claude?}}
  if (parts[1] === 'prefs' && parts.length === 2) {
    if (req.method === 'GET') return send(res, 200, await getPrefs());
    if (req.method === 'PUT') {
      const p = await readJson(req, 4096) || {};
      const patch = {};
      if ('defaultModel' in p) {
        const m = p.defaultModel;
        if (m != null) {
          if (typeof m !== 'string' || m.length > 120) return fail(res, 400, 'Bad model');
          if (!(await listModels()).some((x) => x[0] === m)) return fail(res, 400, 'No connected provider offers that model');
        }
        patch.defaultModel = m || null;
      }
      if (p.routes && typeof p.routes === 'object') {
        const cur = { ...((await getPrefs()).routes || {}) };
        for (const [fam, val] of Object.entries(p.routes)) {
          if (fam !== 'google' && fam !== 'claude') continue;
          if (!val) { delete cur[fam]; continue; }
          const v = String(val);
          const [prov, keyId] = v.split(':');
          if (keyId && (prov === 'gemini' || prov === 'anthropic')) await updateAppKey(prov, keyId, { active: true });
          cur[fam] = v;
        }
        patch.routes = Object.keys(cur).length ? cur : null;
        resetModelLists();
      }
      return send(res, 200, await setPrefs(patch));
    }
    return fail(res, 405, 'Method not allowed');
  }
  // Connections: which providers are on, and API keys added or removed from the app (kept in data/keys.json, 0600).
  // A key goes in, is checked with its provider, and never comes back out: only its source, name, and last 4 characters.
async function fetchClaudeLimits() {
  if (!hasClaudeCli()) return null;
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'digress-cc-u-'));
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY; delete env.GEMINI_API_KEY; delete env.GOOGLE_API_KEY;
  delete env.OPENAI_COMPAT_API_KEY; delete env.OPENAI_COMPAT_BASE_URL;
  try {
    const out = await new Promise((resolve, reject) => {
      const child = spawn(CLAUDE_BIN, ['-p', '/usage', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--tools', '', '--setting-sources', ''], {
        cwd: work, env, stdio: ['ignore', 'pipe', 'pipe'],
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
      if (!line.trim()) continue;
      let m; try { m = JSON.parse(line); } catch { continue; }
      const list = m && m.usage_report && m.usage_report.rate_limits && m.usage_report.rate_limits.limits;
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        if (!item || typeof item.percent !== 'number') continue;
        const leftPct = Math.max(0, Math.min(100, Math.round(100 - item.percent)));
        const ts = item.resets_at ? Date.parse(item.resets_at) : NaN;
        const resetsAt = Number.isFinite(ts) && ts > 86400000 ? ts : null;
        if (item.kind === 'session' || item.group === 'session') h5 = { leftPct, resetsAt };
        else if (item.kind === 'weekly_all' || item.group === 'weekly') d7 = { leftPct, resetsAt };
      }
    }
    return h5 || d7 ? { h5, d7 } : null;
  } catch {
    return null;
  } finally {
    fs.rm(work, { recursive: true, force: true }).catch(() => {});
  }
}
  if (parts[1] === 'limits' && req.method === 'GET' && parts.length === 2) {
    const ref = url.searchParams.get('refresh') || '';
    const jobs = [];
    if ((ref === '1' || ref === 'google') && antigravity.available()) jobs.push(antigravity.fetchLimits().then((g) => { if (g) recordLimits('google', g); }));
    if ((ref === '1' || ref === 'claude') && hasClaudeCli()) jobs.push(fetchClaudeLimits().then((c) => { if (c) recordLimits('claude', c); }));
    if ((ref === '1' || ref === 'gpt') && chatgpt.available()) jobs.push(chatgpt.fetchLimits().then((o) => { if (o) recordLimits('gpt', o); }));
    if (jobs.length) await Promise.all(jobs);
    return send(res, 200, { limits: readLimitsSync() });
  }
  if (parts[1] === 'connections') {
    if (parts.length === 2 && req.method === 'GET') return send(res, 200, { providers: await connections(), routes: routeOptions() });
    const k = parts[2];
    if (parts.length !== 3 || !KEY_CHECKS[k]) return fail(res, 404, 'Not found');
    if (req.method === 'DELETE') {
      if (ENV_KEYS[k] || (k === 'openai-compat' && COMPAT_ENV_BASE)) return fail(res, 409, 'This key is set in .env. Remove it there (and restart) to disconnect.');
      const keyId = url.searchParams.get('keyId') || '';
      if (k === 'openai-compat') await setCompatConn(null);
      else await removeAppKey(k, keyId || null);
      resetModelLists();
      return send(res, 200, { providers: await connections(), routes: routeOptions() });
    }
    if (req.method === 'PATCH') {
      if (ENV_KEYS[k]) return fail(res, 409, 'This key is set in .env.');
      const p = await readJson(req, 4096) || {};
      const keyId = typeof p.keyId === 'string' ? p.keyId : '';
      if (!keyId) return fail(res, 400, 'Missing keyId.');
      const ok = await updateAppKey(k, keyId, { name: p.name, active: !!p.active });
      if (!ok) return fail(res, 404, 'Key not found.');
      if (p.active) {
        const fam = k === 'gemini' ? 'google' : 'claude';
        const cur = { ...((await getPrefs()).routes || {}), [fam]: `${k}:${keyId}` };
        await setPrefs({ routes: cur });
      }
      resetModelLists();
      return send(res, 200, { providers: await connections(), routes: routeOptions() });
    }
    if (req.method === 'PUT') {
      const p = await readJson(req, 4096), key = p && typeof p.key === 'string' ? p.key.trim() : '';
      const name = p && typeof p.name === 'string' ? p.name.trim() : '';
      if (ENV_KEYS[k]) return fail(res, 409, 'A key for this is already set in .env, which takes precedence.');
      if (k === 'openai-compat') {
        if (COMPAT_ENV_BASE) return fail(res, 409, 'A base URL for this is already set in .env, which takes precedence.');
        const cur = compatConfig();
        const prevRec = appKeys.openaiCompat ? { ...appKeys.openaiCompat } : null;
        let baseUrl, models, keyless = p && p.keyless === true;
        try {
          baseUrl = openaiCompat.normalizeBaseUrl(p.baseUrl !== undefined ? p.baseUrl : cur.baseUrl);
          models = p.models !== undefined ? openaiCompat.parseModels(p.models) : cur.models;
        } catch (e) { return fail(res, 400, e.message); }
        if (keyless && !openaiCompat.isLocalBase(baseUrl)) return fail(res, 400, 'A keyless connection is only allowed for localhost.');
        if (keyless && key) return fail(res, 400, 'Use either an API key or keyless localhost, not both.');
        const endpointChanged = baseUrl !== cur.baseUrl;
        if (!keyless && !key && (endpointChanged || !cur.key)) return fail(res, 400, 'Re-enter the API key when the API address changes.');
        if (key && (key.length > 400 || /[\s\x00-\x1f]/.test(key))) return fail(res, 400, 'That doesn’t look like an API key.');
        const savedKey = keyless ? '' : (key || cur.key);
        const inherited = (!keyless && !key) || p.baseUrl === undefined;
        if (endpointChanged || key || keyless) {
          const ok = await openaiCompat.checkKey(savedKey, baseUrl, { keyless, manual: models });
          if (!ok.ok) return fail(res, 400, ok.error || 'The provider rejected that key.');
        }
        // One atomic write keeps the endpoint and its credential (or keyless flag) together; reject stale partial updates.
        const saved = await setCompatConn({ baseUrl, models, ...(keyless ? { keyless: true } : { key: savedKey }) }, inherited ? prevRec : undefined);
        if (!saved) return fail(res, 409, 'That connection changed while saving; reload Connections and try again.');
        resetModelLists();
        return send(res, 200, { providers: await connections(), routes: routeOptions() });
      }
      if (!/^[A-Za-z0-9_\-.]{20,200}$/.test(key)) return fail(res, 400, 'That doesn’t look like an API key.');
      const ok = await KEY_CHECKS[k](key);
      if (!ok.ok) return fail(res, 400, ok.error || 'The provider rejected that key.');
      await addAppKey(k, key, name);
      resetModelLists();
      return send(res, 200, { providers: await connections(), routes: routeOptions() });
    }
    return fail(res, 405, 'Method not allowed');
  }
  if (parts[1] === 'chat' && req.method === 'POST' && parts.length === 2) return handleChat(req, res);
  if (parts[1] === 'chat' && parts[2] === 'runs' && req.method === 'GET' && parts.length === 3) {
    const raw = (url.searchParams.get('checks') || '').trim();
    const statuses = {};
    const convCache = new Map();
    if (raw) {
      for (const tok of raw.split(',').slice(0, 40)) {
        const segs = tok.split(':');
        if (segs.length < 2) continue;
        const [cid, mid, runId = ''] = segs;
        if (!validId(cid) || !validId(mid)) continue;
        const key = `${cid}:${mid}`;
        const live = /^[a-f0-9]{32}$/.test(runId) ? getRun(runId) : null;
        if (live) { statuses[key] = runState(live); continue; }
        let doc = convCache.get(cid);
        if (doc === undefined) { doc = readDoc('convs', cid); convCache.set(cid, doc); }
        const m = doc && doc.msgs && doc.msgs[mid];
        if (!m) statuses[key] = 'gone';
        else if (!m.run && !m.pending) statuses[key] = m.error ? 'error' : 'done';
        else {
          const byMsgRun = typeof m.run === 'string' ? getRun(m.run) : null;
          statuses[key] = byMsgRun ? runState(byMsgRun) : 'gone';
        }
      }
    }
    return send(res, 200, { statuses, active: listActiveRuns() });
  }
  // a page coming back to a reply: the lines from `from` on, then the rest as it comes (runs.mjs)
  if (parts[1] === 'chat' && parts[2] === 'run' && req.method === 'GET' && parts.length === 4) {
    const run = getRun(parts[3]); if (!run) return fail(res, 404, 'That reply isn’t running here (it finished long ago, or the server restarted).');
    return run.attach(res, Number(url.searchParams.get('from')) || 0);
  }
  if (parts[1] === 'chat' && parts[2] === 'stop' && req.method === 'POST' && parts.length === 3) {   // the Stop button
    const p = await readJson(req), run = p && getRun(p.chat); if (run) run.cancel();
    return send(res, 200, { ok: true });
  }
  if (parts[1] === 'chat' && parts[2] === 'tool' && req.method === 'POST' && parts.length === 3) {   // the page returns a document tool's result
    const r = deliverResult(await readJson(req, MAX_CHAT_JSON));
    return r.status === 200 ? send(res, 200, { ok: true }) : fail(res, r.status, r.error);
  }
  if (parts[1] === 'mcp' && parts.length === 3) return handleMcp(parts[2], req, res, readJson);   // Claude Code calling the document tools
  if (parts[1] === 'fetch-doc' && req.method === 'POST' && parts.length === 2) return handleFetchDoc(req, res);
  if (parts[1] === 'fetch-x' && req.method === 'POST' && parts.length === 2) return handleFetchX(req, res);

  if (parts[1] === 'search' && req.method === 'GET' && parts.length === 2) {
    const q = url.searchParams.get('q') || '';
    const scope = url.searchParams.get('scope') || 'all';
    const cid = url.searchParams.get('cid') || '';
    const tid = url.searchParams.get('tid') || '';
    const folder = url.searchParams.get('folder') || '';
    const rawCids = url.searchParams.get('cids') || '';
    const cids = rawCids ? rawCids.split(',').map((s) => s.trim()).filter((s) => s && validId(s)).slice(0, 200) : [];
    const limit = Number(url.searchParams.get('limit') || 120);
    return sendJson(req, res, 200, { results: db.searchPassages(q, { scope, cid, tid, folder, cids, limit }) });
  }
  if (parts[1] === 'doc-pages' && req.method === 'GET' && parts.length === 3) {
    const id = parts[2];
    if (!validId(id)) return fail(res, 400, 'Bad id');
    if (!db.hasConv(id)) return fail(res, 404, 'Not found');
    const from = Math.max(1, Number(url.searchParams.get('from') || 1) || 1);
    const to = Math.max(from, Number(url.searchParams.get('to') || from) || from);
    return sendJson(req, res, 200, db.getDocPages(id, from, to));
  }
  if (parts[1] === 'links' && req.method === 'GET' && parts.length === 3) {
    const id = parts[2];
    if (!validId(id)) return fail(res, 400, 'Bad id');
    return sendJson(req, res, 200, { incoming: db.getBacklinks(id) });
  }

  if (parts[1] === 'store') {
    const [, , coll, id] = parts;
    if (!COLLECTIONS.has(coll)) return fail(res, 404, 'Unknown collection');
    if (!id) return req.method === 'GET' ? sendJson(req, res, 200, coll === 'convs' && url.searchParams.has('meta') ? listConvMeta() : listDocs(coll)) : fail(res, 405, 'Method not allowed');
    if (!validId(id) || parts.length > 4) return fail(res, 400, 'Bad id');
    if (req.method === 'GET' && url.searchParams.has('rev')) { const rev = db.getRev(coll, id); return rev === null ? fail(res, 404, 'Not found') : send(res, 200, { rev }); }
    if (req.method === 'GET') { const d = readDoc(coll, id); return d === null ? fail(res, 404, 'Not found') : sendJson(req, res, 200, d); }
    if (req.method === 'PUT') {
      const d = await readJson(req, coll === 'convs' || coll === 'index' || coll === 'share_sync' ? MAX_STORE_JSON : MAX_JSON); if (!d || typeof d !== 'object' || Array.isArray(d)) return fail(res, 400, 'Body must be an object');
      if (coll !== 'convs') { db.putDoc(coll, id, d); return send(res, 200, { ok: true }); }
      const r = db.saveConv(id, d, req.headers['x-base-rev']);
      if (r.status === 410) return fail(res, 410, r.error);
      if (r.status === 409) return send(res, 409, { error: r.error, current: r.current });
      return send(res, 200, { ok: true, rev: r.rev });
    }
    if (req.method === 'PATCH') {
      const p = await readJson(req);
      if (!p || typeof p !== 'object' || Array.isArray(p)) return fail(res, 400, 'Body must be an object');
      if (!db.patchDoc(coll, id, p)) return fail(res, 404, 'Not found');
      return send(res, 200, { ok: true });
    }
    if (req.method === 'DELETE') {
      db.deleteDoc(coll, id);
      if (coll === 'convs') await sweepFiles(10 * 60e3);
      return send(res, 200, { ok: true });
    }
    return fail(res, 405, 'Method not allowed');
  }

  // Layout (open panes, sizes, view, zoom, canvas) is per device: GET /api/layout/:conv -> {devices:{id:{ui,at}}},
  // PUT /api/layout/:conv?device=ID with the ui.
  if (parts[1] === 'layout' && parts.length === 3) {
    const conv = parts[2]; if (!validId(conv)) return fail(res, 400, 'Bad id');
    if (req.method === 'GET') return send(res, 200, db.getLayout(conv));
    if (req.method === 'PUT') {
      const device = url.searchParams.get('device') || '', ui = await readJson(req);
      if (!validId(device) || !ui || typeof ui !== 'object' || Array.isArray(ui)) return fail(res, 400, 'Bad layout');
      const ok = db.putLayout(conv, device, ui, LAYOUT_DAYS);
      return send(res, 200, { ok });
    }
    return fail(res, 405, 'Method not allowed');
  }

  if (parts[1] === 'storage' && parts.length === 2) {
    if (req.method !== 'GET') return fail(res, 405, 'Method not allowed');
    return sendJson(req, res, 200, await storageUsage());
  }

  if (parts[1] === 'files') {
    const dir = path.join(DATA, 'files');
    await fs.mkdir(dir, { recursive: true });
    if (req.method === 'POST' && parts.length === 2) {
      const type = url.searchParams.get('type') || '';
      if (!FILE_TYPES.has(type)) return fail(res, 415, 'Only PDF, Markdown, text and image files are accepted');
      const buf = await readBody(req, MAX_UPLOAD);
      if (!buf.length) return fail(res, 400, 'Empty file');
      if (IMAGE_TYPES.has(type) && !isImage(type, buf)) return fail(res, 415, 'That isn’t a ' + type + ' image');
      const id = crypto.randomBytes(16).toString('hex');
      await fs.writeFile(path.join(dir, id), buf);
      await fs.writeFile(path.join(dir, id + '.meta.json'), JSON.stringify({ type, size: buf.length, created: Date.now() }));
      return send(res, 200, { id });
    }
    const id = parts[2];
    if (!id || !/^[a-f0-9]{32}$/.test(id) || parts.length > 3) return fail(res, 400, 'Bad id');
    const file = path.join(dir, id);
    if (req.method === 'GET') {
      let meta; try { meta = JSON.parse(await fs.readFile(file + '.meta.json', 'utf8')); } catch { return fail(res, 404, 'Not found'); }
      res.writeHead(200, { 'content-type': meta.type, 'content-length': meta.size, 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff', 'content-security-policy': 'sandbox' });
      return createReadStream(file).pipe(res);
    }
    if (req.method === 'DELETE') { await fs.rm(file, { force: true }); await fs.rm(file + '.meta.json', { force: true }); return send(res, 200, { ok: true }); }
    return fail(res, 405, 'Method not allowed');
  }
  return fail(res, 404, 'Not found');
}

const server = http.createServer((req, res) => {
  route(req, res).catch((e) => {
    if (e.status) return fail(res, e.status, e.status === 413 ? 'That is too large.' : e.message);
    console.error(e);
    if (!res.headersSent) fail(res, 500, 'Server error');
    else res.end();
  });
});
server.listen(PORT, HOST, () => {
  trashTick(); setInterval(trashTick, 3600e3).unref();
  sweepFiles().then((n) => { if (n) console.log(`Removed ${n} uploaded file${n > 1 ? 's' : ''} no conversation or card uses any more.`); }).catch((e) => console.warn('file cleanup:', e.message));
  console.log(`Digress is running at http://${HOST}:${PORT}`);
  console.log(`Data folder: ${DATA}`);
  const on = enabled();
  console.log(on.length ? `Models: ${on.map((k) => PROVIDERS[k].label).join(' + ')}${on.some(webOk) ? '; web search available (off until you turn it on)' : ''}` : 'No model yet: ' + llmWhy());
  if (!on.includes('chatgpt')) console.log('ChatGPT models: run `npm run chatgpt -- login` to add them (ChatGPT Plus or Pro).');
});
