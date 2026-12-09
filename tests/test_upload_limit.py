"""Document upload size limit follows the server's MAX_UPLOAD_MB (default 50 MB),
instead of a hardcoded 20 MB client cap:
  - Default server (50 MB): a 21 MB PDF uploads, renders, and extracts text.
  - Server with MAX_UPLOAD_MB=1: a 1.5 MB PDF is refused client-side with the
    server's configured 1 MB limit message.
Asserts and exits non-zero."""
import asyncio, os, shutil, sys, tempfile
sys.path.insert(0, os.path.dirname(__file__))
from playwright.async_api import async_playwright
from common import BOOT_WATCH, CORS, PDF_DRAWN_JS, booted, launch_args, soon
from test_server import CDN, FAKES, start

fails = []


def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:300])
    if not ok:
        fails.append(name)


def make_padded_pdf(path, pad_bytes):
    objs = [
        b'1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
        b'2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
        b'3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
        b'4 0 obj\n<< /Length 44 >>\nstream\nBT /F1 18 Tf 72 720 Td (Hello big PDF) Tj ET\nendstream\nendobj\n',
        b'5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
        b'6 0 obj\n<< /Length ' + str(pad_bytes).encode() + b' >>\nstream\n' + (b'0' * pad_bytes) + b'\nendstream\nendobj\n',
    ]
    out = bytearray(b'%PDF-1.4\n')
    offs = []
    for o in objs:
        offs.append(len(out))
        out.extend(o)
    xref = len(out)
    out.extend(f'xref\n0 {len(objs) + 1}\n0000000000 65535 f \n'.encode())
    for off in offs:
        out.extend(f'{off:010d} 00000 n \n'.encode())
    out.extend(f'trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n'.encode())
    with open(path, 'wb') as f:
        f.write(out)


async def open_page(browser, base, errs):
    ctx = await browser.new_context(viewport={'width': 1280, 'height': 820})
    pg = await ctx.new_page()
    pg.on('pageerror', lambda e: errs.append('PAGEERR ' + str(e)))

    async def route(r):
        u = r.request.url
        for k, v in CDN.items():
            if u.endswith(k):
                return await r.fulfill(path=v, content_type='application/javascript', headers=CORS)
        if 'fonts.g' in u:
            return await r.fulfill(body='', content_type='text/css')
        await r.continue_()

    await pg.route('**/*', route)
    await pg.add_init_script(BOOT_WATCH)
    await pg.goto(base + '/')
    await booted(pg)
    return ctx, pg


async def main():
    tmp = tempfile.mkdtemp(prefix='digress-upload-limit-')
    procs = []
    errs = []
    try:
        big_pdf = os.path.join(tmp, 'situational-21mb.pdf')
        make_padded_pdf(big_pdf, 21 * 1024 * 1024)
        small_over_pdf = os.path.join(tmp, 'over-1mb.pdf')
        make_padded_pdf(small_over_pdf, int(1.5 * 1024 * 1024))

        fake_claude = os.path.join(FAKES, 'fake-claude.mjs')
        proc_def, base_def = start({'LLM_PROVIDER': 'claude-code', 'CLAUDE_BIN': fake_claude, 'DATA_DIR': os.path.join(tmp, 'data-def')})
        procs.append(proc_def)
        proc_1mb, base_1mb = start({'LLM_PROVIDER': 'claude-code', 'CLAUDE_BIN': fake_claude, 'DATA_DIR': os.path.join(tmp, 'data-1mb'), 'MAX_UPLOAD_MB': '1'})
        procs.append(proc_1mb)

        async with async_playwright() as p:
            b = await p.chromium.launch(**launch_args())
            # 1. Default 50 MB server accepts a 21 MB PDF
            ctx1, pg1 = await open_page(b, base_def, errs)
            lim1 = await pg1.evaluate("fetch('api/health').then(r=>r.json()).then(h=>h.maxUploadBytes)")
            check('default server exposes 50 MB limit to client', lim1 == 50 * 1024 * 1024, lim1)
            await pg1.locator('#newDoc').click()
            await pg1.set_input_files('#docFile', big_pdf)
            await pg1.locator('#docGo').click()
            await pg1.wait_for_function(PDF_DRAWN_JS, timeout=20000)
            has_asset = await pg1.evaluate('!!(__digress.conv && __digress.conv.doc && __digress.conv.doc.assetId && !__digress.conv.doc.unsaved)')
            check('21 MB PDF uploads and saves on default 50 MB server', has_asset, await pg1.evaluate('__digress.conv && __digress.conv.doc'))
            txt_ok = await soon(pg1, "()=>((document.querySelector('.dpage[data-page=\"1\"] .textLayer')||{}).textContent||'').includes('Hello big PDF')", timeout=10000)
            check('21 MB PDF renders and extracts text', txt_ok)
            await ctx1.close()

            # 2. Server with MAX_UPLOAD_MB=1 rejects a 1.5 MB PDF with the 1 MB message
            ctx2, pg2 = await open_page(b, base_1mb, errs)
            lim2 = await pg2.evaluate("fetch('api/health').then(r=>r.json()).then(h=>h.maxUploadBytes)")
            check('custom MAX_UPLOAD_MB=1 exposes 1 MB limit to client', lim2 == 1 * 1024 * 1024, lim2)
            await pg2.locator('#newDoc').click()
            await pg2.set_input_files('#docFile', small_over_pdf)
            await pg2.locator('#docGo').click()
            msg_ok = await soon(pg2, "()=>/over the 1 MB upload limit/i.test((document.getElementById('docMsg')||{}).textContent||'')")
            msg_text = await pg2.locator('#docMsg').text_content()
            check('1.5 MB PDF rejected client-side with 1 MB message', msg_ok, msg_text)
            check('modal stays open on rejected upload', await pg2.locator('#docModal.show').count() == 1)
            await ctx2.close()

            await b.close()
        check('no page errors', not errs, errs[:5])
    finally:
        for pr in procs:
            pr.terminate()
        shutil.rmtree(tmp, ignore_errors=True)
    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)


asyncio.run(main())
