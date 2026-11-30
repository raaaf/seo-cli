import { readdirSync, readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { loadKeywords, KEYWORD_STATUS } from './keywords.js';
import { loadIndexStatus, isIndexed } from './index-status.js';
import { loadHistory } from './index-history.js';
import { loadPageHistory, trendOf } from './page-history.js';
import { loadAlerts } from './watch.js';
import { loadChanges } from './changes.js';

const NEAR_PAGE1_MIN_POSITION = 8;
const NEAR_PAGE1_MAX_POSITION = 20;

// Module-scope cache for rankingStats: keyed by resolved rankings directory path.
const rankingStatsCache = new Map();

// Minimal RFC-4180-ish CSV parser (handles quoted fields written by track.js).
function parseCsv(text) {
  const rows = [];
  let field = '';
  let row = [];
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
      continue;
    }
    if (c === '"') inQuotes = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      if (field !== '' || row.length) { row.push(field); rows.push(row); row = []; field = ''; }
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

function toRecords(text) {
  const rows = parseCsv(text);
  if (rows.length < 2) return [];
  const header = rows[0];
  return rows.slice(1).map(r => Object.fromEntries(header.map((h, i) => [h, r[i]])));
}

// Collapse duplicate url|query rows (track.js appends, so a same-day re-run
// can write the same row twice). Last occurrence wins.
function dedupeRows(rows) {
  const byKey = new Map();
  for (const r of rows) byKey.set(`${r.url}|${r.query}`, r);
  return [...byKey.values()];
}

function normalizeRow(r) {
  return {
    date: r.date,
    url: r.url,
    query: r.query,
    position: parseFloat(r.position),
    impressions: parseInt(r.impressions, 10) || 0,
    clicks: parseInt(r.clicks, 10) || 0,
    ctr: parseFloat(r.ctr) || 0,
  };
}

// Build snapshot metrics + week-over-week movers from the stored rankings CSVs.
function rankingStats(projectPath) {
  const dir = join(projectPath, 'seo/rankings');
  if (rankingStatsCache.has(dir)) return rankingStatsCache.get(dir);
  if (!existsSync(dir)) { rankingStatsCache.set(dir, null); return null; }
  const files = readdirSync(dir).filter(f => f.endsWith('.csv'));
  const rows = [];
  for (const f of files) {
    for (const rec of toRecords(readFileSync(join(dir, f), 'utf8'))) {
      if (rec.date && Number.isFinite(parseFloat(rec.position))) rows.push(normalizeRow(rec));
    }
  }
  if (!rows.length) { rankingStatsCache.set(dir, null); return null; }

  const dates = [...new Set(rows.map(r => r.date))].sort();
  const latest = dates[dates.length - 1];
  const earliest = dates[0];
  const latestRows = dedupeRows(rows.filter(r => r.date === latest));

  const movers = [];
  if (dates.length >= 2) {
    const key = r => `${r.url}|${r.query}`;
    const earliestRows = dedupeRows(rows.filter(r => r.date === earliest));
    const first = new Map(earliestRows.map(r => [key(r), r]));

    // Click totals per page, not per query, so a mover's page can be told
    // apart from a page whose drop is really the whole site moving.
    const clicksByUrl = (dateRows) => {
      const m = new Map();
      for (const r of dateRows) m.set(r.url, (m.get(r.url) || 0) + r.clicks);
      return m;
    };
    const fromClicks = clicksByUrl(earliestRows);
    const toClicks = clicksByUrl(latestRows);
    const urls = new Set([...fromClicks.keys(), ...toClicks.keys()]);
    const decayByUrl = new Map(
      classifyDecay([...urls].map(url => ({ url, from: fromClicks.get(url) || 0, to: toClicks.get(url) || 0 })))
        .map(p => [p.url, p.classification])
    );

    for (const r of latestRows) {
      const f = first.get(key(r));
      if (f) movers.push({ query: r.query, url: r.url, from: f.position, to: r.position, delta: f.position - r.position, pageDecay: decayByUrl.get(r.url) });
    }
    movers.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  }

  const result = { ...snapshotMetrics(latestRows), snapshotDate: latest, earliestDate: earliest, dateCount: dates.length, movers, live: false };
  rankingStatsCache.set(dir, result);
  return result;
}

function snapshotMetrics(rows) {
  const impressions = rows.reduce((s, r) => s + r.impressions, 0);
  const clicks = rows.reduce((s, r) => s + r.clicks, 0);
  const avgPos = rows.length ? rows.reduce((s, r) => s + r.position, 0) / rows.length : null;
  return { rows, impressions, clicks, avgPos, ctr: impressions ? clicks / impressions : 0 };
}

// How much worse a page's own proportional click loss has to be than the
// site's before it counts as its own decay rather than the site's. A margin,
// not equality, because pages never shrink in perfect lockstep with the site.
const SITEWIDE_MATCH_MARGIN = 0.5;

/**
 * Classify each page's click loss against the site's own loss over the same
 * period. `pages` is `{ url, from, to }` click totals for the two snapshots
 * being compared.
 *
 * A page that lost clicks while the whole site lost clicks is not decaying
 * on its own; it is a site-level event, and flagging it individually points
 * at the wrong page. One target site went from ~200 impressions a day to
 * zero over ten days, which would have made every one of its pages look
 * individually decayed. Only a page whose own loss is well past what the
 * sitewide trend explains is `page_specific`; a page not losing clicks at
 * all gets no classification.
 *
 * Pure and filesystem-free so it is testable without seeding CSVs.
 */
export function classifyDecay(pages) {
  const siteFrom = pages.reduce((s, p) => s + p.from, 0);
  const siteTo = pages.reduce((s, p) => s + p.to, 0);
  const siteRatio = siteFrom ? (siteTo - siteFrom) / siteFrom : 0; // negative = sitewide loss

  return pages.map(p => {
    const delta = p.to - p.from;
    if (delta >= 0) return { ...p, delta, classification: null };
    const pageRatio = p.from ? delta / p.from : -1;
    const classification = siteRatio < 0 && pageRatio >= siteRatio * (1 + SITEWIDE_MATCH_MARGIN)
      ? 'sitewide'
      : 'page_specific';
    return { ...p, delta, classification };
  });
}

// Derive actionable next steps from funnel + snapshot.
function buildSuggestions({ counts, backlog, rank, cutoff }) {
  const out = [];

  if (rank && rank.rows.length) {
    const bestByQuery = (rows) => {
      const m = new Map();
      for (const r of rows) {
        const prev = m.get(r.query);
        if (!prev || r.impressions > prev.impressions) m.set(r.query, r);
      }
      return [...m.values()];
    };

    const nearPage1 = bestByQuery(rank.rows.filter(r => r.position >= NEAR_PAGE1_MIN_POSITION && r.position <= NEAR_PAGE1_MAX_POSITION))
      .sort((a, b) => b.impressions - a.impressions || a.position - b.position)
      .slice(0, 3);
    for (const r of nearPage1) {
      out.push({ kind: 'near_page1', text: `Push "${r.query}" (pos ${r.position.toFixed(0)}, ${r.impressions} impr) onto page 1` });
    }

    const zeroClick = bestByQuery(rank.rows.filter(r => r.impressions >= 10 && r.clicks === 0))
      .sort((a, b) => b.impressions - a.impressions)
      .slice(0, 2);
    for (const r of zeroClick) {
      out.push({ kind: 'zero_click', text: `0 clicks on "${r.query}" despite ${r.impressions} impr (pos ${r.position.toFixed(0)}) — improve title/meta` });
    }

    const dropped = (rank.movers || []).filter(m => m.delta <= -5).slice(0, 2);
    for (const m of dropped) {
      out.push({ kind: 'dropped', text: `Ranking drop: "${m.query}" ${m.from.toFixed(0)}→${m.to.toFixed(0)}` });
    }
  }

  if (backlog.length === 0) {
    out.push({ kind: 'empty_backlog', text: `Backlog empty (no proposed keyword ≥ score ${cutoff}) — run "seo run" to discover` });
  } else if (backlog.length >= 5) {
    out.push({ kind: 'big_backlog', text: `${backlog.length} keywords ready to generate (≥ score ${cutoff})` });
  }

  if (counts[KEYWORD_STATUS.VALIDATION_FAILED]) {
    out.push({ kind: 'validation_failed', text: `${counts[KEYWORD_STATUS.VALIDATION_FAILED]} keyword(s) failed validation — review or skip` });
  }

  return out;
}

// Live GSC pull replaces the stored snapshot with current positions/clicks.
//
// A Domain property (`sc-domain:example.com`) returns every subdomain, so a
// project whose siblings live on subdomains would otherwise report their traffic
// as its own — and get improvement suggestions pointing at their pages. Rows are
// therefore filtered to the project's own base_url.
async function liveSnapshot(gscProperty, baseUrl) {
  const { queryPagePerformance } = await import('./gsc.js');
  const prefix = baseUrl ? baseUrl.replace(/\/+$/, '') + '/' : null;
  const rows = (await queryPagePerformance(gscProperty))
    .map(r => ({
      url: r.keys[0],
      query: r.keys[1],
      position: r.position,
      impressions: r.impressions,
      clicks: r.clicks,
      ctr: r.ctr,
    }))
    .filter(r => !prefix || String(r.url).replace(/\/+$/, '/').startsWith(prefix));
  return { ...snapshotMetrics(rows), live: true };
}

const DAY_MS = 86400000;
const TREND_DAYS = 28;

// Indexed share now (from the snapshot), its change against the history row closest to 28 days back
// (null while the history spans less than that), and crawl recency from the newest history row. Null
// without a snapshot. `impressions28` is only known from a live GSC pull.
function indexSummary(dir, now, impressions28) {
  const judged = loadIndexStatus(dir).entries.filter(e => e.coverageState !== 'unknown');
  if (!judged.length) return null;
  const indexed = judged.filter(e => isIndexed(e)).length;
  const share = indexed / judged.length;

  const history = loadHistory(dir);
  const newest = history.at(-1);
  const dayOf = (row) => Date.parse(`${row.date}T00:00:00Z`);
  let delta28 = null;
  if (newest && dayOf(newest) - dayOf(history[0]) >= TREND_DAYS * DAY_MS) {
    const target = now.getTime() - TREND_DAYS * DAY_MS;
    const past = history.reduce((best, r) => (Math.abs(dayOf(r) - target) < Math.abs(dayOf(best) - target) ? r : best));
    delta28 = past.total ? share - past.indexed / past.total : null;
  }

  return {
    indexed, total: judged.length, share, delta28,
    last_crawl: newest?.last_crawl ?? null,
    crawled_30d: newest?.crawled_30d ?? null,
    open_alerts: loadAlerts(dir, []).open.length,
    impressions28,
  };
}

// Per arm of the pooled comparison: `drawn` draws made, `executed` treated draws with a merged entry of the
// same slug and predicted type on or after the draw day (null for holdout, which is never changed),
// `measured` draws with a d28 reading that carries raw data, `dropped` d28 readings discarded by reason,
// `median_baseline` median impressions of the baselines already taken. Null without any draw.
export function drawSummary({ entries = [], draws = [] }) {
  if (!draws.length) return null;
  const stats = (arm) => {
    const own = draws.filter(d => d.arm === arm);
    const dropped = (reason) => own.filter(d => d.readings?.d28?.raw === null && d.readings.d28.reason === reason).length;
    const impressions = own.filter(d => d.baseline).map(d => d.baseline.impressions).sort((a, b) => a - b);
    const mid = Math.floor(impressions.length / 2);
    return {
      drawn: own.length,
      executed: arm === 'holdout' ? null : own.filter(d =>
        entries.some(e => e.slug === d.slug && e.predicted?.type === d.type && e.merged_at >= d.drawn_at)).length,
      measured: own.filter(d => d.readings?.d28 && d.readings.d28.raw !== null).length,
      dropped: { overlap: dropped('overlap'), volume: dropped('volume') },
      median_baseline: !impressions.length ? null
        : impressions.length % 2 ? impressions[mid] : (impressions[mid - 1] + impressions[mid]) / 2,
    };
  };
  return { treated: stats('treated'), holdout: stats('holdout') };
}

// A ledger that cannot be parsed reads as no draws: the dashboard only displays.
function projectDraws(dir) {
  try {
    const { entries, draws } = loadChanges(dir);
    return drawSummary({ entries, draws });
  } catch {
    return null;
  }
}

// Aggregate everything the dashboard shows for one project.
export async function projectSummary(project, { live = false, now = new Date() } = {}) {
  const kw = loadKeywords(project.path);
  const counts = {};
  // A merged page (published) is a finished page: it counts as done.
  for (const k of kw.keywords) {
    const status = k.status === KEYWORD_STATUS.PUBLISHED ? KEYWORD_STATUS.DONE : k.status;
    counts[status] = (counts[status] || 0) + 1;
  }

  const cutoff = project.config.score_cutoff ?? 7;
  const backlog = kw.keywords.filter(k => k.status === KEYWORD_STATUS.PROPOSED && (k.score ?? 0) >= cutoff);

  let rank = rankingStats(project.path);
  let liveError = null;
  if (live) {
    try {
      const snap = await liveSnapshot(project.config.gsc_property, project.config.base_url);
      rank = { ...(rank || { movers: [] }), ...snap };
    } catch (e) {
      liveError = e.message;
    }
  }

  const suggestions = buildSuggestions({ counts, backlog, rank, cutoff });
  const index = indexSummary(project.path, now, live && rank?.live ? rank.impressions : null);
  const traffic = trendOf(loadPageHistory(project.path));
  return { project, updated: kw.updated, total: kw.keywords.length, counts, backlog, rank, suggestions, liveError, index, traffic, draws: projectDraws(project.path) };
}
