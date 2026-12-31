import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolveBuildOutputs, makePlan, seedConfig, verifyConfig, feedLocks, verifyMetadata, verifyPartitionSizes, readTarEntries, requireManifest, updateImageName, updateDefaults } from './build-config.mjs';

test('Prism and updater stay required; other plugins are opt-in', () => {
  assert.deepEqual(makePlan({}).packages, ['luci-app-fwupdate', 'luci-app-prism']);
  const plan = makePlan({ prism: true, mwan3: true, extra_packages: 'curl luci-app-prism curl' });
  assert.deepEqual(plan.packages, ['curl', 'luci-app-fwupdate', 'luci-app-mwan3', 'luci-app-prism']);
  assert.match(seedConfig(plan), /CONFIG_PACKAGE_luci-app-prism=y/);
});
test('Reject shell/config injection and malformed inputs', () => {
  for (const extra_packages of ['curl;id', '$(id)', 'curl\nCONFIG_DEBUG=y', '-curl', '../../foo', 'foo#bar'])
    assert.throws(() => makePlan({ extra_packages }));
  assert.throws(() => makePlan({ prism: 'yes' }));
  assert.throws(() => makePlan({ parallel_jobs: '99' }));
  assert.throws(() => makePlan({ prism: false }));
  assert.throws(() => makePlan({ fwupdate: false }));
});
test('Scheduled and explicit push builds use the checked-in profile; manual selections stay independent', () => {
  const helper = fileURLToPath(new URL('./build-config.mjs', import.meta.url));
  const profile = JSON.parse(fs.readFileSync(new URL('./scheduled-inputs.json', import.meta.url), 'utf8'));
  assert.equal(profile.prism, true);
  assert.equal(profile.fwupdate, true);
  assert.equal(profile.download_cache, true);
  for (const [event, inputs, expected] of [
    ['schedule', { prism: false, download_cache: false }, makePlan(profile)],
    ['push', {}, makePlan(profile)],
    ['workflow_dispatch', { upnp: true, initramfs: false, download_cache: false }, makePlan({ upnp: true, initramfs: false, download_cache: false })],
  ]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zwrt-event-plan-'));
    try {
      const output = path.join(dir, 'outputs.txt');
      execFileSync(process.execPath, [helper, 'plan'], { env: { ...process.env,
        GITHUB_WORKSPACE: dir, RUNNER_TEMP: dir, GITHUB_OUTPUT: output,
        GITHUB_EVENT_NAME: event, INPUTS_JSON: JSON.stringify(inputs), SOURCE_SHA: 'a'.repeat(40),
        GITHUB_SHA: 'b'.repeat(40), RELEASE_TARGET: 'c'.repeat(40),
        GITHUB_REPOSITORY: '2686031441-dotcom/ZWRT', GITHUB_RUN_ID: '123',
      } });
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'build-record/selection.json'), 'utf8')), expected);
      assert.equal(fs.readFileSync(output, 'utf8'), `download_cache=${expected.download_cache}\nccache=${expected.ccache}\n`);
      const provenance = JSON.parse(fs.readFileSync(path.join(dir, 'build-record/build-provenance.json'), 'utf8'));
      assert.equal(provenance.official_branch, 'master');
      assert.equal(provenance.synced_repository_commit, 'c'.repeat(40));
      {
        assert.equal(provenance.firmware_update.repository, '2686031441-dotcom/ZWRT');
        assert.equal(provenance.firmware_update.auto_install, false);
        assert.match(fs.readFileSync(path.join(dir, 'build-record/fwupdate.config'), 'utf8'), /option repo '2686031441-dotcom\/ZWRT'/);
      }
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});
test('Official updater gets a monotonic revision, matching source hash and safe repository defaults', () => {
  assert.equal(updateImageName('r38640-15f21c4a13', '15f21c4a1342346522f4a75b22f34eea509386d6'), 'zwrt-zte-zx279133-zte_zxslc-sr1010-max-r38640-15f21c4a13.bin');
  assert.equal(updateImageName('r0+38640-15f21c4a13', '15f21c4a1342346522f4a75b22f34eea509386d6'), 'zwrt-zte-zx279133-zte_zxslc-sr1010-max-r0+38640-15f21c4a13.bin');
  assert.equal(updateImageName('r38000+640-15f21c4a13', '15f21c4a1342346522f4a75b22f34eea509386d6'), 'zwrt-zte-zx279133-zte_zxslc-sr1010-max-r38000+640-15f21c4a13.bin');
  for (const revision of ['r0-15f21c4a13', 'r0+0-15f21c4a13', 'r38640-deadbeef', '../image.bin', null])
    assert.throws(() => updateImageName(revision, '15f21c4a1342346522f4a75b22f34eea509386d6'));
  assert.match(updateDefaults('2686031441-dotcom/ZWRT'), /option auto_check '1'/);
  for (const repo of ["owner/repo';evil", 'https://github.com/owner/repo', undefined]) assert.throws(() => updateDefaults(repo));
});
test('Reject silent loss of packages, drivers, board choice or ramdisk option', () => {
  const plan = makePlan({ prism: true });
  const config = seedConfig(plan) + ['kmod-nnp', 'nnp-firmware', 'kmod-tun', 'kmod-dsa', 'kmod-zte-rtl8372n',
    'kmod-usb-storage', 'kmod-usb-storage-uas', 'automount', 'block-mount', 'openssh-sftp-server',
    'zte-core', 'kmod-wireguard', 'kmod-ip6-tunnel'].map(p => `CONFIG_PACKAGE_${p}=y`).join('\n');
  verifyConfig(config, plan);
  assert.throws(() => verifyConfig(config.replace('CONFIG_PACKAGE_luci-app-prism=y', ''), plan));
  for (const p of ['automount', 'openssh-sftp-server', 'kmod-wireguard', 'zte-core', 'luci-app-fwupdate'])
    assert.throws(() => verifyConfig(config.replaceAll(`CONFIG_PACKAGE_${p}=y`, ''), plan));
  assert.throws(() => verifyConfig(config + '\nCONFIG_TARGET_zte_zx279133_DEVICE_other=y', plan));
  assert.throws(() => verifyConfig(config.replace('CONFIG_TARGET_ROOTFS_INITRAMFS=y', ''), plan));
});
test('Respect exact official feed pins; reject moving branches', () => {
  const pin = 'a'.repeat(40);
  assert.equal(feedLocks(`src-git luci https://github.com/fxfall/luci.git^${pin}\n`)[0].sha, pin);
  assert.throws(() => feedLocks('src-git luci https://github.com/fxfall/luci.git;master'));
});
test('Reject wrong model and oversized partitions', () => {
  const metadata = { supported_devices: ['zte,zx279133-sr1010-max'], version: { target: 'zte/zx279133', board: 'zte_zx279133-sr1010-max' } };
  verifyMetadata(metadata);
  assert.throws(() => verifyMetadata({ ...metadata, supported_devices: ['zte,zx279133-sr1010'] }));
  const entries = [{ name: 'sysupgrade-test/kernel', size: 14.5 * 1024 ** 2 }, { name: 'sysupgrade-test/root', size: 106 * 1024 ** 2 }];
  verifyPartitionSizes(entries);
  assert.throws(() => verifyPartitionSizes([{ ...entries[0], size: entries[0].size + 1 }, entries[1]]));
  assert.throws(() => verifyPartitionSizes([entries[0], { ...entries[1], size: entries[1].size + 1 }]));
});
test('Read sysupgrade tar headers and reject a corrupted checksum', () => {
  const header = Buffer.alloc(512); header.write('sysupgrade-test/kernel'); header.write('00000000001\0', 124); header.fill(32, 148, 156);
  header.write('0', 156); header.write('ustar\0', 257);
  const sum = [...header].reduce((a, b) => a + b, 0); header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zwrt-cloud-test-'));
  try {
    const file = path.join(dir, 'image.bin'); fs.writeFileSync(file, Buffer.concat([header, Buffer.alloc(512), Buffer.alloc(1024)]));
    assert.equal(readTarEntries(file)[0].size, 1);
    header[0] ^= 1; fs.writeFileSync(file, Buffer.concat([header, Buffer.alloc(512), Buffer.alloc(1024)]));
    assert.throws(() => readTarEntries(file));
  } finally { const file = path.join(dir, 'image.bin'); if (fs.existsSync(file)) fs.unlinkSync(file); fs.rmdirSync(dir); }
});
test('Reject a package missing from the actual firmware manifest', () => {
  requireManifest('luci-app-prism - 1.0.0-r17\n', ['luci-app-prism']);
  assert.throws(() => requireManifest('base-files - 1\n', ['luci-app-prism']));
});

test('SR1010 Max outputs must be unique and match the official profile exactly', () => {
  for (const dist of ['zwrt', 'immortalwrt']) {
    const prefix = dist + '-zte-zx279133-zte_zxslc-sr1010-max';
    const sys = prefix + '-squashfs-sysupgrade.bin', rescue = prefix + '-initramfs.itb', manifest = prefix + '.manifest';
    const images = [{ name: sys, type: 'sysupgrade', filesystem: 'squashfs' },
      { name: rescue, type: 'kernel', filesystem: 'initramfs' }];
    const profile = { image_prefix: prefix, supported_devices: ['zte,zx279133-sr1010-max'], images };
    const choose = (files, patch = {}, ramdisk = true) => resolveBuildOutputs({
      target: 'zte/zx279133', profiles: { 'zte_zxslc-sr1010-max': { ...profile, ...patch } }
    }, files, ramdisk);
    const files = [sys, rescue, manifest];
    assert.deepEqual(choose(files), { imageName: sys, selectedImages: [sys, rescue], manifestName: manifest });
    assert.deepEqual(resolveBuildOutputs({target:'zte/zx279133',profiles:{'zte_zxslc-sr1010-max':profile}},
      [sys,rescue,dist+'-zte-zx279133.manifest'],true,true),
      {imageName:sys,selectedImages:[sys,rescue],manifestName:manifest});
    assert.deepEqual(choose([sys, manifest], { images: images.slice(0, 1) }, false).selectedImages, [sys]);
    for (const missing of files) assert.throws(() => choose(files.filter(f => f !== missing)));
    for (const f of files) assert.throws(() => choose([...files, f.replace(dist, dist === 'zwrt' ? 'immortalwrt' : 'zwrt')]));
    for (const patch of [{ supported_devices: ['zte,zx279133-sr1010'] }, { image_prefix: '../' + prefix },
      { images: [...images, images[0]] }, { images: [{ ...images[0], type: 'factory' }, images[1]] },
      { images: [{ ...images[0], name: sys.replace('-max-', '-') }, images[1]] }])
      assert.throws(() => choose(files, patch));
  }
});
