"""Unit tests for server/xclip.mjs + end-to-end POST /api/fetch-x against the real server."""
import base64, http.server, json, os, subprocess, sys, tempfile, threading
from test_server import start, req

PNG_1X1 = base64.b64decode(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
)

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:400])
    if not ok:
        fails.append(name)


def run_node_unit():
    r = subprocess.run(['node', os.path.join(os.path.dirname(__file__), 'xclip_unit.mjs')], capture_output=True, text=True)
    print(r.stdout + r.stderr)
    check('xclip_unit.mjs passes', r.returncode == 0)


def run_server_integration():
    class FakeUpstream(http.server.BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            base_url = f'http://127.0.0.1:{self.server.server_port}'
            if self.path == '/img/chart.png':
                self.send_response(200)
                self.send_header('Content-Type', 'image/png')
                self.send_header('Content-Length', str(len(PNG_1X1)))
                self.end_headers()
                self.wfile.write(PNG_1X1)
                return
            if self.path == '/fx/alice/status/500001':
                body = json.dumps({
                    'tweet': {
                        'id': '500001',
                        'url': 'https://x.com/alice/status/500001',
                        'text': '1/ Root observation.',
                        'author': {'name': 'Alice', 'screen_name': 'alice'},
                    }
                }).encode()
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.end_headers()
                self.wfile.write(body)
                return
            if self.path == '/fx/alice/status/500002':
                body = json.dumps({
                    'tweet': {
                        'id': '500002',
                        'url': 'https://x.com/alice/status/500002',
                        'text': '2/ Follow-up with chart.',
                        'author': {'name': 'Alice', 'screen_name': 'alice'},
                        'replying_to': 'alice',
                        'replying_to_status': '500001',
                        'media': {'photos': [{'url': f'{base_url}/img/chart.png'}]},
                    }
                }).encode()
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.end_headers()
                self.wfile.write(body)
                return
            self.send_response(404)
            self.end_headers()

    srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), FakeUpstream)
    th = threading.Thread(target=srv.serve_forever, daemon=True)
    th.start()
    fake_base = f'http://127.0.0.1:{srv.server_port}'

    try:
        with tempfile.TemporaryDirectory() as data:
            proc, base = start({'DATA_DIR': data, 'CLAUDE_BIN': '/nonexistent/claude', 'XCLIP_TEST_BASE': fake_base})
            try:
                st, body = req(base, 'POST', '/api/fetch-x', {'url': 'https://x.com/alice/status/500002?s=20'})
                j = json.loads(body) if st == 200 else {}
                check('POST /api/fetch-x returns 200 with thread + single payloads',
                      st == 200 and j.get('thread', {}).get('tweetCount') == 2 and j.get('single', {}).get('tweetCount') == 1,
                      [st, body[:300]])
                check('…includes chronological thread text',
                      '1/ Root observation.' in j.get('thread', {}).get('text', '')
                      and '2/ Follow-up with chart.' in j.get('thread', {}).get('text', ''))
                imgs = j.get('thread', {}).get('images', [])
                check('…downloads and validates PNG image as data URL',
                      len(imgs) == 1 and imgs[0].get('type') == 'image/png' and imgs[0].get('data', '').startswith('data:image/png;base64,'),
                      imgs)

                st_bad, _ = req(base, 'POST', '/api/fetch-x', {'url': 'https://example.com/not-a-tweet'})
                check('POST /api/fetch-x rejects non-X URL with 400', st_bad == 400, st_bad)
            finally:
                proc.terminate()
    finally:
        srv.shutdown()


run_node_unit()
run_server_integration()
print(f'\n{"all passed" if not fails else f"{len(fails)} FAILED: " + ", ".join(fails)}')
sys.exit(1 if fails else 0)
