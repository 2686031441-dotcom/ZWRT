import test from 'node:test';
import assert from 'node:assert/strict';
import { obsoleteAssets, obsoleteTags, ROLLING_TAG } from './release-policy.mjs';
const hash='a'.repeat(64), name='sr1010-max-next-r38640-15f21c4.bin';
const expected=[{name, bytes:123, sha256:hash}];
const current={id:10,name,state:'uploaded',size:123,digest:'sha256:'+hash};
test('Rolling overwrite prunes the old generated alias only after verifying the current upload', () => {
  const release={tag_name:ROLLING_TAG,assets:[current,
    {id:11,name:'sr1010-max-next-r38639-123abcd.bin'}, {id:12,name:'user-notes.txt'}]};
  assert.deepEqual(obsoleteAssets(release,expected),[11]);
  assert.throws(()=>obsoleteAssets({...release, assets:release.assets.filter(a=>a.id!==10)},expected));
  for(const change of [{digest:'sha256:'+'b'.repeat(64)},{size:122},{state:'starter'}])
    assert.throws(()=>obsoleteAssets({...release,assets:[{...current,...change},release.assets[1]]},expected));
});
test('Wrong release, absent update alias or unsafe deletion identifiers are rejected', () => {
  assert.throws(()=>obsoleteAssets({tag_name:'other',assets:[current]},expected));
  assert.throws(()=>obsoleteAssets({tag_name:ROLLING_TAG,assets:[current]},[]));
  assert.throws(()=>obsoleteAssets({tag_name:ROLLING_TAG,assets:[current,{id:-1,name:'sr1010-max-next-r38639-123abcd.bin'}]},expected));
});

test('Model-qualified updater names retain legacy cleanup boundaries', () => {
  const qualified = 'zwrt-zte-zx279133-zte_zxslc-sr1010-max-r38640-15f21c4.bin';
  const e = [{ ...expected[0], name: qualified }];
  const release = { tag_name: ROLLING_TAG, assets: [current, { ...current, id: 14, name: qualified },
    { id: 15, name: 'zwrt-zte-zx279133-zte_zxslc-sr1010-r38639-123abcd.bin' }] };
  assert.deepEqual(obsoleteAssets(release, e), [10]);
  assert.throws(() => obsoleteAssets(release, [{ ...e[0], name: qualified.replace('-max-', '-') }]));
});
test('Only obsolete SR1010 unique-run releases are migrated; fixed and unrelated releases stay', () => {
  assert.deepEqual(obsoleteTags([[{tag_name:ROLLING_TAG},{tag_name:'sr1010-max-next-123-1',draft:false}],
    [{tag_name:'sr1010-max-next-124-1',draft:true},{tag_name:'other-project-123-1'},{tag_name:'sr1010-max-next-abc'}]]),
    ['sr1010-max-next-123-1']);
});

test('Release accepts only the exact SR1010 Max output names for either official prefix', () => {
  const verify = file => obsoleteAssets({ tag_name: ROLLING_TAG, assets: [current, { ...current, id: 14, name: file }] },
    [...expected, { ...expected[0], name: file }]);
  for (const dist of ['zwrt', 'immortalwrt']) {
    const prefix = dist + '-zte-zx279133-zte_zxslc-sr1010-max';
    for (const end of ['-squashfs-sysupgrade.bin', '-initramfs.itb', '.manifest'])
      assert.deepEqual(verify(prefix + end), []);
    for (const end of ['-factory.bin', '-copy.manifest', '2-initramfs.itb', '-notes.bin'])
      assert.throws(() => verify(prefix + end), /Unexpected current asset/);
  }
});
