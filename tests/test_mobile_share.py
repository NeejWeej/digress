"""Mobile PWA Web Share Target & in-app Share Sheet modal:
  - manifest.webmanifest advertises share_target (GET ./ with title/text/url).
  - Opening Digress with ?share_text= containing an X link strips share params,
    prefetches the thread + images, pre-selects Thread up to here → Branch → Twitter clippings,
    toggles cleanly between Thread up to here and Just this tweet, and clips with images + note.
  - Non-Twitter article links default to New document, can be switched to Branch into an existing
    conversation/branch, and Remember for <host> persists per-device in localStorage.
  - Links returning 409 warnings show Fetch anyway confirmation and open cleanly once accepted.
  - Plain shared text clips without a fetch, and Esc closes the sheet cleanly.
Asserts and exits non-zero."""
import asyncio, json, os, sys, urllib.parse
from playwright.async_api import async_playwright
from common import APP_URL, REPO, ROOT, CORS, PAGE, launch_args, goto_app, booted, frames, soon, settle

PNG_1X1_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
PNG_DATA_URL = 'data:image/png;base64,' + PNG_1X1_B64

MAP = {
    'marked.min.js': ROOT + 'marked/marked.min.js',
    'purify.min.js': ROOT + 'dompurify/dist/purify.min.js',
    'highlight.min.js': ROOT + '@highlightjs/cdn-assets/highlight.min.js',
    'tex-svg-full.js': ROOT + 'mathjax/es5/tex-svg-full.js',
}

FAKE_SETUP = f"""
window.fakeLLM = {{ use: async () => null }};
window.fakeXClips = {{
  'https://x.com/alice/status/100003?s=20': {{
    truncated: false,
    warning: '',
    thread: {{
      title: '@alice thread (3 tweets)',
      url: 'https://x.com/alice/status/100003',
      text: '**Alice** (@alice)\\n\\n1/ First insight\\n\\n---\\n\\n**Alice** (@alice)\\n\\n2/ Second step\\n\\n---\\n\\n**Alice** (@alice)\\n\\n3/ Final takeaway',
      images: [
        {{ data: '{PNG_DATA_URL}', type: 'image/png' }},
        {{ data: '{PNG_DATA_URL}', type: 'image/png' }},
      ],
      tweetCount: 3,
    }},
    single: {{
      title: '@alice on X',
      url: 'https://x.com/alice/status/100003',
      text: '**Alice** (@alice)\\n\\n3/ Final takeaway',
      images: [{{ data: '{PNG_DATA_URL}', type: 'image/png' }}],
      tweetCount: 1,
    }},
  }},
}};
window.fakeLinks = {{
  'https://example.org/essay': {{
    kind: 'html',
    name: 'Deep Essay',
    url: 'https://example.org/essay',
    type: 'text/plain; charset=utf-8',
    body: '<!doctype html><html><head><title>Deep Essay</title></head><body><article><h1>Deep Essay</h1><p>Branching lets you explore side questions without losing the main thread of thought in a long conversation. When you read a dense paper or essay, half the value comes from pausing on a single claim, chasing down an unfamiliar definition, and returning with a concise takeaway.</p><p>Linear chats bury those tangents inside one scrolling wall of text, whereas a tree keeps every digression anchored to the exact passage that sparked it.</p></article></body></html>',
  }},
  'http://example.org/plain': {{
    kind: 'text',
    name: 'Plain Notes',
    url: 'http://example.org/plain',
    type: 'text/markdown',
    warnings: [{{ code: 'http', text: 'it isn’t encrypted (http)' }}],
    body: '# Plain Notes\\n\\nHello from an unencrypted link.',
  }},
}};
"""

fails = []
def check(name, ok, detail=''):
    print(('ok   ' if ok else 'FAIL ') + name, '' if ok else str(detail)[:300])
    if not ok:
        fails.append(name)


def check_manifest():
    m = json.load(open(os.path.join(REPO, 'web', 'manifest.webmanifest'), encoding='utf-8'))
    st = m.get('share_target') or {}
    params = st.get('params') or {}
    check('manifest.webmanifest defines share_target',
          st.get('action') == './' and st.get('method') == 'GET'
          and params.get('title') == 'share_title' and params.get('text') == 'share_text' and params.get('url') == 'share_url',
          st)


async def open_with_query(pg, query):
    url = APP_URL + ('?' + urllib.parse.urlencode(query) if query else '')
    await pg.goto(url)
    await booted(pg)
    await frames(pg)


async def main():
    check_manifest()
    async with async_playwright() as p:
        b = await p.chromium.launch(**launch_args())
        ctx = await b.new_context(viewport={'width': 390, 'height': 844})
        pg = await ctx.new_page()
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))

        async def route(r):
            u = r.request.url
            if u.startswith(APP_URL + '?'):
                return await r.fulfill(path=PAGE, content_type='text/html; charset=utf-8')
            for k, v in MAP.items():
                if u.endswith(k):
                    return await r.fulfill(path=v, content_type='application/javascript', headers=CORS)
            if 'fonts.g' in u:
                return await r.fulfill(body='', content_type='text/css')
            await r.continue_()

        await pg.route('**/*', route)
        await pg.add_init_script(FAKE_SETUP)
        await goto_app(pg)
        await booted(pg)

        # 1. Share an X thread (URL inside share_text, as Android X does)
        await open_with_query(pg, {'share_text': 'Worth reading https://x.com/alice/status/100003?s=20'})
        check('share query params are stripped from URL', await pg.evaluate('location.search') == '', await pg.evaluate('location.search'))
        check('Share Sheet modal opens automatically', await pg.locator('#shareClipModal.show').count() == 1)

        await soon(pg, "document.getElementById('scPrevStatus').textContent === 'Ready'")
        prev_kind = await pg.locator('#scPrevKind').text_content()
        check('X prefetch populates thread preview and image count',
              '3 tweets' in prev_kind and '2 images' in prev_kind, prev_kind)
        check('X image thumbnails render from data URLs',
              await pg.locator('#scPrevThumbs img.sc-thumb').count() == 2)
        check('defaults to Thread up to here + Branch + Twitter clippings',
              await pg.locator('#scXThread.active').count() == 1
              and await pg.locator('#scModeBranch.active').count() == 1
              and 'Twitter clippings' in (await pg.locator('#scGo').text_content()),
              await pg.locator('#scGo').text_content())

        # Toggle to single tweet and back (instant, no re-fetch)
        await pg.locator('#scXSingle').click()
        await frames(pg)
        check('toggling to Just this tweet updates preview immediately',
              'Post on X' in (await pg.locator('#scPrevKind').text_content())
              and await pg.locator('#scPrevThumbs img.sc-thumb').count() == 1,
              await pg.locator('#scPrevKind').text_content())
        await pg.locator('#scXThread').click()
        await frames(pg)

        # Expand More options, add a question note, and clip
        await pg.locator('#scMore summary').click()
        await pg.locator('#scQuestion').fill('What is the strongest objection here?')
        await pg.locator('#scGo').click()
        await soon(pg, "!document.getElementById('shareClipModal').classList.contains('show')")
        await settle(pg, 200)

        clip_info = await pg.evaluate("""() => {
          const convs = Object.keys(localStorage).filter(k => k.startsWith('fakesrv:convs/')).map(k => JSON.parse(localStorage.getItem(k)));
          const tw = convs.find(c => c.title === 'Twitter clippings');
          if (!tw) return { found: false };
          const clip = Object.values(tw.threads).find(t => t.anchorMsg === 'CLIP');
          const draft = clip ? (document.querySelector(`.pane[data-tid="${clip.id}"] textarea`)?.value || '') : '';
          return {
            found: true,
            title: tw.title,
            clipTitle: clip && clip.title,
            anchorUrl: clip && clip.anchorUrl,
            hasFirst: clip && clip.anchorText.includes('1/ First insight'),
            hasLast: clip && clip.anchorText.includes('3/ Final takeaway'),
            imgCount: clip && Array.isArray(clip.anchorImages) ? clip.anchorImages.length : 0,
            draft,
          };
        }""")
        check('clips full X thread + 2 images + note into Twitter clippings',
              clip_info.get('found') and clip_info.get('hasFirst') and clip_info.get('hasLast')
              and clip_info.get('imgCount') == 2 and clip_info.get('draft') == 'What is the strongest objection here?',
              clip_info)

        # 2. Share a non-Twitter article: defaults to New document, switch to Branch + existing Main thread + Remember
        await open_with_query(pg, {'share_url': 'https://example.org/essay', 'share_title': 'Deep Essay'})
        await soon(pg, "document.getElementById('scPrevStatus').textContent === 'Ready'")
        check('non-Twitter article defaults to New document',
              await pg.locator('#scModeDoc.active').count() == 1
              and 'Article' in (await pg.locator('#scPrevKind').text_content()),
              await pg.locator('#scPrevKind').text_content())

        await pg.locator('#scModeBranch').click()
        await frames(pg)
        # Pick Twitter clippings -> Main thread and check Remember
        tw_id = await pg.evaluate("""() => {
          const sel = document.getElementById('scConv');
          const opt = [...sel.options].find(o => o.textContent === 'Twitter clippings');
          return opt ? opt.value : '';
        }""")
        await pg.locator('#scConv').select_option(tw_id)
        await soon(pg, "document.querySelector('#scBranch option[value=main]') !== null")
        await pg.locator('#scBranch').select_option('main')
        await pg.locator('#scMore summary').click()
        await pg.locator('#scRemember').check()
        check('primary button updates to Add to Main thread',
              'Add to Main thread' in (await pg.locator('#scGo').text_content()),
              await pg.locator('#scGo').text_content())
        await pg.locator('#scGo').click()
        await soon(pg, "!document.getElementById('shareClipModal').classList.contains('show')")
        await settle(pg, 150)

        main_draft = await pg.evaluate("document.querySelector('.pane[data-tid=\"main\"] textarea')?.value || ''")
        check('clipping article into existing branch drafts quote in composer',
              'Deep Essay' in main_draft and 'Branching lets you explore' in main_draft, main_draft)

        # Re-open another example.org link -> Remembered rule pre-selects Branch + Twitter clippings
        await open_with_query(pg, {'share_url': 'https://example.org/essay'})
        await soon(pg, "document.getElementById('scPrevStatus').textContent === 'Ready'")
        check('remembered per-device site rule pre-selects Branch + Twitter clippings',
              await pg.locator('#scModeBranch.active').count() == 1
              and 'Twitter clippings' in (await pg.locator('#scGo').text_content()),
              await pg.locator('#scGo').text_content())
        await pg.keyboard.press('Escape')
        await frames(pg)
        check('Escape closes the Share Sheet modal', await pg.locator('#shareClipModal.show').count() == 0)

        # 3. 409 warning flow -> Fetch anyway -> Open as document
        await open_with_query(pg, {'share_url': 'http://example.org/plain'})
        await soon(pg, "document.getElementById('scPrevStatus').textContent === 'Needs OK'")
        await pg.locator('#scPrevAct button', has_text='Fetch anyway').click()
        await soon(pg, "document.getElementById('scPrevStatus').textContent === 'Ready'")
        await pg.locator('#scModeDoc').click()
        await pg.locator('#scGo').click()
        await soon(pg, "!document.getElementById('shareClipModal').classList.contains('show')")
        await settle(pg, 200)
        doc_title = await pg.evaluate("document.querySelector('.docpane .ph-title')?.textContent || ''")
        check('409 warning link opens as document after Fetch anyway', 'Plain Notes' in doc_title, doc_title)

        # 4. Plain shared text (no URL)
        await open_with_query(pg, {'share_text': 'Just a great quote from an ebook.'})
        await soon(pg, "document.getElementById('scPrevStatus').textContent === 'Ready'")
        check('plain shared text is ready immediately with no fetch',
              'Shared text' in (await pg.locator('#scPrevKind').text_content())
              and await pg.locator('#scXSeg').is_hidden(),
              await pg.locator('#scPrevKind').text_content())
        await pg.locator('#scCancel').click()
        await frames(pg)
        check('no uncaught page errors', not errs, errs)

        await ctx.close()
        await b.close()


asyncio.run(main())
print(f'\n{"all passed" if not fails else f"{len(fails)} FAILED: " + ", ".join(fails)}')
sys.exit(1 if fails else 0)
