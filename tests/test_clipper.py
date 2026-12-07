"""Browser clipper handoff (#clip / window.postMessage), CLIP branches, and extension URL rule matching.
  - extension/rules.js matches hostnames, wildcard subdomains, URL prefixes, and fallbacks.
  - Clipping as a branch into a named conversation creates it on first clip, reuses it on subsequent clips,
    attaches clipped images, renders a safe origin card (rejecting javascript: URLs), and isolates each clip's
    model context from main and sibling clips.
  - Clipping a full HTML page in mode='doc' runs Readability and opens a new document conversation.
Asserts and exits non-zero."""
import asyncio, json, os, subprocess, sys
from playwright.async_api import async_playwright
from common import launch_args, goto_app, booted, soon, frames, settle

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:300])
    if not ok: fails.append(name)

# 1x1 red PNG
TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=='

FAKE_LLM = """window.__calls = [];
window.fakeLLM = {
  use: async (name) => name === 'sample' ? async (messages, opts) => {
    window.__calls.push(messages);
    const reply = 'Got it.';
    if (opts && opts.onToken) opts.onToken(reply);
    return { text: reply };
  } : null
};"""

def test_rules_node():
    js = r"""
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const ctx = { URL }; vm.createContext(ctx);
vm.runInContext(readFileSync('./extension/rules.js', 'utf8'), ctx);
const R = ctx.DigressRules;
const cfg = {
  digressUrl: 'https://box.tailnet.ts.net/',
  rules: [
    { pattern: 'x.com/i/lists/42', mode: 'branch', convTitle: 'ML list', focus: false },
    { pattern: 'x.com', mode: 'branch', convTitle: 'Twitter clippings', focus: false },
    { pattern: '*.substack.com', mode: 'doc', convTitle: '', focus: true },
  ],
  fallback: { mode: 'doc', convTitle: '', focus: true },
};
const out = {
  norm1: R.normalizeDigressUrl('box.tailnet.ts.net/'),
  norm2: R.normalizeDigressUrl('http://127.0.0.1:8788///'),
  list: R.matchRule('https://x.com/i/lists/42/members', cfg),
  tweet: R.matchRule('https://www.x.com/alice/status/123', cfg),
  sub: R.matchRule('https://example.substack.com/p/hello', cfg),
  other: R.matchRule('https://arxiv.org/abs/1706.03762', cfg),
  mergedDef: R.mergeSettings({}),
  mergedCust: R.mergeSettings({ xThreadMode: 'thread', showToast: false }),
};
console.log(JSON.stringify(out));
"""
    r = subprocess.run(['node', '--input-type=module', '-e', js], cwd=REPO, capture_output=True, text=True, check=True)
    d = json.loads(r.stdout)
    check('normalizeDigressUrl adds https and strips trailing slashes',
          d['norm1'] == 'https://box.tailnet.ts.net' and d['norm2'] == 'http://127.0.0.1:8788', d)
    check('URL prefix rule beats broader hostname rule', d['list']['convTitle'] == 'ML list' and d['list']['focus'] is False, d['list'])
    check('hostname rule matches www.x.com', d['tweet']['mode'] == 'branch' and d['tweet']['convTitle'] == 'Twitter clippings', d['tweet'])
    check('wildcard subdomain rule matches *.substack.com', d['sub']['mode'] == 'doc' and d['sub']['pattern'] == '*.substack.com', d['sub'])
    check('unmatched URL uses fallback rule', d['other']['mode'] == 'doc' and d['other']['pattern'] == '*', d['other'])
    check('mergeSettings provides xThreadMode and showToast defaults and overrides',
          d['mergedDef']['xThreadMode'] == 'single' and d['mergedDef']['showToast'] is True
          and d['mergedCust']['xThreadMode'] == 'thread' and d['mergedCust']['showToast'] is False, d['mergedCust'])

async def post_clip(pg, payload):
    return await pg.evaluate("""(payload) => new Promise((resolve) => {
      const id = 't-' + Math.random().toString(36).slice(2);
      const onMsg = (e) => {
        if (e.source === window && e.data && e.data.digressClipAck === 1 && e.data.id === id) {
          window.removeEventListener('message', onMsg);
          resolve(e.data);
        }
      };
      window.addEventListener('message', onMsg);
      window.postMessage({ digressClip: 1, id, payload }, location.origin);
    })""", payload)

async def post_query(pg, conv_id=''):
    return await pg.evaluate("""(convId) => new Promise((resolve) => {
      const id = 'q-' + Math.random().toString(36).slice(2);
      const onMsg = (e) => {
        if (e.source === window && e.data && e.data.digressClipQueryAck === 1 && e.data.id === id) {
          window.removeEventListener('message', onMsg);
          resolve(e.data);
        }
      };
      window.addEventListener('message', onMsg);
      window.postMessage({ digressClipQuery: 1, id, convId }, location.origin);
    })""", conv_id)

async def post_focus(pg, conv_id, thread_id=''):
    return await pg.evaluate("""({ convId, threadId }) => new Promise((resolve) => {
      const id = 'f-' + Math.random().toString(36).slice(2);
      const onMsg = (e) => {
        if (e.source === window && e.data && e.data.digressClipFocusAck === 1 && e.data.id === id) {
          window.removeEventListener('message', onMsg);
          resolve(e.data);
        }
      };
      window.addEventListener('message', onMsg);
      window.postMessage({ digressClipFocus: 1, id, convId, threadId }, location.origin);
    })""", {'convId': conv_id, 'threadId': thread_id})

async def main():
    test_rules_node()
    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())
        pg = await b.new_page(viewport={'width': 1280, 'height': 850})
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.add_init_script(FAKE_LLM)
        await goto_app(pg); await booted(pg)

        # 1. Clip first tweet as a branch into "Twitter clippings" (auto-creates conversation)
        ack1 = await post_clip(pg, {
            'mode': 'branch', 'convTitle': 'Twitter clippings',
            'title': '@alice on X', 'url': 'https://x.com/alice/status/1',
            'text': 'First spicy take about attention sinks.',
            'images': [{'data': TINY_PNG, 'type': 'image/png'}],
        })
        check('first clip acks ok and creates a CLIP branch', ack1.get('ok') and ack1.get('threadId', '').startswith('t'), ack1)
        cid = ack1['convId']; tid1 = ack1['threadId']
        t1 = await pg.evaluate("id => __digress.conv.threads[id]", tid1)
        check('CLIP branch has expected anchor fields and stored image',
              t1 and t1['anchorMsg'] == 'CLIP' and t1['parent'] == 'main' and len(t1.get('anchorImages') or []) == 1, t1)
        check('conversation passes ThreadOps.check', await pg.evaluate("ThreadOps.check(__digress.conv)").__await__() if False else len(await pg.evaluate("ThreadOps.check(__digress.conv)")) == 0)

        # Origin card shows clickable source link, quote, and image thumbnail
        origin_info = await pg.evaluate("""(tid) => {
          const p = document.querySelector(`.pane[data-tid="${tid}"] .origin`);
          if (!p) return null;
          const a = p.querySelector('a.clink');
          return { text: p.textContent, href: a ? a.getAttribute('href') : null, imgs: p.querySelectorAll('.oimg img').length };
        }""", tid1)
        check('origin card shows source link, quote text, and clipped image',
              origin_info and origin_info['href'] == 'https://x.com/alice/status/1' and 'attention sinks' in origin_info['text'] and origin_info['imgs'] == 1, origin_info)

        # Ask in branch 1 -> model receives clipped text + image
        await pg.locator(f'.pane[data-tid="{tid1}"] textarea').fill('Is this true?')
        await pg.locator(f'.pane[data-tid="{tid1}"] textarea').press('Enter')
        await soon(pg, "() => window.__calls.length === 1")
        call1 = await pg.evaluate("window.__calls[0]")
        c1_str = json.dumps(call1)
        check('model receives clipped text and image in branch 1',
              'attention sinks' in c1_str and ('"type": "image"' in c1_str or '[image]' in c1_str), c1_str[-300:])

        # 2. Clip second tweet into "Twitter clippings" -> reuses same conversation, isolated context, rejects javascript: URL
        ack2 = await post_clip(pg, {
            'mode': 'branch', 'convTitle': 'Twitter clippings',
            'title': '@bob on X', 'url': 'javascript:alert(1)',
            'text': 'Second unrelated post about KV cache quantization.',
        })
        check('second clip reuses the same conversation', ack2.get('ok') and ack2.get('convId') == cid and ack2.get('threadId') != tid1, ack2)
        tid2 = ack2['threadId']
        bad_href = await pg.evaluate("(tid) => !!document.querySelector(`.pane[data-tid=\"${tid}\"] .origin a.clink`)", tid2)
        check('javascript: URL is rejected and not rendered as a link', not bad_href)

        await pg.locator(f'.pane[data-tid="{tid2}"] textarea').fill('Explain KV quant.')
        await pg.locator(f'.pane[data-tid="{tid2}"] textarea').press('Enter')
        await soon(pg, "() => window.__calls.length === 2")
        c2_str = json.dumps(await pg.evaluate("window.__calls[1]"))
        check('branch 2 sees only its own tweet (not branch 1)',
              'KV cache quantization' in c2_str and 'attention sinks' not in c2_str, c2_str[:250])

        # 3. Clip a full HTML page as a new document conversation
        body_p = ' '.join(['Branching conversations let learners follow tangents without losing the main thread.'] * 12)
        ack3 = await post_clip(pg, {
            'mode': 'doc', 'title': 'Paywalled Article', 'url': 'https://example.com/post',
            'html': f'<!doctype html><html><head><title>Paywalled Article</title></head><body><article><h1>Paywalled Article</h1><p>{body_p}</p><p>Second paragraph discussing paywalled articles and local-first learning tools in detail.</p></article></body></html>',
        })
        check('doc clip creates a new document conversation', ack3.get('ok') and ack3.get('convId') != cid, ack3)
        await soon(pg, "() => !!document.querySelector('.docpane .docbody')")
        doc_info = await pg.evaluate("() => ({ source: (__digress.conv.doc||{}).source, text: document.querySelector('.docpane .docbody').textContent })")
        check('doc clip runs Readability and preserves source URL',
              doc_info['source'] == 'https://example.com/post' and 'paywalled article' in doc_info['text'].lower(), doc_info)

        # 4. Query conversations and branches from another conversation without switching away
        q1 = await post_query(pg, cid)
        check('digressClipQuery returns conversations and branches for requested convId',
              q1.get('ok') and len(q1.get('conversations') or []) >= 2
              and any(b['id'] == tid1 for b in (q1.get('branches') or [])), q1)

        # 5. Clip with custom branchTitle + convId + HTML-only body in branch mode
        ack4 = await post_clip(pg, {
            'mode': 'branch', 'convId': cid, 'branchTitle': 'Custom Reading Note',
            'title': 'Ignored Auto Title', 'url': 'https://example.com/branch-html',
            'html': f'<!doctype html><html><body><article><h1>HTML Branch</h1><p>{body_p}</p></article></body></html>',
        })
        tid4 = ack4.get('threadId')
        t4 = await pg.evaluate("id => __digress.conv.threads[id]", tid4)
        check('branch clip honors custom branchTitle, convId, and HTML fallback',
              ack4.get('ok') and ack4.get('convId') == cid and t4
              and t4.get('title') == 'Custom Reading Note' and t4.get('titleKept') is True
              and 'branching conversations' in (t4.get('anchorText') or '').lower(), t4)

        # Long origin card gets a Show full / Show less expand toggle
        oexp = pg.locator(f'.pane[data-tid="{tid4}"] .origin .oexp')
        await oexp.wait_for(state='visible', timeout=5000)
        h_before = await pg.evaluate("(tid) => document.querySelector(`.pane[data-tid=\"${tid}\"] .origin .oq`).clientHeight", tid4)
        await oexp.click()
        await soon(pg, f"() => document.querySelector('.pane[data-tid=\"{tid4}\"] .origin').classList.contains('exp')")
        h_after = await pg.evaluate("(tid) => document.querySelector(`.pane[data-tid=\"${tid}\"] .origin .oq`).clientHeight", tid4)
        check('long origin card expands on Show full and toggles to Show less', h_after > h_before and (await oexp.inner_text()) == 'Show less', (h_before, h_after))

        # 6. Clip into an existing branch (targetThreadId) -> populates composer with quote + question
        ack5 = await post_clip(pg, {
            'mode': 'branch', 'convId': cid, 'targetThreadId': tid1,
            'title': '@carol on X', 'url': 'https://x.com/carol/status/9',
            'text': 'Follow-up counterargument.', 'question': 'How does this compare?',
            'images': [{'data': TINY_PNG, 'type': 'image/png'}],
        })
        ta_val = await pg.evaluate("(tid) => (document.querySelector(`.pane[data-tid=\"${tid}\"] textarea`) || {}).value || ''", tid1)
        check('targetThreadId pre-fills existing branch composer with clip and question',
              ack5.get('ok') and ack5.get('threadId') == tid1
              and 'Follow-up counterargument.' in ta_val and 'How does this compare?' in ta_val, ta_val)
        # the clip's image becomes a pending image in that branch's composer, and goes with the message on Send
        pend_sel = f'.pane[data-tid="{tid1}"] .composer .cimgs img'
        await soon(pg, f"() => document.querySelectorAll('{pend_sel}').length === 1")
        check('targetThreadId clip shows its image as one pending image in the composer', True)
        n_calls = await pg.evaluate("window.__calls.length")
        await pg.locator(f'.pane[data-tid="{tid1}"] textarea').press('Enter')
        await soon(pg, f"() => window.__calls.length === {n_calls + 1}")
        sent = await pg.evaluate("""(tid) => { const c = __digress.conv; const ms = Object.values(c.msgs).filter(m => m.thread === tid && m.role === 'user');
          const m = ms[ms.length - 1]; return { content: m.content, n: (m.images || []).length }; }""", tid1)
        check('sending puts the clipped image on the new user message', 'Follow-up counterargument.' in sent['content'] and sent['n'] == 1, sent)
        await soon(pg, f"() => document.querySelectorAll('{pend_sel}').length === 0")
        check('pending image strip is cleared after sending', True)

        # 6b. "Add to current thread" (useCurrentConv + useCurrentThread): drafts into the pane you were last in, sends nothing
        async def n_msgs_threads():
            return await pg.evaluate("[Object.keys(__digress.conv.msgs).length, Object.keys(__digress.conv.threads).length, window.__calls.length]")
        ta_val_of = "(tid) => (document.querySelector(`.pane[data-tid=\"${tid}\"] textarea`) || {}).value || ''"
        before = await n_msgs_threads()
        await pg.locator(f'.pane[data-tid="{tid2}"] textarea').click()   # A = branch 2 is the pane last clicked
        main_before = await pg.evaluate(ta_val_of, 'main')
        ackA = await post_clip(pg, {
            'mode': 'branch', 'useCurrentConv': True, 'useCurrentThread': True,
            'title': '@dave on X', 'url': 'https://x.com/dave/status/5', 'text': 'Current-thread quote about sparse attention.',
            'images': [{'data': TINY_PNG, 'type': 'image/png'}],
        })
        check('useCurrentThread: drafts into the last-clicked branch pane (threadId and branchTitle returned)',
              ackA.get('ok') and ackA.get('threadId') == tid2 and ackA.get('convId') == cid
              and ackA.get('branchTitle') == (await pg.evaluate("id => __digress.conv.threads[id].title", tid2)), ackA)
        taA = await pg.evaluate(ta_val_of, tid2)
        check('useCurrentThread: the quote is in that composer and not in main\'s',
              'Current-thread quote about sparse attention.' in taA and '@dave on X' in taA
              and await pg.evaluate(ta_val_of, 'main') == main_before, taA)
        await soon(pg, f"() => document.querySelectorAll('.pane[data-tid=\"{tid2}\"] .composer .cimgs img').length === 1")
        check('useCurrentThread: its image is pending in that composer', True)
        after = await n_msgs_threads()
        check('useCurrentThread: nothing is sent (no new message, no new branch, no model call)', after == before, (before, after))
        # a different pane clicked last -> that one
        await pg.locator(f'.pane[data-tid="{tid1}"] textarea').click()
        ackB = await post_clip(pg, {'mode': 'branch', 'useCurrentConv': True, 'useCurrentThread': True, 'title': 't', 'text': 'Second quote for the other pane.'})
        check('useCurrentThread follows the pane clicked last', ackB.get('ok') and ackB.get('threadId') == tid1
              and 'Second quote for the other pane.' in await pg.evaluate(ta_val_of, tid1)
              and 'Second quote' not in await pg.evaluate(ta_val_of, tid2), ackB)
        # canvas: the selected card
        await pg.evaluate("document.querySelector('#viewSeg button[data-v=canvas]').click()")
        await pg.locator(f'#cv .cnode[data-ctid="{tid4}"]').wait_for()
        await pg.locator(f'#cv .cnode[data-ctid="{tid4}"] .ch .ct').click()
        await soon(pg, f"() => __digress.conv.ui.cv.sel === '{tid4}'")
        ackC = await post_clip(pg, {'mode': 'branch', 'useCurrentConv': True, 'useCurrentThread': True, 'title': 't', 'text': 'Canvas quote for the selected card.'})
        check('useCurrentThread on the canvas drafts into the selected card',
              ackC.get('ok') and ackC.get('threadId') == tid4
              and 'Canvas quote for the selected card.' in await pg.evaluate("(tid) => (document.querySelector(`.pane[data-tid=\"${tid}\"] textarea`) || {}).value || ''", tid4), ackC)
        check('canvas draft sends nothing either', (await n_msgs_threads()) == after, await n_msgs_threads())
        await pg.evaluate("document.querySelector('#viewSeg button[data-v=cols]').click()")
        await pg.locator('.pane[data-tid="main"]').wait_for()

        # 7. digressClipFocus switches conversation and reveals target branch
        f1 = await post_focus(pg, ack3['convId'], 'main')
        cur_cid = await pg.evaluate("__digress.conv.id")
        check('digressClipFocus switches to requested conversation', f1.get('ok') and cur_cid == ack3['convId'], cur_cid)
        check('conversation still passes ThreadOps.check', len(await pg.evaluate("ThreadOps.check(__digress.conv)")) == 0)

        # 7b. a document conversation, last click in the document pane: "current thread" means main
        await pg.locator('.docpane .docbody').click()
        n7 = await n_msgs_threads()
        ackD = await post_clip(pg, {'mode': 'branch', 'useCurrentConv': True, 'useCurrentThread': True, 'title': 't', 'text': 'Quote while reading the document.'})
        check('useCurrentThread with the document pane last clicked drafts into main',
              ackD.get('ok') and ackD.get('threadId') == 'main' and ackD.get('convId') == ack3['convId']
              and 'Quote while reading the document.' in await pg.evaluate(ta_val_of, 'main') and (await n_msgs_threads()) == n7, ackD)

        # 8. MathJax v3 tagging + extract.js (full page & math selection) and <details> preservation
        bg_src = open(os.path.join(REPO, 'extension/background.js'), encoding='utf8').read()
        tag_fn = bg_src[bg_src.index('function tagMathJaxNodes()'):bg_src.index('\nasync function extractFromTab')]
        extract_src = open(os.path.join(REPO, 'extension/extract.js'), encoding='utf8').read()

        src_pg = await b.new_page(viewport={'width': 1024, 'height': 700})
        await src_pg.set_content("""<!doctype html><html><head><title>Scaling Notes | Book</title></head><body>
          <article><h1>Transformer Math</h1>
            <p id="p1">Compute scales as <mjx-container class="MathJax"><span>O(N3)</span></mjx-container> while memory scales as <mjx-container class="MathJax"><span>O(N2)</span></mjx-container>. This paragraph has enough words so Readability keeps the whole article cleanly.</p>
            <p>More prose about rooflines, arithmetic intensity, accelerator utilization, and batching so Readability is confident this is the main article body.</p>
            <mjx-container class="MathJax" display="true"><span>F = 6ND</span></mjx-container>
            <details><summary>Click here for the answer.</summary><p>The answer is <mjx-container class="MathJax"><span>2D</span></mjx-container> per token.</p></details>
          </article>
          <script>
            const nodes = document.querySelectorAll('mjx-container');
            window.MathJax = {
              config: { tex: { macros: { reals: '\\\\mathbb{R}' } } },
              startup: {
                document: {
                  math: [
                    { math: 'O(N^3)', display: false, typesetRoot: nodes[0] },
                    { math: 'O(N^2)', display: false, typesetRoot: nodes[1] },
                    { math: 'F = 6 N D \\\\in \\\\reals', display: true, typesetRoot: nodes[2] },
                    { math: '2D', display: false, typesetRoot: nodes[3] },
                  ],
                },
              },
            };
          </script>
        </body></html>""")
        await src_pg.evaluate(f"() => {{ {tag_fn}; tagMathJaxNodes(); }}")
        full_mjx = await src_pg.evaluate(extract_src)
        leftover = await src_pg.evaluate("() => document.querySelectorAll('[data-digress-tex], #digress-mjx-macros').length")
        check('extract.js cleans up temporary MathJax attributes and macro holder', leftover == 0, leftover)
        check('extract.js full-page clip preserves tagged MathJax HTML',
              not full_mjx['hasSelection'] and 'data-digress-tex="O(N^3)"' in full_mjx['html'], full_mjx.get('html', '')[:200])

        await src_pg.evaluate("""() => {
          const r = document.createRange();
          r.selectNodeContents(document.getElementById('p1'));
          const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
        }""")
        await src_pg.evaluate(f"() => {{ {tag_fn}; tagMathJaxNodes(); }}")
        sel_mjx = await src_pg.evaluate(extract_src)
        check('extract.js selection clip recovers inline TeX from MathJax nodes',
              sel_mjx['hasSelection'] and '$O(N^3)$' in sel_mjx['text'] and '$O(N^2)$' in sel_mjx['text'], sel_mjx)
        await src_pg.close()

        ack_mjx = await post_clip(pg, {
            'mode': 'doc', 'title': full_mjx['title'],
            'url': 'https://example.com/scaling/transformers/',
            'html': full_mjx['html'],
        })
        check('MathJax clipped page opens as a document conversation', ack_mjx.get('ok'), ack_mjx)
        await pg.wait_for_selector('.docbody .katex')
        mjx_doc = await pg.evaluate("""() => ({
          md: __digress.docState.text,
          katex: document.querySelectorAll('.docbody .katex').length,
          details: document.querySelectorAll('.docbody details').length,
          detailsOpen: document.querySelectorAll('.docbody details[open]').length,
          summary: (document.querySelector('.docbody details > summary') || {}).textContent || '',
          defs: (__digress.conv.doc && __digress.conv.doc.mathDefinitions) || '',
        })""")
        check('MathJax clip restores inline & display TeX, renders with KaTeX, and keeps macros',
              '$O(N^3)$' in mjx_doc['md'] and '$$F = 6 N D \\in \\reals$$' in mjx_doc['md']
              and mjx_doc['katex'] >= 4 and '\\reals' in mjx_doc['defs'], mjx_doc)
        check('clipped <details> exercise box stays collapsible with its summary',
              mjx_doc['details'] == 1 and mjx_doc['detailsOpen'] == 0
              and 'Click here for the answer.' in mjx_doc['summary'], mjx_doc)

        check('no page errors', not errs, '; '.join(errs[:3]))
        await b.close()
    print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
    sys.exit(1 if fails else 0)

asyncio.run(main())
