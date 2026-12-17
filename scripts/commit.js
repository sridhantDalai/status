import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { commitGenuineChanges, pushChanges } from '../src/gitManager.js';

function parseArgs(argv) {
  const options = { push: false, remote: 'origin' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--message' || arg === '-m') {
      options.message = argv[i + 1];
      i += 1;
    } else if (arg === '--push' || arg === '-p') {
      options.push = true;
    } else if (arg === '--remote' || arg === '-r') {
      options.remote = argv[i + 1];
      i += 1;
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
    const answer = await rl.question('Proceed with pushing genuine commits? (y/N): ');
    return answer.trim().toLowerCase() === 'y' || answer.trim().toLowerCase() === 'yes';
  } finally {
    rl.close();
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.help) {
    console.log(`
Genuine Git Commit & Push Helper (current real timestamps only)

Usage:
  npm run commit -- -m "Describe your genuine change" [--push] [--remote origin]
`);
    return;
  }

  let message = args.message;
  if (!message) {
    const rl = readline.createInterface({ input, output });
    try {
      message = await rl.question('Commit message for genuine changes: ');
    } finally {
      rl.close();
    }
  }

  const commitResult = await commitGenuineChanges({
    repoPath: process.cwd(),
    message,
  });

  console.log(`Committed genuine changes on branch "${commitResult.branch}" (${commitResult.commitHash}).`);

  if (args.push) {
    const pushResult = await pushChanges({
      repoPath: process.cwd(),
      remote: args.remote,
      confirm: askPushConfirmation,
    });

    if (pushResult.pushed) {
      console.log(`Successfully pushed "${pushResult.branch}" to ${pushResult.remote}.`);
    } else {
      console.log(pushResult.reason);
    }
  }
}

main().catch((err) => {
  console.error(`Git operation failed: ${err.message}`);
  process.exitCode = 1;
});
