"""OpenAI Chat Completions as a generic user-configured provider (real server, against tests/fakes/fake-openai-compat.mjs).
  - Connections takes Base URL, extra model names and API key; the key is checked with the service, kept in
    data/keys.json (0600) and never comes back, while the URL and extra models are kept in data/prefs.json.
    .env's OPENAI_COMPAT_BASE_URL / OPENAI_COMPAT_API_KEY override both and are read-only in the app.
  - Chat models come from /v1/models merged with the manually named ones (which also work without a /models
    directory); replies stream with token counts and context window, and document tools run as function calls.
    Requests carry Authorization: Bearer, Digress's own user-agent and a stable x-session-id across tool rounds.
Asserts and exits non-zero."""
import json, os, shutil, stat, subprocess, sys, tempfile, time
sys.path.insert(0, os.path.dirname(__file__))
from test_server import start, req, chat, chat_with_tools, free_port, wait_port, FAKES

fails = []
def check(ok, what, detail=''):
    print(('ok   ' if ok else 'FAIL ') + what, '' if ok else str(detail)[:300])
    if not ok: fails.append(what)

KEY = 'compat-test-key-0000000000'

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
        def entries():
            return [json.loads(l) for l in open(log).read().splitlines() if l.strip()]

        c = conns()
        check('openai-compat' in c and not c['openai-compat']['on'] and c['openai-compat']['from'] is None
              and c['openai-compat']['baseUrl'] == 'https://api.openai.com/v1'
              and c['openai-compat']['baseUrlFromEnv'] is False and c['openai-compat']['models'] == [],
              'Connections lists openai-compat, off to start with the default base URL', c.get('openai-compat'))
        st, body = req(base, 'PUT', '/api/connections/openai-compat', {'key': 'not-a-real-key-but-long-enough', 'baseUrl': base_url})
        check(st == 400 and 'rejected' in json.loads(body)['error'].lower(), 'a key the service rejects is refused', [st, body])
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
              and g.get('baseUrlFromEnv') is False,
              'base URL, extra models and key are all saved from Connections', [st, body, g])
        check(KEY not in body.decode() and KEY not in req(base, 'GET', '/api/connections')[1].decode(),
              'the key never comes back to the page')
        h = json.loads(req(base, 'GET', '/api/health')[1])
        check(h['llm'] and h['provider'] == 'openai-compat' and 'openai-compat' in h['providers'] and h['tools'] and not h['web'],
              'health reports openai-compat with tools and no Web', h)
        kf, pf = os.path.join(data, 'keys.json'), os.path.join(data, 'prefs.json')
        check(os.path.exists(kf) and stat.S_IMODE(os.stat(kf).st_mode) == 0o600 and json.load(open(kf)).get('openai-compat') == KEY
              and json.load(open(pf)).get('openaiCompat') == {'baseUrl': base_url, 'models': ['my-extra-model', 'compat-chat-2']},
              'key is in keys.json (0600) and URL/models are in prefs.json',
              [oct(stat.S_IMODE(os.stat(kf).st_mode)), json.load(open(pf))])

        ids = [m[0] for m in json.loads(req(base, 'GET', '/api/models')[1])['models']]
        check('compat-chat-1' in ids and 'compat-chat-2' in ids and 'my-extra-model' in ids
              and ids.count('compat-chat-2') == 1 and not any(x in ids for x in ('decision', 'embedding', 'dall-e')),
              'fetched chat models are merged with manually named ones, deduped, without special models', ids)

        st, text, lines = chat(base, {'system': 'Be brief.', 'messages': [{'role': 'user', 'content': 'Hello'}],
                                      'model': 'my-extra-model', 'effort': 'high', 'web': False})
        check(st == 200 and 'compat reply effort=high' in text and lines[-1].get('done'), 'a manually named model can chat', [st, text, lines])

        # Update URL/models without re-entering the key
        nomodels = f'http://127.0.0.1:{port}/nomodels/v1'
        st, body = req(base, 'PUT', '/api/connections/openai-compat', {'baseUrl': nomodels, 'models': 'only-manual'})
        g = conns()['openai-compat'] if st == 200 else {}
        ids = [m[0] for m in json.loads(req(base, 'GET', '/api/models')[1])['models']]
        check(st == 200 and g.get('baseUrl') == nomodels and g.get('models') == ['only-manual'] and g.get('last4') == '0000'
              and ids == ['only-manual'],
              'the connection can be updated without re-entering the key, and manual models work without /models', [st, body, ids])
        st, text, lines = chat(base, {'system': '', 'messages': [{'role': 'user', 'content': 'Hello'}], 'model': 'only-manual'})
        check(st == 200 and 'compat reply' in text, 'chat works against an endpoint with no /models directory', [st, text, lines])

        # A hanging /models directory must end "Checking…" with a readable error, not hang forever
        hang = f'http://127.0.0.1:{port}/hang/v1'
        t0 = time.monotonic()
        st, body = req(base, 'PUT', '/api/connections/openai-compat', {'key': KEY, 'baseUrl': hang})
        elapsed = time.monotonic() - t0
        check(st == 400 and '15 seconds' in json.loads(body)['error'] and elapsed < 25,
              'a hanging model directory times out with a readable error', [st, body, round(elapsed, 1)])
        st, body = req(base, 'PUT', '/api/connections/openai-compat', {'baseUrl': hang, 'models': 'manual-fallback'})
        ids = [m[0] for m in json.loads(req(base, 'GET', '/api/models')[1])['models']]
        check(st == 200 and ids == ['manual-fallback'], 'a hanging /models falls back to manually named models', [st, ids])

        # Switch back to the full fake for streaming, tools and error checks
        st, body = req(base, 'PUT', '/api/connections/openai-compat', {'baseUrl': base_url, 'models': ''})
        check(st == 200, 'switching back to a directory-enabled endpoint', [st, body])
        st, text, lines = chat(base, {'system': 'Be brief.', 'messages': [{'role': 'user', 'content': 'Hello'}],
                                      'model': 'compat-chat-1', 'effort': 'high', 'web': False})
        done = lines[-1] if lines else {}
        check(st == 200 and 'compat reply effort=high' in text and done.get('done') and done.get('model') == 'compat-chat-1-2026'
              and done.get('usage', {}).get('ctx') == 1200 and done.get('usage', {}).get('cached') == 1024
              and done.get('usage', {}).get('out') == 20 and done.get('usage', {}).get('rounds') == 1
              and done.get('usage', {}).get('window') == 1000000,
              'text streams with effort and usage', [st, text, lines])
        last = entries()[-1]
        check(last['session'].startswith('ses_') and last['ua'].startswith('digress/'),
              'requests carry bearer auth, own user-agent and a stable session header', last.get('session'))

        st, text, lines = chat(base, {'system': 'Be brief.', 'messages': [{'role': 'user', 'content': 'Hello'}],
                                      'model': 'compat-no-effort', 'effort': 'high', 'web': False})
        check(st == 200 and 'effort=none' in text, 'an effort rejection is retried without effort', [st, text, lines])

        n0 = len(entries())
        st, text, lines = chat_with_tools(base, {'system': 'Be brief.', 'model': 'compat-chat-1', 'effort': 'high',
                                                  'messages': [{'role': 'user', 'content': 'READDOC please'}],
                                                  'tools': True},
                                          lambda t: {'parts': [{'type': 'text', 'text': 'READ: ' + str(t['input'])}]})
        loop = entries()[n0:]
        check(st == 200 and 'DOCREPLY' in text and len(loop) >= 3 and len({e['session'] for e in loop}) == 1,
              'the document tool loop runs through standard function calls', [st, text[:200]])
        check(any(any(m.get('role') == 'tool' for m in e['messages']) for e in loop)
              and any(any(m.get('tool_calls') for m in e['messages']) for e in loop),
              'tool rounds resend assistant tool_calls and role:tool results', [e['messages'][-1] for e in loop])

        st, text, lines = chat_with_tools(base, {'system': 'Be brief.', 'model': 'compat-chat-1',
                                                  'messages': [{'role': 'user', 'content': 'SILENTCARD'}],
                                                  'tools': ['suggest_card']},
                                          lambda t: {'parts': [{'type': 'text', 'text': 'ok'}]})
        check(st == 200 and 'SECOND_ROUND' not in text, 'a post-text silent tool does not trigger another round', [st, text, lines])

        st, text, lines = chat(base, {'system': '', 'messages': [{'role': 'user', 'content': 'DROP'}], 'model': 'compat-chat-1'})
        check(st == 200 and lines[-1].get('error'), 'a dropped stream reports an error', lines)
        st, text, lines = chat(base, {'system': '', 'messages': [{'role': 'user', 'content': 'LIMIT'}], 'model': 'compat-chat-1'})
        check(st == 200 and lines[-1].get('error'), 'an SSE error event reports an error', lines)
        st, text, lines = chat(base, {'system': '', 'messages': [{'role': 'user', 'content': 'TRUNCATE'}], 'model': 'compat-chat-1'})
        check(st == 200 and lines[-1].get('done') and lines[-1].get('truncated'), 'finish_reason:length sets truncated', lines)

        # A reply lasting longer than the 30s connect timeout must not be cut off mid-stream
        st, text, lines = chat(base, {'system': '', 'messages': [{'role': 'user', 'content': 'SLOWSTREAM'}], 'model': 'compat-chat-1'})
        check(st == 200 and 'SLOWSTREAM complete reply' in text and lines[-1].get('done'),
              'a long streaming reply is not cut off by the connect timeout', [st, text[:200], lines[-1:]])

        st, body = req(base, 'DELETE', '/api/connections/openai-compat')
        check(st == 200 and not conns()['openai-compat']['on'], 'removing the key turns it off', [st, body])
        check(not json.load(open(kf)).get('openai-compat') and not json.load(open(pf)).get('openaiCompat'),
              'the key is removed from keys.json and the URL/models from prefs.json')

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
        check(json.loads(req(base2, 'GET', '/api/models')[1])['default'] == 'compat-chat-1',
              'the built-in default comes from the configured base URL')
        st, text, lines = chat(base2, {'system': '', 'messages': [{'role': 'user', 'content': 'Hello'}], 'model': 'compat-chat-1'})
        check(st == 200 and 'compat reply' in text, 'a .env key can chat without picking a model family', [st, text, lines])
    finally:
        for p in procs:
            try: p.terminate()
            except Exception: pass
        shutil.rmtree(tmp, ignore_errors=True)
    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

if __name__ == '__main__':
    main()
