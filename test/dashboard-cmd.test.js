import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const discoverProjects = vi.fn();
const projectSummary = vi.fn();
vi.mock('../src/lib/projects.js', () => ({ discoverProjects: (...a) => discoverProjects(...a) }));
vi.mock('../src/lib/dashboard.js', () => ({ projectSummary: (...a) => projectSummary(...a) }));

const { dashboardCommand } = await import('../src/commands/dashboard.js');

const summaryFor = (p) => ({
  project: p, updated: '2026-06-01', total: 0, counts: {}, backlog: [],
  rank: null, suggestions: [], liveError: null,
});

let logs;
beforeEach(() => {
  discoverProjects.mockReset();
  projectSummary.mockReset().mockImplementation(async (p) => summaryFor(p));
  logs = [];
  vi.spyOn(console, 'log').mockImplementation((...a) => logs.push(a.join(' ')));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(process, 'exit').mockImplementation((code) => { throw new Error(`exit:${code}`); });
});
afterEach(() => vi.restoreAllMocks());

describe('dashboard-cmd', () => {
  it('exits 1 when no projects are found', async () => {
    discoverProjects.mockReturnValue([]);
    await expect(dashboardCommand({})).rejects.toThrow('exit:1');
  });

  it('prints aggregated JSON with --json', async () => {
    discoverProjects.mockReturnValue([
      { dir: 'alpha', name: 'Alpha', config: {} },
      { dir: 'beta', name: 'Beta', config: {} },
    ]);
    await dashboardCommand({ json: true });
    const parsed = JSON.parse(logs.join('\n'));
    expect(parsed.map(s => s.project.dir)).toEqual(['alpha', 'beta']);
  });

  it('renders the live-pull error in the human overview', async () => {
    discoverProjects.mockReturnValue([{ dir: 'alpha', name: 'Alpha', config: {} }]);
    projectSummary.mockImplementation(async (p) => ({ ...summaryFor(p), liveError: 'invalid_grant: token expired' }));
    await dashboardCommand({});
    expect(logs.join('\n')).toMatch(/invalid_grant: token expired/);
  });

  it('filters projects by --project before summarizing', async () => {
    discoverProjects.mockReturnValue([
      { dir: 'alpha', name: 'Alpha', config: {} },
      { dir: 'beta', name: 'Beta', config: {} },
    ]);
    await dashboardCommand({ json: true, project: 'beta' });
    const parsed = JSON.parse(logs.join('\n'));
    expect(parsed).toHaveLength(1);
    expect(parsed[0].project.dir).toBe('beta');
    expect(projectSummary).toHaveBeenCalledTimes(1);
  });
});

describe('dashboard-cmd: traffic line', () => {
  it('prints the 28-day change and the page movers of a project with a page history', async () => {
    discoverProjects.mockReturnValue([{ dir: 'alpha', name: 'Alpha', config: {} }]);
    projectSummary.mockImplementation(async (p) => ({
      ...summaryFor(p),
      traffic: {
        ends: { from: '2026-10-04', to: '2026-11-22' },
        site: { current: { clicks: 80, impressions: 400 }, previous: { clicks: 40, impressions: 500 } },
        movers: [{ url: 'https://a.de/a', from: 20, to: 60, delta: 40 }, { url: 'https://a.de/b', from: 9, to: 1, delta: -8 }],
      },
    }));

    await dashboardCommand({});

    const out = logs.join('\n');
    expect(out).toMatch(/80 clicks \(\+100%\)/);
    expect(out).toMatch(/400 impr \(-20%\)/);
    expect(out).toMatch(/\/a 20→60 clicks/);
    expect(out).toMatch(/\/b 9→1 clicks/);
  });
});

describe('dashboard-cmd: index table', () => {
  const idx = (indexed, total, extra = {}) => ({ indexed, total, share: indexed / total, delta28: null, last_crawl: null, crawled_30d: null, open_alerts: 0, impressions28: null, ...extra });

  it('lists projects with an index snapshot by share ascending and prints n/a for missing data', async () => {
    discoverProjects.mockReturnValue([
      { dir: 'alpha', name: 'Alpha', config: {} },
      { dir: 'beta', name: 'Beta', config: {} },
      { dir: 'gamma', name: 'Gamma', config: {} },
    ]);
    projectSummary.mockImplementation(async (p) => ({ ...summaryFor(p), index: { alpha: idx(9, 10, { delta28: 0.1, last_crawl: '2026-11-29' }), beta: idx(0, 20), gamma: null }[p.dir] }));

    await dashboardCommand({});

    const lines = logs.join('\n').split('\n');
    const start = lines.findIndex(l => l.includes('INDEX') && !l.includes('PROJECT'));
    const table = lines.slice(start, lines.indexOf('', start)).join('\n');
    expect(table.indexOf('beta')).toBeGreaterThan(-1);
    expect(table.indexOf('beta')).toBeLessThan(table.indexOf('alpha'));
    expect(table).not.toMatch(/gamma/);
    expect(table).toMatch(/alpha\s+9\/10\s+90\.0%\s+\+10\.0pt\s+2026-11-29/);
    expect(table).toMatch(/beta\s+0\/20\s+0\.0%\s+n\/a/);
  });
});
