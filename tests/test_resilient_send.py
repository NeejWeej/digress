"""Resilient mobile/background sending against the real server:
- Gzip-compressed PUT /api/store/* requests (and 400/413/415 safety bounds)
- Server-side imageRef resolution on POST /api/chat (no client base64 round-trip)
- Immediate 200 NDJSON + heartbeat ack on createRun and Sending -> Thinking UI transition
- Half-open/hung POST watchdog on visibility resume + Tenacity-style auto-re-POST recovery
- Bounded retry cap (no hot loop), offline parking, and distinct descriptive error copy.

Runs in Chromium by default, and in WebKit when DIGRESS_BROWSER=webkit (tests/webkit/run.sh).
Asserts and exits non-zero."""
import asyncio, base64, gzip, hashlib, http.client, json, os, shutil, sys, tempfile, urllib.error, urllib.request
sys.path.insert(0, os.path.dirname(__file__))
from playwright.async_api import async_playwright
from common import launch_args, soon
from test_server import start, req, FAKES
from sync_common import Env, LAST_MAIN

# Valid minimal 1x1 PNG
PNG_1X1 = base64.b64decode(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
)
PNG_SHA = hashlib.sha256(PNG_1X1).hexdigest()

fails = []
def check(ok, what, detail=''):
    print(('ok   ' if ok else 'FAIL ') + what, '' if ok else str(detail)[:400])
    if not ok: fails.append(what)


def raw_req(base, method, path, body=None, headers=None):
    r = urllib.request.Request(base + path, data=body, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(r, timeout=30) as resp:
            return resp.status, resp.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


def server_contract_checks(base, log_path):
    # 1. /api/health advertises gzipReq and imageRefs
    st, body = req(base, 'GET', '/api/health')
    h = json.loads(body)
    check(st == 200 and h.get('gzipReq') is True and h.get('imageRefs') is True,
          'health advertises gzipReq and imageRefs', h)

    # 2. Gzip-compressed PUT /api/store/convs/:id saves & reads back identically
    big_conv = {
        'id': 'cgztest1',
        'title': 'Gzip test',
        'threads': {'main': {'id': 'main'}},
        'order': {'main': ['q1']},
        'msgs': {'q1': {'id': 'q1', 'role': 'user', 'thread': 'main', 'content': 'hello ' * 2000}},
    }
    gz_body = gzip.compress(json.dumps(big_conv).encode('utf-8'))
    st, b = raw_req(base, 'PUT', '/api/store/convs/cgztest1', gz_body, {
        'content-type': 'application/json',
        'content-encoding': 'gzip',
    })
    check(st == 200 and json.loads(b).get('ok') is True, 'gzip PUT /api/store/convs succeeds', [st, b])
    st2, b2 = req(base, 'GET', '/api/store/convs/cgztest1')
    check(st2 == 200 and json.loads(b2)['msgs']['q1']['content'] == big_conv['msgs']['q1']['content'],
          'gzipped conversation reads back whole')

    # Corrupt gzip -> 400; unsupported encoding -> 415; gzip bomb past 8 MB -> 413
    st_bad, _ = raw_req(base, 'PUT', '/api/store/prompts/badgz', b'not-valid-gzip', {
        'content-type': 'application/json', 'content-encoding': 'gzip',
    })
    check(st_bad == 400, 'corrupt gzip body rejected with 400', st_bad)

    st_enc, _ = raw_req(base, 'PUT', '/api/store/prompts/badenc', b'{}', {
        'content-type': 'application/json', 'content-encoding': 'br',
    })
    check(st_enc == 415, 'unsupported content-encoding rejected with 415', st_enc)

    bomb = gzip.compress((b'a' * (9 * 1024 * 1024)))
    st_bomb, _ = raw_req(base, 'PUT', '/api/store/prompts/bomb', bomb, {
        'content-type': 'application/json', 'content-encoding': 'gzip',
    })
    check(st_bomb == 413, 'gzip bomb expanding past uncompressed limit rejected with 413', st_bomb)

    # 3. Server-side imageRef resolution on POST /api/chat
    st_up, b_up = req(base, 'POST', '/api/files?type=image/png', raw=PNG_1X1, ctype='image/png')
    asset_id = json.loads(b_up)['id']
    check(st_up == 200 and len(asset_id) == 32, 'uploaded PNG file for imageRef test', [st_up, b_up])

    lines_before = len(open(log_path).read().splitlines()) if os.path.exists(log_path) else 0
    st_chat, b_chat = req(base, 'POST', '/api/chat', {
        'messages': [{
            'role': 'user',
            'content': [
                {'type': 'text', 'text': 'Describe this PNG'},
                {'type': 'imageRef', 'asset': asset_id, 'mediaType': 'image/png'},
            ],
        }],
    })
    nd = [json.loads(l) for l in b_chat.decode().splitlines() if l.strip()]
    check(st_chat == 200 and nd and nd[0] == {'hb': 1} and any(l.get('done') for l in nd),
          'POST /api/chat with imageRef immediately emits {hb:1} and completes', [st_chat, nd[:2], nd[-1:]])
    log_entries = [json.loads(l) for l in open(log_path).read().splitlines()[lines_before:] if l.startswith('{')]
    img_blocks = [blk for blk in (log_entries[-1].get('blocks') or []) if 'image' in blk] if log_entries else []
    check(len(img_blocks) == 1 and img_blocks[0]['image'] == 'image/png' and img_blocks[0]['sha256'] == PNG_SHA,
          'model received exact PNG bytes resolved from data/files/', img_blocks)

    # Invalid / missing / assistant imageRef rejected with 400
    st_inv, _ = req(base, 'POST', '/api/chat', {
        'messages': [{'role': 'user', 'content': [{'type': 'imageRef', 'asset': '../etc/passwd'}]}],
    })
    check(st_inv == 400, 'path-traversal imageRef rejected with 400', st_inv)

    st_miss, _ = req(base, 'POST', '/api/chat', {
        'messages': [{'role': 'user', 'content': [{'type': 'imageRef', 'asset': 'a' * 32, 'mediaType': 'image/png'}]}],
    })
    check(st_miss == 400, 'missing imageRef asset rejected with 400', st_miss)

    st_asst, _ = req(base, 'POST', '/api/chat', {
        'messages': [
            {'role': 'user', 'content': 'hi'},
            {'role': 'assistant', 'content': [{'type': 'imageRef', 'asset': asset_id, 'mediaType': 'image/png'}]},
        ],
    })
    check(st_asst == 400, 'assistant imageRef rejected with 400', st_asst)

    # 4. Immediate 200 + {hb:1} before slow provider writes first text
    c = http.client.HTTPConnection(base.split('//')[1], timeout=15)
    c.request('POST', '/api/chat', json.dumps({'chat': 'e' * 32, 'messages': [{'role': 'user', 'content': 'SLOWISH'}]}), {'content-type': 'application/json'})
    r = c.getresponse()
    first_line = json.loads(r.readline())
    c.close()
    req(base, 'POST', '/api/chat/stop', {'chat': 'e' * 32})
    check(r.status == 200 and first_line == {'hb': 1}, 'POST /api/chat flushes 200 + {hb:1} ack immediately', [r.status, first_line])


async def browser_checks(base, data, log):
    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())
        s = Env(b, base); s.log = log
        A = await s.device()

        # 1. Browser uses imageRef (not base64) when sending an attached image, and gzip-compresses large saves
        gzip_puts = []
        def on_req(r):
            if r.method == 'PUT' and '/api/store/convs/' in r.url:
                if (r.headers.get('content-encoding') or '').lower() == 'gzip':
                    gzip_puts.append(r.url)
        A.on('request', on_req)
        await A.evaluate("""()=>{
          const orig = window.fetch.bind(window);
          window.__origFetch = orig;
          window.__seenChatBodies = [];
          window.fetch = async (url, opt) => {
            const u = String(url);
            if (opt && opt.method === 'POST' && u.endsWith('api/chat') && typeof opt.body === 'string') {
              try { window.__seenChatBodies.push(JSON.parse(opt.body)); } catch (_) {}
            }
            return orig(url, opt);
          };
        }""")
        # Attach a real PNG via composer paste + send a >4KB question to also exercise gzip save
        png_b64 = base64.b64encode(PNG_1X1).decode('ascii')
        await A.evaluate("""(b64)=>{
          const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
          const dt = new DataTransfer();
          dt.items.add(new File([bytes], 'sample.png', { type: 'image/png' }));
          const ta = document.querySelector('.pane[data-tid="main"] textarea');
          ta.focus();
          ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
        }""", png_b64)
        await soon(A, "()=>document.querySelectorAll('.pane[data-tid=main] .cimgs .cimg').length===1")
        big_q = 'Look at this image. ' + ('padding ' * 650)
        await s.ask(A, big_q)
        obs = await A.evaluate("()=>({bodies:window.__seenChatBodies})")
        chat_parts = []
        for body in obs['bodies']:
            for m in body.get('messages') or []:
                if isinstance(m.get('content'), list):
                    chat_parts.extend(m['content'])
        has_ref = any(pt.get('type') == 'imageRef' and len(pt.get('asset', '')) == 32 for pt in chat_parts)
        has_b64 = any(pt.get('type') == 'image' and 'data' in pt for pt in chat_parts)
        check(has_ref and not has_b64, 'browser sends lightweight imageRef instead of base64 data to server', chat_parts)
        check(len(gzip_puts) >= 1, 'browser gzip-compresses large conversation PUT saves', len(gzip_puts))

        # 2. Sending... UI while POST /api/chat is awaiting response headers, flipping to Thinking... on 200
        await A.evaluate("""()=>{
          const orig = window.__origFetch;
          window.__releasePost = null;
          window.fetch = async (url, opt) => {
            const u = String(url);
            if (opt && opt.method === 'POST' && u.endsWith('api/chat') && !window.__heldOnce) {
              window.__heldOnce = true;
              await new Promise((resolve, reject) => {
                window.__releasePost = resolve;
                if (opt.signal) opt.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
              });
            }
            return orig(url, opt);
          };
        }""")
        await s.ask(A, 'SLOWISH check sending state', wait=False)
        await soon(A, "()=>!!window.__releasePost", timeout=6000)
        saw_sending = await soon(A, """()=>{
          const el = document.querySelector('.pane[data-tid=main] .msg.assistant:last-of-type .body');
          return !!(el && /Sending/i.test(el.innerText) && !/Thinking/i.test(el.innerText));
        }""", timeout=6000)
        check(saw_sending, 'shows "Sending…" (not "Thinking…") while POST /api/chat awaits server ack')
        await A.evaluate("window.__releasePost()")
        saw_thinking = await soon(A, """()=>{
          const el = document.querySelector('.pane[data-tid=main] .msg.assistant:last-of-type .body');
          return !!(el && !/Sending/i.test(el.innerText));
        }""", timeout=6000)
        check(saw_thinking, 'clears "Sending…" as soon as server acknowledges POST /api/chat')
        await s.idle(A)
        await A.evaluate("window.fetch = window.__origFetch")

        # 3. Half-open hung POST aborted on foreground resume + Tenacity auto-re-POST recovers transparently
        await A.evaluate("""()=>{
          const orig = window.__origFetch;
          window.__postCount = 0;
          window.__firstPostAborted = false;
          window.__postRunIds = [];
          window.fetch = async (url, opt) => {
            const u = String(url);
            if (opt && opt.method === 'POST' && u.endsWith('api/chat')) {
              window.__postCount++;
              try { window.__postRunIds.push(JSON.parse(opt.body).chat); } catch (_) {}
              if (window.__postCount === 1) {
                // Simulate a half-open mobile socket that hangs until the watchdog aborts it
                return await new Promise((_, reject) => {
                  const sig = opt && opt.signal;
                  const onAbort = () => { window.__firstPostAborted = true; reject(new DOMException('Aborted', 'AbortError')); };
                  if (sig && sig.aborted) onAbort();
                  else if (sig) sig.addEventListener('abort', onAbort, { once: true });
                });
              }
            }
            return orig(url, opt);
          };
        }""")
        # Use a fast visibility-return simulation: shift Date.now() forward 8s before firing visibilitychange=visible
        await s.ask(A, 'Recover hung mobile POST automatically', wait=False)
        await soon(A, "()=>window.__postCount===1", timeout=6000)
        await A.evaluate("""()=>{
          const realNow = Date.now.bind(Date);
          Date.now = () => realNow() + 8000;
          try {
            Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
            document.dispatchEvent(new Event('visibilitychange'));
          } finally {
            Date.now = realNow;
            delete document.visibilityState;
          }
        }""")
        await s.idle(A)
        rec = await A.evaluate(f"(()=>({{aborted:window.__firstPostAborted, count:window.__postCount, ids:window.__postRunIds, m:{LAST_MAIN}}}))()")
        await A.evaluate("window.fetch = window.__origFetch")
        check(rec['aborted'] and rec['count'] == 2 and len(set(rec['ids'])) == 1
              and not rec['m'].get('error') and bool((rec['m'].get('content') or '').strip()),
              'hung POST aborts on foreground resume and auto-re-POSTs with the same run ID to succeed', rec)

        # 4. Bounded Tenacity cap (at most 3 POST attempts, no hot loop) + clear unsent error message
        await A.evaluate("""()=>{
          const orig = window.__origFetch;
          window.__blockedPosts = 0;
          window.fetch = async (url, opt) => {
            const u = String(url);
            if (opt && opt.method === 'POST' && u.endsWith('api/chat')) {
              window.__blockedPosts++;
              throw new TypeError('Failed to fetch');
            }
            if (u.includes('api/chat/run/')) {
              return new Response(JSON.stringify({ error: 'Not found' }), {
                status: 404, headers: { 'content-type': 'application/json' },
              });
            }
            return orig(url, opt);
          };
        }""")
        await s.ask(A, 'Permanently unreachable POST', wait=False)
        done_err = await soon(A, f"()=>{{const m={LAST_MAIN};return !m.pending && !!m.error}}", timeout=15000)
        unsent = await A.evaluate(f"(()=>({{posts:window.__blockedPosts, err:({LAST_MAIN}).error||''}}))()")
        await A.evaluate("window.fetch = window.__origFetch")
        check(done_err and unsent['posts'] == 3 and 'nothing was generated' in unsent['err'].lower(),
              'caps undelivered POST retries at 3 attempts and explains nothing was generated', unsent)

        # 5. Offline parks cleanly (zero reconnect polls while offline)
        await A.evaluate("""()=>{
          const orig = window.__origFetch;
          window.__offlineProbes = 0;
          window.__countingOffline = false;
          window.fetch = async (url, opt) => {
            const u = String(url);
            if (window.__countingOffline && (u.includes('api/chat/run/') || (opt && opt.method === 'POST' && u.endsWith('api/chat')))) {
              window.__offlineProbes++;
            }
            return orig(url, opt);
          };
        }""")
        await s.ask(A, 'SLOWISH park while offline', wait=False)
        await soon(A, f"()=>({LAST_MAIN}).content.includes('tick')", timeout=8000)
        await A.context.set_offline(True)
        await A.evaluate("window.dispatchEvent(new Event('offline'))")
        await soon(A, """()=>{
          const el = document.querySelector('.pane[data-tid=main] .msg.assistant:last-of-type .body');
          return !!(el && /Waiting for connection/i.test(el.innerText));
        }""", timeout=6000)
        await A.evaluate("window.__offlineProbes = 0; window.__countingOffline = true;")
        await asyncio.sleep(1.5)  # deliberate: confirm zero polls fire while parked offline
        probes_offline = await A.evaluate("(()=>{window.__countingOffline=false;return window.__offlineProbes})()")
        await A.context.set_offline(False)
        await A.evaluate("window.dispatchEvent(new Event('online'))")
        await s.idle(A)
        await A.evaluate("window.fetch = window.__origFetch")
        check(probes_offline == 0, 'zero chat/run polls while offline (parked on online event)', probes_offline)

        # 6. Accepted run later lost (server restart -> 404 with empty SQLite) does NOT auto-re-POST and gives distinct message
        await A.evaluate("""()=>{
          const orig = window.__origFetch;
          window.__lostPosts = 0;
          window.fetch = async (url, opt) => {
            const u = String(url);
            if (opt && opt.method === 'POST' && u.endsWith('api/chat')) {
              window.__lostPosts++;
              // Return 200 + {hb:1} then drop the stream (simulating server accepted run then restarted)
              const enc = new TextEncoder();
              return new Response(new ReadableStream({
                start(c) { c.enqueue(enc.encode('{"hb":1}\\n')); c.close(); }
              }), { status: 200, headers: { 'content-type': 'application/x-ndjson' } });
            }
            if (u.includes('api/chat/run/')) {
              return new Response(JSON.stringify({ error: 'Not found' }), {
                status: 404, headers: { 'content-type': 'application/json' },
              });
            }
            return orig(url, opt);
          };
        }""")
        await s.ask(A, 'Server restarted after accepting run', wait=False)
        done_lost = await soon(A, f"()=>{{const m={LAST_MAIN};return !m.pending && !!m.error}}", timeout=10000)
        lost_info = await A.evaluate(f"(()=>({{posts:window.__lostPosts, err:({LAST_MAIN}).error||''}}))()")
        await A.evaluate("window.fetch = window.__origFetch")
        check(done_lost and lost_info['posts'] == 1 and 'lost this reply' in lost_info['err'].lower(),
              'accepted run that vanishes on server does not auto-re-POST and shows distinct lost-reply error', lost_info)

        check(not s.errs, 'no page errors', s.errs)
        await b.close()


async def main():
    tmp = tempfile.mkdtemp()
    data = os.path.join(tmp, 'data')
    log = os.path.join(tmp, 'claude.log')
    proc, base = start({
        'LLM_PROVIDER': 'claude-code',
        'CLAUDE_BIN': os.path.join(FAKES, 'fake-claude.mjs'),
        'DATA_DIR': data,
        'FAKE_LOG': log,
        'RUN_DETACH_MS': '15000',
        'RUN_KEEP_MS': '10000',
        'RUN_SAVE_GRACE_MS': '200',
        'RUN_HEARTBEAT_MS': '500',
    })
    try:
        server_contract_checks(base, log)
        await browser_checks(base, data, log)
    finally:
        proc.terminate()
        shutil.rmtree(tmp, ignore_errors=True)
    if fails:
        print(f'\n{len(fails)} FAILED: {fails}')
        sys.exit(1)
    print('\nall passed')


asyncio.run(main())
