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
    push: false,
    yes: false,
    remote: 'origin',
    generate: true,
    append: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--message' || arg === '-m') {
      options.message = argv[++i];
    } else if (arg === '--push' || arg === '-p') {
      options.push = true;
    } else if (arg === '--yes' || arg === '-y') {
      options.yes = true;
    } else if (arg === '--remote' || arg === '-r') {
      options.remote = argv[++i];
    } else if (arg === '--no-generate') {
      options.generate = false;
    } else if (arg === '--append' || arg === '-a') {
      options.append = true;
    } else if (arg === '--seed' || arg === '-s') {
      options.seed = argv[++i];
    } else if (arg === '--year') {
      options.year = Number(argv[++i]);
    } else if (arg === '--days' || arg === '-d') {
      options.days = Number(argv[++i]);
    } else if (arg === '--scale') {
      options.scale = Number(argv[++i]);
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    }
  }

  return options;
}

async function askPushConfirmation(details) {
  const rl = readline.createInterface({ input, output });
  try {
    console.log('\nPush confirmation required:');
    console.log(`  Remote : ${details.remote} (${details.remoteUrl})`);
    console.log(`  Branch : ${details.branch}`);
    if (details.latestCommit) {
      console.log(`  Commit : ${details.latestCommit.hash.slice(0, 7)} "${details.latestCommit.message}"`);
    }
    const answer = await rl.question('Proceed with pushing commits to GitHub? (y/N): ');
    return answer.trim().toLowerCase() === 'y' || answer.trim().toLowerCase() === 'yes';
  } finally {
    rl.close();
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.help) {
    console.log(`
Commit, Populate Randomized GitHub Status, & Push Helper

Usage:
  npm run commit -- [-m "Commit message"] [--push] [--yes] [--append] [--no-generate]

Options:
  -m, --message <msg>   Commit message for pending working-tree changes
  -p, --push            Push commits to remote after committing
  -y, --yes             Skip interactive push confirmation prompt
  -a, --append          Layer new randomized commits even on already generated dates
  --no-generate         Do not auto-generate randomized calendar commits
  -s, --seed <seed>     Deterministic PRNG seed (default: random)
  --year <yyyy>         Specific calendar year
  -d, --days <N>        Rolling N days ending today
  -r, --remote <name>   Target Git remote (default: origin)
  -h, --help            Show help
`);
    return;
  }

  const repoPath = process.cwd();
  const initialStatus = await getRepoStatus(repoPath);
  if (!initialStatus.isRepo) {
    throw new Error(initialStatus.message || 'Target directory is not a Git repository.');
  }

  if (!initialStatus.workingTree.isClean) {
    let message = args.message;
    if (!message) {
      if (args.yes) {
        message = 'chore: update status repository';
      } else {
        const rl = readline.createInterface({ input, output });
        try {
          message = await rl.question('Commit message for working changes: ');
        } finally {
          rl.close();
        }
      }
    }

    const commitRes = await commitWorkingChanges({
      repoPath,
      message,
      skipHook: true,
    });

    if (commitRes.committed) {
      console.log(`Committed working changes on "${commitRes.branch}" (${commitRes.commitHash.slice(0, 7)}).`);
    }
  } else {
    console.log('Working tree is clean; checking randomized contribution commits...');
  }

  if (args.generate) {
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
      console.log('Randomized calendar history is already populated up to today.');
    }
  }

  if (args.push) {
    const pushResult = await pushChanges({
      repoPath,
      remote: args.remote,
      confirm: args.yes ? true : askPushConfirmation,
    });

    if (pushResult.pushed) {
      console.log(`Successfully pushed "${pushResult.branch}" to ${pushResult.remote} (${pushResult.remoteUrl}).`);
    } else {
      console.log(pushResult.reason);
    }
  }
}

main().catch((err) => {
  console.error(`Git operation failed: ${err.message}`);
  process.exitCode = 1;
});
