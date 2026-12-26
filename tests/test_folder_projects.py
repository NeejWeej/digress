"""Folders as projects: linked preamble (v1), folder tools & citations (v2a/v2b), side peek panel, and bulk upload.
Asserts and exits non-zero."""
import asyncio, json, sys
from playwright.async_api import async_playwright
from common import launch_args, goto_app, booted, frames, soon, settle, OUT

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:300])
    if not ok: fails.append(name)

SEED = r"""
const now = Date.now();
const cMain = {
  id: 'cMain', title: 'ECG Notes', folder: 'Cardio', created: now - 3000, updated: now - 3000, rev: 1,
  threads: { main: { id: 'main', parent: null, title: 'Main', colorIdx: 0 } },
  msgs: { u1: { id: 'u1', role: 'user', thread: 'main', content: 'How does preload work?', ts: now - 3000 } },
  order: { main: ['u1'] }, nextColor: 1,
};
const cChat = {
  id: 'cChat', title: 'Frank-Starling', folder: 'Cardio', created: now - 2000, updated: now - 2000, rev: 1,
  threads: {
    main: { id: 'main', parent: null, title: 'Main', colorIdx: 0 },
    b1: { id: 'b1', parent: 'main', anchorMsg: 'a1', anchorText: 'end-diastolic volume', title: 'Afterload vs preload', colorIdx: 1 },
  },
  msgs: {
    u1: { id: 'u1', role: 'user', thread: 'main', content: 'Explain Frank-Starling', ts: now - 2000 },
    a1: { id: 'a1', role: 'assistant', thread: 'main', content: 'Stroke volume rises with end-diastolic volume.', ts: now - 1900 },
    u2: { id: 'u2', role: 'user', thread: 'b1', content: 'What about afterload?', ts: now - 1800 },
    a2: { id: 'a2', role: 'assistant', thread: 'b1', content: 'Afterload is aortic impedance opposing ejection.', ts: now - 1700 },
  },
  order: { main: ['u1', 'a1'], b1: ['u2', 'a2'] }, nextColor: 2,
};
const cDoc = {
  id: 'cDoc', title: 'Guyton Ch 9', folder: 'Cardio', created: now - 1000, updated: now - 1000, rev: 1,
  doc: { kind: 'text', name: 'Guyton Ch 9', text: 'Page one intro text.\n\nPage two venous return governs cardiac output.' },
  threads: { main: { id: 'main', parent: null, title: 'Main', colorIdx: 0 } },
  msgs: {}, order: { main: [] }, nextColor: 1,
};
const cOther = {
  id: 'cOther', title: 'Quantum Notes', folder: 'Physics', created: now - 500, updated: now - 500, rev: 1,
  threads: { main: { id: 'main', parent: null, title: 'Main', colorIdx: 0 } },
  msgs: { u1: { id: 'u1', role: 'user', thread: 'main', content: 'Aortic impedance secret in physics', ts: now - 500 } },
  order: { main: ['u1'] }, nextColor: 1,
};
for (const c of [cMain, cChat, cDoc, cOther]) {
  localStorage.setItem('fakesrv:convs/' + c.id, JSON.stringify(c));
}
localStorage.setItem('fakesrv:index/cChat', JSON.stringify({
  id: 'cChat', v: 2, rev: 1, updated: now - 1700, sig: 's1',
  e: [
    { k: 'ct', x: 'Frank-Starling', tid: 'main' },
    { k: 'bt', x: 'Afterload vs preload', tid: 'b1' },
    { k: 'a', x: 'Stroke volume rises with end-diastolic volume.', tid: 'main', mid: 'a1', n: 0, o: 0 },
    { k: 'a', x: 'Afterload is aortic impedance opposing ejection.', tid: 'b1', mid: 'a2', n: 0, o: 0 },
  ],
}));
localStorage.setItem('fakesrv:index/cDoc', JSON.stringify({
  id: 'cDoc', v: 2, rev: 1, updated: now - 1000, sig: 's2',
  e: [
    { k: 'ct', x: 'Guyton Ch 9', tid: 'main' },
    { k: 'd', x: 'Page one intro text.', p: 1, n: 0, o: 0 },
    { k: 'd', x: 'Page two venous return governs cardiac output.', p: 2, n: 0, o: 0 },
  ],
}));
localStorage.setItem('fakesrv:index/cOther', JSON.stringify({
  id: 'cOther', v: 2, rev: 1, updated: now - 500, sig: 's3',
  e: [{ k: 'q', x: 'Aortic impedance secret in physics', tid: 'main', mid: 'u1', n: 0, o: 0 }],
}));
"""


async def header_btn(pg, folder, act):
    g = pg.locator(f'#flist .fgrp[data-folder="{folder}"] .fhd')
    await g.hover()
    await g.locator(f'[data-{act}]').click()


async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())
        pg = await b.new_page(viewport={'width': 1280, 'height': 800})
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.add_init_script("window.fakeTools = true; window.fakeLLM = { use: async () => async () => ({ text: 'ok' }) }; if(!sessionStorage.getItem('seeded')){sessionStorage.setItem('seeded','1');" + SEED + "}")
        await goto_app(pg)
        await booted(pg)

        # Open cMain in Cardio
        await pg.locator('#flist .fgrp[data-folder="Cardio"] .citem[data-conv="cMain"]').click()
        await soon(pg, "()=>__digress.conv&&__digress.conv.id==='cMain'")

        # Initially: no preamble, folder sources off -> no folder tools
        await header_btn(pg, 'Cardio', 'fprompt')
        await pg.locator('#modal.show #fPreEd').wait_for()
        check('Advanced section is collapsed when no folder prompt is set', not await pg.locator('#modal .fpadv').evaluate('el => el.open'))

        # Set linked preamble + enable folder sources
        PRE = 'MCAT cardio unit. Keep explanations concise.'
        await pg.locator('#fPreEd').fill(PRE)
        await pg.locator('#fSrcOn').check()
        await pg.locator('#mOk').click()
        await soon(pg, "()=>!document.querySelector('#modal.show')")
        await soon(pg, "()=>!!document.querySelector('#flist .fgrp[data-folder=Cardio] .fpmark')")
        check('Folder header marks active folder settings', await pg.locator('#flist .fgrp[data-folder="Cardio"] .fpmark').count() == 1)

        # Verify What the model sees shows Folder background and folder tools
        await pg.locator('#skillT').click()
        await pg.locator('#skillMenu [data-sk="?"]').click()
        await pg.locator('#modal.show .mview').wait_for()
        mview = await pg.locator('#modal.show .mview').text_content()
        check('Linked preamble enters system prompt', PRE in mview, mview[:300])
        check('Source tools are offered when folder sources is on', 'list_sources' in mview and 'search_sources' in mview and 'read_source' in mview, mview[:300])
        await pg.locator('#mCancel').click()
        await soon(pg, "()=>!document.querySelector('#modal.show')")

        # Test source tools directly via __digress.runDocTool
        r_list = await pg.evaluate("()=>__digress.runDocTool('list_sources', {}, [], 'cMain')")
        list_txt = (r_list.get('parts') or [{}])[0].get('text', '')
        check('list_sources lists sibling chat and doc in Cardio', 'cChat' in list_txt and 'cDoc' in list_txt and 'cOther' not in list_txt and 'cMain' not in list_txt, list_txt)

        r_search = await pg.evaluate("()=>__digress.runDocTool('search_sources', {queries: ['aortic impedance', 'venous return']}, [], 'cMain')")
        search_txt = (r_search.get('parts') or [{}])[0].get('text', '')
        check('search_sources finds branch hits and sibling doc hits across multi-query', 'Afterload vs preload' in search_txt and '#ref=c/cChat/t/b1/m/a2' in search_txt and '#ref=c/cDoc/p/2' in search_txt, search_txt)
        check('search_sources never leaks other folders', 'cOther' not in search_txt and 'Physics' not in search_txt, search_txt)

        r_doc = await pg.evaluate("()=>__digress.runDocTool('read_source', {source: 'cDoc', from: 2, to: 2}, [], 'cMain')")
        doc_txt = (r_doc.get('parts') or [{}])[0].get('text', '')
        check('read_source reads indexed sibling document pages', 'venous return governs cardiac output' in doc_txt and '#ref=c/cDoc/p/2' in doc_txt, doc_txt)

        r_branch = await pg.evaluate("()=>__digress.runDocTool('read_source', {source: 'cChat', thread: 'b1'}, [], 'cMain')")
        br_txt = (r_branch.get('parts') or [{}])[0].get('text', '')
        check('read_source reads sibling chat branch path', 'Afterload is aortic impedance' in br_txt and 'end-diastolic volume' in br_txt, br_txt)

        r_deny = await pg.evaluate("()=>__digress.runDocTool('read_source', {source: 'cOther'}, [], 'cMain')")
        check('read_source refuses conversations outside the folder', bool(r_deny.get('error')), r_deny)

        # Render a reply with valid and deleted folder citation links
        await pg.evaluate("""() => {
          const host = document.querySelector('.pane[data-tid=main] .pb');
          const d = document.createElement('div');
          d.className = 'msg assistant';
          d.innerHTML = '<div class="body"></div>';
          host.appendChild(d);
          __digress.renderRich(d.querySelector('.body'),
            'See [Guyton Ch 9, p. 2](#ref=c/cDoc/p/2?q=venous+return), [Afterload branch](#ref=c/cChat/t/b1/m/a2), and [Deleted note](#ref=c/cGone/p/1).',
            true);
        }""")
        await frames(pg)
        frefs = pg.locator('.pane[data-tid=main] a.pref.fref')
        check('Valid folder refs render as .fref links; deleted ref degrades to plain text', await frefs.count() == 2)
        check('Deleted ref keeps its plain text intact', 'Deleted note' in (await pg.locator('.pane[data-tid=main] .msg.assistant .body').text_content()))
        check('Valid .fref href points to #c=<id> for native Cmd/Ctrl-click', await frefs.nth(0).get_attribute('href') == '#c=cDoc')

        # Click doc citation -> opens side peek panel
        await frefs.nth(0).click()
        await pg.locator('.dg-side.dg-peek .fpeek-doc').wait_for()
        peek_txt = await pg.locator('.dg-side.dg-peek .fpeek-doc').text_content()
        check('Clicking doc citation opens side peek panel with page text', 'venous return governs cardiac output' in peek_txt, peek_txt)
        check('Side peek highlights matched query words', await pg.locator('.dg-side.dg-peek .fpeek-doc mark').count() >= 1)
        await pg.screenshot(path=OUT + '/folder_peek_doc.png')

        # Click "Open conversation ->" from side peek -> switches to cDoc and shows Back chip
        await pg.locator('.dg-side.dg-peek .fpeek-btn.primary').click()
        await soon(pg, "()=>__digress.conv&&__digress.conv.id==='cDoc'")
        check('Open conversation from peek jumps to target conversation', await pg.evaluate("__digress.conv.id") == 'cDoc')
        check('Back chip is shown after jumping from peek', await pg.locator('#backChip.show').count() == 1)
        await pg.locator('#backChip').click()
        await soon(pg, "()=>__digress.conv&&__digress.conv.id==='cMain'")
        check('Back chip returns to original conversation', await pg.evaluate("__digress.conv.id") == 'cMain')

        # Bulk upload multiple files into Cardio folder
        await header_btn(pg, 'Cardio', 'fadd')
        inp = pg.locator('#folderFilePick')
        await inp.set_input_files([
            {'name': 'valve_notes.md', 'mimeType': 'text/markdown', 'buffer': b'# Valves\n\nMitral regurgitation increases left atrial pressure.'},
            {'name': 'murmur_guide.txt', 'mimeType': 'text/plain', 'buffer': b'Systolic murmurs include aortic stenosis and mitral regurgitation.'},
        ])
        added_ok = await soon(pg, "()=>__digress.convList.some(c=>c.title==='valve_notes'&&c.folder==='Cardio')&&__digress.convList.some(c=>c.title==='murmur_guide'&&c.folder==='Cardio')")
        check('Bulk upload adds multiple files into the folder', added_ok)
        r_bulk = await pg.evaluate("()=>__digress.runDocTool('search_sources', {queries: ['mitral regurgitation']}, [], 'cMain')")
        bulk_txt = (r_bulk.get('parts') or [{}])[0].get('text', '')
        dbg = await pg.evaluate("()=>__digress.convList.filter(c=>c.title==='valve_notes'||c.title==='murmur_guide').map(c=>({id:c.id,title:c.title,idx:JSON.parse(localStorage.getItem('fakesrv:index/'+c.id)||'null')}))")
        check('Bulk-uploaded documents are immediately searchable via search_sources', 'valve_notes' in bulk_txt and 'murmur_guide' in bulk_txt, f'{bulk_txt} | dbg={dbg}')

        check('no page errors', not errs, errs[:3])
        await b.close()
    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
