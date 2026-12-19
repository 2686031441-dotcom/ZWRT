import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('cache diagnostics use the actual source-root cache and strict compiler checks', () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'av5-cache-'));
  try {
    const source=path.join(dir,'zwrt-source'),bin=path.join(source,'staging_dir/host/bin');
    fs.mkdirSync(bin,{recursive:true}); fs.mkdirSync(path.join(source,'.ccache'));
    fs.writeFileSync(path.join(bin,'ccache'), '#!/bin/sh\nset -eu\n' +
      '[ "$CCACHE_DIR" = "$RUNNER_TEMP/zwrt-source/.ccache" ]\n' +
      '[ "$CCACHE_BASEDIR" = "$RUNNER_TEMP/zwrt-source" ]\n' +
      '[ "$CCACHE_COMPILERCHECK" = content ]\n[ -z "$CCACHE_SLOPPINESS" ]\n' +
      'case "$1" in\n--version) printf "ccache fixture\\n";;\n--show-stats) printf "Hits: 7\\nMisses: 3\\n";;\n--print-stats) printf "direct_cache_hit 7\\ncache_miss 3\\n";;\n*) exit 2;;\nesac\n', {mode:0o755});
    execFileSync('bash',[fileURLToPath(new URL('./build.sh',import.meta.url)),'cache-stats'],{
      env:{...process.env,RUNNER_TEMP:dir,GITHUB_WORKSPACE:dir,GITHUB_STEP_SUMMARY:path.join(dir,'summary'),
        CCACHE_DIR:'/wrong',CCACHE_COMPILERCHECK:'mtime',CCACHE_SLOPPINESS:'time_macros'},
    });
    assert.match(fs.readFileSync(path.join(dir,'build-record/ccache-stats.txt'),'utf8'),/Hits: 7/);
    assert.match(fs.readFileSync(path.join(dir,'build-record/ccache-counters.txt'),'utf8'),/direct_cache_hit 7/);
    assert.match(fs.readFileSync(path.join(dir,'summary'),'utf8'),/AV5 ccache statistics/);
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
