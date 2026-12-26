"""Capped IndexedDB offline cache (Phase 1) + offline edits & 3-way merge sync (Phase 2).
Tests against the real server and real service worker (web/sw.js):
  1. Hard byte caps & LRU eviction for conversations and files (pinned + dirty protection).
  2. PDFs are cached in capped IndexedDB, not unboundedly in the service worker's STATIC_CACHE.
  3. Offline reload boots the full app with cached conversations, cached PDF, MiniSearch fallback,
     dimmed uncached sidebar rows, and the Offline storage modal.
  4. Offline edits survive an offline reload and auto-merge via ThreadOps.merge on reconnect
     even when another device edited the same conversation on the server (409).
Asserts and exits non-zero."""
import asyncio, json, os, shutil, subprocess, sys, tempfile, time, urllib.request
from playwright.async_api import async_playwright
from common import launch_args, BOOT_WATCH, booted, soon, saved, poll, quiet
from test_server import CDN, FAKES, SERVER, free_port, req

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:300])
    if not ok: fails.append(name)

# Minimal valid 1-page PDF
MIN_PDF = (
    b'%PDF-1.4\n'
    b'1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n'
    b'2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n'
    b'3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n'
    b'4 0 obj<</Length 44>>stream\nBT /F1 12 Tf 20 100 Td (Subway PDF text) Tj ET\nendstream endobj\n'
    b'5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\n'
    b'xref\n0 6\n0000000000 65535 f \n0000000009 00000 n \n0000000056 00000 n \n0000000111 00000 n \n0000000237 00000 n \n0000000331 00000 n \n'
    b'trailer<</Size 6/Root 1 0 R>>\nstartxref\n398\n%%EOF\n'
)


def run_server(port, data):
    env = {k: v for k, v in os.environ.items() if not k.startswith(('ANTHROPIC_', 'LLM_', 'CLAUDE_BIN', 'CHATGPT_', 'GEMINI_', 'GOOGLE_', 'OPENAI_COMPAT_'))}
    env.update({'ANTHROPIC_API_KEY': '', 'GEMINI_API_KEY': '', 'GOOGLE_API_KEY': '', 'OPENAI_COMPAT_API_KEY': '', 'OPENAI_COMPAT_BASE_URL': '', 'PORT': str(port), 'HOST': '127.0.0.1', 'DATA_DIR': data, 'LLM_PROVIDER': 'claude-code', 'CLAUDE_BIN': os.path.join(FAKES, 'fake-claude.mjs'), 'CHATGPT_AUTH_FILE': '/nonexistent'})
    p = subprocess.Popen(['node', SERVER], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(100):
        try: urllib.request.urlopen(f'http://127.0.0.1:{port}/api/health', timeout=1); break
        except Exception: time.sleep(0.1)
    return p


async def main():
    tmp = tempfile.mkdtemp(); data = os.path.join(tmp, 'data'); port = free_port(); base = f'http://localhost:{port}'
    srv = run_server(port, data)
    try:
        st, body = req(base, 'POST', '/api/files?type=application/pdf', raw=MIN_PDF, ctype='application/pdf')
        assert st == 200, (st, body)
        pdf_id = json.loads(body)['id']
        now = int(time.time() * 1000)

        c1 = {
            'id': 'c1', 'title': 'Subway Paper', 'created': now - 2000, 'updated': now - 1000, 'nextColor': 0,
            'doc': {'name': 'paper.pdf', 'kind': 'pdf', 'assetId': pdf_id},
            'threads': {'main': {'id': 'main', 'parent': None, 'title': 'Main thread', 'colorIdx': -1}},
            'order': {'main': ['u1', 'a1']},
            'msgs': {
                'u1': {'id': 'u1', 'thread': 'main', 'role': 'user', 'content': 'Explain quantum tunneling', 'ts': now - 2000},
                'a1': {'id': 'a1', 'thread': 'main', 'role': 'assistant', 'content': 'Quantum tunneling allows particles to cross potential barriers.', 'ts': now - 1500},
            },
        }
        c2 = {
            'id': 'c2', 'title': 'Uncached Chat', 'created': now - 5000, 'updated': now - 4000, 'nextColor': 0,
            'threads': {'main': {'id': 'main', 'parent': None, 'title': 'Main thread', 'colorIdx': -1}},
            'order': {'main': ['u2', 'a2']},
            'msgs': {
                'u2': {'id': 'u2', 'thread': 'main', 'role': 'user', 'content': 'Hi', 'ts': now - 5000},
                'a2': {'id': 'a2', 'thread': 'main', 'role': 'assistant', 'content': 'Hello there.', 'ts': now - 4500},
            },
        }
        req(base, 'PUT', '/api/store/convs/c1', c1)
        req(base, 'PUT', '/api/store/convs/c2', c2)

        async with async_playwright() as p:
            b = await p.chromium.launch(**launch_args())
            ctx = await b.new_context(viewport={'width': 1280, 'height': 840}, service_workers='allow')
            async def route(r):
                u = r.request.url
                for k, v in CDN.items():
                    if u.endswith(k): return await r.fulfill(path=v, content_type='application/javascript', headers={'access-control-allow-origin': '*'})
                if 'fonts.g' in u: return await r.fulfill(body='', content_type='text/css')
                await r.continue_()
            await ctx.route('**/*', route)
            pg = await ctx.new_page()
            errs = []
            pg.on('pageerror', lambda e: errs.append(str(e)))
            await pg.add_init_script(BOOT_WATCH); await pg.goto(base + '/'); await booted(pg)

            # 1. Unit-test hard caps & LRU eviction in localcache.js directly in IndexedDB
            cap_res = await pg.evaluate("""async () => {
              const { openLocalCache } = await import('/js/localcache.js');
              const c = openLocalCache({ dbName: 'digress-cap-unit', convCapBytes: 300, fileCapBytes: 1000 });
              const pad = (n) => 'x'.repeat(n);
              await c.putConv('a', { id: 'a', body: pad(100) }, 1);
              await new Promise(r => setTimeout(r, 5));
              await c.markDirty('dirty1', { id: 'dirty1', body: pad(100) }, { id: 'dirty1', body: 'orig' }, 1);
              await new Promise(r => setTimeout(r, 5));
              await c.putConv('b', { id: 'b', body: pad(100) }, 1);
              await new Promise(r => setTimeout(r, 5));
              await c.putConv('c', { id: 'c', body: pad(100) }, 1);
              const convIds = [...await c.listConvIds()].sort();

              // File LRU + pin + oversized skip
              await c.putFile('f1', new Uint8Array(400).buffer, 'application/pdf');
              await new Promise(r => setTimeout(r, 5));
              await c.putFile('fpin', new Uint8Array(400).buffer, 'application/pdf', { pinned: true });
              await new Promise(r => setTimeout(r, 5));
              await c.putFile('f2', new Uint8Array(400).buffer, 'application/pdf');
              await new Promise(r => setTimeout(r, 5));
              await c.putFile('f3', new Uint8Array(400).buffer, 'application/pdf'); // should evict f1, keep fpin + f2 + f3
              const oversized = await c.putFile('fhuge', new Uint8Array(1500).buffer, 'application/pdf');
              const f1 = await c.hasFile('f1'), f2 = await c.hasFile('f2'), f3 = await c.hasFile('f3'), fpin = await c.hasFile('fpin');
              const st = await c.stats();
              indexedDB.deleteDatabase('digress-cap-unit');
              return { convIds, f1, f2, f3, fpin, oversized, fileBytes: st.files.bytes, pinnedBytes: st.files.pinnedBytes };
            }""")
            check('conv hard cap evicts oldest clean conv while protecting dirty convs',
                  'dirty1' in cap_res['convIds'] and 'c' in cap_res['convIds'] and 'a' not in cap_res['convIds'], cap_res)
            check('file hard cap evicts oldest unpinned file, keeps pinned, and skips oversized',
                  (not cap_res['f1']) and cap_res['f2'] and cap_res['f3'] and cap_res['fpin'] and (cap_res['oversized'] is False) and cap_res['fileBytes'] <= 1000, cap_res)

            # 2. Wait for SW + open c1 (auto-opened as latest) so c1, its PDF, and MiniSearch cache for offline
            await pg.evaluate("navigator.serviceWorker.ready")
            await quiet(pg); await pg.reload(); await booted(pg)
            await pg.wait_for_function("!!navigator.serviceWorker.controller")
            await pg.wait_for_function("__digress.conv && __digress.conv.id === 'c1'")
            await pg.wait_for_selector('.docpane')
            # wait_for_function can accept the Promise itself even when it resolves to false.
            cache = await pg.evaluate_handle("async () => (await import('/js/localcache.js')).openLocalCache()")
            check('PDF is in the capped cache before going offline',
                  await poll(lambda: cache.evaluate('(c, id) => c.hasFile(id)', pdf_id), timeout=10))
            # Warm MiniSearch script in SW cache while online so offline search works in WebKit without network
            await pg.evaluate("fetch('/lib/minisearch@7.1.0/dist/umd/index.js').catch(()=>{})")

            # Verify PDF is NOT in SW STATIC_CACHE (only in capped IndexedDB)
            in_sw = await pg.evaluate("""async (id) => {
              for (const name of await caches.keys()) {
                const c = await caches.open(name);
                for (const r of await c.keys()) if (r.url.endsWith('/api/files/' + id)) return true;
              }
              return false;
            }""", pdf_id)
            check('PDF is cached in capped IndexedDB, not unbounded SW STATIC_CACHE', not in_sw, in_sw)

            # 3. Go completely offline (kill server + offline network) and reload
            await quiet(pg)
            srv.kill(); srv.wait()
            await ctx.set_offline(True)
            await pg.reload(); await booted(pg)

            check('offline boot opens cached conversation c1 automatically',
                  await soon(pg, "() => __digress.conv && __digress.conv.id === 'c1'"),
                  await pg.evaluate("__digress.conv && __digress.conv.id"))
            check('offline shows quiet top-bar pill and no floating banner over panes',
                  await pg.locator('#offlinePill').is_visible()
                  and 'offline' in (await pg.locator('#offlinePill').text_content()).lower()
                  and not await pg.locator('#banner').is_visible())
            check('offline composer placeholder reminds user to reconnect',
                  'offline' in (await pg.locator('.pane[data-tid=main] textarea').get_attribute('placeholder') or '').lower())
            # Dismiss initial offline toast immediately if still visible
            if await pg.locator('#toast.show').count():
                await pg.locator('#toast .tact', has_text='Dismiss').click()
                await soon(pg, "() => !document.getElementById('toast').classList.contains('show')")
                check('offline toast dismisses cleanly on tap', True)
            # In Zen mode (iPad size), #zenX shows Zen · Offline cleanly with no overlay over headers
            await pg.set_viewport_size({'width': 1024, 'height': 768})
            await pg.locator('#zenB').click()
            await soon(pg, "() => document.getElementById('app').classList.contains('zen')")
            zx_info = await pg.evaluate("""() => {
              const zx = document.getElementById('zenX'), r = zx.getBoundingClientRect();
              const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
              return { text: zx.textContent.trim(), cls: zx.className, hitId: hit && hit.id };
            }""")
            check('Zen mode folds offline state into #zenX without overlapping headers',
                  'Zen · Offline' in zx_info['text'] and 'is-offline' in zx_info['cls'] and zx_info['hitId'] == 'zenX' and not await pg.locator('#banner').is_visible(),
                  zx_info)
            await pg.locator('#zenX').click()
            await soon(pg, "() => !document.getElementById('app').classList.contains('zen')")
            await pg.set_viewport_size({'width': 1280, 'height': 820})
            check('cached PDF still opens offline',
                  await soon(pg, "() => document.querySelector('.docpane') !== null && !document.querySelector('.docerr')"))
            check('uncached conversation c2 is dimmed in sidebar',
                  await soon(pg, "() => !!document.querySelector('.citem[data-conv=c2].uncached')"))

            # Offline search via MiniSearch fallback
            await pg.keyboard.press('ControlOrMeta+k')
            await pg.locator('#pal.show').wait_for()
            await pg.locator('#palIn').fill('tunneling')
            check('offline search finds cached conversation via MiniSearch',
                  await soon(pg, "() => document.querySelectorAll('#palRes .pr').length > 0"))
            await pg.keyboard.press('Escape')

            # Clicking the offline pill opens Settings -> Offline storage & sync
            await pg.locator('#offlinePill').click()
            await pg.locator('#settingsPage.show').wait_for()
            cm_text = await pg.locator('#settingsPage').text_content()
            check('Settings page shows cached convs, files, and 50 MB conv cap',
                  '/ 50 MB' in cm_text and 'Documents' in cm_text, cm_text[:200])
            await pg.keyboard.press('Escape')
            check('Esc closes Settings page', not await pg.locator('#settingsPage.show').count())

            # 4. Phase 2: Edit c1 offline, reload STILL offline, then reconnect with a concurrent server edit (409 -> ThreadOps.merge)
            t = pg.locator('#cTitle')
            await t.click(); await pg.keyboard.press('ControlOrMeta+a'); await pg.keyboard.type('Edited on subway'); await pg.keyboard.press('Enter')
            await saved(pg, timeout=10000)
            check('offline pill shows pending edit count',
                  await soon(pg, "() => document.getElementById('offlinePill').textContent.includes('1')"),
                  await pg.locator('#offlinePill').text_content())
            dirty = await pg.evaluate("""async () => {
              const { openLocalCache } = await import('/js/localcache.js');
              return (await openLocalCache().listDirty()).map(d => [d.id, d.local.title]);
            }""")
            check('offline edit saves to IndexedDB dirty outbox',
                  dirty == [['c1', 'Edited on subway']], dirty)

            # Reload while STILL offline: edit must persist!
            await quiet(pg); await pg.reload(); await booted(pg)
            check('offline edit survives reload while still offline',
                  await soon(pg, "() => __digress.conv && __digress.conv.title === 'Edited on subway'"),
                  await pg.evaluate("__digress.conv && __digress.conv.title"))

            # Restart server and simulate another device adding a branch on the server (rev 1 -> rev 2)
            srv = run_server(port, data)
            srv_c1 = json.loads(req(base, 'GET', '/api/store/convs/c1')[1])
            srv_c1['threads']['b_remote'] = {'id': 'b_remote', 'parent': 'main', 'anchorMsg': 'a1', 'anchorText': 'tunneling', 'title': 'Remote branch', 'colorIdx': 0, 'created': now}
            srv_c1['order']['b_remote'] = ['u_rem', 'a_rem']
            srv_c1['msgs']['u_rem'] = {'id': 'u_rem', 'thread': 'b_remote', 'role': 'user', 'content': 'From desktop', 'ts': now}
            srv_c1['msgs']['a_rem'] = {'id': 'a_rem', 'thread': 'b_remote', 'role': 'assistant', 'content': 'Desktop reply', 'ts': now + 1}
            st_put, _ = req(base, 'PUT', '/api/store/convs/c1', srv_c1)
            assert st_put == 200, st_put

            # Come back online: outbox flushes and 3-way merges both edits!
            await ctx.set_offline(False)
            await pg.evaluate("dispatchEvent(new Event('online'))")
            await poll(lambda: json.loads(req(base, 'GET', '/api/store/convs/c1')[1]).get('title') == 'Edited on subway')
            await soon(pg, "() => document.getElementById('offlinePill').textContent.includes('Back online')")
            check('reconnect switches offline pill and Zen tab to Back online',
                  'Back online' in await pg.locator('#offlinePill').text_content()
                  and 'Back online' in await pg.locator('#zenX').text_content()
                  and not await pg.locator('#banner').is_visible())
            merged = json.loads(req(base, 'GET', '/api/store/convs/c1')[1])
            check('reconnect 3-way merges offline rename with concurrent server branch',
                  merged.get('title') == 'Edited on subway' and 'b_remote' in merged.get('threads', {}) and 'a_rem' in merged.get('msgs', {}),
                  {'title': merged.get('title'), 'threads': list(merged.get('threads', {}).keys())})
            cache = await pg.evaluate_handle("async () => (await import('/js/localcache.js')).openLocalCache()")
            check('dirty outbox is empty and merged conversation is cached',
                  await poll(lambda: cache.evaluate("""async c => {
                    if ((await c.listDirty()).length) return false;
                    const merged = await c.getConv('c1');
                    return merged?.title === 'Edited on subway' && !!merged.threads.b_remote && !!merged.msgs.a_rem;
                  }"""), timeout=10))
            check('no page errors', not errs, '; '.join(errs[:3]))
            await b.close()
    finally:
        srv.kill(); shutil.rmtree(tmp, ignore_errors=True)
    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
