import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { makePlan, seedConfig, verifyConfig } from './build-config.mjs';
import { PACKAGE_POLICY, MANDATORY_PACKAGES, EXCLUDED_PACKAGES, REQUIRED_PACKAGES, DEVICE_PACKAGES_SYMBOL,
  GLOBAL_PROVIDERS, CONFLICTING_PROVIDERS,
  packagePolicy, verifyPackageManifest, packageVerification, verifyPackageReport } from './package-policy.mjs';

const resolved = plan => seedConfig(plan) + [...REQUIRED_PACKAGES].map(p => `CONFIG_PACKAGE_${p}=y`).join('\n');
const manifest = plan => [...new Set([...REQUIRED_PACKAGES, ...plan.packages])].map(p => `${p} - 1`).join('\n');

test('Manual and daily plans share required apps and the same exclusions', () => {
  const daily = JSON.parse(fs.readFileSync(new URL('./scheduled-inputs.json', import.meta.url), 'utf8'));
  for (const plan of [makePlan({}), makePlan(daily)]) {
    assert.deepEqual(plan.packages, MANDATORY_PACKAGES);
    assert.equal(plan.package_policy, PACKAGE_POLICY);
    assert.deepEqual(plan.excluded_packages, EXCLUDED_PACKAGES);
    assert.equal(plan.local_patches, false);
    verifyConfig(resolved(plan), plan);
    verifyPackageManifest(manifest(plan), plan);
  }
  assert.throws(() => makePlan({ prism: false }));
  assert.throws(() => makePlan({ fwupdate: false }));
  assert.throws(() => makePlan({ package_policy: 'wrong' }));
});
test('Blocked extras cannot reintroduce SQM, policy/autorate tools or WireGuard userspace', () => {
  for (const p of [...EXCLUDED_PACKAGES, 'luci-i18n-zte-sqm-de', 'luci-i18n-proto-wireguard-zh-cn',
    'luci-app-sqm', 'sqm-scripts', 'wireguard-go']) assert.throws(() => makePlan({ extra_packages: p }));
  assert.ok(makePlan({ extra_packages: 'curl kmod-wireguard' }).packages.includes('kmod-wireguard'));
});
test('Upstream forced package builds are compatible only with verified per-device rootfs exclusions', () => {
  const plan = makePlan({}), config = resolved(plan);
  // Official platform Kconfig forces these on. They may be compiled, but the
  // per-device rootfs must remove them; a '# PACKAGE=n' seed is insufficient.
  verifyConfig(config + '\nCONFIG_PACKAGE_wireguard-tools=y\nCONFIG_PACKAGE_luci-proto-wireguard=y\n', plan);
  for (const line of ['CONFIG_TARGET_MULTI_PROFILE=y', 'CONFIG_TARGET_PER_DEVICE_ROOTFS=y',
    `${DEVICE_PACKAGES_SYMBOL}=${config.split(`${DEVICE_PACKAGES_SYMBOL}=`)[1].split('\n')[0]}`])
    assert.throws(() => verifyConfig(config.replace(line, ''), plan));
  for (const p of EXCLUDED_PACKAGES) assert.throws(() => verifyConfig(config.replace('-' + p, ''), plan));
  assert.throws(() => verifyConfig(config + '\nCONFIG_TARGET_DEVICE_zte_zx279133_DEVICE_other=y\n', plan));
});
test('Every excluded package is rejected in the final image manifest', () => {
  const plan = makePlan({}), clean = manifest(plan);
  for (const p of [...EXCLUDED_PACKAGES, 'luci-i18n-zte-sqm-en'])
    assert.throws(() => verifyPackageManifest(clean + `\n${p} - 1`, plan), /Excluded package reappeared/);
  for (const p of ['kmod-nnp', 'nnp-firmware', 'kmod-tun', 'kmod-dsa', 'kmod-zte-rtl8372n', 'zte-core',
    'kmod-wireguard', ...MANDATORY_PACKAGES])
    assert.throws(() => verifyPackageManifest(clean.split('\n').filter(l => !l.startsWith(p + ' ')).join('\n'), plan), /missing/);
});

test('Per-device rootfs selects full providers globally before virtual dependencies resolve', () => {
  const plan = makePlan({}), config = seedConfig(plan);
  verifyConfig(config, plan);
  for (const p of REQUIRED_PACKAGES) assert.ok(config.includes(`CONFIG_PACKAGE_${p}=y\n`));
  for (const p of GLOBAL_PROVIDERS) {
    assert.throws(() => verifyConfig(config.replaceAll(`CONFIG_PACKAGE_${p}=y`, `CONFIG_PACKAGE_${p}=m`), plan), /Required selection/);
    assert.throws(() => verifyPackageManifest(manifest(plan).split('\n').filter(l => !l.startsWith(p + ' ')).join('\n'), plan), /missing/);
  }
  const line = config.split('\n').find(l => l.startsWith(DEVICE_PACKAGES_SYMBOL + '='));
  const devicePackages = JSON.parse(line.slice(line.indexOf('=') + 1)).split(' ');
  for (const p of CONFLICTING_PROVIDERS) {
    assert.throws(() => makePlan({extra_packages:p}));
    assert.throws(() => verifyConfig(config + `\nCONFIG_PACKAGE_${p}=y\n`, plan), /Conflicting global provider/);
    assert.throws(() => verifyPackageManifest(manifest(plan) + `\n${p} - 1`, plan), /Excluded package/);
    assert.ok(config.includes(`# CONFIG_PACKAGE_${p} is not set\n`));
    assert.ok(!devicePackages.includes('-' + p));
    assert.throws(() => verifyConfig(config.replace(line, line.slice(0, -1) + ' -' + p + '"'), plan));
  }
  assert.deepEqual(devicePackages.filter(p => p.startsWith('-')), EXCLUDED_PACKAGES.map(p => '-' + p));
});
test('Plan and verification metadata cannot silently lose exclusions', () => {
  const plan = makePlan({}), report = packageVerification(plan);
  verifyPackageReport(report, plan);
  for (const changed of [{ ...plan, excluded_packages: [] }, { ...plan, package_policy: 'wrong' },
    { ...plan, packages: ['luci-app-fwupdate'] }]) assert.throws(() => packagePolicy(changed));
  assert.throws(() => verifyPackageReport({}, plan));
  assert.throws(() => verifyPackageReport({ ...report, excluded_packages_verified: [] }, plan));
});
test('Legacy verified bundles retain their original package expectations', () => {
  const legacy = { device: 'zte_zxslc-sr1010-max', packages: MANDATORY_PACKAGES, initramfs: true, local_patches: false };
  const required = packagePolicy(legacy).required;
  const config = seedConfig(legacy) + required.map(p => `CONFIG_PACKAGE_${p}=y`).join('\n');
  verifyConfig(config, legacy);
  verifyPackageManifest([...required, ...MANDATORY_PACKAGES, 'npu-qos'].map(p => `${p} - 1`).join('\n'), legacy);
  assert.throws(() => verifyPackageManifest(manifest(makePlan({})), legacy), /missing/);
});
test('Native OpenWrt merge_packages applies removals after device defaults', { skip: process.platform === 'win32' }, () => {
  const plan = makePlan({}), config = seedConfig(plan);
  const extra = JSON.parse(config.split(`${DEVICE_PACKAGES_SYMBOL}=`)[1].split('\n')[0]);
  // The merge macro is the public include/image.mk algorithm, independent of
  // our planner. Negative entries override device defaults without source edits.
  const program = String.raw`define merge_packages
  $(1) :=
  $(foreach pkg,$(2),
    $(1) := $$(strip $$(filter-out -$$(patsubst -%,%,$(pkg)) $$(patsubst -%,%,$(pkg)),$$($(1))) $(pkg))
  )
endef
DEVICE := luci-app-zte-sqm luci-i18n-zte-sqm-zh-cn npu-qos sqm-npu-policy wireguard-tools luci-proto-wireguard kmod-nnp kmod-wireguard
EXTRA := ` + extra + String.raw`
$(eval $(call merge_packages,RESULT,$(DEVICE) $(EXTRA)))
all:
` + '\t@printf \'%s\\n\' "$(RESULT)"\n';
  const result = execFileSync('make', ['--no-print-directory', '-f', '-'], { input: program, encoding: 'utf8' }).trim().split(/\s+/);
  for (const p of EXCLUDED_PACKAGES) { assert.ok(result.includes('-' + p)); assert.ok(!result.includes(p)); }
  for (const p of ['kmod-nnp', 'kmod-wireguard', ...MANDATORY_PACKAGES]) assert.ok(result.includes(p));
});
test('Only SR1010 defaults change; shared AV5 profile and source synchronization remain separate', () => {
  const av5 = JSON.parse(fs.readFileSync(new URL('./av5/profile.json', import.meta.url), 'utf8'));
  assert.ok(!('package_policy' in av5));
  const workflow = fs.readFileSync(new URL('../workflows/build-sr1010-max.yml', import.meta.url), 'utf8');
  const inputs = workflow.split('    inputs:')[1].split('  push:')[0];
  assert.doesNotMatch(inputs, /^      (prism|fwupdate):/m);
  assert.match(workflow, /Run|run|inputs/);
});
