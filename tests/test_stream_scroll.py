"""Streaming replies patch incrementally so scrolling isn't fought or jittered.
  1. The first KaTeX load and later stream ticks preserve completed blocks and the reader's text selection.
  2. Scrolling up slightly from the bottom stops auto-follow instead of shoving the reader back down.
  3. Scrolling down through a streaming reply never jumps backward and preserves text selection in earlier blocks.
  4. Finishing the stream renders the final reply cleanly with no page errors.
Asserts and exits non-zero."""
import asyncio, sys
from playwright.async_api import async_playwright
from common import launch_args, goto_app, booted, soon, frames

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:300])
    if not ok: fails.append(name)

FAKE = r"""
window.__streamGate = {};
window.fakeLLM = {
  use: async () => async (input, opts) => {
    const step = (k) => new Promise((res) => { window.__streamGate[k] = res; });
    const p1 = '### First section\n\nAlpha paragraph with inline math $x^2 + 1$ and plenty of prose. ' + 'More context here. '.repeat(12) + '\n\n';
    const code = '```js\nconst total = 42;\nconsole.log(total);\n```\n\n';
    const list1 = '- First list item with details.\n- Second list item';
    let s = p1 + code + list1;
    opts.onText({text: s});
    await step('t1');

    // Extend list item 2 and add list item 3
    s += ' finished.\n- Third list item streaming';
    opts.onText({text: s});
    await step('t2');

    for (let i = 1; i <= 16; i++) {
      await step('section' + i);
      s += '\n\n### Later section ' + i + '\n\nParagraph ' + i + ' with enough text to scroll. ' + 'Additional explanation sentences. '.repeat(8);
      opts.onText({text: s});
    }
    await step('done');
    return {text: s};
  }
};
"""

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())
        pg = await b.new_page(viewport={'width': 1280, 'height': 700})
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.add_init_script(FAKE)
        await goto_app(pg); await booted(pg)

        # Make the first formula arrive as raw TeX, even on a fast machine.
        requested, release = asyncio.Event(), asyncio.Event()
        async def hold_katex(route):
            requested.set()
            await asyncio.wait_for(release.wait(), timeout=15)
            await route.fallback()
        await pg.route('**/katex.min.js*', hold_katex)
        ta = pg.locator('.pane[data-tid=main] .composer textarea')
        await ta.fill('Explain in detail')
        await ta.press('Enter')

        # Wait for first streamed content (heading, paragraph, code block, list)
        await soon(pg, "document.querySelectorAll('.pane[data-tid=main] .msg.assistant .body li').length === 2")
        await asyncio.wait_for(requested.wait(), timeout=10)
        formula = pg.locator('.pane[data-tid=main] .msg.assistant .body .math')
        assert await formula.inner_text() == '$x^2 + 1$'
        await pg.evaluate("""() => {
            const b = document.querySelector('.pane[data-tid=main] .msg.assistant .body');
            window.__refs = {
                h3: b.querySelector('h3'),
                p: b.querySelector('p'),
                formula: b.querySelector('.math'),
                cbx: b.querySelector('.cbx'),
                li0: b.querySelector('ul > li'),
            };
            // Select text in the first paragraph
            const r = document.createRange();
            const tn = window.__refs.p.firstChild;
            r.setStart(tn, 0); r.setEnd(tn, 5);
            const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
        }""")
        assert await pg.evaluate("getSelection().toString()") == 'Alpha'
        release.set()
        await formula.locator('.katex').wait_for()
        assert await pg.evaluate("getSelection().toString()") == 'Alpha', 'first math render cleared selection'
        assert await pg.evaluate("""() => {
            const r = __refs;
            r.math = r.formula.querySelector('.katex');
            return r.math?.isConnected && !r.formula.classList.contains('raw') &&
                r.h3.isConnected && r.p.isConnected && r.cbx.isConnected && r.li0.isConnected;
        }"""), 'first math render replaced completed blocks'

        # Advance to t2 (list item 2 finished, list item 3 added)
        await pg.evaluate("window.__streamGate.t1()")
        await soon(pg, "document.querySelectorAll('.pane[data-tid=main] .msg.assistant .body li').length === 3")
        await frames(pg, 2)

        kept = await pg.evaluate("""() => {
            const b = document.querySelector('.pane[data-tid=main] .msg.assistant .body');
            const r = window.__refs;
            return {
                h3: b.querySelector('h3') === r.h3,
                p: b.querySelector('p') === r.p,
                math: b.querySelector('.math .katex') === r.math,
                cbx: b.querySelector('.cbx') === r.cbx,
                li0: b.querySelector('ul > li') === r.li0,
                sel: getSelection().toString(),
            };
        }""")
        check('completed blocks and first list item keep exact DOM identity', kept['h3'] and kept['p'] and kept['math'] and kept['cbx'] and kept['li0'], kept)
        check('text selection in earlier paragraph survives stream tick', kept['sel'] == 'Alpha', kept)

        # Advance by rendered sections so both fast and slow browsers get a real
        # streaming update after each wheel event. Keep the final reply pending.
        async def section(i):
            await pg.evaluate("i => __streamGate['section' + i]()", i)
            await soon(pg, """i => document.querySelector('.pane[data-tid=main] .msg.assistant .body h3:last-of-type')
                ?.textContent === 'Later section ' + i""", i)

        await pg.evaluate("window.__streamGate.t2()")
        for i in range(1, 8):
            await section(i)
        await soon(pg, "document.querySelector('.pane[data-tid=main] .pb').scrollHeight > 1400")
        await frames(pg, 2)

        # Scroll up by 35px from the bottom via wheel: must NOT be shoved back down to bottom
        pb_box = await pg.locator('.pane[data-tid=main] .pb').bounding_box()
        await pg.mouse.move(pb_box['x'] + pb_box['width'] / 2, pb_box['y'] + pb_box['height'] / 2)
        await pg.mouse.wheel(0, -35)
        await soon(pg, """() => {
            const pb = document.querySelector('.pane[data-tid=main] .pb');
            return pb.scrollHeight - pb.scrollTop - pb.clientHeight > 25;
        }""")
        await section(8)
        up_state = await pg.evaluate("""() => {
            const pb = document.querySelector('.pane[data-tid=main] .pb');
            return {top: pb.scrollTop, gap: pb.scrollHeight - pb.scrollTop - pb.clientHeight};
        }""")
        check('scrolling up slightly pauses auto-follow', up_state['gap'] > 25, up_state)

        # Now scroll down repeatedly while streaming continues: scrollTop must never jump backward
        await pg.evaluate("""() => {
            const pb = document.querySelector('.pane[data-tid=main] .pb');
            pb.scrollTop = 200;
            window.__tops = [pb.scrollTop];
            pb.addEventListener('scroll', () => window.__tops.push(pb.scrollTop));
        }""")
        for i in range(9, 17):
            await pg.mouse.wheel(0, 140)
            await section(i)
        await frames(pg)
        tops = await pg.evaluate("window.__tops")
        decs = [(tops[i - 1], tops[i]) for i in range(1, len(tops)) if tops[i] < tops[i - 1] - 1]
        check('scrolling down during streaming never shoves back up', not decs and tops[-1] > 600, {'end': tops[-1], 'decs': decs[:5]})

        # Earlier blocks STILL have the exact same DOM nodes
        still_kept = await pg.evaluate("""() => {
            const b = document.querySelector('.pane[data-tid=main] .msg.assistant .body');
            const r = window.__refs;
            return b.querySelector('h3') === r.h3 && b.querySelector('.cbx') === r.cbx &&
                b.querySelector('p') === r.p && b.querySelector('.math .katex') === r.math &&
                b.querySelector('ul > li') === r.li0;
        }""")
        check('earlier blocks stayed untouched through entire stream', still_kept)

        # Finish the stream
        await pg.evaluate("window.__streamGate.done()")
        await soon(pg, "!!document.querySelector('.pane[data-tid=main] .msg.assistant .mfoot button')")
        check('final reply rendered cleanly', await pg.locator('.pane[data-tid=main] .msg.assistant .cbx .cpy').count() == 1)
        check('no page errors', not errs, errs)

        await b.close()
    if fails:
        print(f'\n{len(fails)} failed:', fails)
        sys.exit(1)

asyncio.run(main())
