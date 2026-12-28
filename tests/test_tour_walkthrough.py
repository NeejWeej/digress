"""Run every photographed action against today's built demo, with no recorder dependencies."""
import asyncio
from pathlib import Path
import re
import sys
import tempfile

from playwright.async_api import async_playwright
from common import build_site, launch_args

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'demo/tour'))
from capture import walk


async def main():
    with tempfile.TemporaryDirectory() as site:
        build_site(site)
        async with async_playwright() as p:
            browser = await p.chromium.launch(**launch_args())
            seen = await walk(browser, Path(site), 'light')
            await browser.close()
        declared = set(re.findall('data-image="([a-z]+)"', (Path(site) / 'tour.html').read_text()))
        assert seen == declared, seen ^ declared
        print('ok   every tour step exercised on the current build')


asyncio.run(main())
