"""Cross-conversation @ references & unified source tools (`list_sources`, `search_sources`, `read_source`, `get_web_refs`):
  - Typing `@` in a composer opens `#refPop` immediately with Marked, Pinned, and Recent items (emails like `a@b.com` do NOT open it).
  - Filtering by title and pressing Enter inserts the clean title into the composer and attaches a removable `.cref` chip above the composer.
  - Clicking the `@` button (`.refb`) opens `#refPop` with a built-in search input and attaches a chip without touching textarea text.
  - Sending hydrates `m.refs` with frozen `snap` excerpts, renders clickable `.uref` chips outside `.body` (anchors untouched), sends `<referenced-source ...>` inline, and enables unified `list_sources` / `search_sources` / `read_source` scoped strictly to the referenced conversation(s) (reading branches, doc pages, and Wiki pages while refusing unrelated conversations).
  - Clicking a sent `.uref` chip or a `#ref=c/.../w/<slug>` Wiki link opens the read-only side-peek panel.
  - Server-side `makeServerToolExec` runs `list_sources`, `search_sources`, and `read_source` (including Wiki pages and pagination) for `@`-referenced conversations with no browser attached.
  - Export strips live local IDs (`cid`/`tid`/`mid`) from `m.refs` while keeping readable title/sub/snap.
Asserts and exits non-zero."""
import asyncio, gzip, json, os, shutil, subprocess, sys, tempfile
from playwright.async_api import async_playwright
from common import launch_args, goto_app, booted, answered, frames, soon, quiet

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

FAKE = r"""window.fakeTools=true;window.__calls=[];window.__toolCalls=[];window.fakeLLM={use:async(n)=>n!=='sample'?null:async(msgs,opts)=>{
  window.__calls.push(JSON.parse(JSON.stringify(msgs)));
  const last=msgs[msgs.length-1],txt=typeof last?.content==='string'?last.content:'';
  const out=txt.includes('Summarize across all branches')
    ?'See [foundry note](#ref=c/cCoase/t/bFoundry/m/fa2?q=Pure-play+neutrality+prevents+competitive) for details.'
    :'Compared with [Coase Wiki](#ref=c/cCoase/w/overview) and [Foundries branch](#ref=c/cCoase/t/bFoundry/m/fa2).';
  opts.onText&&opts.onText({text:out});
  return {text:out,truncated:false};
}};"""

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:400])
    if not ok: fails.append(name)


def run_server_side_ref_tools_test():
    tmp = tempfile.mkdtemp(prefix='digress-ref-tools-')
    try:
        script = r"""
import { openDb } from './server/db.mjs';
import { openSession, ALL_TOOLS } from './server/doctools.mjs';
import { makeServerToolExec } from './server/server-tools.mjs';
import { indexEntries } from './web/js/text.js';

const db = openDb(process.argv[1]);
const now = Date.now();

const cRef = {
  id: 'cCoase', title: 'Coase 1937', folder: 'Econ', created: now - 5000, updated: now - 2000, nextColor: 2,
  doc: { kind: 'text', name: 'coase.md', pages: 2 },
  wiki: {
    pages: {
      overview: { id: 'overview', title: 'Transaction Costs Overview', kind: 'md', content: 'Firms exist when internal coordination beats market price discovery.' },
    },
    order: ['overview'],
  },
  threads: {
    main: { id: 'main', parent: null, title: 'Main', colorIdx: 0 },
    bFoundry: { id: 'bFoundry', parent: 'main', anchorMsg: 'm2', anchorText: 'vertical integration', title: 'Semiconductor Foundries', colorIdx: 1 },
  },
  order: { main: ['m1', 'm2'], bFoundry: ['fu1', 'fa2', 'fu3', 'fa4'] },
  msgs: {
    m1: { id: 'm1', thread: 'main', role: 'user', content: 'Why do firms exist?', ts: now - 4000 },
    m2: { id: 'm2', thread: 'main', role: 'assistant', content: 'Vertical integration reduces transaction costs.', ts: now - 3900 },
    fu1: { id: 'fu1', thread: 'bFoundry', role: 'user', content: 'How does TSMC avoid hold-up?', ts: now - 3500 },
    fa2: { id: 'fa2', thread: 'bFoundry', role: 'assistant', content: 'Pure-play neutrality prevents competitive hold-up with fabless designers.', ts: now - 3400 },
    fu3: { id: 'fu3', thread: 'bFoundry', role: 'user', content: 'What about capital intensity?', ts: now - 3300 },
    fa4: { id: 'fa4', thread: 'bFoundry', role: 'assistant', content: 'Multi-billion EUV fabs require pooled demand across customers.', ts: now - 3200 },
  },
};

const cSecret = {
  id: 'cSecret', title: 'Unrelated Private Chat', folder: 'Personal', created: now - 6000, updated: now - 3000, nextColor: 1,
  threads: { main: { id: 'main', parent: null, title: 'Main', colorIdx: 0 } },
  order: { main: ['su1', 'sa1'] },
  msgs: {
    su1: { id: 'su1', thread: 'main', role: 'user', content: 'Private question', ts: now - 3000 },
    sa1: { id: 'sa1', thread: 'main', role: 'assistant', content: 'Secret neutral hold-up note that must never leak.', ts: now - 2900 },
  },
};

const cCur = {
  id: 'cCur', title: 'AI Compute Strategy', folder: 'Tech', created: now - 1000, updated: now, nextColor: 1,
  threads: { main: { id: 'main', parent: null, title: 'Main', colorIdx: 0 } },
  order: { main: ['cu1', 'ca1'] },
  msgs: {
    cu1: {
      id: 'cu1', thread: 'main', role: 'user', content: 'Compare with Coase.', ts: now - 500,
      refs: [{ cid: 'cCoase', kind: 'branch', tid: 'bFoundry', title: 'Semiconductor Foundries', sub: 'Coase 1937', snap: 'Pure-play neutrality...' }],
    },
    ca1: { id: 'ca1', thread: 'main', role: 'assistant', content: '', pending: true, ts: now - 400 },
  },
};

for (const [c, pages] of [[cRef, ['Page 1: Transaction cost economics.', 'Page 2: Boundary of the firm and asset specificity.']], [cSecret, null], [cCur, null]]) {
  db.saveConv(c.id, c, null);
  db.putDoc('index', c.id, { id: c.id, v: 2, rev: 1, updated: c.updated, e: indexEntries(c, pages) });
}

const exec = makeServerToolExec({ db, filesDir: process.argv[1], convId: 'cCur', msgId: 'ca1' });
const s = openSession('c'.repeat(32), ALL_TOOLS, { exec });
s.out = () => {};
s.setAttached(false);

const rList = await s.call('list_sources', {});
const rSearch = await s.call('search_sources', { queries: ['hold-up', 'asset specificity'] });
const rBranchPage = await s.call('read_source', { source: 'cCoase', thread: 'bFoundry', msgFrom: 4, limit: 2 });
const rDoc = await s.call('read_source', { source: 'cCoase', from: 2, to: 2 });
const rWiki = await s.call('read_source', { source: 'cCoase', wiki: 'overview' });
const rDeny = await s.call('read_source', { source: 'cSecret' });
s.close();
db.close();
console.log(JSON.stringify({ rList, rSearch, rBranchPage, rDoc, rWiki, rDeny }));
"""
        res = subprocess.run(['node', '--input-type=module', '-e', script, tmp], cwd=REPO_ROOT, capture_output=True, text=True)
        if res.returncode != 0:
            raise RuntimeError(f'node failed ({res.returncode}):\nSTDOUT: {res.stdout}\nSTDERR: {res.stderr}')
        out = json.loads(res.stdout)
        list_txt = out['rList']['parts'][0]['text']
        check('server list_sources lists @-referenced conv across folders and hides unrelated convs',
              'cCoase' in list_txt and 'referenced' in list_txt and 'cSecret' not in list_txt, list_txt)
        search_txt = out['rSearch']['parts'][0]['text']
        check('server search_sources finds branch & doc hits in @-referenced conv via SQLite FTS5 scope=cids',
              'Pure-play neutrality' in search_txt and 'asset specificity' in search_txt and 'cSecret' not in search_txt, search_txt)
        bp_txt = out['rBranchPage']['parts'][0]['text']
        check('server read_source paginates branch messages with msgFrom/limit and lists Wiki pages',
              'Multi-billion EUV fabs' in bp_txt and 'Transaction Costs Overview' in bp_txt, bp_txt)
        doc_txt = out['rDoc']['parts'][0]['text']
        check('server read_source reads document pages of @-referenced conv',
              'asset specificity' in doc_txt and '#ref=c/cCoase/p/2' in doc_txt, doc_txt)
        wiki_txt = out['rWiki']['parts'][0]['text']
        check('server read_source reads Wiki page of @-referenced conv with #ref=c/.../w/... link',
              'internal coordination beats market price discovery' in wiki_txt and '#ref=c/cCoase/w/overview' in wiki_txt, wiki_txt)
        check('server read_source refuses unrelated conversations not @-referenced',
              bool(out['rDeny']['error']), out['rDeny'])
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


async def main():
    run_server_side_ref_tools_test()

    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())
        ctx = await b.new_context(viewport={'width': 1280, 'height': 840}, accept_downloads=True)
        pg = await ctx.new_page()
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))

        await pg.add_init_script(FAKE)
        await goto_app(pg)
        await booted(pg)

        # Seed three conversations: cCoase (with marked branch, pinned branch, doc, and Wiki), cSecret (unrelated), cCur (open)
        await pg.evaluate(r"""async () => {
          const now = Date.now();
          const cCoase = {
            id: 'cCoase', title: 'Coase 1937', folder: 'Econ', pinned: true, created: now - 5000, updated: now - 2000, rev: 1, nextColor: 3,
            doc: { kind: 'text', name: 'coase.md', pages: 2 },
            wiki: {
              pages: {
                overview: { id: 'overview', title: 'Transaction Costs Overview', kind: 'md', content: 'Firms exist when internal coordination beats market price discovery.' },
              },
              order: ['overview'],
            },
            threads: {
              main: { id: 'main', parent: null, title: 'Main', colorIdx: 0 },
              bFoundry: { id: 'bFoundry', parent: 'main', anchorMsg: 'm2', anchorText: 'vertical integration', title: 'Semiconductor Foundries', colorIdx: 1, pinned: true, marked: true },
            },
            order: { main: ['m1', 'm2'], bFoundry: ['fu1', 'fa2'] },
            msgs: {
              m1: { id: 'm1', thread: 'main', role: 'user', content: 'Why do firms exist?', ts: now - 4000, marks: { q: true } },
              m2: { id: 'm2', thread: 'main', role: 'assistant', content: '## Core thesis\n\nVertical integration reduces transaction costs.', ts: now - 3900, marks: { '0': true } },
              fu1: { id: 'fu1', thread: 'bFoundry', role: 'user', content: 'How does TSMC avoid hold-up?', ts: now - 3500 },
              fa2: { id: 'fa2', thread: 'bFoundry', role: 'assistant', content: 'Pure-play neutrality prevents competitive hold-up.', ts: now - 3400 },
            },
          };
          const cSecret = {
            id: 'cSecret', title: 'Private Journal', folder: 'Personal', created: now - 6000, updated: now - 3000, rev: 1, nextColor: 1,
            threads: { main: { id: 'main', parent: null, title: 'Main', colorIdx: 0 } },
            order: { main: ['su1', 'sa1'] },
            msgs: {
              su1: { id: 'su1', thread: 'main', role: 'user', content: 'Private note', ts: now - 3000 },
              sa1: { id: 'sa1', thread: 'main', role: 'assistant', content: 'Confidential hold-up remark.', ts: now - 2900 },
            },
          };
          const cCur = {
            id: 'cCur', title: 'AI Compute Notes', folder: 'Tech', created: now - 1000, updated: now, rev: 1, nextColor: 1,
            threads: { main: { id: 'main', parent: null, title: 'Main', colorIdx: 0 } },
            order: { main: [] },
            msgs: {},
          };
          for (const c of [cCoase, cSecret, cCur]) {
            localStorage.setItem('fakesrv:convs/' + c.id, JSON.stringify(c));
          }
          localStorage.setItem('fakesrv:index/cCoase', JSON.stringify({
            id: 'cCoase', v: 2, rev: 1, updated: now - 2000, sig: 's1',
            e: [
              { k: 'ct', x: 'Coase 1937', tid: 'main' },
              { k: 'bt', x: 'Semiconductor Foundries', tid: 'bFoundry' },
              { k: 'a', x: 'Pure-play neutrality prevents competitive hold-up.', tid: 'bFoundry', mid: 'fa2', n: 0, o: 0 },
              { k: 'd', x: 'Page 1: Coase intro.', p: 1, n: 0, o: 0 },
              { k: 'd', x: 'Page 2: Asset specificity and firm boundaries.', p: 2, n: 0, o: 0 },
            ],
          }));
          localStorage.setItem('fakesrv:index/cSecret', JSON.stringify({
            id: 'cSecret', v: 2, rev: 1, updated: now - 3000, sig: 's2',
            e: [{ k: 'a', x: 'Confidential hold-up remark.', tid: 'main', mid: 'sa1', n: 0, o: 0 }],
          }));
        }""")
        await pg.evaluate("()=>location.hash='#c=cCur'")
        await pg.reload()
        await booted(pg)
        await soon(pg, "()=>__digress.conv&&__digress.conv.id==='cCur'")

        ta = pg.locator('.pane[data-tid=main] .composer textarea')

        # 1. Typing an email address must NOT trigger #refPop
        await ta.click()
        await ta.type('email test@example.com ')
        await frames(pg)
        check('Email address does not trigger @ picker', await pg.locator('#refPop.open').count() == 0)

        # 2. Typing `@Semiconductor` opens #refPop with matching marked/pinned branch
        await ta.type('@Semiconductor')
        await pg.locator('#refPop.open .refp-row').first.wait_for()
        rows_txt = await pg.locator('#refPop .refp-list').text_content()
        check('Typing @query opens #refPop with matching branch from another conversation',
              'Semiconductor Foundries' in rows_txt and 'Coase 1937' in rows_txt, rows_txt)

        # 2b. Clicking the eye button on a row shows an inline preview without picking or closing #refPop
        await pg.locator('#refPop .refp-eye').first.dispatch_event('mousedown')
        await soon(pg, "()=>document.querySelector('#refPop .refp-prev:not([hidden])') && document.querySelector('#refPop .refp-pvbod').textContent.includes('Pure-play neutrality')")
        check('Eye button in #refPop previews the branch content inline before attaching',
              await pg.locator('#refPop.open').count() == 1 and await pg.locator('.pane[data-tid=main] .composer .crefs .cref').count() == 0)

        # 2c. Clicking Full peek keeps #refPop open, lets you browse/close peek, and offers Attach right in the peek bar
        await pg.locator('#refPop [data-rpact="peek"]').dispatch_event('mousedown')
        await pg.locator('.dg-side.dg-peek .fpeek-msg').first.wait_for()
        check('Full peek from #refPop keeps #refPop open and shows an Attach button in the peek bar',
              await pg.locator('#refPop.open').count() == 1 and await pg.locator('.dg-side.dg-peek [data-fpeek-attach]').count() == 1)
        await pg.locator('.dg-side.dg-peek .fpeek-body').click()
        await frames(pg)
        check('Interacting with Full peek does not dismiss #refPop', await pg.locator('#refPop.open').count() == 1)
        await pg.locator('.dg-side.dg-peek [data-dg="x"]').click()
        await frames(pg)
        check('Closing Full peek keeps #refPop open with the search results intact',
              await pg.locator('#refPop.open').count() == 1 and await pg.locator('#refPop .refp-row').count() >= 1)

        # 3. Pressing Enter picks the item: replaces @query with clean title, adds .cref chip, does NOT submit form
        await ta.press('Enter')
        await soon(pg, "()=>!document.querySelector('#refPop.open')")
        val_after = await ta.input_value()
        check('Selecting @ item replaces @query with clean title in composer',
              '“Semiconductor Foundries”' in val_after and '@Semiconductor' not in val_after, val_after)
        check('Selecting @ item attaches a removable .cref chip above composer',
              await pg.locator('.pane[data-tid=main] .composer .crefs .cref').count() == 1)
        check('Enter in #refPop did not prematurely submit the message',
              await pg.evaluate("()=>__digress.conv.order.main.length") == 0)

        # 4. Clicking the @ button opens #refPop with filter input and attaches a mark without modifying textarea
        await pg.locator('.pane[data-tid=main] .composer .refb').click()
        await pg.locator('#refPop.open.with-in .refp-in').wait_for()
        await pg.locator('#refPop .refp-in').fill('Core thesis')
        await soon(pg, "()=>document.querySelectorAll('#refPop .refp-row').length>=1 && document.querySelector('#refPop .refp-list').textContent.includes('Core thesis')")
        await pg.locator('#refPop .refp-pick').first.dispatch_event('mousedown')
        await soon(pg, "()=>!document.querySelector('#refPop.open')")
        check('Picking via @ button adds second .cref chip without altering composer text',
              await pg.locator('.pane[data-tid=main] .composer .crefs .cref').count() == 2 and await ta.input_value() == val_after)

        # Remove the second chip, keep Semiconductor Foundries, and verify clicking the pending chip opens side peek
        await pg.locator('.pane[data-tid=main] .composer .crefs .cref').nth(1).locator('.crefx').click()
        check('Clicking × on a pending ref chip removes it',
              await pg.locator('.pane[data-tid=main] .composer .crefs .cref').count() == 1)
        await pg.locator('.pane[data-tid=main] .composer .crefs .cref-go').first.click()
        await pg.locator('.dg-side.dg-peek .fpeek-msg').first.wait_for()
        check('Clicking a pending .cref chip opens side peek before sending',
              'Pure-play neutrality' in (await pg.locator('.dg-side.dg-peek .fpeek-body').text_content()))
        await pg.locator('.dg-side.dg-peek [data-dg="x"]').click()

        # 5. Send the question and verify hydrated m.refs, UI chip, model context, and scoped tools
        await ta.fill('How does this compare to “Semiconductor Foundries”?')
        await answered(pg, ta.press('Enter'))
        await frames(pg)

        sent_info = await pg.evaluate("""() => {
          const u = __digress.conv.msgs[__digress.conv.order.main[0]];
          return { refs: u.refs || [], call: window.__calls[0] };
        }""")
        check('User message saves hydrated m.refs with frozen snap',
              len(sent_info['refs']) == 1 and sent_info['refs'][0]['cid'] == 'cCoase' and 'Pure-play neutrality' in (sent_info['refs'][0].get('snap') or ''),
              sent_info['refs'])
        sent_user_text = sent_info['call'][-1]['content']
        check('Model receives <referenced-source> block with frozen snap and source tool guidance',
              '<referenced-source source="cCoase"' in sent_user_text and 'Pure-play neutrality' in sent_user_text and 'read_source' in sent_user_text,
              sent_user_text[:400])

        # Verify What the model sees shows unified source tools (list_sources, search_sources, read_source)
        await pg.locator('#skillT').click()
        await pg.locator('#skillMenu [data-sk="?"]').click()
        await pg.locator('#modal.show .mview').wait_for()
        mview = await pg.locator('#modal.show .mview').text_content()
        check('What the model sees lists unified source tools when @ refs are on this path',
              'list_sources' in mview and 'search_sources' in mview and 'read_source' in mview, mview[:300])
        await pg.locator('#mCancel').click()
        await soon(pg, "()=>!document.querySelector('#modal.show')")

        # Verify client-side runDocTool honors the exact same @-ref scope
        r_list = await pg.evaluate("()=>__digress.runDocTool('list_sources', {}, [], 'cCur', 'main')")
        check('Client list_sources includes cCoase and excludes cSecret',
              'cCoase' in r_list['parts'][0]['text'] and 'cSecret' not in r_list['parts'][0]['text'], r_list)
        r_search = await pg.evaluate("()=>__digress.runDocTool('search_sources', {queries:['hold-up']}, [], 'cCur', 'main')")
        check('Client search_sources finds hits in cCoase and never leaks cSecret',
              'Pure-play neutrality' in r_search['parts'][0]['text'] and 'cSecret' not in r_search['parts'][0]['text'], r_search)
        r_wiki = await pg.evaluate("()=>__digress.runDocTool('read_source', {source:'cCoase', wiki:'overview'}, [], 'cCur', 'main')")
        check('Client read_source reads Wiki page of @-referenced conversation',
              'internal coordination beats market price discovery' in r_wiki['parts'][0]['text'], r_wiki)
        r_deny = await pg.evaluate("()=>__digress.runDocTool('read_source', {source:'cSecret'}, [], 'cCur', 'main')")
        check('Client read_source refuses unreferenced conversations', bool(r_deny.get('error')), r_deny)

        # 6. Sent user message renders clickable .uref chip outside .body -> opens side peek
        uref = pg.locator('.pane[data-tid=main] .msg.user .urefs a.uref')
        check('Sent user message shows clickable .uref chip outside .body',
              await uref.count() == 1 and await pg.locator('.pane[data-tid=main] .msg.user .body a.uref').count() == 0)
        await uref.click()
        await pg.locator('.dg-side.dg-peek .fpeek-msg').first.wait_for()
        peek_branch = await pg.locator('.dg-side.dg-peek .fpeek-body').text_content()
        check('Clicking sent .uref chip opens side peek showing the referenced branch',
              'Pure-play neutrality' in peek_branch, peek_branch)

        # 7. Clicking model-cited #ref=c/cCoase/w/overview opens Wiki page in side peek
        wiki_link = pg.locator('.pane[data-tid=main] .msg.assistant a.pref.fref').first
        await wiki_link.click()
        await soon(pg, "()=>document.querySelector('.dg-side.dg-peek .fpeek-doc') && document.querySelector('.dg-side.dg-peek .fpeek-doc').textContent.includes('internal coordination')")
        check('Clicking #ref=c/.../w/... Wiki citation opens Wiki page in side peek', True)

        # 7b. Highlight-and-ask popup (#pop) also supports @ references and carries them into the new branch
        await pg.evaluate("""() => {
          const body = document.querySelector('.pane[data-tid=main] .msg.assistant .body');
          const r = document.createRange();
          const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
          const tn = walker.nextNode();
          r.setStart(tn, 0); r.setEnd(tn, Math.min(12, tn.nodeValue.length));
          const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
          body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        }""")
        await pg.locator('#pop.show').wait_for()
        pop_in = pg.locator('#popIn')
        await pop_in.click()
        await pop_in.type('Compare with @Coase')
        await pg.locator('#refPop.open .refp-row').first.wait_for()
        await pop_in.press('Enter')
        await soon(pg, "()=>!document.querySelector('#refPop.open')")
        check('Highlight popup stays open after picking @ item and attaches a .cref chip',
              await pg.locator('#pop.show').count() == 1 and await pg.locator('#pop .crefs .cref').count() == 1)
        await answered(pg, pop_in.press('Enter'))
        await frames(pg)
        br_refs = await pg.evaluate("""() => {
          const tids = Object.keys(__digress.conv.threads).filter(id => id !== 'main');
          const tid = tids[tids.length - 1];
          const mid = (__digress.conv.order[tid] || [])[0];
          const u = __digress.conv.msgs[mid];
          return { tid, refs: u && u.refs, hasChip: !!document.querySelector(`.pane[data-tid="${tid}"] .msg.user .urefs a.uref`) };
        }""")
        check('Branch started from highlight popup preserves hydrated m.refs and renders clickable .uref chip',
              bool(br_refs.get('refs')) and br_refs['refs'][0]['cid'] == 'cCoase' and br_refs.get('hasChip'), br_refs)

        # 8. Export strips live local cid/tid/mid from m.refs while preserving title/sub/snap
        await pg.evaluate('document.querySelector(\'[data-expconv="cCur"]\').click()')
        await pg.locator('#modal.show').wait_for()
        await pg.locator('[name=xfmt][value=digress]').check()
        async with pg.expect_download() as dl:
            await pg.locator('#mOk').click()
        dl_val = await dl.value
        exp_path = await dl_val.path()
        with gzip.open(exp_path, 'rt', encoding='utf-8') as f:
            exp_conv = json.load(f)
        exp_refs = None
        if exp_conv and exp_conv.get('conversations'):
            c0 = exp_conv['conversations'][0]
            u0 = c0['msgs'][c0['order']['main'][0]]
            exp_refs = u0.get('refs')
        check('Export strips local cid/tid/mid from m.refs while keeping title, sub, and snap',
              bool(exp_refs) and len(exp_refs) == 1 and 'cid' not in exp_refs[0] and 'tid' not in exp_refs[0]
              and exp_refs[0].get('title') == 'Semiconductor Foundries'
              and 'Pure-play neutrality' in (exp_refs[0].get('snap') or ''),
              exp_refs)

        # 9. Cross-conversation document page hit (@specificity) keeps p. 2 subtitle and snapshots page 2
        await ta.click()
        await ta.fill('')
        await ta.type('@specificity')
        await soon(pg, "()=>document.querySelector('#refPop.open .refp-list') && document.querySelector('#refPop .refp-list').textContent.includes('p. 2')")
        await pg.locator('#refPop .refp-eye').first.dispatch_event('mousedown')
        await soon(pg, "()=>document.querySelector('#refPop .refp-prev:not([hidden])') && document.querySelector('#refPop .refp-pvbod').textContent.includes('Asset specificity')")
        check('Document page search hit previews page 2 text inline', True)
        await ta.press('Enter')
        await soon(pg, "()=>!document.querySelector('#refPop.open')")
        chip_txt = await pg.locator('.pane[data-tid=main] .composer .crefs .cref').first.text_content()
        check('Document page hit attaches chip with p. 2 subtitle', 'p. 2' in chip_txt, chip_txt)
        await pg.locator('.pane[data-tid=main] .composer .crefs .crefx').first.click()

        # 10. Same-conversation @ references: current document (with page-1 preview) and another branch in this conv
        await pg.evaluate("()=>location.hash='#c=cCoase'")
        await pg.reload()
        await booted(pg)
        await soon(pg, "()=>__digress.conv&&__digress.conv.id==='cCoase'")
        ta2 = pg.locator('.pane[data-tid=main] .composer textarea')
        await ta2.click()
        await ta2.type('@')
        await pg.locator('#refPop.open .refp-row').first.wait_for()
        here_txt = await pg.locator('#refPop .refp-list').text_content()
        check('Same-conversation @ picker shows In this conversation group with All branches, current document, and sibling branch',
              'In this conversation' in here_txt and 'All branches' in here_txt and 'coase.md' in here_txt and 'Semiconductor Foundries' in here_txt,
              here_txt[:400])
        # Eye preview on current document shows page 1 excerpt
        await pg.locator('#refPop .refp-eye').first.dispatch_event('mousedown')
        await soon(pg, "()=>document.querySelector('#refPop .refp-prev:not([hidden])') && document.querySelector('#refPop .refp-pvbod').textContent.includes('Page 1: Coase intro')")
        check('Whole-document inline preview includes page 1 excerpt', True)
        # Attach current document and click chip -> opens page 1 side peek with "Jump to document →"
        await pg.locator('#refPop [data-rpact="attach"]').dispatch_event('mousedown')
        await soon(pg, "()=>!document.querySelector('#refPop.open')")
        await pg.locator('.pane[data-tid=main] .composer .crefs .cref-go').first.click()
        await pg.locator('.dg-side.dg-peek .fpeek-doc').wait_for()
        peek_doc_bar = await pg.locator('.dg-side.dg-peek .fpeek-bar').text_content()
        peek_doc_body = await pg.locator('.dg-side.dg-peek .fpeek-doc').text_content()
        check('Clicking same-conv document chip peeks page 1 with Jump to document button',
              'Jump to document' in peek_doc_bar and 'Page 1: Coase intro' in peek_doc_body,
              (peek_doc_bar, peek_doc_body))
        await pg.locator('.dg-side.dg-peek [data-dg="x"]').click()

        # Also attach sibling branch in the same conversation, send, and verify read_source works on cCoase
        await pg.locator('.pane[data-tid=main] .composer .refb').click()
        await pg.locator('#refPop.open.with-in .refp-in').wait_for()
        await pg.locator('#refPop .refp-in').fill('Semiconductor')
        await soon(pg, "()=>document.querySelector('#refPop .refp-list').textContent.includes('Semiconductor Foundries')")
        await pg.locator('#refPop .refp-pick').first.dispatch_event('mousedown')
        await soon(pg, "()=>!document.querySelector('#refPop.open')")
        await ta2.fill('Tie this doc and branch together')
        await answered(pg, ta2.press('Enter'))
        await frames(pg)
        same_sent = await pg.evaluate("""() => {
          const ord = __digress.conv.order.main;
          const u = __digress.conv.msgs[ord[ord.length - 2]];
          return { refs: u && u.refs };
        }""")
        check('Same-conversation doc and branch refs hydrate snapshots on send',
              bool(same_sent.get('refs')) and len(same_sent['refs']) == 2
              and any('Page 1: Coase intro' in (r.get('snap') or '') for r in same_sent['refs'])
              and any('Pure-play neutrality' in (r.get('snap') or '') for r in same_sent['refs']),
              same_sent)
        r_same_read = await pg.evaluate("()=>__digress.runDocTool('read_source', {source:'cCoase', thread:'bFoundry'}, [], 'cCoase', 'main')")
        check('Client read_source reads same-conversation branch when @-referenced',
              'Pure-play neutrality' in r_same_read['parts'][0]['text'], r_same_read)

        # 11. @All branches attaches whole current conversation and #ref=...&q=... highlights exact quote in peek & jump
        await pg.locator('.pane[data-tid=main] .composer .refb').click()
        await pg.locator('#refPop.open.with-in .refp-in').wait_for()
        await pg.locator('#refPop .refp-in').fill('All branches')
        await soon(pg, "()=>document.querySelector('#refPop .refp-list').textContent.includes('All branches')")
        await pg.locator('#refPop .refp-pick').first.dispatch_event('mousedown')
        await soon(pg, "()=>!document.querySelector('#refPop.open')")
        all_chip = await pg.locator('.pane[data-tid=main] .composer .crefs .cref').first.text_content()
        check('@All branches attaches a chip for the whole current conversation', 'All branches' in all_chip, all_chip)
        await ta2.fill('Summarize across all branches')
        await answered(pg, ta2.press('Enter'))
        await frames(pg)
        all_sent = await pg.evaluate("""() => {
          const ord = __digress.conv.order.main;
          const u = __digress.conv.msgs[ord[ord.length - 2]];
          return u && u.refs && u.refs[0];
        }""")
        check('@All branches hydrates whole-conversation snapshot listing branches',
              bool(all_sent) and all_sent.get('kind') == 'conv' and 'Semiconductor Foundries' in (all_sent.get('snap') or ''),
              all_sent)

        # Verify the streamed #ref=c/cCoase/t/bFoundry/m/fa2?q=... link highlights exact quote in peek & jump
        fref = pg.locator('.pane[data-tid=main] a.fref', has_text='foundry note').last
        await fref.click()
        await pg.locator('.dg-side.dg-peek .fpeek-msg mark').first.wait_for()
        peek_mark = await pg.locator('.dg-side.dg-peek .fpeek-msg mark').first.text_content()
        check('Peeking a quoted #ref= link highlights the continuous exact phrase',
              'Pure-play neutrality prevents competitive' in peek_mark, peek_mark)
        await pg.locator('.dg-side.dg-peek .fpeek-bar .fpeek-btn', has_text='Jump to branch').click()
        await soon(pg, "() => { const h = CSS.highlights.get('digress-hit'); return !!h && [...h].some(r => r.toString().includes('Pure-play neutrality prevents competitive')); }")
        jump_hl = await pg.evaluate("(()=>{const h=CSS.highlights.get('digress-hit');return h?[...h].map(r=>r.toString()).join(' '):''})()")
        check('Jumping from a quoted #ref= link highlights the exact phrase via sticky digress-hit',
              'Pure-play neutrality prevents competitive' in jump_hl, jump_hl)

        check('no page errors', not errs, errs[:3])
        await b.close()
    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
