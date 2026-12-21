#!/usr/bin/env bash
set -euo pipefail
BASE=4b16b73477571f90a919e53d1c16bca37d5e062a
PIN=44bd6145ddebf6e445fcff20ab23efc170bd88e0
D=$(mktemp -d "${RUNNER_TEMP:?}/zwrt-apk-world.XXXXXX")
W=${GITHUB_WORKSPACE:?}
mkdir -p "$D/legacy" "$D/test-tmp"
export TMPDIR="$D/test-tmp" XDG_CACHE_HOME="$D/cache" CCACHE_DIR="$D/ccache"
ln -s "$W" "$D/candidate"
for sub in .github/cloud-build .github/cloud-build/av5; do
  mkdir -p "$D/legacy/$sub"
  for n in image-package-manifest.mjs image-integrity.mjs; do git -C "$W" show "$BASE:$sub/$n" > "$D/legacy/$sub/$n"; done
done
curl --proto '=https' -fsSL --max-time 60 https://sources.openwrt.org/apk-3.0.5.tar.zst -o "$D/apk.tar.zst"
echo "bdb70571302d4baeafd4558522a49ce4c834c2acb51b954a19a3eea7f20b01b7  $D/apk.tar.zst" | sha256sum -c -
tar -xf "$D/apk.tar.zst" -C "$D"
cd "$D/apk-3.0.5"
curl --proto '=https' -fsSL --max-time 60 "https://raw.githubusercontent.com/fxfall/ZWRT/$PIN/package/system/apk/patches/0001-openwrt-move-layer-db-to-temp-folder.patch" -o "$D/0001-openwrt-move-layer-db-to-temp-folder.patch"
echo "87fe3cdb3222fa7ab8ff8264fe7a4e017475b0ad9d9eb5774364c83d21ab8518  $D/0001-openwrt-move-layer-db-to-temp-folder.patch" | sha256sum -c -
patch --batch --fuzz=0 -p1 < "$D/0001-openwrt-move-layer-db-to-temp-folder.patch"
curl --proto '=https' -fsSL --max-time 60 "https://raw.githubusercontent.com/fxfall/ZWRT/$PIN/package/system/apk/patches/0002-openwrt-wiki-help-link.patch" -o "$D/0002-openwrt-wiki-help-link.patch"
echo "06d2926e5d18a024d48f15afffac484e6e7f0d9ff70bf86a371057ed977539af  $D/0002-openwrt-wiki-help-link.patch" | sha256sum -c -
patch --batch --fuzz=0 -p1 < "$D/0002-openwrt-wiki-help-link.patch"
curl --proto '=https' -fsSL --max-time 60 "https://raw.githubusercontent.com/fxfall/ZWRT/$PIN/package/system/apk/patches/0010-app_list-add-full-print.patch" -o "$D/0010-app_list-add-full-print.patch"
echo "93b429ac6693ad06768607a2c9c0ed65aacc3b300c6e519a4d5bd3ad8fa41f0c  $D/0010-app_list-add-full-print.patch" | sha256sum -c -
patch --batch --fuzz=0 -p1 < "$D/0010-app_list-add-full-print.patch"
curl --proto '=https' -fsSL --max-time 60 "https://raw.githubusercontent.com/fxfall/ZWRT/$PIN/package/system/apk/patches/0011-genhelp-reproducible-gzip.patch" -o "$D/0011-genhelp-reproducible-gzip.patch"
echo "a338662ccbef6b916b7cb2e32c91ef981b9f8e69fe056ad0513fd384ee152d1c  $D/0011-genhelp-reproducible-gzip.patch" | sha256sum -c -
patch --batch --fuzz=0 -p1 < "$D/0011-genhelp-reproducible-gzip.patch"
curl --proto '=https' -fsSL --max-time 60 "https://raw.githubusercontent.com/fxfall/ZWRT/$PIN/package/system/apk/patches/0100-add-add-force-reinstall-option.patch" -o "$D/0100-add-add-force-reinstall-option.patch"
echo "e678174dc65e72716e8561d4db4c589a81aba9a1a24127f010d805f6180b7560  $D/0100-add-add-force-reinstall-option.patch" | sha256sum -c -
patch --batch --fuzz=0 -p1 < "$D/0100-add-add-force-reinstall-option.patch"
VERSION=3.0.5 meson setup build -Dcrypto_backend=openssl -Ddefault_library=static -Ddocs=disabled -Dhelp=disabled -Dlua=disabled -Dpython=disabled -Dtests=disabled -Dzstd=disabled -Durl_backend=wget
VERSION=3.0.5 ninja -j4 -C build src/apk
cd "$W"
R=$(mktemp -d "$D/real-apk-XXXXXX")
apk="$D/apk-3.0.5/build/src/apk"
"$apk" --version
mkdir -p "$R/source/staging_dir/host/bin"
install -m 755 "$apk" "$R/source/staging_dir/host/bin/apk"
printf 'kernel - 7.1.0-r1\nnpu-qos - 1\n' > "$R/source/global.manifest"
for pk in kernel luci-app-fwupdate luci-app-prism luci-app-zmesh; do
  "$apk" mkpkg -I "name:$pk" -I version:7.3.9-r1 -I arch:noarch -I 'description:APK database regression package' -I license:MIT -o "$R/$pk.apk"
done
"$apk" --allow-untrusted mkndx -o "$R/packages.adb" "$R/kernel.apk" "$R/luci-app-fwupdate.apk" "$R/luci-app-prism.apk" "$R/luci-app-zmesh.apk"
for spec in 'star luci-app-prism' 'av5 luci-app-zmesh'; do
  read -r board feature <<< "$spec"
  mkdir -p "$R/root-$board"
  "$apk" --root "$R/root-$board" --keys-dir "$R/source" --no-logfile --no-network --repositories-file /dev/null --allow-untrusted add --initdb --usermode --no-scripts --arch aarch64_cortex-a53 --repository "file://$R/packages.adb" kernel luci-app-fwupdate "$feature"
  test -f "$R/root-$board/etc/apk/world"
  mksquashfs "$R/root-$board" "$R/$board.squashfs" -noappend -processors 1 -quiet -all-root
  mv "$R/root-$board/etc/apk/world" "$R/$board.world"
  mksquashfs "$R/root-$board" "$R/$board-no-world.squashfs" -noappend -processors 1 -quiet -all-root
  mv "$R/$board.world" "$R/root-$board/etc/apk/world"
done
export ZWRT_APK_TEST_DIR="$R" ZWRT_APK_SOURCE_DIR="$D"
node --input-type=module <<'NODE'
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const root = process.env.ZWRT_APK_TEST_DIR, work = process.env.ZWRT_APK_SOURCE_DIR;
const source = path.join(root,'source');
for (const [board, subdir, feature] of [
  ['star','.github/cloud-build','luci-app-prism'],
  ['av5','.github/cloud-build/av5','luci-app-zmesh'],
]) {
  const load = which => import(pathToFileURL(path.join(work,which,subdir,'image-package-manifest.mjs')));
  const old = await load('legacy'), patch = await load('candidate');
  const file = n => fs.readFileSync(path.join(root, n + '.squashfs'));
  assert.throws(()=>old.manifestFromSquashfs(file(board),source),/Failed to open apk database: No such file or directory/);
  const actual = patch.manifestFromSquashfs(file(board),source);
  assert.equal(actual, ['kernel', 'luci-app-fwupdate', feature].sort().map(p=>p+' - 7.3.9-r1').join('\n')+'\n');
  assert.throws(()=>patch.manifestFromSquashfs(file(board+'-no-world'),source),/APK world file is missing/);
  console.log(board + ': old extractor reproduced APK ENOENT; patched extractor returned installed packages ' + actual.trim().replaceAll('\n', '; ') + '; image genuinely missing world rejected');
}
NODE
