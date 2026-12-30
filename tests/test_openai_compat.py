"""OpenAI Chat Completions as a generic user-configured provider (real server, against tests/fakes/fake-openai-compat.mjs).
  - Connections keeps the endpoint and its credential together in data/keys.json (0600) as one replaceable
    openaiCompat record; changing the base URL requires re-entering the key, .env's OPENAI_COMPAT_* pair takes
    precedence, and a keyless localhost server can omit Authorization entirely.
  - Chat models from /v1/models get internal compat:<id> IDs so they never collide with another provider's
    models; the prefix is stripped only on dispatch, and auto-titles/routing stay on the selected connection.
  - Replies stream with stream_options.include_usage token counts and context window, document tools run as
    standard function calls (view_page images go in a following role:'user' message), and requests carry
    Authorization: Bearer (unless keyless), Digress's own user-agent and a stable x-session-id across tool rounds.
Asserts and exits non-zero."""
import asyncio, json, os, shutil, stat, subprocess, sys, tempfile, time
from playwright.async_api import async_playwright
sys.path.insert(0, os.path.dirname(__file__))
from common import launch_args, booted, answered, saved, BOOT_WATCH, CORS
from test_server import start, req, chat, chat_with_tools, free_port, wait_port, CDN, FAKES

fails = []
def check(ok, what, detail=''):
    print(('ok   ' if ok else 'FAIL ') + what, '' if ok else str(detail)[:300])
    if not ok: fails.append(what)

KEY = 'compat-test-key-0000000000'
PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

def main():
    tmp = tempfile.mkdtemp(); procs = []
    try:
        port = free_port(); log = os.path.join(tmp, 'compat.log'); open(log, 'w').close()
        procs.append(subprocess.Popen(['node', os.path.join(FAKES, 'fake-openai-compat.mjs'), str(port)],
                                      stdout=subprocess.PIPE, env={**os.environ, 'FAKE_LOG': log}))
        wait_port(port)
        data = os.path.join(tmp, 'data')
        base_url = f'http://127.0.0.1:{port}/v1'
        proc, base = start({'LLM_PROVIDER': 'claude-code', 'CLAUDE_BIN': '/nonexistent/claude', 'DATA_DIR': data})
        procs.append(proc)
        conns = lambda b=base: {p['id']: p for p in json.loads(req(b, 'GET', '/api/connections')[1])['providers']}
        models = lambda b=base: [m[0] for m in json.loads(req(b, 'GET', '/api/models')[1])['models']]
        def entries():
            return [json.loads(l) for l in open(log).read().splitlines() if l.strip()]

        c = conns()
        check('openai-compat' in c and not c['openai-compat']['on'] and c['openai-compat']['from'] is None
              and c['openai-compat']['baseUrl'] == '' and c['openai-compat']['baseUrlFromEnv'] is False
              and c['openai-compat']['models'] == [],
              'Connections lists openai-compat, off to start with no saved endpoint', c.get('openai-compat'))
        st, body = req(base, 'PUT', '/api/connections/openai-compat', {'key': 'not-a-real-key-but-long-enough', 'baseUrl': base_url})
        check(st == 400 and 'rejected' in json.loads(body)['error'].lower(), 'a key the service rejects is refused', [st, body])
        for path, word in [('/forbidden/v1', 'rejected'), ('/broken/v1', 'answered 500')]:
            st, body = req(base, 'PUT', '/api/connections/openai-compat', {'key': KEY, 'baseUrl': f'http://127.0.0.1:{port}{path}'})
            check(st == 400 and word in json.loads(body)['error'], f'a {path} response is not treated as a valid key', [st, body])
        st, body = req(base, 'PUT', '/api/connections/openai-compat', {'key': KEY, 'baseUrl': 'http://example.com/v1'})
        check(st == 400 and 'https' in json.loads(body)['error'], 'a non-local http address is refused', [st, body])
        st, body = req(base, 'PUT', '/api/connections/openai-compat', {'key': KEY, 'baseUrl': 'https://user:pass@example.com/v1'})
        check(st == 400, 'an address with embedded credentials is refused', [st, body])
        st, body = req(base, 'PUT', '/api/connections/openai-compat', {'key': KEY, 'baseUrl': 'https://192.168.1.1/v1'})
        check(st == 400 and 'public' in json.loads(body)['error'], 'a private-network address is refused', [st, body])
        st, body = req(base, 'PUT', '/api/connections/openai-compat', {'key': KEY, 'baseUrl': base_url, 'models': 'my-extra-model, compat-chat-2'})
        g = conns()['openai-compat'] if st == 200 else {}
        check(st == 200 and g.get('on') and g.get('from') == 'app' and g.get('last4') == '0000'
              and g.get('baseUrl') == base_url and g.get('models') == ['my-extra-model', 'compat-chat-2']
              and g.get('baseUrlFromEnv') is False and not g.get('keyless'),
              'base URL, extra models and key are all saved from Connections', [st, body, g])
        check(KEY not in body.decode() and KEY not in req(base, 'GET', '/api/connections')[1].decode(),
              'the key never comes back to the page')
        h = json.loads(req(base, 'GET', '/api/health')[1])
        check(h['llm'] and h['provider'] == 'openai-compat' and 'openai-compat' in h['providers'] and h['tools'] and not h['web'],
              'health reports openai-compat with tools and no Web', h)
        kf, pf = os.path.join(data, 'keys.json'), os.path.join(data, 'prefs.json')
        keys_disk = json.load(open(kf))
        prefs_disk = json.load(open(pf)) if os.path.exists(pf) else {}
        check(os.path.exists(kf) and stat.S_IMODE(os.stat(kf).st_mode) == 0o600
              and keys_disk.get('openaiCompat') == {'baseUrl': base_url, 'models': ['my-extra-model', 'compat-chat-2'], 'key': KEY}
              and not keys_disk.get('openai-compat') and 'openaiCompat' not in prefs_disk,
              'endpoint and key live together in keys.json (0600), not prefs.json',
              [oct(stat.S_IMODE(os.stat(kf).st_mode)), keys_disk, prefs_disk])

        ids = models()
        check('compat:compat-chat-1' in ids and 'compat:compat-chat-2' in ids and 'compat:my-extra-model' in ids
              and ids.count('compat:compat-chat-2') == 1
              and not any(x in ids for x in ('compat:compat-decision-1', 'compat:compat-embedding-1', 'compat:dall-e-compat')),
              'fetched chat models get compat: IDs, merged with manual ones, deduped, without special models', ids)

        # Sole-provider Connections-only setup (LLM_PROVIDER unset/claude-code unavailable): Default must route to compat, not claude-opus-5-5
        m_sole = json.loads(req(base, 'GET', '/api/models')[1])
        check(m_sole['default'] == 'compat:compat-chat-1' and m_sole['defaultLabel'] == 'Compat Chat 1',
              'sole-provider Connections setup defaults to the first compat model even without LLM_PROVIDER=openai-compat', m_sole)
        st, text, lines = chat(base, {'system': 'Be brief.', 'messages': [{'role': 'user', 'content': 'Hello'}], 'model': 'auto'})
        check(st == 200 and 'compat reply' in text and lines[-1].get('model') == 'compat:compat-chat-1',
              'chat with model=auto works when openai-compat is the only available provider', [st, text, lines[-1:]])

        st, text, lines = chat(base, {'system': 'Be brief.', 'messages': [{'role': 'user', 'content': 'Hello'}],
                                      'model': 'compat:my-extra-model', 'effort': 'high', 'web': False})
        check(st == 200 and 'compat reply effort=high' in text and lines[-1].get('done')
              and lines[-1].get('model') == 'compat:my-extra-model' and entries()[-1]['model'] == 'my-extra-model',
              'a manually named model chats with its wire ID and reports the internal ID', [st, text, lines, entries()[-1:]])

        # Changing the endpoint without re-entering the key must fail closed; same-endpoint model edits are fine.
        nomodels = f'http://127.0.0.1:{port}/nomodels/v1'
        st, body = req(base, 'PUT', '/api/connections/openai-compat', {'baseUrl': nomodels, 'models': 'only-manual'})
        check(st == 400 and 'Re-enter' in json.loads(body)['error'], 'changing the base URL requires re-entering the key', [st, body])
        st, body = req(base, 'PUT', '/api/connections/openai-compat', {'models': 'my-extra-model, compat-chat-2, third-manual'})
        g = conns()['openai-compat'] if st == 200 else {}
        check(st == 200 and g.get('baseUrl') == base_url and g.get('models') == ['my-extra-model', 'compat-chat-2', 'third-manual']
              and g.get('last4') == '0000', 'extra models can be updated without re-entering the key', [st, body, g])
        st, body = req(base, 'PUT', '/api/connections/openai-compat', {'baseUrl': nomodels, 'models': 'only-manual', 'key': KEY})
        g = conns()['openai-compat'] if st == 200 else {}
        ids = models()
        check(st == 200 and g.get('baseUrl') == nomodels and g.get('models') == ['only-manual']
              and ids == ['compat:only-manual'],
              'a re-entered key verifies the new endpoint and manual models work without /models', [st, body, ids])
        st, text, lines = chat(base, {'system': '', 'messages': [{'role': 'user', 'content': 'Hello'}], 'model': 'compat:only-manual'})
        check(st == 200 and 'compat reply' in text and entries()[-1]['stream_options'] == {'include_usage': True},
              'chat works against an endpoint with no /models and requests streamed usage', [st, text, lines])

        # A hanging /models directory must end "Checking…" with a readable error, not hang forever
        hang = f'http://127.0.0.1:{port}/hang/v1'
        t0 = time.monotonic()
        st, body = req(base, 'PUT', '/api/connections/openai-compat', {'key': KEY, 'baseUrl': hang})
        elapsed = time.monotonic() - t0
        check(st == 400 and '8 seconds' in json.loads(body)['error'] and elapsed < 20,
              'a hanging model directory times out with a readable error', [st, body, round(elapsed, 1)])

        # Switch back to the full fake for streaming, tools and error checks
        st, body = req(base, 'PUT', '/api/connections/openai-compat', {'key': KEY, 'baseUrl': base_url, 'models': ''})
        check(st == 200 and models().count('compat:compat-chat-1') == 1, 'switching back to a directory-enabled endpoint', [st, body, models()])
        st, text, lines = chat(base, {'system': 'Be brief.', 'messages': [{'role': 'user', 'content': 'Hello'}],
                                      'model': 'compat:compat-chat-1', 'effort': 'high', 'web': False})
        done = lines[-1] if lines else {}
        check(st == 200 and 'compat reply effort=high' in text and done.get('done') and done.get('model') == 'compat:compat-chat-1'
              and done.get('usage', {}).get('ctx') == 1200 and done.get('usage', {}).get('cached') == 1024
              and done.get('usage', {}).get('out') == 20 and done.get('usage', {}).get('rounds') == 1
              and done.get('usage', {}).get('window') == 1000000,
              'text streams with effort, streamed usage and context window', [st, text, lines])
        last = entries()[-1]
        check(last['session'].startswith('ses_') and last['ua'].startswith('digress/') and last['auth'] == 'Bearer ' + KEY,
              'requests carry bearer auth, own user-agent and a stable session header', last)

        st, text, lines = chat(base, {'system': 'Be brief.', 'messages': [{'role': 'user', 'content': 'Hello'}],
                                      'model': 'compat:compat-no-effort', 'effort': 'high', 'web': False})
        check(st == 200 and 'effort=none' in text, 'an effort rejection is retried without effort', [st, text, lines])
        st, text, lines = chat(base, {'system': '', 'messages': [{'role': 'user', 'content': 'Hello'}],
                                      'model': 'compat:compat-no-usage'})
        check(st == 200 and 'compat reply' in text and not lines[-1].get('usage')
              and entries()[-2]['model'] == 'compat-no-usage' and entries()[-2].get('stream_options') == {'include_usage': True}
              and 'stream_options' not in entries()[-1],
              'an unsupported stream_options error is retried without streamed usage', [st, text, lines])
        st, text, lines = chat(base, {'system': '', 'messages': [{'role': 'user', 'content': 'Hello'}],
                                      'model': 'compat:compat-no-usage-no-effort', 'effort': 'high'})
        check(st == 200 and 'effort=none' in text and not lines[-1].get('usage'),
              'rejecting stream_options first and reasoning_effort second retries both in order', [st, text, lines])

        n0 = len(entries())
        st, text, lines = chat_with_tools(base, {'system': 'Be brief.', 'model': 'compat:compat-chat-1', 'effort': 'high',
                                                  'messages': [{'role': 'user', 'content': 'READDOC please'}],
                                                  'tools': True},
                                          lambda t: {'parts': [{'type': 'text', 'text': 'READ: ' + str(t['input'])}]})
        loop = entries()[n0:]
        check(st == 200 and 'DOCREPLY' in text and len(loop) >= 3 and len({e['session'] for e in loop}) == 1,
              'the document tool loop runs through standard function calls', [st, text[:200]])
        check(any(any(m.get('role') == 'tool' for m in e['messages']) for e in loop)
              and any(any(m.get('tool_calls') for m in e['messages']) for e in loop),
              'tool rounds resend assistant tool_calls and role:tool results', [e['messages'][-1] for e in loop])

        n0 = len(entries())
        st, text, lines = chat_with_tools(base, {'system': 'Be brief.', 'model': 'compat:compat-chat-1',
                                                  'messages': [{'role': 'user', 'content': 'VIEWIMAGE'}],
                                                  'tools': ['view_page']},
                                          lambda t: {'parts': [{'type': 'text', 'text': 'Page 1:'},
                                                               {'type': 'image', 'mediaType': 'image/png', 'data': PNG}]})
        loop = entries()[n0:]
        check(st == 200 and text == 'IMAGE_SEEN' and lines[-1].get('done')
              and any(any(m.get('role') == 'tool' and not (isinstance(m.get('content'), list)
                      and any(p.get('type') == 'image_url' for p in m['content'])) for m in e['messages']) for e in loop)
              and any(any(m.get('role') == 'user' and isinstance(m.get('content'), list)
                      and any(p.get('type') == 'image_url' and p['image_url']['url'] == 'data:image/png;base64,' + PNG
                              for p in m['content']) for m in e['messages']) for e in loop),
              'view_page images go in a role:user message, never inside role:tool', [st, text, loop[-1]['messages'][-2:]])

        n0 = len(entries())
        st, text, lines = chat_with_tools(base, {'system': 'Be brief.', 'model': 'compat:compat-chat-1',
                                                  'messages': [{'role': 'user', 'content': 'SILENTCARD'}],
                                                  'tools': ['suggest_card']},
                                          lambda t: {'parts': [{'type': 'text', 'text': 'ok'}]})
        loop = entries()[n0:]
        check(st == 200 and text == 'The answer.' and 'SECOND_ROUND' not in text and lines[-1].get('done')
              and any(l.get('tool', {}).get('name') == 'suggest_card' for l in lines),
              'a post-text silent tool runs once and does not trigger another round', [st, text, lines])

        st, text, lines = chat(base, {'system': '', 'messages': [{'role': 'user', 'content': 'DROP'}], 'model': 'compat:compat-chat-1'})
        check(st == 200 and lines[-1].get('error'), 'a dropped stream reports an error', lines)
        st, text, lines = chat(base, {'system': '', 'messages': [{'role': 'user', 'content': 'LIMIT'}], 'model': 'compat:compat-chat-1'})
        check(st == 200 and lines[-1].get('error'), 'an SSE error event reports an error', lines)
        st, text, lines = chat(base, {'system': '', 'messages': [{'role': 'user', 'content': 'TRUNCATE'}], 'model': 'compat:compat-chat-1'})
        check(st == 200 and lines[-1].get('done') and lines[-1].get('truncated'), 'finish_reason:length sets truncated', lines)
        st, text, lines = chat(base, {'system': '', 'messages': [{'role': 'user', 'content': 'THINKME'}], 'model': 'compat:compat-chat-1'})
        c_thoughts = ''.join(l['thought'] for l in lines if 'thought' in l)
        check(st == 200 and text == 'Thought answer.' and c_thoughts == 'Weighing options...',
              'reasoning_content deltas relay as thought lines without leaking into answer text', [text, c_thoughts])

        # A reply lasting longer than the 30s connect timeout must not be cut off mid-stream
        st, text, lines = chat(base, {'system': '', 'messages': [{'role': 'user', 'content': 'SLOWSTREAM'}], 'model': 'compat:compat-chat-1'})
        check(st == 200 and 'SLOWSTREAM complete reply' in text and lines[-1].get('done'),
              'a long streaming reply is not cut off by the connect timeout', [st, text[:200], lines[-1:]])

        # Keyless localhost (Ollama / LM Studio): no Authorization header, never inherits the saved key
        keyless = f'http://127.0.0.1:{port}/keyless/v1'
        st, body = req(base, 'PUT', '/api/connections/openai-compat', {'baseUrl': 'https://example.com/v1', 'keyless': True})
        check(st == 400, 'keyless remote endpoints are refused', [st, body])
        st, body = req(base, 'PUT', '/api/connections/openai-compat', {'baseUrl': keyless, 'keyless': True})
        kg = conns()['openai-compat'] if st == 200 else {}
        check(st == 200 and kg.get('on') and kg.get('from') == 'keyless' and kg.get('keyless') is True
              and 'last4' not in kg and not (json.load(open(kf)).get('openaiCompat') or {}).get('key'),
              'keyless localhost works without storing a key', [st, body, kg])
        st, text, lines = chat(base, {'system': '', 'messages': [{'role': 'user', 'content': 'Hello'}], 'model': 'compat:compat-chat-1'})
        check(st == 200 and 'compat reply' in text and entries()[-1]['auth'] is None,
              'keyless chat omits the Authorization header', [st, text, entries()[-1:]])

        # Short compat tokens are accepted and never expose last4
        short_base = f'http://127.0.0.1:{port}/shortkey/v1'
        st, body = req(base, 'PUT', '/api/connections/openai-compat', {'baseUrl': short_base, 'key': 'tok123'})
        sg = conns()['openai-compat'] if st == 200 else {}
        check(st == 200 and sg.get('on') and sg.get('from') == 'app' and 'last4' not in sg and 'tok123' not in body.decode(),
              'short compat tokens connect without exposing last4', [st, sg])
        st, text, lines = chat(base, {'system': '', 'messages': [{'role': 'user', 'content': 'Hello'}], 'model': 'compat:compat-chat-1'})
        check(st == 200 and entries()[-1]['auth'] == 'Bearer tok123', 'short compat token sends Bearer auth', [st, entries()[-1:]])

        # Transient /models 500 is NOT cached for 10 minutes: next lookup recovers immediately
        flaky_base = f'http://127.0.0.1:{port}/flaky/v1'
        st, body = req(base, 'PUT', '/api/connections/openai-compat', {'baseUrl': flaky_base, 'key': KEY})
        check(st == 200, 'flaky endpoint connects when /models succeeds on checkKey', [st, body])
        ids_fail = models()
        ids_rec = models()
        check(ids_fail == [] and 'compat:compat-chat-1' in ids_rec,
              'a transient /models failure is not cached for 10 minutes', [ids_fail, ids_rec])

        # HTTP 200 with truncated JSON or malformed data is NOT cached for 10 minutes either
        broken200_base = f'http://127.0.0.1:{port}/broken200/v1'
        st, body = req(base, 'PUT', '/api/connections/openai-compat', {'baseUrl': broken200_base, 'key': KEY})
        check(st == 200, 'broken200 endpoint connects when checkKey succeeds', [st, body])
        ids_trunc = models()
        ids_bad = models()
        ids_ok = models()
        check(ids_trunc == [] and ids_bad == [] and 'compat:compat-chat-1' in ids_ok,
              'a 200 /models with truncated JSON or non-array data is not cached', [ids_trunc, ids_bad, ids_ok])

        st, body = req(base, 'DELETE', '/api/connections/openai-compat')
        check(st == 200 and not conns()['openai-compat']['on'] and not json.load(open(kf)).get('openaiCompat'),
              'removing the connection clears the single record', [st, body])

        # Adding/renaming/routing/removing a Gemini key must NOT wipe the saved openaiCompat record (including across restart)
        gport = free_port()
        procs.append(subprocess.Popen(['node', os.path.join(FAKES, 'fake-gemini.mjs'), str(gport)], stdout=subprocess.PIPE))
        wait_port(gport)
        kdata = os.path.join(tmp, 'data_keys')
        proc_k, base_k = start({'LLM_PROVIDER': 'claude-code', 'CLAUDE_BIN': '/nonexistent/claude',
                                'DATA_DIR': kdata, 'GEMINI_API_BASE': f'http://127.0.0.1:{gport}/v1beta'})
        procs.append(proc_k)
        st, _ = req(base_k, 'PUT', '/api/connections/openai-compat', {'key': KEY, 'baseUrl': base_url, 'models': 'keep-me'})
        check(st == 200, 'compat saved alongside multi-key store', st)
        st, gbody = req(base_k, 'PUT', '/api/connections/gemini', {'key': 'gemini-test-key-0000000000', 'name': 'G1'})
        gkid = json.loads(gbody)['providers'][-2]['keys'][0]['id'] if st == 200 else ''
        check(st == 200 and conns(base_k)['openai-compat']['on'] and conns(base_k)['openai-compat']['models'] == ['keep-me'],
              'adding a Gemini key preserves openaiCompat', conns(base_k)['openai-compat'])
        st, _ = req(base_k, 'PATCH', '/api/connections/gemini', {'keyId': gkid, 'name': 'G1-renamed', 'active': True})
        check(st == 200 and conns(base_k)['openai-compat']['on'], 'updating a Gemini key preserves openaiCompat', conns(base_k)['openai-compat'])
        st, _ = req(base_k, 'PUT', '/api/prefs', {'routes': {'google': f'gemini:{gkid}'}})
        check(st == 200 and conns(base_k)['openai-compat']['on'], 'switching routes via /api/prefs preserves openaiCompat', conns(base_k)['openai-compat'])
        st, _ = req(base_k, 'DELETE', f'/api/connections/gemini?keyId={gkid}')
        check(st == 200 and conns(base_k)['openai-compat']['on'] and not conns(base_k)['gemini']['on'],
              'removing a Gemini key preserves openaiCompat without resurrecting Gemini', [conns(base_k)['openai-compat'], conns(base_k)['gemini']])
        proc_k.terminate(); proc_k.wait(timeout=5)
        proc_k2, base_k2 = start({'LLM_PROVIDER': 'claude-code', 'CLAUDE_BIN': '/nonexistent/claude',
                                  'DATA_DIR': kdata, 'GEMINI_API_BASE': f'http://127.0.0.1:{gport}/v1beta'})
        procs.append(proc_k2)
        ck2 = conns(base_k2)
        check(ck2['openai-compat']['on'] and ck2['openai-compat']['baseUrl'] == base_url and not ck2['gemini']['on'],
              'openaiCompat survives server restart after Gemini key add/route/remove', ck2)

        # .env overrides both the key and the base URL, and cannot be removed from the app
        proc2, base2 = start({'LLM_PROVIDER': 'openai-compat', 'CLAUDE_BIN': '/nonexistent/claude',
                              'DATA_DIR': os.path.join(tmp, 'data2'), 'OPENAI_COMPAT_API_KEY': KEY,
                              'OPENAI_COMPAT_BASE_URL': base_url})
        procs.append(proc2)
        c2 = conns(base2)['openai-compat']
        check(c2['on'] and c2['from'] == 'env' and c2['last4'] == '0000' and c2['baseUrl'] == base_url and c2['baseUrlFromEnv'] is True,
              'a key and base URL in .env take precedence', c2)
        st, body = req(base2, 'DELETE', '/api/connections/openai-compat')
        check(st == 409, 'a .env key cannot be removed from the app', [st, body])
        st, body = req(base2, 'PUT', '/api/connections/openai-compat', {'key': KEY, 'baseUrl': nomodels})
        check(st == 409, 'a .env key cannot be replaced from the app', [st, body])
        check(json.loads(req(base2, 'GET', '/api/models')[1])['default'] == 'compat:compat-chat-1',
              'the built-in default comes from the configured base URL as an internal ID')
        st, text, lines = chat(base2, {'system': '', 'messages': [{'role': 'user', 'content': 'Hello'}], 'model': 'compat:compat-chat-1'})
        check(st == 200 and 'compat reply' in text, 'a .env key can chat without picking a model family', [st, text, lines])
        check('compat:compat-chat-1' not in json.loads(req(base2, 'GET', '/api/models')[1])['webModels'],
              'compat models are not listed as Web-capable')

        # Split .env settings fail closed instead of pairing with app config or falling back to api.openai.com
        proc3, base3 = start({'LLM_PROVIDER': 'claude-code', 'CLAUDE_BIN': '/nonexistent/claude',
                              'DATA_DIR': os.path.join(tmp, 'data3'), 'OPENAI_COMPAT_BASE_URL': base_url})
        procs.append(proc3)
        c3 = conns(base3)['openai-compat']
        check(not c3['on'] and c3['error'] and 'OPENAI_COMPAT_API_KEY' in c3['error'],
              'an .env base URL without an .env key disables the connection with a clear error', c3)
        proc4, base4 = start({'LLM_PROVIDER': 'claude-code', 'CLAUDE_BIN': '/nonexistent/claude',
                              'DATA_DIR': os.path.join(tmp, 'data4'), 'OPENAI_COMPAT_API_KEY': KEY})
        procs.append(proc4)
        c4 = conns(base4)['openai-compat']
        check(c4['on'] and c4['baseUrl'] == 'https://api.openai.com/v1' and c4['baseUrlFromEnv'] is True,
              'an .env key without an .env base URL uses DEFAULT_BASE, never a saved base URL', c4)
        proc5, base5 = start({'LLM_PROVIDER': 'openai-compat', 'CLAUDE_BIN': '/nonexistent/claude', 'DATA_DIR': os.path.join(tmp, 'data5')})
        procs.append(proc5)
        m5 = json.loads(req(base5, 'GET', '/api/models')[1])
        check(m5['default'] is None and m5['defaultLabel'] is None,
              'LLM_PROVIDER=openai-compat with no reachable models does not fall through to Claude', m5)

        # Mixed providers: compat IDs cannot collide with native ones, and a slow /models lookup must not hide native models
        proc6, base6 = start({'LLM_PROVIDER': 'claude-code', 'CLAUDE_BIN': os.path.join(FAKES, 'fake-claude.mjs'),
                              'DATA_DIR': os.path.join(tmp, 'data6')})
        procs.append(proc6)
        st, body = req(base6, 'PUT', '/api/connections/openai-compat',
                       {'key': KEY, 'baseUrl': base_url, 'models': 'gpt-4o, claude-3-5-sonnet'})
        m6 = json.loads(req(base6, 'GET', '/api/models')[1])
        ids6 = [m[0] for m in m6['models']]
        check(st == 200 and 'claude-opus-5-5' in ids6 and 'compat:gpt-4o' in ids6
              and 'compat:claude-3-5-sonnet' in ids6 and 'gpt-4o' not in ids6 and m6['default'] == 'claude-opus-5-5',
              'compat models named like another provider stay namespaced and do not change the native default', [st, m6])
        n0 = len(entries())
        st, text, lines = chat(base6, {'system': '', 'messages': [{'role': 'user', 'content': 'Hello'}],
                                       'model': 'compat:claude-3-5-sonnet'})
        check(st == 200 and 'compat reply' in text and entries()[-1]['model'] == 'claude-3-5-sonnet'
              and lines[-1]['model'] == 'compat:claude-3-5-sonnet',
              'a compat model named claude-... goes to the compat wire ID, not Claude Code', [st, text, entries()[n0:]])
        n0 = len(entries())
        st, text, lines = chat(base6, {'system': '', 'messages': [{'role': 'user', 'content': 'Hello'}],
                                       'model': 'claude-opus-5-5'})
        check(st == 200 and len(entries()) == n0,
              'a native Claude model still goes to Claude Code, not the compat endpoint', [st, text, lines[-1:]])
        # A starred native model (gpt-4o) whose provider is signed out must NEVER silently migrate to compat:gpt-4o
        with open(os.path.join(tmp, 'data6', 'prefs.json'), 'w') as pf6:
            json.dump({'defaultModel': 'gpt-4o'}, pf6)
        proc6.terminate(); proc6.wait(timeout=5)
        proc6b, base6b = start({'LLM_PROVIDER': 'claude-code', 'CLAUDE_BIN': os.path.join(FAKES, 'fake-claude.mjs'),
                                'DATA_DIR': os.path.join(tmp, 'data6')})
        procs.append(proc6b)
        m6b = json.loads(req(base6b, 'GET', '/api/models')[1])
        prefs6b = json.load(open(os.path.join(tmp, 'data6', 'prefs.json')))
        check(m6b['default'] == 'claude-opus-5-5' and prefs6b.get('defaultModel') == 'gpt-4o',
              'a missing starred native model is not silently migrated to compat:<same-id>', [m6b['default'], prefs6b])

        hang_base = f'http://127.0.0.1:{port}/hang/v1'
        proc7, base7 = start({'LLM_PROVIDER': 'claude-code', 'CLAUDE_BIN': os.path.join(FAKES, 'fake-claude.mjs'),
                              'DATA_DIR': os.path.join(tmp, 'data7'), 'OPENAI_COMPAT_API_KEY': KEY,
                              'OPENAI_COMPAT_BASE_URL': hang_base})
        procs.append(proc7)
        t0 = time.monotonic()
        m7 = json.loads(req(base7, 'GET', '/api/models')[1])
        elapsed = time.monotonic() - t0
        st, text, lines = chat(base7, {'system': '', 'messages': [{'role': 'user', 'content': 'Hello'}],
                                       'model': 'claude-opus-5-5'})
        check('claude-opus-5-5' in [m[0] for m in m7['models']] and elapsed < 15 and st == 200,
              'a hanging compat /models lookup still leaves native models and replies usable', [elapsed, st, m7['default']])

        # Picker/dispatch agreement: with a starred compat model whose initial /models fails 500 while Claude is up,
        # the first send must dispatch to the displayed Claude default (never silently switch to compat if /models recovers).
        data8 = os.path.join(tmp, 'data8'); os.makedirs(data8, exist_ok=True)
        with open(os.path.join(data8, 'prefs.json'), 'w') as pf8:
            json.dump({'defaultModel': 'compat:compat-chat-1'}, pf8)
        claude_log = os.path.join(tmp, 'claude8.log'); open(claude_log, 'w').close()
        flaky_star_base = f'http://127.0.0.1:{port}/flaky-star/v1'
        proc8, base8 = start({'LLM_PROVIDER': 'claude-code', 'CLAUDE_BIN': os.path.join(FAKES, 'fake-claude.mjs'),
                              'DATA_DIR': data8, 'FAKE_LOG': claude_log,
                              'OPENAI_COMPAT_API_KEY': KEY, 'OPENAI_COMPAT_BASE_URL': flaky_star_base})
        procs.append(proc8)
        async def check_picker_dispatch():
            async with async_playwright() as p:
                b = await p.chromium.launch(**launch_args()); errs = []
                ctx = await b.new_context(viewport={'width': 1400, 'height': 850}); pg = await ctx.new_page()
                pg.on('pageerror', lambda e: errs.append(str(e)))
                async def route(r):
                    u = r.request.url
                    for k, v in CDN.items():
                        if u.endswith(k): return await r.fulfill(path=v, content_type='application/javascript', headers=CORS)
                    if 'fonts.g' in u: return await r.fulfill(body='', content_type='text/css')
                    await r.continue_()
                await pg.route('**/*', route); await pg.add_init_script(BOOT_WATCH); await pg.goto(base8 + '/'); await booted(pg)
                await pg.wait_for_function("document.querySelector('#mSel option[value=auto]')?.textContent.includes('Opus')")
                await pg.locator('#webT').click()
                compat_n0 = len(entries())
                ta = pg.locator('.pane[data-tid=main] textarea')
                await ta.fill('Check concrete default dispatch'); await answered(pg, ta.press('Enter')); await saved(pg)
                conv_llm = await pg.evaluate("__digress.conv.llm || null")
                claude_calls = [json.loads(x) for x in open(claude_log).read().splitlines() if x.startswith('{') and '"model"' in x]
                compat_n1 = len(entries())
                m8_after = json.loads(req(base8, 'GET', '/api/models')[1])
                check(conv_llm == ['claude-opus-5-5', 'auto']
                      and claude_calls and claude_calls[-1]['model'] == 'claude-opus-5-5'
                      and compat_n1 == compat_n0
                      and m8_after['default'] == 'compat:compat-chat-1'
                      and not errs,
                      'first send dispatches to the concrete displayed default rather than re-resolving auto on the server',
                      [conv_llm, claude_calls[-1:], compat_n0, compat_n1, m8_after['default'], errs[:2]])
                await b.close()
        asyncio.run(check_picker_dispatch())
    finally:
        for p in procs:
            try: p.terminate()
            except Exception: pass
        shutil.rmtree(tmp, ignore_errors=True)
    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

if __name__ == '__main__':
    main()
