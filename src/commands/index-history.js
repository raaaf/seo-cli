import { execFileSync } from 'child_process';
import chalk from 'chalk';
import { loadConfig } from '../lib/config.js';
import { commitState } from '../lib/state.js';
import { INDEX_STATUS_FILE } from '../lib/index-status.js';
import { INDEX_HISTORY_FILE, summarize, loadHistory, saveHistory } from '../lib/index-history.js';

const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });

/**
 * Rebuilds history rows from the git log of seo/index-status.json, one per UTC day (the last commit
 * of the day). The stored crawl times are frozen, so the rows carry no crawl recency. A snapshot with
 * unchecked entries is skipped, as in the live path. Rows already in the file win. Returns the number added.
 */
export function backfillHistory(cwd) {
  const log = git(cwd, ['log', '--format=%H %cI', '--', INDEX_STATUS_FILE]).split('\n').filter(Boolean);
  const existing = loadHistory(cwd);
  const known = new Set(existing.map(r => r.date));
  const added = [];
  // Newest commit first: the first snapshot seen for a date is that day's last one.
  for (const line of log) {
    const [sha, committed] = line.split(' ');
    const date = new Date(committed).toISOString().slice(0, 10);
    if (known.has(date)) continue;
    let entries;
    try {
      entries = JSON.parse(git(cwd, ['show', `${sha}:${INDEX_STATUS_FILE}`])).entries ?? [];
    } catch {
      continue;
    }
    const row = { ...summarize(entries, date), last_crawl: null, crawled_30d: null };
    if (row.unchecked > 0) continue;
    known.add(date);
    added.push(row);
  }
  if (added.length) saveHistory(cwd, [...existing, ...added]);
  return added.length;
}

export async function indexHistoryCommand(opts = {}, cwd = process.cwd()) {
  if (!opts.backfill) {
    console.error(chalk.red('index-history: nothing to do, pass --backfill'));
    process.exit(1);
  }
  if (git(cwd, ['rev-parse', '--is-shallow-repository']).trim() === 'true') {
    console.error(chalk.red('index-history: shallow clone, the git log is incomplete. Run this in a full local clone.'));
    process.exit(1);
  }
  const added = backfillHistory(cwd);
  console.log(`  index-history: ${added} row(s) added from git, ${loadHistory(cwd).length} in ${INDEX_HISTORY_FILE}.`);

  if (opts.commit) {
    const config = loadConfig(cwd);
    if (!config.repo) {
      console.error(chalk.red('index-history: repo missing in seo.config.yaml, cannot commit'));
      process.exit(1);
    }
    const committed = await commitState({ cwd, repo: config.repo, reason: 'index-history', files: [INDEX_HISTORY_FILE] });
    console.log(chalk.green(`  state committed to the default branch: ${committed.length ? committed.join(', ') : 'nothing changed'}.`));
  }
}
