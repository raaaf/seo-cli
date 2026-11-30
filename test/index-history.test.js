import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { summarize, appendHistory, loadHistory, INDEX_HISTORY_FILE } from '../src/lib/index-history.js';

let dir;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'seo-history-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const entry = (coverageState, verdict, lastCrawlTime = null) => ({ url: 'https://x.test/', coverageState, verdict, lastCrawlTime });
const row = (date, over = {}) => ({ date, total: 4, indexed: 1, crawled_not_indexed: 3, discovered: 0, unknown_to_google: 0, other: 0, unchecked: 0, last_crawl: null, crawled_30d: 0, ...over });
const write = (rows) => {
  mkdirSync(join(dir, 'seo'), { recursive: true });
  writeFileSync(join(dir, INDEX_HISTORY_FILE), rows.map(r => typeof r === 'string' ? r : JSON.stringify(r)).join('\n') + '\n');
};

describe('summarize', () => {
  it('counts each state and keeps unknown entries out of indexed', () => {
    const s = summarize([
      entry('Submitted and indexed', 'PASS', '2026-11-29T10:00:00Z'),
      entry('Crawled - currently not indexed', 'NEUTRAL', '2026-09-01T10:00:00Z'),
      entry('Discovered - currently not indexed', 'NEUTRAL'),
      entry('URL is unknown to Google', 'NEUTRAL'),
      entry('Not found (404)', 'FAIL'),
      entry('unknown', null),
    ], '2026-11-30');
    expect(s).toEqual({
      date: '2026-11-30', total: 5, indexed: 1, crawled_not_indexed: 1, discovered: 1, unknown_to_google: 1, other: 1,
      unchecked: 1, last_crawl: '2026-11-29', crawled_30d: 1,
    });
  });
});

describe('appendHistory', () => {
  it('writes the first row', () => {
    expect(appendHistory(dir, row('2026-11-30'))).toBe(true);
    expect(loadHistory(dir)).toHaveLength(1);
  });

  it('skips a row whose counts equal the newest row', () => {
    write([row('2026-11-28')]);
    expect(appendHistory(dir, row('2026-11-30', { last_crawl: '2026-11-29' }))).toBe(false);
    expect(loadHistory(dir)).toHaveLength(1);
  });

  it('writes a row when a count changed', () => {
    write([row('2026-11-28')]);
    expect(appendHistory(dir, row('2026-11-29', { indexed: 2, crawled_not_indexed: 2 }))).toBe(true);
    expect(loadHistory(dir).map(r => r.date)).toEqual(['2026-11-28', '2026-11-29']);
  });

  it('writes a heartbeat row once the newest is 7 days old', () => {
    write([row('2026-11-23')]);
    expect(appendHistory(dir, row('2026-11-29'))).toBe(false);
    expect(appendHistory(dir, row('2026-11-30'))).toBe(true);
  });

  it('replaces the row of the same date', () => {
    write([row('2026-11-28'), row('2026-11-29', { indexed: 2 })]);
    expect(appendHistory(dir, row('2026-11-29', { indexed: 3 }))).toBe(true);
    const rows = loadHistory(dir);
    expect(rows).toHaveLength(2);
    expect(rows[1].indexed).toBe(3);
  });

  it('skips a row with unchecked entries', () => {
    expect(appendHistory(dir, row('2026-11-30', { unchecked: 2 }))).toBe(false);
    expect(loadHistory(dir)).toEqual([]);
  });
});

describe('loadHistory', () => {
  it('returns no rows for a missing file', () => {
    expect(loadHistory(dir)).toEqual([]);
  });

  it('skips a corrupt line and keeps the rest', () => {
    write([row('2026-11-28'), '{not json', row('2026-11-29')]);
    expect(loadHistory(dir).map(r => r.date)).toEqual(['2026-11-28', '2026-11-29']);
  });

  it('sorts rows that are out of order, also on rewrite', () => {
    write([row('2026-11-29', { indexed: 2 }), row('2026-11-27')]);
    expect(loadHistory(dir).map(r => r.date)).toEqual(['2026-11-27', '2026-11-29']);
    appendHistory(dir, row('2026-11-28', { indexed: 9 }));
    const lines = readFileSync(join(dir, INDEX_HISTORY_FILE), 'utf8').trim().split('\n').map(l => JSON.parse(l).date);
    expect(lines).toEqual(['2026-11-27', '2026-11-28', '2026-11-29']);
  });
});
