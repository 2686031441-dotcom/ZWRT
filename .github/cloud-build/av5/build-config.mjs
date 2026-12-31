import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { inspectSysupgrade, verifyBuildConsistency, verifyFit } from './image-integrity.mjs';
import { imagePackageManifest, verifyImageManifestEvidence } from './image-package-manifest.mjs';

export const PROFILE = JSON.parse(fs.readFileSync(new URL('./profile.json', import.meta.url), 'utf8'));
export const FEATURES = {
  fwupdate: ['luci-app-fwupdate'],
  mesh: ['luci-app-zmesh'],
};
export const REQUIRED_FEATURE_FILES = [
  'lib/firmware/nnp/zx279133/nnp.bin', 'usr/sbin/nnp_direct_ft_selftest.sh',
  'usr/sbin/zmesh-agent', 'usr/sbin/zmeshd', 'usr/bin/zmesh-ctl',
  'usr/lib/libzmeshd_ir.so', 'etc/config/zmesh',
  'etc/init.d/zmesh-agent', 'etc/init.d/zmeshd',
  'usr/share/luci/menu.d/luci-app-zmesh.json', 'usr/share/rpcd/ucode/luci.zmesh',
  'usr/libexec/ip-full', 'sbin/fw4',
  'etc/uci-defaults/99-av5-fwupdate-model',
];
export const FORBIDDEN_FEATURE_FILES = [
  'usr/sbin/zte-fttrd', 'etc/config/zte_fttr', 'etc/init.d/zte-fttrd',
  'usr/sbin/sqm-npu-ctl', 'usr/sbin/sqm-npu-autorate',
  'etc/config/sqm-npu', 'etc/init.d/sqm-npu', 'usr/sbin/zte-meshd',
  'usr/sbin/npu-qos',
  'usr/libexec/ip-tiny',
];
export function verifyFeatureFiles(paths) {
  const files = new Set(paths);
  for (const name of REQUIRED_FEATURE_FILES) check(files.has(name), 'Required AV5 feature file missing: ' + name);
  for (const name of FORBIDDEN_FEATURE_FILES) check(!files.has(name), 'Removed feature is still embedded: ' + name);
  return { required_files: REQUIRED_FEATURE_FILES, excluded_files: FORBIDDEN_FEATURE_FILES };
}
export const DEVICE = 'zte_g7615av5';
// Resolve only this profile's exact official outputs. Do not glob the first
// sysupgrade image: another board or a stale prefix can share the target folder.
const prefixes = ['zwrt', 'immortalwrt'].map(dist => `${dist}-zte-zx279133-${DEVICE}`);
export function resolveBuildOutputs(profiles, names, initramfs, manifestFromImage = false) {
  const profile = profiles?.profiles?.[DEVICE];
  check(profiles?.target === 'zte/zx279133' && Array.isArray(profile?.supported_devices) &&
    profile.supported_devices.includes('zte,g7615av5'), 'Wrong target or device in profiles.json.');
  const prefix = profile.image_prefix;
  check(prefixes.includes(prefix) && Array.isArray(profile.images), 'Unexpected G7615AV5 Lite image prefix or missing images.');
  const select = (suffix, type, filesystem) => {
    const expected = prefix + suffix;
    const files = names.filter(name => prefixes.some(p => name === p + suffix));
    check(files.length === 1 && files[0] === expected, 'Expected exactly one matching file: ' + expected);
    if (type) {
      const rows = profile.images.filter(row => row.name === expected ||
        (row.type === type && row.filesystem === filesystem));
      check(rows.length === 1 && rows[0].name === expected && rows[0].type === type &&
        rows[0].filesystem === filesystem, 'Missing or ambiguous profile image: ' + expected);
    }
    return expected;
  };
  const imageName = select('-squashfs-sysupgrade.bin', 'sysupgrade', 'squashfs');
  const selectedImages = [imageName];
  if (initramfs) selectedImages.push(select('-initramfs.itb', 'kernel', 'initramfs'));
  return { imageName, selectedImages, manifestName: manifestFromImage ? prefix + '.manifest' : select('.manifest') };
}
export function updateImageName(revision, sourceSha) {
  const match = /^r([0-9]+)(?:\+([0-9]+))?-([0-9a-f]{7,40})$/.exec(revision ?? '');
  check(match && Number.isSafeInteger(Number(match[1]) + Number(match[2] ?? 0)) &&
    Number(match[1]) + Number(match[2] ?? 0) > 0 && /^[0-9a-f]{40}$/.test(sourceSha ?? '') && sourceSha.startsWith(match[3]), 'Invalid or shallow firmware revision for fwupdate.');
  return `g7615av5-lite-next-${revision}.bin`;
}
export function updateDefaults(repository) {
  return `config fwupdate 'main'\n\toption auto_check '1'\n\toption repo '${repository}'\n\toption api_url '${channelUrl(repository)}'\n\toption device_match '${PROFILE.device_match}'\n`;
}
export function updateMigration(repository) {
  const url = channelUrl(repository);
  return `#!/bin/sh
# Keep saved proxy/mirror/check settings when upgrading this AV5 channel.
case "$(cat /tmp/sysinfo/board_name 2>/dev/null)" in
  zte,g7615av5|zte,zxhn-g7615av5) ;;
  *) exit 0 ;;
esac
[ "$(uci -q get fwupdate.main.repo)" = '${repository}' ] || exit 0
[ "$(uci -q get fwupdate.main.api_url)" = '${url}' ] || exit 0
[ -z "$(uci -q get fwupdate.main.device_match)" ] || exit 0
uci set fwupdate.main.device_match='${PROFILE.device_match}' || exit 1
uci commit fwupdate || exit 1
exit 0
`;
}
export const REQUIRED = PROFILE.required_packages;
function check(ok, message) { if (!ok) throw new Error(message); }
function bool(value, fallback = false) {
  if (value === undefined) return fallback;
  check(value === true || value === false || value === 'true' || value === 'false', 'Invalid boolean input.');
  return value === true || value === 'true';
}
export function makePlan(inputs = {}, profile = PROFILE) {
  check(profile.id === 'g7615av5-lite' && profile.device === DEVICE && profile.compatible === 'zte,g7615av5', 'Wrong AV5 profile.');
  check(profile.upstream_repository === 'fxfall/ZWRT' && profile.upstream_branch === 'master', 'Wrong AV5 upstream branch.');
  check(Number.isSafeInteger(profile.config_revision) && profile.config_revision > 0, 'Invalid config revision.');
  check(profile.device_match === 'g7615av5-lite-next', 'Wrong AV5 updater model keyword.');
  const packages = [...new Set(profile.packages)].sort();
  check(packages.includes('luci-app-fwupdate') && packages.includes('luci-app-zmesh') &&
    packages.every(p => /^[A-Za-z0-9][A-Za-z0-9+_.-]{0,99}$/.test(p)), 'Invalid AV5 package selection.');
  check(profile.mesh_stack === 'zmesh' && profile.mesh_backend === 'zwrt', 'Wrong AV5 Mesh backend.');
  check(profile.rootfs_mode === 'per-device', 'AV5 requires per-device package exclusions.');
  check(Array.isArray(profile.excluded_packages), 'Missing AV5 package exclusions.');
  const excluded_packages = [...new Set(profile.excluded_packages)].sort();
  check(Array.isArray(profile.global_packages), 'Missing AV5 provider selection.');
  const global_packages = [...new Set(profile.global_packages)].sort();
  check(isDeepStrictEqual(global_packages, ['firewall4', 'ip-full']) &&
    global_packages.every(p => profile.required_packages.includes(p) && !excluded_packages.includes(p)),
    'AV5 requires firewall4 and ip-full as global providers.');
  check(excluded_packages.every(p => /^[A-Za-z0-9][A-Za-z0-9+_.-]{0,99}$/.test(p) &&
    !packages.includes(p) && !profile.required_packages.includes(p)), 'Conflicting AV5 package exclusions.');
  check(!profile.forbidden_packages.some(p => packages.includes(p)), 'Full-edition package selected in Lite profile.');
  const parallel_jobs = String(inputs.parallel_jobs ?? profile.parallel_jobs);
  check(['1', '2', '4'].includes(parallel_jobs), 'Parallel jobs must be 1, 2 or 4.');
  const config_digest = crypto.createHash('sha256').update(JSON.stringify({
    upstream_branch: profile.upstream_branch, device: profile.device, packages, config_revision: profile.config_revision,
    required: profile.required_packages, forbidden: profile.forbidden_packages,
    layout: [profile.kernel_offset, profile.kernel_bytes, profile.ubi_offset, profile.ubi_bytes],
    channel_path: profile.channel_path, device_match: profile.device_match, excluded_packages,
    mesh_stack: profile.mesh_stack, mesh_backend: profile.mesh_backend, rootfs_mode: profile.rootfs_mode, global_packages,
  })).digest('hex');
  return { device: DEVICE, profile: profile.id, packages, excluded_packages,
    mesh_stack: profile.mesh_stack, mesh_backend: profile.mesh_backend, rootfs_mode: profile.rootfs_mode, global_packages,
    config_revision: profile.config_revision, device_match: profile.device_match, config_digest,
    initramfs: bool(inputs.initramfs, profile.initramfs), parallel_jobs,
    download_cache: bool(inputs.download_cache, profile.download_cache),
    ccache: bool(inputs.ccache, profile.ccache ?? true), local_patches: false };
}
export function mayBuild(event, ref, inputs = {}, profile = PROFILE) {
  if (ref !== 'refs/heads/next') return false;
  if (event === 'schedule') return profile.schedule_enabled === true;
  return event === 'workflow_dispatch' && bool(inputs.confirm_build, false);
}
export function revisionForProfile(base, sourceSha, counter = PROFILE.config_revision) {
  const m = /^r([0-9]+)(?:\+([0-9]+))?-([0-9a-f]{7,40})$/.exec(base ?? '');
  check(m && /^[0-9a-f]{40}$/.test(sourceSha ?? '') && sourceSha.startsWith(m[3]), 'Wrong source revision/hash.');
  const count = Number(m[1]) + Number(m[2] ?? 0);
  check(Number.isSafeInteger(count) && count > 0 && Number.isSafeInteger(counter) && counter > 0, 'Invalid revision counter.');
  // Report the real upstream count and an explicit AV5 configuration revision.
  return `r${count}+${counter}-${sourceSha.slice(0,10)}`;
}
export function channelUrl(repository) {
  check(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository ?? ''), 'Invalid channel repository.');
  return `https://raw.githubusercontent.com/${repository}/next/${PROFILE.channel_path}`;
}
// They stay excluded from the global configuration and final manifest, but are
// not built into the APK repository. An unknown name aborts all APK deletions.
const GLOBAL_CONFLICTS = new Set(['firewall', 'ip-tiny']);
function deviceRemovalLine(plan) {
  const removals = plan.excluded_packages.filter(p => !GLOBAL_CONFLICTS.has(p));
  return `CONFIG_TARGET_DEVICE_PACKAGES_zte_zx279133_DEVICE_${DEVICE}="${removals.map(p => '-' + p).join(' ')}"`;
}

export function seedConfig(plan) {
  check(plan.revision && plan.config_digest, 'Versioned plan is required.');
  return ['CONFIG_TARGET_zte=y', 'CONFIG_TARGET_zte_zx279133=y',
    'CONFIG_TARGET_MULTI_PROFILE=y', '# CONFIG_TARGET_ALL_PROFILES is not set', 'CONFIG_TARGET_PER_DEVICE_ROOTFS=y',
    `CONFIG_TARGET_DEVICE_zte_zx279133_DEVICE_${DEVICE}=y`,
    deviceRemovalLine(plan),
    ...(plan.initramfs ? ['CONFIG_TARGET_ROOTFS_INITRAMFS=y'] : ['# CONFIG_TARGET_ROOTFS_INITRAMFS is not set']),
    'CONFIG_IMAGEOPT=y', 'CONFIG_VERSIONOPT=y', `CONFIG_VERSION_CODE="${plan.revision}"`,
    '# CONFIG_VERSION_FILENAMES is not set', '# CONFIG_VERSION_CODE_FILENAMES is not set',
    ...(plan.ccache ? ['CONFIG_DEVEL=y', 'CONFIG_CCACHE=y', 'CONFIG_CCACHE_DIR=""'] : ['# CONFIG_CCACHE is not set']),
    'CONFIG_ZMESH_AGENT_MOD_ZWRT=y',
    '# CONFIG_ZMESH_AGENT_MOD_QWRT is not set', '# CONFIG_ZMESH_AGENT_NO_WSC is not set',
    ...[...new Set([...plan.packages, ...plan.global_packages])].map(p => `CONFIG_PACKAGE_${p}=y`),
    ...plan.excluded_packages.map(p => `# CONFIG_PACKAGE_${p} is not set`), ''].join('\n');
}
export function verifyConfig(config, plan) {
  const lines = new Set(config.split(/\r?\n/));
  for (const line of ['CONFIG_TARGET_zte=y', 'CONFIG_TARGET_zte_zx279133=y',
    'CONFIG_TARGET_MULTI_PROFILE=y', 'CONFIG_TARGET_PER_DEVICE_ROOTFS=y',
    `CONFIG_TARGET_DEVICE_zte_zx279133_DEVICE_${DEVICE}=y`]) check(lines.has(line), `Required selection did not resolve: ${line}`);
  for (const p of REQUIRED) check(lines.has(`CONFIG_PACKAGE_${p}=y`) || lines.has(`CONFIG_PACKAGE_${p}=m`),
    `Required selection did not resolve: CONFIG_PACKAGE_${p}=y/m`);
  for (const p of plan.packages) check(lines.has(`CONFIG_PACKAGE_${p}=y`), `Required selection did not resolve: CONFIG_PACKAGE_${p}=y`);
  for (const p of plan.global_packages) check(lines.has(`CONFIG_PACKAGE_${p}=y`),
    'AV5 global provider did not resolve: ' + p);
  check(!lines.has('CONFIG_TARGET_ALL_PROFILES=y'), 'AV5 must not select all device profiles.');
  const boards = [...lines].filter(s => /^CONFIG_TARGET_(?:DEVICE_)?zte_zx279133_DEVICE_.*=y$/.test(s));
  check(boards.length === 1, 'Expected exactly one selected board.');
  check(lines.has('CONFIG_TARGET_ROOTFS_INITRAMFS=y') === plan.initramfs, 'Initramfs selection did not resolve as requested.');
  check(lines.has(`CONFIG_VERSION_CODE="${plan.revision}"`), 'AV5 version code did not resolve.');
  check(lines.has('CONFIG_IMAGEOPT=y') && lines.has('CONFIG_VERSIONOPT=y'), 'AV5 version options lost their IMAGEOPT dependency.');
  check(!lines.has('CONFIG_VERSION_FILENAMES=y') && !lines.has('CONFIG_VERSION_CODE_FILENAMES=y'), 'Unexpected version-dependent output names.');
  check(lines.has('CONFIG_CCACHE=y') === plan.ccache && (!plan.ccache || lines.has('CONFIG_DEVEL=y')), 'AV5 ccache/DEVEL selection did not resolve.');
  check(!plan.ccache || lines.has('CONFIG_CCACHE_DIR=""'), 'AV5 compiler cache must use the shared source-root cache path.');
  check(!PROFILE.forbidden_packages.some(p => lines.has(`CONFIG_PACKAGE_${p}=y`)), 'Unexpected Full-edition package.');
  check(lines.has('CONFIG_ZMESH_AGENT_MOD_ZWRT=y') && !lines.has('CONFIG_ZMESH_AGENT_NO_WSC=y'),
    'Missing native ZWRT Mesh backend or standard onboarding support.');
  check(lines.has(deviceRemovalLine(plan)), 'Missing exact AV5 image package exclusions.');
  // MODULE_DEFAULT_* can keep a package at m to build an optional APK. It must
  // never be global y or installed in this device's rootfs; manifests and the
  // extracted filesystem are checked independently before publication.
  for (const p of plan.excluded_packages) check(!lines.has(`CONFIG_PACKAGE_${p}=y`), 'Excluded AV5 package selected: ' + p);
}
export function feedLocks(text) {
  const result = [];
  for (const line of text.split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#'))) {
    const match = line.match(/^src-git(?:-full)?\s+([A-Za-z0-9_-]+)\s+(https:\/\/\S+)\^([0-9a-f]{40})$/);
    check(match, `Official feed is not pinned to a commit: ${line}`);
    check(!result.some(f => f.name === match[1]), 'Duplicate feed name.');
    result.push({ name: match[1], url: match[2], sha: match[3] });
  }
  check(result.length > 0, 'No pinned feeds found.');
  return result;
}
export function verifyMetadata(metadata) {
  check(metadata.supported_devices?.includes('zte,g7615av5'), 'Image is not compatible with G7615AV5 Lite.');
  check(metadata.version?.target === 'zte/zx279133', 'Wrong image target.');
  check(metadata.version?.board === 'zte_g7615av5', 'Wrong image board.');
}
export function verifyPartitionSizes(entries) {
  const kernel = entries.filter(e => /^sysupgrade-[^/]+\/kernel$/.test(e.name));
  const root = entries.filter(e => /^sysupgrade-[^/]+\/root$/.test(e.name));
  check(kernel.length === 1 && root.length === 1, 'Expected one sysupgrade kernel and rootfs.');
  check(kernel[0].size > 0 && kernel[0].size <= 16 * 1024 ** 2, 'Kernel exceeds the G7615AV5 Lite 16 MiB slot.');
  check(root[0].size > 0 && root[0].size <= 217 * 1024 ** 2, 'Rootfs exceeds the G7615AV5 Lite UBI partition.');
  return { kernel_bytes: kernel[0].size, kernel_limit_bytes: 16 * 1024 ** 2,
    rootfs_bytes: root[0].size, rootfs_limit_bytes: 217 * 1024 ** 2 };
}
export function readTarEntries(file) {
  const fd = fs.openSync(file, 'r');
  const entries = [];
  try {
    let offset = 0;
    const header = Buffer.alloc(512);
    while (fs.readSync(fd, header, 0, 512, offset) === 512) {
      if (header.every(b => b === 0)) return entries;
      const field = (start, end) => header.subarray(start, end).toString('utf8').replace(/\0.*$/s, '').trim();
      const prefix = field(345, 500); const name = (prefix ? prefix + '/' : '') + field(0, 100);
      check(name && !name.startsWith('/') && !name.split('/').includes('..'), 'Unsafe tar member.');
      const sizeText = field(124, 136);
      check(/^[0-7]+$/.test(sizeText), 'Unsupported tar size.');
      const size = parseInt(sizeText, 8); check(Number.isSafeInteger(size), 'Invalid tar size.');
      const storedChecksum = parseInt(field(148, 156), 8);
      const computedChecksum = [...header].reduce((sum, b, i) => sum + (i >= 148 && i < 156 ? 32 : b), 0);
      check(storedChecksum === computedChecksum, 'Invalid tar header checksum.');
      const type = field(156, 157);
      check(['', '0', '5'].includes(type), 'Unexpected sysupgrade tar member type.');
      entries.push({ name, size, type });
      offset += 512 + Math.ceil(size / 512) * 512;
    }
    throw new Error('Truncated sysupgrade archive.');
  } finally { fs.closeSync(fd); }
}
export function requireManifest(manifest, packages) {
  const present = new Set(manifest.split(/\r?\n/).filter(Boolean).map(s => s.split(/\s+/)[0]));
  for (const p of packages) check(present.has(p), `Requested package missing from firmware manifest: ${p}`);
}
export function verifyManifest(manifest, packages = [...REQUIRED, ...PROFILE.packages]) {
  requireManifest(manifest, packages);
  const present = new Set(manifest.split(/\r?\n/).filter(Boolean).map(s => s.split(/\s+/)[0]));
  for (const p of [...PROFILE.excluded_packages, ...PROFILE.forbidden_packages])
    check(!present.has(p), 'Excluded AV5 package present in firmware manifest: ' + p);
  const allowedApps = new Set([...REQUIRED, ...PROFILE.packages].filter(p => p.startsWith('luci-app-')));
  for (const p of present) if (p.startsWith('luci-app-'))
    check(allowedApps.has(p), 'Unexpected AV5 web application: ' + p);
}
const sha256 = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const writeJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
function main(phase) {
  const workspace = process.env.GITHUB_WORKSPACE;
  check(workspace && process.env.RUNNER_TEMP, 'Run this helper inside the cloud workflow.');
  const record = path.join(workspace, 'build-record'); fs.mkdirSync(record, { recursive: true });
  const source = path.join(process.env.RUNNER_TEMP, 'zwrt-source');
  const planFile = path.join(record, 'selection.json');
  if (phase === 'gate') {
    const inputs = JSON.parse(process.env.INPUTS_JSON || '{}');
    const allowed = mayBuild(process.env.GITHUB_EVENT_NAME, process.env.GITHUB_REF, inputs);
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `allowed=${allowed}\n`);
    console.log(allowed ? 'AV5 firmware build explicitly enabled.' : 'AV5 firmware compilation is paused; validation only.');
    return;
  }
  if (phase === 'plan') {
    const inputs = JSON.parse(process.env.INPUTS_JSON || '{}');
    const plan = makePlan(inputs);
    const base = execFileSync('bash', ['scripts/getver.sh'], { cwd: source, encoding: 'utf8', env: { ...process.env, TOPDIR: source } }).trim();
    plan.upstream_revision = base;
    plan.revision = revisionForProfile(base, process.env.SOURCE_SHA, plan.config_revision);
    const updater = { repository: process.env.GITHUB_REPOSITORY, api_url: channelUrl(process.env.GITHUB_REPOSITORY),
      device_match: plan.device_match, auto_check: true, auto_install: false };
    fs.writeFileSync(path.join(record, 'fwupdate.config'), updateDefaults(updater.repository));
    fs.writeFileSync(path.join(record, 'fwupdate-migration.sh'), updateMigration(updater.repository), { mode: 0o755 });
    fs.copyFileSync(new URL('./profile.json', import.meta.url), path.join(record, 'device-profile.json'));
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `download_cache=${plan.download_cache}\nccache=${plan.ccache}\n`);
    writeJson(planFile, plan); fs.writeFileSync(path.join(record, 'config.seed'), seedConfig(plan));
    fs.writeFileSync(path.join(record, 'selected-packages.txt'), plan.packages.join('\n') + '\n');
    fs.writeFileSync(path.join(record, 'excluded-packages.txt'), plan.excluded_packages.join('\n') + '\n');
    writeJson(path.join(record, 'build-provenance.json'), { started_at: new Date().toISOString(),
      official_repository: PROFILE.upstream_repository, official_branch: PROFILE.upstream_branch, source_commit: process.env.SOURCE_SHA,
      trigger_event: process.env.GITHUB_EVENT_NAME, source_sync_mode: 'runner-only; no shared-branch push',
      synced_repository_commit: process.env.RELEASE_TARGET, firmware_update: updater,
      workflow_commit: process.env.GITHUB_SHA, run_url: `https://github.com/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`,
      build_cache: { enabled: plan.ccache, shared_platform: 'zte/zx279133', compiler_check: 'content', max_size: '0' },
      selection: plan });
    console.log(JSON.stringify(plan)); return;
  }
  if (phase === 'feed-locks' || phase === 'verify-feeds') {
    const locks = feedLocks(fs.readFileSync(path.join(source, 'feeds.conf.default'), 'utf8'));
    if (phase === 'verify-feeds') for (const feed of locks) {
      const actual = execFileSync('git', ['-C', path.join(source, 'feeds', feed.name), 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
      check(actual === feed.sha, `Feed revision mismatch: ${feed.name}`);
    }
    writeJson(path.join(record, 'feeds-locked.json'), locks); return;
  }
  const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
  if (phase === 'prepare-release') {
    const out = path.join(workspace, 'firmware');
    const verified = JSON.parse(fs.readFileSync(path.join(out, 'image-verification.json'), 'utf8'));
    check(verified.passed === true && verified.source_commit === process.env.SOURCE_SHA && verified.device === DEVICE, 'Release verification does not match this build.');
    verifyConfig(fs.readFileSync(path.join(record, 'full.config'), 'utf8'), plan);
    const packageManifest = fs.readdirSync(out).filter(n => n.includes(DEVICE) && n.endsWith('.manifest'));
    check(packageManifest.length === 1, 'Expected one device package manifest before publication.');
    const manifest = fs.readFileSync(path.join(out, packageManifest[0]), 'utf8');
    verifyManifest(manifest, [...REQUIRED, ...plan.packages]);
    const image = verified.images.find(i => i.name.endsWith('-squashfs-sysupgrade.bin'));
    check(image, 'Verified sysupgrade image is missing.');
    verifyImageManifestEvidence(verified.image_package_manifest, image, manifest);
    const name = updateImageName(verified.metadata.version.revision, process.env.SOURCE_SHA);
    const original = path.join(out, image.name);
    check(sha256(original) === image.sha256, 'Verified image changed before publication.');
    fs.copyFileSync(original, path.join(out, name));
    const sums = fs.readFileSync(path.join(out, 'SHA256SUMS'), 'utf8').trimEnd().split('\n').filter(l => !l.endsWith(`  ${name}`));
    sums.push(`${image.sha256}  ${name}`);
    fs.writeFileSync(path.join(out, 'SHA256SUMS'), sums.join('\n') + '\n');
    const update = { repository: process.env.GITHUB_REPOSITORY, branch: 'next', upstream_branch: PROFILE.upstream_branch, profile: PROFILE.id,
      api_url: channelUrl(process.env.GITHUB_REPOSITORY), config_revision: plan.config_revision, config_digest: plan.config_digest,
      revision: verified.metadata.version.revision, source_commit: process.env.SOURCE_SHA,
      image: name, sha256: image.sha256, bytes: fs.statSync(original).size };
    writeJson(path.join(out, 'update-manifest.json'), update);
    writeJson(path.join(record, 'update-manifest.json'), update);
    return;
  }
  if (phase === 'verify-config') {
    verifyConfig(fs.readFileSync(path.join(source, '.config'), 'utf8'), plan); return;
  }
  check(phase === 'verify-images', 'Unknown phase.');
  const target = path.join(source, 'bin/targets/zte/zx279133');
  const profiles = JSON.parse(fs.readFileSync(path.join(target, 'profiles.json'), 'utf8'));
  const { imageName, manifestName, selectedImages } = resolveBuildOutputs(profiles, fs.readdirSync(target), plan.initramfs, true);
  for (const file of selectedImages) {
    const stat = fs.lstatSync(path.join(target, file));
    check(stat.isFile() && stat.size > 0, 'Expected a non-empty regular file: ' + file);
  }
  const image = path.join(target, imageName);
  console.log('Checking G7615AV5 Lite output:', imageName);
  execFileSync(path.join(source, 'staging_dir/host/bin/fwtool'),
    ['-i', path.join(record, 'image-metadata.json'), image], { stdio: 'inherit' });
  const metadata = JSON.parse(fs.readFileSync(path.join(record, 'image-metadata.json'), 'utf8'));
  verifyMetadata(metadata);
  check(metadata.version.revision === plan.revision, 'Embedded AV5 revision differs from plan.');
  const sizes = verifyPartitionSizes(readTarEntries(image));
  const integrity = inspectSysupgrade(image);
  check(isDeepStrictEqual(integrity.metadata, metadata), 'Embedded metadata differs from fwtool output.');
  // Multi-profile builds emit only a generic root.orig manifest. Derive the
  // AV5 manifest from this exact final image, after device exclusions apply.
  const extracted = imagePackageManifest(image, source);
  const manifest = extracted.manifest;
  verifyManifest(manifest, [...REQUIRED, ...plan.packages]);
  fs.writeFileSync(path.join(target, manifestName), manifest);
  const consistency = verifyBuildConsistency(profiles, manifest, fs.readFileSync(path.join(source, '.config'), 'utf8'), metadata, process.env.SOURCE_SHA);
  const rootFile = path.join(record, 'rootfs-check.squashfs');
  let embeddedFeatures;
  try {
    fs.writeFileSync(rootFile, execFileSync('tar', ['-xOf', image, `sysupgrade-${DEVICE}/root`], { maxBuffer: PROFILE.ubi_bytes }));
    const embeddedUpdater = execFileSync('unsquashfs', ['-cat', rootFile, 'etc/config/fwupdate'], { encoding: 'utf8' });
    check(embeddedUpdater === updateDefaults(process.env.GITHUB_REPOSITORY), 'Embedded updater points to a wrong channel.');
    const embeddedMigration = execFileSync('unsquashfs', ['-cat', rootFile, 'etc/uci-defaults/99-av5-fwupdate-model'], { encoding: 'utf8' });
    check(embeddedMigration === updateMigration(process.env.GITHUB_REPOSITORY), 'Embedded updater migration differs.');
    const embeddedProgram = execFileSync('unsquashfs', ['-cat', rootFile, 'usr/sbin/fwupdate'], { encoding: 'utf8', maxBuffer: 2 * 1024 * 1024 });
    check(embeddedProgram.includes('device_match: s.device_match') && embeddedProgram.includes('function model_matches('),
      'Embedded updater is missing upstream model matching support.');
    const embeddedRelease = execFileSync('unsquashfs', ['-cat', rootFile, 'etc/openwrt_release'], { encoding: 'utf8' });
    check(embeddedRelease.includes(`DISTRIB_REVISION='${plan.revision}'`), 'Installed version would differ from OTA revision.');
    const listing = execFileSync('unsquashfs', ['-ll', rootFile], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    const paths = listing.split(/\r?\n/).map(line => / squashfs-root\/([^ ]+)/.exec(line)?.[1]).filter(Boolean);
    embeddedFeatures = verifyFeatureFiles(paths);
  } finally { if (fs.existsSync(rootFile)) fs.unlinkSync(rootFile); }

  const initramfsChecks = [];
  const manifestHashes = fs.readFileSync(path.join(target, 'sha256sums'), 'utf8');
  const hashes = selectedImages.map(name => {
    const hash = sha256(path.join(target, name));
    check(manifestHashes.split(/\r?\n/).some(line => line.slice(0, 64) === hash && line.slice(64).trim().replace(/^\*/, '') === name), `Build checksum mismatch: ${name}`);
    const declared = profiles.profiles?.[DEVICE]?.images?.find(i => i.name === name);
    check(declared?.sha256 === hash && declared.size === fs.statSync(path.join(target, name)).size, `Profile image checksum/size mismatch: ${name}`);
    if (name !== imageName) initramfsChecks.push({ name, fit: verifyFit(fs.readFileSync(path.join(target, name))) });
    return { name, sha256: hash, bytes: fs.statSync(path.join(target, name)).size };
  });
  const out = path.join(workspace, 'firmware'); fs.mkdirSync(out, { recursive: true });
  for (const item of hashes) fs.copyFileSync(path.join(target, item.name), path.join(out, item.name));
  fs.writeFileSync(path.join(out, 'SHA256SUMS'), hashes.map(h => `${h.sha256}  ${h.name}`).join('\n') + '\n');
  for (const n of [manifestName, 'profiles.json', 'version.buildinfo', 'feeds.buildinfo', 'config.buildinfo'])
    if (fs.existsSync(path.join(target, n))) fs.copyFileSync(path.join(target, n), path.join(record, n));
  fs.copyFileSync(path.join(target, manifestName), path.join(out, manifestName));
  const result = { passed: true, source_commit: process.env.SOURCE_SHA, device: DEVICE, metadata, sizes, images: hashes,
    image_package_manifest: extracted.evidence,
    selected_packages_verified: plan.packages, local_patches_applied: false, device_boot_tested: false,
    offline_integrity: integrity, package_consistency: consistency, initramfs_integrity: initramfsChecks,
    embedded_update_channel_verified: true, embedded_revision_verified: true,
    embedded_device_match_verified: true, embedded_update_migration_verified: true,
    embedded_feature_files_verified: true, embedded_features: embeddedFeatures,
    compatibility_scope: { offline_structure_and_consistency: 'passed', router_sysupgrade_test: 'not_run',
      device_boot: 'not_tested', network_ports: 'not_tested', prism_runtime: 'not_tested', npu_hit: 'not_tested' } };
  writeJson(path.join(record, 'image-verification.json'), result);
  for (const n of ['image-verification.json', 'build-provenance.json', 'selection.json']) fs.copyFileSync(path.join(record, n), path.join(out, n));
  console.log(JSON.stringify(result, null, 2));
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { main(process.argv[2]); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
