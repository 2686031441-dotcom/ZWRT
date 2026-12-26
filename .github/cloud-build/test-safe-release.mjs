import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { publishCandidate, cleanupPrevious, validateRun, OWNER_MARKER, WORKFLOW } from './safe-release.mjs';

const copy = x => structuredClone(x);
function fixture(t, mode = '') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sr1010-publish-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const files = ['sr1010-max-next-r2-bbbbbbb.bin', 'SHA256SUMS'].map((name, i) => {
    const file = path.join(dir, name), data = Buffer.from('verified-' + i);
    fs.writeFileSync(file, data);
    return { file, name, bytes: data.length, sha256: crypto.createHash('sha256').update(data).digest('hex') };
  });
  const previous = { id: 1, tag_name: 'sr1010-max-next-10-1', draft: false, prerelease: false,
    body: OWNER_MARKER + '\nold complete release', target_commitish: 'a'.repeat(40),
    assets: [{ id: 11, name: 'sr1010-max-next-r1-aaaaaaa.bin', state: 'uploaded', size: 42, digest: 'sha256:' + 'a'.repeat(64) }] };
  const api = { rows: [copy(previous)], latest: 1, calls: [], mode, uploaded: 0, latestReads: 0,
    async request(method, endpoint, body, binary) {
      this.calls.push([method, endpoint]);
      if (method === 'GET' && endpoint === '/releases/latest') {
        this.latestReads++;
        if (this.mode === 'race' && this.latestReads === 2) {
          this.rows.push({ ...copy(previous), id: 90, tag_name: 'sr1010-max-next-90-1' }); this.latest = 90;
        }
        return copy(this.rows.find(r => r.id === this.latest) ?? null);
      }
      if (method === 'GET' && endpoint.startsWith('/releases/tags/')) return copy(this.rows.find(r => r.tag_name === endpoint.slice(15)) ?? null);
      if (method === 'GET' && /^\/releases\?/.test(endpoint)) return copy(this.rows);
      if (method === 'POST' && endpoint === '/releases') {
        const rel = { ...copy(body), id: 2, assets: [] }; this.rows.push(rel); return copy(rel);
      }
      let match = /^\/releases\/(\d+)$/.exec(endpoint);
      if (match) {
        const rel = this.rows.find(r => r.id === +match[1]);
        if (method === 'GET') return copy(rel);
        if (method === 'PATCH') {
          if (this.mode === 'switch') throw Error('simulated Latest switch failure');
          Object.assign(rel, copy(body)); this.latest = rel.id;
          if (this.mode === 'uncertain-switch') throw Error('simulated reply lost after publication');
          return copy(rel);
        }
        if (method === 'DELETE') { this.rows = this.rows.filter(r => r.id !== rel.id); return null; }
      }
      match = /^\/releases\/(\d+)\/assets\?name=(.+)$/.exec(endpoint);
      if (method === 'POST' && match) {
        assert.equal(binary, true);
        if (this.mode === 'upload' && this.uploaded++ === 1) throw Error('simulated interrupted upload');
        const rel = this.rows.find(r => r.id === +match[1]);
        const asset = { id: 100 + rel.assets.length, name: decodeURIComponent(match[2]), state: 'uploaded', size: body.length,
          digest: 'sha256:' + (this.mode === 'digest' ? '0'.repeat(64) : crypto.createHash('sha256').update(body).digest('hex')) };
        rel.assets.push(asset); return copy(asset);
      }
      if (method === 'GET' && endpoint.startsWith('/git/ref/tags/')) return { object: { sha: 'a'.repeat(40) } };
      if (method === 'DELETE' && endpoint.startsWith('/git/refs/tags/')) return null;
      throw Error('Unexpected fake API call: ' + method + ' ' + endpoint);
    },
  };
  const candidate = { tag: 'sr1010-max-next-20-1', target: 'b'.repeat(40), revision: 'r2-bbbbbbb',
    title: 'new', body: OWNER_MARKER + '\nverified source b' };
  return { api, previous, candidate, files };
}

test('Interruptions, wrong upload hashes and failed Latest switch leave old release and attachments intact', async t => {
  for (const mode of ['upload', 'digest', 'switch']) await t.test(mode, async t => {
    const { api, previous, candidate, files } = fixture(t, mode);
    await assert.rejects(publishCandidate(api, candidate, files));
    assert.deepEqual(api.rows.find(r => r.id === 1), previous);
    assert.equal(api.latest, 1);
    assert.ok(!api.calls.some(([method]) => method === 'DELETE'));
    assert.ok(api.rows.find(r => r.id === 2).draft);
  });
});

test('Successful publish switches only after all assets pass; retry never uploads to a public release', async t => {
  const { api, previous, candidate, files } = fixture(t);
  const result = await publishCandidate(api, candidate, files);
  assert.equal(result.published, true); assert.equal(api.latest, 2);
  assert.deepEqual(api.rows.find(r => r.id === 1), previous);
  const count = api.calls.length;
  const again = await publishCandidate(api, candidate, files);
  assert.equal(again.already_current, true);
  assert.ok(api.calls.slice(count).every(([method]) => method === 'GET'));
});

test('First publication handles an absent Latest and exposes only the complete release', async t => {
  const { api, candidate, files } = fixture(t);
  api.rows = []; api.latest = null;
  const result = await publishCandidate(api, candidate, files);
  assert.equal(result.published, true); assert.equal(api.latest, 2);
  assert.equal(api.rows.length, 1); assert.equal(api.rows[0].assets.length, 2);
  assert.equal(api.rows[0].draft, false);
});

function sameSourceMigration(t, mode = '') {
  const f = fixture(t, mode), source = 'a'.repeat(40);
  f.candidate.revision = 'r1-aaaaaaa';
  f.candidate.source_commit = source;
  f.api.rows[0].body += '\nOfficial source `' + source + '`';
  f.files[0].name = 'zwrt-zte-zx279133-zte_zxslc-sr1010-max-r1-aaaaaaa.bin';
  f.previous = copy(f.api.rows[0]);
  return f;
}

test('Same-source model-name migration publishes once without editing the old release', async t => {
  const { api, previous, candidate, files } = sameSourceMigration(t);
  const result = await publishCandidate(api, candidate, files);
  assert.equal(result.published, true);
  assert.equal(result.updater_name_migration, true);
  assert.deepEqual(api.rows.find(r => r.id === 1), previous);
  const count = api.calls.length;
  assert.equal((await publishCandidate(api, candidate, files)).already_current, true);
  assert.ok(api.calls.slice(count).every(([method]) => method === 'GET'));
});

test('Name migration preserves the old release on interrupted upload and lost publish response', async t => {
  for (const mode of ['upload', 'uncertain-switch']) await t.test(mode, async t => {
    const { api, previous, candidate, files } = sameSourceMigration(t, mode);
    await assert.rejects(publishCandidate(api, candidate, files));
    assert.deepEqual(api.rows.find(r => r.id === 1), previous);
    api.mode = '';
    const result = await publishCandidate(api, candidate, files);
    assert.equal(api.latest, 2);
    assert.ok(result.published || result.already_current);
    assert.deepEqual(api.rows.find(r => r.id === 1), previous);
  });
});

test('Same-count republishing requires exact source, owned legacy release and Max filename', async t => {
  for (const change of ['source', 'ownership', 'name', 'legacy']) await t.test(change, async t => {
    const { api, candidate, files } = sameSourceMigration(t);
    if (change === 'source') candidate.source_commit = 'b'.repeat(40);
    if (change === 'ownership') api.rows[0].body = 'unowned `' + 'a'.repeat(40) + '`';
    if (change === 'name') files[0].name = 'zwrt-zte-zx279133-zte_zxslc-sr1010-r1-aaaaaaa.bin';
    if (change === 'legacy') api.rows[0].assets[0].name = 'other-r1-aaaaaaa.bin';
    const result = await publishCandidate(api, candidate, files);
    assert.equal(result.already_current, true);
    assert.ok(api.calls.every(([method]) => method === 'GET'));
  });
});

test('Interrupted upload resumes the same draft without touching old attachments', async t => {
  const { api, previous, candidate, files } = fixture(t, 'upload');
  await assert.rejects(publishCandidate(api, candidate, files));
  assert.equal(api.rows.find(r => r.id === 2).assets.length, 1);
  api.mode = '';
  const result = await publishCandidate(api, candidate, files);
  assert.equal(result.published, true);
  assert.equal(result.release.assets.length, 2);
  assert.deepEqual(api.rows.find(r => r.id === 1), previous);
});

test('A lost publish response retains old release and safely resolves on retry', async t => {
  const { api, previous, candidate, files } = fixture(t, 'uncertain-switch');
  await assert.rejects(publishCandidate(api, candidate, files));
  assert.equal(api.latest, 2); assert.deepEqual(api.rows.find(r => r.id === 1), previous);
  api.mode = '';
  assert.equal((await publishCandidate(api, candidate, files)).already_current, true);
});

test('Concurrent Latest change blocks publication; old releases survive', async t => {
  const { api, previous, candidate, files } = fixture(t, 'race');
  await assert.rejects(publishCandidate(api, candidate, files), /concurrently/);
  assert.deepEqual(api.rows.find(r => r.id === 1), previous);
  assert.ok(api.rows.find(r => r.id === 2).draft);
  assert.ok(!api.calls.some(([method]) => method === 'PATCH' || method === 'DELETE'));
});

test('Older or conflicting firmware never changes Latest', async t => {
  for (const rev of ['r0-bbbbbbb', 'r1-bbbbbbb']) {
    const { api, candidate, files } = fixture(t);
    await assert.rejects(publishCandidate(api, { ...candidate, revision: rev }, files));
    assert.ok(api.calls.every(([method]) => method === 'GET'));
  }
});

test('Cleanup follows confirmed publication and deletes only old owned versions', async t => {
  const { api, candidate, files } = fixture(t);
  api.rows.push({ id: 50, tag_name: 'another-project', draft: false, body: '' });
  api.rows.push({ id: 51, tag_name: 'sr1010-max-next-51-1', draft: true, body: OWNER_MARKER });
  api.rows.push({ id: 52, tag_name: 'sr1010-max-next-52-1', draft: false, body: 'user release' });
  const result = await publishCandidate(api, candidate, files);
  await cleanupPrevious(api, result.release);
  assert.deepEqual(api.rows.map(x => x.id).sort((a,b) => a-b), [2,50,51,52]);
  assert.equal(api.latest, 2);
});

test('Only a successful same-repository next build is a candidate', () => {
  const repo = 'owner/repo';
  const run = { id: 123, run_number: 12, run_attempt: 1, head_sha: 'a'.repeat(40),
    repository: { full_name: repo }, head_repository: { full_name: repo }, head_branch: 'next', path: WORKFLOW,
    status: 'completed', conclusion: 'success', event: 'schedule' };
  assert.deepEqual(validateRun(run, repo, '123'), ['sr1010-max-official-12-1', 'sr1010-max-build-record-12-1']);
  for (const change of [{head_branch:'master'}, {conclusion:'failure'}, {event:'pull_request'},
    {head_repository:{full_name:'attacker/repo'}}, {path:'.github/workflows/unknown.yml'}, {head_sha:'bad'}])
    assert.throws(() => validateRun({...run,...change},repo,'123'));
});

test('Publication job boundaries keep verification read only and daily build unchanged', () => {
  const wf = fs.readFileSync(new URL('../workflows/publish-sr1010-max.yml', import.meta.url), 'utf8');
  assert.match(wf, /workflow_run:/); assert.match(wf, /branches: \[next\]/);
  assert.match(wf, /cancel-in-progress: false/);
  assert.match(wf, /workflow_run\.event == 'schedule'/);
  assert.match(wf, /workflow_run\.head_commit\.message, '\[build-firmware\]'/);
  const [verify, publish] = wf.split('\n  publish:\n');
  assert.doesNotMatch(verify, /contents: write/);
  assert.match(publish, /needs: verify/); assert.match(publish, /contents: write/);
  assert.match(publish, /safe-release\.mjs publish/);
});
