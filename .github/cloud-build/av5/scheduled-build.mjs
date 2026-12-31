import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { Github } from '../safe-release.mjs';
import { makePlan, PROFILE } from './build-config.mjs';
import { decodeChannel, OWNER_MARKER } from './publish.mjs';

// Compare with the live promoted release, even when a scheduled run waited
// behind another build and its workflow checkout has an older channel file.
export async function alreadyPublished(api, source, plan = makePlan()) {
  if (!/^[0-9a-f]{40}$/.test(source)) throw Error('Invalid frozen source SHA');
  const channel = decodeChannel(await api.request('GET', '/contents/' + PROFILE.channel_path + '?ref=next'), api.repo)?.data;
  if (!channel || channel.av5.source_commit !== source ||
      channel.av5.config_revision !== plan.config_revision ||
      channel.av5.config_digest !== plan.config_digest) return false;

  const release = await api.request('GET', '/releases/' + channel.id);
  const image = channel.assets[0];
  return !!release && release.id === channel.id && release.tag_name === channel.tag_name &&
    !release.draft && !release.prerelease && !!release.published_at &&
    release.body?.startsWith(OWNER_MARKER) === true &&
    release.assets.some(a => a.state === 'uploaded' && a.name === image.name &&
      a.digest === image.digest && a.size === image.size && a.size > 0);
}

async function main() {
  const { GITHUB_EVENT_NAME, GITHUB_REPOSITORY, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY, GH_TOKEN, SOURCE_SHA } = process.env;
  if (GITHUB_EVENT_NAME !== 'schedule' || !GH_TOKEN) throw Error('Expected scheduled AV5 check with read access');
  const duplicate = await alreadyPublished(new Github(GITHUB_REPOSITORY, GH_TOKEN), SOURCE_SHA);
  const note = 'AV5 ' + PROFILE.upstream_branch + ' ' + SOURCE_SHA + (duplicate
    ? ' is already published with this firmware configuration. Skipping compilation.'
    : ' needs a build. Continuing with the frozen source.');
  fs.appendFileSync(GITHUB_OUTPUT, 'duplicate=' + duplicate + '\n');
  fs.appendFileSync(GITHUB_STEP_SUMMARY, note + '\n');
  console.log(note);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
