import fs from 'node:fs/promises';
import path from 'node:path';
import moment from 'moment';
import { ACTIVITY_TYPES, buildConfig } from './config.js';
import { generateContributionPattern } from './randomizer.js';
import { mapActivitiesToCalendar, getYearMetadata } from './calendar.js';

/**
 * Computes summary statistics and actual tier distribution from generated cells.
 *
 * @param {Array<{ count: number, level: number, type: string }>} contributions
 */
function summarizeContributions(contributions) {
  let totalContributions = 0;
  let activeDays = 0;
  let inactiveDays = 0;
  let currentActiveStreak = 0;
  let longestActiveStreak = 0;
  let currentInactiveStreak = 0;
  let longestInactiveStreak = 0;

  const typeCounts = Object.fromEntries(ACTIVITY_TYPES.map((type) => [type, 0]));

  for (const day of contributions) {
    totalContributions += day.count;
    typeCounts[day.type] = (typeCounts[day.type] || 0) + 1;

    if (day.count > 0) {
      activeDays += 1;
      currentActiveStreak += 1;
      longestActiveStreak = Math.max(longestActiveStreak, currentActiveStreak);
      currentInactiveStreak = 0;
    } else {
      inactiveDays += 1;
      currentInactiveStreak += 1;
      longestInactiveStreak = Math.max(longestInactiveStreak, currentInactiveStreak);
      currentActiveStreak = 0;
    }
  }

  const totalDays = contributions.length || 1;
  const distribution = {};
  for (const type of ACTIVITY_TYPES) {
    const days = typeCounts[type];
    distribution[type] = {
      days,
      percentage: Number(((days / totalDays) * 100).toFixed(2)),
    };
  }

  return {
    totalContributions,
    activeDays,
    inactiveDays,
    longestActiveStreak,
    longestInactiveStreak,
    distribution,
  };
}

/**
 * Generates a full simulated GitHub contribution dataset for previewing.
 * Does NOT interact with Git history or fabricate commits.
 *
 * @param {object} [overrides] - Optional overrides for seed, year, probabilities, etc.
 * @returns {object} Complete simulated calendar JSON payload.
 */
export function generateSimulatedCalendar(overrides = {}) {
  const config = buildConfig(overrides);
  const yearMeta = getYearMetadata(config.year);
  const pattern = generateContributionPattern(yearMeta.totalDays, config);
  const { metadata, monthLabels, contributions } = mapActivitiesToCalendar(
    config.year,
    pattern,
  );

  const summary = summarizeContributions(contributions);

  return {
    simulated: true,
    notice:
      'Simulated contribution preview data only. No historical commits or artificial Git activity are generated.',
    generatedAt: moment.utc().toISOString(),
    year: metadata.year,
    isLeapYear: metadata.isLeapYear,
    seed: config.seed,
    calendar: {
      startDate: metadata.startDate,
      endDate: metadata.endDate,
      startWeekday: metadata.startWeekday,
      totalDays: metadata.totalDays,
      totalWeeks: metadata.totalWeeks,
      monthLabels,
    },
    probabilities: config.probabilities,
    levels: config.levels,
    summary,
    contributions,
  };
}

/**
 * Persists simulated contribution JSON asynchronously to disk.
 *
 * @param {object} data
 * @param {string} [outputPath]
 * @returns {Promise<string>} Resolved absolute path written.
 */
export async function saveContributionsJson(data, outputPath) {
  const config = buildConfig();
  const resolvedPath = path.resolve(process.cwd(), outputPath || config.paths.dataFile);
  await fs.mkdir(path.dirname(resolvedPath), { recursive: true });
  await fs.writeFile(resolvedPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  return resolvedPath;
}

/**
 * Loads simulated contribution JSON asynchronously from disk.
 *
 * @param {string} [inputPath]
 * @returns {Promise<object>}
 */
export async function loadContributionsJson(inputPath) {
  const config = buildConfig();
  const resolvedPath = path.resolve(process.cwd(), inputPath || config.paths.dataFile);
  const raw = await fs.readFile(resolvedPath, 'utf8');
  return JSON.parse(raw);
}
