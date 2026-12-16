import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const manifest = JSON.parse(fs.readFileSync(new URL('./sr1010-cleanup-20261216.json', import.meta.url), 'utf8'));
const fail = m => { throw new Error(m); };
if (manifest.repository !== '2686031441-dotcom/ZWRT' || manifest.branches.length !== 21) fail('Unexpected cleanup manifest');
const refs = new Set();
for (const b of manifest.branches) {
  if (!/^(?:diagnostics\/prism-tun-|fix\/sr1010-tun-frame-|test\/sr1010-)[A-Za-z0-9._/-]+$/.test(b.branch) ||
      b.branch.includes('..') || !/^[0-9a-f]{40}$/.test(b.sha) || refs.has(b.branch))
    fail('Unsafe or duplicate experiment branch');
  refs.add(b.branch);
}
if (process.argv.includes('--plan')) {
  console.log(JSON.stringify({repository: manifest.repository, count: refs.size, branches: manifest.branches}, null, 2));
  process.exit(0);
}
if (process.env.GITHUB_REPOSITORY !== manifest.repository || process.env.GITHUB_REF !== 'refs/heads/master' ||
    process.env.GITHUB_EVENT_NAME !== 'push') fail('Unexpected cleanup execution context');
const run = args => execFileSync('git', args, {encoding: 'utf8', maxBuffer: 4 * 1024 * 1024});
const current = new Map(run(['ls-remote', '--heads', 'origin', ...manifest.branches.map(b => 'refs/heads/' + b.branch)])
  .trim().split('\n').filter(Boolean).map(line => { const [sha, ref] = line.trim().split(/\s+/); return [ref, sha]; }));
const pending = manifest.branches.filter(b => current.has('refs/heads/' + b.branch));
for (const b of pending) if (current.get('refs/heads/' + b.branch) !== b.sha) fail('Experiment branch changed: ' + b.branch);
if (pending.length) {
  console.log('Deleting ' + pending.length + ' exact unchanged experimental refs with an atomic push.');
  const result = run(['push', '--atomic', '--porcelain',
    ...pending.map(b => '--force-with-lease=refs/heads/' + b.branch + ':' + b.sha),
    'origin', ...pending.map(b => ':refs/heads/' + b.branch)]);
  console.log(result);
}
const left = run(['ls-remote', '--heads', 'origin', ...manifest.branches.map(b => 'refs/heads/' + b.branch)]).trim();
if (left) fail('Some experiment branches still exist');
fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
  'Removed all 21 retired Prism/NPU experimental branch refs. Master and existing workflow logs were retained.\n');
console.log('CLEANUP_VERIFIED count=21 remaining=0 master_unchanged=1');
