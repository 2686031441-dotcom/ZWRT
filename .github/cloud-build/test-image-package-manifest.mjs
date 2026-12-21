import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { normalizeApkManifest, manifestFromSquashfs, verifyImageManifestEvidence } from './image-package-manifest.mjs';

test('APK manifest rejects missing kernel, duplicates and malformed database output', () => {
  assert.equal(normalizeApkManifest('z-last 1\nkernel 7.3.9~abc-r1\na-first 2\n'),
    'a-first - 2\nkernel - 7.3.9~abc-r1\nz-last - 1\n');
  for (const text of ['', 'pkg 1\n', 'kernel 1\nkernel 2', 'kernel 1\nmalformed', 'kernel 1\nname 1 extra'])
    assert.throws(() => normalizeApkManifest(text));
});

test('Publication binds the final-image manifest to the exact image checksum', () => {
  const manifest = 'kernel - 7.3.9-r1\n', image = {name:'star.bin',sha256:'a'.repeat(64)};
  const evidence = { method:'apk-from-final-image', image:image.name, image_sha256:image.sha256,
    manifest_sha256:crypto.createHash('sha256').update(manifest).digest('hex') };
  verifyImageManifestEvidence(evidence, image, manifest);
  assert.throws(() => verifyImageManifestEvidence(undefined, image, manifest));
  assert.throws(() => verifyImageManifestEvidence(evidence, {...image,sha256:'b'.repeat(64)}, manifest));
  assert.throws(() => verifyImageManifestEvidence(evidence, image, manifest + 'npu-qos - 1\n'));
});

test('Real SquashFS extraction reads the final image database instead of global build defaults',
  {skip:process.platform==='win32'}, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'star-manifest-test-'));
  try {
    const input = path.join(dir,'input'), source=path.join(dir,'source'), bin=path.join(source,'staging_dir/host/bin');
    fs.mkdirSync(path.join(input,'lib/apk/db'),{recursive:true}); fs.mkdirSync(bin,{recursive:true});
    fs.mkdirSync(path.join(input,'etc/apk'),{recursive:true});
    fs.writeFileSync(path.join(input,'etc/apk/world'),'kernel\n');
    // The APK reader is a boundary double; extraction uses real mksquashfs and
    // unsquashfs. A conflicting global manifest must never be consulted.
    fs.writeFileSync(path.join(input,'lib/apk/db/fixture'),'kernel 7.3.9-r1\nluci-app-prism 2-r16\n');
    fs.writeFileSync(path.join(source,'global.manifest'),'kernel 7.3.9-r1\nnpu-qos 1\n');
    const apk='#!/bin/sh\nset -eu\n[ "$1" = "--root" ]\nroot="$2"\nshift 2\n[ "$1" = "--keys-dir" ]\n[ "$3" = "--no-logfile" ]\n[ "$4" = "--no-network" ]\n[ "$(cat "$root/etc/apk/world")" = kernel ]\ncat "$root/lib/apk/db/fixture"\n';
    fs.writeFileSync(path.join(bin,'apk'),apk,{mode:0o755});
    const squash=path.join(dir,'root.squashfs');
    execFileSync('mksquashfs',[input,squash,'-noappend','-processors','1','-quiet']);
    const manifest=manifestFromSquashfs(fs.readFileSync(squash),source);
    assert.equal(manifest,'kernel - 7.3.9-r1\nluci-app-prism - 2-r16\n');
    assert.doesNotMatch(manifest,/npu-qos/);
    fs.unlinkSync(path.join(input,'etc/apk/world'));
    const noWorld = path.join(dir,'no-world.squashfs');
    execFileSync('mksquashfs',[input,noWorld,'-noappend','-processors','1','-quiet']);
    assert.throws(()=>manifestFromSquashfs(fs.readFileSync(noWorld),source), /APK world file is missing/);
    fs.rmSync(path.join(input,'lib/apk'),{recursive:true,force:true});
    const missing=path.join(dir,'missing.squashfs');
    execFileSync('mksquashfs',[input,missing,'-noappend','-processors','1','-quiet']);
    assert.throws(()=>manifestFromSquashfs(fs.readFileSync(missing),source));
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});

