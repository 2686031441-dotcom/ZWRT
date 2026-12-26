import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync,spawnSync} from 'node:child_process';
import {PROFILE,makePlan,updateDefaults,updateMigration,channelUrl,updateImageName} from './build-config.mjs';

const repo='2686031441-dotcom/ZWRT';
const source='abcdef0'+'1'.repeat(33);
// Matching-expression fixture from upstream 2a3e5d8. Actual ucode execution is
// also checked against the pinned upstream source before deployment.
const normalize=s=>String(s||'').toLowerCase().replace(/[^a-z0-9]+/g,'_').replace(/^_+|_+$/g,'');
const matches=(name,keys,strict)=>keys.some(k=>k&&(strict
  ? new RegExp('(^|_)'+k+'(_(squashfs|sysupgrade|factory|ubifs|initramfs|ext4|jffs2|combined|owrt|zwrt|firmware|kernel|rootfs|r[0-9]+)(_|$)|$)').test(normalize(name))
  : normalize(name).includes(k)));

test('AV5 updater model keyword matches Lite aliases and excludes Star and other AV5 channels',()=>{
  assert.equal(PROFILE.config_revision,3);
  assert.equal(PROFILE.device_match,'g7615av5-lite-next');
  const plan=makePlan(), config=updateDefaults(repo), keyword=[normalize(PROFILE.device_match)];
  assert.equal(plan.device_match,PROFILE.device_match);
  assert.match(config,/option device_match 'g7615av5-lite-next'/);
  assert.ok(config.includes(channelUrl(repo)));
  const image=updateImageName('r39151+3-'+source.slice(0,10),source);
  assert.equal(matches(image,['zte_g7615av5','zte_zxhn_g7615av5'],true),false);
  assert.equal(matches(image,keyword,false),true);
  for(const wrong of ['sr1010-max-next-r39151-abcdef0.bin','g7615av5-full-next-r39151-abcdef0.bin','g7615v2-lite-next-r39151-abcdef0.bin'])
    assert.equal(matches(wrong,keyword,false),false);
  assert.throws(()=>makePlan({}, {...PROFILE,device_match:'sr1010'}),/model keyword/);
  assert.notEqual(plan.config_digest,makePlan({}, {...PROFILE,config_revision:2}).config_digest);
  assert.ok(/-(r[0-9]+(\+[0-9]+)?-[0-9a-f]+)\.bin$/.test(image),'Legacy updater still recognizes the alias');
});

function migrationFixture(state,board='zte,g7615av5',commitFailure=false){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'av5-update-migrate-'));
  const stateFile=path.join(root,'state.json'), calls=path.join(root,'calls.jsonl'), script=path.join(root,'migration.sh');
  fs.writeFileSync(stateFile,JSON.stringify(state)); fs.writeFileSync(script,updateMigration(repo));
  fs.writeFileSync(path.join(root,'cat'),'#!/bin/sh\n[ "$1" = /tmp/sysinfo/board_name ] || exit 2\nprintf "%s\\n" "$TEST_BOARD"\n',{mode:0o755});
  fs.writeFileSync(path.join(root,'uci'),`#!${process.execPath}
const fs=require('node:fs');
const args=process.argv.slice(2).filter(x=>x!=='-q');
const file=process.env.TEST_STATE, s=JSON.parse(fs.readFileSync(file,'utf8'));
fs.appendFileSync(process.env.TEST_CALLS,JSON.stringify(args)+'\\n');
if(args[0]==='get'){if(!(args[1] in s))process.exit(1);process.stdout.write(String(s[args[1]])+'\\n');}
else if(args[0]==='set'){const i=args[1].indexOf('=');s[args[1].slice(0,i)]=args[1].slice(i+1);fs.writeFileSync(file,JSON.stringify(s));}
else if(args[0]==='commit'){if(process.env.TEST_COMMIT_FAILURE==='1')process.exit(1);}
else process.exit(2);
`,{mode:0o755});
  const result=spawnSync('/bin/sh',[script],{encoding:'utf8',env:{...process.env,PATH:root+':'+process.env.PATH,
    TEST_STATE:stateFile,TEST_CALLS:calls,TEST_BOARD:board,TEST_COMMIT_FAILURE:commitFailure?'1':'0'}});
  const after=JSON.parse(fs.readFileSync(stateFile,'utf8'));
  const commands=fs.existsSync(calls)?fs.readFileSync(calls,'utf8').trim().split('\n').map(JSON.parse):[];
  return {root,script,stateFile,after,commands,result,env:{...process.env,PATH:root+':'+process.env.PATH,
    TEST_STATE:stateFile,TEST_CALLS:calls,TEST_BOARD:board}};
}
const oldConfig=()=>({'fwupdate.main.repo':repo,'fwupdate.main.api_url':channelUrl(repo),
  'fwupdate.main.proxy':'http://192.0.2.1:7890','fwupdate.main.mirror':'https://example.invalid/',
  'fwupdate.main.auto_check':'0'});

test('saved AV5 update configuration gets only the missing keyword, preserving proxy, mirror and disabled auto-check',
  {skip:process.platform==='win32'},()=>{
  for(const keyword of [undefined,'']){
    const initial=oldConfig();if(keyword!==undefined)initial['fwupdate.main.device_match']=keyword;
    const f=migrationFixture(initial);
    try{
      assert.equal(f.result.status,0,f.result.stderr);
      assert.deepEqual(f.after,{...initial,'fwupdate.main.device_match':PROFILE.device_match});
      assert.equal(f.commands.filter(c=>c[0]==='set').length,1);
      assert.equal(f.commands.filter(c=>c[0]==='commit').length,1);
      execFileSync('/bin/sh',[f.script],{env:f.env});
      assert.deepEqual(JSON.parse(fs.readFileSync(f.stateFile,'utf8')),f.after);
    }finally{fs.rmSync(f.root,{recursive:true,force:true});}
  }
});

test('migration leaves custom keywords, custom channels/repos and other boards untouched',
  {skip:process.platform==='win32'},()=>{
  const cases=[
    {...oldConfig(),'fwupdate.main.device_match':'my-custom-image'},
    {...oldConfig(),'fwupdate.main.api_url':'https://example.invalid/channel.json'},
    {...oldConfig(),'fwupdate.main.repo':'different/repository'},
  ];
  for(const initial of cases){const f=migrationFixture(initial);try{
    assert.equal(f.result.status,0);assert.deepEqual(f.after,initial);
    assert.equal(f.commands.filter(c=>['set','commit'].includes(c[0])).length,0);
  }finally{fs.rmSync(f.root,{recursive:true,force:true});}}
  const initial=oldConfig(),f=migrationFixture(initial,'zte,zx279133-sr1010-max');
  try{assert.equal(f.result.status,0);assert.deepEqual(f.after,initial);assert.equal(f.commands.length,0);}
  finally{fs.rmSync(f.root,{recursive:true,force:true});}
});

test('migration reports commit failure so OpenWrt can retry rather than removing the defaults script',
  {skip:process.platform==='win32'},()=>{
  const f=migrationFixture(oldConfig(),'zte,g7615av5',true);
  try{assert.equal(f.result.status,1);}finally{fs.rmSync(f.root,{recursive:true,force:true});}
});
