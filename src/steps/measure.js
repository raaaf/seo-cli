import chalk from 'chalk';
import { defaultLocale } from '../lib/config.js';
import { loadChanges, saveChanges } from '../lib/changes.js';
import { queryPageTotals } from '../lib/gsc.js';
import { format } from '../lib/date.js';
import { parseOverlayKey } from '../lib/improvements.js';
import { loadIndexStatus, isIndexed } from '../lib/index-status.js';
import { rybbitActive, landingSlugs, getRybbitStats, readingStats } from '../lib/signals/rybbit.js';
import {
  addDays, windowsFor, isDue, normalizeUrl, urlToSlug, aggregatePages, sumMetrics, buildControls,
  verdictFor, NONE, isOverlap, isRevertCandidate, siteTotals, rawEffect, MIN_TARGET_IMPRESSIONS,
} from '../lib/measure.js';

const READINGS = ['d28', 'd56'];
// A draw (a started Search Console pick of either arm) is read once, after 28 days.
const DRAW_READINGS = ['d28'];
// The reading of a page that had traffic before and has no row after: the same floor in both arms.
const MISSING_LOG = -Math.log(4);
// Readings older than this are not completed with Rybbit values afterwards.
const BACKFILL_DAYS = 90;

/**
 * Computes every due, still empty reading of the change ledger and saves it.
 * Rewrites get a verdict against matched control pages, new pages their absolute
 * values, draws of the pooled comparison their raw effect only (`measureDraw`). Costs GSC queries only. A failing reading is a warning, the run goes on.
 * Returns the `measurement` section of the run report.
 *
 * The daily watcher bounds it: `maxReadings` and `deadlineMs` leave the rest for the next day, and
 * `rybbit: false` skips the Rybbit calls and stores `rybbit: null`, which the weekly run fills in.
 */
export async function measure({ config, cwd = process.cwd(), dryRun = false, warnings = [], today = format(new Date()), rybbit = true, maxReadings = Infinity, deadlineMs = Infinity }) {
  const changes = loadChanges(cwd);
  const def = defaultLocale(config);
  const slugsByLocale = landingSlugs(config, cwd);
  const rybbitOn = rybbit && rybbitActive(config, warnings);
  const rybbitDeferred = !rybbit && Boolean(config.rybbit?.enabled);
  const deadline = Date.now() + deadlineMs;

  // Known landing pages with their totals in one window, and in `others` every other URL of the site
  // (the control fallback). A window without a single impression means a wrong property or an
  // outage, never a measurement.
  async function windowPages(window) {
    const rows = await queryPageTotals(config.gsc_property, { ...window, pageFilter: config.base_url || null });
    const pages = new Map();
    const others = new Map();
    for (const [url, totals] of aggregatePages(rows)) {
      const page = urlToSlug(url, config, slugsByLocale);
      if (page) pages.set(url, { ...page, ...totals });
      else others.set(url, totals);
    }
    if (![...pages.values()].some(p => p.impressions > 0)) {
      throw new Error(`GSC returned no landing page impressions for ${window.startDate} to ${window.endDate}`);
    }
    return { pages, others };
  }

  // A page whose URL maps to no known landing page (slug gone, other URL scheme) cannot be measured.
  const isMapped = (url) => urlToSlug(url, config, slugsByLocale) !== null;
  const isUnmapped = (entry) => entry.kind === 'new' ? !entry.urls.some(isMapped) : !isMapped(entry.urls[0]);

  // Rybbit values of an entry's pages in a reading window. Never throws: `null` marks a gap for the backfill.
  async function rybbitFor(entry, window) {
    const keys = new Set(entry.urls.map(u => urlToSlug(u, config, slugsByLocale)).filter(Boolean).map(p => `${p.locale}:${p.slug}`));
    const stats = await getRybbitStats({ config, cwd, window, slugsByLocale, warnings, dryRun, goalKeys: keys, sources: false });
    return stats.error ? null : readingStats(stats.pages, keys);
  }

  // Index state of an entry's pages in the current snapshot: indexed once any of them is; null when the snapshot
  // does not know them (or their check ran out of quota).
  let indexEntries = null;
  function indexOf(entry) {
    indexEntries ??= new Map(loadIndexStatus(cwd).entries.map(e => [normalizeUrl(e.url), e]));
    const known = entry.urls.map(u => indexEntries.get(normalizeUrl(u))).filter(e => e && e.coverageState !== 'unknown');
    return known.length ? { indexed: known.some(e => isIndexed(e)) } : null;
  }

  // Every reading carries its Rybbit values (the GSC verdict never depends on them) and, for an entry with an
  // index base, the index state.
  async function measureEntry(entry, key) {
    let reading = await measureGsc(entry, key);
    if (entry.index_base) reading = { ...reading, index: indexOf(entry) };
    if (rybbitOn) return { ...reading, rybbit: await rybbitFor(entry, reading.window) };
    return rybbitDeferred ? { ...reading, rybbit: null } : reading;
  }

  // Page totals of the baseline and of one reading window, the target's baseline (stored once) and the pages
  // touched near it, which are no control. Shared by the verdict of an entry and the raw effect of a draw.
  async function targetWindows(entry, windows, window) {
    const { pages: baselinePages, others: baselineOthers } = await windowPages(windows.baseline);
    const { pages: afterPages, others: afterOthers } = await windowPages(window);
    const target = normalizeUrl(entry.urls[0]);
    entry.baseline ??= { window: windows.baseline, ...(baselinePages.get(target) ?? NONE) };
    const touched = new Set(changes.entries
      .filter(e => e.merged_at >= windows.baseline.startDate && e.merged_at <= windows.d56.endDate)
      .flatMap(e => e.urls.map(normalizeUrl)));
    return { baselinePages, baselineOthers, afterPages, afterOthers, target, touched };
  }

  // Raw effect of the target against the rest of the site, without the target and the pages touched near it.
  const rawOf = (entry, after, maps) => rawEffect({
    target: { before: entry.baseline, after },
    site: siteTotals({ ...maps, exclude: new Set([...maps.touched, ...entry.urls.map(normalizeUrl)]) }),
  });

  // One reading of a draw, the same path for both arms: the raw effect and no verdict. The treated arm's own PR
  // (the first of its page and type merged after the draw) is the change under test and no overlap; any
  // other change of the page in the window drops the draw out.
  async function measureDraw(draw) {
    const windows = windowsFor(draw.drawn_at);
    const reading = { measured_at: today, window: windows.d28 };
    const own = draw.arm === 'treated'
      ? changes.entries.filter(e => e.slug === draw.slug && e.predicted?.type === draw.type && e.merged_at >= draw.drawn_at)
        .sort((a, b) => a.merged_at.localeCompare(b.merged_at))[0]
      : null;
    if (isOverlap(draw, changes.entries.filter(e => e !== own), { startDate: windows.baseline.startDate, endDate: windows.d28.endDate })) {
      return { ...reading, raw: null, reason: 'overlap' };
    }
    const maps = await targetWindows(draw, windows, windows.d28);
    if (draw.baseline.impressions < MIN_TARGET_IMPRESSIONS) return { ...reading, raw: null, reason: 'volume' };
    if (!maps.afterPages.has(maps.target)) return { ...reading, raw: { log: MISSING_LOG, missing: true } };
    return { ...reading, raw: rawOf(draw, maps.afterPages.get(maps.target), maps) };
  }

  async function measureGsc(entry, key) {
    const windows = windowsFor(entry.merged_at);
    const window = windows[key];
    const reading = { measured_at: today, window };

    if (entry.kind === 'new') {
      const { pages } = await windowPages(window);
      return { ...reading, ...sumMetrics(entry.urls.map(u => pages.get(normalizeUrl(u)) ?? NONE)) };
    }

    if (isOverlap(entry, changes.entries, { startDate: windows.baseline.startDate, endDate: window.endDate })) {
      return { ...reading, verdict: 'insufficient_data', reason: 'overlap' };
    }
    const maps = await targetWindows(entry, windows, window);
    const { baselinePages, baselineOthers, afterPages, afterOthers, target, touched } = maps;
    // A row with small numbers is a real value; no row at all is not a zero.
    if (entry.baseline.impressions > 0 && !afterPages.has(target)) {
      return { ...reading, verdict: 'insufficient_data', reason: 'missing' };
    }
    const after = afterPages.get(target) ?? NONE;

    // Fewer than 12 landing controls: the other URLs of the site join them (blog, home, tools), a looser
    // comparison that is marked on the reading and never leads to a revert.
    const { controls, fromSite } = buildControls({
      baselineImpressions: entry.baseline.impressions,
      isOverlay: parseOverlayKey(entry.slug) !== null,
      locale: def,
      touched,
      baselinePages, baselineOthers, afterPages, afterOthers,
    });
    const verdict = verdictFor({ target: { before: entry.baseline, after }, controls, siteControls: fromSite });
    // Raw effect against the rest of the site, for the pooled comparison of draws.
    const raw = rawOf(entry, after, maps);

    return { ...reading, ...after, ...verdict, raw, ...(fromSite ? { controls_source: 'site' } : {}) };
  }

  let due = 0;
  let dirty = false;
  const fresh = new Set();
  const changed = [];
  // Entries and draws in one list by the day their first reading falls due, so `maxReadings` and the deadline
  // cut both alike.
  const dayOf = (item) => item.merged_at ?? item.drawn_at;
  const work = [...changes.entries, ...changes.draws].sort((a, b) => windowsFor(dayOf(a)).d28.endDate.localeCompare(windowsFor(dayOf(b)).d28.endDate));
  for (const entry of work) {
    const isDraw = changes.draws.includes(entry);
    const windows = windowsFor(dayOf(entry));
    for (const key of isDraw ? DRAW_READINGS : READINGS) {
      if (entry.unmapped) break;
      if (entry.readings[key] || !isDue(windows[key], today)) continue;
      if (isUnmapped(entry)) {
        entry.unmapped = true;
        dirty = true;
        warnings.push(`Measurement of ${entry.slug} skipped: its URL maps to no landing page`);
        break;
      }
      if (due >= maxReadings || Date.now() >= deadline) break;
      due++;
      try {
        entry.readings[key] = isDraw ? await measureDraw(entry) : await measureEntry(entry, key);
        fresh.add(entry.readings[key]);
        dirty = true;
        changed.push({ slug: entry.slug, kind: isDraw ? 'draw' : entry.kind, reading: key, verdict: entry.readings[key].verdict ?? null });
      } catch (e) {
        warnings.push(`Measurement of ${entry.slug} (${key}) failed: ${e.message}`);
      }
      // d56 only after d28 exists, so the revert rule sees both readings in order.
      if (!entry.readings[key]) break;
    }
    // Gaps from an earlier Rybbit outage: only the field is filled in, verdict and GSC values stay.
    if (rybbitOn && !entry.unmapped && !isDraw) {
      for (const key of READINGS) {
        const reading = entry.readings[key];
        const gap = reading?.rybbit === null || (reading?.rybbit && (reading.rybbit.macro === null || reading.rybbit.micro === null));
        if (!gap || fresh.has(reading) || reading.window.endDate < addDays(today, -BACKFILL_DAYS)) continue;
        const filled = await rybbitFor(entry, reading.window);
        if (filled !== null && JSON.stringify(filled) !== JSON.stringify(reading.rybbit)) {
          reading.rybbit = filled;
          dirty = true;
        }
      }
    }
    if (['rewrite', 'snippet', 'faq'].includes(entry.kind) && !entry.revert_candidate && isRevertCandidate(entry)) {
      entry.revert_candidate = true;
      dirty = true;
      warnings.push(`Revert candidate: ${entry.slug} measured negative after 28 and 56 days (${entry.pr_url})`);
    }
  }

  if (dirty && !dryRun) {
    try {
      saveChanges(changes, cwd);
    } catch (e) {
      warnings.push(`Change ledger not saved: ${e.message}`);
    }
  }
  if (changed.length > 0) console.log(chalk.gray(`  Measured ${changed.length} of ${due} due reading(s).`));

  const readings = changes.entries.flatMap(e => READINGS.map(k => e.readings[k]).filter(r => r?.verdict));
  const tally = (field, values) => Object.fromEntries(values.map(v => [v, readings.filter(r => r[field] === v).length]));
  return {
    entries: changes.entries.length,
    due,
    measured: changed.length,
    verdicts: tally('verdict', ['positive', 'neutral', 'negative', 'insufficient_data']),
    insufficient_by_reason: {
      ...tally('reason', ['volume', 'control', 'dispersion', 'overlap', 'missing']),
      unmapped: changes.entries.filter(e => e.unmapped).length,
    },
    revert_candidates: changes.entries.filter(e => e.revert_candidate).map(e => e.slug),
    changed,
  };
}
