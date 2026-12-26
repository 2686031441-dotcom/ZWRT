# Experimental Go standard-library SEC bridge with lazy initialization

This revision creates the provider state and extracts/copies key material only
on the first eligible payload. A short-only AEAD never allocates a provider state
or copies a software fallback object. An atomic pointer publishes a separately
allocated holder whose sync.Once initializes the provider. The GCM itself has no
embedded lock, preserving Go's standard pre-use nonce-wrapper copies. The fallback
is constructed field-by-field and never copies synchronization state.
The cloud run compares constructor allocations against the first eager candidate.

Pinned core: sing-box-zte 7dc83ce5f2b4884a039b2561b5251a5762643831.
Pinned toolchain: Go 1.26.11. Reconstruct the installed HY2 lifecycle and
secbuf.1 workspace baseline before applying this candidate.

The Go -overlay mapping is scoped to this build. It adds a provider registration
bridge at the generic AES-GCM implementation, using the application's existing
ZX279133 SDK, device arena, slots, counters and submission path. A separate
NewGCMWithoutZXSEC entrance is used by that SDK and by the provided standard
software object. This prevents fallback reentry and duplicate hardware backends.

The standard library retains nonce/tag/overlap validation and authentication
failure output clearing. Nonstandard nonce/tag sizes, FIPS mode, unsupported
platforms, CPU AES implementations and unavailable providers use the original
implementation. The existing 512 B PD0 threshold is unchanged. SDK error and
slot-pressure fallback remain in the SDK. No waiting timer is introduced.

Existing QUIC sessions retain explicit owner-driven close. Extra standard-library
objects follow the existing SDK finalizer as the Go AEAD interface has no Close
method; added sessions have a 64-session ceiling and separate active/released
counters. This candidate must also be checked for session pressure and GC recovery
before any promotion. ZXSEC_STDLIB=0 disables just the newly registered provider,
retaining the already installed SDK hooks for an on/off comparison.

Cloud tests establish build, standard API semantics, concurrent initialization,
fallback, protocol interoperability and ARM64 software fallback. They do not
emulate the SEC hardware or prove a performance gain. The hardware probe and
isolated same-binary on/off CPU-per-byte comparisons are required separately.

This lab branch does not publish firmware, alter the official next branch or
its schedules, or modify production DNS/RTC/routing/failover settings. No node
credentials are included. Candidate binaries are not promoted automatically.
