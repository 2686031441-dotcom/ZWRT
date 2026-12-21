import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFwtoolMetadata, parseTar, verifySquashfs } from './image-integrity.mjs';

const check = (ok, message) => { if (!ok) throw new Error(message); };
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

export function normalizeApkManifest(text) {
  const seen = new Set();
  const lines = text.trim().split(/\r?\n/).map(line => {
    const m = /^([A-Za-z0-9][A-Za-z0-9+_.-]*)\s+(\S+)$/.exec(line.trim());
    check(m && !seen.has(m[1]), 'Invalid or duplicate APK image manifest entry.');
    seen.add(m[1]);
    return m[1] + ' - ' + m[2];
  });
  check(lines.length > 0 && seen.has('kernel'), 'Image package database has no kernel package.');
  return lines.sort().join('\n') + '\n';
}

export function manifestFromSquashfs(bytes, source) {
  verifySquashfs(bytes);
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'sr1010-image-manifest-'));
  try {
    const squash = path.join(temporary, 'root.squashfs'), root = path.join(temporary, 'root');
    fs.writeFileSync(squash, bytes);
    // APK 3 reads the installed database and etc/apk/world even for list.
    // Extract both from this image; root.orig can include excluded packages.
    execFileSync('unsquashfs', ['-no-progress', '-processors', '1', '-d', root, squash, 'lib/apk', 'etc/apk/world'], {
      stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 4 * 1024 * 1024,
    });
    check(fs.existsSync(path.join(root, 'lib/apk/db')), 'Final image APK database is missing.');
    check(fs.lstatSync(path.join(root, 'etc/apk/world'), { throwIfNoEntry: false })?.isFile(),
      'Final image APK world file is missing or not a regular file.');
    const output = execFileSync(path.join(source, 'staging_dir/host/bin/apk'),
      ['--root', root, '--keys-dir', source, '--no-logfile', '--no-network',
        '--repositories-file', '/dev/null', 'list', '--quiet', '--manifest'],
      { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
    return normalizeApkManifest(output);
  } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
}

export function imagePackageManifest(file, source) {
  const bytes = fs.readFileSync(file), footer = readFwtoolMetadata(bytes);
  const members = parseTar(bytes, footer.payloadEnd);
  const roots = members.filter(e => e.name === 'sysupgrade-zte_zx279133-sr1010-max/root' && ['', '0'].includes(e.type));
  check(roots.length === 1, 'Expected one SR1010 Max root filesystem.');
  const entry = roots[0];
  const manifest = manifestFromSquashfs(bytes.subarray(entry.offset, entry.offset + entry.size), source);
  return { manifest, evidence: { method: 'apk-from-final-image', image: path.basename(file),
    image_sha256: digest(bytes), manifest_sha256: digest(manifest) } };
}

export function verifyImageManifestEvidence(evidence, image, manifest) {
  check(evidence?.method === 'apk-from-final-image' && evidence.image === image.name &&
    evidence.image_sha256 === image.sha256 && evidence.manifest_sha256 === digest(manifest),
    'Final-image package manifest evidence does not match the firmware.');
}

