// Read-only SR1010 Max image checks. Nothing here connects to or flashes a router.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';

const COMPATIBLE = 'zte,zx279133-sr1010-max';
const BOARD = 'zte_zx279133-sr1010-max';
const PROFILE = 'zte_zxslc-sr1010-max';
export const KERNEL_LIMIT = 0x1000000; // Stage-2, kernel, Stage-1 version block and spare blocks
const UBI_LIMIT = 106 * 1024 ** 2;
const fail = (ok, reason) => { if (!ok) throw new Error(reason); };
const align4 = n => Math.ceil(n / 4) * 4;
const strings = value => value ? value.toString('utf8').split('\0').filter(Boolean) : [];
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let bit = 0; bit < 8; bit++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
export function rawCrc32(bytes) {
  let value = 0xffffffff;
  for (const b of bytes) value = crcTable[(value ^ b) & 255] ^ (value >>> 8);
  return value >>> 0;
}
export const crc32 = bytes => (rawCrc32(bytes) ^ 0xffffffff) >>> 0;

export function readFwtoolMetadata(image) {
  fail(image.length >= 40, 'Image is too short for fwtool metadata.');
  const trailer = image.subarray(-16);
  fail(trailer.toString('ascii', 0, 4) === 'FWx0' && trailer[8] === 1, 'Missing fwtool information trailer.');
  const size = trailer.readUInt32BE(12);
  fail(size >= 24 && size <= 32768 && size < image.length, 'Invalid fwtool metadata length.');
  fail(trailer.readUInt32BE(4) === rawCrc32(image.subarray(0, -16)), 'fwtool CRC mismatch.');
  const start = image.length - size;
  fail(image.readUInt32BE(start) === 0 && image.readUInt32BE(start + 4) === 0, 'Unsupported fwtool metadata header.');
  const metadata = JSON.parse(image.toString('utf8', start + 8, image.length - 16));
  fail(metadata.supported_devices?.includes(COMPATIBLE), 'Wrong supported device in embedded metadata.');
  fail(metadata.version?.board === BOARD && metadata.version?.target === 'zte/zx279133', 'Wrong embedded board or target.');
  fail(metadata.compat_version === '1.0', 'Image layout compatibility version requires review.');
  return { metadata, payloadEnd: start, crc32_verified: true };
}

export function parseTar(image, payloadEnd) {
  const entries = [];
  const seen = new Set();
  let offset = 0;
  while (offset + 512 <= payloadEnd) {
    const header = image.subarray(offset, offset + 512);
    if (header.every(b => b === 0)) {
      fail(offset + 1024 <= payloadEnd && image.subarray(offset, payloadEnd).every(b => b === 0), 'Invalid or incomplete tar terminator.');
      return entries;
    }
    const field = (a, b) => header.subarray(a, b).toString('utf8').replace(/\0.*$/s, '').trim();
    const name = (field(345, 500) ? field(345, 500) + '/' : '') + field(0, 100);
    fail(name && !name.startsWith('/') && !name.split('/').includes('..') && !seen.has(name), 'Unsafe or duplicate tar member.');
    seen.add(name);
    fail(/^[0-7]+$/.test(field(124, 136)), 'Unsupported tar member size.');
    const size = parseInt(field(124, 136), 8);
    const sum = [...header].reduce((n, b, i) => n + (i >= 148 && i < 156 ? 32 : b), 0);
    fail(parseInt(field(148, 156), 8) === sum, 'Tar header checksum mismatch.');
    const type = field(156, 157);
    fail(['', '0', '5'].includes(type), 'Unexpected tar member type.');
    fail(size >= 0 && Number.isSafeInteger(size) && offset + 512 + Math.ceil(size / 512) * 512 <= payloadEnd, 'Truncated tar member.');
    entries.push({ name, type, size, offset: offset + 512 });
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error('Missing sysupgrade tar terminator.');
}

export function parseFdt(bytes) {
  fail(bytes.length >= 40 && bytes.readUInt32BE(0) === 0xd00dfeed, 'Invalid FDT/FIT magic.');
  const total = bytes.readUInt32BE(4), structure = bytes.readUInt32BE(8), names = bytes.readUInt32BE(12);
  const namesSize = bytes.readUInt32BE(32), structureSize = bytes.readUInt32BE(36);
  fail(total <= bytes.length && total >= 40 && structure >= 40 && names >= 40 && names + namesSize <= total && structure + structureSize <= total, 'Invalid FDT block bounds.');
  fail(structure + structureSize <= names || names + namesSize <= structure, 'Overlapping FDT blocks.');
  const cstring = (start, end) => {
    const stop = bytes.indexOf(0, start); fail(stop >= start && stop < end, 'Unterminated FDT string.');
    return bytes.toString('utf8', start, stop);
  };
  const nodes = new Map(), stack = [];
  let position = structure, ended = false;
  while (position + 4 <= structure + structureSize) {
    const token = bytes.readUInt32BE(position); position += 4;
    if (token === 1) {
      const name = cstring(position, structure + structureSize); position = align4(position + Buffer.byteLength(name) + 1);
      stack.push(name); const key = '/' + stack.slice(1).join('/');
      fail(!nodes.has(key), 'Duplicate FDT node.'); nodes.set(key, new Map());
    } else if (token === 2) {
      fail(stack.length > 0, 'Unbalanced FDT nodes.'); stack.pop();
    } else if (token === 3) {
      fail(stack.length > 0 && position + 8 <= structure + structureSize, 'Invalid FDT property.');
      const length = bytes.readUInt32BE(position), nameOffset = bytes.readUInt32BE(position + 4); position += 8;
      fail(nameOffset < namesSize && position + length <= structure + structureSize, 'Invalid FDT property bounds.');
      const name = cstring(names + nameOffset, names + namesSize), node = nodes.get('/' + stack.slice(1).join('/'));
      fail(!node.has(name), 'Duplicate FDT property.'); node.set(name, bytes.subarray(position, position + length)); position = align4(position + length);
    } else if (token === 4) {
      continue;
    } else if (token === 9) {
      fail(stack.length === 0, 'Incomplete FDT node tree.'); ended = true; break;
    } else throw new Error('Unknown FDT token.');
  }
  fail(ended && nodes.has('/'), 'FDT end marker is missing.');
  return { nodes, total };
}

export function verifyDeviceTree(bytes) {
  const { nodes } = parseFdt(bytes);
  const compatible = strings(nodes.get('/').get('compatible'));
  fail(compatible.includes(COMPATIBLE), 'Embedded device tree is for a different board.');
  const partitions = {};
  for (const [key, props] of nodes) {
    const label = strings(props.get('label'))[0];
    if (!['stage2', 'kernel', 'ubi'].includes(label)) continue;
    const parent = nodes.get(key.slice(0, key.lastIndexOf('/')) || '/');
    const addressCells = parent?.get('#address-cells')?.readUInt32BE(0) ?? 2;
    const sizeCells = parent?.get('#size-cells')?.readUInt32BE(0) ?? 1;
    const reg = props.get('reg');
    fail(reg && [1, 2].includes(addressCells) && [1, 2].includes(sizeCells) && reg.length === (addressCells + sizeCells) * 4, 'Unsupported partition address format.');
    const number = (start, cells) => { let n = 0n; for (let i = 0; i < cells; i++) n = (n << 32n) | BigInt(reg.readUInt32BE((start + i) * 4)); return Number(n); };
    fail(!partitions[label], 'Duplicate flash partition label.');
    partitions[label] = { offset: number(0, addressCells), size: number(addressCells, sizeCells) };
    fail(label !== 'stage2', 'Split Stage-2/raw FIT layout cannot cold boot SR1010 Max.');
  }
  fail(partitions.kernel?.offset === 0x600000 && partitions.kernel?.size === KERNEL_LIMIT, 'Device tree kernel partition differs from the SR1010 Max layout.');
  fail(partitions.ubi?.offset === 0x1600000 && partitions.ubi?.size === UBI_LIMIT, 'Device tree UBI partition differs from the SR1010 Max layout.');
  return { compatible, partitions, model: strings(nodes.get('/').get('model'))[0] };
}

export function verifyFit(bytes) {
  const { nodes, total } = parseFdt(bytes);
  const defaultConfig = strings(nodes.get('/configurations')?.get('default'))[0];
  fail(defaultConfig, 'FIT default configuration is missing.');
  const config = nodes.get('/configurations/' + defaultConfig);
  fail(config, 'FIT default configuration does not exist.');
  const imageData = new Map(), images = [];
  for (const [key, props] of nodes) {
    if (!/^\/images\/[^/]+$/.test(key)) continue;
    const name = key.split('/').at(-1);
    let data = props.get('data');
    if (!data) {
      const size = props.get('data-size')?.readUInt32BE(0);
      const offset = props.get('data-position')?.readUInt32BE(0) ?? (align4(total) + (props.get('data-offset')?.readUInt32BE(0) ?? NaN));
      fail(size > 0 && Number.isSafeInteger(offset) && offset + size <= bytes.length, 'FIT external image data is out of bounds.');
      data = bytes.subarray(offset, offset + size);
    }
    fail(data.length > 0, 'Empty FIT image.');
    const hashes = [];
    for (const [child, hash] of nodes) {
      if (!child.startsWith(key + '/hash') || child.slice(key.length + 1).includes('/')) continue;
      const algorithm = strings(hash.get('algo'))[0], value = hash.get('value');
      fail(value && ['sha1', 'sha256', 'crc32'].includes(algorithm), 'Missing or unsupported FIT image hash.');
      let actual;
      if (algorithm === 'crc32') { actual = Buffer.alloc(4); actual.writeUInt32BE(crc32(data)); }
      else actual = crypto.createHash(algorithm).update(data).digest();
      fail(actual.equals(value), `FIT image hash mismatch: ${name}/${algorithm}`); hashes.push(algorithm);
    }
    fail(hashes.length > 0, `FIT image has no integrity hash: ${name}`);
    imageData.set(name, { data, props });
    images.push({ name, type: strings(props.get('type'))[0], arch: strings(props.get('arch'))[0], bytes: data.length, hashes });
  }
  const kernelName = strings(config.get('kernel'))[0], fdtName = strings(config.get('fdt'))[0];
  const kernel = imageData.get(kernelName), fdt = imageData.get(fdtName);
  fail(kernel && strings(kernel.props.get('type'))[0] === 'kernel' && strings(kernel.props.get('arch'))[0] === 'arm64', 'FIT kernel is not ARM64.');
  fail(fdt && strings(fdt.props.get('type'))[0] === 'flat_dt', 'FIT configuration has no device tree.');
  const compression = strings(fdt.props.get('compression'))[0] ?? 'none';
  fail(['none', 'gzip'].includes(compression), 'Unsupported device-tree compression.');
  const deviceTree = verifyDeviceTree(compression === 'gzip' ? gunzipSync(fdt.data) : fdt.data);
  const ramdisk = strings(config.get('ramdisk'))[0];
  if (ramdisk) fail(imageData.has(ramdisk), 'FIT configuration references a missing ramdisk.');
  return { default_configuration: defaultConfig, images, device_tree: deviceTree };
}

export function verifyZteKernel(bytes) {
  fail(bytes.length > 0x214 + 0x180000 && bytes.length <= KERNEL_LIMIT, 'Invalid SR1010 Max kernel-slot size.');
  fail(bytes.subarray(0, 16).equals(Buffer.from('999999994444444455555555aaaaaaaa', 'hex')), 'Missing SR1010 kernel wrapper.');
  fail(bytes.readUInt32LE(16) === 0, 'Unsupported SR1010 wrapper offset.');
  const header = bytes.subarray(20, 0x214);
  fail(header.subarray(0xf4, 0x104).equals(Buffer.from('333333336666666699999999cccccccc', 'hex')), 'Invalid SR1010 inner magic.');
  fail(header.readUInt32LE(0xa4) === crc32(header.subarray(0, 0xa4)) && header.readUInt32LE(0x1fc) === crc32(header.subarray(0, 0x1fc)), 'SR1010 version-header CRC mismatch.');
  fail(header.readUInt32LE(0x40) === 0 && header.readUInt32LE(0x48) === 0, 'Kernel slot unexpectedly includes a rootfs.');
  fail(header.readUInt32LE(0x8c) === 0, 'Kernel wrapper requests a dedicated bootloader update.');
  fail(header.readUInt32LE(0x30) + 0x214 === bytes.length, 'SR1010 body length mismatch.');
  const body = bytes.length - 0x214;
  // Match sr1010-mkfw.py. flash-single writes a separate header after the aligned body.
  fail(body % 0x20000 === 0 && body + 9 * 0x20000 <= KERNEL_LIMIT, 'Invalid Stage-1 header alignment or reserve.');
  fail(header.readUInt32LE(0x44) === bytes.length, 'Unexpected rootfs offset in kernel slot.');
  fail(strings(header.subarray(0x6c, 0x8c))[0] === 'ZXSLC SR1010', 'Incorrect SR1010 product.');
  const offset = header.readUInt32LE(0x38), length = header.readUInt32LE(0x34);
  fail(offset === 0x214 + 0x180000 + 32 && length > 0 && length % 16 === 0 && offset + length <= bytes.length, 'SR1010 encrypted-kernel bounds mismatch.');
  const magic = Buffer.concat([Buffer.from('33333333cccccccc88888888dddddddd', 'hex'), Buffer.alloc(16, 255)]);
  fail(bytes.subarray(offset - 32, offset).equals(magic), 'SR1010 kernel marker mismatch.');
  fail(header.readUInt32LE(0x98) === crc32(bytes.subarray(0x214, 0x214 + 0x180000)), 'SR1010 stage-2 loader CRC mismatch.');
  const encrypted = bytes.subarray(offset, offset + length);
  fail(header.readUInt32LE(0x3c) === crc32(encrypted), 'SR1010 kernel CRC mismatch.');
  // Public format key from upstream sr1010-mkfw.py; this is not a device secret.
  const cipher = crypto.createDecipheriv('aes-128-ecb', Buffer.from('SR101038c09ffb98', 'ascii'), null); cipher.setAutoPadding(false);
  const fit = Buffer.concat([cipher.update(encrypted), cipher.final()]);
  return { format: "sr1010-kernel-slot", version_header_verified: true, wrapper_crcs_verified: true, dedicated_bootloader_update: false, fit: verifyFit(fit) };
}

export function verifySquashfs(bytes) {
  fail(bytes.length >= 96 && bytes.length <= UBI_LIMIT && bytes.toString('ascii', 0, 4) === 'hsqs', 'Invalid SquashFS rootfs.');
  const block = bytes.readUInt32LE(12), compression = bytes.readUInt16LE(20), major = bytes.readUInt16LE(28);
  const used = Number(bytes.readBigUInt64LE(40));
  fail(major === 4 && bytes.readUInt16LE(30) === 0 && [1, 2, 3, 4, 5, 6].includes(compression), 'Unsupported SquashFS format.');
  fail(block >= 4096 && block <= 1024 ** 2 && (block & (block - 1)) === 0, 'Invalid SquashFS block size.');
  fail(used >= 96 && used <= bytes.length, 'SquashFS data is truncated.');
  for (const offset of [48, 56, 64, 72, 80, 88]) {
    const table = bytes.readBigUInt64LE(offset);
    fail(table === 0xffffffffffffffffn || (table >= 96n && table < BigInt(used)), 'SquashFS table lies outside the rootfs.');
  }
  return { major, compression, block_bytes: block, bytes_used: used, image_bytes: bytes.length };
}

export function inspectSysupgrade(file) {
  const image = fs.readFileSync(file), footer = readFwtoolMetadata(image);
  const entries = parseTar(image, footer.payloadEnd);
  const pick = name => { const found = entries.filter(e => e.name === `sysupgrade-${BOARD}/${name}`); fail(found.length === 1 && found[0].type !== '5', `Missing or duplicate sysupgrade ${name}.`); return found[0]; };
  const kernel = pick('kernel'), root = pick('root'), control = pick('CONTROL');
  fail(entries.filter(e => e.type !== '5').length === 3, 'Unexpected extra sysupgrade payload.');
  fail(kernel.size <= KERNEL_LIMIT && root.size <= UBI_LIMIT, 'Image exceeds SR1010 Max partitions.');
  const controlText = image.toString('utf8', control.offset, control.offset + control.size);
  fail(controlText.split(/\r?\n/).includes(`BOARD=${BOARD}`), 'Sysupgrade CONTROL board does not match SR1010 Max.');
  return { metadata: footer.metadata, fwtool_crc_verified: true, tar_headers_verified: true,
    kernel: verifyZteKernel(image.subarray(kernel.offset, kernel.offset + kernel.size)),
    rootfs: verifySquashfs(image.subarray(root.offset, root.offset + root.size)) };
}

export function verifyBuildConsistency(profiles, manifest, config, metadata, sourceCommit) {
  fail(profiles.target === 'zte/zx279133' && profiles.arch_packages === 'aarch64_cortex-a53', 'Unexpected target/package architecture.');
  fail(/^([0-9a-f]{40})$/.test(sourceCommit) && metadata.version.revision.includes(sourceCommit.slice(0, 7)), 'Image revision differs from the source commit.');
  fail(profiles.profiles?.[PROFILE]?.supported_devices?.includes(COMPATIBLE), 'Build profile does not support SR1010 Max.');
  fail(config.split(/\r?\n/).includes('CONFIG_ARCH="aarch64"') && config.split(/\r?\n/).includes('CONFIG_CPU_TYPE="cortex-a53"'), 'Build configuration has the wrong architecture.');
  const packages = new Map();
  for (const line of manifest.trim().split(/\r?\n/)) {
    const m = line.match(/^(\S+)\s+-\s+(\S+)$/); fail(m && !packages.has(m[1]), 'Invalid or duplicate package manifest entry.'); packages.set(m[1], m[2]);
  }
  fail(packages.has('zte-fwslot'), 'Missing zte-fwslot required by SR1010 Max flash-single.');
  const kernel = profiles.linux_kernel;
  fail(kernel && /^[0-9a-f]{32}$/.test(kernel.vermagic), 'Missing kernel ABI information.');
  fail(packages.get('kernel') === `${kernel.version}~${kernel.vermagic}-r${kernel.release}`, 'Kernel ABI differs between manifest and profiles.');
  const escapedVersion = kernel.version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const versionPrefix = new RegExp('^' + escapedVersion + '(?:[~.+-]|$)');
  const modules = [...packages].filter(([name]) => name.startsWith('kmod-'));
  for (const [name, version] of modules) fail(versionPrefix.test(version), `Kernel-module version mismatch: ${name}`);
  return { package_architecture: profiles.arch_packages, kernel_version: kernel.version, kernel_abi: kernel.vermagic,
    kernel_modules_version_checked: modules.length, package_count: packages.size, source_commit_verified: true };
}

function main() {
  const [file, recordDirectory, outputFile] = process.argv.slice(2);
  fail(file && recordDirectory, 'Usage: node image-integrity.mjs IMAGE BUILD_RECORD_DIRECTORY [REPORT.json]');
  const json = name => JSON.parse(fs.readFileSync(path.join(recordDirectory, name), 'utf8'));
  const oldReport = json('image-verification.json'), provenance = json('build-provenance.json');
  const digest = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const expected = oldReport.images.find(i => i.name === path.basename(file));
  fail(expected?.sha256 === digest && expected.bytes === fs.statSync(file).size, 'Downloaded firmware does not match the build checksum.');
  const integrity = inspectSysupgrade(file);
  fail(isDeepStrictEqual(integrity.metadata, oldReport.metadata), 'Embedded metadata differs from the build record.');
  const manifestFile = fs.readdirSync(recordDirectory).find(n => n.includes(PROFILE) && n.endsWith('.manifest'));
  fail(manifestFile, 'Missing package manifest.');
  const manifest = fs.readFileSync(path.join(recordDirectory, manifestFile), 'utf8');
  const consistency = verifyBuildConsistency(json('profiles.json'), manifest, fs.readFileSync(path.join(recordDirectory, 'full.config'), 'utf8'), integrity.metadata, provenance.source_commit);
  const packages = new Set(manifest.split(/\r?\n/).filter(Boolean).map(s => s.split(/\s+/)[0]));
  for (const p of provenance.selection.packages) fail(packages.has(p), `Selected package is absent: ${p}`);
  for (const name of ['source-status.txt', 'tracked-source.diff']) fail(fs.readFileSync(path.join(recordDirectory, name), 'utf8').trim() === '', 'Tracked source was modified during the build.');
  const report = { passed: true, checked_at: new Date().toISOString(), firmware: path.resolve(file), sha256: digest,
    source_commit: provenance.source_commit, selected_packages: provenance.selection.packages, integrity, consistency,
    scope: { offline_structure_and_consistency: 'passed', router_sysupgrade_test: 'not_run', device_boot: 'not_tested',
      network_ports: 'not_tested', prism_runtime: 'not_tested', npu_hit: 'not_tested' } };
  if (outputFile) fs.writeFileSync(outputFile, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
