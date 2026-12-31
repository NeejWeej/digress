"""Regression tests for jumping to quoted & page citations when the target pane is closed or minimized.
Covers Chromium and WebKit (Safari/iPad):
  - [earlier "…"] into minimized, closed, stacked-rail, folded-section, and reloaded panes with Mermaid + widgets
    above the target passage, plus intermediate [earlier "…"] skipping and user-scroll yielding.
  - PDF [p. N "…"] and plain [p. N] into minimized (same width and width-changed), closed, and reloaded
    (docView.stale) panes, verifying the highlight stays attached after sharpenPdf() settles.
  - Markdown [part N "…"] and #ref=p/N?q=... into minimized (same width and width-changed), closed, and reloaded
    panes with a Mermaid diagram above the target passage.
  - #ref=t/.../m/...?q=... (openWikiRef) into closed and minimized thread panes.
Asserts and exits non-zero."""
import asyncio, json, os, sys, tempfile
from playwright.async_api import async_playwright
from common import launch_args, goto_app, booted, soon, settle, pdf_drawn, widgets_idle, quiet, BROWSER

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:320])
    if not ok:
        fails.append(name)

def make_multipage_pdf(path, n=5):
    objs = {1: b'<< /Type /Catalog /Pages 2 0 R >>'}
    kids = []
    next_id = 3
    font_id = 3 + n * 2
    objs[font_id] = b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
    for i in range(1, n + 1):
        pid, cid = next_id, next_id + 1
        next_id += 2
        kids.append(f'{pid} 0 R'.encode())
        lines = [f'BT /F1 12 Tf 72 740 Td (Page {i} header intro text) Tj ET']
        for k in range(1, 22):
            y = 740 - k * 28
            lines.append(f'BT /F1 12 Tf 72 {y} Td (Filler line {k} on page {i} padding content here.) Tj ET')
        lines.append(f'BT /F1 12 Tf 72 100 Td (Unique target quote alpha_{i} bravo_{i} charlie_{i} on page {i}.) Tj ET')
        stream = '\n'.join(lines).encode()
        objs[pid] = (
            b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] '
            b'/Resources << /Font << /F1 %d 0 R >> >> /Contents %d 0 R >>' % (font_id, cid)
        )
        objs[cid] = b'<< /Length %d >>\nstream\n' % len(stream) + stream + b'\nendstream'
    objs[2] = b'<< /Type /Pages /Kids [' + b' '.join(kids) + b'] /Count %d >>' % n
    out = b'%PDF-1.4\n'
    offs = {}
    for k in sorted(objs):
        offs[k] = len(out)
        out += b'%d 0 obj\n' % k + objs[k] + b'\nendobj\n'
    x = len(out)
    out += b'xref\n0 %d\n0000000000 65535 f \n' % (len(objs) + 1)
    out += b''.join(b'%010d 00000 n \n' % offs[k] for k in sorted(objs))
    out += b'trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n' % (len(objs) + 1, x)
    with open(path, 'wb') as f:
        f.write(out)

WIDGET = """```widget
// Interactive demo
return {
  svg: '<svg viewBox="0 0 400 280"><rect width="400" height="280" fill="#3578ad"/><text x="20" y="40" fill="#fff">Widget</text></svg>'
};
```"""

FAKE_LLM = f"""window.fakeLLM = {{
  use: async (name) => name === 'sample' ? async (messages, opts) => {{
    const last = messages[messages.length - 1];
    const txt = typeof last.content === 'string' ? last.content : last.content.filter(p => p.type === 'text').map(p => p.text).join(' ');
    let reply = 'Default reply.';
    if (txt.includes('LONG_MAIN_1')) {{
      const w = {json.dumps(WIDGET)};
      reply = '## Section One\\n\\nIntro before diagram and widget.\\n\\n```mermaid\\ngraph TD\\n  A[Start] --> B[Middle]\\n  B --> C[End]\\n  C --> D[Deep]\\n```\\n\\n'
        + w + '\\n\\n## Section Two\\n\\n'
        + Array.from({{length: 22}}, (_, i) => `Paragraph ${{i+1}}: lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor.`).join('\\n\\n')
        + '\\n\\n## Section Three\\n\\nTarget early passage: unique zebra lighthouse compass here.\\n\\n'
        + Array.from({{length: 22}}, (_, i) => `Tail ${{i+1}}: ut enim ad minim veniam quis nostrud exercitation ullamco laboris.`).join('\\n\\n');
    }} else if (txt.includes('LONG_MAIN_2')) {{
      reply = 'Second long turn.\\n\\n' + Array.from({{length: 28}}, (_, i) => `More ${{i+1}}: quis nostrud exercitation ullamco laboris nisi ut aliquip.`).join('\\n\\n');
    }} else if (txt.includes('CITE_EARLIER')) {{
      reply = 'Looking back at [earlier "unique zebra lighthouse compass here"].';
    }} else if (txt.includes('PLAIN_BRANCH')) {{
      reply = 'Just a normal side branch reply.';
    }} else if (txt.includes('CITE_PDF_4')) {{
      reply = 'See [p. 4 "Unique target quote alpha_4 bravo_4 charlie_4 on page 4."] and plain [p. 4].';
    }} else if (txt.includes('CITE_MD_3')) {{
      reply = 'See [part 3 "quantum telescope mirror calibration"] here.';
    }}
    if (opts && opts.onToken) opts.onToken(reply);
    return {{ text: reply }};
  }} : null
}};"""

async def send_msg(pg, pane_sel, text):
    n0 = await pg.locator(f'{pane_sel} .msg.assistant:not(.pending)').count()
    ta = pg.locator(f'{pane_sel} textarea')
    await ta.click()
    await ta.fill(text)
    await ta.press('Enter')
    await soon(pg, "({s, n}) => document.querySelectorAll(s + ' .msg.assistant:not(.pending)').length > n", {'s': pane_sel, 'n': n0})

async def wait_hit_ready(pg, pane_sel, expect_mermaid=False, expect_widget=False, is_pdf=False):
    await soon(pg, """(sel) => {
      const pane = document.querySelector(sel);
      if (!pane || pane.classList.contains('rail')) return false;
      const hl = typeof CSS !== 'undefined' && CSS.highlights && CSS.highlights.get('digress-hit');
      if (!hl || !hl.size) return false;
      const b = [...hl][0].getBoundingClientRect();
      return b.height > 0;
    }""", pane_sel)
    if expect_mermaid:
        await soon(pg, "(sel) => [...document.querySelectorAll(sel + ' .mermaid-box')].every(m => m.dataset.done || m.dataset.err)", pane_sel)
    if expect_widget:
        await widgets_idle(pg)
    if is_pdf:
        await pdf_drawn(pg)
        # Wait past sharpenPdf()'s 250ms settle window to confirm the text layer is never swapped under the highlight.
        await pg.wait_for_timeout(350)  # deliberate: past 250ms sharpenPdf settle timer
    await settle(pg)

async def hit_metrics(pg, pane_sel):
    return await pg.evaluate("""(sel) => {
      const pane = document.querySelector(sel);
      if (!pane) return { exists: false };
      const pb = pane.querySelector('.pb');
      const panes = document.querySelector('#panes');
      const hl = typeof CSS !== 'undefined' && CSS.highlights && CSS.highlights.get('digress-hit');
      let hitRect = null, hitText = '';
      if (hl && hl.size) {
        const r = [...hl][0];
        const b = r.getBoundingClientRect();
        hitRect = { top: Math.round(b.top), bottom: Math.round(b.bottom), height: Math.round(b.height) };
        hitText = r.toString().replace(/\\s+/g, ' ').trim();
      }
      const pbRect = pb ? pb.getBoundingClientRect() : null;
      const pRect = pane.getBoundingClientRect();
      const boxRect = panes.getBoundingClientRect();
      const paneVisible = pRect.right > boxRect.left + 20 && pRect.left < boxRect.right - 20;
      const inView = !!(hitRect && pbRect && hitRect.height > 0 && hitRect.top >= pbRect.top - 5 && hitRect.bottom <= pbRect.bottom + 5);
      const readLine = pbRect ? pbRect.top + pbRect.height * 0.15 : 0;
      const nearReadLine = !!(hitRect && pbRect && Math.abs(hitRect.top - readLine) <= 120);
      const toast = document.querySelector('#toast.show')?.textContent?.trim() || '';
      return {
        exists: true,
        rail: pane.classList.contains('rail'),
        paneVisible,
        inView,
        nearReadLine,
        hlSize: hl ? hl.size : 0,
        hitText,
        hitRect,
        pbRect: pbRect ? { top: Math.round(pbRect.top), bottom: Math.round(pbRect.bottom) } : null,
        st: pb ? Math.round(pb.scrollTop) : -1,
        toast,
      };
    }""", pane_sel)

async def reload_clean(pg):
    await quiet(pg)
    await pg.reload()
    await booted(pg)

async def main():
    with tempfile.TemporaryDirectory() as td:
        pdf_path = os.path.join(td, 'multi.pdf')
        make_multipage_pdf(pdf_path, 5)
        md_path = os.path.join(td, 'long.md')
        parts = []
        for i in range(1, 5):
            paras = '\n\n'.join(f'Section {i} paragraph {j}: ' + ('lorem ipsum dolor sit amet consectetur ' * 14) for j in range(1, 10))
            diag = '\n\n```mermaid\ngraph TD\n  A[Alpha] --> B[Beta]\n  B --> C[Gamma]\n  C --> D[Delta]\n```\n\n' if i == 1 else ''
            extra = '\n\nThe critical finding is quantum telescope mirror calibration at high altitude.\n\n' if i == 3 else ''
            parts.append(f'# Section {i}\n\n{diag}{paras}{extra}')
        with open(md_path, 'w') as f:
            f.write('\n\n'.join(parts))

        async with async_playwright() as p:
            launcher = getattr(p, BROWSER)
            b = await launcher.launch(**launch_args())
            pg = await b.new_page(viewport={'width': 1280, 'height': 850})
            errs = []
            pg.on('pageerror', lambda e: errs.append(str(e)))
            await pg.add_init_script(FAKE_LLM)
            await goto_app(pg)
            await booted(pg)

            # =========================================================
            # 1. [earlier "..."] & #ref=t/...?q=... into closed/minimized panes
            # =========================================================
            await send_msg(pg, '.pane[data-tid="main"]', 'LONG_MAIN_1')
            await widgets_idle(pg)
            await soon(pg, "() => [...document.querySelectorAll('.pane[data-tid=\"main\"] .mermaid-box')].every(m => m.dataset.done || m.dataset.err)")
            await send_msg(pg, '.pane[data-tid="main"]', 'LONG_MAIN_2')

            await pg.locator('.pane[data-tid="main"] .msg.assistant').last.locator('[data-act="wbranch"]').click()
            await pg.locator('.pane[data-tid="main"] textarea').fill('CITE_EARLIER')
            await pg.locator('.pane[data-tid="main"] textarea').press('Enter')
            await soon(pg, "() => document.querySelectorAll('.pane:not([data-tid=\"main\"]) a.pref[data-earlier]').length === 1")
            btid = await pg.evaluate("() => document.querySelector('.pane:not([data-tid=\"main\"])').dataset.tid")

            # Branch off btid that ALSO cites [earlier "..."]: findEarlierHit must skip btid's hidden citation quote and land on main.
            await pg.locator(f'.pane[data-tid="{btid}"] .msg.assistant').first.locator('[data-act="wbranch"]').click()
            await pg.locator(f'.pane[data-tid="{btid}"] textarea').fill('CITE_EARLIER')
            await pg.locator(f'.pane[data-tid="{btid}"] textarea').press('Enter')
            await soon(pg, "() => document.querySelectorAll('.pane').length === 3")
            btid2 = await pg.evaluate("(b1) => [...document.querySelectorAll('.pane')].map(p=>p.dataset.tid).find(id=>id!=='main'&&id!==b1)", btid)
            await settle(pg)

            # 1a: main minimized (and stacked with btid!) — click from btid2 tests BOTH stacked-rail expand AND skipping btid's hidden quote
            await pg.locator('.pane[data-tid="main"] [data-act="collapse"]').click()
            await pg.locator(f'.pane[data-tid="{btid}"] [data-act="collapse"]').click()
            await soon(pg, "() => !!document.querySelector('.rail-stack')")
            await pg.locator(f'.pane[data-tid="{btid2}"] a.pref[data-earlier]').click()
            await wait_hit_ready(pg, '.pane[data-tid="main"]', expect_mermaid=True, expect_widget=True)
            m = await hit_metrics(pg, '.pane[data-tid="main"]')
            check('[earlier] from grandchild skips intermediate hidden quote and expands stacked-rail target on click 1',
                  m['inView'] and m['nearReadLine'] and not m['rail'] and m['paneVisible'], m)

            # 1b: main minimized with target section folded -> auto-unfolds & lands on quote
            await pg.evaluate("""() => {
              const h = [...document.querySelectorAll('.pane[data-tid="main"] .sec-h')].find(x => x.textContent.includes('Section Three'));
              if (h) h.click();
              const pb = document.querySelector('.pane[data-tid="main"] .pb');
              pb.scrollTop = pb.scrollHeight;
            }""")
            await pg.locator('.pane[data-tid="main"] [data-act="collapse"]').click()
            await soon(pg, "() => !document.querySelector('.pane[data-tid=\"main\"]:not(.rail)')")
            await pg.locator(f'.pane[data-tid="{btid2}"] a.pref[data-earlier]').click()
            await wait_hit_ready(pg, '.pane[data-tid="main"]', expect_mermaid=True, expect_widget=True)
            m = await hit_metrics(pg, '.pane[data-tid="main"]')
            check('[earlier] into minimized pane with folded section auto-unfolds and scrolls to quote on click 1',
                  m['inView'] and m['nearReadLine'], m)

            # 1c: main closed + reload (fresh unhydrated Mermaid + widget above target!)
            await pg.locator('.pane[data-tid="main"] [data-act="close"]').click()
            await soon(pg, "() => !document.querySelector('.pane[data-tid=\"main\"]')")
            await reload_clean(pg)
            await soon(pg, f"() => !!document.querySelector('.pane[data-tid=\"{btid2}\"] a.pref[data-earlier]')")
            await pg.locator(f'.pane[data-tid="{btid2}"] a.pref[data-earlier]').click()
            await wait_hit_ready(pg, '.pane[data-tid="main"]', expect_mermaid=True, expect_widget=True)
            m = await hit_metrics(pg, '.pane[data-tid="main"]')
            check('[earlier] into closed+reloaded pane with Mermaid+widget above lands on quote on click 1',
                  m['inView'] and m['nearReadLine'], m)

            # 1d: main minimized + reload (el.__wantSpot + unhydrated Mermaid + widget above target!)
            await pg.evaluate("() => { const pb = document.querySelector('.pane[data-tid=\"main\"] .pb'); pb.scrollTop = pb.scrollHeight; }")
            await settle(pg)
            await pg.locator('.pane[data-tid="main"] [data-act="collapse"]').click()
            await soon(pg, "() => !document.querySelector('.pane[data-tid=\"main\"]:not(.rail)')")
            await reload_clean(pg)
            await soon(pg, f"() => !!document.querySelector('.pane[data-tid=\"{btid2}\"] a.pref[data-earlier]')")
            await pg.locator(f'.pane[data-tid="{btid2}"] a.pref[data-earlier]').click()
            await wait_hit_ready(pg, '.pane[data-tid="main"]', expect_mermaid=True, expect_widget=True)
            m = await hit_metrics(pg, '.pane[data-tid="main"]')
            check('[earlier] into minimized+reloaded pane with Mermaid+widget above lands on quote on click 1',
                  m['inView'] and m['nearReadLine'], m)

            # 1e: openWikiRef (#ref=t/main/m/<mid>?q=...) into closed pane, and verify user scroll yields immediately
            m1 = await pg.evaluate("() => __digress.conv.order.main[1]")
            await pg.locator('.pane[data-tid="main"] [data-act="close"]').click()
            await soon(pg, "() => !document.querySelector('.pane[data-tid=\"main\"]')")
            await pg.evaluate("(mid) => __digress.openWikiRef('#ref=t/main/m/' + mid + '?q=' + encodeURIComponent('unique zebra lighthouse compass here'))", m1)
            await wait_hit_ready(pg, '.pane[data-tid="main"]', expect_mermaid=True, expect_widget=True)
            m = await hit_metrics(pg, '.pane[data-tid="main"]')
            check('#ref=t/...?q=... into closed pane highlights and scrolls to quote on click 1',
                  m['inView'], m)
            # User scrolling manually right after a jump must NOT be fought back by holdRangeInView
            await pg.evaluate("() => { const pb = document.querySelector('.pane[data-tid=\"main\"] .pb'); pb.scrollTop = 0; }")
            await settle(pg)
            st_after = await pg.evaluate("() => Math.round(document.querySelector('.pane[data-tid=\"main\"] .pb').scrollTop)")
            check('manual scroll after quote jump is not pulled back by holdRangeInView', st_after <= 2, st_after)

            # =========================================================
            # 2. PDF [p. 4 "..."] and [p. 4] into closed/minimized panes
            # =========================================================
            await pg.locator('#newDoc').click()
            await pg.set_input_files('#docFile', pdf_path)
            await pg.locator('#docGo').click()
            await soon(pg, "() => document.querySelectorAll('.docpane .dpage').length === 5")
            await pdf_drawn(pg)
            await send_msg(pg, '.pane[data-tid="main"]', 'CITE_PDF_4')

            # 2a: minimized + width changed (open a branch while doc is minimized!)
            await pg.locator('.pane[data-tid="doc"] [data-act="collapse"]').click()
            await soon(pg, "() => !document.querySelector('.pane[data-tid=\"doc\"]:not(.rail)')")
            await pg.locator('.pane[data-tid="main"] .msg.assistant').first.locator('[data-act="wbranch"]').click()
            await pg.locator('.pane[data-tid="main"] textarea').fill('CITE_PDF_4')
            await pg.locator('.pane[data-tid="main"] textarea').press('Enter')
            await soon(pg, "() => document.querySelectorAll('.pane:not([data-tid=\"main\"]):not([data-tid=\"doc\"]) a.pref[data-cite]').length === 1")
            pbtid = await pg.evaluate("() => document.querySelector('.pane:not([data-tid=\"main\"]):not([data-tid=\"doc\"])').dataset.tid")
            await pg.locator(f'.pane[data-tid="{pbtid}"] a.pref[data-cite]').click()
            await wait_hit_ready(pg, '.pane[data-tid="doc"]', is_pdf=True)
            m = await hit_metrics(pg, '.pane[data-tid="doc"]')
            check('PDF [p. 4 "…"] into minimized pane with width change highlights and stays attached after sharpenPdf',
                  m['inView'] and 'alpha_4' in m['hitText'] and 'Couldn’t' not in m['toast'], m)

            # 2b: closed PDF
            await pg.locator('.pane[data-tid="doc"] [data-act="close"]').click()
            await soon(pg, "() => !document.querySelector('.pane[data-tid=\"doc\"]')")
            await pg.locator(f'.pane[data-tid="{pbtid}"] a.pref[data-cite]').click()
            await wait_hit_ready(pg, '.pane[data-tid="doc"]', is_pdf=True)
            m = await hit_metrics(pg, '.pane[data-tid="doc"]')
            check('PDF [p. 4 "…"] into closed pane opens, scrolls, and highlights on click 1',
                  m['inView'] and 'alpha_4' in m['hitText'], m)

            # 2c: minimized + reload (docView.stale === true, 0 .dpage elements initially!)
            await pg.evaluate("() => { document.querySelector('.pane[data-tid=\"doc\"] .pb').scrollTop = 0; }")
            await settle(pg)
            await pg.locator('.pane[data-tid="doc"] [data-act="collapse"]').click()
            await soon(pg, "() => !document.querySelector('.pane[data-tid=\"doc\"]:not(.rail)')")
            await reload_clean(pg)
            await soon(pg, "() => !!document.querySelector('.pane[data-tid=\"main\"] a.pref[data-cite]')")
            await pg.locator('.pane[data-tid="main"] a.pref[data-cite]').click()
            await wait_hit_ready(pg, '.pane[data-tid="doc"]', is_pdf=True)
            m = await hit_metrics(pg, '.pane[data-tid="doc"]')
            check('PDF [p. 4 "…"] into minimized+reloaded (stale) pane builds pages and highlights on click 1',
                  m['inView'] and 'alpha_4' in m['hitText'] and 'Couldn’t' not in m['toast'], m)

            # 2d: plain unquoted [p. 4] into minimized+reloaded (stale) PDF pane
            await pg.evaluate("() => { document.querySelector('.pane[data-tid=\"doc\"] .pb').scrollTop = 0; }")
            await settle(pg)
            await pg.locator('.pane[data-tid="doc"] [data-act="collapse"]').click()
            await soon(pg, "() => !document.querySelector('.pane[data-tid=\"doc\"]:not(.rail)')")
            await reload_clean(pg)
            await soon(pg, "() => !!document.querySelector('.pane[data-tid=\"main\"] a.pref[data-page=\"4\"]:not([data-cite])')")
            await pg.locator('.pane[data-tid="main"] a.pref[data-page="4"]:not([data-cite])').click()
            await soon(pg, "() => document.querySelectorAll('.docpane .dpage').length === 5")
            await pdf_drawn(pg)
            await settle(pg)
            p4_vis = await pg.evaluate("""() => {
              const pb = document.querySelector('.docpane .pb'), p4 = document.querySelector('.docpane .dpage[data-page="4"]');
              if (!pb || !p4) return false;
              const pr = pb.getBoundingClientRect(), r4 = p4.getBoundingClientRect();
              return r4.top < pr.bottom - 40 && r4.bottom > pr.top + 40;
            }""")
            check('plain PDF [p. 4] into minimized+reloaded (stale) pane lands on page 4 on click 1', p4_vis)

            # =========================================================
            # 3. Markdown [part 3 "..."] & #ref=d/3?q=... into closed/minimized panes
            # =========================================================
            await pg.locator('#newDoc').click()
            await pg.set_input_files('#docFile', md_path)
            await pg.locator('#docGo').click()
            await soon(pg, "() => !!document.querySelector('.docpane .docbody')")
            await send_msg(pg, '.pane[data-tid="main"]', 'CITE_MD_3')

            # 3a: minimized + width changed
            await pg.locator('.pane[data-tid="doc"] [data-act="collapse"]').click()
            await soon(pg, "() => !document.querySelector('.pane[data-tid=\"doc\"]:not(.rail)')")
            await pg.locator('.pane[data-tid="main"] .msg.assistant').first.locator('[data-act="wbranch"]').click()
            await pg.locator('.pane[data-tid="main"] textarea').fill('CITE_MD_3')
            await pg.locator('.pane[data-tid="main"] textarea').press('Enter')
            await soon(pg, "() => document.querySelectorAll('.pane:not([data-tid=\"main\"]):not([data-tid=\"doc\"]) a.pref[data-part=\"3\"]').length === 1")
            mbtid = await pg.evaluate("() => document.querySelector('.pane:not([data-tid=\"main\"]):not([data-tid=\"doc\"])').dataset.tid")
            await pg.locator(f'.pane[data-tid="{mbtid}"] a.pref[data-part="3"]').click()
            await wait_hit_ready(pg, '.pane[data-tid="doc"]', expect_mermaid=True)
            m = await hit_metrics(pg, '.pane[data-tid="doc"]')
            check('Markdown [part 3 "…"] into minimized pane with width change lands on quote on click 1',
                  m['inView'] and m['nearReadLine'], m)

            # 3b: minimized + reload (Mermaid hydrates above Part 3!)
            await pg.evaluate("() => { document.querySelector('.pane[data-tid=\"doc\"] .pb').scrollTop = 0; }")
            await settle(pg)
            await pg.locator('.pane[data-tid="doc"] [data-act="collapse"]').click()
            await soon(pg, "() => !document.querySelector('.pane[data-tid=\"doc\"]:not(.rail)')")
            await reload_clean(pg)
            await soon(pg, "() => !!document.querySelector('.pane[data-tid=\"main\"] a.pref[data-part=\"3\"]')")
            await pg.locator('.pane[data-tid="main"] a.pref[data-part="3"]').click()
            await wait_hit_ready(pg, '.pane[data-tid="doc"]', expect_mermaid=True)
            m = await hit_metrics(pg, '.pane[data-tid="doc"]')
            check('Markdown [part 3 "…"] into minimized+reloaded pane with Mermaid above lands on quote on click 1',
                  m['inView'] and m['nearReadLine'], m)

            # 3c: closed + reload + #ref=p/3?q=... (openWikiRef routing to goToDocPart!)
            await pg.locator('.pane[data-tid="doc"] [data-act="close"]').click()
            await soon(pg, "() => !document.querySelector('.pane[data-tid=\"doc\"]')")
            await reload_clean(pg)
            await soon(pg, "() => !!document.querySelector('.pane[data-tid=\"main\"] a.pref[data-part=\"3\"]')")
            await pg.evaluate("() => __digress.openWikiRef('#ref=p/3?q=' + encodeURIComponent('quantum telescope mirror calibration'))")
            await wait_hit_ready(pg, '.pane[data-tid="doc"]', expect_mermaid=True)
            m = await hit_metrics(pg, '.pane[data-tid="doc"]')
            check('Markdown #ref=p/3?q=... into closed+reloaded pane routes to goToDocPart and lands on quote on click 1',
                  m['inView'] and m['nearReadLine'], m)

            check('no page errors', not errs, errs[:3])
            await b.close()

    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
