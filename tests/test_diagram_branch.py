"""Branch from the live demo using touch, with and without a frozen view."""
import asyncio
import tempfile
from playwright.async_api import async_playwright
from common import booted, build_site, goto_site, launch_args


async def main():
    with tempfile.TemporaryDirectory() as site:
        build_site(site)
        async with async_playwright() as p:
            browser = await p.chromium.launch(**launch_args())
            for width, height, keep in [(390, 844, True), (820, 1180, False)]:
                pg = await browser.new_page(viewport={'width': width, 'height': height}, has_touch=True)
                await goto_site(pg, site)
                await booted(pg)
                # Start over from the live diagram, distinct from the branch stored in the sample.
                box = pg.locator('.pane[data-tid=main] .wg-box').first
                seeded = await pg.evaluate("Object.values(__digress.conv.threads).find(t=>t.anchorDiagram)")
                assert '98' in seeded['regionText']
                assert await pg.evaluate("async id=>(await (await fetch('api/files/'+id)).blob()).size>0", seeded['anchorShot']['asset'])
                await box.locator('[data-wga=full]').tap()
                large = pg.locator('.wg-over .wg-box')
                await large.locator('[data-wga=next]').tap()
                await pg.wait_for_function("()=>document.querySelector('.wg-over .w-note')?.textContent.startsWith('Some are ill')")
                fill = await large.locator('.wg-stage svg rect').first.evaluate('r=>getComputedStyle(r).fill')
                await large.locator('[data-wga=ask]').tap()
                # Advance the source after capture; the new branch must keep the earlier moment.
                await box.locator('[data-wga=next]').evaluate('b=>b.click()')
                await pg.wait_for_function("()=>document.querySelector('.pane[data-tid=main] .w-note')?.textContent.startsWith('Everyone is tested')")
                await pg.wait_for_function("()=>document.querySelector('#popQ .pimg')?.naturalWidth>0")
                # html-to-image deep-copies nested SVG. A decodable PNG can still lose its theme
                # colors or be blank in WebKit; verify the frozen, colored squares survived rasterization.
                assert await pg.locator('#popQ .pimg').evaluate("""(im,fill)=>{
                  const ctx=document.createElement('canvas').getContext('2d');
                  ctx.canvas.width=im.naturalWidth;ctx.canvas.height=im.naturalHeight;
                  ctx.fillStyle=fill;ctx.fillRect(0,0,1,1);
                  const [r,g,b]=ctx.getImageData(0,0,1,1).data;
                  ctx.clearRect(0,0,1,1);
                  ctx.drawImage(im,0,0);
                  const data=ctx.getImageData(0,0,ctx.canvas.width,ctx.canvas.height).data;
                  for(let i=0;i<data.length;i+=4)if(data[i]===r&&data[i+1]===g&&data[i+2]===b&&data[i+3]===255)return true;
                  return false;
                }""", fill)
                if not keep:
                    await pg.get_by_role('button', name='Remove snapshot').tap()
                await pg.locator('#popIn').fill('Why does this step look like this?')
                await pg.locator('#popGo').tap()
                await pg.wait_for_function("id=>Object.values(__digress.conv.threads).some(t=>t.anchorDiagram&&t.id!==id)", arg=seeded['id'])
                branch = await pg.evaluate("id=>Object.values(__digress.conv.threads).find(t=>t.anchorDiagram&&t.id!==id)", seeded['id'])
                assert branch['anchorMsg'] == seeded['anchorMsg'] and branch['anchorDiagram'] == 1
                # Diagram branches are grouped under their diagram, not in the reply footer or stray footnotes.
                diag_chips = await pg.evaluate(
                    "mid => [...document.querySelectorAll(`.pane[data-tid=main] .msg[data-mid='${mid}'] .wg-box > .wg-bchips .bchip`)].map(e => e.dataset.tid)",
                    seeded['anchorMsg'],
                )
                assert seeded['id'] in diag_chips and branch['id'] in diag_chips, diag_chips
                foot_chips = await pg.evaluate(
                    "mid => [...document.querySelectorAll(`.pane[data-tid=main] .msg[data-mid='${mid}'] .mfoot .bchip`)].map(e => e.dataset.tid)",
                    seeded['anchorMsg'],
                )
                assert seeded['id'] not in foot_chips and branch['id'] not in foot_chips, foot_chips
                stray_fn = await pg.evaluate(
                    "ids => ids.filter(id => !!document.querySelector(`.pane[data-tid=main] sup.fn[data-tid='${id}']`))",
                    [seeded['id'], branch['id']],
                )
                assert not stray_fn, stray_fn
                if keep:
                    assert 'Some are ill' in branch['regionText'] and 'Everyone is tested' not in branch['regionText']
                    await pg.wait_for_function("id=>document.querySelector('.pane[data-tid='+id+'] .origin img')?.naturalWidth>0", arg=branch['id'])
                else:
                    assert 'anchorShot' not in branch and 'regionText' not in branch
                await pg.close()
            await browser.close()


asyncio.run(main())
