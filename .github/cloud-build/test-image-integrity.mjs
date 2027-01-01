import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { crc32, rawCrc32, readFwtoolMetadata, parseTar, parseFdt, verifyDeviceTree,
  verifyFit, verifyZteKernel, verifySquashfs, inspectSysupgrade, verifyBuildConsistency } from './image-integrity.mjs';
import { verifyLocal, WORKFLOW } from './safe-release.mjs';

const string = text => Buffer.from(text + '\0');
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const padded = bytes => Buffer.concat([bytes, Buffer.alloc((4 - bytes.length % 4) % 4)]);
const board = 'zte_zx279133-sr1010-max';
const metadata = () => ({ metadata_version: '1.1', compat_version: '1.0', supported_devices: ['zte,zx279133-sr1010-max'],
  version: { target: 'zte/zx279133', board, revision: 'r0-abcdef0' } });
function withFooter(payload, info = metadata()) {
  const data = Buffer.concat([Buffer.alloc(8), Buffer.from(JSON.stringify(info))]);
  const prefix = Buffer.concat([payload, data]), tail = Buffer.alloc(16);
  tail.write('FWx0'); tail.writeUInt32BE(rawCrc32(prefix), 4); tail[8] = 1; tail.writeUInt32BE(data.length + 16, 12);
  return Buffer.concat([prefix, tail]);
}
function fdt(root) {
  const nameOffsets = new Map(), names = [], chunks = []; let nameLength = 0;
  function node([name, properties, children]) {
    chunks.push(u32(1), padded(string(name)));
    for (const [key, value] of Object.entries(properties)) {
      if (!nameOffsets.has(key)) { nameOffsets.set(key, nameLength); const b = string(key); names.push(b); nameLength += b.length; }
      chunks.push(u32(3), u32(value.length), u32(nameOffsets.get(key)), padded(value));
    }
    for (const child of children) node(child);
    chunks.push(u32(2));
  }
  node(root); chunks.push(u32(9));
  const structure = Buffer.concat(chunks), stringTable = Buffer.concat(names), header = Buffer.alloc(40);
  [0xd00dfeed, 56 + structure.length + stringTable.length, 56, 56 + structure.length, 40, 17, 16, 0, stringTable.length, structure.length].forEach((n, i) => header.writeUInt32BE(n, i * 4));
  return Buffer.concat([header, Buffer.alloc(16), structure, stringTable]);
}
function deviceTree(compatible = 'zte,zx279133-sr1010-max', ubiOffset = 0x1600000) {
  return fdt(['', { compatible: string(compatible), model: string('SR1010 Max test fixture') }, [
    ['flash', {}, [['partitions', { '#address-cells': u32(1), '#size-cells': u32(1) }, [
      ['partition@600000', { label: string('kernel'), reg: Buffer.concat([u32(0x600000), u32(16 * 1024 ** 2)]) }, []],
      ['partition@1600000', { label: string('ubi'), reg: Buffer.concat([u32(ubiOffset), u32(106 * 1024 ** 2)]) }, []],
    ]]]],
  ]]);
}
function fit({ arch = 'arm64', tree = deviceTree(), defaultName = 'config-1', badHash = false } = {}) {
  const kernel = Buffer.from('test-kernel-image');
  const hash = data => ['hash-1', { algo: string('sha256'), value: badHash ? Buffer.alloc(32) : crypto.createHash('sha256').update(data).digest() }, []];
  return fdt(['', {}, [
    ['images', {}, [
      ['kernel-1', { data: kernel, type: string('kernel'), arch: string(arch), compression: string('none') }, [hash(kernel)]],
      ['fdt-1', { data: tree, type: string('flat_dt'), arch: string('arm64'), compression: string('none') }, [hash(tree)]],
    ]],
    ['configurations', { default: string(defaultName) }, [['config-1', { kernel: string('kernel-1'), fdt: string('fdt-1') }, []]]],
  ]]);
}
function wrappedKernel(inner = fit(), bootUpdate = 0) {
  const paddedFit = Buffer.concat([inner, Buffer.alloc((16 - inner.length % 16) % 16, 255)]);
  const cipher = crypto.createCipheriv('aes-128-ecb', Buffer.from('SR101038c09ffb98'), null); cipher.setAutoPadding(false);
  const encrypted = Buffer.concat([cipher.update(paddedFit), cipher.final()]);
  const marker = Buffer.concat([Buffer.from('33333333cccccccc88888888dddddddd', 'hex'), Buffer.alloc(16, 255)]);
  let body = Buffer.concat([Buffer.alloc(0x180000), marker, encrypted]);
  body = Buffer.concat([body, Buffer.alloc((0x20000 - body.length % 0x20000) % 0x20000, 255)]);
  const header = Buffer.alloc(512), number = (offset, n) => header.writeUInt32LE(n, offset);
  Buffer.from('333333336666666699999999cccccccc', 'hex').copy(header, 0xf4);
  header.write('ZXSLC SR1010', 0x6c); number(0x44, 0x214 + body.length);
  number(0x30, body.length); number(0x34, encrypted.length); number(0x38, 0x214 + 0x180000 + 32);
  number(0x3c, crc32(encrypted)); number(0x8c, bootUpdate); number(0x98, crc32(body.subarray(0, 0x180000)));
  number(0xa4, crc32(header.subarray(0, 0xa4))); number(0x1fc, crc32(header.subarray(0, 0x1fc)));
  return Buffer.concat([Buffer.from('999999994444444455555555aaaaaaaa', 'hex'), Buffer.alloc(4), header, body]);
}
function squashfs() {
  const data = Buffer.alloc(4096); data.write('hsqs'); data.writeUInt32LE(4096, 12); data.writeUInt16LE(4, 20);
  data.writeUInt16LE(4, 28); data.writeBigUInt64LE(512n, 40);
  for (const offset of [48, 56, 64, 72, 80, 88]) data.writeBigUInt64LE(128n, offset);
  return data;
}
function tar(members) {
  const chunks = [];
  for (const [name, data] of members) {
    const header = Buffer.alloc(512); header.write(name); header.write(data.length.toString(8).padStart(11, '0') + '\0', 124);
    header.fill(32, 148, 156); header.write('0', 156); header.write('ustar\0', 257);
    header.write([...header].reduce((n, b) => n + b, 0).toString(8).padStart(6, '0') + '\0 ', 148);
    chunks.push(header, data, Buffer.alloc((512 - data.length % 512) % 512));
  }
  return Buffer.concat([...chunks, Buffer.alloc(1024)]);
}

test('CRC matches the standard published test vector', () => assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926));
test('fwtool validates embedded metadata and rejects corruption or a different target', () => {
  const image = withFooter(Buffer.alloc(1024)); assert.equal(readFwtoolMetadata(image).metadata.version.board, board);
  const bad = Buffer.from(image); bad[17] ^= 1; assert.throws(() => readFwtoolMetadata(bad), /CRC/);
  assert.throws(() => readFwtoolMetadata(withFooter(Buffer.alloc(1024), { ...metadata(), supported_devices: ['other-board'] })), /device/);
});
test('tar checks complete payloads, duplicate names, traversal and both end blocks', () => {
  const bytes = tar([['file', Buffer.from('hello')]]); assert.equal(parseTar(bytes, bytes.length)[0].size, 5);
  assert.throws(() => parseTar(bytes.subarray(0, -512), bytes.length - 512), /terminator/);
  const duplicate = tar([['file', Buffer.alloc(1)], ['file', Buffer.alloc(1)]]); assert.throws(() => parseTar(duplicate, duplicate.length), /duplicate/);
  const traversal = tar([['../file', Buffer.alloc(1)]]); assert.throws(() => parseTar(traversal, traversal.length), /Unsafe/);
});
test('FDT validates board and the actual flash partition addresses', () => {
  assert.equal(verifyDeviceTree(deviceTree()).partitions.kernel.size, 16 * 1024 ** 2);
  assert.throws(() => verifyDeviceTree(deviceTree('zte,another-board')), /different board/);
  assert.throws(() => verifyDeviceTree(deviceTree(undefined, 0x1500000)), /UBI partition/);
  const bad = deviceTree(); bad.writeUInt32BE(bad.length + 1, 4); assert.throws(() => parseFdt(bad), /bounds/);
});
test('FIT checks selected configuration, hashes and ARM64 kernel', () => {
  assert.equal(verifyFit(fit()).images.length, 2);
  assert.throws(() => verifyFit(fit({ badHash: true })), /hash mismatch/);
  assert.throws(() => verifyFit(fit({ arch: 'arm' })), /ARM64/);
  assert.throws(() => verifyFit(fit({ defaultName: 'missing' })), /does not exist/);
});
test('ZTE kernel wrapper checks header/body CRCs, decrypts FIT and blocks bootloader writes', () => {
  assert.equal(verifyZteKernel(wrappedKernel()).fit.default_configuration, 'config-1');
  const bad = wrappedKernel(); bad[0x214 + 20] ^= 1; assert.throws(() => verifyZteKernel(bad), /loader CRC/);
  assert.throws(() => verifyZteKernel(wrappedKernel(fit(), 1)), /bootloader update/);
});
test('#880: reject the raw FIT itself, split DTS and corrupt version headers', () => {
  assert.throws(() => verifyZteKernel(fit()), /kernel-slot size|kernel wrapper/);
  assert.throws(() => verifyZteKernel(Buffer.alloc(0x1000001)), /kernel-slot size/);
  const split = deviceTree();
  split.write('stage2', split.indexOf(Buffer.from('kernel\0')));
  assert.throws(() => verifyFit(fit({ tree: split })), /Split Stage-2/);
  const bad = wrappedKernel(); bad[20 + 0xa8] ^= 1;
  assert.throws(() => verifyZteKernel(bad), /version-header CRC/);
  const badPayload = wrappedKernel(); badPayload[0x180234] ^= 1;
  assert.throws(() => verifyZteKernel(badPayload), /kernel CRC/);
});
test('SquashFS detects wrong magic and truncated filesystem data', () => {
  assert.equal(verifySquashfs(squashfs()).major, 4);
  const bad = squashfs(); bad.writeBigUInt64LE(8192n, 40); assert.throws(() => verifySquashfs(bad), /truncated/);
  const wrong = squashfs(); wrong[0] = 0; assert.throws(() => verifySquashfs(wrong), /Invalid/);
});
test('Kernel ABI and module versions must agree with profiles and manifest', () => {
  const profiles = { target: 'zte/zx279133', arch_packages: 'aarch64_cortex-a53', profiles: { 'zte_zxslc-sr1010-max': { supported_devices: ['zte,zx279133-sr1010-max'] } },
    linux_kernel: { version: '7.3.7', release: '1', vermagic: 'a'.repeat(32) } };
  const manifest = `kernel - 7.3.7~${'a'.repeat(32)}-r1\nkmod-npu-tun - 7.3.7-r1\nzte-fwslot - 1\n`;
  const config = 'CONFIG_ARCH="aarch64"\nCONFIG_CPU_TYPE="cortex-a53"\n';
  verifyBuildConsistency(profiles, manifest, config, metadata(), 'abcdef0' + '0'.repeat(33));
  assert.throws(() => verifyBuildConsistency(profiles, manifest.replace('zte-fwslot - 1\n', ''), config, metadata(), 'abcdef0' + '0'.repeat(33)), /zte-fwslot/);
  assert.throws(() => verifyBuildConsistency(profiles, manifest.replace('~aaaa', '~bbbb'), config, metadata(), 'abcdef0' + '0'.repeat(33)), /Kernel ABI/);
  assert.throws(() => verifyBuildConsistency(profiles, manifest.replace('kmod-npu-tun - 7.3.7', 'kmod-npu-tun - 6.6.1'), config, metadata(), 'abcdef0' + '0'.repeat(33)), /module version/);
});
test('Complete sysupgrade structure passes, but a different CONTROL board fails', () => {
  const members = [['CONTROL', Buffer.from(`BOARD=${board}\n`)], ['kernel', wrappedKernel()], ['root', squashfs()]];
  const make = list => withFooter(tar(list.map(([name, data]) => [`sysupgrade-${board}/${name}`, data])));
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'zwrt-image-test-')), file = path.join(directory, 'image.bin');
  try {
    fs.writeFileSync(file, make(members)); assert.equal(inspectSysupgrade(file).kernel.fit.images.length, 2);
    fs.writeFileSync(file, make([...members, ['stage2', Buffer.alloc(16)]]));
    assert.throws(() => inspectSysupgrade(file), /extra sysupgrade payload/);
    fs.writeFileSync(file, make([['CONTROL', Buffer.from('BOARD=another\n')], ...members.slice(1)]));
    assert.throws(() => inspectSysupgrade(file), /CONTROL board/);
  } finally { if (fs.existsSync(file)) fs.unlinkSync(file); fs.rmdirSync(directory); }
});

test('Run #8 naming regression: collect -> verify -> prepare-release, with no network or publication', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zwrt-collect-'));
  try {
    const source = path.join(dir, 'zwrt-source'), target = path.join(source, 'bin/targets/zte/zx279133');
    const bin = path.join(source, 'staging_dir/host/bin'), record = path.join(dir, 'build-record');
    const controls = fileURLToPath(new URL('.', import.meta.url));
    const env = { ...process.env, GITHUB_WORKSPACE: dir, RUNNER_TEMP: dir, GITHUB_OUTPUT: '',
      SOURCE_SHA: '15f21c4a1342346522f4a75b22f34eea509386d6', GITHUB_EVENT_NAME: 'push',
      GITHUB_REPOSITORY: '2686031441-dotcom/ZWRT', GITHUB_STEP_SUMMARY: path.join(dir, 'summary'),
      GITHUB_SHA: 'b'.repeat(40), RELEASE_TARGET: 'c'.repeat(40), GITHUB_RUN_ID: '123' };
    const helper = phase => execFileSync(process.execPath, [path.join(controls, 'build-config.mjs'), phase], { env });
    const collect = () => execFileSync('bash', [path.join(controls, 'build.sh'), 'collect'], { env });
    for (const d of [target, bin]) fs.mkdirSync(d, { recursive: true });
    execFileSync('git', ['init', '--quiet', source]);
    helper('plan');
    const info = metadata(); info.version.revision = 'r0+38693-15f21c4a13';
    const device = 'zte_zxslc-sr1010-max', prefix = 'zwrt-zte-zx279133-' + device;
    const image = prefix + '-squashfs-sysupgrade.bin', rescue = prefix + '-initramfs.itb';
    // Tool doubles supply metadata and package database reads for the compact
    // byte fixture; all independent image checks still run. A separate test
    // verifies real SquashFS extraction.
    fs.writeFileSync(path.join(bin, 'fwtool'), '#!/bin/sh\nset -eu\n[ "$1" = "-i" ]\n[ "$3" = "' +
      path.join(target, image) + '" ]\ncp "$GITHUB_WORKSPACE/fixture.json" "$2"\n', { mode: 0o755 });
    fs.writeFileSync(path.join(dir, 'fixture.json'), JSON.stringify(info));
    const members = [['CONTROL', Buffer.from('BOARD=' + board + '\n')], ['kernel', wrappedKernel()], ['root', squashfs()]];
    const data = withFooter(tar(members.map(([name, b]) => ['sysupgrade-' + board + '/' + name, b])), info);
    const images = [[image, data, 'sysupgrade', 'squashfs'], [rescue, fit(), 'kernel', 'initramfs']].map(
      ([name, bytes, type, filesystem]) => {
        fs.writeFileSync(path.join(target, name), bytes);
        return { name, type, filesystem, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), size: bytes.length };
      });
    fs.writeFileSync(path.join(target, 'sha256sums'), images.map(i => i.sha256 + '  ' + i.name).join('\n'));
    const profiles = { target: 'zte/zx279133', arch_packages: 'aarch64_cortex-a53',
      linux_kernel: { version: '7.3.9', release: '1', vermagic: 'a'.repeat(32) },
      profiles: { [device]: { images, image_prefix: prefix, supported_devices: info.supported_devices } } };
    fs.writeFileSync(path.join(target, 'profiles.json'), JSON.stringify(profiles));
    const packages = ['kmod-nnp', 'nnp-firmware', 'kmod-tun', 'kmod-dsa', 'kmod-zte-rtl8372n',
      'kmod-usb-storage', 'kmod-usb-storage-uas', 'automount', 'block-mount', 'openssh-sftp-server',
      'zte-core', 'zte-fwslot', 'kmod-wireguard', 'kmod-ip6-tunnel', 'firewall4', 'ip-full', 'luci-app-prism', 'luci-app-fwupdate'];
    const manifest = ['kernel - 7.3.9~' + 'a'.repeat(32) + '-r1', ...packages.map(p => p + ' - 7.3.9-r1')].join('\n');
    // Run #22 produced a generic manifest, not a device-named one. It describes
    // root.orig, including removed packages, so renaming it would be incorrect.
    fs.writeFileSync(path.join(target, 'zwrt-zte-zx279133.manifest'), manifest + '\nnpu-qos - 1');
    fs.writeFileSync(path.join(dir, 'fixture-apk-manifest'), manifest.replaceAll(' - ', ' '));
    fs.writeFileSync(path.join(bin, 'unsquashfs'), '#!/bin/sh\nset -eu\n[ "$1" = "-no-progress" ]\n[ "$4" = "-d" ]\n[ "$7" = lib/apk ]\n[ "$8" = etc/apk/world ]\nmkdir -p "$5/lib/apk/db" "$5/etc/apk"\nprintf "kernel\\n" > "$5/etc/apk/world"\ncp "$GITHUB_WORKSPACE/fixture-apk-manifest" "$5/lib/apk/db/fixture"\n', {mode:0o755});
    fs.writeFileSync(path.join(bin, 'apk'), '#!/bin/sh\nset -eu\n[ "$1" = "--root" ]\n[ -f "$2/etc/apk/world" ]\ncat "$2/lib/apk/db/fixture"\n', {mode:0o755});
    env.PATH = bin + path.delimiter + env.PATH;
    const config = fs.readFileSync(path.join(record, 'config.seed'), 'utf8') + 'CONFIG_ARCH="aarch64"\nCONFIG_CPU_TYPE="cortex-a53"\n' +
      packages.map(p => 'CONFIG_PACKAGE_' + p + '=y').join('\n');
    fs.writeFileSync(path.join(source, '.config'), config);
    fs.writeFileSync(path.join(record, 'full.config'), config);
    collect();
    const out = path.join(dir, 'firmware');
    assert.deepEqual(fs.readFileSync(path.join(out, image)), data);
    assert.equal(fs.readFileSync(path.join(out, prefix + '.manifest'), 'utf8'), manifest.split('\n').sort().join('\n')+'\n');
    assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'image-verification.json'))).image_package_manifest.method,'apk-from-final-image');
    helper('prepare-release');
    assert.deepEqual(fs.readFileSync(path.join(out, 'zwrt-zte-zx279133-zte_zxslc-sr1010-max-r0+38693-15f21c4a13.bin')), data);
    fs.writeFileSync(path.join(record, 'source-status.txt'), '');
    const run = { id: 123, repository: { full_name: env.GITHUB_REPOSITORY },
      head_repository: { full_name: env.GITHUB_REPOSITORY }, head_branch: 'next', path: WORKFLOW,
      event: 'push', status: 'completed', conclusion: 'success', head_sha: env.GITHUB_SHA,
      run_number: 1, run_attempt: 1 };
    verifyLocal(dir, env.GITHUB_REPOSITORY, run);
    const updatePath = path.join(out, 'update-manifest.json');
    const update = JSON.parse(fs.readFileSync(updatePath, 'utf8'));
    assert.equal(update.branch, 'master');
    fs.writeFileSync(updatePath, JSON.stringify({ ...update, branch: 'next' }));
    assert.throws(() => verifyLocal(dir, env.GITHUB_REPOSITORY, run), /Wrong updater alias/);
    fs.writeFileSync(updatePath, JSON.stringify(update));
    // Publication repeats the exclusion check; a clean build-time report alone
    // cannot authorize leaking the policy daemon back into an actual manifest.
    for (const p of ['npu-qos', 'sqm-npu-policy', 'wireguard-tools', 'luci-proto-wireguard']) {
      for (const dest of [out, record]) fs.writeFileSync(path.join(dest, prefix + '.manifest'), manifest + '\n' + p + ' - 1');
      assert.throws(() => verifyLocal(dir, env.GITHUB_REPOSITORY, run), /Excluded package reappeared/);
    }
    for (const dest of [out, record]) fs.writeFileSync(path.join(dest, prefix + '.manifest'), manifest);
    fs.writeFileSync(path.join(target, 'sha256sums'), 'wrong\n');
    assert.throws(collect);
    assert.match(fs.readFileSync(path.join(record, 'verify-images.log'), 'utf8'), /Build checksum mismatch/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
