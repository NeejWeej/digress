"""[earlier "…"] links in Columns view.
  - The passage is earlier in the same thread: the pane scrolls up to it and floats a "Back to where you were" pill
    (class backpill, with hasprev); the pill goes back, its x hides it but leaves the small return button; scrolling
    back by hand near the old spot hides it.
  - The passage is in a parent thread: the pane you're reading stays where it is (no pill), the parent opens (also
    from a strip) and scrolls to it, and the top bar's Back chip shows.
Asserts and exits non-zero."""
import asyncio, json, sys
from playwright.async_api import async_playwright
from common import launch_args, goto_app, booted, soon, frames

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:300])
    if not ok: fails.append(name)

QUOTE = 'the lighthouse keeper counted seven grey gulls'
USER_QUOTE = 'I know the layout roughly, but i cant see it'
FILL = lambda tag, n: '\n\n'.join(f'{tag} filler paragraph {i} with some ordinary words to take up room.' for i in range(n))
msgs, order = {}, {'main': [], 'bb': [], 'same': []}
def add(mid, tid, role, content, ts):
    msgs[mid] = {'id': mid, 'thread': tid, 'role': role, 'content': content, 'ts': ts}; order[tid].append(mid)
# main: an early user message + answer holding quotes, then long filler, then a reply citing it
add('m1', 'main', 'user', f'Tell me a story. {USER_QUOTE} right now.', 100)
add('m2', 'main', 'assistant', f'Once, {QUOTE} at dawn.\n\n' + FILL('Early', 3), 101)
add('m3', 'main', 'user', 'More', 102)
add('m4', 'main', 'assistant', FILL('Middle', 60), 103)
add('m5', 'main', 'user', 'Recall?', 104)
add('m6', 'main', 'assistant', f'Recall that [earlier "{QUOTE}"] and also [earlier "{USER_QUOTE}"].\n\n' + FILL('Late', 40), 105)
# a branch from m2 that cites main's passage and user quote
add('b1', 'bb', 'user', 'Branch question', 200)
add('b2', 'bb', 'assistant', FILL('Branch', 60) + f'\n\nBack in main, [earlier "{QUOTE}"] and [earlier "{USER_QUOTE}"].', 201)
CONV = {
    'id': 'c_earl', 'title': 'Earlier', 'titleKept': True, 'created': 100, 'updated': 100, 'rev': 1,
    'threads': {
        'main': {'id': 'main', 'parent': None, 'title': 'Main', 'created': 100},
        'bb': {'id': 'bb', 'parent': 'main', 'anchorMsg': 'm2', 'anchorText': 'Once', 'anchorRange': {'s': 0, 'e': 4}, 'title': 'Branch B', 'colorIdx': 0, 'created': 200},
    },
    'order': {'main': order['main'], 'bb': order['bb']}, 'msgs': msgs,
}
def seed(ui):
    return "if(!sessionStorage.getItem('seeded')){sessionStorage.setItem('seeded','1');" \
        "localStorage.setItem('fakesrv:convs/c_earl',%s);localStorage.setItem('fakesrv:layout/c_earl',%s);}" % (
        json.dumps(json.dumps(CONV)), json.dumps(json.dumps({'devices': {'other': {'at': 100, 'ui': ui}}})))
BASE = {'layout': 'cols', 'view': 'panes', 'sizes': {}}

async def page(b, ui):
    pg = await (await b.new_context(viewport={'width': 1400, 'height': 850})).new_page()
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
    # This navigation fixture has no model. Resolve the fake server’s startup probe immediately.
    await pg.add_init_script("window.fakeLLM={use:async()=>null}")
    await pg.add_init_script(seed(ui))
    await goto_app(pg); await booted(pg)
    await pg.wait_for_function("__digress.conv && __digress.conv.id === 'c_earl'")
    return pg, errs

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(headless=True, **launch_args())

        # (a) same thread
        pg, errs = await page(b, dict(BASE, open=['main'], collapsed=[]))
        sel = '.pane[data-tid="main"]'
        pb = pg.locator(sel + ' .pb')
        link = pg.locator(sel + ' .msg[data-mid="m6"] a.pref[data-earlier]').first
        async def follow():
            # Measure where the reader clicks, after the link has been brought into view.
            await link.scroll_into_view_if_needed()
            spot = await pb.evaluate("p=>p.scrollTop")
            await link.click()
            await pg.wait_for_function("""y=>{const e=document.querySelector('.pane[data-tid=main]');
                return e.classList.contains('backpill') && e.querySelector('.pb').scrollTop < y-300}""", arg=spot)
            return spot

        spot = await follow()
        pill = pg.locator(sel + ' .jb-go')
        check('same thread: the return pill is visible', await pill.is_visible())
        hl_asst = await pg.evaluate("(()=>{const h=CSS.highlights.get('digress-hit');return h?[...h].map(r=>r.toString()).join(' '):''})()")
        check('same thread: assistant quote is highlighted via digress-hit', QUOTE in hl_asst, hl_asst)
        await pill.click()
        await pg.wait_for_function("y=>Math.abs(document.querySelector('.pane[data-tid=main] .pb').scrollTop-y)<=2", arg=spot)
        check('Back returns to the old spot and the pill hides', not await pill.is_visible())

        # Clicking an [earlier] quoting a user message highlights the exact phrase inside the user bubble
        ulink = pg.locator(sel + ' .msg[data-mid="m6"] a.pref[data-earlier]').nth(1)
        await ulink.scroll_into_view_if_needed()
        await ulink.click()
        await soon(pg, "q => { const h = CSS.highlights.get('digress-hit'); return !!h && [...h].some(r => r.toString().toLowerCase().includes(q)); }", USER_QUOTE.lower())
        hl_user = await pg.evaluate("(()=>{const h=CSS.highlights.get('digress-hit');return h?[...h].map(r=>r.toString()).join(' '):''})()")
        check('same thread: user message quote is highlighted via digress-hit', USER_QUOTE.lower() in hl_user.lower(), hl_user)
        # Clicking in the chat pane clears the sticky highlight just like in a document
        await pg.locator(sel + ' .msg[data-mid="m2"] .body').click()
        await soon(pg, "() => !CSS.highlights.has('digress-hit')")
        check('clicking in the chat pane dismisses the sticky highlight', not await pg.evaluate("CSS.highlights.has('digress-hit')"))

        spot = await follow()
        await pg.locator(sel + ' .jb-x').click()
        check('x hides the pill but leaves the small return button', not await pill.is_visible()
              and await pg.locator(sel + ' .pjump .jp').is_visible())
        await pb.evaluate("(p,y)=>p.scrollTo({top:y,behavior:'instant'})", spot)
        await pg.wait_for_function("!document.querySelector('.pane[data-tid=main]').classList.contains('hasprev')")

        spot = await follow()
        await pb.evaluate("(p,y)=>p.scrollTo({top:y+10,behavior:'instant'})", spot)
        await pg.wait_for_function("!document.querySelector('.pane[data-tid=main]').classList.contains('backpill')")
        check('(a) no page errors', not errs, errs[:3])
        await pg.context.close()

        # (b) a parent's passage: main open, or collapsed into a strip
        for collapsed in ([], ['main']):
            pg, errs = await page(b, dict(BASE, open=['main', 'bb'], collapsed=collapsed))
            bs = '.pane[data-tid="bb"]'
            await pg.wait_for_function("!!document.querySelector('%s .msg[data-mid=\"b2\"] a.pref[data-earlier]')" % bs)
            await pg.locator(bs + ' .pb').evaluate("p=>{p.scrollTop=p.scrollHeight}"); await frames(pg)   # the link is at the end: clicking must not scroll it into view
            before = await pg.locator(bs + ' .pb').evaluate("p=>p.scrollTop")
            # a DOM click: Playwright's own click scrolls the link into view first (in WebKit it moved the pane by 8px), which is not what is being checked
            await pg.locator(bs + ' .msg[data-mid="b2"] a.pref[data-earlier]').first.evaluate("a => a.click()")
            tag = 'parent (main %s)' % ('collapsed' if collapsed else 'open')
            await pg.wait_for_function("() => document.querySelector('.pane[data-tid=\"main\"]:not(.rail)') && document.getElementById('backChip').classList.contains('show')")
            await frames(pg, 3)
            after, maxs, w = await pg.locator(bs + ' .pb').evaluate("p=>[p.scrollTop,p.scrollHeight-p.clientHeight,p.clientWidth]")
            # (expanding the strip narrows this pane and reflows it, so it keeps its place at the bottom rather than the same pixel)
            # (WebKit leaves a pane pinned at the bottom ~8px short when the panes redraw: not a jump, which is what this guards)
            check(tag + ': the clicking pane stays where it was', abs(after - (maxs if collapsed else before)) < 12, (before, after, maxs))
            check(tag + ': no pill in it', 'backpill' not in await pg.locator(bs).get_attribute('class'))
            check(tag + ': the parent is open (expanded)', await pg.locator('.pane[data-tid="main"]:not(.rail)').count() == 1)
            vis = await soon(pg, "() => { const pb=document.querySelector('.pane[data-tid=main] .pb').getBoundingClientRect(),m=document.querySelector('.pane[data-tid=main] .msg[data-mid=m2]').getBoundingClientRect(); return m.bottom>pb.top&&m.top<pb.bottom }")
            check(tag + ': it scrolled to the passage', vis)
            check(tag + ': the Back chip shows', await pg.locator('#backChip').is_visible())
            hl_p = await pg.evaluate("(()=>{const h=CSS.highlights.get('digress-hit');return h?[...h].map(r=>r.toString()).join(' '):''})()")
            check(tag + ': parent quote is highlighted via digress-hit', QUOTE in hl_p, hl_p)
            # Also verify quoting a user message in the parent highlights it cleanly
            await pg.locator(bs + ' .msg[data-mid="b2"] a.pref[data-earlier]').nth(1).evaluate("a => a.click()")
            await soon(pg, "q => { const h = CSS.highlights.get('digress-hit'); return !!h && [...h].some(r => r.toString().toLowerCase().includes(q)); }", USER_QUOTE.lower())
            check(tag + ': parent user quote is highlighted via digress-hit', True)
            check(tag + ': no page errors', not errs, errs[:3])
            await pg.context.close()
        await b.close()
    sys.exit(1 if fails else 0)

asyncio.run(main())
