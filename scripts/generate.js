import { ACTIVITY_TYPES } from '../src/config.js';
import { generateContributionPlan, saveContributionsJson } from '../src/generator.js';
import { applyContributionCommits, getRepoStatus } from '../src/gitManager.js';

function parseCliArgs(argv) {
  const options = {};

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];

    if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--seed' || arg === '-s') {
      options.seed = argv[++i];
    } else if (arg.startsWith('--seed=')) {
      options.seed = arg.slice('--seed='.length);
    } else if (arg === '--year' || arg === '-y') {
      options.year = Number(argv[++i]);
    } else if (arg.startsWith('--year=')) {
      options.year = Number(arg.slice('--year='.length));
    } else if (arg === '--days' || arg === '-d') {
      options.days = Number(argv[++i]);
    } else if (arg.startsWith('--days=')) {
      options.days = Number(arg.slice('--days='.length));
    } else if (arg === '--from') {
      options.startDate = argv[++i];
    } else if (arg.startsWith('--from=')) {
      options.startDate = arg.slice('--from='.length);
    } else if (arg === '--to') {
      options.endDate = argv[++i];
    } else if (arg.startsWith('--to=')) {
      options.endDate = arg.slice('--to='.length);
    } else if (arg === '--inactive') {
      options.inactiveProbability = Number(argv[++i]);
    } else if (arg.startsWith('--inactive=')) {
      options.inactiveProbability = Number(arg.slice('--inactive='.length));
    } else if (arg === '--scale') {
      options.scale = Number(argv[++i]);
    } else if (arg.startsWith('--scale=')) {
      options.scale = Number(arg.slice('--scale='.length));
    } else if (arg === '--out' || arg === '-o') {
      options.out = argv[++i];
    } else if (arg.startsWith('--out=')) {
      options.out = arg.slice('--out='.length);
    } else if (arg === '--append' || arg === '-a') {
      options.append = true;
    } else if (arg === '--auto') {
      options.auto = true;
    } else if (arg === '--preview-only') {
      options.previewOnly = true;
    } else if (arg === '--allow-future') {
      options.allowFuture = true;
    }
  }

  return options;
}

function printHelp() {
  console.log(`
Randomized GitHub Contribution Generator

Usage:
  npm run generate [-- options]

Options:
  --seed, -s <seed>      Use deterministic seed (omit for fresh random pattern)
  --year, -y <yyyy>      Target a specific calendar year (capped at today unless --allow-future)
  --days, -d <N>         Target the last N days ending today (default: rolling 52 weeks)
  --from <YYYY-MM-DD>    Custom start date
  --to <YYYY-MM-DD>      Custom end date
  --inactive <0..1>      Probability of skipping a day with 0 commits (default: 0.30)
  --scale <multiplier>   Multiply active commit counts (default: 1; e.g. 2 for darker greens)
  --append, -a           Add randomized commits even on dates already generated
  --preview-only         Only write data/contributions.json without creating Git commits
  --allow-future         Allow dates after today
  --out, -o <path>       Custom JSON output path (used with --preview-only)
  --auto                 Hook mode: silently fill only ungenerated dates up to today
  --help, -h             Show this help message
`);
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }

  const overrides = {};
  if (args.seed !== undefined) overrides.seed = args.seed;
  if (args.year !== undefined) overrides.year = args.year;
  if (args.days !== undefined) overrides.days = args.days;
  if (args.startDate !== undefined) overrides.startDate = args.startDate;
  if (args.endDate !== undefined) overrides.endDate = args.endDate;
  if (args.inactiveProbability !== undefined) {
    overrides.inactiveProbability = args.inactiveProbability;
  }
  if (args.scale !== undefined) overrides.scale = args.scale;
  if (args.allowFuture) overrides.allowFuture = true;

  if (args.auto) {
    const repoStatus = await getRepoStatus(process.cwd());
    if (!repoStatus.isRepo || repoStatus.isDetachedHead || repoStatus.inProgressOp || !repoStatus.identity?.valid) {
      return;
    }
  }

  const plan = generateContributionPlan(overrides);

  if (args.previewOnly) {
    const previewData = { ...plan, simulated: true, mode: 'preview' };
    const savedPath = await saveContributionsJson(previewData, args.out);
    console.log(`Preview JSON written to ${savedPath} (no Git commits created).`);
    return;
  }

  const result = await applyContributionCommits({
    repoPath: process.cwd(),
    plan,
    mode: args.append ? 'append' : 'fill',
    allowFuture: Boolean(args.allowFuture),
  });

  if (args.auto) {
    if (result.commitsCreated > 0) {
      console.log(
        `[status-gen] Added ${result.commitsCreated} randomized commits across ${result.activeDaysApplied} days (${result.inactiveDaysSkipped} skipped) on branch "${result.branch}".`,
      );
    }
    return;
  }

  console.log('=== Randomized GitHub Contributions Generated ===');
  console.log(`Range         : ${plan.calendar.startDate} .. ${plan.calendar.endDate} (${plan.calendar.totalDays} days)`);
  console.log(`Seed          : ${plan.seed}${plan.seedIsRandom ? ' (random)' : ' (explicit)'}`);
  console.log(`Branch        : ${result.branch}`);
  console.log(`Commits added : ${result.commitsCreated}`);
  console.log(`Days active   : ${result.activeDaysApplied} | Skipped (0): ${result.inactiveDaysSkipped} | Already covered: ${result.skippedExistingDays}`);

  if (result.commitsCreated === 0 && result.alreadyUpToDate) {
    console.log('\nAll dates in this range already have generated status history.');
    console.log('Pass "--append" to layer additional randomized commits onto existing dates.');
  } else {
    console.log('\nPlanned tier breakdown across range:');
    for (const type of ACTIVITY_TYPES) {
      const info = plan.summary.distribution[type];
      const targetPct = (plan.probabilities[type] * 100).toFixed(1);
      console.log(
        `  - ${type.padEnd(10)} : ${String(info.days).padStart(3)} days (${info.percentage.toFixed(2)}% | target ${targetPct}%)`,
      );
    }
    console.log('\nNext step: run "git push" (or "npm run commit -- --push") to update your GitHub profile graph.');
  }
}

main().catch((err) => {
  console.error(`Error generating contributions: ${err.message}`);
  process.exitCode = 1;
});
