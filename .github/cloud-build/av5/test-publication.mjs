import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { publishAv5, cleanupAv5, decodeChannel, OWNER_MARKER, revision } from './publish.mjs';
import { PROFILE, DEVICE, updateImageName } from './build-config.mjs';

const repo = '2686031441-dotcom/ZWRT', source = 'abcdef0' + '1'.repeat(33);
const channelPath = '/contents/' + PROFILE.channel_path;
const date = '2026-12-19T09:00:00Z';
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const pointer = data => ({ encoding: 'base64', sha: hash(JSON.stringify(data)).slice(0, 40), content: Buffer.from(JSON.stringify(data)).toString('base64') });
const candidate = (count = 39000, counter = 1) => ({
  tag: 'g7615av5-lite-next-200-1', target: 'a'.repeat(40), source_commit: source,
  title: 'AV5 test release', body: OWNER_MARKER + '\nAV5 fixture', revision: `r${count}+${counter}-${source.slice(0, 10)}`,
  config_revision: counter, config_digest: String(counter).repeat(64),
  image: updateImageName(`r${count}+${counter}-${source.slice(0, 10)}`, source), sha256: hash('image'),
});
function channel(c, id = 100, tag = 'g7615av5-lite-next-100-1') {
  return { id, tag_name: tag, name: 'AV5', html_url: `https://github.com/${repo}/releases/tag/${tag}`,
    body: OWNER_MARKER, published_at: date, assets: [{ name: c.image, digest: 'sha256:' + c.sha256, size: 5,
      browser_download_url: `https://github.com/${repo}/releases/download/${tag}/${c.image}` }],
    av5: { device: DEVICE, repository: repo, revision: c.revision, source_commit: c.source_commit,
      config_revision: c.config_revision, config_digest: c.config_digest, sha256: c.sha256, promoted_at: date } };
}
class FakeGithub {
  constructor(previous = null) {
    this.repo = repo; this.calls = []; this.releases = []; this.latest = { id: 1, tag_name: 'sr1010-max-next-999-1' };
    this.file = previous ? pointer(previous) : null; this.assetID = 2000;
  }
  async request(method, endpoint, body, binary = false) {
    this.calls.push({ method, endpoint, body, binary });
    if (this.failUpload && binary) throw Error('upload unavailable');
    if (method === 'GET' && endpoint === '/releases/latest') return structuredClone(this.latest);
    if (endpoint.startsWith(channelPath)) {
      if (method === 'GET') { this.channelReads = (this.channelReads ?? 0) + 1;
        if (this.conflict && this.channelReads >= 2) return pointer(channel(candidate(38999), 999));
        return structuredClone(this.file);
      }
      if (method === 'PUT') {
        if (this.failPointer) throw Error('pointer write failed');
        assert.equal(body.branch, 'next'); assert.equal(body.sha ?? null, this.file?.sha ?? null);
        this.file = pointer(JSON.parse(Buffer.from(body.content, 'base64'))); return {};
      }
    }
    if (method === 'GET' && endpoint.startsWith('/releases/tags/')) return structuredClone(this.releases.find(r => r.tag_name === endpoint.slice('/releases/tags/'.length)) ?? null);
    if (method === 'GET' && endpoint.startsWith('/releases?')) return structuredClone(this.releases);
    if (method === 'POST' && endpoint === '/releases') {
      const r = { ...body, id: 101, assets: [], html_url: `https://github.com/${repo}/releases/tag/${body.tag_name}`,
        published_at: date, upload_url: 'unused' }; this.releases.push(r); return structuredClone(r);
    }
    const match = /^\/releases\/([0-9]+)(?:\/assets\?name=(.*))?$/.exec(endpoint);
    if (match) {
      const r = this.releases.find(r => r.id === +match[1]); assert.ok(r, 'fixture release exists');
      if (method === 'POST') { assert.equal(binary, true); const name = decodeURIComponent(match[2]);
        r.assets.push({ id: this.assetID++, name, size: body.length, state: 'uploaded', digest: 'sha256:' + hash(body),
          browser_download_url: `https://github.com/${repo}/releases/download/${r.tag_name}/${name}` }); return {};
      }
      if (method === 'PATCH') { Object.assign(r, body); return structuredClone(r); }
      if (method === 'GET') return structuredClone(r);
      if (method === 'DELETE') { this.releases = this.releases.filter(x => x.id !== r.id); return null; }
    }
    if (method === 'GET' && endpoint.startsWith('/git/ref/tags/')) return { object: { sha: 'a'.repeat(40) } };
    if (method === 'DELETE' && endpoint.startsWith('/git/refs/tags/')) return null;
    throw Error('Unexpected fixture request: ' + method + ' ' + endpoint);
  }
}
async function withFiles(action) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'av5-publish-'));
  try {
    const c = candidate();
    const files = [[c.image, 'image'], ['SHA256SUMS', 'sums']].map(([name, bytes]) => {
      const file = path.join(dir, name); fs.writeFileSync(file, bytes);
      return { name, file, bytes: Buffer.byteLength(bytes), sha256: hash(bytes) };
    });
    await action(c, files);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const writes = api => api.calls.filter(c => c.method !== 'GET');
test('AV5 first release stays non-Latest and promotes exactly one AV5 update asset', () => withFiles(async (c, files) => {
  const api = new FakeGithub(); const result = await publishAv5(api, c, files, () => new Date(date));
  assert.equal(result.published, true); assert.equal(result.channel.assets.length, 1);
  assert.equal(result.channel.assets[0].name, c.image);
  assert.equal(decodeChannel(api.file, repo).data.id, 101);
  for (const call of api.calls.filter(x => x.endpoint === '/releases' || x.method === 'PATCH')) assert.equal(call.body.make_latest, 'false');
  assert.equal(api.latest.tag_name, 'sr1010-max-next-999-1');
  assert.ok(!api.calls.some(x => x.method === 'DELETE'));
  assert.match(api.calls.find(x => x.method === 'PUT').body.message, /\[skip ci\]/);
}));
test('upload failure retains the old AV5 channel and deletes nothing', () => withFiles(async (c, files) => {
  const previous = channel(candidate(38999)), api = new FakeGithub(previous); api.failUpload = true;
  await assert.rejects(publishAv5(api, c, files), /upload unavailable/);
  assert.deepEqual(decodeChannel(api.file, repo).data, previous);
  assert.ok(!api.calls.some(x => ['PUT', 'DELETE', 'PATCH'].includes(x.method)));
}));
test('channel write failure leaves its previous pointer and old releases available', () => withFiles(async (c, files) => {
  const previous = channel(candidate(38999)), api = new FakeGithub(previous); api.failPointer = true;
  await assert.rejects(publishAv5(api, c, files), /pointer write failed/);
  assert.deepEqual(decodeChannel(api.file, repo).data, previous);
  assert.ok(!api.calls.some(x => x.method === 'DELETE'));
}));
test('concurrent channel advancement refuses to overwrite its pointer', () => withFiles(async (c, files) => {
  const api = new FakeGithub(channel(candidate(38999))); api.conflict = true;
  await assert.rejects(publishAv5(api, c, files), /changed concurrently/);
  assert.ok(!api.calls.some(x => ['PUT', 'DELETE'].includes(x.method)));
}));
test('an unchanged source and configuration does not replace the current release', () => withFiles(async (c, files) => {
  const api = new FakeGithub(channel(c));
  assert.equal((await publishAv5(api, c, files)).already_current, true); assert.equal(writes(api).length, 0);
}));
test('configuration changes require an explicit increasing configuration revision', () => withFiles(async (c, files) => {
  const api = new FakeGithub(channel({ ...candidate(38999), config_digest: 'f'.repeat(64) }));
  await assert.rejects(publishAv5(api, c, files), /bump config_revision/); assert.equal(writes(api).length, 0);
  const changed = { ...c, revision: 'r39000+2-' + source.slice(0, 10), config_revision: 2, config_digest: '2'.repeat(64) };
  changed.image = updateImageName(changed.revision, source);
  const renamed = files.map((f, i) => i ? f : { ...f, name: changed.image });
  const second = new FakeGithub(channel(candidate()));
  assert.equal((await publishAv5(second, changed, renamed)).published, true);
}));
test('downgrades, wrong channels and missing Star Latest stop before publication', () => withFiles(async (c, files) => {
  const old = new FakeGithub(channel(candidate(39001)));
  await assert.rejects(publishAv5(old, c, files), /downgrade/); assert.equal(writes(old).length, 0);
  const invalid = channel(c); invalid.av5.device = 'zte_zxslc-sr1010-max';
  assert.throws(() => decodeChannel(pointer(invalid), repo), /Invalid AV5 channel/);
  const missing = new FakeGithub(); missing.latest = null;
  await assert.rejects(publishAv5(missing, c, files), /Star Latest/); assert.equal(writes(missing).length, 0);
}));
test('cleanup first waits for channel cache grace', async () => {
  const api = new FakeGithub(channel(candidate()));
  const result = await cleanupAv5(api, Date.parse(date) + 1000);
  assert.equal(result.deferred, true); assert.equal(result.wait_ms, (PROFILE.cleanup_grace_seconds - 1) * 1000);
  assert.equal(writes(api).length, 0);
});
test('cleanup removes only superseded owned AV5 releases and matching AV5 tags', async () => {
  const api = new FakeGithub(channel(candidate()));
  api.releases = [
    { id: 1, tag_name: 'sr1010-max-next-999-1', body: '<!-- sr1010-safe-release-v1 -->' },
    { id: 100, tag_name: 'g7615av5-lite-next-100-1', body: OWNER_MARKER },
    { id: 90, tag_name: 'g7615av5-lite-next-90-1', body: OWNER_MARKER, target_commitish: 'a'.repeat(40) },
    { id: 80, tag_name: 'g7615av5-lite-next-80-1', body: 'manually managed' },
    { id: 70, tag_name: 'g7615av5-lite-next-70-1', body: OWNER_MARKER, draft: true },
    { id: 60, tag_name: 'other-model', body: OWNER_MARKER },
  ];
  const result = await cleanupAv5(api, Date.parse(date) + 1000000);
  assert.deepEqual(result.deleted, ['g7615av5-lite-next-90-1']);
  assert.deepEqual(writes(api).map(x => x.endpoint), ['/releases/90', '/git/refs/tags/g7615av5-lite-next-90-1']);
  assert.ok(api.releases.some(x => x.id === 1)); assert.ok(api.releases.some(x => x.id === 100));
});
test('cleanup fails closed without a pointer or if its generation changes', async () => {
  const none = new FakeGithub(); await assert.rejects(cleanupAv5(none), /No AV5 channel/);
  const api = new FakeGithub(channel(candidate())); api.conflict = true;
  api.releases = [{ id: 90, tag_name: 'g7615av5-lite-next-90-1', body: OWNER_MARKER }];
  await assert.rejects(cleanupAv5(api, Date.parse(date) + 1000000), /changed during cleanup/);
  assert.equal(writes(api).length, 0);
});
test('updater revisions retain the explicit configuration count', () => assert.deepEqual(revision('r39000+2-' + source.slice(0, 10)), { count: 39002, hash: source.slice(0, 10) }));
