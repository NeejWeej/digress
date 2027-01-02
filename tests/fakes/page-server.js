// A stand-in for server/server.mjs that runs inside the test page, so the UI tests can drive the app
// without starting Node. common.goto_app() serves web/index.html at http://digress.test/ and injects
// this before the page's scripts; it answers the page's /api/* requests the way the real server does
// (same paths and shapes; agents/server.md has the contract). tests/test_server.py and test_context.py
// cover the real server.
//
// The fake model is whatever the test puts in window.fakeLLM:
//   window.fakeLLM = { use: async (name) => name === 'sample' ? async (messages, opts) => ({text, truncated}) : null }
// It gets the conversation with the system prompt folded into the first message, and
// opts = {model, effort, web, signal, onText({text}), onSearch(query), tools, callTool(name, input)}; call onText
// with the text so far to stream, onSearch to report a web search the way the server does. With window.fakeTools
// set, health says tools work; tools is what the page offered (names) and callTool runs one in the page as the
// server does ({tool} down the stream, the page posts api/chat/tool), resolving to {parts} or {error}.
// No model means offline immediately. Slow-start tests hold the promise returned by use() until the click.
// Conversations, the search index and files are kept in localStorage, so they survive a reload.
(() => {
  const realFetch = window.fetch.bind(window);
  const runs = new Map();   // chat id -> AbortController, for Stop
  const toolWait = new Map();   // tool call id -> resolve, for the page's answer
  const KEY = 'fakesrv:';
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
  // the shape the server checks before any model sees a request (normalizeMessages, server/content.mjs), so a
  // malformed one is refused here too: 400 {error}. Only the shape: the server also checks images' bytes.
  const badChat = (b) => {
    const list = b && b.messages; if (!Array.isArray(list) || !list.length) return 'messages are required';
    for (let i = 0; i < list.length; i++) {
      const m = list[i]; if (!m || (m.role !== 'user' && m.role !== 'assistant')) return `message ${i + 1} has no valid role`;
      const parts = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content;
      if (!Array.isArray(parts)) return `message ${i + 1} has no content`;
      for (let j = 0; j < parts.length; j++) { const p = parts[j]; if (!(p && ((p.type === 'text' && typeof p.text === 'string') || p.type === 'image'))) return `message ${i + 1}: part ${j + 1} isn't text or an image`; }
    }
    return '';
  };
  const keys = (prefix) => { const out = []; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k.startsWith(prefix)) out.push(k); } return out; };
  const readBody = async (body) => (body instanceof Blob ? new Uint8Array(await body.arrayBuffer()) : typeof body === 'string' ? new TextEncoder().encode(body) : new Uint8Array(body || []));
  const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const textOf = (c) => (typeof c === 'string' ? c : c.map((p) => (p.type === 'text' ? p.text : '[image]')).join(''));

  async function waitForModel() {
    return window.fakeLLM ? await window.fakeLLM.use('sample') : null;
  }

  function chat(body, signal) {
    (window.__chatBodies = window.__chatBodies || []).push(body);   // as sent, images included (the fake model gets text)
    const msgs = body.messages.map((m) => ({ role: m.role, content: textOf(m.content) }));
    if (body.system && msgs.length) msgs[0] = { role: 'user', content: body.system + '\n\n---\n\n' + msgs[0].content };
    const enc = new TextEncoder();
    return new Response(new ReadableStream({
      async start(c) {
        const line = (o) => c.enqueue(enc.encode(JSON.stringify(o) + '\n'));
        let sent = '';
        const callTool = (name, input) => new Promise((resolve) => {
          if (!(body.tools || []).includes(name)) return resolve({ error: `There is no tool called "${name}".` });
          const id = Math.random().toString(16).slice(2); toolWait.set(id, resolve); line({ tool: { id, name, input } });
        });
        const push = (text) => { if (text.startsWith(sent) && text.length > sent.length) { line({ d: text.slice(sent.length) }); sent = text; } };
        try {
          // the title call (PROMPTS.title) gets no answer, so titles stay the questions, unless a test sets window.fakeTitles
          if (!window.fakeTitles && /^You name notes in a learner's study app/.test(body.system || '')) { line({ done: true, model: 'claude-haiku-5-5', truncated: false }); c.close(); return; }
          const sample = await waitForModel();
          if (!sample) throw new Error('No fake model (window.fakeLLM) in this test.');
          const model = body.model && body.model !== 'auto' ? body.model : undefined;
          const effort = body.effort && body.effort !== 'auto' ? body.effort : undefined;
          const r = await sample(msgs, { model, effort, web: !!body.web, signal, onText: ({ text }) => push(text), onThought: (t) => line({ thought: String(t) }), onSearch: (q) => line({ search: q }), tools: body.tools || [], callTool });
          push(r.text);
          line({ done: true, model: r.modelApplied || model || 'claude-opus-5-5', truncated: !!r.truncated, ...(r.usage ? { usage: r.usage } : {}) });
        } catch (e) {
          if (!(signal && signal.aborted)) line({ error: (e && e.message) || 'fake model error' });
        }
        try { c.close(); } catch (_) { /* aborted */ }
      },
    }), { headers: { 'content-type': 'application/x-ndjson' } });
  }

  window.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url, location.href);
    if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return realFetch(input, init);
    const method = (init.method || 'GET').toUpperCase();
    const p = url.pathname.split('/').filter(Boolean).map(decodeURIComponent); // ['api', ...]
    const maxUpload = () => (Number.isFinite(window.fakeMaxUploadBytes) && window.fakeMaxUploadBytes > 0 ? window.fakeMaxUploadBytes : 50 * 1024 * 1024);
    if (p[1] === 'health') { const ok = !!(await waitForModel()); return json({ app: 'digress', sharing: window.fakeSharing, maxUploadBytes: maxUpload(), llm: ok, provider: 'fake', providers: ok ? ['fake'] : [], web: true, tools: !!window.fakeTools, why: 'No fake model in this test.' }); }
    if (p[1] === 'share') {
      if (!window.fakeSharing?.publish) return json({error:'Hosted sharing is disabled.'}, 503);
      const receipts = JSON.parse(localStorage.getItem('fakesrv:shares') || '{}');
      const parseMeta = (raw) => {
        if (!raw) return {};
        try { return JSON.parse(decodeURIComponent(raw)) || {}; } catch { return {}; }
      };
      if (method === 'GET') {
        const now = Date.now();
        return json(Object.values(receipts).map((s) => (s.expires <= now ? { ...s, expired: true } : s)));
      }
      if (method === 'POST') {
        const receipt = await window.fakeShareUpload(init.body);
        const key = init.headers['X-Share-Key'] || '';
        const meta = parseMeta(init.headers['X-Share-Meta']);
        receipts[receipt.id] = {
          ...receipt, bytes: init.body.size, title: decodeURIComponent(init.headers['X-Share-Title']),
          ...(key ? { key } : {}),
          ...(meta.convId ? { convId: meta.convId } : {}),
          ...(meta.branchId ? { branchId: meta.branchId } : {}),
          ...(meta.options ? { options: meta.options } : {}),
          ...(Object.keys(meta).length ? { updated: Date.now() } : {}),
        };
        localStorage.setItem('fakesrv:shares', JSON.stringify(receipts));
        return json(receipt, 201);
      }
      if (method === 'PUT' && p[2] && receipts[p[2]]) {
        const fn = window.fakeShareUpdate || window.fakeShareUpload;
        const receipt = await fn(init.body, p[2]);
        const meta = parseMeta(init.headers['X-Share-Meta']);
        const prev = receipts[p[2]];
        receipts[p[2]] = {
          ...prev,
          id: p[2],
          expires: receipt.expires,
          bytes: init.body.size,
          title: decodeURIComponent(init.headers['X-Share-Title']),
          ...(meta.convId ? { convId: meta.convId } : {}),
          ...(meta.branchId !== undefined ? { branchId: meta.branchId } : {}),
          ...(meta.options ? { options: meta.options } : {}),
          updated: Date.now(),
        };
        localStorage.setItem('fakesrv:shares', JSON.stringify(receipts));
        return json({ id: p[2], expires: receipt.expires }, 200);
      }
      if (method === 'DELETE' && receipts[p[2]]) {
        delete receipts[p[2]];
        localStorage.setItem('fakesrv:shares', JSON.stringify(receipts));
        return json({ok:true});
      }
      return json({error:'Unknown snapshot.'}, 404);
    }
    // Connections: Claude Code on; Gemini keys and one replaceable openai-compat connection can be added
    const conn = window.__fakeConn || (window.__fakeConn = { geminiKeys: [], geminiActive: null, antigravity: false, routeGoogle: null, compat: null });
    const activeGem = () => conn.geminiKeys.find((x) => x.id === conn.geminiActive) || conn.geminiKeys[0] || null;
    const activeCompat = () => conn.compat || null;
    const gemModels = [['gemini-3.8-flash', 'Gemini 3.8 Flash'], ['gemini-3.5-flash-lite', 'Gemini 3.5 Flash-Lite']];
    const compatModels = [['compat:compat-chat-1', 'Compat Chat 1']];
    const fakeRoutes = () => {
      const gOpts = [...(conn.antigravity ? [{ id: 'antigravity', label: 'Antigravity' }] : []), ...conn.geminiKeys.map((x) => ({ id: 'gemini:' + x.id, label: x.name + ' · …' + x.key.slice(-4) }))];
      const act = conn.routeGoogle && gOpts.some((o) => o.id === conn.routeGoogle) ? conn.routeGoogle : (conn.antigravity ? 'antigravity' : (activeGem() ? 'gemini:' + activeGem().id : null));
      return { google: { active: act, options: gOpts }, claude: { active: 'claude-code', options: [{ id: 'claude-code', label: 'Claude Code' }] } };
    };
    if (p[1] === 'limits' && method === 'GET') {
      const ref = url.searchParams.get('refresh') || '';
      const f = window.fakeLimits;
      if (typeof f === 'function') return json(await f(ref));
      return json({ limits: (f && typeof f === 'object') ? f : {} });
    }
    if (p[1] === 'connections') {
      const list = () => {
        const g = activeGem(), c = activeCompat(), r = fakeRoutes();
        const gOn = r.google.active && r.google.active.startsWith('gemini');
        return json({
          providers: [
            { id: 'claude-code', name: 'Claude Code', kind: 'cli', family: 'claude', on: true, note: 'Your Claude subscription, through the Claude Code CLI' },
            { id: 'anthropic', name: 'Anthropic API', kind: 'key', family: 'claude', on: false, from: null, keys: [] },
            { id: 'chatgpt', name: 'ChatGPT', kind: 'login', family: 'gpt', on: false, note: 'ChatGPT is not connected.' },
            ...(conn.antigravity ? [{ id: 'antigravity', name: 'Antigravity CLI', kind: 'cli', family: 'google', on: r.google.active === 'antigravity', available: true, note: 'Your Google subscription, through Antigravity CLI (ACP)' }] : []),
            { id: 'gemini', name: 'Google Gemini', kind: 'key', family: 'google', on: !!gOn, ...(g ? { from: 'app', last4: g.key.slice(-4), keyName: g.name } : { from: null }), keys: conn.geminiKeys.map((x) => ({ id: x.id, name: x.name, last4: x.key.slice(-4), active: !!(g && x.id === g.id) })) },
            { id: 'openai-compat', name: 'OpenAI-compatible API', kind: 'key', family: 'openai-compat', on: !!c,
              ...(c ? (c.keyless ? { from: 'keyless', keyless: true } : { from: 'app', last4: c.key.slice(-4) }) : { from: null }),
              baseUrl: c ? c.baseUrl : '', baseUrlFromEnv: false, models: c && Array.isArray(c.models) ? c.models : [] },
          ],
          routes: r,
        });
      };
      if (!p[2] && method === 'GET') return list();
      if (p[2] === 'gemini' && method === 'PUT') {
        const b = JSON.parse(init.body), k = String(b.key || '').trim();
        if (!/^gemini-test-key-\d{10}$/.test(k)) return json({ error: 'Google rejected the Gemini API key. Check it in Connections.' }, 400);
        const id = 'k_' + (conn.geminiKeys.length + 1);
        const name = String(b.name || '').trim() || (conn.geminiKeys.length ? `Key ${conn.geminiKeys.length + 1}` : 'Default');
        conn.geminiKeys.push({ id, name, key: k }); conn.geminiActive = id;
        return list();
      }
      if (p[2] === 'gemini' && method === 'PATCH') {
        const b = JSON.parse(init.body), item = conn.geminiKeys.find((x) => x.id === b.keyId);
        if (!item) return json({ error: 'Key not found.' }, 404);
        if (typeof b.name === 'string') item.name = b.name.trim() || item.name;
        if (b.active) { conn.geminiActive = item.id; conn.routeGoogle = 'gemini:' + item.id; }
        return list();
      }
      if (p[2] === 'gemini' && method === 'DELETE') {
        const kid = url.searchParams.get('keyId') || '';
        conn.geminiKeys = kid ? conn.geminiKeys.filter((x) => x.id !== kid) : [];
        conn.geminiActive = conn.geminiKeys[0] ? conn.geminiKeys[0].id : null;
        return list();
      }
      if (p[2] === 'openai-compat' && method === 'PUT') {
        const b = JSON.parse(init.body), k = String(b.key || '').trim(), cur = activeCompat();
        const url = b.baseUrl !== undefined ? String(b.baseUrl || '').trim() : (cur ? cur.baseUrl : '');
        const keyless = b.keyless === true;
        if (url && !/^https?:\/\//.test(url)) return json({ error: 'That API address is not a valid URL.' }, 400);
        if (keyless && !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])/.test(url)) return json({ error: 'A keyless connection is only allowed for localhost.' }, 400);
        if (keyless && k) return json({ error: 'Use either an API key or keyless localhost, not both.' }, 400);
        if (url !== (cur ? cur.baseUrl : '') && !k && !keyless) return json({ error: 'Re-enter the API key when the API address changes.' }, 400);
        if (k && !/^compat-test-key-\d{10}$/.test(k)) return json({ error: 'The API rejected that key. Check it in Connections.' }, 400);
        const parts = b.models !== undefined ? (Array.isArray(b.models) ? b.models : String(b.models).split(/[,\n]+/)) : (cur ? cur.models : []);
        const models = parts.map((x) => String(x || '').trim()).filter(Boolean);
        conn.compat = { baseUrl: url, models, ...(keyless ? { keyless: true } : { key: k || (cur ? cur.key : '') }) };
        return list();
      }
      if (p[2] === 'openai-compat' && method === 'DELETE') {
        conn.compat = null;
        return list();
      }
      return json({ error: 'Not found' }, 404);
    }
    const prefs = () => JSON.parse(localStorage.getItem(KEY + 'prefs') || '{}');
    if (p[1] === 'models') {   // default / chosen as the server: chosen is the saved default model, default is it if offered, else the first
      const hasGoogle = !!(conn.antigravity || activeGem());
      const c = activeCompat();
      const manual = c && Array.isArray(c.models) ? c.models.map((m) => ['compat:' + m, m]) : [];
      const native = [...(window.fakeModels || [['claude-opus-5-5', 'Opus 5.5'], ['claude-sonnet-5-5', 'Sonnet 5.5'], ['claude-haiku-5-5', 'Haiku 5.5']]), ...(hasGoogle ? gemModels : [])];   // a test can list others (window.fakeModels)
      const models = [...native, ...(c ? [...compatModels, ...manual] : [])];
      const defaultEff = (id) => (!/^compat:/i.test(id) && /opus|^gpt-/i.test(id) ? ['low', 'medium', 'high', 'xhigh', 'max'] : ['low', 'medium', 'high']);
      const efforts = Object.fromEntries(models.map(([id]) => [id, (window.fakeEfforts && Array.isArray(window.fakeEfforts[id])) ? window.fakeEfforts[id] : defaultEff(id)]));
      const chosen = prefs().defaultModel || null, d = models.find((m) => m[0] === chosen);
      return json({ models, efforts, defaultLabel: d ? d[1] : 'Opus 5.5', default: d ? d[0] : models[0][0], chosen, routes: fakeRoutes(), webModels: native.map((m) => m[0]) });
    }
    if (p[1] === 'prefs') {
      if (method === 'PUT') {
        const b = JSON.parse(init.body), next = { ...prefs() };
        if ('defaultModel' in b) { next.defaultModel = b.defaultModel || null; if (!next.defaultModel) delete next.defaultModel; }
        if (b.routes && typeof b.routes === 'object') {
          if (typeof b.routes.google === 'string') {
            conn.routeGoogle = b.routes.google;
            if (b.routes.google.startsWith('gemini:')) conn.geminiActive = b.routes.google.slice(7);
          }
          next.routes = { ...(next.routes || {}), ...b.routes };
        }
        localStorage.setItem(KEY + 'prefs', JSON.stringify(next)); return json(next);
      }
      return json(prefs());
    }
    if (p[1] === 'chat' && p[2] === 'tool' && method === 'POST') { const b = JSON.parse(init.body), r = toolWait.get(b.id); toolWait.delete(b.id); if (!r) return json({ error: 'No tool call is waiting for that result.' }, 404); r(b.error ? { error: b.error } : { parts: b.parts }); return json({ ok: true }); }
    if (p[1] === 'tools') return json({ tools: [{ name: 'get_web_refs', description: 'Read saved web references.', schema: {type:'object',properties:{reply:{type:'string'}}} }, { name: 'list_sources', description: 'List accessible other conversations and documents.', schema: {type:'object',properties:{}} }, { name: 'search_sources', description: 'Search accessible other conversations and documents.', schema: {type:'object',properties:{queries:{},source:{}}} }, { name: 'read_source', description: 'Read a thread, document pages, or Wiki page from an accessible source.', schema: {type:'object',properties:{source:{},from:{},to:{},thread:{},wiki:{}}} }, { name: 'suggest_card', description: 'Suggest one flashcard (fake).', schema: { type: 'object', properties: { front: {}, back: {} } } }, { name: 'suggest_paths', description: 'Suggest follow-up paths and hollow detours (fake).', schema: { type: 'object', properties: { paths: {} } } }, { name: 'wiki_write_page', description: 'Create or update a Wiki page (fake).', schema: { type: 'object', properties: { slug: {}, title: {}, kind: {}, content: {} } } }], maxCalls: 30, maxCards: 10, maxPaths: 10, maxWikiWrites: 25 });
    if (p[1] === 'chat' && p[2] === 'stop' && method === 'POST') { const c = runs.get(JSON.parse(init.body).chat); if (c) c.abort(); return json({ ok: true }); }
    if (p[1] === 'chat' && p[2] === 'runs' && method === 'GET') {
      if (window.fakeOffline) throw new TypeError('Failed to fetch');
      window.__runStatusChecks = (window.__runStatusChecks || 0) + 1;
      const raw = (url.searchParams.get('checks') || '').trim();
      const checks = raw ? raw.split(',').slice(0, 40).map((tok) => {
        const [cid, mid, runId = ''] = tok.split(':');
        return { cid, mid, run: runId, key: `${cid}:${mid}` };
      }).filter((x) => x.cid && x.mid) : [];
      if (typeof window.fakeRunStatuses === 'function') {
        const out = await window.fakeRunStatuses(checks);
        return json(out && typeof out === 'object' ? out : { statuses: {}, active: [] });
      }
      const ov = window.fakeRunStatuses && typeof window.fakeRunStatuses === 'object' ? window.fakeRunStatuses : null;
      const statuses = {};
      for (const c of checks) {
        if (ov && c.key in ov) { statuses[c.key] = ov[c.key]; continue; }
        if (c.run && runs.has(c.run)) { statuses[c.key] = 'running'; continue; }
        const rawDoc = localStorage.getItem(KEY + 'convs/' + c.cid);
        const doc = rawDoc ? JSON.parse(rawDoc) : null;
        const m = doc && doc.msgs && doc.msgs[c.mid];
        statuses[c.key] = !m ? 'gone' : (!m.run && !m.pending ? (m.error ? 'error' : 'done') : 'gone');
      }
      return json({ statuses, active: [] });
    }
    if (p[1] === 'chat' && p[2] === 'run') return json({ error: 'Not found' }, 404);   // reconnecting isn't faked (test_runs.py covers the real server)
    if (p[1] === 'chat' && method === 'POST') {
      const body = JSON.parse(init.body), ctrl = new AbortController(), bad = badChat(body);
      if (bad) return json({ error: bad }, 400);
      if (body.chat) runs.set(body.chat, ctrl);
      if (init.signal) init.signal.addEventListener('abort', () => ctrl.abort());
      return chat(body, ctrl.signal);
    }
    if (p[1] === 'layout') {
      const k = KEY + 'layout/' + p[2], d = JSON.parse(localStorage.getItem(k) || '{"devices":{}}');
      if (method === 'GET') return json(d);
      d.devices[url.searchParams.get('device')] = { ui: JSON.parse(init.body), at: Date.now() }; localStorage.setItem(k, JSON.stringify(d)); return json({ ok: true });
    }
    if (p[1] === 'store') {
      if (window.fakeOffline && method !== 'GET') throw new TypeError('Failed to fetch');   // a test can drop the connection for saves (window.fakeOffline)
      if (method !== 'GET') window.__saves = (window.__saves || 0) + 1;
      if (window.fakeStoreStatus && method === 'PUT') return json({ error: 'too large' }, window.fakeStoreStatus);   // a test can make saves fail with a status (window.fakeStoreStatus = 413)
      const coll = p[2], id = p[3], k = KEY + coll + '/';
      if (!id && method === 'GET') {
        const rows = keys(k).map((key) => ({ id: key.slice(k.length), data: JSON.parse(localStorage.getItem(key)) }));
        if (coll === 'convs' && url.searchParams.has('meta')) {
          const cleanSnip = (s) => {
            const t = String(s || '').replace(/```[\s\S]*?```/g, ' ').replace(/!\[[^\]]*\]\([^)]*\)/g, ' ').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[#>*_`~]+/g, ' ').replace(/\s+/g, ' ').trim();
            return t.length > 180 ? t.slice(0, 179) + '…' : t;
          };
          const statsOf = (c) => {
            const msgsObj = (c && c.msgs) || {}, threadsObj = (c && c.threads) || {}, orderObj = (c && c.order) || {};
            let msgCount = 0, lastModel = '', lastTs = -1;
            for (const m of Object.values(msgsObj)) {
              if (!m || (m.role !== 'user' && m.role !== 'assistant')) continue;
              msgCount++;
              if (m.role === 'assistant' && m.model && !m.pending && Number(m.ts || 0) >= lastTs) { lastTs = Number(m.ts || 0); lastModel = String(m.model); }
            }
            const branchCount = Object.values(threadsObj).filter((t) => t && t.parent && !t.alt && !t.hidden).length;
            const wikiPages = (c && c.wiki && c.wiki.pages && typeof c.wiki.pages === 'object') ? Object.keys(c.wiki.pages).length : 0;
            const model = (Array.isArray(c && c.llm) && c.llm[0] && typeof c.llm[0] === 'string') ? c.llm[0] : lastModel;
            const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
            const titleN = norm(c && c.title);
            let firstUser = null, firstAsst = null;
            for (const mid of (Array.isArray(orderObj.main) ? orderObj.main : [])) {
              const m = msgsObj[mid]; if (!m) continue;
              if (!firstUser && m.role === 'user' && (m.content || '').trim()) firstUser = m;
              if (!firstAsst && m.role === 'assistant' && (m.content || '').trim()) firstAsst = m;
              if (firstUser && firstAsst) break;
            }
            if (!firstUser) firstUser = Object.values(msgsObj).filter((m) => m && m.role === 'user' && (m.content || '').trim()).sort((a, b) => (a.ts || 0) - (b.ts || 0))[0] || null;
            let snippet = '';
            if (firstUser) {
              const u = cleanSnip(firstUser.content), uN = norm(u);
              const dup = !!titleN && (uN === titleN || (uN.length <= titleN.length + 6 && titleN.startsWith(uN)));
              snippet = !dup ? u : (firstAsst ? cleanSnip(firstAsst.content) : '');
            } else if (firstAsst) snippet = cleanSnip(firstAsst.content);
            return { msgCount, branchCount, wikiPages, model, snippet };
          };
          const marksOf = (c) => {
            if (!c || typeof c !== 'object') return [];
            const threads = c.threads || {}, msgs = c.msgs || {}, order = c.order || {};
            const cut = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s; };
            const mdHeadings = (md) => {
              if (!md || typeof md !== 'string') return [];
              const out = []; let fence = '', dDepth = 0;
              for (const raw of md.split(/\r?\n/)) {
                const l = raw.trim(), fm = l.match(/^(`{3,}|~{3,})/);
                if (fm) { if (!fence) fence = fm[1][0].repeat(fm[1].length); else if (l.startsWith(fence) && !l.slice(fence.length).trim()) fence = ''; continue; }
                if (fence) continue;
                const op = (l.match(/<details\b/gi) || []).length, cl = (l.match(/<\/details>/gi) || []).length;
                if (op) dDepth += op;
                if (dDepth > 0) { if (cl) dDepth = Math.max(0, dDepth - cl); continue; }
                const hm = raw.match(/^ {0,3}(#{1,4})\s+(.+?)\s*#*\s*$/);
                if (hm) out.push(cut(cleanSnip(hm[2]), 120) || `Section ${out.length + 1}`);
              }
              return out;
            };
            const isHid = (tid) => {
              const seen = new Set(); let cur = threads[tid];
              while (cur && !seen.has(cur.id)) { seen.add(cur.id); if (cur.hidden) return true; cur = cur.parent ? threads[cur.parent] : null; }
              return false;
            };
            const out = [];
            if (c.doc && typeof c.doc === 'object') {
              const validPos = (at) => Array.isArray(at) && ((at[0] === 'p' && Number.isInteger(at[1]) && at[1] >= 1 && Number.isFinite(+at[2])) || (at[0] === 't' && Number.isFinite(+at[1]) && +at[1] >= 0));
              const dms = [];
              if (c.doc.marks && typeof c.doc.marks === 'object' && !Array.isArray(c.doc.marks)) {
                for (const [id, rec] of Object.entries(c.doc.marks)) if (rec && typeof rec === 'object' && validPos(rec.at)) dms.push({ id, at: rec.at, auto: rec.auto || '', label: rec.label || '', pct: Number.isFinite(rec.pct) ? rec.pct : null, created: Number(rec.created || 0) });
              }
              if (!dms.length && validPos(c.doc.mark)) dms.push({ id: 'dm0', at: c.doc.mark, auto: '', label: '', pct: null, created: 0 });
              for (const dm of dms) {
                const pos = dm.at[0] === 'p' ? `p. ${dm.at[1]} · ${Math.min(100, Math.max(0, Math.round((+dm.at[2] || 0) * 100)))}%` : (Number.isFinite(dm.pct) ? `${Math.min(100, Math.max(0, Math.round(dm.pct)))}% in` : 'in the text');
                const label = cut((dm.label || '').trim() || (dm.auto || '').trim() || pos || 'Document mark', 120);
                out.push({ kind: 'doc', key: dm.id, label, pos: label === pos ? '' : pos });
              }
            }
            const tids = Object.keys(threads).sort((a, b) => (a === 'main' ? -1 : b === 'main' ? 1 : (Number(threads[a]?.created || 0) - Number(threads[b]?.created || 0)) || a.localeCompare(b)));
            for (const tid of tids) {
              const t = threads[tid]; if (!t || isHid(tid)) continue;
              const threadTitle = tid === 'main' ? 'Main thread' : cut(t.title || 'Branch', 90), ci = Number(t.colorIdx || 0);
              if (t.parent && t.marked) out.push({ kind: 'branch', tid, label: cut(t.title || 'Branch', 110), ci, snip: cut(cleanSnip(t.anchorText || ''), 140) });
              let lastQ = '';
              for (const mid of (Array.isArray(order[tid]) ? order[tid] : [])) {
                const m = msgs[mid]; if (!m) continue;
                if (m.role === 'user') { lastQ = cut(cleanSnip(m.content), 90); if (m.marks && m.marks.q) out.push({ kind: 'q', tid, mid, key: 'q', label: cut(cleanSnip(m.content), 120) || 'Question', threadTitle, ci }); continue; }
                if (m.role === 'note') { lastQ = ''; continue; }
                if (m.role !== 'assistant' || m.pending) continue;
                const prevQ = lastQ; lastQ = '';
                if (!m.marks || typeof m.marks !== 'object') continue;
                const keys = Object.keys(m.marks).filter((k) => m.marks[k]).sort((a, b) => (a === 'reply' ? -1 : b === 'reply' ? 1 : Number(a) - Number(b)));
                let hs = null;
                for (const k of keys) {
                  if (k === 'reply') out.push({ kind: 'reply', tid, mid, key: 'reply', label: cut(cleanSnip(m.content), 120) || prevQ || 'Marked reply', threadTitle, ci, snip: prevQ });
                  else if (/^\d+$/.test(k)) { if (!hs) hs = mdHeadings(m.content || ''); out.push({ kind: 'sec', tid, mid, key: k, label: cut(hs[Number(k)] || `Section ${Number(k) + 1}`, 120), threadTitle, ci, snip: prevQ }); }
                }
              }
            }
            return out;
          };
          const pinsOf = (c) => {
            if (!c || typeof c !== 'object') return [];
            const threads = c.threads || {};
            const pinnedIds = new Set();
            for (const [tid, t] of Object.entries(threads)) if (t && t.pinned && tid !== 'main') pinnedIds.add(tid);
            if (!pinnedIds.size) return [];
            const kids = new Map(), roots = [];
            const sortIds = (arr) => arr.sort((a, b) => (Number(threads[a]?.created || 0) - Number(threads[b]?.created || 0)) || a.localeCompare(b));
            for (const [tid, t] of Object.entries(threads)) {
              if (!t) continue;
              const p = t.parent;
              if (!p || !threads[p] || p === tid) roots.push(tid);
              else { if (!kids.has(p)) kids.set(p, []); kids.get(p).push(tid); }
            }
            sortIds(roots);
            if (roots.includes('main')) { roots.splice(roots.indexOf('main'), 1); roots.unshift('main'); }
            for (const list of kids.values()) sortIds(list);
            const out = [], visited = new Set();
            const walk = (tid, nearestPinned) => {
              if (visited.has(tid)) return;
              visited.add(tid);
              const t = threads[tid];
              let nextPinned = nearestPinned;
              if (t && pinnedIds.has(tid)) {
                const rec = { tid, title: t.title || '', ci: Number(t.colorIdx || 0) };
                const pt = t.parent && t.parent !== 'main' && t.parent !== 'doc' ? threads[t.parent] : null;
                if (pt) { rec.p = pt.id; rec.pt = cut(pt.title || 'Branch', 60); }
                if (nearestPinned) rec.pa = nearestPinned;
                out.push(rec);
                nextPinned = tid;
              }
              for (const cid of (kids.get(tid) || [])) walk(cid, nextPinned);
            };
            for (const r of roots) walk(r, '');
            for (const tid of sortIds([...pinnedIds])) if (!visited.has(tid)) walk(tid, '');
            return out;
          };
          return json(rows.map(({ id: i, data: c }) => {
            const st = statsOf(c);
            return { id: i, data: { _meta: true, dropCards: !!c.dropCards, id: c.id || i, title: c.title, updated: c.updated, created: c.created, pinned: !!c.pinned, marked: !!c.marked, archived: !!c.archived, trashed: c.trashed || 0, folder: c.folder || '', system: typeof c.system === 'string' ? c.system : '', doc: !!c.doc, docName: c.doc ? c.doc.name || '' : '', asset: (c.doc && c.doc.assetId) || '', pins: pinsOf(c), marks: marksOf(c), msgCount: st.msgCount, branchCount: st.branchCount, wikiPages: st.wikiPages, model: st.model, snippet: st.snippet } };
          }));
        }
        return json(rows);
      }
      if (method === 'GET' && url.searchParams.has('rev')) { const v = localStorage.getItem(k + id); return v ? json({ rev: JSON.parse(v).rev || 0 }) : json({ error: 'Not found' }, 404); }
      if (method === 'GET') { const v = localStorage.getItem(k + id); return v ? json(JSON.parse(v)) : json({ error: 'Not found' }, 404); }
      if (method === 'PUT') {   // conversations: versions, as the real server (x-base-rev -> 409 / 410)
        if (coll !== 'convs') { localStorage.setItem(k + id, init.body); return json({ ok: true }); }
        const cur = JSON.parse(localStorage.getItem(k + id) || 'null'), h = new Headers(init.headers || {}), base = h.get('x-base-rev');
        if (base !== null && !cur && Number(base) > 0) return json({ error: 'deleted' }, 410);
        if (base !== null && cur && (cur.rev || 0) !== Number(base)) return json({ error: 'Changed elsewhere', current: cur }, 409);
        const d = JSON.parse(init.body);
        if (base !== null && cur && cur.msgs && d && d.msgs) {
          for (const [mid, prev] of Object.entries(cur.msgs)) {
            const next = d.msgs[mid];
            if (prev && next && (prev.role === 'assistant' || prev.role === 'note') && !prev.run && !prev.error && !prev.cut && String(prev.content || '').trim() && next.run) {
              return json({ error: 'Changed elsewhere', current: cur }, 409);
            }
          }
        }
        d.rev = (cur ? cur.rev || 0 : 0) + 1; localStorage.setItem(k + id, JSON.stringify(d));
        return json({ ok: true, rev: d.rev });
      }
      if (method === 'PATCH') { const v = localStorage.getItem(k + id); if (!v) return json({ error: 'Not found' }, 404); localStorage.setItem(k + id, JSON.stringify({ ...JSON.parse(v), ...JSON.parse(init.body) })); return json({ ok: true }); }
      if (method === 'DELETE') { localStorage.removeItem(k + id); if (coll === 'convs') { localStorage.removeItem(KEY + 'layout/' + id); localStorage.removeItem(KEY + 'share_sync/' + id); } return json({ ok: true }); }
    }
    if (p[1] === 'storage' && p.length === 2) {
      if (method !== 'GET') return json({ error: 'Method not allowed' }, 405);
      const enc = new TextEncoder();
      const fileMap = new Map();
      for (const fk of keys(KEY + 'file/')) {
        const id = fk.slice((KEY + 'file/').length);
        try {
          const f = JSON.parse(localStorage.getItem(fk) || '{}');
          fileMap.set(id, { id, type: String(f.type || ''), bytes: f.data ? unb64(f.data).byteLength : 0, at: Number(f.at || 0) });
        } catch (_) {}
      }
      const rawConvs = keys(KEY + 'store/convs/').map((ck) => {
        const id = ck.slice((KEY + 'store/convs/').length);
        const raw = localStorage.getItem(ck) || '{}';
        const c = JSON.parse(raw);
        const assets = new Set();
        if (c.doc && c.doc.assetId && /^[a-f0-9]{32}$/.test(c.doc.assetId)) assets.add(c.doc.assetId);
        for (const m of raw.matchAll(/"asset(?:Id)?":"([a-f0-9]{32})"/g)) assets.add(m[1]);
        return {
          id, title: c.title || '', updated: Number(c.updated || 0), trashed: Number(c.trashed || 0),
          archived: !!c.archived, folder: c.folder || '', docName: c.doc ? c.doc.name || '' : '',
          docAsset: (c.doc && c.doc.assetId) || '', chatBytes: enc.encode(raw).byteLength, assets: [...assets],
        };
      });
      const assetConvs = new Map(), assetDocName = new Map();
      for (const c of rawConvs) {
        if (c.docAsset && c.docName && !assetDocName.has(c.docAsset)) assetDocName.set(c.docAsset, c.docName);
        for (const a of c.assets) {
          if (!assetConvs.has(a)) assetConvs.set(a, []);
          assetConvs.get(a).push({ id: c.id, title: c.title, trashed: c.trashed, updated: c.updated });
        }
      }
      let convBytes = 0;
      const convs = rawConvs.map((c) => {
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
          id: c.id, title: c.title, updated: c.updated, trashed: c.trashed, archived: c.archived,
          folder: c.folder, docName: c.docName, docAsset: c.docAsset, chatBytes: c.chatBytes,
          exclusiveFileBytes, sharedFileBytes, totalBytes: c.chatBytes + exclusiveFileBytes + sharedFileBytes, fileCount,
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
        const updated = refs.reduce((m, r) => Math.max(m, r.updated || 0), f.at || 0);
        files.push({ id: f.id, type: f.type, bytes: f.bytes, updated, name, kind, convs: refs.map(({ id, title, trashed }) => ({ id, title, trashed })) });
      }
      files.sort((a, b) => b.bytes - a.bytes);
      return json({ totalBytes: convBytes + fileBytes, convBytes, fileBytes, unreferencedFileBytes, convs, files });
    }
    if (p[1] === 'links' && p.length === 3) {
      if (method !== 'GET') return json({ error: 'Method not allowed' }, 405);
      const targetId = decodeURIComponent(p[2]);
      let extractConvLinks = null;
      try { ({ extractConvLinks } = await import(new URL('js/text.js', document.baseURI).href)); } catch (_) {}
      if (!extractConvLinks) return json({ incoming: [] });
      const incoming = [];
      for (const ck of keys(KEY + 'store/convs/')) {
        const id = ck.slice((KEY + 'store/convs/').length);
        if (id === targetId) continue;
        let c = null;
        try { c = JSON.parse(localStorage.getItem(ck) || 'null'); } catch (_) {}
        if (!c || c.trashed) continue;
        for (const l of extractConvLinks(c.id ? c : { ...c, id }, { externalOnly: true })) {
          if (l.toCid !== targetId) continue;
          incoming.push({
            fromCid: id,
            fromConvTitle: c.title || 'Conversation',
            fromConvFolder: c.folder || '',
            fromConvUpdated: Number(c.updated || 0),
            fromConvArchived: !!c.archived,
            fromTid: l.fromTid, fromMid: l.fromMid, fromWiki: l.fromWiki, fromTitle: l.fromTitle,
            toCid: targetId, toTid: l.toTid, toMid: l.toMid, toPage: l.toPage, toWiki: l.toWiki, toKind: l.toKind,
            via: l.via, quote: l.quote, ts: l.ts,
          });
        }
      }
      incoming.sort((a, b) => (b.ts - a.ts) || (b.fromConvUpdated - a.fromConvUpdated));
      return json({ incoming: incoming.slice(0, 200) });
    }
    if (p[1] === 'files') {
      if (method === 'POST') {
        const bytes = await readBody(init.body);
        if (bytes.byteLength > maxUpload()) return json({ error: 'That is too large.' }, 413);
        const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (x) => x.toString(16).padStart(2, '0')).join('');
        const type = url.searchParams.get('type') || 'application/octet-stream';
        localStorage.setItem(KEY + 'file/' + id, JSON.stringify({ type, data: b64(bytes), at: Date.now() }));
        (window.__uploads = window.__uploads || []).push(type);
        return json({ id });
      }
      const v = localStorage.getItem(KEY + 'file/' + p[2]);
      if (method === 'DELETE') { localStorage.removeItem(KEY + 'file/' + p[2]); return json({ ok: true }); }
      if (!v) return json({ error: 'Not found' }, 404);
      const f = JSON.parse(v);
      return new Response(unb64(f.data), { headers: { 'content-type': f.type } });
    }
    if (p[1] === 'fetch-doc') {   // images from window.fakeImages ({url: base64 PNG}); optional links from window.fakeLinks ({url: {kind, name, body, type, url, warnings}})
      const b = JSON.parse(init.body || '{}'), img = b.image && window.fakeImages && window.fakeImages[b.url];
      (window.__fetchedImages = window.__fetchedImages || []).push(b.url);
      if (img) return new Response(unb64(img), { headers: { 'content-type': 'image/png' } });
      const lnk = !b.image && window.fakeLinks && window.fakeLinks[b.url];
      if (lnk) {
        const confirmed = new Set(Array.isArray(b.confirm) ? b.confirm : []);
        const pending = (lnk.warnings || []).filter((w) => !confirmed.has(w.code));
        if (pending.length) return json({ error: lnk.warnMessage || 'This link needs your OK first.', warnings: pending, url: lnk.url || b.url }, 409);
        const bytes = lnk.base64 ? unb64(lnk.base64) : String(lnk.body || '');
        return new Response(bytes, { headers: {
          'content-type': lnk.type || 'text/plain; charset=utf-8',
          'x-doc-kind': lnk.kind || 'text',
          'x-doc-name': encodeURIComponent(lnk.name || 'Link'),
          'x-doc-url': encodeURIComponent(lnk.url || b.url),
        } });
      }
      return json({ error: 'Opening links isn’t faked in the UI tests (see test_server.py).' }, 502);
    }
    if (p[1] === 'fetch-x') {
      const b = JSON.parse(init.body || '{}');
      const entry = window.fakeXClips && window.fakeXClips[b.url];
      if (entry && entry.error) return json({ error: entry.error }, entry.status || 502);
      if (entry) return json(entry);
      return json({ error: 'X clip isn’t faked for this URL in the UI tests.' }, 502);
    }
    return json({ error: 'Not found' }, 404);
  };
})();
