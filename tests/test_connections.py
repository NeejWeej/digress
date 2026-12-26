"""Connections, Describe it instead's own model, and Collapse others' icon.
  - The model menu ends with Connections…: each provider and whether it's on. A key pasted for Gemini is checked (a
    bad one says why, in its row), then shows only as "key ending …"; Remove takes it out. Its models join the picker at
    once, under Google, with a note about free-tier keys.
  - Describe it instead says which model it asks ("Asks: …"), never a Gemini one by default, and opens the same grouped
    menu (no Default there) to pick another, which it then uses.
  - Collapse others keeps one icon: on, the button is pressed (aria-pressed, the accent colour). The canvas's
    expand button keeps its own icon (corners out).
Asserts and exits non-zero."""
import asyncio, sys
from playwright.async_api import async_playwright
from common import launch_args, goto_app, booted, frames, soon, OUT

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:300])
    if not ok: fails.append(name)

SEED = r"""
const now = Date.now();
localStorage.setItem('fakesrv:convs/cc', JSON.stringify({id: 'cc', title: 'Gradients', created: now, updated: now, rev: 1,
  threads: {main: {id: 'main', parent: null, title: 'Main thread', colorIdx: -1}, b1: {id: 'b1', parent: 'main', anchorMsg: 'a1', anchorText: 'Fine', anchorRange: {s: 0, e: 4}, title: 'One', colorIdx: 0, created: now}},
  msgs: {u1: {id: 'u1', role: 'user', thread: 'main', content: 'Why does the gradient vanish?', ts: now}, a1: {id: 'a1', role: 'assistant', thread: 'main', content: 'Fine question: saturation.', ts: now}},
  order: {main: ['u1', 'a1'], b1: []}, nextColor: 1}));
localStorage.setItem('fakesrv:layout/cc', JSON.stringify({devices: {other: {at: now, ui: {open: ['main', 'b1'], collapsed: [], layout: 'cols', view: 'panes', sizes: {}}}}}));
"""
FAKE = "window.__asked = []; window.fakeLLM = {use: async () => async (m, o) => { window.__asked.push(o.model); return {text: 'vanishing gradient\\nsaturated softmax'} }};"

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args()); errs = []
        pg = await b.new_page(viewport={'width': 1440, 'height': 900}); pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.add_init_script("if(!sessionStorage.getItem('seeded')){sessionStorage.setItem('seeded','1');" + SEED + "}" + FAKE)
        await goto_app(pg); await booted(pg); await pg.wait_for_function("__digress.conv && __digress.conv.id === 'cc'")
        await pg.wait_for_function("document.querySelectorAll('#mSel option').length > 2")

        # Clicking the "Model" label text opens the same grouped menu (never the hidden native <select>)
        m_label = pg.locator('label.sel:has(#mPick) > span')
        await m_label.click(); await frames(pg)
        check('clicking "Model" label opens the grouped model menu, not the native select',
              await pg.locator('.mmenu.open').count() == 1 and await pg.evaluate("document.activeElement !== document.querySelector('#mSel')"))
        await m_label.click(); await frames(pg)
        check('clicking "Model" label again closes the model menu', await pg.locator('.mmenu.open').count() == 0)

        # Connections, from the model menu
        await pg.locator('#mPick').click(); await frames(pg)
        await pg.locator('.mmenu .mconn').click()
        await pg.wait_for_selector('#connModal.show .cnrow[data-cid=gemini]')
        row = pg.locator('#connModal .cnrow[data-cid=gemini]')
        check('Connections lists the providers, Gemini not connected', 'Not connected' in await row.inner_text() and await pg.locator('#connModal .cnrow').count() == 5)
        check('…with a link to get a key, and what a free-tier key means', await row.locator('a.cnget').get_attribute('href') == 'https://aistudio.google.com/apikey' and 'may use what you send' in await row.inner_text())
        await row.locator('.cnkey').fill('wrong-key-wrong-key-wrong-key'); await row.locator('[data-cx=add]').click()
        check('a bad key says why, in its row', await soon(pg, "()=>/rejected/.test((document.querySelector('#connModal .cnrow[data-cid=gemini] .cnerr')||{}).textContent||'')"))
        await pg.locator('#connModal .cnrow[data-cid=gemini] .cnkey').fill('gemini-test-key-0000000000'); await pg.locator('#connModal .cnrow[data-cid=gemini] [data-cx=add]').click()
        ok = await soon(pg, "()=>/key ending …0000/.test(document.querySelector('#connModal .cnrow[data-cid=gemini]').textContent)")
        check('a good key connects, and shows only its last 4', ok and await pg.locator('#connModal .cnrow[data-cid=gemini] [data-cx=remove]').count() == 1)
        check('…the key itself isn’t anywhere on the page', 'gemini-test-key-0000000000' not in await pg.content())
        await pg.locator('#connModal').screenshot(path=OUT + '/connections.png')
        await pg.locator('#connModal [data-cx=close]').click(); await frames(pg)
        check('its models join the picker at once', await pg.evaluate("[...document.querySelectorAll('#mSel option')].some(o=>o.value==='gemini-3.8-flash')"))
        await pg.locator('#mPick').click(); await frames(pg)
        check('…under Google, with the free-tier note', await pg.locator('.mmenu .thgrp[data-g=google]').count() == 1 and 'may use what you send' in await pg.locator('.mmenu .thgrp[data-g=google] + .thlist .mnote').inner_text())
        await pg.keyboard.press('Escape'); await frames(pg)

        # Custom OpenAI-compatible API: Base URL + extra model names + key, all in Connections
        await pg.locator('#mPick').click(); await frames(pg)
        await pg.locator('.mmenu .mconn').click()
        compat = pg.locator('#connModal .cnrow[data-cid=openai-compat]')
        await compat.wait_for()
        check('the OpenAI-compatible row asks for Base URL, extra model names, keyless and a key',
              await compat.locator('.cnurl').count() == 1 and await compat.locator('.cnmodels').count() == 1
              and await compat.locator('.cnkeylessbox').count() == 1 and await compat.locator('.cnpass').count() == 1)
        await compat.locator('.cnurl').fill('https://example.com/v1')
        await compat.locator('.cnmodels').fill('my-custom-model')
        await compat.locator('.cnpass').fill('compat-test-key-0000000000')
        await compat.locator('[data-cx=add]').click()
        ok = await soon(pg, "()=>/key ending …0000/.test((document.querySelector('#connModal .cnrow[data-cid=openai-compat]')||{}).textContent||'')")
        check('its fields connect, and the key is never echoed',
              ok and await compat.locator('.cnurl').input_value() == 'https://example.com/v1'
              and await compat.locator('.cnmodels').input_value() == 'my-custom-model'
              and 'compat-test-key-0000000000' not in await pg.content())
        # Same endpoint: models can be edited without the key; changing the endpoint requires it
        await compat.locator('.cnmodels').fill('my-custom-model, another-model')
        await compat.locator('[data-cx=add]').click()
        check('extra models can be saved without re-entering the key', await soon(pg, "()=>(window.__fakeConn.compat&&window.__fakeConn.compat.models||[]).includes('another-model')")
              and await soon(pg, "()=>document.querySelector('#connModal .cnrow[data-cid=openai-compat] [data-cx=add]')?.textContent==='Save'"))
        await compat.locator('.cnurl').fill('https://example.org/v1')
        await compat.locator('[data-cx=add]').click()
        check('changing the Base URL requires re-entering the key',
              await soon(pg, "()=>/Re-enter/.test((document.querySelector('#connModal .cnrow[data-cid=openai-compat] .cnerr')||{}).textContent||'')"))
        await compat.locator('.cnurl').fill('https://example.com/v1')
        await pg.locator('#connModal [data-cx=close]').click(); await frames(pg)
        await pg.locator('#mPick').click(); await frames(pg)
        check('manually named models join the picker with compat: IDs in their own group',
              await pg.evaluate("[...document.querySelectorAll('#mSel option')].some(o=>o.value==='compat:my-custom-model')")
              and await pg.locator('.mmenu .thgrp[data-g=openai-compat]').count() == 1)
        # Switching to a compat model crosses out #webT with an explanation; switching back to Claude re-enables it
        if not await pg.locator('.mmenu button[data-model="compat:my-custom-model"]').is_visible():
            await pg.locator('.mmenu .thgrp[data-g=openai-compat]').click(); await frames(pg)
        await pg.locator('.mmenu button[data-model="compat:my-custom-model"]').click(); await frames(pg)
        web_compat = await pg.evaluate("""(() => {
          const b = document.getElementById('webT');
          return { vis: getComputedStyle(b).display !== 'none', off: b.classList.contains('off'),
                   dis: b.getAttribute('aria-disabled'), tip: b.dataset.tip || '', icon: b.dataset.wicon || '' };
        })()""")
        check('picking a compat model shows Web crossed out with a tooltip explaining why',
              web_compat['vis'] and web_compat['off'] and web_compat['dis'] == 'true'
              and web_compat['icon'] == 'globeoff' and 'OpenAI-compatible' in web_compat['tip'], web_compat)
        await pg.locator('#webT').click(force=True); await frames(pg)
        check('clicking the disabled Web toggle does not turn it on and shows the reason',
              await pg.evaluate("!document.getElementById('webT').classList.contains('on') && document.getElementById('webT').getAttribute('aria-pressed') === 'false' && /OpenAI-compatible/.test(document.getElementById('toast').textContent || '')"))
        await pg.locator('#mPick').click(); await frames(pg)
        if not await pg.locator('.mmenu button[data-model="claude-opus-5-5"]').is_visible():
            await pg.locator('.mmenu .thgrp[data-g=claude]').click(); await frames(pg)
        await pg.locator('.mmenu button[data-model="claude-opus-5-5"]').click(); await frames(pg)
        web_native = await pg.evaluate("""(() => {
          const b = document.getElementById('webT');
          return { vis: getComputedStyle(b).display !== 'none', off: b.classList.contains('off'),
                   dis: b.getAttribute('aria-disabled'), icon: b.dataset.wicon || '' };
        })()""")
        check('switching back to a Web-capable model re-enables the Web toggle immediately',
              web_native['vis'] and not web_native['off'] and web_native['dis'] is None and web_native['icon'] == 'globe', web_native)
        # Discriminating fast-model isolation test: with native Opus + native Terra (NO native Haiku) + compat:claude-3-5-haiku + Gemini,
        # Describe-it-instead on Gemini must pick native Terra (never compat:claude-3-5-haiku), and auto-title for a long Opus reply must stay on Opus.
        await pg.evaluate("window.fakeModels = [['claude-opus-5-5', 'Opus 5.5'], ['gpt-5-terra', 'GPT-5 Terra']]")
        await pg.locator('#mPick').click(); await frames(pg)
        await pg.locator('.mmenu .mconn').click()
        await compat.wait_for(); await frames(pg)
        await compat.locator('.cnmodels').fill('my-custom-model, claude-3-5-haiku, gpt-4o-mini')
        await compat.locator('[data-cx=add]').click()
        await soon(pg, "()=>(window.__fakeConn.compat&&window.__fakeConn.compat.models||[]).includes('gpt-4o-mini')")
        await pg.locator('#connModal [data-cx=close]').click(); await frames(pg)
        await pg.locator('#mPick').click(); await frames(pg)
        if not await pg.locator('.mmenu button[data-model="gemini-3.8-flash"]').is_visible():
            await pg.locator('.mmenu .thgrp[data-g=google]').click(); await frames(pg)
        await pg.locator('.mmenu button[data-model="gemini-3.8-flash"]').click(); await frames(pg)
        await pg.keyboard.press('ControlOrMeta+k'); await pg.locator('#palIn').fill('that thing about gradients disappearing')
        await pg.wait_for_selector('#palRes .pr.pai .paimodel')
        find_label = await pg.locator('#palRes .pr.pai .paimodel').first.inner_text()
        check('Describe it instead avoids Gemini using native Terra, never compat:claude-3-5-haiku or compat:gpt-4o-mini',
              'GPT-5 Terra' in find_label and 'claude-3-5-haiku' not in find_label and 'gpt-4o-mini' not in find_label, find_label)
        await pg.keyboard.press('Escape'); await frames(pg)
        # Auto-title on a long first native Opus question must stay on claude-opus-5-5, never compat:claude-3-5-haiku
        await pg.locator('#newConv').click(); await frames(pg)
        await pg.locator('#mPick').click(); await frames(pg)
        if not await pg.locator('.mmenu button[data-model="claude-opus-5-5"]').is_visible():
            await pg.locator('.mmenu .thgrp[data-g=claude]').click(); await frames(pg)
        await pg.locator('.mmenu button[data-model="claude-opus-5-5"]').click(); await frames(pg)
        await pg.evaluate("window.__chatBodies = []")
        ta = pg.locator('.pane[data-tid=main] textarea')
        await ta.fill('Can you explain in detail how residual connections help very deep neural networks avoid vanishing gradients during training?')
        await ta.press('Enter')
        await soon(pg, "()=>(window.__chatBodies||[]).some(b=>/^You name notes/.test(b.system||''))")
        title_req = await pg.evaluate("(window.__chatBodies||[]).find(b=>/^You name notes/.test(b.system||''))")
        check('auto-title for a native Opus reply stays on claude-opus-5-5 when no native Haiku exists (never compat:claude-3-5-haiku)',
              title_req and title_req.get('model') == 'claude-opus-5-5', title_req and title_req.get('model'))
        await pg.locator('.citem[data-conv="cc"]').click()
        await pg.wait_for_function("__digress.conv && __digress.conv.id === 'cc'")
        await pg.evaluate("delete window.fakeModels")
        await pg.locator('#mPick').click(); await frames(pg)
        await pg.locator('.mmenu .mconn').click()
        await pg.locator('#connModal .cnrow[data-cid=openai-compat] [data-cx=remove]').click()
        await soon(pg, "()=>/Not connected/.test((document.querySelector('#connModal .cnrow[data-cid=openai-compat]')||{}).textContent||'')")
        # Keyless localhost: no key field needed
        await compat.locator('.cnurl').fill('http://localhost:11434/v1')
        await compat.locator('.cnmodels').fill('llama3.2')
        await compat.locator('.cnkeylessbox').check()
        await compat.locator('[data-cx=add]').click()
        check('keyless localhost connects without an API key',
              await soon(pg, "()=>/no API key/.test((document.querySelector('#connModal .cnrow[data-cid=openai-compat]')||{}).textContent||'')"))
        await pg.locator('#connModal [data-cx=close]').click(); await frames(pg)
        await pg.locator('#mPick').click(); await frames(pg)
        await pg.locator('.mmenu .mconn').click()
        await pg.locator('#connModal .cnrow[data-cid=openai-compat] [data-cx=remove]').click()
        await soon(pg, "()=>/Not connected/.test((document.querySelector('#connModal .cnrow[data-cid=openai-compat]')||{}).textContent||'')")
        await pg.locator('#connModal [data-cx=close]').click(); await frames(pg)

        # Describe it instead: its own model, not Gemini by default
        await pg.keyboard.press('ControlOrMeta+k'); await pg.locator('#palIn').fill('that thing about gradients disappearing')
        await pg.wait_for_selector('#palRes .pr.pai .paimodel')
        btn = pg.locator('#palRes .pr.pai .paimodel').first
        check('Describe it instead says which model it asks: the quick one, not Gemini', 'Haiku' in await btn.inner_text(), await btn.inner_text())
        await btn.click(); await frames(pg)
        check('…and opens the same grouped menu (no Default; what it sends)', await pg.locator('.mmenu.open.mfind').count() == 1 and await pg.locator('.mmenu button[data-model=auto]').count() == 0 and 'titles' in await pg.locator('.mmenu .mnote').first.inner_text())
        check('…above the search box', await pg.evaluate("(()=>{const r=document.querySelector('.mmenu').getBoundingClientRect(),e=document.elementFromPoint(r.left+r.width/2,r.top+30);return !!e&&!!e.closest('.mmenu')})()"))
        if not await pg.locator('.mmenu .thgrp[data-g=google] + .thlist button[data-model="gemini-3.5-flash-lite"]').is_visible():
            await pg.locator('.mmenu .thgrp[data-g=google]').click(); await frames(pg)
        await pg.locator('.mmenu button[data-model="gemini-3.5-flash-lite"]').click(); await frames(pg)
        check('picking one changes it there', 'Gemini 3.5 Flash-Lite' in await btn.inner_text() and await pg.locator('#pal.show').count() == 1, await btn.inner_text())
        n0 = await pg.evaluate("window.__asked.length")
        await pg.locator('#palRes .pr.pai').first.click()
        check('…and it asks that model', await soon(pg, "n=>window.__asked.length>n", n0) and await pg.evaluate("window.__asked.at(-1)") == 'gemini-3.5-flash-lite', await pg.evaluate("window.__asked"))
        check('the conversation’s own model didn’t change', await pg.evaluate("document.getElementById('mSel').value") != 'gemini-3.5-flash-lite')
        await pg.keyboard.press('Escape'); await frames(pg)

        # Collapse others: one icon, pressed while on
        f = pg.locator('.pane[data-tid=main] [data-act=focus]')
        icon0 = await f.inner_html()
        await f.click(); await frames(pg, 3)
        check('Collapse others keeps its icon when on', await f.inner_html() == icon0)
        check('…and shows it’s on (pressed)', await f.get_attribute('aria-pressed') == 'true' and await f.evaluate("e=>e.classList.contains('on')"))
        await f.click(); await frames(pg, 3)
        check('…and off again', await f.get_attribute('aria-pressed') == 'false')
        # the canvas keeps its own expand icon (corners out), not Collapse others' (it once took it by mistake)
        await pg.evaluate("document.querySelector('#viewSeg button[data-v=canvas]').click()"); await frames(pg, 4)
        exp = await pg.locator('#cv .cnode[data-ctid=main] [data-cact=exp]').inner_html()
        check('on the canvas, a card’s expand button has its own icon, not Collapse others’', exp != icon0 and 'M4 9V4h5' in exp, exp[:120])
        await pg.locator('#cv .cnode[data-ctid=main]').screenshot(path=OUT + '/canvas_card_icons.png')
        check('no page errors', not errs, errs[:3])
        await b.close()
    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
