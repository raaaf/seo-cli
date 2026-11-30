import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { addDays, aggregatePages } from './measure.js';

// Weekly traffic per landing page, so a trend can be read long after the daily numbers are gone. One row per
// week (ending Sunday) and landing page, plus one `_site` row with the totals of the whole property.
// Pure except load/save; GSC access lives in steps/watch.js.

export const PAGE_HISTORY_FILE = 'seo/page-history.jsonl';
export const SITE_ROW = '_site';
// Google keeps 16 months; this many weeks back from today are kept filled.
export const HISTORY_WEEKS = 70;
// GSC data lags by about three days, a week is only complete after that.
const GSC_LAG_DAYS = 3;

/** Existing rows; an unreadable line is dropped with a warning, a missing file is empty. */
export function loadPageHistory(cwd, warnings = []) {
  const path = join(cwd, PAGE_HISTORY_FILE);
  if (!existsSync(path)) return [];
  const rows = [];
  for (const line of readFileSync(path, 'utf8').split('\n').filter(Boolean)) {
    try {
      rows.push(JSON.parse(line));
    } catch {
      warnings.push(`${PAGE_HISTORY_FILE} had an unreadable line, dropped`);
    }
  }
  return rows;
}

/** Sorted by week, then page; written only when the content changes, so a quiet week leaves the file alone. */
export function savePageHistory(rows, cwd) {
  const path = join(cwd, PAGE_HISTORY_FILE);
  const sorted = [...rows].sort((a, b) => (a.week === b.week ? (a.page < b.page ? -1 : a.page > b.page ? 1 : 0) : a.week < b.week ? -1 : 1));
  const content = sorted.map(r => JSON.stringify(r)).join('\n') + '\n';
  if (existsSync(path) && readFileSync(path, 'utf8') === content) return;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, 'utf8');
}

/** Sunday that ends `week`'s window: the newest complete week ends on the last Sunday at least 3 days back. */
function newestWeekEnd(today) {
  const day = addDays(today, -GSC_LAG_DAYS);
  return addDays(day, -new Date(`${day}T00:00:00Z`).getUTCDay());
}

/** The Mon-Sun window of a week given by its Sunday. */
export const weekWindow = (week) => ({ startDate: addDays(week, -6), endDate: week });

/** Complete weeks of the last 70 that have no row yet, newest first, at most `limit`. */
export function missingWeeks(rows, today, limit) {
  const have = new Set(rows.filter(r => r.page === SITE_ROW).map(r => r.week));
  const end = newestWeekEnd(today);
  const missing = [];
  for (let i = 0; i < HISTORY_WEEKS && missing.length < limit; i++) {
    const week = addDays(end, -7 * i);
    if (!have.has(week)) missing.push(week);
  }
  return missing;
}

/**
 * Rows of one week from the GSC page rows of its window. `isLanding(url)` picks the landing pages; the `_site`
 * row sums every row, so it also holds the blog, the home page and the rest. A week without any impression
 * still gets its `_site` row, so it counts as filled.
 */
export function weekRows(week, gscRows, isLanding) {
  const round = (n) => Math.round(n * 100) / 100;
  const pages = [];
  let clicks = 0;
  let impressions = 0;
  let weightedPosition = 0;
  for (const [url, m] of aggregatePages(gscRows)) {
    clicks += m.clicks;
    impressions += m.impressions;
    weightedPosition += m.position * m.impressions;
    if (isLanding(url)) pages.push({ week, page: url, clicks: m.clicks, impressions: m.impressions, position: round(m.position) });
  }
  const site = { week, page: SITE_ROW, clicks, impressions, position: impressions ? round(weightedPosition / impressions) : 0 };
  return [site, ...pages];
}

/**
 * Traffic of the newest 4 weeks against the 4 before, from the rows: `site` totals and the `movers` (landing
 * pages by absolute click change). Null until 8 weeks exist.
 */
export function trendOf(rows, weeks = 4) {
  const ends = [...new Set(rows.filter(r => r.page === SITE_ROW).map(r => r.week))].sort();
  if (ends.length < weeks * 2) return null;
  const current = new Set(ends.slice(-weeks));
  const previous = new Set(ends.slice(-weeks * 2, -weeks));
  const sum = (set, filter) => rows.filter(r => set.has(r.week) && filter(r)).reduce((s, r) => ({ clicks: s.clicks + r.clicks, impressions: s.impressions + r.impressions }), { clicks: 0, impressions: 0 });
  const site = { current: sum(current, r => r.page === SITE_ROW), previous: sum(previous, r => r.page === SITE_ROW) };

  const clicksBy = (set) => {
    const by = new Map();
    for (const r of rows) if (r.page !== SITE_ROW && set.has(r.week)) by.set(r.page, (by.get(r.page) ?? 0) + r.clicks);
    return by;
  };
  const now = clicksBy(current);
  const before = clicksBy(previous);
  const movers = [...new Set([...now.keys(), ...before.keys()])]
    .map(url => ({ url, from: before.get(url) ?? 0, to: now.get(url) ?? 0 }))
    .map(m => ({ ...m, delta: m.to - m.from }))
    .filter(m => m.delta !== 0)
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  return { weeks, ends: { from: ends.at(-weeks * 2), to: ends.at(-1) }, site, movers };
}
