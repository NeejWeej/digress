"""Server-side tool execution (server/server-tools.mjs + web/js/tool-exec.js):
- search, read_pages, list_folder, search_folder, read_source, list_sources, and suggest_card run natively
  on the server using SQLite with zero browser attached, emitting {toolDone, trail?, card?}.
- Unindexed documents gracefully fall back to the browser ({tool}).
- End-to-end: a disconnected client's reply with server-side tools completes on its own and saves both
  the answer and its m.reads trail into SQLite via saveOrphan.
Asserts and exits non-zero."""
import http.client, json, os, shutil, subprocess, sys, tempfile
sys.path.insert(0, os.path.dirname(__file__))
from test_server import start, req, check, FAKES, free_port, wait_port, wait_until

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
tmp = tempfile.mkdtemp()
try:
    # 1. Direct Node integration test of openSession + makeServerToolExec against real SQLite
    data1 = os.path.join(tmp, 'd1')
    fixture_pdf = os.path.join(ROOT, 'tests', 'fixtures', 'paper.pdf')
    has_pdftoppm = bool(shutil.which('pdftoppm'))
    os.makedirs(os.path.join(data1, 'files'), exist_ok=True)
    if os.path.exists(fixture_pdf):
        shutil.copyfile(fixture_pdf, os.path.join(data1, 'files', 'asset_pdf_1'))
    script = r"""
import path from 'node:path';
import { openDb } from './server/db.mjs';
import { openSession, ALL_TOOLS, deliverResult } from './server/doctools.mjs';
import { makeServerToolExec } from './server/server-tools.mjs';

const dataDir = process.argv[1];
const db = openDb(dataDir);
db.putDoc('prompts', 'custom', { folderMeta: { Research: { sources: true } } });

// Main conversation with an indexed doc and cards enabled
db.saveConv('c1', {
  id: 'c1', title: 'Attention Paper', folder: 'Research', cards: { on: true },
  doc: { kind: 'pdf', name: 'attention.pdf', assetId: 'asset_pdf_1' },
  threads: { main: { id: 'main' } },
  order: { main: ['q1', 'a1'] },
  msgs: {
    q1: { id: 'q1', role: 'user', thread: 'main', content: 'Explain scaling' },
    a1: { id: 'a1', role: 'assistant', thread: 'main', content: '', run: 'a'.repeat(32) },
  },
});
db.putDoc('index', 'c1', {
  updated: Date.now(),
  e: [
    { k: 'd', p: 1, n: 0, o: 0, x: 'Page one introduces scaled dot-product attention with factor sqrt(dk).' },
    { k: 'd', p: 2, n: 0, o: 0, x: 'Page two explains multi-head attention projecting queries, keys, and values.' },
  ],
});

// Sibling conversation in the same folder
db.saveConv('c2', {
  id: 'c2', title: 'Transformer Notes', folder: 'Research',
  threads: { main: { id: 'main' } },
  order: { main: ['u1', 'm1'] },
  msgs: {
    u1: { id: 'u1', role: 'user', thread: 'main', content: 'Why layer norm?' },
    m1: { id: 'm1', role: 'assistant', thread: 'main', content: 'Layer normalization stabilizes activations across features.' },
  },
});
db.putDoc('index', 'c2', {
  updated: Date.now(),
  e: [
    { k: 'm', tid: 'main', mid: 'm1', x: 'Layer normalization stabilizes activations across features.' },
  ],
});

// Unindexed conversation (should fall back to browser)
db.saveConv('c3', {
  id: 'c3', title: 'Fresh PDF', doc: { kind: 'pdf', name: 'fresh.pdf' },
  threads: { main: { id: 'main' } }, order: { main: ['q1', 'a1'] },
  msgs: { q1: { id: 'q1', role: 'user', thread: 'main', content: 'hi' }, a1: { id: 'a1', role: 'assistant', thread: 'main', content: '' } },
});

const sourceLists = [{ id: 'm0', handle: 'S1', question: 'Original', refs: [{ title: 'Example', url: 'https://example.com' }] }];
const exec = makeServerToolExec({ db, filesDir: path.join(dataDir, 'files'), convId: 'c1', msgId: 'a1', sourceLists });
const events = [];
const s = openSession('a'.repeat(32), ALL_TOOLS, { exec });
s.out = (o) => events.push(o);
s.setAttached(false); // NO browser attached!

const rSearch = await s.call('search', { queries: ['sqrt(dk)'] });
const rRead = await s.call('read_pages', { from: 1, to: 2 });
const rList = await s.call('list_sources', {});
const rFSearch = await s.call('search_sources', { queries: ['stabilizes'] });
const rFRead = await s.call('read_source', { source: 'c2' });
const rSources = await s.call('get_web_refs', { reply: 'S1' });
const rCard1 = await s.call('suggest_card', { front: 'What does scaling by 1/sqrt(dk) do?', back: 'Prevents dot products from growing too large.', quote: 'scaled dot-product attention with factor' });
const rCardDup = await s.call('suggest_card', { front: 'What does scaling by 1/sqrt(dk) do?', back: 'Duplicate.' });
const rViewPdf = process.argv[2] === '1' ? await s.call('view_page', { page: 1 }) : null;
s.close();

// Fallback check on unindexed doc c3
const exec3 = makeServerToolExec({ db, filesDir: path.join(dataDir, 'files'), convId: 'c3', msgId: 'a1' });
let fellBack = false;
const s3 = openSession('b'.repeat(32), ALL_TOOLS, { exec: exec3 });
s3.out = (o) => {
  if (o.tool) {
    fellBack = true;
    setTimeout(() => deliverResult({ chat: s3.chatId, id: o.tool.id, parts: [{ type: 'text', text: 'from browser' }] }), 10);
  }
};
const rFallback = await s3.call('read_pages', { from: 1 });
s3.close();

const cards = db.listDocs('cards').map((x) => x.data);
db.close();
console.log(JSON.stringify({
  rSearch, rRead, rList, rFSearch, rFRead, rSources, rCard1, rCardDup, rViewPdf,
  events, cards, fellBack, rFallback,
}));
"""
    res = subprocess.run(['node', '--input-type=module', '-e', script, data1, '1' if (has_pdftoppm and os.path.exists(fixture_pdf)) else '0'], cwd=ROOT, capture_output=True, text=True, check=True)
    out = json.loads(res.stdout)

    check(not out['rSearch']['error'] and 'sqrt(dk)' in out['rSearch']['parts'][0]['text'], 'server-side search finds indexed passage with no browser attached')
    check(not out['rRead']['error'] and 'multi-head attention' in out['rRead']['parts'][0]['text'], 'server-side read_pages returns indexed pages')
    check(not out['rList']['error'] and 'Transformer Notes' in out['rList']['parts'][0]['text'], 'server-side list_sources lists sibling conversations')
    check(not out['rFSearch']['error'] and 'Layer normalization' in out['rFSearch']['parts'][0]['text'], 'server-side search_sources searches SQLite FTS5')
    check(not out['rFRead']['error'] and 'stabilizes activations' in out['rFRead']['parts'][0]['text'], 'server-side read_source reads sibling thread')
    check(not out['rSources']['error'] and 'Example' in out['rSources']['parts'][0]['text'] and 'Original' in out['rSources']['parts'][0]['text'], 'server-side get_web_refs returns saved web references')
    check(not out['rCard1']['error'] and len(out['cards']) == 1 and out['cards'][0].get('quote', {}).get('page') == 1, f"server-side suggest_card writes card with matched page quote to SQLite ({out['cards']})")
    check(out['rCardDup']['error'] and 'already has a card' in out['rCardDup']['parts'][0]['text'], 'server-side suggest_card rejects duplicate fronts')
    check(all('toolDone' in ev for ev in out['events']) and not any('tool' in ev for ev in out['events']), 'server-executed tools emit {toolDone} directly without waiting on {tool}')
    check(any(ev.get('trail') for ev in out['events']) and any(ev.get('card') for ev in out['events']), 'server-executed tools include trail and card metadata on stream events')
    check(out['fellBack'] and out['rFallback']['parts'][0]['text'] == 'from browser', 'unindexed document cleanly falls back to browser tool call')
    if has_pdftoppm and os.path.exists(fixture_pdf):
        vp = out['rViewPdf']
        img = vp and not vp['error'] and next((p for p in vp['parts'] if p.get('type') == 'image'), None)
        check(bool(img and img.get('mediaType') == 'image/png' and len(img.get('data', '')) > 500),
              f"server-side PDF view_page renders real PNG via pdftoppm with no browser attached ({img and len(img.get('data', ''))} b64 bytes)")

    # 2. End-to-end against real server + fake Anthropic API: client disconnects immediately after POST /api/chat,
    #    server runs tool calls and saveOrphan persists answer + reads trail into SQLite.
    aport = free_port()
    api_log = os.path.join(tmp, 'api.log')
    open(api_log, 'w').close()
    fake_api = subprocess.Popen(['node', os.path.join(FAKES, 'fake-anthropic.mjs'), str(aport)],
                                stdout=subprocess.PIPE, env={**os.environ, 'FAKE_API_LOG': api_log})
    wait_port(aport)
    data2 = os.path.join(tmp, 'd2')
    proc, base = start({'ANTHROPIC_API_KEY': 'test-key', 'ANTHROPIC_BASE_URL': f'http://127.0.0.1:{aport}',
                        'DATA_DIR': data2, 'RUN_DETACH_MS': '10000', 'RUN_SAVE_GRACE_MS': '100', 'MAX_TOOL_CALLS': '2'})
    try:
        run_id = 'c' * 32
        req(base, 'PUT', '/api/store/convs/c_off', {
            'id': 'c_off', 'title': 'Offline Doc', 'cards': {'on': True},
            'doc': {'kind': 'pdf', 'name': 'doc.pdf'},
            'threads': {'main': {'id': 'main'}},
            'order': {'main': ['q1', 'a1']},
            'msgs': {
                'q1': {'id': 'q1', 'role': 'user', 'thread': 'main', 'content': 'NEVERSTOP'},
                'a1': {'id': 'a1', 'role': 'assistant', 'thread': 'main', 'content': '', 'run': run_id},
            },
        })
        req(base, 'PUT', '/api/store/index/c_off', {
            'updated': 1,
            'e': [
                {'k': 'd', 'p': 1, 'n': 0, 'o': 0, 'x': 'Section 1 introduces offline server tools.'},
                {'k': 'd', 'p': 2, 'n': 0, 'o': 0, 'x': 'Section 2 explains zero-dependency SQLite search.'},
            ],
        })
        # Start POST /api/chat with search, then immediately close connection (phone locked!)
        c = http.client.HTTPConnection(base.split('//')[1], timeout=15)
        c.request('POST', '/api/chat', json.dumps({
            'messages': [{'role': 'user', 'content': 'NEVERSTOP'}],
            'tools': ['search', 'read_pages'],
            'chat': run_id,
            'save': {'conv': 'c_off', 'msg': 'a1'},
        }), {'content-type': 'application/json'})
        c.getresponse()
        c.close()

        wait_until(lambda: 'run' not in json.loads(req(base, 'GET', '/api/store/convs/c_off')[1])['msgs']['a1'], timeout=15)
        saved_conv = json.loads(req(base, 'GET', '/api/store/convs/c_off')[1])
        a1 = saved_conv['msgs']['a1']
        check('run' not in a1 and not a1.get('error') and 'FINALANSWER after' in (a1.get('content') or ''),
              f'disconnected client with multi-round server-side search finishes and saves via saveOrphan ({a1})')
        check(len(a1.get('reads') or []) >= 2, f'…and saves the m.reads tool trail in SQLite ({a1.get("reads")})')
    finally:
        proc.terminate()
        fake_api.terminate()
finally:
    shutil.rmtree(tmp, ignore_errors=True)

print('\nall passed')
