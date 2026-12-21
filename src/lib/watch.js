import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { addDays, windowsFor, isDue } from './measure.js';
import { isIndexed } from './index-status.js';
import { AI_BOTS } from './ai-crawlers.js';

// Rules of the watcher: traffic windows, thresholds, alert state. Pure except
// loadAlerts/saveAlerts; GSC access lives in steps/watch.js.

export const ALERTS_FILE = 'seo/alerts.json';

// Landing page impressions in the comparison window below this are too thin to judge a drop.
export const MIN_IMPRESSIONS = 200;
// Hysteresis: opens after 2 consecutive days above 40 percent loss, resolves below 25 percent.
const DROP_OPEN = 0.4;
// An open alert resolves once the week is back at 75 percent of the volume it was measured against.
const RESOLVE_SHARE = 1 - 0.25;
const OPEN_AFTER_DAYS = 2;
const BLIND_AFTER_FAILURES = 2;
// GSC data lags by about three days.
const GSC_LAG_DAYS = 3;
// Site level: judged only with enough verdicts, opens below 20 percent indexed, resolves from 50 percent.
const SITE_MIN_URLS = 5;
const SITE_OPEN_BELOW = 0.2;
const SITE_RESOLVE_FROM = 0.5;
// A merged page that is still missing live opens `not_deployed` on the second day in a row.
const DEPLOY_OPEN_AFTER_DAYS = 2;
// Bing: same two-day hysteresis for crawl issues and coverage; a silent Bing gap surfaces after 3 days without a success.
const BING_OPEN_AFTER_DAYS = 2;
const BING_MIN_URLS = 5;
const BING_OPEN_BELOW = 0.2;
const BING_RESOLVE_FROM = 0.5;
const BING_BLIND_AFTER_DAYS = 3;
const BING_ISSUE_URLS_SHOWN = 3;
const BING_ALERT_IDS = ['bing_blind', 'bing_crawl_issues', 'bing_site_not_crawled'];
// Health: the weekly run is older than 9 days, or a due reading is still empty 7 days after it fell due.
const RUN_STALE_DAYS = 9;
const MEASURE_GRACE_DAYS = 7;
// AI crawlers and structured data: a live block or a page finding opens on the second run in a row; a robots.txt block at once.
const CRAWL_OPEN_AFTER_RUNS = 2;
const SEARCH_BOTS = AI_BOTS.filter(b => b.kind === 'search').map(b => b.token);
const BLOCKED_PATHS_SHOWN = 5;
const byKey = (key) => (a, b) => (a[key] < b[key] ? -1 : 1);
const sortedEntries = (obj) => Object.fromEntries(Object.entries(obj).sort(([a], [b]) => (a < b ? -1 : 1)));

export function emptyAlerts() {
  return { version: 1, open: [], known_indexed: [], traffic_pending: null, failures: 0 };
}

export function loadAlerts(cwd, warnings) {
  const path = join(cwd, ALERTS_FILE);
  if (!existsSync(path)) return emptyAlerts();
  try {
    return { ...emptyAlerts(), ...JSON.parse(readFileSync(path, 'utf8')) };
  } catch (e) {
    warnings.push(`${ALERTS_FILE} unreadable, starting from empty alerts: ${e.message}`);
    return emptyAlerts();
  }
}

// Written only when the content changes, so a quiet day leaves the file as it is.
export function saveAlerts(state, cwd) {
  const path = join(cwd, ALERTS_FILE);
  const content = JSON.stringify(state, null, 2) + '\n';
  if (existsSync(path) && readFileSync(path, 'utf8') === content) return;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, 'utf8');
}

// One more consecutive day for a pending condition: counted once per day, restarts after a gap.
const bumpPending = (seen, today) => (
  seen?.date === today ? seen : { count: seen?.date === addDays(today, -1) ? seen.count + 1 : 1, date: today }
);

/** The last 7 complete days (ending today-3) against the 7 days before them. */
export function trafficWindows(today) {
  const end = addDays(today, -GSC_LAG_DAYS);
  return {
    current: { startDate: addDays(end, -6), endDate: end },
    previous: { startDate: addDays(end, -13), endDate: addDays(end, -7) },
  };
}

/** Impression change between two sets of landing page rows. `insufficient` below the volume floor. */
export function trafficChange(currentRows, previousRows) {
  const sum = (rows) => rows.reduce((n, r) => n + r.impressions, 0);
  const current = sum(currentRows);
  const previous = sum(previousRows);
  if (previous < MIN_IMPRESSIONS) return { status: 'insufficient', current, previous, drop: null };
  return { status: 'ok', current, previous, drop: (previous - current) / previous };
}

// Against the volume the alert opened with, so a week that fell under the volume floor can still resolve.
// An alert without a reference (opened before it was stored) falls back to the plain comparison.
function trafficRecovered(alert, traffic) {
  if (alert.reference) return traffic.current >= alert.reference * RESOLVE_SHARE;
  return traffic.status === 'ok' && traffic.drop < 1 - RESOLVE_SHARE;
}

const seenIndexed = (e) => e.coverageState !== 'unknown' && isIndexed(e);

/** URLs that were seen indexed once and are not indexed now. A URL without an entry or with an unknown one is not judged. */
export function deindexedUrls(entries, knownIndexed) {
  const byUrl = new Map(entries.map(e => [e.url, e]));
  return knownIndexed.filter((url) => {
    const e = byUrl.get(url);
    return e && !isIndexed(e);
  });
}

// Bing part of one run, on `next.bing` (`crawled` booleans per sitemap URL, `issues_pending`, `site_pending`, `last_ok`).
// `bing.error` (a failed call) only feeds `bing_blind`; it never touches the other alerts and never counts as a failed check.
function evaluateBing(next, bing, { today, open, close, isOpen }) {
  const state = { ...next.bing };
  delete state.site_missing_warned;
  next.bing = state;
  if (bing.error) {
    state.last_ok ??= today;
    if (bing.error === 'key_rejected' || addDays(state.last_ok, BING_BLIND_AFTER_DAYS) <= today) {
      open('bing_blind', 'bing_blind', bing.error === 'key_rejected' ? 'Bing rejected the API key' : `no successful Bing call since ${state.last_ok}`);
    }
    return;
  }
  state.last_ok = today;
  close('bing_blind');

  const inSitemap = new Set(bing.urls);
  state.crawled = Object.fromEntries(Object.entries({ ...state.crawled, ...bing.crawled }).filter(([url]) => inSitemap.has(url)).sort(([a], [b]) => (a < b ? -1 : 1)));

  if (!bing.issues.length) {
    delete state.issues_pending;
    close('bing_crawl_issues');
  } else if (!isOpen('bing_crawl_issues')) {
    state.issues_pending = bumpPending(state.issues_pending, today);
    if (state.issues_pending.count >= BING_OPEN_AFTER_DAYS) {
      open('bing_crawl_issues', 'bing_crawl_issues', `${bing.issues.length} sitemap URL(s) with Bing crawl issues, first: ${bing.issues.slice(0, BING_ISSUE_URLS_SHOWN).join(', ')}`);
      delete state.issues_pending;
    }
  }

  const judged = Object.values(state.crawled);
  if (judged.length >= BING_MIN_URLS) {
    const crawled = judged.filter(Boolean).length;
    const share = crawled / judged.length;
    if (share >= BING_OPEN_BELOW) delete state.site_pending;
    if (share >= BING_RESOLVE_FROM) close('bing_site_not_crawled');
    if (share < BING_OPEN_BELOW && !isOpen('bing_site_not_crawled')) {
      state.site_pending = bumpPending(state.site_pending, today);
      if (state.site_pending.count >= BING_OPEN_AFTER_DAYS) {
        open('bing_site_not_crawled', 'bing_site_not_crawled', { crawled, total: judged.length });
        delete state.site_pending;
      }
    }
  }
}

// Writes `value` under `key` of the state, or removes the key when it is empty, so an idle check leaves no trace in the file.
function putState(next, key, value) {
  for (const k of Object.keys(value)) if (!Object.keys(value[k]).length) delete value[k];
  if (Object.keys(value).length) next[key] = value;
  else delete next[key];
}

// AI crawler part of one run, on `next.ai_crawlers` (`pending[token]` live blocks counting up, `ok_seen[token]` once a
// bot got through live). `aiCrawlers.bots` has the bots' `robots`/`live` verdicts, `ignore` the tokens left out.
// A live block counts only for bots that were `ok` from this runner before (a firewall rule that only hits spoofed
// user agents is no alert). Whatever a run cannot decide keeps its entry from the open alert.
function evaluateAiCrawlers(next, { bots, ignore }, { today, settle, alertDetail }) {
  const pending = { ...next.ai_crawlers?.pending };
  const okSeen = { ...next.ai_crawlers?.ok_seen };
  const previous = new Map((alertDetail('ai_crawler_blocked') ?? []).map(d => [d.token, d]));
  const blocked = [];
  for (const token of SEARCH_BOTS.filter(t => !ignore.includes(t))) {
    const bot = bots.find(b => b.token === token) ?? {};
    const prev = previous.get(token);
    if (bot.live === 'ok') {
      okSeen[token] = true;
      delete pending[token];
    }
    if (bot.live === 'blocked' && !okSeen[token]) delete pending[token];
    // A robots.txt verdict is deterministic: a robots entry drops once robots.txt allows the bot, whatever the live fetch says.
    let entry = prev?.via === 'robots' && bot.robots === 'allowed' ? null : prev;
    if (bot.robots === 'blocked') {
      entry = { token, via: 'robots', paths: bot.paths.slice(0, BLOCKED_PATHS_SHOWN) };
    } else if (bot.live === 'blocked' && okSeen[token]) {
      if (prev?.via === 'live') {
        entry = { token, via: 'live', status: bot.status };
      } else {
        pending[token] = bumpPending(pending[token], today);
        if (pending[token].count >= CRAWL_OPEN_AFTER_RUNS) {
          entry = { token, via: 'live', status: bot.status };
          delete pending[token];
        }
      }
    } else if (bot.live === 'ok' && bot.robots !== 'unknown') {
      entry = null;
    }
    if (entry) blocked.push(entry);
  }
  // `ok_seen` survives an ignore, so un-ignoring a bot keeps its history; only the pending count is dropped.
  const keep = (map, skip = []) => sortedEntries(Object.fromEntries(Object.entries(map).filter(([t]) => SEARCH_BOTS.includes(t) && !skip.includes(t))));
  putState(next, 'ai_crawlers', { pending: keep(pending, ignore), ok_seen: keep(okSeen) });
  settle('ai_crawler_blocked', blocked.sort(byKey('token')));
}

// Structured data part, on `next.structured_data.pending[slug]`. `results` is `[{ slug, codes }]` for the pages fetched
// today (`codes` null: could not be judged), `slugs` every landing page still on disk; others fall out of detail and state.
// A page joins the alert on its second run in a row with a finding; undecided pages keep their entry.
function evaluateStructuredData(next, { slugs, results }, { today, settle, alertDetail }) {
  const onDisk = new Set(slugs);
  const pending = Object.fromEntries(Object.entries(next.structured_data?.pending ?? {}).filter(([slug]) => onDisk.has(slug)));
  const previous = new Map((alertDetail('structured_data') ?? []).filter(d => onDisk.has(d.slug)).map(d => [d.slug, d]));
  const findings = new Map(previous);
  for (const { slug, codes } of results.filter(r => onDisk.has(r.slug))) {
    if (codes === null) continue;
    if (!codes.length) {
      delete pending[slug];
      findings.delete(slug);
    } else if (previous.has(slug)) {
      findings.set(slug, { slug, codes });
    } else {
      pending[slug] = bumpPending(pending[slug], today);
      if (pending[slug].count >= CRAWL_OPEN_AFTER_RUNS) {
        findings.set(slug, { slug, codes });
        delete pending[slug];
      }
    }
  }
  putState(next, 'structured_data', { pending: sortedEntries(pending) });
  settle('structured_data', [...findings.values()].sort(byKey('slug')));
}

// One log line for an alert. `detail` is a string for most alerts, `{ indexed|crawled, total }` for the site-level ones
// and an array of `{ token, via, ... }` / `{ slug, codes }` for the aggregated crawl alerts.
export function formatAlertDetail(detail) {
  if (Array.isArray(detail)) return detail.map(d => (typeof d === 'object' && d ? formatEntry(d) : String(d))).join('; ');
  if (detail && typeof detail === 'object') {
    const done = detail.indexed ?? detail.crawled;
    if (done !== undefined && detail.total !== undefined) return `${done} of ${detail.total} URLs ${'indexed' in detail ? 'indexed' : 'crawled'}`;
    return JSON.stringify(detail);
  }
  return String(detail);
}

function formatEntry(entry) {
  if (entry.token) return `${entry.token} via ${entry.via}${entry.status ? ` (${entry.status})` : ''}${entry.paths?.length ? ` ${entry.paths.join(', ')}` : ''}`;
  if (entry.slug) return `${entry.slug}: ${(entry.codes ?? []).join(', ')}`;
  return JSON.stringify(entry);
}

// Open and close on `next` (mutated), collecting what opened and what resolved.
function alertHelpers(next, today) {
  const opened = [];
  const resolved = [];
  const isOpen = (id) => next.open.some(a => a.id === id);
  const open = (id, kind, detail, extra = {}) => {
    if (isOpen(id)) return;
    const alert = { id, kind, since: today, detail, ...extra };
    next.open.push(alert);
    opened.push(alert);
  };
  const close = (id, reason) => {
    const alert = next.open.find(a => a.id === id);
    if (!alert) return;
    next.open = next.open.filter(a => a !== alert);
    resolved.push(reason ? { ...alert, reason } : alert);
  };
  return { opened, resolved, isOpen, open, close };
}

/**
 * Applies one watch run to the alert state. `entries` is the current index
 * snapshot, `traffic` the result of `trafficChange`; null for either means that
 * check failed, which leaves its alerts as they are and counts towards
 * `watch_blind`. Returns { state, opened, resolved }: the caller reports only those two.
 *
 * `liveChecks` is `[{ key, url, ok }]` for merged pages and overlays that should be live, or
 * null when deploy checks are off (alerts left alone). `ok: null` means the check could not
 * decide (server error, fetch failure) and changes nothing; `removed: true` (the file left the
 * repo) resolves the alert with reason `removed`, `shadowed: true` (an overlay whose every field the
 * site sets itself, see `isLive`) with reason `shadowed`. An open alert stays open until a check
 * succeeds, so the caller keeps listing it after its PR left the check window. State: `deploy_pending[key]`, present only while a check is pending.
 *
 * `bing` is null when Bing does not know the site (state and alerts untouched), `{ disabled: true }` when Bing is off or has
 * no key (its open alerts close with reason `bing_disabled`),
 * `{ error }` for a failed Bing call, else `{ urls, issues, crawled }`: the sitemap URLs, those with
 * crawl issues and today's crawled booleans. Bing never counts towards `failures`.
 *
 * `aiCrawlers` and `structuredData` follow the same convention (`null`: untouched, `{ disabled: true }`: their alerts
 * close with reason `<check>_disabled`, else `{ bots, ignore }` resp. `{ slugs, results }`, see the evaluators). Neither
 * counts towards `failures`. An open alert whose detail changed is listed in `updated`.
 */
export function evaluateWatch(state, { today, entries, traffic, liveChecks = null, bing = null, aiCrawlers = null, structuredData = null }) {
  const next = { ...emptyAlerts(), ...state, open: [...(state.open ?? [])] };
  const { opened, resolved, isOpen, open, close } = alertHelpers(next, today);
  const updated = [];
  const alertDetail = (id) => next.open.find(a => a.id === id)?.detail;
  // One aggregated alert per check: opens with its detail, follows a changed detail, closes when it is empty.
  const settle = (id, detail) => {
    const alert = next.open.find(a => a.id === id);
    if (!detail.length) return close(id);
    if (!alert) return open(id, id, detail);
    if (JSON.stringify(alert.detail) === JSON.stringify(detail)) return;
    const changed = { ...alert, detail };
    next.open = next.open.map(a => (a === alert ? changed : a));
    updated.push(changed);
  };

  if (entries) {
    // The entries are the current sitemap: a URL that left it is no longer ours to watch.
    const inSitemap = new Set(entries.map(e => e.url));
    next.known_indexed = [...new Set([...next.known_indexed, ...entries.filter(seenIndexed).map(e => e.url)])].filter(url => inSitemap.has(url)).sort();
    const dropped = deindexedUrls(entries, next.known_indexed);
    for (const url of dropped) open(`deindexed:${url}`, 'deindexed', url);
    for (const alert of next.open.filter(a => a.kind === 'deindexed' && !dropped.includes(a.detail))) {
      close(alert.id, inSitemap.has(alert.detail) ? undefined : 'removed_from_sitemap');
    }

    // Independent of known_indexed: a site that was never indexed has nothing to lose per URL.
    const judged = entries.filter(e => e.coverageState !== 'unknown');
    if (judged.length >= SITE_MIN_URLS) {
      const indexed = judged.filter(e => isIndexed(e)).length;
      const share = indexed / judged.length;
      if (share < SITE_OPEN_BELOW) open('site_not_indexed', 'site_not_indexed', { indexed, total: judged.length });
      else if (share >= SITE_RESOLVE_FROM) close('site_not_indexed');
    }
  }

  const trafficDrop = next.open.find(a => a.id === 'traffic_drop');
  if (trafficDrop && traffic) {
    if (trafficRecovered(trafficDrop, traffic)) close('traffic_drop');
  } else if (traffic?.status === 'insufficient') {
    next.traffic_pending = null;
  } else if (traffic?.status === 'ok') {
    if (traffic.drop > DROP_OPEN) {
      next.traffic_pending = bumpPending(next.traffic_pending, today);
      if (next.traffic_pending.count >= OPEN_AFTER_DAYS) {
        open('traffic_drop', 'traffic_drop', `${Math.round(traffic.drop * 100)} percent fewer landing page impressions (${traffic.current} vs ${traffic.previous} in the 7 days before)`, { reference: traffic.previous });
        next.traffic_pending = null;
      }
    } else {
      next.traffic_pending = null;
    }
  }

  if (liveChecks) {
    const pending = { ...(next.deploy_pending ?? {}) };
    const listed = new Set(liveChecks.map(c => c.key));
    for (const { key, url, ok, removed, shadowed } of liveChecks) {
      const id = `not_deployed:${key}`;
      if (removed || shadowed) {
        delete pending[key];
        close(id, removed ? 'removed' : 'shadowed');
        continue;
      }
      if (ok === null) continue;
      if (ok) {
        delete pending[key];
        close(id);
      } else if (!isOpen(id)) {
        pending[key] = bumpPending(pending[key], today);
        if (pending[key].count >= DEPLOY_OPEN_AFTER_DAYS) {
          open(id, 'not_deployed', url);
          delete pending[key];
        }
      }
    }
    for (const key of Object.keys(pending).filter(k => !listed.has(k))) delete pending[key];
    if (Object.keys(pending).length) next.deploy_pending = pending;
    else delete next.deploy_pending;
  }

  if (bing?.disabled) for (const id of BING_ALERT_IDS) close(id, 'bing_disabled');
  else if (bing) evaluateBing(next, bing, { today, open, close, isOpen });

  const crawlCtx = { today, settle, alertDetail };
  for (const [input, id, reason, evaluate, key] of [
    [aiCrawlers, 'ai_crawler_blocked', 'ai_crawlers_disabled', evaluateAiCrawlers, 'ai_crawlers'],
    [structuredData, 'structured_data', 'structured_data_disabled', evaluateStructuredData, 'structured_data'],
  ]) {
    if (input?.disabled) {
      for (const alert of next.open.filter(a => a.kind === id)) close(alert.id, reason);
      delete next[key];
    } else if (input) {
      evaluate(next, input, crawlCtx);
    }
  }

  if (!entries || !traffic) {
    next.failures += 1;
    if (next.failures >= BLIND_AFTER_FAILURES) open('watch_blind', 'watch_blind', `${next.failures} failed checks in a row, the watcher cannot see`);
  } else {
    next.failures = 0;
    close('watch_blind');
  }

  return { state: next, opened, resolved, updated };
}

/**
 * Due readings of the change ledger that are still empty `graceDays` after they fell due, as
 * `"<slug> <d28|d56>"`. `entries` may hold draws (they carry `drawn_at` and an `arm`, and have a d28
 * reading only). Items that map to no landing page (`unmapped`) are never measured and skipped.
 */
export function overdueReadings(entries, today, graceDays = MEASURE_GRACE_DAYS) {
  const overdue = [];
  for (const entry of entries) {
    if (entry.unmapped) continue;
    const windows = windowsFor(entry.merged_at ?? entry.drawn_at);
    for (const key of entry.arm ? ['d28'] : ['d28', 'd56']) {
      if (!entry.readings?.[key] && isDue(windows[key], addDays(today, -graceDays))) overdue.push(`${entry.slug} ${key}`);
    }
  }
  return overdue;
}

/**
 * The watcher's own health, on top of `evaluateWatch`: `run_stale` (the weekly `seo run` did not run) and
 * `measurement_stale` (readings are due and stay empty). `health`: `paused`; `lastRunDate` (newest
 * `mode: run` line of `seo/runs.jsonl`, null without one: no alert); `hasImpressions` (the traffic check saw
 * landing page impressions, null when it failed: the alert stays as it is); `overdue` from `overdueReadings`.
 * Returns { state, opened, resolved }.
 */
export function evaluateHealth(state, { paused = false, lastRunDate = null, hasImpressions = null, overdue = [] }, today) {
  const next = { ...state, open: [...(state.open ?? [])] };
  const { opened, resolved, open, close } = alertHelpers(next, today);

  if (!paused && lastRunDate && addDays(lastRunDate, RUN_STALE_DAYS) < today) {
    open('run_stale', 'run_stale', `last seo run on ${lastRunDate}, more than ${RUN_STALE_DAYS} days ago`);
  } else {
    close('run_stale');
  }

  if (hasImpressions !== null) {
    if (hasImpressions && overdue.length) {
      open('measurement_stale', 'measurement_stale', `${overdue.length} due reading(s) empty for more than ${MEASURE_GRACE_DAYS} days, e.g. ${overdue[0]}`);
    } else {
      close('measurement_stale');
    }
  }
  return { state: next, opened, resolved };
}
