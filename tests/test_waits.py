"""Required waits fail on missed conditions, even when callers ignore their results."""
import asyncio
from unittest import TestCase
from unittest.mock import AsyncMock
from playwright.async_api import async_playwright, Error, TimeoutError as PlaywrightTimeout
from common import changed, launch_args, poll, settle, soon
from test_server import wait_until


async def main():
    check = TestCase()
    with check.assertRaisesRegex(AssertionError, 'Condition not met'):
        wait_until(lambda: False, timeout=0)
    with check.assertRaisesRegex(AssertionError, 'timed out'):
        await poll(lambda: False, timeout=0)
    probe = AsyncMock(side_effect=[None, {'saved': True}])
    assert await poll(probe, every=0) == {'saved': True}

    async with async_playwright() as pw:
        browser = await pw.chromium.launch(**launch_args())
        page = await browser.new_page()
        with check.assertRaisesRegex(AssertionError, 'window.ready'):
            await soon(page, 'window.ready', timeout=100)
        assert await soon(page, 'window.ready', timeout=100, must=False) is False
        with check.assertRaisesRegex(Error, 'broken predicate'):
            await soon(page, "() => { throw Error('broken predicate') }", must=False)

        # An unset property stays undefined across a no-op. Playwright's round trip
        # through Python must not turn it into a change from null to undefined.
        with check.assertRaises(PlaywrightTimeout):
            await changed(page, 'window.spot', page.evaluate('0'), timeout=100)
        await changed(page, 'window.spot', page.evaluate('window.spot = 42'))

        await page.set_content('<div id="world"></div>')
        await page.evaluate("""() => {
            let x = 0;
            function move() {
                document.getElementById('world').style.transform = 'translateX(' + ++x + 'px)';
                requestAnimationFrame(move);
            }
            move();
        }""")
        with check.assertRaises(PlaywrightTimeout):
            await settle(page, timeout=200)
        await browser.close()


asyncio.run(main())
