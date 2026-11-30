"""Tests for sidebar branch sorting (By place / By time + ascending/descending)
and auto-stacking adjacent collapsed panes into a single compact rail.
Asserts and exits non-zero."""
import asyncio, json, sys
from playwright.async_api import async_playwright
from common import launch_args, goto_app, booted, soon, frames

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:300])
    if not ok: fails.append(name)

SEED = r"""
if (!sessionStorage.getItem('seeded')) {
  sessionStorage.setItem('seeded', '1');
  localStorage.setItem('fakesrv:convs/c_sort', JSON.stringify({
    id: 'c_sort', title: 'Sort & Stack', titleKept: true, created: 100, updated: 100, rev: 1,
    doc: { kind: 'text', name: 'paper.md', text: 'First passage.\n\n$$x^2$$\n\nFifth passage.' },
    threads: {
      main: { id: 'main', parent: null, title: 'Main', created: 100 },
      b_p5: { id: 'b_p5', parent: 'main', anchorMsg: 'DOC', anchorPage: 0, anchorRange: { s: 13, e: 18 }, anchorText: 'Fifth', title: 'Page 5 branch', colorIdx: 0, created: 200 },
      b_p1: { id: 'b_p1', parent: 'main', anchorMsg: 'DOC', anchorPage: 0, anchorRange: { s: 0, e: 5 }, anchorText: 'First', title: 'Page 1 branch', colorIdx: 1, created: 300 },
      b_p3: { id: 'b_p3', parent: 'main', anchorMsg: 'DOC', anchorPage: 0, anchorShot: {w: 80, h: 40}, anchorBox: {x: 0.3, w: 0.4, top: {index: 0, fraction: 1.02}, bottom: {index: 2, fraction: -0.02}}, title: 'Page 3 branch', colorIdx: 2, created: 400 },
    },
    order: { main: ['u1', 'a1'], b_p5: ['u2'], b_p1: ['u3'], b_p3: ['u4'] },
    msgs: {
      u1: { id: 'u1', thread: 'main', role: 'user', content: 'Overview', ts: 100 },
      a1: { id: 'a1', thread: 'main', role: 'assistant', content: 'Summary reply', ts: 101 },
      u2: { id: 'u2', thread: 'b_p5', role: 'user', content: 'Q5', ts: 200 },
      u3: { id: 'u3', thread: 'b_p1', role: 'user', content: 'Q1', ts: 300 },
      u4: { id: 'u4', thread: 'b_p3', role: 'user', content: 'Q3', ts: 400 },
    },
  }));
  localStorage.setItem('fakesrv:layout/c_sort', JSON.stringify({
    devices: { other: { at: 100, ui: { open: ['doc', 'main', 'b_p5', 'b_p1', 'b_p3'], collapsed: [], layout: 'cols', view: 'panes', sizes: {} } } },
  }));
}
"""


async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(headless=True, **launch_args())
        ctx = await b.new_context(viewport={'width': 1400, 'height': 850})
        pg = await ctx.new_page()
        await pg.add_init_script(SEED)
        await goto_app(pg)
        await booted(pg)
        await pg.wait_for_function("__digress.conv && __digress.conv.id === 'c_sort'")

        tree_ids = lambda: pg.evaluate("[...document.querySelectorAll('#tree .mnode[data-map]')].map(n => n.dataset.map)")

        await pg.locator('.docbody .text-snip').wait_for(state="attached")

        # --- 1. Sidebar branch sort & direction ---
        check('default sort is By place ascending with Main first',
              await pg.locator('#treeSort').inner_text() == 'By place'
              and await pg.locator('#treeDir').inner_text() == '↓ From start'
              and await tree_ids() == ['main', 'b_p1', 'b_p3', 'b_p5'],
              await tree_ids())

        # The old sorter passed the tree assertion while the page still numbered
        # footnotes by creation time. Use their rendered positions: the snip
        # overlay is appended at the end of the DOM regardless of its location.
        async def footnotes():
            return await pg.locator('.docbody sup.fn').evaluate_all("""els => els
                .sort((a,b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
                .map(el => [el.dataset.tid, el.textContent])""")
        expected = [['b_p1', '1'], ['b_p3', '2'], ['b_p5', '3']]
        check('footnotes increase down the document and agree with sidebar order',
              await footnotes() == expected and await tree_ids() == ['main', *[tid for tid, _ in expected]],
              await footnotes())

        await pg.locator('[data-brlist=doc]').click()
        pop_ids = await pg.locator('.brtop:not(.brmain) [data-map]').evaluate_all('els => els.map(el => el.dataset.map)')
        check('document header lists branches in the same order as the visible footnotes',
              pop_ids == [tid for tid, _ in expected], pop_ids)
        pop = pg.locator('.brpop')
        direction = pop.get_by_role('button', name='↓ From start')
        await direction.press('Enter')
        pop_order = await pop.locator('[data-map]').evaluate_all('els => els.map(el => el.dataset.map)')
        check('sorting inside the document list keeps it open and preserves keyboard focus',
              pop_order == ['main', 'b_p5', 'b_p3', 'b_p1']
              and await pop.get_by_role('button', name='↑ From end').evaluate('el => el === document.activeElement'))
        check('descending By place reverses document branches while keeping Main first',
              await pg.locator('#treeDir').inner_text() == '↑ From end'
              and await tree_ids() == ['main', 'b_p5', 'b_p3', 'b_p1'],
              await tree_ids())

        await pop.get_by_role('button', name='By place').click()
        check('the document list reorders by time in place',
              await pop.locator('[data-map]').evaluate_all('els => els.map(el => el.dataset.map)')
              == ['main', 'b_p3', 'b_p1', 'b_p5'])
        await pg.keyboard.press('Escape')
        check('switching to By time (descending) puts newest created branch first',
              await pg.locator('#treeDir').inner_text() == '↑ Newest first' and
              await pg.locator('#treeSort').inner_text() == 'By time'
              and await tree_ids() == ['main', 'b_p3', 'b_p1', 'b_p5'],
              await tree_ids())

        await pg.locator('#treeDir').click(); await frames(pg)
        check('By time ascending puts oldest created branch first',
              await pg.locator('#treeDir').inner_text() == '↓ Oldest first'
              and await tree_ids() == ['main', 'b_p5', 'b_p1', 'b_p3'],
              await tree_ids())

        check('sorting the sidebar by time keeps the document footnotes in reading order',
              await footnotes() == expected, await footnotes())

        # Reload verifies localStorage persistence
        await pg.reload()
        await booted(pg)
        await pg.wait_for_function("__digress.conv && __digress.conv.id === 'c_sort'")
        check('sort mode and direction persist across reload',
              await pg.locator('#treeSort').inner_text() == 'By time'
              and await pg.locator('#treeDir').inner_text() == '↓ Oldest first'
              and await tree_ids() == ['main', 'b_p5', 'b_p1', 'b_p3'],
              await tree_ids())

        await pg.locator('.pane[data-tid=doc] [data-act=close]').click()
        # --- 2. Auto-stacking adjacent collapsed rails ---
        # Collapse b_p5 only -> stays a single .pane.rail
        await pg.locator('.pane[data-tid="b_p5"] [data-act="collapse"]').click(); await frames(pg)
        check('one collapsed pane stays a single strip',
              await pg.locator('#panes > .pane.rail').count() == 1
              and await pg.locator('#panes > .rail-stack').count() == 0)

        # Collapse adjacent b_p1 -> merges into one .rail-stack of 2
        await pg.locator('.pane[data-tid="b_p1"] [data-act="collapse"]').click(); await frames(pg)
        stack = pg.locator('#panes > .rail-stack')
        check('two adjacent collapsed panes auto-stack into one compact rail',
              await pg.locator('#panes > .pane.rail').count() == 0
              and await stack.count() == 1
              and await stack.get_attribute('data-stack') == 'b_p5,b_p1'
              and '2 collapsed' in await stack.inner_text(),
              await stack.inner_text() if await stack.count() else 'no stack')

        # Click stack -> opens popover with origin subtitles and expandable detail preview; Esc closes it
        await stack.click(); await frames(pg)
        sub_txt = await pg.locator('.rspop .rsitem[data-rstid="b_p5"] .rssub').inner_text()
        check('clicking stacked rail opens popover with origin subtitle per row',
              await pg.locator('.rspop').is_visible()
              and await pg.locator('.rspop .rsrow').count() == 2
              and 'Document' in sub_txt and 'Fifth' in sub_txt,
              sub_txt)
        await pg.locator('.rspop [data-rsmore="b_p5"]').click(); await frames(pg)
        det_txt = await pg.locator('.rspop .rsitem[data-rstid="b_p5"] .rsdet').inner_text()
        check('row chevron expands origin and initial question preview without opening pane',
              await pg.locator('.rspop .rsitem[data-rstid="b_p5"] .rsdet').is_visible()
              and 'Q5' in det_txt and '1 question' in det_txt
              and await pg.locator('#panes > .rail-stack').count() == 1,
              det_txt)
        await pg.keyboard.press('Escape'); await frames(pg)
        check('Escape closes the stacked rail popover', await pg.locator('.rspop').count() == 0)

        # Reopen popover and expand just b_p5 -> b_p1 returns to a single strip
        await stack.click(); await frames(pg)
        await pg.locator('.rspop [data-rsexpand="b_p5"]').click(); await frames(pg)
        check('expanding one pane from the stack restores it and leaves the remaining one as a single strip',
              await pg.locator('#panes > .rail-stack').count() == 0
              and await pg.locator('#panes > .pane.rail[data-tid="b_p1"]').count() == 1
              and await pg.locator('#panes > .pane:not(.rail)[data-tid="b_p5"]').count() == 1)

        # Collapse others (Focus) on main -> b_p5, b_p1, b_p3 collapse into one stack of 3
        await pg.locator('.pane[data-tid="main"] [data-act="focus"]').click(); await frames(pg)
        check('Collapse others (Focus) stacks 3 adjacent collapsed panes into one rail',
              await stack.count() == 1
              and await stack.get_attribute('data-stack') == 'b_p5,b_p1,b_p3'
              and '3 collapsed' in await stack.inner_text())

        # Expand all from popover restores all panes
        await stack.click(); await frames(pg)
        await pg.locator('.rspop [data-unstack-all]').click(); await frames(pg)
        check('Expand all in stack popover expands every stacked pane',
              await pg.locator('#panes > .rail-stack').count() == 0
              and await pg.locator('#panes > .pane.rail').count() == 0
              and await pg.locator('#panes > .pane').count() == 4)

        await pg.locator('.pane[data-tid="main"] [data-act="focus"]').click()
        await stack.click()
        menu = pg.locator('.rspop')
        await menu.locator('[data-rsmore=b_p3]').click()
        await menu.locator('[data-rsclose=b_p1]').click()
        check('closing one row leaves the others and their open details in place',
              await menu.locator('.rsrow').count() == 2 and await menu.locator('.rsdet:visible').count() == 1
              and await stack.get_attribute('data-stack') == 'b_p5,b_p3')
        await menu.locator('[data-rsclose=b_p3]').press('Enter')
        check('the last single strip keeps its menu and receives keyboard focus on its close button',
              await menu.locator('.rsph span').inner_text() == '1 collapsed'
              and await pg.locator('.pane.rail[data-tid=b_p5]').count() == 1
              and await pg.evaluate("document.activeElement.dataset.rsclose === 'b_p5'"))
        await pg.keyboard.press('Enter')
        check('closing the final row dismisses the menu and preserves the closed threads',
              await menu.count() == 0 and await pg.evaluate("__digress.conv.ui.open.join() === 'main' && Object.keys(__digress.conv.threads).length === 4"))

        # Start another conversation layout with enough rows to put the middle offscreen.
        long_page = await b.new_page(viewport={'width': 1400, 'height': 850})
        await long_page.add_init_script(SEED + """
          const c=JSON.parse(localStorage.getItem('fakesrv:convs/c_sort'));
          const layout=JSON.parse(localStorage.getItem('fakesrv:layout/c_sort'));
          const ui=layout.devices.other.ui;
          ui.open=['main']; ui.collapsed=[];
          for(let i=0;i<40;i++){
            const id='row'+i;
            c.threads[id]={...c.threads.b_p1,id,title:'Branch '+i};
            c.order[id]=[]; ui.open.push(id); ui.collapsed.push(id);
          }
          localStorage.setItem('fakesrv:convs/c_sort', JSON.stringify(c));
          localStorage.setItem('fakesrv:layout/c_sort', JSON.stringify(layout));
        """)
        await goto_app(long_page); await booted(long_page)
        await long_page.locator('.rail-stack').click()
        menu = long_page.locator('.rspop')
        close = menu.locator('[data-rsclose=row20]')
        await close.evaluate("b=>b.scrollIntoView({block:'center'})")
        top = await menu.evaluate('el=>el.scrollTop')
        await close.click()
        check('closing a middle row keeps the long list at the same scroll position',
              top > 0 and abs(await menu.evaluate('el=>el.scrollTop') - top) <= 1)
        await long_page.locator('.pane[data-tid=main] .ph-title').click()
        check('clicking outside still dismisses the list after trimming', await menu.count() == 0)

        await b.close()
    if fails:
        print('FAILED:', fails)
        sys.exit(1)

if __name__ == '__main__':
    asyncio.run(main())
