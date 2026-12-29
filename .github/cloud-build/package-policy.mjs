import { isDeepStrictEqual } from 'node:util';

export const PACKAGE_POLICY = 'sr1010-no-sqm-wireguard-userspace-v1';
export const MANDATORY_PACKAGES = ['luci-app-fwupdate', 'luci-app-prism'];
// Select the existing device defaults globally too, so virtual dependencies
// cannot resolve to conflicting legacy providers before rootfs assembly.
export const GLOBAL_PROVIDERS = ['firewall4', 'ip-full'];
export const CONFLICTING_PROVIDERS = ['firewall', 'ip-tiny'];
export const EXCLUDED_PACKAGES = [
  'luci-app-zte-sqm', 'luci-i18n-zte-sqm-zh-cn', 'luci-proto-wireguard',
  'npu-qos', 'sqm-npu-policy', 'wireguard-tools',
];
// NNP replaces split datapath modules. SR1010 Max uses DSA with built-in
// RTL8372N tagging. Keep the target's WireGuard kernel module only.
export const REQUIRED_PACKAGES = ['kmod-nnp', 'nnp-firmware', 'kmod-tun', 'kmod-dsa',
  'zte-core', 'kmod-wireguard', 'kmod-usb-storage', 'kmod-usb-storage-uas',
  'automount', 'block-mount', 'openssh-sftp-server', 'kmod-ip6-tunnel', ...GLOBAL_PROVIDERS];
const LEGACY_REQUIRED = ['kmod-zte-npu', 'kmod-zte-fnoffload', 'kmod-npu-tun', 'kmod-zte-rtl8372n',
  'kmod-wireguard', 'kmod-usb-storage', 'kmod-usb-storage-uas', 'automount', 'block-mount',
  'openssh-sftp-server', 'kmod-ip6-tunnel', 'wireguard-tools', 'luci-proto-wireguard'];
const DEVICE = 'zte_zxslc-sr1010-max';
export const DEVICE_PACKAGES_SYMBOL = `CONFIG_TARGET_DEVICE_PACKAGES_zte_zx279133_DEVICE_${DEVICE}`;
const check = (ok, message) => { if (!ok) throw new Error(message); };

export function isExcludedPackage(name) {
  return EXCLUDED_PACKAGES.includes(name) || CONFLICTING_PROVIDERS.includes(name) ||
    /^luci-i18n-(?:zte-sqm|sqm|(?:proto-)?wireguard)-/.test(name) ||
    /^(?:luci-app-sqm|sqm-scripts(?:-.+)?|luci-app-wireguard|wireguard(?:-.+)?)$/.test(name);
}
export function packagePolicy(plan) {
  if (plan.package_policy === undefined && plan.excluded_packages === undefined)
    return { legacy: true, required: LEGACY_REQUIRED, excluded: [] };
  check(plan.package_policy === PACKAGE_POLICY && isDeepStrictEqual(plan.excluded_packages, EXCLUDED_PACKAGES),
    'Missing or altered SR1010 package-exclusion policy.');
  check(Array.isArray(plan.packages) && MANDATORY_PACKAGES.every(p => plan.packages.includes(p)),
    'This SR1010 profile requires Prism and firmware update.');
  check(!plan.packages.some(isExcludedPackage), 'An extra package conflicts with the SQM/WireGuard userspace exclusions.');
  return { legacy: false, required: REQUIRED_PACKAGES, excluded: EXCLUDED_PACKAGES };
}
export function targetConfigLines(plan) {
  if (packagePolicy(plan).legacy) return [`CONFIG_TARGET_zte_zx279133_DEVICE_${DEVICE}=y`];
  const installed = [...new Set([...REQUIRED_PACKAGES, ...plan.packages])].sort();
  // The conflicting providers are disabled globally, so their names can be
  // absent from the APK repository. An unknown name aborts the whole del batch.
  return ['CONFIG_TARGET_MULTI_PROFILE=y', '# CONFIG_TARGET_ALL_PROFILES is not set',
    'CONFIG_TARGET_PER_DEVICE_ROOTFS=y', `CONFIG_TARGET_DEVICE_zte_zx279133_DEVICE_${DEVICE}=y`,
    `${DEVICE_PACKAGES_SYMBOL}="${[...installed, ...EXCLUDED_PACKAGES.map(p => '-' + p)].join(' ')}"`];
}
export function verifyPackageManifest(manifest, plan) {
  const policy = packagePolicy(plan);
  const present = new Set(manifest.split(/\r?\n/).filter(Boolean).map(s => s.split(/\s+/)[0]));
  for (const p of [...policy.required, ...plan.packages])
    check(present.has(p), `Requested package missing from firmware manifest: ${p}`);
  if (!policy.legacy) for (const p of present)
    check(!isExcludedPackage(p), `Excluded package reappeared in firmware manifest: ${p}`);
}
export function packageVerification(plan) {
  const policy = packagePolicy(plan);
  return policy.legacy ? {} : { package_policy: PACKAGE_POLICY, excluded_packages_verified: policy.excluded };
}
export function verifyPackageReport(report, plan) {
  if (packagePolicy(plan).legacy) return;
  check(report.package_policy === PACKAGE_POLICY &&
    isDeepStrictEqual(report.excluded_packages_verified, EXCLUDED_PACKAGES), 'Missing package-exclusion verification.');
}
