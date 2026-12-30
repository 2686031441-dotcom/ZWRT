import test from 'node:test';
import assert from 'node:assert/strict';
import { makePlan, PROFILE, updateImageName } from './build-config.mjs';
import { OWNER_MARKER } from './publish.mjs';
import { alreadyPublished } from './scheduled-build.mjs';

const source = 'abcdef0123' + 'a'.repeat(30);
const repo = 'example/ZWRT';
function fixture() {
  const plan = makePlan(), revision = 'r39248+' + plan.config_revision + '-' + source.slice(0, 10);
  const tag = 'g7615av5-lite-next-10-1', sha256 = 'b'.repeat(64);
  const image = { name: updateImageName(revision, source), size: 100, digest: 'sha256:' + sha256,
    browser_download_url: 'https://github.com/' + repo + '/releases/download/' + tag + '/av5.bin' };
  const channel = { id: 5, tag_name: tag, assets: [image], av5: { repository: repo, device: PROFILE.device,
    source_commit: source, config_revision: plan.config_revision, config_digest: plan.config_digest,
    sha256, revision, promoted_at: '2026-12-30T01:00:00Z' } };
  const release = { id: 5, tag_name: tag, body: OWNER_MARKER, published_at: channel.av5.promoted_at,
    assets: [{ ...image, state: 'uploaded' }] };
  const api = { repo, channel, release, async request(method, url) {
    assert.equal(method, 'GET');
    if (url === '/contents/.github/cloud-build/av5/channel.json?ref=next')
      return this.channel && { encoding: 'base64', sha: '1'.repeat(40), content: Buffer.from(JSON.stringify(this.channel)).toString('base64') };
    assert.equal(url, '/releases/5');
    return this.release;
  } };
  return api;
}

test('scheduled AV5 compares all 40 source digits and firmware settings, ignoring cache options', async () => {
  const api = fixture();
  assert.equal(await alreadyPublished(api, source, makePlan({ccache:false})), true);
  assert.equal(await alreadyPublished(api, source.slice(0,39)+'b'), false);
  assert.equal(await alreadyPublished(api, source, makePlan({}, {...PROFILE,config_revision:PROFILE.config_revision+1})), false);
  api.channel.av5.config_digest = '0'.repeat(64);
  assert.equal(await alreadyPublished(api, source), false);
});

test('an absent, draft or incomplete release cannot suppress a scheduled AV5 build', async () => {
  for (const change of [a=>a.channel=null, a=>a.release=null, a=>a.release.draft=true,
    a=>a.release.assets=[], a=>a.release.assets[0].digest='sha256:'+'0'.repeat(64)]) {
    const api = fixture();
    change(api);
    assert.equal(await alreadyPublished(api, source), false);
  }
});
