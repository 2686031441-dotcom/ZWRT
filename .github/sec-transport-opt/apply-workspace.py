import hashlib
import json
import shutil
import sys
from pathlib import Path

here = Path(__file__).resolve().parent
core, record = map(Path, sys.argv[1:3])
sdk = core / 'third_party/go-zx279133-sec'
target = sdk / 'batch_coalescer.go'
before = target.read_bytes()
expected = (here / 'baseline-batch_coalescer.go').read_bytes()
if before != expected:
    raise RuntimeError('coalescer source differs from pinned baseline')
for name in ['batch_coalescer.go', 'batch_workspace_test.go', 'batch_workspace_bench_test.go']:
    shutil.copy2(here / name, sdk / name)
(record / 'workspace-source.json').write_text(json.dumps({'before': hashlib.sha256(before).hexdigest(), 'after': hashlib.sha256(target.read_bytes()).hexdigest()}, indent=2))
