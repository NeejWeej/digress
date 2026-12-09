"""Mechanical checks keeping plain-text docs (AGENTS.md, agents/*.md, README.md, docs/*.md) in sync with code.
Checks:
  1. Every file in agents/ is listed in AGENTS.md.
  2. Every relative markdown link resolves to an existing file or directory.
  3. Every backticked repo path (web/, server/, tests/, demo/, docs/, agents/) refers to a real file.
Fast (<0.2s), no browser needed. Asserts and exits non-zero."""
import glob, json, os, re, subprocess, sys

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
PATH_RE = re.compile(r'`((?:web|server|tests|demo|docs|agents|scripts)/[A-Za-z0-9_./-]+\.[A-Za-z0-9]+)`')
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

# 4. Backticked camelCase / ALL_CAPS_WITH_UNDERSCORE code symbols in AGENTS.md and agents/*.md exist in code
CODE_EXTS = ('.js', '.mjs', '.html', '.css', '.py', '.json')
code_tokens = set()
TOK_RE = re.compile(r'\b[A-Za-z_][A-Za-z0-9_]*\b')
for top in ('web', 'server', 'demo', 'scripts', 'extension', 'tests'):
    base = os.path.join(ROOT, top)
    if not os.path.isdir(base):
        continue
    for dp, dns, fns in os.walk(base):
        dns[:] = [d for d in dns if d not in ('node_modules', '.artifacts', '__pycache__')]
        for fn in fns:
            if fn.endswith(CODE_EXTS):
                try:
                    code_tokens.update(TOK_RE.findall(open(os.path.join(dp, fn), encoding='utf-8', errors='ignore').read()))
                except OSError:
                    pass

SYM_RE = re.compile(r'`([a-z][a-z0-9]*[A-Z][A-Za-z0-9]*|[A-Z][A-Z0-9]+_[A-Z0-9_]+)(?:\(\))?`')
WEB_API_ALLOW = {
    'CompressionStream', 'DecompressionStream', 'BroadcastChannel', 'ResizeObserver',
    'IntersectionObserver', 'MutationObserver', 'AbortController', 'AbortSignal',
    'localStorage', 'sessionStorage', 'requestAnimationFrame', 'setTimeout', 'clearTimeout',
    'getBoundingClientRect', 'scrollIntoView', 'replaceState', 'pushState', 'preventDefault',
    'stopPropagation', 'addEventListener', 'querySelector', 'querySelectorAll', 'createElement',
    'insertAdjacentHTML', 'textContent', 'innerHTML', 'innerText', 'scrollTop', 'scrollLeft',
    'offsetWidth', 'offsetHeight', 'clientWidth', 'clientHeight', 'beforeunload', 'pagehide',
    'pageshow', 'visibilitychange', 'hashchange', 'pointerdown', 'keydown', 'keyup',
    'Content-Security-Policy', 'X-Forwarded-For',
}
agent_files = [os.path.join(ROOT, 'AGENTS.md'), *sorted(glob.glob(os.path.join(ROOT, 'agents', '*.md')))]
stale_syms = []
for f in agent_files:
    text = open(f, encoding='utf-8').read()
    for sym in sorted(set(SYM_RE.findall(text))):
        if sym in WEB_API_ALLOW or sym in code_tokens:
            continue
        stale_syms.append(f'{os.path.relpath(f, ROOT)}: `{sym}`')
check(not stale_syms, 'all backticked code symbols in AGENTS.md and agents/*.md exist in code', stale_syms)

# 5. WIDGET_CONTRACT and PROMPTS.floatWidget stay in sync with widget.js, float-widget.js, and styles.css
prompts_dump = json.loads(subprocess.check_output(
    ['node', '-e',
     'const fs=require("fs"),vm=require("vm");'
     'const s=fs.readFileSync(process.argv[1],"utf8");'
     'const o=vm.runInNewContext(s+"\\n({WIDGET_CONTRACT,howDigress:PROMPTS.howDigress,floatWidget:PROMPTS.floatWidget.system});",{});'
     'console.log(JSON.stringify(o));',
     os.path.join(ROOT, 'web', 'prompts.js')],
    text=True,
))
wc = prompts_dump['WIDGET_CONTRACT']
fw = prompts_dump['floatWidget']
hd = prompts_dump['howDigress']
widget_js = open(os.path.join(ROOT, 'web', 'js', 'widget.js'), encoding='utf-8').read()
float_js = open(os.path.join(ROOT, 'web', 'js', 'float-widget.js'), encoding='utf-8').read()
styles_css = open(os.path.join(ROOT, 'web', 'styles.css'), encoding='utf-8').read()

# Event attributes: exact match with DOMPurify ADD_ATTR in widget.js
prompt_attrs = set(re.findall(r'\bdata-[a-z]+\b', wc))
m_add = re.search(r'ADD_ATTR:\s*\[([^\]]+)\]', widget_js)
runtime_attrs = set(re.findall(r"'([^']+)'", m_add.group(1))) if m_add else set()
check(prompt_attrs == runtime_attrs and bool(prompt_attrs),
      'WIDGET_CONTRACT data-* event attributes match widget.js ADD_ATTR',
      f'prompt={sorted(prompt_attrs)} runtime={sorted(runtime_attrs)}')

# QuickJS guest helpers & lifecycle hooks
missing_helpers = [h for h in ('esc', 'tex', 'layout') if f'{h}(' not in wc or f'function {h}(' not in widget_js]
check(not missing_helpers, 'WIDGET_CONTRACT guest helpers (esc, tex, layout) exist in widget.js', missing_helpers)
missing_hooks = [h for h in ('init', 'view', 'update', 'step', 'tick') if f'{h}(' not in wc or not re.search(rf'\b{h}\b', widget_js)]
check(not missing_hooks, 'WIDGET_CONTRACT lifecycle hooks (init/view/update/step/tick) exist in widget.js', missing_hooks)

# Layout classes & theme CSS variables advertised in WIDGET_CONTRACT exist in styles.css
prompt_wclasses = sorted(set(re.findall(r'\bw-[a-z]+\b', wc)))
missing_wclasses = [c for c in prompt_wclasses if f'.{c}' not in styles_css]
check(bool(prompt_wclasses) and not missing_wclasses,
      'WIDGET_CONTRACT w-* layout classes exist in web/styles.css', missing_wclasses)
prompt_vars = sorted(set(re.findall(r'var\((--[a-z0-9-]+)\)', wc)))
missing_vars = [v for v in prompt_vars if v not in styles_css]
check(bool(prompt_vars) and not missing_vars,
      'WIDGET_CONTRACT CSS variables exist in web/styles.css', missing_vars)

# Floating-widget env contract: documented in PROMPTS.floatWidget, matches readEnv() keys, absent from chat howDigress
fw_env_props = set(re.findall(r'\benv\.([a-z]+)\b', fw))
m_env = re.search(r'function readEnv\(\)[\s\S]*?return\s*\{([\s\S]*?)\};', float_js)
runtime_env_props = set(re.findall(r'^\s*([a-z]+)\s*:', m_env.group(1), re.M)) if m_env else set()
check(fw_env_props == runtime_env_props and bool(fw_env_props),
      'PROMPTS.floatWidget env.* keys match readEnv() in float-widget.js',
      f'prompt={sorted(fw_env_props)} runtime={sorted(runtime_env_props)}')
check('env.doc' not in hd and 'env.conv' not in hd,
      'floating-widget env contract is not duplicated in chat howDigress')

print('\nall passed' if not fails else f'\n{len(fails)} failed: {fails}')
sys.exit(1 if fails else 0)
