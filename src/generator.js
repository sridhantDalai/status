import fs from 'node:fs/promises';
import path from 'node:path';
import moment from 'moment';
import { ACTIVITY_TYPES, buildConfig } from './config.js';
import { generateContributionPattern } from './randomizer.js';
import { mapActivitiesToRange, resolveDateRange } from './calendar.js';

/**
 * Computes summary statistics and actual tier distribution from generated cells.
 *
 * @param {Array<{ count: number, level: number, type: string }>} contributions
 */
export function summarizeContributions(contributions) {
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
 * Generates a full randomized GitHub contribution schedule for the resolved date range.
 *
 * @param {object} [overrides] - Optional overrides for seed, year, days, startDate, endDate, probabilities, etc.
 * @returns {object} Complete contribution schedule payload.
 */
export function generateContributionPlan(overrides = {}) {
  const config = buildConfig(overrides);
  const range = resolveDateRange({
    year: config.year,
    days: config.days,
    startDate: config.startDate,
    endDate: config.endDate,
    rollingWeeks: config.rollingWeeks,
    allowFuture: config.allowFuture,
  });

  const startM = moment.utc(range.startDate, 'YYYY-MM-DD', true);
  const endM = moment.utc(range.endDate, 'YYYY-MM-DD', true);
  const totalDays = endM.diff(startM, 'days') + 1;

  const pattern = generateContributionPattern(totalDays, config);
  const { metadata, monthLabels, contributions } = mapActivitiesToRange(
    range.startDate,
    range.endDate,
    pattern,
  );

  const summary = summarizeContributions(contributions);

  return {
    simulated: false,
    mode: 'git',
    rangeMode: range.mode,
    generatedAt: moment.utc().toISOString(),
    year: metadata.year,
    isLeapYear: metadata.isLeapYear,
    seed: config.seed,
    seedIsRandom: config.seedIsRandom,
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
 * Backwards-compatible alias for generating a contribution schedule.
 *
 * @param {object} [overrides]
 */
export function generateSimulatedCalendar(overrides = {}) {
  return generateContributionPlan(overrides);
}

/**
 * Persists contribution JSON asynchronously to disk.
 *
 * @param {object} data
 * @param {string} [outputPath]
 * @param {string} [baseDir]
 * @returns {Promise<string>} Resolved absolute path written.
 */
export async function saveContributionsJson(data, outputPath, baseDir = process.cwd()) {
  const config = buildConfig();
  const resolvedPath = path.resolve(baseDir, outputPath || config.paths.dataFile);
  await fs.mkdir(path.dirname(resolvedPath), { recursive: true });
  await fs.writeFile(resolvedPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  return resolvedPath;
}

/**
 * Loads contribution JSON asynchronously from disk.
 *
 * @param {string} [inputPath]
 * @param {string} [baseDir]
 * @returns {Promise<object>}
 */
export async function loadContributionsJson(inputPath, baseDir = process.cwd()) {
  const config = buildConfig();
  const resolvedPath = path.resolve(baseDir, inputPath || config.paths.dataFile);
  const raw = await fs.readFile(resolvedPath, 'utf8');
  return JSON.parse(raw);
}
