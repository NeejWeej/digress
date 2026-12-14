"""Wiki passage quotes (?q=), KaTeX quote matching, #citepop previews on .wref,
diagram deep links (#ref=t/<tid>/m/<mid>/d/<n>), and read_branch diagram collapsing + charOffset.
Runs pure Node checks on web/js/text.js plus browser integration checks in Columns and Canvas views.
Asserts and exits non-zero."""
import asyncio, json, os, subprocess, sys
from playwright.async_api import async_playwright
from common import launch_args, goto_app, booted, soon, frames, settle, widgets_idle

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:300])
    if not ok: fails.append(name)


def run_node_unit_checks():
    script = r"""
import { parseWikiRef, listMessageDiagrams, formatBranchMessage } from './web/js/text.js';

const results = [];
const assert = (name, ok, detail = '') => results.push({ name, ok: !!ok, detail });

const r1 = parseWikiRef('#ref=t/main/m/m1?q=hello+world');
assert('parseWikiRef parses thread+msg+q',
  r1 && r1.kind === 'thread' && r1.tid === 'main' && r1.mid === 'm1' && r1.diagram === 0 && r1.q === 'hello world', r1);

const r2 = parseWikiRef('#ref=t/b1/m/m2/d/3');
assert('parseWikiRef parses /d/N diagram path',
  r2 && r2.kind === 'thread' && r2.tid === 'b1' && r2.mid === 'm2' && r2.diagram === 3 && r2.q === '', r2);

const r3 = parseWikiRef('#ref=t/b1/m/m2?d=2');
assert('parseWikiRef accepts ?d=N query form',
  r3 && r3.kind === 'thread' && r3.diagram === 2, r3);

const r4 = parseWikiRef('#ref=c/cid1/t/b1/m/m2/d/4?q=foo');
assert('parseWikiRef parses cross-conv /d/N',
  r4 && r4.kind === 'conv' && r4.cid === 'cid1' && r4.tid === 'b1' && r4.mid === 'm2' && r4.diagram === 4 && r4.q === 'foo', r4);

const rBad = parseWikiRef('#ref=t/main/m/m1/d/0');
assert('parseWikiRef ignores non-positive diagram index',
  rBad && rBad.diagram === 0, rBad);

const md = [
  'Intro prose before diagrams.',
  '```mermaid',
  'graph LR',
  '  A[Start] --> B[End]',
  '```',
  'Example fence inside markdown should not be counted:',
  '````markdown',
  '```widget',
  'function init(){return {}}',
  '```',
  '````',
  '```widget',
  'function init(){ return { b: 4 }; }',
  'function step(s){ return { b: s.b + 1 }; }',
  'function view(s){ return `<div><label>Sample rate</label><input type="range" data-input="rate" value="${s.b}"></div>`; }',
  'function update(s, e){ return s; }',
  '```',
  'Closing prose after widget.',
].join('\n');

const diags = listMessageDiagrams(md);
assert('listMessageDiagrams counts mermaid + widget in order and skips nested markdown examples',
  diags.length === 2 && diags[0].index === 1 && diags[0].kind === 'mermaid'
  && diags[1].index === 2 && diags[1].kind === 'widget' && diags[1].hint.includes('step-through') && diags[1].hint.includes('Sample rate'),
  diags);

const fmt = formatBranchMessage(md, '#ref=t/main/m/m1', { maxChars: 12000, msgIndex: 1, thread: 'main' });
assert('formatBranchMessage labels mermaid /d/1 and collapses widget into /d/2 placeholder',
  fmt.includes('[Mermaid diagram 1 — cite as #ref=t/main/m/m1/d/1]')
  && fmt.includes('A[Start] --> B[End]')
  && fmt.includes('[Interactive diagram 2 — cite as #ref=t/main/m/m1/d/2')
  && fmt.includes('Sample rate')
  && !fmt.includes('function update(s, e)'),
  fmt);

const longProse = 'Alpha sentence here. '.repeat(120) + 'FINAL_TAIL_MARKER.';
const p1 = formatBranchMessage(longProse, '#ref=t/main/m/m9', { maxChars: 1200, charOffset: 0, msgIndex: 3, thread: 'main' });
assert('formatBranchMessage emits explicit truncation marker with charOffset',
  p1.includes('truncated:') && p1.includes('charOffset: 1200') && !p1.includes('FINAL_TAIL_MARKER'), p1.slice(-180));
const p2 = formatBranchMessage(longProse, '#ref=t/main/m/m9', { maxChars: 2000, charOffset: 1200, msgIndex: 3, thread: 'main' });
assert('formatBranchMessage charOffset reaches message tail',
  p2.includes('FINAL_TAIL_MARKER'), p2.slice(-120));

console.log(JSON.stringify(results));
"""
    proc = subprocess.run(['node', '--input-type=module', '-e', script], cwd=ROOT, capture_output=True, text=True, check=True)
    for item in json.loads(proc.stdout):
        check(item['name'], item['ok'], item.get('detail', ''))


FAKE_LLM = r"""window.fakeTools = true;
window.fakeLLM = {
  use: async (name) => name === 'sample' ? async (messages, opts) => {
    if ((opts && opts.tools || []).includes('wiki_write_page')) {
      const readRes = await opts.callTool('read_branch', { thread: 'main', from: 0, limit: 10 });
      window.__lastReadBranch = (readRes.parts || []).map(p => p.text || '').join('\n');
      const m = window.__lastReadBranch.match(/\[assistant ([^\]]+)\]/);
      const mid = m ? m[1] : 'm2';
      const tailRes = await opts.callTool('read_branch', { thread: 'main', from: 1, limit: 1, charOffset: 2000 });
      window.__lastReadBranchOffset = (tailRes.parts || []).map(p => p.text || '').join('\n');
      await opts.callTool('wiki_write_page', {
        id: 'overview',
        title: 'Overview',
        kind: 'md',
        content: [
          '# Overview',
          '',
          'Wave scaling uses [Unicode math quote](#ref=t/main/m/' + mid + '?q=when+2+and+%CF%80+combine+inside+the+wave+factor).',
          '',
          'Raw TeX quote also works: [TeX math quote](#ref=t/main/m/' + mid + '?q=when+%242%24+and+%24%5Cpi%24+combine+inside+the+wave+factor).',
          '',
          'Try the interactive control directly: [Step slider](#ref=t/main/m/' + mid + '/d/2).',
          '',
          'Out-of-range fallback: [Missing diagram](#ref=t/main/m/' + mid + '/d/9).',
        ].join('\n'),
      });
      const summary = 'Created Overview with quoted math refs and diagram link.';
      if (opts && opts.onText) opts.onText({ text: summary });
      return { text: summary, truncated: false };
    }
    const longFiller = ('Background paragraph explaining the basic model cleanly. '.repeat(20) + '\n\n').repeat(3);
    const reply = [
      'Opening explanation of the problem.',
      '',
      '```mermaid',
      'graph LR',
      '  A[Input] --> B[Output]',
      '```',
      '',
      longFiller,
      '```widget',
      'function init(){ return { b: 5 }; }',
      'function view(s){ return `<div class="w-col"><label>Step size</label><input type="range" data-input="b" min="1" max="10" value="${s.b}"><div class="w-stat"><b>${s.b}</b>units</div></div>`; }',
      'function update(s, e){ if (e.type === "input" && e.id === "b") return { b: e.value }; return s; }',
      '```',
      '',
      longFiller,
      'Notice that when $2$ and $\\pi$ combine inside the wave factor, the period stays constant across scales.',
    ].join('\n');
    if (opts && opts.onToken) opts.onToken(reply);
    return { text: reply };
  } : null
};"""


async def main():
    run_node_unit_checks()

    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())
        pg = await b.new_page(viewport={'width': 1280, 'height': 850})
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.add_init_script(FAKE_LLM)
        await goto_app(pg); await booted(pg)

        # 1. Seed a long message containing Mermaid + interactive widget + KaTeX math
        await pg.locator('.pane[data-tid="main"] textarea').fill('Explain wave scaling with a diagram')
        await pg.locator('.pane[data-tid="main"] textarea').press('Enter')
        await soon(pg, "() => document.querySelectorAll('.pane[data-tid=\"main\"] .msg.assistant').length === 1 && !document.querySelector('.pane[data-tid=\"main\"] .msg.assistant.streaming')")
        await soon(pg, "() => !!document.querySelector('.pane[data-tid=\"main\"] .wg-box .wg-stage') && !!document.querySelector('.pane[data-tid=\"main\"] .katex-html')")
        await widgets_idle(pg)

        # 2. Open Wiki and build starter page via the fake Wiki agent (runs read_branch + wiki_write_page)
        await pg.locator('#wikiB').click()
        await soon(pg, "() => !!document.querySelector('.pane[data-tid=\"wiki\"] [data-wkact=\"buildstarter\"]')")
        await pg.locator('.pane[data-tid="wiki"] [data-wkact="buildstarter"]').click()
        await soon(pg, "() => document.querySelectorAll('.pane[data-tid=\"wiki\"] a.wref').length === 4", timeout=10000)

        rb = await pg.evaluate("() => ({ full: window.__lastReadBranch || '', offset: window.__lastReadBranchOffset || '' })")
        check('read_branch emits diagram links and ?q= template while collapsing widget code',
              '/d/1]' in rb['full'] and '/d/2' in rb['full'] and '?q=<5-to-10-verbatim-words>' in rb['full']
              and 'Step size' in rb['full'] and 'function update(s, e)' not in rb['full'], rb['full'][:400])
        check('read_branch charOffset skips earlier prefix cleanly',
              len(rb['offset']) > 0 and 'Opening explanation of the problem.' not in rb['offset'], rb['offset'][:200])

        wrefs = pg.locator('.pane[data-tid="wiki"] a.wref')

        # 3. Hover .wref links -> #citepop shows quote / diagram info without native title
        check('.wref uses aria-label instead of title so #tipbox does not collide',
              (await wrefs.nth(0).get_attribute('title')) is None
              and bool(await wrefs.nth(0).get_attribute('aria-label')))
        await wrefs.nth(0).hover()
        await soon(pg, "() => document.querySelector('#citepop.show')")
        pop0 = await pg.evaluate("() => ({ loc: document.querySelector('#citepop .cp-loc')?.textContent || '', quote: document.querySelector('#citepop .cp-quote')?.textContent || '' })")
        check('.wref hover opens #citepop with thread location and quote',
              pop0['loc'] == 'Main thread' and 'combine inside the wave factor' in pop0['quote'], pop0)
        await pg.keyboard.press('Escape'); await frames(pg)

        await wrefs.nth(2).hover()
        await soon(pg, "() => document.querySelector('#citepop.show')")
        pop2 = await pg.evaluate("() => ({ loc: document.querySelector('#citepop .cp-loc')?.textContent || '', prev: document.querySelector('#citepop .cp-prev')?.textContent || '' })")
        check('diagram .wref hover opens #citepop with Interactive diagram N label',
              pop2['loc'] == 'Main thread · Interactive diagram 2' and 'Step size' in pop2['prev'], pop2)
        await pg.keyboard.press('Escape'); await frames(pg)

        # Touch long-press on .wref opens pinned #citepop and suppresses synthetic click
        await pg.evaluate("""() => {
          const a = document.querySelectorAll('.pane[data-tid="wiki"] a.wref')[0];
          const r = a.getBoundingClientRect();
          a.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', clientX: r.left + 4, clientY: r.top + 4 }));
        }""")
        await soon(pg, "() => document.querySelector('#citepop.show.pinned')")
        await pg.evaluate("""() => {
          const a = document.querySelectorAll('.pane[data-tid="wiki"] a.wref')[0];
          a.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'touch' }));
          a.click();
        }""")
        await frames(pg)
        check('touch long-press on .wref opens pinned #citepop without jumping',
              await pg.evaluate("() => document.querySelector('#citepop').classList.contains('show') && !CSS.highlights.has('digress-hit')"))
        await pg.keyboard.press('Escape'); await frames(pg)

        # 4. Click Unicode math ?q= link in Columns view -> scrolls & highlights KaTeX passage!
        await pg.evaluate("() => { document.querySelector('.pane[data-tid=\"main\"] .pb').scrollTop = 0; }")
        await wrefs.nth(0).click()
        await soon(pg, "() => CSS.highlights.has('digress-hit') && document.querySelector('.pane[data-tid=\"main\"] .pb').scrollTop > 50")
        hit0 = await pg.evaluate("() => ({ text: [...(CSS.highlights.get('digress-hit') || [])].map(r => r.toString()).join(''), top: document.querySelector('.pane[data-tid=\"main\"] .pb').scrollTop })")
        check('Wiki ?q= link highlights KaTeX passage quoted with Unicode math',
              'combine inside the wave factor' in hit0['text'] and hit0['top'] > 50, hit0)
        await pg.keyboard.press('Escape'); await frames(pg)

        # Click raw-TeX ?q= link -> also highlights via mathSource!
        await wrefs.nth(1).click()
        await soon(pg, "() => CSS.highlights.has('digress-hit')")
        hit1 = await pg.evaluate("() => [...(CSS.highlights.get('digress-hit') || [])].map(r => r.toString()).join('')")
        check('Wiki ?q= link highlights KaTeX passage quoted with raw TeX delimiters',
              'combine inside the wave factor' in hit1, hit1)
        await pg.keyboard.press('Escape'); await frames(pg)

        # 5. Click diagram link /d/2 in Columns view -> scrolls to & flashes .wg-box!
        await pg.evaluate("() => { document.querySelector('.pane[data-tid=\"main\"] .pb').scrollTop = 0; }")
        await wrefs.nth(2).click()
        await soon(pg, "() => !!document.querySelector('.pane[data-tid=\"main\"] .wg-box.flash')")
        check('Wiki /d/2 link scrolls to and flashes the targeted interactive diagram', True)

        # Out-of-range /d/9 link falls back cleanly with honest toast
        await wrefs.nth(3).click()
        await soon(pg, "() => (document.querySelector('#toast')?.textContent || '').includes('Couldn’t find that diagram')")
        check('out-of-range /d/9 link falls back with toast', True)

        # 6. Canvas view: both ?q= highlight and /d/2 diagram jump work!
        q_href = await wrefs.nth(0).get_attribute('data-wikiref')
        d_href = await wrefs.nth(2).get_attribute('data-wikiref')
        await pg.locator('#viewSeg [data-v="canvas"]').click()
        await soon(pg, "() => __digress.conv.ui.view === 'canvas'")

        await pg.evaluate("(href) => __digress.openWikiRef(href)", q_href)
        await soon(pg, "() => CSS.highlights.has('digress-hit')", timeout=5000)
        check('Canvas view: Wiki ?q= link focuses card and highlights quote', True)
        await pg.keyboard.press('Escape'); await frames(pg)

        await pg.evaluate("(href) => __digress.openWikiRef(href)", d_href)
        await soon(pg, "() => !!document.querySelector('.cnode[data-ctid=\"main\"] .wg-box.flash')", timeout=5000)
        check('Canvas view: Wiki /d/2 link focuses card and flashes diagram', True)

        check('no uncaught page errors', errs == [], errs)
        await b.close()

    if fails:
        print('FAILED:', fails)
        sys.exit(1)
    print('\nall passed')

asyncio.run(main())
