import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { loadPageHistory, savePageHistory, missingWeeks, weekRows, weekWindow, trendOf, PAGE_HISTORY_FILE, SITE_ROW, HISTORY_WEEKS } from '../src/lib/page-history.js';

let dir;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'seo-page-history-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const site = (week, clicks = 1, impressions = 10) => ({ week, page: SITE_ROW, clicks, impressions, position: 5 });
const page = (week, url, clicks) => ({ week, page: url, clicks, impressions: 10, position: 5 });
const file = () => readFileSync(join(dir, PAGE_HISTORY_FILE), 'utf8');

describe('page history: weeks', () => {
  // 2026-11-30 is a Monday; minus 3 days of GSC lag is Friday 11-27, so the newest complete week ends Sunday 11-22.
  it('offers the newest complete weeks first, each ending on a Sunday', () => {
    expect(missingWeeks([], '2026-11-30', 3)).toEqual(['2026-11-22', '2026-11-15', '2026-11-08']);
  });

  it('counts a week as complete only 3 days after its Sunday', () => {
    expect(missingWeeks([], '2026-11-25', 1)).toEqual(['2026-11-22']);
    expect(missingWeeks([], '2026-11-24', 1)).toEqual(['2026-11-15']);
  });

  it('skips weeks that have a row and never offers more than the limit', () => {
    const rows = [site('2026-11-22'), site('2026-11-08')];
    expect(missingWeeks(rows, '2026-11-30', 2)).toEqual(['2026-11-15', '2026-11-01']);
  });

  it('looks back 70 weeks at most', () => {
    expect(missingWeeks([], '2026-11-30', 500)).toHaveLength(HISTORY_WEEKS);
  });

  it('gives the Monday to Sunday window of a week', () => {
    expect(weekWindow('2026-11-22')).toEqual({ startDate: '2026-11-16', endDate: '2026-11-22' });
  });
});

describe('page history: rows of one week', () => {
  const gsc = [
    { url: 'https://a.de/a', clicks: 4, impressions: 100, position: 2 },
    { url: 'https://a.de/a/', clicks: 0, impressions: 100, position: 4 },
    { url: 'https://a.de/blog/x', clicks: 6, impressions: 200, position: 10 },
  ];

  it('writes one row per landing page and a site row over everything', () => {
    const rows = weekRows('2026-11-22', gsc, (url) => url === 'https://a.de/a');
    expect(rows).toEqual([
      { week: '2026-11-22', page: SITE_ROW, clicks: 10, impressions: 400, position: 6.5 },
      { week: '2026-11-22', page: 'https://a.de/a', clicks: 4, impressions: 200, position: 3 },
    ]);
  });

  it('writes a site row for a week without any traffic, so it counts as filled', () => {
    expect(weekRows('2026-11-22', [], () => true)).toEqual([{ week: '2026-11-22', page: SITE_ROW, clicks: 0, impressions: 0, position: 0 }]);
  });
});

describe('page history: file', () => {
  it('skips an unreadable line with a warning and keeps the rest', () => {
    mkdirSync(join(dir, 'seo'), { recursive: true });
    writeFileSync(join(dir, PAGE_HISTORY_FILE), `${JSON.stringify(site('2026-11-15'))}\n{broken\n${JSON.stringify(site('2026-11-22'))}\n`);
    const warnings = [];

    expect(loadPageHistory(dir, warnings).map(r => r.week)).toEqual(['2026-11-15', '2026-11-22']);
    expect(warnings).toHaveLength(1);
  });

  it('reads a missing file as empty', () => {
    expect(loadPageHistory(dir)).toEqual([]);
  });

  it('rewrites the file sorted by week and page, and leaves identical content alone', () => {
    savePageHistory([page('2026-11-22', 'https://a.de/b', 1), site('2026-11-15'), page('2026-11-22', 'https://a.de/a', 1), site('2026-11-22')], dir);
    expect(file().trim().split('\n').map(l => JSON.parse(l)).map(r => `${r.week} ${r.page}`)).toEqual([
      `2026-11-15 ${SITE_ROW}`, `2026-11-22 ${SITE_ROW}`, '2026-11-22 https://a.de/a', '2026-11-22 https://a.de/b',
    ]);
    const before = file();
    savePageHistory(loadPageHistory(dir), dir);
    expect(file()).toBe(before);
  });
});

describe('page history: trend', () => {
  const weeks = (from, n) => Array.from({ length: n }, (_, i) => new Date(Date.parse(`${from}T00:00:00Z`) + i * 7 * 86400000).toISOString().slice(0, 10));
  const history = (clicksPerWeek) => weeks('2026-09-27', clicksPerWeek.length).flatMap((w, i) => [site(w, clicksPerWeek[i], 100), page(w, 'https://a.de/a', clicksPerWeek[i])]);

  it('is null before 8 weeks exist', () => {
    expect(trendOf(history([1, 1, 1, 1, 1, 1, 1]))).toBeNull();
  });

  it('compares the newest 4 weeks with the 4 before, for the site and per page', () => {
    const trend = trendOf(history([1, 1, 1, 1, 2, 3, 4, 5]));
    expect(trend.site).toEqual({ current: { clicks: 14, impressions: 400 }, previous: { clicks: 4, impressions: 400 } });
    expect(trend.movers).toEqual([{ url: 'https://a.de/a', from: 4, to: 14, delta: 10 }]);
  });
});
