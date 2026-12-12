import base64, hashlib, io, json, os, subprocess, tarfile, urllib.request
from pathlib import Path
root=Path.cwd(); package=Path(__file__).resolve().parent
manifest=json.loads((package/'manifest.json').read_text())
record=root/'build-record';record.mkdir(exist_ok=True)
def digest(b):return hashlib.sha256(b).hexdigest()
def extract(b,dest,strip=False):
    with tarfile.open(fileobj=io.BytesIO(b),mode='r:gz') as t:
        for m in t.getmembers():
            if not (m.isdir() or m.isfile()):raise ValueError('Unsupported archive entry: '+m.name)
            parts=Path(m.name).parts
            if '..' in parts or Path(m.name).is_absolute():raise ValueError(m.name)
            if strip:parts=parts[1:]
            if not parts:continue
            target=dest.joinpath(*parts);target.resolve().relative_to(dest.resolve())
            if m.isdir():target.mkdir(parents=True,exist_ok=True)
            else:
                target.parent.mkdir(parents=True,exist_ok=True)
                target.write_bytes(t.extractfile(m).read())
url='https://codeload.github.com/v62p7w24s9-pixel/mihomo-zte/tar.gz/'+manifest['source_commit']
with urllib.request.urlopen(url,timeout=90) as r:base=r.read()
assert digest(base)==manifest['base_sha256'],'Base archive mismatch'
source=root/'prism-source';source.mkdir(exist_ok=True);extract(base,source,True)
patch=package/'prism-35c819c-integration.patch'
assert digest(patch.read_bytes())==manifest['reviewable_patch_sha256']
subprocess.run(['git','apply','--directory=prism-source','--check',str(patch)],cwd=root,check=True)
subprocess.run(['git','apply','--directory=prism-source',str(patch)],cwd=root,check=True)
overlay=base64.b64decode((package/'overlay.tar.gz.b64').read_text(),validate=False)
assert digest(overlay)==manifest['overlay_sha256'],'Overlay archive mismatch'
work=root/'integration-input';work.mkdir(exist_ok=True);extract(overlay,work)
for f in manifest['files']:
    b=(work/f['path']).read_bytes();assert digest(b)==f['sha256'] and len(b)==f['bytes']
    if f['path'].startswith('overlay/'):
        target=source/f['path'][8:];assert target.read_bytes()==b,'Readable patch and overlay differ: '+str(target)
(record/'input-manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
with open(os.environ['GITHUB_ENV'],'a') as f:f.write('PRISM_SOURCE_DIR='+str(source)+'\n')
print('PINNED_BASE_AND_ALL_INTEGRATION_FILES_VERIFIED',len(manifest['files']))
