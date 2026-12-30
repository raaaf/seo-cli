import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

// Orchestration of `seo run`: reconcile, pipeline, state commits around the PRs,
// run report. The heavy collaborators (discover/generate/validate/pr/track, config
// load, GitHub) are mocked.

const discover = vi.fn();
const generatePage = vi.fn();
const generateCounterpart = vi.fn();
const validate = vi.fn();
const createPRs = vi.fn();
const prepareImprove = vi.fn();
const publishImprove = vi.fn();
const preparePrune = vi.fn();
const track = vi.fn();
const measure = vi.fn();
const assessAlerts = vi.fn();
const reviewPage = vi.fn();
const commitState = vi.fn();
const getPR = vi.fn();
const deleteBranch = vi.fn();
const getLlmStats = vi.fn();
const loadCatalog = vi.fn();
const queryPagePerformance = vi.fn();
const revertWorseRewrites = vi.fn();

const CONFIG = {
  project: 'demo', locale: 'de', locales: ['de'], score_cutoff: 7,
  weekly_cap: 2, max_new_pages_per_month: 4, landing_path: 'resources/landing/de/', repo: 'o/demo',
};

vi.mock('../src/lib/catalog.js', async (orig) => ({ ...(await orig()), loadCatalog: (...a) => loadCatalog(...a) }));
vi.mock('../src/steps/discover.js', () => ({ discover: (...a) => discover(...a) }));
// The queue step reads constants of generate.js through steps/improve.js, so only generatePage is replaced.
vi.mock('../src/steps/generate.js', async (orig) => ({ ...(await orig()), generatePage: (...a) => generatePage(...a) }));
// Search Console is the boundary of the queue's GSC pick.
vi.mock('../src/steps/revert.js', () => ({ revertWorseRewrites: (...a) => revertWorseRewrites(...a) }));
vi.mock('../src/lib/gsc.js', () => ({ queryPagePerformance: (...a) => queryPagePerformance(...a) }));
// linkAlternates is pure and already unit-tested in counterpart.test.js — keep the
// real implementation here, only the network-calling generateCounterpart is mocked.
vi.mock('../src/steps/counterpart.js', async (orig) => ({
  ...(await orig()), generateCounterpart: (...a) => generateCounterpart(...a),
}));
vi.mock('../src/steps/validate.js', () => ({ validate: (...a) => validate(...a) }));
// The fact checker calls the API with web search; the pipeline test only cares
// that the page survives it untouched.
vi.mock('../src/commands/improve.js', () => ({
  prepareImprove: (...a) => prepareImprove(...a),
  publishImprove: (...a) => publishImprove(...a),
  preparePrune: (...a) => preparePrune(...a),
}));
vi.mock('../src/steps/review.js', async (orig) => ({
  ...(await orig()),
  reviewPage: (...a) => reviewPage(...a),
}));
vi.mock('../src/steps/pr.js', () => ({ createPRs: (...a) => createPRs(...a) }));
vi.mock('../src/lib/state.js', () => ({ commitState: (...a) => commitState(...a) }));
vi.mock('../src/lib/github.js', () => ({ getPR: (...a) => getPR(...a), deleteBranch: (...a) => deleteBranch(...a) }));
vi.mock('../src/lib/claude.js', () => ({ getLlmStats: () => getLlmStats() }));
vi.mock('../src/steps/track.js', () => ({ track: (...a) => track(...a) }));
vi.mock('../src/steps/measure.js', () => ({ measure: (...a) => measure(...a) }));
vi.mock('../src/steps/assess.js', () => ({ assessAlerts: (...a) => assessAlerts(...a) }));
vi.mock('../src/lib/config.js', async (orig) => ({ ...(await orig()), loadConfig: () => CONFIG }));

const { runCommand } = await import('../src/commands/run.js');
const { loadKeywords } = await import('../src/lib/keywords.js');
const { loadImprovements } = await import('../src/lib/improvements.js');
const { loadChanges } = await import('../src/lib/changes.js');
const { makeCatalog } = await import('./helpers/catalog.js');
const { format } = await import('../src/lib/date.js');
const { BudgetExceededError } = await import('../src/lib/budget.js');
const { isHoldout, isoWeekOf } = await import('../src/lib/queue.js');

const REQUIRED = ['ANTHROPIC_API_KEY', 'GOOGLE_APPLICATION_CREDENTIALS', 'SERPAPI_KEY', 'GITHUB_TOKEN'];
let dir, cwd, saved, logs, reportPath;

function keywordsData() {
  return { keywords: [{ keyword: 'hochzeit planen', status: 'proposed', score: 9, target_slug: 'hochzeit-planen', type: 'guide' }] };
}

const opened = (url, slug = 'hochzeit-planen') => ({ prs: [{ url, keyword: 'hochzeit planen', slug }], warnings: [], errors: [] });
const report = () => JSON.parse(readFileSync(reportPath, 'utf8'));
const run = (opts = {}) => runCommand({ report: reportPath, ...opts });

function seedState(file, data) {
  mkdirSync(join(dir, 'seo'), { recursive: true });
  writeFileSync(join(dir, 'seo', file), JSON.stringify(data));
}

// A landing page with Search Console rows that make it the page the queue picks for a rewrite.
function seedGscPage(slug = 'preise') {
  CONFIG.base_url = 'https://demo.example';
  mkdirSync(join(dir, 'resources/landing/de'), { recursive: true });
  writeFileSync(join(dir, `resources/landing/de/${slug}.md`), `---\nslug: ${slug}\n---\nbody`);
  queryPagePerformance.mockResolvedValue([{ keys: [`https://demo.example/${slug}`, `${slug} kosten`], position: 12, impressions: 500, clicks: 5 }]);
}

function manyKeywords(n) {
  return { keywords: Array.from({ length: n }, (_, i) => ({ keyword: `kw ${i}`, status: 'proposed', score: 9, target_slug: `slug-${i}`, type: 'guide' })) };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'seo-run-'));
  cwd = process.cwd();
  process.chdir(dir);
  saved = {};
  for (const k of REQUIRED) { saved[k] = process.env[k]; process.env[k] = 'x'; }
  reportPath = join(dir, 'report.json');
  // A Search Console pick is held out by a hash of its slug: off here, the draw tests switch it on.
  CONFIG.learning = { holdout: false };
  for (const fn of [discover, generatePage, generateCounterpart, validate, createPRs, prepareImprove, publishImprove, preparePrune, track, measure, assessAlerts, commitState, getPR, deleteBranch, reviewPage]) fn.mockReset();
  getLlmStats.mockReset();
  loadCatalog.mockReset();
  loadCatalog.mockResolvedValue(null);
  queryPagePerformance.mockReset();
  queryPagePerformance.mockResolvedValue([]);
  revertWorseRewrites.mockReset();
  revertWorseRewrites.mockResolvedValue([]);
  getLlmStats.mockReturnValue({ subscription_calls: 0, api_calls: 0, usd_equivalent: 0, fallbacks: [] });
  commitState.mockResolvedValue([]);
  measure.mockResolvedValue({ entries: 0, due: 0, measured: 0, changed: [] });
  assessAlerts.mockResolvedValue([]);
  deleteBranch.mockResolvedValue();
  createPRs.mockResolvedValue({ prs: [], warnings: [], errors: [] });
  reviewPage.mockImplementation(async (markdown) => ({ markdown, findings: [] }));
  generatePage.mockResolvedValue('---\nslug: hochzeit-planen\n---\nbody');
  validate.mockReturnValue({ ok: true, errors: [], warnings: [] });
  logs = [];
  vi.spyOn(console, 'log').mockImplementation((...a) => logs.push(a.join(' ')));
  vi.spyOn(console, 'error').mockImplementation((...a) => logs.push(a.join(' ')));
});
afterEach(() => {
  for (const k of ['base_url', 'overlays', 'paused', 'max_prs_per_run', 'seasons', 'assessed_rewrites', 'learning']) delete CONFIG[k];
  CONFIG.weekly_cap = 2;
  process.chdir(cwd);
  for (const k of REQUIRED) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

describe('run-pipeline', () => {
  describe('seasons in the report', () => {
    const inDays = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
    afterEach(() => { delete CONFIG.seasons; CONFIG.weekly_cap = 2; });

    it('lists an active season with its seeded keywords and the refreshed slug', async () => {
      CONFIG.seasons = [{ name: 'Muttertag', peak: inDays(20).slice(5), pages: ['muttertag'] }];
      CONFIG.weekly_cap = 0; // nothing to generate, so the run takes the improve slot
      seedState('keywords.json', { keywords: [{ keyword: 'old', status: 'skip', score: 2, season: 'Muttertag' }] });
      discover.mockResolvedValue({ keywords: [
        { keyword: 'old', status: 'skip', score: 2, season: 'Muttertag' },
        { keyword: 'muttertag geschenk', status: 'proposed', score: 9, source: 'season', season: 'Muttertag' },
        { keyword: 'muttertag basteln', status: 'skip', score: 3, source: 'season', season: 'Muttertag' },
      ] });
      mkdirSync(join(dir, 'resources/landing/de'), { recursive: true });
      writeFileSync(join(dir, 'resources/landing/de/muttertag.md'), '---\nslug: muttertag\n---\nbody');
      prepareImprove.mockResolvedValue({ slug: 'muttertag', season: 'Muttertag', files: [] });
      publishImprove.mockResolvedValue('https://github.com/o/demo/pull/5');

      await run();

      expect(report().seasons).toEqual([{ name: 'Muttertag', peak: inDays(20), seeded: 1, refreshed: 'muttertag' }]);
    });

    it('counts a seeded keyword generated in the same run, but not a skipped one', async () => {
      CONFIG.seasons = [{ name: 'Muttertag', peak: inDays(20).slice(5) }];
      discover.mockResolvedValue({ keywords: [
        { keyword: 'muttertag geschenk', status: 'proposed', score: 9, target_slug: 'muttertag-geschenk', type: 'guide', source: 'season', season: 'Muttertag' },
        { keyword: 'muttertag basteln', status: 'skip', score: 3, source: 'season', season: 'Muttertag' },
      ] });
      await run();
      expect(generatePage).toHaveBeenCalledTimes(1);
      expect(report().seasons[0]).toMatchObject({ seeded: 1, refreshed: null });
    });

    it('also rewrites the seasonal page in a week that generates pages', async () => {
      CONFIG.seasons = [{ name: 'Muttertag', peak: inDays(20).slice(5), pages: ['muttertag'] }];
      mkdirSync(join(dir, 'resources/landing/de'), { recursive: true });
      writeFileSync(join(dir, 'resources/landing/de/muttertag.md'), '---\nslug: muttertag\n---\nbody');
      discover.mockResolvedValue(keywordsData());
      createPRs.mockResolvedValue(opened('https://github.com/o/demo/pull/1'));
      prepareImprove.mockResolvedValue({ slug: 'muttertag', season: 'Muttertag', files: [] });
      publishImprove.mockResolvedValue('https://github.com/o/demo/pull/5');

      await run();

      expect(generatePage).toHaveBeenCalledTimes(1);
      expect(prepareImprove).toHaveBeenCalledTimes(1);
      expect(report().prs).toEqual(expect.arrayContaining([{ url: 'https://github.com/o/demo/pull/5', kind: 'improve', slug: 'muttertag' }]));
    });

    it('still opens the PRs of generated pages when the seasonal rewrite throws', async () => {
      CONFIG.seasons = [{ name: 'Muttertag', peak: inDays(20).slice(5), pages: ['muttertag'] }];
      mkdirSync(join(dir, 'resources/landing/de'), { recursive: true });
      writeFileSync(join(dir, 'resources/landing/de/muttertag.md'), '---\nslug: muttertag\n---\nbody');
      discover.mockResolvedValue(keywordsData());
      createPRs.mockResolvedValue(opened('https://github.com/o/demo/pull/1'));
      prepareImprove.mockRejectedValue(new Error('rewrite exploded'));

      await run();

      expect(createPRs).toHaveBeenCalledTimes(1);
      expect(createPRs.mock.calls[0][0].generatedPages).toHaveLength(1);
      expect(report().warnings).toContain('Seasonal rewrite failed: rewrite exploded');
      expect(report().status).toBe('prs_opened');
    });

    it('keeps the new pages\' inbound-link edits off the files of the seasonal PR', async () => {
      CONFIG.seasons = [{ name: 'Muttertag', peak: inDays(20).slice(5), pages: ['muttertag'] }];
      mkdirSync(join(dir, 'resources/landing/de'), { recursive: true });
      writeFileSync(join(dir, 'resources/landing/de/muttertag.md'), '---\nslug: muttertag\n---\nbody');
      discover.mockResolvedValue(keywordsData());
      createPRs.mockResolvedValue(opened('https://github.com/o/demo/pull/1'));
      prepareImprove.mockResolvedValue({ slug: 'muttertag', season: 'Muttertag', files: [
        { path: 'resources/landing/de/muttertag.md', content: 'x' },
        { path: 'resources/landing/de/ratgeber.md', content: 'y' },
      ] });
      publishImprove.mockResolvedValue('https://github.com/o/demo/pull/5');

      await run();

      expect(createPRs.mock.calls[0][0].exclude).toEqual(['muttertag', 'ratgeber']);
    });

    it('rewrites a page Google skips next to the seasonal page, in its own PR', async () => {
      CONFIG.seasons = [{ name: 'Muttertag', peak: inDays(20).slice(5), pages: ['muttertag'] }];
      CONFIG.base_url = 'https://demo.example';
      mkdirSync(join(dir, 'resources/landing/de'), { recursive: true });
      for (const slug of ['muttertag', 'teamevent']) writeFileSync(join(dir, `resources/landing/de/${slug}.md`), `---\nslug: ${slug}\n---\nbody`);
      seedState('alerts.json', { open: [{
        id: 'deindexed:https://demo.example/teamevent', kind: 'deindexed',
        diagnosis: { cause: 'clean', urls: [{ url: 'https://demo.example/teamevent' }] },
        assessment: { assessed_at: '2026-11-01', likely_causes: ['x'], actions: [{ action: 'y' }] },
      }] });
      discover.mockResolvedValue(keywordsData());
      createPRs.mockResolvedValue(opened('https://github.com/o/demo/pull/1'));
      prepareImprove
        .mockResolvedValueOnce({ slug: 'muttertag', season: 'Muttertag', files: [{ path: 'resources/landing/de/muttertag.md', content: 'x' }] })
        .mockResolvedValueOnce({ slug: 'teamevent', assessed: 'deindexed:https://demo.example/teamevent', files: [{ path: 'resources/landing/de/teamevent.md', content: 'y' }] });
      publishImprove.mockResolvedValueOnce('https://github.com/o/demo/pull/5').mockResolvedValueOnce('https://github.com/o/demo/pull/6');

      try {
        await run();
      } finally {
        delete CONFIG.base_url;
      }

      expect(prepareImprove).toHaveBeenCalledTimes(2);
      expect(prepareImprove.mock.calls[1][0]).toMatchObject({ pick: { kind: 'assessed', slug: 'teamevent' }, skip: ['muttertag'] });
      expect(createPRs.mock.calls[0][0].exclude).toEqual(['muttertag', 'teamevent']);
      expect(report().prs).toEqual(expect.arrayContaining([
        { url: 'https://github.com/o/demo/pull/5', kind: 'improve', slug: 'muttertag' },
        { url: 'https://github.com/o/demo/pull/6', kind: 'improve', slug: 'teamevent', assessed: 'deindexed:https://demo.example/teamevent' },
      ]));
      expect(report().seasons[0].refreshed).toBe('muttertag');
    });

    it('proposes a merge for a page a rewrite did not help, next to the seasonal rewrite', async () => {
      CONFIG.seasons = [{ name: 'Muttertag', peak: inDays(20).slice(5), pages: ['muttertag'] }];
      CONFIG.base_url = 'https://demo.example';
      mkdirSync(join(dir, 'resources/landing/de'), { recursive: true });
      for (const slug of ['muttertag', 'teamevent', 'firmenfeier']) writeFileSync(join(dir, `resources/landing/de/${slug}.md`), `---\nslug: ${slug}\n---\nbody`);
      const id = 'deindexed:https://demo.example/teamevent';
      seedState('alerts.json', { open: [{
        id, kind: 'deindexed',
        diagnosis: { cause: 'clean', urls: [{ url: 'https://demo.example/teamevent' }] },
        assessment: { assessed_at: '2026-11-01', likely_causes: ['x'], actions: [{ action: 'y' }], merge_into: 'firmenfeier' },
      }] });
      seedState('improvements.json', { version: 1, entries: [{ slug: 'teamevent', date: '2026-09-01', merged_at: '2026-09-02T00:00:00Z', queries: [] }] });
      seedState('index-status.json', { version: 1, entries: [{ url: 'https://demo.example/firmenfeier', verdict: 'PASS' }] });
      discover.mockResolvedValue(keywordsData());
      createPRs.mockResolvedValue(opened('https://github.com/o/demo/pull/1'));
      // A merge ranks before a refresh.
      prepareImprove
        .mockResolvedValueOnce({ slug: 'firmenfeier', mergeAlert: id, mergeFrom: ['teamevent'], files: [{ path: 'resources/landing/de/firmenfeier.md', content: 'y' }, { path: 'resources/landing/de/teamevent.md', delete: true }] })
        .mockResolvedValueOnce({ slug: 'muttertag', season: 'Muttertag', files: [{ path: 'resources/landing/de/muttertag.md', content: 'x' }] });
      publishImprove.mockResolvedValueOnce('https://github.com/o/demo/pull/7').mockResolvedValueOnce('https://github.com/o/demo/pull/5');

      try {
        await run();
      } finally {
        delete CONFIG.base_url;
      }

      expect(prepareImprove).toHaveBeenCalledTimes(2);
      expect(prepareImprove.mock.calls[0][0]).toMatchObject({ slug: 'firmenfeier', mergeFrom: ['teamevent'], mergeAlert: id, skipOverlays: true });
      expect(prepareImprove.mock.calls[1][0]).toMatchObject({ pick: { kind: 'season', slug: 'muttertag' }, skip: ['firmenfeier', 'teamevent'] });
      expect(report().prs).toEqual(expect.arrayContaining([
        { url: 'https://github.com/o/demo/pull/7', kind: 'merge', slug: 'firmenfeier', from: ['teamevent'], assessed: id, held: true },
      ]));
    });

    it('proposes removing a page two rewrites did not get indexed, without an LLM call', async () => {
      CONFIG.base_url = 'https://demo.example';
      mkdirSync(join(dir, 'resources/landing/de'), { recursive: true });
      writeFileSync(join(dir, 'resources/landing/de/teamevent.md'), '---\nslug: teamevent\nrelated_pages:\n  - firmenfeier\n---\nbody');
      writeFileSync(join(dir, 'resources/landing/de/firmenfeier.md'), '---\nslug: firmenfeier\n---\nbody');
      const id = 'deindexed:https://demo.example/teamevent';
      seedState('alerts.json', { open: [{ id, kind: 'deindexed', since: '2026-06-01', diagnosis: { cause: 'clean', urls: [{ url: 'https://demo.example/teamevent' }] } }] });
      seedState('improvements.json', { version: 1, entries: [
        { slug: 'teamevent', date: '2026-05-01', merged_at: '2026-05-02T00:00:00Z', queries: [] },
        { slug: 'teamevent', date: '2026-07-01', merged_at: '2026-07-02T00:00:00Z', queries: [] },
      ] });
      seedState('index-status.json', { version: 1, entries: [{ url: 'https://demo.example/firmenfeier', verdict: 'PASS' }] });
      discover.mockResolvedValue(keywordsData());
      createPRs.mockResolvedValue(opened('https://github.com/o/demo/pull/1'));
      prepareImprove.mockResolvedValue(null);
      preparePrune.mockReturnValue({ slug: 'teamevent', into: 'firmenfeier', pruneAlert: id, files: [{ path: 'resources/landing/de/teamevent.md', delete: true }] });
      publishImprove.mockResolvedValueOnce('https://github.com/o/demo/pull/9');

      try {
        await run();
      } finally {
        delete CONFIG.base_url;
      }

      expect(preparePrune).toHaveBeenCalledWith({ slug: 'teamevent', into: 'firmenfeier', alert_id: id }, expect.objectContaining({ cwd: expect.any(String) }));
      expect(report().prs).toEqual(expect.arrayContaining([
        { url: 'https://github.com/o/demo/pull/9', kind: 'prune', slug: 'teamevent', into: 'firmenfeier', assessed: id, held: true },
      ]));
    });

    it('takes no extra slot with assessed_rewrites: false', async () => {
      CONFIG.seasons = [{ name: 'Muttertag', peak: inDays(20).slice(5), pages: ['muttertag'] }];
      CONFIG.base_url = 'https://demo.example';
      CONFIG.assessed_rewrites = false;
      mkdirSync(join(dir, 'resources/landing/de'), { recursive: true });
      for (const slug of ['muttertag', 'teamevent']) writeFileSync(join(dir, `resources/landing/de/${slug}.md`), `---\nslug: ${slug}\n---\nbody`);
      seedState('alerts.json', { open: [{
        id: 'deindexed:https://demo.example/teamevent', kind: 'deindexed',
        diagnosis: { cause: 'clean', urls: [{ url: 'https://demo.example/teamevent' }] },
        assessment: { assessed_at: '2026-11-01', likely_causes: ['x'], actions: [{ action: 'y' }] },
      }] });
      discover.mockResolvedValue(keywordsData());
      createPRs.mockResolvedValue(opened('https://github.com/o/demo/pull/1'));
      prepareImprove.mockResolvedValue({ slug: 'muttertag', season: 'Muttertag', files: [] });
      publishImprove.mockResolvedValue('https://github.com/o/demo/pull/5');

      try {
        await run();
      } finally {
        delete CONFIG.base_url;
        delete CONFIG.assessed_rewrites;
      }

      expect(prepareImprove).toHaveBeenCalledTimes(1);
    });

    it('does not improve in a generation week without a seasonal page', async () => {
      CONFIG.seasons = [{ name: 'Muttertag', peak: inDays(20).slice(5), pages: ['muttertag'] }];
      discover.mockResolvedValue(keywordsData());
      await run();
      expect(generatePage).toHaveBeenCalledTimes(1);
      expect(prepareImprove).not.toHaveBeenCalled();
    });

    it('omits the key when no season is active', async () => {
      CONFIG.seasons = [{ name: 'Muttertag', peak: inDays(-20).slice(5) }];
      discover.mockResolvedValue({ keywords: [] });
      await run();
      expect(report()).not.toHaveProperty('seasons');
    });
  });

  it('measures after the reconcile and before discover, and puts the result in the report', async () => {
    const order = [];
    getPR.mockImplementation(async () => { order.push('reconcile'); return { state: 'open' }; });
    seedState('keywords.json', { keywords: [{ keyword: 'a', status: 'pr_opened', pr_url: 'https://github.com/o/demo/pull/9', pr_opened_at: '2026-10-01' }] });
    measure.mockImplementation(async () => { order.push('measure'); return { entries: 3, due: 1, measured: 1, changed: [] }; });
    discover.mockImplementation(async () => { order.push('discover'); return { keywords: [] }; });

    await run();

    expect(order).toEqual(['reconcile', 'measure', 'discover']);
    expect(measure.mock.calls[0][0]).toMatchObject({ dryRun: false });
    expect(report().measurement).toMatchObject({ entries: 3, measured: 1 });
  });

  it('turns a failing measurement into a warning and carries on', async () => {
    measure.mockRejectedValue(new Error('ledger corrupt'));
    discover.mockResolvedValue(keywordsData());
    createPRs.mockResolvedValue(opened('https://github.com/o/demo/pull/1'));

    await run();

    expect(report().status).toBe('prs_opened');
    expect(report().warnings).toContain('Measurement failed: ledger corrupt');
    expect(report().measurement).toBeUndefined();
  });

  it('assesses index alerts after the measurement and before discover, and puts the result in the report', async () => {
    const order = [];
    measure.mockImplementation(async () => { order.push('measure'); return { entries: 0, due: 0, measured: 0, changed: [] }; });
    assessAlerts.mockImplementation(async () => { order.push('assess'); return [{ alert_id: 'site_not_indexed', actions: [] }]; });
    discover.mockImplementation(async () => { order.push('discover'); return { keywords: [] }; });

    await run();

    expect(order).toEqual(['measure', 'assess', 'discover']);
    expect(assessAlerts.mock.calls[0][0]).toMatchObject({ dryRun: false });
    expect(report().assessments).toEqual([{ alert_id: 'site_not_indexed', actions: [], followup: { status: 'site' } }]);
  });

  it('turns a failing assessment into a warning and carries on', async () => {
    assessAlerts.mockRejectedValue(new Error('no claude access'));
    discover.mockResolvedValue(keywordsData());
    createPRs.mockResolvedValue(opened('https://github.com/o/demo/pull/1'));

    await run();

    expect(report().status).toBe('prs_opened');
    expect(report().warnings).toContain('Assessment failed: no claude access');
  });

  it('ends with budget_exceeded when the assessment runs into the budget', async () => {
    assessAlerts.mockRejectedValue(new BudgetExceededError('Anthropic monthly budget exhausted'));

    await run();

    expect(report()).toMatchObject({ status: 'budget_exceeded', errors: ['Anthropic monthly budget exhausted'] });
    expect(discover).not.toHaveBeenCalled();
  });

  it('runs discover → generate → state → PRs → state → track', async () => {
    discover.mockResolvedValue(keywordsData());
    const order = [];
    commitState.mockImplementation(async () => { order.push('state'); return []; });
    createPRs.mockImplementation(async () => { order.push('prs'); return opened('https://github.com/o/demo/pull/1'); });
    track.mockImplementation(async () => { order.push('track'); });

    await run();

    expect(discover).toHaveBeenCalledTimes(1);
    expect(generatePage).toHaveBeenCalledTimes(1);
    const prArg = createPRs.mock.calls[0][0];
    expect(prArg.generatedPages).toHaveLength(1);
    expect(prArg.generatedPages[0].slug).toBe('hochzeit-planen');
    expect(order).toEqual(['state', 'prs', 'track', 'state']);
    expect(commitState.mock.calls[0][0]).toMatchObject({ repo: 'o/demo', cwd: process.cwd() });
  });

  it('commits the generated keyword as proposed before the PRs, and as pr_opened with its pr_url after', async () => {
    discover.mockResolvedValue(keywordsData());
    let beforePRs;
    commitState.mockImplementationOnce(async () => { beforePRs = loadKeywords(dir).keywords[0]; return []; });
    createPRs.mockImplementation(async ({ keywordsData: kd }) => {
      Object.assign(kd.keywords[0], { status: 'pr_opened', pr_url: 'https://github.com/o/demo/pull/1' }); // what pr.js does
      return opened('https://github.com/o/demo/pull/1');
    });

    await run();

    expect(beforePRs.status).toBe('proposed');
    expect(loadKeywords(dir).keywords[0]).toMatchObject({ status: 'pr_opened', pr_url: 'https://github.com/o/demo/pull/1' });
  });

  it('sets keywords whose PR failed back to proposed in the final state', async () => {
    const data = keywordsData();
    discover.mockResolvedValue(data);
    createPRs.mockImplementation(async ({ keywordsData: kd }) => {
      kd.keywords[0].status = 'proposed'; // what pr.js does for a failed PR
      return { prs: [], warnings: [], errors: ['PR creation failed for "hochzeit planen": GitHub 500'] };
    });

    await run();

    expect(loadKeywords(dir).keywords[0].status).toBe('proposed');
    expect(report()).toMatchObject({ status: 'failed', prs: [], errors: [expect.stringMatching(/GitHub 500/)] });
  });

  it('writes the run log before the final state commit, also when the run fails, and none on --dry-run', async () => {
    const seen = [];
    commitState.mockImplementation(async () => { seen.push(existsSync(join(dir, 'seo/runs.jsonl'))); return []; });
    discover.mockResolvedValue(keywordsData());
    createPRs.mockResolvedValue(opened('https://github.com/o/demo/pull/1'));

    await run();
    expect(seen).toEqual([false, true]);
    expect(JSON.parse(readFileSync(join(dir, 'seo/last-run.json'), 'utf8'))).toMatchObject({ mode: 'run', status: 'prs_opened' });

    discover.mockRejectedValue(new Error('boom'));
    await expect(run()).rejects.toThrow('boom');
    const lines = readFileSync(join(dir, 'seo/runs.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    expect(lines.map(l => l.status)).toEqual(['prs_opened', 'failed']);

    discover.mockResolvedValue(keywordsData());
    rmSync(join(dir, 'seo'), { recursive: true });
    await run({ dryRun: true });
    expect(existsSync(join(dir, 'seo/runs.jsonl'))).toBe(false);
  });

  it('skips PR and track on --dry-run, with no reconcile and no state commit, but still reports', async () => {
    discover.mockResolvedValue(keywordsData());
    await run({ dryRun: true });
    expect(createPRs).not.toHaveBeenCalled();
    expect(track).not.toHaveBeenCalled();
    expect(commitState).not.toHaveBeenCalled();
    expect(getPR).not.toHaveBeenCalled();
    expect(report().status).toBe('idle');
  });

  it('retries generation once with validator feedback after a failed validation', async () => {
    discover.mockResolvedValue(keywordsData());
    createPRs.mockResolvedValue(opened('https://github.com/o/demo/pull/2'));
    validate.mockReset();
    validate
      .mockReturnValueOnce({ ok: false, errors: ['Body too short: 10 words (min 800)'], warnings: [] })
      .mockReturnValue({ ok: true, errors: [], warnings: [] });

    await run();

    expect(generatePage).toHaveBeenCalledTimes(2);
    // second attempt receives the failed validation result as feedback (4th arg)
    expect(generatePage.mock.calls[1][3]).toMatchObject({ ok: false });
    expect(createPRs.mock.calls[0][0].generatedPages).toHaveLength(1);
  });

  it('drops a page whose fact check did not run and keeps the keyword proposed', async () => {
    const data = keywordsData();
    discover.mockResolvedValue(data);
    reviewPage.mockImplementation(async (markdown) => ({ markdown, findings: [], unchecked: true, error: 'Claude returned no JSON:' }));

    await run();

    expect(logs.join('\n')).toMatch(/fact check did not run: Claude returned no JSON/);
    expect(data.keywords[0].status).toBe('proposed');
    expect(createPRs).not.toHaveBeenCalled();
  });

  it('drops a page whose high-severity fix breaks validation instead of publishing the unpatched one', async () => {
    discover.mockResolvedValue(keywordsData());
    reviewPage.mockResolvedValue({ markdown: 'patched', findings: [{ severity: 'high', applied: true }] });
    validate.mockImplementation((md) => ({ ok: md !== 'patched', errors: [], warnings: [] }));

    await run();

    expect(createPRs).not.toHaveBeenCalled();
    expect(loadKeywords(dir).keywords[0].status).toBe('validation_failed');
  });

  it('marks a keyword validation_failed after two failed attempts and opens no PR', async () => {
    const data = keywordsData();
    discover.mockResolvedValue(data);
    validate.mockReset();
    validate.mockReturnValue({ ok: false, errors: ['Body too short'], warnings: [] });

    await run();

    expect(generatePage).toHaveBeenCalledTimes(2);
    expect(data.keywords[0].status).toBe('validation_failed');
    expect(createPRs).not.toHaveBeenCalled();
    expect(track).toHaveBeenCalledTimes(1); // tracking still runs
  });

  it('never runs more than the concurrency cap (2) of generations at once', async () => {
    CONFIG.weekly_cap = 4;
    try {
      discover.mockResolvedValue(manyKeywords(4));
      createPRs.mockResolvedValue(opened('https://github.com/o/demo/pull/3'));
      let active = 0;
      let maxActive = 0;
      generatePage.mockReset();
      generatePage.mockImplementation(async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise(r => setTimeout(r, 5));
        active--;
        return '---\nslug: x\n---\nbody';
      });

      await run();

      expect(maxActive).toBeLessThanOrEqual(2);
      expect(createPRs.mock.calls[0][0].generatedPages).toHaveLength(4);
    } finally {
      CONFIG.weekly_cap = 2;
    }
  });

  it('generates a reciprocal counterpart page and links alternates on both pages', async () => {
    CONFIG.counterpart_locale = 'en';
    try {
      discover.mockResolvedValue(keywordsData());
      createPRs.mockResolvedValue(opened('https://github.com/o/demo/pull/4'));
      generateCounterpart.mockResolvedValue({ markdown: '---\nslug: wedding-planning\n---\nbody', slug: 'wedding-planning' });

      await run();

      const pages = createPRs.mock.calls[0][0].generatedPages;
      expect(pages).toHaveLength(2);

      const dePage = pages.find(p => p.locale === 'de');
      const enPage = pages.find(p => p.locale === 'en');
      expect(dePage.markdown).toContain('alternate: wedding-planning');
      expect(enPage.slug).toBe('wedding-planning');
      expect(enPage.markdown).toContain('alternate: hochzeit-planen');
      expect(enPage.filePath).toBe('resources/landing/en/wedding-planning.md');
      // The source page's own slug is taken: both pages would claim the bare /slug URL.
      expect(generateCounterpart.mock.calls[0][4].extraExistingSlugs).toContain('hochzeit-planen');
    } finally {
      delete CONFIG.counterpart_locale;
    }
  });

  it('hands every locale the configured landing_path, so its own directory resolves once', async () => {
    const { localeLandingPath } = await import('../src/lib/config.js');
    CONFIG.locales = ['de', 'en'];
    try {
      discover.mockResolvedValue(keywordsData());
      createPRs.mockResolvedValue(opened('https://github.com/o/demo/pull/5'));

      await run();

      const enCall = reviewPage.mock.calls.find(c => c[2].locale === 'en');
      expect(localeLandingPath(enCall[2], 'en')).toBe('resources/landing/en/');
    } finally {
      CONFIG.locales = ['de'];
    }
  });

  it('rejects a counterpart whose steps count differs from the source page', async () => {
    CONFIG.counterpart_locale = 'en';
    try {
      const data = keywordsData();
      discover.mockResolvedValue(data);
      generatePage.mockResolvedValue('---\nslug: hochzeit-planen\n---\nbody');
      generateCounterpart.mockResolvedValue({
        markdown: '---\nslug: wedding-planning\nsteps:\n  - a\n  - b\n---\nbody',
        slug: 'wedding-planning',
      });

      await run();

      expect(generateCounterpart).toHaveBeenCalledTimes(2);
      expect(createPRs).not.toHaveBeenCalled();
      expect(logs.join('\n')).toMatch(/steps count differs from the source page: 2 instead of 0/);
      expect(generateCounterpart.mock.calls[1][4].validatorFeedback).toMatch(/steps count differs/);
    } finally {
      delete CONFIG.counterpart_locale;
    }
  });

  it('drops the default-locale page too when its counterpart fails, and leaves the keyword for next run', async () => {
    CONFIG.counterpart_locale = 'en';
    try {
      const data = keywordsData();
      discover.mockResolvedValue(data);
      generateCounterpart.mockRejectedValue(new Error('Counterpart generation failed: slug collides'));

      await run();

      expect(createPRs).not.toHaveBeenCalled();
      expect(data.keywords[0].status).toBe('proposed');
      expect(logs.join('\n')).toMatch(/Counterpart skipped/);
      expect(logs.join('\n')).toMatch(/the pair ships together or not at all/);
      expect(data.keywords[0].counterpart_failures).toBe(1);
    } finally {
      delete CONFIG.counterpart_locale;
    }
  });
});

describe('counterpart failure limit', () => {
  it('marks the keyword validation_failed with a note when its counterpart failed in a second run', async () => {
    CONFIG.counterpart_locale = 'en';
    try {
      const data = keywordsData();
      data.keywords[0].counterpart_failures = 1;
      discover.mockResolvedValue(data);
      generateCounterpart.mockRejectedValue(new Error('Counterpart generation failed: slug collides'));

      await run();

      expect(createPRs).not.toHaveBeenCalled();
      expect(data.keywords[0].status).toBe('validation_failed');
      expect(data.keywords[0].counterpart_failures).toBe(2);
      expect(data.keywords[0].note).toMatch(/en counterpart failed/);
    } finally {
      delete CONFIG.counterpart_locale;
    }
  });

  it('clears the failure counter when the pair ships', async () => {
    CONFIG.counterpart_locale = 'en';
    try {
      const data = keywordsData();
      data.keywords[0].counterpart_failures = 1;
      discover.mockResolvedValue(data);
      generateCounterpart.mockResolvedValue({ markdown: '---\nslug: wedding-planning\n---\nbody', slug: 'wedding-planning' });
      createPRs.mockResolvedValue(opened('https://github.com/o/demo/pull/5'));

      await run();

      expect(data.keywords[0]).not.toHaveProperty('counterpart_failures');
    } finally {
      delete CONFIG.counterpart_locale;
    }
  });
});

describe('change ledger kinds and predictions', () => {
  const URL_A = 'https://github.com/o/demo/pull/21';
  const URL_B = 'https://github.com/o/demo/pull/22';
  const predicted = { type: 'snippet_test', score: 900, basis: 'snippet problem' };

  it('records a merged snippet test as kind snippet and keeps what the queue predicted', async () => {
    discover.mockResolvedValue({ version: 1, keywords: [] });
    seedState('improvements.json', { version: 1, entries: [{ slug: 'preise', date: '2026-10-01', pr_url: URL_A, snippet: true, queue: predicted }] });
    getPR.mockResolvedValue({ state: 'merged', mergedAt: '2026-10-03T09:00:00Z' });

    await run();

    expect(loadChanges(dir).entries).toEqual([expect.objectContaining({ slug: 'preise', kind: 'snippet', predicted })]);
  });

  it('records a merged new page with the prediction stored on its keyword', async () => {
    discover.mockResolvedValue({ version: 1, keywords: [] });
    const queue = { type: 'new_page', score: 9, basis: 'GSC demand' };
    seedState('keywords.json', { keywords: [{ keyword: 'k', status: 'pr_opened', score: 9, target_slug: 'k-seite', pr_url: URL_B, pr_opened_at: '2026-10-01', queue }] });
    getPR.mockResolvedValue({ state: 'merged', mergedAt: '2026-10-03T09:00:00Z' });

    await run();

    expect(loadChanges(dir).entries).toEqual([expect.objectContaining({ slug: 'k-seite', kind: 'new', predicted: queue })]);
  });

  it('carries the index base from the improvements entry and from the keyword into the ledger, and adds none to old entries', async () => {
    discover.mockResolvedValue({ version: 1, keywords: [] });
    const base = { date: '2026-10-01', indexed: false };
    const newBase = { date: '2026-10-01', indexed: false };
    seedState('improvements.json', { version: 1, entries: [
      { slug: 'preise', date: '2026-10-01', pr_url: URL_A, index_base: base },
      { slug: 'alt', date: '2026-10-01', pr_url: 'https://github.com/o/demo/pull/23' },
    ] });
    seedState('keywords.json', { keywords: [{ keyword: 'k', status: 'pr_opened', score: 9, target_slug: 'k-seite', pr_url: URL_B, pr_opened_at: '2026-10-01', index_base: newBase }] });
    getPR.mockResolvedValue({ state: 'merged', mergedAt: '2026-10-03T09:00:00Z' });

    await run();

    const bySlug = Object.fromEntries(loadChanges(dir).entries.map(e => [e.slug, e]));
    expect(bySlug.preise.index_base).toEqual(base);
    expect(bySlug['k-seite'].index_base).toEqual(newBase);
    expect(bySlug.alt).not.toHaveProperty('index_base');
  });

  it('stores a new page as not indexed on its keyword when the page is generated', async () => {
    discover.mockResolvedValue(keywordsData());
    createPRs.mockImplementation(async ({ keywordsData: kd }) => {
      Object.assign(kd.keywords[0], { status: 'pr_opened', pr_url: URL_B });
      return opened(URL_B);
    });

    await run();

    expect(loadKeywords(dir).keywords[0].index_base).toEqual({ date: format(new Date()), indexed: false });
  });

  it('stores the snapshot state of an existing page on its improvements entry when the PR opens', async () => {
    seedGscPage();
    discover.mockResolvedValue({ version: 1, keywords: [] });
    seedState('index-status.json', { version: 1, entries: [{ url: 'https://demo.example/preise', verdict: 'FAIL', coverageState: 'Crawled - currently not indexed' }] });
    prepareImprove.mockResolvedValue({ slug: 'preise', files: [], record: {}, prTitle: 't', prBody: 'b' });
    publishImprove.mockImplementation(async () => {
      seedState('improvements.json', { version: 1, entries: [{ slug: 'preise', date: format(new Date()), pr_url: URL_A }] }); // what publishImprove records
      return URL_A;
    });

    await run();

    expect(loadImprovements(dir).entries[0].index_base).toEqual({ date: format(new Date()), indexed: false });
  });

  it('stores no index base for a page the snapshot does not know', async () => {
    seedGscPage();
    discover.mockResolvedValue({ version: 1, keywords: [] });
    prepareImprove.mockResolvedValue({ slug: 'preise', files: [], record: {}, prTitle: 't', prBody: 'b' });
    publishImprove.mockImplementation(async () => {
      seedState('improvements.json', { version: 1, entries: [{ slug: 'preise', date: format(new Date()), pr_url: URL_A }] });
      return URL_A;
    });

    await run();

    expect(loadImprovements(dir).entries[0]).not.toHaveProperty('index_base');
  });

  it('stores no index base while the snapshot only has an unknown state for the page', async () => {
    seedGscPage();
    discover.mockResolvedValue({ version: 1, keywords: [] });
    seedState('index-status.json', { version: 1, entries: [{ url: 'https://demo.example/preise', verdict: 'FAIL', coverageState: 'unknown' }] });
    prepareImprove.mockResolvedValue({ slug: 'preise', files: [], record: {}, prTitle: 't', prBody: 'b' });
    publishImprove.mockImplementation(async () => {
      seedState('improvements.json', { version: 1, entries: [{ slug: 'preise', date: format(new Date()), pr_url: URL_A }] });
      return URL_A;
    });

    await run();

    expect(loadImprovements(dir).entries[0]).not.toHaveProperty('index_base');
  });
});

describe('behaviour matrix of the improve slots', () => {
  const id = 'deindexed:https://demo.example/teamevent';
  const seedAssessed = (extra = {}) => {
    CONFIG.base_url = 'https://demo.example';
    mkdirSync(join(dir, 'resources/landing/de'), { recursive: true });
    for (const slug of ['teamevent', 'firmenfeier']) writeFileSync(join(dir, `resources/landing/de/${slug}.md`), `---\nslug: ${slug}\nrelated_pages:\n  - firmenfeier\n---\nbody`);
    seedState('alerts.json', { open: [{
      id, kind: 'deindexed', since: '2026-06-01',
      diagnosis: { cause: 'clean', urls: [{ url: 'https://demo.example/teamevent' }] },
      assessment: { assessed_at: '2026-11-01', likely_causes: ['x'], actions: [{ action: 'y' }], ...extra },
    }] });
  };
  afterEach(() => { delete CONFIG.base_url; });

  it('rewrites an assessed page also in a week that generates pages', async () => {
    seedAssessed();
    discover.mockResolvedValue(keywordsData());
    createPRs.mockResolvedValue(opened('https://github.com/o/demo/pull/1'));
    prepareImprove.mockResolvedValue({ slug: 'teamevent', assessed: id, files: [] });
    publishImprove.mockResolvedValue('https://github.com/o/demo/pull/5');

    await run();

    expect(generatePage).toHaveBeenCalledTimes(1);
    expect(prepareImprove).toHaveBeenCalledTimes(1);
    expect(report().prs).toEqual(expect.arrayContaining([{ url: 'https://github.com/o/demo/pull/5', kind: 'improve', slug: 'teamevent', assessed: id }]));
  });

  it('takes no second assessed rewrite when the primary rewrite already is the assessed one', async () => {
    seedAssessed();
    discover.mockResolvedValue({ version: 1, keywords: [] });
    prepareImprove.mockResolvedValue({ slug: 'teamevent', assessed: id, files: [] });
    publishImprove.mockResolvedValue('https://github.com/o/demo/pull/5');

    await run();

    expect(prepareImprove).toHaveBeenCalledTimes(1);
  });

  it('proposes neither a merge nor a removal while the shop is unreachable', async () => {
    seedAssessed({ merge_into: 'firmenfeier' });
    seedState('improvements.json', { version: 1, entries: [{ slug: 'teamevent', date: '2026-05-01', merged_at: '2026-05-02T00:00:00Z', queries: [] }, { slug: 'teamevent', date: '2026-07-01', merged_at: '2026-07-02T00:00:00Z', queries: [] }] });
    seedState('index-status.json', { version: 1, entries: [{ url: 'https://demo.example/firmenfeier', verdict: 'PASS' }] });
    loadCatalog.mockRejectedValue(new Error('Catalog unreachable'));
    prepareImprove.mockResolvedValue(null);

    await run();

    expect(prepareImprove.mock.calls.some(([o]) => o.mergeAlert)).toBe(false);
    expect(preparePrune).not.toHaveBeenCalled();
  });

  it('does not touch the pages of a sibling PR with the inbound-link edits of a new page', async () => {
    seedAssessed();
    discover.mockResolvedValue(keywordsData());
    createPRs.mockResolvedValue(opened('https://github.com/o/demo/pull/1'));
    prepareImprove.mockResolvedValue({ slug: 'teamevent', assessed: id, files: [{ path: 'resources/landing/de/teamevent.md', content: 'x' }, { path: 'resources/landing/de/ratgeber.md', content: 'y' }] });
    publishImprove.mockResolvedValue('https://github.com/o/demo/pull/5');

    await run();

    expect(createPRs.mock.calls[0][0].exclude).toEqual(['teamevent', 'ratgeber']);
  });
});

describe('the action queue', () => {
  const inDays = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  const SEASON = () => [{ name: 'Muttertag', peak: inDays(40).slice(5), pages: ['muttertag'] }];
  const pagesOnDisk = (...slugs) => {
    mkdirSync(join(dir, 'resources/landing/de'), { recursive: true });
    for (const slug of slugs) writeFileSync(join(dir, `resources/landing/de/${slug}.md`), `---\nslug: ${slug}\n---\nbody`);
  };
  const assessedAlert = (slug) => seedState('alerts.json', { open: [{
    id: `deindexed:https://demo.example/${slug}`, kind: 'deindexed',
    diagnosis: { cause: 'clean', urls: [{ url: `https://demo.example/${slug}` }] },
    assessment: { assessed_at: '2026-11-01', likely_causes: ['x'], actions: [{ action: 'y' }] },
  }] });
  const prepared = (slug, extra = {}) => ({ slug, files: [{ path: `resources/landing/de/${slug}.md`, content: 'x' }], ...extra });
  const queueOf = () => report().queue.map(e => [e.type, e.slug, e.status, e.reason]);

  it('opens at most the cap: two reverts, a refresh and the reserved new page, the rest waits', async () => {
    CONFIG.max_prs_per_run = 4;
    CONFIG.seasons = SEASON();
    CONFIG.base_url = 'https://demo.example';
    pagesOnDisk('muttertag', 'teamevent');
    assessedAlert('teamevent');
    discover.mockResolvedValue(manyKeywords(2));
    revertWorseRewrites.mockResolvedValue([
      { slug: 'a', status: 'opened', pr_url: 'https://github.com/o/demo/pull/31' },
      { slug: 'b', status: 'opened', pr_url: 'https://github.com/o/demo/pull/32' },
    ]);
    createPRs.mockResolvedValue(opened('https://github.com/o/demo/pull/33', 'slug-0'));
    prepareImprove.mockResolvedValue(prepared('muttertag', { season: 'Muttertag' }));
    publishImprove.mockResolvedValue('https://github.com/o/demo/pull/34');

    await run();

    expect(revertWorseRewrites.mock.calls[0][0].max).toBe(3);
    expect(generatePage).toHaveBeenCalledTimes(1);
    expect(prepareImprove).toHaveBeenCalledTimes(1);
    expect(report().prs.map(p => p.kind).sort()).toEqual(['improve', 'new', 'revert', 'revert']);
    expect(queueOf()).toEqual(expect.arrayContaining([
      ['revert', 'a', 'opened', null], ['revert', 'b', 'opened', null], ['refresh', 'muttertag', 'opened', null],
      ['new_page', 'slug-0', 'opened', null], ['rewrite', 'teamevent', 'deferred', 'cap'], ['new_page', 'slug-1', 'deferred', 'cap'],
    ]));
  });

  it('never runs an unplanned rewrite for a revert the cap deferred', async () => {
    CONFIG.max_prs_per_run = 4;
    discover.mockResolvedValue({ version: 1, keywords: [] });
    revertWorseRewrites.mockResolvedValue([{ slug: 'a', type: 'revert', status: 'deferred', reason: 'cap' }]);

    await run();

    expect(prepareImprove).not.toHaveBeenCalled();
  });

  it('keeps a held draft the owner closed, with the closing day, and never re-reads it', async () => {
    const PR = (n) => `https://github.com/o/demo/pull/${n}`;
    discover.mockResolvedValue({ version: 1, keywords: [] });
    prepareImprove.mockResolvedValue(null);
    seedState('improvements.json', { version: 1, entries: [{ slug: 'p', date: '2026-10-01', pr_url: PR(5), held: true }, { slug: 'q', date: '2026-10-01', pr_url: PR(6) }] });
    getPR.mockResolvedValue({ state: 'closed', mergedAt: null });

    await run();
    const entries = JSON.parse(readFileSync(join(dir, 'seo/improvements.json'), 'utf8')).entries;

    expect(entries.map(e => e.slug)).toEqual(['p']);
    expect(entries[0].closed_at).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(loadChanges(dir).entries).toEqual([]);
    getPR.mockClear();
    await run();
    expect(getPR.mock.calls.filter(c => c[0].url === PR(5))).toHaveLength(0);
  });

  it('lets the next entry the cap deferred move up when the one before yields nothing', async () => {
    CONFIG.max_prs_per_run = 1;
    CONFIG.seasons = SEASON();
    CONFIG.base_url = 'https://demo.example';
    pagesOnDisk('muttertag', 'teamevent');
    assessedAlert('teamevent');
    discover.mockResolvedValue({ version: 1, keywords: [] });
    prepareImprove.mockResolvedValueOnce(null).mockResolvedValueOnce(prepared('teamevent', { assessed: 'deindexed:https://demo.example/teamevent' }));
    publishImprove.mockResolvedValue('https://github.com/o/demo/pull/35');

    await run();

    expect(prepareImprove).toHaveBeenCalledTimes(2);
    expect(queueOf()).toEqual(expect.arrayContaining([['refresh', 'muttertag', 'deferred', 'not_prepared'], ['rewrite', 'teamevent', 'opened', null]]));
  });

  it('defers an entry whose pages a PR prepared before it already writes, inbound-link edits included', async () => {
    CONFIG.seasons = SEASON();
    CONFIG.base_url = 'https://demo.example';
    pagesOnDisk('muttertag', 'teamevent');
    assessedAlert('teamevent');
    discover.mockResolvedValue({ version: 1, keywords: [] });
    prepareImprove.mockResolvedValue(prepared('muttertag', { season: 'Muttertag', files: [{ path: 'resources/landing/de/muttertag.md', content: 'x' }, { path: 'resources/landing/de/teamevent.md', content: 'y' }] }));
    publishImprove.mockResolvedValue('https://github.com/o/demo/pull/36');

    await run();

    expect(prepareImprove).toHaveBeenCalledTimes(1);
    expect(queueOf()).toEqual(expect.arrayContaining([['rewrite', 'teamevent', 'deferred', 'overlap']]));
  });

  it('lets an assessed pick win over the Search Console pick of the same page', async () => {
    CONFIG.base_url = 'https://demo.example';
    seedGscPage('preise');
    assessedAlert('preise');
    discover.mockResolvedValue({ version: 1, keywords: [] });
    prepareImprove.mockResolvedValue(prepared('preise', { assessed: 'x' }));
    publishImprove.mockResolvedValue('https://github.com/o/demo/pull/37');

    await run();

    expect(prepareImprove).toHaveBeenCalledTimes(1);
    expect(prepareImprove.mock.calls[0][0].pick.kind).toBe('assessed');
  });

  describe('snippet test', () => {
    const rows = (impressions) => [{ keys: ['https://demo.example/preise', 'preise'], position: 3, impressions, clicks: 0 }];

    it('is a snippet test that merges by itself when the page has 100 impressions or more', async () => {
      seedGscPage('preise');
      queryPagePerformance.mockResolvedValue(rows(400));
      discover.mockResolvedValue({ version: 1, keywords: [] });
      prepareImprove.mockResolvedValue(prepared('preise', { snippet: true }));
      publishImprove.mockResolvedValue('https://github.com/o/demo/pull/38');

      await run();

      expect(prepareImprove.mock.calls[0][0].pick.kind).toBe('snippet');
      expect(publishImprove.mock.calls[0][0].auto).toBe(true);
      expect(report().prs).toEqual([{ url: 'https://github.com/o/demo/pull/38', kind: 'snippet', slug: 'preise' }]);
    });

    it('is a rewrite that merges by itself below 100 impressions', async () => {
      seedGscPage('preise');
      queryPagePerformance.mockResolvedValue(rows(60));
      discover.mockResolvedValue({ version: 1, keywords: [] });
      prepareImprove.mockResolvedValue(prepared('preise'));
      publishImprove.mockResolvedValue('https://github.com/o/demo/pull/39');

      await run();

      expect(prepareImprove.mock.calls[0][0].pick.kind).toBe('gsc');
      expect(publishImprove.mock.calls[0][0].auto).toBe(true);
      expect(report().prs).toEqual([{ url: 'https://github.com/o/demo/pull/39', kind: 'improve', slug: 'preise' }]);
    });
  });

  describe('brake, pause and self-monitoring', () => {
    it('holds new pages after a traffic drop that followed our last merge, and stays idle', async () => {
      seedState('alerts.json', { open: [{ id: 'traffic_drop', kind: 'traffic_drop', since: inDays(-2) }] });
      seedState('changes.json', { version: 1, entries: [{ id: 'm', kind: 'rewrite', slug: 'x', urls: [], merged_at: inDays(-14) }], skipped: [] });
      discover.mockResolvedValue(keywordsData());

      await run();

      expect(generatePage).not.toHaveBeenCalled();
      expect(report()).toMatchObject({ status: 'idle', prs: [] });
      expect(queueOf()).toEqual([['new_page', 'hochzeit-planen', 'blocked', 'brake']]);
      expect(report().warnings.join('\n')).toMatch(/Traffic brake active for 2 day/);
    });

    it('lets only reverts run while paused, and says so', async () => {
      CONFIG.paused = true;
      seedState('keywords.json', keywordsData());

      await run();

      expect(generatePage).not.toHaveBeenCalled();
      expect(queueOf()).toEqual([['new_page', 'hochzeit-planen', 'blocked', 'paused']]);
      expect(report().warnings.join('\n')).toMatch(/paused/);
    });

    it('spends nothing on assessment and discovery while paused, and says so in the report', async () => {
      CONFIG.paused = true;

      await run();

      expect(assessAlerts).not.toHaveBeenCalled();
      expect(discover).not.toHaveBeenCalled();
      expect(report().warnings).toContain('paused: assessment and discovery skipped');
    });

    it('warns when actions were selected and no PR was opened', async () => {
      CONFIG.seasons = SEASON();
      pagesOnDisk('muttertag');
      discover.mockResolvedValue({ version: 1, keywords: [] });
      prepareImprove.mockResolvedValue(prepared('muttertag', { season: 'Muttertag' }));
      publishImprove.mockResolvedValue(null);

      await run();

      expect(report().warnings).toContain('The queue selected 1 action(s), but no PR was opened');
      expect(queueOf()).toEqual([['refresh', 'muttertag', 'deferred', 'not_opened']]);
    });

    it('warns about a held draft that waited more than 14 days', async () => {
      seedState('improvements.json', { version: 1, entries: [{ slug: 'alt', date: inDays(-20), pr_url: 'https://github.com/o/demo/pull/3', held: true }] });
      getPR.mockResolvedValue({ state: 'open', mergedAt: null });
      discover.mockResolvedValue({ version: 1, keywords: [] });

      await run();

      expect(report().warnings.join('\n')).toMatch(/Draft for alt .* has waited 20 days/);
    });
  });

  describe('draws of the pooled comparison', () => {
    const today = () => format(new Date());
    const slugFor = (holdout) => Array.from({ length: 200 }, (_, i) => `page-${i}`).find(sl => isHoldout(sl, isoWeekOf(today()), 'rewrite') === holdout);
    const draws = () => loadChanges(dir).draws;
    beforeEach(() => {
      CONFIG.learning = {};
      discover.mockResolvedValue({ version: 1, keywords: [] });
    });

    it('records a held-out pick, runs no LLM and opens no PR, and does not warn about an unopened PR', async () => {
      const slug = slugFor(true);
      seedGscPage(slug);

      await run();

      expect(prepareImprove).not.toHaveBeenCalled();
      expect(publishImprove).not.toHaveBeenCalled();
      expect(draws()).toEqual([{
        id: `draw:${slug}:rewrite:${today()}`, arm: 'holdout', key: 'rewrite:gsc', slug, type: 'rewrite',
        urls: [`https://demo.example/${slug}`], drawn_at: today(), baseline: null, readings: { d28: null },
      }]);
      expect(loadChanges(dir).entries).toEqual([]);
      expect(queueOf()).toEqual([['rewrite', slug, 'holdout', 'holdout']]);
      expect(report().warnings.join('\n')).not.toMatch(/no PR was opened/);
    });

    it('records a treated pick before it is prepared, so a failing preparation keeps its unit', async () => {
      const slug = slugFor(false);
      seedGscPage(slug);
      prepareImprove.mockRejectedValue(new Error('boom'));

      await run();

      expect(draws().map(d => [d.slug, d.arm])).toEqual([[slug, 'treated']]);
    });

    it('writes one draw for a treated pick that is picked again inside the window', async () => {
      const slug = slugFor(false);
      seedGscPage(slug);
      prepareImprove.mockResolvedValue(null);

      await run();
      await run();

      expect(prepareImprove).toHaveBeenCalledTimes(2);
      expect(draws()).toHaveLength(1);
    });

    it('skips the page of a holdout draw for the whole window', async () => {
      const slug = slugFor(false);
      seedGscPage(slug);
      seedState('changes.json', { version: 1, entries: [], draws: [{ id: 'd', arm: 'holdout', slug, type: 'rewrite', drawn_at: format(new Date(Date.now() - 10 * 86400000)), readings: { d28: null } }], skipped: [] });

      await run();

      expect(prepareImprove).not.toHaveBeenCalled();
      expect(draws()).toHaveLength(1);
    });

    it('records a held-out pick that only reaches its turn through the cap', async () => {
      const slug = slugFor(true);
      CONFIG.max_prs_per_run = 1;
      CONFIG.seasons = SEASON();
      pagesOnDisk('muttertag');
      seedGscPage(slug);
      prepareImprove.mockResolvedValue(null);

      await run();

      expect(prepareImprove).toHaveBeenCalledTimes(1);
      expect(draws().map(d => [d.slug, d.arm])).toEqual([[slug, 'holdout']]);
      expect(queueOf()).toEqual(expect.arrayContaining([['refresh', 'muttertag', 'deferred', 'not_prepared'], ['rewrite', slug, 'holdout', 'holdout']]));
    });

    it('tells a sibling PR to leave the page of a held-out pick alone', async () => {
      const slug = slugFor(true);
      CONFIG.seasons = SEASON();
      pagesOnDisk('muttertag');
      seedGscPage(slug);
      prepareImprove.mockResolvedValue(null);

      await run();

      expect(prepareImprove.mock.calls[0][0].skip).toContain(slug);
    });

    describe('inbound-link edits of a new page', () => {
      const seedHoldout = (slug, daysAgo) => seedState('changes.json', {
        version: 1, entries: [], skipped: [],
        draws: [{ id: 'd', arm: 'holdout', slug, type: 'rewrite', drawn_at: format(new Date(Date.now() - daysAgo * 86400000)), readings: { d28: null } }],
      });
      beforeEach(() => {
        discover.mockResolvedValue(keywordsData());
        createPRs.mockResolvedValue(opened('https://github.com/o/demo/pull/1'));
      });

      it('leave a page alone whose holdout draw from an earlier run is still fresh', async () => {
        seedHoldout('preise', 10);

        await run();

        expect(createPRs.mock.calls[0][0].exclude).toContain('preise');
      });

      it('may edit a page whose holdout draw is older than the window', async () => {
        seedHoldout('preise', 80);

        await run();

        expect(createPRs.mock.calls[0][0].exclude).not.toContain('preise');
      });
    });

    it('draws nothing on a dry run', async () => {
      seedGscPage(slugFor(true));

      await run({ dryRun: true });

      expect(existsSync(join(dir, 'seo', 'changes.json'))).toBe(false);
    });
  });

  describe('queue file', () => {
    it('keeps stable fields only, no scores, and is written after a real run', async () => {
      discover.mockResolvedValue(keywordsData());
      createPRs.mockResolvedValue(opened('https://github.com/o/demo/pull/41'));

      await run();

      const file = JSON.parse(readFileSync(join(dir, 'seo', 'queue.json'), 'utf8'));
      expect(file.entries).toEqual([{ type: 'new_page', slug: 'hochzeit-planen', source: 'gsc', status: 'opened', reason: null }]);
      expect(report().queue[0]).toMatchObject({ type: 'new_page', score: 9, status: 'opened' });
    });

    it('is shown in the report of a dry run and not written', async () => {
      discover.mockResolvedValue(keywordsData());

      await run({ dryRun: true });

      expect(report().queue.length).toBeGreaterThanOrEqual(1);
      expect(report().queue[0]).toMatchObject({ type: 'new_page', status: 'selected' });
      expect(existsSync(join(dir, 'seo', 'queue.json'))).toBe(false);
    });
  });
});

describe('empty backlog', () => {
  it('improves an existing page instead of generating a new one, as its own PR', async () => {
    seedGscPage();
    discover.mockResolvedValue({ version: 1, keywords: [] });
    const prepared = { slug: 'preise', files: [], record: {}, prTitle: 't', prBody: 'b' };
    prepareImprove.mockResolvedValue(prepared);
    publishImprove.mockResolvedValue('https://github.com/o/demo/pull/8');

    await run();

    expect(createPRs).not.toHaveBeenCalled();
    expect(publishImprove).toHaveBeenCalledWith(prepared, expect.objectContaining({ config: CONFIG, cwd: process.cwd() }));
    expect(report()).toMatchObject({ status: 'prs_opened', prs: [{ url: 'https://github.com/o/demo/pull/8', kind: 'improve', slug: 'preise' }] });
    expect(prepareImprove.mock.calls[0][0].pick).toMatchObject({ kind: 'gsc', page: { slug: 'preise', kind: 'near_page1' } });
  });

  it('is idle when no page qualifies for a rewrite', async () => {
    discover.mockResolvedValue({ version: 1, keywords: [] });
    prepareImprove.mockResolvedValue(null);

    await run();

    expect(publishImprove).not.toHaveBeenCalled();
    expect(report()).toMatchObject({ status: 'idle', prs: [], errors: [] });
  });

  it('reports a skipped improve (branch exists) as a warning, not as an error', async () => {
    seedGscPage();
    discover.mockResolvedValue({ version: 1, keywords: [] });
    prepareImprove.mockResolvedValue({ slug: 'preise' });
    publishImprove.mockImplementation(async (_p, { warnings }) => { warnings.push('Improve skipped: branch exists'); return null; });

    await run();

    expect(report()).toMatchObject({ status: 'idle', errors: [] });
    expect(report().warnings).toContain('Improve skipped: branch exists');
  });
});

describe('monthly new-page cap', () => {
  const today = format(new Date());
  const opened = (n) => Array.from({ length: n }, (_, i) => ({ keyword: `old ${i}`, status: 'pr_opened', score: 9, pr_url: `https://github.com/o/demo/pull/${i + 1}`, pr_opened_at: today }));

  beforeEach(() => {
    prepareImprove.mockResolvedValue(null);
    getPR.mockResolvedValue({ state: 'open', mergedAt: null, createdAt: today });
  });

  it('limits the generated pages to what is left of the month and warns', async () => {
    CONFIG.max_new_pages_per_month = 4;
    seedState('keywords.json', { version: 1, keywords: opened(3) });
    discover.mockResolvedValue({ keywords: [...opened(3), ...manyKeywords(2).keywords] });

    await run();

    expect(generatePage).toHaveBeenCalledTimes(1);
    expect(report().warnings).toContain('Monthly new-page cap reached (3 of 4), 1 keyword(s) wait for next month');
  });

  it('goes to the improve path when nothing is left of the month', async () => {
    seedGscPage();
    seedState('keywords.json', { version: 1, keywords: [...opened(4), ...manyKeywords(2).keywords] });

    await run();

    expect(discover).not.toHaveBeenCalled();
    expect(generatePage).not.toHaveBeenCalled();
    expect(prepareImprove).toHaveBeenCalledTimes(1);
    expect(report().warnings).toContain('Monthly new-page cap reached (4 of 4), 2 keyword(s) wait for next month');
  });

  it('reports the real count when more pages were counted than the cap allows', async () => {
    CONFIG.max_new_pages_per_month = 4;
    seedState('keywords.json', { version: 1, keywords: [...opened(6), ...manyKeywords(1).keywords] });

    await run();

    expect(report().warnings).toContain('Monthly new-page cap reached (6 of 4), 1 keyword(s) wait for next month');
  });

  it('passes config warnings (invalid cap) into the report', async () => {
    CONFIG.config_warnings = ['max_new_pages_per_month must be a number, using 4'];
    discover.mockResolvedValue({ keywords: [] });
    prepareImprove.mockResolvedValue(null);
    try { await run(); } finally { delete CONFIG.config_warnings; }

    expect(report().warnings).toContain('max_new_pages_per_month must be a number, using 4');
  });

  it('does not warn while the cap leaves room for the whole run', async () => {
    discover.mockResolvedValue(manyKeywords(2));

    await run();

    expect(generatePage).toHaveBeenCalledTimes(2);
    expect(report().warnings.some(w => /Monthly/.test(w))).toBe(false);
  });
});

describe('run-reconcile', () => {
  const PR = (n) => `https://github.com/o/demo/pull/${n}`;
  const kw = (keyword, n, extra = {}) => ({ keyword, status: 'pr_opened', score: 9, target_slug: keyword, pr_url: PR(n), sitemap_slugs: [`/${keyword}`], ...extra });
  // Merged PRs the change ledger already knows are not read again by the backfill.
  const ledgerKnows = (...ns) => seedState('changes.json', { entries: ns.map(n => ({ id: PR(n) })) });

  beforeEach(() => {
    discover.mockImplementation(async () => loadKeywords(dir));
    prepareImprove.mockResolvedValue(null);
  });

  it('publishes a merged keyword, rejects a closed one, and leaves an open one', async () => {
    seedState('keywords.json', { version: 1, keywords: [kw('merged', 1), kw('closed', 2), kw('open', 3)] });
    getPR.mockImplementation(async ({ url }) => ({ state: { [PR(1)]: 'merged', [PR(2)]: 'closed', [PR(3)]: 'open' }[url], mergedAt: null }));

    await run();

    const status = Object.fromEntries(loadKeywords(dir).keywords.map(k => [k.keyword, k.status]));
    expect(status).toEqual({ merged: 'published', closed: 'rejected', open: 'pr_opened' });
  });

  it('deletes the branch of a keyword PR that was closed without merge, and only that one', async () => {
    seedState('keywords.json', { version: 1, keywords: [kw('closed', 2), kw('open', 3)] });
    getPR.mockImplementation(async ({ url }) => (url === PR(2) ? { state: 'closed', headRef: 'seo/new/closed' } : { state: 'open', headRef: 'seo/new/open' }));

    await run();

    expect(deleteBranch).toHaveBeenCalledTimes(1);
    expect(deleteBranch).toHaveBeenCalledWith({ repo: 'o/demo', branch: 'seo/new/closed' });
  });

  it('deletes the branch of an improvement PR that was closed without merge', async () => {
    seedState('improvements.json', { version: 1, entries: [{ slug: 'p', date: '2026-10-01', pr_url: PR(5) }] });
    getPR.mockResolvedValue({ state: 'closed', headRef: 'seo/improve/p' });

    await run();

    expect(deleteBranch).toHaveBeenCalledWith({ repo: 'o/demo', branch: 'seo/improve/p' });
  });

  it('backfills pr_opened_at from the PR creation date for open, merged and closed PRs', async () => {
    seedState('keywords.json', { version: 1, keywords: [kw('open', 1), kw('merged', 2, { status: 'published' }), kw('closed', 3, { status: 'rejected' }), kw('dated', 4, { status: 'published', pr_opened_at: '2026-10-02' })] });
    ledgerKnows(2, 4);
    getPR.mockResolvedValue({ state: 'open', mergedAt: null, createdAt: '2026-10-06T08:00:00Z' });

    await run();

    const dates = Object.fromEntries(loadKeywords(dir).keywords.map(k => [k.keyword, k.pr_opened_at]));
    expect(dates).toEqual({ open: '2026-10-06', merged: '2026-10-06', closed: '2026-10-06', dated: '2026-10-02' });
    expect(getPR).toHaveBeenCalledTimes(3);
  });

  it('marks a PR without creation date as unknown once, never counts it, and does not ask GitHub again', async () => {
    seedState('keywords.json', { version: 1, keywords: [kw('legacy', 1, { status: 'published' })] });
    ledgerKnows(1);
    getPR.mockResolvedValue({ state: 'merged', mergedAt: null });

    await run();
    await run();

    expect(loadKeywords(dir).keywords[0].pr_opened_at).toBe('unknown');
    expect(getPR).toHaveBeenCalledTimes(1);
  });

  it('leaves pr_opened_at empty when the PR could not be read, so the next run asks again', async () => {
    seedState('keywords.json', { version: 1, keywords: [kw('flaky', 1)] });
    getPR.mockRejectedValue(new Error('GitHub 502'));

    await run();

    expect(loadKeywords(dir).keywords[0].pr_opened_at).toBeUndefined();
  });

  it('reconciles before discover reads the keywords', async () => {
    seedState('keywords.json', { version: 1, keywords: [kw('merged', 1)] });
    getPR.mockResolvedValue({ state: 'merged', mergedAt: null });
    discover.mockImplementation(async () => { expect(loadKeywords(dir).keywords[0].status).toBe('published'); return { version: 1, keywords: [] }; });

    await run();

    expect(discover).toHaveBeenCalledTimes(1);
  });

  it('does not touch a pr_opened keyword that has no stored PR url', async () => {
    seedState('keywords.json', { version: 1, keywords: [kw('legacy', 1, { pr_url: undefined })] });

    await run();

    expect(getPR).not.toHaveBeenCalled();
    expect(loadKeywords(dir).keywords[0].status).toBe('pr_opened');
  });

  it('keeps the status and warns when a PR cannot be read', async () => {
    seedState('keywords.json', { version: 1, keywords: [kw('flaky', 1)] });
    getPR.mockRejectedValue(new Error('GitHub 502'));

    await run();

    expect(loadKeywords(dir).keywords[0].status).toBe('pr_opened');
    expect(report().warnings[0]).toMatch(/Could not read .*GitHub 502/);
  });

  it('drops the cooldown entry of a closed improvement PR and keeps a merged one with its merge date', async () => {
    seedState('improvements.json', { version: 1, entries: [
      { slug: 'closed-page', date: '2026-10-01', pr_url: PR(5) },
      { slug: 'merged-page', date: '2026-10-01', pr_url: PR(6) },
      { slug: 'open-page', date: '2026-10-01', pr_url: PR(7) },
      { slug: 'old-page', date: '2026-08-01' },
    ] });
    getPR.mockImplementation(async ({ url }) => ({ state: { [PR(5)]: 'closed', [PR(6)]: 'merged', [PR(7)]: 'open' }[url], mergedAt: '2026-10-03T09:00:00Z' }));

    await run();

    const entries = loadImprovements(dir).entries;
    expect(entries.map(e => e.slug)).toEqual(['merged-page', 'open-page', 'old-page']);
    expect(entries[0].merged_at).toBe('2026-10-03T09:00:00Z');
    expect(entries[1].merged_at).toBeUndefined();
  });

  it('persists merged_at when a merged improvement PR is the only change', async () => {
    seedState('improvements.json', { version: 1, entries: [{ slug: 'merged-page', date: '2026-10-01', pr_url: PR(6) }] });
    getPR.mockResolvedValue({ state: 'merged', mergedAt: '2026-10-03T09:00:00Z' });

    await run();

    expect(JSON.parse(readFileSync(join(dir, 'seo', 'improvements.json'), 'utf8')).entries[0].merged_at).toBe('2026-10-03T09:00:00Z');
  });

  it('does not ask GitHub again about an improvement that is already merged', async () => {
    seedState('improvements.json', { version: 1, entries: [{ slug: 'p', date: '2026-10-01', pr_url: PR(6), merged_at: '2026-10-02' }] });
    ledgerKnows(6);

    await run();

    expect(getPR).not.toHaveBeenCalled();
  });
});

describe('run-report', () => {
  it('reports the opened PRs, the budget and exits normally', async () => {
    discover.mockResolvedValue(keywordsData());
    createPRs.mockResolvedValue(opened('https://github.com/o/demo/pull/1'));

    await run();

    expect(report()).toMatchObject({
      status: 'prs_opened',
      prs: [{ url: 'https://github.com/o/demo/pull/1', kind: 'new', slug: 'hochzeit-planen' }],
      budget: { serpapi: { used: 0, limit: 60 }, anthropic: { usd: 0, limit_usd: 30 } },
      warnings: [], errors: [],
    });
  });

  it('puts the LLM stats in the report without a warning when nothing fell back', async () => {
    const llm = { subscription_calls: 4, api_calls: 0, usd_equivalent: 1.2, fallbacks: [] };
    getLlmStats.mockReturnValue(llm);
    discover.mockResolvedValue({ keywords: [] });
    await run();
    expect(report().llm).toEqual(llm);
    expect(report().warnings).toEqual([]);
  });

  it('warns when a call fell back to the API', async () => {
    getLlmStats.mockReturnValue({ subscription_calls: 1, api_calls: 1, usd_equivalent: 1, fallbacks: [{ model: 'm', kind: 'limit', reason: 'x' }] });
    discover.mockResolvedValue({ keywords: [] });
    await run();
    expect(report().warnings).toEqual([expect.stringMatching(/fell back from the subscription to the API \(limit\)/)]);
  });

  it('warns when subscription usage is worth more than 25 USD', async () => {
    getLlmStats.mockReturnValue({ subscription_calls: 30, api_calls: 0, usd_equivalent: 25.5, fallbacks: [] });
    discover.mockResolvedValue({ keywords: [] });
    await run();
    expect(report().warnings).toEqual([expect.stringMatching(/25\.50 USD/)]);
  });

  it('ends with status budget_exceeded and does not throw', async () => {
    discover.mockRejectedValue(new BudgetExceededError('Anthropic monthly budget exhausted'));

    await expect(run()).resolves.toBeUndefined();

    expect(report()).toMatchObject({ status: 'budget_exceeded', errors: ['Anthropic monthly budget exhausted'] });
    expect(createPRs).not.toHaveBeenCalled();
  });

  it('waits for sibling generations before committing state when one hits the budget', async () => {
    discover.mockResolvedValue(manyKeywords(2));
    let siblingDone = false;
    generatePage
      .mockRejectedValueOnce(new BudgetExceededError('Anthropic monthly budget exhausted'))
      .mockImplementationOnce(async () => { await new Promise(r => setTimeout(r, 30)); siblingDone = true; return '---\nslug: slug-1\n---\nbody'; });
    let doneAtCommit;
    commitState.mockImplementation(async () => { doneAtCommit = siblingDone; return []; });

    await run();

    expect(doneAtCommit).toBe(true);
    expect(report().status).toBe('budget_exceeded');
  });

  it('still commits state and writes the report when the run fails, then rethrows', async () => {
    discover.mockRejectedValue(new Error('GSC down'));

    await expect(run()).rejects.toThrow('GSC down');

    expect(commitState).toHaveBeenCalledTimes(1);
    expect(commitState.mock.calls[0][0].reason).toMatch(/results/);
    expect(report()).toMatchObject({ status: 'failed', errors: ['GSC down'] });
  });

  it('releases keywords marked for a PR that never got one when the state commit fails', async () => {
    const data = keywordsData();
    discover.mockResolvedValue(data);
    commitState.mockRejectedValueOnce(new Error('GitHub 500')).mockResolvedValue([]);

    await expect(run()).rejects.toThrow('GitHub 500');

    expect(createPRs).not.toHaveBeenCalled();
    expect(loadKeywords(dir).keywords[0].status).toBe('proposed');
    expect(commitState).toHaveBeenCalledTimes(2);
  });

  it('survives a failing final state commit and reports it as a warning', async () => {
    discover.mockResolvedValue(keywordsData());
    createPRs.mockResolvedValue(opened('https://github.com/o/demo/pull/1'));
    commitState.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('GitHub 500'));

    await run();

    expect(report()).toMatchObject({ status: 'prs_opened', warnings: [expect.stringMatching(/State commit after the run failed: GitHub 500/)] });
  });
});

describe('shop mode', () => {
  const SHOP = { base_url: 'https://shop.test', catalog_url: 'https://shop.test/seo/catalog.json', page_contract: { lowercase: true }, reserved_slugs: ['admin'] };
  const PR = (n) => `https://github.com/o/demo/pull/${n}`;
  beforeEach(() => { Object.assign(CONFIG, SHOP); });
  afterEach(() => { for (const k of Object.keys(SHOP)) delete CONFIG[k]; });

  it('loads the catalog once and hands it to discover, generate and validate with the contract', async () => {
    const catalog = makeCatalog();
    loadCatalog.mockResolvedValue(catalog);
    discover.mockResolvedValue(keywordsData());
    createPRs.mockResolvedValue(opened('https://github.com/o/demo/pull/1'));

    await run();

    expect(loadCatalog).toHaveBeenCalledTimes(1);
    expect(discover).toHaveBeenCalledWith(CONFIG, process.cwd(), { catalog });
    expect(generatePage.mock.calls[0][4]).toEqual({ catalog });
    expect(validate.mock.calls[0][2]).toMatchObject({ contract: { lowercase: true }, catalog, reservedSlugs: ['admin'] });
  });

  it('rejects a page whose products overlap a page accepted earlier in the same run', async () => {
    const real = await vi.importActual('../src/steps/validate.js');
    // Only the overlap rule is under test: the fixture pages are not full landing pages.
    validate.mockImplementation((md, kw, opts) => {
      const errors = real.validate(md, kw, opts).errors.filter(e => e.startsWith('Product overlap'));
      return { ok: errors.length === 0, errors, warnings: [] };
    });
    CONFIG.page_contract = { products: { max_overlap: 0.6 } };
    loadCatalog.mockResolvedValue(makeCatalog());
    discover.mockResolvedValue(manyKeywords(2));
    generatePage.mockImplementation(async (kw) => `---\nslug: ${kw.target_slug}\nproducts: [p1, p2, p3]\n---\nbody`);
    createPRs.mockResolvedValue({ prs: [], warnings: [], errors: [] });

    await run();

    const pages = createPRs.mock.calls[0][0].generatedPages;
    expect(pages.map(p => p.slug)).toEqual(['slug-0']);
  });

  it('skips discover and generate with a warning while the shop is unreachable, and keeps improving', async () => {
    loadCatalog.mockRejectedValue(new Error('Catalog unreachable (https://shop.test/seo/catalog.json): HTTP 503'));
    seedGscPage();
    prepareImprove.mockResolvedValue(null);

    await run();

    expect(discover).not.toHaveBeenCalled();
    expect(generatePage).not.toHaveBeenCalled();
    expect(report().warnings.join('\n')).toMatch(/Catalog unreachable.*Skipping discover and generate/);
    expect(prepareImprove).toHaveBeenCalledWith(expect.objectContaining({ skipOverlays: true }), process.cwd());
  });

  it('gives the improve path the catalog and lets overlays run when the shop answers', async () => {
    const catalog = makeCatalog();
    loadCatalog.mockResolvedValue(catalog);
    CONFIG.overlays = { products: 'overlays/products' };
    discover.mockResolvedValue({ version: 1, keywords: [] });
    prepareImprove.mockResolvedValue(null);

    await run();

    // No landing page qualifies, so the overlay takes the slot.
    expect(prepareImprove).toHaveBeenCalledWith(expect.objectContaining({ catalog, skipOverlays: false, pick: expect.objectContaining({ kind: 'overlay' }) }), process.cwd());
  });

  it('records a merged revert PR as kind revert, which is never a revert candidate itself', async () => {
    discover.mockResolvedValue({ version: 1, keywords: [] });
    prepareImprove.mockResolvedValue(null);
    seedState('improvements.json', { version: 1, entries: [{ slug: 'p', date: '2026-10-01', pr_url: PR(5), revert: true }] });
    getPR.mockResolvedValue({ state: 'merged', mergedAt: '2026-10-03T09:00:00Z' });

    await run();

    expect(loadChanges(dir).entries.map(e => [e.slug, e.kind])).toEqual([['p', 'revert']]);
  });

  it('writes a ledger entry with the shop URL for a merged overlay PR', async () => {
    discover.mockResolvedValue({ version: 1, keywords: [] });
    prepareImprove.mockResolvedValue(null);
    seedState('improvements.json', { version: 1, entries: [
      { slug: 'product:nachteule', date: '2026-10-01', pr_url: PR(5) },
      { slug: 'category:shirts', date: '2026-10-01', pr_url: PR(6) },
    ] });
    getPR.mockResolvedValue({ state: 'merged', mergedAt: '2026-10-03T09:00:00Z' });

    await run();

    const urls = Object.fromEntries(loadChanges(dir).entries.map(e => [e.slug, e.urls]));
    expect(urls).toEqual({
      'product:nachteule': ['https://shop.test/shop/nachteule'],
      'category:shirts': ['https://shop.test/shop?category=shirts'],
    });
  });
});
