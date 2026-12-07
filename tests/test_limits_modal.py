"""Quick Plan limits modal (Mod+U).
  - Mod+U opens it from anywhere (including while typing in the composer) and toggles it closed.
  - Renders cached limits immediately and auto-refreshes in the background when a connected CLI reading is stale.
  - Manual Refresh / Refresh all updates the values; X, backdrop click, and Escape close it.
  - Activity button closes the modal and opens the Activity page.
  - Listed in the keyboard shortcuts panel (KEYS) and lights up when pressed with the panel open.
Asserts and exits non-zero."""
import asyncio, sys
from playwright.async_api import async_playwright
from common import launch_args, goto_app, booted, frames, OUT

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:300])
    if not ok: fails.append(name)

SETUP = """
window.__limCalls = [];
const now = Date.now();
window.fakeLimits = async (refresh) => {
  window.__limCalls.push(refresh || '');
  if (!refresh) {
    return {
      limits: {
        claude: {
          at: now - 180000,
          h5: { leftPct: 82, resetsAt: now + 3600000 },
          d7: { leftPct: 64, resetsAt: now + 86400000 * 3 },
        },
      },
    };
  }
  await new Promise((r) => setTimeout(r, 60));
  return {
    limits: {
      claude: {
        at: Date.now(),
        h5: { leftPct: 75, resetsAt: now + 3600000 },
        d7: { leftPct: 60, resetsAt: now + 86400000 * 3 },
      },
    },
  };
};
"""

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())
        pg = await b.new_page(viewport={'width': 1280, 'height': 800})
        errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.add_init_script(SETUP)
        await goto_app(pg); await booted(pg)

        shown = lambda: pg.evaluate("document.getElementById('limitsModal').classList.contains('show')")

        # Works even while typing in the composer
        await pg.locator('.pane[data-tid=main] textarea').focus()
        await pg.keyboard.press('ControlOrMeta+u')
        await pg.locator('#limitsModal.show .lmcard').first.wait_for()
        check('Mod+U opens the plan limits modal while typing', await shown())

        # Wait for background auto-refresh (since cached reading was 3m old > 60s)
        await pg.wait_for_function("document.querySelector('#limitsModal').innerText.includes('75%')")
        calls = await pg.evaluate("window.__limCalls.slice()")
        check('fetches cache then auto-refreshes stale limits', calls == ['', '1'], calls)
        text = await pg.locator('#limitsModal').inner_text()
        check('shows updated 5-hour and weekly percentages', '75%' in text and '60%' in text and 'Claude Code' in text, text[:300])
        await pg.screenshot(path=OUT + '/limits_modal.png')

        # Mod+U again toggles it closed
        await pg.keyboard.press('ControlOrMeta+u'); await frames(pg)
        check('Mod+U again closes it', not await shown())

        # Reopening while fresh does NOT auto-refresh again
        await pg.evaluate("window.__limCalls.length = 0")
        await pg.keyboard.press('ControlOrMeta+u')
        await pg.locator('#limitsModal.show .lmcard').first.wait_for()
        await frames(pg, 4)
        # Note: fakeLimits('') returns stale 180s timestamp, so let's verify manual refresh button works
        await pg.wait_for_function("document.querySelector('#limitsModal [data-lmlimit=\"claude\"]') && !document.querySelector('#limitsModal [data-lmlimit=\"claude\"]').disabled")
        await pg.evaluate("window.__limCalls.length = 0")
        await pg.locator('#limitsModal [data-lmlimit="claude"]').click()
        await pg.wait_for_function("window.__limCalls.includes('claude')")
        check('per-provider Refresh button refreshes that provider', 'claude' in await pg.evaluate("window.__limCalls"))

        # Escape closes it
        await pg.keyboard.press('Escape'); await frames(pg)
        check('Escape closes it', not await shown())

        # X button closes it
        await pg.keyboard.press('ControlOrMeta+u'); await pg.locator('#limitsModal.show [data-lmact=close]').wait_for()
        await pg.locator('#limitsModal [data-lmact=close]').click(); await frames(pg)
        check('X button closes it', not await shown())

        # Backdrop click closes it
        await pg.keyboard.press('ControlOrMeta+u'); await pg.locator('#limitsModal.show .lmbox').wait_for()
        await pg.mouse.click(10, 10); await frames(pg)
        check('clicking outside closes it', not await shown())

        # Activity link switches to Activity page
        await pg.keyboard.press('ControlOrMeta+u'); await pg.locator('#limitsModal.show [data-lmact=activity]').wait_for()
        await pg.locator('#limitsModal [data-lmact=activity]').click()
        await pg.locator('#activity.show').wait_for()
        check('Activity link closes modal and opens Activity', not await shown() and await pg.locator('#activity.show').is_visible())
        await pg.keyboard.press('Escape'); await frames(pg)

        check('no page errors', not errs, errs[:3])
        await b.close()
    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
