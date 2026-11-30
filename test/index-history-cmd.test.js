import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { execFileSync } from 'child_process';

const { indexHistoryCommand } = await import('../src/commands/index-history.js');
const { loadHistory, saveHistory } = await import('../src/lib/index-history.js');

let dir;
const ident = ['-c', 'user.name=t', '-c', 'user.email=t@t.test'];
const git = (cwd, ...args) => execFileSync('git', [...ident, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const snapshot = (indexed, total, extra = []) => ({
  version: 1,
  entries: [
    ...Array.from({ length: total }, (_, i) => ({ url: `https://a.test/${i}`, coverageState: i < indexed ? 'Submitted and indexed' : 'Crawled - currently not indexed', verdict: i < indexed ? 'PASS' : 'NEUTRAL', lastCrawlTime: '2026-11-01T00:00:00Z' })),
    ...extra,
  ],
});
function commitSnapshot(cwd, data, isoDate) {
  mkdirSync(join(cwd, 'seo'), { recursive: true });
  writeFileSync(join(cwd, 'seo/index-status.json'), JSON.stringify(data));
  git(cwd, 'add', '.');
  execFileSync('git', [...ident, 'commit', '-q', '-m', 'snap'], { cwd, env: { ...process.env, GIT_COMMITTER_DATE: isoDate, GIT_AUTHOR_DATE: isoDate }, stdio: 'ignore' });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'seo-hist-cmd-'));
  git(dir, 'init', '-q');
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

describe('index-history --backfill', () => {
  it('builds one ordered row per commit, without crawl recency', async () => {
    commitSnapshot(dir, snapshot(0, 4), '2026-11-23T10:00:00Z');
    commitSnapshot(dir, snapshot(1, 4), '2026-11-26T10:00:00Z');
    commitSnapshot(dir, snapshot(2, 4), '2026-11-30T10:00:00Z');

    await indexHistoryCommand({ backfill: true }, dir);

    const rows = loadHistory(dir);
    expect(rows.map(r => [r.date, r.indexed, r.total])).toEqual([['2026-11-23', 0, 4], ['2026-11-26', 1, 4], ['2026-11-30', 2, 4]]);
    expect(rows.every(r => r.last_crawl === null && r.crawled_30d === null)).toBe(true);
  });

  it('keeps an existing newer live row and leaves it last', async () => {
    commitSnapshot(dir, snapshot(1, 4), '2026-11-26T10:00:00Z');
    commitSnapshot(dir, snapshot(2, 4), '2026-11-30T10:00:00Z');
    saveHistory(dir, [{ date: '2026-11-30', total: 4, indexed: 3, crawled_not_indexed: 1, discovered: 0, unknown_to_google: 0, other: 0, unchecked: 0, last_crawl: '2026-11-29', crawled_30d: 4 }]);

    await indexHistoryCommand({ backfill: true }, dir);

    const rows = loadHistory(dir);
    expect(rows.map(r => r.date)).toEqual(['2026-11-26', '2026-11-30']);
    expect(rows[1]).toMatchObject({ indexed: 3, last_crawl: '2026-11-29' });
  });

  it('skips a snapshot with unchecked entries', async () => {
    commitSnapshot(dir, snapshot(1, 4), '2026-11-26T10:00:00Z');
    commitSnapshot(dir, snapshot(1, 3, [{ url: 'https://a.test/q', coverageState: 'unknown', verdict: null, lastCrawlTime: null }]), '2026-11-27T10:00:00Z');

    await indexHistoryCommand({ backfill: true }, dir);

    expect(loadHistory(dir).map(r => r.date)).toEqual(['2026-11-26']);
  });

  it('exits 1 in a shallow clone', async () => {
    commitSnapshot(dir, snapshot(1, 4), '2026-11-26T10:00:00Z');
    commitSnapshot(dir, snapshot(2, 4), '2026-11-30T10:00:00Z');
    const clone = mkdtempSync(join(tmpdir(), 'seo-hist-clone-'));
    try {
      execFileSync('git', ['clone', '-q', '--depth', '1', `file://${dir}`, clone], { stdio: 'ignore' });
      vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.spyOn(process, 'exit').mockImplementation((code) => { throw new Error(`exit ${code}`); });
      await expect(indexHistoryCommand({ backfill: true }, clone)).rejects.toThrow('exit 1');
    } finally {
      rmSync(clone, { recursive: true, force: true });
    }
  });
});
