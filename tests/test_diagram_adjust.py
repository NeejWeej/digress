"""Workshop a sample diagram on a phone, then inspect what the parent and an older fork see."""
import asyncio
import json
import re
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
                  : question === 'choices' ? `function init(){return {n:8}}
                    function view(s){return '<svg viewBox="0 0 330 175"><text>'+s.n+' flips</text></svg>'
                      + [8,16].map(n=>'<label><input type="radio" name="streak-length" data-input="n" value="'+n+'" '+(n===s.n?'checked':'')+'>'+n+'</label>').join('')}
                    function update(s,e){if(e.type==='input' && e.id==='n') s.n=Number(e.value)}
                    // `+'long source line '.repeat(100)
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
            # With both radios outside any form, a reused name would clear this unrelated selection.
            await pg.evaluate('() => { const r=document.createElement("input"); r.type="radio";r.name="streak-length";r.id="outside-choice";r.checked=true;document.body.append(r); }')
            await ask('choices')
            await expect(stage.locator('svg')).to_have_text('8 flips')
            width = await stage.evaluate('el=>el.clientWidth')
            await editor.locator('[data-wga=code]').tap()
            assert await stage.evaluate('el=>el.clientWidth') == width
            await stage.get_by_text('16', exact=True).tap()
            await expect(stage.locator('svg')).to_have_text('16 flips')
            await expect(pg.locator('#outside-choice')).to_be_checked()
            await expect(stage.get_by_role('radio', name='16')).to_be_checked()
            await expect(stage.get_by_role('radio', name='8', exact=True)).not_to_be_checked()
            await editor.get_by_text('Undo', exact=True).tap()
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

            # Broken widget: Ask for a fix opens Adjust diagram prefilled with the error (never the chat composer)
            # and lets the user apply a working replacement in place.
            await pg.evaluate("""async () => {
              const {app, state, io} = await import('./js/state.js');
              const mid = state.conv.order.main.find(id => state.conv.msgs[id]?.role === 'assistant' && /```widget/.test(state.conv.msgs[id].content || ''));
              const m = state.conv.msgs[mid];
              (m.diagramEdits ||= {})[1] = 'function view(){ throw new Error("boom-from-widget"); }';
              m.ver = (m.ver || 0) + 1;
              app.refreshAll();
              io.llm = {...io.llm, defaultModel:'trial', complete: async ({messages}) => {
                const {question} = JSON.parse(messages.at(-1).content);
                const fixed = question.includes('boom-from-widget')
                  ? 'function view(){return "<p>fixed-in-workshop</p>"}'
                  : 'function view(){return "<p>unexpected</p>"}';
                return {text: JSON.stringify({source: fixed, explanation: 'Fixed the crash.'})};
              }};
            }""")
            await expect(original).to_have_class(re.compile(r'\bwg-bad\b'))
            msg_count_before = await pg.locator('.pane[data-tid=main] .msg').count()
            await original.locator('[data-wgfix]').tap()
            await expect(editor).to_be_visible()
            await expect(field).to_have_value(re.compile(r'boom-from-widget'))
            await expect(pg.locator('.pane[data-tid=main] textarea')).to_have_value('')
            await expect(editor.get_by_text('Use this version')).to_be_disabled()
            await editor.get_by_role('button', name='Send').tap()
            await expect(stage).to_have_text('fixed-in-workshop')
            await expect(editor.get_by_text('Use this version')).to_be_enabled()
            await editor.get_by_text('Use this version').tap()
            await expect(original.locator('.wg-stage')).to_have_text('fixed-in-workshop')
            assert await pg.locator('.pane[data-tid=main] .msg').count() == msg_count_before

            await browser.close()


asyncio.run(main())
