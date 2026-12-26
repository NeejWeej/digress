"""Exact-passage citations for PDFs ([p. N "…"]), Markdown/text docs ([part N "…"]), and earlier messages ([earlier "…"]).
  - Quoted citations render only the bracketed label ([p. 1], [part 2], [earlier]), keeping the quote in data-cite so
    DOM text and stored highlight anchors stay unchanged.
  - While streaming, an unclosed quoted citation renders as a stub ([p. 4…], [earlier…]) instead of raw quote text.
  - plain() and convMarkdown() strip the quote syntax cleanly; code spans are untouched.
  - Clicking a PDF or Markdown exact citation scrolls to and highlights the line with a sticky CSS Highlight
    (clears on Esc or clicking in .docpane); a non-matching quote falls back cleanly to a plain page jump.
  - Clicking [earlier] walks the ancestor chain, highlights the earlier message, and pushes onto the Back chip.
Asserts and exits non-zero."""
import asyncio, os, sys, tempfile
from playwright.async_api import async_playwright
from common import FIX, launch_args, goto_app, booted, soon, frames, settle, pdf_drawn

def make_mixed_scan_pdf(path):
    """2-page PDF: p. 1 has a digital text layer; p. 2 is drawn without any text layer (like a scanned page)."""
    p1 = b'BT /F1 14 Tf 72 700 Td (Cover page digital text here) Tj ET'
    p2 = b'0.9 g 72 100 468 600 re f'
    objs = {
        1: b'<< /Type /Catalog /Pages 2 0 R >>',
        2: b'<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
        3: b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R >> >> /Contents 5 0 R >>',
        4: b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 6 0 R >>',
        5: b'<< /Length %d >>\nstream\n' % len(p1) + p1 + b'\nendstream',
        6: b'<< /Length %d >>\nstream\n' % len(p2) + p2 + b'\nendstream',
        7: b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    }
    out = b'%PDF-1.4\n'
    offs = {}
    for n in sorted(objs):
        offs[n] = len(out)
        out += b'%d 0 obj\n' % n + objs[n] + b'\nendobj\n'
    x = len(out)
    out += b'xref\n0 %d\n0000000000 65535 f \n' % (len(objs) + 1) + b''.join(b'%010d 00000 n \n' % offs[n] for n in sorted(objs))
    out += b'trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n' % (len(objs) + 1, x)
    with open(path, 'wb') as f:
        f.write(out)

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:300])
    if not ok: fails.append(name)

FAKE_LLM = """window.fakeLLM = {
  use: async (name) => name === 'sample' ? async (messages, opts) => {
    const last = messages[messages.length - 1];
    const txt = typeof last.content === 'string' ? last.content : last.content.filter(p => p.type === 'text').map(p => p.text).join(' ');
    let reply = 'Default reply.';
    if (txt.includes('CITE_PDF')) {
      reply = 'Exact [p. 1 "differentiable dictionary lookup"] and missing [p. 1 "nonexistent phantom phrase"].';
    } else if (txt.includes('CITE_SCAN')) {
      reply = 'Digital cover [p. 1 "Cover page digital text"] and scanned [p. 2 "scanned passage read visually"].';
    } else if (txt.includes('CITE_MD')) {
      reply = 'See the mechanism [part 2 "quantum tunnel barrier"] here. General context [part 2]. Two claims [part 2 "use the **same order** each time"] [part 2 "the verdict can flip as $T$ grows"]. Loss [part 2 "The loss function $\\\\ell$ used to pretrain language models is **cross-entropy**"].';
    } else if (txt.includes('CITE_DUP')) {
      reply = 'Intro [part 1 "opening setup sentence"]. First copy [part 1 "shared interference phrase here"]. Second [part 2 "unique second section detail"].';
    } else if (txt.includes('SEED_MAIN')) {
      reply = 'Remember the epistemic boundary between source and tutor when studying.';
    } else if (txt.includes('CITE_EARLIER')) {
      reply = 'This connects back to [earlier "epistemic boundary between source and tutor"].';
    }
    if (opts && opts.onToken) opts.onToken(reply);
    return { text: reply };
  } : null
};"""

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())
        pg = await b.new_page(viewport={'width': 1280, 'height': 850})
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.add_init_script(FAKE_LLM)
        await goto_app(pg); await booted(pg)

        # 1. Parsing, rendering, streaming stub, plain(), and convMarkdown()
        r = await pg.evaluate("""() => {
          const d = document.createElement('div');
          __digress.renderRich(d, 'A [p. 4 "short exact phrase"], B [part 2 "second section"], C [earlier "prior point"], and `[p. 4 "in code"]`.', true);
          const links = [...d.querySelectorAll('a.pref')].map(a => ({
            text: a.textContent, page: a.dataset.page || '', part: a.dataset.part || '',
            earlier: a.dataset.earlier || '', cite: a.dataset.cite || ''
          }));
          const s1 = document.createElement('div');
          __digress.renderRich(s1, 'Streaming [p. 12 "half typed quote', false);
          const s2 = document.createElement('div');
          __digress.renderRich(s2, 'Streaming [earlier "half typed', false);
          const p = __digress.plain('See [p. 4 "short exact phrase"] and [part 2 "second section"] and [earlier "prior point"].');
          const md = __digress.convMarkdown({
            title: 'T', threads: { main: { id: 'main', parent: null, title: 'Main' } },
            order: { main: ['m1'] },
            msgs: { m1: { id: 'm1', thread: 'main', role: 'assistant', content: 'Claim [p. 4 "short exact phrase"] and [earlier "prior point"].' } }
          });
          return { text: d.textContent, links, stub1: s1.textContent.trim(), stub2: s2.textContent.trim(), plain: p, md };
        }""")
        check('without a doc, only [earlier "…"] links and strips its quote',
              'prior point' not in r['text'] and '[earlier]' in r['text'], r['text'])
        check('parsed link datasets match (and code span is skipped)',
              len(r['links']) == 1 and r['links'][0]['earlier'] == '1' and r['links'][0]['cite'] == 'prior point', r['links'])
        # With doc context explicitly passed to linkPages, all three kinds link
        r2 = await pg.evaluate("""() => {
          const d = document.createElement('div');
          d.innerHTML = 'A [p. 4 "short exact phrase"], B [part 2 "second section"], C [earlier "prior point"], D [p. 6 "trailing space before bracket" ], <code>[p. 4 "in code"]</code>.';
          __digress.linkPages(d);
          return [...d.querySelectorAll('a.pref')].map(a => [a.textContent, a.dataset.page||a.dataset.part||a.dataset.earlier, a.dataset.cite]);
        }""")
        check('linkPages parses PDF, part, earlier, and trailing-space quoted citations (skipping code)',
              r2 == [['[p. 4]', '4', 'short exact phrase'], ['[part 2]', '2', 'second section'], ['[earlier]', '1', 'prior point'], ['[p. 6]', '6', 'trailing space before bracket']], r2)
        # Mixed lists combining quoted and plain citations
        r3 = await pg.evaluate("""() => {
          const d = document.createElement('div');
          d.innerHTML = 'A [p. 33 "Key Google Use Cases demand (1) higher volume servicing (2) real time", p. 34, p. 35] B [p. 17–24, p. 25 "same rate!"] C [part 1, part 2 "second"].';
          __digress.linkPages(d);
          const s3 = document.createElement('div');
          __digress.renderRich(s3, 'Streaming [p. 36, p. 37 "5.7 seconds', false);
          return {
            text: d.textContent,
            links: [...d.querySelectorAll('a.pref')].map(a => [a.textContent, a.dataset.page||a.dataset.part, a.dataset.cite || '']),
            stub3: s3.textContent.trim(),
          };
        }""")
        check('mixed quoted + plain list citations link each item and keep clean DOM text',
              r3['text'] == 'A [p. 33, p. 34, p. 35] B [p. 17–24, p. 25] C [part 1, part 2].' and r3['links'] == [
                  ['[p. 33', '33', 'Key Google Use Cases demand (1) higher volume servicing (2) real time'],
                  ['p. 34', '34', ''],
                  ['p. 35]', '35', ''],
                  ['[p. 17–24', '17', ''],
                  ['p. 25]', '25', 'same rate!'],
                  ['[part 1', '1', ''],
                  ['part 2]', '2', 'second'],
              ], r3)
        check('streaming unclosed mixed list hides raw quote behind stub', r3['stub3'] == 'Streaming [p. 36, p. 37…]', r3['stub3'])
        check('streaming unclosed [p. N "… hides raw quote behind stub', r['stub1'] == 'Streaming [p. 12…]', r['stub1'])
        check('streaming unclosed [earlier "… hides raw quote behind stub', r['stub2'] == 'Streaming [earlier…]', r['stub2'])
        check('plain() strips inline citation quotes', r['plain'] == 'See [p. 4] and [part 2] and [earlier].', r['plain'])
        check('convMarkdown() strips inline citation quotes', 'Claim [p. 4] and [earlier].' in r['md'], r['md'])

        # Nested quotes and nested brackets in renderRich + linkPages + streaming stub
        r4 = await pg.evaluate("""() => {
          const prev = __digress.conv.doc;
          __digress.conv.doc = { kind: 'text', name: 'Essay.md' };
          const d = document.createElement('div');
          __digress.renderRich(
            d,
            'They [part 3 "summarize this as a “country of geniuses in a datacenter”"] and [part 4 "see [1] and [link](https://example.com) for **details**"] and [earlier "she called it "geniuses" [note 2]"].',
            true,
          );
          const s = document.createElement('div');
          __digress.renderRich(s, 'Streaming [part 3 "summarize this as a “country of geniuses”', false);
          __digress.conv.doc = prev;
          return {
            text: d.textContent.trim(),
            links: [...d.querySelectorAll('a.pref')].map(a => [a.textContent, a.dataset.part || a.dataset.earlier, a.dataset.cite || '']),
            stub: s.textContent.trim(),
          };
        }""")
        check('nested quotes and brackets link cleanly through renderRich + linkPages',
              r4['text'] == 'They [part 3] and [part 4] and [earlier].' and r4['links'] == [
                  ['[part 3]', '3', 'summarize this as a “country of geniuses in a datacenter”'],
                  ['[part 4]', '4', 'see [1] and [link](https://example.com) for **details**'],
                  ['[earlier]', '1', 'she called it "geniuses" [note 2]'],
              ], r4)
        check('streaming unclosed citation with nested curly quotes stays stubbed',
              r4['stub'] == 'Streaming [part 3…]', r4['stub'])

        # 2. PDF exact-passage jump, sticky highlight, Esc & click clearing, and honest fallback
        await pg.locator('#newDoc').click()
        await pg.set_input_files('#docFile', FIX + '/paper.pdf')
        await pg.locator('#docGo').click(); await pdf_drawn(pg); await settle(pg)
        await pg.locator('.pane[data-tid="main"] textarea').fill('CITE_PDF')
        await pg.locator('.pane[data-tid="main"] textarea').press('Enter')
        await soon(pg, "() => document.querySelectorAll('.pane[data-tid=\"main\"] .msg.assistant a.pref').length === 2")

        # Hover PDF citation -> rich hover card shows page + exact quote, no #tipbox
        await pg.locator('.pane[data-tid="main"] .msg.assistant a.pref').nth(0).hover()
        await soon(pg, "() => document.querySelector('#citepop.show')")
        pdf_pop = await pg.evaluate("() => ({ loc: document.querySelector('#citepop .cp-loc')?.textContent || '', quote: document.querySelector('#citepop .cp-quote')?.textContent || '', tip: document.querySelector('#tipbox')?.classList.contains('show') })")
        check('PDF hover card shows page and exact quote without #tipbox',
              pdf_pop['loc'].startswith('p. 1') and 'differentiable dictionary lookup' in pdf_pop['quote'] and not pdf_pop['tip'], pdf_pop)
        await pg.keyboard.press('Escape'); await frames(pg)
        check('Esc closes citation hover card', not await pg.evaluate("document.querySelector('#citepop').classList.contains('show')"))

        # Click exact-match PDF citation
        await pg.locator('.pane[data-tid="main"] .msg.assistant a.pref').nth(0).click()
        await soon(pg, "() => typeof CSS !== 'undefined' && CSS.highlights && CSS.highlights.has('digress-hit')")
        check('PDF exact citation highlights the matched passage', True)
        # Press Esc -> clears sticky highlight
        await pg.keyboard.press('Escape'); await frames(pg)
        check('Esc clears sticky citation highlight',
              not await pg.evaluate("CSS.highlights.has('digress-hit')"))
        # Click again -> highlights, then click in .docpane -> clears
        await pg.locator('.pane[data-tid="main"] .msg.assistant a.pref').nth(0).click()
        await soon(pg, "() => CSS.highlights.has('digress-hit')")
        await pg.locator('.docpane .pb').click(position={'x': 20, 'y': 20}); await frames(pg)
        check('clicking in document pane clears sticky highlight',
              not await pg.evaluate("CSS.highlights.has('digress-hit')"))
        # Click non-matching citation -> falls back cleanly (no fake highlight) and toasts honestly
        await pg.locator('.pane[data-tid="main"] .msg.assistant a.pref').nth(1).click()
        await soon(pg, "() => (document.querySelector('#toast')?.textContent || '').includes('Couldn’t locate that exact quote on p. 1')")
        await settle(pg)
        check('non-matching PDF citation degrades cleanly without fake highlight and shows honest toast',
              not await pg.evaluate("CSS.highlights.has('digress-hit')"))

        # 3. Markdown document exact-passage jump ([part N "…"])
        await pg.locator('#newDoc').click()
        # The second part starts with an ordered list and math: neither the raw
        # list number nor its LaTeX command is rendered as ordinary prose.
        md_doc = ("# First section\n\n" + "Filler sentence. " * 232
                  + "\n\n1. Initialize $\\theta_0$ with a fixed random seed.\n2. Continue learning."
                  + "\n\n# Second section\n\nParticles cross the quantum tunnel barrier exponentially. We use the **same order** each time. But the verdict can flip as $T$ grows. The loss function $\\ell$ used to pretrain language models is **cross-entropy**.\n\n" + "Trailing paragraph. " * 140)
        await pg.locator('#docPaste').fill(md_doc)
        await pg.locator('#docName').fill('Notes')
        await pg.locator('#docGo').click()
        await soon(pg, "() => !!document.querySelector('.docpane .docbody')")
        await pg.locator('.pane[data-tid="main"] textarea').fill('CITE_MD')
        await pg.locator('.pane[data-tid="main"] textarea').press('Enter')
        await soon(pg, "() => document.querySelectorAll('.pane[data-tid=\"main\"] .msg.assistant a.pref[data-part]').length === 5")
        cited = pg.locator('.pane[data-tid="main"] .msg.assistant a.pref[data-part]')
        assert await cited.nth(0).get_attribute('data-label') == '§ 2'
        assert await cited.nth(1).get_attribute('data-label') == '§ 1'
        assert await cited.nth(1).text_content() == '[part 2]'
        await cited.nth(1).click()
        await pg.wait_for_function('''()=>{const body=document.querySelector('.docbody'),pb=body.closest('.pb');
          return Math.abs(body.querySelector('ol').getBoundingClientRect().top -
            pb.getBoundingClientRect().top - pb.clientHeight*.15)<8}''')
        await cited.nth(0).click()
        await soon(pg, "() => CSS.highlights.has('digress-hit')")
        check('Markdown [part N "…"] citation highlights exact passage in .docbody', True)
        await pg.keyboard.press('Escape'); await frames(pg)

        # Markdown formatting inside a source quote must not leak the raw citation
        # into the reply or merge two independent destinations from the same part.
        for index, label, words in [(2, '§ 2', 'same order'),
                                    (3, '§ 2', 'verdict can flip')]:
            link = cited.nth(index)
            assert await link.text_content() == '[part 2]' and await link.get_attribute('data-label') == label
            await link.click()
            await pg.wait_for_function("words => [...(CSS.highlights.get('digress-hit') || [])].some(r=>r.toString().includes(words))", arg=words)
            await pg.keyboard.press('Escape')

        # The model quotes the TeX source, but the reader sees a typeset script ell.
        formula = pg.locator('.docbody p').filter(has_text='The loss function').locator('.katex').last
        await formula.wait_for()
        loss = cited.nth(4)
        assert r'$\ell$' in await loss.get_attribute('data-cite')
        await loss.click()
        await pg.wait_for_function("""() => [...(CSS.highlights.get('digress-hit') || [])].some(range =>
          range.toString().startsWith('The loss function ') && range.toString().endsWith('cross-entropy')
          && range.cloneContents().querySelector('.katex'))""")
        await pg.keyboard.press('Escape')

        # 3b. Duplicate quote across parts (part-scoped matching), H1 title skipping, heading permalink & touch long-press
        await pg.locator('#newDoc').click()
        dup_doc = ("# Article Title\n\nThis is the opening setup sentence before any subsection.\n\n"
                   "## First Topic[#](https://example.com/post#first)\n\n"
                   "Here the shared interference phrase here appears once in part one.\n\n"
                   + "Padding text for part one. " * 135
                   + "\n\n## Second Topic[#](https://example.com/post#second)\n\n"
                   "In part two the shared interference phrase here repeats once, and the shared interference phrase here repeats again, plus a unique second section detail.\n\n"
                   + "Trailing text. " * 60)
        await pg.locator('#docPaste').fill(dup_doc)
        await pg.locator('#docName').fill('Dup Article')
        await pg.locator('#docGo').click()
        await soon(pg, "() => (document.querySelector('.docpane .docbody')?.textContent || '').includes('Article Title')")
        await pg.locator('.pane[data-tid="main"] textarea').fill('CITE_DUP')
        await pg.locator('.pane[data-tid="main"] textarea').press('Enter')
        await soon(pg, "() => document.querySelectorAll('.pane[data-tid=\"main\"] .msg.assistant a.pref[data-part]').length === 3")
        dup_links = pg.locator('.pane[data-tid="main"] .msg.assistant a.pref[data-part]')
        labels = [await dup_links.nth(i).get_attribute('data-label') for i in range(3)]
        check('H1 title skipped: intro is [doc], subsections are § 1 and § 2', labels == ['doc', '§ 1', '§ 2'], labels)
        # Clicking the duplicate phrase cited in part 1 highlights the part 1 match
        await dup_links.nth(1).click()
        await soon(pg, "() => CSS.highlights.has('digress-hit')")
        hit_text = await pg.evaluate("() => [...(CSS.highlights.get('digress-hit') || [])].map(r => r.toString()).join('')")
        check('part-scoped quote highlights unique match in part 1 despite repeats in part 2',
              'shared interference phrase here' in hit_text, hit_text)
        await pg.keyboard.press('Escape'); await frames(pg)
        # Hovering shows section title, quote, and permalink
        await pg.mouse.move(10, 10); await frames(pg)
        await dup_links.nth(1).hover()
        await soon(pg, "() => document.querySelector('#citepop.show')")
        md_pop = await pg.evaluate("() => ({ loc: document.querySelector('#citepop .cp-loc')?.textContent || '', quote: document.querySelector('#citepop .cp-quote')?.textContent || '', href: document.querySelector('#citepop a.cp-ext')?.getAttribute('href') || '' })")
        check('Markdown hover card shows § N · Heading, quote, and heading permalink',
              md_pop['loc'] == '§ 1 · First Topic' and 'shared interference phrase here' in md_pop['quote'] and md_pop['href'] == 'https://example.com/post#first', md_pop)
        await pg.keyboard.press('Escape'); await frames(pg)
        # Touch long-press opens pinned hover card without jumping
        await pg.evaluate("""() => {
          const a = document.querySelectorAll('.pane[data-tid="main"] .msg.assistant a.pref[data-part]')[2];
          const r = a.getBoundingClientRect();
          a.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', clientX: r.left + 4, clientY: r.top + 4 }));
        }""")
        await soon(pg, "() => document.querySelector('#citepop.show.pinned')")
        await pg.evaluate("""() => {
          const a = document.querySelectorAll('.pane[data-tid="main"] .msg.assistant a.pref[data-part]')[2];
          a.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'touch' }));
          a.click();
        }""")
        await frames(pg)
        check('touch long-press opens pinned card and suppresses synthetic jump click',
              await pg.evaluate("() => document.querySelector('#citepop').classList.contains('show') && !CSS.highlights.has('digress-hit')"))
        await pg.keyboard.press('Escape'); await frames(pg)

        # 4. Earlier-message citation across a branch chain + Back chip
        await pg.locator('#newConv').click(); await frames(pg)
        await pg.locator('.pane[data-tid="main"] textarea').fill('SEED_MAIN')
        await pg.locator('.pane[data-tid="main"] textarea').press('Enter')
        await soon(pg, "() => document.querySelectorAll('.pane[data-tid=\"main\"] .msg.assistant').length === 1 && !document.querySelector('.pane[data-tid=\"main\"] .msg.assistant.streaming')")
        # Open a branch off the reply using the reply's Side question button
        await pg.locator('.pane[data-tid="main"] .msg.assistant [data-act="wbranch"]').click()
        await pg.locator('.pane[data-tid="main"] textarea').fill('CITE_EARLIER')
        await pg.locator('.pane[data-tid="main"] textarea').press('Enter')
        await soon(pg, "() => document.querySelectorAll('.pane:not(.docpane)').length === 2")
        branch_pane = pg.locator('.pane:not(.docpane):not([data-tid="main"])')
        await soon(pg, "() => document.querySelectorAll('.pane:not([data-tid=\"main\"]) .msg.assistant a.pref[data-earlier]').length === 1")
        await branch_pane.locator('.msg.assistant a.pref[data-earlier]').hover()
        await soon(pg, "() => document.querySelector('#citepop.show')")
        ear_pop = await pg.evaluate("() => ({ loc: document.querySelector('#citepop .cp-loc')?.textContent || '', quote: document.querySelector('#citepop .cp-quote')?.textContent || '' })")
        check('[earlier] hover card shows thread name and quote',
              'Main thread' in ear_pop['loc'] and 'epistemic boundary' in ear_pop['quote'], ear_pop)
        await branch_pane.locator('.msg.assistant a.pref[data-earlier]').click()
        await soon(pg, "() => CSS.highlights.has('digress-hit') && document.querySelector('#backChip').classList.contains('show')")
        check('[earlier "…"] jumps to ancestor message, highlights it, and shows Back chip', True)
        await pg.locator('#backChip').click(); await frames(pg)
        check('clicking Back chip clears highlight and returns',
              not await pg.evaluate("CSS.highlights.has('digress-hit')"))

        # 5. Scanned (textless) PDF page: inline header indicator + honest toast on quoted citation jump
        with tempfile.TemporaryDirectory() as td:
            scan_pdf = os.path.join(td, 'mixed-scan.pdf')
            make_mixed_scan_pdf(scan_pdf)
            await pg.locator('#newDoc').click()
            await pg.set_input_files('#docFile', scan_pdf)
            await pg.locator('#docGo').click()
            await soon(pg, "() => !!__digress.docState?.loaded && !!document.querySelector('.docpane .dpage[data-page=\"1\"] .textLayer span') && document.querySelectorAll('.docpane .dpage').length === 2")
            await settle(pg)
            check('PDF page with text does not show no-text-layer tag',
                  await pg.locator('.docpane .ph-origin .docnotext').count() == 0)
            await pg.locator('.pane[data-tid="main"] textarea').fill('CITE_SCAN')
            await pg.locator('.pane[data-tid="main"] textarea').press('Enter')
            await soon(pg, "() => document.querySelectorAll('.pane[data-tid=\"main\"] .msg.assistant a.pref').length === 2")
            # Hovering the scanned-page citation still shows the quote in #citepop
            await pg.locator('.pane[data-tid="main"] .msg.assistant a.pref').nth(1).hover()
            await soon(pg, "() => document.querySelector('#citepop.show')")
            scan_pop = await pg.evaluate("() => ({ loc: document.querySelector('#citepop .cp-loc')?.textContent || '', quote: document.querySelector('#citepop .cp-quote')?.textContent || '' })")
            check('scanned-page citation hover card still shows page and quote',
                  scan_pop['loc'] == 'p. 2' and 'scanned passage read visually' in scan_pop['quote'], scan_pop)
            await pg.keyboard.press('Escape'); await frames(pg)
            # Clicking the scanned-page citation jumps cleanly, toasts honestly, and shows inline header tag
            await pg.locator('.pane[data-tid="main"] .msg.assistant a.pref').nth(1).click()
            await soon(pg, "() => (document.querySelector('#toast')?.textContent || '').includes('Jumped to p. 2 — this page has no text layer to highlight.')")
            await soon(pg, "() => !!document.querySelector('.docpane .ph-origin .docnotext')")
            await settle(pg)
            tag_info = await pg.evaluate("() => { const el = document.querySelector('.docpane .ph-origin .docnotext'); return el ? { text: el.textContent, tip: el.getAttribute('title') || el.getAttribute('data-tip') || '' } : null; }")
            check('scanned PDF page shows inline no-text-layer tag with tooltip and no fake highlight',
                  tag_info and tag_info['text'] == 'no text layer' and 'Snip' in tag_info['tip'] and not await pg.evaluate("CSS.highlights.has('digress-hit')"), tag_info)
            # Jumping back to p. 1 highlights normally and clears the no-text-layer tag
            await pg.locator('.pane[data-tid="main"] .msg.assistant a.pref').nth(0).click()
            await soon(pg, "() => CSS.highlights.has('digress-hit') && !document.querySelector('.docpane .ph-origin .docnotext')")
            check('jumping back to text page highlights quote and clears no-text-layer tag', True)

        check('no page errors', not errs, '; '.join(errs[:3]))
        await b.close()
    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
