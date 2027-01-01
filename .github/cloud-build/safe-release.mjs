import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import { inspectSysupgrade, verifyBuildConsistency, verifyFit } from './image-integrity.mjs';
import { DEVICE, verifyConfig, updateImageName } from './build-config.mjs';
import { verifyPackageManifest, verifyPackageReport } from './package-policy.mjs';
import { verifyImageManifestEvidence } from './image-package-manifest.mjs';

export const OWNER_MARKER = '<!-- sr1010-safe-release-v1 -->';
export const WORKFLOW = '.github/workflows/build-sr1010-max.yml';
const ownTag = /^sr1010-max-next-[1-9][0-9]*-[1-9][0-9]*$/;
const sha = value => /^[0-9a-f]{40}$/.test(value ?? '');
const digest = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const check = (ok, message) => { if (!ok) throw Error(message); };
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
const repoName = value => /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value ?? '');

export class Github {
  constructor(repo, token) { check(repoName(repo), 'Invalid repository'); this.repo = repo; this.token = token; }
  async request(method, endpoint, body, binary = false) {
    check(endpoint.startsWith('/') && !endpoint.includes('..'), 'Invalid GitHub endpoint');
    const host = binary ? 'https://uploads.github.com' : 'https://api.github.com';
    const response = await fetch(host + '/repos/' + this.repo + endpoint, {
      method, headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'sr1010-safe-release', ...(this.token ? { Authorization: 'Bearer ' + this.token } : {}),
        ...(body == null ? {} : { 'Content-Type': binary ? 'application/octet-stream' : 'application/json' }) },
      body: body == null ? undefined : binary ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(binary ? 180000 : 30000),
    });
    if (response.status === 404 && method === 'GET') return null;
    check(response.ok, `GitHub ${method} ${endpoint}: HTTP ${response.status}`);
    return response.status === 204 ? null : response.json();
  }
}

export function validateRun(run, repo, id) {
  check(repoName(repo) && String(run?.id) === String(id) && /^[1-9][0-9]*$/.test(String(id)), 'Wrong build run');
  check(run.repository?.full_name === repo && run.head_repository?.full_name === repo &&
    run.head_branch === 'next' && run.path === WORKFLOW && run.event !== 'pull_request' &&
    run.status === 'completed' && run.conclusion === 'success' && sha(run.head_sha), 'Build is not a successful trusted next run');
  check(Number.isSafeInteger(run.run_number) && run.run_number > 0 &&
    Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0, 'Invalid run counters');
  return ['sr1010-max-official-', 'sr1010-max-build-record-'].map(p => p + run.run_number + '-' + run.run_attempt);
}

export function revision(value) {
  const m = /^r([0-9]+)(?:\+([0-9]+))?-([0-9a-f]+)$/.exec(value ?? '');
  check(m && Number.isSafeInteger(+m[1] + +(m[2] ?? 0)), 'Invalid release revision');
  return { count: +m[1] + +(m[2] ?? 0), hash: m[3] };
}

export function latestRevision(release) {
  if (!release) return null;
  const images = (release.assets ?? []).map(a => /-(r[0-9]+(?:\+[0-9]+)?-[0-9a-f]+)\.bin$/.exec(a.name)).filter(Boolean);
  check(images.length === 1, 'Current Latest has no unambiguous updater image');
  return revision(images[0][1]);
}

export function verifyAssets(release, expected) {
  check(Array.isArray(release?.assets) && release.assets.length === expected.length, 'Incomplete release asset set');
  for (const item of expected) {
    const matches = release.assets.filter(a => a.name === item.name);
    check(matches.length === 1, 'Missing/duplicate asset: ' + item.name);
    const a = matches[0];
    check(a.state === 'uploaded' && a.size === item.bytes && a.digest === 'sha256:' + item.sha256,
      'Wrong asset size/digest/state: ' + item.name);
  }
}

// Only this one-way legacy-name migration may republish a verified rebuild
// at the same upstream SHA. Other same-source retries remain read-only.
function updaterNameMigration(previous, candidate, files) {
  const source = candidate.source_commit;
  if (!ownTag.test(previous.tag_name) || !previous.body?.startsWith(OWNER_MARKER) ||
      !sha(source) || !previous.body.includes('`' + source + '`')) return false;
  const versioned = name => /-(r[0-9]+(?:\+[0-9]+)?-[0-9a-f]+)\.bin$/.test(name);
  const old = (previous.assets ?? []).filter(a => versioned(a.name));
  const next = files.filter(f => versioned(f.name));
  return old.length === 1 && next.length === 1 && source.startsWith(revision(candidate.revision).hash) &&
    old[0].name === `sr1010-max-next-${candidate.revision}.bin` &&
    next[0].name === updateImageName(candidate.revision, source);
}

export async function publishCandidate(api, candidate, files) {
  check(ownTag.test(candidate.tag) && candidate.body.startsWith(OWNER_MARKER) && sha(candidate.target), 'Invalid publication identity');
  check(files.length > 1 && files.every(f => /^[A-Za-z0-9_.+-]+$/.test(f.name) && f.bytes > 0 && /^[0-9a-f]{64}$/.test(f.sha256)), 'Invalid local assets');
  const before = await api.request('GET', '/releases/latest');
  const current = latestRevision(before), next = revision(candidate.revision);
  let nameMigration = false;
  if (current) {
    check(next.count >= current.count, 'Refusing older firmware');
    if (next.count === current.count) {
      check(next.hash === current.hash, 'Same count has a different source hash');
      if (before.tag_name === candidate.tag) verifyAssets(before, files);
      nameMigration = updaterNameMigration(before, candidate, files);
      if (!nameMigration) return { published: false, already_current: true, release: before };
    }
  }
  let rel = await api.request('GET', '/releases/tags/' + candidate.tag);
  if (!rel) rel = await api.request('POST', '/releases', { tag_name: candidate.tag, target_commitish: candidate.target,
    name: candidate.title, body: candidate.body, draft: true, prerelease: false, make_latest: 'false' });
  check(rel.tag_name === candidate.tag && rel.body === candidate.body && rel.target_commitish === candidate.target,
    'Existing staging release has different provenance');
  check(rel.draft, 'Refusing to mutate an already published release');
  for (const item of files) {
    const old = (rel.assets ?? []).filter(a => a.name === item.name);
    check(old.length <= 1, 'Duplicate draft asset');
    if (old[0]?.state === 'uploaded' && old[0].size === item.bytes && old[0].digest === 'sha256:' + item.sha256) continue;
    if (old[0]) await api.request('DELETE', '/releases/assets/' + old[0].id);
    const bytes = fs.readFileSync(item.file);
    check(bytes.length === item.bytes && crypto.createHash('sha256').update(bytes).digest('hex') === item.sha256, 'Local file changed before upload');
    await api.request('POST', `/releases/${rel.id}/assets?name=${encodeURIComponent(item.name)}`, bytes, true);
  }
  rel = await api.request('GET', '/releases/' + rel.id);
  verifyAssets(rel, files);
  const latest = await api.request('GET', '/releases/latest');
  check((latest?.id ?? null) === (before?.id ?? null), 'Latest changed concurrently; draft retained');
  // This is the only public visibility switch. The old public release and its
  // attachments have not been modified at any previous step.
  await api.request('PATCH', '/releases/' + rel.id, { draft: false, prerelease: false, make_latest: 'true' });
  const visible = await api.request('GET', '/releases/latest');
  check(visible?.id === rel.id && !visible.draft && !visible.prerelease, 'Latest switch not confirmed; old releases retained');
  verifyAssets(visible, files);
  return { published: true, already_current: false, updater_name_migration: nameMigration, release: visible };
}

export async function cleanupPrevious(api, current) {
  // Only our own fully published runs qualify. Unrelated, legacy and draft
  // releases are never deleted. No cleanup is called on a publication failure.
  for (let page = 1; page <= 20; page++) {
    const rows = await api.request('GET', `/releases?per_page=100&page=${page}`);
    check(Array.isArray(rows), 'Invalid release listing');
    for (const rel of rows) {
      if (rel.id === current.id || rel.draft || !ownTag.test(rel.tag_name) || !rel.body?.startsWith(OWNER_MARKER)) continue;
      const latest = await api.request('GET', '/releases/latest');
      check(latest?.id === current.id, 'Latest changed during cleanup; previous releases retained');
      await api.request('DELETE', '/releases/' + rel.id);
      const ref = await api.request('GET', '/git/ref/tags/' + rel.tag_name);
      if (sha(rel.target_commitish) && ref?.object?.sha === rel.target_commitish)
        await api.request('DELETE', '/git/refs/tags/' + rel.tag_name);
    }
    if (rows.length < 100) return;
  }
}

export function verifyLocal(root, repo, run) {
  validateRun(run, repo, run.id);
  const firmware = path.join(root, 'firmware'), record = path.join(root, 'build-record');
  const load = (dir, name) => read(path.join(dir, name));
  const provenance = load(firmware, 'build-provenance.json');
  const report = load(firmware, 'image-verification.json');
  const plan = load(firmware, 'selection.json'), update = load(firmware, 'update-manifest.json');
  for (const name of ['build-provenance.json', 'image-verification.json', 'selection.json'])
    check(isDeepStrictEqual(load(firmware, name), load(record, name)), 'Record/artifact mismatch: ' + name);
  check(provenance.official_repository === 'fxfall/ZWRT' && provenance.official_branch === 'master' &&
    provenance.workflow_commit === run.head_sha && provenance.run_url === `https://github.com/${repo}/actions/runs/${run.id}` &&
    sha(provenance.source_commit) && sha(provenance.synced_repository_commit) &&
    provenance.selection?.local_patches === false && isDeepStrictEqual(provenance.selection, plan), 'Wrong source/run provenance');
  check(provenance.firmware_update?.repository === repo && provenance.firmware_update.auto_check === true &&
    provenance.firmware_update.auto_install === false, 'Wrong firmware update channel');
  check(plan.package_policy && Array.isArray(plan.excluded_packages), 'NNP requires the current package policy');
  check(report.passed === true && report.source_commit === provenance.source_commit && report.device === DEVICE &&
    report.local_patches_applied === false && plan.packages.includes('luci-app-prism') && plan.packages.includes('luci-app-fwupdate'), 'Missing required policy/packages');
  verifyConfig(fs.readFileSync(path.join(record, 'full.config'), 'utf8'), plan);
  verifyPackageReport(report, plan);
  for (const name of ['source-status.txt', 'tracked-source.diff'])
    check(fs.readFileSync(path.join(record, name), 'utf8').trim() === '', 'Build modified official source');
  const original = report.images.filter(i => i.name.endsWith('-squashfs-sysupgrade.bin'));
  check(original.length === 1, 'Ambiguous sysupgrade image');
  const image = path.join(firmware, original[0].name), integrity = inspectSysupgrade(image);
  check(isDeepStrictEqual(integrity.metadata, report.metadata), 'Embedded metadata mismatch');
  const manifests = fs.readdirSync(firmware).filter(n => n.includes(DEVICE) && n.endsWith('.manifest'));
  check(manifests.length === 1, 'Missing package manifest');
  const manifest = fs.readFileSync(path.join(firmware, manifests[0]), 'utf8');
  check(manifest === fs.readFileSync(path.join(record, manifests[0]), 'utf8'), 'Package manifest differs');
  verifyPackageManifest(manifest, plan);
  if (plan.package_policy) verifyImageManifestEvidence(report.image_package_manifest, original[0], manifest);
  verifyBuildConsistency(load(record, 'profiles.json'), manifest, fs.readFileSync(path.join(record, 'full.config'), 'utf8'), integrity.metadata, provenance.source_commit);
  for (const item of report.images) {
    const file = path.join(firmware, item.name);
    check(path.basename(item.name) === item.name && fs.lstatSync(file).isFile() && digest(file) === item.sha256 && fs.statSync(file).size === item.bytes, 'Wrong image hash or size');
    if (item.name.endsWith('-initramfs.itb')) verifyFit(fs.readFileSync(file));
  }
  const alias = updateImageName(report.metadata.version.revision, provenance.source_commit);
  check(update.repository === repo && update.branch === 'master' && update.source_commit === provenance.source_commit &&
    update.revision === report.metadata.version.revision && update.image === alias && update.sha256 === original[0].sha256 &&
    update.bytes === original[0].bytes && digest(path.join(firmware, alias)) === original[0].sha256, 'Wrong updater alias/manifest');
  const allowed = new Set([...report.images.map(i => i.name), manifests[0], alias, 'SHA256SUMS',
    'build-provenance.json', 'image-verification.json', 'selection.json', 'update-manifest.json']);
  const names = fs.readdirSync(firmware);
  check(names.length === allowed.size && names.every(n => allowed.has(n)), 'Unexpected/missing firmware attachment');
  const sums = fs.readFileSync(path.join(firmware, 'SHA256SUMS'), 'utf8').trim().split(/\r?\n/);
  const hashedNames = new Set();
  for (const row of sums) {
    const m = /^([0-9a-f]{64})  ([A-Za-z0-9_.+-]+)$/.exec(row);
    check(m && allowed.has(m[2]) && !hashedNames.has(m[2]) && digest(path.join(firmware, m[2])) === m[1], 'Bad SHA256SUMS');
    hashedNames.add(m[2]);
  }
  check([...report.images.map(i => i.name), alias].every(n => hashedNames.has(n)), 'Missing image checksum');
  return { provenance, report, plan, update };
}

async function main(phase) {
  const repo = process.env.GITHUB_REPOSITORY;
  check(repoName(repo), 'Invalid repository');
  const api = new Github(repo, process.env.GH_TOKEN);
  if (phase === 'prepare') {
    const id = process.env.SOURCE_RUN_ID;
    check(/^[1-9][0-9]*$/.test(id ?? ''), 'Invalid build ID');
    const run = await api.request('GET', '/actions/runs/' + id);
    const names = validateRun(run, repo, id);
    const artifacts = await api.request('GET', `/actions/runs/${id}/artifacts?per_page=100`);
    for (const name of names) {
      const matches = artifacts.artifacts.filter(a => a.name === name && !a.expired);
      check(matches.length === 1, 'Missing/ambiguous build artifact: ' + name);
    }
    write('publication-run.json', run);
    for (let i = 0; i < names.length; i++) execFileSync('gh', ['run', 'download', id, '--repo', repo, '--name', names[i], '--dir', i ? 'build-record' : 'firmware'], { stdio: 'inherit' });
    const checked = verifyLocal('.', repo, run);
    write('publication-verified.json', { passed: true, source_run: run.id, source_commit: checked.provenance.source_commit,
      revision: checked.update.revision, image: checked.update.image, sha256: checked.update.sha256 });
    console.log(JSON.stringify(read('publication-verified.json'))); return;
  }
  check(phase === 'publish', 'Expected prepare or publish');
  check(process.env.GITHUB_REF === 'refs/heads/next' && process.env.GH_TOKEN, 'Publish only from next with a job token');
  const run = read('publication-run.json');
  const { provenance, update, plan } = verifyLocal('.', repo, run);
  const attestation = read('publication-verified.json');
  check(attestation.passed && attestation.source_run === run.id && attestation.source_commit === provenance.source_commit &&
    attestation.sha256 === update.sha256, 'Unverified candidate handoff');
  execFileSync('tar', ['--sort=name', '--mtime=@0', '--owner=0', '--group=0', '--numeric-owner', '-czf',
    'sr1010-max-build-record.tar.gz', '-C', 'build-record', '.']);
  const body = `${OWNER_MARKER}\n# SR1010 MAX / 星云 MAX — master 最新固件\n\n` +
    `- 官方源码：fxfall/ZWRT master，提交 \`${provenance.source_commit}\`。\n` +
    `- 固件版本：\`${update.revision}\`；SHA256：\`${update.sha256}\`。\n` +
    `- 选包：${plan.packages.join(', ')}；无以前的本地 Prism 分流及实验 NPU 补丁。\n` +
    `- 构建记录：https://github.com/${repo}/actions/runs/${run.id}\n` +
    '- 新版本附件完整校验后才切换 Latest；此前可用版本不参与暂存上传。\n' +
    '- 已核验机型、镜像、设备树、分区、软件包及 ABI；升级前仍需 sysupgrade -T 与配置兼容性检查。\n' +
    '- 仅适用于已合并的 16 MiB kernel@0x600000 + 106 MiB ubi@0x1600000。禁止向分离 stage2、原厂双槽或未知布局强刷。已校验版本头，未实机验证本构建断电冷启动。\n' +
    '- 后台只自动检查；下载、刷入由用户确认。\n';
  // Keep the stable tag namespace recognized by the AV5 Latest guard.
  const candidate = { tag: `sr1010-max-next-${run.id}-${run.run_attempt}`, target: provenance.synced_repository_commit,
    revision: update.revision, source_commit: provenance.source_commit, title: 'SR1010 MAX master · 16 MiB 引导槽（含版本头）', body };
  const files = fs.readdirSync('firmware').map(name => ({ name, file: path.join('firmware', name) }));
  files.push({ name: 'sr1010-max-build-record.tar.gz', file: 'sr1010-max-build-record.tar.gz' });
  for (const f of files) { f.bytes = fs.statSync(f.file).size; f.sha256 = digest(f.file); }
  const result = await publishCandidate(api, candidate, files);
  write('publication-result.json', { published: result.published, already_current: result.already_current,
    updater_name_migration: result.updater_name_migration === true, url: result.release.html_url,
    tag: result.release.tag_name, source_run: run.id, source_commit: provenance.source_commit, sha256: update.sha256 });
  if (result.published) {
    try { await cleanupPrevious(api, result.release); } catch (e) { console.warn('New Latest is verified; cleanup deferred: ' + e.message); }
  }
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
    `### Firmware update channel verified\n\n[Current Release](${result.release.html_url})\n\nSource run: ${run.id}; source: ${provenance.source_commit}; image SHA256: ${update.sha256}\n`);
  console.log(JSON.stringify(read('publication-result.json')));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href)
  main(process.argv[2]).catch(e => { console.error(e.message); process.exitCode = 1; });
