"""Raw TeX and declarations from https://alexwang.ai/posts/associative-memory/.
Exercise URL import, both renderers and reload against offline, reduced article fixtures."""
import asyncio
import tempfile

from playwright.async_api import async_playwright

from common import BOOT_WATCH, booted, drawn, launch_args, quiet
from test_article import fake_site
from test_server import start

KEY = r'$k_i \in \reals^{d_k}$'
TRANSPOSE = r'$$W = \sum_{i=1}^{M} v_i k_i\transpose = V\transpose K$$'
DEFS = r"""
\newcommand{\reals}{\mathbb{R}}
\newcommand{\transpose}{{}^\top}
\DeclarePairedDelimiters{\parens}{(}{)}
\newcommand{\trace}[1]{\operatorname{tr}\parens*{#1}}
\newcommand{\ev}[2][]{\mathbb{E}_{#1}\left[ #2\right]}
"""
PROSE = ('A memory store recalls a value when queried with a similar key. ' * 6)


def article(body, defs=DEFS):
    return (r'<div hidden>\[' + '\n' + defs + '\n' + r'\]</div>'
            '<script>window.blogScriptRan = true</script><article><h1>Memory</h1>'
            f'<p>{PROSE}</p>{body}</article>')


async def main():
    with tempfile.TemporaryDirectory() as tmp:
        first = article(f'<p>{KEY}</p>{TRANSPOSE}<p>Costs $5 or $10.</p>'
                r'<p>Escaped dollar: $x + \$5$. Adjacent: $a$$b$.</p><pre><code>$k_i \in K$</code></pre>')
        server, host, _ = fake_site(first.encode())
        proc, base = start({'DATA_DIR': tmp, 'DOC_FETCH_TEST_ALLOW': host})
        try:
            async with async_playwright() as p:
                browser = await p.chromium.launch(**launch_args())
                pg = await browser.new_page()
                requests = []
                pg.on('request', lambda r: requests.append(r.url))
                await pg.add_init_script(BOOT_WATCH)
                await pg.goto(base)
                await booted(pg)
                await pg.locator('#newDoc').click()
                await pg.locator('#docPaste').fill(f'http://{host}/post')
                await pg.locator('#docGo').click()
                await pg.get_by_role('button', name='Open anyway').click()
                await pg.wait_for_selector('.docbody .katex')
                await drawn(pg)
                md = await pg.evaluate('__digress.docState.text')
                assert KEY in md and TRANSPOSE in md and 'newcommand' not in md
                assert (await pg.locator('.docbody code').inner_text()).rstrip('\n') == r'$k_i \in K$'
                assert await pg.locator('.docbody .math').count() == 5
                assert not any('mathjax@' in url for url in requests)
                # A successful parse of an escaped underscore would still be wrong. Compare the typeset output.
                async def equivalent(index, expected):
                    return await pg.locator('.docbody .math').nth(index).evaluate(
                        """(el, t) => el.innerHTML === katex.renderToString(t, {
                           displayMode:el.classList.contains('display'), output:'html', trust:false})""", expected)
                assert await equivalent(0, r'k_i \in \mathbb{R}^{d_k}')
                assert await equivalent(1, r'W = \sum_{i=1}^{M} v_i k_i{}^\top = V{}^\top K')

                assert await equivalent(2, r'x + \$5')
                assert await equivalent(3, 'a') and await equivalent(4, 'b')

                for letter, left, right in [('S', '(', ')'), ('T', '[', ']')]:
                    # Same source, different author definitions in each document, including a built-in name.
                    defs = DEFS.replace(r'\mathbb{R}', letter).replace('{(}{)}', '{' + left + '}{' + right + '}')
                    body = article(r'<p>$\reals$ and $\trace{A}$ and $\ev[X]{Y}$.</p>', defs)
                    await pg.evaluate("html => __digress.ingestClip({mode:'doc', html})", body)
                    await pg.wait_for_selector('.docbody mjx-container')
                    await drawn(pg)
                    assert await equivalent(0, letter)
                    symbols = await pg.locator('.docbody .math').nth(1).locator('use').evaluate_all(
                        "nodes=>nodes.map(n=>n.dataset.c)")
                    assert symbols == ['74', '72', format(ord(left), 'X'), '1D434', format(ord(right), 'X')], symbols
                    assert await pg.locator('.docbody .math').nth(2).locator('[data-mml-node=msub]').count()
                    assert not await pg.locator('.docbody [data-mml-node=merror],.docbody [fill=red]').count()
                assert not await pg.evaluate('!!window.blogScriptRan')
                await quiet(pg)
                await pg.reload()
                await pg.wait_for_selector('.docbody mjx-container')
                assert await equivalent(0, 'T')
                assert await pg.locator('.docbody .math').nth(1).locator('use[data-c="5B"]').count() == 1
                await browser.close()
        finally:
            proc.terminate()
            proc.wait()
            server.shutdown()
            server.server_close()


asyncio.run(main())
