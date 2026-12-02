"""Multiple named API keys per provider and Google route switching (Antigravity CLI vs named Gemini keys).
Asserts and exits non-zero."""
import asyncio, sys
from playwright.async_api import async_playwright
from common import launch_args, goto_app, booted, frames, soon

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:300])
    if not ok: fails.append(name)

INIT = r"""
window.__fakeConn = { geminiKeys: [], geminiActive: null, antigravity: true, routeGoogle: null };
window.fakeLLM = { use: async () => async () => ({ text: 'ok' }) };
"""

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())
        pg = await b.new_page(viewport={'width': 1280, 'height': 800})
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.add_init_script(INIT)
        await goto_app(pg)
        await booted(pg)

        # Open Connections from model menu
        await pg.locator('#mPick').click()
        await frames(pg)
        await pg.locator('.mmenu .mconn').click()
        await pg.locator('#connModal.show .cnrow[data-cid=antigravity]').wait_for()
        check('Antigravity CLI is shown and active by default when available',
              'Connected' in await pg.locator('#connModal .cnrow[data-cid=antigravity] .cnstate').text_content())

        # Add two named Gemini keys: "Paid" and "Free (Hydrogen)"
        gem = pg.locator('#connModal .cnrow[data-cid=gemini]')
        await gem.locator('.cnname').fill('Paid')
        await gem.locator('.cnkey').fill('gemini-test-key-0000000000')
        await gem.locator('[data-cx=add]').click()
        await soon(pg, "()=>document.querySelectorAll('#connModal .cnrow[data-cid=gemini] .cnkrow').length===1")

        await gem.locator('.cnname').fill('Free (Hydrogen)')
        await gem.locator('.cnkey').fill('gemini-test-key-1111111111')
        await gem.locator('[data-cx=add]').click()
        await soon(pg, "()=>document.querySelectorAll('#connModal .cnrow[data-cid=gemini] .cnkrow').length===2")
        check('Two named Gemini keys appear in Connections with last4 only',
              'Paid' in await gem.text_content() and 'Free (Hydrogen)' in await gem.text_content()
              and '0000' in await gem.text_content() and '1111' in await gem.text_content()
              and 'gemini-test-key-' not in await pg.content())

        # Antigravity still defaults to active until the user switches
        check('Antigravity remains the default active Google route after adding keys',
              'Connected' in await pg.locator('#connModal .cnrow[data-cid=antigravity] .cnstate').text_content())

        # Close Connections and open Model menu -> check inline via: route chips under Google
        await pg.locator('#connModal [data-cx=close]').click()
        await frames(pg)
        await pg.locator('#mPick').click()
        await frames(pg)
        if await pg.locator('.mmenu .thgrp[data-g=google]').get_attribute('aria-expanded') != 'true':
            await pg.locator('.mmenu .thgrp[data-g=google]').click()
            await frames(pg)
        chips = pg.locator('.mmenu .mrchip[data-rfam=google]')
        check('Model menu shows 3 inline Google route chips (Antigravity + 2 named keys)', await chips.count() == 3)
        check('Antigravity chip is active by default', await pg.locator('.mmenu .mrchip.on[data-route=antigravity]').count() == 1)

        # Switch to Free (Hydrogen) right from the model menu
        await pg.locator('.mmenu .mrchip', has_text='Free (Hydrogen)').click()
        await soon(pg, "()=>document.querySelector('.mmenu .mrchip.on')?.textContent.includes('Free (Hydrogen)')")
        check('Clicking a key chip switches Google route immediately',
              'Free (Hydrogen)' in await pg.locator('.mmenu .thgrp[data-g=google] .thgn').text_content())

        # Switch back to Antigravity
        await pg.locator('.mmenu .mrchip[data-route=antigravity]').click()
        await soon(pg, "()=>document.querySelector('.mmenu .mrchip.on')?.dataset.route==='antigravity'")
        check('Clicking Antigravity chip switches back to subscription',
              'Antigravity' in await pg.locator('.mmenu .thgrp[data-g=google] .thgn').text_content())

        # Remove one key in Connections and verify the other stays
        await pg.locator('.mmenu .mconn').click()
        await pg.locator('#connModal.show .cnrow[data-cid=gemini] .cnkrow').first.wait_for()
        await pg.locator('#connModal .cnrow[data-cid=gemini] .cnkrow').first.locator('[data-cx=remove]').click()
        await soon(pg, "()=>document.querySelectorAll('#connModal .cnrow[data-cid=gemini] .cnkrow').length===1")
        check('Removing one named key keeps the other key intact',
              'Free (Hydrogen)' in await pg.locator('#connModal .cnrow[data-cid=gemini]').text_content()
              and 'Paid' not in await pg.locator('#connModal .cnrow[data-cid=gemini]').text_content())

        check('no page errors', not errs, errs[:3])
        await b.close()
    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
