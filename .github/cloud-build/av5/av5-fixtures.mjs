import crypto from 'node:crypto';
import { rawCrc32 } from './image-integrity.mjs';
import { PROFILE } from './build-config.mjs';

// Small in-memory fixtures; no firmware is compiled or executed.
const string = text => Buffer.from(text + '\0');
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const padded = bytes => Buffer.concat([bytes, Buffer.alloc((4 - bytes.length % 4) % 4)]);
const board = 'zte_g7615av5';
const metadata = () => ({ metadata_version: '1.1', compat_version: '1.0', supported_devices: ['zte,g7615av5'],
  version: { target: 'zte/zx279133', board, revision: `r39000+${PROFILE.config_revision}-abcdef0111` } });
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
function deviceTree(compatible = 'zte,g7615av5', ubiOffset = 0x2700000) {
  return fdt(['', { compatible: string(compatible), model: string('G7615AV5 test fixture') }, [
    ['flash', {}, [['partitions', { '#address-cells': u32(1), '#size-cells': u32(1) }, [
      ['partition@1700000', { label: string('kernel'), reg: Buffer.concat([u32(0x1700000), u32(16 * 1024 ** 2)]) }, []],
      ['partition@2700000', { label: string('ubi'), reg: Buffer.concat([u32(ubiOffset), u32(217 * 1024 ** 2)]) }, []],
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


export { metadata, withFooter, deviceTree, fit, squashfs, tar };
