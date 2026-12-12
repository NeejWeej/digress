"""Run document search matching, ranking and trail checks directly in Node."""
from pathlib import Path
import subprocess

result = subprocess.run(['node', Path(__file__).with_name('doc_search.mjs')], capture_output=True, text=True)
print(result.stdout + result.stderr)
raise SystemExit(result.returncode)
