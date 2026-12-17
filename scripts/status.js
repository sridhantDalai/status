import { getRepoStatus } from '../src/gitManager.js';
import { loadContributionsJson } from '../src/generator.js';

async function main() {
  const status = await getRepoStatus(process.cwd());

  console.log('=== Git Repository Status ===');

  if (status.error) {
    console.error(`Error: ${status.error}`);
    process.exitCode = 1;
    return;
  }

  console.log(`Directory     : ${status.repoPath}`);
  console.log(
    `Git identity  : ${
      status.identity.valid
        ? `${status.identity.name} <${status.identity.email}> (verified)`
        : `Incomplete (missing: ${status.identity.missing.join(', ')})`
    }`,
  );

  if (!status.isRepo) {
    console.log(`Repository    : Not initialized (${status.message})`);
  } else {
    console.log(`Repo root     : ${status.rootDir}`);
    console.log(`Branch        : ${status.branch}${status.tracking ? ` -> ${status.tracking}` : ''}`);

    if (status.remotes.length === 0) {
      console.log('Remotes       : None configured (e.g. git remote add origin https://github.com/sridhantDalai/status.git)');
    } else {
      console.log('Remotes       :');
      for (const remote of status.remotes) {
        console.log(`  - ${remote.name}: ${remote.pushUrl || remote.fetchUrl}`);
      }
    }

    if (status.hasCommits && status.latestCommit) {
      console.log(
        `Latest commit : ${status.latestCommit.hash.slice(0, 7)} "${status.latestCommit.message}" (${status.latestCommit.date})`,
      );
    } else {
      console.log('Latest commit : No commits yet');
    }

    const wt = status.workingTree;
    console.log(`Working tree  : ${wt.isClean ? 'Clean' : 'Has uncommitted changes'}`);
    if (!wt.isClean) {
      if (wt.staged.length) console.log(`  Staged      : ${wt.staged.join(', ')}`);
      if (wt.modified.length) console.log(`  Modified    : ${wt.modified.join(', ')}`);
      if (wt.notAdded.length) console.log(`  Untracked   : ${wt.notAdded.join(', ')}`);
      if (wt.deleted.length) console.log(`  Deleted     : ${wt.deleted.join(', ')}`);
      if (wt.conflicted.length) console.log(`  Conflicted  : ${wt.conflicted.join(', ')}`);
    }
  }

  console.log('\n=== Simulated Preview Data ===');
  try {
    const sim = await loadContributionsJson();
    console.log(`Status        : Present (simulated=${Boolean(sim.simulated)})`);
    console.log(`Year / Seed   : ${sim.year} / "${sim.seed}"`);
    console.log(`Simulated sum : ${sim.summary.totalContributions} across ${sim.summary.activeDays} active days`);
  } catch (err) {
    if (err.code === 'ENOENT') {
      console.log('Status        : Not generated yet. Run "npm run generate" to create data/contributions.json.');
    } else {
      console.log(`Status        : Unable to read data/contributions.json (${err.message})`);
    }
  }
}

main().catch((err) => {
  console.error(`Status check failed: ${err.message}`);
  process.exitCode = 1;
});
