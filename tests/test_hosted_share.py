"""A hosted link from the main pane imports a separate PDF copy that outlives the share."""
import asyncio
import base64
from pathlib import Path
from urllib.parse import urlsplit
from playwright.async_api import async_playwright
import common
from common import launch_args, goto_app, booted, soon
from common import pane_menu
from test_export_import import SEED, FAKE


async def main():
    # A secure context is required for WebCrypto. Use real crypto, faking only storage.
    common.APP_URL = 'https://digress.test/'
    pdf = base64.b64encode((Path(__file__).resolve().parents[1] / 'demo/sample.pdf').read_bytes()).decode()
    share_id = 'a' * 32
    viewer = 'https://viewer.example/'
    async with async_playwright() as p:
        browser = await p.chromium.launch(**launch_args())
        sender = await browser.new_page()
        await sender.add_init_script(SEED + FAKE + """
          const c=JSON.parse(localStorage.getItem('fakesrv:convs/cx1'));
          c.doc.kind='pdf';c.doc.name='notes.pdf';
          c.floatWidgets={items:{fw1:{id:'fw1',title:'Cheat sheet',src:'function view(){return "<div id=\\"cs\\">Backprop note</div>"}'}},order:['fw1']};
          localStorage.setItem('fakesrv:convs/cx1',JSON.stringify(c));
          localStorage.setItem('digress:floatWidgets',JSON.stringify({items:[{id:'fwg',title:'Secret Global',src:'function view(){return "private"}',convId:null}],activeId:'fwg',open:false,hidden:true,hiddenByUser:false,pos:null,width:310,height:null}));
          localStorage.setItem('fakesrv:file/docf',JSON.stringify({type:'application/pdf',data:'%s'}));
          window.fakeSharing={viewerUrl:'%s',publish:true};
          window.copiedText=null;
          Object.defineProperty(navigator,'clipboard',{value:{writeText:async t=>{window.copiedText=t}},configurable:true});
          window.fakeShareUpload=async blob=>{
            window.published=await blob.arrayBuffer();
            return {id:'a'.repeat(32),expires:Date.now()+86400000};
          };
        """ % (pdf, viewer))
        await goto_app(sender); await booted(sender)
        chat = sender.get_by_role('button', name='New chat', exact=True)
        doc = sender.get_by_role('button', name='Chat with a document', exact=True)
        await sender.evaluate('document.fonts.ready')
        assert (await chat.bounding_box())['y'] == (await doc.bounding_box())['y']
        await sender.locator('#app').evaluate("el=>el.style.setProperty('--sidew','200px')")
        assert (await chat.bounding_box())['y'] < (await doc.bounding_box())['y']
        await sender.locator('#app').evaluate("el=>el.style.removeProperty('--sidew')")
        await sender.locator('#convMore').click(); await sender.locator('#convMenu.open [data-act=export]').click()
        await sender.locator('[value=link][name=xfmt]').check()
        assert viewer in await sender.locator('#xLPub').locator('..').inner_text()
        await sender.locator('[value=hosted][name=xfmt]').check()
        await sender.locator('#xCopyTitle').check()
        await sender.locator('#xLDoc').check()
        assert await sender.locator('#xLFloat').is_checked()
        await soon(sender, "document.querySelector('#xLSize').textContent.includes('1 widget') && document.querySelector('#xLSize').textContent.includes('full document') && !document.querySelector('#mOk').disabled")
        # Unchecking Include floating widgets omits them from the snapshot summary
        await sender.locator('#xLFloat').uncheck()
        await soon(sender, "!document.querySelector('#xLSize').textContent.includes('1 widget') && !document.querySelector('#mOk').disabled")
        await sender.locator('#xLFloat').check()
        await soon(sender, "document.querySelector('#xLSize').textContent.includes('1 widget') && !document.querySelector('#mOk').disabled")
        assert not await sender.evaluate('!!window.published')
        await sender.locator('#mOk').click()
        caption, url = (await sender.locator('#hostedUrl').input_value()).splitlines()
        assert caption == 'Backprop, explained'
        assert url.startswith(viewer + '#snapshot=' + share_id + '.')
        ciphertext = bytes(await sender.evaluate('Array.from(new Uint8Array(window.published))'))
        assert len(ciphertext) > 28

        await sender.get_by_role('button', name='Manage shared links').click()
        entry = sender.locator('.share-entry', has_text=caption)
        assert caption in await entry.inner_text()
        await entry.get_by_role('button', name='Copy link').click()
        await soon(sender, 'window.copiedText !== null')
        assert await sender.evaluate('window.copiedText') == url
        await entry.get_by_text('Retire link').click()
        assert share_id in await entry.inner_text()
        await entry.get_by_text('Cancel').click()
        await sender.locator('#mOk').click()
        # A legacy receipt without a saved key disables Copy link but still allows retiring.
        await sender.evaluate("""()=>{
          const r=JSON.parse(localStorage.getItem('fakesrv:shares')||'{}');
          r['b'.repeat(32)]={id:'b'.repeat(32),title:'Older share',bytes:512,expires:Date.now()+86400000};
          localStorage.setItem('fakesrv:shares',JSON.stringify(r));
        }""")
        await sender.locator('#settingsBtn').click()
        await sender.locator('#settingsPage.show').wait_for()
        await sender.locator('#sharedLinks').click()
        older = sender.locator('.share-entry', has_text='Older share')
        assert await older.get_by_role('button', name='Copy link').is_disabled()
        await older.get_by_text('Retire link').click()
        await older.get_by_role('button', name='Retire link').click()
        await older.wait_for(state='detached')
        await entry.get_by_text('Retire link').click()
        await entry.get_by_role('button', name='Retire link').click()
        await sender.get_by_text('No active shares tracked on this server.').wait_for()

        common.APP_URL = viewer
        recipient = await browser.new_page()
        await recipient.add_init_script(FAKE)
        path = viewer + 'shares/' + share_id
        await recipient.route(path, lambda r: r.fulfill(body=ciphertext, content_type='application/octet-stream',
                                                        headers={'X-Share-Expires': '2000000000000'}))
        await goto_app(recipient); await booted(recipient)
        await recipient.locator('#settingsBtn').click()
        await recipient.locator('#settingsPage.show').wait_for()
        assert not await recipient.locator('#sharedLinks').is_visible()
        await recipient.keyboard.press('Escape')
        await recipient.evaluate('hash=>history.replaceState(null,"","#"+hash)', urlsplit(url).fragment)
        await recipient.reload()
        await recipient.get_by_text('Open shared conversation?', exact=True).wait_for()
        assert 'with document' in await recipient.locator('#mBody').inner_text()
        await recipient.locator('#mOk').click()
        await soon(recipient, "__digress.conv?.title==='Backprop, explained' && !!__digress.conv.doc.assetId")
        # Recipient receives conversation-scoped floating widget (never sender's global widget) and tucked pill appears
        assert await recipient.evaluate("Object.values(__digress.conv.floatWidgets?.items||{}).map(x=>x.title)") == ['Cheat sheet']
        assert 'Secret Global' not in await recipient.evaluate("JSON.stringify(__digress.conv) + (localStorage.getItem('digress:floatWidgets')||'')")
        await soon(recipient, "!document.querySelector('#fwRoot')?.hidden && !document.querySelector('#fwPill')?.hidden && !!document.querySelector('#fwDrawer')?.hidden")
        assert await recipient.locator('#fwPill .fw-pill-label').inner_text() == 'Cheat sheet'
        await recipient.unroute(path)
        await recipient.route(path, lambda r: r.fulfill(status=404))
        await recipient.reload(); await booted(recipient)
        assert await recipient.evaluate("""()=>{const doc=__digress.conv.doc;
          return doc.kind==='pdf' && JSON.parse(localStorage.getItem('fakesrv:file/'+doc.assetId)).data.startsWith('JVBER');}""")
        await recipient.evaluate('hash=>location.hash=hash', urlsplit(url).fragment)
        await recipient.get_by_text('Already imported', exact=True).wait_for()
        await recipient.get_by_role('button', name='Open existing copy').click()
        assert await recipient.evaluate('__digress.convList.length') == 1
        # A different full link to the same public id cannot open this saved copy.
        bad = urlsplit(url).fragment[:-1] + ('A' if url[-1] != 'A' else 'B')
        await recipient.evaluate('hash=>location.hash=hash', bad)
        await recipient.get_by_text('Snapshot unavailable or expired.', exact=True).wait_for()
        await browser.close()

if __name__ == '__main__':
    try:
        asyncio.run(main())
    finally:
        common.APP_URL = 'http://digress.test/'   # a worker runs the next test in this process
