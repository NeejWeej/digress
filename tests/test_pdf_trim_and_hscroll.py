"""PDF horizontal margin trimming (`ztrim`, per-PDF) and horizontal scroll preservation across collapse/expand,
rail stacks, pane resizes, canvas docking, zoom, and reloads (both PDF and non-doc panes).
Asserts and exits non-zero."""
import asyncio, os, sys, tempfile
from playwright.async_api import async_playwright
from common import (
    ROOT, CORS, OUT, launch_args, goto_app, booted, frames, settle,
    pdf_drawn, soon, saved, quiet, answered,
)

MAP = {
    'marked.min.js': ROOT + 'marked/marked.min.js',
    'purify.min.js': ROOT + 'dompurify/dist/purify.min.js',
    'highlight.min.js': ROOT + '@highlightjs/cdn-assets/highlight.min.js',
    'tex-svg-full.js': ROOT + 'mathjax/es5/tex-svg-full.js',
    'mermaid.min.js': ROOT + 'mermaid/mermaid.min.js',
    'minisearch@7.1.0/dist/umd/index.js': ROOT + 'minisearch/dist/umd/index.js',
    'pdfjs-dist@4.10.38/build/pdf.min.mjs': ROOT + 'pdfjs-dist/build/pdf.min.mjs',
    'pdfjs-dist@4.10.38/build/pdf.worker.min.mjs': ROOT + 'pdfjs-dist/build/pdf.worker.min.mjs',
}
FAKE = r"""window.fakeLLM={use:async(n)=>n==='sample'?async(input,opts)=>{
  const out='A reply about the snipped equation.';
  opts.onText&&opts.onText({text:out});
  return {text:out,truncated:false};
}:null};"""

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:400])
    if not ok:
        fails.append(name)


def make_twoside_pdf(path, n=12, wide_page=10):
    """Build an n-page 612x792 PDF with generous academic margins, alternating odd/even
    twoside offsets, and one wide-diagram page (`wide_page`) outside the initial sample."""
    def page_stream(i):
        if i == wide_page:
            # Wide figure spanning x=30..582 (nearly full width) + caption
            lines = [
                'q 0 0 0 RG 2 w 30 500 552 140 re S Q',
                f'BT /F1 14 Tf 40 660 Td (Wide diagram on page {i}) Tj ET',
                'BT /F1 11 Tf 180 460 Td (Caption beneath the wide figure.) Tj ET',
            ]
            return '\n'.join(lines).encode()
        # Odd pages shifted right: x ≈ 180..480; even pages shifted left: x ≈ 132..432
        x0 = 180 if (i % 2 == 1) else 132
        lines = [
            f'BT /F1 18 Tf {x0} 700 Td (Section {i}: Canonical Model) Tj ET',
            f'q 0 0 0 RG 1 w {x0} 690 m {x0 + 300} 690 l S Q',
        ]
        for k in range(36):
            lines.append(
                f'BT /F1 10 Tf {x0} {665 - 15 * k} Td (Line {k} on page {i}: Every pair belongs to N.) Tj ET'
            )
        return '\n'.join(lines).encode()

    objs = {
        1: b'<< /Type /Catalog /Pages 2 0 R >>',
        3: b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    }
    kids = []
    for i in range(1, n + 1):
        po, co = 2 + 2 * i, 3 + 2 * i
        c = page_stream(i)
        objs[po] = (
            b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] '
            b'/Resources << /Font << /F1 3 0 R >> >> /Contents %d 0 R >>' % co
        )
        objs[co] = b'<< /Length %d >>\nstream\n' % len(c) + c + b'\nendstream'
        kids.append(b'%d 0 R' % po)
    objs[2] = b'<< /Type /Pages /Kids [' + b' '.join(kids) + b'] /Count %d >>' % n
    out = b'%PDF-1.4\n'
    offs = {}
    for k in sorted(objs):
        offs[k] = len(out)
        out += b'%d 0 obj\n' % k + objs[k] + b'\nendobj\n'
    x = len(out)
    size = max(objs) + 1
    out += b'xref\n0 %d\n0000000000 65535 f \n' % size
    out += b''.join(
        (b'%010d 00000 n \n' % offs[k]) if k in offs else b'0000000000 65535 f \n'
        for k in range(1, size)
    )
    out += b'trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n' % (size, x)
    with open(path, 'wb') as f:
        f.write(out)


WHERE_XY = """(()=>{
  const pb=document.querySelector('.docpane .pb'),pr=pb.getBoundingClientRect(),y=pr.top+pb.clientHeight*0.15;
  const pg=[...document.querySelectorAll('.docpane .dpage')].find(p=>p.getBoundingClientRect().bottom>=y);
  const r=pg.getBoundingClientRect();
  return {
    page: +pg.dataset.page,
    fy: (y - r.top) / r.height,
    fx: (pr.left + pb.clientWidth / 2 - r.left) / r.width,
    scrollLeft: pb.scrollLeft,
    scrollWidth: pb.scrollWidth,
    clientWidth: pb.clientWidth,
  };
})()"""


async def scroll_pdf(pg, page_no, fy, fx=None):
    await pg.evaluate(f"""(()=>{{
      const pb=document.querySelector('.docpane .pb'),d=document.querySelector('.docpane .dpage[data-page="{page_no}"]');
      const pr=pb.getBoundingClientRect(),r=d.getBoundingClientRect();
      pb.scrollTop += r.top + r.height * {fy} - (pr.top + pb.clientHeight * 0.15);
      if ({'true' if fx is not None else 'false'}) {{
        const r2=d.getBoundingClientRect();
        pb.scrollLeft += r2.left + r2.width * {fx if fx is not None else 0.5} - (pr.left + pb.clientWidth / 2);
      }}
    }})()""")
    await settle(pg)


async def main():
    tmp = tempfile.mkdtemp()
    pdf = os.path.join(tmp, 'twoside.pdf')
    make_twoside_pdf(pdf)

    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())
        # iPad-ish landscape viewport so two panes sit side by side cleanly
        pg = await b.new_page(viewport={'width': 1180, 'height': 820})
        errs = []
        pg.on('pageerror', lambda e: errs.append('PAGEERR ' + str(e)))

        async def route(r):
            u = r.request.url
            for k, v in MAP.items():
                if u.endswith(k):
                    return await r.fulfill(path=v, content_type='application/javascript', headers=CORS)
            if 'fonts.g' in u:
                return await r.fulfill(body='', content_type='text/css')
            await r.continue_()

        await pg.route('**/*', route)
        await pg.add_init_script(FAKE)
        await goto_app(pg)
        await booted(pg)

        # Open wide-margin twoside PDF
        await pg.locator('#newDoc').click()
        await pg.set_input_files('#docFile', pdf)
        await pg.locator('#docGo').click()
        await pdf_drawn(pg)

        doc = pg.locator('.pane[data-tid=doc]')
        main_ = pg.locator('.pane[data-tid=main]')

        # --- PART 1: Horizontal scroll preservation + zoom centering ---
        await scroll_pdf(pg, 3, 0.35)
        await doc.locator('.pzl').click()
        await doc.locator('.zin').fill('180')
        await doc.locator('.zin').press('Enter')
        await pdf_drawn(pg)
        await settle(pg)

        st0 = await pg.evaluate(WHERE_XY)
        check('zooming in from 100% centers the PDF horizontally instead of snapping left',
              st0['scrollWidth'] > st0['clientWidth'] + 50 and st0['scrollLeft'] > 30 and abs(st0['fx'] - 0.5) < 0.03,
              st0)

        # Pan horizontally to an off-center position (fx ≈ 0.66) and wait for spot debounce
        await scroll_pdf(pg, 3, 0.35, fx=0.66)
        await soon(pg, "() => typeof __digress.conv.ui.dx === 'number' && Math.abs(__digress.conv.ui.dx - 0.66) < 0.03")
        st1 = await pg.evaluate(WHERE_XY)
        check('(scrolled horizontally off-center)', abs(st1['fx'] - 0.66) < 0.02 and st1['scrollLeft'] > st0['scrollLeft'] + 40, [st0, st1])

        # 1a. Collapse and expand the PDF pane at the same width
        await doc.locator('[data-act=collapse]').click()
        await soon(pg, "document.querySelector('.docpane').classList.contains('rail')")
        await doc.click(position={'x': 12, 'y': 200})
        await soon(pg, "!document.querySelector('.docpane').classList.contains('rail')")
        await pdf_drawn(pg)
        await settle(pg)
        st2 = await pg.evaluate(WHERE_XY)
        check('collapsing and reopening the PDF keeps both vertical and horizontal scroll',
              st2['page'] == 3 and abs(st2['fy'] - st1['fy']) < 0.03 and abs(st2['fx'] - st1['fx']) < 0.03,
              [st1, st2])

        # 1b. Horizontal-only scroll immediately followed by collapse (before 150ms debounce)
        await pg.evaluate("(()=>{const pb=document.querySelector('.docpane .pb');pb.scrollLeft=Math.max(0,pb.scrollLeft-80)})()")
        st_imm = await pg.evaluate(WHERE_XY)
        await doc.locator('[data-act=collapse]').click()
        await soon(pg, "document.querySelector('.docpane').classList.contains('rail')")
        await doc.click(position={'x': 12, 'y': 200})
        await soon(pg, "!document.querySelector('.docpane').classList.contains('rail')")
        await pdf_drawn(pg)
        await settle(pg)
        st_imm2 = await pg.evaluate(WHERE_XY)
        check('horizontal-only scroll immediately before collapse is preserved too',
              abs(st_imm2['fx'] - st_imm['fx']) < 0.03, [st_imm, st_imm2])

        # 1c. Collapse into a .rail-stack (2 adjacent collapsed panes) and restore
        # First add a branch so we have 3 panes (doc, main, branch)
        ta = main_.locator('textarea')
        await ta.fill('Give me a quick note.')
        await answered(pg, ta.press('Enter'))
        await scroll_pdf(pg, 3, 0.35, fx=0.66)
        await soon(pg, "() => Math.abs((__digress.conv.ui.dx || 0) - 0.66) < 0.03")
        st_stk0 = await pg.evaluate(WHERE_XY)
        # Collapse doc and main together into a rail-stack
        await doc.locator('[data-act=collapse]').click()
        await main_.locator('[data-act=collapse]').click()
        await pg.locator('.rail-stack[data-stack="doc,main"]').wait_for()
        await pg.locator('.rail-stack[data-stack="doc,main"]').click()
        await pg.locator('[data-rsexpand=doc]').click()
        await soon(pg, "!document.querySelector('.docpane').classList.contains('rail')")
        await pdf_drawn(pg)
        await settle(pg)
        st_stk1 = await pg.evaluate(WHERE_XY)
        check('expanding the PDF from a collapsed stack keeps horizontal center even at a wider pane width',
              st_stk1['page'] == 3 and abs(st_stk1['fy'] - st_stk0['fy']) < 0.03 and abs(st_stk1['fx'] - st_stk0['fx']) < 0.04,
              [st_stk0, st_stk1])
        # Expand main back
        await main_.click(position={'x': 12, 'y': 200})
        await soon(pg, "!document.querySelector('.pane[data-tid=main]').classList.contains('rail')")
        await pdf_drawn(pg)
        await settle(pg)

        # 1d. Reload restores horizontal scroll (`ui.dx`) along with vertical (`ui.dspot`)
        await scroll_pdf(pg, 3, 0.35, fx=0.64)
        await soon(pg, "() => Math.abs((__digress.conv.ui.dx || 0) - 0.64) < 0.03")
        await saved(pg, layout=True)
        await quiet(pg)
        await pg.reload()
        await booted(pg)
        await pdf_drawn(pg)
        await settle(pg)
        st_rel = await pg.evaluate(WHERE_XY)
        check('reloading restores both vertical and horizontal scroll in the PDF',
              st_rel['page'] == 3 and abs(st_rel['fy'] - 0.35) < 0.04 and abs(st_rel['fx'] - 0.64) < 0.04,
              st_rel)

        # 1e. Non-doc pane horizontal scroll preservation across collapse/expand
        # Inject a wide block inside main's .pb to simulate horizontal overflow on a non-doc pane
        await pg.evaluate("""()=>{
          const msgs=document.querySelector('.pane[data-tid=main] .msgs');
          const d=document.createElement('div');
          d.style.cssText='width:1400px;height:20px;';
          d.id='wide-probe';
          msgs.appendChild(d);
          const pb=document.querySelector('.pane[data-tid=main] .pb');
          pb.scrollLeft=220;
        }""")
        await frames(pg, 4)
        ml0 = await pg.evaluate("document.querySelector('.pane[data-tid=main] .pb').scrollLeft")
        await main_.locator('[data-act=collapse]').click()
        await soon(pg, "document.querySelector('.pane[data-tid=main]').classList.contains('rail')")
        await main_.click(position={'x': 12, 'y': 200})
        await soon(pg, "!document.querySelector('.pane[data-tid=main]').classList.contains('rail')")
        await frames(pg, 4)
        ml1 = await pg.evaluate("document.querySelector('.pane[data-tid=main] .pb').scrollLeft")
        check('non-doc panes also preserve horizontal scroll across collapse and expand',
              ml0 > 150 and abs(ml1 - ml0) <= 3, [ml0, ml1])
        await pg.evaluate("document.getElementById('wide-probe')?.remove()")

        # --- PART 2: PDF Horizontal Trim Margins (`ztrim`) ---
        # First check untrimmed baseline scale at 100%
        await doc.locator('.pzl').click()
        await doc.locator('.zin').fill('100')
        await doc.locator('.zin').press('Enter')
        await pdf_drawn(pg)
        await settle(pg)
        s_full = await pg.evaluate("__digress.docView.scale")

        # Now zoom manually to 150%, then toggle Trim margins ON — should reset zoom to 100% and trim margins
        await doc.locator('.pzl').click()
        await doc.locator('.zin').fill('150')
        await doc.locator('.zin').press('Enter')
        await pdf_drawn(pg)
        await scroll_pdf(pg, 3, 0.35)
        w_before = await pg.evaluate(WHERE_XY)

        await doc.locator('[data-act=ztrim]').click()
        await soon(pg, "() => !!__digress.conv.ui.pdfTrim && __digress.docView.scale > " + str(s_full * 1.3))
        await pdf_drawn(pg)
        await settle(pg)

        s_trim = await pg.evaluate("__digress.docView.scale")
        trim_info = await pg.evaluate("""()=>{
          const pb=document.querySelector('.docpane .pb'),pr=pb.getBoundingClientRect();
          const p3=document.querySelector('.dpage[data-page="3"]'),p4=document.querySelector('.dpage[data-page="4"]');
          const f3=p3.querySelector('.dfull'),f4=p4.querySelector('.dfull');
          const pask=p3.querySelector('.pask').getBoundingClientRect();
          const pnum=p3.querySelector('.pnum').getBoundingClientRect();
          return {
            zoom: document.querySelector('.docpane .pzl').textContent,
            on: document.querySelector('.docpane .pzt').classList.contains('on'),
            overflow: pb.scrollWidth - pb.clientWidth,
            p3w: p3.offsetWidth, p4w: p4.offsetWidth,
            l3: parseFloat(f3.style.left), l4: parseFloat(f4.style.left),
            paskInView: pask.left >= pr.left && pask.right <= pr.right,
            pnumInView: pnum.left >= pr.left && pnum.right <= pr.right,
          };
        }""")
        w_after = await pg.evaluate(WHERE_XY)
        check('trim margins resets zoom to 100%, lights up the toggle, and enlarges text significantly',
              trim_info['zoom'] == '100%' and trim_info['on'] and s_trim > s_full * 1.45,
              [s_full, s_trim, trim_info])
        check('trimmed pages fit cleanly with zero horizontal scroll',
              trim_info['overflow'] <= 1, trim_info)
        check('twoside odd and even pages share the same width/scale while shifting to each parity’s own margins',
              abs(trim_info['p3w'] - trim_info['p4w']) <= 2 and trim_info['l3'] < trim_info['l4'] - 20,
              trim_info)
        check('page controls (Ask about p. N and page number) stay visible inside the pane when trimmed',
              trim_info['paskInView'] and trim_info['pnumInView'], trim_info)
        check('toggling trim margins on keeps the current page and vertical reading spot',
              w_after['page'] == w_before['page'] and abs(w_after['fy'] - w_before['fy']) < 0.04,
              [w_before, w_after])
        await pg.screenshot(path=OUT + '/pdf_trimmed_twoside.png')

        # 2b. Snipping while trimmed stores exact full-page anchorRegion and aligns both trimmed and untrimmed
        await scroll_pdf(pg, 3, 0.05)
        await doc.locator('[data-act=snip]').click()
        await soon(pg, "document.querySelector('.docpane').classList.contains('snipping')")
        box = await pg.locator('.docpane .dpage[data-page="3"]').bounding_box()
        await pg.mouse.move(box['x'] + box['width'] * 0.10, box['y'] + box['height'] * 0.08)
        await pg.mouse.down()
        await pg.mouse.move(box['x'] + box['width'] * 0.90, box['y'] + box['height'] * 0.22, steps=6)
        await pg.mouse.up()
        await pg.locator('#pop.show').wait_for()
        await pg.locator('#popIn').fill('Explain this section')
        await answered(pg, pg.locator('#popIn').press('Enter'))
        await pdf_drawn(pg)

        snip_check = await pg.evaluate("""()=>{
          const t=Object.values(__digress.conv.threads).find(x=>x.anchorRegion);
          const p3=document.querySelector('.dpage[data-page="3"]'),reg=p3.querySelector('.dregion'),fn=p3.querySelector(':scope>sup.fn');
          const pr=document.querySelector('.docpane .pb').getBoundingClientRect();
          const rr=reg.getBoundingClientRect(),fr=fn.getBoundingClientRect();
          return {
            region: t && t.anchorRegion,
            hasText: !!(t && t.regionText && t.regionText.includes('Section 3')),
            regLeftInTrim: rr.left >= p3.getBoundingClientRect().left - 2 && rr.right <= p3.getBoundingClientRect().right + 2,
            fnVisible: fr.right <= pr.right + 2,
          };
        }""")
        check('snipping while trimmed records full-page coordinates (shifted past left margin) and extracts text inside the box',
              snip_check['region'] and snip_check['region']['x'] > 0.20 and snip_check['region']['w'] < 0.65 and snip_check['hasText'],
              snip_check)
        check('the snip highlight and branch marker stay visible on the trimmed page',
              snip_check['regLeftInTrim'] and snip_check['fnVisible'], snip_check)

        # 2c. Wide-figure page (page 10) self-heals instead of getting clipped
        await scroll_pdf(pg, 10, 0.2)
        await pdf_drawn(pg)
        await settle(pg)
        wide_info = await pg.evaluate("""()=>{
          const p3=document.querySelector('.dpage[data-page="3"]'),p10=document.querySelector('.dpage[data-page="10"]');
          return {p3w: p3.offsetWidth, p10w: p10.offsetWidth};
        }""")
        check('a later page with a wide diagram widens itself automatically instead of clipping it',
              wide_info['p10w'] > wide_info['p3w'] * 1.3, wide_info)

        # 2d. Remembered per-PDF across reload, and does not apply to a newly opened PDF
        await saved(pg, layout=True)
        await quiet(pg)
        await pg.reload()
        await booted(pg)
        await pdf_drawn(pg)
        await settle(pg)
        reloaded_trim = await pg.evaluate("""()=>{
          return {
            flag: !!__digress.conv.ui.pdfTrim,
            on: document.querySelector('.docpane .pzt').classList.contains('on'),
            scale: __digress.docView.scale,
          };
        }""")
        check('trim margins stays enabled for this PDF after reload',
              reloaded_trim['flag'] and reloaded_trim['on'] and reloaded_trim['scale'] > s_full * 1.2,
              reloaded_trim)

        # Open a second PDF conversation — trim should be OFF by default (per-PDF)
        prev_cid = await pg.evaluate("__digress.conv.id")
        await pg.locator('#newDoc').click()
        await pg.set_input_files('#docFile', pdf)
        await pg.locator('#docGo').click()
        await soon(pg, "(prev) => __digress.conv && __digress.conv.id !== prev", prev_cid)
        await pdf_drawn(pg)
        second_trim = await pg.evaluate("[!!__digress.conv.ui.pdfTrim, document.querySelector('.docpane .pzt').classList.contains('on')]")
        check('trim margins is per-PDF (off by default on a fresh PDF conversation)',
              second_trim == [False, False], second_trim)

        check('no page errors', not errs, '; '.join(errs[:5]))
        await b.close()

    if fails:
        print(f'\n{len(fails)} failed')
        sys.exit(1)
    print('\nall passed')


if __name__ == '__main__':
    asyncio.run(main())
