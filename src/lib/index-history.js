import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { isIndexed } from './index-status.js';

// One row per day on which the index counts changed, plus a weekly heartbeat. The snapshot in
// seo/index-status.json keeps old lastCrawlTime values, so crawl recency lives here.
export const INDEX_HISTORY_FILE = 'seo/index-history.jsonl';

const HEARTBEAT_DAYS = 7;
const CRAWL_WINDOW_DAYS = 30;
const DAY_MS = 86400000;
const COUNT_FIELDS = ['total', 'indexed', 'crawled_not_indexed', 'discovered', 'unknown_to_google', 'other'];

const dayMs = (date) => Date.parse(`${date}T00:00:00Z`);
const utcDate = (time) => new Date(time).toISOString().slice(0, 10);

/**
 * Counts live inspection entries for `date` (YYYY-MM-DD, UTC). An `unknown` entry (quota ran out)
 * is not judged: it is `unchecked`, and not part of `total`. `last_crawl` is the newest
 * lastCrawlTime as a date, `crawled_30d` the entries crawled in the 30 days up to `date`.
 */
export function summarize(entries, date) {
  const row = { date, total: 0, indexed: 0, crawled_not_indexed: 0, discovered: 0, unknown_to_google: 0, other: 0, unchecked: 0, last_crawl: null, crawled_30d: 0 };
  const from = dayMs(date) - CRAWL_WINDOW_DAYS * DAY_MS;
  const to = dayMs(date) + DAY_MS;
  let newest = null;
  for (const e of entries) {
    if (e.coverageState === 'unknown') { row.unchecked++; continue; }
    row.total++;
    const state = String(e.coverageState ?? '');
    if (isIndexed(e)) row.indexed++;
    else if (state.startsWith('Crawled - currently not indexed')) row.crawled_not_indexed++;
    else if (state.startsWith('Discovered - currently not indexed')) row.discovered++;
    else if (state.startsWith('URL is unknown to Google')) row.unknown_to_google++;
    else row.other++;
    const crawled = e.lastCrawlTime ? Date.parse(e.lastCrawlTime) : NaN;
    if (Number.isNaN(crawled)) continue;
    if (newest === null || crawled > newest) newest = crawled;
    if (crawled >= from && crawled < to) row.crawled_30d++;
  }
  if (newest !== null) row.last_crawl = utcDate(newest);
  return row;
}

/** Rows sorted by date. A missing file is no history, a line that does not parse is skipped. */
export function loadHistory(cwd = process.cwd()) {
  const path = join(cwd, INDEX_HISTORY_FILE);
  if (!existsSync(path)) return [];
  const rows = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      if (row && typeof row.date === 'string') rows.push(row);
    } catch { /* a damaged line must not hide the rest */ }
  }
  return sortRows(rows);
}

export function sortRows(rows) {
  return [...rows].sort((a, b) => a.date.localeCompare(b.date));
}

/** Rewrites the file with `rows` sorted by date, one JSON object per line. */
export function saveHistory(cwd, rows) {
  const path = join(cwd, INDEX_HISTORY_FILE);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, sortRows(rows).map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8');
}

/**
 * Adds `row` when a count differs from the newest row or the newest row is 7 days old or more.
 * A row for a date already in the file replaces it. A row with unchecked entries is skipped, so a
 * quota-cut day never looks like a deindexing. Returns true when the file was written.
 */
export function appendHistory(cwd, row) {
  if (row.unchecked > 0) return false;
  const rows = loadHistory(cwd);
  const newest = rows.at(-1);
  const changed = !newest || COUNT_FIELDS.some(f => newest[f] !== row[f]);
  const stale = newest && dayMs(row.date) - dayMs(newest.date) >= HEARTBEAT_DAYS * DAY_MS;
  if (!changed && !stale) return false;
  saveHistory(cwd, [...rows.filter(r => r.date !== row.date), row]);
  return true;
}
