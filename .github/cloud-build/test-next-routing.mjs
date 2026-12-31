import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const workflow = name => new URL('../workflows/' + name, import.meta.url);
const syncScript = fileURLToPath(new URL('./sync-upstream.sh', import.meta.url));
const parkedPublish = fileURLToPath(new URL('./publish-release.sh', import.meta.url));

test('Next is the only daily build branch; a regular push is validation only', () => {
  const source = fs.readFileSync(workflow('build-sr1010-max.yml'), 'utf8');
  assert.match(source, /schedule:\n[^\n]*\n    - cron: '0 19 \* \* \*'/);
  assert.match(source, /workflow_dispatch:\n    inputs:/);
  assert.match(source, /push:\n    branches: \[next\]/);
  assert.doesNotMatch(source.split('jobs:')[0], /branches:.*master/);
  assert.match(source, /Sync official master to sr1010-master/);
  assert.doesNotMatch(source, /sr1010-nnp/);
  const [, jobs] = source.split('\njobs:\n');
  assert.deepEqual([...jobs.matchAll(/^  ([a-z]+):/gm)].map(m => m[1]), ['validate', 'sync', 'build']);
  assert.match(jobs, /if: github.ref == 'refs\/heads\/next'/);
  const sync = jobs.split('\n  sync:\n')[1].split('\n  build:\n')[0];
  const guard = sync.split('if: >-')[1].split('needs:')[0].trim().replace(/\s+/g, ' ');
  assert.equal(guard, "github.ref == 'refs/heads/next' && (github.event_name == 'workflow_dispatch' || github.event_name == 'schedule' || (github.event_name == 'push' && contains(github.event.head_commit.message, '[build-firmware]')))");
  assert.match(sync, /ref: next/);
  assert.match(sync, /run: bash \.github\/cloud-build\/sync-upstream\.sh/);
  const build = jobs.split('\n  build:\n')[1];
  assert.match(build, /needs: \[validate, sync\]/);
  assert.match(build, /permissions:\n      contents: read/);
  assert.match(build, /build\.sh collect/);
  assert.match(build, /sha256sum --check SHA256SUMS/);
  assert.match(build, /actions\/upload-artifact/);
  assert.doesNotMatch(build, /gh\s+release|publish-release\.sh|contents: write/);
  assert.equal(fs.existsSync(workflow('publish-first-sr1010-build.yml')), false);
  const board = fs.readFileSync(workflow('zwrt-ci-gate.yml'), 'utf8').split('\npermissions:')[0];
  assert.match(board, /push:\s+branches:\s+- next\b/);
  assert.match(board, /pull_request:\s+branches:\s+- next\b/);
});

const fixture = String.raw`
git() {
    printf 'git %s\n' "$*" >&2
    case "$*" in
      'ls-remote --symref origin HEAD') printf 'ref: refs/heads/%s\tHEAD\n%s\tHEAD\n' "$TEST_DEFAULT" "$TEST_FORK_SHA" ;;
      'config user.name github-actions[bot]'|'config user.email 41898282+github-actions[bot]@users.noreply.github.com') ;;
      'show-ref --verify --quiet refs/remotes/origin/sr1010-master') return "$TEST_SNAPSHOT" ;;
      'checkout --detach refs/remotes/origin/sr1010-master') ;;
      'rev-parse HEAD') printf '%s\n' "$TEST_FORK_SHA" ;;
      'fetch --no-tags https://github.com/fxfall/ZWRT.git refs/heads/master') ;;
      'rev-parse FETCH_HEAD') printf '%s\n' "$TEST_SOURCE_SHA" ;;
      "read-tree --reset -u $TEST_SOURCE_SHA") ;;
      "restore --source=$TEST_FORK_SHA --staged --worktree -- .github/workflows .github/cloud-build") ;;
      'diff --cached --exit-code -- .github/workflows'|'diff --cached --quiet') ;;
      'push origin HEAD:refs/heads/sr1010-master') return "$TEST_PUSH_STATUS" ;;
      *) return 91 ;;
    esac
}
export -f git
exec bash "$1"
`;
const own = 'b'.repeat(40), source = 'a'.repeat(40);
function drySync(ref, defaultBranch = 'next', pushStatus = '0', snapshot = '1') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zwrt-route-'));
  try {
    const output = path.join(dir, 'outputs.txt');
    const result = spawnSync('bash', ['-c', fixture, 'sync-fixture', syncScript], {
      encoding: 'utf8', env: { ...process.env, GITHUB_REF: ref, GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: path.join(dir, 'step-summary.md'), TEST_DEFAULT: defaultBranch, TEST_SOURCE_SHA: source,
        TEST_SNAPSHOT: snapshot, TEST_FORK_SHA: own, TEST_PUSH_STATUS: pushStatus },
    });
    return { ...result, outputs: fs.existsSync(output) ? fs.readFileSync(output, 'utf8') : '' };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('Source sync refuses the historic branch and an unpromoted next', () => {
  for (const ref of ['', 'refs/heads/master', 'refs/tags/next', 'refs/heads/feature/next']) {
    const result = drySync(ref);
    assert.equal(result.status, 1);
    assert.doesNotMatch(result.stderr, /^git /m);
  }
  const unpromoted = drySync('refs/heads/next', 'master');
  assert.equal(unpromoted.status, 1);
  assert.match(unpromoted.stderr, /fork default branch must be next/);
  assert.deepEqual(unpromoted.stderr.split('\n').filter(x => x.startsWith('git ')),
    ['git ls-remote --symref origin HEAD']);
});

test('Sync freezes the official master SHA, preserves controls, and only pushes the SR1010 snapshot', () => {
  const result = drySync('refs/heads/next');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.outputs, new RegExp('source_sha=' + source + '\\nrepository_sha=' + own));
  assert.match(result.stderr, /git fetch --no-tags https:\/\/github\.com\/fxfall\/ZWRT\.git refs\/heads\/master/);
  assert.match(result.stderr, /--staged --worktree -- \.github\/workflows \.github\/cloud-build/);
  assert.deepEqual(result.stderr.split('\n').filter(x => x.startsWith('git push ')),
    ['git push origin HEAD:refs/heads/sr1010-master']);
  assert.doesNotMatch(result.stderr, /git checkout --detach/);
  const repeat = drySync('refs/heads/next', 'next', '0', '0');
  assert.equal(repeat.status, 0, repeat.stderr);
  assert.match(repeat.stderr, /git checkout --detach refs\/remotes\/origin\/sr1010-master/);
  assert.doesNotMatch(repeat.stderr, /git push origin HEAD:refs\/heads\/next/);
  const rejected = drySync('refs/heads/next', 'next', '17');
  assert.equal(rejected.status, 17);
  assert.doesNotMatch(rejected.outputs, /source_sha=/);
});

test('AV5 workflow edits on next cannot block an existing SR1010 snapshot or change its workflows', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sr1010-sync-'));
  try {
    const result = spawnSync('bash', ['-eu', '-c', String.raw`
      git init -q -b master official
      git init -q -b next controls
      git init -q --bare -b next fork.git
      cd official
      mkdir -p .github/workflows
      echo upstream > .github/workflows/foreign.yml
      echo v1 > source
      git add .
      git commit -qm v1
      cd ../controls
      mkdir -p .github/workflows .github/cloud-build
      echo old > .github/workflows/build-g7615av5-lite.yml
      echo saved > .github/cloud-build/control
      git add .
      git commit -qm controls
      git remote add origin "$ROOT/fork.git"
      git config "url.$ROOT/official.insteadOf" https://github.com/fxfall/ZWRT.git
      git push -q origin HEAD:next
      bash "$1"
      snapshot=$(git rev-parse origin/sr1010-master)
      git checkout -q next
      echo changed > .github/workflows/build-g7615av5-lite.yml
      git commit -qam av5
      git push -q origin HEAD:next
      next=$(git rev-parse HEAD)
      bash "$1"
      test "$(git rev-parse origin/sr1010-master)" = "$snapshot"
      git checkout -q next
      echo v2 > ../official/source
      git -C ../official commit -qam v2
      bash "$1"
      test "$(git show origin/sr1010-master:source)" = v2
      test "$(git rev-parse origin/sr1010-master^)" = "$snapshot"
      git diff --exit-code "$snapshot" origin/sr1010-master -- .github/workflows .github/cloud-build
      test "$(git rev-parse origin/next)" = "$next"
      test "$(git show origin/next:.github/workflows/build-g7615av5-lite.yml)" = changed
      tail -2 "$GITHUB_OUTPUT" | grep -Fx "source_sha=$(git -C ../official rev-parse HEAD)"
    `, 'local-sync', syncScript], {
      cwd: dir, encoding: 'utf8', timeout: 30000,
      env: { PATH: process.env.PATH, HOME: dir, ROOT: dir, GIT_CONFIG_NOSYSTEM: '1',
        GIT_ALLOW_PROTOCOL: 'file', GIT_AUTHOR_NAME: 'fixture', GIT_COMMITTER_NAME: 'fixture',
        GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_EMAIL: 'test@example.invalid',
        GITHUB_REF: 'refs/heads/next', GITHUB_OUTPUT: path.join(dir, 'outputs'),
        GITHUB_STEP_SUMMARY: path.join(dir, 'summary') },
    });
    assert.equal(result.status, 0, result.stderr + result.stdout);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Legacy direct publish script fails closed without reading or writing a release', () => {
  const actual = spawnSync('/bin/bash', [parkedPublish], { encoding: 'utf8',
    env: { ...process.env, GITHUB_REF: 'refs/heads/next', PATH: '' },
  });
  assert.equal(actual.status, 1);
  assert.match(actual.stderr, /Release updates are paused/);
});
