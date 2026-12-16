'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { validateManifest } = require('./cleanup.cjs');
const REPO = '2686031441-dotcom/ZWRT', REPO_ID = 1483468140, PREVIOUS = 'a06b7bf148cc4aa2bc77b0ad79ec8dec77b0ca1d';
const REF = 'refs/heads/maintenance/remove-retired-sr1010-npu-runs-20261216';
const WORKFLOW = REPO + '/.github/workflows/remove-retired-sr1010-npu-runs.yml@' + REF;
const BASE = 'https://api.github.com/repos/' + REPO;
function assert(ok, message) { if (!ok) throw new Error(message); }
function checkTrigger(e, env) {
  assert(env.GITHUB_REPOSITORY === REPO && env.GITHUB_REPOSITORY_ID === String(REPO_ID) &&
    env.GITHUB_REF === REF && env.GITHUB_WORKFLOW_REF === WORKFLOW && env.GITHUB_EVENT_NAME === 'push' &&
    env.GITHUB_RUN_ATTEMPT === '1' && e.repository?.id === REPO_ID && e.repository?.full_name === REPO &&
    e.ref === REF && e.created === false && e.deleted === false && !e.forced && e.before === PREVIOUS &&
    /^[0-9a-f]{40}$/.test(env.GITHUB_SHA) && e.after === env.GITHUB_SHA, 'Not the approved one-time supplemental push.');
}
function apiClient(fetcher, token) {
  assert(typeof token === 'string' && token, 'GitHub did not supply the scoped job token.');
  return async (method, endpoint, expected = [200]) => {
    assert(method === 'GET' || (method === 'DELETE' && /^\/actions\/artifacts\/[1-9][0-9]*$/.test(endpoint)), 'Unexpected write path.');
    const res = await fetcher(BASE + endpoint, { method, redirect: 'error', signal: AbortSignal.timeout(20000),
      headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28',
        Authorization: 'Bearer ' + token, 'User-Agent': 'bounded-sr1010-artifact-maintenance' },
    });
    assert(expected.includes(res.status), method + ' ' + endpoint + ' returned ' + res.status + '. No retry.');
    return { status: res.status, body: res.status === 200 ? await res.json() : null };
  };
}
async function list(api, endpoint, key) {
  const out = [];
  for (let page = 1; page <= 20; page++) {
    const { body } = await api('GET', endpoint + '?per_page=100&page=' + page);
    const rows = key ? body[key] : body;
    assert(Array.isArray(rows), 'Invalid inventory for ' + endpoint);
    out.push(...rows);
    if (rows.length < 100) return out;
  }
  throw new Error('Unexpected inventory pagination.');
}
function sameBytes(a, x) {
  return a && x && a.id === x.id && a.name === x.name && a.digest === x.digest &&
    a.size_in_bytes === x.bytes && a.expired === false;
}
function validateProtectedArtifacts(artifacts, m) {
  for (const x of m.preserve.artifacts) {
    const a = artifacts.get(x.id);
    assert(sameBytes(a,x) && a.workflow_run?.id === x.runId, 'Protected artifact changed: ' + x.id);
  }
}
async function readInventory(api, m) {
  const a = await list(api, '/actions/artifacts', 'artifacts');
  const r = await list(api, '/actions/runs', 'workflow_runs');
  const { body: repository } = await api('GET', '');
  const branches = await list(api, '/branches', null);
  assert(repository.id === REPO_ID && repository.full_name === REPO && repository.default_branch === 'next', 'Repository/default branch changed.');
  for (const [name, sha] of Object.entries(m.protectedBranchHeads))
    assert(branches.find(b=>b.name === name)?.commit?.sha === sha, 'Protected branch head changed: ' + name);
  const runs = new Set(r.map(v=>v.id)), artifacts = new Map(a.map(v=>[v.id,v]));
  assert(artifacts.size === a.length && runs.size === r.length, 'Concurrent inventory pagination drift.');
  for (const row of m.runs) assert(!runs.has(row.id), 'Retired run unexpectedly still present: ' + row.id);
  for (const id of m.preserve.runs) assert(runs.has(id), 'Protected run missing: ' + id);
  validateProtectedArtifacts(artifacts, m);
  return artifacts;
}
async function execute(api,m,receipt,log,sleep) {
  validateManifest(m);
  const all = m.runs.flatMap(r=>r.artifacts).sort((a,b)=>a.id-b.id);
  const initial = await readInventory(api,m);
  for (const x of all) {
    const a = initial.get(x.id);
    if (!a) receipt.before.push(x.id);
    else assert(sameBytes(a,x) && a.workflow_run == null, 'Artifact is no longer the approved orphan: ' + x.id);
  }
  log('Preflight verified all 63 retired runs absent and all 11 protected artifacts intact. ' +
    (all.length - receipt.before.length) + ' of 72 approved orphan artifacts still listed.');
  for (const x of all) {
    if (!initial.has(x.id)) continue;
    const endpoint = '/actions/artifacts/' + x.id;
    const { status, body } = await api('GET', endpoint, [200,404]);
    if (status === 200) assert(sameBytes(body,x) && body.workflow_run == null, 'Orphan changed after preflight: ' + x.id);
    else {
      const latest = await list(api,'/actions/artifacts','artifacts');
      const a = latest.find(a=>a.id===x.id);
      if (!a) { receipt.cascaded.push(x.id); continue; }
      assert(sameBytes(a,x) && a.workflow_run == null, 'Listed orphan identity changed: ' + x.id);
    }
    const deletion = await api('DELETE', endpoint, [204,404]);
    if (deletion.status === 204) { receipt.deleted.push(x.id); log('Deleted artifact: ' + x.id); }
    else {
      const latest = await list(api,'/actions/artifacts','artifacts');
      assert(!latest.some(a=>a.id===x.id), 'GitHub returns 404 but artifact remains indexed: ' + x.id);
      receipt.cascaded.push(x.id);
    }
  }
  for (let i=0; i<9; i++) {
    const after = await readInventory(api,m);
    if (all.every(x=>!after.has(x.id))) { log('Verified all 72 confirmed artifacts absent; protected items unchanged.'); return; }
    if (i < 8) await sleep(4000);
  }
  throw new Error('One or more approved artifact IDs still visible after post-check deadline.');
}
async function main() {
  const rec = { before: [], cascaded: [], deleted: [] };
  let outcome = 'failed';
  try {
    const env = process.env;
    checkTrigger(JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH,'utf8')),env);
    const bytes = fs.readFileSync(path.join(__dirname,'manifest.json'));
    assert(createHash('sha256').update(bytes).digest('hex') === env.APPROVED_MANIFEST_SHA256, 'Owner-reviewed manifest fingerprint mismatch.');
    await execute(apiClient(fetch,env.GH_TOKEN),JSON.parse(bytes.toString('utf8')),rec,console.log,ms=>new Promise(r=>setTimeout(r,ms)));
    outcome = 'verified';
  } catch(e) { console.error(String(e.message || e)); process.exitCode = 1; }
  finally {
    const report = 'Result: ' + outcome + '\nAlready absent at preflight: ' + rec.before.length +
      '\nCascade observed during execution: ' + rec.cascaded.length + '\nDirect HTTP 204 artifact receipts: ' + rec.deleted.length +
      '\nExplicitly deleted artifact IDs: ' + rec.deleted.join(', ') + '\n';
    console.log(report);
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,report);
  }
}
if (require.main === module) main();
module.exports = { execute, checkTrigger, apiClient };
