import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { google } from 'googleapis';
import { getAuth, rethrowWithAuthHint } from './gsc.js';
import { format } from './date.js';

export const INDEX_STATUS_FILE = 'seo/index-status.json';

// Google's URL Inspection API allows 2000 inspections/day and 600/minute per
// property (developers.google.com/webmaster-tools/limits). A 150 ms gap keeps a
// run under 400/minute even with instant answers; it was 1 s, which made a
// 500-URL sitemap take over 8 minutes every day.
const INSPECTION_DELAY_MS = 150;

// One inspection takes about 6.5 s, so one at a time made the daily workflow take 11 to 13 minutes.
const INSPECTION_CONCURRENCY = 5;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// A 5xx from Google ("Internal error encountered.", 2026-10-12) is usually gone seconds later;
// one retry keeps such a blip from failing the whole daily watch.
const RETRY_DELAY_MS = 5000;

function isServerError(e) {
  const status = Number(e?.code || e?.response?.status);
  return status >= 500 && status < 600;
}

function isQuotaError(e) {
  const status = e?.code || e?.response?.status;
  return status === 429 || /quota/i.test(String(e?.message || ''));
}

/**
 * Inspects each URL's index status via the Search Console API, up to
 * INSPECTION_CONCURRENCY requests at a time, their starts at least `delayMs`
 * apart. Results come back in the order of `urls`.
 * On a quota error no new request starts and every URL without a successful
 * answer is marked `unknown` rather than throwing away what was already
 * fetched: a partial snapshot still shows whether pages dropped out of the index.
 */
export async function fetchIndexStatus(config, urls, delayMs = INSPECTION_DELAY_MS, retryDelayMs = RETRY_DELAY_MS) {
  const auth = await getAuth();
  const sc = google.searchconsole({ version: 'v1', auth });

  const results = new Array(urls.length);
  let next = 0;
  let stopped = false;
  let gate = Promise.resolve();
  const startSlot = () => {
    const slot = gate;
    gate = slot.then(() => sleep(delayMs));
    return slot;
  };

  const inspect = async (url) => {
    const request = { requestBody: { inspectionUrl: url, siteUrl: config.gsc_property } };
    try {
      return await sc.urlInspection.index.inspect(request);
    } catch (e) {
      if (!isServerError(e) || stopped) throw e;
      await sleep(retryDelayMs);
      await startSlot();
      if (stopped) throw e;
      return sc.urlInspection.index.inspect(request);
    }
  };

  const worker = async () => {
    while (next < urls.length) {
      const i = next++;
      const url = urls[i];
      await startSlot();
      if (stopped) return;
      try {
        const res = await inspect(url);
        const r = res.data.inspectionResult?.indexStatusResult ?? {};
        results[i] = {
          url,
          coverageState: r.coverageState ?? null,
          lastCrawlTime: r.lastCrawlTime ?? null,
          verdict: r.verdict ?? null,
          robotsTxtState: r.robotsTxtState ?? null,
          indexingState: r.indexingState ?? null,
          googleCanonical: r.googleCanonical ?? null,
          userCanonical: r.userCanonical ?? null,
          pageFetchState: r.pageFetchState ?? null,
        };
      } catch (e) {
        // A request that was in flight when the run stopped changes nothing any more.
        if (stopped) return;
        stopped = true;
        if (!isQuotaError(e)) rethrowWithAuthHint(e);
      }
    }
  };

  await Promise.all(Array.from({ length: INSPECTION_CONCURRENCY }, worker));

  return urls.map((url, i) => results[i] ?? { url, coverageState: 'unknown', lastCrawlTime: null, verdict: null, robotsTxtState: null, indexingState: null, googleCanonical: null, userCanonical: null, pageFetchState: null });
}

export function loadIndexStatus(cwd = process.cwd()) {
  const path = join(cwd, INDEX_STATUS_FILE);
  if (!existsSync(path)) return { version: 1, updated: null, entries: [] };
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    return { version: 1, updated: null, entries: [], ...parsed };
  } catch {
    return { version: 1, updated: null, entries: [] };
  }
}

/**
 * Writes the snapshot. An `unknown` entry (quota ran out) never replaces the
 * previous entry for that URL, and an entry whose verdict fields are unchanged
 * keeps the previous one (and with it the old `lastCrawlTime`). `updated` only
 * moves when the entries do, so an unchanged daily snapshot stays byte-identical
 * and is not committed again.
 */
export function saveIndexStatus(data, cwd = process.cwd()) {
  const path = join(cwd, INDEX_STATUS_FILE);
  const previous = loadIndexStatus(cwd);
  const previousByUrl = new Map(previous.entries.map(e => [e.url, e]));
  // Only the verdict fields count as a change: a recrawl moves lastCrawlTime alone
  // and must not make a state commit every day.
  const verdictOf = ({ lastCrawlTime: _crawled, ...verdict }) => JSON.stringify(verdict);
  data.entries = data.entries.map((e) => {
    const prev = previousByUrl.get(e.url);
    if (!prev) return e;
    return e.coverageState === 'unknown' || verdictOf(prev) === verdictOf(e) ? prev : e;
  });
  const unchanged = previous.updated && JSON.stringify(previous.entries) === JSON.stringify(data.entries);
  data.updated = unchanged ? previous.updated : format(new Date());
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

// Takes an inspection entry or a bare coverageState. The entry's `verdict` decides when
// Google sent one: PASS is "Valid" (indexed), NEUTRAL "Excluded" and FAIL "Error", so a
// noindex, a 404, a redirect or another canonical are not indexed either.
// Without a verdict (old snapshots, quota placeholders) the wording decides, and that
// wording is Google's, not ours, and has drifted before: a page is "not indexed" when
// coverageState starts with one of
//   - "Crawled - currently not indexed"
//   - "Discovered - currently not indexed"
//   - "URL is unknown to Google"
// Anything else (e.g. "Submitted and indexed") counts as indexed.
const NOT_INDEXED_PREFIXES = [
  'Crawled - currently not indexed',
  'Discovered - currently not indexed',
  'URL is unknown to Google',
];
const VERDICTS = ['PASS', 'NEUTRAL', 'FAIL'];

export function isIndexed(entryOrState) {
  const entry = typeof entryOrState === 'object' && entryOrState !== null ? entryOrState : { coverageState: entryOrState };
  if (VERDICTS.includes(entry.verdict)) return entry.verdict === 'PASS';
  const state = String(entry.coverageState ?? '');
  return !NOT_INDEXED_PREFIXES.some(prefix => state.startsWith(prefix));
}

/**
 * Compares two snapshots by URL. With no previous snapshot (first run), every
 * URL is a baseline rather than "newly dropped" — otherwise day one always
 * reports a mass deindexing that never happened.
 */
export function diffIndexStatus(previous, current) {
  const result = { newlyIndexed: [], newlyDropped: [], stillMissing: [], unchanged: 0 };
  const previousByUrl = new Map((previous?.entries ?? []).map(e => [e.url, e]));

  for (const entry of current) {
    // No entry for this URL last time (including the very first run, when
    // `previous` has no entries at all) — nothing to compare against, so it
    // cannot be "newly dropped".
    const prev = previousByUrl.get(entry.url);
    const nowIndexed = isIndexed(entry);

    if (!prev) {
      result.unchanged++;
      continue;
    }

    const wasIndexed = isIndexed(prev);
    if (nowIndexed && !wasIndexed) {
      result.newlyIndexed.push(entry.url);
    } else if (!nowIndexed && wasIndexed) {
      result.newlyDropped.push(entry.url);
    } else if (!nowIndexed && !wasIndexed) {
      result.stillMissing.push(entry.url);
    } else {
      result.unchanged++;
    }
  }

  return result;
}
