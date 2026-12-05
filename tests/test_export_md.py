"""Tests for scripts/export-md.mjs (read-only Markdown export from Digress SQLite).
Fast (<1s), no browser needed. Asserts and exits non-zero."""
import json, os, shutil, subprocess, sys, tempfile

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
SCRIPT = os.path.join(ROOT, 'scripts', 'export-md.mjs')
fails = []

def check(ok, what, detail=''):
    print(('ok   ' if ok else 'FAIL ') + what, '' if ok else str(detail)[:400])
    if not ok:
        fails.append(what)

def run_node(args):
    return subprocess.run(['node', *args], cwd=ROOT, capture_output=True, text=True)

tmp = tempfile.mkdtemp(prefix='digress-export-md-')
try:
    data_dir = os.path.join(tmp, 'data')
    os.makedirs(data_dir, exist_ok=True)

    # Seed a realistic Digress SQLite DB via server/db.mjs
    seed_js = """
import { openDb } from './server/db.mjs';
const db = openDb(process.argv[1]);

db.saveConv('c1', {
  id: 'c1',
  title: 'Distributed Systems Notes',
  folder: 'Study',
  created: 1000,
  updated: 2000,
  doc: {
    kind: 'article',
    name: 'Distributed Systems Notes',
    source: 'https://example.org/consensus',
    text: '# Consensus\\n\\nRaft splits consensus into leader election and log replication.\\n\\n![fig](data:image/png;base64,AAAA)',
  },
  threads: {
    main: { id: 'main', title: 'Main' },
    b1: {
      id: 'b1',
      parent: 'main',
      title: 'Leader election intuition',
      anchorMsg: 'DOC',
      anchorText: 'Raft splits consensus into leader election and log replication.',
      created: 1500,
    },
    b_hidden: {
      id: 'b_hidden',
      parent: 'main',
      title: 'Hidden branch',
      hidden: true,
      created: 1600,
    },
    b_alt: {
      id: 'b_alt',
      parent: 'main',
      title: 'Alt version',
      alt: true,
      created: 1700,
    },
  },
  order: {
    main: ['m1', 'm2', 'n1'],
    b1: ['m3', 'm4'],
    b_hidden: ['m5'],
    b_alt: ['m6'],
  },
  msgs: {
    m1: { role: 'user', thread: 'main', text: 'What is the main invariant?', images: [{ type: 'image/png', data: 'data:image/png;base64,BBBB' }] },
    m2: { role: 'assistant', thread: 'main', content: 'At most one leader is elected per term. [[cite:p.1]]' },
    n1: { role: 'note', thread: 'main', fromThread: 'b1', text: 'Randomized timeouts prevent split votes.' },
    m3: { role: 'user', thread: 'b1', text: 'Why randomized timeouts?' },
    m4: { role: 'assistant', thread: 'b1', content: 'Breaks symmetry so one candidate usually wins quickly.' },
    m5: { role: 'user', thread: 'b_hidden', text: 'secret hidden' },
    m6: { role: 'user', thread: 'b_alt', text: 'old alt version' },
  },
});

db.saveConv('c2', {
  id: 'c2',
  title: 'Raft Paper',
  folder: 'Study',
  created: 1100,
  updated: 2100,
  doc: { kind: 'pdf', name: 'raft.pdf', assetId: 'pdf1' },
  threads: {
    main: { id: 'main', title: 'Main' },
    b2: {
      id: 'b2',
      parent: 'main',
      title: 'Log matching',
      anchorMsg: 'DOC',
      anchorPage: 1,
      anchorText: 'same index and term',
      created: 1800,
    },
  },
  order: { main: ['p1'], b2: ['p2'] },
  msgs: {
    p1: { role: 'user', thread: 'main', text: 'Summarize page 1' },
    p2: { role: 'user', thread: 'b2', text: 'Why does matching imply identical prefixes?' },
  },
});
db.putDoc('index', 'c2', {
  rev: 1,
  e: [
    { k: 'd', p: 1, n: 0, o: 0, x: 'Page one introduces understandable consensus.' },
    { k: 'd', p: 2, n: 0, o: 0, x: 'Page two explains log matching and safety.' },
  ],
});

// Other folder, archived, and trashed conversations (must be excluded)
db.saveConv('c3', {
  id: 'c3', title: 'Private Diary', folder: 'Personal',
  threads: { main: { id: 'main' } }, order: { main: [] }, msgs: {},
});
db.saveConv('c4', {
  id: 'c4', title: 'Old Archived Note', folder: 'Study', archived: true,
  threads: { main: { id: 'main' } }, order: { main: [] }, msgs: {},
});
db.saveConv('c5', {
  id: 'c5', title: 'Trashed Note', folder: 'Study', trashed: 999999,
  threads: { main: { id: 'main' } }, order: { main: [] }, msgs: {},
});

// Accepted card + inbox card (only accepted should be exported)
db.putDoc('cards', 'card1', { id: 'card1', conv: 'c1', status: 'active', front: 'Why randomize election timeouts?', back: 'To avoid repeated split votes.' });
db.putDoc('cards', 'card2', { id: 'card2', conv: 'c1', status: 'inbox', front: 'Draft inbox card', back: 'Should not appear' });

db.close();
"""
    seed_res = run_node(['--input-type=module', '-e', seed_js, data_dir])
    check(seed_res.returncode == 0, 'seed temporary sqlite db', seed_res.stderr)

    # 1. --list-folders
    lf = run_node([SCRIPT, '--data', data_dir, '--list-folders'])
    check(lf.returncode == 0 and 'Study\t2' in lf.stdout and 'Personal\t1' in lf.stdout,
          '--list-folders lists active folder counts', lf.stdout + lf.stderr)

    # 2. Export only "Study" folder (case-insensitive)
    out_dir = os.path.join(tmp, 'out')
    res = run_node([SCRIPT, '--data', data_dir, '--folder', 'study', '--out', out_dir])
    check(res.returncode == 0, 'export --folder succeeds', res.stderr)

    files = sorted(os.listdir(out_dir))
    expected_files = [
        '.digress-export',
        'INDEX.md',
        'distributed-systems-notes.doc.md',
        'distributed-systems-notes.md',
        'raft-paper.doc.md',
        'raft-paper.md',
    ]
    check(files == expected_files, 'only target folder non-archived non-trashed files exported', files)

    # 3. Verify conversation markdown contents
    c1_md = open(os.path.join(out_dir, 'distributed-systems-notes.md'), encoding='utf-8').read()
    check('# Distributed Systems Notes' in c1_md, 'title exported')
    check('[Distributed Systems Notes](./distributed-systems-notes.doc.md)' in c1_md, 'doc link included')
    check('*(1 image)*' in c1_md and 'BBBB' not in c1_md, 'image noted without dumping base64')
    check('[[cite:' not in c1_md and 'At most one leader is elected per term.' in c1_md, 'cite markers stripped cleanly')
    check('> **Takeaway from “Leader election intuition”:**' in c1_md and 'Randomized timeouts prevent split votes.' in c1_md, 'takeaways exported')
    check('### Leader election intuition' in c1_md and '> Raft splits consensus into leader election and log replication.' in c1_md, 'branch and anchor quote exported')
    check('secret hidden' not in c1_md and 'old alt version' not in c1_md, 'hidden and alt branches excluded')
    check('Why randomize election timeouts?' in c1_md and 'Draft inbox card' not in c1_md, 'accepted cards exported, inbox cards excluded')

    # 4. Verify article doc markdown strips inline data:image
    c1_doc = open(os.path.join(out_dir, 'distributed-systems-notes.doc.md'), encoding='utf-8').read()
    check('Raft splits consensus into leader election and log replication.' in c1_doc and 'data:image' not in c1_doc and '*[Image: fig]*' in c1_doc,
          'article doc exported with inline data:image stripped', c1_doc)

    # 5. Verify PDF doc pages extracted from SQLite passages + page label in branch
    c2_doc = open(os.path.join(out_dir, 'raft-paper.doc.md'), encoding='utf-8').read()
    check('## Page 1' in c2_doc and 'understandable consensus.' in c2_doc and '## Page 2' in c2_doc,
          'PDF pages exported from SQLite passages', c2_doc)
    c2_md = open(os.path.join(out_dir, 'raft-paper.md'), encoding='utf-8').read()
    check('the document, p. 2' in c2_md, 'PDF branch includes 1-based page number', c2_md)

    # 6. Determinism: running twice produces byte-identical files
    snap1 = {f: open(os.path.join(out_dir, f), 'rb').read() for f in files}
    res2 = run_node([SCRIPT, '--data', data_dir, '--folder', 'Study', '--out', out_dir])
    snap2 = {f: open(os.path.join(out_dir, f), 'rb').read() for f in sorted(os.listdir(out_dir))}
    check(res2.returncode == 0 and snap1 == snap2, 're-running export is byte-identical')

    # 7. Stale file cleanup: re-exporting a narrower selection removes stale files
    res3 = run_node([SCRIPT, '--data', data_dir, '--id', 'c1', '--out', out_dir])
    files3 = sorted(os.listdir(out_dir))
    check(res3.returncode == 0 and 'raft-paper.md' not in files3 and 'distributed-systems-notes.md' in files3,
          'stale files removed on narrower re-export', files3)

    # 8. Safety guard: refuses non-empty directory without .digress-export marker
    unsafe_dir = os.path.join(tmp, 'unsafe')
    os.makedirs(unsafe_dir, exist_ok=True)
    with open(os.path.join(unsafe_dir, 'important.txt'), 'w', encoding='utf-8') as f:
        f.write('do not touch')
    res_unsafe = run_node([SCRIPT, '--data', data_dir, '--folder', 'Study', '--out', unsafe_dir])
    check(res_unsafe.returncode != 0 and os.path.exists(os.path.join(unsafe_dir, 'important.txt')),
          'refuses to overwrite non-empty directory without marker', res_unsafe.stderr)
finally:
    shutil.rmtree(tmp, ignore_errors=True)

if fails:
    print(f'\n{len(fails)} failure(s):', fails)
    sys.exit(1)
print('\nAll export-md checks passed.')
