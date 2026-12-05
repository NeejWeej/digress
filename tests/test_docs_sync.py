"""Mechanical checks keeping plain-text docs (AGENTS.md, agents/*.md, README.md, docs/*.md) in sync with code.
Checks:
  1. Every file in agents/ is listed in AGENTS.md.
  2. Every relative markdown link resolves to an existing file or directory.
  3. Every backticked repo path (web/, server/, tests/, demo/, docs/, agents/) refers to a real file.
Fast (<0.2s), no browser needed. Asserts and exits non-zero."""
import glob, os, re, sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
fails = []

def check(ok, what, detail=''):
    print(('ok   ' if ok else 'FAIL ') + what, '' if ok else str(detail)[:400])
    if not ok: fails.append(what)

doc_files = [
    os.path.join(ROOT, 'AGENTS.md'),
    os.path.join(ROOT, 'README.md'),
    *sorted(glob.glob(os.path.join(ROOT, 'agents', '*.md'))),
    *sorted(glob.glob(os.path.join(ROOT, 'docs', '*.md'))),
]
doc_files = [p for p in doc_files if os.path.exists(p)]

# 1. Every file in agents/*.md is indexed in AGENTS.md
agents_md = open(os.path.join(ROOT, 'AGENTS.md'), encoding='utf-8').read()
missing_index = []
for p in sorted(glob.glob(os.path.join(ROOT, 'agents', '*.md'))):
    name = os.path.basename(p)
    if f'`{name}`' not in agents_md and f'agents/{name}' not in agents_md:
        missing_index.append(name)
check(not missing_index, 'every agents/*.md file is listed in AGENTS.md', missing_index)

# 2. Relative markdown links resolve (ignoring inline code spans & fenced code blocks)
CODE_SPAN_RE = re.compile(r'```[\s\S]*?```|`[^`\n]+`')
LINK_RE = re.compile(r'\[[^\]]*\]\(([^)]+)\)')
broken_links = []
for f in doc_files:
    text = CODE_SPAN_RE.sub('', open(f, encoding='utf-8').read())
    base = os.path.dirname(f)
    for raw in LINK_RE.findall(text):
        target = raw.strip().split()[0]
        if not target or target.startswith(('#', 'http://', 'https://', 'mailto:', 'file:')):
            continue
        path_only = target.split('#', 1)[0].split('?', 1)[0]
        if not path_only or '*' in path_only or '<' in path_only:
            continue
        resolved = os.path.normpath(os.path.join(base, path_only))
        if not os.path.exists(resolved):
            broken_links.append(f'{os.path.relpath(f, ROOT)} -> {target}')
check(not broken_links, 'all relative markdown links in docs resolve to existing files', broken_links)

# 3. Backticked repo file paths exist on disk
PATH_RE = re.compile(r'`((?:web|server|tests|demo|docs|agents)/[A-Za-z0-9_./-]+\.[A-Za-z0-9]+)`')
GENERATED_ALLOW = {'demo/tools.json', 'demo/guide.json', 'demo/_headers', 'tests/requirements.txt'}
missing_paths = []
for f in doc_files:
    text = open(f, encoding='utf-8').read()
    for rel in PATH_RE.findall(text):
        if '*' in rel or rel.startswith('tests/.artifacts/') or rel in GENERATED_ALLOW:
            continue
        if not os.path.exists(os.path.join(ROOT, rel)):
            missing_paths.append(f'{os.path.relpath(f, ROOT)}: `{rel}`')
check(not missing_paths, 'all backticked repo file paths in docs exist on disk', missing_paths)

print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
sys.exit(1 if fails else 0)
