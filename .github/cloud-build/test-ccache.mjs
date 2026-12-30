import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {makePlan,seedConfig,verifyConfig} from './build-config.mjs';

const required = ['kmod-zte-npu','kmod-zte-fnoffload','kmod-npu-tun','kmod-zte-rtl8372n',
  'kmod-usb-storage','kmod-usb-storage-uas','automount','block-mount','openssh-sftp-server',
  'zte-core','kmod-wireguard','kmod-ip6-tunnel'];
const resolved = plan => seedConfig(plan) + required.map(p => 'CONFIG_PACKAGE_'+p+'=y').join('\n');

test('Daily/manual cache defaults and explicit opt-out stay independent of download cache', () => {
  const daily = JSON.parse(fs.readFileSync(new URL('./scheduled-inputs.json',import.meta.url),'utf8'));
  assert.equal(makePlan(daily).ccache,true);
  assert.equal(makePlan({}).ccache,true);
  assert.equal(makePlan({download_cache:false}).ccache,true);
  assert.equal(makePlan({ccache:false}).download_cache,true);
  assert.equal(makePlan({ccache:'false'}).ccache,false);
  assert.throws(() => makePlan({ccache:'yes'}));
  verifyConfig(resolved(makePlan({ccache:false})),makePlan({ccache:false}));
});

test('Lost DEVEL/cache/path selections fail closed; old verified records remain publishable', () => {
  const plan=makePlan({prism:true}), config=resolved(plan);
  verifyConfig(config,plan);
  for(const line of ['CONFIG_DEVEL=y','CONFIG_CCACHE=y','CONFIG_CCACHE_DIR=""'])
    assert.throws(() => verifyConfig(config.replace(line,''),plan));
  assert.throws(() => verifyConfig(config.replace('CONFIG_CCACHE_DIR=""','CONFIG_CCACHE_DIR="/wrong"'),plan));
  const legacy={...plan}; delete legacy.ccache;
  verifyConfig(config.replace('CONFIG_DEVEL=y','').replace('CONFIG_CCACHE=y','').replace('CONFIG_CCACHE_DIR=""',''),legacy);
});

test('Both device workflows restore the same platform cache after source checkout', () => {
  const star=fs.readFileSync(new URL('../workflows/build-sr1010-max.yml',import.meta.url),'utf8');
  const av5=fs.readFileSync(new URL('../workflows/build-g7615av5-lite.yml',import.meta.url),'utf8');
  for(const source of [star,av5]) {
    const block=source.slice(source.indexOf('- name: Restore shared ZTE compiler cache'));
    const entry=block.slice(0,block.indexOf('\n      - name:',1));
    assert.match(entry,/path: \$\{\{ runner.temp \}\}\/zwrt-source\/\.ccache/);
    assert.match(entry,/key: zwrt-ccache-v1-\$\{\{ runner.os \}\}-zte-zx279133-\$\{\{ github.run_id \}\}-\$\{\{ github.run_attempt \}\}/);
    assert.match(entry,/restore-keys: zwrt-ccache-v1-\$\{\{ runner.os \}\}-zte-zx279133-/);
    assert.ok(source.indexOf('build.sh source') < source.indexOf('- name: Restore shared ZTE compiler cache'));
  }
  const shell=fs.readFileSync(new URL('./build.sh',import.meta.url),'utf8');
  assert.match(shell,/CCACHE_COMPILERCHECK=content/);
  assert.match(shell,/export CCACHE_SLOPPINESS=\n/);
  assert.match(shell,/export CCACHE_MAXSIZE=0\n/);
  assert.ok(shell.includes('"$(cache_binary)" --max-size "$CCACHE_MAXSIZE"'));
  assert.match(av5,/CCACHE_MAXSIZE: '0'/);
  const av5Shell=fs.readFileSync(new URL('./av5/build.sh',import.meta.url),'utf8');
  assert.ok(av5Shell.includes('CCACHE_MAXSIZE:-0'));
  assert.doesNotMatch(shell,/CCACHE_SLOPPINESS=[^\n]+/);
  assert.doesNotMatch(star,/all_kmods/);
});

