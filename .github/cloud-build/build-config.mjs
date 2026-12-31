import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { KERNEL_LIMIT, inspectSysupgrade, verifyBuildConsistency, verifyFit } from './image-integrity.mjs';
import { imagePackageManifest } from './image-package-manifest.mjs';
import { PACKAGE_POLICY, MANDATORY_PACKAGES, EXCLUDED_PACKAGES, packagePolicy, targetConfigLines,
  CONFLICTING_PROVIDERS, isExcludedPackage, verifyPackageManifest, packageVerification, verifyPackageReport } from './package-policy.mjs';

export const FEATURES = {
  prism: ['luci-app-prism'], mwan3: ['luci-app-mwan3'], upnp: ['luci-app-upnp'],
  iptv: ['luci-app-zte-iptv'], fwupdate: ['luci-app-fwupdate'], lxc: ['luci-app-lxc'],
};
export const DEVICE = 'zte_zxslc-sr1010-max';
// Resolve only this profile's exact official outputs. Do not glob the first
// sysupgrade image: another board or a stale prefix can share the target folder.
const prefixes = ['zwrt', 'immortalwrt'].map(dist => `${dist}-zte-zx279133-${DEVICE}`);
export function resolveBuildOutputs(profiles, names, initramfs, manifestFromImage = false) {
  const profile = profiles?.profiles?.[DEVICE];
  check(profiles?.target === 'zte/zx279133' && Array.isArray(profile?.supported_devices) &&
    profile.supported_devices.includes('zte,zx279133-sr1010-max'), 'Wrong target or device in profiles.json.');
  const prefix = profile.image_prefix;
  check(prefixes.includes(prefix) && Array.isArray(profile.images), 'Unexpected SR1010 Max image prefix or missing images.');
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
  // fwupdate r2 requires the exact model token before the revision;
  // r1 continues to recognize the same revision suffix.
  return `zwrt-zte-zx279133-${DEVICE}-${revision}.bin`;
}
export function updateDefaults(repository) {
  check(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository ?? ''), 'Invalid firmware update repository.');
  return `config fwupdate 'main'\n\toption auto_check '1'\n\toption repo '${repository}'\n`;
}
function check(ok, message) { if (!ok) throw new Error(message); }
function bool(value, fallback = false) {
  if (value === undefined) return fallback;
  check(value === true || value === false || value === 'true' || value === 'false', 'Invalid boolean input.');
  return value === true || value === 'true';
}
export function makePlan(inputs) {
  check(inputs.package_policy === undefined || inputs.package_policy === PACKAGE_POLICY, 'Wrong SR1010 package policy.');
  const selected = [];
  for (const [feature, packages] of Object.entries(FEATURES)) {
    const mandatory = packages.some(p => MANDATORY_PACKAGES.includes(p));
    const enabled = bool(inputs[feature], mandatory);
    check(!mandatory || enabled, 'This SR1010 profile requires Prism and firmware update.');
    if (enabled) selected.push(...packages);
  }
  check(typeof (inputs.extra_packages ?? '') === 'string', 'Other packages must be text.');
  const extra = (inputs.extra_packages ?? '').trim().split(/\s+/).filter(Boolean);
  check(extra.length <= 80 && extra.every(p => /^[A-Za-z0-9][A-Za-z0-9+_.-]{0,99}$/.test(p)), 'Use space-separated package names only.');
  selected.push(...extra);
  const packages = [...new Set(selected)].sort();
  check(!packages.some(isExcludedPackage), 'An extra package conflicts with the SQM/WireGuard userspace exclusions.');
  const parallel_jobs = String(inputs.parallel_jobs ?? '4');
  check(['1', '2', '4'].includes(parallel_jobs), 'Parallel jobs must be 1, 2 or 4.');
  return { device: DEVICE, packages, package_policy: PACKAGE_POLICY, excluded_packages: EXCLUDED_PACKAGES,
    initramfs: bool(inputs.initramfs, true), parallel_jobs,
    download_cache: bool(inputs.download_cache, true), ccache: bool(inputs.ccache, true), local_patches: false };
}
export function seedConfig(plan) {
  return ['CONFIG_TARGET_zte=y', 'CONFIG_TARGET_zte_zx279133=y', ...targetConfigLines(plan),
    ...(plan.initramfs ? ['CONFIG_TARGET_ROOTFS_INITRAMFS=y'] : ['# CONFIG_TARGET_ROOTFS_INITRAMFS is not set']),
    ...(plan.ccache ? ['CONFIG_DEVEL=y', 'CONFIG_CCACHE=y', 'CONFIG_CCACHE_DIR=""'] : ['# CONFIG_CCACHE is not set']),
    ...[...new Set([...(packagePolicy(plan).legacy ? [] : packagePolicy(plan).required), ...plan.packages])]
      .map(p => `CONFIG_PACKAGE_${p}=y`),
    ...(packagePolicy(plan).legacy ? [] : CONFLICTING_PROVIDERS.map(p => `# CONFIG_PACKAGE_${p} is not set`)), ''].join('\n');
}
export function verifyConfig(config, plan) {
  const lines = new Set(config.split(/\r?\n/));
  for (const line of ['CONFIG_TARGET_zte=y', 'CONFIG_TARGET_zte_zx279133=y', ...targetConfigLines(plan),
    ...[...packagePolicy(plan).required, ...plan.packages].map(p => `CONFIG_PACKAGE_${p}=y`)]) check(lines.has(line), `Required selection did not resolve: ${line}`);
  // Old verified records have no cache selection and remain publishable.
  if (plan.ccache === true) {
    for (const line of ['CONFIG_DEVEL=y', 'CONFIG_CCACHE=y', 'CONFIG_CCACHE_DIR=""'])
      check(lines.has(line), 'Compiler cache selection did not resolve: ' + line);
  } else if (plan.ccache === false) check(!lines.has('CONFIG_CCACHE=y'), 'Compiler cache was explicitly disabled.');
  const boards = [...lines].filter(s => /^CONFIG_TARGET_(?:DEVICE_)?zte_zx279133_DEVICE_.*=y$/.test(s));
  check(boards.length === 1, 'Expected exactly one selected board.');
  if (!packagePolicy(plan).legacy) for (const p of CONFLICTING_PROVIDERS)
    check(!lines.has(`CONFIG_PACKAGE_${p}=y`), 'Conflicting global provider selected: ' + p);
  check(lines.has('CONFIG_TARGET_ROOTFS_INITRAMFS=y') === plan.initramfs, 'Initramfs selection did not resolve as requested.');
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
  check(metadata.supported_devices?.includes('zte,zx279133-sr1010-max'), 'Image is not compatible with SR1010 Max.');
  check(metadata.version?.target === 'zte/zx279133', 'Wrong image target.');
  check(metadata.version?.board === 'zte_zx279133-sr1010-max', 'Wrong image board.');
}
export function verifyPartitionSizes(entries) {
  const kernel = entries.filter(e => /^sysupgrade-[^/]+\/kernel$/.test(e.name));
  const root = entries.filter(e => /^sysupgrade-[^/]+\/root$/.test(e.name));
  check(kernel.length === 1 && root.length === 1, 'Expected one sysupgrade kernel and rootfs.');
  check(kernel[0].size > 0 && kernel[0].size <= KERNEL_LIMIT, 'Kernel exceeds the SR1010 Max 14.5 MiB slot.');
  check(root[0].size > 0 && root[0].size <= 106 * 1024 ** 2, 'Rootfs exceeds the SR1010 Max UBI partition.');
  return { kernel_bytes: kernel[0].size, kernel_limit_bytes: KERNEL_LIMIT,
    rootfs_bytes: root[0].size, rootfs_limit_bytes: 106 * 1024 ** 2 };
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
const sha256 = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const writeJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
function main(phase) {
  const workspace = process.env.GITHUB_WORKSPACE;
  check(workspace && process.env.RUNNER_TEMP, 'Run this helper inside the cloud workflow.');
  const record = path.join(workspace, 'build-record'); fs.mkdirSync(record, { recursive: true });
  const source = path.join(process.env.RUNNER_TEMP, 'zwrt-source');
  const planFile = path.join(record, 'selection.json');
  if (phase === 'plan') {
    const inputs = ['schedule', 'push'].includes(process.env.GITHUB_EVENT_NAME)
      ? JSON.parse(fs.readFileSync(new URL('./scheduled-inputs.json', import.meta.url), 'utf8'))
      : JSON.parse(process.env.INPUTS_JSON || '{}');
    const plan = makePlan(inputs);
    const updater = plan.packages.includes('luci-app-fwupdate')
      ? { repository: process.env.GITHUB_REPOSITORY, auto_check: true, auto_install: false } : null;
    if (updater) fs.writeFileSync(path.join(record, 'fwupdate.config'), updateDefaults(updater.repository));
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `download_cache=${plan.download_cache}\nccache=${plan.ccache}\n`);
    writeJson(planFile, plan); fs.writeFileSync(path.join(record, 'config.seed'), seedConfig(plan));
    fs.writeFileSync(path.join(record, 'selected-packages.txt'), plan.packages.join('\n') + '\n');
    fs.writeFileSync(path.join(record, 'excluded-packages.txt'), plan.excluded_packages.join('\n') + '\n');
    writeJson(path.join(record, 'build-provenance.json'), { started_at: new Date().toISOString(),
      official_repository: 'fxfall/ZWRT', official_branch: 'master', source_commit: process.env.SOURCE_SHA,
      trigger_event: process.env.GITHUB_EVENT_NAME,
      synced_repository_commit: process.env.RELEASE_TARGET,
      firmware_update: updater,
      workflow_commit: process.env.GITHUB_SHA, run_url: `https://github.com/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`,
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
    verifyPackageReport(verified, plan);
    const packageManifest = fs.readdirSync(out).filter(n => n.includes(DEVICE) && n.endsWith('.manifest'));
    check(packageManifest.length === 1, 'Expected one device package manifest before publication.');
    verifyPackageManifest(fs.readFileSync(path.join(out, packageManifest[0]), 'utf8'), plan);
    const image = verified.images.find(i => i.name.endsWith('-squashfs-sysupgrade.bin'));
    check(image, 'Verified sysupgrade image is missing.');
    const name = updateImageName(verified.metadata.version.revision, process.env.SOURCE_SHA);
    const original = path.join(out, image.name);
    check(sha256(original) === image.sha256, 'Verified image changed before publication.');
    fs.copyFileSync(original, path.join(out, name));
    const sums = fs.readFileSync(path.join(out, 'SHA256SUMS'), 'utf8').trimEnd().split('\n').filter(l => !l.endsWith(`  ${name}`));
    sums.push(`${image.sha256}  ${name}`);
    fs.writeFileSync(path.join(out, 'SHA256SUMS'), sums.join('\n') + '\n');
    const update = { repository: process.env.GITHUB_REPOSITORY, branch: 'master',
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
  verifyConfig(fs.readFileSync(path.join(source, '.config'), 'utf8'), plan);
  const target = path.join(source, 'bin/targets/zte/zx279133');
  const profiles = JSON.parse(fs.readFileSync(path.join(target, 'profiles.json'), 'utf8'));
  const fromImage = !packagePolicy(plan).legacy;
  const { imageName, manifestName, selectedImages } = resolveBuildOutputs(profiles, fs.readdirSync(target), plan.initramfs, fromImage);
  for (const file of [...selectedImages, ...(fromImage ? [] : [manifestName])]) {
    const stat = fs.lstatSync(path.join(target, file));
    check(stat.isFile() && stat.size > 0, 'Expected a non-empty regular file: ' + file);
  }
  const image = path.join(target, imageName);
  console.log('Checking SR1010 Max output:', imageName);
  execFileSync(path.join(source, 'staging_dir/host/bin/fwtool'),
    ['-i', path.join(record, 'image-metadata.json'), image], { stdio: 'inherit' });
  const metadata = JSON.parse(fs.readFileSync(path.join(record, 'image-metadata.json'), 'utf8'));
  verifyMetadata(metadata);
  const sizes = verifyPartitionSizes(readTarEntries(image));
  const integrity = inspectSysupgrade(image);
  check(isDeepStrictEqual(integrity.metadata, metadata), 'Embedded metadata differs from fwtool output.');
  const extracted = fromImage ? imagePackageManifest(image, source) : null;
  if (extracted) fs.writeFileSync(path.join(target, manifestName), extracted.manifest);
  const manifest = extracted?.manifest ?? fs.readFileSync(path.join(target, manifestName), 'utf8');
  verifyPackageManifest(manifest, plan);
  const consistency = verifyBuildConsistency(profiles, manifest, fs.readFileSync(path.join(source, '.config'), 'utf8'), metadata, process.env.SOURCE_SHA);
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
    ...packageVerification(plan),
    ...(extracted ? { image_package_manifest: extracted.evidence } : {}),
    selected_packages_verified: plan.packages, local_patches_applied: false, device_boot_tested: false,
    offline_integrity: integrity, package_consistency: consistency, initramfs_integrity: initramfsChecks,
    compatibility_scope: { offline_structure_and_consistency: 'passed', router_sysupgrade_test: 'not_run',
      device_boot: 'not_tested', network_ports: 'not_tested', prism_runtime: 'not_tested', npu_hit: 'not_tested' } };
  writeJson(path.join(record, 'image-verification.json'), result);
  for (const n of ['image-verification.json', 'build-provenance.json', 'selection.json']) fs.copyFileSync(path.join(record, n), path.join(out, n));
  console.log(JSON.stringify(result, null, 2));
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { main(process.argv[2]); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
