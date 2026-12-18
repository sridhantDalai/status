import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { generateContributionPlan } from '../src/generator.js';
import {
  applyContributionCommits,
  commitWorkingChanges,
  getRepoStatus,
  pushChanges,
} from '../src/gitManager.js';

function parseArgs(argv) {
  const options = {
    push: true,
    yes: false,
    append: false,
    remote: 'origin',
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--no-push') options.push = false;
    else if (arg === '--yes' || arg === '-y') options.yes = true;
    else if (arg === '--append' || arg === '-a') options.append = true;
    else if (arg === '--seed' || arg === '-s') options.seed = argv[++i];
    else if (arg === '--year') options.year = Number(argv[++i]);
    else if (arg === '--days' || arg === '-d') options.days = Number(argv[++i]);
    else if (arg === '--scale') options.scale = Number(argv[++i]);
    else if (arg === '--message' || arg === '-m') options.message = argv[++i];
    else if (arg === '--remote' || arg === '-r') options.remote = argv[++i];
    else if (arg === '--help' || arg === '-h') options.help = true;
  }

  return options;
}

async function confirmPush(details) {
  const rl = readline.createInterface({ input, output });
  try {
    console.log(`\nReady to push "${details.branch}" to ${details.remote} (${details.remoteUrl}).`);
    const answer = await rl.question('Push now? (Y/n): ');
    const normalized = answer.trim().toLowerCase();
    return normalized === '' || normalized === 'y' || normalized === 'yes';
  } finally {
    rl.close();
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(`
One-Command Sync: Commit -> Generate Randomized Graph -> Push

Usage:
  npm run sync [-- [--yes] [--append] [--no-push] [--seed <seed>] [--year <yyyy>]]
`);
    return;
  }

  const repoPath = process.cwd();
  const status = await getRepoStatus(repoPath);
  if (!status.isRepo) {
    throw new Error(status.message || 'Not inside a Git repository.');
  }

  if (!status.workingTree.isClean) {
    const commitRes = await commitWorkingChanges({
      repoPath,
      message: args.message || 'chore: sync repository changes',
      skipHook: true,
    });
    if (commitRes.committed) {
      console.log(`Committed pending changes (${commitRes.commitHash.slice(0, 7)}).`);
    }
  }

  const overrides = {};
  if (args.seed !== undefined) overrides.seed = args.seed;
  if (args.year !== undefined) overrides.year = args.year;
  if (args.days !== undefined) overrides.days = args.days;
  if (args.scale !== undefined) overrides.scale = args.scale;

  const plan = generateContributionPlan(overrides);
  const genRes = await applyContributionCommits({
    repoPath,
    plan,
    mode: args.append ? 'append' : 'fill',
  });

  if (genRes.commitsCreated > 0) {
    console.log(
      `Generated ${genRes.commitsCreated} randomized commits across ${genRes.activeDaysApplied} active days (${genRes.inactiveDaysSkipped} skipped).`,
    );
  } else {
    console.log('Calendar dates up to today are already populated.');
  }

  if (args.push) {
    const pushRes = await pushChanges({
      repoPath,
      remote: args.remote,
      confirm: args.yes ? true : confirmPush,
    });
    if (pushRes.pushed) {
      console.log(`Pushed "${pushRes.branch}" to ${pushRes.remote}.`);
    } else {
      console.log(pushRes.reason);
    }
  }
}

main().catch((err) => {
  console.error(`Sync failed: ${err.message}`);
  process.exitCode = 1;
});
