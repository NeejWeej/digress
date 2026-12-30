#!/usr/bin/env node
// A pretend OpenAI Chat Completions service for tests/test_openai_compat.py. It checks the bearer key,
// Digress's user-agent and stable x-session-id, and logs every request body to FAKE_LOG.
// Messages containing READDOC / SILENTCARD / NEVERSTOP / VIEWIMAGE run the same scripted document tool loops as the
// other fakes; TRUNCATE sets finish_reason:length; DROP ends mid-stream; LIMIT sends an SSE error event.
// /keyless/v1/* accepts requests with no Authorization header; /nomodels/v1/models answers 404; /hang/v1/models hangs.
import http from 'node:http';
import fs from 'node:fs';
import { scriptFor, INTRO, answer } from './doc-script.mjs';

const port = Number(process.argv[2] || 8799);
const BASE = `http://127.0.0.1:${port}`;
const KEY = 'compat-test-key-0000000000';
const SHORT_KEY = 'tok123';
let flakyCalls = 0, broken200Calls = 0, flakyStarCalls = 0;
const log = (o) => process.env.FAKE_LOG && fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(o) + '\n');

const MODELS = [
  { id: 'compat-chat-1', type: 'chat', name: 'Compat Chat 1', context: { context: 1000000 } },
  { id: 'compat-chat-2', type: 'chat', name: 'Compat Chat 2', context: { context: 200000 } },
  { id: 'compat-no-effort', type: 'chat', name: 'Compat No Effort', context_window: 128000 },
  { id: 'compat-decision-1', type: 'decision', name: 'Compat Decision 1' },
  { id: 'compat-embedding-1', type: 'embedding', name: 'Compat Embedding 1' },
  { id: 'dall-e-compat', type: 'chat', name: 'Image model' },
];

http.createServer((req, res) => {
  let body = '';
  req.setEncoding('utf8');
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const u = new URL(req.url, BASE);
    const json = (status, o) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    const hdrs = req.headers;
    const keyless = u.pathname.startsWith('/keyless/v1');
    const shortKey = u.pathname.startsWith('/shortkey/v1');
    const wantKey = shortKey ? SHORT_KEY : KEY;
    if (!keyless && hdrs.authorization !== 'Bearer ' + wantKey) return json(401, { error: { message: 'Invalid credential' } });
    if (keyless && hdrs.authorization) return json(400, { error: { message: 'No Authorization expected' } });
    if (!/^ses_[A-Za-z0-9_-]+$/.test(hdrs['x-session-id'] || '')) return json(400, { error: { message: 'Request is missing x-opencode-session' } });
    if (!(hdrs['user-agent'] || '').startsWith('digress/')) return json(400, { error: { message: 'Generic user-agent is not allowed' } });
    if (u.pathname === '/v1/models' || u.pathname === '/keyless/v1/models' || u.pathname === '/shortkey/v1/models') return json(200, { object: 'list', data: MODELS });
    if (u.pathname === '/flaky/v1/models') {
      flakyCalls++;
      // Fail on the first models fetch (after checkKey) to test that transient errors aren't cached for 10 min
      if (flakyCalls === 1) return json(200, { object: 'list', data: MODELS });
      if (flakyCalls === 2) return json(500, { error: { message: 'Transient upstream error' } });
      return json(200, { object: 'list', data: MODELS });
    }
    if (u.pathname === '/broken200/v1/models') {
      broken200Calls++;
      if (broken200Calls === 1) return json(200, { object: 'list', data: MODELS });
      if (broken200Calls === 2) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"data":[{"id":"compat-chat-1"'); }
      if (broken200Calls === 3) return json(200, { object: 'list', data: 'not-an-array' });
      return json(200, { object: 'list', data: MODELS });
    }
    if (u.pathname === '/flaky-star/v1/models') {
      flakyStarCalls++;
      if (flakyStarCalls === 1) return json(500, { error: { message: 'Transient boot error' } });
      return json(200, { object: 'list', data: MODELS });
    }
    if (u.pathname === '/nomodels/v1/models') return json(404, { error: { message: 'No model directory' } });
    if (u.pathname === '/forbidden/v1/models') return json(403, { error: { message: 'Forbidden' } });
    if (u.pathname === '/broken/v1/models') return json(500, { error: { message: 'Server error' } });
    if (u.pathname === '/hang/v1/models') return;   // never answers: exercises lookup timeouts
    if (!['/v1/chat/completions', '/nomodels/v1/chat/completions', '/keyless/v1/chat/completions', '/shortkey/v1/chat/completions', '/flaky/v1/chat/completions', '/broken200/v1/chat/completions', '/flaky-star/v1/chat/completions'].includes(u.pathname) || req.method !== 'POST') return json(404, { error: { message: 'Not found' } });

    const j = JSON.parse(body);
    log({ session: hdrs['x-session-id'], ua: hdrs['user-agent'], auth: hdrs.authorization || null, ...j });
    if (j.stream !== true) return json(400, { error: { message: 'stream must be true' } });
    if (j.model === 'compat-no-usage-no-effort' && j.stream_options) return json(400, { error: { message: "Unsupported parameter: 'stream_options'" } });
    if (j.model === 'compat-no-usage-no-effort' && j.reasoning_effort) return json(400, { error: { message: "Unsupported parameter: 'reasoning_effort'" } });
    if (j.model === 'compat-no-effort' && j.reasoning_effort) return json(400, { error: { message: "Unsupported parameter: 'reasoning_effort'" } });
    if (j.model === 'compat-no-usage' && j.stream_options) return json(400, { error: { message: "Unsupported parameter: 'stream_options'" } });
    if ((j.tools || []).some((t) => t.type !== 'function' || !t.function || !t.function.name)) return json(400, { error: { message: 'bad tools' } });

    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const chunk = (o) => res.write('data: ' + JSON.stringify({ id: 'cmpl_1', object: 'chat.completion.chunk', created: 1, model: j.model + '-2026', ...o }) + '\n\n');
    const textOnly = (s) => { for (const part of String(s).match(/[\s\S]{1,10}/g) || []) chunk({ choices: [{ index: 0, delta: { content: part }, finish_reason: null }] }); };
    const slow = /SLOWSTREAM/.test(JSON.stringify(j.messages));
    const text = async (s, finish = null, usage = null) => {
      for (const part of String(s).match(/[\s\S]{1,10}/g) || []) {
        chunk({ choices: [{ index: 0, delta: { content: part }, finish_reason: null }] });
        if (slow) await new Promise((r) => setTimeout(r, 6500));
      }
      chunk({ choices: [{ index: 0, delta: {}, finish_reason: finish }] });
      if (usage) chunk({ choices: [], usage });
      res.write('data: [DONE]\n\n'); res.end();
    };
    // OpenAI only emits streamed usage when stream_options.include_usage was requested.
    const usage = j.stream_options && j.stream_options.include_usage
      ? { prompt_tokens: 1200, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 1024 } } : null;
    const calls = (list, finish = 'tool_calls') => {
      list.forEach(([name, input], i) => {
        const id = 'call_' + i;
        const args = JSON.stringify(input);
        chunk({ choices: [{ index: 0, delta: { tool_calls: [{ index: i, id, type: 'function', function: { name, arguments: args.slice(0, 3) } }] }, finish_reason: null }] });
        chunk({ choices: [{ index: 0, delta: { tool_calls: [{ index: i, function: { arguments: args.slice(3) } }] }, finish_reason: null }] });
      });
      chunk({ choices: [{ index: 0, delta: {}, finish_reason: finish }] });
      if (usage) chunk({ choices: [], usage });
      res.write('data: [DONE]\n\n'); res.end();
    };

    const asked = JSON.stringify(j.messages.filter((m) => m.role === 'user').map((m) => m.content));
    const toolResults = j.messages.filter((m) => m.role === 'tool');
    const toolCalls = j.messages.filter((m) => m.role === 'assistant' && Array.isArray(m.tool_calls)).flatMap((m) => m.tool_calls);
    const ROUNDS = scriptFor(asked);
    const hasTool = (j.tools || []).some((t) => t.function && t.function.name === 'search');
    const hasCardTool = (j.tools || []).some((t) => t.function && t.function.name === 'suggest_card');
    const hasViewTool = (j.tools || []).some((t) => t.function && t.function.name === 'view_page');

    if (asked.includes('LIMIT')) { chunk({ error: { message: 'limit reached' } }); return res.end(); }
    if (asked.includes('DROP')) { chunk({ choices: [{ index: 0, delta: { content: 'Half a repl' }, finish_reason: null }] }); return res.end(); }
    if (hasViewTool && asked.includes('VIEWIMAGE')) {
      if (!toolResults.length) return calls([['view_page', { page: 1 }]]);
      const toolMsgs = j.messages.filter((m) => m.role === 'tool');
      const badTool = toolMsgs.some((m) => Array.isArray(m.content) && m.content.some((p) => p.type === 'image_url'));
      const userImages = j.messages.filter((m) => m.role === 'user' && Array.isArray(m.content))
        .flatMap((m) => m.content).filter((p) => p.type === 'image_url' && /^data:image\/png;base64,/.test(p.image_url.url || ''));
      return text(badTool || !userImages.length ? 'IMAGE_MISSING' : 'IMAGE_SEEN', 'stop', usage);
    }
    if (hasCardTool && asked.includes('SILENTCARD')) {
      if (!toolResults.length) {
        textOnly('The answer.');
        return calls([['suggest_card', { front: 'Q?', back: 'A.' }]]);
      }
      return text('SECOND_ROUND', 'stop', usage);
    }
    if (hasTool && asked.includes('NEVERSTOP')) {
      if (toolCalls.length !== toolResults.length) return json(400, { error: { message: `calls without results: ${toolCalls.length} vs ${toolResults.length}` } });
      if (j.tool_choice === 'none') return text(`FINALANSWER after ${toolResults.length} tool results`, 'stop', usage);
      return calls([['search', { query: 'Section ' + (toolResults.length + 1) }]]);
    }
    if (hasTool && ROUNDS) {
      let done = 0;
      for (let n = 0; done < ROUNDS.length && n + ROUNDS[done].length <= toolResults.length; done++) n += ROUNDS[done].length;
      if (done < ROUNDS.length) {
      if (done === 0) textOnly(INTRO);
      return calls(ROUNDS[done]);
      }
      const names = new Map(toolCalls.map((c) => [c.id, c.function.name]));
      const results = toolResults.map((r) => {
        const parts = Array.isArray(r.content) ? r.content : [{ type: 'text', text: r.content }];
        return {
          name: names.get(r.tool_call_id) || 'UNMATCHED',
          error: /^Error:/i.test(parts[0] && parts[0].text || ''),
          parts: parts.map((p) => (p.type === 'text' ? { type: 'text', text: p.text } : { type: 'image', mediaType: p.image_url.url.slice(5, p.image_url.url.indexOf(';')), data: p.image_url.url.split(',', 2)[1] })),
        };
      });
      return text(answer(results), 'stop', usage);
    }
    if (asked.includes('THINKME')) {
      chunk({ choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: 'Weighing options...' }, finish_reason: null }] });
      return text('Thought answer.', 'stop', usage);
    }
    return text(slow ? 'SLOWSTREAM complete reply after a long reasoning effort'
      : `compat reply effort=${j.reasoning_effort || 'none'} tools=${(j.tools || []).length} n=${j.messages.length}`,
      asked.includes('TRUNCATE') ? 'length' : 'stop', usage);
  });
}).listen(port, '127.0.0.1', () => console.log('fake openai-compat on', port));
