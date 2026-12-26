"""Pinned Go overlay plus a single shared SEC provider; no shared toolchain writes."""
import hashlib
import json
import shutil
import subprocess
import sys
from pathlib import Path

here = Path(__file__).resolve().parent
core, out, record = map(Path, sys.argv[1:4])
out.mkdir(parents=True, exist_ok=True)
record.mkdir(parents=True, exist_ok=True)
goroot = Path(subprocess.check_output(['go', 'env', 'GOROOT'], text=True).strip())
mapping = {}
changes = []

def replace(text, old, new, n=1):
    if text.count(old) != n:
        raise RuntimeError(f'unsupported pinned source: {old!r} count={text.count(old)} expected={n}')
    return text.replace(old, new)

def change_std(path, edits):
    original = (goroot / 'src' / path).read_bytes()
    text = original.decode()
    for old, new in edits:
        text = replace(text, old, new)
    dst = out / path.replace('/', '__')
    dst.write_text(text)
    mapping[str(goroot / 'src' / path)] = str(dst.resolve())
    changes.append({'path': path, 'before': hashlib.sha256(original).hexdigest(), 'after': hashlib.sha256(dst.read_bytes()).hexdigest()})

change_std('crypto/internal/fips140/aes/gcm/gcm.go', [
    ('\t"errors"\n', '\t"errors"\n\t"unsafe"\n'),
    ('\tgcmPlatformData\n', '\tgcmPlatformData\n\tzxsec unsafe.Pointer // atomically published *zxSecState, nil before first eligible operation\n\tzxsecBypass bool\n'),
])
change_std('crypto/internal/fips140/aes/gcm/gcm_asm.go', [
    ('\t\tsealGeneric(out, g, nonce, plaintext, data)', '\t\tif s := g.zxSecForPayload(len(plaintext)); s != nil {\n\t\t\tif handled, _ := s.crypt(out, nonce, plaintext, data, false); handled { return }\n\t\t}\n\t\tsealGeneric(out, g, nonce, plaintext, data)'),
    ('\t\treturn openGeneric(out, g, nonce, ciphertext, data)', '\t\tif s := g.zxSecForPayload(len(ciphertext)-g.tagSize); s != nil {\n\t\t\tif handled, valid := s.crypt(out, nonce, ciphertext, data, true); handled {\n\t\t\t\tif !valid { return errOpen }; return nil\n\t\t\t}\n\t\t}\n\t\treturn openGeneric(out, g, nonce, ciphertext, data)'),
])
for name, target in [('zxsec_bridge.go', 'crypto/internal/fips140/aes/gcm/zxsec_bridge.go'), ('zxsec_cipher.go', 'crypto/cipher/zxsec_cipher.go')]:
    dst = out / name
    shutil.copyfile(here / name, dst)
    mapping[str(goroot / 'src' / target)] = str(dst.resolve())

sdk = core / 'third_party/go-zx279133-sec'
path = sdk / 'sec_linux.go'
text = path.read_text()
text = replace(text, 'sw, err := cipher.NewGCM(blk)', 'sw, err := cipher.NewGCMWithoutZXSEC(blk)')
text = replace(text, '\tif DisabledByEnv() {\n\t\treturn sw, nil\n\t}\n\n\tvar alg uint32', '''\ta, err := NewAESGCMWithSoftwareFallback(key, sw, minHWBytes)
\tif err != nil { return sw, nil }
\treturn a, nil
}

// NewAESGCMWithSoftwareFallback accepts the standard-library bypass object.
// It never constructs another standard-library AEAD or a second device arena.
func NewAESGCMWithSoftwareFallback(key []byte, sw cipher.AEAD, minHWBytes int) (cipher.AEAD, error) {
\tif sw == nil || sw.NonceSize() != 12 || sw.Overhead() != 16 { return nil, ErrInvalidArg }
\tif DisabledByEnv() { return nil, ErrUnavailable }

\tvar alg uint32''')
start = text.index('func NewAESGCMWithSoftwareFallback(')
end = text.index('\nfunc (g *hwGCM) finalize()', start)
section = text[start:end]
section = replace(section, '\t\treturn sw, nil', '\t\treturn nil, ErrUnavailable', n=3)
text = text[:start] + section + text[end:]
path.write_text(text)
shutil.copyfile(here / 'stdlib_register.go', sdk / 'stdlib_register.go')
shutil.copyfile(here / 'stdlib_bridge_test.go', sdk / 'stdlib_bridge_test.go')

telemetry = core / 'common/zxsec/aead.go'
text = telemetry.read_text()
text = replace(text, 'return cipher.NewGCM(blk)', 'return cipher.NewGCMWithoutZXSEC(blk)')
text = replace(text, '\tQUIC                 zx279133sec.QUICSECTelemetry', '\tStdlib               zx279133sec.StdlibSECTelemetry `json:"stdlib"`\n\tQUIC                 zx279133sec.QUICSECTelemetry')
text = replace(text, '\t\tQUIC:                 zx279133sec.SnapshotQUICSEC(),', '\t\tStdlib:               zx279133sec.SnapshotStdlibSEC(),\n\t\tQUIC:                 zx279133sec.SnapshotQUICSEC(),')
telemetry.write_text(text)
subprocess.run(['gofmt', '-w', str(path), str(telemetry), str(sdk / 'stdlib_register.go'), str(sdk / 'stdlib_bridge_test.go')] + list(mapping.values()), check=True)
(out / 'overlay.json').write_text(json.dumps({'Replace': mapping}, indent=2) + '\n')
(record / 'stdlib-source.json').write_text(json.dumps(changes, indent=2) + '\n')
shutil.copyfile(out / 'overlay.json', record / 'overlay.json')
