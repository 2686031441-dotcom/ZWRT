import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { metadata, withFooter, deviceTree, fit, squashfs, tar } from './av5-fixtures.mjs';
import { inspectSysupgrade, verifyFit, verifyDeviceTree, verifyBareKernel } from './image-integrity.mjs';
import { PROFILE, DEVICE, REQUIRED, REQUIRED_FEATURE_FILES, seedConfig, updateDefaults, updateMigration } from './build-config.mjs';
import { verifyLocal, validateRun, WORKFLOW } from './publish.mjs';

const source = 'abcdef0' + '1'.repeat(33), repo = '2686031441-dotcom/ZWRT';
const controls = fileURLToPath(new URL('.', import.meta.url));
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const makeImage = (info = metadata(), kernel = fit(), control = 'BOARD=' + DEVICE + '\n') => withFooter(tar([
  ['CONTROL', Buffer.from(control)], ['kernel', kernel], ['root', squashfs()],
].map(([name, bytes]) => [`sysupgrade-${DEVICE}/${name}`, bytes])), info);

test('bare FIT verification accepts AV5 and rejects Star layout, wrong model, corrupt hashes and wrappers', () => {
  assert.equal(verifyBareKernel(fit()).format, 'bare-fit');
  assert.equal(verifyDeviceTree(deviceTree()).partitions.ubi.offset, PROFILE.ubi_offset);
  assert.throws(() => verifyDeviceTree(deviceTree('zte,zx279133-sr1010-max')), /different board/);
  assert.throws(() => verifyDeviceTree(deviceTree(undefined, 0x1600000)), /UBI partition/);
  assert.throws(() => verifyFit(fit({ badHash: true })), /hash mismatch/);
  assert.throws(() => verifyFit(fit({ arch: 'arm' })), /ARM64/);
  assert.throws(() => verifyBareKernel(Buffer.concat([Buffer.alloc(512), fit()])), /FDT/);
});

test('complete AV5 sysupgrade checks fwtool, tar, CONTROL, bare FIT and SquashFS', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'av5-image-')), file = path.join(dir, 'av5.bin');
  try {
    fs.writeFileSync(file, makeImage());
    const result = inspectSysupgrade(file);
    assert.equal(result.kernel.format, 'bare-fit'); assert.equal(result.rootfs.major, 4);
    const bad = makeImage(); bad[900] ^= 1; fs.writeFileSync(file, bad);
    assert.throws(() => inspectSysupgrade(file), /CRC/);
    fs.writeFileSync(file, makeImage(metadata(), fit(), 'BOARD=another\n'));
    assert.throws(() => inspectSysupgrade(file), /CONTROL board/);
  } finally { fs.unlinkSync(file); fs.rmdirSync(dir); }
});

test('collection, embedded channel/revision, updater preparation and independent publication verification', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'av5-collect-'));
  try {
    const src = path.join(dir, 'zwrt-source'), target = path.join(src, 'bin/targets/zte/zx279133');
    const bin = path.join(src, 'staging_dir/host/bin'), record = path.join(dir, 'build-record'), mocks = path.join(dir, 'mocks');
    for (const d of [target, bin, mocks, path.join(src, 'scripts')]) fs.mkdirSync(d, { recursive: true });
    execFileSync('git', ['init', '--quiet', src]);
    fs.writeFileSync(path.join(src, 'scripts/getver.sh'), 'printf "r0+39000-abcdef0111\\n"\n');
    const run = { id: 1234, run_number: 2, run_attempt: 1, repository: { full_name: repo }, head_repository: { full_name: repo },
      head_branch: 'next', path: WORKFLOW, event: 'workflow_dispatch', status: 'completed', conclusion: 'success', head_sha: 'a'.repeat(40) };
    const env = { ...process.env, PATH: mocks + ':' + process.env.PATH, GITHUB_WORKSPACE: dir, RUNNER_TEMP: dir,
      GITHUB_REPOSITORY: repo, GITHUB_SHA: run.head_sha, RELEASE_TARGET: run.head_sha, GITHUB_RUN_ID: String(run.id),
      SOURCE_SHA: source, GITHUB_EVENT_NAME: run.event, GITHUB_OUTPUT: '', GITHUB_STEP_SUMMARY: path.join(dir, 'summary') };
    const helper = phase => execFileSync(process.execPath, [path.join(controls, 'build-config.mjs'), phase], { env });
    helper('plan');
    const p = JSON.parse(fs.readFileSync(path.join(record, 'selection.json'))), info = metadata();
    assert.equal(p.revision, info.version.revision);
    fs.writeFileSync(path.join(dir, 'fixture.json'), JSON.stringify(info));
    fs.writeFileSync(path.join(bin, 'fwtool'), '#!/bin/sh\nset -eu\ncp "$GITHUB_WORKSPACE/fixture.json" "$2"\n', { mode: 0o755 });
    // Filesystem and APK reads are boundary doubles for the compact byte fixture.
    // A separate regression extracts a real SquashFS package database.
    fs.writeFileSync(path.join(mocks, 'unsquashfs'), '#!/bin/sh\nset -eu\nif [ "$1" = "-ll" ]; then cat "$GITHUB_WORKSPACE/embedded-files"; exit; fi\nif [ "$1" = "-no-progress" ]; then\n[ "$4" = "-d" ]\n[ "$7" = lib/apk ]\n[ "$8" = etc/apk/world ]\nmkdir -p "$5/lib/apk/db" "$5/etc/apk"\nprintf "kernel\\n" > "$5/etc/apk/world"\ncp "$GITHUB_WORKSPACE/fixture-apk-manifest" "$5/lib/apk/db/fixture"\nexit\nfi\ncase "$3" in\netc/config/fwupdate) cat "$GITHUB_WORKSPACE/embedded-updater";;\netc/uci-defaults/99-av5-fwupdate-model) cat "$GITHUB_WORKSPACE/embedded-migration";;\nusr/sbin/fwupdate) cat "$GITHUB_WORKSPACE/embedded-program";;\netc/openwrt_release) cat "$GITHUB_WORKSPACE/embedded-release";;\n*) exit 2;;\nesac\n', { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'apk'), '#!/bin/sh\nset -eu\n[ "$1" = "--root" ]\n[ -f "$2/etc/apk/world" ]\ncat "$2/lib/apk/db/fixture"\n', { mode: 0o755 });
    fs.writeFileSync(path.join(dir, 'embedded-files'), REQUIRED_FEATURE_FILES.map(n => '-rwxr-xr-x root/root 100 2026-12-21 00:00 squashfs-root/' + n).join('\n') + '\n');
    fs.writeFileSync(path.join(dir, 'embedded-updater'), updateDefaults(repo));
    fs.writeFileSync(path.join(dir, 'embedded-migration'), updateMigration(repo));
    fs.writeFileSync(path.join(dir, 'embedded-program'), 'device_match: s.device_match\nfunction model_matches(');
    fs.writeFileSync(path.join(dir, 'embedded-release'), "DISTRIB_REVISION='" + p.revision + "'\n");
    const prefix = 'zwrt-zte-zx279133-' + DEVICE, image = prefix + '-squashfs-sysupgrade.bin';
    const images = [[image, makeImage(info), 'sysupgrade', 'squashfs'], [prefix + '-initramfs.itb', fit(), 'kernel', 'initramfs']]
      .map(([name, bytes, type, filesystem]) => { fs.writeFileSync(path.join(target, name), bytes); return { name, type, filesystem, size: bytes.length, sha256: sha256(bytes) }; });
    fs.writeFileSync(path.join(target, 'sha256sums'), images.map(i => `${i.sha256}  ${i.name}`).join('\n') + '\n');
    const profiles = { target: 'zte/zx279133', arch_packages: 'aarch64_cortex-a53', linux_kernel: { version: '7.3.8', release: '1', vermagic: 'c'.repeat(32) },
      profiles: { [DEVICE]: { image_prefix: prefix, supported_devices: ['zte,g7615av5'], images } } };
    fs.writeFileSync(path.join(target, 'profiles.json'), JSON.stringify(profiles));
    const manifest = ['kernel - 7.3.8~' + 'c'.repeat(32) + '-r1',
      ...REQUIRED.map(n => n + ' - ' + (n.startsWith('kmod-') ? '7.3.8-r1' : '1.0-r1'))].join('\n') + '\n';
    // Reproduce the real failure: no device-named manifest exists. The generic
    // root.orig manifest even includes npu-qos, which the final image removes.
    fs.writeFileSync(path.join(target, 'zwrt-zte-zx279133.manifest'), manifest + 'npu-qos - 1\n');
    fs.writeFileSync(path.join(dir, 'fixture-apk-manifest'), manifest.replaceAll(' - ', ' '));
    const config = seedConfig(p) + REQUIRED.map(n => `CONFIG_PACKAGE_${n}=y`).join('\n') + '\nCONFIG_ARCH="aarch64"\nCONFIG_CPU_TYPE="cortex-a53"\n';
    fs.writeFileSync(path.join(src, '.config'), config); fs.writeFileSync(path.join(record, 'full.config'), config);
    fs.writeFileSync(path.join(record, 'source-status.txt'), ''); fs.writeFileSync(path.join(record, 'tracked-source.diff'), '');
    helper('verify-images'); helper('prepare-release');
    const checked = verifyLocal(dir, repo, run);
    assert.equal(checked.update.api_url, 'https://raw.githubusercontent.com/' + repo + '/next/.github/cloud-build/av5/channel.json');
    assert.equal(checked.update.upstream_branch, 'master');
    assert.equal(checked.provenance.official_branch, 'master');
    for (const directory of ['firmware', 'build-record'])
      fs.writeFileSync(path.join(dir, directory, 'build-provenance.json'), JSON.stringify({ ...checked.provenance, official_branch: 'nnp' }));
    assert.throws(() => verifyLocal(dir, repo, run), /Wrong AV5 build provenance/);
    for (const directory of ['firmware', 'build-record'])
      fs.writeFileSync(path.join(dir, directory, 'build-provenance.json'), JSON.stringify(checked.provenance));
    assert.equal(checked.report.embedded_revision_verified, true);
    assert.equal(checked.plan.device_match, PROFILE.device_match);
    assert.equal(checked.report.embedded_device_match_verified, true);
    assert.equal(checked.report.embedded_update_migration_verified, true);
    for (const directory of ['firmware', 'build-record']) fs.writeFileSync(path.join(dir, directory, 'selection.json'), JSON.stringify({ ...p, device_match: 'sr1010' }));
    assert.throws(() => verifyLocal(dir, repo, run), /Wrong AV5 profile/);
    for (const directory of ['firmware', 'build-record']) fs.writeFileSync(path.join(dir, directory, 'selection.json'), JSON.stringify(p));
    assert.equal(checked.report.image_package_manifest.method, 'apk-from-final-image');
    assert.equal(fs.readFileSync(path.join(dir, 'firmware', prefix + '.manifest'), 'utf8'), manifest.trim().split('\n').sort().join('\n') + '\n');
    for (const directory of ['firmware', 'build-record']) fs.writeFileSync(path.join(dir, directory, 'image-verification.json'),
      JSON.stringify({ ...checked.report, image_package_manifest: { ...checked.report.image_package_manifest, image_sha256: '0'.repeat(64) } }));
    assert.throws(() => verifyLocal(dir, repo, run), /Final-image package manifest evidence/);
    assert.throws(() => helper('prepare-release'), /Final-image package manifest evidence/);
    for (const directory of ['firmware', 'build-record']) fs.writeFileSync(path.join(dir, directory, 'image-verification.json'), JSON.stringify(checked.report));
    fs.appendFileSync(path.join(dir, 'fixture-apk-manifest'), 'npu-qos 1\n');
    assert.throws(() => helper('verify-images'), /Excluded AV5 package/);
    fs.writeFileSync(path.join(dir, 'fixture-apk-manifest'), manifest.replaceAll(' - ', ' '));
    for (const directory of ['firmware', 'build-record']) fs.writeFileSync(path.join(dir, directory, 'selection.json'), JSON.stringify({ ...p, excluded_packages: [] }));
    assert.throws(() => verifyLocal(dir, repo, run), /Wrong AV5 profile/);
    for (const directory of ['firmware', 'build-record']) fs.writeFileSync(path.join(dir, directory, 'selection.json'), JSON.stringify(p));
    assert.deepEqual(validateRun(run, repo, run.id), ['g7615av5-lite-official-2-1', 'g7615av5-lite-build-record-2-1']);
    assert.throws(() => validateRun({ ...run, path: '.github/workflows/build-sr1010-max.yml' }, repo, run.id), /Untrusted/);
    fs.writeFileSync(path.join(dir, 'firmware', checked.update.image), 'corrupt');
    assert.throws(() => verifyLocal(dir, repo, run), /updater alias/);
    fs.writeFileSync(path.join(dir, 'embedded-updater'), updateDefaults('other/repo'));
    assert.throws(() => helper('verify-images'), /Embedded updater points/);
    fs.writeFileSync(path.join(dir, 'embedded-updater'), updateDefaults(repo));
    fs.writeFileSync(path.join(dir, 'embedded-updater'), updateDefaults(repo).replace(/\toption device_match.*\n/, ''));
    assert.throws(() => helper('verify-images'), /Embedded updater points/);
    fs.writeFileSync(path.join(dir, 'embedded-updater'), updateDefaults(repo));
    fs.writeFileSync(path.join(dir, 'embedded-migration'), 'exit 0\n');
    assert.throws(() => helper('verify-images'), /updater migration differs/);
    fs.writeFileSync(path.join(dir, 'embedded-migration'), updateMigration(repo));
    fs.writeFileSync(path.join(dir, 'embedded-program'), 'old updater');
    assert.throws(() => helper('verify-images'), /missing upstream model matching/);
    fs.writeFileSync(path.join(dir, 'embedded-program'), 'device_match: s.device_match\nfunction model_matches(');
    fs.writeFileSync(path.join(dir, 'embedded-release'), "DISTRIB_REVISION='r0-abcdef0'\n");
    assert.throws(() => helper('verify-images'), /Installed version/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
