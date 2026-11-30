import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { projectSummary, classifyDecay, drawSummary } from '../src/lib/dashboard.js';

let path;
beforeEach(() => { path = mkdtempSync(join(tmpdir(), 'seo-dash-')); });
afterEach(() => { rmSync(path, { recursive: true, force: true }); });

function seedKeywords(keywords) {
  mkdirSync(join(path, 'seo'), { recursive: true });
  writeFileSync(join(path, 'seo/keywords.json'),
    JSON.stringify({ version: 1, updated: '2026-06-01', keywords }), 'utf8');
}

function seedRankings(csv) {
  mkdirSync(join(path, 'seo/rankings'), { recursive: true });
  writeFileSync(join(path, 'seo/rankings/2026-W22.csv'), csv, 'utf8');
}

describe('dashboard-summary', () => {
  it('counts a published keyword as done and keeps rejected apart', async () => {
    seedKeywords([
      { keyword: 'k1', status: 'done', score: 9 },
      { keyword: 'k2', status: 'published', score: 9 },
      { keyword: 'k3', status: 'rejected', score: 9 },
    ]);
    const summary = await projectSummary({ path, dir: 'demo', name: 'Demo', config: { score_cutoff: 7 } }, { live: false });

    expect(summary.counts.done).toBe(2);
    expect(summary.counts.rejected).toBe(1);
  });

  it('aggregates funnel counts, backlog, ranking snapshot, movers and suggestions', async () => {
    seedKeywords([
      { keyword: 'k1', status: 'proposed', score: 9 },
      { keyword: 'k2', status: 'proposed', score: 5 },
      { keyword: 'k3', status: 'done', score: 10 },
      { keyword: 'k4', status: 'validation_failed', score: 8 },
    ]);
    seedRankings(
      'date,url,query,position,impressions,clicks,ctr\n' +
      '2026-05-01,https://s/a,query1,12.0,100,0,0\n' +
      '2026-06-01,https://s/a,query1,5.0,120,10,0.0833\n' +
      '2026-06-01,https://s/b,query2,9.0,50,0,0\n'
    );

    const project = { path, dir: 'demo', name: 'Demo', config: { score_cutoff: 7 } };
    const summary = await projectSummary(project, { live: false });

    expect(summary.total).toBe(4);
    expect(summary.counts.proposed).toBe(2);
    expect(summary.counts.done).toBe(1);
    expect(summary.backlog.map(k => k.keyword)).toEqual(['k1']);

    expect(summary.rank.avgPos).toBe(7);
    expect(summary.rank.impressions).toBe(170);
    expect(summary.rank.clicks).toBe(10);
    expect(summary.rank.movers[0]).toMatchObject({ query: 'query1', from: 12, to: 5, delta: 7 });

    const kinds = summary.suggestions.map(s => s.kind);
    expect(kinds).toContain('near_page1');
    expect(kinds).toContain('zero_click');
    expect(kinds).toContain('validation_failed');
  });

  it('suggests discovery when the backlog is empty', async () => {
    seedKeywords([{ keyword: 'k1', status: 'done', score: 10 }]);
    const project = { path, dir: 'demo', name: 'Demo', config: { score_cutoff: 7 } };
    const summary = await projectSummary(project, { live: false });
    expect(summary.backlog).toEqual([]);
    expect(summary.suggestions.map(s => s.kind)).toContain('empty_backlog');
    expect(summary.rank).toBe(null);
  });
});

describe('classifyDecay', () => {
  it('calls a page sitewide when the whole site fell by a similar proportion', () => {
    const pages = [
      { url: 'a', from: 100, to: 50 },
      { url: 'b', from: 100, to: 40 },
    ]; // site fell from 200 to 90, -55%
    const [a] = classifyDecay(pages);
    expect(a.classification).toBe('sitewide');
  });

  it('calls a page page_specific when the site held steady', () => {
    const pages = [
      { url: 'a', from: 100, to: 50 },
      { url: 'b', from: 100, to: 150 },
    ]; // site held flat at 200, but page a fell -50% on its own
    const [a] = classifyDecay(pages);
    expect(a.classification).toBe('page_specific');
  });
});

describe('live snapshot filtering', () => {
  it('drops rows from other subdomains of a domain property', async () => {
    seedKeywords([]);
    vi.doMock('../src/lib/gsc.js', () => ({
      queryPagePerformance: async () => [
        { keys: ['https://rafaelalex.de/preise', 'webdesign preise'], position: 11, impressions: 100, clicks: 0, ctr: 0 },
        { keys: ['https://events.rafaelalex.de/sommerfest', 'sommerfest'], position: 12, impressions: 900, clicks: 0, ctr: 0 },
      ],
    }));
    const { projectSummary: summary } = await import('../src/lib/dashboard.js?live-filter');

    const result = await summary(
      { path, config: { gsc_property: 'sc-domain:rafaelalex.de', base_url: 'https://rafaelalex.de' } },
      { live: true },
    );

    expect(result.rank.rows).toHaveLength(1);
    expect(result.rank.impressions).toBe(100);
  });
});

describe('dashboard-summary: index', () => {
  const project = () => ({ path, dir: 'demo', name: 'Demo', config: { score_cutoff: 7 } });
  const NOW = new Date('2026-11-30T12:00:00Z');
  const seed = (file, content) => {
    mkdirSync(join(path, 'seo'), { recursive: true });
    writeFileSync(join(path, 'seo', file), content, 'utf8');
  };
  const snapshot = () => seed('index-status.json', JSON.stringify({ version: 1, updated: '2026-11-30', entries: [
    { url: 'a', coverageState: 'Submitted and indexed', verdict: 'PASS' },
    { url: 'b', coverageState: 'Crawled - currently not indexed', verdict: 'NEUTRAL' },
    { url: 'c', coverageState: 'Crawled - currently not indexed', verdict: 'NEUTRAL' },
    { url: 'd', coverageState: 'unknown', verdict: null },
  ] }));
  const row = (date, indexed, extra = {}) => JSON.stringify({ date, total: 3, indexed, crawled_not_indexed: 3 - indexed, discovered: 0, unknown_to_google: 0, other: 0, unchecked: 0, last_crawl: null, crawled_30d: null, ...extra });

  it('combines the snapshot, the 28 day change, crawl recency and open alerts', async () => {
    snapshot();
    seed('index-history.jsonl', [row('2026-11-01', 0), row('2026-11-30', 1, { last_crawl: '2026-11-29', crawled_30d: 3 })].join('\n') + '\n');
    seed('alerts.json', JSON.stringify({ open: [{ id: 'x' }, { id: 'y' }] }));

    const { index } = await projectSummary(project(), { now: NOW });

    expect(index).toMatchObject({ indexed: 1, total: 3, last_crawl: '2026-11-29', crawled_30d: 3, open_alerts: 2, impressions28: null });
    expect(index.share).toBeCloseTo(1 / 3);
    expect(index.delta28).toBeCloseTo(1 / 3);
  });

  it('has no 28 day change while the history is shorter', async () => {
    snapshot();
    seed('index-history.jsonl', [row('2026-11-20', 0), row('2026-11-30', 1)].join('\n') + '\n');
    expect((await projectSummary(project(), { now: NOW })).index.delta28).toBeNull();
  });

  it('works without a history file', async () => {
    snapshot();
    expect((await projectSummary(project(), { now: NOW })).index).toMatchObject({ indexed: 1, delta28: null, last_crawl: null, open_alerts: 0 });
  });

  it('is null without an index snapshot', async () => {
    expect((await projectSummary(project(), { now: NOW })).index).toBeNull();
  });
});

describe('dashboard-summary: traffic from the page history', () => {
  const project = () => ({ path, dir: 'demo', name: 'Demo', config: { score_cutoff: 7 } });
  const NOW = new Date('2026-11-30T12:00:00Z');
  const seedHistory = (rows) => {
    mkdirSync(join(path, 'seo'), { recursive: true });
    writeFileSync(join(path, 'seo/page-history.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  };
  const weeks = ['2026-10-04', '2026-10-11', '2026-10-18', '2026-10-25', '2026-11-01', '2026-11-08', '2026-11-15', '2026-11-22'];

  it('compares the newest 28 days with the 28 before and lists the pages that moved', async () => {
    seedHistory(weeks.flatMap((week, i) => [
      { week, page: '_site', clicks: i < 4 ? 10 : 20, impressions: 100, position: 5 },
      { week, page: 'https://a.de/a', clicks: i < 4 ? 5 : 15, impressions: 50, position: 5 },
    ]));

    const { traffic } = await projectSummary(project(), { now: NOW });

    expect(traffic.site).toEqual({ current: { clicks: 80, impressions: 400 }, previous: { clicks: 40, impressions: 400 } });
    expect(traffic.movers).toEqual([{ url: 'https://a.de/a', from: 20, to: 60, delta: 40 }]);
  });

  it('is null without a page history', async () => {
    expect((await projectSummary(project(), { now: NOW })).traffic).toBeNull();
  });
});

describe('drawSummary', () => {
  const draw = (over = {}) => ({
    id: 'd1', arm: 'treated', key: 'k', slug: 'a', type: 'title', urls: [],
    drawn_at: '2026-06-10', baseline: null, readings: { d28: null }, ...over,
  });
  const entry = (over = {}) => ({
    id: 'e1', kind: 'change', slug: 'a', merged_at: '2026-06-10', predicted: { type: 'title' }, ...over,
  });
  const reading = (over) => ({ readings: { d28: { measured_at: '2026-07-08', window: 28, ...over } } });

  it('is null without draws', () => {
    expect(drawSummary({ entries: [entry()], draws: [] })).toBeNull();
  });

  it('keeps both arms and counts the draws per arm', () => {
    const result = drawSummary({ draws: [draw({ id: 'd1' }), draw({ id: 'd2' }), draw({ id: 'd3', arm: 'holdout' })] });
    expect(result.treated).toMatchObject({ drawn: 2, median_baseline: null });
    expect(result.holdout).toMatchObject({ drawn: 1, median_baseline: null });
  });

  it('gives an arm without draws zero drawn and a null median', () => {
    const result = drawSummary({ draws: [draw()] });
    expect(result.holdout).toEqual({ drawn: 0, executed: null, measured: 0, dropped: { overlap: 0, volume: 0 }, median_baseline: null });
  });

  describe('executed', () => {
    it('counts an entry merged on the drawn day or later', () => {
      const result = drawSummary({
        draws: [draw({ id: 'd1', slug: 'a' }), draw({ id: 'd2', slug: 'b' })],
        entries: [entry({ slug: 'a', merged_at: '2026-06-10' }), entry({ id: 'e2', slug: 'b', merged_at: '2026-06-11' })],
      });
      expect(result.treated.executed).toBe(2);
    });

    it.each([
      ['merged the day before the draw', { merged_at: '2026-06-09' }],
      ['of another slug', { slug: 'other' }],
      ['predicting another type', { predicted: { type: 'meta' } }],
      ['without a prediction', { predicted: undefined }],
    ])('does not count an entry %s', (_label, over) => {
      const result = drawSummary({ draws: [draw()], entries: [entry(over)] });
      expect(result.treated.executed).toBe(0);
    });

    it('is null for the holdout arm even when a matching entry exists', () => {
      const result = drawSummary({ draws: [draw({ arm: 'holdout' })], entries: [entry()] });
      expect(result.holdout.executed).toBeNull();
    });
  });

  describe('measured and dropped', () => {
    it('counts a reading with raw data as measured, including a missing one, but not an unmeasured draw', () => {
      const result = drawSummary({ draws: [
        draw({ id: 'd1', ...reading({ raw: { log: 0.2 } }) }),
        draw({ id: 'd2', ...reading({ raw: { log: null, missing: true } }) }),
        draw({ id: 'd3', ...reading({ raw: null, reason: 'overlap' }) }),
        draw({ id: 'd4', readings: { d28: null } }),
      ] });
      expect(result.treated.measured).toBe(2);
    });

    it('splits dropped draws by reason and ignores a draw that is not due yet', () => {
      const result = drawSummary({ draws: [
        draw({ id: 'd1', ...reading({ raw: null, reason: 'overlap' }) }),
        draw({ id: 'd2', ...reading({ raw: null, reason: 'overlap' }) }),
        draw({ id: 'd3', ...reading({ raw: null, reason: 'volume' }) }),
        draw({ id: 'd4', ...reading({ raw: { log: 0.2 } }) }),
        draw({ id: 'd5', readings: { d28: null } }),
      ] });
      expect(result.treated.dropped).toEqual({ overlap: 2, volume: 1 });
    });
  });

  describe('median_baseline', () => {
    const baseline = (impressions) => ({ impressions });

    it('takes the middle of unsorted values per arm and skips draws without a baseline', () => {
      const result = drawSummary({ draws: [
        draw({ id: 'd1', baseline: baseline(30) }),
        draw({ id: 'd2', baseline: null }),
        draw({ id: 'd3', baseline: baseline(10) }),
        draw({ id: 'd4', baseline: baseline(20) }),
        draw({ id: 'd5', arm: 'holdout', baseline: baseline(100) }),
      ] });
      expect(result.treated.median_baseline).toBe(20);
      expect(result.holdout.median_baseline).toBe(100);
    });

    it('averages the two middle values for an even count', () => {
      const result = drawSummary({ draws: [40, 10, 30, 20].map((n, i) => draw({ id: `d${i}`, baseline: baseline(n) })) });
      expect(result.treated.median_baseline).toBe(25);
    });
  });
});

describe('dashboard-summary: draws', () => {
  const project = () => ({ path, dir: 'demo', name: 'Demo', config: { score_cutoff: 7 } });
  const seedChanges = (content) => {
    seedKeywords([]);
    writeFileSync(join(path, 'seo/changes.json'), content, 'utf8');
  };
  const ledger = {
    version: 1, updated: null, skipped: [],
    entries: [{ id: 'e1', kind: 'change', slug: 'a', merged_at: '2026-06-10', predicted: { type: 'title' } }],
    draws: [
      { id: 'd1', arm: 'treated', key: 'k', slug: 'a', type: 'title', urls: [], drawn_at: '2026-06-10', baseline: { impressions: 40 }, readings: { d28: null } },
      { id: 'd2', arm: 'holdout', key: 'k', slug: 'b', type: 'title', urls: [], drawn_at: '2026-06-10', baseline: null, readings: { d28: null } },
    ],
  };

  it('equals the draw summary of the changes ledger', async () => {
    seedChanges(JSON.stringify(ledger));
    const { draws } = await projectSummary(project(), { live: false });
    expect(draws).toEqual(drawSummary({ entries: ledger.entries, draws: ledger.draws }));
    expect(draws.treated).toMatchObject({ drawn: 1, executed: 1, median_baseline: 40 });
  });

  it('is null without a changes ledger', async () => {
    seedKeywords([]);
    expect((await projectSummary(project(), { live: false })).draws).toBeNull();
  });

  it('is null for an older ledger without a draws key', async () => {
    seedChanges(JSON.stringify({ version: 1, updated: null, entries: ledger.entries, skipped: [] }));
    expect((await projectSummary(project(), { live: false })).draws).toBeNull();
  });

  it('is null instead of throwing when the ledger is not valid JSON', async () => {
    seedChanges('{ not json');
    expect((await projectSummary(project(), { live: false })).draws).toBeNull();
  });
});
