import test from 'node:test';
import assert from 'node:assert/strict';
import { PROFILE, REQUIRED, REQUIRED_FEATURE_FILES, makePlan, seedConfig,
  verifyConfig, verifyManifest, verifyFeatureFiles } from './build-config.mjs';

const plan = () => ({ ...makePlan(), revision: 'r38944+5-c0cdf5d6f4' });
const config = p => seedConfig(p) + REQUIRED.map(n => `CONFIG_PACKAGE_${n}=y`).join('\n') + '\n';
const manifest = () => REQUIRED.map(n => `${n} - 1`).join('\n') + '\n';

test('ZMesh migration keeps the agent, controller, UI and updater while removing obsolete requirements', () => {
  assert.equal(PROFILE.config_revision, 5);
  for (const name of ['zmesh-agent', 'zmeshd', 'zmeshd-ir', 'zmesh-ctl', 'luci-app-zmesh',
    'fwupdate', 'luci-app-fwupdate', 'zte-pon-tools', 'luci-app-zte-pon', 'kmod-zte-zx279201',
    'ppp', 'ppp-mod-pppoe', 'luci-proto-ppp'])
    assert.ok(REQUIRED.includes(name), name);
  for (const old of ['zte-meshd', 'luci-app-zte-mesh', 'zte-fttrd', 'luci-app-zte-fttr'])
    assert.ok(!REQUIRED.includes(old), old);
  const missingNewController = config(plan()).replace('CONFIG_PACKAGE_zmeshd=y', '# CONFIG_PACKAGE_zmeshd is not set');
  assert.throws(() => verifyConfig(missingNewController, plan()), /Required selection.*zmeshd/);
  verifyConfig(config(plan()), plan());
  verifyManifest(manifest());
});

test('FTTR, SQM and the default SQM translation cannot force excluded apps back into AV5', () => {
  const p = plan(), seed = seedConfig(p);
  for (const n of ['luci-app-zte-fttr', 'zte-fttrd', 'luci-app-zte-sqm',
    'sqm-npu-policy', 'npu-qos', 'luci-i18n-zte-sqm-zh-cn']) {
    assert.ok(seed.includes(`# CONFIG_PACKAGE_${n} is not set`));
    assert.throws(() => verifyConfig(config(p) + `CONFIG_PACKAGE_${n}=y\n`, p), /Excluded AV5 package/);
    verifyConfig(config(p) + `CONFIG_PACKAGE_${n}=m\n`, p);
    assert.throws(() => verifyManifest(manifest() + `${n} - 1\n`), /Excluded AV5 package/);
  }
  assert.throws(() => makePlan({}, { ...PROFILE, excluded_packages: [...PROFILE.excluded_packages, 'zmesh-agent'] }), /Conflicting/);
  assert.notEqual(makePlan().config_digest, makePlan({}, { ...PROFILE, excluded_packages: [] }).config_digest);
  assert.throws(() => verifyConfig(config(p).replace('-npu-qos ', ''), p), /image package exclusions/);
  assert.throws(() => verifyConfig(config(p) + 'CONFIG_TARGET_ALL_PROFILES=y\n', p), /all device profiles/);
  assert.throws(() => makePlan({}, {...PROFILE,rootfs_mode:'global'}), /per-device/);
});

test('native mac80211 Mesh onboarding is retained instead of a QWRT-only or stripped agent', () => {
  const p = plan(), c = config(p);
  assert.equal(p.mesh_backend, 'zwrt');
  assert.throws(() => verifyConfig(c.replace('CONFIG_ZMESH_AGENT_MOD_ZWRT=y', '# CONFIG_ZMESH_AGENT_MOD_ZWRT is not set'), p), /native ZWRT/);
  assert.throws(() => verifyConfig(c + 'CONFIG_ZMESH_AGENT_NO_WSC=y\n', p), /native ZWRT/);
  assert.throws(() => makePlan({}, { ...PROFILE, packages: ['luci-app-fwupdate'] }), /Invalid AV5 package/);
});

test('root filesystem checks catch missing Mesh executables and removed daemons despite a valid manifest', () => {
  verifyFeatureFiles(REQUIRED_FEATURE_FILES);
  // firewall4 legitimately provides fw3 -> fw4 as a compatibility link.
  verifyFeatureFiles([...REQUIRED_FEATURE_FILES, 'sbin/fw3']);
  assert.throws(() => verifyFeatureFiles(REQUIRED_FEATURE_FILES.filter(n => n !== 'usr/sbin/zmesh-agent')), /AV5 feature file missing/);
  for (const n of ['usr/sbin/zte-fttrd', 'usr/sbin/sqm-npu-ctl', 'usr/sbin/sqm-npu-autorate', 'usr/sbin/npu-qos'])
    assert.throws(() => verifyFeatureFiles([...REQUIRED_FEATURE_FILES, n]), /still embedded/);
  assert.throws(() => verifyManifest(manifest() + 'luci-app-prism - 1\n'), /Excluded AV5 package/);
  assert.throws(() => verifyManifest(manifest() + 'luci-app-passwall - 1\n'), /Unexpected AV5 web application/);
});

test('per-device assembly uses one firewall and one ip provider before adding device defaults', () => {
  const p = plan(), c = config(p);
  assert.deepEqual(p.global_packages, ['firewall4', 'ip-full']);
  for (const name of p.global_packages) {
    assert.ok(seedConfig(p).includes(`CONFIG_PACKAGE_${name}=y`));
    assert.throws(() => verifyConfig(c.replaceAll(`CONFIG_PACKAGE_${name}=y`, `CONFIG_PACKAGE_${name}=m`), p), /global provider/);
  }
  for (const old of ['firewall', 'ip-tiny']) {
    assert.ok(p.excluded_packages.includes(old));
    assert.throws(() => verifyConfig(c + `CONFIG_PACKAGE_${old}=y\n`, p), /Excluded AV5 package/);
    assert.throws(() => verifyManifest(manifest() + `${old} - 1\n`), /Excluded AV5 package/);
  }
  assert.throws(() => makePlan({}, {...PROFILE,global_packages:[]}), /global providers/);
});
