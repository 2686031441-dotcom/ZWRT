import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { Github, OWNER_MARKER, validateRun } from './safe-release.mjs';
import { updateImageName } from './build-config.mjs';

// Check only the Star OTA channel. A snapshot branch can advance even when a build fails.
export async function alreadyPublished(api, source) {
  if (!/^[a-f0-9]{40}$/.test(source)) throw Error('Invalid frozen master SHA');
  const r = await api.request('GET', '/releases/latest');
  if (!r || r.draft || r.prerelease || !r.published_at || !r.body?.startsWith(OWNER_MARKER) ||
      !/^sr1010-max-next-[1-9]\d*-[1-9]\d*$/.test(r.tag_name) || !Array.isArray(r.assets)) return false;
  const valid = a => a.state === 'uploaded' && Number.isSafeInteger(a.size) && a.size > 0 &&
    /^sha256:[a-f0-9]{64}$/.test(a.digest);
  const images = r.assets.filter(a => /-r\d+(?:\+\d+)?-[0-9a-f]+\.bin$/.test(a.name));
  const manifests = r.assets.filter(a => a.name === 'update-manifest.json');
  if (images.length !== 1 || manifests.length !== 1 || !valid(images[0]) || !valid(manifests[0])) return false;
  const image = images[0], manifest = manifests[0];
  const revision = image.name.match(/-(r\d+(?:\+\d+)?-[0-9a-f]{7,40})\.bin$/)?.[1];
  if (!revision || !source.startsWith(revision.split('-')[1]) || updateImageName(revision,source) !== image.name) return false;
  // Reconstruct the exact bytes published by build-config.mjs, including the full upstream SHA.
  const expected = JSON.stringify({repository:api.repo,branch:'master',revision,source_commit:source,
    image:image.name,sha256:image.digest.slice(7),bytes:image.size},null,2)+'\n';
  return manifest.size === Buffer.byteLength(expected) &&
    manifest.digest === 'sha256:' + createHash('sha256').update(expected).digest('hex');
}

export async function hasCandidate(api, id) {
  if (!/^[1-9]\d*$/.test(id)) throw Error('Invalid source run ID');
  const path = '/actions/runs/' + id;
  const run = await api.request('GET', path);
  validateRun(run, api.repo, id);
  if (run.event !== 'schedule') return true;
  const {jobs} = await api.request('GET', path + '/jobs?per_page=100');
  const builds = jobs.filter(j => j.name === 'Build official SR1010 Max firmware');
  if (builds.length !== 1) throw Error('Ambiguous SR1010 build job');
  if (builds[0].conclusion === 'success') return true;
  if (builds[0].conclusion === 'skipped' && jobs.some(j =>
      j.name === 'Sync upstream and freeze source revision' && j.conclusion === 'success')) return false;
  throw Error('Unexpected scheduled build state');
}

async function main() {
  const {GITHUB_EVENT_NAME:event,GITHUB_REPOSITORY:repo,GITHUB_OUTPUT:out,
    GITHUB_STEP_SUMMARY:summary,GH_TOKEN:token,SOURCE_SHA:source,SOURCE_RUN_ID:id} = process.env;
  if (!token) throw Error('Missing GitHub read token');
  const api = new Github(repo,token);
  if (process.argv[2] === 'eligibility') {
    const ok = await hasCandidate(api,id);
    fs.appendFileSync(out,'candidate_available='+ok+'\n');
    if (!ok) fs.appendFileSync(summary,'Scheduled SR1010 build skipped. No release changes.\n');
    return;
  }
  if (event !== 'schedule') throw Error('Expected scheduled build');
  const duplicate = await alreadyPublished(api,source);
  fs.appendFileSync(out,'duplicate='+duplicate+'\n');
  const message = 'SR1010 Max master '+source+(duplicate?' is already published. Skipping build.':' needs a build.');
  fs.appendFileSync(summary,message+'\n');
  console.log(message);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(e=>{console.error(e.message);process.exitCode=1;});
