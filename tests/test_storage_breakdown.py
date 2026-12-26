"""Settings storage breakdown: server storage (synced, link-only) and local offline cache inspection & eviction.
  - GET /api/storage totals conversations and files without double-counting shared PDFs.
  - Settings shows synced server storage sorted largest-first (Conversations and Documents & files tabs),
    with Shared / Trashed / Cached pills and link-only open / new-tab actions (no server delete buttons).
  - Clicking a title opens the conversation in the current tab (closing Settings); clicking the new-tab button
    opens #c=<id> in a new tab while leaving Settings open.
  - Local cache breakdown ("What's cached on this device") lets you remove individual cached files or clean
    conversations from IndexedDB without touching server data, while refusing to evict unsynced (dirty) convs.
Asserts and exits non-zero."""
import asyncio, json, os, shutil, subprocess, sys, tempfile, time, urllib.request
from playwright.async_api import async_playwright
from common import launch_args, BOOT_WATCH, booted, soon, poll
from test_server import CDN, FAKES, SERVER, free_port, req

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:300])
    if not ok: fails.append(name)

def make_pdf(pad_bytes=0):
    base = (
        b'%PDF-1.4\n'
        b'1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n'
        b'2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n'
        b'3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n'
        b'4 0 obj<</Length 38>>stream\nBT /F1 12 Tf 20 100 Td (Sample PDF) Tj ET\nendstream endobj\n'
        b'5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\n'
        b'xref\n0 6\n0000000000 65535 f \n0000000009 00000 n \n0000000056 00000 n \n0000000111 00000 n \n0000000237 00000 n \n0000000325 00000 n \n'
        b'trailer<</Size 6/Root 1 0 R>>\nstartxref\n392\n%%EOF\n'
    )
    if pad_bytes > 0:
        base += b'\n%' + (b'x' * pad_bytes) + b'\n'
    return base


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
        big_pdf = make_pdf(60000)
        shared_pdf = make_pdf(35000)
        st1, b1 = req(base, 'POST', '/api/files?type=application/pdf', raw=big_pdf, ctype='application/pdf')
        st2, b2 = req(base, 'POST', '/api/files?type=application/pdf', raw=shared_pdf, ctype='application/pdf')
        assert st1 == 200 and st2 == 200, (st1, st2)
        big_id = json.loads(b1)['id']
        shared_id = json.loads(b2)['id']
        now = int(time.time() * 1000)

        def mk_conv(cid, title, updated, doc=None, trashed=0, text='Hello'):
            c = {
                'id': cid, 'title': title, 'created': updated - 1000, 'updated': updated, 'nextColor': 0,
                'threads': {'main': {'id': 'main', 'parent': None, 'title': 'Main thread', 'colorIdx': -1}},
                'order': {'main': ['u1', 'a1']},
                'msgs': {
                    'u1': {'id': 'u1', 'thread': 'main', 'role': 'user', 'content': text, 'ts': updated - 1000},
                    'a1': {'id': 'a1', 'thread': 'main', 'role': 'assistant', 'content': 'Answer: ' + text, 'ts': updated - 500},
                },
            }
            if doc: c['doc'] = doc
            if trashed: c['trashed'] = trashed
            return c

        req(base, 'PUT', '/api/store/convs/c_big', mk_conv('c_big', 'Huge Monograph', now - 4000, {'name': 'monograph.pdf', 'kind': 'pdf', 'assetId': big_id}))
        req(base, 'PUT', '/api/store/convs/c_sh1', mk_conv('c_sh1', 'Shared Study A', now - 2000, {'name': 'shared.pdf', 'kind': 'pdf', 'assetId': shared_id}))
        req(base, 'PUT', '/api/store/convs/c_sh2', mk_conv('c_sh2', 'Shared Study B', now - 3000, {'name': 'shared.pdf', 'kind': 'pdf', 'assetId': shared_id}))
        req(base, 'PUT', '/api/store/convs/c_small', mk_conv('c_small', 'Tiny Note', now - 1000, text='s' * 4000))
        req(base, 'PUT', '/api/store/convs/c_trash', mk_conv('c_trash', 'Old Trashed Chat', now - 5000, trashed=now - 1000, text='t' * 8000))

        # 1. Server GET /api/storage contract & shared-file deduplication
        st, body = req(base, 'GET', '/api/storage')
        usage = json.loads(body)
        check('GET /api/storage returns 200 with convs and files', st == 200 and len(usage['convs']) == 5 and len(usage['files']) == 2, [st, usage.keys()])
        expected_file_bytes = len(big_pdf) + len(shared_pdf)
        check('shared PDF is counted once in fileBytes and totalBytes',
              usage['fileBytes'] == expected_file_bytes and usage['totalBytes'] == usage['convBytes'] + expected_file_bytes,
              {'got_files': usage['fileBytes'], 'want_files': expected_file_bytes, 'total': usage['totalBytes'], 'convBytes': usage['convBytes']})
        check('convs are sorted largest-first', [c['id'] for c in usage['convs']][:3] == ['c_big', 'c_sh1', 'c_sh2'] or [c['id'] for c in usage['convs']][:1] == ['c_big'], [c['id'] for c in usage['convs']])
        sh_conv = next(c for c in usage['convs'] if c['id'] == 'c_sh1')
        sh_file = next(f for f in usage['files'] if f['id'] == shared_id)
        check('shared conv reports sharedFileBytes and shared file lists both conversations',
              sh_conv['sharedFileBytes'] == len(shared_pdf) and sh_conv['exclusiveFileBytes'] == 0 and sorted(x['id'] for x in sh_file['convs']) == ['c_sh1', 'c_sh2'],
              [sh_conv, sh_file])

        # 2. UI in Settings page
        async with async_playwright() as p:
            b = await p.chromium.launch(**launch_args())
            ctx = await b.new_context(viewport={'width': 1280, 'height': 860})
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

            # c_small opens as latest; also open c_big so both convs and monograph.pdf are cached
            await soon(pg, "() => __digress.conv && __digress.conv.id === 'c_small'")
            await pg.locator('.citem[data-conv=c_big]').click()
            await soon(pg, "() => __digress.conv && __digress.conv.id === 'c_big'")
            await pg.wait_for_selector('.docpane')
            cache = await pg.evaluate_handle("async () => (await import('/js/localcache.js')).openLocalCache()")
            check('big PDF is cached locally', await poll(lambda: cache.evaluate('(c, id) => c.hasFile(id)', big_id), timeout=10))
            check('both c_big and c_small are in local cache',
                  await poll(lambda: cache.evaluate("async c => { const ids = await c.listConvIds(); return ids.has('c_big') && ids.has('c_small'); }"), timeout=10))

            # Open Settings
            await pg.locator('#settingsBtn').click()
            await pg.locator('#settingsPage.show').wait_for()
            srv_sec = pg.locator('#settingsPage .st-server-storage')
            await srv_sec.wait_for()

            # Server storage breakdown starts collapsed and expands on click
            srv_det = srv_sec.locator('[data-stdet=srv]')
            check('Server storage breakdown is collapsible and starts collapsed',
                  not await srv_det.evaluate('el => el.open') and not await srv_sec.locator('[data-srv-conv]').first.is_visible())
            await srv_det.locator('summary').click()
            await srv_sec.locator('[data-srv-conv=c_big]').wait_for()

            srv_ids = await srv_sec.locator('[data-srv-conv]').evaluate_all('els => els.map(e => e.dataset.srvConv)')
            check('Server storage lists conversations largest-first by default', srv_ids[0] == 'c_big' and srv_ids[-1] == 'c_small', srv_ids)
            check('Server storage shows Shared and Trashed labels and has no delete buttons',
                  'shared' in (await srv_sec.locator('[data-srv-conv=c_sh1]').text_content()).lower()
                  and 'Trashed' in await srv_sec.locator('[data-srv-conv=c_trash]').text_content()
                  and await srv_sec.locator('[data-st-evict-conv], [data-st-evict-file], [data-st-trash]').count() == 0)

            # Sort by time (newest first -> c_small first), flip direction (oldest first -> c_trash first), then back to size
            await srv_sec.locator('[data-st-sort=srv]').click()
            await soon(pg, "() => document.querySelector('#settingsPage [data-srv-conv]')?.dataset.srvConv === 'c_small'")
            time_ids = await srv_sec.locator('[data-srv-conv]').evaluate_all('els => els.map(e => e.dataset.srvConv)')
            check('sorting Server storage by time puts newest first', time_ids[0] == 'c_small' and time_ids[-1] == 'c_trash', time_ids)
            await srv_sec.locator('[data-st-dir=srv]').click()
            await soon(pg, "() => document.querySelector('#settingsPage [data-srv-conv]')?.dataset.srvConv === 'c_trash'")
            asc_ids = await srv_sec.locator('[data-srv-conv]').evaluate_all('els => els.map(e => e.dataset.srvConv)')
            check('flipping direction puts oldest first', asc_ids[0] == 'c_trash' and asc_ids[-1] == 'c_small', asc_ids)
            await srv_sec.locator('[data-st-sort=srv]').click()
            await soon(pg, "() => document.querySelector('#settingsPage [data-srv-conv]')?.dataset.srvConv === 'c_big'")

            # Switch Server storage to Documents & files tab (also test time sort on files: shared.pdf is newer than monograph.pdf)
            await srv_sec.locator('[data-st-stab=files]').click()
            await srv_sec.locator('[data-srv-file]').first.wait_for()
            file_ids = await srv_sec.locator('[data-srv-file]').evaluate_all('els => els.map(e => e.dataset.srvFile)')
            check('Documents & files tab sorts largest file first and lists shared references',
                  file_ids == [big_id, shared_id]
                  and 'Shared by 2 chats' in await srv_sec.locator(f'[data-srv-file="{shared_id}"]').text_content(),
                  file_ids)
            await srv_sec.locator('[data-st-sort=srv]').click()
            await soon(pg, f"() => document.querySelector('#settingsPage [data-srv-file]')?.dataset.srvFile === '{shared_id}'")
            file_time_ids = await srv_sec.locator('[data-srv-file]').evaluate_all('els => els.map(e => e.dataset.srvFile)')
            check('Documents & files tab also sorts by time', file_time_ids == [shared_id, big_id], file_time_ids)
            await srv_sec.locator('[data-st-sort=srv]').click()
            await soon(pg, f"() => document.querySelector('#settingsPage [data-srv-file]')?.dataset.srvFile === '{big_id}'")

            # Open in new tab from Server storage (keeps Settings open)
            async with ctx.expect_page() as new_pg_info:
                await srv_sec.locator(f'[data-srv-file="{big_id}"] [data-st-tab=c_big]').first.click()
            new_pg = await new_pg_info.value
            await new_pg.wait_for_load_state('domcontentloaded')
            check('new-tab button opens #c=c_big in a new tab while keeping Settings open',
                  '#c=c_big' in new_pg.url and await pg.locator('#settingsPage.show').count() == 1,
                  new_pg.url)
            await new_pg.close()

            # Expand local cache breakdown: c_big has smaller chat JSON than c_small, but its 60 KB cached PDF puts it FIRST
            det = pg.locator('#settingsPage [data-stdet=cache]')
            await det.locator('summary').click()
            await det.locator('[data-cache-conv=c_big]').wait_for()
            cache_ids = await det.locator('[data-cache-conv]').evaluate_all('els => els.map(e => e.dataset.cacheConv)')
            check('local cache Conversations ranks c_big above c_small by including its cached file bytes',
                  cache_ids[:2] == ['c_big', 'c_small'] and 'cached file' in await det.locator('[data-cache-conv=c_big]').text_content(),
                  cache_ids)

            # Evict ONLY monograph.pdf from local cache -> Server storage badge flips from "Cached" to "Chat cached"
            await det.locator('[data-st-ctab=files]').click()
            await det.locator(f'[data-cache-file="{big_id}"]').wait_for()
            await det.locator(f'[data-st-evict-file="{big_id}"]').click()
            check('removing a cached file removes it from IndexedDB while keeping it on the server',
                  await soon(pg, f"() => !document.querySelector('#settingsPage [data-cache-file=\"{big_id}\"]')")
                  and not await cache.evaluate('(c, id) => c.hasFile(id)', big_id)
                  and req(base, 'GET', f'/api/files/{big_id}')[0] == 200)
            await srv_sec.locator('[data-st-stab=convs]').click()
            await srv_sec.locator('[data-srv-conv=c_big]').wait_for()
            big_srv_txt = await srv_sec.locator('[data-srv-conv=c_big]').text_content()
            check('when only a conversation’s chat JSON is cached (not its file), Server storage labels it "Chat cached · <size>"',
                  'Chat cached ·' in big_srv_txt, big_srv_txt)

            # Clicking the "Chat cached · <size>" pill jumps to & filters What's cached on this device
            await srv_sec.locator('[data-srv-conv=c_big] [data-st-jump-cache]').click()
            await soon(pg, "() => !!document.querySelector('#settingsPage [data-cache-conv=c_big]') && !document.querySelector('#settingsPage [data-cache-conv=c_small]')")
            check('clicking the cache pill expands local cache and filters to that conversation',
                  await det.locator('[data-st-filt=cache]').input_value() == 'Huge Monograph'
                  and await det.locator('[data-cache-conv=c_big]').count() == 1
                  and await det.locator('[data-cache-conv=c_small]').count() == 0)

            # Pressing Esc inside the filter clears the filter without closing Settings
            await det.locator('[data-st-filt=cache]').focus()
            await pg.keyboard.press('Escape')
            check('Esc inside the filter input clears the filter while keeping Settings open',
                  await soon(pg, "() => document.querySelector('#settingsPage [data-st-filt=cache]')?.value === '' && !!document.querySelector('#settingsPage [data-cache-conv=c_small]')")
                  and await pg.locator('#settingsPage.show').count() == 1)

            # Server storage filter input filters rows live without losing focus
            srv_filt = srv_sec.locator('[data-st-filt=srv]')
            await srv_filt.fill('Tiny')
            check('Server storage filter narrows conversations live',
                  await soon(pg, "() => document.querySelectorAll('#settingsPage [data-srv-conv]').length === 1 && !!document.querySelector('#settingsPage [data-srv-conv=c_small]')"))
            await srv_filt.fill('')
            await soon(pg, "() => document.querySelectorAll('#settingsPage [data-srv-conv]').length === 5")

            # Put monograph.pdf back in cache, then evict c_big conversation -> removes BOTH conv and exclusive cached PDF
            await pg.evaluate("""async ([fid, sz]) => {
              const { openLocalCache } = await import('/js/localcache.js');
              await openLocalCache().putFile(fid, new Uint8Array(sz).buffer, 'application/pdf');
            }""", [big_id, len(big_pdf)])
            await det.locator('[data-st-ctab=convs]').click()
            await det.locator('[data-cache-conv=c_big]').wait_for()
            await det.locator('[data-st-evict-conv=c_big]').click()
            check('removing a clean conversation from local cache removes both conv and its exclusive cached file from IndexedDB only',
                  await soon(pg, "() => !document.querySelector('#settingsPage [data-cache-conv=c_big]')")
                  and not await cache.evaluate("(c) => c.listConvIds().then(s => s.has('c_big'))")
                  and not await cache.evaluate('(c, id) => c.hasFile(id)', big_id)
                  and 'Cached' not in await srv_sec.locator('[data-srv-conv=c_big]').text_content()
                  and req(base, 'GET', '/api/store/convs/c_big')[0] == 200)

            # Dirty guard: mark c_small dirty and verify its remove-from-cache button is disabled and evictConv refuses
            dirty_ok = await pg.evaluate("""async () => {
              const { openLocalCache } = await import('/js/localcache.js');
              const c = openLocalCache();
              const cur = await c.getConv('c_small');
              await c.markDirty('c_small', { ...cur, title: 'Unsynced edit' }, cur, cur.rev || 1);
              return !(await c.evictConv('c_small', { withFiles: true }));
            }""")
            await det.locator('[data-st-ctab=convs]').click()
            check('unsynced (dirty) conversation cannot be evicted from local cache',
                  dirty_ok
                  and await soon(pg, "() => !!document.querySelector('#settingsPage [data-st-evict-conv=c_small]')?.disabled")
                  and 'Unsynced' in await det.locator('[data-cache-conv=c_small]').text_content())

            # Clicking a conversation title in Server storage closes Settings and opens that conversation
            await srv_sec.locator('[data-srv-conv=c_sh2] [data-st-open=c_sh2]').click()
            check('clicking a conversation in Server storage closes Settings and opens it in the current tab',
                  await soon(pg, "() => !document.querySelector('#settingsPage.show') && __digress.conv && __digress.conv.id === 'c_sh2'"))

            check('no page errors', not errs, '; '.join(errs[:3]))
            await b.close()
    finally:
        srv.kill(); shutil.rmtree(tmp, ignore_errors=True)
    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
