"""Server update toast ("Update ready · Reload") fires once, not twice.

With DEV=1 and the real service worker (web/sw.js), a server update notifies open tabs via
EventSource (/__dev/events) before the browser checks /sw.js. Previously, clicking Reload
reloaded the stale cacheFirst build from the old worker, which then triggered a background
SW update and a second "Update ready" toast right after reload. Here a local proxy over the
real DEV=1 server bumps the page + SW build hash across a server restart and checks that one
Reload lands on the new build with no follow-up toast. Asserts and exits non-zero."""
import asyncio, http.client, http.server, os, re, shutil, subprocess, sys, tempfile, threading, time, urllib.request
from playwright.async_api import async_playwright
from common import launch_args, BOOT_WATCH, booted, soon, quiet
from test_server import CDN, FAKES, SERVER, free_port

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else detail)
    if not ok: fails.append(name)


def run_dev_server(port, data):
    env = {k: v for k, v in os.environ.items() if not k.startswith(('ANTHROPIC_', 'LLM_', 'CLAUDE_BIN', 'CHATGPT_', 'GEMINI_', 'GOOGLE_', 'OPENAI_COMPAT_'))}
    env.update({
        'DEV': '1',
        'ANTHROPIC_API_KEY': '', 'GEMINI_API_KEY': '', 'GOOGLE_API_KEY': '',
        'OPENAI_COMPAT_API_KEY': '', 'OPENAI_COMPAT_BASE_URL': '',
        'PORT': str(port), 'HOST': '127.0.0.1', 'DATA_DIR': data,
        'LLM_PROVIDER': 'claude-code', 'CLAUDE_BIN': os.path.join(FAKES, 'fake-claude.mjs'),
        'CHATGPT_AUTH_FILE': '/nonexistent',
    })
    p = subprocess.Popen(['node', SERVER], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(100):
        try:
            urllib.request.urlopen(f'http://127.0.0.1:{port}/api/health', timeout=1)
            break
        except Exception:
            time.sleep(0.05)
    return p


def make_proxy(backend_port, state):
    class ProxyHandler(http.server.BaseHTTPRequestHandler):
        protocol_version = 'HTTP/1.1'
        def log_message(self, *a): pass
        def _forward(self, method):
            path = self.path
            clen = int(self.headers.get('content-length') or 0)
            body = self.rfile.read(clen) if clen else None
            hdrs = {}
            for k, v in self.headers.items():
                lk = k.lower()
                if lk in ('host', 'accept-encoding', 'connection', 'keep-alive', 'transfer-encoding'):
                    continue
                if lk == 'origin':
                    v = f'http://127.0.0.1:{backend_port}'
                elif lk == 'referer':
                    v = re.sub(r'^http://[^/]+', f'http://127.0.0.1:{backend_port}', v)
                hdrs[k] = v
            hdrs['Host'] = f'127.0.0.1:{backend_port}'
            hdrs['Accept-Encoding'] = 'identity'

            # Handle ETag for rewritten /sw.js directly
            if method == 'GET' and path.split('?')[0] == '/sw.js':
                etag = f'W/"sw-{state["build"]}"'
                if self.headers.get('if-none-match') == etag:
                    self.send_response(304)
                    self.send_header('etag', etag)
                    self.send_header('cache-control', 'no-cache')
                    self.send_header('content-length', '0')
                    self.end_headers()
                    return
                hdrs.pop('If-None-Match', None)
                hdrs.pop('if-none-match', None)

            if method == 'GET' and path.split('?')[0] in ('/', '/index.html'):
                hdrs.pop('If-None-Match', None)
                hdrs.pop('if-none-match', None)

            try:
                conn = http.client.HTTPConnection('127.0.0.1', backend_port, timeout=30)
                conn.request(method, path, body=body, headers=hdrs)
                resp = conn.getresponse()
            except Exception:
                self.send_response(502)
                self.send_header('content-length', '0')
                self.end_headers()
                return

            ctype = resp.getheader('content-type', '')
            if 'text/event-stream' in ctype:
                self.send_response(resp.status)
                self.send_header('Content-Type', 'text/event-stream')
                self.send_header('Cache-Control', 'no-store')
                self.send_header('Connection', 'close')
                self.end_headers()
                try:
                    while True:
                        chunk = resp.read1(1024)
                        if not chunk:
                            break
                        self.wfile.write(chunk)
                        self.wfile.flush()
                except Exception:
                    pass
                finally:
                    conn.close()
                    self.close_connection = True
                return

            raw = resp.read()
            allowed = {'content-type', 'cache-control', 'etag', 'x-content-type-options', 'content-security-policy', 'x-frame-options'}
            resp_hdrs = [
                (k, v.replace('\r', '').replace('\n', ''))
                for k, v in resp.getheaders()
                if k.lower() in allowed
            ]
            conn.close()

            clean_path = path.split('?')[0]
            if method == 'GET' and resp.status == 200 and clean_path in ('/', '/index.html'):
                txt = raw.decode('utf-8')
                txt = txt.replace('<head>', f'<head><meta name="app-ver" content="{state["ver"]}">', 1)
                raw = txt.encode('utf-8')
                resp_hdrs = [(k, v) for k, v in resp_hdrs if k.lower() != 'etag']
            elif method == 'GET' and resp.status == 200 and clean_path == '/sw.js':
                txt = raw.decode('utf-8')
                txt = re.sub(r'const BUILD = "[^"]+";', f'const BUILD = "{state["build"]}";', txt, count=1)
                raw = txt.encode('utf-8')
                resp_hdrs = [(k, v) for k, v in resp_hdrs if k.lower() != 'etag']
                resp_hdrs.append(('etag', f'W/"sw-{state["build"]}"'))

            self.send_response(resp.status)
            for k, v in resp_hdrs:
                self.send_header(k.replace('\r', '').replace('\n', ''), v.replace('\r', '').replace('\n', ''))
            self.send_header('Content-Length', str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self): self._forward('GET')
        def do_POST(self): self._forward('POST')
        def do_PUT(self): self._forward('PUT')
        def do_DELETE(self): self._forward('DELETE')
        def do_HEAD(self): self._forward('HEAD')

    return ProxyHandler


async def main():
    tmp = tempfile.mkdtemp()
    data = os.path.join(tmp, 'data')
    backend_port = free_port()
    proxy_port = free_port()
    state = {'ver': 'v1', 'build': 'aaaaaaaa1111'}
    srv = run_dev_server(backend_port, data)
    proxy = http.server.ThreadingHTTPServer(('127.0.0.1', proxy_port), make_proxy(backend_port, state))
    threading.Thread(target=proxy.serve_forever, daemon=True).start()
    base = f'http://localhost:{proxy_port}'
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(**launch_args())
            ctx = await b.new_context(viewport={'width': 1200, 'height': 800}, service_workers='allow')
            async def route(r):
                u = r.request.url
                for k, v in CDN.items():
                    if u.endswith(k):
                        return await r.fulfill(path=v, content_type='application/javascript', headers={'access-control-allow-origin': '*'})
                if 'fonts.g' in u:
                    return await r.fulfill(body='', content_type='text/css')
                await r.continue_()
            await ctx.route('**/*', route)
            pg = await ctx.new_page()
            errs = []
            pg.on('pageerror', lambda e: errs.append(str(e)))
            await pg.add_init_script(BOOT_WATCH)

            await pg.goto(base + '/'); await booted(pg)
            await pg.evaluate("navigator.serviceWorker.ready")
            await quiet(pg)
            await pg.reload(); await booted(pg)
            check('page is controlled by service worker on v1',
                  await pg.evaluate("!!navigator.serviceWorker.controller && document.querySelector('meta[name=app-ver]')?.content === 'v1'"))

            # 1. Server updates to v2 and restarts (DEV=1 EventSource reconnects with a new BOOT)
            state['ver'] = 'v2'
            state['build'] = 'bbbbbbbb2222'
            srv.terminate(); srv.wait(timeout=5)
            srv = run_dev_server(backend_port, data)

            await soon(pg, "() => document.querySelector('#toast.show')?.textContent?.includes('Update ready')", timeout=15000)
            caches_before_reload = await pg.evaluate("caches.keys()")
            check('Update ready toast appears after server restart with new SW already cached',
                  'digress-app-bbbbbbbb2222' in caches_before_reload, caches_before_reload)

            # Click Reload in the toast -> single reload must land directly on v2
            await quiet(pg)
            async with pg.expect_navigation(timeout=15000):
                await pg.locator('#toast button', has_text='Reload').click()
            await booted(pg)
            ver_after_reload = await pg.evaluate("document.querySelector('meta[name=app-ver]')?.content")
            check('single Reload click immediately loads v2', ver_after_reload == 'v2', ver_after_reload)

            # Wait briefly to verify no second "Update ready" toast appears after reload
            await pg.wait_for_timeout(1500)   # deliberate: verify no delayed toast shows
            toast_again = await pg.evaluate("!!(document.querySelector('#toast.show')?.textContent?.includes('Update ready'))")
            check('no second Update ready toast pops up after reloading', not toast_again)

            # 2. If a newer build (v3) lands while the Reload toast is already open (before clicking Reload),
            # reloadSafe still syncs the latest SW before reloading so one click lands directly on v3.
            await pg.evaluate("window.__digressUpdateToast()")
            await soon(pg, "() => document.querySelector('#toast.show')?.textContent?.includes('Update ready')", timeout=10000)
            state['ver'] = 'v3'
            state['build'] = 'cccccccc3333'
            await quiet(pg)
            async with pg.expect_navigation(timeout=15000):
                await pg.locator('#toast button', has_text='Reload').click()
            await booted(pg)
            ver_v3 = await pg.evaluate("document.querySelector('meta[name=app-ver]')?.content")
            check('Reload pulls a build that arrived while the toast was open', ver_v3 == 'v3', ver_v3)
            await pg.wait_for_timeout(1500)   # deliberate: verify no delayed toast shows
            toast_v3 = await pg.evaluate("!!(document.querySelector('#toast.show')?.textContent?.includes('Update ready'))")
            check('no follow-up toast after landing on v3', not toast_v3)

            check('no page errors', not errs, errs[:3])
            await b.close()
    finally:
        proxy.shutdown()
        if srv.poll() is None:
            srv.terminate()
            try: srv.wait(timeout=5)
            except Exception: srv.kill()
        shutil.rmtree(tmp, ignore_errors=True)

    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
