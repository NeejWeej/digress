"""Workshop a sample diagram on a phone, then inspect what the parent and an older fork see."""
import asyncio
import json
import tempfile
from playwright.async_api import async_playwright, expect
from common import booted, build_site, goto_site, launch_args, saved


async def main():
    with tempfile.TemporaryDirectory() as site:
        build_site(site)
        async with async_playwright() as p:
            browser = await p.chromium.launch(**launch_args())
            pg = await browser.new_page(viewport={'width': 390, 'height': 844}, has_touch=True)
            await goto_site(pg, site)
            await booted(pg)
            await pg.evaluate("""async () => {
              const {io} = await import('./js/state.js');
              io.llm = {...io.llm, defaultModel:'trial', complete: async ({messages}) => {
                const {question, currentDiagram} = JSON.parse(messages.at(-1).content);
                const source = question === 'why?' ? null : question === 'broken' ? 'throw Error("invalid preview")'
                  : question === 'unwired' ? `function view(){return '<button onclick="toggle()">Toggle</button>'}`
                  : question === 'abandoned' ? `function init(){return {clicked:false}}
                    function update(s,e){if(e.type==='click' && e.id==='toggle') s.clicked=!s.clicked}
                    function view(s){return '<button data-click="toggle">'+(s.clicked?'changed':'abandoned')+'</button>'}`
                  : 'function view(){return "<p>'+question+'</p>"}';
                return {text:JSON.stringify({source, explanation:'workshop-only '+question+' '+currentDiagram.length})};
              }};
            }""")
            original = pg.locator('.pane[data-tid=main] .wg-box').first
            open_editor = original.get_by_role('button', name='Adjust diagram')
            await open_editor.tap()
            editor = pg.locator('.diagram-editor')
            field = editor.get_by_role('textbox')
            stage = editor.locator('.de-preview .wg-stage').first
            async def ask(q):
                await field.fill(q)
                await field.press('Enter')
            await ask('why?')
            await expect(editor.get_by_role('log')).to_contain_text('workshop-only why?')
            await expect(editor.get_by_text('Use this version')).to_be_disabled()
            await ask('abandoned')
            await expect(stage).to_have_text('abandoned')
            toggle = stage.get_by_role('button')
            await toggle.tap()
            await expect(toggle).to_have_text('changed')
            await toggle.tap()
            await expect(toggle).to_have_text('abandoned')
            await ask('unwired')
            await expect(editor.get_by_role('status')).to_contain_text('button without a click action')
            await expect(toggle).to_have_text('abandoned')
            await ask('broken')
            await expect(editor.get_by_role('status')).to_contain_text('invalid preview')
            await expect(stage).to_have_text('abandoned')
            await ask('accepted')
            await expect(stage).to_have_text('accepted')
            await editor.get_by_text('Undo', exact=True).tap()
            await expect(stage).to_have_text('abandoned')
            await pg.locator('.dg-side [data-dg=x]').tap()
            await expect(original.locator('.wg-stage')).not_to_contain_text('abandoned')
            await open_editor.tap()
            await editor.get_by_text('Redo', exact=True).tap()
            await expect(stage).to_have_text('accepted')
            await editor.get_by_text('Use this version').tap()
            await expect(original.locator('.wg-stage')).to_have_text('accepted')
            conv, parent, fork = await pg.evaluate("""async () => {
              const {app,state}=await import('./js/state.js');
              const branch=Object.values(state.conv.threads).find(t=>t.anchorDiagram);
              return [state.conv,app.buildContext('main'),app.buildContext(branch.id)];
            }""")
            for value in (conv, parent, fork):
                serialized = json.dumps(value)
                for private in ('workshop-only', 'abandoned', 'invalid preview'):
                    assert private not in serialized
            assert '<p>accepted</p>' in json.dumps(parent)
            assert '<p>accepted</p>' not in json.dumps(fork)
            await open_editor.tap()
            await expect(editor.locator('[role=log]')).to_be_empty()
            await ask('discarded')
            await expect(stage).to_have_text('discarded')
            await editor.get_by_text('Discard draft').tap()
            await expect(original.locator('.wg-stage')).to_have_text('accepted')
            await saved(pg)
            await pg.reload()
            await expect(original.locator('.wg-stage')).to_have_text('accepted')
            await browser.close()


asyncio.run(main())
