import { createHash } from 'crypto';

// Pure rules of the pooled learning: a stratified permutation comparison of treated and held-out
// draws, and the decision taken from it. No I/O, the pool files are read in steps/.

export const RULE_VERSION = 1;
// Smallest group sizes before a decision is taken; fixed by the backtest of test/eval/measure-backtest.mjs.
export const MIN_TREATED = null;
export const MIN_HOLDOUT = null;
export const CLAMP = Math.log(4);
export const PERMUTATIONS = 2000;
const P_LEVEL = 0.05;
const PROMOTE_EFFECT = 1.25;
const SUSPEND_EFFECT = 1.0;

/** Seeded PRNG (mulberry32), returns a function giving numbers in [0, 1). */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Seed of a cohort: a hash of the key and the sorted unit ids. */
export function seedFor(key, ids) {
  const hash = createHash('sha256').update(JSON.stringify([key, [...ids].sort()])).digest();
  return hash.readUInt32BE(0);
}

const mean = (xs) => xs.reduce((s, x) => s + x, 0) / xs.length;
const clamp = (y) => Math.max(-CLAMP, Math.min(CLAMP, y));

/**
 * Compares treated and held-out units, stratum by stratum (a stratum is a repo). A unit is
 * `{ stratum, treated, y }` with `y` the log raw effect, clamped here to plus or minus ln 4. Only strata
 * with at least one unit of each group count; the statistic `T` is the mean of the group differences
 * weighted by `nt * nh / (nt + nh)`. The p values come from permuting the labels within each stratum.
 * Returns null when no stratum has both groups.
 */
export function compare(units, { seed, permutations = PERMUTATIONS }) {
  const byStratum = new Map();
  for (const u of units) {
    if (!byStratum.has(u.stratum)) byStratum.set(u.stratum, []);
    byStratum.get(u.stratum).push({ treated: Boolean(u.treated), y: clamp(u.y) });
  }
  // Treated units first inside each stratum, so a permutation only has to shuffle the values.
  const prepared = [...byStratum.values()]
    .filter(list => list.some(u => u.treated) && list.some(u => !u.treated))
    .map(list => ({ ys: [...list.filter(u => u.treated), ...list.filter(u => !u.treated)].map(u => u.y), nt: list.filter(u => u.treated).length }));
  if (prepared.length === 0) return null;
  const statistic = (groups) => {
    let sum = 0;
    let weights = 0;
    for (const { ys, nt } of groups) {
      const nh = ys.length - nt;
      const w = (nt * nh) / (nt + nh);
      sum += w * (mean(ys.slice(0, nt)) - mean(ys.slice(nt)));
      weights += w;
    }
    return sum / weights;
  };

  const T = statistic(prepared);
  const rand = rng(seed);
  let up = 0;
  let low = 0;
  for (let i = 0; i < permutations; i++) {
    const shuffled = prepared.map(({ ys, nt }) => {
      const copy = [...ys];
      for (let j = copy.length - 1; j > 0; j--) {
        const k = Math.floor(rand() * (j + 1));
        [copy[j], copy[k]] = [copy[k], copy[j]];
      }
      return { ys: copy, nt };
    });
    const t = statistic(shuffled);
    // Tolerance against rounding: a permutation that restores the observed labels counts as equal.
    if (t >= T - 1e-12) up++;
    if (t <= T + 1e-12) low++;
  }
  const nt = prepared.reduce((s, g) => s + g.nt, 0);
  return {
    treated: nt,
    holdout: prepared.reduce((s, g) => s + g.ys.length, 0) - nt,
    effect: Math.exp(T),
    p_up: up / permutations,
    p_low: low / permutations,
  };
}

/**
 * State from a `compare` result: `collecting` below the minimum group sizes, else `promoted`
 * (significantly up and at least 1.25), `suspended` (significantly low and below 1.0) or `kept`.
 */
export function decide(result, { treated = MIN_TREATED, holdout = MIN_HOLDOUT } = {}) {
  if (!result || result.treated < (treated ?? Infinity) || result.holdout < (holdout ?? Infinity)) return 'collecting';
  if (result.p_up <= P_LEVEL && result.effect >= PROMOTE_EFFECT) return 'promoted';
  if (result.p_low <= P_LEVEL && result.effect < SUSPEND_EFFECT) return 'suspended';
  return 'kept';
}
