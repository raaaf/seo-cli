#!/usr/bin/env node
// Backtest of the measurement rule (`verdictFor` on controls from `buildControls`), real GSC, read-only,
// not part of `npm test`.
//
//   node test/eval/measure-backtest.mjs <project dir>...
//
// Needs the local Google token (`~/.seo-cli-token.json`). Nothing is written into the project dirs.
// Protocol: docs/plans/2026-11-30-measurement-and-learning-loop.md, "Appendix: backtest protocol".
//
// (a) every due ledger reading recomputed, without writing, and the controls available today;
// (b) A/A: untouched pages measured at pseudo merge dates, no change applied;
// (c) the same pairs with the after window times 1.5 (injected lift);
// (d) null simulation of the learning rule: 1,000 seeded draws of 8 "treated" and 6 "held out" pairs.
//
// Thresholds are fixed in advance and never tuned on the data they judge:
//   A/A at most 15 % positive, 15 % negative, 5 % negative twice; lift called positive in at least 50 %;
//   minimum n (target-date pairs) 40 all targets, 15 picker-like, 20 for "twice negative";
//   null simulation share of `net <= 0.8 or >= 1.25` at most 10 %.
// A/A shares are taken over pairs that got a verdict; the lift share over all pairs, so a pair the
// rule cannot decide counts as not detected. Gated readings: d28 shares, twice negative (d28 and d56),
// d56 shares are printed only.
// (e) pooled comparison (`compare` and `decide` of src/lib/learning.js) on the raw effect of the d28 A/A pairs
// plus the holdout draws of the given project dirs (counted as picker-like pairs):
// smallest group size with at most 10 % false `promoted`, at most 10 % false `suspended`, at most 5 %
// `suspended` at a 1.25x effect and at least 80 % `promoted` at 1.5x; exit 1 when no size passes.
// Exit 0 ok, 1 a stage A number missed, an arm below its minimum n or no group size in (e), 2 error (GSC,
// token), 3 only the null simulation is over its limit.
import { loadConfig, defaultLocale } from '../../src/lib/config.js';
import { loadChanges } from '../../src/lib/changes.js';
import { landingSlugs } from '../../src/lib/signals/rybbit.js';
import { queryPageTotals } from '../../src/lib/gsc.js';
import {
  addDays, windowsFor, isDue, normalizeUrl, urlToSlug, aggregatePages, buildControls, verdictFor, isOverlap, quantile, NONE, MIN_TARGET_IMPRESSIONS,
  siteTotals, rawEffect,
} from '../../src/lib/measure.js';
import { rng, compare, decide } from '../../src/lib/learning.js';

const STEP_DAYS = 28;
const LIFT = 1.5;
const MAX_POSITIVE = 0.15;
const MAX_NEGATIVE = 0.15;
const MAX_TWICE_NEGATIVE = 0.05;
const MIN_DETECTION = 0.5;
const MIN_N = { all: 40, picker: 15, twice: 20 };
const NULL_DRAWS = 1000;
const NULL_TREATED = 8;
const NULL_HELD_OUT = 6;
const NULL_LIMIT = 0.1;
const NULL_NET_LOW = 0.8;
const NULL_NET_HIGH = 1.25;
const SEED = 20261130;
const GSC_LAG_DAYS = 3;
const MAX_HISTORY_DAYS = 480;
const MIN_ELIGIBLE_TODAY = 8;
const E_DRAWS = 2000;
const E_PERMUTATIONS = 500;
const E_SIZES = [[15, 5], [30, 10], [45, 15], [60, 20]];
const E_LIFTS = [0.67, 1.0, 1.25, 1.5];
const E_MIN_PICKER_PAIRS = 15;
const E_SEED = 20261201;
const Z95 = 1.96;

const today = new Date().toISOString().slice(0, 10);
const pct = (x) => (Number.isFinite(x) ? `${(x * 100).toFixed(1)}%` : 'n/a');
const share = (count, n) => (n > 0 ? count / n : NaN);

function siteContext(dir) {
  const config = loadConfig(dir);
  const slugsByLocale = landingSlugs(config, dir);
  const def = defaultLocale(config);
  const changes = loadChanges(dir);
  const cache = new Map();
  // Known landing pages and every other URL of the site in one window; never throws on an empty window.
  async function windowPages(window) {
    const key = `${window.startDate}:${window.endDate}`;
    if (cache.has(key)) return cache.get(key);
    const rows = await queryPageTotals(config.gsc_property, { ...window, pageFilter: config.base_url || null });
    const pages = new Map();
    const others = new Map();
    for (const [url, totals] of aggregatePages(rows)) {
      const page = urlToSlug(url, config, slugsByLocale);
      if (page) pages.set(url, { ...page, ...totals });
      else others.set(url, totals);
    }
    const result = { pages, others, landingImpressions: [...pages.values()].reduce((s, p) => s + p.impressions, 0) };
    cache.set(key, result);
    return result;
  }
  const touchedIn = (startDate, endDate) => new Set(changes.entries
    .filter(e => e.merged_at >= startDate && e.merged_at <= endDate)
    .flatMap(e => e.urls.map(normalizeUrl)));
  return { config, def, changes, windowPages, touchedIn };
}

// Reading of one target at one pseudo or real merge date, built the way the step builds it.
async function readingFor(ctx, { url, isOverlay, windows, key, baselineStored = null, lift = 1, extraTouched = [] }) {
  const { windowPages, def } = ctx;
  const baselineData = await windowPages(windows.baseline);
  const afterData = await windowPages(windows[key]);
  const before = baselineStored ?? baselineData.pages.get(url) ?? NONE;
  if (before.impressions > 0 && !afterData.pages.has(url)) return { verdict: 'insufficient_data', reason: 'missing' };
  const observed = afterData.pages.get(url) ?? NONE;
  const after = { ...observed, clicks: observed.clicks * lift, impressions: observed.impressions * lift };
  const touched = ctx.touchedIn(windows.baseline.startDate, windows.d56.endDate);
  for (const u of extraTouched) touched.add(u);
  const { controls, fromSite } = buildControls({
    baselineImpressions: before.impressions, isOverlay, locale: def, touched,
    baselinePages: baselineData.pages, baselineOthers: baselineData.others, afterPages: afterData.pages, afterOthers: afterData.others,
  });
  const site = siteTotals({
    baselinePages: baselineData.pages, baselineOthers: baselineData.others, afterPages: afterData.pages, afterOthers: afterData.others,
    exclude: new Set([...touched, url]),
  });
  const raw = rawEffect({ target: { before, after }, site });
  return { ...verdictFor({ target: { before, after }, controls, siteControls: fromSite }), fromSite, raw };
}

// (a) due ledger readings recomputed, and how many untouched landing pages can serve as controls today.
async function partA(ctx, out) {
  const tally = {};
  const bump = (key, label) => { tally[key] ??= {}; tally[key][label] = (tally[key][label] ?? 0) + 1; };
  let due = 0;
  for (const entry of ctx.changes.entries) {
    if (entry.kind === 'new') continue;
    const windows = windowsFor(entry.merged_at);
    for (const key of ['d28', 'd56']) {
      if (!isDue(windows[key], today)) continue;
      due++;
      let label;
      if (isOverlap(entry, ctx.changes.entries, { startDate: windows.baseline.startDate, endDate: windows[key].endDate })) label = 'insufficient_data:overlap';
      else {
        const r = await readingFor(ctx, { url: normalizeUrl(entry.urls[0]), isOverlay: false, windows, key, baselineStored: entry.baseline });
        label = r.verdict === 'insufficient_data' ? `insufficient_data:${r.reason}` : r.verdict;
      }
      bump(key, label);
    }
  }
  const window = { startDate: addDays(today, -GSC_LAG_DAYS - 27), endDate: addDays(today, -GSC_LAG_DAYS) };
  const { pages } = await ctx.windowPages(window);
  const touched = ctx.touchedIn(addDays(today, -91), today);
  const eligible = [...pages].filter(([url, p]) => p.locale === ctx.def && !p.overlay && p.impressions >= 50 && !touched.has(url)).length;
  out.push(`(a) due ledger readings recomputed: ${due}`);
  for (const [key, labels] of Object.entries(tally)) out.push(`    ${key}: ${Object.entries(labels).map(([l, n]) => `${l}=${n}`).join(', ')}`);
  out.push(`    eligible controls today (untouched landing pages, >= 50 impressions): ${eligible}${eligible < MIN_ELIGIBLE_TODAY ? '  WARNING: below 8' : ''}`);
}

// Pseudo merge dates 28 days apart with a complete previous and baseline window and a complete d28 window.
async function pseudoDates(ctx) {
  const last = addDays(today, -GSC_LAG_DAYS - 35);
  const dates = [];
  for (let d = last; d >= addDays(today, -MAX_HISTORY_DAYS); d = addDays(d, -STEP_DAYS)) {
    const previous = { startDate: addDays(d, -56), endDate: addDays(d, -29) };
    const baseline = windowsFor(d).baseline;
    if ((await ctx.windowPages(previous)).landingImpressions === 0 || (await ctx.windowPages(baseline)).landingImpressions === 0) break;
    dates.push(d);
  }
  return dates.reverse();
}

// Pairs (target, date) with their d28 and d56 readings for one lift factor.
async function collectPairs(ctx, dates, lift) {
  const pairs = [];
  for (const date of dates) {
    const windows = windowsFor(date);
    const previous = { startDate: addDays(date, -56), endDate: addDays(date, -29) };
    const { pages: baselinePages } = await ctx.windowPages(windows.baseline);
    const { pages: previousPages } = await ctx.windowPages(previous);
    const touched = ctx.touchedIn(windows.baseline.startDate, windows.d56.endDate);
    const targets = [...baselinePages].filter(([url, p]) => p.locale === ctx.def && !p.overlay && p.impressions >= MIN_TARGET_IMPRESSIONS && !touched.has(url));
    const hasD56 = isDue(windows.d56, today);
    const rows = [];
    for (const [url, p] of targets) {
      const base = { url, windows, lift, extraTouched: [url], isOverlay: false };
      const d28 = await readingFor(ctx, { ...base, key: 'd28' });
      const d56 = hasD56 ? await readingFor(ctx, { ...base, key: 'd56' }) : null;
      const prior = previousPages.get(url)?.impressions ?? 0;
      rows.push({ url, date, d28, d56, trend: (p.impressions + 1) / (prior + 1) });
    }
    const pickerCount = Math.max(1, Math.floor(rows.length / 5));
    const picker = new Set([...rows].sort((a, b) => b.trend - a.trend).slice(0, rows.length ? pickerCount : 0));
    for (const row of rows) pairs.push({ ...row, picker: picker.has(row) });
  }
  return pairs;
}

const decided = (r) => r && r.verdict !== 'insufficient_data';

function aaStats(pairs) {
  const d28 = pairs.filter(p => decided(p.d28));
  const d56 = pairs.filter(p => decided(p.d56));
  const both = pairs.filter(p => decided(p.d28) && decided(p.d56));
  return {
    pairs: pairs.length,
    n28: d28.length, pos28: share(d28.filter(p => p.d28.verdict === 'positive').length, d28.length), neg28: share(d28.filter(p => p.d28.verdict === 'negative').length, d28.length),
    n56: d56.length, pos56: share(d56.filter(p => p.d56.verdict === 'positive').length, d56.length), neg56: share(d56.filter(p => p.d56.verdict === 'negative').length, d56.length),
    nTwice: both.length, twice: share(both.filter(p => p.d28.verdict === 'negative' && p.d56.verdict === 'negative').length, both.length),
  };
}

function liftStats(pairs) {
  const positive = pairs.filter(p => p.d28.verdict === 'positive').length;
  return { n: pairs.length, detected: share(positive, pairs.length) };
}

// Learning-rule effect of a pair: d56 when it has a verdict, else d28; ratio divided by the control median.
function effectOf(pair) {
  const r = decided(pair.d56) ? pair.d56 : decided(pair.d28) ? pair.d28 : null;
  return r ? r.effect : null;
}

function nullSimulation(pickerPairs, seedOffset) {
  const effects = pickerPairs.map(effectOf).filter(e => e !== null);
  const need = NULL_TREATED + NULL_HELD_OUT;
  if (effects.length < need) return { share: NaN, n: effects.length, over: true };
  const rand = rng(SEED + seedOffset);
  const median = (xs) => quantile(xs, 0.5);
  let hits = 0;
  for (let i = 0; i < NULL_DRAWS; i++) {
    const pool = [...effects];
    for (let j = 0; j < need; j++) {
      const k = j + Math.floor(rand() * (pool.length - j));
      [pool[j], pool[k]] = [pool[k], pool[j]];
    }
    const net = median(pool.slice(0, NULL_TREATED)) / median(pool.slice(NULL_TREATED, need));
    if (net <= NULL_NET_LOW || net >= NULL_NET_HIGH) hits++;
  }
  const s = hits / NULL_DRAWS;
  return { share: s, n: effects.length, over: s > NULL_LIMIT };
}

async function backtest(dir, index) {
  const out = [`== ${dir}`];
  const misses = [];
  const ctx = siteContext(dir);
  await partA(ctx, out);

  const dates = await pseudoDates(ctx);
  out.push(`pseudo merge dates: ${dates.length} (${dates[0] ?? '-'} to ${dates.at(-1) ?? '-'}, step ${STEP_DAYS} days)`);
  const aa = await collectPairs(ctx, dates, 1);
  const lifted = await collectPairs(ctx, dates, LIFT);
  const picker = (pairs) => pairs.filter(p => p.picker);
  const fromSite = aa.filter(p => p.d28.fromSite).length;
  out.push(`pairs: ${aa.length} (picker-like ${picker(aa).length}), pairs measured against site controls: ${fromSite}`);

  const check = (label, ok, detail) => { if (!ok) misses.push(`${label}: ${detail}`); };
  for (const [arm, set] of [['all targets', aa], ['picker-like', picker(aa)]]) {
    const minN = arm === 'all targets' ? MIN_N.all : MIN_N.picker;
    const s = aaStats(set);
    out.push(`(b) A/A ${arm}: pairs=${s.pairs}`);
    out.push(`    d28 n=${s.n28} positive=${pct(s.pos28)} negative=${pct(s.neg28)}`);
    out.push(`    d56 n=${s.n56} positive=${pct(s.pos56)} negative=${pct(s.neg56)} (printed only)`);
    out.push(`    twice negative n=${s.nTwice} share=${pct(s.twice)}`);
    check(`A/A ${arm} n`, s.n28 >= minN, `d28 n=${s.n28} below ${minN}`);
    check(`A/A ${arm} positive`, !(s.pos28 > MAX_POSITIVE), `${pct(s.pos28)} above ${pct(MAX_POSITIVE)}`);
    check(`A/A ${arm} negative`, !(s.neg28 > MAX_NEGATIVE), `${pct(s.neg28)} above ${pct(MAX_NEGATIVE)}`);
    if (arm === 'all targets') {
      check('twice negative n', s.nTwice >= MIN_N.twice, `n=${s.nTwice} below ${MIN_N.twice}`);
      check('twice negative', !(s.twice > MAX_TWICE_NEGATIVE), `${pct(s.twice)} above ${pct(MAX_TWICE_NEGATIVE)}`);
    }
  }
  for (const [arm, set] of [['all targets', lifted], ['picker-like', picker(lifted)]]) {
    const minN = arm === 'all targets' ? MIN_N.all : MIN_N.picker;
    const l = liftStats(set);
    out.push(`(c) lift x${LIFT} ${arm}: n=${l.n} called positive=${pct(l.detected)}`);
    check(`lift ${arm} n`, l.n >= minN, `n=${l.n} below ${minN}`);
    check(`lift ${arm}`, l.detected >= MIN_DETECTION, `${pct(l.detected)} below ${pct(MIN_DETECTION)}`);
  }
  const sim = nullSimulation(picker(aa), index);
  out.push(`(d) null simulation (${NULL_DRAWS} draws, ${NULL_TREATED} treated vs ${NULL_HELD_OUT} held out, picker-like A/A effects n=${sim.n}): net <= ${NULL_NET_LOW} or >= ${NULL_NET_HIGH} in ${pct(sim.share)}${sim.over ? '  OVER LIMIT' : ''}`);
  out.push(misses.length ? `MISSED: ${misses.join('; ')}` : 'stage A numbers: all met');
  console.log(out.join('\n'));
  // Holdout draws with a d28 raw effect are untouched pages a real picker chose: picker-like pairs.
  const held = loadChanges(dir).draws.filter(d => d.arm === 'holdout' && d.readings?.d28?.raw);
  out.push(`holdout draws with a d28 raw effect: ${held.length}`);
  const units = [
    ...aa.filter(p => p.d28.raw).map(p => ({ y: p.d28.raw.log, date: p.date, picker: p.picker })),
    ...held.map(d => ({ y: d.readings.d28.raw.log, date: d.drawn_at, picker: true })),
  ];
  return { missed: misses.length > 0, nullOver: sim.over, units };
}

const mean = (xs) => xs.reduce((a, x) => a + x, 0) / xs.length;
const sd = (xs) => (xs.length > 1 ? Math.sqrt(xs.reduce((a, x) => a + (x - mean(xs)) ** 2, 0) / (xs.length - 1)) : 0);

// Wilson 95 % interval of a share.
function wilson(count, n) {
  const p = count / n;
  const centre = p + Z95 ** 2 / (2 * n);
  const spread = Z95 * Math.sqrt((p * (1 - p)) / n + Z95 ** 2 / (4 * n * n));
  const denom = 1 + Z95 ** 2 / n;
  return { low: (centre - spread) / denom, high: (centre + spread) / denom };
}

// Largest-remainder split of `total` over `weights`, no entry above its cap.
function apportion(total, weights, caps) {
  const sum = weights.reduce((a, w) => a + w, 0);
  const parts = weights.map((w, i) => Math.min(caps[i], Math.floor((total * w) / sum)));
  while (parts.reduce((a, x) => a + x, 0) < total) {
    const open = parts.map((x, i) => ({ i, rest: (total * weights[i]) / sum - x })).filter(o => parts[o.i] < caps[o.i]);
    parts[open.sort((a, b) => b.rest - a.rest)[0].i]++;
  }
  return parts;
}

function shuffle(list, rand) {
  const copy = [...list];
  for (let j = copy.length - 1; j > 0; j--) {
    const k = Math.floor(rand() * (j + 1));
    [copy[j], copy[k]] = [copy[k], copy[j]];
  }
  return copy;
}

// (e) pooled comparison on the d28 A/A pairs of all sites. Returns true when a group size passes all limits.
function armE(sites) {
  const out = ['== (e) pooled comparison on the raw effect (d28 A/A pairs, all targets)'];
  const all = sites.flat();
  for (const [i, units] of sites.entries()) {
    const ys = units.map(u => u.y);
    const m = mean(ys);
    const dates = [...new Set(units.map(u => u.date))];
    const between = dates.reduce((a, d) => { const g = units.filter(u => u.date === d); return a + g.length * (mean(g.map(u => u.y)) - m) ** 2; }, 0);
    const total = ys.reduce((a, y) => a + (y - m) ** 2, 0);
    out.push(`site ${i + 1}: pairs=${units.length} sd(y)=${sd(ys).toFixed(3)} variance between pseudo dates=${pct(total > 0 ? between / total : NaN)}`);
  }
  const pickerY = all.filter(u => u.picker).map(u => u.y);
  if (pickerY.length < E_MIN_PICKER_PAIRS) {
    out.push(`picker-like pairs ${pickerY.length} below ${E_MIN_PICKER_PAIRS}`);
    console.log(out.join('\n'));
    return false;
  }
  const s = Math.max(1, sd(pickerY) / sd(all.map(u => u.y)));
  out.push(`spread of picked pages: picker-like pairs=${pickerY.length} s=${s.toFixed(3)}`);
  const scaled = sites.map(units => { const m = mean(units.map(u => u.y)); return units.map(u => m + s * (u.y - m)); });

  const rand = rng(E_SEED);
  let passing = null;
  for (const [nt, nh] of E_SIZES) {
    const need = nt + nh;
    if (need > all.length) { out.push(`size ${nt}/${nh}: not computable (${all.length} pairs)`); continue; }
    const perSite = apportion(need, scaled.map(ys => ys.length), scaled.map(ys => ys.length));
    const treatedPerSite = apportion(nt, perSite, perSite);
    const counts = Object.fromEntries(E_LIFTS.map(l => [l, { promoted: 0, suspended: 0 }]));
    for (let d = 0; d < E_DRAWS; d++) {
      const seed = Math.floor(rand() * 4294967296);
      const drawn = scaled.map((ys, i) => shuffle(ys, rand).slice(0, perSite[i]).map((y, j) => ({ stratum: i, treated: j < treatedPerSite[i], y })));
      for (const lift of E_LIFTS) {
        const units = drawn.flat().map(u => (u.treated ? { ...u, y: u.y + Math.log(lift) } : u));
        const state = decide(compare(units, { seed, permutations: E_PERMUTATIONS }), { treated: nt, holdout: nh });
        if (state === 'promoted' || state === 'suspended') counts[lift][state]++;
      }
    }
    const rate = (lift, state) => counts[lift][state] / E_DRAWS;
    const checks = [
      ['promoted at 1.0 <= 10%', wilson(counts[1.0].promoted, E_DRAWS).high <= 0.1],
      ['suspended at 1.0 <= 10%', wilson(counts[1.0].suspended, E_DRAWS).high <= 0.1],
      ['suspended at 1.25 <= 5%', wilson(counts[1.25].suspended, E_DRAWS).high <= 0.05],
      ['promoted at 1.5 >= 80%', wilson(counts[1.5].promoted, E_DRAWS).low >= 0.8],
    ];
    out.push(`size ${nt}/${nh}: promoted 1.0=${pct(rate(1.0, 'promoted'))} suspended 1.0=${pct(rate(1.0, 'suspended'))} suspended 1.25=${pct(rate(1.25, 'suspended'))} promoted 1.5=${pct(rate(1.5, 'promoted'))} (info: promoted 1.25=${pct(rate(1.25, 'promoted'))} suspended 0.67=${pct(rate(0.67, 'suspended'))})`);
    out.push(`    limits: ${checks.map(([label, ok]) => `${label} ${ok ? 'ok' : 'MISSED'}`).join('; ')}`);
    if (passing === null && checks.every(([, ok]) => ok)) passing = { nt, nh };
  }
  out.push(passing ? `MIN_TREATED=${passing.nt} MIN_HOLDOUT=${passing.nh}` : 'no group size passes all limits');
  console.log(out.join('\n'));
  return passing !== null;
}

const dirs = process.argv.slice(2);
if (dirs.length === 0) {
  console.error('Usage: node test/eval/measure-backtest.mjs <project dir>...');
  process.exit(2);
}
let missed = false;
let nullOver = false;
let pooledOk = false;
try {
  const sites = [];
  for (const [i, dir] of dirs.entries()) {
    const r = await backtest(dir, i);
    missed ||= r.missed;
    nullOver ||= r.nullOver;
    sites.push(r.units);
  }
  pooledOk = armE(sites);
} catch (e) {
  console.error(`Backtest failed: ${e.message}`);
  process.exit(2);
}
const code = missed || !pooledOk ? 1 : nullOver ? 3 : 0;
console.log(`exit ${code}`);
process.exit(code);
