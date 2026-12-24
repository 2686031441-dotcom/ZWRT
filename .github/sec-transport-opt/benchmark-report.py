import json
from pathlib import Path
import re
import statistics
import sys

root = Path(sys.argv[1])
def parse(name):
    rows = {}
    for line in (root / name).read_text().splitlines():
        match = re.match(r'(BenchmarkSECSubmit\w+)-\d+\s+\d+\s+([\d.]+) ns/op\s+(\d+) B/op\s+(\d+) allocs/op', line)
        if match:
            rows.setdefault(match[1], []).append({'ns_op': float(match[2]), 'bytes_op': int(match[3]), 'allocs_op': int(match[4])})
    assert rows, name
    return {key: {metric: statistics.median(r[metric] for r in values) for metric in values[0]} for key, values in rows.items()}
before, after = parse('workspace-control-bench.txt'), parse('workspace-candidate-bench.txt')
assert set(before) == set(after)
single = 'BenchmarkSECSubmitSingle'
assert before[single]['bytes_op'] > 0, 'baseline allocation hypothesis not reproduced'
assert after[single]['bytes_op'] <= before[single]['bytes_op'] * .25, 'candidate does not substantially reduce allocations'
report = {'control': before, 'candidate': after, 'allocation_gate_passed': True, 'limitation': 'Synthetic scheduler benchmark does not predict whole-router speedup.'}
(root / 'workspace-benchmark.json').write_text(json.dumps(report, indent=2))
print(json.dumps(report, indent=2))
