"""End-to-end UI tests for promoting/moving Twitter clippings and updating/syncing hosted links."""
import asyncio
from urllib.parse import urlsplit
from playwright.async_api import async_playwright
import common
from common import launch_args, goto_app, booted, soon, pane_menu

# Tiny valid 1x1 PNG (base64) for clipped image testing
PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

SEED_CLIPS = f"""
localStorage.setItem('fakesrv:file/' + '1'.repeat(32), JSON.stringify({{type:'image/png',data:'{PNG_B64}'}}));
const tw = {{
  id:'c_tw', title:'Twitter clippings', titleKept:true, created:1000, updated:2000, rev:1, nextColor:4,
  threads:{{
    main:{{id:'main',title:'Main',colorIdx:0}},
    clip1:{{
      id:'clip1', parent:'main', anchorMsg:'CLIP',
      anchorTitle:'GRPO without critic',
      anchorUrl:'https://x.com/researcher/status/111111111',
      anchorText:'GRPO replaces the value critic with group-relative advantage normalization.',
      anchorImages:[{{asset:'1'.repeat(32),type:'image/png',w:1,h:1}}],
      title:'GRPO without critic', colorIdx:1, created:1100
    }},
    sub1:{{
      id:'sub1', parent:'clip1', anchorMsg:'m2', anchorText:'group-relative advantage',
      title:'Advantage variance', colorIdx:2, created:1200
    }},
    clip2:{{
      id:'clip2', parent:'main', anchorMsg:'CLIP',
      anchorTitle:'PPO vs GRPO scaling',
      anchorUrl:'https://x.com/researcher/status/222222222',
      anchorText:'PPO needs a critic model in memory; GRPO trades memory for larger rollout groups.',
      title:'PPO vs GRPO scaling', colorIdx:3, created:1300
    }},
  }},
  order:{{main:[], clip1:['m1','m2'], sub1:['m3','m4'], clip2:['m5','m6']}},
  msgs:{{
    m1:{{id:'m1',thread:'clip1',role:'user',content:'Explain GRPO simply.',ts:1110}},
    m2:{{id:'m2',thread:'clip1',role:'assistant',content:'GRPO computes group-relative advantage across rollouts.',ts:1120}},
    m3:{{id:'m3',thread:'sub1',role:'user',content:'Does variance explode?',ts:1210}},
    m4:{{id:'m4',thread:'sub1',role:'assistant',content:'Larger group sizes keep baseline variance low.',ts:1220}},
    m5:{{id:'m5',thread:'clip2',role:'user',content:'Why does memory drop?',ts:1310}},
    m6:{{id:'m6',thread:'clip2',role:'assistant',content:'No separate critic weights or optimizer states.',ts:1320}},
  }},
}};
localStorage.setItem('fakesrv:convs/c_tw', JSON.stringify(tw));
localStorage.setItem('fakesrv:layout/c_tw', JSON.stringify({{devices:{{d:{{ui:{{open:['main','clip1','clip2'],collapsed:[],sizes:{{}},layout:'cols',view:'panes'}},at:2000}}}}}}));
localStorage.setItem('fakesrv:cards/k_rl1', JSON.stringify({{
  id:'k_rl1', conv:'c_tw', convTitle:'Twitter clippings', thread:'clip1',
  at:{{thread:'clip1',msg:'m2'}}, where:'GRPO without critic', src:'',
  front:'What does GRPO remove compared to PPO?', back:'The learned value critic model.',
  status:'review', created:1150, due:Date.now()+86400000, fsrs:{{s:5,d:5}}, reviews:[{{g:3,at:1160}}]
}}));
localStorage.setItem('fakesrv:cards/k_rl2', JSON.stringify({{
  id:'k_rl2', conv:'c_tw', convTitle:'Twitter clippings', thread:'clip2',
  at:{{thread:'clip2',msg:'m6'}}, where:'PPO vs GRPO scaling', src:'',
  front:'Why does GRPO use less GPU memory?', back:'No critic network or critic optimizer states.',
  status:'review', created:1350, due:Date.now()+86400000, fsrs:{{s:7,d:4}}, reviews:[{{g:3,at:1360}}]
}}));
"""


async def main():
    common.APP_URL = 'https://digress.test/'
    viewer = 'https://viewer.example/'
    share_state = {'blobs': {}, 'seq': 0}

    async with async_playwright() as p:
        browser = await p.chromium.launch(**launch_args())
        sender = await browser.new_page()
        await sender.add_init_script(SEED_CLIPS + f"""
          window.fakeSharing = {{ viewerUrl: '{viewer}', publish: true }};
          window.copiedText = null;
          Object.defineProperty(navigator, 'clipboard', {{ value: {{ writeText: async t => {{ window.copiedText = t; }} }}, configurable: true }});
          window.__shareSeq = 0;
          window.__updateCount = 0;
          window.__uploaded = {{}};
          window.fakeShareUpload = async blob => {{
            const id = (++window.__shareSeq).toString(16).padStart(32, 'a');
            window.__uploaded[id] = Array.from(new Uint8Array(await blob.arrayBuffer()));
            return {{ id, expires: Date.now() + 30 * 86400000 }};
          }};
          window.fakeShareUpdate = async (blob, id) => {{
            window.__uploaded[id] = Array.from(new Uint8Array(await blob.arrayBuffer()));
            window.__updateCount++;
            return {{ id, expires: Date.now() + 30 * 86400000 }};
          }};
        """)
        await goto_app(sender)
        await booted(sender)
        await soon(sender, "__digress.conv?.id === 'c_tw' && !!document.querySelector('.pane[data-tid=clip1]')")

        # 1. Share clip1 as a branch hosted link FIRST (to test provenance after promoting & deleting).
        await pane_menu(sender, 'clip1')
        await sender.locator('.pane[data-tid=clip1] [data-act=export]').click()
        await sender.locator('[value=hosted][name=xfmt]').check()
        await soon(sender, "!document.querySelector('#mOk').disabled")
        await sender.locator('#mOk').click()
        branch_share_url = await sender.locator('#hostedUrl').input_value()
        branch_share_id = urlsplit(branch_share_url).fragment.split('=')[1].split('.')[0]
        await sender.locator('#mCancel').click()

        # 2. Promote clip1 to a new conversation ("RL Deep Dive") as Document + main thread, marking original resolved.
        await pane_menu(sender, 'clip1')
        await sender.locator('.pane[data-tid=clip1] [data-act=promote]').click()
        await sender.locator('#pmTitle').fill('RL Deep Dive')
        assert await sender.locator('#pmClipDoc').is_checked()
        assert await sender.locator('[name=pmOrig][value=resolve]').count() == 0
        await sender.locator('[name=pmOrig][value=keep]').check()
        await sender.locator('#mOk').click()
        await soon(sender, "__digress.conv?.title === 'RL Deep Dive' && !!__digress.conv.doc")

        rl_id = await sender.evaluate('__digress.conv.id')
        # Document + main thread should be open, clipped image rendered inside .aimg, sub-branch reparented under main!
        await soon(sender, "!!document.querySelector('.pane[data-tid=doc] .aimg img[src]')")
        assert await sender.evaluate("""()=>{
          const c = __digress.conv;
          return c.order.main.length === 2
            && c.threads.sub1?.parent === 'main'
            && c.originShares?.includes('%s')
            && [...__digress.cards.values()].some(k => k.conv === c.id && k.status === 'inbox' && k.front.includes('GRPO'));
        }""" % branch_share_id)

        # Attach a Wiki page to "RL Deep Dive" so moving clip2 into it tests the Wiki workflow!
        await sender.evaluate("""async ()=>{
          const c = __digress.conv;
          c.wiki = {
            pages: { overview: { id:'overview', title:'RL Overview', kind:'md', content:'# RL Overview\\n\\nGRPO removes the critic.', updated: Date.now() } },
            order: ['overview'], done: { main: c.order.main[1] }, updated: Date.now()
          };
          localStorage.setItem('fakesrv:convs/' + c.id, JSON.stringify({ ...c, ui: undefined }));
          await __digress.refresh();
        }""")
        await soon(sender, "__digress.conv?.wiki?.pages?.overview != null")

        # Verify provenance prompt in Export -> Hosted link on the promoted conversation!
        await sender.locator('#convMore').click()
        await sender.locator('#convMenu.open [data-act=export]').click()
        await sender.locator('[value=hosted][name=xfmt]').check()
        await soon(sender, "document.querySelector('#xHostedMode') && !document.querySelector('#mOk').disabled")
        assert 'A branch here was originally shared' in await sender.locator('#xHostedBox').inner_text()
        assert await sender.locator('#xHostedMode').input_value() == 'new'
        assert await sender.locator(f'#xHostedMode option[value="{branch_share_id}"]').count() == 1
        await sender.locator('#mCancel').click()

        # 3. Go back to Twitter clippings: verify clip1 is kept, then move clip2 into "RL Deep Dive" and remove original!
        await sender.locator('.citem', has_text='Twitter clippings').click()
        await soon(sender, "__digress.conv?.id === 'c_tw'")
        assert await sender.evaluate("!!__digress.conv.threads.clip1")
        await pane_menu(sender, 'clip2')
        await sender.locator('.pane[data-tid=clip2] [data-act=promote]').click()
        await sender.locator('[name=pmDest][value=existing]').check()
        await sender.locator('#pmTarget').select_option(rl_id)
        assert 'Wiki' in await sender.locator('#pmAnchorNote').inner_text()
        await sender.locator('[name=pmOrig][value=remove]').check()
        assert 'keeping your review history' in await sender.locator('#pmCardsBox').inner_text()
        await sender.locator('#mOk').click()
        await soon(sender, f"__digress.conv?.id === '{rl_id}' && Object.values(__digress.conv.threads).some(t => t.anchorMsg === 'CLIP' && t.title === 'PPO vs GRPO scaling')")

        # Verify clip2 was removed from Twitter clippings, its card moved with review history intact, and grafted pane opened!
        assert await sender.evaluate(f"""()=>{{
          const tw = JSON.parse(localStorage.getItem('fakesrv:convs/c_tw'));
          const rl = __digress.conv;
          const grafted = Object.values(rl.threads).find(t => t.anchorMsg === 'CLIP' && t.title === 'PPO vs GRPO scaling');
          const movedCard = __digress.cards.get('k_rl2');
          return !tw.threads.clip2
            && !!grafted
            && !!document.querySelector('.pane[data-tid="' + grafted.id + '"]')
            && !rl.wiki.done[grafted.id]
            && movedCard?.conv === '{rl_id}' && movedCard?.status === 'review' && movedCard?.reviews?.length === 1;
        }}""")

        # 4. Create a new hosted link for "RL Deep Dive" (v1) including document, Wiki, and flashcards.
        await sender.locator('#convMore').click()
        await sender.locator('#convMenu.open [data-act=export]').click()
        await sender.locator('[value=hosted][name=xfmt]').check()
        await sender.locator('#xLDoc').check()
        await sender.locator('#xLCards').check()
        await soon(sender, "!document.querySelector('#mOk').disabled && document.querySelector('#xLSize').textContent.includes('Wiki')")
        await sender.locator('#mOk').click()
        rl_url = await sender.locator('#hostedUrl').input_value()
        rl_frag = urlsplit(rl_url).fragment
        rl_share_id = rl_frag.split('=')[1].split('.')[0]
        v1_bytes = bytes(await sender.evaluate(f"window.__uploaded['{rl_share_id}']"))
        await sender.locator('#mCancel').click()
        share_state['blobs'][rl_share_id] = v1_bytes

        # 5. Recipient opens the hosted link (v1) on the viewer origin.
        common.APP_URL = viewer
        recipient = await browser.new_page()
        await recipient.add_init_script("""
          window.fakeSharing = { viewerUrl: '%s', publish: false };
        """ % viewer)
        share_path = viewer + 'shares/' + rl_share_id
        await recipient.route(share_path, lambda r: r.fulfill(
            body=share_state['blobs'][rl_share_id],
            content_type='application/octet-stream',
            headers={'X-Share-Expires': '2000000000000', 'X-Share-Updated': '1700000000000'},
        ))
        await goto_app(recipient)
        await booted(recipient)
        await recipient.evaluate('h => location.hash = h', rl_frag)
        await recipient.get_by_text('Open shared conversation?', exact=True).wait_for()
        assert 'Wiki page' in await recipient.locator('#mBody').inner_text()
        await recipient.locator('#mOk').click()
        await soon(recipient, "__digress.conv?.title === 'RL Deep Dive' && Object.keys(__digress.conv.msgs).length === 6")
        rec_conv_id = await recipient.evaluate('__digress.conv.id')
        rec_cards_v1 = await recipient.evaluate('[...__digress.cards.values()].filter(k => k.conv === __digress.conv.id).length')
        assert rec_cards_v1 == 2

        # Manual "Check for updates" should appear in the conversation menu and report "Already up to date."
        await recipient.locator('#convMore').click()
        chk = recipient.locator('#convMenu.open [data-act=checkupdate]')
        assert await chk.is_visible()
        await chk.click()
        await recipient.get_by_text('Already up to date.', exact=True).wait_for()

        # 6. Sender adds a new reply + updates Wiki + adds a 3rd card, then updates the EXISTING link!
        await sender.evaluate("""async ()=>{
          const c = __digress.conv;
          c.msgs.m_v2 = { id:'m_v2', thread:'main', role:'user', content:'How does KL beta work in GRPO?', ts:3000 };
          c.order.main.push('m_v2');
          c.wiki.pages.overview.content = '# RL Overview\\n\\nGRPO removes the critic and uses KL regularization.';
          c.wiki.pages.ppo = { id:'ppo', title:'PPO Comparison', kind:'md', content:'PPO keeps a critic.', updated:3000 };
          c.wiki.order = ['overview', 'ppo'];
          localStorage.setItem('fakesrv:convs/' + c.id, JSON.stringify({ ...c, ui: undefined }));
          const k3 = {
            id:'k_rl3', conv:c.id, convTitle:c.title, thread:'main', at:{thread:'main',msg:'m_v2'},
            where:'Main', src:'', front:'What stabilizes GRPO policy updates?', back:'KL divergence penalty.',
            status:'inbox', created:3000, due:null, fsrs:null, reviews:[]
          };
          localStorage.setItem('fakesrv:cards/k_rl3', JSON.stringify(k3));
          __digress.cards.set('k_rl3', k3);
          await __digress.refresh();
        }""")
        await sender.locator('#convMore').click()
        await sender.locator('#convMenu.open [data-act=export]').click()
        await sender.locator('[value=hosted][name=xfmt]').check()
        await soon(sender, f"document.querySelector('#xHostedMode')?.value === '{rl_share_id}' && !document.querySelector('#mOk').disabled")
        assert await sender.locator('#mOk').inner_text() == 'Update hosted link'
        await sender.locator('#mOk').click()
        updated_url = await sender.locator('#hostedUrl').input_value()
        assert updated_url == rl_url  # exact same URL!
        v2_bytes = bytes(await sender.evaluate(f"window.__uploaded['{rl_share_id}']"))
        assert v2_bytes[:12] != v1_bytes[:12]  # fresh IV!
        share_state['blobs'][rl_share_id] = v2_bytes
        await sender.locator('#mCancel').click()

        # 7. Recipient clicks "Check for updates" (no local edits yet) -> Clean update + deduped cards!
        await recipient.locator('#convMore').click()
        await recipient.locator('#convMenu.open [data-act=checkupdate]').click()
        await recipient.get_by_text('Update available', exact=True).wait_for()
        await recipient.locator('#mOk').click()
        await soon(recipient, "Object.keys(__digress.conv.msgs).length === 7 && !!__digress.conv.wiki.pages.ppo")
        assert await recipient.evaluate('__digress.conv.id') == rec_conv_id
        # Cards: 2 original + 1 newly added = 3 (no duplicates!)
        await soon(recipient, "[...__digress.cards.values()].filter(k => k.conv === __digress.conv.id).length === 3")

        # 8. Recipient makes a LOCAL edit (adds their own branch), while sender pushes v3!
        await recipient.evaluate("""async ()=>{
          const c = __digress.conv;
          const anchor = c.order.main[1];
          c.threads.t_mine = { id:'t_mine', parent:'main', anchorMsg:anchor, anchorText:'advantage', title:'My local branch', colorIdx:4, created:4000 };
          c.order.t_mine = ['m_mine1'];
          c.msgs.m_mine1 = { id:'m_mine1', thread:'t_mine', role:'user', content:'My own side note on advantage', ts:4000 };
          localStorage.setItem('fakesrv:convs/' + c.id, JSON.stringify({ ...c, ui: undefined }));
          await __digress.refresh();
        }""")
        await soon(recipient, "!!__digress.conv.threads.t_mine")

        # Sender adds v3 reply and updates via Manage shared links -> Update!
        await sender.evaluate("""async ()=>{
          const c = __digress.conv;
          c.msgs.m_v3 = { id:'m_v3', thread:'main', role:'assistant', content:'KL beta penalizes drift from the reference policy.', ts:5000 };
          c.order.main.push('m_v3');
          localStorage.setItem('fakesrv:convs/' + c.id, JSON.stringify({ ...c, ui: undefined }));
          await __digress.refresh();
        }""")
        await sender.locator('#settingsBtn').click()
        await sender.locator('#settingsPage.show').wait_for()
        await sender.locator('#sharedLinks').click()
        rl_entry = sender.locator('.share-entry', has_text='RL Deep Dive')
        await rl_entry.get_by_role('button', name='Update').click()
        await soon(sender, "window.__updateCount === 2")
        v3_bytes = bytes(await sender.evaluate(f"window.__uploaded['{rl_share_id}']"))
        assert v3_bytes[:12] != v2_bytes[:12]
        share_state['blobs'][rl_share_id] = v3_bytes
        await sender.locator('#mOk').click()

        # Recipient clicks "Check for updates" -> sees local changes + Merge updates!
        await recipient.locator('#convMore').click()
        await recipient.locator('#convMenu.open [data-act=checkupdate]').click()
        await recipient.get_by_text('Update available (local changes)', exact=True).wait_for()
        assert await recipient.locator('[name=upAct][value=merge]').is_checked()
        await recipient.locator('#mOk').click()
        await soon(recipient, "!!__digress.conv.threads.t_mine && Object.values(__digress.conv.msgs).some(m => m.content.includes('penalizes drift'))")

        # 9. Verify recipient can also reopen the link URL directly when already up to date!
        await recipient.evaluate('h => location.hash = h', rl_frag)
        await recipient.get_by_text('Already imported', exact=True).wait_for()
        await recipient.get_by_role('button', name='Open existing copy').click()

        # 10. Real conflict fallback: both recipient and sender edit the same Wiki page differently
        # -> auto-merge reports unavailable and defaults to Open as a separate copy!
        await recipient.evaluate("""async ()=>{
          const c = __digress.conv;
          c.wiki.pages.overview.content = '# RL Overview\\n\\nRecipient local rewrite of overview.';
          localStorage.setItem('fakesrv:convs/' + c.id, JSON.stringify({ ...c, ui: undefined }));
          await __digress.refresh();
        }""")
        await sender.evaluate("""async ()=>{
          const c = __digress.conv;
          c.wiki.pages.overview.content = '# RL Overview\\n\\nAuthor completely different v4 rewrite.';
          localStorage.setItem('fakesrv:convs/' + c.id, JSON.stringify({ ...c, ui: undefined }));
          await __digress.refresh();
        }""")
        await sender.locator('#sharedLinks').click()
        rl_entry2 = sender.locator('.share-entry', has_text='RL Deep Dive')
        await rl_entry2.get_by_role('button', name='Update').click()
        await soon(sender, "window.__updateCount === 3")
        share_state['blobs'][rl_share_id] = bytes(await sender.evaluate(f"window.__uploaded['{rl_share_id}']"))

        await recipient.locator('#convMore').click()
        await recipient.locator('#convMenu.open [data-act=checkupdate]').click()
        await recipient.get_by_text('Update available (local changes)', exact=True).wait_for()
        assert 'Automatic merge' in await recipient.locator('#mBody').inner_text()
        assert await recipient.locator('[name=upAct][value=separate]').is_checked()
        await recipient.locator('#mOk').click()
        await soon(recipient, "__digress.conv?.title === 'RL Deep Dive (updated)' && __digress.convList.length === 2")
        # Original recipient copy with local branch and Wiki edit is completely preserved!
        assert await recipient.evaluate(f"!!JSON.parse(localStorage.getItem('fakesrv:convs/{rec_conv_id}')).threads.t_mine")

        await browser.close()


if __name__ == '__main__':
    try:
        asyncio.run(main())
    finally:
        common.APP_URL = 'http://digress.test/'
