# G7615AV5 Lite channel

This extends the existing `2686031441-dotcom/ZWRT` repository. Both boards use
official `fxfall/ZWRT` `next`, with separate device configurations, builds,
release ownership and update checks. All existing SR1010 Max files are preserved.

## Current state: compilation paused

`profile.json` has `schedule_enabled: false`. The AV5 workflow records the intended
05:00 Asia/Shanghai schedule (`0 21 * * *` UTC), but scheduled runs only validate
controls while this flag is false. No firmware compilation or release is started
by installing these files. There is no AV5 push-triggered build.

Wait for the user's later explicit request after the current Star build finishes.
Then a manual AV5 run requires `confirm_build: true`. The schedule can subsequently
be enabled by setting `schedule_enabled: true`; enabling the schedule does not
change the configuration revision or firmware package selection. Do not dispatch a
build, change a device or install firmware as part of control deployment.

The existing Star 03:00 schedule, optional packages, source synchronization,
publication workflow and global GitHub Latest are unchanged.

## Lite selection

The official `zte_g7615av5` board defaults supply the PON, LAN, MT7916 Wi-Fi,
calibration, FTTR/Mesh and LuCI components. The only explicit addition is
`luci-app-fwupdate`, which pulls in `fwupdate`. Required hardware and UI packages
are checked after configuration and against the built package manifest. Prism,
Flowproxy, LXC, Samba and the application store are excluded from this Lite profile.

Edit only this directory's `profile.json` to change AV5 package additions. Bump
`config_revision` for package or firmware configuration changes. Star keeps using
its existing `.github/cloud-build/scheduled-inputs.json` and independent inputs.
Dependency resolution still happens against that build's official source and
pinned feeds; a future upstream removal/change fails validation instead of silently
dropping required packages.

## Source and version

At each enabled AV5 build, freeze the then-current official `next` SHA, check out
that exact source with full history and use the official pinned feeds. Do not push
the source back into the shared fork's `next` branch. Thus an AV5 run cannot race
Star's existing synchronization step. Different build times can use different
official commits; the true source SHA is recorded with every output.

AV5 versions have the form `r<official-count>+<config_revision>-<official-SHA10>`.
Both `CONFIG_VERSION_CODE` (installed release) and make's `REVISION` (fwtool
metadata) receive this value. The official count/SHA are retained separately in
the build record. This lets a deliberate package-only revision be detected without
inventing a new upstream SHA. Unchanged source/configuration skips publication;
downgrades or changed packages without a higher config revision are rejected.

The verified source-download cache is shared with Star. Compiler caching is also
enabled by default for manual and scheduled AV5 builds, with an optional manual
`ccache: false` opt-out. The seed selects BOTH `CONFIG_DEVEL` and `CONFIG_CCACHE`;
the compiler uses the source-root `.ccache` directory and
`CCACHE_COMPILERCHECK=content`. No sloppiness overrides are enabled. The cache has
a 15 GB growth limit (not preallocated), is restored only after source checkout, and statistics from the
actual build compiler-cache binary are retained in the build record and summary.

The shared compiler-cache restore prefix is
`zwrt-ccache-v1-<runner.os>-zte-zx279133-`, with `<run-id>-<attempt>` appended for
each new save. Star must use the same prefix and `.ccache` path to participate;
merely installing ccache in its runner does not enable cross-device reuse. Both
devices can then restore the most recent platform cache and add their results.
ccache itself validates source, compiler contents and compile options; a cache
match is not assumed just because the board platform is the same. Concurrent
builds use distinct immutable save keys, so their results cannot overwrite each
other; overlapping saves can have different incremental entries and affect hit
rates. GitHub cache eviction can also remove old entries.

Each runner retains its own configuration, toolchain, build directories and
artifacts. No writable build directory or target image is shared across boards.

The first real configuration check exposed the upstream dependency of VERSIONOPT
on IMAGEOPT. The seed now enables both, disables version/revision additions to
output filenames, and checks the resolved values before compilation. This keeps
stable artifact names while retaining the explicit updater revision inside the
installed release and firmware metadata.

## Independent updates in one repository

Star continues using the repository's global `/releases/latest` endpoint.
AV5 releases use unique tags `g7615av5-lite-next-<run-id>-<attempt>` with
`make_latest: false`. AV5's updater uses this distinct URL:

```
https://raw.githubusercontent.com/2686031441-dotcom/ZWRT/next/.github/cloud-build/av5/channel.json
```

The official updater supports `api_url`; no upstream plugin source patch is
needed. `channel.json` is created only after the first successful AV5 publication.
It is a GitHub Release-shaped manifest containing exactly one AV5 update image,
its GitHub download URL and SHA256 digest. It never lists Star images or the
rescue initramfs. The automatic option only checks for updates; installing a
firmware update still requires the user's confirmation in LuCI.

The currently installed original Lite firmware has no update plugin. Installing
the first new image with the plugin is a separate, later manual device operation.
Deploying workflow files does not add the plugin to a running device.

## Publication and retirement

Verification/download jobs have read-only permissions; only publication and
cleanup jobs have repository write permission. The publisher checks the exact
trusted AV5 build, source provenance, configuration, package ABI, firmware footer,
archive structure, bare FIT hashes, model and 16 MiB/217 MiB partition layout.
Collection also extracts the filesystem to verify its actual updater URL and
installed revision. This does not replace a later on-device upgrade/boot test.

Upload to an owned draft, verify every asset digest/size, then publish the release
without changing global Latest. Update only the AV5 channel file using its content
SHA as a concurrency lease. Upload/write conflicts leave the old AV5 pointer and
old files in place. A visible release can be retried if the pointer write failed.

After confirming the new pointer, allow a 15-minute CDN/cache grace period, then
retire only superseded releases with BOTH the AV5-owned tag pattern and ownership
marker. Never delete Star releases, global Latest, the current AV5 release,
unmarked manual releases or drafts. The normal steady state is one current AV5
release and Star's separately managed current release. The grace period temporarily
retains the previous AV5 package so a cached old update manifest still works.

Release failures never trigger cleanup. The pointer commit uses `[skip ci]`, and
the workflow token avoids recursive build/publish runs. If interrupted cleanup
leaves an old AV5 release, retry cleanup/publication after inspecting the existing
channel; retaining an extra old package is preferable to deleting the active one.

## Local checks only

From the repository root on Linux with a modern Node runtime:

```
node --test .github/cloud-build/test-*.mjs .github/cloud-build/av5/test-*.mjs
bash -n .github/cloud-build/av5/build.sh
actionlint -shellcheck= -pyflakes= .github/workflows/build-g7615av5-lite.yml .github/workflows/publish-g7615av5-lite.yml
```

These tests use fixtures and mocked GitHub requests. They do not compile firmware,
upload releases, modify network adapters or connect to any router. Before changing
the default branch, also compare all existing Star control files with the saved
baseline; additions alone must not alter their blob hashes.

The local 15G compiler-cache limit does not change the repository's GitHub cache
storage quota. GitHub stores separate compressed snapshots and can evict old ones
when the repository quota is reached; restoring a large cache also adds transfer
and extraction time. This limit is shared by both device build entry points.
