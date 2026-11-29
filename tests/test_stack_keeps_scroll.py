"""Two adjacent collapsed panes fold into one .rail-stack, which layout() makes anew each time. Panes after it
must not be moved by that (moving an element resets its scroll): PDF, Markdown and chat keep their visible passages as a stack forms or splits, and
a long branch keeps its place when a document reference opens the document. Asserts and exits non-zero."""
import asyncio, base64, json, sys
from pathlib import Path
from playwright.async_api import async_playwright
from common import launch_args, goto_app, booted, soon, frames, FIX, PDF_DRAWN_JS

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:300])
    if not ok: fails.append(name)

LONG = '\n\n'.join(f'Paragraph {i} of a long answer, see [part 2] for the detail.' for i in range(60))
CONV = {
    'id': 'c_stack', 'title': 'Stack scroll', 'titleKept': True, 'created': 100, 'updated': 100, 'rev': 1,
    'doc': {'kind': 'text', 'name': 'paper.md', 'text': 'Page 1 alpha\n\nPage 2 beta\n\nPage 3 gamma'},
    'threads': {
        'main': {'id': 'main', 'parent': None, 'title': 'Main', 'created': 100},
        'ba': {'id': 'ba', 'parent': 'main', 'title': 'Branch A', 'colorIdx': 0, 'created': 200},
        'bb': {'id': 'bb', 'parent': 'main', 'title': 'Branch B', 'colorIdx': 1, 'created': 300},
    },
    'order': {'main': ['u1'], 'ba': ['u2'], 'bb': ['u3', 'a3']},
    'msgs': {
        'u1': {'id': 'u1', 'thread': 'main', 'role': 'user', 'content': 'Overview', 'ts': 100},
        'u2': {'id': 'u2', 'thread': 'ba', 'role': 'user', 'content': 'QA', 'ts': 200},
        'u3': {'id': 'u3', 'thread': 'bb', 'role': 'user', 'content': 'QB', 'ts': 300},
        'a3': {'id': 'a3', 'thread': 'bb', 'role': 'assistant', 'content': LONG, 'ts': 301},
    },
}
SEED = "if(!sessionStorage.getItem('seeded')){sessionStorage.setItem('seeded','1');" \
    "localStorage.setItem('fakesrv:convs/c_stack',%s);" \
    "localStorage.setItem('fakesrv:layout/c_stack',%s);}" % (
        json.dumps(json.dumps(CONV)),
        json.dumps(json.dumps({'devices': {'other': {'at': 100, 'ui': {'open': ['main', 'ba', 'bb'], 'collapsed': ['main', 'ba'], 'layout': 'cols', 'view': 'panes', 'sizes': {}}}}})))

async def open_readers(browser, pdf, ui):
    pg = await browser.new_page(viewport={'width': 960, 'height': 800})
    doc = {'kind': 'pdf', 'name': 'paper.pdf', 'assetId': 'paper'} if pdf else {
        'kind': 'text', 'name': 'paper.md', 'text': LONG}
    seed = {'convs/c_stack': {**CONV, 'doc': doc}, 'layout/c_stack': {'devices': {'other': {'at': 100, 'ui': ui}}}}
    if pdf:
        seed['file/paper'] = {'type': 'application/pdf', 'data': base64.b64encode((Path(FIX) / 'paper.pdf').read_bytes()).decode()}
    await pg.add_init_script("window.fakeLLM={use:async()=>null};for(const [k,v] of Object.entries(" +
                             json.dumps(seed) + "))localStorage.setItem('fakesrv:'+k,JSON.stringify(v))")
    await goto_app(pg); await booted(pg)
    if pdf: await pg.wait_for_function(PDF_DRAWN_JS)
    target = '.docpane .dpage[data-page="2"]' if pdf else '.docpane .docbody p:nth-child(25)'
    return pg, target

# Put a known passage at the reading line in each pane, then measure its actual
# position independently of the app's page indicator or its saved spot.
POSITION = """(e,scroll)=>{const pb=e.closest('.pb'), rect=e.getBoundingClientRect();
        const delta=rect.top+rect.height*0.3-pb.getBoundingClientRect().top-pb.clientHeight*0.15;
        if(scroll)pb.scrollTop+=delta;
        return delta/rect.height}"""

async def stack_round_trip(browser, pdf):
    ui = {'open': ['main', 'ba', 'doc', 'bb'], 'collapsed': ['main'], 'layout': 'cols', 'view': 'panes'}
    pg, target = await open_readers(browser, pdf, ui)
    chat = '.pane[data-tid=bb] .msg.assistant .body p:nth-child(30)'
    await pg.wait_for_function("!document.querySelector('.pane[data-tid=bb]').__restoring")
    for sel in (target, chat):
        await pg.locator(sel).evaluate(POSITION, True)
    await pg.wait_for_function("!!__digress.conv.ui.dspot && !!__digress.conv.ui.pspot?.bb")
    for action in ('collapse', 'expand'):
        if action == 'collapse':
            await pg.locator('.pane[data-tid=ba] [data-act=collapse]').click()
            await pg.locator('.rail-stack[data-stack="main,ba"]').wait_for()
        else:
            await pg.locator('.rail-stack').click()
            await pg.locator('[data-rsexpand=ba]').click()
            await pg.locator('.pane[data-tid=ba]:not(.rail)').wait_for()
        await frames(pg, 4)
        for sel, tolerance in ((target, 0.02 if pdf else 0.5), (chat, 0.5)):
            offset = await pg.locator(sel).evaluate(POSITION, False)
            check(f'{"PDF" if pdf else "Markdown"} / {action}: {sel} stays at the reading line', abs(offset) < tolerance, offset)
    await pg.close()

async def document_inside_stack(browser, pdf):
    ui = {'open': ['doc', 'main', 'bb'], 'collapsed': [], 'layout': 'cols', 'view': 'panes',
          'dspot': ['p', 1, 0.3] if pdf else ['o', 60]}
    pg, target = await open_readers(browser, pdf, ui)
    focus = pg.locator('.pane[data-tid=bb] [data-act=focus]')
    await focus.scroll_into_view_if_needed()
    # Fold during the new scroll, before its debounce can replace the older saved spot.
    await pg.locator(target).evaluate("""e=>{
        const pb=e.closest('.pb');
        pb.addEventListener('scroll',()=>document.querySelector('.pane[data-tid=bb] [data-act=focus]').click(),{once:true});
        const r=e.getBoundingClientRect();pb.scrollTop+=r.top+r.height*0.3-pb.getBoundingClientRect().top-pb.clientHeight*0.15;
    }""")
    await pg.locator('.rail-stack[data-stack="doc,main"]').wait_for()
    await focus.click()
    await pg.locator(target).wait_for(state='attached')
    await frames(pg, 4)
    offset = await pg.locator(target).evaluate(POSITION, False)
    check('restoring the rightmost pane’s neighbours returns to the passage inside the stacked document',
          abs(offset) < (0.02 if pdf else 0.5), (pdf, offset))
    if pdf:
        check('the PDF header agrees with the restored page', await pg.locator('.docpane .pgn').inner_text() == 'Page 2')
    await pg.close()

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(headless=True, **launch_args())
        pg = await (await b.new_context(viewport={'width': 1400, 'height': 850})).new_page()
        errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.add_init_script(SEED)
        await goto_app(pg); await booted(pg)
        await pg.wait_for_function("__digress.conv && __digress.conv.id === 'c_stack'")
        await pg.wait_for_selector('#panes > .rail-stack')
        pb = pg.locator('.pane[data-tid="bb"] .pb')
        await pg.wait_for_function("(()=>{const p=document.querySelector('.pane[data-tid=\"bb\"] .pb');return p&&p.scrollHeight>p.clientHeight+500&&p.querySelector('a.pref[data-part]')})()")
        check('two adjacent collapsed panes are one stack before a long pane', await pg.locator('#panes > .rail-stack').get_attribute('data-stack') == 'main,ba')
        await pb.evaluate("p=>{p.scrollTop=600}"); await frames(pg)
        before = await pb.evaluate("p=>p.scrollTop")
        check('(the pane is scrolled down)', before > 300, before)
        await pg.evaluate("document.querySelector('.pane[data-tid=\"bb\"] .pb a.pref[data-part]').click()")
        await pg.wait_for_selector('.docpane'); await frames(pg, 3)
        after = await pg.locator('.pane[data-tid="bb"] .pb').evaluate("p=>p.scrollTop")
        check('a document reference opening the document leaves the pane after the stack where it was', abs(after - before) < 2, (before, after))
        check('no page errors', not errs, errs[:3])
        await pg.close()
        for pdf in (True, False):
            await stack_round_trip(b, pdf)
            await document_inside_stack(b, pdf)
        await b.close()
    sys.exit(1 if fails else 0)

asyncio.run(main())
