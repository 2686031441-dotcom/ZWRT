import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

export const ROLLING_TAG = 'sr1010-max-next';
function check(ok, text) { if (!ok) throw Error(text); }
const updaterName = name => /^(?:sr1010-max-next|zwrt-zte-zx279133-zte_zxslc-sr1010-max)-r[0-9]+(?:\+[0-9]+)?-[0-9a-f]+\.bin$/.test(name);
const generatedName = name => updaterName(name) || /^(?:(?:zwrt|immortalwrt)-zte-zx279133-zte_zxslc-sr1010-max(?:-squashfs-sysupgrade\.bin|-initramfs\.itb|\.manifest)|SHA256SUMS|image-verification\.json|build-provenance\.json|selection\.json|update-manifest\.json|sr1010-max-build-record\.tar\.gz)$/.test(name);
export function obsoleteAssets(release, expected) {
  check(release.tag_name === ROLLING_TAG && Array.isArray(release.assets), 'Wrong rolling release');
  for (const item of expected) {
    check(generatedName(item.name), 'Unexpected current asset name');
    const matches = release.assets.filter(a => a.name === item.name);
    check(matches.length === 1, 'Missing or duplicate uploaded asset: ' + item.name);
    const asset = matches[0];
    check(asset.state === 'uploaded' && asset.size === item.bytes &&
      asset.digest === 'sha256:' + item.sha256, 'Uploaded asset digest/size mismatch: ' + item.name);
  }
  check(expected.some(e => updaterName(e.name)), 'No versioned updater asset');
  const names = new Set(expected.map(x => x.name));
  return release.assets.filter(a => !names.has(a.name) && generatedName(a.name)).map(a => {
    check(Number.isSafeInteger(a.id) && a.id > 0, 'Invalid obsolete asset ID');
    return a.id;
  });
}
export function obsoleteTags(pages) {
  check(Array.isArray(pages), 'Invalid release list');
  return pages.flat().filter(r => !r.draft && /^sr1010-max-next-[0-9]+-[0-9]+$/.test(r.tag_name)).map(r => r.tag_name);
}
function main() {
  const record = path.resolve('build-record');
  if (process.argv[2] === 'verify') {
    const files = fs.readdirSync('firmware').map(n => ({name:n, file:path.join('firmware', n)}));
    files.push({name:'sr1010-max-build-record.tar.gz', file:'sr1010-max-build-record.tar.gz'});
    const expected = files.map(f => ({name:f.name, bytes:fs.statSync(f.file).size,
      sha256:crypto.createHash('sha256').update(fs.readFileSync(f.file)).digest('hex')}));
    const release = JSON.parse(fs.readFileSync(path.join(record, 'github-release.json'), 'utf8'));
    const ids = obsoleteAssets(release, expected);
    fs.writeFileSync(path.join(record, 'obsolete-release-assets.txt'), ids.length ? ids.join('\n') + '\n' : '');
    fs.writeFileSync(path.join(record, 'release-assets-verified.json'), JSON.stringify({passed:true, tag:ROLLING_TAG, expected, obsolete_asset_ids:ids}, null, 2) + '\n');
  } else if (process.argv[2] === 'legacy-tags') {
    const tags = obsoleteTags(JSON.parse(fs.readFileSync(path.join(record, 'releases.json'), 'utf8')));
    fs.writeFileSync(path.join(record, 'obsolete-release-tags.txt'), tags.length ? tags.join('\n') + '\n' : '');
  } else throw Error('Expected verify or legacy-tags');
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
