"""End-to-end tests for unified [quote "…"] citations, X/Twitter clip-to-doc formatting & images,
and Extract-to-document promotion from both CLIP branches and pasted user messages:
  1. ingestClip(mode='doc') preserves images inline under their owning tweet section, renders
     per-tweet ## headings, omits misleading article "not loaded" bars, and advertises view_page.
  2. In a CLIP branch, origin cards render Markdown (not raw **asterisks**), [quote "…"] renders
     as [clip] with hover metadata, and clicking auto-expands the origin card and highlights inside it.
  3. Promoting that CLIP branch to a Document conversation makes existing [quote "…"] pills
     automatically resolve to [§ N] and highlight inside .docbody without regenerating.
  4. In a normal chat, [quote "…"] citing a long user message displays as [you], highlights inside
     .msg.user .body, and Extract to document supports both fresh doc-only (Keep existing replies
     unchecked) and keeping replies with an explicit First question (leaving First question empty
     when ambiguous) while carrying pasted images into doc.images and upgrading [quote] to doc jumps.
  5. Promoting a non-CLIP branch with "Extract first message into a Document pane" auto-fills
     First question only when structurally unmistakable (clear blockquote + short question).
Asserts and exits non-zero."""
import asyncio, sys
from playwright.async_api import async_playwright
from common import launch_args, goto_app, booted, soon, frames, settle, pane_menu, answered

PNG_1X1_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
PNG_DATA_URL = 'data:image/png;base64,' + PNG_1X1_B64

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:350])
    if not ok:
        fails.append(name)

FAKE_LLM = r"""
window.__lastSys = '';
window.fakeTools = true;
window.fakeLLM = {
  use: async (name) => name === 'sample' ? async (messages, opts) => {
    const firstTxt = typeof messages[0]?.content === 'string' ? messages[0].content : '';
    window.__lastSys = firstTxt;
    const last = messages[messages.length - 1];
    const txt = typeof last.content === 'string'
      ? last.content
      : last.content.filter(p => p.type === 'text').map(p => p.text).join(' ');
    let reply = 'Default reply.';
    if (txt.includes('EXPLAIN_CLIP')) {
      reply = 'The first tweet talks about the cathedral [quote "autonomously designed and built a second cathedral"], while the second explains the architecture [quote "convolutional blocks are extremely efficient for video"].';
    } else if (txt.includes('EXPLAIN_USER_PASTE')) {
      reply = 'The key claim in your pasted note is [quote "semantic compression of continuous video frames every fifty milliseconds"] which constrains latency.';
    } else if (txt.includes('CHECK_DOC_SYS')) {
      reply = 'Saw the document with [part 1 "convolutional blocks are extremely efficient for video"].';
    }
    if (opts && opts.onToken) opts.onToken(reply);
    return { text: reply };
  } : null
};
"""


async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())
        pg = await b.new_page(viewport={'width': 1360, 'height': 860})
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.add_init_script(FAKE_LLM)
        await goto_app(pg)
        await booted(pg)

        # 1. ingestClip(mode='doc') on an X thread keeps images inline per tweet, upgrades legacy formatting,
        # hides misleading article bars when all images are loaded, and advertises view_page in docPreamble.
        tweet_text = (
            '**Alice Researcher** (@alice)\n\n'
            'Intro paragraph.\n- Bullet one\n- Bullet two\n\n'
            'By 2030 robots will have autonomously designed and built a second cathedral from scratch.\n\n'
            '> **Bot Demo** (@botdemo): Gen 3 demo\n> Fully autonomous camera control\n\n'
            '---\n\n'
            '**Bob Engineer** (@bob)\n\n'
            'Convolutional blocks are extremely efficient for video compression at low latency.\n'
            'Followed by small dense transformers.'
        )
        await pg.evaluate("""async ({ text, img }) => {
          await __digress.ingestClip({
            mode: 'doc',
            title: '@bob thread (2 tweets)',
            url: 'https://x.com/bob/status/1234567890',
            text,
            images: [{ data: img, type: 'image/png', tweetIdx: 0, inQuote: true }],
          });
        }""", {'text': tweet_text, 'img': PNG_DATA_URL})
        await soon(pg, "() => !!document.querySelector('.docpane .docbody .aimg.loaded img[src]')")
        doc_check = await pg.evaluate("""() => {
          const body = document.querySelector('.docpane .docbody');
          const h2s = [...body.querySelectorAll('h2')].map(h => h.textContent.trim());
          const imgEl = body.querySelector('.aimg.loaded img[src]');
          const bobH2 = [...body.querySelectorAll('h2')].find(h => h.textContent.includes('Bob'));
          const imgBeforeBob = !!(imgEl && bobH2 && (imgEl.compareDocumentPosition(bobH2) & Node.DOCUMENT_POSITION_FOLLOWING));
          const hasUl = body.querySelectorAll('ul li').length === 2;
          const hasAbar = !!document.querySelector('.docpane .abar');
          return { h2s, imgBeforeBob, hasUl, hasAbar, docImages: Object.keys(__digress.conv.doc.images || {}).length };
        }""")
        check('ingestClip(mode=doc) renders tweet ## headings, lists, and inline per-tweet image without .abar',
              doc_check['h2s'] == ['Alice Researcher (@alice)', 'Bob Engineer (@bob)']
              and doc_check['imgBeforeBob']
              and doc_check['hasUl']
              and not doc_check['hasAbar']
              and doc_check['docImages'] == 1,
              doc_check)

        # Verify docPreamble advertises view_page when conv.doc.images exists (even without conv.doc.article),
        # and runDocTool('view_page', {page: 1}) returns the stored clipped image bytes!
        await pg.locator('.pane[data-tid="main"] textarea').fill('CHECK_DOC_SYS')
        await answered(pg, pg.locator('.pane[data-tid="main"] textarea').press('Enter'))
        sys_txt = await pg.evaluate('window.__lastSys || ""')
        check('docPreamble tells the model to call view_page when a non-article doc has doc.images',
              'call view_page' in sys_txt and '[Image: Quoted post image 1]' in sys_txt, sys_txt[-600:])
        vp_res = await pg.evaluate("() => __digress.runDocTool('view_page', { page: 1 }, [], __digress.conv.id)")
        check('view_page returns the stored clipped image on a non-article clipped doc',
              isinstance(vp_res, dict) and any(p.get('type') == 'image' for p in (vp_res.get('parts') or [])), vp_res)

        # 2. CLIP branch: Markdown origin card, [quote "…"] -> [clip], auto-expand + highlight,
        # and Promote -> Document seamlessly upgrades the same [quote "…"] pills to [§ N] doc jumps!
        clip_res = await pg.evaluate("""async ({ text, img }) => {
          return await __digress.ingestClip({
            mode: 'branch',
            convTitle: 'Twitter clippings',
            title: '@bob thread (2 tweets)',
            url: 'https://x.com/bob/status/1234567890',
            text: text + '\\n\\n' + 'Extra filler sentence to ensure the clipped card starts clamped. '.repeat(25),
            images: [{ data: img, type: 'image/png', tweetIdx: 0, inQuote: true }],
          });
        }""", {'text': tweet_text, 'img': PNG_DATA_URL})
        clip_tid = clip_res['threadId']
        await soon(pg, f"() => !!document.querySelector('.pane[data-tid=\"{clip_tid}\"] .origin .oq.oq-md h2') && !!document.querySelector('.pane[data-tid=\"{clip_tid}\"] .origin .oexp')")
        orig_md = await pg.evaluate(f"""() => {{
          const oq = document.querySelector('.pane[data-tid="{clip_tid}"] .origin .oq');
          return {{
            h2Count: oq.querySelectorAll('h2').length,
            hasRawStars: oq.textContent.includes('**Alice'),
            hasShowFull: !!document.querySelector('.pane[data-tid="{clip_tid}"] .origin .oexp'),
          }};
        }}""")
        check('CLIP origin card renders Markdown headings instead of raw asterisks',
              orig_md['h2Count'] == 2 and not orig_md['hasRawStars'] and orig_md['hasShowFull'], orig_md)

        await pg.locator(f'.pane[data-tid="{clip_tid}"] textarea').fill('EXPLAIN_CLIP')
        await pg.locator(f'.pane[data-tid="{clip_tid}"] textarea').press('Enter')
        await soon(pg, f"() => document.querySelectorAll('.pane[data-tid=\"{clip_tid}\"] .msg.assistant a.pref[data-earlier]').length === 2")
        clip_links = await pg.evaluate(f"""() => [...document.querySelectorAll('.pane[data-tid="{clip_tid}"] .msg.assistant a.pref[data-earlier]')].map(a => ({{
          text: a.textContent, label: a.dataset.label || '', qsrc: a.dataset.qsrc || '', cite: a.dataset.cite || ''
        }}))""")
        check('[quote "…"] inside a CLIP branch labels as [clip] while keeping DOM text [quote]',
              len(clip_links) == 2
              and all(x['text'] == '[quote]' and x['label'] == 'clip' and x['qsrc'] == 'clip' for x in clip_links),
              clip_links)

        # Hover shows Clipped · title + source URL
        await pg.locator(f'.pane[data-tid="{clip_tid}"] .msg.assistant a.pref[data-earlier]').nth(1).hover()
        await soon(pg, "() => document.querySelector('#citepop.show')")
        clip_pop = await pg.evaluate("() => ({ loc: document.querySelector('#citepop .cp-loc')?.textContent || '', href: document.querySelector('#citepop a.cp-ext')?.getAttribute('href') || '' })")
        check('[clip] hover card shows clipped title and source link',
              clip_pop['loc'].startswith('Clipped ·') and clip_pop['href'] == 'https://x.com/bob/status/1234567890', clip_pop)
        await pg.keyboard.press('Escape'); await frames(pg)

        # Clicking the second [clip] link auto-expands .origin and highlights inside .origin .oq
        await pg.locator(f'.pane[data-tid="{clip_tid}"] .msg.assistant a.pref[data-earlier]').nth(1).click()
        await soon(pg, f"() => document.querySelector('.pane[data-tid=\"{clip_tid}\"] .origin.exp') && CSS.highlights.has('digress-hit')")
        hit_txt = await pg.evaluate("() => [...(CSS.highlights.get('digress-hit') || [])].map(r => r.toString()).join('')")
        check('clicking [clip] auto-expands clipped origin card and highlights the exact quote',
              'convolutional blocks' in hit_txt.lower(), hit_txt)
        await pg.keyboard.press('Escape'); await frames(pg)

        # 3. Promote that CLIP branch to a Document conversation -> same [quote] pills now resolve to [§ 1] and [§ 2] and jump into .docbody!
        await pane_menu(pg, clip_tid)
        await pg.locator(f'.pane[data-tid="{clip_tid}"] [data-act="promote"]').click()
        await pg.locator('#pmTitle').fill('Promoted Robot Thread')
        await pg.locator('#mOk').click()
        await soon(pg, "() => __digress.conv?.title === 'Promoted Robot Thread' && !!document.querySelector('.docpane .docbody .aimg.loaded img[src]')")
        await soon(pg, "() => [...document.querySelectorAll('.pane[data-tid=\"main\"] .msg.assistant a.pref[data-earlier]')].every(a => a.dataset.qsrc === 'doc')")
        prom_links = await pg.evaluate("""() => [...document.querySelectorAll('.pane[data-tid="main"] .msg.assistant a.pref[data-earlier]')].map(a => ({
          text: a.textContent, label: a.dataset.label || '', qsrc: a.dataset.qsrc || ''
        }))""")
        check('promoting CLIP branch automatically resolves existing [quote] pills to [§ 1] and [§ 2] without mutating text',
              prom_links == [
                  {'text': '[quote]', 'label': '§ 1', 'qsrc': 'doc'},
                  {'text': '[quote]', 'label': '§ 2', 'qsrc': 'doc'},
              ],
              prom_links)
        await pg.locator('.pane[data-tid="main"] .msg.assistant a.pref[data-earlier]').nth(1).click()
        await soon(pg, "() => CSS.highlights.has('digress-hit')")
        in_doc = await pg.evaluate("() => [...(CSS.highlights.get('digress-hit') || [])].some(r => !!r.startContainer.parentElement?.closest('.docbody'))")
        check('clicking promoted [quote] pill highlights directly inside .docbody', in_doc)
        await pg.keyboard.press('Escape'); await frames(pg)

        # 4. Long pasted USER message -> [quote] renders as [you], highlights inside .msg.user .body,
        # and Extract to document handles both fresh doc-only and keeping replies with explicit First question.
        await pg.locator('#newConv').click(); await frames(pg)
        pasted_user_msg = (
            'EXPLAIN_USER_PASTE\n\n'
            'Here is a long pasted excerpt from an engineering note about real-time robotics control. '
            'The hardest engineering bottleneck is semantic compression of continuous video frames every fifty milliseconds '
            'to drive high-degree-of-freedom actuators without blowing the onboard power budget.'
        )
        await pg.locator('.pane[data-tid="main"] textarea').fill(pasted_user_msg)
        await pg.locator('.pane[data-tid="main"] textarea').press('Enter')
        await soon(pg, "() => document.querySelectorAll('.pane[data-tid=\"main\"] .msg.assistant a.pref[data-earlier]').length === 1")
        user_cite = await pg.evaluate("""() => {
          const a = document.querySelector('.pane[data-tid="main"] .msg.assistant a.pref[data-earlier]');
          return { text: a.textContent, label: a.dataset.label || '', qsrc: a.dataset.qsrc || '' };
        }""")
        check('[quote "…"] citing a pasted user message displays as [you]',
              user_cite == {'text': '[quote]', 'label': 'you', 'qsrc': 'user'}, user_cite)
        await pg.locator('.pane[data-tid="main"] .msg.assistant a.pref[data-earlier]').hover()
        await soon(pg, "() => document.querySelector('#citepop.show')")
        u_loc = await pg.evaluate("document.querySelector('#citepop .cp-loc')?.textContent || ''")
        check('[you] hover card says Your message', u_loc == 'Your message', u_loc)
        await pg.keyboard.press('Escape'); await frames(pg)
        await pg.locator('.pane[data-tid="main"] .msg.assistant a.pref[data-earlier]').click()
        await soon(pg, "() => CSS.highlights.has('digress-hit')")
        in_user = await pg.evaluate("() => [...(CSS.highlights.get('digress-hit') || [])].some(r => !!r.startContainer.parentElement?.closest('.msg.user .body'))")
        check('clicking [you] highlights the exact phrase inside .msg.user .body', in_user)
        await pg.keyboard.press('Escape'); await frames(pg)

        # Open Extract to document from the long user message's .uact button
        orig_chat_id = await pg.evaluate('__digress.conv.id')
        await pg.locator('.pane[data-tid="main"] .msg.user [data-act="extractdoc"]').click(force=True)
        await soon(pg, "() => !!document.querySelector('#exDocText')")
        modal_state = await pg.evaluate("""() => ({
          firstQ: document.querySelector('#exFirstQ')?.value || '',
          keepChecked: !!document.querySelector('#exKeepReplies')?.checked,
          okDisabled: !!document.querySelector('#mOk')?.disabled,
        })""")
        check('Extract modal leaves First question empty when ambiguous and disables submit while Keep replies is checked',
              modal_state['firstQ'] == '' and modal_state['keepChecked'] and modal_state['okDisabled'], modal_state)

        # Uncheck Keep existing replies -> First question hides, submit enables -> creates fresh document-only conv!
        await pg.locator('#exKeepReplies').uncheck()
        await frames(pg)
        check('unchecking Keep existing replies hides First question and enables submit',
              await pg.locator('#exFirstQWrap').is_hidden() and not await pg.locator('#mOk').is_disabled())
        await pg.locator('#exTitle').fill('Fresh Robotics Doc')
        await pg.locator('#mOk').click()
        await soon(pg, "() => __digress.conv?.title === 'Fresh Robotics Doc' && !!document.querySelector('.docpane .docbody')")
        fresh_check = await pg.evaluate("() => ({ mainLen: __digress.conv.order.main.length, hasText: (document.querySelector('.docbody')?.textContent || '').includes('semantic compression') })")
        check('fresh Extract to document creates empty-main document conversation',
              fresh_check['mainLen'] == 0 and fresh_check['hasText'], fresh_check)

        # Go back to original chat, open Extract via #convMenu, fill First question, and keep replies!
        await pg.locator(f'.citem[data-conv="{orig_chat_id}"]').click()
        await soon(pg, f"() => __digress.conv?.id === '{orig_chat_id}'")
        await pg.locator('#convMore').click()
        await pg.locator('#convMenu.open [data-act="extractdoc"]').click()
        await soon(pg, "() => !!document.querySelector('#exFirstQ')")
        await pg.locator('#exTitle').fill('Robotics Note With Replies')
        await pg.locator('#exFirstQ').fill('Explain the latency bottleneck here.')
        await frames(pg)
        check('entering First question enables Extract with replies', not await pg.locator('#mOk').is_disabled())
        await pg.locator('#mOk').click()
        await soon(pg, "() => __digress.conv?.title === 'Robotics Note With Replies' && !!document.querySelector('.docpane .docbody')")
        await soon(pg, "() => document.querySelector('.pane[data-tid=\"main\"] .msg.assistant a.pref[data-earlier]')?.dataset.qsrc === 'doc'")
        kept_check = await pg.evaluate("""() => {
          const c = __digress.conv;
          const a = document.querySelector('.pane[data-tid="main"] .msg.assistant a.pref[data-earlier]');
          return {
            mainLen: c.order.main.length,
            qText: c.msgs[c.order.main[0]]?.content || '',
            label: a?.dataset.label || '',
            qsrc: a?.dataset.qsrc || '',
          };
        }""")
        check('Extract with Keep replies trims m1 to First question and upgrades [quote] to [doc] jump',
              kept_check['mainLen'] == 2
              and kept_check['qText'] == 'Explain the latency bottleneck here.'
              and kept_check['qsrc'] == 'doc'
              and kept_check['label'] == 'doc',
              kept_check)

        # 5. Promote non-CLIP branch with "Extract first message into a Document pane" auto-fills unmistakable blockquote+question
        await pg.locator('#newConv').click(); await frames(pg)
        await pg.locator('.pane[data-tid="main"] textarea').fill('Start a topic')
        await answered(pg, pg.locator('.pane[data-tid="main"] textarea').press('Enter'))
        await pg.locator('.pane[data-tid="main"] .msg.assistant [data-act="wbranch"]').click()
        bq_msg = (
            'Does this claim hold up?\n\n'
            '> ' + 'World models learn compact abstract representations of environment dynamics so planning runs in latent space rather than pixel space. ' * 2
        )
        await pg.locator('.pane[data-tid="main"] textarea').fill(bq_msg)
        await answered(pg, pg.locator('.pane[data-tid="main"] textarea').press('Enter'))
        br_tid = await pg.evaluate("() => document.querySelector('.pane:not(.docpane):not([data-tid=\"main\"])')?.dataset.tid || ''")
        await pane_menu(pg, br_tid)
        await pg.locator(f'.pane[data-tid="{br_tid}"] [data-act="promote"]').click()
        await soon(pg, "() => !!document.querySelector('#pmExtractDoc')")
        await pg.locator('#pmExtractDoc').check()
        await frames(pg)
        pm_guess = await pg.evaluate("() => ({ doc: document.querySelector('#pmDocText')?.value || '', fq: document.querySelector('#pmFirstQ')?.value || '', okDisabled: !!document.querySelector('#mOk')?.disabled })")
        check('Promote branch Extract auto-fills First question for unmistakable blockquote + short question',
              pm_guess['fq'] == 'Does this claim hold up?' and 'World models learn' in pm_guess['doc'] and not pm_guess['okDisabled'],
              pm_guess)
        await pg.locator('#pmTitle').fill('World Models Claim')
        await pg.locator('#mOk').click()
        await soon(pg, "() => __digress.conv?.title === 'World Models Claim' && !!document.querySelector('.docpane .docbody')")
        check('Promote branch Extract creates Document + main conversation with trimmed first question',
              await pg.evaluate("() => __digress.conv.order.main.length === 2 && __digress.conv.msgs[__digress.conv.order.main[0]]?.content === 'Does this claim hold up?'"))

        check('no uncaught page errors', not errs, errs)
        await b.close()
    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
