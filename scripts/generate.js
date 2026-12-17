import { ACTIVITY_TYPES } from '../src/config.js';
import { generateSimulatedCalendar, saveContributionsJson } from '../src/generator.js';

function parseCliArgs(argv) {
  const options = {};

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];

    if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--seed' || arg === '-s') {
      options.seed = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--seed=')) {
      options.seed = arg.slice('--seed='.length);
    } else if (arg === '--year' || arg === '-y') {
      options.year = Number(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith('--year=')) {
      options.year = Number(arg.slice('--year='.length));
    } else if (arg === '--out' || arg === '-o') {
      options.out = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--out=')) {
      options.out = arg.slice('--out='.length);
    }
  }

  return options;
}

function printHelp() {
  console.log(`
GitHub Contribution Calendar Simulator (Preview Data Only)

Usage:
  npm run generate [-- --seed <seed> --year <yyyy> --out <path>]

Options:
  --seed, -s   Deterministic seed string or number (overrides src/config.js)
  --year, -y   Calendar year to simulate (e.g. 2024, 2026)
  --out,  -o   Output JSON path (default: data/contributions.json)
  --help, -h   Show this help message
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

  const dataset = generateSimulatedCalendar(overrides);
  const savedPath = await saveContributionsJson(dataset, args.out);

  console.log('=== Simulated Contribution Calendar Generated ===');
  console.log(`Notice        : ${dataset.notice}`);
  console.log(`Output file   : ${savedPath}`);
  console.log(`Year          : ${dataset.year}${dataset.isLeapYear ? ' (Leap Year)' : ''}`);
  console.log(`Seed          : ${dataset.seed}`);
  console.log(`Grid layout   : ${dataset.calendar.totalWeeks} weeks (X) x 7 days (Y) = ${dataset.calendar.totalDays} days`);
  console.log(`Simulated sum : ${dataset.summary.totalContributions} total contributions`);
  console.log(`Active days   : ${dataset.summary.activeDays} | Inactive days: ${dataset.summary.inactiveDays}`);
  console.log(`Streaks       : max active ${dataset.summary.longestActiveStreak}d | max inactive ${dataset.summary.longestInactiveStreak}d`);
  console.log('\nTier breakdown (actual vs target):');

  for (const type of ACTIVITY_TYPES) {
    const info = dataset.summary.distribution[type];
    const targetPct = (dataset.probabilities[type] * 100).toFixed(1);
    console.log(
      `  - ${type.padEnd(10)} : ${String(info.days).padStart(3)} days (${info.percentage.toFixed(2)}% | target ${targetPct}%)`,
    );
  }
}

main().catch((err) => {
  console.error(`Error generating calendar data: ${err.message}`);
  process.exitCode = 1;
});
