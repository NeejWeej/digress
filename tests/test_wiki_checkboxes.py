"""Wiki checkboxes: interactive Markdown task lists and persistent localStorage in sandboxed HTML pages.
  - Markdown Wiki pages render clickable (non-disabled) task checkboxes that toggle `- [ ]` <-> `- [x]`
    in `conv.wiki.pages[id].content`, leave fenced code blocks and stored WIKI branch anchors intact,
    and persist across tab switches and page reloads.
  - Regular chat replies also enable clickable task checkboxes stored in `m.checks` (without mutating
    `m.content`), stay synced across Pane and Canvas views and page reloads, and are stripped on export
    (along with `conv.wiki.state`) so exported copies start unchecked.
  - Sandboxed HTML Wiki pages (`sandbox="allow-scripts"`, no `allow-same-origin`) persist state via
    shimmed `localStorage` / `window.digress.storage` into `conv.wiki.state[pageId]` without touching
    Digress's own origin `localStorage`, survive redundant `renderWikiPane()` redraws without wiping
    live state or throwing `SyntaxError` on top-level `const`, and switch cleanly between HTML pages
    declaring identical `const` identifiers.
Asserts and exits non-zero."""
import asyncio, json, sys
from playwright.async_api import async_playwright
from common import OUT, launch_args, goto_app, booted, soon, saved, frames
from test_pane_zoom import MAP

MD_PAGE = """# Travel Laptop Checklist

Keep this clean before crossing borders.

## Setup
- [ ] Erase All Content and Settings
- [x] Separate Apple Account
  - [ ] Enable Find My
- [ ] Turn on FileVault

```md
- [ ] Fake checkbox inside code fence
```

1. [ ] Ordered step one
2. [x] Ordered step two
"""

HTML_OVERVIEW = """<style>
  .item { display: flex; gap: 8px; padding: 6px; }
</style>
<div class="wrap">
  <h1>Master Checklist</h1>
  <div id="store"></div>
  <div id="count"></div>
  <div id="list"></div>
</div>
<script>
const R = 'overview-const';
const KEY = 'digress-checklist-v1';
let state = {}, persist = true;
try { state = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) { persist = false; }
const save = () => { if (!persist) return; try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { persist = false; } };
document.getElementById('store').textContent = persist ? 'saved' : 'sandbox-blocked';
const ITEMS = ['Wipe Air', 'Test 2FA', 'Fresh backup'];
function render() {
  let done = 0;
  const list = document.getElementById('list');
  list.innerHTML = '';
  ITEMS.forEach((label, i) => {
    const k = 'item-' + i, on = !!state[k];
    if (on) done++;
    const row = document.createElement('div');
    row.className = 'item';
    row.innerHTML = `<input type="checkbox" id="${k}" ${on ? 'checked' : ''}><label for="${k}">${label}</label>`;
    row.querySelector('input').onchange = (e) => { state[k] = e.target.checked; save(); render(); };
    list.appendChild(row);
  });
  document.getElementById('count').textContent = `${done} / ${ITEMS.length} (${R})`;
}
render();
</script>
"""

HTML_SECOND = """<div class="wrap">
  <h1>Second HTML Page</h1>
  <div id="val"></div>
  <button id="inc" type="button">Increment</button>
</div>
<script>
const R = 'second-const';
const KEY = 'digress-checklist-v1';
let n = Number(localStorage.getItem(KEY) || '0');
function draw() { document.getElementById('val').textContent = `${R}:${n}`; }
document.getElementById('inc').onclick = () => { n++; localStorage.setItem(KEY, String(n)); draw(); };
draw();
</script>
"""

SEED_CONV = {
    'id': 'cwiki_chk',
    'title': 'Backup vs. travel laptop separation',
    'created': 1000,
    'updated': 2000,
    'rev': 1,
    'nextColor': 2,
    'threads': {
        'main': {'id': 'main', 'title': 'Main', 'colorIdx': 0},
        'tbr1': {
            'id': 'tbr1', 'parent': 'main', 'anchorMsg': 'WIKI',
            'anchorWikiPage': 'laptop', 'anchorText': 'Erase All Content and Settings',
            'title': 'About erase', 'colorIdx': 1, 'created': 1500,
        },
    },
    'msgs': {
        'm1': {'id': 'm1', 'thread': 'main', 'role': 'user', 'content': 'Give me a travel checklist', 'ts': 1000},
        'm2': {'id': 'm2', 'thread': 'main', 'role': 'assistant', 'content': 'Reply list:\n- [ ] Reply task one\n- [x] Reply task two', 'ts': 1100},
        'm3': {'id': 'm3', 'thread': 'tbr1', 'role': 'user', 'content': 'Does Erase remove FileVault?', 'ts': 1500},
        'm4': {'id': 'm4', 'thread': 'tbr1', 'role': 'assistant', 'content': 'Yes, it wipes the volume cleanly.', 'ts': 1600},
    },
    'order': {'main': ['m1', 'm2'], 'tbr1': ['m3', 'm4']},
    'wiki': {
        'pages': {
            'overview': {'id': 'overview', 'title': 'Overview', 'kind': 'html', 'content': HTML_OVERVIEW, 'updated': 2000},
            'laptop': {'id': 'laptop', 'title': 'Travel Laptop', 'kind': 'md', 'content': MD_PAGE, 'updated': 2000},
            'second': {'id': 'second', 'title': 'Second HTML', 'kind': 'html', 'content': HTML_SECOND, 'updated': 2000},
        },
        'order': ['overview', 'laptop', 'second'],
        'done': {'main': 'm2'},
        'updated': 2000,
    },
}

SEED_LAYOUT = {
    'devices': {
        'd1': {
            'at': 2000,
            'ui': {'open': ['wiki', 'main'], 'collapsed': [], 'layout': 'cols', 'view': 'panes', 'sizes': {}, 'wikiPage': 'overview'},
        },
    },
}

SEED_SCRIPT = f"""
if (window === window.top && !localStorage.getItem('__seeded_wiki_chk')) {{
  localStorage.setItem('__seeded_wiki_chk', '1');
  localStorage.setItem('fakesrv:convs/cwiki_chk', {json.dumps(json.dumps(SEED_CONV))});
  localStorage.setItem('fakesrv:layout/cwiki_chk', {json.dumps(json.dumps(SEED_LAYOUT))});
}}
"""

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:400])
    if not ok:
        fails.append(name)


async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())
        pg = await b.new_page(viewport={'width': 1360, 'height': 900})
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))

        async def route(r):
            u = r.request.url
            for k, v in MAP.items():
                if u.endswith(k):
                    return await r.fulfill(path=v, content_type='application/javascript')
            if 'fonts.g' in u:
                return await r.fulfill(body='', content_type='text/css')
            await r.continue_()

        await pg.route('**/*', route)
        await pg.add_init_script(SEED_SCRIPT)
        await goto_app(pg)
        await booted(pg)

        # 1. Sandboxed HTML Overview page: localStorage shim works & persists to conv.wiki.state
        await soon(pg, "() => !!document.querySelector('.pane[data-tid=wiki] iframe.wiki-frame')")
        frame_el = pg.locator('.pane[data-tid=wiki] iframe.wiki-frame')
        check('HTML Wiki iframe keeps strict sandbox="allow-scripts" without allow-same-origin',
              (await frame_el.get_attribute('sandbox')) == 'allow-scripts')
        frame = pg.frame_locator('.pane[data-tid=wiki] iframe.wiki-frame')
        await frame.locator('#store').wait_for(timeout=5000)
        await soon(pg, "() => true")
        store_txt = await frame.locator('#store').text_content()
        check('sandboxed HTML page sees persistent localStorage (not sandbox-blocked)',
              store_txt == 'saved', store_txt)
        check('HTML checklist renders all 3 checkboxes',
              await frame.locator('input[type=checkbox]').count() == 3)

        await frame.locator('#item-0').click()
        await frame.locator('#item-2').click()
        check('clicking HTML checkboxes updates live progress count',
              (await frame.locator('#count').text_content()) == '2 / 3 (overview-const)',
              await frame.locator('#count').text_content())

        # Verify Digress's own origin localStorage was NOT written to by the sandboxed page
        parent_leak = await pg.evaluate("() => localStorage.getItem('digress-checklist-v1')")
        check('sandboxed HTML localStorage writes never touch Digress origin localStorage',
              parent_leak is None, parent_leak)

        # Redundant renderWikiPane() / drawer toggle must NOT wipe live HTML page or throw SyntaxError on const R
        await pg.locator('.pane[data-tid=wiki] [data-wkact="agent"]').click()
        await frames(pg, 4)
        await pg.locator('.pane[data-tid=wiki] [data-wkact="closeagent"]').click()
        await frames(pg, 4)
        await pg.evaluate("() => __digress.refresh()")
        await frames(pg, 4)
        check('redundant Wiki redraws keep HTML checkboxes intact with zero SyntaxError',
              (await frame.locator('#count').text_content()) == '2 / 3 (overview-const)' and errs == [],
              (await frame.locator('#count').text_content(), errs))

        # 2. Switch to second HTML page with identical top-level `const R` and `const KEY`: clean realm & isolated state
        await pg.locator('.pane[data-tid=wiki] .wk-tab[data-wktab="second"]').click()
        await frame.locator('#val').wait_for(timeout=5000)
        check('switching to another HTML page with identical top-level const runs cleanly with isolated storage',
              (await frame.locator('#val').text_content()) == 'second-const:0' and errs == [],
              (await frame.locator('#val').text_content(), errs))
        await frame.locator('#inc').click()
        check('second HTML page updates its own storage independently',
              (await frame.locator('#val').text_content()) == 'second-const:1')

        # Switch back to overview: previous checks are restored!
        await pg.locator('.pane[data-tid=wiki] .wk-tab[data-wktab="overview"]').click()
        await frame.locator('#count').wait_for(timeout=5000)
        check('switching back to Overview HTML page restores saved checkboxes',
              (await frame.locator('#count').text_content()) == '2 / 3 (overview-const)'
              and await frame.locator('#item-0').is_checked()
              and not await frame.locator('#item-1').is_checked()
              and await frame.locator('#item-2').is_checked())

        # 3. Switch to Markdown Wiki page: task-list checkboxes are clickable and persist into Markdown
        await pg.locator('.pane[data-tid=wiki] .wk-tab[data-wktab="laptop"]').click()
        await soon(pg, "() => document.querySelectorAll('.pane[data-tid=wiki] .wk-md input[type=checkbox]').length === 6")
        md_boxes = pg.locator('.pane[data-tid=wiki] .wk-md input[type=checkbox]')
        disabled_n = await pg.evaluate("() => document.querySelectorAll('.pane[data-tid=wiki] .wk-md input[type=checkbox][disabled]').length")
        check('all Markdown Wiki task checkboxes are enabled (none disabled)', disabled_n == 0, disabled_n)

        # Regular chat reply checkboxes are also clickable and saved in m.checks without mutating m.content!
        reply_boxes = pg.locator('.pane[data-tid=main] .msg.assistant input[type=checkbox]')
        reply_disabled = await pg.evaluate("() => document.querySelectorAll('.pane[data-tid=main] .msg.assistant input[type=checkbox][disabled]').length")
        check('regular chat reply task checkboxes are enabled (none disabled)',
              await reply_boxes.count() == 2 and reply_disabled == 0, reply_disabled)
        await reply_boxes.nth(0).click()
        await reply_boxes.nth(1).click()
        await frames(pg, 2)
        reply_state = await pg.evaluate("() => ({ content: __digress.conv.msgs.m2.content, checks: __digress.conv.msgs.m2.checks })")
        check('clicking chat reply checkboxes saves m.checks without mutating m.content',
              reply_state['content'] == 'Reply list:\n- [ ] Reply task one\n- [x] Reply task two'
              and reply_state['checks'] == {'0': True, '1': False}, reply_state)

        # Toggle back item 1 to its default checked state -> removes default override cleanly
        await reply_boxes.nth(1).click()
        await frames(pg, 2)
        reply_checks_after = await pg.evaluate("() => __digress.conv.msgs.m2.checks")
        check('returning a chat checkbox to its default clears that override from m.checks',
              reply_checks_after == {'0': True}, reply_checks_after)

        # Switch to Canvas view, expand main card, and verify chat reply checkboxes match and toggle in place too
        await pg.locator('#viewSeg [data-v=canvas]').click()
        await soon(pg, "() => !!document.querySelector('#cv .cnode[data-ctid=main] [data-cact=exp]')")
        await pg.locator('#cv .cnode[data-ctid=main] [data-cact="exp"]').click()
        await soon(pg, "() => document.querySelectorAll('#cv .cnode[data-ctid=main] .msg.assistant input[type=checkbox]').length === 2")
        cv_states = await pg.evaluate("() => [...document.querySelectorAll('#cv .cnode[data-ctid=main] .msg.assistant input[type=checkbox]')].map(c => c.checked)")
        check('Canvas view reflects saved m.checks on chat replies', cv_states == [True, True], cv_states)
        await pg.locator('#cv .cnode[data-ctid=main] .msg.assistant input[type=checkbox]').nth(1).click()
        await frames(pg, 2)
        await pg.locator('#viewSeg [data-v=cols]').click()
        await soon(pg, "() => document.querySelectorAll('.pane[data-tid=main] .msg.assistant input[type=checkbox]').length === 2")
        pane_states_after_cv = await pg.evaluate("() => [...document.querySelectorAll('.pane[data-tid=main] .msg.assistant input[type=checkbox]')].map(c => c.checked)")
        check('toggling a chat checkbox in Canvas stays synced when returning to Panes',
              pane_states_after_cv == [True, False], pane_states_after_cv)

        # Toggle unchecked item 0, uncheck item 1, check nested item 2, check ordered item 4
        await md_boxes.nth(0).click()
        await md_boxes.nth(1).click()
        await md_boxes.nth(2).click()
        await md_boxes.nth(4).click()
        await frames(pg, 2)

        md_src = await pg.evaluate("() => __digress.conv.wiki.pages.laptop.content")
        check('Markdown source updates exact checkboxes and leaves code fence untouched',
              '- [x] Erase All Content and Settings' in md_src
              and '- [ ] Separate Apple Account' in md_src
              and '  - [x] Enable Find My' in md_src
              and '- [ ] Turn on FileVault' in md_src
              and '1. [x] Ordered step one' in md_src
              and '2. [x] Ordered step two' in md_src
              and '```md\n- [ ] Fake checkbox inside code fence\n```' in md_src,
              md_src)

        # Verify WIKI branch anchor highlight is still intact on the Markdown page
        anchor_n = await pg.locator('.pane[data-tid=wiki] .wk-md .anchor[data-tid="tbr1"]').count()
        check('existing WIKI branch anchor stays intact after toggling checkboxes', anchor_n >= 1, anchor_n)

        # 4. Save and full page reload: both Markdown and HTML checkboxes persist!
        await saved(pg)
        await pg.reload()
        await booted(pg)
        await soon(pg, "() => document.querySelectorAll('.pane[data-tid=wiki] .wk-md input[type=checkbox]').length === 6")
        states_after = await pg.evaluate("() => [...document.querySelectorAll('.pane[data-tid=wiki] .wk-md input[type=checkbox]')].map(c => c.checked)")
        check('Markdown Wiki checkboxes persist across full page reload',
              states_after == [True, False, True, False, True, True], states_after)
        anchor_after = await pg.locator('.pane[data-tid=wiki] .wk-md .anchor[data-tid="tbr1"]').count()
        check('WIKI branch anchor still matches after reload with toggled checkboxes', anchor_after >= 1, anchor_after)

        # Switch back to Overview HTML page after reload and verify its checkboxes persisted too!
        await pg.locator('.pane[data-tid=wiki] .wk-tab[data-wktab="overview"]').click()
        await frame.locator('#count').wait_for(timeout=5000)
        check('HTML Wiki checkboxes persist across full page reload',
              (await frame.locator('#count').text_content()) == '2 / 3 (overview-const)'
              and await frame.locator('#item-0').is_checked()
              and await frame.locator('#item-2').is_checked())

        # Chat reply checkboxes also persisted across full page reload
        reply_states_reload = await pg.evaluate("() => [...document.querySelectorAll('.pane[data-tid=main] .msg.assistant input[type=checkbox]')].map(c => c.checked)")
        check('chat reply checkboxes persist across full page reload',
              reply_states_reload == [True, False], reply_states_reload)

        # 5. Export .digress leaves m.checks and wiki.state stripped (fresh unchecked boxes)
        await pg.locator('#convMore').click()
        await pg.locator('#convMenu.open [data-act="export"]').click()
        await soon(pg, "() => !!document.querySelector('#modal.show [name=xfmt][value=digress]')")
        await pg.locator('#modal.show [name=xfmt][value=digress]').check()
        async with pg.expect_download() as dl_info:
            await pg.locator('#mOk').click()
        dl = await dl_info.value
        dl_path = OUT + '/wiki_checkboxes_export.digress'
        await dl.save_as(dl_path)
        import gzip
        exported = json.loads(gzip.decompress(open(dl_path, 'rb').read()).decode('utf-8'))
        exp_conv = exported['conversations'][0]
        check('exporting .digress strips m.checks and wiki.state so exported copies start unchecked',
              all('checks' not in m for m in exp_conv['msgs'].values())
              and 'state' not in (exp_conv.get('wiki') or {}),
              {'msgs_checks': [m.get('checks') for m in exp_conv['msgs'].values()], 'wiki_state': (exp_conv.get('wiki') or {}).get('state')})

        await pg.screenshot(path=OUT + '/wiki_checkboxes.png')
        check('no uncaught page errors', errs == [], errs)
        await b.close()

    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
