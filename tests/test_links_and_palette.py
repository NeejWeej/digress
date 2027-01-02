"""Cross-links (SQLite backlinks + ⌘⇧K Links tab + Share/Export check), mobile/desktop #brPal
preview scrolling & resizable split, full-screen maximize, timestamp spacing, and focus-only Visited.
Asserts and exits non-zero."""
import asyncio, json, os, shutil, subprocess, sys, tempfile, time, urllib.request
from playwright.async_api import async_playwright
from common import launch_args, BOOT_WATCH, booted, soon, frames, settle
from test_server import CDN, FAKES, SERVER, free_port, req

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:320])
    if not ok: fails.append(name)

NOW = int(time.time() * 1000)
HR = 60 * 60 * 1000
MIN = 60 * 1000

LONG_REPLY = '\n\n'.join([
    f'Paragraph {i}: Here is a substantial explanation about non-linear reading, cognitive navigation, and cross-linked notes so that the mobile preview body overflows cleanly and can scroll.'
    for i in range(1, 14)
])


def run_server(port, data):
    env = {
        k: v for k, v in os.environ.items()
        if not k.startswith(('ANTHROPIC_', 'LLM_', 'CLAUDE_BIN', 'CHATGPT_', 'GEMINI_', 'GOOGLE_', 'OPENAI_COMPAT_', 'AGY_BIN'))
    }
    env.update({
        'ANTHROPIC_API_KEY': '', 'GEMINI_API_KEY': '', 'GOOGLE_API_KEY': '',
        'OPENAI_COMPAT_API_KEY': '', 'OPENAI_COMPAT_BASE_URL': '', 'AGY_BIN': '/nonexistent/agy',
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
            time.sleep(0.1)
    return p


def build_convs():
    conv_b = {
        'id': 'c_beta', 'title': 'Beta Source', 'titleKept': True,
        'created': NOW - 4 * HR, 'updated': NOW - 2 * HR, 'rev': 1,
        'threads': {
            'main': {'id': 'main', 'parent': None, 'title': 'Main', 'created': NOW - 4 * HR},
        },
        'order': {'main': ['b1', 'b2', 'b3', 'b4']},
        'msgs': {
            'b1': {'id': 'b1', 'thread': 'main', 'role': 'user', 'content': 'Tell me about beta mechanisms.', 'ts': NOW - 4 * HR},
            'b2': {'id': 'b2', 'thread': 'main', 'role': 'assistant', 'content': 'Beta contains the exact target phrase right here in the explanation.', 'ts': NOW - 4 * HR + 5000},
            'b3': {
                'id': 'b3', 'thread': 'main', 'role': 'user',
                'content': 'How does this connect back to Alpha?',
                'refs': [{
                    'cid': 'c_alpha', 'kind': 'branch', 'title': 'Alpha Notes', 'sub': 'Child Deep Dive',
                    'tid': 'br_child', 'q': 'deep dive premise', 'snap': 'Snapshot from Alpha Child Deep Dive.',
                }],
                'ts': NOW - 2 * HR,
            },
            'b4': {'id': 'b4', 'thread': 'main', 'role': 'assistant', 'content': 'It links cleanly back to Alpha.', 'ts': NOW - 2 * HR + 4000},
        },
    }

    conv_a = {
        'id': 'c_alpha', 'title': 'Alpha Notes', 'titleKept': True,
        'created': NOW - 3 * HR, 'updated': NOW - 10 * MIN, 'rev': 1,
        'threads': {
            'main': {'id': 'main', 'parent': None, 'title': 'Main', 'created': NOW - 3 * HR},
            'br_sib': {'id': 'br_sib', 'parent': 'main', 'anchorMsg': 'a2', 'anchorText': 'sibling hook', 'anchorRange': {'s': 5, 'e': 17}, 'title': 'Sibling Concept', 'colorIdx': 0, 'created': NOW - 2 * HR},
            'br_child': {'id': 'br_child', 'parent': 'main', 'anchorMsg': 'a2', 'anchorText': 'child hook', 'anchorRange': {'s': 22, 'e': 32}, 'title': 'Child Deep Dive', 'colorIdx': 1, 'created': NOW - 90 * MIN},
            'br_grand': {'id': 'br_grand', 'parent': 'br_child', 'anchorMsg': 'c2', 'anchorText': 'grandchild hook', 'anchorRange': {'s': 10, 'e': 25}, 'title': 'Grandchild Detail', 'colorIdx': 2, 'created': NOW - 30 * MIN},
        },
        'order': {
            'main': ['a1', 'a2'],
            'br_sib': ['s1', 's2'],
            'br_child': ['c1', 'c2'],
            'br_grand': ['g1', 'g2'],
        },
        'msgs': {
            'a1': {'id': 'a1', 'thread': 'main', 'role': 'user', 'content': 'Start Alpha exploration.', 'ts': NOW - 3 * HR},
            'a2': {'id': 'a2', 'thread': 'main', 'role': 'assistant', 'content': 'Here sibling hook and child hook introduce both branches.\n\n' + LONG_REPLY, 'ts': NOW - 3 * HR + 5000},
            's1': {'id': 's1', 'thread': 'br_sib', 'role': 'user', 'content': 'Explore sibling concept.', 'ts': NOW - 2 * HR},
            's2': {'id': 's2', 'thread': 'br_sib', 'role': 'assistant', 'content': 'Sibling details live here.', 'ts': NOW - 2 * HR + 4000},
            'c1': {
                'id': 'c1', 'thread': 'br_child', 'role': 'user',
                'content': 'Compare with Beta Source.',
                'refs': [{
                    'cid': 'c_beta', 'kind': 'conv', 'title': 'Beta Source',
                    'snap': 'Frozen excerpt from Beta Source.',
                }],
                'ts': NOW - 90 * MIN,
            },
            'c2': {
                'id': 'c2', 'thread': 'br_child', 'role': 'assistant',
                'content': (
                    'See grandchild hook, compare with [Beta phrase](#ref=c/c_beta/t/main/m/b2?q=exact+target+phrase), '
                    'and also check [Sibling Concept](#ref=t/br_sib/m/s2).\n\n' + LONG_REPLY
                ),
                'ts': NOW - 90 * MIN + 5000,
            },
            'g1': {'id': 'g1', 'thread': 'br_grand', 'role': 'user', 'content': 'Zoom into grandchild detail.', 'ts': NOW - 30 * MIN},
            'g2': {'id': 'g2', 'thread': 'br_grand', 'role': 'assistant', 'content': 'Grandchild answer text.', 'ts': NOW - 30 * MIN + 4000},
        },
    }
    return conv_a, conv_b


async def main():
    tmp = tempfile.mkdtemp()
    data = os.path.join(tmp, 'data')
    port = free_port()
    base = f'http://127.0.0.1:{port}'
    srv = run_server(port, data)
    try:
        conv_a, conv_b = build_convs()
        st1, _ = req(base, 'PUT', '/api/store/convs/c_beta', conv_b)
        st2, _ = req(base, 'PUT', '/api/store/convs/c_alpha', conv_a)
        check('seed conversations on real server', st1 == 200 and st2 == 200, (st1, st2))

        # 1. Server SQLite conv_links + GET /api/links/:id
        st_b, raw_b = req(base, 'GET', '/api/links/c_beta')
        body_b = json.loads(raw_b) if raw_b else {}
        inc_b = body_b.get('incoming', [])
        check('GET /api/links/c_beta returns backlinks from Alpha (both @ ref and inline cite)',
              st_b == 200 and len(inc_b) == 2 and all(x.get('fromCid') == 'c_alpha' for x in inc_b),
              (st_b, inc_b))

        st_a, raw_a = req(base, 'GET', '/api/links/c_alpha')
        body_a = json.loads(raw_a) if raw_a else {}
        inc_a = body_a.get('incoming', [])
        check('GET /api/links/c_alpha returns backlink from Beta',
              st_a == 200 and len(inc_a) == 1 and inc_a[0].get('fromCid') == 'c_beta' and inc_a[0].get('toTid') == 'br_child',
              (st_a, inc_a))

        # Trashed conversation is excluded from backlinks
        st_tr, _ = req(base, 'PATCH', '/api/store/convs/c_beta', {'trashed': NOW})
        _, raw_a_tr = req(base, 'GET', '/api/links/c_alpha')
        body_a_tr = json.loads(raw_a_tr) if raw_a_tr else {}
        check('trashed source conversation is excluded from backlinks',
              st_tr == 200 and len(body_a_tr.get('incoming', [])) == 0, body_a_tr)
        req(base, 'PATCH', '/api/store/convs/c_beta', {'trashed': 0})

        async with async_playwright() as p:
            b = await p.chromium.launch(**launch_args())

            async def route_cdn(r):
                u = r.request.url
                for k, v in CDN.items():
                    if u.endswith(k):
                        return await r.fulfill(path=v, content_type='application/javascript', headers={'access-control-allow-origin': '*'})
                if 'fonts.g' in u:
                    return await r.fulfill(body='', content_type='text/css')
                await r.continue_()

            # 2. Desktop tests: Links tab, preview, offline fallback, Export cross-links, Maximize, Resizer, Focus-only Visited
            ctx = await b.new_context(viewport={'width': 1320, 'height': 840})
            await ctx.route('**/*', route_cdn)
            pg = await ctx.new_page()
            errs = []
            pg.on('pageerror', lambda e: errs.append(str(e)))
            await pg.add_init_script(BOOT_WATCH)
            await pg.goto(base + '/#c=c_alpha')
            await booted(pg)
            await pg.wait_for_function("__digress.conv && __digress.conv.id === 'c_alpha'")
            # Seed layout with 3 panes in ui.open (one collapsed) and empty visits so we test focus-only fallback
            await pg.evaluate("""() => {
              localStorage.removeItem('digress:visits');
              localStorage.removeItem('digress:brpal-max');
              localStorage.removeItem('digress:brprev-split-x');
              localStorage.removeItem('digress:brprev-split-y');
              __digress.conv.ui.open = ['main', 'br_sib', 'br_child'];
              __digress.conv.ui.collapsed = ['br_child'];
            }""")
            await pg.reload()
            await booted(pg)
            await pg.wait_for_function("__digress.conv && __digress.conv.id === 'c_alpha'")
            # Clear visits right after load so we test fresh-device fallback when multiple panes are open
            await pg.evaluate("localStorage.removeItem('digress:visits')")

            # Open ⌘⇧K -> Timeline: Visited sub-toggle moved to Cmd+K, and fresh load must NOT dump open/collapsed panes into digress:visits
            await pg.locator('#brBtn').click()
            await pg.locator('#brPal.show').wait_for()
            await pg.locator('#brPalFilt [data-brf="timeline"]').click()
            await frames(pg)
            vis_n = await pg.evaluate("() => (JSON.parse(localStorage.getItem('digress:visits') || '{}').c_alpha || []).length")
            check('Fresh load does not dump open/collapsed panes into digress:visits and Timeline has no Visited sub-toggle',
                  vis_n == 0 and await pg.locator('#brPalTlSub').count() == 0, f'vis_n={vis_n}')

            # Switch to Links tab inside #brPal
            await pg.locator('#brPalLkBtn').click()
            await soon(pg, "document.querySelectorAll('#brPalList .lk-row').length >= 4")
            lk_txt = await pg.locator('#brPalList').inner_text()
            lk_low = lk_txt.lower()
            check('Links tab shows outgoing external, incoming backlinks, and within-conversation sections',
                  'linked conversations (outgoing)' in lk_low
                  and 'referenced by other conversations (backlinks)' in lk_low
                  and 'within this conversation' in lk_low
                  and 'Beta Source' in lk_txt
                  and 'Sibling Concept' in lk_txt, lk_txt[:400])

            lk_cnt = (await pg.locator('#brPalLkCnt').inner_text()).strip()
            check('Links tab count badge reflects outgoing + incoming links',
                  int(lk_cnt or '0') >= 4, lk_cnt)

            # Live preview for selected link shows route & action button
            prev_txt = await pg.locator('#brPalPrev').inner_text()
            check('Links preview renders link metadata and action buttons',
                  'Beta Source' in prev_txt and ('Open linked chat' in prev_txt or 'Open linking chat' in prev_txt),
                  prev_txt[:260])

            # Maximize toggle on desktop
            box_before = await pg.locator('#brPal .pbox').bounding_box()
            await pg.locator('#brPalMax').click()
            await soon(pg, "document.querySelector('#brPal .pbox').getBoundingClientRect().width >= 1250")
            box_max = await pg.locator('#brPal .pbox').bounding_box()
            check('Desktop maximize toggle expands #brPal to near full viewport',
                  await pg.locator('#brPal.max').count() == 1
                  and box_max['width'] > box_before['width'] + 150
                  and box_max['height'] > box_before['height'] + 80,
                  (box_before, box_max))
            # Persists across close/reopen
            await pg.locator('#brPalX').click()
            await pg.locator('#brBtn').click()
            await pg.locator('#brPal.show').wait_for()
            check('Maximize preference persists across close and reopen',
                  await pg.locator('#brPal.max').count() == 1)
            await pg.locator('#brPalMax').click()
            await soon(pg, "document.querySelector('#brPal .pbox').getBoundingClientRect().width <= 1000")
            await frames(pg)
            check('Clicking Maximize again restores normal size',
                  await pg.locator('#brPal.max').count() == 0)

            # Desktop horizontal split drag via #brPalResizer
            list_before = await pg.locator('#brPalList').bounding_box()
            res_box = await pg.locator('#brPalResizer').bounding_box()
            await pg.mouse.move(res_box['x'] + res_box['width'] / 2, res_box['y'] + res_box['height'] / 2)
            await pg.mouse.down()
            await pg.mouse.move(res_box['x'] + 110, res_box['y'] + res_box['height'] / 2, steps=5)
            await pg.mouse.up()
            await frames(pg)
            list_after = await pg.locator('#brPalList').bounding_box()
            saved_x = await pg.evaluate("localStorage.getItem('digress:brprev-split-x')")
            check('Desktop resizer adjusts list/preview split and persists it',
                  list_after['width'] > list_before['width'] + 40 and saved_x is not None,
                  (list_before['width'], list_after['width'], saved_x))

            # Click inline-cite outgoing link to Beta Source and verify cross-conv jump + quote highlight + Back chip
            await pg.locator('#brPalLkBtn').click()
            await soon(pg, "document.querySelectorAll('#brPalList .lk-row').length >= 4")
            cite_row = pg.locator('#brPalList .lk-row', has_text='exact target phrase').first
            await cite_row.dblclick()
            await pg.wait_for_function("__digress.conv && __digress.conv.id === 'c_beta'")
            await soon(pg, "() => { const h = CSS.highlights && CSS.highlights.get('digress-hit'); return !!(h && h.size > 0); }")
            hit_txt = await pg.evaluate("""() => {
              const h = CSS.highlights && CSS.highlights.get('digress-hit');
              if (!h || !h.size) return '';
              return [...h].map(r => r.toString()).join(' ');
            }""")
            check('Opening quoted external link from Links tab jumps to target conv and highlights quote',
                  'exact target phrase' in hit_txt.lower(), hit_txt)

            # Spotty/offline resilience: fail /api/links/* and verify Links tab still renders immediately from cache
            await pg.route('**/api/links/**', lambda r: r.abort())
            await pg.locator('#brBtn').click()
            await pg.locator('#brPal.show').wait_for()
            await pg.locator('#brPalLkBtn').click()
            await frames(pg)
            off_txt = await pg.locator('#brPalList').inner_text()
            check('Links tab stays snappy and renders outgoing + cached backlinks when /api/links fails',
                  'Alpha Notes' in off_txt, off_txt[:300])
            await pg.unroute('**/api/links/**')
            await pg.locator('#brPalX').click()

            # Return to c_alpha via Back chip
            await pg.locator('#backChip.show').click()
            await pg.wait_for_function("__digress.conv && __digress.conv.id === 'c_alpha'")

            # 3. Focus-only Visited: opening a nested grandchild does NOT stamp auto-opened parent; clicking collapse does NOT stamp it
            await pg.evaluate("""() => {
              localStorage.removeItem('digress:visits');
              __digress.conv.ui.open = ['main'];
              __digress.conv.ui.collapsed = [];
            }""")
            await pg.reload()
            await booted(pg)
            await pg.wait_for_function("__digress.conv && __digress.conv.id === 'c_alpha'")
            await pg.evaluate("localStorage.removeItem('digress:visits')")
            # Jump straight to br_grand via ⌘⇧K (br_child is NOT open yet, so openThread auto-opens br_child as ancestor)
            await pg.locator('#brBtn').click()
            await pg.locator('#brPal.show').wait_for()
            await pg.locator('#brPalList .mnode[data-map="br_grand"]').dblclick()
            await soon(pg, "document.querySelector('.pane[data-tid=\"br_grand\"]') !== null")
            vis_tids = await pg.evaluate("() => (JSON.parse(localStorage.getItem('digress:visits') || '{}').c_alpha || []).map(x => x.tid)")
            check('Opening a deep branch records only the target branch, not its auto-opened ancestor',
                  'br_grand' in vis_tids and 'br_child' not in vis_tids, vis_tids)

            # Clicking collapse button on br_child must NOT record br_child as newly focused
            await pg.locator('.pane[data-tid="br_child"] [data-act="collapse"]').click()
            await frames(pg)
            vis_after_col = await pg.evaluate("() => (JSON.parse(localStorage.getItem('digress:visits') || '{}').c_alpha || []).map(x => x.tid)")
            check('Clicking collapse on a pane does not record it as focused in Visited',
                  'br_child' not in vis_after_col, vis_after_col)

            # 4. Share / Export cross-links summary (whole conv + single branch slice)
            await pg.locator('#convMore').click()
            await pg.locator('#convMenu [data-act="export"]').click()
            await pg.locator('#xLinksBox').wait_for()
            exp_txt = await pg.locator('#xLinksBox').inner_text()
            check('Export modal shows Cross-links summary for external conversations',
                  'Cross-links in this share' in exp_txt and 'Beta Source' in exp_txt and 'excerpt kept' in exp_txt,
                  exp_txt)
            await pg.locator('#mCancel').click()
            await frames(pg)

            # Single-branch slice export on br_child should also flag out-of-slice sibling br_sib
            await pg.locator('.pane[data-tid="br_child"]').click()  # expand rail
            await soon(pg, "!document.querySelector('.pane[data-tid=\"br_child\"]').classList.contains('rail')")
            await pg.locator('.pane[data-tid="br_child"] [data-act="pmenu"]').click()
            await pg.locator('.pane[data-tid="br_child"] [data-act="export"]').click()
            await pg.locator('#xLinksBox').wait_for()
            sl_txt = await pg.locator('#xLinksBox').inner_text()
            check('Single-branch Export flags both external chats and out-of-slice sibling branches',
                  'Beta Source' in sl_txt and 'Sibling Concept' in sl_txt and 'Outside this branch slice' in sl_txt,
                  sl_txt)
            await pg.locator('#mCancel').click()
            check('no desktop page errors', not errs, errs[:3])
            await ctx.close()

            # 5. Mobile viewport (390x844): scrollable preview, adjustable vertical split, timestamp spacing, full-screen max
            mctx = await b.new_context(viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True)
            await mctx.route('**/*', route_cdn)
            mpg = await mctx.new_page()
            merrs = []
            mpg.on('pageerror', lambda e: merrs.append(str(e)))
            await mpg.add_init_script(BOOT_WATCH)
            await mpg.goto(base + '/#c=c_alpha')
            await booted(mpg)
            await mpg.wait_for_function("__digress.conv && __digress.conv.id === 'c_alpha'")
            await mpg.evaluate("""() => {
              localStorage.removeItem('digress:brprev');
              localStorage.removeItem('digress:brpal-max');
              localStorage.removeItem('digress:brprev-split-y');
            }""")
            await mpg.locator('#brBtn').click()
            await mpg.locator('#brPal.show').wait_for()
            await mpg.locator('#brPalFilt [data-brf="timeline"]').click()
            await frames(mpg)

            # Check timestamp does NOT overlap question text on mobile
            overlap = await mpg.evaluate("""() => {
              const row = document.querySelector('#brPalList .tl-row');
              if (!row) return null;
              const t = row.querySelector('.tl-time').getBoundingClientRect();
              const q = row.querySelector('.tl-q').getBoundingClientRect();
              return { tRight: t.right, qLeft: q.left, gap: q.left - t.right };
            }""")
            check('Mobile Timeline timestamp has clean gap before question text',
                  overlap is not None and overlap['gap'] >= 4, overlap)

            # Turn Preview ON on mobile and select the long exchange
            await mpg.locator('#brPalPrevTog').click()
            await frames(mpg)
            await mpg.locator('#brPalList .tl-row[data-tl-mid="c1"]').click()
            await frames(mpg)
            prev_metrics = await mpg.evaluate("""() => {
              const prev = document.querySelector('#brPalPrev');
              const body = prev && prev.querySelector('.brp-body');
              if (!prev || !body) return null;
              body.scrollTop = 120;
              return {
                prevH: prev.getBoundingClientRect().height,
                bodyClientH: body.clientHeight,
                bodyScrollH: body.scrollHeight,
                scrolled: body.scrollTop,
              };
            }""")
            check('Mobile preview has real height and its body scrolls cleanly',
                  prev_metrics is not None
                  and prev_metrics['prevH'] >= 150
                  and prev_metrics['bodyClientH'] >= 80
                  and prev_metrics['bodyScrollH'] > prev_metrics['bodyClientH']
                  and prev_metrics['scrolled'] > 0,
                  prev_metrics)

            # Drag vertical resizer on mobile to grow the preview
            list_h0 = (await mpg.locator('#brPalList').bounding_box())['height']
            mres = await mpg.locator('#brPalResizer').bounding_box()
            await mpg.mouse.move(mres['x'] + mres['width'] / 2, mres['y'] + mres['height'] / 2)
            await mpg.mouse.down()
            await mpg.mouse.move(mres['x'] + mres['width'] / 2, mres['y'] - 90, steps=5)
            await mpg.mouse.up()
            await frames(mpg)
            list_h1 = (await mpg.locator('#brPalList').bounding_box())['height']
            prev_h1 = (await mpg.locator('#brPalPrev').bounding_box())['height']
            saved_y = await mpg.evaluate("localStorage.getItem('digress:brprev-split-y')")
            check('Mobile resizer adjusts preview height smoothly and persists split',
                  list_h1 < list_h0 - 40 and prev_h1 > prev_metrics['prevH'] + 40 and saved_y is not None,
                  (list_h0, list_h1, prev_metrics['prevH'], prev_h1, saved_y))

            # Maximize #brPal on mobile fills the viewport
            await mpg.locator('#brPalMax').click()
            await frames(mpg)
            mmax_box = await mpg.locator('#brPal .pbox').bounding_box()
            check('Mobile maximize expands #brPal to full screen',
                  await mpg.locator('#brPal.max').count() == 1 and mmax_box['height'] >= 800 and mmax_box['width'] >= 388,
                  mmax_box)

            check('no mobile page errors', not merrs, merrs[:3])
            await mctx.close()
            await b.close()
    finally:
        srv.terminate()
        try:
            srv.wait(timeout=5)
        except Exception:
            srv.kill()
        shutil.rmtree(tmp, ignore_errors=True)

    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    asyncio.run(main())
