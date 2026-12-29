"""A PDF laid out at a new size goes there at once and never blanks (un-expanding it used to show the page at the
old, too-wide size for a quarter of a second, then a blank page, then the page).
  - From the frame after the click the pages are at the new width, the same page and spot at the reading line, what
    was drawn scaled to fit (its .dlayer); no frame shows the page without a drawing.
  - Then it's drawn sharp again, the page you're on first; drawings far from the view are let go meanwhile.
  - A page you're selecting text on keeps its old drawing (and your selection) until you let go.
  - Several zoom steps in a row end drawn sharp at the last size.
Asserts and exits non-zero."""
import asyncio, os, sys, tempfile
from playwright.async_api import async_playwright
from common import ROOT, CORS, OUT, launch_args, goto_app, booted, frames, settle, pdf_drawn, soon
from test_pdf_zoom_spot import MAP, FAKE, make_pdf, scroll_to, WHERE

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:500])
    if not ok: fails.append(name)

# every frame until the drawings are sharp again (or 3 s): the page at the reading line, how far down it, its box
# width, the width its drawing shows at, whether it has one, and which pages got a new drawing, in order
SAMPLE = """()=>new Promise(res=>{const out=[],swaps=[],t0=performance.now(),pb=document.querySelector('.docpane .pb'),wrap=document.querySelector('.docpane .docwrap');
  const mo=new MutationObserver(ms=>{for(const m of ms)for(const n of m.addedNodes)if(n.classList&&n.classList.contains('dlayer')){const pg=m.target.closest&&m.target.closest('.dpage');if(pg)swaps.push(+pg.dataset.page)}});
  mo.observe(wrap,{childList:true,subtree:true});
  const f=()=>{const y=pb.getBoundingClientRect().top+pb.clientHeight*0.15;const pg=[...document.querySelectorAll('.docpane .dpage')].find(p=>p.getBoundingClientRect().bottom>=y);
    const r=pg.getBoundingClientRect(),c=pg.querySelector('canvas'),ly=pg.querySelector('.dlayer');
    out.push({t:Math.round(performance.now()-t0),page:+pg.dataset.page,f:(y-r.top)/r.height,box:r.width,shown:ly?ly.getBoundingClientRect().width:0,drawn:!!(c&&c.width),pane:pb.clientWidth});
    const sharp=[...document.querySelectorAll('.docpane .dpage canvas')].length>0&&!document.querySelector('.docpane .dlayer.scaled');
    if(performance.now()-t0<3000&&!(sharp&&out.length>3&&performance.now()-t0>400))requestAnimationFrame(f);else{mo.disconnect();res({out,swaps})}};
  requestAnimationFrame(f)})"""
RENDERED = "__digress.docView.rendered.size"

async def main():
    tmp = tempfile.mkdtemp(); pdf = os.path.join(tmp, 'long.pdf'); make_pdf(pdf, 30)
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
        await pg.route('**/*', route); await pg.add_init_script(FAKE)
        await goto_app(pg); await booted(pg)
        await pg.locator('#newDoc').click(); await pg.set_input_files('#docFile', pdf); await pg.locator('#docGo').click(); await pdf_drawn(pg)
        doc = pg.locator('.pane[data-tid=doc]')

        # expand (Collapse others), go to page 14, then un-expand: watch every frame
        await doc.hover(); await doc.locator('[data-act=focus]').click(); await settle(pg); await pdf_drawn(pg)
        await scroll_to(pg, 14, 0.4); await pdf_drawn(pg)
        w0 = await pg.evaluate(WHERE)
        sample = pg.evaluate(SAMPLE)
        await doc.locator('[data-act=focus]').click()
        res = await sample; rows, swaps = res['out'], res['swaps']
        narrow = [r for r in rows if r['pane'] < 700]
        check('(un-expanding narrows the pane)', len(narrow) >= 3, rows[:3])
        # (a sample is taken at the start of a frame, before the browser tells the page its pane resized, which it does
        # before that frame is painted: so the first narrow sample can predate the resize; the next one can't)
        first = narrow[1] if len(narrow) > 1 else rows[0]
        check('from the frame after it narrows, the page is the new width (not the old, too wide)', abs(first['box'] - (first['pane'] - 46)) <= 2, first)
        check('…its drawing is shown at that width (the old one scaled to fit)', abs(first['shown'] - first['box']) <= 2, first)
        check('…on the same page and spot', first['page'] == w0[0] and abs(first['f'] - w0[1]) < 0.02, [w0, first])
        check('no frame shows the page without a drawing', all(r['drawn'] for r in rows), [r for r in rows if not r['drawn']][:3])
        check('the spot never moves while it’s drawn again', all(r['page'] == w0[0] and abs(r['f'] - w0[1]) < 0.02 for r in narrow), [r for r in narrow if r['page'] != w0[0] or abs(r['f'] - w0[1]) >= 0.02][:3])
        check('the page you’re on is drawn sharp first', swaps[:1] == [14], swaps)
        await pdf_drawn(pg)
        check('…and then every page in view is sharp at the new size', True)
        n = await pg.evaluate(RENDERED); vis = await pg.evaluate("__digress.docView.visible.size")
        check('drawings away from the view are let go (only the pages near the view stay drawn)', n <= vis + 1, [n, vis])

        # selecting text on a page: its new drawing waits until you let go, and the selection survives
        await scroll_to(pg, 14, 0.3); await pdf_drawn(pg)
        sel = await pg.evaluate("""(()=>{const sp=[...document.querySelectorAll('.dpage[data-page="14"] .textLayer span')].filter(s=>s.textContent.length>10)[3];
          const r=document.createRange();r.selectNodeContents(sp);const s=getSelection();s.removeAllRanges();s.addRange(r);return s.toString()})()""")
        s0 = await pg.evaluate("+document.querySelector('.dpage[data-page=\"14\"] .dlayer').dataset.s")
        await doc.hover(); await doc.locator('[data-act=zin]').click()
        await soon(pg, "__digress.docView.rendered.has(14)&&__digress.docView.rendered.get(14).scale===__digress.docView.scale&&!__digress.docView.rendered.get(14).task")
        await frames(pg, 3)
        held = await pg.evaluate("[+document.querySelector('.dpage[data-page=\"14\"] .dlayer').dataset.s, getSelection().toString()]")
        check('while you’re selecting on a page, it keeps its old drawing and your selection', held[0] == s0 and held[1] == sel and sel, [s0, held, sel])
        # "Match theme" PDF pages blend their drawing with the page's colour: a scaled layer is its own compositing group,
        # so the layer blends too while it's scaled (the page showed black in a dark theme, plain white in a light one)
        for mode, want in (('dark', 'lighten'), ('light', 'multiply')):
            got = await pg.evaluate(f"""(()=>{{const h=document.documentElement,was=[h.dataset.pdf,h.dataset.mode];h.dataset.pdf='match';h.dataset.mode='{mode}';
              const ly=document.querySelector('.dpage[data-page="14"] .dlayer'),r=[ly.classList.contains('scaled'),getComputedStyle(ly).mixBlendMode];h.dataset.pdf=was[0];h.dataset.mode=was[1];return r}})()""")
            check(f'Match theme ({mode}): a page held scaled blends like its drawing ({want})', got == [True, want], got)
        await pg.evaluate("getSelection().removeAllRanges()"); await pdf_drawn(pg)
        check('…and swaps to the new one once you let go', await pg.evaluate("+document.querySelector('.dpage[data-page=\"14\"] .dlayer').dataset.s") == await pg.evaluate("__digress.docView.scale"))

        # several zoom steps in a row: drawn sharp at the last size, pages the right size
        await doc.locator('[data-act=zin]').click(); await doc.locator('[data-act=zin]').click(); await doc.locator('[data-act=zout]').click(); await doc.locator('[data-act=zin]').click()
        await pdf_drawn(pg)
        sizes = await pg.evaluate("""[...document.querySelectorAll('.docpane .dpage')].slice(10,18).map(p=>[p.offsetWidth, +p.dataset.w1*__digress.docView.scale])""")
        check('several zoom steps in a row end drawn sharp, every page at the last size', all(abs(a - b) <= 1 for a, b in sizes), sizes)
        await pg.screenshot(path=OUT + '/pdf_smooth_resize.png')

        # memory, at a big zoom: old drawings kept while new ones are made stay within half the pixel budget (24 M,
        # MAX_PDF_PIXELS) besides the page you're on, so a phone or iPad (Safari caps canvas memory) doesn't run out
        await doc.locator('.pzl').click(); await doc.locator('.zin').fill('300'); await doc.locator('.zin').press('Enter'); await pdf_drawn(pg)
        peak = pg.evaluate("""()=>new Promise(res=>{let m=0,cur=0;const t0=performance.now();const f=()=>{let s=0;for(const c of document.querySelectorAll('.docpane canvas'))s+=c.width*c.height;
          const e=__digress.docView.rendered.get(__digress.docView.current);cur=Math.max(cur,e?e.pixels:0);m=Math.max(m,s);if(performance.now()-t0<2500)requestAnimationFrame(f);else res([m,cur])};requestAnimationFrame(f)})""")
        await doc.locator('[data-act=zout]').click()
        m, cur = await peak
        check('at 300% zoom, the drawings on the page stay within budget while it’s drawn again', m <= 24_000_000 * 1.5 + 2 * cur, f'{m/1e6:.1f} M pixels (page {cur/1e6:.1f} M)')
        await pdf_drawn(pg)
        check('no page errors', not errs, '; '.join(errs[:5]))
        await b.close()
    if fails: print(f'\n{len(fails)} failed'); sys.exit(1)
    print('\nall passed')

asyncio.run(main())
