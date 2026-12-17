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

// Conditional activity distributions for special organic regimes.
// Clusters intentionally blend neighboring levels so they look natural rather
// than forming rigid rectangular blocks on the calendar grid.
const REGIME_TEMPLATES = {
  inactiveGap: {
    inactive: 1.0,
    low: 0.0,
    medium: 0.0,
    high: 0.0,
    'very-high': 0.0,
  },
  mediumCluster: {
    inactive: 0.05,
    low: 0.20,
    medium: 0.65,
    high: 0.10,
    'very-high': 0.0,
  },
  highCluster: {
    inactive: 0.05,
    low: 0.08,
    medium: 0.22,
    high: 0.55,
    'very-high': 0.10,
  },
};

/**
 * Computes the maximum safe time-fraction a regime can occupy without pushing
 * any remaining baseline probability negative.
 */
function computeFeasibleShare(desiredShare, template, remaining) {
  if (desiredShare <= 0) return 0;

  let maxAllowed = 1;
  for (const type of ACTIVITY_TYPES) {
    const coeff = template[type] || 0;
    if (coeff > 0) {
      maxAllowed = Math.min(maxAllowed, remaining[type] / coeff);
    }
  }

  // Keep a small reserve (85% cap) so normal baseline days remain non-degenerate.
  return Math.max(0, Math.min(desiredShare, maxAllowed * 0.85));
}

/**
 * Builds calibrated regime definitions (shares, conditional weights, run lengths)
 * such that the marginal expected distribution matches `config.probabilities`.
 *
 * @param {object} config
 */
function buildRegimeModel(config) {
  const target = { ...config.probabilities };
  const remaining = { ...target };
  const dynamics = config.patternDynamics;

  const gapBounds = dynamics.inactivePeriodLength;
  const clusterBounds = dynamics.clusterLength;

  const rawDesired = {
    inactiveGap: target.inactive * (dynamics.inactivePeriodShare ?? 0.35),
    mediumCluster: (target.medium * (dynamics.mediumClusterShare ?? 0.32)) / REGIME_TEMPLATES.mediumCluster.medium,
    highCluster: (target.high * (dynamics.highClusterShare ?? 0.32)) / REGIME_TEMPLATES.highCluster.high,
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

  // Normalize leftover probabilities for normal baseline days.
  const remainingSum = ACTIVITY_TYPES.reduce((sum, type) => sum + remaining[type], 0);
  const normalWeights = {};
  for (const type of ACTIVITY_TYPES) {
    normalWeights[type] = remainingSum > 0 ? remaining[type] / remainingSum : target[type];
  }

  const normalBounds = { min: 2, max: 7 };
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
 * Generates an organic sequence of simulated daily activity entries for `totalDays`.
 *
 * Uses a deterministic seeded PRNG and a calibrated regime-switching model to
 * create natural inactive gaps, scattered low-activity days, medium/high clusters,
 * and rare peak days without repeating weekly patterns.
 *
 * @param {number} totalDays - Number of days in the target calendar (e.g. 365 or 366).
 * @param {object} config - Normalized simulator config from `buildConfig`.
 * @returns {Array<{ count: number, level: number, type: string }>}
 */
export function generateContributionPattern(totalDays, config) {
  const rng = createSeededRng(config.seed);
  const regimes = buildRegimeModel(config);

  // Renewal weights: dividing steady-state target share by mean regime length
  // ensures long-run time spent in each regime matches its target share.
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

      // Avoid immediate back-to-back runs of the same special regime so
      // neither long blank gaps nor oversized bright blocks stack unnaturally.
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
