"""The interactive diagrams' engine against the real server (tests/test_widgets.py covers the widgets themselves, with
the in-page fake server): GET /widget-frame.html carries the frame's policy as a header (taken from the page's own meta
tag), no connections and framed only by Digress, and a widget in a saved conversation starts through that frame under
the server's real headers. Asserts and exits non-zero."""
import asyncio, json, os, re, sys, tempfile, urllib.request
from playwright.async_api import async_playwright
from common import BOOT_WATCH, OUT, launch_args, REPO
from test_server import start, req

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:400])
    if not ok: fails.append(name)

WIDGET = "function init(){ return {n:0}; }\nfunction view(s){ return '<button data-click=\"n\">clicked '+s.n+'</button>'; }\nfunction update(s,e){ s.n++; }\n"
CONV = {'id': 'cFrame', 'title': 'Frame', 'created': 1, 'updated': 2, 'nextColor': 0,
        'threads': {'main': {'id': 'main', 'parent': None, 'title': 'Main thread', 'colorIdx': -1}},
        'order': {'main': ['u1', 'a1']},
        'msgs': {'u1': {'id': 'u1', 'thread': 'main', 'role': 'user', 'content': 'q', 'ver': 0},
                 'a1': {'id': 'a1', 'thread': 'main', 'role': 'assistant', 'ver': 0, 'content': 'Try it:\n\n```widget\n' + WIDGET + '```\n'}},
        'ui': {'open': ['main'], 'collapsed': [], 'layout': 'cols', 'view': 'panes', 'sizes': {}}}


async def main():
    data = tempfile.mkdtemp()
    proc, base = start({'DATA_DIR': data})
    try:
        meta = re.search(r'http-equiv="Content-Security-Policy" content="([^"]+)"', open(os.path.join(REPO, 'web', 'widget-frame.html')).read()).group(1)
        with urllib.request.urlopen(base + '/widget-frame.html') as r:
            csp, xfo, body = r.headers.get('content-security-policy') or '', r.headers.get('x-frame-options'), r.read().decode()
        check('GET /widget-frame.html sends the frame’s own policy (its meta tag) as a header', csp.startswith(meta) and '<script>' in body, csp)
        check('…which allows no connections and lets only Digress frame it', "connect-src 'none'" in csp and "default-src 'none'" in csp and "frame-ancestors 'self'" in csp and xfo == 'SAMEORIGIN', [csp, xfo])
        # its one script is inline, allowed by its exact hash: the hash in the policy must be the script's
        import base64, hashlib
        from html.parser import HTMLParser
        class Scripts(HTMLParser):
            def __init__(self): super().__init__(); self.on = False; self.out = []
            def handle_starttag(self, t, a):
                if t == 'script': self.on = True; self.out.append('')
            def handle_endtag(self, t):
                if t == 'script': self.on = False
            def handle_data(self, d):
                if self.on: self.out[-1] += d
        p_html = Scripts(); p_html.feed(open(os.path.join(REPO, 'web', 'widget-frame.html'), encoding='utf-8').read())
        scripts = p_html.out
        want = "'sha256-" + base64.b64encode(hashlib.sha256(scripts[0].encode()).digest()).decode() + "'" if len(scripts) == 1 else None
        check('…its one inline script is allowed by its exact hash, and nothing else is (no script-src \'self\')', want and want in meta and "'self'" not in meta.split('script-src', 1)[1].split(';')[0], [want, meta])

        st, _ = req(base, 'PUT', '/api/store/convs/cFrame', CONV)
        check('(set up: a saved conversation with a widget)', st == 200, st)
        async with async_playwright() as p:
            b = await p.chromium.launch(**launch_args())
            pg = await b.new_page(viewport={'width': 1200, 'height': 800})
            errs, csp_errs = [], []
            pg.on('pageerror', lambda e: errs.append(str(e)))
            pg.on('console', lambda m: csp_errs.append(m.text) if m.type == 'error' and 'Content Security Policy' in m.text else None)
            await pg.add_init_script(BOOT_WATCH)
            await pg.goto(base + '/#c=cFrame')
            await pg.wait_for_function("(()=>{const b=document.querySelector('.wg-box');return b&&!b.classList.contains('wg-wait')})()", timeout=30000)
            box = pg.locator('.wg-box')
            check('a widget starts through the sandboxed frame under the server’s real headers', not await box.evaluate("b=>b.classList.contains('wg-bad')"), await box.evaluate("b=>b.dataset.err||''"))
            await box.locator('button[data-click=n]').click()
            await pg.wait_for_function("/clicked 1/.test(document.querySelector('.wg-box button[data-click=n]').textContent)", timeout=10000)
            check('…and answers', True)
            check('…with no policy errors and no page errors', not csp_errs and not errs, csp_errs[:2] + errs[:2])
            await pg.screenshot(path=OUT + '/widget_frame.png')
            await b.close()
    finally:
        proc.kill()
    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
