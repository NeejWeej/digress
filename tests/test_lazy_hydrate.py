"""Unified lazy hydration (hydrateRich) for interactive widgets, Mermaid diagrams, and LaTeX:
  - Collapsed panes (both stacked .rail-stack and single .pane.rail) defer loading KaTeX, Mermaid, and
    QuickJS widgets until expanded.
  - Expanding one or multiple stacked panes at once starts widgets (including widget LaTeX) and draws
    Mermaid diagrams.
  - Collapsing a live widget pane into a .rail-stack, closing and reopening it (msgCache hit), or shrinking
    and re-expanding a Canvas card (cvMsgCache hit) revives the widget cleanly with its saved state.
  - Switching themes while a Mermaid pane is detached in .rail-stack re-renders it in the new theme when
    expanded.
Uses the real server so widget-frame.html and lib/ are served as in production. Asserts and exits non-zero."""
import asyncio, os, shutil, sys, tempfile
from playwright.async_api import async_playwright
from common import BOOT_WATCH, launch_args, booted, soon
from test_server import FAKES, start, req

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:400])
    if not ok: fails.append(name)

WIDGET_COUNTER = """```widget
function init() { return { n: 0 }; }
function update(s, e) {
  if (e.type === 'click' && e.id === 'inc') return { n: s.n + 1 };
  return s;
}
function view(s) {
  return '<div class="w-row"><button data-click="inc">Count: ' + s.n + '</button> ' + tex('n = ' + s.n) + '</div>';
}
```"""

MERMAID_A = """```mermaid
flowchart LR
  A[Alpha] --> B[Beta]
```"""

MERMAID_B = """```mermaid
flowchart TD
  X[Input] --> Y[Output]
```"""

CONV_STACK_DIAG = {
    'id': 'cStackDiag', 'title': 'Stacked Diagrams', 'created': 1, 'updated': 4, 'nextColor': 3,
    'threads': {
        'main': {'id': 'main', 'parent': None, 'title': 'Main thread', 'colorIdx': -1},
        'b1': {'id': 'b1', 'parent': 'main', 'anchorMsg': 'a1', 'anchorText': 'first branch', 'title': 'Widget 1', 'colorIdx': 0, 'created': 2},
        'b2': {'id': 'b2', 'parent': 'main', 'anchorMsg': 'a1', 'anchorText': 'second branch', 'title': 'Mermaid 2', 'colorIdx': 1, 'created': 3},
        'b3': {'id': 'b3', 'parent': 'main', 'anchorMsg': 'a1', 'anchorText': 'third branch', 'title': 'Both 3', 'colorIdx': 2, 'created': 4},
    },
    'order': {'main': ['u1', 'a1'], 'b1': ['ub1', 'ab1'], 'b2': ['ub2', 'ab2'], 'b3': ['ub3', 'ab3']},
    'msgs': {
        'u1': {'id': 'u1', 'thread': 'main', 'role': 'user', 'content': 'q', 'ver': 0},
        'a1': {'id': 'a1', 'thread': 'main', 'role': 'assistant', 'content': 'Plain text linking to first branch, second branch, and third branch.', 'ver': 0},
        'ub1': {'id': 'ub1', 'thread': 'b1', 'role': 'user', 'content': 'q1', 'ver': 0},
        'ab1': {'id': 'ab1', 'thread': 'b1', 'role': 'assistant', 'content': 'Interactive counter:\n\n' + WIDGET_COUNTER, 'ver': 0},
        'ub2': {'id': 'ub2', 'thread': 'b2', 'role': 'user', 'content': 'q2', 'ver': 0},
        'ab2': {'id': 'ab2', 'thread': 'b2', 'role': 'assistant', 'content': 'Flowchart:\n\n' + MERMAID_A, 'ver': 0},
        'ub3': {'id': 'ub3', 'thread': 'b3', 'role': 'user', 'content': 'q3', 'ver': 0},
        'ab3': {'id': 'ab3', 'thread': 'b3', 'role': 'assistant', 'content': 'Both:\n\n' + MERMAID_B + '\n\n' + WIDGET_COUNTER, 'ver': 0},
    },
    'ui': {'open': ['main', 'b1', 'b2', 'b3'], 'collapsed': ['b1', 'b2', 'b3'], 'layout': 'cols', 'view': 'panes', 'sizes': {}},
}

CONV_SINGLE_RAIL = {
    'id': 'cSingleRail', 'title': 'Single Collapsed Rail', 'created': 1, 'updated': 5, 'nextColor': 1,
    'threads': {
        'main': {'id': 'main', 'parent': None, 'title': 'Main thread', 'colorIdx': -1},
        'b1': {'id': 'b1', 'parent': 'main', 'anchorMsg': 'a1', 'anchorText': 'single collapsed', 'title': 'Single Rail', 'colorIdx': 0, 'created': 2},
    },
    'order': {'main': ['u1', 'a1'], 'b1': ['ub1', 'ab1']},
    'msgs': {
        'u1': {'id': 'u1', 'thread': 'main', 'role': 'user', 'content': 'q', 'ver': 0},
        'a1': {'id': 'a1', 'thread': 'main', 'role': 'assistant', 'content': 'Plain text with single collapsed branch.', 'ver': 0},
        'ub1': {'id': 'ub1', 'thread': 'b1', 'role': 'user', 'content': 'q1', 'ver': 0},
        'ab1': {'id': 'ab1', 'thread': 'b1', 'role': 'assistant', 'content': 'Both:\n\n' + MERMAID_A + '\n\n' + WIDGET_COUNTER, 'ver': 0},
    },
    'ui': {'open': ['main', 'b1'], 'collapsed': ['b1'], 'layout': 'cols', 'view': 'panes', 'sizes': {}},
}


async def main():
    tmp = tempfile.mkdtemp()
    proc, base = start({'DATA_DIR': os.path.join(tmp, 'data'), 'LLM_PROVIDER': 'claude-code', 'CLAUDE_BIN': os.path.join(FAKES, 'fake-claude.mjs')})
    try:
        assert req(base, 'PUT', '/api/store/convs/cStackDiag', CONV_STACK_DIAG)[0] == 200
        assert req(base, 'PUT', '/api/store/convs/cSingleRail', CONV_SINGLE_RAIL)[0] == 200
        async with async_playwright() as p:
            b = await p.chromium.launch(**launch_args())
            errs = []

            # 1. Stacked collapsed panes defer KaTeX, Mermaid, and QuickJS until expanded;
            #    expanding one or expanding all renders and activates them cleanly.
            ctx = await b.new_context(viewport={'width': 1360, 'height': 850})
            pg = await ctx.new_page()
            pg.on('pageerror', lambda e: errs.append(str(e)))
            reqs = []
            pg.on('request', lambda r: reqs.append(r.url))
            await pg.add_init_script(BOOT_WATCH)
            await pg.goto(base + '/#c=cStackDiag')
            await booted(pg)
            await pg.locator('#panes > .rail-stack').wait_for()
            await pg.evaluate('window.__digress.widgetsIdle()')
            check('stacked collapsed panes defer fetching KaTeX, Mermaid, and QuickJS',
                  not any('katex' in u or 'mermaid' in u or 'quickjs' in u for u in reqs),
                  [u for u in reqs if any(k in u for k in ('katex', 'mermaid', 'quickjs'))])

            # Expand b1 (widget with LaTeX) via anchor in main
            await pg.locator('.pane[data-tid=main] .anchor[data-tid=b1]').first.click()
            await pg.locator('.pane[data-tid=b1]').wait_for()
            await soon(pg, "() => !!document.querySelector('.pane[data-tid=b1] .wg-box:not(.wg-wait) button[data-click=inc]')", timeout=30000)
            await soon(pg, "() => document.querySelectorAll('.pane[data-tid=b1] .wg-box .w-tex .katex').length === 1", timeout=15000)
            b1_btn = pg.locator('.pane[data-tid=b1] .wg-box button[data-click=inc]')
            check('expanding stacked widget pane renders widget + widget LaTeX without loading Mermaid',
                  (await b1_btn.text_content()) == 'Count: 0' and not any('mermaid' in u for u in reqs),
                  {'btn': await b1_btn.text_content(), 'mm': [u for u in reqs if 'mermaid' in u]})
            await b1_btn.click()
            await soon(pg, "() => document.querySelector('.pane[data-tid=b1] .wg-box button[data-click=inc]')?.textContent === 'Count: 1'", timeout=10000)
            check('widget expanded from stack responds to clicks', True)

            # Expand b2 (Mermaid) and b3 (Mermaid + widget) at once via .rail-stack -> Expand all
            await pg.locator('#panes > .rail-stack').click()
            await pg.locator('.rspop [data-unstack-all]').click()
            await pg.locator('.pane[data-tid=b2]').wait_for()
            await pg.locator('.pane[data-tid=b3]').wait_for()
            await soon(pg, "() => !!document.querySelector('.pane[data-tid=b2] .mermaid-box[data-done=\"1\"] .mm-view svg') && !!document.querySelector('.pane[data-tid=b3] .mermaid-box[data-done=\"1\"] .mm-view svg')", timeout=25000)
            await soon(pg, "() => !!document.querySelector('.pane[data-tid=b3] .wg-box:not(.wg-wait) button[data-click=inc]')", timeout=25000)
            b3_btn = pg.locator('.pane[data-tid=b3] .wg-box button[data-click=inc]')
            await b3_btn.click()
            await soon(pg, "() => document.querySelector('.pane[data-tid=b3] .wg-box button[data-click=inc]')?.textContent === 'Count: 1'", timeout=10000)
            check('Expand all renders Mermaid and activates widgets across multiple stacked panes at once', True)

            # 2. Collapse b1 and b2 into a .rail-stack (detaching both!), switch theme while stacked,
            #    then expand both: b1's widget must revive live with Count: 1 -> 2, and b2's Mermaid
            #    must re-render in the new dark theme.
            b2_theme_before = await pg.evaluate("document.querySelector('.pane[data-tid=b2] .mermaid-box').dataset.mmTheme")
            b2_svg_before = await pg.evaluate("document.querySelector('.pane[data-tid=b2] .mermaid-box .mm-view svg').outerHTML")
            await pg.locator('.pane[data-tid=b1] [data-act=collapse]').click()
            await pg.locator('.pane[data-tid=b2] [data-act=collapse]').click()
            await pg.locator('#panes > .rail-stack').wait_for()
            check('collapsing adjacent widget + Mermaid panes folds them into a detached stack',
                  await pg.locator('.pane[data-tid=b1]').count() == 0 and await pg.locator('.pane[data-tid=b2]').count() == 0)

            # Switch to dark theme while b2 is detached in the stack (b3 is visible and re-renders now)
            await pg.locator('#themeB').click()
            await pg.locator('.thmenu.open .thgrp[data-g=dark]').click()
            await pg.locator('.thmenu.open button[data-theme=dark]').click()
            await pg.keyboard.press('Escape')
            await soon(pg, "() => document.querySelector('.pane[data-tid=b3] .mermaid-box')?.dataset.mmTheme === 'dark|dark'", timeout=20000)

            # Re-expand b1 and b2 at once from the stack
            await pg.locator('#panes > .rail-stack').click()
            await pg.locator('.rspop [data-unstack-all]').click()
            await pg.locator('.pane[data-tid=b1]').wait_for()
            await pg.locator('.pane[data-tid=b2]').wait_for()
            await soon(pg, "() => document.querySelector('.pane[data-tid=b2] .mermaid-box')?.dataset.mmTheme === 'dark|dark'", timeout=20000)
            b2_svg_after = await pg.evaluate("document.querySelector('.pane[data-tid=b2] .mermaid-box .mm-view svg').outerHTML")
            check('Mermaid pane re-renders in the new theme when expanded after a theme switch while stacked',
                  b2_theme_before != 'dark|dark' and b2_svg_after != b2_svg_before,
                  {'before': b2_theme_before})

            await pg.evaluate('window.__digress.widgetsIdle()')
            b1_btn = pg.locator('.pane[data-tid=b1] .wg-box button[data-click=inc]')
            check('widget revived from stack keeps its saved state (Count: 1)',
                  (await b1_btn.text_content()) == 'Count: 1', await b1_btn.text_content())
            await b1_btn.click()
            await soon(pg, "() => document.querySelector('.pane[data-tid=b1] .wg-box button[data-click=inc]')?.textContent === 'Count: 2'", timeout=10000)
            check('widget revived from stack is interactive (Count: 1 -> 2)', True)

            # 3. Close b1 and reopen it (msgCache hit): widget must revive live with Count: 2 -> 3
            await pg.locator('.pane[data-tid=b1] [data-act=close]').click()
            await soon(pg, "() => document.querySelectorAll('.pane[data-tid=b1]').length === 0")
            await pg.locator('.pane[data-tid=main] .anchor[data-tid=b1]').first.click()
            await pg.locator('.pane[data-tid=b1]').wait_for()
            await pg.evaluate('window.__digress.widgetsIdle()')
            await pg.locator('.pane[data-tid=b1] .wg-box button[data-click=inc]').click()
            await soon(pg, "() => document.querySelector('.pane[data-tid=b1] .wg-box button[data-click=inc]')?.textContent === 'Count: 3'", timeout=10000)
            check('closing and reopening a widget pane (msgCache hit) revives it with saved state', True)

            # 4. Canvas card: expand -> interact -> shrink -> re-expand (cvMsgCache hit) revives widget
            await pg.locator('#viewSeg [data-v=canvas]').click()
            await pg.locator('#cv .cnode[data-ctid=b1] [data-cact=exp]').click()
            await soon(pg, "() => !!document.querySelector('#cv .cnode[data-ctid=b1] .wg-box:not(.wg-wait) button[data-click=inc]')", timeout=25000)
            await pg.locator('#cv .cnode[data-ctid=b1] .wg-box button[data-click=inc]').click()
            await soon(pg, "() => document.querySelector('#cv .cnode[data-ctid=b1] .wg-box button[data-click=inc]')?.textContent === 'Count: 4'", timeout=10000)
            # Shrink b1 card (detaches cvMsgCache element, sweep closes its worker), then re-expand
            await pg.locator('#cv .cnode[data-ctid=b1] [data-cact=exp]').click()
            await soon(pg, "() => !document.querySelector('#cv .cnode[data-ctid=b1] .wg-box')")
            await pg.locator('#cv .cnode[data-ctid=b1] [data-cact=exp]').click()
            await soon(pg, "() => !!document.querySelector('#cv .cnode[data-ctid=b1] .wg-box button[data-click=inc]')", timeout=15000)
            await pg.evaluate('window.__digress.widgetsIdle()')
            await pg.locator('#cv .cnode[data-ctid=b1] .wg-box button[data-click=inc]').click()
            await soon(pg, "() => document.querySelector('#cv .cnode[data-ctid=b1] .wg-box button[data-click=inc]')?.textContent === 'Count: 5'", timeout=10000)
            check('shrinking and re-expanding a Canvas widget card (cvMsgCache hit) revives it live', True)
            await ctx.close()

            # 5. Single collapsed pane (.pane.rail) on load: defers Mermaid and QuickJS until clicked open
            ctx2 = await b.new_context(viewport={'width': 1360, 'height': 850})
            pg = await ctx2.new_page()
            pg.on('pageerror', lambda e: errs.append(str(e)))
            reqs2 = []
            pg.on('request', lambda r: reqs2.append(r.url))
            await pg.add_init_script(BOOT_WATCH)
            await pg.goto(base + '/#c=cSingleRail')
            await booted(pg)
            await pg.locator('.pane.rail[data-tid=b1]').wait_for()
            await pg.evaluate('window.__digress.widgetsIdle()')
            check('single collapsed .pane.rail defers Mermaid and QuickJS on load',
                  not any('mermaid' in u or 'quickjs' in u for u in reqs2),
                  [u for u in reqs2 if 'mermaid' in u or 'quickjs' in u])
            await pg.locator('.pane.rail[data-tid=b1]').click()
            await soon(pg, "() => !!document.querySelector('.pane[data-tid=b1]:not(.rail) .mermaid-box[data-done=\"1\"] .mm-view svg')", timeout=25000)
            await soon(pg, "() => !!document.querySelector('.pane[data-tid=b1]:not(.rail) .wg-box:not(.wg-wait) button[data-click=inc]')", timeout=25000)
            await pg.locator('.pane[data-tid=b1] .wg-box button[data-click=inc]').click()
            await soon(pg, "() => document.querySelector('.pane[data-tid=b1] .wg-box button[data-click=inc]')?.textContent === 'Count: 1'", timeout=10000)
            check('expanding a single collapsed .pane.rail draws Mermaid and activates its widget', True)
            await ctx2.close()

            check('no page errors', not errs, errs[:3])
            await b.close()
    finally:
        proc.terminate(); shutil.rmtree(tmp, ignore_errors=True)
    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)


asyncio.run(main())
