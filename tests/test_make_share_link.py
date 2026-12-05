"""Tests for scripts/make_share_link.py.
Cross-checks generated #share= links and .digress files against Digress's real
web/js/share.js decoder and web/threads.js ThreadOps.check().
Fast (<1s), no browser needed. Asserts and exits non-zero."""
import gzip, json, os, shutil, subprocess, sys, tempfile

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
sys.path.insert(0, os.path.join(ROOT, 'scripts'))
import make_share_link as msl  # noqa: E402

SCRIPT = os.path.join(ROOT, 'scripts', 'make_share_link.py')
fails = []

def check(ok, what, detail=''):
    print(('ok   ' if ok else 'FAIL ') + what, '' if ok else str(detail)[:400])
    if not ok:
        fails.append(what)

def verify_in_digress_js(hash_or_gz_path, is_file=False):
    js = r"""
import fs from 'node:fs';
import vm from 'node:vm';
import { parseShareHash, fromBase64Url, gunzipBytesCapped, FILE_MAX_DECODED } from './web/js/share.js';

const threadsSrc = fs.readFileSync('./web/threads.js', 'utf8');
const mod = { exports: {} };
vm.runInNewContext(threadsSrc, { module: mod, exports: mod.exports });
const ThreadOps = mod.exports;

const isFile = process.argv[1] === 'file';
const arg = process.argv[2];
let bytes;
if (isFile) {
  bytes = fs.readFileSync(arg);
} else {
  const token = parseShareHash(arg);
  if (!token) throw new Error('parseShareHash rejected link');
  bytes = fromBase64Url(token);
}
const decoded = await gunzipBytesCapped(bytes, isFile ? FILE_MAX_DECODED : undefined);
const data = JSON.parse(new TextDecoder().decode(decoded));
if (data.digress !== 1) throw new Error('bad digress version: ' + data.digress);
if (!Array.isArray(data.conversations) || data.conversations.length !== 1) {
  throw new Error('expected 1 conversation');
}
const conv = data.conversations[0];
const problems = ThreadOps.check(conv, data.cards || []);
if (problems.length) throw new Error('ThreadOps.check failed: ' + problems.join('; '));
for (const [id, m] of Object.entries(conv.msgs)) {
  if (typeof m.content !== 'string' || !m.content.trim()) {
    throw new Error('message ' + id + ' is missing non-empty content field');
  }
}
console.log(JSON.stringify({ title: conv.title, msgs: Object.keys(conv.msgs).length, cards: data.cards, doc: conv.doc || null }));
"""
    return subprocess.run(
        ['node', '--input-type=module', '-e', js, 'file' if is_file else 'hash', hash_or_gz_path],
        cwd=ROOT, capture_output=True, text=True,
    )

# 1. Python API: build link with messages, quote-linked card, and optional doc_md
url = msl.make_share_link(
    base_url='https://box.ts.net',
    title='Raft Consensus Session',
    messages=[
        ('user', 'Why does Raft randomize election timeouts?'),
        ('assistant', 'Randomizing timeouts breaks symmetry so one candidate usually wins quickly.'),
    ],
    cards=[
        {
            'front': 'Why does Raft randomize election timeouts?',
            'back': 'To break symmetry and prevent repeated split votes.',
            'msg': 2,
            'quote': 'Randomizing timeouts breaks symmetry so one candidate usually wins quickly.',
        },
        ('What is the election safety property?', 'At most one leader can be elected in a given term.'),
    ],
    doc_md='# Raft Notes\n\nConsensus via leader election and log replication.',
)
check(url.startswith('https://box.ts.net/#share='), 'generates #share= URL', url[:80])

# Determinism: running twice produces identical URL (important for Digress SHA-256 dedup)
url2 = msl.make_share_link(
    base_url='https://box.ts.net',
    title='Raft Consensus Session',
    messages=[
        ('user', 'Why does Raft randomize election timeouts?'),
        ('assistant', 'Randomizing timeouts breaks symmetry so one candidate usually wins quickly.'),
    ],
    cards=[
        {
            'front': 'Why does Raft randomize election timeouts?',
            'back': 'To break symmetry and prevent repeated split votes.',
            'msg': 2,
            'quote': 'Randomizing timeouts breaks symmetry so one candidate usually wins quickly.',
        },
        ('What is the election safety property?', 'At most one leader can be elected in a given term.'),
    ],
    doc_md='# Raft Notes\n\nConsensus via leader election and log replication.',
)
check(url == url2, 'identical input produces identical #share= URL')

# 2. Cross-check against Digress's real share.js + threads.js
frag = '#' + url.split('#', 1)[1]
v = verify_in_digress_js(frag, is_file=False)
check(v.returncode == 0, 'Digress share.js + ThreadOps.check accepts generated link', v.stderr)
if v.returncode == 0:
    parsed = json.loads(v.stdout)
    check(parsed['title'] == 'Raft Consensus Session' and parsed['msgs'] == 2, 'decoded title and message count', parsed)
    check(parsed['doc'] and parsed['doc']['kind'] == 'md' and 'Raft Notes' in parsed['doc']['text'], 'doc_md preserved', parsed['doc'])
    c0, c1 = parsed['cards']
    check(c0['at'] == {'thread': 'main', 'msg': 'm2'} and c0['quote']['msg'] == 'm2' and 'breaks symmetry' in c0['quote']['text'],
          'quote-linked card has valid at + quote', c0)
    check('at' not in c1 and 'quote' not in c1, 'plain card omits optional at/quote', c1)

# 3. CLI --stdin mode
cli_in = json.dumps({
    'title': 'CLI Test',
    'messages': [{'role': 'user', 'text': 'Hello'}, {'role': 'assistant', 'text': 'World'}],
    'cards': [{'front': 'Q', 'back': 'A', 'msg': 2, 'quote': 'World'}],
})
cli_res = subprocess.run([sys.executable, SCRIPT, '--url', 'http://127.0.0.1:8788', '--stdin'],
                         input=cli_in, capture_output=True, text=True)
check(cli_res.returncode == 0 and cli_res.stdout.strip().startswith('http://127.0.0.1:8788/#share='),
      'CLI --stdin outputs valid #share= URL', cli_res.stdout + cli_res.stderr)
if cli_res.returncode == 0:
    v_cli = verify_in_digress_js('#' + cli_res.stdout.strip().split('#', 1)[1], is_file=False)
    check(v_cli.returncode == 0, 'CLI-generated link passes Digress share.js + ThreadOps.check', v_cli.stderr)

# 4. Oversized payload (>64 KB compressed) falls back to .digress file
tmp = tempfile.mkdtemp(prefix='digress-share-link-')
try:
    fb = os.path.join(tmp, 'big.digress')
    # Incompressible random base64 text to exceed 64 KB even after gzip
    import base64 as _b64
    big_text = _b64.b64encode(os.urandom(55000)).decode('ascii')
    res_big = msl.make_share_link(
        base_url='https://box.ts.net',
        title='Big Session',
        messages=[('user', 'Big dump'), ('assistant', big_text)],
        fallback_file=fb,
    )
    check(res_big == fb and os.path.exists(fb), 'oversized payload falls back to .digress file', res_big)
    v_big = verify_in_digress_js(fb, is_file=True)
    check(v_big.returncode == 0, 'fallback .digress file passes Digress gunzip + ThreadOps.check', v_big.stderr)
finally:
    shutil.rmtree(tmp, ignore_errors=True)

# 5. Validation catches bad roles and out-of-range msg numbers
bad_role_caught = False
try:
    msl.build_payload('Bad', [('system', 'nope')])
except ValueError:
    bad_role_caught = True
check(bad_role_caught, 'rejects invalid message role')

bad_msg_caught = False
try:
    msl.build_payload('Bad', [('user', 'hi')], cards=[{'front': 'Q', 'back': 'A', 'msg': 99}])
except ValueError:
    bad_msg_caught = True
check(bad_msg_caught, 'rejects out-of-range card msg index')

if fails:
    print(f'\n{len(fails)} failure(s):', fails)
    sys.exit(1)
print('\nAll make_share_link checks passed.')
