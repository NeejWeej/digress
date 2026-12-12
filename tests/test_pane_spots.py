"""Coming back to a conversation puts every pane back where you were reading (it used to put each at its end).
The real server, with long conversations stored through its API.
  - Read partway down the main thread and a branch, open another conversation (at once, before the spot's delayed
    save), come back: both panes show the same text at the same height. Math above the spot renders after the pane
    is built and moves the text; the spot is held through that.
  - The spots are this window's layout (ui.pspot, api/layout, never the conversation): saved on leaving, and a reload
    comes back to them.
  - A pane you'd scrolled to the bottom comes back at the bottom (it follows what's new).
  - Scrolling right after coming back isn't undone, and a search result opening the conversation goes to its passage,
    not to the saved spot.
  - Two windows on one conversation each come back to their own spots, and scrolling in one doesn't move the other.
  - A spot whose message is gone leaves the pane at its end, and is dropped.
Asserts and exits non-zero."""
import asyncio, json, os, sys
sys.path.insert(0, os.path.dirname(__file__))
from common import soon, poll, frames, settle, quiet, saved
from common import pane_menu
from sync_common import setup, check, fails
from test_server import req

def seeded(cid, title, n_main, n_branch, math=True):
    para = lambda tag, i: f'{tag} {i}: attention lets token {i} look at every other token and weigh how much each one matters here.'
    main = ('## The idea\n\n' + ('$$\\mathrm{softmax}\\left(\\frac{QK^\\top}{\\sqrt{d_k}}\\right)V$$\n\n' if math else '') +
            '\n\n'.join(' '.join(para(f'{title} sentence', 4 * k + j) for j in range(4)) for k in range(n_main // 4)) +
            ('\n\n$$\\sum_i \\alpha_i v_i$$\n\n' if math else '') + 'The end of the main reply.')
    branch = '\n\n'.join(' '.join(para(f'{title} branch line', 3 * k + j) for j in range(3)) for k in range(n_branch // 3)) + '\n\nThe end of the branch.'
    return {'id': cid, 'title': title, 'titleKept': True, 'created': 1, 'updated': 2, 'nextColor': 1,
            'threads': {'main': {'id': 'main', 'parent': None, 'title': 'Main thread', 'colorIdx': -1},
                        't1': {'id': 't1', 'parent': 'main', 'anchorMsg': 'a1', 'anchorText': 'The idea', 'colorIdx': 0, 'created': 10, 'title': 'Why?'}},
            'msgs': {'u1': {'id': 'u1', 'thread': 'main', 'role': 'user', 'content': f'Explain attention ({title})', 'ver': 0},
                     'a1': {'id': 'a1', 'thread': 'main', 'role': 'assistant', 'content': main, 'ver': 0},
                     'u2': {'id': 'u2', 'thread': 't1', 'role': 'user', 'content': 'Why does it work?', 'ver': 0},
                     'a2': {'id': 'a2', 'thread': 't1', 'role': 'assistant', 'content': branch, 'ver': 0}},
            'order': {'main': ['u1', 'a1'], 't1': ['u2', 'a2']},
            'ui': {'open': ['main', 't1'], 'collapsed': [], 'layout': 'cols', 'view': 'panes', 'sizes': {}}}

# what's at a pane's reading line (15% down, mid-width): the text around that character, and its height in the pane
MARK = """tid=>{const pe=document.querySelector(`.pane[data-tid="${tid}"]`),pb=pe&&pe.querySelector('.pb');if(!pb||!pb.clientHeight)return null;
  const r=pb.getBoundingClientRect(),c=document.caretRangeFromPoint?document.caretRangeFromPoint(r.left+pb.clientWidth/2,r.top+pb.clientHeight*0.15):null;
  let node,off;if(c){node=c.startContainer;off=c.startOffset}else{const p=document.caretPositionFromPoint(r.left+pb.clientWidth/2,r.top+pb.clientHeight*0.15);node=p.offsetNode;off=p.offset}
  if(!node||node.nodeType!==3)return null;const q=document.createRange();q.setStart(node,off);q.setEnd(node,Math.min(node.length,off+1));
  return {text:node.nodeValue.slice(Math.max(0,off-25),off+25),y:Math.round(q.getBoundingClientRect().top-pe.getBoundingClientRect().top),
    bottom:pb.scrollHeight-pb.scrollTop-pb.clientHeight<4,top:Math.round(pb.scrollTop)}}"""
SCROLL = "([tid,f])=>{const pb=document.querySelector(`.pane[data-tid=\"${tid}\"] .pb`);pb.scrollTop=f>=1?pb.scrollHeight:pb.scrollHeight*f}"
SPOTTED = "tid=>!!(__digress.conv.ui.pspot&&__digress.conv.ui.pspot[tid])"
# the spot kept for a pane is the one it's at now (noted a moment after scrolling stops): the character at its reading line
NOTED = """async tid=>{const s=(__digress.conv.ui.pspot||{})[tid];if(!s||s.at==null)return false;const {charPos}=await import('/js/anchors.js');
  const pe=document.querySelector(`.pane[data-tid="${tid}"]`),pb=pe.querySelector('.pb'),r=pb.getBoundingClientRect();
  const c=document.caretRangeFromPoint(r.left+pb.clientWidth/2,r.top+pb.clientHeight*0.15);
  if(!c||c.startContainer.nodeType!==3)return false;
  // A caret past the last character of a paragraph points one beyond the saved character.
  const node=c.startContainer, m=node.parentElement.closest('.msg'), off=Math.min(c.startOffset,node.length-1);
  return !!m&&m.dataset.mid===s.mid&&charPos(m,node,off)===s.at}"""
MATH = "document.querySelectorAll('.pane[data-tid=main] .math .katex, .pane[data-tid=main] mjx-container').length>=2"

async def scroll_to_spot(pg, tid, fraction):
    await pg.evaluate(SCROLL, [tid, fraction])
    assert await poll(lambda: pg.evaluate(NOTED, tid), timeout=10), f'{tid}: reading spot never matched the pane at {fraction}'

def same(a, b):   # the same text at the reading line (a character either way), at the same height
    return bool(a and b and (a['text'][15:35] in b['text'] or b['text'][15:35] in a['text']) and abs(a['y'] - b['y']) <= 4)

async def main():
    async with setup() as s:
        for c in (seeded('cLONG', 'Long', 40, 30), seeded('cSHORT', 'Short', 8, 6, math=False)):
            st, _ = req(s.base, 'PUT', f"/api/store/convs/{c['id']}", c); assert st == 200, st
        A = await s.device(1500); ctx = A.context
        async def open_(pg, cid):
            await pg.locator(f'#clist [data-conv="{cid}"]').first.click(); await soon(pg, "id=>__digress.conv&&__digress.conv.id===id", cid)
        async def held(pg):   # past the time a restored spot is held (math and the rest laid out)
            await soon(pg, MATH)
            await soon(pg, "() => [...document.querySelectorAll('#panes .pane')].every(el => !el.__restoring)")
            await settle(pg)
        await open_(A, 'cLONG'); await held(A)
        # (seeded through the API, it has no search entry yet: opening search indexes the open conversation, as a save would)
        await A.keyboard.press('Control+k'); await soon(A, "!!document.querySelector('#pal.show')"); await A.locator("#palRes .pr").first.wait_for(); await A.keyboard.press('Escape')
        check(await A.evaluate(MARK, 'main') and (await A.evaluate(MARK, 'main'))['bottom'], '(the first time, a pane opens at its end)')

        # read partway down both panes, then leave at once (before the delayed save) and come back
        await scroll_to_spot(A, 'main', 0.45)
        await scroll_to_spot(A, 't1', 0.3)
        m0, b0 = await A.evaluate(MARK, 'main'), await A.evaluate(MARK, 't1')
        await open_(A, 'cSHORT'); await quiet(A)
        lay = json.loads(req(s.base, 'GET', '/api/layout/cLONG')[1])
        ps = [d['ui'].get('pspot', {}) for d in lay.get('devices', {}).values()]
        check(any('main' in p and 't1' in p for p in ps), 'leaving saves both spots in this window’s layout at once, not after the delay', ps)
        await open_(A, 'cLONG')
        m1, b1 = await A.evaluate(MARK, 'main'), await A.evaluate(MARK, 't1')
        check(same(m0, m1), 'coming back: the main thread shows the same text at the same height', [m0, m1])
        check(same(b0, b1), '…and so does the branch', [b0, b1])
        await held(A)
        check(same(m0, await A.evaluate(MARK, 'main')), 'still there once the math above it has rendered and moved the text', [m0, await A.evaluate(MARK, 'main')])
        check(not await A.evaluate("JSON.stringify(__digress.conv).includes('pspot')") or 'pspot' not in json.dumps(s.convs()['cLONG']),
              'the spots are never saved with the conversation itself')

        # A new phone profile inherits the desktop layout. Check the original character's
        # actual rectangle after the text wraps and the header takes a different height.
        phone_ctx = await s.b.new_context(viewport={'width': 700, 'height': 285})
        phone = await s.window(phone_ctx, '/#c=cLONG')
        desktop_spot = next(p['main'] for p in ps if 'main' in p)
        await phone.wait_for_function(MATH)
        heights = await phone.evaluate("""async spot=>{
            const {charAt}=await import('/js/anchors.js');
            const pe=document.querySelector('.pane[data-tid=main]'), pb=pe.querySelector('.pb');
            const [node,off]=charAt(pb.querySelector('.msg[data-mid="'+spot.mid+'"]'),spot.at);
            const range=document.createRange();range.setStart(node,off);range.setEnd(node,off+1);
            const top=pb.getBoundingClientRect().top;
            return [spot.y+pe.getBoundingClientRect().top-top, range.getBoundingClientRect().top-top, pb.clientHeight];
        }""", desktop_spot)
        old_y, restored_y, height = heights
        check(old_y > height*0.6+2 and 6 <= restored_y <= height*0.6+2,
              'a desktop character below the phone restore limit lands in the upper part of its visible body', heights)
        await phone_ctx.close()

        # a reload comes back to them
        await quiet(A); await A.reload(); await soon(A, "id=>__digress.conv&&__digress.conv.id===id", 'cLONG'); await held(A)
        check(same(m0, await A.evaluate(MARK, 'main')) and same(b0, await A.evaluate(MARK, 't1')), 'after a reload, both panes are back where you were', [m0, await A.evaluate(MARK, 'main')])

        # collapsing and expanding a pane keeps its spot (including in WebKit where display:none resets scrollTop),
        # and collapsing -> switching conversations -> coming back -> expanding puts it back too
        await A.evaluate(SCROLL, ['t1', 0.45]); b_col = await A.evaluate(MARK, 't1')
        await A.locator('.pane[data-tid=t1] [data-act=collapse]').click()
        await soon(A, "document.querySelector('.pane[data-tid=t1]').classList.contains('rail')")
        await A.locator('.pane[data-tid=t1]').click()
        await soon(A, "!document.querySelector('.pane[data-tid=t1]').classList.contains('rail')"); await frames(A, 3)
        check(same(b_col, await A.evaluate(MARK, 't1')), 'collapsing and expanding a pane keeps its spot (even right after scrolling)', [b_col, await A.evaluate(MARK, 't1')])
        await A.locator('.pane[data-tid=t1] [data-act=collapse]').click()
        await soon(A, "document.querySelector('.pane[data-tid=t1]').classList.contains('rail')")
        await open_(A, 'cSHORT'); await open_(A, 'cLONG'); await held(A)
        await A.locator('.pane[data-tid=t1]').click()
        await soon(A, "!document.querySelector('.pane[data-tid=t1]').classList.contains('rail')"); await frames(A, 3)
        check(same(b_col, await A.evaluate(MARK, 't1')), 'a pane left collapsed across a conversation switch comes back to its spot when expanded', [b_col, await A.evaluate(MARK, 't1')])

        # at the bottom: nothing kept, comes back at the bottom
        await A.evaluate(SCROLL, ['main', 1]); await soon(A, f"!({SPOTTED})('main')")
        await open_(A, 'cSHORT'); await open_(A, 'cLONG'); await held(A)
        check((await A.evaluate(MARK, 'main'))['bottom'], 'a pane left at the bottom comes back at the bottom', await A.evaluate(MARK, 'main'))

        # scrolling right after coming back isn't undone
        await scroll_to_spot(A, 'main', 0.45); spot = await A.evaluate(MARK, 'main')
        await open_(A, 'cSHORT'); await open_(A, 'cLONG')
        box = await A.locator('.pane[data-tid=main] .pb').bounding_box()
        await A.mouse.move(box['x'] + box['width'] / 2, box['y'] + 200); await A.mouse.wheel(0, -900); await settle(A)
        after_wheel = (await A.evaluate(MARK, 'main'))['top']
        await held(A)
        now = await A.evaluate(MARK, 'main')
        check(abs(now['top'] - after_wheel) <= 2 and not same(spot, now), 'scrolling right after coming back is left where you scrolled to', [spot, after_wheel, now])

        # a search result opening the conversation goes to its passage, not the saved spot
        await scroll_to_spot(A, 'main', 0.7)
        await open_(A, 'cSHORT')
        await A.keyboard.press('Control+k'); await A.locator('#palIn').fill('Long sentence 2 attention lets token 2')
        # (the other conversations are indexed when search first opens: wait for the passage's own result)
        ROW = "[...document.querySelectorAll('#pal.show #palRes .pr')].find(e=>/Long sentence 2\\b/.test(e.textContent))"
        check(await soon(A, f"!!{ROW}", timeout=20000), '(search finds the passage in the other conversation)')
        await A.evaluate(f"{ROW}.click()"); await soon(A, "id=>__digress.conv&&__digress.conv.id===id", 'cLONG'); await held(A)
        hit = await A.evaluate("""(()=>{const h=CSS.highlights&&CSS.highlights.get('digress-hit');if(!h)return null;const r=[...h][0].getBoundingClientRect(),pb=document.querySelector('.pane[data-tid=main] .pb').getBoundingClientRect();
          return {inView:r.top>=pb.top&&r.bottom<=pb.bottom,text:[...h][0].toString()}})()""")
        check(hit and hit['inView'], 'a search result opening it goes to the passage it found (still in view after the spot would have been held)', hit)

        # two windows on the same conversation: each its own spot, and one scrolling doesn't move the other
        await scroll_to_spot(A, 'main', 0.45); mA = await A.evaluate(MARK, 'main')
        B = await s.window(ctx, '/#c=cLONG'); await soon(B, "id=>__digress.conv&&__digress.conv.id===id", 'cLONG'); await held(B)
        await scroll_to_spot(B, 'main', 0.2); mB = await B.evaluate(MARK, 'main')
        topA = (await A.evaluate(MARK, 'main'))['top']
        await settle(B, observe_ms=2500)   # deliberate: past the delayed save, so a save of B's spot had its chance to reach A
        check((await A.evaluate(MARK, 'main'))['top'] == topA, 'scrolling in one window doesn’t move the other window’s pane')
        await open_(A, 'cSHORT'); await open_(B, 'cSHORT'); await open_(A, 'cLONG'); await open_(B, 'cLONG'); await held(A); await held(B)
        check(same(mA, await A.evaluate(MARK, 'main')), 'window 1 comes back to its own spot', [mA, await A.evaluate(MARK, 'main')])
        check(same(mB, await B.evaluate(MARK, 'main')), 'window 2 comes back to its own', [mB, await B.evaluate(MARK, 'main')])
        await quiet(B); await B.reload(); await soon(B, "id=>__digress.conv&&__digress.conv.id===id", 'cLONG'); await held(B)
        check(same(mB, await B.evaluate(MARK, 'main')), '…and after a reload too (its own layout, not window 1’s)', [mB, await B.evaluate(MARK, 'main')])

        # what a spot points at is deleted in the other window while this one is away: the branch window 1 was
        # reading partway down is deleted in window 2; coming back, its spot is dropped, and main's still holds
        await scroll_to_spot(A, 't1', 0.4); mA = await A.evaluate(MARK, 'main')
        await open_(A, 'cSHORT'); await quiet(A)
        check('t1' in json.dumps(json.loads(req(s.base, 'GET', '/api/layout/cLONG')[1])), '(window 1 left with a spot in the branch)')
        await pane_menu(B, 't1'); await B.locator('.pane[data-tid=t1] [data-delb]').first.click(); await B.locator('#mOk').click()
        await soon(B, "!__digress.conv.threads.t1"); await saved(B)
        await open_(A, 'cLONG'); await held(A)
        ui = await A.evaluate("({open:__digress.conv.ui.open,pspot:__digress.conv.ui.pspot||{}})")
        check('t1' not in ui['open'] and 't1' not in ui['pspot'], 'a branch deleted in the other window meanwhile: its pane and its spot are gone here too', ui)
        check(same(mA, await A.evaluate(MARK, 'main')), '…and main still comes back to where it was', [mA, await A.evaluate(MARK, 'main')])

        check(not s.errs, 'no page errors', s.errs[:3])
    if fails: print(f'\n{len(fails)} failed'); sys.exit(1)
    print('\nall passed')

asyncio.run(main())
