import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PROFILE, DEVICE, REQUIRED, makePlan, mayBuild, revisionForProfile, seedConfig,
  verifyConfig, updateDefaults, channelUrl, resolveBuildOutputs, updateImageName, verifyMetadata,
  verifyPartitionSizes } from './build-config.mjs';

const source = 'abcdef0' + '1'.repeat(33);
const repo = '2686031441-dotcom/ZWRT';
const plan = () => ({ ...makePlan(), revision: revisionForProfile('r0+39000-abcdef0123'.replace('abcdef0123', source.slice(0, 10)), source) });
const fullConfig = p => seedConfig(p) + REQUIRED.map(name => `CONFIG_PACKAGE_${name}=y`).join('\n') + '\n';

test('compilation stays paused until an explicit later manual build or schedule enablement', () => {
  assert.equal(mayBuild('schedule', 'refs/heads/next', {}, { ...PROFILE, schedule_enabled: false }), false);
  assert.equal(mayBuild('workflow_dispatch', 'refs/heads/next'), false);
  assert.equal(mayBuild('workflow_dispatch', 'refs/heads/next', { confirm_build: false }), false);
  assert.equal(mayBuild('workflow_dispatch', 'refs/heads/next', { confirm_build: true }), true);
  assert.equal(mayBuild('workflow_dispatch', 'refs/heads/main', { confirm_build: true }), false);
  assert.equal(mayBuild('push', 'refs/heads/next', { confirm_build: true }), false);
  assert.equal(mayBuild('schedule', 'refs/heads/next', {}, { ...PROFILE, schedule_enabled: true }), true);
});

test('AV5 has its own Lite profile with the updater and required hardware drivers', () => {
  const p = plan();
  assert.deepEqual(p.packages, ['luci-app-fwupdate']);
  for (const name of ['kmod-zte-zx279201', 'kmod-mt7916-firmware', 'zte-pon-tools', 'fwupdate']) assert.ok(REQUIRED.includes(name));
  assert.throws(() => makePlan({}, { ...PROFILE, packages: [...PROFILE.packages, 'luci-app-prism'] }), /Full-edition/);
  assert.throws(() => makePlan({}, { ...PROFILE, device: 'zte_zxslc-sr1010-max' }), /Wrong AV5/);
  assert.throws(() => makePlan({ parallel_jobs: '64' }), /Parallel jobs/);
  assert.equal(makePlan().config_digest, makePlan({}, { ...PROFILE, schedule_enabled: true }).config_digest);
  assert.notEqual(makePlan().config_digest, makePlan({}, { ...PROFILE, packages: [...PROFILE.packages, 'luci-app-upnp'] }).config_digest);
});

test('installed and metadata revisions preserve source count and an explicit configuration revision', () => {
  assert.equal(revisionForProfile('r0+39000-' + source.slice(0, 10), source), 'r39000+1-' + source.slice(0, 10));
  assert.equal(revisionForProfile('r38900+100-' + source.slice(0, 10), source, 2), 'r39000+2-' + source.slice(0, 10));
  assert.throws(() => revisionForProfile('r0-' + source.slice(0, 10), source), /Invalid revision/);
  assert.throws(() => revisionForProfile('r39000-fffffff', source), /Wrong source/);
  const shell = fs.readFileSync(new URL('./build.sh', import.meta.url), 'utf8');
  assert.match(shell, /make -j"\$jobs" V=s REVISION="\$revision"/);
  assert.match(seedConfig(plan()), /CONFIG_VERSION_CODE="r39000\+1-/);
});

test('AV5 checks use its own release-shaped manifest and only request user-confirmed installations', () => {
  const url = channelUrl(repo), config = updateDefaults(repo);
  assert.equal(url, `https://raw.githubusercontent.com/${repo}/next/.github/cloud-build/av5/channel.json`);
  assert.ok(config.includes(`option api_url '${url}'\n`));
  assert.match(config, /option auto_check '1'/);
  assert.ok(!config.includes('releases/latest'));
  assert.ok(!config.includes('auto_install'));
  assert.equal(config.split('\n')[0], "config fwupdate 'main'");
  assert.throws(() => channelUrl('bad/repo/extra'), /Invalid channel/);
});

test('resolved configuration rejects wrong boards, missing drivers, full-edition additions and wrong versions', () => {
  const p = plan(), c = fullConfig(p); verifyConfig(c, p);
  assert.throws(() => verifyConfig(c.replace('CONFIG_PACKAGE_fwupdate=y', ''), p), /Required selection/);
  assert.throws(() => verifyConfig(c + 'CONFIG_TARGET_zte_zx279133_DEVICE_zte_zxslc-sr1010-max=y\n', p), /exactly one/);
  assert.throws(() => verifyConfig(c + 'CONFIG_PACKAGE_luci-app-prism=y\n', p), /Full-edition/);
  assert.throws(() => verifyConfig(c.replace(p.revision, 'r0-abcdef0'), p), /version code/);
});

test('output selection cannot select Star or a stale second image prefix', () => {
  const prefix = 'zwrt-zte-zx279133-' + DEVICE;
  const names = [prefix + '-squashfs-sysupgrade.bin', prefix + '-initramfs.itb', prefix + '.manifest'];
  const profiles = { target: 'zte/zx279133', profiles: { [DEVICE]: { image_prefix: prefix,
    supported_devices: ['zte,g7615av5'], images: [
      { name: names[0], type: 'sysupgrade', filesystem: 'squashfs' },
      { name: names[1], type: 'kernel', filesystem: 'initramfs' },
    ] } } };
  assert.equal(resolveBuildOutputs(profiles, names, true).imageName, names[0]);
  assert.throws(() => resolveBuildOutputs(profiles, names.slice(1), true), /exactly one/);
  assert.throws(() => resolveBuildOutputs(profiles, [...names, names[0].replace('zwrt-', 'immortalwrt-')], true), /exactly one/);
  assert.throws(() => verifyMetadata({ version: { target: 'zte/zx279133', board: 'zte_zx279133-sr1010-max' }, supported_devices: ['zte,zx279133-sr1010-max'] }), /compatible/);
  assert.equal(updateImageName(plan().revision, source), 'g7615av5-lite-next-' + plan().revision + '.bin');
  assert.throws(() => updateImageName('r0-' + source.slice(0, 10), source), /Invalid/);
});

test('partition limits match the installed AV5 16 MiB kernel and 217 MiB UBI layout', () => {
  const entries = [{ name: `sysupgrade-${DEVICE}/kernel`, size: 16 * 1024 ** 2 }, { name: `sysupgrade-${DEVICE}/root`, size: 217 * 1024 ** 2 }];
  assert.equal(verifyPartitionSizes(entries).rootfs_limit_bytes, PROFILE.ubi_bytes);
  assert.throws(() => verifyPartitionSizes([{ ...entries[0], size: entries[0].size + 1 }, entries[1]]), /Kernel exceeds/);
  assert.throws(() => verifyPartitionSizes([entries[0], { ...entries[1], size: entries[1].size + 1 }]), /Rootfs exceeds/);
});

test('workflow controls preserve separate times, explicit build authorization and read-only source freezing', () => {
  const read = name => fs.readFileSync(new URL('../../workflows/' + name, import.meta.url), 'utf8');
  const build = read('build-g7615av5-lite.yml'), publish = read('publish-g7615av5-lite.yml');
  const star = read('build-sr1010-max.yml');
  assert.match(star, /cron: '0 19 \* \* \*'/);
  assert.match(build, /cron: '0 21 \* \* \*'/);
  assert.match(build, /confirm_build:[\s\S]*?default: false/);
  assert.match(build, /if: needs.check.outputs.allowed == 'true'/);
  assert.match(build, /git ls-remote https:\/\/github.com\/fxfall\/ZWRT.git refs\/heads\/next/);
  assert.ok(!build.includes('sync-upstream.sh'));
  assert.ok(!/^  push:/m.test(build)); assert.ok(!/^  push:/m.test(publish));
  assert.match(publish, /candidate_available == 'true'/);
  assert.match(publish, /Ignore paused validation-only runs/);
});
