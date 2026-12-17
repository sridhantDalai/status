/**
 * Central configuration for the GitHub contribution calendar simulator.
 *
 * IMPORTANT: Values produced from these settings are for simulated preview
 * visualization only and are never written as fabricated Git commits.
 */

export const ACTIVITY_TYPES = Object.freeze([
  'inactive',
  'low',
  'medium',
  'high',
  'very-high',
]);

export const DEFAULT_CONFIG = {
  // Seed used by the deterministic PRNG. Change this value (or pass --seed)
  // to generate a completely different, reproducible calendar pattern.
  seed: 'github-status-2026',

  // Target calendar year to simulate (supports 365-day and leap 366-day years).
  year: 2026,

  // Probability (0..1) of a day having zero simulated contributions.
  inactiveProbability: 0.30,

  // Target probabilities (0..1) for active tiers.
  // Together with inactiveProbability these default to 1.00 (100%).
  activityProbabilities: {
    low: 0.30,
    medium: 0.22,
    high: 0.14,
    'very-high': 0.04,
  },

  // Controls organic clustering and multi-day inactive gaps while keeping the
  // overall year distribution aligned with the configured target probabilities.
  patternDynamics: {
    // Portion of inactive days grouped into multi-day zero-activity periods.
    inactivePeriodShare: 0.35,
    inactivePeriodLength: { min: 2, max: 5 },

    // Portion of medium and high activity grouped into occasional clusters.
    mediumClusterShare: 0.32,
    highClusterShare: 0.32,
    clusterLength: { min: 2, max: 4 },
  },

  // Simulation count bounds, intensity level (0-4), and GitHub color palette.
  levels: {
    inactive: {
      level: 0,
      type: 'inactive',
      label: 'Inactive',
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
      maxCount: 2,
      color: '#9be9a8',
      darkColor: '#0e4429',
    },
    medium: {
      level: 2,
      type: 'medium',
      label: 'Medium',
      minCount: 3,
      maxCount: 5,
      color: '#40c463',
      darkColor: '#006d32',
    },
    high: {
      level: 3,
      type: 'high',
      label: 'High',
      minCount: 6,
      maxCount: 9,
      color: '#30a14e',
      darkColor: '#26a641',
    },
    'very-high': {
      level: 4,
      type: 'very-high',
      label: 'Very high',
      minCount: 10,
      maxCount: 12,
      color: '#216e39',
      darkColor: '#39d353',
    },
  },

  // Output and preview paths relative to the repository root.
  paths: {
    dataFile: 'data/contributions.json',
    previewDir: 'preview',
  },

  // Local HTTP preview server settings.
  preview: {
    host: '127.0.0.1',
    port: 4173,
  },
};

/**
 * Merges user overrides with DEFAULT_CONFIG, validates fields, and normalizes
 * activity probabilities so they sum cleanly to 1.0.
 *
 * @param {object} [overrides]
 * @returns {object} Normalized configuration object.
 */
export function buildConfig(overrides = {}) {
  const year = overrides.year !== undefined ? Number(overrides.year) : DEFAULT_CONFIG.year;
  if (!Number.isInteger(year) || year < 1970 || year > 2100) {
    throw new RangeError(`Invalid calendar year "${overrides.year}". Expected an integer between 1970 and 2100.`);
  }

  const seed =
    overrides.seed !== undefined && overrides.seed !== null && String(overrides.seed).length > 0
      ? String(overrides.seed)
      : DEFAULT_CONFIG.seed;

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

  // Deep-clone level metadata and validate min/max count ranges.
  const levels = {};
  for (const type of ACTIVITY_TYPES) {
    const mergedLevel = {
      ...DEFAULT_CONFIG.levels[type],
      ...(overrides.levels?.[type] || {}),
    };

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
    year,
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
