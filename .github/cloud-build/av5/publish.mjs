// SPDX-License-Identifier: GPL-2.0-only
// AV5-only publication. The existing SR1010 publishers and Latest are not edited.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import { Github, verifyAssets } from '../safe-release.mjs';
import { PROFILE, DEVICE, makePlan, verifyConfig, verifyManifest, channelUrl, updateImageName } from './build-config.mjs';
import { inspectSysupgrade, verifyBuildConsistency, verifyFit } from './image-integrity.mjs';
import { verifyImageManifestEvidence } from './image-package-manifest.mjs';

export const OWNER_MARKER = '<!-- g7615av5-lite-release-v1 -->';
export const WORKFLOW = '.github/workflows/build-g7615av5-lite.yml';
export const OWN_TAG = /^g7615av5-lite-next-[1-9][0-9]*-[1-9][0-9]*$/;
const check = (ok, message) => { if (!ok) throw Error(message); };
const validRepo = value => /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value ?? '');
const validSha = value => /^[0-9a-f]{40}$/.test(value ?? '');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
const digest = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const channelEndpoint = '/contents/' + PROFILE.channel_path;
export function revision(value) {
  const m = /^r([0-9]+)(?:\+([0-9]+))?-([0-9a-f]{7,40})$/.exec(value ?? '');
  check(m && Number.isSafeInteger(+m[1] + +(m[2] ?? 0)), 'Invalid AV5 revision.');
  return { count: +m[1] + +(m[2] ?? 0), hash: m[3] };
}
export function validateRun(run, repository, id) {
  check(validRepo(repository) && String(run?.id) === String(id) && /^[1-9][0-9]*$/.test(String(id)), 'Wrong build ID.');
  check(run.repository?.full_name === repository && run.head_repository?.full_name === repository &&
    run.head_branch === 'next' && run.path === WORKFLOW && ['schedule', 'workflow_dispatch'].includes(run.event) &&
    run.status === 'completed' && run.conclusion === 'success' && validSha(run.head_sha), 'Untrusted AV5 build.');
  check(Number.isSafeInteger(run.run_number) && run.run_number > 0 &&
    Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0, 'Invalid AV5 run counters.');
  return ['g7615av5-lite-official-', 'g7615av5-lite-build-record-'].map(p => p + run.run_number + '-' + run.run_attempt);
}
export function verifyLocal(root, repository, run) {
  validateRun(run, repository, run.id);
  const firmware = path.join(root, 'firmware'), record = path.join(root, 'build-record');
  const load = (dir, name) => read(path.join(dir, name));
  const provenance = load(firmware, 'build-provenance.json'), report = load(firmware, 'image-verification.json');
  const plan = load(firmware, 'selection.json'), update = load(firmware, 'update-manifest.json');
  for (const name of ['build-provenance.json', 'image-verification.json', 'selection.json', 'update-manifest.json'])
    check(isDeepStrictEqual(load(firmware, name), load(record, name)), 'Artifact/record mismatch: ' + name);
  const expected = makePlan({ initramfs: plan.initramfs, parallel_jobs: plan.parallel_jobs, download_cache: plan.download_cache, ccache: plan.ccache });
  check(plan.device === DEVICE && plan.config_digest === expected.config_digest &&
    plan.config_revision === PROFILE.config_revision && plan.device_match === expected.device_match &&
    isDeepStrictEqual(plan.packages, expected.packages) &&
    isDeepStrictEqual(plan.excluded_packages, expected.excluded_packages) &&
    plan.mesh_stack === expected.mesh_stack && plan.mesh_backend === expected.mesh_backend && plan.rootfs_mode === expected.rootfs_mode &&
    isDeepStrictEqual(plan.global_packages, expected.global_packages),
    'Wrong AV5 profile/packages.');
  check(provenance.official_repository === 'fxfall/ZWRT' && provenance.official_branch === PROFILE.upstream_branch &&
    provenance.source_sync_mode === 'runner-only; no shared-branch push' &&
    provenance.workflow_commit === run.head_sha && provenance.run_url === 'https://github.com/' + repository + '/actions/runs/' + run.id &&
    validSha(provenance.source_commit) && provenance.synced_repository_commit === run.head_sha &&
    isDeepStrictEqual(provenance.selection, plan), 'Wrong AV5 build provenance.');
  check(provenance.firmware_update?.repository === repository &&
    provenance.firmware_update.api_url === channelUrl(repository) &&
    provenance.firmware_update.device_match === expected.device_match &&
    provenance.firmware_update.auto_check === true && provenance.firmware_update.auto_install === false, 'Wrong AV5 update channel.');
  check(report.passed === true && report.source_commit === provenance.source_commit && report.device === DEVICE &&
    report.local_patches_applied === false && report.embedded_update_channel_verified === true &&
    report.embedded_revision_verified === true && report.embedded_feature_files_verified === true &&
    report.embedded_device_match_verified === true && report.embedded_update_migration_verified === true,
    'Missing AV5 image verification.');
  verifyConfig(fs.readFileSync(path.join(record, 'full.config'), 'utf8'), plan);
  for (const name of ['source-status.txt', 'tracked-source.diff'])
    check(fs.readFileSync(path.join(record, name), 'utf8').trim() === '', 'Tracked upstream source changed.');
  const originals = report.images.filter(i => i.name.endsWith('-squashfs-sysupgrade.bin'));
  check(originals.length === 1, 'Ambiguous AV5 sysupgrade image.');
  const original = originals[0], image = path.join(firmware, original.name), integrity = inspectSysupgrade(image);
  check(isDeepStrictEqual(integrity.metadata, report.metadata) && report.metadata.version.revision === plan.revision, 'Wrong AV5 metadata/revision.');
  const manifests = fs.readdirSync(firmware).filter(n => n.includes(DEVICE) && n.endsWith('.manifest'));
  check(manifests.length === 1, 'Missing AV5 package manifest.');
  const manifest = fs.readFileSync(path.join(firmware, manifests[0]), 'utf8');
  check(manifest === fs.readFileSync(path.join(record, manifests[0]), 'utf8'), 'Package manifest differs.');
  verifyManifest(manifest);
  verifyImageManifestEvidence(report.image_package_manifest, original, manifest);
  verifyBuildConsistency(load(record, 'profiles.json'), manifest,
    fs.readFileSync(path.join(record, 'full.config'), 'utf8'), integrity.metadata, provenance.source_commit);
  for (const item of report.images) {
    const file = path.join(firmware, item.name);
    check(path.basename(item.name) === item.name && fs.lstatSync(file).isFile() &&
      digest(file) === item.sha256 && fs.statSync(file).size === item.bytes, 'Changed AV5 image.');
    if (item.name.endsWith('-initramfs.itb')) verifyFit(fs.readFileSync(file));
  }
  const alias = updateImageName(plan.revision, provenance.source_commit);
  check(update.branch === 'next' && update.upstream_branch === PROFILE.upstream_branch &&
    update.repository === repository && update.profile === PROFILE.id && update.api_url === channelUrl(repository) &&
    update.source_commit === provenance.source_commit && update.revision === plan.revision &&
    update.config_digest === plan.config_digest && update.config_revision === plan.config_revision &&
    update.image === alias && update.sha256 === original.sha256 && update.bytes === original.bytes &&
    digest(path.join(firmware, alias)) === original.sha256, 'Wrong AV5 updater alias.');
  const allowed = new Set([...report.images.map(i => i.name), manifests[0], alias,
    'SHA256SUMS', 'build-provenance.json', 'image-verification.json', 'selection.json', 'update-manifest.json']);
  const names = fs.readdirSync(firmware);
  check(names.length === allowed.size && names.every(n => allowed.has(n)), 'Unexpected AV5 artifact.');
  const hashed = new Set();
  for (const row of fs.readFileSync(path.join(firmware, 'SHA256SUMS'), 'utf8').trim().split(/\r?\n/)) {
    const m = /^([0-9a-f]{64})  ([A-Za-z0-9_.+-]+)$/.exec(row);
    check(m && allowed.has(m[2]) && !hashed.has(m[2]) && digest(path.join(firmware, m[2])) === m[1], 'Bad AV5 SHA256SUMS.');
    hashed.add(m[2]);
  }
  check([...report.images.map(i => i.name), alias].every(n => hashed.has(n)), 'Missing AV5 image checksum.');
  return { provenance, report, plan, update };
}
export function decodeChannel(file, repository) {
  if (!file) return null;
  check(file.encoding === 'base64' && validSha(file.sha), 'Unexpected channel file response.');
  const data = JSON.parse(Buffer.from(file.content, 'base64').toString('utf8'));
  check(data.av5?.device === DEVICE && data.av5.repository === repository &&
    OWN_TAG.test(data.tag_name) && Number.isSafeInteger(data.id) && data.id > 0 &&
    Array.isArray(data.assets) && data.assets.length === 1, 'Invalid AV5 channel pointer.');
  const a = data.assets[0], rev = revision(data.av5.revision);
  check(a.name === updateImageName(data.av5.revision, data.av5.source_commit) &&
    a.digest === 'sha256:' + data.av5.sha256 && /^[0-9a-f]{64}$/.test(data.av5.sha256) &&
    /^[0-9a-f]{64}$/.test(data.av5.config_digest) &&
    a.browser_download_url.startsWith('https://github.com/' + repository + '/releases/download/' + data.tag_name + '/') &&
    Number.isSafeInteger(data.av5.config_revision) && data.av5.config_revision > 0 &&
    Number.isFinite(Date.parse(data.av5.promoted_at)) && validSha(data.av5.source_commit) &&
    data.av5.source_commit.startsWith(rev.hash), 'Invalid AV5 update image.');
  return { data, file_sha: file.sha };
}
const starLatest = release => check(release && /^sr1010-max-next(?:-[1-9][0-9]*-[1-9][0-9]*)?$/.test(release.tag_name),
  'Star Latest is unavailable or changed channel; AV5 publication stops.');
export async function publishAv5(api, candidate, files, now = () => new Date()) {
  check(validRepo(api.repo) && OWN_TAG.test(candidate.tag) && candidate.body.startsWith(OWNER_MARKER) &&
    validSha(candidate.target) && validSha(candidate.source_commit), 'Invalid AV5 publication identity.');
  check(files.length > 1 && files.every(f => /^[A-Za-z0-9_.+-]+$/.test(f.name) && f.bytes > 0 &&
    /^[0-9a-f]{64}$/.test(f.sha256)), 'Invalid local AV5 attachments.');
  const next = revision(candidate.revision);
  const previous = decodeChannel(await api.request('GET', channelEndpoint + '?ref=next'), api.repo);
  starLatest(await api.request('GET', '/releases/latest'));
  if (previous) {
    const old = previous.data.av5, current = revision(old.revision);
    check(next.count >= current.count, 'Refusing AV5 downgrade.');
    if (old.config_digest !== candidate.config_digest)
      check(candidate.config_revision > old.config_revision, 'AV5 package/config changes must bump config_revision.');
    if (next.count === current.count) {
      check(next.hash === current.hash && old.config_digest === candidate.config_digest, 'Same AV5 revision has different contents.');
      return { published: false, already_current: true, channel: previous.data };
    }
  }
  let rel = await api.request('GET', '/releases/tags/' + candidate.tag);
  if (!rel) rel = await api.request('POST', '/releases', {
    tag_name: candidate.tag, target_commitish: candidate.target, name: candidate.title,
    body: candidate.body, draft: true, prerelease: false, make_latest: 'false',
  });
  check(rel.tag_name === candidate.tag && rel.body === candidate.body &&
    rel.target_commitish === candidate.target, 'AV5 draft has different provenance.');
  if (rel.draft) {
    for (const item of files) {
      const existing = (rel.assets ?? []).filter(a => a.name === item.name);
      check(existing.length <= 1, 'Duplicate AV5 draft attachment.');
      if (existing[0]?.state === 'uploaded' && existing[0].size === item.bytes &&
        existing[0].digest === 'sha256:' + item.sha256) continue;
      if (existing[0]) await api.request('DELETE', '/releases/assets/' + existing[0].id);
      const bytes = fs.readFileSync(item.file);
      check(bytes.length === item.bytes && crypto.createHash('sha256').update(bytes).digest('hex') === item.sha256, 'AV5 local attachment changed.');
      await api.request('POST', '/releases/' + rel.id + '/assets?name=' + encodeURIComponent(item.name), bytes, true);
    }
    rel = await api.request('GET', '/releases/' + rel.id);
    verifyAssets(rel, files);
    await api.request('PATCH', '/releases/' + rel.id, { draft: false, prerelease: false, make_latest: 'false' });
  }
  rel = await api.request('GET', '/releases/' + rel.id);
  check(!rel.draft && !rel.prerelease, 'AV5 publication not visible.');
  verifyAssets(rel, files);
  starLatest(await api.request('GET', '/releases/latest'));
  const asset = rel.assets.filter(a => a.name === candidate.image);
  check(asset.length === 1 && asset[0].digest === 'sha256:' + candidate.sha256, 'AV5 updater attachment missing.');
  const promoted = {
    id: rel.id, tag_name: rel.tag_name, name: rel.name, html_url: rel.html_url,
    published_at: rel.published_at, body: rel.body,
    assets: [{ name: asset[0].name, browser_download_url: asset[0].browser_download_url,
      size: asset[0].size, digest: asset[0].digest }],
    av5: { device: DEVICE, repository: api.repo, revision: candidate.revision,
      source_commit: candidate.source_commit, config_revision: candidate.config_revision,
      config_digest: candidate.config_digest, sha256: candidate.sha256, promoted_at: now().toISOString() },
  };
  const current = decodeChannel(await api.request('GET', channelEndpoint + '?ref=next'), api.repo);
  check((current?.file_sha ?? null) === (previous?.file_sha ?? null), 'AV5 channel changed concurrently; old pointer retained.');
  await api.request('PUT', channelEndpoint, {
    message: 'Update AV5 Lite channel to ' + candidate.revision + ' [skip ci]',
    content: Buffer.from(JSON.stringify(promoted, null, 2) + '\n').toString('base64'), branch: 'next',
    ...(current ? { sha: current.file_sha } : {}),
  });
  const saved = decodeChannel(await api.request('GET', channelEndpoint + '?ref=next'), api.repo);
  check(saved?.data.id === rel.id && saved.data.av5.sha256 === candidate.sha256, 'AV5 channel switch not confirmed.');
  starLatest(await api.request('GET', '/releases/latest'));
  return { published: true, already_current: false, channel: saved.data };
}
export async function cleanupAv5(api, now = Date.now()) {
  const initial = decodeChannel(await api.request('GET', channelEndpoint + '?ref=next'), api.repo);
  check(initial, 'No AV5 channel; nothing may be deleted.');
  const remaining = Date.parse(initial.data.av5.promoted_at) + PROFILE.cleanup_grace_seconds * 1000 - now;
  if (remaining > 0) return { deferred: true, wait_ms: remaining, deleted: [] };
  const deleted = [];
  for (let page = 1; page <= 20; page++) {
    const rows = await api.request('GET', '/releases?per_page=100&page=' + page);
    check(Array.isArray(rows), 'Invalid release list.');
    for (const rel of rows) {
      if (rel.id === initial.data.id || rel.draft || !OWN_TAG.test(rel.tag_name) || !rel.body?.startsWith(OWNER_MARKER)) continue;
      const channel = decodeChannel(await api.request('GET', channelEndpoint + '?ref=next'), api.repo);
      check(channel?.data.id === initial.data.id && channel.file_sha === initial.file_sha, 'AV5 channel changed during cleanup.');
      const latest = await api.request('GET', '/releases/latest'); starLatest(latest);
      check(rel.id !== latest.id, 'Never delete global Latest.');
      await api.request('DELETE', '/releases/' + rel.id);
      const tag = await api.request('GET', '/git/ref/tags/' + rel.tag_name);
      if (validSha(rel.target_commitish) && tag?.object?.sha === rel.target_commitish)
        await api.request('DELETE', '/git/refs/tags/' + rel.tag_name);
      deleted.push(rel.tag_name);
    }
    if (rows.length < 100) return { deferred: false, deleted };
  }
  throw Error('Too many release pages; cleanup stopped.');
}
async function main(phase) {
  check(process.env.GITHUB_ACTIONS === 'true' && process.env.GITHUB_REF === 'refs/heads/next', 'Use the protected next workflow.');
  const repository = process.env.GITHUB_REPOSITORY;
  check(validRepo(repository) && process.env.GH_TOKEN, 'Missing GitHub repository/token.');
  const api = new Github(repository, process.env.GH_TOKEN);
  if (phase === 'eligibility') {
    const id = process.env.SOURCE_RUN_ID; check(/^[1-9][0-9]*$/.test(id ?? ''), 'Invalid source run.');
    const run = await api.request('GET', '/actions/runs/' + id);
    validateRun(run, repository, id);
    const response = await api.request('GET', '/actions/runs/' + id + '/jobs?per_page=100');
    const builds = response.jobs?.filter(job => job.name === 'Build official G7615AV5 Lite firmware') ?? [];
    check(builds.length === 1, 'Missing/ambiguous AV5 build job.');
    const available = builds[0].conclusion !== 'skipped';
    check(!available || builds[0].conclusion === 'success', 'AV5 build did not succeed.');
    if (process.env.GITHUB_OUTPUT)
      fs.appendFileSync(process.env.GITHUB_OUTPUT, 'candidate_available=' + available + '\n');
    console.log(available ? 'AV5 compiled artifacts will be reverified.' : 'Compilation was paused; publication skipped.');
    return;
  }
  if (phase === 'prepare') {
    const id = process.env.SOURCE_RUN_ID; check(/^[1-9][0-9]*$/.test(id ?? ''), 'Invalid source run.');
    const run = await api.request('GET', '/actions/runs/' + id);
    const names = validateRun(run, repository, id);
    const artifacts = await api.request('GET', '/actions/runs/' + id + '/artifacts?per_page=100');
    for (const name of names) check(artifacts.artifacts.filter(a => a.name === name && !a.expired).length === 1, 'Missing AV5 artifact: ' + name);
    write('av5-publication-run.json', run);
    for (let i = 0; i < names.length; i++)
      execFileSync('gh', ['run', 'download', id, '--repo', repository, '--name', names[i], '--dir', i ? 'build-record' : 'firmware'], { stdio: 'inherit' });
    const checked = verifyLocal('.', repository, run);
    write('av5-publication-verified.json', { passed: true, run_id: run.id,
      source_commit: checked.provenance.source_commit, sha256: checked.update.sha256 });
    return;
  }
  if (phase === 'cleanup') {
    let result = await cleanupAv5(api);
    while (result.deferred) {
      console.log('Waiting for AV5 channel CDN/cache grace before retiring old AV5 releases.');
      await new Promise(resolve => setTimeout(resolve, Math.min(result.wait_ms, 30000)));
      result = await cleanupAv5(api);
    }
    write('av5-cleanup-result.json', result); return;
  }
  check(phase === 'publish', 'Expected prepare/publish/cleanup.');
  const run = read('av5-publication-run.json'), attestation = read('av5-publication-verified.json');
  const { provenance, plan, update } = verifyLocal('.', repository, run);
  check(attestation.passed && attestation.run_id === run.id &&
    attestation.source_commit === provenance.source_commit && attestation.sha256 === update.sha256, 'Unverified AV5 candidate handoff.');
  execFileSync('tar', ['--sort=name', '--mtime=@0', '--owner=0', '--group=0', '--numeric-owner',
    '-czf', 'g7615av5-lite-build-record.tar.gz', '-C', 'build-record', '.']);
  const candidate = {
    tag: 'g7615av5-lite-next-' + run.id + '-' + run.run_attempt, target: run.head_sha,
    title: 'G7615AV5 Lite (master / NNP) + online update · ' + update.revision,
    body: OWNER_MARKER + '\n# G7615AV5 Lite\n\nOfficial fxfall/ZWRT ' + provenance.official_branch + ': ' + provenance.source_commit +
      '\nConfig revision: ' + plan.config_revision + '\nImage: ' + update.image + '\nSHA256: ' + update.sha256 +
      '\nSelected additions: ' + plan.packages.join(', ') +
      '\nOffline image checks passed; device upgrade/boot has not been tested by this workflow.' +
      '\nAutomatic checks only; installing firmware requires user confirmation.' +
      '\nSource run: https://github.com/' + repository + '/actions/runs/' + run.id + '\n',
    revision: update.revision, source_commit: provenance.source_commit, config_revision: plan.config_revision,
    config_digest: plan.config_digest, image: update.image, sha256: update.sha256,
  };
  const files = fs.readdirSync('firmware').map(name => ({ name, file: path.join('firmware', name) }));
  files.push({ name: 'g7615av5-lite-build-record.tar.gz', file: 'g7615av5-lite-build-record.tar.gz' });
  for (const item of files) { item.bytes = fs.statSync(item.file).size; item.sha256 = digest(item.file); }
  const result = await publishAv5(api, candidate, files);
  write('av5-publication-result.json', result);
  if (process.env.GITHUB_STEP_SUMMARY)
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '### AV5 channel verified\n\n' +
      result.channel.html_url + '\n\nStar global Latest was preserved; AV5 uses its own channel file.\n');
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href)
  main(process.argv[2]).catch(error => { console.error(error.message); process.exitCode = 1; });
