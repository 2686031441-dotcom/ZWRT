import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { OWNER_MARKER, WORKFLOW } from './safe-release.mjs';
import { alreadyPublished, hasCandidate } from './scheduled-build.mjs';

const repo='owner/ZWRT', source='a'.repeat(40), revision='r0+39248-aaaaaaaaaa';
function fixture(){
  const image='zwrt-zte-zx279133-zte_zxslc-sr1010-max-'+revision+'.bin';
  const sha256='b'.repeat(64), bytes=16783648;
  const manifest=JSON.stringify({repository:repo,branch:'master',revision,source_commit:source,image,sha256,bytes},null,2)+'\n';
  const release={tag_name:'sr1010-max-next-123-1',body:OWNER_MARKER,published_at:'today',assets:[
    {name:image,size:bytes,digest:'sha256:'+sha256,state:'uploaded'},
    {name:'update-manifest.json',size:Buffer.byteLength(manifest),state:'uploaded',
      digest:'sha256:'+createHash('sha256').update(manifest).digest('hex')}]};
  return {repo,release,request(method,path){assert.equal(method,'GET');assert.equal(path,'/releases/latest');return this.release;}};
}
test('scheduled SR1010 dedupe uses the full official commit, not just a short hash or snapshot',async()=>{
  assert.equal(await alreadyPublished(fixture(),source),true);
  assert.equal(await alreadyPublished(fixture(),'b'.repeat(40)),false);
  assert.equal(await alreadyPublished(fixture(),source.slice(0,39)+'f'),false);
  await assert.rejects(alreadyPublished(fixture(),''));
});
test('AV5, missing, draft, incomplete or replaced Star assets cannot suppress a build', async()=>{
  for(const mutate of [a=>a.release=null,a=>a.release.tag_name='g7615av5-lite-next-123-1',
    a=>a.release.draft=true,a=>a.release.prerelease=true,a=>a.release.assets.pop(),
    a=>a.release.assets[0].size++,a=>a.release.assets[0].state='new',
    a=>a.release.assets[1].digest='sha256:'+'0'.repeat(64),a=>a.release.assets.push(a.release.assets[0])]){
    const api=fixture();mutate(api);assert.equal(await alreadyPublished(api,source),false);
  }
});
test('scheduled no-op avoids publication, but real builds still require normal verification',async()=>{
  const run={id:123,run_number:1,run_attempt:1,head_sha:source,repository:{full_name:repo},
    head_repository:{full_name:repo},head_branch:'next',path:WORKFLOW,status:'completed',conclusion:'success',event:'schedule'};
  const jobs=[{name:'Sync upstream and freeze source revision',conclusion:'success'},
    {name:'Build official SR1010 Max firmware',conclusion:'skipped'}];
  const api={repo,request:(method,path)=>path.endsWith('/123')?run:{jobs}};
  assert.equal(await hasCandidate(api,'123'),false);
  jobs[1].conclusion='success';assert.equal(await hasCandidate(api,'123'),true);
  jobs[1].conclusion='failure';await assert.rejects(hasCandidate(api,'123'));
  jobs.pop();await assert.rejects(hasCandidate(api,'123'));
  run.event='workflow_dispatch';assert.equal(await hasCandidate(api,'123'),true);
  run.conclusion='failure';await assert.rejects(hasCandidate(api,'123'));
});
test('manual builds bypass dedupe and no-candidate publishing has no write step',()=>{
  const read=name=>fs.readFileSync(new URL('../workflows/'+name+'-sr1010-max.yml',import.meta.url),'utf8');
  const build=read('build'),publish=read('publish');
  assert.ok(build.indexOf('cp -R .github/cloud-build')<build.indexOf('bash .github/cloud-build/sync-upstream.sh'));
  assert.ok(build.includes("github.event_name != 'schedule' || needs.sync.outputs.duplicate == 'false'"));
  assert.ok(publish.includes("if: needs.verify.outputs.candidate_available == 'true'"));
  assert.equal(publish.split("if: steps.eligibility.outputs.candidate_available == 'true'").length,4);
  assert.doesNotMatch(publish,/^  push:|49944638201/m);
});
