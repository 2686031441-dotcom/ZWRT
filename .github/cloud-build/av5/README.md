# G7615AV5 Lite channel

This extends the existing `2686031441-dotcom/ZWRT` repository. Both boards use
official `fxfall/ZWRT` `nnp`, with separate device configurations, builds,
release ownership and update checks. All existing SR1010 Max files are preserved.

## Current state: daily builds enabled

`profile.json` has `schedule_enabled: true`. AV5 builds are scheduled for
05:00 Asia/Shanghai (`0 21 * * *` UTC). GitHub may start scheduled runs later
than the requested time. Each scheduled run validates the controls, freezes the
latest official `nnp` commit and checks the live AV5 channel before compiling.
A matching full source SHA, configuration revision and firmware digest skip
the build when the promoted release still has the matching firmware asset.
Cache and job settings do not change firmware identity. A skipped build has
no publication candidate. Manual runs can still explicitly rebuild a revision.
The publisher independently rejects duplicate releases.

Manual AV5 runs still require `confirm_build: true`. There is no AV5 push-triggered
build. Enabling this schedule does not change the configuration revision, firmware
package selection, update channel, or any running device. Deploying these controls
does not immediately dispatch a build or install firmware.

The existing Star 03:00 schedule, optional packages, source synchronization,
publication workflow and global GitHub Latest are unchanged.

## NNP source and existing clients

Configuration revision 4 uses the upstream NNP test branch for both manual and
scheduled runs. Run the workflow from the fork's `next` control branch. The
existing channel URL, model keyword and release prefix remain stable so older
AV5 clients can discover the new firmware. The release description and build
provenance identify the actual upstream branch and commit. Check the unified
NNP driver, ZX279133 microcode, WED and PON support in the final image.

## Lite selection

The official `zte_g7615av5` board defaults supply PON, LAN, MT7916 Wi-Fi,
calibration, LuCI and the native `zmesh-agent`. Configuration revision 2 follows
the upstream removal of `zte-meshd` / `luci-app-zte-mesh`. Explicit additions are
`luci-app-fwupdate` (with `fwupdate`) and `luci-app-zmesh` (with `zmeshd`,
`zmeshd-ir` and `zmesh-ctl`). This retains both managed-node Mesh support and its
web management/controller without adding unrelated applications. The native ZWRT
agent backend and standard onboarding support remain enabled.

The user requested removal of FTTR downlink management and SQM. The seed explicitly
deselects `luci-app-zte-fttr`, `zte-fttrd`, `luci-app-zte-sqm`, `sqm-npu-policy`,
`luci-i18n-zte-sqm-zh-cn` and the base `npu-qos` tool. This uses upstream's
single-selected-device, per-device-rootfs configuration and its negative image
package list. The hidden `ZTE_ZX279133_ROUTER_SQM_DEPS` otherwise forces SQM/QoS
back to y in a global-rootfs build. No tracked upstream source patch is needed.
`excluded_packages` and `rootfs_mode` are part of the recorded configuration digest.
Upstream `MODULE_DEFAULT_*` may still compile an excluded optional APK at m;
it must not be global y or installed in the AV5 image. Both the final image
manifest and extracted filesystem enforce absence, including `/usr/sbin/npu-qos`.
PON upstream registration/management, PPP support, the companion LAN driver and
Wi-Fi remain required; removing FTTR does not remove the PON WAN drivers.

Per-device assembly also needs explicit global providers: `firewall4` for
`uci-firewall` and `ip-full` for `ip`. Otherwise LuCI/WireGuard's virtual
dependencies can pull global `firewall` and `ip-tiny` while the device defaults
later add `firewall4` and `ip-full`, causing APK installation conflicts.
`global_packages` records and selects the existing official full providers;
the conflicting alternatives are excluded from the AV5 image. These are base
network tools, not additional web applications or changes to Star.

Per-device builds emit a generic manifest for `root.orig`; it is not the final
AV5 package set. Collection reads the APK database from the verified AV5
sysupgrade SquashFS and uses the build's host APK tool in read-only, offline
mode to produce the device manifest. It never renames the generic manifest.
The verification report binds the manifest hash to the exact image hash, and
preparation and publication check this binding along with all Lite exclusions.
This prevents both the missing device-manifest failure and falsely reporting
globally built optional packages as installed in the firmware.

Validation checks the resolved configuration, final package manifest and actual
root filesystem. Mesh executables and its menu/RPC backend must exist; FTTR/SQM
daemons and old `zte-meshd` must be absent. Prism, Flowproxy, LXC, Samba and the
application store remain forbidden. No existing Star files or device network
settings are changed by this profile.

Edit only this directory's `profile.json` to change AV5 package additions. Bump
`config_revision` for package or firmware configuration changes. Star keeps using
its existing `.github/cloud-build/scheduled-inputs.json` and independent inputs.
Dependency resolution still happens against that build's official source and
pinned feeds; a future upstream removal/change fails validation instead of silently
dropping required packages.

## Source and version

At each enabled AV5 build, freeze the then-current official `nnp` SHA, check out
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

Configuration revision 3 adapts upstream fwupdate commit `2a3e5d8` model matching
to the existing `g7615av5-lite-next-r...bin` aliases. It explicitly sets
`device_match: g7615av5-lite-next` and records it in the configuration digest and
build provenance. The independent `api_url` remains unchanged and works with
both the legacy updater and the new single-release/array reader.

For upgrades retaining configuration, `99-av5-fwupdate-model` sets only a missing
or empty keyword, and only on AV5 when both repository and API URL still identify
this channel. Existing custom keywords, other channels, proxy, mirror and check
preferences are preserved. Collection checks the actual embedded configuration,
migration script and upstream updater's model support before allowing publication.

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

A device running an older image without the update plugin first needs a manual
installation of an image containing it. The AV5 checked after the user's first
installation runs `r38909+1-18b484bb2e`; its real update check successfully read
this AV5 channel and reported `current` through a temporary computer connection.
That connection was closed after the test. Future automatic checks require working
Internet access from the device. Deploying workflow files does not provide that
access or install firmware on a running device.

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

AV5 uses `CCACHE_MAXSIZE=0` for both scheduled and manual builds. It resets
the size limit after restoring a shared snapshot, including snapshots created
with a finite limit. The available runner disk and GitHub cache storage quota
still apply. The SR1010 build sets its own local limit.
