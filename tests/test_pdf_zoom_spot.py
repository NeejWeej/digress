"""The PDF keeps your place when its pages are laid out again.
  - Zooming in or out (−, +, typing a level, fit) keeps the page and how far down it you were. It used to jump
    pages: panes.js read docView through a delegate stub, as if it were a function, so the page was undefined and
    nothing scrolled, leaving the old pixel offset on pages of another size.
  - So do collapsing and expanding the document pane, its focus button, and a neighbouring pane collapsing (the
    document gets wider and is laid out again).
  - A question asked with the PDF open records the page you're on (m.lookAt), which went missing the same way.
Asserts and exits non-zero."""
import asyncio, sys, os, tempfile
from playwright.async_api import async_playwright
from common import ROOT, CORS, OUT, launch_args, goto_app, booted, frames, settle, pdf_drawn, changed, answered, soon

MAP = {
    'marked.min.js': ROOT + 'marked/marked.min.js',
    'purify.min.js': ROOT + 'dompurify/dist/purify.min.js',
    'highlight.min.js': ROOT + '@highlightjs/cdn-assets/highlight.min.js',
    'tex-svg-full.js': ROOT + 'mathjax/es5/tex-svg-full.js',
    'mermaid.min.js': ROOT + 'mermaid/dist/mermaid.min.js',
    'minisearch@7.1.0/dist/umd/index.js': ROOT + 'minisearch/dist/umd/index.js',
    'pdfjs-dist@4.10.38/build/pdf.min.mjs': ROOT + 'pdfjs-dist/build/pdf.min.mjs',
    'pdfjs-dist@4.10.38/build/pdf.worker.min.mjs': ROOT + 'pdfjs-dist/build/pdf.worker.min.mjs',
}
FAKE = r"""window.fakeLLM={use:async(n)=>n==='sample'?async(input,opts)=>{const out='A short answer.';opts.onText&&opts.onText({text:out});return {text:out,truncated:false}}:null};"""
fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:400])
    if not ok: fails.append(name)

def make_pdf(path, n=12):
    """An n-page PDF written by hand (Helvetica, a heading and lines of text on each page)."""
    def page(i):
        lines = [f'BT /F1 28 Tf 72 720 Td (Page {i}) Tj ET'] + [f'BT /F1 11 Tf 72 {690 - 14 * k} Td (Line {k} of page {i}, some words to read.) Tj ET' for k in range(45)]
        return '\n'.join(lines).encode()
    objs = {1: b'<< /Type /Catalog /Pages 2 0 R >>', 3: b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'}
    kids = []
    for i in range(1, n + 1):
        po, co = 2 + 2 * i, 3 + 2 * i
        c = page(i)
        objs[po] = b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents %d 0 R >>' % co
        objs[co] = b'<< /Length %d >>\nstream\n' % len(c) + c + b'\nendstream'
        kids.append(b'%d 0 R' % po)
    objs[2] = b'<< /Type /Pages /Kids [' + b' '.join(kids) + b'] /Count %d >>' % n
    out = b'%PDF-1.4\n'; offs = {}
    for k in sorted(objs):
        offs[k] = len(out); out += b'%d 0 obj\n' % k + objs[k] + b'\nendobj\n'
    x = len(out); size = max(objs) + 1
    out += b'xref\n0 %d\n0000000000 65535 f \n' % size + b''.join((b'%010d 00000 n \n' % offs[k]) if k in offs else b'0000000000 65535 f \n' for k in range(1, size))
    out += b'trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n' % (size, x)
    open(path, 'wb').write(out)

# the page at the reading line (15% down the pane) and how far down that page it is
WHERE = """(()=>{const pb=document.querySelector('.docpane .pb'),y=pb.getBoundingClientRect().top+pb.clientHeight*0.15;
  const pg=[...document.querySelectorAll('.docpane .dpage')].find(p=>p.getBoundingClientRect().bottom>=y),r=pg.getBoundingClientRect();
  return [+pg.dataset.page, (y-r.top)/r.height]})()"""
PW = "document.querySelector('.docpane .dpage').offsetWidth"

async def scroll_to(pg, n, frac):
    await pg.evaluate(f"""(()=>{{const pb=document.querySelector('.docpane .pb'),d=document.querySelector('.docpane .dpage[data-page="{n}"]');
      pb.scrollTop+=d.getBoundingClientRect().top+d.getBoundingClientRect().height*{frac}-(pb.getBoundingClientRect().top+pb.clientHeight*0.15)}})()""")
    await settle(pg)

def same(a, b): return a[0] == b[0] and abs(a[1] - b[1]) < 0.02

async def main():
    tmp = tempfile.mkdtemp(); pdf = os.path.join(tmp, 'long.pdf'); make_pdf(pdf)
    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())
        pg = await b.new_page(viewport={'width': 1400, 'height': 900})
        errs = []
        pg.on('pageerror', lambda e: errs.append('PAGEERR ' + str(e)))
        async def route(r):
            u = r.request.url
            for k, v in MAP.items():
                if u.endswith(k): return await r.fulfill(path=v, content_type='application/javascript', headers=CORS)
            if 'fonts.g' in u: return await r.fulfill(body='', content_type='text/css')
            await r.continue_()
        await pg.route('**/*', route)
        await pg.add_init_script(FAKE)
        await goto_app(pg); await booted(pg)
        await pg.locator('#newDoc').click(); await pg.set_input_files('#docFile', pdf)
        await pg.locator('#docGo').click(); await pdf_drawn(pg)
        doc = pg.locator('.pane[data-tid=doc]'); main_ = pg.locator('.pane[data-tid=main]')
        check('the document opens with all its pages', await pg.locator('.docpane .dpage').count() == 12)

        async def zoom(action):
            await changed(pg, PW, action); await pdf_drawn(pg); await settle(pg)

        # zoom keeps the page and the spot on it, wherever on the page you were
        for frac in (0.1, 0.6, 0.95):
            await scroll_to(pg, 6, frac); w0 = await pg.evaluate(WHERE)
            await doc.hover(); await zoom(doc.locator('[data-act=zin]').click()); w1 = await pg.evaluate(WHERE)
            check(f'zooming in keeps the page and the spot on it ({frac:.0%} down page 6)', same(w0, w1), f'{w0} -> {w1}')
            await zoom(doc.locator('[data-act=zout]').click()); w2 = await pg.evaluate(WHERE)
            check(f'…and so does zooming out again ({frac:.0%})', same(w0, w2), f'{w0} -> {w2}')
        await scroll_to(pg, 9, 0.4); w0 = await pg.evaluate(WHERE)
        await doc.hover(); await zoom(doc.locator('[data-act=zin]').click()); await zoom(doc.locator('[data-act=zin]').click()); await zoom(doc.locator('[data-act=zin]').click())
        check('several zoom steps in a row keep it too', same(w0, await pg.evaluate(WHERE)), f'{w0} -> {await pg.evaluate(WHERE)}')
        await doc.locator('.pzl').click(); await doc.locator('.zin').fill('170'); await zoom(doc.locator('.zin').press('Enter'))
        check('typing a zoom level keeps it', same(w0, await pg.evaluate(WHERE)), f'{w0} -> {await pg.evaluate(WHERE)}')
        await zoom(doc.locator('[data-act=ztrim]').click())
        check('trimming margins keeps it', same(w0, await pg.evaluate(WHERE)), f'{w0} -> {await pg.evaluate(WHERE)}')
        await doc.locator('[data-act=ztrim]').click(); await pdf_drawn(pg); await settle(pg)
        check('…and turning trim margins off keeps it too', same(w0, await pg.evaluate(WHERE)), f'{w0} -> {await pg.evaluate(WHERE)}')
        await pg.screenshot(path=OUT + '/pdf_zoom_spot.png')

        # collapsing and expanding the document pane
        await scroll_to(pg, 6, 0.6); w0 = await pg.evaluate(WHERE)
        await doc.hover(); await doc.locator('[data-act=collapse]').click(); await soon(pg, "document.querySelector('.docpane').classList.contains('rail')")
        await doc.click(position={'x': 10, 'y': 200}); await soon(pg, "!document.querySelector('.docpane').classList.contains('rail')"); await pdf_drawn(pg); await settle(pg)
        check('collapsing and expanding the document keeps the page and the spot on it', same(w0, await pg.evaluate(WHERE)), f'{w0} -> {await pg.evaluate(WHERE)}')

        # its focus button (the pages are laid out again at the new width, both ways)
        await scroll_to(pg, 7, 0.85); w0 = await pg.evaluate(WHERE); pw0 = await pg.evaluate(PW)
        await doc.hover(); await changed(pg, PW, doc.locator('[data-act=focus]').click()); await pdf_drawn(pg); await settle(pg)
        check('focusing the document keeps it (pages laid out wider)', same(w0, await pg.evaluate(WHERE)) and await pg.evaluate(PW) > pw0 * 1.3, f'{w0} -> {await pg.evaluate(WHERE)}')
        await changed(pg, PW, doc.locator('[data-act=focus]').click()); await pdf_drawn(pg); await settle(pg)
        check('…and unfocusing it', same(w0, await pg.evaluate(WHERE)), f'{w0} -> {await pg.evaluate(WHERE)}')

        # a neighbouring pane collapsing widens the document
        await scroll_to(pg, 4, 0.7); w0 = await pg.evaluate(WHERE)
        await main_.hover(); await changed(pg, PW, main_.locator('[data-act=collapse]').click()); await pdf_drawn(pg); await settle(pg)
        check('the main thread collapsing (the document gets wider) keeps it', same(w0, await pg.evaluate(WHERE)), f'{w0} -> {await pg.evaluate(WHERE)}')
        await changed(pg, PW, main_.click(position={'x': 10, 'y': 200})); await pdf_drawn(pg); await settle(pg)
        check('…and expanding it again', same(w0, await pg.evaluate(WHERE)), f'{w0} -> {await pg.evaluate(WHERE)}')

        # the page you're on goes with a question (PROMPTS.lookingAt): saved on the question as lookAt
        await scroll_to(pg, 8, 0.3)
        await soon(pg, "document.querySelector('.docpane .ph-origin').textContent.includes('Page 8')")
        ta = main_.locator('textarea'); await ta.fill('What is on this page?'); await answered(pg, ta.press('Enter'))
        look = await pg.evaluate("Object.values(__digress.conv.msgs).filter(m=>m.role==='user').map(m=>m.lookAt)")
        check('a question asked with the PDF open records the page you were on', look == [8], str(look))

        check('no page errors', not errs, '; '.join(errs[:5]))
        await b.close()
    if fails: print(f'\n{len(fails)} failed'); sys.exit(1)
    print('\nall passed')

if __name__ == '__main__':   # (test_pdf_smooth_resize.py imports its helpers)
    asyncio.run(main())
