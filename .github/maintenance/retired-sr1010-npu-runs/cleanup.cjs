'use strict';
// One-time deletion, only after the owner approves the enumerated run and artifact set.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const REPO = '2686031441-dotcom/ZWRT';
const REPO_ID = 1483468140;
const REF = 'refs/heads/maintenance/remove-retired-sr1010-npu-runs-20261216';
const WORKFLOW = REPO + '/.github/workflows/remove-retired-sr1010-npu-runs.yml@' + REF;
const PREFIX = 'https://api.github.com/repos/' + REPO;
const TARGET_RUNS = 63, TARGET_ARTIFACTS = 72, PROTECTED_RUNS = 38, PROTECTED_ARTIFACTS = 11;
const shaRE = /^[0-9a-f]{40}$/;
const idRE = /^[1-9][0-9]*$/;
function assert(ok, message) { if (!ok) throw new Error(message); }
function numericId(id) { return Number.isSafeInteger(id) && idRE.test(String(id)); }
function dataArtifact(a, b) {
  return a && b && a.id === b.id && a.name === b.name && a.digest === b.digest && b.bytes === a.size_in_bytes && a.expired === false;
}
function sameRun(r, row) {
  return r && r.id === row.id && r.path === row.path && r.workflow_id === row.workflowId &&
    r.head_branch === row.headBranch && r.head_sha === row.headSha && r.run_attempt === row.attempt &&
    r.event === row.event && r.status === 'completed' && r.repository?.id === REPO_ID && r.head_repository?.id === REPO_ID;
}

function validateManifest(m) {
  assert(m.schema === 1 && m.repository?.id === REPO_ID && m.repository?.name === REPO &&
    m.maintenanceRef === REF && m.defaultBranch === 'next', 'Manifest repository/ref mismatch.');
  const targetIds = new Set(), targetArtifacts = new Set(), targetWorkflows = new Set();
  for (const row of m.runs) {
    assert(numericId(row.id) && !targetIds.has(row.id) && numericId(row.workflowId) &&
      row.path.startsWith('.github/workflows/sr1010-') && /^test\/sr1010-[a-z0-9-]+-2026121[23]$/.test(row.headBranch) &&
      shaRE.test(row.headSha) && numericId(row.attempt) && row.event === 'push', 'Unapproved or duplicate run metadata.');
    targetIds.add(row.id); targetWorkflows.add(row.workflowId);
    for (const a of row.artifacts) {
      assert(numericId(a.id) && !targetArtifacts.has(a.id) && /^sha256:[0-9a-f]{64}$/.test(a.digest), 'Unapproved or duplicate artifact.');
      targetArtifacts.add(a.id);
    }
  }
  assert(targetIds.size === TARGET_RUNS && targetArtifacts.size === TARGET_ARTIFACTS && targetWorkflows.size === 41, 'Approved counts changed.');
  const keptRuns = new Set(m.preserve.runs), keptArtifacts = new Set(m.preserve.artifacts.map(a => a.id));
  assert(keptRuns.size === PROTECTED_RUNS && keptArtifacts.size === PROTECTED_ARTIFACTS &&
    [...keptRuns].every(x => numericId(x) && !targetIds.has(x)) &&
    m.preserve.artifacts.every(x => numericId(x.id) && keptRuns.has(x.runId) && !targetArtifacts.has(x.id)),
    'Protected run/artifact fence changed.');
  for (const r of [49781783931, 49795839026, 48306782319, 48259222781, 47780803664, 47462184518])
    assert(keptRuns.has(r), 'Missing required retained run ' + r);
  for (const a of [16997405846, 16997611625, 16293605846, 16268445425])
    assert(keptArtifacts.has(a), 'Missing required retained artifact ' + a);
  assert(Object.keys(m.protectedBranchHeads).length === 2 && shaRE.test(m.protectedBranchHeads.next) &&
    shaRE.test(m.protectedBranchHeads['verify/sr1010-profile-outputs-20261216']), 'Branch fence missing.');
  return { targetIds, targetArtifacts };
}

function verifyTrigger(env, e) {
  assert(env.GITHUB_REPOSITORY === REPO && env.GITHUB_REPOSITORY_ID === String(REPO_ID) &&
    env.GITHUB_REF === REF && env.GITHUB_WORKFLOW_REF === WORKFLOW && env.GITHUB_EVENT_NAME === 'push' &&
    env.GITHUB_RUN_ATTEMPT === '1' && e.repository?.id === REPO_ID && e.repository?.full_name === REPO &&
    e.ref === REF && e.created === true && e.deleted === false && /^0{40}$/.test(e.before) &&
    shaRE.test(env.GITHUB_SHA) && e.after === env.GITHUB_SHA, 'Not the approved initial maintenance branch push.');
}

function apiClient(fetcher, token) {
  assert(token && typeof token === 'string', 'GitHub did not supply the scoped job token.');
  return async (method, endpoint, expected = 200) => {
    assert(method === 'GET' || (method === 'DELETE' && /^\/actions\/runs\/[1-9][0-9]*$/.test(endpoint)), 'Unexpected write path.');
    const res = await fetcher(PREFIX + endpoint, { method, redirect: 'error', signal: AbortSignal.timeout(20000),
      headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28',
        Authorization: 'Bearer ' + token, 'User-Agent': 'bounded-sr1010-maintenance' },
    });
    assert(res.status === expected, method + ' ' + endpoint + ' returned ' + res.status + ' (wanted ' + expected + '). No retry.');
    return expected === 200 ? res.json() : null;
  };
}

async function list(api, endpoint, key) {
  const out = [];
  for (let page = 1; page <= 20; page++) {
    const obj = await api('GET', endpoint + '?per_page=100&page=' + page);
    const values = key ? obj[key] : obj;
    assert(Array.isArray(values), 'Unexpected paginated response for ' + endpoint);
    out.push(...values);
    if (values.length < 100) return out;
  }
  throw new Error('Unexpected inventory pagination.');
}

async function inventory(api) {
  const runs = await list(api, '/actions/runs', 'workflow_runs');
  const artifacts = await list(api, '/actions/artifacts', 'artifacts');
  assert(new Set(runs.map(o => o.id)).size === runs.length && new Set(artifacts.map(o => o.id)).size === artifacts.length,
    'Inventory changed across pages; no deletion.');
  return { runs: new Map(runs.map(o => [o.id,o])), artifacts: new Map(artifacts.map(o => [o.id,o])) };
}

async function verifyPreserved(api, inv, m) {
  const repo = await api('GET', '');
  assert(repo.id === REPO_ID && repo.full_name === REPO && repo.default_branch === 'next', 'Default branch/repository changed.');
  const branches = await list(api, '/branches', null);
  for (const [name, sha] of Object.entries(m.protectedBranchHeads))
    assert(branches.find(b => b.name === name)?.commit?.sha === sha, 'Protected branch head changed: ' + name);
  for (const id of m.preserve.runs) assert(inv.runs.has(id), 'Protected Actions run missing: ' + id);
  for (const a of m.preserve.artifacts) {
    const live = inv.artifacts.get(a.id);
    assert(dataArtifact(live, a) && live.workflow_run?.id === a.runId, 'Protected artifact changed: ' + a.id);
  }
}

async function execute(api, m, done, log, sleep) {
  const { targetIds, targetArtifacts } = validateManifest(m);
  const before = await inventory(api);
  await verifyPreserved(api, before, m);
  for (const row of m.runs) {
    assert(sameRun(before.runs.get(row.id), row), 'Preflight run identity changed: ' + row.id);
    const live = [...before.artifacts.values()].filter(a => a.workflow_run?.id === row.id).sort((a,b)=>a.id-b.id);
    assert(row.artifacts.length === live.length && live.every((a,i)=>dataArtifact(a,row.artifacts[i])),
      'Preflight artifact inventory changed for run ' + row.id);
  }
  log('Preflight verified all 63 retired runs, 72 associated artifacts, 38 protected runs and 11 protected artifacts.');
  for (const row of m.runs) {
    const endpoint = '/actions/runs/' + row.id;
    const current = await api('GET', endpoint);
    assert(sameRun(current, row), 'Run changed after preflight: ' + row.id);
    await api('DELETE', endpoint, 204);
    done.push(row.id); log('Deleted: ' + row.id);
  }
  for (let i=0; i<6; i++) {
    const after = await inventory(api);
    await verifyPreserved(api, after, m);
    if (![...targetIds].some(id=>after.runs.has(id)) && ![...targetArtifacts].some(id=>after.artifacts.has(id))) {
      log('Verified: 63 deleted runs and 72 cascaded artifacts absent; all protected resources preserved.');
      return;
    }
    if (i < 5) await sleep(3000);
  }
  throw new Error('Deletion receipts were recorded, but GitHub inventory has not verified the full cascade.');
}

async function main() {
  const done = [];
  let outcome = 'failed';
  try {
    const env = process.env;
    verifyTrigger(env, JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, 'utf8')));
    const bytes = fs.readFileSync(path.join(__dirname, 'manifest.json'));
    const hash = createHash('sha256').update(bytes).digest('hex');
    assert(env.APPROVED_MANIFEST_SHA256 === hash, 'Owner-reviewed manifest fingerprint mismatch.');
    const m = JSON.parse(bytes.toString('utf8'));
    await execute(apiClient(fetch, env.GH_TOKEN), m, done, console.log, ms=>new Promise(r=>setTimeout(r,ms)));
    outcome = 'verified';
  } catch (error) {
    console.error(String(error.message || error));
    process.exitCode = 1;
  } finally {
    const report = 'Result: ' + outcome + '\nVerified HTTP 204 receipts: ' + done.length + '/' + TARGET_RUNS +
      '\nConfirmed deleted runs: ' + done.join(', ') + '\n';
    console.log(report);
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, report);
  }
}
if (require.main === module) main();
module.exports = { validateManifest, verifyTrigger, execute, apiClient };
