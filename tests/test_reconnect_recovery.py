"""Subway / intermittent-connection recovery, 409 already-running attach, clean Retry error state,
diverged-thread discard, and mobile pane peek vs full-width rightmost pane.
Runs against the real server with short RUN_KEEP_MS so every scenario stays snappy.
Asserts and exits non-zero."""
import asyncio, json, os, re, shutil, sys, tempfile
sys.path.insert(0, os.path.dirname(__file__))
from playwright.async_api import async_playwright
from common import BOOT_WATCH, booted, frames, launch_args, poll, saved, settled, soon, CORS
from test_server import start, req, CDN, FAKES
from sync_common import Env, LAST_MAIN, ticks

fails = []
def check(ok, what, detail=''):
    print(('ok   ' if ok else 'FAIL ') + what, '' if ok else str(detail)[:400])
    if not ok: fails.append(what)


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
        'RUN_KEEP_MS': '1200',
        'RUN_SAVE_GRACE_MS': '200',
        'RUN_HEARTBEAT_MS': '500',
    })
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(**launch_args())
            s = Env(b, base); s.log = log
            A = await s.device()

            # 1. Offline past RUN_KEEP_MS (404 on /api/chat/run/:id) -> silent auto-recovery from SQLite
            await s.ask(A, 'Initial question')
            cid = await A.evaluate('__digress.conv.id')
            last_saved = lambda: (lambda d: d['msgs'][d['order']['main'][-1]])(s.convs()[cid])

            await s.ask(A, 'SLOWISH recover me', wait=False)
            await ticks(A, 2)
            run_id = await A.evaluate(f"({LAST_MAIN}).run")
            await A.context.set_offline(True)
            await A.evaluate("window.dispatchEvent(new Event('offline'))")
            # Client should show calm "Waiting for connection" status, not a red error
            waiting = await soon(A, """()=>{
              const el=document.querySelector('.pane[data-tid=main] .msg.assistant:last-of-type .body');
              return !!(el && /Waiting for connection/i.test(el.innerText) && !el.querySelector('.err'));
            }""", timeout=6000)
            check(waiting, 'while offline mid-reply, shows calm "Waiting for connection" status (no red error)')

            # Wait until server finishes, saveOrphan writes to SQLite, AND RUN_KEEP_MS expires (run returns 404)
            await poll(lambda: (lambda m: m['content'] == 'tick ' * 30 and 'run' not in m)(last_saved()), timeout=15)
            await poll(lambda: req(base, 'GET', f'/api/chat/run/{run_id}?from=0')[0] == 404, timeout=10)

            # Reconnect: should silently adopt the finished answer from SQLite with zero error & zero conflict copy
            await A.context.set_offline(False)
            await s.idle(A)
            rec = await A.evaluate(f"(()=>{{const m={LAST_MAIN};return {{text:m.content,err:m.error||null,cut:!!m.cut,run:m.run||null,convs:Object.keys(__digress.conv.msgs).length}}}})()")
            check(rec['text'] == 'tick ' * 30 and not rec['err'] and not rec['cut'] and not rec['run'],
                  'after offline past RUN_KEEP_MS (404), auto-recovers finished answer cleanly with no error', rec)
            check(len(s.convs()) == 1, '…and creates no conflict copy', list(s.convs().keys()))

            # 2. POST /api/chat returning 409 ("That reply is already running.") attaches seamlessly
            await A.evaluate("""()=>{
              const orig = window.fetch.bind(window);
              window.__origFetch = orig;
              window.__hit409 = false;
              window.fetch = async (url, opt) => {
                const u = String(url);
                if (!window.__hit409 && (opt && opt.method === 'POST') && u.endsWith('api/chat')) {
                  window.__hit409 = true;
                  const real = await orig(url, opt);
                  real.body && real.body.cancel && real.body.cancel().catch(() => {});
                  return new Response(JSON.stringify({ error: 'That reply is already running.' }), {
                    status: 409, headers: { 'content-type': 'application/json' },
                  });
                }
                return orig(url, opt);
              };
            }""")
            await s.ask(A, 'Normal question after 409')
            hit409 = await A.evaluate("(()=>{const h=window.__hit409;window.fetch=window.__origFetch;return h})()")
            m409 = await A.evaluate(f"(()=>{{const m={LAST_MAIN};return {{text:m.content,err:m.error||null}}}})()")
            check(hit409 and not m409['err'] and bool(m409['text'].strip()),
                  '409 "That reply is already running." attaches to the run instead of showing an error', m409)

            # 3. Server genuinely lost the run (404 + SQLite still has m.run) -> clean error + labeled Retry button
            await A.evaluate("""()=>{
              const orig = window.fetch.bind(window);
              window.__origFetch = orig;
              window.__blockLost = true;
              window.fetch = async (url, opt) => {
                const u = String(url);
                if (window.__blockLost) {
                  if ((opt && opt.method === 'POST') && u.endsWith('api/chat')) throw new TypeError('Failed to fetch');
                  if (u.includes('api/chat/run/')) return new Response(JSON.stringify({ error: 'Not found' }), {
                    status: 404, headers: { 'content-type': 'application/json' },
                  });
                }
                return orig(url, opt);
              };
            }""")
            await s.ask(A, 'Question that never reached server', wait=False)
            got_err = await soon(A, f"()=>{{const m={LAST_MAIN};return !m.pending && !!m.error}}", timeout=12000)
            await A.evaluate("(()=>{window.__blockLost=false;window.fetch=window.__origFetch})()")
            err_ui = await A.evaluate(f"""(()=>{{
              const m={LAST_MAIN};
              const btn=document.querySelector('.pane[data-tid=main] .msg.assistant:last-of-type [data-act=retry]');
              return {{err:m.error,label:btn?btn.innerText.trim():null}};
            }})()""")
            check(got_err and err_ui['label'] == 'Retry' and 'already running' not in (err_ui['err'] or '').lower(),
                  'genuinely lost run shows clean error and labeled "Retry" button', err_ui)
            # Clicking Retry actually re-runs and succeeds
            await A.locator('.pane[data-tid="main"] .msg.assistant').last.locator('[data-act="retry"]').click()
            await s.idle(A)
            after_retry = await A.evaluate(f"(()=>{{const m={LAST_MAIN};return {{text:m.content,err:m.error||null}}}})()")
            check(not after_retry['err'] and bool(after_retry['text'].strip()),
                  'clicking Retry actually re-runs the model and succeeds', after_retry)

            # 4. Diverged thread while offline (deleted on server) -> discards stale run cleanly
            await s.ask(A, 'SLOWISH diverge me', wait=False)
            await ticks(A, 2)
            div_mid = await A.evaluate(f"({LAST_MAIN}).id")
            div_run = await A.evaluate(f"({LAST_MAIN}).run")
            await A.context.set_offline(True)
            # Wait for server to finish and saveOrphan, then simulate another device deleting that turn on the server
            await poll(lambda: (lambda m: m['id'] == div_mid and 'run' not in m)(last_saved()), timeout=15)
            d = s.convs()[cid]
            d['order']['main'] = [x for x in d['order']['main'] if x != div_mid]
            d['msgs'].pop(div_mid, None)
            req(base, 'PUT', f'/api/store/convs/{cid}', d, headers={'x-base-rev': str(d['rev'])})
            await poll(lambda: req(base, 'GET', f'/api/chat/run/{div_run}?from=0')[0] == 404, timeout=10)
            await A.context.set_offline(False)
            synced = await soon(A, "mid=>!__digress.conv.msgs[mid]", div_mid, timeout=8000)
            check(synced, 'if message was deleted on server while offline, stale run is discarded cleanly without resurrecting it')

            # 4b. Cross-device stale live stream: Device B watches a running reply whose stream hangs,
            # while A finishes it and sends a follow-up; B catches up while still holding the live stream
            # -> applyContent() must detach B's stale stream, adopt the finished reply, and NEVER overwrite
            # the server back to {content:'', run:...}
            B = await s.device()
            await B.locator(f'[data-conv="{cid}"]').first.click()
            await soon(B, "id=>__digress.conv.id===id", cid)

            # Intercept B's /api/chat/run/ so B's resumed stream stays hung in `streaming` when catchUp runs
            await B.evaluate("""()=>{
              const orig = window.fetch.bind(window);
              window.__origFetchB = orig;
              window.__hangRunB = true;
              window.__hangAbortCount = 0;
              window.fetch = (url, opt) => {
                if (window.__hangRunB && String(url).includes('api/chat/run/')) {
                  return new Promise((_, reject) => {
                    const sig = opt && opt.signal;
                    const abort = () => { window.__hangAbortCount++; reject(new DOMException('Aborted', 'AbortError')); };
                    if (sig && sig.aborted) abort();
                    else if (sig) sig.addEventListener('abort', abort, { once: true });
                  });
                }
                return orig(url, opt);
              };
            }""")

            await s.ask(A, 'SLOWISH cross-device finish', wait=False)
            await ticks(A, 2)
            cd_mid = await A.evaluate(f"({LAST_MAIN}).id")
            cd_run = await A.evaluate(f"({LAST_MAIN}).run")

            # B catches up while the reply is still running -> B's resumeRuns() puts cd_mid in B's streaming map,
            # and its /api/chat/run/ fetch hangs indefinitely until detached
            await s.back(B, f"()=>{{const m=__digress.conv.msgs[{json.dumps(cd_mid)}];return !!(m&&m.pending&&m.run==={json.dumps(cd_run)})}}")

            # A finishes cd_mid AND adds a follow-up turn in main (so cd_mid is no longer the last message)
            await s.idle(A)
            await s.ask(A, 'Follow-up after cross-device finish')
            finished_text = s.convs()[cid]['msgs'][cd_mid]['content']
            check(finished_text == 'tick ' * 30 and 'run' not in s.convs()[cid]['msgs'][cd_mid],
                  'server has full finished reply before B catches up', finished_text[:120])

            # B catches up while its local stream is STILL hung in `streaming` (not 404!)
            adopted = await s.back(B, f"()=>{{const m=__digress.conv.msgs[{json.dumps(cd_mid)}];return !!(m&&!m.pending&&!m.run&&m.content.includes('tick tick'))}}")
            await B.wait_for_timeout(1200)   # deliberate: give any stray debounced save on B time to fire if buggy
            srv_after = s.convs()[cid]['msgs'].get(cd_mid, {})
            b_state = await B.evaluate(f"""(()=>{{
              window.__hangRunB = false;
              window.fetch = window.__origFetchB;
              const m=__digress.conv.msgs[{json.dumps(cd_mid)}];
              const stopBtn=document.querySelector('.pane[data-tid=main] .sendb.stop');
              const paneTxt=document.querySelector('.pane[data-tid=main]')?.innerText||'';
              return {{len:(m&&m.content||'').length,run:m&&m.run||null,pending:!!(m&&m.pending),err:m&&m.error||null,hasStop:!!stopBtn,aborts:window.__hangAbortCount,hasFollowUp:paneTxt.includes('Follow-up after cross-device finish'),rev:__digress.conv.rev||0}};
            }})()""")
            check(adopted and srv_after.get('content') == 'tick ' * 30 and 'run' not in srv_after and not b_state['hasStop'] and not b_state['err'] and b_state['hasFollowUp'] and b_state['aborts'] >= 1,
                  'stale hung live stream on B detaches and adopts finished reply + follow-up without overwriting server copy', {'srv': srv_after, 'b': b_state})
            check(len(s.convs()) == 1, '…and creates no conflict copy during cross-device finish sync', list(s.convs().keys()))
            await B.context.close()

            # 4c. Stuck m.run on a non-last message (e.g., corrupted prior state) clears m.run and shows error on 404
            d = s.convs()[cid]
            earlier_mid = next(mid for mid in d['order']['main'][:-1] if d['msgs'][mid]['role'] == 'assistant')
            d['msgs'][earlier_mid]['content'] = ''
            d['msgs'][earlier_mid].pop('model', None)
            d['msgs'][earlier_mid].pop('error', None)
            d['msgs'][earlier_mid]['run'] = 'deadbeef00000000deadbeef00000001'
            req(base, 'PUT', f'/api/store/convs/{cid}', d)
            await A.reload()
            cleaned = await soon(A, f"()=>{{const m=window.__digress&&__digress.conv&&__digress.conv.msgs[{json.dumps(earlier_mid)}];return !!(m&&!m.pending&&!m.run&&m.error)}}", timeout=10000)
            await poll(lambda: 'run' not in s.convs()[cid]['msgs'][earlier_mid], timeout=8)
            check(cleaned and 'run' not in s.convs()[cid]['msgs'][earlier_mid],
                  'stuck m.run on a non-last message clears m.run and shows error on 404 instead of staying silently blank',
                  s.convs()[cid]['msgs'][earlier_mid])

            await A.context.close()

            # 5. Mobile pane widths: subtle peek (94vw) when another pane is to the right, full width when rightmost
            mctx = await b.new_context(viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True)
            M = await s.window(mctx)
            await s.ask(M, 'Mobile width check')
            await frames(M, 2)
            w_single = await M.evaluate("Math.round(document.querySelector('.pane[data-tid=main]').getBoundingClientRect().width)")
            check(w_single >= 370, f'mobile single pane fills screen width ({w_single}px on 390px viewport)', w_single)

            # Open a side branch to the right of main
            await M.locator('.pane[data-tid="main"] .msg.assistant [data-act="wbranch"]').last.click()
            await M.locator('.pane[data-tid="main"] textarea').fill('Side branch one')
            await M.locator('.pane[data-tid="main"] textarea').press('Enter')
            await soon(M, "()=>document.querySelectorAll('#panes > .pane:not(.rail)').length===2", timeout=5000)
            await frames(M, 3)
            w_pair = await M.evaluate("""()=>[...document.querySelectorAll('#panes > .pane:not(.rail)')].map(e=>Math.round(e.getBoundingClientRect().width))""")
            check(360 <= w_pair[0] <= 370 and w_pair[1] >= 372,
                  f'mobile 2 panes: left pane has subtle 94vw peek ({w_pair[0]}px), rightmost pane fills full width ({w_pair[1]}px)', w_pair)

            # Open a 3rd pane via the actual UI (a second side branch from main)
            await M.locator('.pane[data-tid="main"] .msg.assistant [data-act="wbranch"]').last.click()
            await M.locator('.pane[data-tid="main"] textarea').fill('Side branch two')
            await M.locator('.pane[data-tid="main"] textarea').press('Enter')
            await soon(M, "()=>document.querySelectorAll('#panes > .pane:not(.rail)').length>=3", timeout=5000)
            await frames(M, 3)
            w_triple = await M.evaluate("""()=>[...document.querySelectorAll('#panes > .pane:not(.rail)')].map(e=>Math.round(e.getBoundingClientRect().width))""")
            check(360 <= w_triple[0] <= 370 and 360 <= w_triple[1] <= 370 and w_triple[-1] >= 372,
                  f'mobile 3 panes: non-rightmost panes have subtle peek ({w_triple[:-1]}), rightmost fills full width ({w_triple[-1]}px)', w_triple)

            await mctx.close()
            check(not s.errs, 'no page errors', s.errs[:3])
            await b.close()
    finally:
        proc.terminate()
        shutil.rmtree(tmp, ignore_errors=True)
    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)


asyncio.run(main())
