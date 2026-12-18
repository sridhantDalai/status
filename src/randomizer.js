import { ACTIVITY_TYPES } from './config.js';

/**
 * Generates a 32-bit seed hash function from an arbitrary seed string (xmur3).
 * Ensures small changes in the seed string produce completely unrelated PRNG streams.
 *
 * @param {string|number} seed
 * @returns {() => number}
 */
function xmur3(seed) {
  const text = String(seed);
  let h = 1779033703 ^ text.length;

  for (let i = 0; i < text.length; i += 1) {
    h = Math.imul(h ^ text.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }

  return function nextHash() {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return h >>> 0;
  };
}

/**
 * Creates a deterministic Mulberry32 PRNG returning floats in [0, 1).
 *
 * @param {string|number} seed
 * @returns {() => number}
 */
export function createSeededRng(seed) {
  const seedGen = xmur3(seed);
  let state = seedGen();

  return function nextRandom() {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Returns a deterministic integer in [min, max] inclusive.
 *
 * @param {() => number} rng
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
export function randomInt(rng, min, max) {
  if (min >= max) return min;
  return Math.floor(rng() * (max - min + 1)) + min;
}

/**
 * Picks a key from a map of `{ key: weight }` using weighted random selection.
 *
 * @param {() => number} rng
 * @param {Record<string, number>} weightMap
 * @returns {string}
 */
export function pickWeightedKey(rng, weightMap) {
  const entries = Object.entries(weightMap).filter(([, w]) => w > 0);
  if (entries.length === 0) {
    return Object.keys(weightMap)[0];
  }

  const total = entries.reduce((sum, [, w]) => sum + w, 0);
  let threshold = rng() * total;

  for (let i = 0; i < entries.length - 1; i += 1) {
    const [key, weight] = entries[i];
    threshold -= weight;
    if (threshold <= 0) {
      return key;
    }
  }

  return entries[entries.length - 1][0];
}

// Conditional activity distributions for occasional organic streaks/gaps.
const REGIME_TEMPLATES = {
  inactiveGap: {
    inactive: 1.0,
    low: 0.0,
    medium: 0.0,
    high: 0.0,
    'very-high': 0.0,
  },
  mediumCluster: {
    inactive: 0.08,
    low: 0.22,
    medium: 0.58,
    high: 0.12,
    'very-high': 0.0,
  },
  highCluster: {
    inactive: 0.08,
    low: 0.10,
    medium: 0.24,
    high: 0.48,
    'very-high': 0.10,
  },
};

function computeFeasibleShare(desiredShare, template, remaining) {
  if (desiredShare <= 0) return 0;

  let maxAllowed = 1;
  for (const type of ACTIVITY_TYPES) {
    const coeff = template[type] || 0;
    if (coeff > 0) {
      maxAllowed = Math.min(maxAllowed, remaining[type] / coeff);
    }
  }

  return Math.max(0, Math.min(desiredShare, maxAllowed * 0.85));
}

function buildRegimeModel(config) {
  const target = { ...config.probabilities };
  const remaining = { ...target };
  const dynamics = config.patternDynamics;

  const gapBounds = dynamics.inactivePeriodLength;
  const clusterBounds = dynamics.clusterLength;

  const rawDesired = {
    inactiveGap: target.inactive * (dynamics.inactivePeriodShare ?? 0.18),
    mediumCluster:
      (target.medium * (dynamics.mediumClusterShare ?? 0.15)) /
      REGIME_TEMPLATES.mediumCluster.medium,
    highCluster:
      (target.high * (dynamics.highClusterShare ?? 0.15)) /
      REGIME_TEMPLATES.highCluster.high,
  };

  const regimeShares = {};
  for (const name of ['inactiveGap', 'mediumCluster', 'highCluster']) {
    const template = REGIME_TEMPLATES[name];
    const share = computeFeasibleShare(rawDesired[name], template, remaining);
    regimeShares[name] = share;

    for (const type of ACTIVITY_TYPES) {
      remaining[type] = Math.max(0, remaining[type] - share * (template[type] || 0));
    }
  }

  const normalShare = Math.max(
    0,
    1 - (regimeShares.inactiveGap + regimeShares.mediumCluster + regimeShares.highCluster),
  );

  const remainingSum = ACTIVITY_TYPES.reduce((sum, type) => sum + remaining[type], 0);
  const normalWeights = {};
  for (const type of ACTIVITY_TYPES) {
    normalWeights[type] = remainingSum > 0 ? remaining[type] / remainingSum : target[type];
  }

  const normalBounds = { min: 2, max: 6 };
  const meanLen = (b) => (b.min + b.max) / 2;

  return {
    inactiveGap: {
      share: regimeShares.inactiveGap,
      meanLength: meanLen(gapBounds),
      bounds: gapBounds,
      weights: REGIME_TEMPLATES.inactiveGap,
    },
    mediumCluster: {
      share: regimeShares.mediumCluster,
      meanLength: meanLen(clusterBounds),
      bounds: clusterBounds,
      weights: REGIME_TEMPLATES.mediumCluster,
    },
    highCluster: {
      share: regimeShares.highCluster,
      meanLength: meanLen(clusterBounds),
      bounds: clusterBounds,
      weights: REGIME_TEMPLATES.highCluster,
    },
    normal: {
      share: normalShare,
      meanLength: meanLen(normalBounds),
      bounds: normalBounds,
      weights: normalWeights,
    },
  };
}

/**
 * Generates a randomized sequence of daily activity entries for `totalDays`.
 *
 * Balances varied green levels (1-4) and skipped inactive days (0) without
 * repetitive weekly patterns.
 *
 * @param {number} totalDays - Number of days in the target calendar range.
 * @param {object} config - Normalized config from `buildConfig`.
 * @returns {Array<{ count: number, level: number, type: string }>}
 */
export function generateContributionPattern(totalDays, config) {
  const rng = createSeededRng(config.seed);
  const regimes = buildRegimeModel(config);

  const baseEntryWeights = {};
  for (const [name, regime] of Object.entries(regimes)) {
    baseEntryWeights[name] = regime.share > 0 ? regime.share / regime.meanLength : 0;
  }

  const pattern = [];
  let currentRegime = 'normal';
  let remainingDaysInRegime = 0;
  let lastSpecialRegime = null;

  for (let dayIndex = 0; dayIndex < totalDays; dayIndex += 1) {
    if (remainingDaysInRegime <= 0) {
      const candidateWeights = { ...baseEntryWeights };
      if (lastSpecialRegime && candidateWeights.normal > 0) {
        candidateWeights[lastSpecialRegime] = 0;
      }

      currentRegime = pickWeightedKey(rng, candidateWeights);
      const bounds = regimes[currentRegime].bounds;
      remainingDaysInRegime = randomInt(rng, bounds.min, bounds.max);
      lastSpecialRegime = currentRegime === 'normal' ? null : currentRegime;
    }

    const activeWeights = regimes[currentRegime].weights;
    const type = pickWeightedKey(rng, activeWeights);
    const levelConfig = config.levels[type];
    const count = randomInt(rng, levelConfig.minCount, levelConfig.maxCount);

    pattern.push({
      count,
      level: levelConfig.level,
      type: levelConfig.type,
    });

    remainingDaysInRegime -= 1;
  }

  return pattern;
}

/**
 * Generates sorted Unix timestamps (seconds) for `count` commits on `dateStr` (`YYYY-MM-DD`).
 *
 * Past dates are placed around midday UTC (09:00..15:00 UTC) so the calendar date
 * stays identical across UTC, IST (+05:30), and Americas timezones.
 * Today's date is clamped strictly below `nowEpochSeconds - 30` to avoid future commits.
 *
 * @param {string} dateStr
 * @param {number} count
 * @param {() => number} rng
 * @param {number} [nowEpochSeconds]
 * @param {boolean} [allowFuture=false]
 * @returns {number[]}
 */
export function generateCommitTimestampsForDay(
  dateStr,
  count,
  rng,
  nowEpochSeconds = Math.floor(Date.now() / 1000),
  allowFuture = false,
) {
  if (count <= 0) return [];

  const dayStartMs = Date.parse(`${dateStr}T00:00:00.000Z`);
  if (Number.isNaN(dayStartMs)) {
    throw new RangeError(`Invalid date string "${dateStr}". Expected YYYY-MM-DD.`);
  }

  const dayStartSec = Math.floor(dayStartMs / 1000);
  const windowStart = dayStartSec + 9 * 3600;  // 09:00:00 UTC
  const windowEnd = dayStartSec + 15 * 3600;   // 15:00:00 UTC

  let minSec = windowStart;
  let maxSec = windowEnd;

  if (!allowFuture) {
    const safeCeiling = nowEpochSeconds - 30;
    if (safeCeiling < windowEnd) {
      maxSec = Math.min(windowEnd, safeCeiling);
      minSec = Math.min(dayStartSec + 60, maxSec - Math.max(count, 10));
      if (minSec > maxSec) {
        minSec = maxSec - Math.max(count, 1);
      }
    }
  }

  const span = Math.max(1, maxSec - minSec);
  const timestamps = [];
  for (let i = 0; i < count; i += 1) {
    timestamps.push(minSec + Math.floor(rng() * (span + 1)));
  }
  timestamps.sort((a, b) => a - b);

  // Ensure strictly increasing seconds when multiple commits land close together.
  for (let i = 1; i < timestamps.length; i += 1) {
    if (timestamps[i] <= timestamps[i - 1]) {
      timestamps[i] = Math.min(maxSec, timestamps[i - 1] + 1);
    }
  }

  return timestamps;
}
