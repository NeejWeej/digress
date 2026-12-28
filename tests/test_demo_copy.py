"""A refreshed demo can replace its own samples, never the visitor's separate work."""
import asyncio
import json
from pathlib import Path
import tempfile

from playwright.async_api import async_playwright
from common import PDF_DRAWN_JS, answered, booted, build_site, goto_site, launch_args, quiet, saved


async def main():
    with tempfile.TemporaryDirectory() as site:
        build_site(site)
        filename = Path(site) / 'demo/seed.json'
        seed = json.loads(filename.read_text())
        # Reproduce an existing installation from before the tour shipped.
        captured = (Path(__file__).resolve().parents[1] / 'demo/seed.json').read_text()
        filename.write_text(captured)
        old_seed = json.loads(captured)
        async with async_playwright() as p:
            browser = await p.chromium.launch(**launch_args())
            pg = await browser.new_page(viewport={'width': 1400, 'height': 900})
            errors = []
            pg.on('pageerror', lambda error: errors.append(str(error)))
            await goto_site(pg, site)
            await booted(pg)
            await pg.wait_for_function(PDF_DRAWN_JS)
            original = await pg.evaluate('__digress.conv.id')
            # Actively continue the built-in sample, then save a card against that new reply.
            await pg.locator('#demoNote .full [data-demo=dismiss]').click()
            text = pg.locator('.pane[data-tid=main] textarea')
            await text.fill('Outline the sections with page references')
            await answered(pg, text.press('Enter'))
            await saved(pg)
            mid = await pg.evaluate('__digress.conv.order.main.at(-1)')
            # Older demo builds saved the full list of snapshot keys, including metadata.
            legacy = [*old_seed['store'], *('file/' + key for key in old_seed['files'])]
            await pg.evaluate("""async ([mid, legacy]) => {
              const c = __digress.conv;
              const put = async (name,data) => {
                const r = await fetch('api/store/' + name, {method:'PUT', body: JSON.stringify(data)});
                if (!r.ok) throw Error('fixture failed');
              };
              await put('cards/testcard', {id:'testcard', conv:c.id, thread:'main', at:{thread:'main',msg:mid},
                status:'inbox',front:'A question',back:'An answer',created:1});
              // Same folder and title, different identity. Neither makes this a replaceable sample.
              await put('convs/personal', {...c, id:'personal', system:'My own instructions', marked:true});
              await put('cards/personalcard',{id:'personalcard',conv:'personal',front:'Keep',back:'Me',status:'inbox'});
              localStorage.setItem('tour-test','keep');
              await new Promise((ok,no)=>{
                const req = indexedDB.open('digress-demo');
                req.onerror=no;
                req.onsuccess=()=>{
                  const tx=req.result.transaction('kv','readwrite');
                  tx.objectStore('kv').put({last4:'TEST',ct:'synthetic'},'byok/gemini');
                  tx.objectStore('kv').put(legacy,'seededKeys');
                  tx.objectStore('kv').delete('seededRevisions');
                  // An unrelated upload another tab hasn't attached yet, old enough for normal cleanup.
                  tx.objectStore('kv').put({type:'text/plain',buf:new Uint8Array([65]).buffer,at:1},'file/pending');
                  tx.objectStore('kv').put({type:'text/plain',size:1,at:1},'meta/file/pending');
                  tx.oncomplete=()=>{req.result.close();ok()};tx.onerror=no;
                };
              });
            }""", [mid, legacy])
            original_title = await pg.evaluate('__digress.conv.title')
            await pg.locator('#viewMore').click()
            await pg.locator('.thview.open [data-v=rows]').click()
            await pg.wait_for_function("__digress.conv.ui.layout === 'rows'")
            await pg.locator('#demoSide [data-demo=copy]').click()
            await pg.wait_for_function("() => __digress.conv?.title?.endsWith(' (copy)')")
            await pg.wait_for_function(PDF_DRAWN_JS)
            await saved(pg)
            copy = await pg.evaluate('__digress.conv.id')
            assert copy != original
            assert await pg.locator('#demoSide [data-demo=copy]').is_hidden()
            assert not await pg.evaluate('__digress.conv.folder')
            assert await pg.evaluate('__digress.conv.ui.layout') == 'rows'
            assert await pg.evaluate('__digress.conv.order.main.at(-1)') == mid
            print('ok   continued sample copied out of its folder with working PDF and new reply')

            async def record(key):
                return await pg.evaluate("""key => new Promise((ok,no) => {
                  const q=indexedDB.open('digress-demo'); q.onerror=no;
                  q.onsuccess=()=>{const r=q.result.transaction('kv').objectStore('kv').get(key);
                    r.onsuccess=()=>{q.result.close();ok(r.result)}; r.onerror=no;};
                })""", key)

            protected = ['convs/personal', 'convs/' + copy, 'cards/personalcard', 'byok/gemini']
            before = [await record(k) for k in protected]
            assert all(before) and before[0]['folder'] == 'Demo conversations'
            assert (await record('index/' + copy))['id'] == copy
            assert await pg.evaluate("!__digress.conv.threads.main.hidden")
            assert (await record('convs/' + original))['title'] == original_title
            # Either a download fails or a release picks an existing non-sample ID.
            # Even earlier deletes in that refresh must roll back, including cards.
            missing = json.loads(json.dumps(seed))
            missing['v'] += '-incomplete'
            next(iter(missing['files'].values()))['src'] = 'demo/missing.pdf'
            collision = json.loads(json.dumps(seed))
            collision['v'] += '-bad'
            collision['store']['convs/personal'] = {**before[0], 'title': 'Unrelated sample'}
            for bad in [missing, collision]:
                filename.write_text(json.dumps(bad))
                await quiet(pg)
                await pg.reload()
                await booted(pg)
                await pg.wait_for_function(PDF_DRAWN_JS)
                assert await record('seeded') == seed['v']
                assert await record('seededKeys') == legacy
                assert not await record('seededRevisions')
                assert (await record('cards/testcard'))['at']['msg'] == mid
                assert (await record('convs/' + original))['order']['main'][-1] == mid
                assert [await record(k) for k in protected] == before
            print('ok   missing downloads and colliding sample IDs leave the previous install intact')

            # The two captured samples are unchanged. Adding and then revising
            # the independent example must preserve even edits to those samples.
            assert not await record('convs/demo-sky')
            activity = ['convs/' + original, 'cards/testcard', 'layout/' + original]
            continued = [await record(k) for k in activity]
            filename.write_text(json.dumps(seed))
            await quiet(pg)
            await pg.reload()
            await booted(pg)
            await pg.wait_for_function(PDF_DRAWN_JS)
            assert await record('convs/demo-sky') == seed['store']['convs/demo-sky']
            assert await record('seededRevisions') == seed['revisions']
            assert [await record(k) for k in activity] == continued
            assert [await record(k) for k in protected] == before
            await pg.locator('#flist [data-conv="demo-sky"] .t').click()
            await pg.wait_for_function("__digress.conv.id === 'demo-sky'")
            await pg.locator('#demoSide [data-demo=copy]').click()
            await pg.wait_for_function("() => __digress.conv.title.endsWith(' (copy)')")
            await saved(pg)
            sky_copy = await pg.evaluate('__digress.conv.id')
            protected.append('convs/' + sky_copy)
            before.append(await record('convs/' + sky_copy))
            assert before[-1]['wiki']['pages'] == seed['store']['convs/demo-sky']['wiki']['pages']
            assert 'convs/' + sky_copy not in await record('seededKeys')
            seed['revisions']['demo-sky'] += '-new'
            seed['store']['convs/demo-sky']['title'] = 'Revised sky sample'
            filename.write_text(json.dumps(seed))
            await quiet(pg)
            await pg.reload()
            await booted(pg)
            assert await pg.evaluate('__digress.conv.id') == sky_copy
            assert (await record('convs/demo-sky'))['title'] == 'Revised sky sample'
            assert [await record(k) for k in activity] == continued
            assert [await record(k) for k in protected] == before
            print('ok   installing and revising the sky sample preserved earlier discussions, cards, layouts and both copies')
            await pg.locator(f'#clist [data-conv="{copy}"] .t').press('Enter')
            await pg.wait_for_function('id => __digress.conv.id === id', arg=copy)
            await pg.wait_for_function(PDF_DRAWN_JS)
            # Simulate a new build, replacing both captured asset IDs. It must be safe even
            # if a user made their copy before switching tabs or editing anything else.
            seed['v'] += '-next'
            for i, old in enumerate(list(seed['files'])):
                seed = json.loads(json.dumps(seed).replace(old, str(i + 1) * 32))
            seed['store']['convs/' + original]['title'] = 'Replacement sample'
            # A seed is a snapshot of a test browser. Never restore unrelated keys.
            seed['store']['byok/gemini'] = {'ct': 'overwrite'}
            seed['store']['cards/personalcard'] = {'conv': 'personal', 'front': 'overwrite'}
            filename.write_text(json.dumps(seed))
            await quiet(pg)
            await pg.reload()
            await booted(pg)
            await pg.wait_for_function(PDF_DRAWN_JS)
            assert (await record('convs/' + original))['title'] == 'Replacement sample'
            assert not await record('cards/testcard')
            assert [await record(k) for k in protected] == before
            assert await pg.evaluate("localStorage.getItem('tour-test')") == 'keep'
            assert await pg.evaluate('__digress.conv.id') == copy
            assert await pg.evaluate('__digress.conv.ui.layout') == 'rows'
            assert await pg.evaluate("fetch('api/files/pending').then(r => r.text())") == 'A'
            assert await pg.evaluate("""async mid => {
              const all=await fetch('api/store/cards').then(r=>r.json());
              const cards=all.map(r=>r.data).filter(c=>c.conv===__digress.conv.id);
              return cards.length===1 && cards[0].id!=='testcard' && cards[0].at.msg===mid &&
                __digress.conv.msgs[mid].content.length>0;
            }""", mid)
            print('ok   new sample installed while personal chats, copies, cards, local preferences and key record survived')
            await pg.locator('#side .citem[data-conv="personal"]').first.click()
            await pg.wait_for_function("__digress.conv.id === 'personal'")
            assert await pg.locator('#demoSide [data-demo=copy]').is_hidden()
            await pg.locator('#side .citem[data-conv="' + original + '"]').first.click()
            await pg.wait_for_function("id=>__digress.conv.id===id", arg=original)
            await pg.locator('#demoSide [data-demo=copy]').wait_for()
            await quiet(pg)
            await browser.close()
            assert not errors, errors[:3]


asyncio.run(main())
