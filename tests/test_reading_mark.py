"""Document marks: multiple saved spots per document (no chat attached), kept with the conversation.
  - With 0 marks, the corner ribbon button marks the current reading line (1 click), auto-grabbing nearby text
    and storing position metadata (page + % down for PDFs; % in for text).
  - With 1+ marks, the corner button shows a count badge and opens #markMenu with '+ Mark here', reading-order
    rows showing title + position metadata, 1-click jump, inline rename (blank reverts to auto-generated text
    while keeping position metadata), and × removal with an Undo toast.
  - Reopening offers 'Go back to it' when 1 mark is off-screen, and stays quiet with 2+ marks.
  - Every mark draws a draggable margin ribbon (.dmark); dragging updates position metadata (and refreshes
    auto-label only when not manually renamed).
  - #brPal ('Saved spots') lists all document marks with always-visible × + Undo; legacy doc.mark migrates
    cleanly; text-doc marks stay on their character across reflow; .digress export strips doc.marks.
Asserts and exits non-zero."""
import asyncio, gzip, json, sys
from playwright.async_api import async_playwright
from common import ROOT, FIX, OUT, launch_args, goto_app, booted, frames, soon, PDF_DRAWN_JS, settle, saved, quiet
from common import CORS

MAP = {
    'marked.min.js': ROOT + 'marked/marked.min.js',
    'purify.min.js': ROOT + 'dompurify/dist/purify.min.js',
    'highlight.min.js': ROOT + '@highlightjs/cdn-assets/highlight.min.js',
    'tex-svg-full.js': ROOT + 'mathjax/es5/tex-svg-full.js',
    'mermaid.min.js': ROOT + 'mermaid/dist/mermaid.min.js',
    'pdfjs-dist@4.10.38/build/pdf.min.mjs': ROOT + 'pdfjs-dist/build/pdf.min.mjs',
    'pdfjs-dist@4.10.38/build/pdf.worker.min.mjs': ROOT + 'pdfjs-dist/build/pdf.worker.min.mjs',
}
fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:300])
    if not ok: fails.append(name)

MARKS = "Object.entries(((__digress.conv.doc||{}).marks)||{}).map(([id,r])=>({id,...r}))"
MARK_AT_ID = """(id)=>{const pb=document.querySelector('.docpane .pb'),d=document.querySelector(`.docpane .dmark[data-mkid="${id}"]`);if(!d)return null;
  const r=pb.getBoundingClientRect();return (d.getBoundingClientRect().top-r.top)/pb.clientHeight}"""

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())
        pg = await b.new_page(viewport={'width': 1400, 'height': 850})
        errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
        async def route(r):
            u = r.request.url
            for k, v in MAP.items():
                if u.endswith(k): return await r.fulfill(path=v, content_type='application/javascript', headers=CORS)
            if 'fonts.g' in u: return await r.fulfill(body='', content_type='text/css')
            await r.continue_()
        await pg.route('**/*', route)
        await goto_app(pg); await booted(pg)
        await pg.locator('#newDoc').click(); await pg.set_input_files('#docFile', FIX + '/paper.pdf')
        await pg.locator('#docGo').click(); await pg.wait_for_function(PDF_DRAWN_JS)
        jm = pg.locator('.docpane .jump [data-act=jmark]')

        async def scroll_to(n, frac):   # put page n, frac of the way down it, at the top 15% line
            await pg.evaluate(f"""(()=>{{const pb=document.querySelector('.docpane .pb'),d=document.querySelector('.dpage[data-page="{n}"]');
              pb.scrollTop+=d.getBoundingClientRect().top+d.getBoundingClientRect().height*{frac}-(pb.getBoundingClientRect().top+pb.clientHeight*0.15)}})()""")
            await frames(pg, 3)

        check('no marks at first', await pg.evaluate(MARKS) == [] and not await pg.locator('.dmark').count())

        # 1. Drop first mark at page 2, 40% down
        await scroll_to(2, 0.4)
        await jm.click(); await frames(pg)
        ms = await pg.evaluate(MARKS)
        check('first click on corner ribbon marks page 2 at 40% with auto-grabbed text',
              len(ms) == 1 and ms[0]['at'][0] == 'p' and ms[0]['at'][1] == 2 and abs(ms[0]['at'][2] - 0.4) < 0.02 and bool(ms[0].get('auto')), ms)
        m1_id = ms[0]['id']
        m1_auto = ms[0].get('auto', '')
        check('…drawn in page 2 margin and corner button shows count 1',
              await pg.locator(f'.dpage[data-page="2"] .dmark[data-mkid="{m1_id}"]').count() == 1
              and (await jm.locator('.jm-n').inner_text()).strip() == '1')
        check('…toast mentions the mark and page + percent metadata',
              'Marked' in await pg.locator('#toast').inner_text() and 'p. 2 · ' in await pg.locator('#toast').inner_text(),
              await pg.locator('#toast').inner_text())
        await pg.screenshot(path=OUT + '/reading_mark.png')

        # 2. Reload with 1 mark off-screen: offers "Go back to it"
        await pg.evaluate("document.querySelector('.docpane .pb').scrollTop=0"); await frames(pg)
        await saved(pg, layout=True); await quiet(pg)
        await pg.reload(); await booted(pg); await pg.wait_for_function(PDF_DRAWN_JS)
        ms = await pg.evaluate(MARKS)
        check('mark persists across reload', len(ms) == 1 and ms[0]['at'][1] == 2, ms)
        t = pg.locator('#toast.show')
        await soon(pg, "()=>!!document.querySelector('#toast.show .tact')")
        check('reopening with 1 off-screen mark offers Go back to it with page metadata',
              'You left a mark' in await t.inner_text() and 'p. 2 · ' in await t.inner_text(), await t.inner_text())
        await t.locator('.tact').click(); await settle(pg)
        at = await pg.evaluate(MARK_AT_ID, m1_id)
        check('“Go back to it” scrolls mark 1 to the 15% reading line', at is not None and abs(at - 0.15) < 0.03, at)

        # 3. Scroll down on page 2 and add a 2nd mark via #markMenu '+ Mark here'
        await scroll_to(2, 0.78)
        await jm.click(); await frames(pg)
        menu = pg.locator('#markMenu.open')
        check('with 1 mark, clicking corner button opens #markMenu with Mark here + 1 row',
              await menu.count() == 1 and await menu.locator('.mkp-row').count() == 1
              and 'p. 2 · ' in await menu.locator('.mkp-row .mkp-sub').first.inner_text()
              and await menu.locator('[data-mk=add]').is_enabled())
        await menu.locator('[data-mk=add]').click(); await frames(pg)
        ms = await pg.evaluate(MARKS)
        check('“Mark here” adds a 2nd mark, updates corner count to 2, and renders both margin ribbons',
              len(ms) == 2 and (await jm.locator('.jm-n').inner_text()).strip() == '2'
              and await pg.locator('.dmark').count() == 2 and await menu.locator('.mkp-row').count() == 2, ms)
        m2_id = [x['id'] for x in ms if x['id'] != m1_id][0]
        check('Mark here disables right at the newly marked spot', not await menu.locator('[data-mk=add]').is_enabled())

        # 4. Inline rename mark 1 -> keeps position metadata; clearing name -> re-auto-generates (never blank)
        row1 = menu.locator(f'.mkp-row[data-mkid="{m1_id}"]')
        await row1.locator('[data-mk=edit]').click(); await frames(pg)
        inp = menu.locator('.dm-ren-in')
        await inp.fill('Key theorem')
        await inp.press('Enter'); await frames(pg)
        r1_txt = await menu.locator(f'.mkp-row[data-mkid="{m1_id}"] .mkp-lbl').inner_text()
        r1_sub = await menu.locator(f'.mkp-row[data-mkid="{m1_id}"] .mkp-sub').inner_text()
        check('renaming updates title while keeping page + percent metadata intact',
              r1_txt == 'Key theorem' and r1_sub.startswith('p. 2 · '), (r1_txt, r1_sub))

        # Clear title -> re-auto-generates original text
        await menu.locator(f'.mkp-row[data-mkid="{m1_id}"] [data-mk=edit]').click(); await frames(pg)
        inp = menu.locator('.dm-ren-in')
        await inp.fill('')
        await inp.press('Enter'); await frames(pg)
        r1_back = await menu.locator(f'.mkp-row[data-mkid="{m1_id}"] .mkp-lbl').inner_text()
        r1_sub2 = await menu.locator(f'.mkp-row[data-mkid="{m1_id}"] .mkp-sub').inner_text()
        check('clearing a custom title re-auto-generates the text and keeps metadata',
              bool(r1_back.strip()) and r1_back != 'Key theorem' and (m1_auto[:20] in r1_back) and r1_sub2.startswith('p. 2 · '),
              (r1_back, m1_auto, r1_sub2))

        # Rename mark 1 again to test that dragging preserves custom name while updating position metadata
        await menu.locator(f'.mkp-row[data-mkid="{m1_id}"] [data-mk=edit]').click(); await frames(pg)
        await menu.locator('.dm-ren-in').fill('Pinned spot')
        await menu.locator('.dm-ren-in').press('Enter'); await frames(pg)
        # Close menu via Escape, scroll away, reopen menu, and jump to mark 1
        await pg.keyboard.press('Escape'); await frames(pg)
        check('Escape closes #markMenu via closeTopmost', await pg.locator('#markMenu.open').count() == 0)
        await scroll_to(1, 0.5)
        await jm.click(); await frames(pg)
        await pg.locator(f'#markMenu.open .mkp-row[data-mkid="{m1_id}"] [data-mk=go]').click(); await settle(pg)
        at = await pg.evaluate(MARK_AT_ID, m1_id)
        check('clicking a mark in #markMenu closes menu and jumps to it',
              await pg.locator('#markMenu.open').count() == 0 and at is not None and abs(at - 0.15) < 0.03, at)

        # 5. Drag mark 1 ribbon onto page 3 (20%): preserves custom name and updates metadata to p. 3 · ~20%
        await scroll_to(2, 0.5)
        rib = pg.locator(f'.dmark[data-mkid="{m1_id}"] .rib'); r = await rib.bounding_box()
        p3 = await pg.evaluate("(()=>{const d=document.querySelector('.dpage[data-page=\"3\"]').getBoundingClientRect();return d.top+d.height*0.2})()")
        x, y = r['x'] + r['width'] / 2, r['y'] + r['height'] / 2
        await pg.mouse.move(x, y); await pg.mouse.down(); await pg.mouse.move(x, (y + p3) / 2); await pg.mouse.move(x, p3); await pg.mouse.up(); await frames(pg)
        m1_after = await pg.evaluate(f"__digress.conv.doc.marks['{m1_id}']")
        check('dragging a renamed ribbon moves it to page 3 and keeps its custom name',
              m1_after['at'][1] == 3 and abs(m1_after['at'][2] - 0.2) < 0.04 and m1_after.get('label') == 'Pinned spot', m1_after)

        # 6. Reload with 2 marks: stays quiet (no reopen toast)
        await pg.evaluate("document.querySelector('.docpane .pb').scrollTop=0"); await frames(pg)
        await saved(pg, layout=True); await quiet(pg)
        await pg.reload(); await booted(pg); await pg.wait_for_function(PDF_DRAWN_JS)
        await frames(pg, 4)
        check('reopening with 2+ marks stays quiet (no single-mark toast)',
              'You left a mark' not in (await pg.locator('#toast').inner_text()))

        # 7. Branches popup (#brPal): Marked tab shows both doc marks directly with always-visible × + Undo
        await pg.locator('#brBtn').click(); await frames(pg)
        check('#brPal Marked tab shows total count 2 (no duplicate toggle)',
              (await pg.locator('#brPalMkCnt').inner_text()).strip() == '2'
              and await pg.locator('#brPalSec').count() == 0,
              await pg.locator('#brPalFilt').inner_text())
        await pg.locator('#brPalFilt [data-brf=marked]').click(); await frames(pg)
        br_docs = await pg.evaluate("""() => [...document.querySelectorAll('#brPalList .mmark-row.doc-mk')].map(el => ({
          id: el.dataset.brDocmark,
          lbl: el.querySelector('.mmark-lbl')?.textContent || '',
          pos: el.querySelector('.mmark-pos')?.textContent || '',
          rmOp: parseFloat(getComputedStyle(el.querySelector('.mmark-rm')).opacity || '0'),
        }))""")
        check('#brPal Marked lists both doc marks in reading order with metadata and always-visible ×',
              len(br_docs) == 2 and br_docs[0]['id'] == m2_id and br_docs[1]['id'] == m1_id
              and br_docs[1]['lbl'] == 'Pinned spot' and br_docs[1]['pos'].startswith('p. 3 · ')
              and all(d['rmOp'] > 0.4 for d in br_docs), br_docs)

        # Rename mark 1 directly inside #brPal -> updates title while keeping metadata
        await pg.locator(f'#brPalList .mmark-row.doc-mk[data-br-docmark="{m1_id}"] .mmark-edit').click(); await frames(pg)
        await pg.locator('#brPalList .br-dm-ren .dm-ren-in').fill('Hub renamed')
        await pg.locator('#brPalList .br-dm-ren .dm-ren-in').press('Enter'); await frames(pg)
        check('renaming a doc mark inside #brPal updates title and keeps position metadata',
              await pg.locator(f'#brPalList .mmark-row.doc-mk[data-br-docmark="{m1_id}"] .mmark-lbl').inner_text() == 'Hub renamed'
              and (await pg.locator(f'#brPalList .mmark-row.doc-mk[data-br-docmark="{m1_id}"] .mmark-pos').inner_text()).startswith('p. 3 · '))

        # Remove mark 1 via × inside #brPal -> Undo restores it
        await pg.locator(f'#brPalList .mmark-row.doc-mk[data-br-docmark="{m1_id}"] .mmark-rm').click(); await frames(pg)
        check('clicking × on a doc mark in #brPal removes it and shows Undo toast',
              await pg.locator('#brPalList .mmark-row.doc-mk').count() == 1
              and 'Undo' in await pg.locator('#toast').inner_text())
        await pg.locator('#toast .tact').click(); await frames(pg)
        check('Undo restores the removed doc mark in #brPal and on the page',
              await pg.locator('#brPalList .mmark-row.doc-mk').count() == 2
              and await pg.locator(f'.dmark[data-mkid="{m1_id}"]').count() == 1)
        await pg.keyboard.press('Escape'); await frames(pg)

        # 8. Export .digress strips doc.marks
        await pg.locator('#convMore').click()
        await pg.locator('#convMenu.open [data-act="export"]').click()
        await soon(pg, "() => !!document.querySelector('#modal.show [name=xfmt][value=digress]')")
        await pg.locator('#modal.show [name=xfmt][value=digress]').check()
        async with pg.expect_download() as dl_info:
            await pg.locator('#mOk').click()
        dl = await dl_info.value
        dl_path = OUT + '/doc_marks_export.digress'
        await dl.save_as(dl_path)
        exported = json.loads(gzip.decompress(open(dl_path, 'rb').read()).decode('utf-8'))
        check('exporting .digress strips doc.marks and doc.mark',
              'marks' not in exported['conversations'][0]['doc'] and 'mark' not in exported['conversations'][0]['doc'],
              exported['conversations'][0]['doc'])

        # 9. Remove both marks via #markMenu × (auto-closes on last)
        await jm.click(); await frames(pg)
        await pg.locator('#markMenu.open .mkp-row .mkp-x').first.click(); await frames(pg)
        check('removing 1 of 2 marks keeps #markMenu open with 1 remaining',
              await pg.locator('#markMenu.open .mkp-row').count() == 1)
        await pg.locator('#markMenu.open .mkp-row .mkp-x').first.click(); await frames(pg)
        check('removing last mark auto-closes #markMenu and clears .dmark',
              await pg.locator('#markMenu.open').count() == 0 and await pg.locator('.dmark').count() == 0
              and await pg.evaluate(MARKS) == [])

        # 10. Legacy doc.mark backwards compatibility & migration
        await pg.evaluate("""() => {
          delete __digress.conv.doc.marks;
          __digress.conv.doc.mark = ['p', 1, 0.25];
          __digress.refresh();
        }""")
        await saved(pg, layout=True); await quiet(pg)
        await pg.reload(); await booted(pg); await pg.wait_for_function(PDF_DRAWN_JS)
        check('legacy doc.mark still draws ribbon and shows count 1',
              await pg.locator('.dpage[data-page="1"] .dmark[data-mkid="dm0"]').count() == 1
              and (await jm.locator('.jm-n').inner_text()).strip() == '1')
        await scroll_to(2, 0.5)
        await jm.click(); await frames(pg)
        await pg.locator('#markMenu.open [data-mk=add]').click(); await frames(pg)
        migrated = await pg.evaluate("({ hasLegacy: 'mark' in __digress.conv.doc, keys: Object.keys(__digress.conv.doc.marks || {}) })")
        check('adding a 2nd mark migrates legacy doc.mark to doc.marks.dm0 without losing it',
              not migrated['hasLegacy'] and 'dm0' in migrated['keys'] and len(migrated['keys']) == 2, migrated)

        # 11. Text/Markdown document: auto-grabs paragraph line, shows % in metadata, stays on character after reflow
        await pg.locator('#newDoc').click()
        text = '\n\n'.join(f'Paragraph {i}. ' + ('The quick brown fox jumps over the lazy dog. ' * 6) for i in range(1, 61))
        text = '[Paragraph](' + 'https://example.org/' + 'x'*20000 + ')\n\n' + text
        await pg.locator('#docPaste').fill(text); await pg.locator('#docGo').click()
        await pg.wait_for_function("!!document.querySelector('.docpane .docbody p')")
        await pg.evaluate("""(()=>{const pb=document.querySelector('.docpane .pb'),p=[...document.querySelectorAll('.docbody p')].find(e=>e.textContent.startsWith('Paragraph 30.'));
          pb.scrollTop+=p.getBoundingClientRect().top-(pb.getBoundingClientRect().top+pb.clientHeight*0.15)})()"""); await frames(pg, 3)
        await jm.click(); await frames(pg)
        tms = await pg.evaluate(MARKS)
        check('text document mark stores character offset and auto-grabs line text',
              len(tms) == 1 and tms[0]['at'][0] == 'o' and tms[0]['at'][1] > 100
              and 'Paragraph 30.' in (tms[0].get('auto') or ''), tms)
        label = await jm.get_attribute('aria-label') or ''
        check('text document mark includes % in position metadata',
              any(f'{pct}% in' in label for pct in (48, 49, 50)), label)
        where = "(()=>{const d=document.querySelector('.docpane .dmark'),p=[...document.querySelectorAll('.docbody p')].find(e=>e.textContent.startsWith('Paragraph 30.'));return d&&p?d.getBoundingClientRect().top-p.getBoundingClientRect().top:null})()"
        d0 = await pg.evaluate(where)
        check('…drawn at the start of that paragraph', d0 is not None and abs(d0) < 14, d0)
        await pg.set_viewport_size({'width': 900, 'height': 850}); await settle(pg)
        await pg.wait_for_function(f"() => {{ const d = {where}; return d !== null && Math.abs(d) < 14 }}")
        d1 = await pg.evaluate(where)
        check('…and still there after the text reflows', d1 is not None and abs(d1) < 14, [d0, d1])
        await pg.screenshot(path=OUT + '/reading_mark_text.png')
        check('no page errors', not errs, errs[:3])
        await b.close()
    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
