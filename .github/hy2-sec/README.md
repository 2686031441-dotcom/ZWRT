# HY2 SEC isolated candidate

This is a separately verified core candidate, not firmware and not an automatic update channel.

- Core source: `v62p7w24s9-pixel/sing-box-zte@7dc83ce5f2b4884a039b2561b5251a5762643831`.
- QUIC source: the core's existing `github.com/sagernet/quic-go@v0.61.0-sing-box-mod.16`.
- Default: use the tracked QUIC SEC factory only when the existing core SEC capability detector confirms hardware AES support. Missing/incompatible hardware retains the stock path. `SINGBOX_QUIC_SEC=0` explicitly disables the integration; `=1` enables isolated software-fallback fixtures.
- Unavailable devices, allocation pressure and short records retain the SDK software fallback.
- Cipher negotiation, TLS verification, packet protection format, nonce construction and QUIC key derivation are unchanged.
- QUIC key disposal explicitly releases owned hardware sessions. Connection-wide cleanup runs only after the connection owner finishes encrypting its final CONNECTION_CLOSE packet.
- `/zxsec.quic` records QUIC constructor/call counts and session ownership. These are not per-operation hardware counters. Read `/zxsec.dataplane` deltas during an isolated workload to measure actual hardware submissions.
- No kernel, NPU microcode, DNS, routing policy, subscription, failover, RTC or firmware publication changes are included.
- Native and QEMU tests validate functionality and software fallback. QEMU does not emulate the ZTE SEC accelerator or prove hardware speedups.
- Both ARM64 files are isolated test candidates. Do not replace a production core merely because a build passed.
- `sec-device-check-arm64` performs ordinary stock-AES-GCM/device interoperability checks with synthetic data, and reports actual hardware counters. It does not use node credentials or alter router policy.

## Artifact history

- Run 51312614774 is withdrawn: its connection-close cleanup ran before the final close packet was encrypted. Do not install its candidate.
- Run 51326344873 fixes that ordering and passed real-device hardware checks, isolated ABBA downloads, and transparent mixed/TUN downloads. It still requires the explicit environment switch.
- The capability-gated build removes the need for a persistent launcher or service-script patch. Preserve the recorded binary hash and source commit when installing it.
