#!/usr/bin/env python3
"""Apply narrow QUIC SEC integration to pinned, disposable source copies."""
import hashlib
import json
import shutil
import subprocess
import sys
from pathlib import Path

here = Path(__file__).resolve().parent
core, quic, record = map(Path, sys.argv[1:4])
record.mkdir(parents=True, exist_ok=True)
changes = []

def edit(root, name, replacements):
    p = root / name
    before = p.read_bytes()
    text = before.decode()
    for old, new, count in replacements:
        if text.count(old) != count:
            raise RuntimeError(f"source mismatch {p}: expected {count} occurrences of {old!r}")
        text = text.replace(old, new)
    p.write_text(text)
    changes.append({"path": str(p), "before": hashlib.sha256(before).hexdigest(), "after": hashlib.sha256(p.read_bytes()).hexdigest()})

edit(quic, "internal/handshake/cipher_suite.go", [("aead, err := cipher.NewGCM(aes)", "aead, err := newQUICGCM(aes, key)", 1)])
edit(quic, "internal/handshake/updatable_aead.go", [
    ('if a.prevRcvAEAD != nil {\n\t\ta.logger.Debugf("Dropping key phase', 'if a.prevRcvAEAD != nil {\n\t\tcloseQUICCipher(a.prevRcvAEAD)\n\t\ta.logger.Debugf("Dropping key phase', 1),
    ('\ta.sendAEAD = a.nextSendAEAD', '\tcloseQUICCipher(a.sendAEAD)\n\ta.sendAEAD = a.nextSendAEAD', 1),
    ('\t\ta.prevRcvAEAD = nil', '\t\tcloseQUICCipher(a.prevRcvAEAD)\n\t\ta.prevRcvAEAD = nil', 1),
    ('\ta.rcvAEAD = createAEAD(suite, trafficSecret, a.version)', '\tcloseQUICCipher(a.rcvAEAD)\n\tcloseQUICCipher(a.nextRcvAEAD)\n\ta.rcvAEAD = createAEAD(suite, trafficSecret, a.version)', 1),
    ('\ta.sendAEAD = createAEAD(suite, trafficSecret, a.version)', '\tcloseQUICCipher(a.sendAEAD)\n\tcloseQUICCipher(a.nextSendAEAD)\n\ta.sendAEAD = createAEAD(suite, trafficSecret, a.version)', 1),
])
edit(quic, "internal/handshake/crypto_setup.go", [
    ('\th.initialSealer = initialSealer\n\th.initialOpener = initialOpener', '\tcloseQUICCipher(h.initialSealer)\n\tcloseQUICCipher(h.initialOpener)\n\th.initialSealer = initialSealer\n\th.initialOpener = initialOpener', 1),
    ('\th.zeroRTTSealer = nil', '\tcloseQUICCipher(h.zeroRTTSealer)\n\th.zeroRTTSealer = nil', 2),
    ('\t\th.zeroRTTOpener = nil', '\t\tcloseQUICCipher(h.zeroRTTOpener)\n\t\th.zeroRTTOpener = nil', 1),
    ('\th.initialOpener = nil\n\th.initialSealer = nil', '\tcloseQUICCipher(h.initialOpener)\n\tcloseQUICCipher(h.initialSealer)\n\th.initialOpener = nil\n\th.initialSealer = nil', 1),
    ('\t\th.handshakeOpener = nil\n\t\th.handshakeSealer = nil', '\t\tcloseQUICCipher(h.handshakeOpener)\n\t\tcloseQUICCipher(h.handshakeSealer)\n\t\th.handshakeOpener = nil\n\t\th.handshakeSealer = nil', 1),
])
edit(quic, "connection.go", [
    ('func (c *Conn) handleCloseError(closeErr *closeError) {', 'func (c *Conn) handleCloseError(closeErr *closeError) {\n\t// CONNECTION_CLOSE is encrypted after cryptoSetup.Close. Release only\n\t// after this owner has finished creating the final close packet.\n\tdefer func() {\n\t\tif r, ok := c.cryptoStreamHandler.(interface{ ReleaseQUICSECResources() }); ok {\n\t\t\tr.ReleaseQUICSECResources()\n\t\t}\n\t}()', 1),
])

for name in ("quic_zxsec_enabled.go", "quic_zxsec_disabled.go", "quic_zxsec_lifecycle.go", "quic_zxsec_test.go"):
    shutil.copy2(here / name, quic / "internal/handshake" / name)
shutil.copy2(here / "quic_zxsec_close_test.go", quic / "quic_zxsec_close_test.go")
shutil.copy2(here / "quic_sec_sdk.go", core / "third_party/go-zx279133-sec/quic_sec.go")
edit(core, "common/zxsec/aead.go", [
    ('\tDataplane            zx279133sec.TelemetrySnapshot', '\tQUIC                 zx279133sec.QUICSECTelemetry `json:"quic"`\n\tDataplane            zx279133sec.TelemetrySnapshot', 1),
    ('\t\tDataplane:            zx279133sec.SnapshotTelemetry(),', '\t\tQUIC:                 zx279133sec.SnapshotQUICSEC(),\n\t\tDataplane:            zx279133sec.SnapshotTelemetry(),', 1),
    ('\tzx279133sec.ResetTelemetry()', '\tzx279133sec.ResetQUICSEC()\n\tzx279133sec.ResetTelemetry()', 1),
])
subprocess.run(["go", "mod", "edit", "-replace=github.com/sagernet/quic-go=" + str(quic.resolve())], cwd=core, check=True)
subprocess.run(["go", "mod", "edit", "-require=zte/zx279133sec@v0.0.0"], cwd=quic, check=True)
files = [core / "common/zxsec/aead.go", core / "third_party/go-zx279133-sec/quic_sec.go", quic / "connection.go", quic / "quic_zxsec_close_test.go"] + list((quic / "internal/handshake").glob("*.go"))
subprocess.run(["gofmt", "-w"] + list(map(str, files)), check=True)
(record / "source-changes.json").write_text(json.dumps(changes, indent=2))
