# SEC transport workspace candidate

This branch extends the already installed HY2 SEC integration using the exact
pinned core and QUIC dependency. It does not publish firmware or alter `next`.

The isolated candidate reuses per-leader submission metadata storage. Every
leader owns a separate workspace through all result copies and notifications;
leadership handoff does not transfer mutable storage still being used. The used
range is cleared before returning storage to the pool. Queue depth, payloads,
session lifecycle, authentication, TLS negotiation and software fallback stay
unchanged. `ZX279133_SEC_WORKSPACE_POOL=0` is a constructor-time comparison flag.

The cloud build records old/new compiler and allocation evidence, exercises
concurrent handoff and failure isolation under the race detector, tests ARM64
fallback under QEMU, and verifies full TCP upload/download hashes against stock
HY2 and TLS peers. Host kTLS upgrade counters do not emulate ZTE SEC hardware.

No candidate is promoted solely on the synthetic allocation result. Real-device
hardware interop and isolated CPU-per-byte comparisons are required first.
The existing production configuration, DNS/RTC policy, dual-stack failover and
official firmware schedules are outside this candidate.
