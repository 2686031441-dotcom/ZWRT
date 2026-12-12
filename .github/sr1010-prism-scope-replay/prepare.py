"""Prepare pinned public source and the exact seven overlays on a cloud runner."""
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import tarfile
import urllib.request

workspace = Path(os.environ['GITHUB_WORKSPACE'])
bundle = workspace / '.github/sr1010-prism-scope-replay'
record = workspace / 'build-record'
record.mkdir(exist_ok=True)
manifest = json.loads((bundle / 'manifest.json').read_text())
assert manifest['source_commit'] == '35c819cf53f9d84e88ee542c8301fb35ae076c81'
assert len(manifest['overlays']) == 7
root = Path(os.environ['RUNNER_TEMP']) / 'prism-scope-replay'
root.mkdir(exist_ok=True)
request = urllib.request.Request(manifest['source_archive_url'], headers={'User-Agent': 'SR1010-pinned-source-replay'})
with urllib.request.urlopen(request, timeout=90) as response:
    archive = response.read(32 * 1024 * 1024 + 1)
assert len(archive) <= 32 * 1024 * 1024, 'Unexpected upstream archive size'
actual = hashlib.sha256(archive).hexdigest()
(record / 'source-archive-sha256.txt').write_text(actual + '\n')
assert actual == manifest['source_archive_sha256'], 'Pinned source archive checksum mismatch'
prefix = 'mihomo-zte-' + manifest['source_commit']
with tarfile.open(fileobj=io.BytesIO(archive), mode='r:gz') as source_tar:
    for member in source_tar.getmembers():
        p = Path(member.name)
        assert not p.is_absolute() and '..' not in p.parts
        assert p.parts[0] == prefix
    source_tar.extractall(root, filter='data')
source = root / 'src'
assert not source.exists()
(root / prefix).rename(source)
applied = []
for item in manifest['overlays']:
    relative = Path(item['path'])
    assert not relative.is_absolute() and '..' not in relative.parts
    data = (bundle / 'overlay' / relative).read_bytes()
    assert len(data) == item['bytes']
    assert hashlib.sha256(data).hexdigest() == item['sha256']
    dest = source / relative
    before = hashlib.sha256(dest.read_bytes()).hexdigest() if dest.exists() else None
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(data)
    applied.append({**item, 'base_sha256': before})
(record / 'applied-overlays.json').write_text(json.dumps(applied, indent=2) + '\n')
shutil.copyfile(bundle / 'manifest.json', record / 'input-manifest.json')
provenance = {
    'source_commit': manifest['source_commit'], 'source_archive_sha256': actual,
    'workflow_commit': os.environ['GITHUB_SHA'],
    'run_url': f"https://github.com/{os.environ['GITHUB_REPOSITORY']}/actions/runs/{os.environ['GITHUB_RUN_ID']}",
    'scope': manifest['scope'], 'router_contacted': False, 'firmware_built': False,
}
(record / 'provenance.json').write_text(json.dumps(provenance, indent=2) + '\n')
with open(os.environ['GITHUB_ENV'], 'a') as env:
    env.write(f'PRISM_SOURCE_DIR={source}\n')
print('PINNED_SOURCE_AND_SEVEN_OVERLAYS_VERIFIED')
