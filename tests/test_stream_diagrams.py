"""Mermaid and interactive widget blocks render as soon as their fence closes while a reply streams.
  1. An open Mermaid fence stays a "Drawing diagram…" placeholder (no error, untouched by theme switches).
  2. Closing the Mermaid fence renders its SVG while prose keeps streaming, keeping DOM identity across ticks.
  3. An open widget fence stays a "Drawing interactive diagram…" placeholder; closing it runs the widget live
     while streaming, with Ask/Adjust hidden until the reply finishes.
  4. Interacting with the live widget and popping it open full-screen survives further stream ticks.
  5. Finishing the reply preserves the widget's interacted state, reveals Ask/Adjust, and produces zero page errors.
Asserts and exits non-zero."""
import asyncio, json, sys
from playwright.async_api import async_playwright
from common import launch_args, goto_app, booted, soon, frames, widgets_idle

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:300])
    if not ok: fails.append(name)

WIDGET_OPEN = "function init(){ return { n: 0 }; }\nfunction view(s){\n"
WIDGET_REST = "  return '<button data-click=\"inc\">count ' + s.n + '</button>';\n}\nfunction update(s, e){ if (e.type === 'click' && e.id === 'inc') s.n++; }\n"

FAKE = r"""
window.__gate = {};
window.fakeLLM = {
  use: async () => async (input, opts) => {
    const step = (k) => new Promise((res) => { window.__gate[k] = res; });
    const emit = (t) => opts.onText && opts.onText({ text: t });
    const last = input[input.length - 1];
    const q = typeof last.content === 'string' ? last.content : last.content.filter(p => p.type === 'text').map(p => p.text).join(' ');
    if (q.includes('CITE_STREAM')) {
      let s = 'The core goal is alignment [part 1 "scalable ';
      emit(s);
      await step('close_cite');

      s += '$x^2$ alignment"] replacing ~~old~~ heuristics.\n\nStreaming kept going after the citation.';
      emit(s);
      await step('cite_done');
      return { text: s, truncated: false };
    }
    let s = 'First, a flowchart:\n\n```mermaid\ngraph TD\n  A[Start] --> ';
    emit(s);
    await step('close_mm');

    s += 'B[Done]\n```\n\nNow prose after the mermaid diagram.';
    emit(s);
    await step('open_wg');

    s += '\n\nNext, an interactive widget:\n\n```widget\n' + %s;
    emit(s);
    await step('close_wg');

    s += %s + '```\n\nStill streaming prose after the widget.';
    emit(s);
    await step('more_prose');

    s += ' More explanation arriving live.\n\nAnd another paragraph while streaming.';
    emit(s);
    await step('open_mm2');

    s += '\n\n```mermaid\ngraph LR\n  X --> ';
    emit(s);
    await step('finish');

    s += 'Y\n```\n\nAll done.';
    emit(s);
    return { text: s, truncated: false };
  }
};
""" % (json.dumps(WIDGET_OPEN), json.dumps(WIDGET_REST))


async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())
        pg = await b.new_page(viewport={'width': 1280, 'height': 800})
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.add_init_script(FAKE)
        await goto_app(pg); await booted(pg)

        body = '.pane[data-tid=main] .msg.assistant .body'
        ta = pg.locator('.pane[data-tid=main] .composer textarea')
        await ta.fill('Show streaming diagrams')
        await ta.press('Enter')

        # 1. Open Mermaid fence stays a placeholder
        await soon(pg, f"document.querySelectorAll('{body} .mermaid-box').length === 1")
        st = await pg.evaluate(f"""() => {{
            const b = document.querySelector('{body} .mermaid-box');
            return {{ text: b.textContent, open: b.dataset.open, done: b.dataset.done, svg: !!b.querySelector('svg'), bad: b.classList.contains('mm-bad') }};
        }}""")
        check('open mermaid fence stays placeholder while streaming',
              st['text'] == 'Drawing diagram…' and st['open'] == '1' and not st['done'] and not st['svg'] and not st['bad'], st)

        # 2. Closing the Mermaid fence renders SVG while still pending
        await pg.evaluate("window.__gate.close_mm()")
        await soon(pg, f"!!document.querySelector('{body} .mermaid-box[data-done=\"1\"] .mm-view svg')", timeout=20000)
        await pg.evaluate(f"window.__mmRef = document.querySelector('{body} .mermaid-box')")
        still_pending = await pg.evaluate("() => Object.values(window.__digress.conv.msgs).some(m => m.pending)")
        check('closed mermaid renders SVG while reply is still streaming', still_pending, still_pending)

        # 3. Open widget fence stays placeholder, and earlier mermaid keeps DOM identity
        await pg.evaluate("window.__gate.open_wg()")
        await soon(pg, f"document.querySelectorAll('{body} .wg-box').length === 1")
        st = await pg.evaluate(f"""() => {{
            const mm = document.querySelector('{body} .mermaid-box');
            const wg = document.querySelector('{body} .wg-box');
            return {{
                mmSame: mm === window.__mmRef,
                mmSvg: !!mm.querySelector('.mm-view svg'),
                wgWait: wg.classList.contains('wg-wait'),
                wgDone: wg.dataset.done,
                wgMsg: wg.querySelector('.wg-stage').dataset.msg,
                wgBad: wg.classList.contains('wg-bad'),
            }};
        }}""")
        check('mermaid keeps DOM identity on later ticks', st['mmSame'] and st['mmSvg'], st)
        check('open widget fence stays placeholder while streaming',
              st['wgWait'] and st['wgDone'] == '0' and st['wgMsg'] == 'Drawing interactive diagram…' and not st['wgBad'], st)

        # 4. Closing widget fence starts it live while streaming; Ask/Adjust stay hidden; clicks work
        await pg.evaluate("window.__gate.close_wg()")
        await soon(pg, f"!!document.querySelector('{body} .wg-box:not(.wg-wait) button[data-click=inc]')", timeout=20000)
        await widgets_idle(pg)
        await pg.evaluate(f"window.__wgRef = document.querySelector('{body} .wg-box')")
        pre_btn = await pg.evaluate(f"""() => {{
            const wg = document.querySelector('{body} .wg-box');
            return {{
                text: wg.querySelector('button[data-click=inc]').textContent,
                askHidden: wg.querySelector('.wg-ask').hidden,
                adjHidden: wg.querySelector('[data-wga=adjust]').hidden,
            }};
        }}""")
        check('closed widget renders while streaming with Ask/Adjust hidden',
              pre_btn['text'] == 'count 0' and pre_btn['askHidden'] and pre_btn['adjHidden'], pre_btn)

        await pg.locator(f'{body} .wg-box button[data-click=inc]').click()
        await widgets_idle(pg)
        await pg.locator(f'{body} .wg-box button[data-click=inc]').click()
        await widgets_idle(pg)
        clicked = await pg.locator(f'{body} .wg-box button[data-click=inc]').text_content()
        check('live streaming widget handles clicks', clicked == 'count 2', clicked)

        # Pop the widget full-screen, then let more prose stream in
        await pg.locator(f'{body} .wg-box [data-wga=full]').click()
        await soon(pg, "!!document.querySelector('.wg-over .wg-box')")
        await pg.evaluate("window.__gate.more_prose()")
        await soon(pg, f"document.querySelector('{body}').textContent.includes('And another paragraph while streaming.')")
        await frames(pg, 2)
        full_ok = await pg.evaluate("""() => {
            const box = document.querySelector('.wg-over .wg-box');
            return {
                open: !!box,
                same: box === window.__wgRef,
                text: box && box.querySelector('button[data-click=inc]')?.textContent,
            };
        }""")
        check('full-screen widget survives streaming ticks untouched',
              full_ok['open'] and full_ok['same'] and full_ok['text'] == 'count 2', full_ok)
        await pg.keyboard.press('Escape')
        await soon(pg, "!document.querySelector('.wg-over')")
        same_back = await pg.evaluate(f"document.querySelector('{body} .wg-box') === window.__wgRef")
        check('widget returns to reply with same DOM identity', same_back, same_back)

        # 5. Open a second Mermaid fence and switch theme mid-stream: only the done Mermaid re-renders
        await pg.evaluate("window.__gate.open_mm2()")
        await soon(pg, f"document.querySelectorAll('{body} .mermaid-box').length === 2")
        mm1_id_before = await pg.evaluate(f"document.querySelectorAll('{body} .mermaid-box')[0].querySelector('svg').id")
        await pg.evaluate("""() => {
            const cur = document.documentElement.dataset.theme;
            const next = cur === 'dark' ? 'light' : 'dark';
            document.querySelector('#themeB').click();
            document.querySelector(`.thmenu button[data-theme="${next}"]`).click();
        }""")
        await soon(pg, f"""(prev) => {{
            const svg = document.querySelectorAll('{body} .mermaid-box')[0]?.querySelector('.mm-view svg');
            return !!svg && svg.id !== prev;
        }}""", mm1_id_before, timeout=20000)
        await frames(pg, 2)
        mm2_st = await pg.evaluate(f"""() => {{
            const b = document.querySelectorAll('{body} .mermaid-box')[1];
            return {{ text: b.textContent, open: b.dataset.open, done: b.dataset.done, bad: b.classList.contains('mm-bad') }};
        }}""")
        check('theme switch during streaming leaves open mermaid fence alone',
              mm2_st['text'] == 'Drawing diagram…' and mm2_st['open'] == '1' and not mm2_st['done'] and not mm2_st['bad'], mm2_st)

        # 6. Finish the stream: both mermaids render, widget keeps state and reveals Ask/Adjust
        await pg.evaluate("window.__gate.finish()")
        await soon(pg, "() => !Object.values(window.__digress.conv.msgs).some(m => m.pending)", timeout=15000)
        await soon(pg, f"document.querySelectorAll('{body} .mermaid-box[data-done=\"1\"] .mm-view svg').length === 2", timeout=20000)
        await soon(pg, f"!!document.querySelector('{body} .wg-box:not(.wg-wait) button[data-click=inc]')", timeout=20000)
        await widgets_idle(pg)
        final_st = await pg.evaluate(f"""() => {{
            const wg = document.querySelector('{body} .wg-box');
            return {{
                text: wg.querySelector('button[data-click=inc]').textContent,
                askHidden: wg.querySelector('.wg-ask').hidden,
                adjHidden: wg.querySelector('[data-wga=adjust]').hidden,
            }};
        }}""")
        check('finishing stream preserves widget state and shows Ask/Adjust',
              final_st['text'] == 'count 2' and not final_st['askHidden'] and not final_st['adjHidden'], final_st)

        # 7. End-to-end streaming in a document conversation: closing a quoted [part 1 "…"] citation keeps streaming
        await pg.locator('#newDoc').click()
        await pg.locator('#docPaste').fill('# Alignment Notes\n\nThis explores scalable $x^2$ alignment in practice.\n')
        await pg.locator('#docName').fill('Alignment Notes')
        await pg.locator('#docGo').click()
        await soon(pg, "() => (document.querySelector('.docpane .docbody')?.textContent || '').includes('Alignment Notes')")
        doc_ta = pg.locator('.pane[data-tid=main] .composer textarea')
        await doc_ta.fill('CITE_STREAM')
        await doc_ta.press('Enter')
        await soon(pg, f"() => (document.querySelector('{body}')?.textContent || '').includes('[part 1…]')")
        await pg.evaluate("window.__gate.close_cite()")
        await soon(pg, f"() => (document.querySelector('{body}')?.textContent || '').includes('Streaming kept going after the citation.')")
        cite_st = await pg.evaluate(f"""() => {{
            const b = document.querySelector('{body}');
            const a = b.querySelector('a.pref[data-part]');
            return {{
                pending: Object.values(window.__digress.conv.msgs).some(m => m.pending),
                part: a?.dataset.part,
                cite: a?.dataset.cite,
                hasDel: !!b.querySelector('del'),
                text: b.textContent,
            }};
        }}""")
        check('streaming quoted citation renders live without freezing queueStream',
              cite_st['pending'] and cite_st['part'] == '1' and cite_st['cite'] == 'scalable $x^2$ alignment' and cite_st['hasDel'], cite_st)
        await pg.evaluate("window.__gate.cite_done()")
        await soon(pg, "() => !Object.values(window.__digress.conv.msgs).some(m => m.pending)", timeout=15000)
        check('no page errors', not errs, errs)

        await b.close()
    if fails:
        print('FAILED:', fails)
        sys.exit(1)

asyncio.run(main())
