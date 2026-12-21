import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { normalizeApkManifest, manifestFromSquashfs, imagePackageManifest,
  verifyImageManifestEvidence } from './image-package-manifest.mjs';
import { metadata, withFooter, tar, squashfs } from './av5-fixtures.mjs';

test('AV5 final-image APK manifest rejects empty, malformed and duplicate package output', () => {
  assert.equal(normalizeApkManifest('z-last 1\nkernel 7.3.9~abc-r1\na-first 2\n'),
    'a-first - 2\nkernel - 7.3.9~abc-r1\nz-last - 1\n');
  for (const text of ['', 'pkg 1\n', 'kernel 1\nkernel 2', 'kernel 1\nmalformed', 'kernel 1\nname 1 extra'])
    assert.throws(() => normalizeApkManifest(text));
});

test('AV5 manifest evidence binds the final package set to its exact firmware image', () => {
  const manifest = 'kernel - 7.3.9-r1\n', image = {name:'av5.bin',sha256:'a'.repeat(64)};
  const evidence = { method:'apk-from-final-image', image:image.name, image_sha256:image.sha256,
    manifest_sha256:crypto.createHash('sha256').update(manifest).digest('hex') };
  verifyImageManifestEvidence(evidence, image, manifest);
  assert.throws(() => verifyImageManifestEvidence(undefined, image, manifest));
  assert.throws(() => verifyImageManifestEvidence(evidence, {...image,name:'star.bin'}, manifest));
  assert.throws(() => verifyImageManifestEvidence(evidence, {...image,sha256:'b'.repeat(64)}, manifest));
  assert.throws(() => verifyImageManifestEvidence(evidence, image, manifest + 'npu-qos - 1\n'));
});

test('AV5 image package extraction rejects a Star root filesystem before calling external tools', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'av5-wrong-manifest-'));
  try {
    const file = path.join(dir, 'wrong.bin');
    fs.writeFileSync(file, withFooter(tar([['sysupgrade-zte_zx279133-sr1010-max/root',squashfs()]]),metadata()));
    assert.throws(() => imagePackageManifest(file,dir), /Expected one G7615AV5 root filesystem/);
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});

test('Real SquashFS extraction reads AV5 image APK database without consulting the generic manifest',
  {skip:process.platform==='win32'}, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'av5-manifest-test-'));
  try {
    const input = path.join(dir,'input'), source=path.join(dir,'source'), bin=path.join(source,'staging_dir/host/bin');
    fs.mkdirSync(path.join(input,'lib/apk/db'),{recursive:true}); fs.mkdirSync(bin,{recursive:true});
    fs.mkdirSync(path.join(input,'etc/apk'),{recursive:true});
    fs.writeFileSync(path.join(input,'etc/apk/world'),'kernel\n');
    fs.writeFileSync(path.join(input,'lib/apk/db/fixture'),'kernel 7.3.9-r1\nluci-app-zmesh 1\nluci-app-fwupdate 2\n');
    fs.writeFileSync(path.join(source,'global.manifest'),'kernel - 7.3.9-r1\nnpu-qos - 1\n');
    const apk='#!/bin/sh\nset -eu\n[ "$1" = "--root" ]\nroot="$2"\nshift 2\n[ "$1" = "--keys-dir" ]\n[ "$3" = "--no-logfile" ]\n[ "$4" = "--no-network" ]\n[ "$5" = "--repositories-file" ]\n[ "$6" = "/dev/null" ]\n[ "$(cat "$root/etc/apk/world")" = kernel ]\ncat "$root/lib/apk/db/fixture"\n';
    fs.writeFileSync(path.join(bin,'apk'),apk,{mode:0o755});
    const squash=path.join(dir,'root.squashfs');
    execFileSync('mksquashfs',[input,squash,'-noappend','-processors','1','-quiet']);
    const manifest=manifestFromSquashfs(fs.readFileSync(squash),source);
    assert.equal(manifest,'kernel - 7.3.9-r1\nluci-app-fwupdate - 2\nluci-app-zmesh - 1\n');
    assert.doesNotMatch(manifest,/npu-qos/);
    const image=path.join(dir,'av5.bin');
    fs.writeFileSync(image,withFooter(tar([['sysupgrade-zte_g7615av5/root',fs.readFileSync(squash)]]),metadata()));
    const extracted=imagePackageManifest(image,source);
    assert.equal(extracted.manifest,manifest);
    verifyImageManifestEvidence(extracted.evidence,{name:'av5.bin',sha256:crypto.createHash('sha256').update(fs.readFileSync(image)).digest('hex')},manifest);
    fs.unlinkSync(path.join(input,'etc/apk/world'));
    const noWorld = path.join(dir,'no-world.squashfs');
    execFileSync('mksquashfs',[input,noWorld,'-noappend','-processors','1','-quiet']);
    assert.throws(()=>manifestFromSquashfs(fs.readFileSync(noWorld),source), /APK world file is missing/);
    fs.rmSync(path.join(input,'lib/apk'),{recursive:true,force:true});
    const missing=path.join(dir,'missing.squashfs');
    execFileSync('mksquashfs',[input,missing,'-noappend','-processors','1','-quiet']);
    assert.throws(()=>manifestFromSquashfs(fs.readFileSync(missing),source), /APK database is missing/);
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});
