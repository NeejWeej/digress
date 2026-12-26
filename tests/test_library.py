"""Full-screen Library view (opened from the sidebar's Library button or Folders expand icon).
  - Opens cleanly over the page; shows left shelf rail (All, Pinned, Unfiled, Folders, Archive, Trash).
  - Separates Documents and Chats into grouped sections and filters via All / Documents / Chats pills.
  - Supports live search (/ focuses, Esc clears then closes), sort, Grid/List toggle, and Grouped toggle.
  - Folder view shows folder banner (shared background, folder sources badge, rename/settings/actions).
  - Card actions work (Pin, Move to folder above the Library overlay, click folder tag, click card to open,
    click flashcard badge, Trash restore).
  - Narrow viewport collapses rail to horizontal shelf pills.
Asserts and exits non-zero."""
import asyncio, sys, json, time
from playwright.async_api import async_playwright
from common import launch_args, goto_app, booted, frames, OUT

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:300])
    if not ok: fails.append(name)

now = int(time.time() * 1000)
DAY = 86400000

TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg=='

def make_conv(cid, title, *, folder='', doc_name=None, pinned=False, archived=False, trashed=0, updated=now, pins=None,
              first_q=None, first_a=None, model='claude-opus-5-5', extra_turns=0, marked_branch=None, mark_sec=False, doc_mark=None, with_img=False):
    threads = {'main': {'id': 'main', 'parent': None, 'title': 'Main', 'colorIdx': 0}}
    q0 = first_q or f'Walk me through {title} and the key invariants.'
    a0 = first_a or f'Here is the core mental model behind {title} and why it holds up.'
    msgs = {
        'q0': {'id': 'q0', 'thread': 'main', 'role': 'user', 'content': q0, 'ts': updated - 4000, **({'images': [{'data': TINY_PNG, 'type': 'image/png'}]} if with_img else {})},
        'a0': {'id': 'a0', 'thread': 'main', 'role': 'assistant', 'content': a0, 'ts': updated - 3000, 'model': model},
    }
    if mark_sec:
        msgs['a0']['marks'] = {'1': True}
    order = {'main': ['q0', 'a0']}
    for k in range(extra_turns):
        qid, aid = f'qe{k}', f'ae{k}'
        msgs[qid] = {'id': qid, 'thread': 'main', 'role': 'user', 'content': f'Follow-up {k}', 'ts': updated - 2000 + k * 2}
        msgs[aid] = {'id': aid, 'thread': 'main', 'role': 'assistant', 'content': f'Reply {k}', 'ts': updated - 1999 + k * 2, 'model': model}
        order['main'].extend([qid, aid])
    for i, ptitle in enumerate(pins or []):
        tid = f'b{i}'
        threads[tid] = {
            'id': tid, 'parent': 'main', 'anchorMsg': 'a0', 'anchorText': 'mental model',
            'title': ptitle, 'colorIdx': i + 1, 'pinned': True, 'created': updated,
        }
        order[tid] = []
    if marked_branch:
        threads['bm'] = {
            'id': 'bm', 'parent': 'main', 'anchorMsg': 'a0', 'anchorText': 'quorum intersection guarantees safety',
            'title': marked_branch, 'colorIdx': 2, 'marked': True, 'created': updated + 1,
        }
        order['bm'] = []
    c = {
        'id': cid, 'title': title, 'created': updated - 5000, 'updated': updated, 'rev': 1,
        'threads': threads, 'msgs': msgs, 'order': order, 'nextColor': 4, 'llm': [model, 'auto'],
    }
    if folder: c['folder'] = folder
    if pinned: c['pinned'] = True
    if archived: c['archived'] = True
    if trashed: c['trashed'] = trashed
    if doc_name:
        c['doc'] = {'kind': 'pdf' if doc_name.endswith('.pdf') else 'text', 'name': doc_name, 'text': 'Body text'}
        if doc_mark:
            c['doc']['marks'] = {'dm1': {'at': ['p', 4, 0.25], 'label': doc_mark, 'created': updated}}
    return c

CONVS = [
    make_conv('c1', 'Raft Consensus Deep Dive', folder='Distributed Systems', doc_name='raft-extended.pdf', pinned=True, updated=now - 3600000,
              pins=['Figure 8 Pitfall', 'Leader Election'], model='claude-opus-5-5', extra_turns=3,
              first_q='How does Raft prevent an old leader from overwriting committed log entries?',
              doc_mark='Safety Proof Lemma'),
    make_conv('c2', 'Paxos vs Raft Intuition', folder='Distributed Systems', updated=now - 7200000,
              pins=['Split-Brain Quorum Proof'], model='claude-sonnet-5-5', extra_turns=1,
              marked_branch='Quorum Overlap Proof', with_img=True,
              first_q='Why did Ongaro and Ousterhout split consensus into leader election and log replication?'),
    make_conv('c3', 'Attention Is All You Need', folder='ML Papers', doc_name='attention.pdf', updated=now - 2 * DAY,
              model='claude-opus-5-5', mark_sec=True,
              first_q='Attention Is All You Need',
              first_a='Scaled dot-product attention lets every token attend directly to every other position in parallel.\n\n## Motivation\n\nRecurrence blocks parallelization.\n\n## Scaled Dot-Product\n\nDividing by sqrt(d_k) keeps softmax gradients healthy.\n\n## Multi-Head\n\nMultiple subspaces attend jointly.'),
    make_conv('c4', 'Quick TypeScript Generics Chat', updated=now - 3 * DAY,
              model='claude-haiku-5-5',
              first_q='When should I use conditional types with infer instead of function overloads?'),
    make_conv('c5', 'Old Archived Notes', archived=True, updated=now - 10 * DAY),
    make_conv('c6', 'Trashed Draft', trashed=now - DAY, updated=now - 12 * DAY),
]
CARDS = [
    {'id': 'k1', 'conv': 'c1', 'convTitle': 'Raft Consensus Deep Dive', 'thread': 'main', 'front': 'Why current term?', 'back': 'Figure 8 safety.', 'status': 'active', 'created': now - DAY, 'due': now - 1000, 'reviews': []},
]
PROMPTS = {
    'folderMeta': {
        'Distributed Systems': {
            'preamble': 'Studying consensus algorithms and replication safety proofs.',
            'sources': True,
        }
    }
}
SEED = (
    "if(!sessionStorage.getItem('seeded')){sessionStorage.setItem('seeded','1');"
    + ''.join(f"localStorage.setItem('fakesrv:convs/{c['id']}',{json.dumps(json.dumps(c))});" for c in CONVS)
    + ''.join(f"localStorage.setItem('fakesrv:cards/{k['id']}',{json.dumps(json.dumps(k))});" for k in CARDS)
    + f"localStorage.setItem('fakesrv:prompts/custom',{json.dumps(json.dumps(PROMPTS))});"
    + "}"
)

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())
        pg = await b.new_page(viewport={'width': 1360, 'height': 900})
        errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.add_init_script(SEED)
        await goto_app(pg); await booted(pg)

        # Sidebar Library button shows count, sits on the same row as Review, and opens full-screen Library
        btn_txt = await pg.locator('#libraryBtn').inner_text()
        check('sidebar Library button shows active count', 'Library' in btn_txt and '4' in btn_txt, btn_txt)
        same_row = await pg.evaluate("""(() => {
            const a = document.getElementById('libraryBtn').getBoundingClientRect();
            const b = document.getElementById('reviewBtn').getBoundingClientRect();
            return b.width > 0 && Math.abs(a.top - b.top) < 4 && a.right <= b.left + 1;
        })()""")
        check('Library and Review sit side by side on the same row', same_row)
        # Mod+Shift+L toggles Library open and closed
        await pg.keyboard.press('ControlOrMeta+Shift+KeyL')
        await pg.locator('#libraryPage.show').wait_for()
        check('Mod+Shift+L opens Library', await pg.locator('#libraryPage.show').count() == 1)
        await pg.keyboard.press('ControlOrMeta+Shift+KeyL')
        await frames(pg)
        check('Mod+Shift+L again closes Library', await pg.locator('#libraryPage.show').count() == 0)

        await pg.locator('#libraryBtn').click()
        await pg.locator('#libraryPage.show').wait_for()
        await frames(pg, 3)

        # Docked Split Preview is ON by default on wide screens (no scrim blocking cards)
        check('wide Library shows docked Split Preview pane by default without scrim',
              await pg.locator('#libraryPage .lib-shell.with-peek').count() == 1
              and await pg.locator('#libPeek.docked.show').count() == 1
              and await pg.locator('#libPeekScrim').is_hidden())

        # Rail shows All, Pinned, Marked, Unfiled, Folders, Archive, Trash
        rail_txt = await pg.locator('#libraryPage .lib-rail').inner_text()
        check('rail lists shelves and folders including Marked',
              all(w in rail_txt for w in ['All items', 'Pinned', 'Marked', 'Unfiled', 'Distributed Systems', 'ML Papers', 'Archive', 'Trash']),
              rail_txt)

        # Collapsible Library left sidebar: close button lives on the rail, reopen "Shelves" pill appears only when collapsed, plus Mod+B
        check('rail close button is visible inside .lib-rail while reopen Shelves button is hidden',
              await pg.locator('#libNavClose').is_visible() and not await pg.locator('#libNavTog').is_visible())
        await pg.locator('#libNavClose').click(); await frames(pg)
        check('clicking #libNavClose collapses left rail and reveals Shelves reopen button',
              await pg.locator('#libraryPage .lib-shell.nav-off').count() == 1
              and not await pg.locator('#libraryPage .lib-rail').is_visible()
              and await pg.locator('#libNavTog').is_visible())
        await pg.locator('#libNavTog').click(); await frames(pg)
        check('clicking #libNavTog restores left rail',
              await pg.locator('#libraryPage .lib-shell.nav-off').count() == 0
              and await pg.locator('#libraryPage .lib-rail').is_visible()
              and not await pg.locator('#libNavTog').is_visible())
        await pg.keyboard.press('ControlOrMeta+KeyB'); await frames(pg)
        await pg.keyboard.press('ControlOrMeta+KeyB'); await frames(pg)
        check('Mod+B inside Library toggles Library sidebar without hiding main sidebar',
              await pg.locator('#libraryPage .lib-shell.nav-off').count() == 0
              and await pg.locator('#libraryPage .lib-rail').is_visible()
              and await pg.locator('#app.noside').count() == 0)

        # Collapsible section groups in grouped view
        docs_hdr = pg.locator('#libraryPage .lib-sech', has_text='Documents')
        await docs_hdr.click(); await frames(pg)
        check('clicking a Library section header collapses its group',
              await pg.locator('#libraryPage .lib-sec.folded .lib-sech', has_text='Documents').count() == 1
              and not await pg.locator('#libraryPage .lib-card[data-lconv="c3"]').is_visible())
        await docs_hdr.click(); await frames(pg)
        check('clicking the section header again expands its group',
              await pg.locator('#libraryPage .lib-card[data-lconv="c3"]').is_visible())

        # Whole-conversation Mark via single ⋯ menu: mark c4 and verify it appears under Marked conversations in Marked shelf
        c4_card = pg.locator('#libraryPage .lib-card[data-lconv="c4"]')
        await c4_card.locator('[data-lmenu="conv:c4"]').click(); await frames(pg)
        check('clicking card ⋯ opens #libRowMenu above Library',
              await pg.locator('#libRowMenu.open').count() == 1)
        await pg.locator('#libRowMenu [data-lm="mark"]').click(); await frames(pg, 2)
        check('marking a conversation via ⋯ menu adds marked badge on its card',
              await pg.locator('#libraryPage .lib-card[data-lconv="c4"].is-marked .lib-markbadge').count() == 1)

        # Marked shelf shows marked conversations + all 3 global marks grouped cleanly and filters live
        await pg.locator('#libraryPage .lib-rail [data-lscope="saved"]').click(); await frames(pg)
        saved_secs = await pg.locator('#libraryPage .lib-sech h2').all_inner_texts()
        saved_txt = await pg.locator('#libBody').inner_text()
        check('Marked shelf groups marked conversations, branches, sections, and document marks globally',
              saved_secs == ['Marked conversations', 'Marked branches', 'Marked questions & sections', 'Document marks']
              and all(lbl in saved_txt for lbl in ['Quick TypeScript Generics Chat', 'Quorum Overlap Proof', 'Scaled Dot-Product', 'Safety Proof Lemma']),
              (saved_secs, saved_txt[:200]))
        await pg.locator('#libSearch').fill('Scaled'); await frames(pg)
        saved_filt = await pg.locator('#libraryPage .lib-card.is-mark .lib-ctitle').all_inner_texts()
        check('live search filters global Marked items', saved_filt == ['Scaled Dot-Product'], saved_filt)
        await pg.locator('#libSearch').fill(''); await frames(pg)

        # Folder shelf also surfaces Marked items belonging to conversations in that folder
        await pg.locator('#libraryPage .lib-rail [data-lscope="folder:Distributed Systems"]').click(); await frames(pg)
        folder_secs = await pg.locator('#libraryPage .lib-sech h2').all_inner_texts()
        check('Folder view includes Marked items section for its conversations',
              'Marked items' in folder_secs
              and 'Quorum Overlap Proof' in await pg.locator('#libBody').inner_text(),
              folder_secs)

        # Docked Split Preview: clicking a card switches preview seamlessly in place (no close/reopen), Load images works on demand
        await pg.locator('#libraryPage .lib-rail [data-lscope="all"]').click(); await frames(pg)
        c2_card = pg.locator('#libraryPage .lib-card[data-lconv="c2"]')
        await c2_card.click()
        await pg.wait_for_function("(() => { const p = document.querySelector('#libPeek'); return p && p.textContent.includes('Quorum Overlap Proof') && p.textContent.includes('Main thread') && !p.textContent.includes('Loading branches'); })()")
        peek_txt = await pg.locator('#libPeek').inner_text()
        check('clicking a card updates docked Split Preview in place with branches, marks, and messages',
              await pg.locator('#libraryPage.show').count() == 1
              and await c2_card.evaluate('e => e.classList.contains("is-sel")')
              and 'Paxos vs Raft Intuition' in peek_txt
              and 'Split-Brain Quorum Proof' in peek_txt
              and 'Quorum Overlap Proof' in peek_txt,
              peek_txt[:240])
        # Images stay unloaded until explicitly requested via Load images
        check('Library preview shows Load images button without auto-loading images',
              await pg.locator('#libPeek [data-lpk-loadimgs]').count() == 1
              and await pg.locator('#libPeek .lib-pk-thumb').count() == 0)
        await pg.locator('#libPeek [data-lpk-loadimgs]').click()
        await pg.locator('#libPeek .lib-pk-thumb').first.wait_for()
        check('clicking Load images renders thumbnail in Library preview',
              await pg.locator('#libPeek .lib-pk-thumb').count() == 1)
        await pg.locator('#libPeek .lib-pk-thumbbtn').first.click()
        await pg.locator('.lightbox').wait_for()
        await pg.keyboard.press('Escape'); await frames(pg)
        check('clicking preview thumbnail opens lightbox and Esc closes lightbox without closing Library',
              await pg.locator('.lightbox').count() == 0 and await pg.locator('#libraryPage.show').count() == 1)

        # Clicking another card seamlessly switches preview without closing anything
        await pg.locator('#libraryPage .lib-card[data-lconv="c4"]').click()
        await pg.wait_for_function("document.querySelector('#libPeek')?.textContent.includes('Quick TypeScript Generics Chat')")
        check('clicking a different card switches docked preview seamlessly',
              'Quick TypeScript Generics Chat' in await pg.locator('#libPeek').inner_text())

        # Clicking a Saved mark card in Library: 1st click previews it, 2nd click (or Jump to mark) opens that conversation & branch
        await pg.locator('#libraryPage .lib-rail [data-lscope="saved"]').click(); await frames(pg)
        mk_card = pg.locator('#libraryPage .lib-card.is-mark', has_text='Quorum Overlap Proof')
        await mk_card.dblclick(); await frames(pg, 3)
        check('double-clicking a Saved marked branch in Library opens that conversation and branch',
              await pg.locator('#libraryPage.show').count() == 0
              and await pg.locator('#cTitle').inner_text() == 'Paxos vs Raft Intuition'
              and await pg.evaluate("__digress.conv.ui.open.includes('bm')"))
        await pg.locator('#libraryBtn').click()
        await pg.locator('#libraryPage.show').wait_for()
        await pg.locator('#libraryPage .lib-rail [data-lscope="all"]').click(); await frames(pg)

        # Default grouped view separates Pinned, Documents, Chats (including pinned branch from unpinned conv)
        secs = await pg.locator('#libraryPage .lib-sech h2').all_inner_texts()
        check('default grouped view separates Pinned, Documents, and Chats',
              secs == ['Pinned', 'Documents', 'Chats'], secs)
        pin_sec = await pg.locator('#libraryPage .lib-sec').first.inner_text()
        check('Pinned section includes standalone pinned branch from an unpinned conversation',
              'Split-Brain Quorum Proof' in pin_sec and 'From Paxos vs Raft Intuition' in pin_sec, pin_sec)
        await pg.locator('#libraryPage .lib-rail [data-lscope="pinned"]').click(); await frames(pg)
        pin_shelf = await pg.locator('#libBody').inner_text()
        check('Pinned shelf shows both pinned conversations and standalone pinned branches',
              'Raft Consensus Deep Dive' in pin_shelf and 'Split-Brain Quorum Proof' in pin_shelf, pin_shelf)
        await pg.locator('#libraryPage .lib-rail [data-lscope="all"]').click(); await frames(pg)

        # Rich card metadata: message count, branch count, model pill, and non-duplicating opening snippet
        c1_txt = await pg.locator('#libraryPage .lib-card[data-lconv="c1"]').inner_text()
        check('card shows message count, branch count, model, and opening snippet',
              '8 msgs' in c1_txt and 'Opus 5.5' in c1_txt and 'old leader' in c1_txt, c1_txt)
        c3_snip = await pg.locator('#libraryPage .lib-card[data-lconv="c3"] .lib-csnip').inner_text()
        check('when first question matches title verbatim, snippet falls back to opening reply',
              'Scaled dot-product attention' in c3_snip, c3_snip)

        # Save light-theme screenshot
        check('search clear button stays hidden when filter is empty',
              not await pg.locator('#libraryPage .lib-sclear').is_visible())
        await pg.screenshot(path=OUT + '/library_light.png', animations='disabled')

        # Type filter pills: Documents vs Chats
        await pg.locator('#libraryPage [data-ltype="doc"]').click(); await frames(pg)
        doc_titles = await pg.locator('#libraryPage .lib-ctitle').all_inner_texts()
        check('Documents filter shows only document conversations',
              set(doc_titles) == {'Raft Consensus Deep Dive', 'Attention Is All You Need'}, doc_titles)

        await pg.locator('#libraryPage [data-ltype="chat"]').click(); await frames(pg)
        chat_titles = await pg.locator('#libraryPage .lib-ctitle').all_inner_texts()
        check('Chats filter shows only plain chat conversations',
              set(chat_titles) == {'Paxos vs Raft Intuition', 'Quick TypeScript Generics Chat'}, chat_titles)

        await pg.locator('#libraryPage [data-ltype="all"]').click(); await frames(pg)

        # Ungrouped toggle switches to flat grid
        await pg.locator('#libGroupBtn').click(); await frames(pg)
        check('ungrouped toggle renders flat grid without section headings',
              await pg.locator('#libraryPage .lib-sech').count() == 0 and await pg.locator('#libraryPage .lib-card').count() == 4)
        await pg.locator('#libGroupBtn').click(); await frames(pg)

        # Folder shelf shows folder banner with preamble, sources badge, and cleanly separated sections
        await pg.locator('#libraryPage .lib-rail [data-lscope="folder:Distributed Systems"]').click(); await frames(pg, 2)
        banner = await pg.locator('#libFBanner').inner_text()
        check('folder banner shows shared background and folder sources pill',
              'consensus algorithms' in banner and 'Folder sources on' in banner, banner)
        fsecs = await pg.locator('#libraryPage .lib-sech h2').all_inner_texts()
        check('inside a folder, Documents, Chats, and Marked items are separated into sections',
              fsecs == ['Documents', 'Chats', 'Marked items'], fsecs)
        await pg.screenshot(path=OUT + '/library_folder.png')

        # Switch back to All and test live filter with `/` and Esc behavior
        await pg.locator('#libraryPage .lib-rail [data-lscope="all"]').click(); await frames(pg)
        await pg.keyboard.press('/')
        focused_id = await pg.evaluate('document.activeElement && document.activeElement.id')
        check('pressing / focuses Library filter input', focused_id == 'libSearch', focused_id)
        await pg.keyboard.type('TypeScript'); await frames(pg)
        check('search clear button appears while filtering',
              await pg.locator('#libraryPage .lib-sclear').is_visible())
        filt_titles = await pg.locator('#libraryPage .lib-ctitle').all_inner_texts()
        check('live search filters cards', filt_titles == ['Quick TypeScript Generics Chat'], filt_titles)

        # First Esc clears search, Library stays open
        await pg.keyboard.press('Escape'); await frames(pg)
        check('Esc in non-empty search clears search without closing Library',
              await pg.locator('#libraryPage.show').count() == 1 and await pg.locator('#libSearch').input_value() == '')

        # Move-to-folder via ⋯ menu opens #folderMenu visibly above #libraryPage (z-index check)
        card = pg.locator('#libraryPage .lib-card[data-lconv="c4"]')
        await card.locator('[data-lmenu="conv:c4"]').click(); await frames(pg)
        await pg.keyboard.press('Escape'); await frames(pg)
        check('Esc closes #libRowMenu before closing Library',
              await pg.locator('#libRowMenu.open').count() == 0 and await pg.locator('#libraryPage.show').count() == 1)
        await card.locator('[data-lmenu="conv:c4"]').click(); await frames(pg)
        await pg.locator('#libRowMenu [data-lm="folder"]').click(); await frames(pg)
        fm_ok = await pg.evaluate("""(() => {
            const m = document.getElementById('folderMenu');
            const l = document.getElementById('libraryPage');
            if (!m || !m.classList.contains('open')) return false;
            return parseInt(getComputedStyle(m).zIndex, 10) > parseInt(getComputedStyle(l).zIndex, 10);
        })()""")
        check('folder menu layers above Library overlay', fm_ok)
        await pg.keyboard.press('Escape'); await frames(pg)
        check('Esc closes folder menu before closing Library',
              await pg.locator('#folderMenu.open').count() == 0 and await pg.locator('#libraryPage.show').count() == 1)

        # List view toggle: title-first 2-tier rows keep full readable title width even on iPad-sized screens with Preview open
        await pg.locator('#libraryPage [data-lview="list"]').click(); await frames(pg)
        check('list view renders .lib-list layout', await pg.locator('#libraryPage .lib-list').count() >= 1)
        await pg.set_viewport_size({'width': 1100, 'height': 820}); await frames(pg, 2)
        list_geo = await pg.evaluate("""(() => {
            const c = document.querySelector('#libraryPage .lib-list .lib-card[data-lconv="c1"]');
            const t = c && c.querySelector('.lib-ctitle');
            const rk = c && c.querySelector('.lib-rkind');
            const h1 = document.getElementById('libTitle');
            const acts = c ? c.querySelectorAll('.lib-cacts button').length : 0;
            return {
              cw: c ? Math.round(c.getBoundingClientRect().width) : 0,
              tw: t ? Math.round(t.getBoundingClientRect().width) : 0,
              rk: rk ? rk.textContent.trim() : '',
              h1h: h1 ? Math.round(h1.getBoundingClientRect().height) : 0,
              acts
            };
        })()""")
        check('list row with docked Preview gives title generous width, plain type label, single ⋯ button, and unbroken Library heading',
              list_geo['acts'] == 1 and list_geo['rk'] == 'PDF' and list_geo['tw'] >= 200 and list_geo['tw'] >= list_geo['cw'] * 0.5 and list_geo['h1h'] <= 48, list_geo)
        # In Marked shelf List view, each mark type shows its plain-text label and distinct icon
        await pg.locator('#libraryPage .lib-rail [data-lscope="saved"]').click(); await frames(pg)
        mk_kinds = await pg.evaluate("""(() => [...document.querySelectorAll('#libraryPage .lib-list .lib-card .lib-rkind')].map(e => e.textContent.trim()))()""")
        check('Marked shelf List view shows clear plain-text kind labels for conversations, branches, sections, and document marks',
              mk_kinds == ['Chat', 'Marked branch', 'Saved section', 'Document mark'], mk_kinds)
        await pg.screenshot(path=OUT + '/library_marked_list.png', animations='disabled')
        await pg.locator('#libraryPage .lib-rail [data-lscope="all"]').click(); await frames(pg)
        await pg.screenshot(path=OUT + '/library_list_ipad.png', animations='disabled')
        await pg.locator('#libNavClose').click(); await frames(pg)
        list_geo_wide = await pg.evaluate("""(() => {
            const c = document.querySelector('#libraryPage .lib-list .lib-card[data-lconv="c1"]');
            const t = c && c.querySelector('.lib-ctitle');
            return { cw: c ? Math.round(c.getBoundingClientRect().width) : 0, tw: t ? Math.round(t.getBoundingClientRect().width) : 0 };
        })()""")
        check('with rail collapsed and Preview open, list title gets full wide room',
              list_geo_wide['tw'] >= 360, list_geo_wide)
        await pg.screenshot(path=OUT + '/library_list_ipad_navoff.png', animations='disabled')
        await pg.locator('#libNavTog').click(); await frames(pg)
        await pg.set_viewport_size({'width': 1360, 'height': 900}); await frames(pg)
        await pg.locator('#libraryPage [data-lview="grid"]').click(); await frames(pg)

        # Trash shelf shows trashed item and Restore via ⋯ menu brings it back
        await pg.locator('#libraryPage .lib-rail [data-lscope="trash"]').click(); await frames(pg)
        check('Trash shelf shows trashed conversation', 'Trashed Draft' in await pg.locator('#libBody').inner_text())
        await pg.locator('#libraryPage [data-lmenu="trash:c6"]').click(); await frames(pg)
        await pg.locator('#libRowMenu [data-lm="restore"]').click(); await frames(pg, 2)
        check('restoring last trashed item returns cleanly to All with updated count',
              'Trashed Draft' in await pg.locator('#libBody').inner_text() and await pg.locator('#libraryPage .lib-rail [data-lscope="trash"]').count() == 0)

        # Dark theme & Reading Room atmospheric theme screenshots
        await pg.evaluate("applyTheme('dark')")
        await frames(pg, 2)
        await pg.screenshot(path=OUT + '/library_dark.png', animations='disabled')
        await pg.evaluate("applyTheme('reading-room')")
        await frames(pg, 2)
        await pg.screenshot(path=OUT + '/library_reading_room.png', animations='disabled')
        await pg.evaluate("applyTheme('light')")

        # Toggling Preview OFF via #libPrevBtn restores direct 1-click open on cards
        await pg.locator('#libPrevBtn').click(); await frames(pg)
        check('toggling Preview off hides docked #libPeek',
              await pg.locator('#libPeek').is_hidden() and await pg.locator('#libraryPage .lib-shell.with-peek').count() == 0)
        await pg.locator('#libraryPage .lib-card[data-lconv="c2"]').click(); await frames(pg, 3)
        check('with Preview off, single-clicking a card closes Library and opens that conversation',
              await pg.locator('#libraryPage.show').count() == 0 and await pg.locator('#cTitle').inner_text() == 'Paxos vs Raft Intuition')

        # Folders header expand button also opens Library; Esc closes it
        await pg.locator('#foldLibBtn').click(); await pg.locator('#libraryPage.show').wait_for(); await frames(pg)
        await pg.keyboard.press('Escape'); await frames(pg)
        check('Folders expand button opens Library and Esc closes it',
              await pg.locator('#libraryPage.show').count() == 0)

        # Narrow mobile viewport: rail hidden, horizontal shelf pills visible
        await pg.set_viewport_size({'width': 430, 'height': 840})
        await pg.locator('#tSide').click(); await frames(pg)
        await pg.locator('#libraryBtn').click(); await pg.locator('#libraryPage.show').wait_for(); await frames(pg, 2)
        mob_ok = await pg.evaluate("""(() => {
            const rail = document.querySelector('#libraryPage .lib-rail');
            const pills = document.querySelector('#libraryPage .lib-mobile-shelves');
            return getComputedStyle(rail).display === 'none' && getComputedStyle(pills).display !== 'none';
        })()""")
        check('narrow viewport switches to horizontal shelf pills', mob_ok)
        await pg.screenshot(path=OUT + '/library_mobile.png', animations='disabled')

        check('no page errors', not errs, errs)
        await b.close()
    if fails:
        print(f'\n{len(fails)} FAILED:', fails); sys.exit(1)
    print('\nALL PASSED')

asyncio.run(main())
