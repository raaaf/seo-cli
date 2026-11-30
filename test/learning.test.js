import { describe, it, expect } from 'vitest';
import { compare, decide, rng, seedFor, RULE_VERSION } from '../src/lib/learning.js';

const unit = (stratum, treated, y) => ({ stratum, treated, y });
const group = (stratum, treated, ys) => ys.map(y => unit(stratum, treated, y));
const MIN = { treated: 3, holdout: 2 };
const PIN = { p_up: 0.0315, p_low: 0.9875 };

describe('learning: compare', () => {
  it('ignores a stratum without both groups', () => {
    const units = [...group('a', true, [0.5, 0.6]), ...group('a', false, [0.1, 0.2]), ...group('b', true, [3]), ...group('c', false, [-3])];
    const r = compare(units, { seed: 1 });
    expect(r).toMatchObject({ treated: 2, holdout: 2 });
    expect(r.effect).toBeCloseTo(Math.exp(0.55 - 0.15));
  });

  it('returns null when no stratum has both groups', () => {
    expect(compare([...group('a', true, [1]), ...group('b', false, [1])], { seed: 1 })).toBeNull();
  });

  it('clamps every y to plus or minus ln 4', () => {
    const r = compare([...group('a', true, [10]), ...group('a', false, [-10])], { seed: 1 });
    expect(r.effect).toBeCloseTo(16);
  });

  it('weights the strata by nt * nh / (nt + nh)', () => {
    // a: nt 1, nh 1, d = 1, w = 0.5; b: nt 3, nh 3, d = 0, w = 1.5; T = 0.5 / 2
    const units = [...group('a', true, [1]), ...group('a', false, [0]), ...group('b', true, [0, 0, 0]), ...group('b', false, [0, 0, 0])];
    const r = compare(units, { seed: 1 });
    expect(r.effect).toBeCloseTo(Math.exp(0.25));
    expect(r).toMatchObject({ treated: 4, holdout: 4 });
  });

  it('gives the same p values for the same seed and pinned values for a fixed set', () => {
    const units = [...group('a', true, [0.9, 0.5, 0.7]), ...group('a', false, [0.1, 0.3]), ...group('b', true, [0.6, 0.2]), ...group('b', false, [0.0, 0.4, 0.1])];
    const r = compare(units, { seed: 42 });
    expect(compare(units, { seed: 42 })).toEqual(r);
    expect(r.p_up).toBe(PIN.p_up);
    expect(r.p_low).toBe(PIN.p_low);
  });

  it('puts the p value on the side of the effect', () => {
    const up = compare([...group('a', true, [1, 1.1, 0.9, 1.2]), ...group('a', false, [0, 0.1, -0.1, 0.05])], { seed: 7 });
    expect(up.p_up).toBeLessThan(0.05);
    expect(up.p_low).toBeGreaterThan(0.9);
    const down = compare([...group('a', true, [0, 0.1, -0.1, 0.05]), ...group('a', false, [1, 1.1, 0.9, 1.2])], { seed: 7 });
    expect(down.p_low).toBeLessThan(0.05);
    expect(down.p_up).toBeGreaterThan(0.9);
  });
});

describe('learning: seeds', () => {
  it('does not depend on the order of the ids and changes with the key or the ids', () => {
    expect(seedFor('k', ['b', 'a'])).toBe(seedFor('k', ['a', 'b']));
    expect(seedFor('k', ['a', 'b'])).not.toBe(seedFor('j', ['a', 'b']));
    expect(seedFor('k', ['a', 'b'])).not.toBe(seedFor('k', ['a', 'c']));
  });

  it('draws the same sequence for the same seed', () => {
    const a = rng(5);
    const b = rng(5);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
    expect(RULE_VERSION).toBe(1);
  });
});

describe('learning: decide', () => {
  const result = (over) => ({ treated: 5, holdout: 3, effect: 1.5, p_up: 0.01, p_low: 0.99, ...over });

  it('collects below the minimum group sizes and without a result', () => {
    expect(decide(result({ treated: 2 }), MIN)).toBe('collecting');
    expect(decide(result({ holdout: 1 }), MIN)).toBe('collecting');
    expect(decide(null, MIN)).toBe('collecting');
  });

  it('promotes at a low p_up and an effect of at least 1.25', () => {
    expect(decide(result({ effect: 1.25 }), MIN)).toBe('promoted');
    expect(decide(result({ effect: 1.24 }), MIN)).toBe('kept');
    expect(decide(result({ p_up: 0.06 }), MIN)).toBe('kept');
  });

  it('suspends at a low p_low and an effect below 1.0', () => {
    expect(decide(result({ effect: 0.7, p_up: 0.99, p_low: 0.05 }), MIN)).toBe('suspended');
    expect(decide(result({ effect: 1.0, p_up: 0.99, p_low: 0.01 }), MIN)).toBe('kept');
  });

  it('keeps an effect below 1.0 without a low p', () => {
    expect(decide(result({ effect: 0.7, p_up: 0.9, p_low: 0.2 }), MIN)).toBe('kept');
  });
});
