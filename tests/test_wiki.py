"""Living Wiki: per-conversation multi-page reference (Markdown + sandboxed HTML) maintained by the Wiki editor.
  - Pure-chat conversations can open Wiki from #wikiB; Build Wiki runs the agent tool loop (list_branches,
    read_branch, wiki_write_page) to create Markdown and bespoke sandboxed HTML pages.
  - Cross-page #wiki/<slug> links switch tabs; #ref=t/<tid>/m/<mid> links open & scroll the actual thread pane.
  - Sandboxed HTML pages run in wiki-frame.html (opaque origin, no allow-same-origin), receive live theme CSS
    variables across theme switches, and bridge page/ref clicks and Ask-about-selection back to Digress.
  - Highlighting Markdown Wiki text creates a real WIKI branch (with Show in Wiki + Fold into Wiki);
    Fold into Wiki patches the page and resolves the branch; Undo restores the previous Wiki snapshot.
  - New conversation replies increment the "Update · N new" badge.
  - Library view separates Wikis via the Wikis filter pill, Wikis section, and clickable Wiki · Np badge.
Asserts and exits non-zero."""
import asyncio, sys
from playwright.async_api import async_playwright
from common import OUT, launch_args, goto_app, booted, answered, soon, calm, pane_menu
from test_pane_zoom import MAP

FAKE = r"""
window.fakeTools = true;
window.__wikiCalls = [];
window.fakeLLM = {use: async (n) => n !== 'sample' ? null : async (input, opts) => {
  const full = input.map(m => m.content).join('\n');
  const last = input[input.length - 1].content;
  window.__wikiCalls.push({ last: last.slice(0, 240), tools: opts.tools || [] });

  // Wiki editor calls (identified by wiki_write_page tool being offered)
  if ((opts.tools || []).includes('wiki_write_page')) {
    if (last.includes('Fold the insights')) {
      const tidMatch = last.match(/thread id:\s*([^)]+)\)/);
      const tid = tidMatch ? tidMatch[1].trim() : '';
      if (tid) await opts.callTool('read_branch', { thread: tid });
      const cur = await opts.callTool('wiki_read_page', { id: 'overview' });
      const patchRes = await opts.callTool('wiki_patch_page', {
        id: 'overview',
        old_text: 'Followers vote for the most up-to-date log.',
        new_text: 'Followers vote for the most up-to-date log, and a leader never commits an entry from a previous term directly by counting replicas.',
      });
      if (tid) await opts.callTool('wiki_resolve_branch', { thread: tid });
      const summary = patchRes.error ? ('Patch error: ' + patchRes.error) : 'Folded the branch insight into **Overview** and marked the branch resolved.';
      opts.onText && opts.onText({ text: summary });
      return { text: summary, truncated: false };
    }

    if (last.includes('Add a short glossary note')) {
      const summary = 'Added a glossary note (second session test).';
      opts.onText && opts.onText({ text: summary });
      return { text: summary, truncated: false };
    }

    if (last.includes('Edit instruction:')) {
      await opts.callTool('wiki_read_page', { id: 'overview' });
      await opts.callTool('wiki_patch_page', {
        id: 'overview',
        old_text: 'Two logs with the same index and term agree on all preceding entries.',
        new_text: 'Two logs with the same index and term are guaranteed to be identical through that index (proven by induction on AppendEntries).',
      });
      const summary = 'Tightened the **Log matching** invariant with the induction guarantee.';
      opts.onText && opts.onText({ text: summary });
      return { text: summary, truncated: false };
    }

    // Starter Wiki build
    const brList = await opts.callTool('list_branches', {});
    const mainRead = await opts.callTool('read_branch', { thread: 'main' });
    const mainText = (mainRead.parts && mainRead.parts[0] && mainRead.parts[0].text) || '';
    const refMatch = mainText.match(/#ref=t\/main\/m\/[A-Za-z0-9_-]+/);
    const mainRef = refMatch ? refMatch[0] : '#ref=t/main';

    const mdContent = [
      '# Raft Consensus Overview',
      '',
      'Raft breaks consensus into two clean subproblems: **leader election** and **log replication**.',
      '',
      '## Key Invariants',
      '',
      '- **Election restriction**: Followers vote for the most up-to-date log. ' + `[From Main](${mainRef})`,
      '- **Log matching**: Two logs with the same index and term agree on all preceding entries.',
      '',
      'See the interactive [State Machine Lab](#wiki/visual) for a visual walkthrough.',
      '',
      '```mermaid',
      'graph LR',
      '  Follower --> Candidate --> Leader',
      '```',
    ].join('\n');

    await opts.callTool('wiki_write_page', {
      id: 'overview',
      title: 'Overview',
      kind: 'md',
      content: mdContent,
    });

    const htmlContent = `<!doctype html><html><head><style>
      .hero { padding: 20px; border-radius: 14px; border: 1px solid var(--line); background: var(--panel-2); }
      .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin-top: 14px; }
      .state { padding: 14px; border-radius: 10px; border: 1px solid var(--line); background: var(--panel); cursor: pointer; }
      .state.active { border-color: var(--accent); background: var(--accent-soft); }
      .actions { display: flex; gap: 8px; margin-top: 16px; flex-wrap: wrap; }
      .btn { padding: 6px 12px; border-radius: 8px; border: 1px solid var(--line); background: var(--panel); color: var(--ink); cursor: pointer; font: 500 13px var(--sans); }
      .btn:hover { border-color: var(--accent); color: var(--accent); }
      #status { margin-top: 12px; font-size: 13.5px; color: var(--muted); }
    </style></head><body>
      <div class="hero">
        <h1>Raft Node Roles</h1>
        <p>Click a state to inspect its responsibility, or jump straight back to the source chat.</p>
        <div class="grid">
          <button class="state active" data-role="Follower"><strong>Follower</strong><br><small>Passive, responds to RPCs</small></button>
          <button class="state" data-role="Candidate"><strong>Candidate</strong><br><small>Requests votes on timeout</small></button>
          <button class="state" data-role="Leader"><strong>Leader</strong><br><small>Handles client commands</small></button>
        </div>
        <div id="status">Selected: Follower</div>
        <div class="actions">
          <button class="btn" id="goOverview" data-wiki-page="overview">Back to Overview</button>
          <button class="btn" id="goMainRef" data-wiki-ref="${mainRef}">Open Main Chat Evidence</button>
          <button class="btn" id="askBtn">Branch from HTML</button>
        </div>
      </div>
      <script>
        document.querySelectorAll('.state').forEach(b => b.addEventListener('click', () => {
          document.querySelectorAll('.state').forEach(x => x.classList.remove('active'));
          b.classList.add('active');
          document.getElementById('status').textContent = 'Selected: ' + b.dataset.role;
        }));
        document.getElementById('askBtn').addEventListener('click', () => {
          window.digress.ask('Candidate timeout split votes', 'How does randomized election timeout prevent split votes?');
        });
      </script>
    </body></html>`;

    await opts.callTool('wiki_write_page', {
      id: 'visual',
      title: 'State Machine Lab',
      kind: 'html',
      content: htmlContent,
    });

    const out = 'Built a 2-page Wiki: **Overview** (Markdown with source links) and **State Machine Lab** (interactive HTML).';
    opts.onText && opts.onText({ text: out });
    return { text: out, truncated: false };
  }

  // Normal conversation replies
  let out = 'Raft splits consensus into leader election and log replication. A candidate must hold a log at least as up-to-date as any majority to win.';
  if (last.includes('previous term') || last.includes('Figure 8') || last.includes('Election')) {
    // Verify a WIKI branch can read the main thread on demand via read_branch!
    let sawMain = false;
    if ((opts.tools || []).includes('read_branch')) {
      const mRes = await opts.callTool('read_branch', { thread: 'main' });
      const mt = (mRes.parts && mRes.parts[0] && mRes.parts[0].text) || '';
      sawMain = mt.includes('Explain how Raft consensus works');
    }
    out = 'A leader only commits entries from its own current term by counting replicas; earlier-term entries are committed indirectly once a current-term entry is replicated.' + (sawMain ? ' (Verified against Main thread.)' : '');
  } else if (last.includes('randomized election timeout')) {
    out = 'Randomized timeouts (e.g. 150-300 ms) spread out elections so one candidate usually gathers a majority before another times out.';
  } else if (last.includes('AppendEntries')) {
    out = 'AppendEntries serves as both heartbeat and log replication RPC, carrying prevLogIndex and prevLogTerm for consistency.';
  }
  opts.onText && opts.onText({ text: out });
  return { text: out, truncated: false };
}};
"""

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:300])
    if not ok: fails.append(name)


async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())
        pg = await b.new_page(viewport={'width': 1480, 'height': 940})
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        async def route(r):
            u = r.request.url
            for k, v in MAP.items():
                if u.endswith(k): return await r.fulfill(path=v, content_type='application/javascript')
            if 'fonts.g' in u: return await r.fulfill(body='', content_type='text/css')
            await r.continue_()
        await pg.route('**/*', route)
        await pg.add_init_script(FAKE)
        await goto_app(pg); await booted(pg)

        # 1. Start a pure-chat conversation (no PDF)
        ta = pg.locator('.pane[data-tid=main] textarea')
        await ta.fill('Explain how Raft consensus works.')
        await answered(pg, ta.press('Enter'))
        check('Wiki button is visible in top bar', await pg.locator('#wikiB').is_visible())

        # 2. Open Wiki pane -> starter screen appears, and closing via pane × unhighlights #wikiB
        await pg.locator('#wikiB').click()
        await soon(pg, "() => !!document.querySelector('.pane[data-tid=wiki] .wk-starter')")
        check('opening Wiki highlights the top bar Wiki button',
              await pg.locator('#wikiB.on').count() == 1)
        await pg.locator('.pane[data-tid=wiki] [data-act="close"]').click()
        await soon(pg, "() => !document.querySelector('.pane[data-tid=wiki]')")
        check('closing the Wiki pane via × unhighlights the top bar Wiki button',
              await pg.locator('#wikiB.on').count() == 0)
        await pg.locator('#wikiB').click()
        await soon(pg, "() => !!document.querySelector('.pane[data-tid=wiki] .wk-starter')")
        check('opening Wiki on a fresh chat shows the starter screen',
              await pg.locator('.pane[data-tid=wiki] [data-wkact=buildstarter]').is_visible())

        # 3. Click Build Wiki -> runs agent tool loop, creates Markdown + HTML tabs
        await pg.locator('.pane[data-tid=wiki] [data-wkact=buildstarter]').click()
        await soon(pg, "() => document.querySelectorAll('.pane[data-tid=wiki] .wk-tab').length === 2", timeout=10000)
        await soon(pg, "() => !document.querySelector('.pane[data-tid=wiki] .wka-m.wait')", timeout=10000)
        tabs = await pg.locator('.pane[data-tid=wiki] .wk-tab').all_text_contents()
        check('Build Wiki creates Overview (Markdown) and State Machine Lab (HTML) tabs',
              len(tabs) == 2 and 'Overview' in tabs[0] and 'State Machine Lab' in tabs[1], tabs)

        md_text = await pg.locator('.pane[data-tid=wiki] .wk-md').text_content()
        check('Overview Markdown page renders headings, bold text, and links',
              'Raft Consensus Overview' in md_text and 'Election restriction' in md_text, md_text)
        md_html = await pg.locator('.pane[data-tid=wiki] .wk-md').inner_html()
        check('Overview has clickable #ref link back to main thread',
              await pg.locator('.pane[data-tid=wiki] a.wref').count() == 1, md_html)

        await calm(pg)
        await pg.screenshot(path=OUT + '/wiki_md_paper.png')

        # 3b. Mermaid block in Markdown Wiki page gets processed (never left stuck on "Rendering diagram…")
        await soon(pg, "() => { const b = document.querySelector('.pane[data-tid=wiki] .mermaid-box'); return !!b && b.textContent !== 'Rendering diagram…'; }", timeout=10000)
        check('Mermaid diagram in Markdown Wiki page renders instead of staying stuck', True)

        # 3c. Pop out to its own wiki-chat pane, verify History + persistence across reload
        await pg.locator('.pane[data-tid=wiki] [data-wkact="popout"]').click()
        await soon(pg, "() => !!document.querySelector('.pane[data-tid=wiki-chat]')")
        check('Pop out opens the Wiki editor in its own side pane and hides the in-pane drawer',
              await pg.locator('.pane[data-tid=wiki] .wk-agent').is_hidden()
              and await pg.locator('.pane[data-tid=wiki-chat] .wka-m.a').count() >= 1)

        # Start a new Wiki editor session, send a turn, then switch back via History
        await pg.locator('.pane[data-tid=wiki-chat] [data-wkact="newchat"]').click()
        await soon(pg, "() => document.querySelectorAll('.pane[data-tid=wiki-chat] .wka-m').length === 0")
        wta = pg.locator('.pane[data-tid=wiki-chat] #wkAgentIn')
        await wta.fill('Add a short glossary note')
        await wta.press('Enter')
        await soon(pg, "() => (document.querySelector('.pane[data-tid=wiki-chat] .wka-m.a')?.textContent || '').includes('glossary note')", timeout=10000)

        await pg.locator('.pane[data-tid=wiki-chat] [data-wkact="hist"]').click()
        await soon(pg, "() => document.querySelectorAll('.pane[data-tid=wiki-chat] .wka-hrow').length === 2")
        check('Wiki editor History lists both saved sessions',
              await pg.locator('.pane[data-tid=wiki-chat] .wka-hrow').count() == 2)
        await calm(pg)
        await pg.screenshot(path=OUT + '/wiki_popout.png')

        # Switch back to the original starter session via History
        await pg.locator('.pane[data-tid=wiki-chat] .wka-hgo').nth(1).click()
        await soon(pg, "() => (document.querySelector('.pane[data-tid=wiki-chat] .wka-m.a')?.textContent || '').includes('Built a 2-page Wiki')")
        check('clicking a past session in History loads its full back-and-forth', True)

        # Flush save, reload the page, and confirm the Wiki editor conversation & popped-out pane persist!
        await soon(pg, "() => document.getElementById('status').textContent === 'Saved'")
        await pg.reload()
        await booted(pg)
        await soon(pg, "() => !!document.querySelector('.pane[data-tid=wiki-chat] .wka-m.a')")
        check('Wiki editor chat history persists across page reloads',
              'Built a 2-page Wiki' in (await pg.locator('.pane[data-tid=wiki-chat] .wka-m.a').first.text_content()))

        # Dock Wiki editor back inside the Wiki pane
        await pg.locator('.pane[data-tid=wiki-chat] [data-wkact="dockin"]').click()
        await soon(pg, "() => !document.querySelector('.pane[data-tid=wiki-chat]') && !document.querySelector('.pane[data-tid=wiki] .wk-agent').hidden")
        check('Dock button returns the Wiki editor cleanly inside the Wiki pane', True)

        # 4. Clicking #ref link opens/scrolls the actual main thread pane & highlights the message
        await pg.locator('.pane[data-tid=wiki] a.wref').click()
        await soon(pg, "() => !!document.querySelector('.pane[data-tid=main] .msg.flash')")
        check('clicking #ref link highlights the referenced message in main thread', True)

        # 5. Clicking #wiki/visual cross-page link switches to the sandboxed HTML tab
        await pg.locator('.pane[data-tid=wiki] a.wpage').click()
        await soon(pg, "() => !!document.querySelector('.pane[data-tid=wiki] iframe.wiki-frame')")
        frame_el = pg.locator('.pane[data-tid=wiki] iframe.wiki-frame')
        sandbox_attr = await frame_el.get_attribute('sandbox')
        check('HTML Wiki page iframe has strict sandbox without allow-same-origin',
              sandbox_attr == 'allow-scripts', sandbox_attr)

        frame = pg.frame_locator('.pane[data-tid=wiki] iframe.wiki-frame')
        await soon(pg, "() => !!document.querySelector('iframe.wiki-frame')")
        await frame.locator('h1').wait_for(timeout=5000)
        check('HTML Wiki page renders bespoke interactive content',
              'Raft Node Roles' in (await frame.locator('h1').text_content()))

        # Interactive JS works inside the sandboxed HTML page
        await frame.locator('[data-role="Candidate"]').click()
        check('interactive script inside sandboxed HTML page runs cleanly',
              'Selected: Candidate' in (await frame.locator('#status').text_content()))

        # Theme CSS variables are injected and stay synced when switching themes
        bg_paper = await frame.locator('body').evaluate("el => getComputedStyle(el).backgroundColor")
        await pg.screenshot(path=OUT + '/wiki_html_paper.png')

        # Switch to Dark theme and verify live theme sync in the HTML frame
        await pg.locator('#themeB').click()
        await pg.locator('.thapp.open .thgrp[data-g="dark"]').click()
        await pg.locator('.thapp.open button[data-theme="dark"]').click()
        await soon(pg, "() => document.documentElement.dataset.theme === 'dark'")
        await pg.keyboard.press('Escape')
        await pg.wait_for_timeout(120)
        bg_dark = await frame.locator('body').evaluate("el => getComputedStyle(el).backgroundColor")
        check('switching Digress theme live-updates the sandboxed HTML Wiki page colors',
              bg_paper != bg_dark, f'{bg_paper} -> {bg_dark}')
        await pg.screenshot(path=OUT + '/wiki_html_dark.png')

        # Switch back to Paper (light) and close the theme menu
        await pg.locator('#themeB').click()
        await pg.locator('.thapp.open .thgrp[data-g="light"]').click()
        await pg.locator('.thapp.open button[data-theme="light"]').click()
        await soon(pg, "() => document.documentElement.dataset.theme === 'light'")
        await pg.keyboard.press('Escape')

        # 6. Clicking window.digress.ask inside HTML opens Ask dialog and spawns a real WIKI branch!
        await frame.locator('#askBtn').click()
        await soon(pg, "() => !!document.querySelector('#modal.show #wkAskIn')")
        await answered(pg, pg.locator('#modal.show .mbtn.primary').click())
        await soon(pg, "() => document.querySelectorAll('.pane[data-tid]:not([data-tid=main]):not([data-tid=wiki])').length === 1")
        html_branch_tid = await pg.locator('.pane[data-tid]:not([data-tid=main]):not([data-tid=wiki])').first.get_attribute('data-tid')
        check('window.digress.ask from HTML page opens a real WIKI branch with answer',
              bool(html_branch_tid) and 'Randomized timeouts' in (await pg.locator(f'.pane[data-tid="{html_branch_tid}"] .msg.assistant').text_content()))
        check('HTML page footer shows branch chip for the new branch',
              await pg.locator('.pane[data-tid=wiki] .wk-hchips .bchip').count() == 1)

        # 7. Clicking data-wiki-page inside HTML navigates back to Overview Markdown tab
        await frame.locator('#goOverview').click()
        await soon(pg, "() => !!document.querySelector('.pane[data-tid=wiki] .wk-md')")
        check('data-wiki-page button inside HTML navigates back to Overview tab', True)

        # 8. Highlight text on the Markdown Wiki page -> spawn a WIKI branch -> Fold into Wiki -> Undo
        await pg.evaluate('''() => {
          const body = document.querySelector('.pane[data-tid=wiki] .wk-md');
          const w = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
          let n;
          while ((n = w.nextNode())) {
            const i = n.nodeValue.indexOf('most up-to-date log');
            if (i >= 0) {
              const r = document.createRange();
              r.setStart(n, i); r.setEnd(n, i + 'most up-to-date log'.length);
              const s = getSelection(); s.removeAllRanges(); s.addRange(r);
              break;
            }
          }
          document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        }''')
        await pg.locator('#pop.show').wait_for(timeout=4000)
        await pg.locator('#popIn').fill('Wait — what about entries from a previous term (Figure 8)?')
        await answered(pg, pg.locator('#popIn').press('Enter'))
        await soon(pg, "() => document.querySelectorAll('.pane[data-tid]:not([data-tid=main]):not([data-tid=wiki])').length === 2")
        md_branch_pane = pg.locator('.pane[data-tid]:not([data-tid=main]):not([data-tid=wiki])').filter(has_text='Figure 8').first
        md_branch_tid = await md_branch_pane.get_attribute('data-tid')
        check('highlighting Markdown Wiki text creates a WIKI branch with origin card & Fold into Wiki button',
              await md_branch_pane.locator('.origin [data-act="foldwiki"]').is_visible())
        check('WIKI branch can call read_branch to inspect the main thread on demand',
              'Verified against Main thread' in (await md_branch_pane.locator('.msg.assistant').text_content()))

        # Verify connector wire sits cleanly on the Wiki pane's right edge (never inside the 74ch body)
        await calm(pg)
        wire_info = await pg.evaluate(f'''() => {{
          const wp = document.querySelector('.pane[data-tid=wiki]');
          const st = document.getElementById('stage').getBoundingClientRect();
          const pr = wp.getBoundingClientRect();
          const g = document.querySelector('#wires g[data-w="{md_branch_tid}"]');
          const c = g && g.querySelector('circle');
          if (!c) return null;
          return {{ ax: +c.getAttribute('cx') + st.left, prRight: pr.right, ay: +c.getAttribute('cy') + st.top, viewTop: wp.querySelector('.wk-view').getBoundingClientRect().top, viewBottom: wp.querySelector('.wk-view').getBoundingClientRect().bottom }};
        }}''')
        check('Wiki branch connector wire anchors cleanly to the Wiki pane outer right edge within viewport',
              bool(wire_info) and abs(wire_info['ax'] - wire_info['prRight']) <= 2 and wire_info['viewTop'] <= wire_info['ay'] <= wire_info['viewBottom'],
              wire_info)

        # Click Fold into Wiki directly on the origin card
        await md_branch_pane.locator('.origin [data-act="foldwiki"]').click()
        await soon(pg, "() => (document.querySelector('.pane[data-tid=wiki] .wk-md')?.textContent || '').includes('previous term directly')", timeout=10000)
        await soon(pg, "() => !document.querySelector('.pane[data-tid=wiki] .wka-m.wait')", timeout=10000)
        updated_md = await pg.locator('.pane[data-tid=wiki] .wk-md').text_content()
        check('Fold into Wiki patches the Overview page with the branch conclusion',
              'previous term directly by counting replicas' in updated_md, updated_md)
        is_resolved = await pg.evaluate(f"() => document.querySelector('.pane[data-tid=\"{md_branch_tid}\"] .sdot.res') !== null")
        check('wiki_resolve_branch marks the folded branch resolved', is_resolved)

        # Undo restores previous snapshot, Redo flips back, and highlight -> Edit Wiki shows Review Bar + Compare diff + Keep
        await pg.locator('.pane[data-tid=wiki] .ph [data-wkact="undo"]').click()
        await soon(pg, "() => !(document.querySelector('.pane[data-tid=wiki] .wk-md')?.textContent || '').includes('previous term directly')")
        check('Undo restores the Wiki page to before the last edit', True)

        # 8b. Highlight a Markdown Wiki passage -> switch popover to Edit Wiki -> Review Bar (Compare / Undo / Redo / Keep)
        await pg.evaluate('''() => {
          const body = document.querySelector('.pane[data-tid=wiki] .wk-md');
          const w = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
          let n;
          while ((n = w.nextNode())) {
            const i = n.nodeValue.indexOf('agree on all preceding entries');
            if (i >= 0) {
              const r = document.createRange();
              r.setStart(n, i); r.setEnd(n, i + 'agree on all preceding entries'.length);
              const s = getSelection(); s.removeAllRanges(); s.addRange(r);
              break;
            }
          }
          document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        }''')
        await pg.locator('#pop.show').wait_for(timeout=4000)
        check('highlighting Wiki text shows Ask branch / Edit Wiki mode switch in popover',
              await pg.locator('#popMode [data-pmode="edit"]').is_visible())
        await pg.locator('#popMode [data-pmode="edit"]').click()
        check('switching popover to Edit Wiki updates quick chips to edit actions',
              'Clarify' in (await pg.locator('#popChips').text_content()))
        await pg.locator('#popIn').fill('Mention the induction guarantee via AppendEntries')
        await pg.locator('#popIn').press('Enter')
        await soon(pg, "() => (document.querySelector('.pane[data-tid=wiki] .wk-md')?.textContent || '').includes('proven by induction')", timeout=10000)
        await soon(pg, "() => !document.querySelector('.pane[data-tid=wiki] .wk-review').hidden", timeout=10000)
        check('Edit Wiki from highlight patches the exact passage and opens the Review Bar', True)

        # Compare shows inline diff (.wk-ins + .wk-del)
        await pg.locator('.pane[data-tid=wiki] .wk-review [data-wkact="diff"]').click()
        await soon(pg, "() => !!document.querySelector('.pane[data-tid=wiki] .wk-diff .wk-ins')")
        check('Compare toggle renders inline green additions and red removals',
              await pg.locator('.pane[data-tid=wiki] .wk-diff .wk-ins').count() >= 1
              and await pg.locator('.pane[data-tid=wiki] .wk-diff .wk-del').count() >= 1)
        await calm(pg)
        await pg.screenshot(path=OUT + '/wiki_diff.png')

        # Undo in Review Bar reverts live & reveals Redo; Redo restores the edited text; Keep dismisses the bar
        await pg.locator('.pane[data-tid=wiki] .wk-review [data-wkact="undo"]').click()
        await soon(pg, "() => (document.querySelector('.pane[data-tid=wiki] .wk-md')?.textContent || '').includes('agree on all preceding entries')")
        check('Undo in Review Bar flips live to the previous version and offers Redo',
              await pg.locator('.pane[data-tid=wiki] .wk-review [data-wkact="redo"]').is_visible())

        await pg.locator('.pane[data-tid=wiki] .wk-review [data-wkact="redo"]').click()
        await soon(pg, "() => (document.querySelector('.pane[data-tid=wiki] .wk-md')?.textContent || '').includes('proven by induction')")
        check('Redo flips live back to the edited version', True)

        await pg.locator('.pane[data-tid=wiki] .wk-review [data-wkact="keepreview"]').click()
        await soon(pg, "() => document.querySelector('.pane[data-tid=wiki] .wk-review').hidden")
        check('Keep dismisses the Review Bar while keeping the edited text',
              'proven by induction' in (await pg.locator('.pane[data-tid=wiki] .wk-md').text_content()))

        # 8c. Edit History (History -> Edits tab) records the highlight edit with page/quote link, Diff, and Restore
        check('Wiki editor shows clickable page+passage link and Diff/Restore footer on the edit turn',
              await pg.locator('.pane[data-tid=wiki] .wka-uloc').count() >= 1
              and await pg.locator('.pane[data-tid=wiki] .wka-efoot [data-wkeditdiff]').count() >= 1)
        await pg.locator('.pane[data-tid=wiki] [data-wkact="hist"]').click()
        await soon(pg, "() => !!document.querySelector('.pane[data-tid=wiki] [data-wkhtab=edits]')")
        await pg.locator('.pane[data-tid=wiki] [data-wkhtab="edits"]').click()
        await soon(pg, "() => document.querySelectorAll('.pane[data-tid=wiki] .wka-erow').length >= 1")
        check('History -> Edits tab lists the highlight edit with its quoted passage and Diff/Restore controls',
              'agree on all preceding entries' in (await pg.locator('.pane[data-tid=wiki] .wka-erow').first.text_content())
              and await pg.locator('.pane[data-tid=wiki] .wka-erow [data-wkeditdiff]').first.is_visible())
        # Clicking Diff on a historical edit reopens the inline diff cleanly
        await pg.locator('.pane[data-tid=wiki] .wka-erow [data-wkeditdiff]').first.click()
        await soon(pg, "() => !!document.querySelector('.pane[data-tid=wiki] .wk-diff .wk-ins')")
        check('clicking Diff on a historical edit opens its exact inline diff', True)
        # Clicking the page/quote link closes diff and jumps back to the edited page
        await pg.locator('.pane[data-tid=wiki] .wka-erow [data-wkeditgo]').first.click()
        await soon(pg, "() => !!document.querySelector('.pane[data-tid=wiki] .wk-md')")
        check('clicking the edit page/passage link jumps straight back to the edited page', True)
        # Close history panel cleanly
        await pg.locator('.pane[data-tid=wiki] [data-wkact="hist"]').click()

        # 9. New conversation reply triggers "Update · N new" badge on Wiki header
        await ta.fill('How does AppendEntries work?')
        await answered(pg, ta.press('Enter'))
        await soon(pg, "() => !document.querySelector('.pane[data-tid=wiki] .wk-upd').hidden")
        upd_txt = (await pg.locator('.pane[data-tid=wiki] .wk-upd').text_content()).strip()
        check('new replies in main show the Update · N new pill in the Wiki header',
              'Update' in upd_txt and 'new' in upd_txt, upd_txt)

        # 10. Sidebar Branches tree lists Wiki entry
        check('sidebar Branches tree includes a clickable Wiki row',
              await pg.locator('[data-mapwiki="1"]').is_visible())

        # 11. Full-screen Library view shows Wikis filter pill, Wikis section, and clickable Wiki · 2p badge
        # First verify Wiki pane zoom (pzoom), mobile width control (pwidth), and cross-page search magnifying glass
        await pg.locator('.pane[data-tid=wiki] .pzoom [data-act="zin"]').click()
        await soon(pg, "() => document.querySelector('.pane[data-tid=wiki] .pzl')?.textContent === '110%'")
        check('Wiki pane zoom (+ / − / %) works identically to thread and doc panes',
              await pg.locator('.pane[data-tid=wiki] .pwidth .pwl').count() == 1)
        await pg.locator('.pane[data-tid=wiki] .pzoom [data-act="zout"]').click()

        await pg.locator('.pane[data-tid=wiki] [data-wkact="search"]').click()
        await soon(pg, "() => !!document.querySelector('.pane[data-tid=wiki] #wkSearchIn')")
        await pg.locator('.pane[data-tid=wiki] #wkSearchIn').fill('Candidate')
        await soon(pg, "() => document.querySelectorAll('.pane[data-tid=wiki] .wk-shit').length >= 1")
        check('in-Wiki search finds matches across both Markdown and HTML pages',
              'State Machine Lab' in (await pg.locator('.pane[data-tid=wiki] .wk-sres').text_content()))
        await pg.locator('.pane[data-tid=wiki] .wk-shit', has_text='State Machine Lab').first.click()
        await soon(pg, "() => !!document.querySelector('.pane[data-tid=wiki] iframe.wiki-frame')")
        check('clicking a Wiki search result jumps directly to that page', True)
        await pg.locator('.pane[data-tid=wiki] [data-wkact="closesearch"]').click()
        await pg.locator('.pane[data-tid=wiki] .wk-tab[data-wktab="overview"]').click()
        await soon(pg, "() => !!document.querySelector('.pane[data-tid=wiki] .wk-md')")

        await pg.locator('#libraryBtn').click()
        await soon(pg, "() => !!document.querySelector('#libraryPage.show')")
        wiki_pill = pg.locator('#libTypes [data-ltype="wiki"]')
        check('Library view shows Wikis filter pill', await wiki_pill.is_visible())
        check('Library view shows a dedicated Wikis section in Grouped mode',
              await pg.locator('.lib-sec .lib-sech h2', has_text='Wikis').is_visible())
        wbadge = pg.locator('.lib-wbadge').first
        check('Library card shows clickable Wiki · 2p badge',
              await wbadge.is_visible() and 'Wiki · 2p' in (await wbadge.text_content()))
        await calm(pg)
        await pg.screenshot(path=OUT + '/wiki_library.png')

        # Filter to Wikis only
        await wiki_pill.click()
        await soon(pg, "() => document.querySelector('#libTypes [data-ltype=wiki].on') !== null")
        check('clicking Wikis filter pill displays conversations with Wikis',
              await pg.locator('.lib-card').count() == 1)

        # Close Wiki pane first (via Escape out of Library, then toggle) and verify clicking Wiki · 2p badge reopens it!
        await pg.keyboard.press('Escape')
        await soon(pg, "() => !document.querySelector('#libraryPage.show')")
        await pg.locator('#wikiB').click()
        await soon(pg, "() => !document.querySelector('.pane[data-tid=wiki]')")
        await pg.locator('#libraryBtn').click()
        await soon(pg, "() => !!document.querySelector('#libraryPage.show')")
        await pg.locator('.lib-wbadge').first.click()
        await soon(pg, "() => !document.querySelector('#libraryPage.show') && !!document.querySelector('.pane[data-tid=wiki]')")
        check('clicking Wiki · 2p badge in Library opens straight into the Wiki pane', True)

        # 12. Export .digress directly from the Wiki pane's ⋯ menu; importing remaps #ref= links and auto-opens Wiki
        await pane_menu(pg, 'wiki')
        await pg.locator('.pane[data-tid=wiki] [data-act="export"]').click()
        await soon(pg, "() => !!document.querySelector('#modal.show [name=xfmt][value=digress]')")
        await pg.locator('#modal.show [name=xfmt][value=digress]').check()
        check('Export dialog includes Wiki checkbox checked by default',
              await pg.locator('#xWiki').is_visible() and await pg.locator('#xWiki').is_checked())
        async with pg.expect_download() as dl_info:
            await pg.locator('#mOk').click()
        dl = await dl_info.value
        dl_path = OUT + '/wiki_export.digress'
        await dl.save_as(dl_path)

        # Import the .digress file via the hidden file input / importDigress and verify Wiki + remapped #ref= link!
        raw_bytes = open(dl_path, 'rb').read()
        import base64
        b64_data = base64.b64encode(raw_bytes).decode('ascii')
        prev_cid = await pg.evaluate("() => __digress.conv.id")
        await pg.evaluate('''(b64) => {
          const bin = atob(b64); const u8 = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
          const f = new File([u8], 'wiki_export.digress', { type: 'application/gzip' });
          const dt = new DataTransfer(); dt.items.add(f);
          document.body.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
        }''', b64_data)
        await soon(pg, f"() => __digress.conv.id !== {prev_cid!r} && !!document.querySelector('.pane[data-tid=wiki] .wk-tab')", timeout=10000)
        imp_tabs = await pg.locator('.pane[data-tid=wiki] .wk-tab').all_text_contents()
        check('importing a .digress file with a Wiki auto-opens the Wiki pane with all pages intact',
              len(imp_tabs) == 2 and 'Overview' in imp_tabs[0] and 'State Machine Lab' in imp_tabs[1], imp_tabs)
        await pg.locator('.pane[data-tid=wiki] a.wref').click()
        await soon(pg, "() => !!document.querySelector('.pane[data-tid=main] .msg.flash')")
        check('Wiki #ref= deep links are remapped on import and still jump to the right message', True)

        check('no uncaught page errors', errs == [], errs)
        await b.close()
    if fails:
        print('FAILED:', fails)
        sys.exit(1)

asyncio.run(main())
