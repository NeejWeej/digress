"""Cross-conversation Cmd+K switcher: strict visit order, exact conversation resume, branch drill-in,
live split preview, stationary filter pills (Recent/Ready/Marked/Pinned & All/Ready/Marked),
on-demand run status check (0 requests when idle; flips Writing -> Ready when done; degrades cleanly offline),
and Back history preserved across sidebar conversation switches. Asserts and exits non-zero."""
import asyncio, json, sys, time
from playwright.async_api import async_playwright
from common import launch_args, goto_app, booted, soon, frames, settle

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:320])
    if not ok:
        fails.append(name)

NOW = int(time.time() * 1000)
MIN = 60 * 1000

def make_convs():
    c_alpha = {
        'id': 'c_alpha', 'title': 'Transformer Notes', 'titleKept': True,
        'created': NOW - 60 * MIN, 'updated': NOW - 5 * MIN, 'rev': 1, 'pinned': True,
        'threads': {
            'main': {'id': 'main', 'parent': None, 'title': 'Main', 'created': NOW - 60 * MIN},
            'br_attn': {
                'id': 'br_attn', 'parent': 'main', 'anchorMsg': 'a2', 'anchorText': 'softmax scaling',
                'anchorRange': {'s': 10, 'e': 25}, 'title': 'Attention Math', 'colorIdx': 0,
                'marked': True, 'created': NOW - 20 * MIN,
            },
            'br_rope': {
                'id': 'br_rope', 'parent': 'main', 'anchorMsg': 'a2', 'anchorText': 'positional',
                'anchorRange': {'s': 30, 'e': 40}, 'title': 'RoPE Intuition', 'colorIdx': 1,
                'created': NOW - 15 * MIN,
            },
        },
        'order': {'main': ['a1', 'a2'], 'br_attn': ['a3', 'a4'], 'br_rope': ['a5', 'a6']},
        'msgs': {
            'a1': {'id': 'a1', 'thread': 'main', 'role': 'user', 'content': 'Explain self-attention clearly', 'ts': NOW - 60 * MIN},
            'a2': {'id': 'a2', 'thread': 'main', 'role': 'assistant', 'content': 'Attention uses softmax scaling and positional encodings.', 'ts': NOW - 59 * MIN},
            'a3': {'id': 'a3', 'thread': 'br_attn', 'role': 'user', 'content': 'Why divide by sqrt(d_k)?', 'ts': NOW - 20 * MIN, 'marks': {'q': True}},
            'a4': {'id': 'a4', 'thread': 'br_attn', 'role': 'assistant', 'content': 'Dividing keeps dot product variance at 1 so softmax does not saturate.', 'ts': NOW - 19 * MIN},
            'a5': {'id': 'a5', 'thread': 'br_rope', 'role': 'user', 'content': 'How does rotary embedding work?', 'ts': NOW - 15 * MIN},
            'a6': {'id': 'a6', 'thread': 'br_rope', 'role': 'assistant', 'content': 'RoPE rotates query and key pairs by position-dependent angles.', 'ts': NOW - 14 * MIN},
        },
    }
    c_beta = {
        'id': 'c_beta', 'title': 'CUDA Kernels', 'titleKept': True,
        'created': NOW - 50 * MIN, 'updated': NOW - 10 * MIN, 'rev': 1,
        'threads': {
            'main': {'id': 'main', 'parent': None, 'title': 'Main', 'created': NOW - 50 * MIN},
            'br_warp': {
                'id': 'br_warp', 'parent': 'main', 'anchorMsg': 'b2', 'anchorText': 'warp',
                'anchorRange': {'s': 4, 'e': 8}, 'title': 'Warp Divergence', 'colorIdx': 2,
                'created': NOW - 12 * MIN,
            },
        },
        'order': {'main': ['b1', 'b2'], 'br_warp': ['b3', 'b4']},
        'msgs': {
            'b1': {'id': 'b1', 'thread': 'main', 'role': 'user', 'content': 'Explain GPU warps', 'ts': NOW - 50 * MIN},
            'b2': {'id': 'b2', 'thread': 'main', 'role': 'assistant', 'content': 'A warp executes 32 threads in lockstep on an SM.', 'ts': NOW - 49 * MIN},
            'b3': {'id': 'b3', 'thread': 'br_warp', 'role': 'user', 'content': 'What hurts occupancy?', 'ts': NOW - 12 * MIN},
            'b4': {'id': 'b4', 'thread': 'br_warp', 'role': 'assistant', 'content': 'Register pressure and shared memory limits cap active warps.', 'ts': NOW - 11 * MIN},
        },
    }
    c_gamma = {
        'id': 'c_gamma', 'title': 'Linear Algebra Notes', 'titleKept': True,
        'created': NOW - 40 * MIN, 'updated': NOW - 30 * MIN, 'rev': 1, 'marked': True,
        'threads': {
            'main': {'id': 'main', 'parent': None, 'title': 'Main', 'created': NOW - 40 * MIN},
        },
        'order': {'main': ['g1', 'g2']},
        'msgs': {
            'g1': {'id': 'g1', 'thread': 'main', 'role': 'user', 'content': 'What is SVD geometrically?', 'ts': NOW - 40 * MIN},
            'g2': {'id': 'g2', 'thread': 'main', 'role': 'assistant', 'content': 'Rotate, scale along orthogonal axes, and rotate again.', 'ts': NOW - 39 * MIN},
        },
    }
    c_delta = {
        'id': 'c_delta', 'title': 'Rust Lifetimes', 'titleKept': True,
        'created': NOW - 35 * MIN, 'updated': NOW - 2 * MIN, 'rev': 1,
        'threads': {
            'main': {'id': 'main', 'parent': None, 'title': 'Main', 'created': NOW - 35 * MIN},
        },
        'order': {'main': ['d1', 'd2']},
        'msgs': {
            'd1': {'id': 'd1', 'thread': 'main', 'role': 'user', 'content': 'Explain borrow checker lifetimes', 'ts': NOW - 35 * MIN},
            'd2': {'id': 'd2', 'thread': 'main', 'role': 'assistant', 'content': 'Lifetimes ensure every reference stays valid for as long as it is used.', 'ts': NOW - 2 * MIN},
        },
    }
    return c_alpha, c_beta, c_gamma, c_delta

def seed_script():
    c_alpha, c_beta, c_gamma, c_delta = make_convs()
    ui_alpha = {'layout': 'cols', 'view': 'panes', 'open': ['main', 'br_attn'], 'collapsed': [], 'sizes': {}}
    ui_beta = {'layout': 'cols', 'view': 'panes', 'open': ['main', 'br_warp'], 'collapsed': [], 'sizes': {}}
    ui_gamma = {'layout': 'cols', 'view': 'panes', 'open': ['main'], 'collapsed': [], 'sizes': {}}
    visits = {
        'c_alpha': [{'key': 'br_attn', 'tid': 'br_attn', 'mid': 'a3', 'page': 0, 'wikiSlug': '', 'kind': 'msg', 'title': 'Attention Math', 'sub': 'Why divide by sqrt(d_k)?', 'ts': NOW - 3 * MIN, 'count': 2}],
        'c_beta': [{'key': 'br_warp', 'tid': 'br_warp', 'mid': 'b3', 'page': 0, 'wikiSlug': '', 'kind': 'msg', 'title': 'Warp Divergence', 'sub': 'What hurts occupancy?', 'ts': NOW - 6 * MIN, 'count': 1}],
        'c_gamma': [{'key': 'main', 'tid': 'main', 'mid': 'g1', 'page': 0, 'wikiSlug': '', 'kind': 'msg', 'title': 'Main', 'sub': 'What is SVD geometrically?', 'ts': NOW - 1 * MIN, 'count': 1}],
    }
    conv_visits = {'c_gamma': NOW - 1 * MIN, 'c_alpha': NOW - 3 * MIN, 'c_beta': NOW - 6 * MIN}
    return (
        "try{if(window===window.top&&!sessionStorage.getItem('seeded')){sessionStorage.setItem('seeded','1');"
        "localStorage.removeItem('digress:unread');localStorage.removeItem('digress:palprev');"
        f"localStorage.setItem('fakesrv:convs/c_alpha',{json.dumps(json.dumps(c_alpha))});"
        f"localStorage.setItem('fakesrv:convs/c_beta',{json.dumps(json.dumps(c_beta))});"
        f"localStorage.setItem('fakesrv:convs/c_gamma',{json.dumps(json.dumps(c_gamma))});"
        f"localStorage.setItem('fakesrv:convs/c_delta',{json.dumps(json.dumps(c_delta))});"
        f"localStorage.setItem('fakesrv:layout/c_alpha',{json.dumps(json.dumps({'devices': {'d1': {'at': NOW, 'ui': ui_alpha}}}))});"
        f"localStorage.setItem('fakesrv:layout/c_beta',{json.dumps(json.dumps({'devices': {'d1': {'at': NOW, 'ui': ui_beta}}}))});"
        f"localStorage.setItem('fakesrv:layout/c_gamma',{json.dumps(json.dumps({'devices': {'d1': {'at': NOW, 'ui': ui_gamma}}}))});"
        f"localStorage.setItem('digress:visits',{json.dumps(json.dumps(visits))});"
        f"localStorage.setItem('digress:conv-visits',{json.dumps(json.dumps(conv_visits))});"
        "}}catch(_){}"
    )

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())
        ctx = await b.new_context(viewport={'width': 1320, 'height': 840})
        pg = await ctx.new_page()
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.add_init_script("window.fakeLLM={use:async()=>null}")
        await pg.add_init_script(seed_script())
        await goto_app(pg)
        await booted(pg)

        # Open c_gamma first via sidebar so it's the active conversation (leaving c_alpha as #1 recent, c_beta as #2)
        await pg.locator('#clist .citem[data-conv="c_gamma"]').click()
        await soon(pg, "() => __digress.conv && __digress.conv.id === 'c_gamma'")
        # Reset exact visit timestamps so c_alpha is strictly #1 previous, c_beta is #2
        await pg.evaluate(f"localStorage.setItem('digress:conv-visits', JSON.stringify({{c_gamma: {NOW}, c_alpha: {NOW - 2*MIN}, c_beta: {NOW - 5*MIN}}}))")
        await pg.reload()
        await booted(pg)
        await pg.locator('#clist .citem[data-conv="c_gamma"]').click()
        await soon(pg, "() => __digress.conv && __digress.conv.id === 'c_gamma'")

        # 1. Open Cmd+K with no pending runs -> 0 run-status network calls, strict visit order, preview visible
        await pg.evaluate("window.__runStatusChecks = 0")
        await pg.keyboard.press('Control+k')
        await pg.locator('#pal.show').wait_for()
        await pg.locator('#palRes .pr-conv').first.wait_for()
        checks0 = await pg.evaluate("window.__runStatusChecks || 0")
        check('0 run-status requests when no remote runs are tracked', checks0 == 0, checks0)

        titles = await pg.locator('#palRes .pr-conv .pr-title').all_inner_texts()
        check('empty Cmd+K lists current conv first, then visited convs in strict visit order, then Recently updated',
              titles == ['Linear Algebra Notes', 'Transformer Notes', 'CUDA Kernels', 'Rust Lifetimes'], titles)
        day_heads = await pg.locator('#palRes .tl-day').all_inner_texts()
        check('Recently visited and Recently updated are split into distinct timeline sections',
              [h.strip().lower() for h in day_heads] == ['recently visited', 'recently updated'], day_heads)
        cur_row_txt = await pg.locator('#palRes .pr-conv').first.inner_text()
        check('current conversation row is badged Current and shows its live place',
              'Current' in cur_row_txt and 'Main thread' in cur_row_txt, cur_row_txt)
        sel_cid = await pg.locator('#palRes .pr-conv.sel').get_attribute('data-cid')
        check('previous visited conversation is pre-selected so Cmd+K -> Enter still bounces back in one keystroke',
              sel_cid == 'c_alpha', sel_cid)
        filt_labels = await pg.locator('#palFiltSeg .brf-btn').all_inner_texts()
        check('stationary filter pills always show Recent / Ready / Marked / Pinned',
              all(any(w in t for t in filt_labels) for w in ['Recent', 'Ready', 'Marked', 'Pinned']), filt_labels)
        check('Preview pane is shown by default on desktop and previews selected conversation',
              await pg.locator('#palPrev').is_visible()
              and 'Transformer Notes' in await pg.locator('#palPrev').inner_text())

        # Unvisited conversation preview says Updated (not Visited)
        await pg.locator('#palRes .pr-conv[data-cid="c_delta"]').hover()
        await pg.wait_for_function("() => document.querySelector('#palPrev')?.innerText.includes('Rust Lifetimes')")
        delta_prev = await pg.locator('#palPrev').inner_text()
        check('unvisited conversation preview says Updated, not Visited',
              'Updated' in delta_prev and 'Visited' not in delta_prev, delta_prev[:180])
        # Move selection back to c_alpha (index 1) for the Enter bounce test
        await pg.locator('#palRes .pr-conv[data-cid="c_alpha"]').hover()
        await pg.wait_for_function("() => document.querySelector('#palRes .pr-conv.sel')?.dataset.cid === 'c_alpha'")

        # 2. Cmd+K -> Enter bounces straight to previous chat (c_alpha) and preserves its open panes (main + br_attn)
        await pg.keyboard.press('Enter')
        await soon(pg, "() => !document.querySelector('#pal.show') && __digress.conv && __digress.conv.id === 'c_alpha'")
        open_alpha = await pg.evaluate("__digress.conv.ui.open")
        check('Cmd+K -> Enter resumes previous conversation with its saved open panes intact',
              'main' in open_alpha and 'br_attn' in open_alpha, open_alpha)

        # 3. Back chip works across Cmd+K switches and sidebar switches
        await pg.locator('#plist .citem[data-conv="c_alpha"], #clist .citem[data-conv="c_beta"]').first.wait_for()
        await pg.locator('#clist .citem[data-conv="c_beta"]').click()
        await soon(pg, "() => __digress.conv && __digress.conv.id === 'c_beta'")
        check('Back chip stays visible after sidebar conversation switch',
              await pg.locator('#backChip.show').count() == 1)
        await pg.locator('#backGo').click()
        await soon(pg, "() => __digress.conv && __digress.conv.id === 'c_alpha'")
        check('Back button returns cleanly to c_alpha after sidebar switch',
              await pg.evaluate("__digress.conv.id") == 'c_alpha')

        # 4. Drill into another conversation (c_beta) via ArrowRight, filter its branches, and Backspace back out
        await pg.keyboard.press('Control+k')
        await pg.locator('#pal.show').wait_for()
        await pg.locator('#palRes .pr-conv').first.wait_for()
        sel_cid2 = await pg.locator('#palRes .pr-conv.sel').get_attribute('data-cid')
        check('after bouncing from c_beta back to c_alpha, c_beta is pre-selected right below Current',
              sel_cid2 == 'c_beta', sel_cid2)
        await pg.keyboard.press('ArrowRight')
        await pg.wait_for_function("() => document.querySelector('#palScopeBtn')?.classList.contains('drilled')")
        await pg.locator('#palRes .pr-br').first.wait_for()
        scope_txt = await pg.locator('#palScopeBtn').inner_text()
        check('ArrowRight drills into the selected conversation with a scope pill',
              'CUDA Kernels' in scope_txt, scope_txt)
        br_titles = await pg.locator('#palRes .pr-br .pr-title').all_inner_texts()
        check('drilled-in view lists that conversation’s branches',
              'Warp Divergence' in br_titles, br_titles)
        await pg.locator('#palIn').fill('Warp')
        await pg.wait_for_function("() => [...document.querySelectorAll('#palRes .pr-br .pr-title')].some(e => e.textContent.includes('Warp'))")
        await pg.locator('#palIn').fill('')
        await pg.keyboard.press('Backspace')
        await pg.wait_for_function("() => !document.querySelector('#palScopeBtn')?.classList.contains('drilled')")
        check('Backspace on empty input pops back out to Everywhere',
              (await pg.locator('#palScopeBtn').inner_text()).strip() == 'Everywhere')

        # 5. Marked filter at top level shows marked conversations & supports drilling into Marked items
        await pg.locator('#palFiltSeg [data-pfilt="marked"]').click()
        await frames(pg)
        mk_titles = await pg.locator('#palRes .pr-conv .pr-title').all_inner_texts()
        check('Marked filter shows marked conversations (c_alpha and c_gamma, not c_beta)',
              'Transformer Notes' in mk_titles and 'Linear Algebra Notes' in mk_titles and 'CUDA Kernels' not in mk_titles, mk_titles)

        # 6. Preview toggle hides/shows preview cleanly
        await pg.locator('#palPrevTog').click()
        await frames(pg)
        check('Preview toggle hides #palPrev for streamlined launcher mode', await pg.locator('#palPrev').is_hidden())
        await pg.locator('#palPrevTog').click()
        await frames(pg)
        check('Preview toggle brings #palPrev back', await pg.locator('#palPrev').is_visible())
        await pg.keyboard.press('Escape')
        await pg.wait_for_function("() => !document.querySelector('#pal.show')")

        # 7. On-demand run status check: seed an in-flight run on c_beta (whose b4 msg is already done on server!)
        await pg.evaluate(f"""() => {{
            window.__runStatusChecks = 0;
            localStorage.setItem('digress:unread', JSON.stringify({{
                c_beta: {{ u: [], r: {{ br_warp: {{ mid: 'b4', run: 'deadbeefdeadbeefdeadbeefdeadbeef', ts: {NOW - 5000} }} }}, at: {NOW} }}
            }}));
        }}""")
        await pg.keyboard.press('Control+k')
        await pg.locator('#pal.show').wait_for()
        await pg.wait_for_function("() => document.querySelector('#palRes .pr-conv[data-cid=\"c_beta\"] .pr-st.ready') !== null")
        checks1 = await pg.evaluate("window.__runStatusChecks || 0")
        check('tracked remote run triggers 1 on-demand status check and flips Writing -> Ready',
              checks1 == 1, checks1)
        ready_cnt = await pg.locator('#palFiltSeg [data-pfilt="ready"] .brf-cnt').inner_text()
        check('Ready filter badge updates to 1', ready_cnt.strip() == '1', ready_cnt)
        await pg.keyboard.press('Escape')
        await pg.wait_for_function("() => !document.querySelector('#pal.show')")

        # Next Cmd+K open makes 0 run-status requests because the finished run was promoted to unread
        await pg.evaluate("window.__runStatusChecks = 0")
        await pg.keyboard.press('Control+k')
        await pg.locator('#pal.show').wait_for()
        await frames(pg)
        checks2 = await pg.evaluate("window.__runStatusChecks || 0")
        check('subsequent Cmd+K open makes 0 requests once run promoted to Ready', checks2 == 0, checks2)
        await pg.keyboard.press('Escape')
        await pg.wait_for_function("() => !document.querySelector('#pal.show')")

        # 8. Spotty/offline connection: tracked remote run degrades cleanly to "Left replying" with zero errors
        await pg.evaluate(f"""() => {{
            window.fakeOffline = true;
            localStorage.setItem('digress:unread', JSON.stringify({{
                c_beta: {{ u: [], r: {{ br_warp: {{ mid: 'b4', run: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', ts: {NOW - 5000} }} }}, at: {NOW} }}
            }}));
        }}""")
        await pg.keyboard.press('Control+k')
        await pg.locator('#pal.show').wait_for()
        await pg.wait_for_function("() => document.querySelector('#palRes .pr-conv[data-cid=\"c_beta\"] .pr-st.unverified') !== null")
        unv_txt = await pg.locator('#palRes .pr-conv[data-cid="c_beta"] .pr-st.unverified').inner_text()
        check('offline/unreachable run check degrades cleanly to muted "Left replying" badge',
              'Left replying' in unv_txt, unv_txt)

        check('no page errors', not errs, errs[:3])
        await ctx.close()
        await b.close()
    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
