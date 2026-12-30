"""Live thinking summaries while a reply is generating.
  - Bold heading + body updates .lhead .shimmer to the heading and shows .lthought prose beneath.
  - Heading-only summary updates .lhead .shimmer without duplicating a .lthought block.
  - Prose-only thought keeps generic Thinking… and renders .lthought.
  - Tool calls / web searches clear stale thoughts; post-tool thinking shows fresh progress.
  - Answer text clears .lthought; finished messages keep no .live/.lthought and never save m.thought.
  - Works in Canvas expanded cards too.
Asserts and exits non-zero."""
import asyncio, sys
from playwright.async_api import async_playwright
from common import launch_args, goto_app, booted, frames, soon, settled, saved

FAKE = r"""window.__gates = {};
window.__gate = (name) => new Promise((res) => { window.__gates[name] = res; });
window.fakeLLM = { use: async (n) => n !== 'sample' ? null : async (msgs, opts) => {
  const q = msgs[msgs.length - 1].content;
  if (q.includes('CASE_HEAD_BODY')) {
    opts.onThought && opts.onThought('**Preparing the proof**\n\nCheck primes mod 4 first.');
    await window.__gate('hb1');
    opts.onThought && opts.onThought('\n\n**Checking edge cases:**\n\nWhy 1 mod 4 fails.');
    await window.__gate('hb2');
    opts.onSearch && opts.onSearch('primes 3 mod 4');
    await window.__gate('hb3');
    opts.onThought && opts.onThought('**Wrapping up**');
    await window.__gate('hb4');
    const out = 'Every prime factor is 1 or 3 mod 4.';
    opts.onText && opts.onText({ text: out });
    return { text: out, truncated: false };
  }
  if (q.includes('CASE_PROSE')) {
    opts.onThought && opts.onThought('Comparing both definitions before answering.');
    await window.__gate('p1');
    const out = 'Prose answer ready.';
    opts.onText && opts.onText({ text: out });
    return { text: out, truncated: false };
  }
  const out = 'Simple answer.';
  opts.onText && opts.onText({ text: out });
  return { text: out, truncated: false };
} };"""

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:400])
    if not ok: fails.append(name)

async def main():
    async with async_playwright() as p:
        br = await p.chromium.launch(**launch_args())
        ctx = await br.new_context(viewport={'width': 1280, 'height': 820})
        pg = await ctx.new_page()
        await pg.add_init_script(FAKE)
        await goto_app(pg)
        await booted(pg)

        # 1. Columns view: heading + body -> updated heading -> web search clears thought -> heading-only -> answer clears all
        ta = pg.locator('.pane[data-tid="main"] textarea:not(.pptext)')
        await ta.fill('CASE_HEAD_BODY')
        await ta.press('Enter')
        await soon(pg, "() => (document.querySelector('.pane[data-tid=\"main\"] .lhead .shimmer')?.textContent || '').includes('Preparing the proof')")
        s1 = await pg.evaluate("() => ({ h: document.querySelector('.pane[data-tid=\"main\"] .lhead .shimmer')?.textContent, t: document.querySelector('.pane[data-tid=\"main\"] .lthought')?.textContent })")
        check('bold heading replaces Thinking… and shows prose in .lthought',
              s1['h'] == 'Preparing the proof…' and s1['t'] == 'Check primes mod 4 first.', s1)

        await pg.evaluate("() => window.__gates.hb1()")
        await soon(pg, "() => (document.querySelector('.pane[data-tid=\"main\"] .lhead .shimmer')?.textContent || '').includes('Checking edge cases')")
        s2 = await pg.evaluate("() => ({ h: document.querySelector('.pane[data-tid=\"main\"] .lhead .shimmer')?.textContent, t: document.querySelector('.pane[data-tid=\"main\"] .lthought')?.textContent })")
        check('subsequent bold heading updates .lhead and trails to latest section body',
              s2['h'] == 'Checking edge cases…' and s2['t'] == 'Why 1 mod 4 fails.', s2)

        await pg.evaluate("() => window.__gates.hb2()")
        await soon(pg, "() => (document.querySelector('.pane[data-tid=\"main\"] .lhead .shimmer')?.textContent || '').includes('Searching the web')")
        s3 = await pg.evaluate("() => ({ h: document.querySelector('.pane[data-tid=\"main\"] .lhead .shimmer')?.textContent, hasThought: !!document.querySelector('.pane[data-tid=\"main\"] .lthought') })")
        check('tool/search step replaces live thought cleanly',
              'Searching the web' in (s3['h'] or '') and not s3['hasThought'], s3)

        await pg.evaluate("() => window.__gates.hb3()")
        await soon(pg, "() => (document.querySelector('.pane[data-tid=\"main\"] .lhead .shimmer')?.textContent || '').includes('Wrapping up')")
        s4 = await pg.evaluate("() => ({ h: document.querySelector('.pane[data-tid=\"main\"] .lhead .shimmer')?.textContent, hasThought: !!document.querySelector('.pane[data-tid=\"main\"] .lthought') })")
        check('heading-only thought updates .lhead without duplicating .lthought',
              s4['h'] == 'Wrapping up…' and not s4['hasThought'], s4)

        await pg.evaluate("() => window.__gates.hb4()")
        await settled(pg, 1)
        await saved(pg)
        done1 = await pg.evaluate("""() => {
          const el = document.querySelector('.pane[data-tid="main"] .msg.assistant');
          const conv = __digress.conv;
          const m = Object.values(conv.msgs).find(x => x.role === 'assistant');
          return {
            hasLive: !!el.querySelector('.live'),
            hasThought: !!el.querySelector('.lthought'),
            bodyText: el.querySelector('.body')?.textContent?.trim(),
            savedThought: 'thought' in m,
            plainHasThought: 'thought' in JSON.parse(JSON.stringify(m)),
          };
        }""")
        check('finished reply removes .live/.lthought and never persists m.thought',
              not done1['hasLive'] and not done1['hasThought']
              and done1['bodyText'] == 'Every prime factor is 1 or 3 mod 4.'
              and not done1['savedThought'] and not done1['plainHasThought'], done1)

        # 2. Canvas view: prose-only thought keeps Thinking… and shows .lthought inside the expanded card
        await pg.locator('#viewSeg [data-v=canvas]').click()
        await soon(pg, "() => document.querySelector('#cv .cnode[data-ctid=\"main\"]')")
        await pg.locator('#cv .cnode[data-ctid="main"] [data-cact=exp]').click()
        await soon(pg, "() => document.querySelector('#cv .cnode[data-ctid=\"main\"] .cask textarea')")
        cta = pg.locator('#cv .cnode[data-ctid="main"] .cask textarea')
        await cta.fill('CASE_PROSE')
        await cta.press('Enter')
        await soon(pg, "() => (document.querySelector('#cv .cnode[data-ctid=\"main\"] .lthought')?.textContent || '').includes('Comparing both definitions')")
        sc = await pg.evaluate("() => ({ h: document.querySelector('#cv .cnode[data-ctid=\"main\"] .lhead .shimmer')?.textContent, t: document.querySelector('#cv .cnode[data-ctid=\"main\"] .lthought')?.textContent })")
        check('canvas card shows Thinking… + .lthought for prose-only thoughts',
              sc['h'] == 'Thinking…' and sc['t'] == 'Comparing both definitions before answering.', sc)

        await pg.evaluate("() => window.__gates.p1()")
        await soon(pg, "() => (document.querySelector('#cv .cnode[data-ctid=\"main\"] .msg.assistant:last-of-type .body')?.textContent || '').includes('Prose answer ready.')")
        await frames(pg)
        done_cv = await pg.evaluate("() => !!document.querySelector('#cv .cnode[data-ctid=\"main\"] .lthought')")
        check('canvas card clears .lthought once reply finishes', not done_cv)

        await br.close()
    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
