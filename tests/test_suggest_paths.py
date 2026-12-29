"""suggest_paths: AI-suggested follow-up pills and hollow margin detours.
  - Offered by default on new conversations (conversation-level toggle in #convMenu).
  - Unquoted items render as compact pills above the composer (at most 3; Tab or Space in an empty composer
    accepts pill #1 as an editable draft without auto-sending; Space works via keydown and mobile beforeinput).
  - kind:'branch' pills activate the Side question (.csq) bar; submitting forks a branch and consumes that pill.
  - Quoted items render as hollow dashed footnotes (.pquote + sup.fn.pfn) without shifting textWalker offsets;
    clicking opens #pop pre-filled with the question + Dismiss button, and sending turns it into a real branch.
  - Individual x and Clear work; toggling Suggest paths off keeps existing suggestions until dismissed while
    removing suggest_paths from subsequent requests.
  - Works in Canvas expanded cards too, survives reload, and appears in Prompts → Tools.
Asserts and exits non-zero."""
import asyncio, json, subprocess, sys
from pathlib import Path
from playwright.async_api import async_playwright
from common import launch_args, goto_app, booted, frames, soon, answered, saved

ROOT = Path(__file__).resolve().parent.parent

FAKE = r"""window.fakeTools=true;window.__tools=[];window.__pathResults=[];
window.fakeLLM={use:async(n)=>n!=='sample'?null:async(msgs,opts)=>{
  const last=msgs[msgs.length-1].content;window.__tools.push(opts.tools);
  const out='Every individual ordered pair belongs to N. However, N is closed under countable sequences, so uncountable subsets behave differently.';
  opts.onText&&opts.onText({text:out});
  if(/PATHS/.test(last)){
    const r=await opts.callTool('suggest_paths',{paths:[
      {question:'Show me an uncountable subset A of N that is not in N.',label:'Uncountable example',kind:'continue'},
      {question:'How does this interact with the Axiom of Determinacy?',label:'Link to AD',kind:'branch'},
      {question:'Why does countable closure fail to capture uncountable subsets?',label:'Countable closure',kind:'branch',quote:'closed under countable sequences'},
      {question:'Why does membership of pairs not imply membership of the set?',label:'Pair membership',kind:'branch',quote:'individual ordered pair belongs to N'},
      {question:'Fallback when quote is missing from reply?',label:'Unmatched fallback',kind:'branch',quote:'phrase not actually present anywhere'},
    ]});
    window.__pathResults.push(r);
  }
  return {text:out,truncated:false}}};"""

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:400])
    if not ok: fails.append(name)

async def main():
    # Quick Node check of server/doctools.mjs silent tool + budget + server-tools execution
    node_code = """
    import * as d from './server/doctools.mjs';
    import { execSuggestPaths } from './web/js/tool-exec.js';
    const picked = d.pickTools(['suggest_paths']);
    const s = d.openSession('d'.repeat(32), picked, {
      exec: (name, input) => name === 'suggest_paths' ? execSuggestPaths(input, { enabled: true, makeId: () => 'p1' }) : null,
    });
    const events = [];
    s.out = (ev) => events.push(ev);
    const r1 = await s.call('suggest_paths', { paths: [{ question: 'Next?', label: 'Next', kind: 'continue' }] });
    const r2 = await s.call('suggest_paths', { paths: [{ question: 'Again?' }] });
    console.log(JSON.stringify({
      silent: d.isSilentTool('suggest_paths'),
      names: picked.map(t => t.name),
      r1Ok: !r1.error,
      r2Err: r2.error && r2.parts[0].text,
      emittedPaths: events[0] && events[0].paths,
    }));
    """
    proc = subprocess.run(['node', '--input-type=module', '-e', node_code], cwd=ROOT, capture_output=True, text=True)
    srv_out = json.loads(proc.stdout) if proc.returncode == 0 else {'err': proc.stderr}
    check('suggest_paths is a silent tool with 1-call limit and server-side toolDone.paths',
          srv_out.get('silent') is True
          and srv_out.get('names') == ['suggest_paths']
          and srv_out.get('r1Ok') is True
          and 'once per answer' in str(srv_out.get('r2Err') or '')
          and len(srv_out.get('emittedPaths') or []) == 1,
          srv_out)

    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())
        pg = await b.new_page(viewport={'width': 1300, 'height': 860})
        errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.add_init_script(FAKE)
        await goto_app(pg); await booted(pg)
        ta = pg.locator('.pane[data-tid=main] textarea:not(.pptext)')

        # 1. Default ON: ask a question that triggers suggest_paths
        await ta.fill('Explain PATHS please.')
        await answered(pg, ta.press('Enter'))
        await frames(pg)

        tools_first = await pg.evaluate('window.__tools[0]')
        check('suggest_paths offered by default on new conversation', isinstance(tools_first, list) and 'suggest_paths' in tools_first, tools_first)
        pr = await pg.evaluate('window.__pathResults[0]')
        check('suggest_paths tool succeeds cleanly', pr and 'parts' in pr and not pr.get('error'), pr)

        # 2. Verify composer pills (2 unquoted + 1 unmatched fallback = 3) and hollow footnotes (2 matched)
        await soon(pg, "() => document.querySelectorAll('.pane[data-tid=main] .cpaths .cpath').length === 3")
        pills = await pg.evaluate("[...document.querySelectorAll('.pane[data-tid=main] .cpaths .cpath')].map(el => ({kind: el.dataset.kind, lbl: el.querySelector('.cpath-lbl').textContent, hasKbd: !!el.querySelector('.cpath-key')}))")
        check('composer shows 3 compact pills (2 unquoted + 1 unmatched fallback), first has Tab/Space hint',
              len(pills) == 3
              and pills[0]['kind'] == 'continue' and pills[0]['lbl'] == 'Uncountable example' and pills[0]['hasKbd']
              and pills[1]['kind'] == 'branch' and pills[1]['lbl'] == 'Link to AD' and not pills[1]['hasKbd']
              and pills[2]['kind'] == 'branch' and pills[2]['lbl'] == 'Unmatched fallback',
              pills)

        pfns = await pg.evaluate("[...document.querySelectorAll('.pane[data-tid=main] .msg.assistant sup.fn.pfn')].map(el => el.textContent)")
        check('matched quoted paths render as hollow footnotes', len(pfns) == 2 and all(x == '↳' for x in pfns), pfns)

        # Verify textWalker ignores sup.fn.pfn so anchor offsets do not shift
        flat_match = await pg.evaluate("""async () => {
          const { flatLen } = await import('/js/anchors.js');
          const body = document.querySelector('.pane[data-tid=main] .msg.assistant .body');
          const withHollow = flatLen(body);
          const raw = 'Every individual ordered pair belongs to N. However, N is closed under countable sequences, so uncountable subsets behave differently.'.replace(/\\s+/g, '').length;
          return { withHollow, raw };
        }""")
        check('hollow footnotes do not shift textWalker character offsets', flat_match['withHollow'] == flat_match['raw'], flat_match)

        # 3. Tab in empty composer accepts pill #1 as editable draft (no auto-send, no .csq)
        await ta.focus()
        await ta.press('Tab')
        await frames(pg)
        val_tab = await ta.input_value()
        has_csq_after_tab = await pg.locator('.pane[data-tid=main] .csq').count()
        check('Tab in empty composer fills pill #1 without sending or enabling side question',
              val_tab == 'Show me an uncountable subset A of N that is not in N.' and has_csq_after_tab == 0,
              {'val': val_tab, 'csq': has_csq_after_tab})

        # 4. Clear and test Space (both keydown and mobile beforeinput insertText ' ')
        await ta.fill('')
        await frames(pg)
        await ta.press('Space')
        await frames(pg)
        check('Space in empty composer accepts pill #1', await ta.input_value() == 'Show me an uncountable subset A of N that is not in N.', await ta.input_value())
        # Once non-empty, Space types a normal space
        await ta.press('Space')
        check('Space in non-empty composer types a normal space', (await ta.input_value()).endswith(' '), repr(await ta.input_value()))

        # Test mobile-style beforeinput (insertText ' ') on empty composer
        await ta.fill('')
        await frames(pg)
        await pg.evaluate("""() => {
          const ta = document.querySelector('.pane[data-tid=main] textarea:not(.pptext)');
          ta.focus();
          const ev = new InputEvent('beforeinput', { inputType: 'insertText', data: ' ', cancelable: true, bubbles: true });
          ta.dispatchEvent(ev);
        }""")
        await frames(pg)
        check('mobile beforeinput Space in empty composer accepts pill #1',
              await ta.input_value() == 'Show me an uncountable subset A of N that is not in N.',
              await ta.input_value())

        # 5. Clicking a branch pill activates Side question (.csq) mode; submitting forks a branch & consumes that pill
        await pg.locator('.pane[data-tid=main] .cpaths .cpath[data-kind=branch]').first.locator('.cpath-go').click()
        await soon(pg, "() => !!document.querySelector('.pane[data-tid=main] .csq')")
        check('clicking branch pill fills composer and enables Side question bar',
              await ta.input_value() == 'How does this interact with the Axiom of Determinacy?',
              await ta.input_value())
        await answered(pg, ta.press('Enter'))
        await frames(pg)
        # Main still has 2 messages (it forked a branch instead of continuing main), and branch pill was consumed
        branch_check = await pg.evaluate("""() => {
          const brs = Object.values(__digress.conv.threads).filter(t => t.parent === 'main');
          const pills = [...document.querySelectorAll('.pane[data-tid=main] .cpaths .cpath')].map(el => el.querySelector('.cpath-lbl').textContent);
          return { mainLen: __digress.conv.order.main.length, brCount: brs.length, pills };
        }""")
        check('submitting branch pill creates a side branch and removes that pill',
              branch_check['mainLen'] == 2 and branch_check['brCount'] == 1 and 'Link to AD' not in branch_check['pills'] and len(branch_check['pills']) == 2,
              branch_check)

        # 6. Dismiss one pill with x, then check Canvas view shows remaining pill & Tab works
        await pg.locator('.pane[data-tid=main] .cpaths .cpath').last.locator('.cpath-x').click()
        await soon(pg, "() => document.querySelectorAll('.pane[data-tid=main] .cpaths .cpath').length === 1")
        check('clicking x dismisses individual composer pill', True)

        await pg.locator('#viewSeg [data-v=canvas]').click()
        await soon(pg, "() => document.querySelector('#cv .cnode[data-ctid=main]')")
        await pg.locator('#cv .cnode[data-ctid=main] [data-cact=exp]').click()
        await soon(pg, "() => document.querySelectorAll('#cv .cnode[data-ctid=main] .cpaths .cpath').length === 1")
        cta = pg.locator('#cv .cnode[data-ctid=main] .cask textarea')
        await cta.focus()
        await cta.press('Tab')
        await frames(pg)
        check('Canvas expanded card shows composer pill and Tab accepts it',
              await cta.input_value() == 'Show me an uncountable subset A of N that is not in N.',
              await cta.input_value())
        await cta.fill('')
        await pg.locator('#viewSeg [data-v=cols]').click()
        await soon(pg, "() => document.querySelector('.pane[data-tid=main]')")

        # 7. Hollow footnotes (in DOM order: "individual ordered pair..." first, "closed under countable sequences" second):
        # click #1 -> Dismiss removes it; click #2 -> edit + Enter creates anchored branch & removes hollow mark
        await pg.locator('.pane[data-tid=main] .msg.assistant sup.fn.pfn').first.click()
        await soon(pg, "() => document.querySelector('#pop.show')")
        pop_val = await pg.locator('#popIn').input_value()
        check('clicking hollow footnote opens #pop pre-filled with suggested question',
              'membership of pairs' in pop_val.lower(), pop_val)
        await pg.locator('#pop [data-popdismiss]').click()
        await soon(pg, "() => !document.querySelector('#pop.show') && document.querySelectorAll('.pane[data-tid=main] .msg.assistant sup.fn.pfn').length === 1")
        check('Dismiss in #pop removes hollow footnote cleanly', True)

        # Click remaining hollow footnote, edit, submit -> becomes real anchored branch
        await pg.locator('.pane[data-tid=main] .msg.assistant sup.fn.pfn').first.click()
        await soon(pg, "() => document.querySelector('#pop.show')")
        await pg.locator('#popIn').fill('Edited detour question about countable closure?')
        await answered(pg, pg.locator('#popGo').click())
        await frames(pg)
        hollow_after = await pg.evaluate("""() => ({
          pfn: document.querySelectorAll('.pane[data-tid=main] .msg.assistant sup.fn.pfn').length,
          realFn: document.querySelectorAll('.pane[data-tid=main] .msg.assistant sup.fn:not(.pfn)').length,
          anchoredBranches: Object.values(__digress.conv.threads).filter(t => t.parent === 'main' && /closed under countable sequences/i.test(t.anchorText || '')).length,
        })""")
        check('submitting hollow footnote converts it into a real anchored branch',
              hollow_after['pfn'] == 0 and hollow_after['realFn'] >= 1 and hollow_after['anchoredBranches'] == 1,
              hollow_after)

        # 8. Conversation toggle OFF keeps remaining composer pill visible until dismissed, stops offering tool on next reply
        await pg.locator('#convMore').click()
        await soon(pg, "() => document.querySelector('#convMenu.open [data-act=paths]')")
        menu_on = await pg.locator('#convMenu [data-act=paths]').inner_text()
        check('conversation menu shows Suggest paths · On by default', 'Suggest paths · On' in menu_on, menu_on)
        await pg.locator('#convMenu [data-act=paths]').click()
        await soon(pg, "() => __digress.conv.suggestPaths === false")
        await frames(pg)
        check('existing composer pill stays visible after toggling Suggest paths off',
              await pg.locator('.pane[data-tid=main] .cpaths .cpath').count() == 1)

        # Persistence across reload
        await saved(pg)
        await pg.reload()
        await booted(pg)
        check('conv.suggestPaths=false and remaining m.paths survive reload',
              await pg.evaluate('__digress.conv.suggestPaths === false')
              and await pg.locator('.pane[data-tid=main] .cpaths .cpath').count() == 1)

        # Next reply does NOT offer suggest_paths (and sending clears old composer pill)
        ta = pg.locator('.pane[data-tid=main] textarea:not(.pptext)')
        await ta.fill('Follow-up with suggest paths off.')
        await answered(pg, ta.press('Enter'))
        await frames(pg)
        last_tools = await pg.evaluate('window.__tools[window.__tools.length - 1]')
        check('suggest_paths not offered when toggled off', not last_tools or 'suggest_paths' not in last_tools, last_tools)
        check('sending a new turn clears old composer pills automatically',
              await pg.locator('.pane[data-tid=main] .cpaths').count() == 0)

        # Toggle back ON
        await pg.locator('#convMore').click()
        await soon(pg, "() => document.querySelector('#convMenu.open [data-act=paths]')")
        await pg.locator('#convMenu [data-act=paths]').click()
        await soon(pg, "() => __digress.conv.suggestPaths !== false")
        await ta.fill('Another question with PATHS back on.')
        await answered(pg, ta.press('Enter'))
        await frames(pg)
        check('suggest_paths offered again after toggling back on',
              'suggest_paths' in (await pg.evaluate('window.__tools[window.__tools.length - 1]') or []))

        # Clear all composer pills keeps hollow footnotes intact
        await soon(pg, "() => document.querySelector('.pane[data-tid=main] .cpaths-clear')")
        await pg.locator('.pane[data-tid=main] .cpaths-clear').click()
        await soon(pg, "() => document.querySelectorAll('.pane[data-tid=main] .cpaths .cpath').length === 0")
        check('Clear removes all composer pills while keeping hollow footnotes',
              await pg.locator('.pane[data-tid=main] .msg.assistant').last.locator('sup.fn.pfn').count() == 2)

        # 9. Prompts → Tools lists Suggesting paths / suggest_paths
        await pg.locator('#promptsBtn').click()
        await soon(pg, "() => document.querySelector('#ppTools .pptool')")
        t = await pg.locator('#ppTools').inner_text()
        check('Prompts → Tools lists Suggesting paths and suggest_paths', 'Suggesting paths' in t and 'suggest_paths' in t, t[:300])

        check('no page errors', not errs, errs[:3])
        await b.close()
    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
