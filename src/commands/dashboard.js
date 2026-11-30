import chalk from 'chalk';
import { discoverProjects } from '../lib/projects.js';
import { projectSummary } from '../lib/dashboard.js';
import { isoWeek } from '../lib/date.js';
import { KEYWORD_STATUS } from '../lib/keywords.js';

const STATUS_LABEL = {
  [KEYWORD_STATUS.PROPOSED]: 'todo',
  [KEYWORD_STATUS.PR_OPENED]: 'in-PR',
  [KEYWORD_STATUS.DONE]: 'done',
  [KEYWORD_STATUS.VALIDATION_FAILED]: 'failed',
  [KEYWORD_STATUS.SKIP]: 'skip',
  [KEYWORD_STATUS.REJECTED]: 'rejected',
};
const STATUS_ORDER = [KEYWORD_STATUS.PROPOSED, KEYWORD_STATUS.PR_OPENED, KEYWORD_STATUS.DONE, KEYWORD_STATUS.VALIDATION_FAILED, KEYWORD_STATUS.SKIP, KEYWORD_STATUS.REJECTED];

function pad(str, width) {
  const s = String(str);
  return s.length >= width ? s : s + ' '.repeat(width - s.length);
}

function funnelLine(counts) {
  return STATUS_ORDER
    .filter(s => counts[s])
    .map(s => `${counts[s]} ${STATUS_LABEL[s]}`)
    .join(chalk.dim(' · '));
}

function pct(n) {
  return `${(n * 100).toFixed(1)}%`;
}

function renderProject(summary) {
  const { project, updated, total, counts, backlog, rank, suggestions, liveError, traffic } = summary;
  const lines = [];

  lines.push(
    chalk.bold.cyan(project.dir) +
    chalk.dim(`  (${project.name})`) +
    chalk.dim(`   keywords updated ${updated || 'never'}`)
  );

  lines.push('  ' + pad(chalk.dim('Funnel'), 18) + funnelLine(counts) + chalk.dim(`  (${total} total)`));

  const backlogText = backlog.length
    ? `${backlog.length} keyword(s) ready` + chalk.dim(` ≥ score ${project.config.score_cutoff ?? 7}`)
    : chalk.dim('empty');
  lines.push('  ' + pad(chalk.dim('Backlog'), 18) + backlogText);

  if (rank && rank.rows && rank.rows.length) {
    const tag = rank.live ? chalk.green('live') : chalk.dim(`snapshot ${rank.snapshotDate}`);
    lines.push(
      '  ' + pad(chalk.dim('Rankings'), 18) +
      `Ø pos ${rank.avgPos.toFixed(1)}` +
      chalk.dim(' · ') + `${rank.impressions} impr` +
      chalk.dim(' · ') + `${rank.clicks} clicks` +
      chalk.dim(' · ') + `CTR ${pct(rank.ctr)}` +
      `   ${tag}`
    );
    const up = (rank.movers || []).filter(m => m.delta > 0).slice(0, 2);
    const down = (rank.movers || []).filter(m => m.delta < 0).slice(0, 1);
    const moverStr = [
      ...up.map(m => chalk.green('▲ ') + `${m.query} ${m.from.toFixed(0)}→${m.to.toFixed(0)}`),
      ...down.map(m => chalk.red('▼ ') + `${m.query} ${m.from.toFixed(0)}→${m.to.toFixed(0)}`),
    ];
    if (moverStr.length) lines.push('  ' + pad(chalk.dim('Movers'), 18) + moverStr.join(chalk.dim('   ')));
  } else {
    lines.push('  ' + pad(chalk.dim('Rankings'), 18) + chalk.dim('no ranking data yet'));
  }

  if (traffic) {
    const change = (now, before) => (before ? `${now >= before ? '+' : ''}${(((now - before) / before) * 100).toFixed(0)}%` : 'n/a');
    const { current, previous } = traffic.site;
    lines.push(
      '  ' + pad(chalk.dim('Traffic 28d'), 18) +
      `${current.clicks} clicks (${change(current.clicks, previous.clicks)})` +
      chalk.dim(' · ') + `${current.impressions} impr (${change(current.impressions, previous.impressions)})` +
      chalk.dim(`   against the 28 days before, to ${traffic.ends.to}`)
    );
    const pageName = (url) => url.replace(/^https?:\/\/[^/]+/, '') || '/';
    const up = traffic.movers.filter(m => m.delta > 0).slice(0, 2);
    const down = traffic.movers.filter(m => m.delta < 0).slice(0, 1);
    const moverStr = [
      ...up.map(m => chalk.green('▲ ') + `${pageName(m.url)} ${m.from}→${m.to} clicks`),
      ...down.map(m => chalk.red('▼ ') + `${pageName(m.url)} ${m.from}→${m.to} clicks`),
    ];
    if (moverStr.length) lines.push('  ' + pad(chalk.dim('Page movers'), 18) + moverStr.join(chalk.dim('   ')));
  }

  if (liveError) lines.push('  ' + pad(chalk.dim('Live'), 18) + chalk.yellow(`GSC pull failed: ${liveError}`));

  if (suggestions.length) {
    lines.push('  ' + chalk.dim('Next'));
    for (const s of suggestions) lines.push('    ' + chalk.yellow('→ ') + s.text);
  }

  return lines.join('\n');
}

function renderOverview(summaries, week) {
  const head =
    pad('PROJECT', 16) + pad('TODO', 6) + pad('IN-PR', 7) + pad('DONE', 6) + pad('Ø POS', 8) + pad('CLICKS', 8);
  const rows = summaries.map(s => {
    const c = s.counts;
    const avg = s.rank && s.rank.avgPos != null ? s.rank.avgPos.toFixed(1) : '—';
    const clicks = s.rank && s.rank.rows ? String(s.rank.clicks) : '—';
    return pad(s.project.dir, 16) +
      pad(c[KEYWORD_STATUS.PROPOSED] || 0, 6) +
      pad(c[KEYWORD_STATUS.PR_OPENED] || 0, 7) +
      pad(c[KEYWORD_STATUS.DONE] || 0, 6) +
      pad(avg, 8) +
      pad(clicks, 8);
  });
  return [
    chalk.bold('SEO OVERVIEW') + chalk.dim(`   ${week}`),
    chalk.dim(head),
    ...rows,
  ].join('\n');
}

// One row per project with an index snapshot, worst share first. "n/a" where the history is too short
// or carries no crawl recency (backfilled rows).
function renderIndex(summaries) {
  const rows = summaries.filter(s => s.index).sort((a, b) => a.index.share - b.index.share);
  if (!rows.length) return null;
  const head = pad('PROJECT', 16) + pad('INDEXED', 12) + pad('SHARE', 8) + pad('28D', 9) + pad('LAST CRAWL', 12) + pad('CRAWLED 30D', 13) + pad('ALERTS', 8) + 'IMPR 28D';
  const lines = rows.map(({ project, index: i }) => {
    const change = i.delta28 == null ? 'n/a' : `${i.delta28 >= 0 ? '+' : ''}${(i.delta28 * 100).toFixed(1)}pt`;
    return pad(project.dir, 16) + pad(`${i.indexed}/${i.total}`, 12) + pad(pct(i.share), 8) + pad(change, 9) +
      pad(i.last_crawl ?? 'n/a', 12) + pad(i.crawled_30d ?? 'n/a', 13) + pad(i.open_alerts, 8) + (i.impressions28 ?? 'n/a');
  });
  return [chalk.bold('INDEX'), chalk.dim(head), ...lines].join('\n');
}

// One row per project and arm that has draws. "n/a" where a value does not exist (holdout is never executed).
function renderDraws(summaries) {
  const lines = [];
  for (const { project, draws } of summaries) {
    if (!draws) continue;
    for (const arm of ['treated', 'holdout']) {
      const s = draws[arm];
      if (!s.drawn) continue;
      lines.push(pad(project.dir, 16) + pad(arm, 10) + pad(s.drawn, 8) + pad(s.executed ?? 'n/a', 10) + pad(s.measured, 10) +
        pad(s.dropped.overlap, 9) + pad(s.dropped.volume, 8) + (s.median_baseline ?? 'n/a'));
    }
  }
  if (!lines.length) return null;
  const head = pad('PROJECT', 16) + pad('ARM', 10) + pad('DRAWN', 8) + pad('EXECUTED', 10) + pad('MEASURED', 10) + pad('OVERLAP', 9) + pad('VOLUME', 8) + 'MEDIAN IMPR';
  return [chalk.bold('DRAWS'), chalk.dim(head), ...lines].join('\n');
}

export async function dashboardCommand(opts = {}) {
  const projects = discoverProjects();
  const filtered = opts.project
    ? projects.filter(p => p.dir.includes(opts.project) || p.name.includes(opts.project))
    : projects;

  if (filtered.length === 0) {
    console.error(chalk.red('No SEO projects found.') + chalk.dim(' Set SEO_PROJECT_ROOTS or run "seo init" in a project.'));
    process.exit(1);
  }

  if (opts.live) console.error(chalk.dim('Pulling live GSC data…'));
  const summaries = await Promise.all(filtered.map(p => projectSummary(p, { live: !!opts.live })));

  if (opts.json) {
    console.log(JSON.stringify(summaries, null, 2));
    return;
  }

  const week = isoWeek();
  console.log('\n' + renderOverview(summaries, week) + '\n');
  const index = renderIndex(summaries);
  if (index) console.log(index + '\n');
  const draws = renderDraws(summaries);
  if (draws) console.log(draws + '\n');
  console.log(summaries.map(renderProject).join('\n\n'));
  console.log('');
}
