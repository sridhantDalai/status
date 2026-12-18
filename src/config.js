import crypto from 'node:crypto';

/**
 * Central configuration for the randomized GitHub contribution graph generator.
 */

export const ACTIVITY_TYPES = Object.freeze([
  'inactive',
  'low',
  'medium',
  'high',
  'very-high',
]);

export const DEFAULT_CONFIG = {
  // When null/omitted, a fresh cryptographically random seed is chosen on every run.
  // Pass --seed <value> for a deterministic, reproducible pattern.
  seed: null,

  // Default rolling window matches GitHub's profile graph (52 full weeks back from
  // the current week's Sunday through today, ~365-371 days).
  rollingWeeks: 52,

  // Optional calendar year override (e.g., 2026) when explicitly requested.
  year: null,

  // Whether to allow commits dated after today (disabled by default because
  // GitHub does not display future-dated commits on the contribution graph).
  allowFuture: false,

  // Probability (0..1) of skipping a day completely (0 commits, blank square).
  inactiveProbability: 0.30,

  // Target probabilities (0..1) for active green intensity tiers.
  // Together with inactiveProbability these sum to 1.00 (100%).
  // Commit counts are tuned so a full 52-week year totals ~750-850 commits,
  // staying safely below GitHub's 1,000-commit per-push indexing cap.
  activityProbabilities: {
    low: 0.24,
    medium: 0.22,
    high: 0.14,
    'very-high': 0.10,
  },

  // Light organic variation so occasional short streaks and multi-day gaps occur
  // naturally while keeping the graph looking completely randomized.
  patternDynamics: {
    inactivePeriodShare: 0.18,
    inactivePeriodLength: { min: 2, max: 3 },
    mediumClusterShare: 0.15,
    highClusterShare: 0.15,
    clusterLength: { min: 2, max: 3 },
  },

  // Commit count multiplier (default 1 keeps a full 52-week year ~750-850 commits).
  // Increase (e.g. 2 or 3) if your GitHub profile already has high-commit days (>15).
  scale: 1,

  // Commit count bounds, intensity levels (0-4), and GitHub light/dark palette.
  levels: {
    inactive: {
      level: 0,
      type: 'inactive',
      label: 'Inactive (Skipped)',
      minCount: 0,
      maxCount: 0,
      color: '#ebedf0',
      darkColor: '#161b22',
    },
    low: {
      level: 1,
      type: 'low',
      label: 'Low',
      minCount: 1,
      maxCount: 1,
      color: '#9be9a8',
      darkColor: '#0e4429',
    },
    medium: {
      level: 2,
      type: 'medium',
      label: 'Medium',
      minCount: 2,
      maxCount: 3,
      color: '#40c463',
      darkColor: '#006d32',
    },
    high: {
      level: 3,
      type: 'high',
      label: 'High',
      minCount: 4,
      maxCount: 5,
      color: '#30a14e',
      darkColor: '#26a641',
    },
    'very-high': {
      level: 4,
      type: 'very-high',
      label: 'Very high',
      minCount: 6,
      maxCount: 8,
      color: '#216e39',
      darkColor: '#39d353',
    },
  },

  // Tag appended to generated commit messages so fill mode can identify them.
  commitTag: '[status-gen]',

  // Output and preview paths relative to the repository root.
  paths: {
    dataFile: 'data/contributions.json',
    heartbeatFile: 'data/heartbeat.txt',
    previewDir: 'preview',
  },

  // Local HTTP preview server settings.
  preview: {
    host: '127.0.0.1',
    port: 4173,
  },
};

/**
 * Generates a fresh random seed string for non-deterministic runs.
 *
 * @returns {string}
 */
export function generateRandomSeed() {
  return `rand-${crypto.randomBytes(6).toString('hex')}`;
}

/**
 * Merges user overrides with DEFAULT_CONFIG, validates fields, and normalizes
 * activity probabilities so they sum cleanly to 1.0.
 *
 * @param {object} [overrides]
 * @returns {object} Normalized configuration object.
 */
export function buildConfig(overrides = {}) {
  let year = null;
  if (overrides.year !== undefined && overrides.year !== null) {
    year = Number(overrides.year);
    if (!Number.isInteger(year) || year < 1970 || year > 2100) {
      throw new RangeError(
        `Invalid calendar year "${overrides.year}". Expected an integer between 1970 and 2100.`,
      );
    }
  }

  let days = null;
  if (overrides.days !== undefined && overrides.days !== null) {
    days = Number(overrides.days);
    if (!Number.isInteger(days) || days < 1 || days > 3660) {
      throw new RangeError(
        `Invalid days "${overrides.days}". Expected an integer between 1 and 3660.`,
      );
    }
  }

  const rollingWeeks =
    overrides.rollingWeeks !== undefined ? Number(overrides.rollingWeeks) : DEFAULT_CONFIG.rollingWeeks;
  if (!Number.isInteger(rollingWeeks) || rollingWeeks < 1 || rollingWeeks > 260) {
    throw new RangeError(`Invalid rollingWeeks "${overrides.rollingWeeks}".`);
  }

  const hasExplicitSeed =
    overrides.seed !== undefined && overrides.seed !== null && String(overrides.seed).length > 0;
  const seed = hasExplicitSeed ? String(overrides.seed) : generateRandomSeed();

  const inactiveProb =
    overrides.inactiveProbability !== undefined
      ? Number(overrides.inactiveProbability)
      : DEFAULT_CONFIG.inactiveProbability;

  const activityProbsInput = {
    ...DEFAULT_CONFIG.activityProbabilities,
    ...(overrides.activityProbabilities || {}),
  };

  const rawWeights = {
    inactive: inactiveProb,
    low: Number(activityProbsInput.low),
    medium: Number(activityProbsInput.medium),
    high: Number(activityProbsInput.high),
    'very-high': Number(activityProbsInput['very-high']),
  };

  for (const type of ACTIVITY_TYPES) {
    const val = rawWeights[type];
    if (!Number.isFinite(val) || val < 0) {
      throw new RangeError(`Probability for "${type}" must be a non-negative finite number, got "${val}".`);
    }
  }

  const totalWeight = ACTIVITY_TYPES.reduce((sum, type) => sum + rawWeights[type], 0);
  if (totalWeight <= 0) {
    throw new RangeError('At least one activity probability must be greater than zero.');
  }

  const normalizedProbabilities = {};
  for (const type of ACTIVITY_TYPES) {
    normalizedProbabilities[type] = rawWeights[type] / totalWeight;
  }

  const scale =
    overrides.scale !== undefined && overrides.scale !== null ? Number(overrides.scale) : DEFAULT_CONFIG.scale;
  if (!Number.isFinite(scale) || scale <= 0 || scale > 20) {
    throw new RangeError(`Invalid scale "${overrides.scale}". Expected a number between 0 and 20 (exclusive of 0).`);
  }

  const levels = {};
  for (const type of ACTIVITY_TYPES) {
    const baseLevel = DEFAULT_CONFIG.levels[type];
    const overrideLevel = overrides.levels?.[type] || {};
    const mergedLevel = {
      ...baseLevel,
      ...overrideLevel,
    };

    if (type !== 'inactive' && scale !== 1 && overrideLevel.minCount === undefined && overrideLevel.maxCount === undefined) {
      mergedLevel.minCount = Math.max(1, Math.round(baseLevel.minCount * scale));
      mergedLevel.maxCount = Math.max(mergedLevel.minCount, Math.round(baseLevel.maxCount * scale));
    }

    if (
      !Number.isInteger(mergedLevel.minCount) ||
      !Number.isInteger(mergedLevel.maxCount) ||
      mergedLevel.minCount < 0 ||
      mergedLevel.maxCount < mergedLevel.minCount
    ) {
      throw new RangeError(
        `Invalid count range [${mergedLevel.minCount}, ${mergedLevel.maxCount}] for level "${type}".`,
      );
    }

    levels[type] = mergedLevel;
  }

  return {
    seed,
    seedIsRandom: !hasExplicitSeed,
    scale,
    rollingWeeks,
    year,
    days,
    startDate: overrides.startDate || null,
    endDate: overrides.endDate || null,
    allowFuture: Boolean(overrides.allowFuture),
    inactiveProbability: normalizedProbabilities.inactive,
    activityProbabilities: {
      low: normalizedProbabilities.low,
      medium: normalizedProbabilities.medium,
      high: normalizedProbabilities.high,
      'very-high': normalizedProbabilities['very-high'],
    },
    probabilities: normalizedProbabilities,
    patternDynamics: {
      ...DEFAULT_CONFIG.patternDynamics,
      ...(overrides.patternDynamics || {}),
      inactivePeriodLength: {
        ...DEFAULT_CONFIG.patternDynamics.inactivePeriodLength,
        ...(overrides.patternDynamics?.inactivePeriodLength || {}),
      },
      clusterLength: {
        ...DEFAULT_CONFIG.patternDynamics.clusterLength,
        ...(overrides.patternDynamics?.clusterLength || {}),
      },
    },
    levels,
    commitTag: overrides.commitTag || DEFAULT_CONFIG.commitTag,
    paths: {
      ...DEFAULT_CONFIG.paths,
      ...(overrides.paths || {}),
    },
    preview: {
      ...DEFAULT_CONFIG.preview,
      ...(overrides.preview || {}),
    },
  };
}

export default DEFAULT_CONFIG;
