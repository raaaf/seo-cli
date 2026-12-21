import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

const queryPageTotals = vi.fn();
vi.mock('../src/lib/gsc.js', () => ({
  queryPageTotals: (...a) => queryPageTotals(...a),
  getAuth: vi.fn(),
  rethrowWithAuthHint: (e) => { throw e; },
}));
// The Inspection API call and the sitemap are the I/O boundary; the snapshot goes through the real check and save.
const nextIndex = { entries: [], error: null };
vi.mock('../src/lib/indexnow.js', () => ({ fetchSitemapUrls: async () => nextIndex.entries.map(e => e.url) }));
vi.mock('../src/lib/index-status.js', async (orig) => ({
  ...(await orig()),
  fetchIndexStatus: async () => {
    if (nextIndex.error) throw nextIndex.error;
    return nextIndex.entries;
  },
}));

const { watch } = await import('../src/steps/watch.js');
const { loadIndexStatus } = await import('../src/lib/index-status.js');
const { trafficWindows } = await import('../src/lib/watch.js');
const { diagnoseAlerts } = await import('../src/steps/diagnose.js');

const CONFIG = { gsc_property: 'sc-domain:a.de', base_url: 'https://a.de', locales: ['de'], landing_path: 'content/de/' };
const url = (slug) => `https://a.de/${slug}`;
const entry = (slug, coverageState) => ({ url: url(slug), coverageState, lastCrawlTime: null, verdict: null, robotsTxtState: null, indexingState: null });
const OK = 'Submitted and indexed';
const GONE = 'Crawled - currently not indexed';

let dir;
const alertsFile = () => JSON.parse(readFileSync(join(dir, 'seo/alerts.json'), 'utf8'));
let todayRef;
// Diagnosis and resubmit are network boundaries: stubbed unless a test passes its own.
const go = (today, extra = {}) => {
  todayRef = today;
  return watch({ config: CONFIG, cwd: dir, today, diagnose: async () => ({ updated: [] }), submit: async () => {}, ...extra });
};
// GSC answers by window: the current week of `today` against the week before.
function gsc({ current = 1000, previous = 1000 } = {}) {
  queryPageTotals.mockImplementation(async (_p, { endDate }) => [
    { url: url('page'), impressions: endDate === trafficWindows(todayRef).current.endDate ? current : previous, clicks: 0, position: 5 },
    { url: url('blog/other'), impressions: 99999, clicks: 0, position: 5 },
  ]);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'seo-watch-'));
  mkdirSync(join(dir, 'content/de'), { recursive: true });
  writeFileSync(join(dir, 'content/de/page.md'), '---\n---\n');
  queryPageTotals.mockReset();
  nextIndex.entries = [entry('page', OK)];
  nextIndex.error = null;
  gsc();
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

describe('watch-step', () => {
  it('opens a deindex alert once and does not repeat it the next day', async () => {
    await go('2026-10-07');
    nextIndex.entries = [entry('page', GONE)];

    const first = await go('2026-10-08');
    expect(first.status).toBe('alert');
    expect(first.alerts.opened.map(a => a.id)).toEqual([`deindexed:${url('page')}`]);

    const second = await go('2026-10-09');
    expect(second.status).toBe('watch_ok');
    expect(second.alerts).toMatchObject({ opened: [], updated: [], resolved: [] });
  });

  it('lists a site that is not indexed at all in alerts.opened on the first run', async () => {
    nextIndex.entries = ['a', 'b', 'c', 'd', 'e'].map(slug => entry(slug, GONE));

    const report = await go('2026-10-07');
    expect(report.status).toBe('alert');
    expect(report.alerts.opened.map(a => a.id)).toEqual(['site_not_indexed']);
  });

  it('reports resolved when the page is indexed again', async () => {
    await go('2026-10-07');
    nextIndex.entries = [entry('page', GONE)];
    await go('2026-10-08');
    nextIndex.entries = [entry('page', OK)];

    const report = await go('2026-10-09');
    expect(report.status).toBe('resolved');
    expect(alertsFile().open).toEqual([]);
  });

  it('opens a traffic alert on the second day of a drop over 40 percent, counting only landing pages', async () => {
    gsc({ current: 500, previous: 1000 });
    expect((await go('2026-10-07')).status).toBe('watch_ok');
    const report = await go('2026-10-08');
    expect(report.status).toBe('alert');
    expect(report.alerts.opened.map(a => a.id)).toEqual(['traffic_drop']);
    expect(report.alerts.opened[0].detail).toMatch(/50 percent/);
  });

  it('leaves overlay pages out of the landing page totals', async () => {
    queryPageTotals.mockImplementation(async (_p, { endDate }) => [
      { url: url('page'), impressions: 1000, clicks: 0, position: 5 },
      { url: url('shop/nachteule'), impressions: endDate === trafficWindows(todayRef).current.endDate ? 0 : 5000, clicks: 0, position: 5 },
    ]);
    todayRef = '2026-10-07';
    const report = await watch({ config: { ...CONFIG, overlays: { products: 'content/seo/products' } }, cwd: dir, today: '2026-10-07', diagnose: async () => ({ updated: [] }), submit: async () => {} });
    expect(report.traffic).toMatchObject({ status: 'ok', drop: 0 });
  });

  it('raises no traffic alert below the volume floor', async () => {
    gsc({ current: 0, previous: 100 });
    await go('2026-10-07');
    const report = await go('2026-10-08');
    expect(report.status).toBe('watch_ok');
    expect(report.traffic.status).toBe('insufficient');
  });

  it('turns a GSC error into a warning without an alert, and keeps the alert state', async () => {
    queryPageTotals.mockRejectedValue(new Error('GSC 500'));
    const report = await go('2026-10-07');

    expect(report.status).toBe('failed');
    expect(report.errors).toEqual(['Traffic check failed: GSC 500']);
    expect(alertsFile()).toMatchObject({ open: [], failures: 1 });
  });

  it('writes nothing on a dry run, and leaves an unchanged alerts file untouched', async () => {
    await go('2026-10-07', { dryRun: true });
    expect(existsSync(join(dir, 'seo/alerts.json'))).toBe(false);
    expect(existsSync(join(dir, 'seo/index-status.json'))).toBe(false);

    await go('2026-10-07');
    const before = readFileSync(join(dir, 'seo/alerts.json'), 'utf8');
    await go('2026-10-08');
    expect(readFileSync(join(dir, 'seo/alerts.json'), 'utf8')).toBe(before);
  });

  it('keeps the previous index entry when the inspection quota ran out', async () => {
    await go('2026-10-07');
    nextIndex.entries = [entry('page', 'unknown')];
    const report = await go('2026-10-08');

    expect(report.status).toBe('watch_ok');
    expect(loadIndexStatus(dir).entries[0].coverageState).toBe(OK);
  });

  it('reports a failed index check as failed with the error, and opens watch_blind on the second one', async () => {
    nextIndex.error = new Error('invalid_grant: token expired');

    const first = await go('2026-10-07');
    expect(first.status).toBe('failed');
    expect(first.errors).toEqual(['Index check failed: invalid_grant: token expired']);
    expect(alertsFile()).toMatchObject({ failures: 1, open: [] });

    const second = await go('2026-10-08');
    expect(second.status).toBe('failed');
    expect(second.alerts.opened.map(a => a.id)).toEqual(['watch_blind']);
    expect(alertsFile().open.map(a => a.id)).toEqual(['watch_blind']);
  });

  it('judges the fresh snapshot on a dry run without saving it', async () => {
    await go('2026-10-07');
    nextIndex.entries = [entry('page', GONE)];

    const report = await go('2026-10-08', { dryRun: true });
    expect(report.alerts.opened.map(a => a.id)).toEqual([`deindexed:${url('page')}`]);
    expect(loadIndexStatus(dir).entries[0].coverageState).toBe(OK);
  });
});

describe('watch-step: index history', () => {
  const historyFile = () => join(dir, 'seo/index-history.jsonl');
  const rows = () => readFileSync(historyFile(), 'utf8').trim().split('\n').map(l => JSON.parse(l));

  it('writes a history row from the live entries, with the crawl time of this run', async () => {
    nextIndex.entries = [{ ...entry('page', OK), verdict: 'PASS', lastCrawlTime: '2026-10-06T08:00:00Z' }, entry('other', GONE)];
    await go('2026-10-07');
    expect(rows()).toEqual([expect.objectContaining({ date: '2026-10-07', total: 2, indexed: 1, crawled_not_indexed: 1, last_crawl: '2026-10-06' })]);
  });

  it('writes no history on a dry run', async () => {
    await go('2026-10-07', { dryRun: true });
    expect(existsSync(historyFile())).toBe(false);
  });

  it('turns a failing history write into a warning', async () => {
    mkdirSync(join(dir, 'seo/index-history.jsonl'), { recursive: true });
    const report = await go('2026-10-07');
    expect(report.errors).toEqual([]);
    expect(report.warnings.some(w => w.startsWith('Index history not written'))).toBe(true);
  });
});

describe('watch-step: diagnosis and resubmit', () => {
  const cleanFetch = async (u) => ({ status: 200, finalUrl: u, headers: {}, html: `<html><body>${'word '.repeat(80)}</body></html>` });
  const realDiagnose = (args) => diagnoseAlerts({ ...args, fetch: cleanFetch });
  const dropPage = async (opts = {}) => {
    await go('2026-10-07');
    nextIndex.entries = [entry('page', GONE)];
    return go('2026-10-08', { diagnose: realDiagnose, ...opts });
  };

  it('stores the diagnosis on the alert and resubmits once when the live fetch is clean', async () => {
    const submit = vi.fn().mockResolvedValue();
    await dropPage({ submit });

    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit.mock.calls[0][0].urls).toEqual([url('page')]);
    expect(alertsFile().open[0]).toMatchObject({ diagnosis: { cause: 'clean' }, resubmitted_at: '2026-10-08' });
    expect(alertsFile().last_resubmit).toBe('2026-10-08');
  });

  it('does not resubmit again the next day, and leaves alerts.json untouched', async () => {
    const submit = vi.fn().mockResolvedValue();
    await dropPage({ submit });
    const before = readFileSync(join(dir, 'seo/alerts.json'), 'utf8');

    await go('2026-10-09', { diagnose: realDiagnose, submit });

    expect(submit).toHaveBeenCalledTimes(1);
    expect(readFileSync(join(dir, 'seo/alerts.json'), 'utf8')).toBe(before);
  });

  it('resubmits again after a technical cause was fixed, but not before 7 days since the last submit', async () => {
    const submit = vi.fn().mockResolvedValue();
    const causing = (cause) => async ({ alerts }) => {
      for (const a of alerts) a.diagnosis = { cause, urls: [{ url: url('page') }] };
      return { updated: [] };
    };
    await dropPage({ submit, diagnose: causing('clean') });
    await go('2026-10-09', { diagnose: causing('technical'), submit });
    expect(alertsFile().open[0].resubmitted_at).toBeUndefined();
    await go('2026-10-10', { diagnose: causing('clean'), submit });
    expect(submit).toHaveBeenCalledTimes(1);
    await go('2026-10-15', { diagnose: causing('clean'), submit });
    expect(submit).toHaveBeenCalledTimes(2);
  });

  it('resubmits a later clean alert only once 7 days have passed since the last submit', async () => {
    const submit = vi.fn().mockResolvedValue();
    await dropPage({ submit });
    nextIndex.entries = [entry('page', GONE), entry('other', OK)];
    await go('2026-10-09', { diagnose: realDiagnose, submit });
    nextIndex.entries = [entry('page', GONE), entry('other', GONE)];

    await go('2026-10-10', { diagnose: realDiagnose, submit });
    expect(submit).toHaveBeenCalledTimes(1);
    await go('2026-10-14', { diagnose: realDiagnose, submit });
    expect(submit).toHaveBeenCalledTimes(1);
    await go('2026-10-15', { diagnose: realDiagnose, submit });
    expect(submit).toHaveBeenCalledTimes(2);
  });

  it('sets nothing when the submit fails, and reports a warning instead of a failure', async () => {
    const report = await dropPage({ submit: async () => { throw new Error('403 forbidden'); } });

    expect(report.status).toBe('alert');
    expect(report.errors).toEqual([]);
    expect(report.warnings).toEqual(['Resubmit failed: 403 forbidden']);
    expect(alertsFile().open[0].resubmitted_at).toBeUndefined();
    expect(alertsFile().last_resubmit).toBeUndefined();
  });

  it('turns a diagnosis error into a warning and still keeps the alert', async () => {
    const report = await dropPage({ diagnose: async () => { throw new Error('boom'); } });

    expect(report.status).toBe('alert');
    expect(report.errors).toEqual([]);
    expect(report.warnings).toEqual(['Diagnosis failed: boom']);
    expect(alertsFile().open.map(a => a.id)).toEqual([`deindexed:${url('page')}`]);
  });

  it('does not diagnose when the index check failed', async () => {
    const diagnose = vi.fn();
    nextIndex.error = new Error('invalid_grant');
    await go('2026-10-07', { diagnose });
    expect(diagnose).not.toHaveBeenCalled();
  });

  it('does not resubmit while the site is paused', async () => {
    const submit = vi.fn();
    await go('2026-10-07');
    nextIndex.entries = [entry('page', GONE)];
    await watch({ config: { ...CONFIG, paused: true }, cwd: dir, today: '2026-10-08', diagnose: realDiagnose, submit });
    expect(submit).not.toHaveBeenCalled();
    expect(alertsFile().open[0].resubmitted_at).toBeUndefined();
  });

  it('does not resubmit on a dry run', async () => {
    const submit = vi.fn();
    await go('2026-10-07');
    nextIndex.entries = [entry('page', GONE)];
    await go('2026-10-08', { diagnose: realDiagnose, submit, dryRun: true });
    expect(submit).not.toHaveBeenCalled();
  });

  it('reports an already open alert with a changed diagnosis as updated, status alert', async () => {
    await go('2026-10-07');
    nextIndex.entries = [entry('page', GONE)];
    await go('2026-10-08');
    const diagnose = async ({ alerts }) => ({ updated: alerts });

    const report = await go('2026-10-09', { diagnose });
    expect(report.status).toBe('alert');
    expect(report.alerts.updated.map(a => a.id)).toEqual([`deindexed:${url('page')}`]);
    expect(report.alerts.opened).toEqual([]);
  });

  it('reports an alert open from an earlier run without diagnosis as updated once diagnosed, a new one not', async () => {
    await go('2026-10-07');
    nextIndex.entries = [entry('page', GONE)];
    await go('2026-10-08');
    expect(alertsFile().open[0].diagnosis).toBeUndefined();
    nextIndex.entries = [entry('page', GONE), entry('other', OK)];
    await go('2026-10-09');
    nextIndex.entries = [entry('page', GONE), entry('other', GONE)];

    const report = await go('2026-10-10', { diagnose: realDiagnose });

    expect(report.status).toBe('alert');
    expect(report.alerts.opened.map(a => a.detail)).toEqual([url('other')]);
    expect(report.alerts.updated.map(a => a.detail)).toEqual([url('page')]);
  });

  it('lists an alert opened in this run only under opened, even if its diagnosis counts as updated', async () => {
    await go('2026-10-07');
    nextIndex.entries = [entry('page', GONE)];

    const report = await go('2026-10-08', { diagnose: async ({ alerts }) => ({ updated: alerts }) });
    expect(report.alerts.opened).toHaveLength(1);
    expect(report.alerts.updated).toEqual([]);
  });
});

describe('watch-step: deploy checks', () => {
  const NEW_PR = { number: 1, headRef: 'seo/new/neu', mergedAt: '2026-10-01T09:00:00Z', files: ['content/de/neu.md'] };
  const OVERLAY_PR = { number: 2, headRef: 'seo/improve/product-nachteule', mergedAt: '2026-10-01T09:00:00Z', files: ['content/seo/products/nachteule.md'] };
  const ON = { ...CONFIG, repo: 'o/r', watch: { check_deploy: true }, overlays: { products: 'content/seo/products' } };
  const seedOverlay = (title) => {
    mkdirSync(join(dir, 'content/seo/products'), { recursive: true });
    writeFileSync(join(dir, 'content/seo/products/nachteule.md'), `---\nmeta_title: ${title}\n---\n`);
  };
  // Day of October 2026 at noon UTC, as the watcher's clock.
  const at = (day) => Date.parse(`2026-10-${String(day).padStart(2, '0')}T12:00:00Z`);
  // The GitHub call is the only mock besides the page fetch.
  const prs = (...list) => vi.fn(async () => list);
  // fetchPage answers by URL: { status, html }.
  const pages = (answers) => async (u, { method }) => {
    const a = answers[u];
    if (a instanceof Error) throw a;
    return { status: a.status, html: method === 'GET' ? (a.html ?? '') : '' };
  };
  const check = (day, extra) => go(`2026-10-${String(day).padStart(2, '0')}`, { config: ON, now: at(day), ...extra });

  it('does nothing without watch.check_deploy', async () => {
    const listPRs = vi.fn();
    await go('2026-10-08', { listPRs });
    expect(listPRs).not.toHaveBeenCalled();
  });

  it('asks GitHub for seo PRs of the configured repo from 14 days back', async () => {
    const listPRs = prs();
    await check(8, { listPRs, fetchPage: pages({}) });
    expect(listPRs).toHaveBeenCalledWith('o/r', new Date(at(8) - 14 * 86400000).toISOString());
  });

  it('opens not_deployed for a merged page that is 404 on two days in a row, and not before', async () => {
    const extra = { listPRs: prs(NEW_PR), fetchPage: pages({ [url('neu')]: { status: 404 } }) };
    expect((await check(8, extra)).alerts.opened).toEqual([]);
    const second = await check(9, extra);
    expect(second.status).toBe('alert');
    expect(second.alerts.opened.map(a => a.id)).toEqual(['not_deployed:neu']);
  });

  it('resolves the alert once the page answers', async () => {
    const down = { listPRs: prs(NEW_PR), fetchPage: pages({ [url('neu')]: { status: 404 } }) };
    await check(8, down);
    await check(9, down);
    const report = await check(10, { listPRs: prs(NEW_PR), fetchPage: pages({ [url('neu')]: { status: 200 } }) });
    expect(report.status).toBe('resolved');
    expect(alertsFile().open).toEqual([]);
  });

  it('keeps checking an open alert by its stored URL after its PR left the window', async () => {
    writeFileSync(join(dir, 'content/de/neu.md'), '---\n---\n');
    const down = { listPRs: prs(NEW_PR), fetchPage: pages({ [url('neu')]: { status: 404 } }) };
    await check(8, down);
    await check(9, down);
    const stillDown = await check(10, { listPRs: prs(), fetchPage: pages({ [url('neu')]: { status: 404 } }) });
    expect(stillDown.alerts.resolved).toEqual([]);
    expect(alertsFile().open.map(a => a.id)).toEqual(['not_deployed:neu']);
    const up = await check(11, { listPRs: prs(), fetchPage: pages({ [url('neu')]: { status: 200 } }) });
    expect(up.status).toBe('resolved');
  });

  it('resolves an open alert as removed once its file is gone', async () => {
    writeFileSync(join(dir, 'content/de/neu.md'), '---\n---\n');
    const down = { listPRs: prs(NEW_PR), fetchPage: pages({ [url('neu')]: { status: 404 } }) };
    await check(8, down);
    await check(9, down);
    rmSync(join(dir, 'content/de/neu.md'));
    const report = await check(10, { listPRs: prs(), fetchPage: pages({}) });
    expect(report.alerts.resolved).toMatchObject([{ id: 'not_deployed:neu', reason: 'removed' }]);
  });

  it('skips a PR merged less than 24 hours ago', async () => {
    const fresh = { ...NEW_PR, mergedAt: new Date(at(8) - 23 * 3600000).toISOString() };
    const old = { ...NEW_PR, files: ['content/de/alt.md'], mergedAt: new Date(at(8) - 25 * 3600000).toISOString() };
    const fetchPage = vi.fn(async () => ({ status: 200, html: '' }));
    await check(8, { listPRs: prs(fresh, old), fetchPage });
    expect(fetchPage.mock.calls.map(c => c[0])).toEqual([url('alt')]);
  });

  it('maps a landing file to its page URL and an overlay file to its overlay URL, and ignores other files', async () => {
    seedOverlay('titel');
    const other = { ...NEW_PR, number: 3, files: ['README.md', 'content/de/sub/x.md', 'content/en/neu-en.md'] };
    const rewrite = { ...NEW_PR, number: 4, headRef: 'seo/improve/preise', files: ['content/de/preise.md'] };
    const fetchPage = vi.fn(async () => ({ status: 200, html: '<title>titel</title>' }));
    await check(8, { listPRs: prs(NEW_PR, OVERLAY_PR, other, rewrite), fetchPage });
    expect(fetchPage.mock.calls.map(c => [c[0], c[1].method])).toEqual([
      [url('neu'), 'HEAD'],
      ['https://a.de/shop/nachteule', 'GET'],
    ]);
  });

  it('counts a server error as undecided, not as not deployed', async () => {
    const extra = { listPRs: prs(NEW_PR), fetchPage: pages({ [url('neu')]: { status: 503 } }) };
    await check(8, extra);
    expect((await check(9, extra)).alerts.opened).toEqual([]);
  });

  it('turns a failing fetch into a warning', async () => {
    const report = await check(8, { listPRs: prs(NEW_PR), fetchPage: pages({ [url('neu')]: new Error('timeout') }) });
    expect(report.warnings).toContain(`Deploy check of ${url('neu')} failed: timeout`);
    expect(report.errors).toEqual([]);
  });

  it('turns a GitHub error into a warning and leaves open alerts as they are', async () => {
    const down = { listPRs: prs(NEW_PR), fetchPage: pages({ [url('neu')]: { status: 404 } }) };
    await check(8, down);
    await check(9, down);
    const report = await check(10, { listPRs: vi.fn(async () => { throw new Error('GitHub 502'); }), fetchPage: pages({}) });
    expect(report.warnings).toContain('Deploy check failed: GitHub 502');
    expect(report.status).toBe('watch_ok');
    expect(alertsFile().open.map(a => a.id)).toEqual(['not_deployed:neu']);
  });

  it('compares an overlay with the live title, entities decoded and the brand suffix ignored', async () => {
    seedOverlay('"nachteule" & shirt');
    const extra = { listPRs: prs(OVERLAY_PR), fetchPage: pages({ 'https://a.de/shop/nachteule': { status: 200, html: '<title>&quot;nachteule&quot; &amp; shirt . punkt und pause</title>' } }) };
    await check(8, extra);
    expect((await check(9, extra)).alerts.opened).toEqual([]);
  });

  it('opens not_deployed for an overlay whose live title still has the old text', async () => {
    seedOverlay('neuer titel');
    const extra = { listPRs: prs(OVERLAY_PR), fetchPage: pages({ 'https://a.de/shop/nachteule': { status: 200, html: '<title>alter titel . punkt und pause</title>' } }) };
    await check(8, extra);
    const report = await check(9, extra);
    expect(report.alerts.opened.map(a => a.id)).toEqual(['not_deployed:product:nachteule']);
  });

  const seedFullOverlay = () => {
    mkdirSync(join(dir, 'content/seo/products'), { recursive: true });
    writeFileSync(join(dir, 'content/seo/products/nachteule.md'), '---\nmeta_title: neuer titel\nmeta_description: Neue Beschreibung, die es gibt.\nintro: Ein neues Intro für die Nachteule.\n---\n');
  };
  const SHOP = { ...ON, catalog_url: 'https://a.de/seo/catalog.json' };
  const catalogWith = (own) => vi.fn(async () => ({ products: [{ slug: 'nachteule', own_seo_fields: own }] }));
  const shopCheck = (day, extra) => go(`2026-10-${String(day).padStart(2, '0')}`, { config: SHOP, now: at(day), ...extra });
  const OLD_PAGE = { 'https://a.de/shop/nachteule': { status: 200, html: '<title>alter titel</title><meta name="description" content="Alte Beschreibung"><p>Altes Intro.</p>' } };

  it('counts an overlay as live when its description or intro shows, even with the shop\'s own title', async () => {
    seedFullOverlay();
    const html = '<title>eigener titel</title><meta name="description" content="Alt"><p>Ein neues Intro f&uuml;r die Nachteule.</p>'.replace('f&uuml;r', 'für');
    const extra = { listPRs: prs(OVERLAY_PR), loadShopCatalog: catalogWith(['meta_title']), fetchPage: pages({ 'https://a.de/shop/nachteule': { status: 200, html } }) };
    await shopCheck(8, extra);
    expect((await shopCheck(9, extra)).alerts.opened).toEqual([]);
  });

  it('opens no not_deployed for an overlay whose every field the shop sets itself, and closes an open one as shadowed', async () => {
    seedFullOverlay();
    const stale = { listPRs: prs(OVERLAY_PR), loadShopCatalog: catalogWith([]), fetchPage: pages(OLD_PAGE) };
    await shopCheck(8, stale);
    expect((await shopCheck(9, stale)).alerts.opened.map(a => a.id)).toEqual(['not_deployed:product:nachteule']);
    const owned = { listPRs: prs(OVERLAY_PR), loadShopCatalog: catalogWith(['meta_title', 'meta_description', 'intro']), fetchPage: vi.fn() };
    const report = await shopCheck(10, owned);
    expect(report.alerts.resolved).toMatchObject([{ id: 'not_deployed:product:nachteule', reason: 'shadowed' }]);
    expect(owned.fetchPage).not.toHaveBeenCalled();
  });

  it('compares every field when the catalog is unreachable, with a warning', async () => {
    seedFullOverlay();
    const extra = { listPRs: prs(OVERLAY_PR), loadShopCatalog: vi.fn(async () => { throw new Error('HTTP 503'); }), fetchPage: pages(OLD_PAGE) };
    const first = await shopCheck(8, extra);
    expect(first.warnings).toContain('Deploy check without catalog: HTTP 503');
    expect((await shopCheck(9, extra)).alerts.opened.map(a => a.id)).toEqual(['not_deployed:product:nachteule']);
  });

  it('skips an overlay whose file is not on disk', async () => {
    const fetchPage = vi.fn();
    await check(8, { listPRs: prs(OVERLAY_PR), fetchPage });
    expect(fetchPage).not.toHaveBeenCalled();
  });
});

describe('watch-step: Bing', () => {
  const CFG = { ...CONFIG, bing: { enabled: true } };
  const SITE = 'https://a.de/';
  const never = '/Date(-62135596800000)/';
  const seen = '/Date(1776384000000)/';
  const api = (over = {}) => ({
    getUserSites: vi.fn(async () => [{ Url: SITE }]),
    getCrawlIssues: vi.fn(async () => []),
    getUrlInfo: vi.fn(async () => ({ LastCrawledDate: seen })),
    isCrawled: (info) => info.LastCrawledDate === seen,
    ...over,
  });
  const run = (today, bingApi, config = CFG) => go(today, { config, bingApi });
  beforeEach(() => { process.env.BING_WEBMASTER_KEY = 'k'; });
  afterEach(() => { delete process.env.BING_WEBMASTER_KEY; });

  it('makes no Bing call without bing.enabled and writes no bing state', async () => {
    const bingApi = api();
    await run('2026-10-07', bingApi, CONFIG);
    expect(bingApi.getUserSites).not.toHaveBeenCalled();
    expect(alertsFile().bing).toBeUndefined();
  });

  it('skips Bing with a warning when the key is missing', async () => {
    delete process.env.BING_WEBMASTER_KEY;
    const bingApi = api();
    const report = await run('2026-10-07', bingApi);
    expect(bingApi.getUserSites).not.toHaveBeenCalled();
    expect(report.warnings.join()).toMatch(/BING_WEBMASTER_KEY/);
  });

  it('records crawled booleans per sitemap URL and ignores crawl issues outside the sitemap', async () => {
    const bingApi = api({
      getUrlInfo: vi.fn(async () => ({ LastCrawledDate: never })),
      getCrawlIssues: vi.fn(async () => [{ Url: url('elsewhere') }]),
    });
    await run('2026-10-07', bingApi);
    await run('2026-10-08', bingApi);
    expect(alertsFile().bing.crawled).toEqual({ [url('page')]: false });
    expect(alertsFile().open).toEqual([]);
  });

  it('opens bing_crawl_issues for a sitemap URL on the second day', async () => {
    const bingApi = api({ getCrawlIssues: vi.fn(async () => [{ Url: url('page') }]) });
    await run('2026-10-07', bingApi);
    const report = await run('2026-10-08', bingApi);
    expect(report.alerts.opened.map(a => a.id)).toEqual(['bing_crawl_issues']);
  });

  it('warns once about a site Bing does not know and makes no URL calls', async () => {
    const bingApi = api({ getUserSites: vi.fn(async () => [{ Url: 'https://other.de/' }]) });
    const first = await run('2026-10-07', bingApi);
    const second = await run('2026-10-08', bingApi);
    expect(first.warnings.join()).toMatch(/does not know/);
    expect(second.warnings.join()).not.toMatch(/does not know/);
    expect(alertsFile().bing.site_missing_warned).toBe(true);
    expect(bingApi.getUrlInfo).not.toHaveBeenCalled();
    expect(first.errors).toEqual([]);
  });

  it('turns a Bing error into a warning, never into errors or watch_blind', async () => {
    const err = Object.assign(new Error('Bing GetUserSites failed (unavailable)'), { kind: 'unavailable' });
    const bingApi = api({ getUserSites: vi.fn(async () => { throw err; }) });
    const report = await run('2026-10-07', bingApi);
    expect(report.errors).toEqual([]);
    expect(report.status).toBe('watch_ok');
    expect(report.warnings.join()).toMatch(/Bing check failed/);
    expect(alertsFile().failures).toBe(0);
  });

  it('opens bing_blind at once when the key is rejected', async () => {
    const err = Object.assign(new Error('Bing GetUserSites failed (key_rejected)'), { kind: 'key_rejected' });
    const report = await run('2026-10-07', api({ getUserSites: vi.fn(async () => { throw err; }) }));
    expect(report.alerts.opened.map(a => a.id)).toEqual(['bing_blind']);
    expect(report.errors).toEqual([]);
  });

  it('checks at most 10 sitemap URLs a day (Bing throttles GetUrlInfo after 10 per host), a deterministic section that advances with the day', async () => {
    nextIndex.entries = Array.from({ length: 70 }, (_, i) => entry(`p${String(i).padStart(2, '0')}`, OK));
    const checked = async (today) => {
      rmSync(join(dir, 'seo', 'alerts.json'), { force: true });
      const bingApi = api();
      await run(today, bingApi);
      return bingApi.getUrlInfo.mock.calls.map(c => c[1]);
    };
    const sorted = nextIndex.entries.map(e => e.url).sort();
    const dayNumber = Math.floor(Date.parse('2026-10-07T00:00:00Z') / 86400000);
    const start = (dayNumber * 10) % 70;
    const first = await checked('2026-10-07');
    expect(first).toEqual(Array.from({ length: 10 }, (_, i) => sorted[(start + i) % 70]));
    expect(await checked('2026-10-07')).toEqual(first);
    expect(await checked('2026-10-08')).not.toEqual(first);
  });

  it('asks Bing about unchecked URLs first and keeps two slots for rechecking crawled ones', async () => {
    nextIndex.entries = Array.from({ length: 30 }, (_, i) => entry(`p${String(i).padStart(2, '0')}`, OK));
    const asked = [];
    const bingApi = api({ getUrlInfo: vi.fn(async (site, u) => { asked.push(u); return { LastCrawledDate: seen }; }) });
    for (const today of ['2026-10-07', '2026-10-08', '2026-10-09', '2026-10-10']) await run(today, bingApi);
    expect(new Set(asked).size).toBe(30);
    asked.length = 0;
    // All 30 known crawled now; a newly added URL is asked about at once, next to rechecks.
    nextIndex.entries = [...nextIndex.entries, entry('neu', OK)];
    await run('2026-10-11', bingApi);
    expect(asked).toContain(url('neu'));
    expect(asked).toHaveLength(10);
  });

  it('hands the Bing client to the diagnosis only when the Bing check ran', async () => {
    const diagnose = vi.fn(async () => ({ updated: [] }));
    await go('2026-10-07', { config: CONFIG, bingApi: api(), diagnose });
    expect(diagnose.mock.calls[0][0].bing).toBeNull();
    await go('2026-10-08', { config: CFG, bingApi: api(), diagnose });
    expect(diagnose.mock.calls[1][0].bing).toMatchObject({ site: SITE });
    const err = Object.assign(new Error('x'), { kind: 'unavailable' });
    await go('2026-10-09', { config: CFG, bingApi: api({ getUserSites: vi.fn(async () => { throw err; }) }), diagnose });
    expect(diagnose.mock.calls[2][0].bing).toBeNull();
  });
});

describe('watch-step: AI crawlers and structured data', () => {
  const PAGE = url('page');
  const LD = '<html><head><title>T</title><script type="application/ld+json">{"@type":"Organization"}</script></head></html>';
  const BARE = '<html><head><title>T</title></head></html>';
  const AI = { ...CONFIG, watch: { ai_crawlers: true, structured_data: false } };
  const DATA = { ...CONFIG, watch: { ai_crawlers: false, structured_data: true } };
  // Answers by user agent: `blocked` bot tokens get 403, everyone else (and the browser) the page.
  const fake = ({ blocked = [], browser = 200, robots = 'User-agent: *\nAllow: /\n', html = LD } = {}) => vi.fn(async (u, { ua }) => {
    if (u.endsWith('/robots.txt')) return { status: 200, headers: {}, html: robots };
    if (blocked.some(t => ua.includes(t))) return { status: 403, headers: {}, html: '<html>no</html>' };
    return { status: browser, headers: {}, html };
  });
  const alertsText = () => readFileSync(join(dir, 'seo/alerts.json'), 'utf8');
  const OAI = 'OAI-SearchBot';

  it('opens ai_crawler_blocked on the second day of a live block, after the bot was ok once', async () => {
    await go('2026-10-07', { config: AI, fetchBot: fake() });
    const blocked = fake({ blocked: [OAI] });
    expect((await go('2026-10-08', { config: AI, fetchBot: blocked })).alerts.opened).toEqual([]);
    const report = await go('2026-10-09', { config: AI, fetchBot: blocked });
    expect(report.alerts.opened).toMatchObject([{ id: 'ai_crawler_blocked', detail: [{ token: OAI, via: 'live', status: 403 }] }]);
    expect(report.ai_crawlers.search).toHaveLength(6);
    expect(report.ai_crawlers.training).toHaveLength(4);
    expect(report.errors).toEqual([]);
  });

  it('only warns for a bot that was never ok, and for a firewall that turns the browser away too', async () => {
    const report = await go('2026-10-07', { config: AI, fetchBot: fake({ blocked: [OAI] }) });
    expect(report.warnings.join()).toMatch(/never seen ok from this runner, report only: OAI-SearchBot/);
    await go('2026-10-08', { config: AI, fetchBot: fake({ blocked: [OAI] }) });
    const third = await go('2026-10-09', { config: AI, fetchBot: fake({ blocked: [OAI] }) });
    expect(third.alerts.opened).toEqual([]);

    const both = await go('2026-10-10', { config: AI, fetchBot: fake({ blocked: ['Mozilla'], browser: 403 }) });
    expect(both.alerts.opened).toEqual([]);
    expect(both.warnings.join()).toMatch(/could not decide for bots/);
  });

  it('opens at once for a robots.txt block of a search bot and reports a blocked training bot without alerting', async () => {
    const robots = 'User-agent: OAI-SearchBot\nDisallow: /\n\nUser-agent: GPTBot\nDisallow: /\n';
    const report = await go('2026-10-07', { config: AI, fetchBot: fake({ robots }) });
    expect(report.alerts.opened).toMatchObject([{ id: 'ai_crawler_blocked', detail: [{ token: OAI, via: 'robots' }] }]);
    expect(report.ai_crawlers.training.find(b => b.token === 'GPTBot')).toMatchObject({ robots: 'blocked' });
  });

  it('keeps a robots alert for a sitemap path open on a day the index check failed', async () => {
    const robots = 'User-agent: OAI-SearchBot\nDisallow: /a\n';
    nextIndex.entries = [entry('a', OK)];
    const first = await go('2026-10-07', { config: AI, fetchBot: fake({ robots }) });
    expect(first.alerts.opened).toMatchObject([{ id: 'ai_crawler_blocked', detail: [{ token: OAI, via: 'robots', paths: ['/a'] }] }]);
    nextIndex.error = new Error('quota');
    try {
      const second = await go('2026-10-08', { config: AI, fetchBot: fake({ robots }) });
      expect(second.alerts.resolved).toEqual([]);
      expect(second.open_alerts.map(a => a.id)).toContain('ai_crawler_blocked');
    } finally {
      nextIndex.error = null;
    }
  });

  it('fetches nothing with both switches off and leaves alerts.json as it is', async () => {
    const fetchBot = fake();
    await go('2026-10-07', { fetchBot });
    expect(fetchBot).not.toHaveBeenCalled();
    expect(alertsFile().ai_crawlers).toBeUndefined();
  });

  it('leaves alerts.json byte-identical for two identical runs', async () => {
    const run = () => go('2026-10-07', { config: { ...CONFIG, watch: { ai_crawlers: true, structured_data: true } }, fetchBot: fake({ blocked: [OAI], html: BARE }) });
    await run();
    const first = alertsText();
    await run();
    expect(alertsText()).toBe(first);
  });

  it('treats fetches past the deadline as unknown: no alert, one warning', async () => {
    const fetchBot = fake({ blocked: [OAI] });
    const report = await go('2026-10-07', { config: { ...CONFIG, watch: { ai_crawlers: true, structured_data: true } }, fetchBot, crawlDeadlineMs: 0 });
    expect(fetchBot).not.toHaveBeenCalled();
    expect(report.alerts.opened).toEqual([]);
    expect(report.warnings.join()).toMatch(/could not decide for bots: OAI-SearchBot/);
    expect(report.warnings.join()).toMatch(/could not decide for pages: page/);
  });

  it('opens structured_data on the second day of a page without JSON-LD', async () => {
    const fetchBot = fake({ html: BARE });
    const first = await go('2026-10-07', { config: DATA, fetchBot });
    expect(first.alerts.opened).toEqual([]);
    expect(first.structured_data).toMatchObject({ checked: 1, findings: [{ slug: 'page', codes: ['jsonld_missing'] }] });
    expect(fetchBot.mock.calls.map(c => c[0])).toEqual([PAGE]);
    const second = await go('2026-10-08', { config: DATA, fetchBot });
    expect(second.alerts.opened).toMatchObject([{ id: 'structured_data', detail: [{ slug: 'page', codes: ['jsonld_missing'] }] }]);
    const fixed = await go('2026-10-09', { config: DATA, fetchBot: fake() });
    expect(fixed.alerts.resolved.map(a => a.id)).toEqual(['structured_data']);
  });

  it('ignores noindex on a landing page the site keeps out of the sitemap, and resolves an alert it opened before', async () => {
    const noindex = fake({ html: LD.replace('<title>', '<meta name="robots" content="noindex, follow"><title>') });
    const first = await go('2026-10-07', { config: DATA, fetchBot: noindex });
    expect(first.structured_data.findings).toEqual([{ slug: 'page', codes: ['meta_noindex'] }]);
    await go('2026-10-08', { config: DATA, fetchBot: noindex });
    expect(alertsFile().open.map(a => a.id)).toContain('structured_data');
    nextIndex.entries = [entry('other', OK)];
    const excluded = await go('2026-10-09', { config: DATA, fetchBot: noindex });
    expect(excluded.structured_data.findings).toEqual([]);
    expect(excluded.alerts.resolved.map(a => a.id)).toEqual(['structured_data']);
  });

  it('leaves a noindex finding undecided on a day the sitemap is unknown', async () => {
    const noindex = fake({ html: LD.replace('<title>', '<meta name="robots" content="noindex"><title>') });
    nextIndex.error = new Error('quota');
    try {
      const report = await go('2026-10-07', { config: DATA, fetchBot: noindex });
      expect(report.structured_data).toMatchObject({ checked: 0, findings: [] });
      expect(report.warnings.join()).toMatch(/could not decide for pages: page/);
    } finally {
      nextIndex.error = null;
    }
  });

  it('runs both checks for a watch-only project without landing_path', async () => {
    const report = await go('2026-10-07', { config: { ...CONFIG, landing_path: undefined, watch: { ai_crawlers: true, structured_data: true } }, fetchBot: fake() });
    expect(report.ai_crawlers.search.length + report.ai_crawlers.training.length).toBe(10);
    expect(report.structured_data).toMatchObject({ checked: 1, findings: [] });
    expect(report.warnings).toEqual([]);
  });

  it('checks the sitemap URLs without landing_path, slug is the path, and leaves the alert alone on a failed index check', async () => {
    const config = { ...DATA, landing_path: undefined };
    const recipe = '<html><head><title>T</title><script type="application/ld+json">{"@type":"Recipe","name":"R","recipeInstructions":[{"@type":"HowToStep","text":"t"}]}</script></head></html>';
    const fetchBot = fake({ html: recipe });
    const first = await go('2026-10-07', { config, fetchBot });
    expect(fetchBot.mock.calls.map(c => c[0])).toEqual([PAGE]);
    expect(first.structured_data.findings).toEqual([{ slug: '/page', codes: ['required:Recipe.image'] }]);
    expect(first.structured_data.recommended[0].fields).toContain('Recipe.recipeInstructions.url');
    expect((await go('2026-10-08', { config, fetchBot })).alerts.opened).toMatchObject([{ id: 'structured_data', detail: [{ slug: '/page' }] }]);
    nextIndex.error = new Error('quota');
    try {
      const blind = await go('2026-10-09', { config, fetchBot });
      expect(blind.alerts.resolved).toEqual([]);
      expect(blind.open_alerts.map(a => a.id)).toContain('structured_data');
    } finally {
      nextIndex.error = null;
    }
  });

  it('reports a sitemap-discovered page without JSON-LD as recommended and opens no alert', async () => {
    const config = { ...DATA, landing_path: undefined };
    const fetchBot = fake({ html: BARE });
    const first = await go('2026-10-07', { config, fetchBot });
    expect(first.structured_data.findings).toEqual([]);
    expect(first.structured_data.recommended).toMatchObject([{ slug: '/page', fields: expect.arrayContaining(['jsonld_missing']) }]);
    const second = await go('2026-10-08', { config, fetchBot });
    expect(second.alerts.opened).toEqual([]);
  });

  it('reports FAQ items in the frontmatter without a FAQPage type', async () => {
    writeFileSync(join(dir, 'content/de/page.md'), '---\nfaq:\n  - q: Q\n    a: A\n---\n');
    const report = await go('2026-10-07', { config: DATA, fetchBot: fake() });
    expect(report.structured_data.findings).toEqual([]);
    expect(report.structured_data.recommended).toMatchObject([{ slug: 'page', fields: expect.arrayContaining(['FAQPage']) }]);
  });
});

describe('watch-step: page history', () => {
  const historyFile = () => join(dir, 'seo/page-history.jsonl');
  const rows = () => readFileSync(historyFile(), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  const weeks = () => [...new Set(rows().filter(r => r.page === '_site').map(r => r.week))];
  const quiet = { measureFn: async () => ({}) };

  it('fills at most 4 missing weeks per run, newest first, with landing page rows and a site row', async () => {
    await go('2026-11-30', quiet);

    expect(weeks()).toEqual(['2026-11-01', '2026-11-08', '2026-11-15', '2026-11-22']);
    expect(rows().filter(r => r.week === '2026-11-22').map(r => r.page)).toEqual(['_site', url('page')]);
    expect(rows().find(r => r.page === '_site').impressions).toBe(1000 + 99999);
  });

  it('leaves existing weeks untouched and continues with the next missing ones', async () => {
    await go('2026-11-30', quiet);
    const first = rows().filter(r => r.week === '2026-11-22');
    gsc({ current: 5, previous: 5 });

    await go('2026-12-01', quiet);

    expect(weeks()).toHaveLength(8);
    expect(rows().filter(r => r.week === '2026-11-22')).toEqual(first);
  });

  it('asks GSC for no history on a dry run or after a failed traffic check', async () => {
    await go('2026-11-30', { ...quiet, dryRun: true });
    expect(existsSync(historyFile())).toBe(false);

    queryPageTotals.mockRejectedValue(new Error('GSC 500'));
    await go('2026-11-30', quiet);
    expect(existsSync(historyFile())).toBe(false);
  });

  it('keeps the weeks it got and warns when a later week fails', async () => {
    let calls = 0;
    queryPageTotals.mockImplementation(async () => {
      // The traffic check asks twice first; the history weeks follow, and the third of them fails.
      calls += 1;
      if (calls === 5) throw new Error('GSC quota');
      return [{ url: url('page'), impressions: 10, clicks: 1, position: 5 }];
    });

    const report = await go('2026-11-30', quiet);

    expect(weeks()).toHaveLength(2);
    expect(report.warnings).toContain('Page history incomplete: GSC quota');
  });
});

describe('watch-step: daily measurement and health alerts', () => {
  const MERGED = '2026-08-01'; // d28 is due on 2026-09-08, overdue from 2026-09-15
  const TODAY = '2026-10-20';
  const ledger = (...slugs) => {
    mkdirSync(join(dir, 'seo'), { recursive: true });
    writeFileSync(join(dir, 'seo/changes.json'), JSON.stringify({
      entries: slugs.map(slug => ({ id: slug, kind: 'new', slug, urls: [url(slug)], pr_url: slug, merged_at: MERGED, baseline: null, readings: { d28: null, d56: null }, revert_candidate: false })),
    }));
  };
  const readings = () => JSON.parse(readFileSync(join(dir, 'seo/changes.json'), 'utf8')).entries[0].readings;
  const runsLog = (...lines) => {
    mkdirSync(join(dir, 'seo'), { recursive: true });
    writeFileSync(join(dir, 'seo/runs.jsonl'), lines.map(l => JSON.stringify(l)).join('\n') + '\n');
  };

  it('writes the due readings through the real measurement and reports them, with the bounded options', async () => {
    ledger('page');
    const { measure } = await import('../src/steps/measure.js');
    const measureFn = vi.fn((opts) => measure(opts));

    const report = await go(TODAY, { measureFn });

    expect(measureFn).toHaveBeenCalledWith(expect.objectContaining({ rybbit: false, maxReadings: 6, deadlineMs: 120000, today: TODAY }));
    expect(readings().d28).toMatchObject({ measured_at: TODAY });
    expect(report.measurement).toMatchObject({ measured: 2 });
  });

  it('does not measure on a dry run', async () => {
    const measureFn = vi.fn(async () => ({}));
    const report = await go(TODAY, { measureFn, dryRun: true });
    expect(measureFn).not.toHaveBeenCalled();
    expect(report.measurement).toBeNull();
  });

  it('does not measure after a failed traffic check', async () => {
    queryPageTotals.mockRejectedValue(new Error('GSC 500'));
    const measureFn = vi.fn(async () => ({}));
    const report = await go(TODAY, { measureFn });
    expect(measureFn).not.toHaveBeenCalled();
    expect(report.status).toBe('failed');
  });

  it('turns a failing measurement into a warning', async () => {
    const report = await go(TODAY, { measureFn: async () => { throw new Error('boom'); } });
    expect(report.warnings).toContain('Measurement failed: boom');
    expect(report.status).toBe('watch_ok');
  });

  it('opens run_stale from the newest mode run line only, and saves it although the index check failed', async () => {
    runsLog({ date: '2026-10-01', mode: 'run' }, { date: '2026-10-19', mode: 'improve' });
    nextIndex.error = new Error('quota');

    const report = await go(TODAY, { measureFn: async () => ({}) });

    expect(report.alerts.opened.map(a => a.id)).toEqual(['run_stale']);
    expect(alertsFile().open.map(a => a.id)).toEqual(['run_stale']);
  });

  it('opens measurement_stale for an overdue reading and resolves it once measured', async () => {
    ledger('page');
    const first = await go(TODAY, { measureFn: async () => ({}) });
    expect(first.alerts.opened.map(a => a.id)).toEqual(['measurement_stale']);

    const second = await go('2026-10-21');
    expect(second.alerts.resolved.map(a => a.id)).toEqual(['measurement_stale']);
    expect(alertsFile().open).toEqual([]);
  });

  it('opens measurement_stale below the traffic_drop impressions floor too', async () => {
    gsc({ current: 50, previous: 50 });
    ledger('page');
    const report = await go(TODAY, { measureFn: async () => ({}) });
    expect(report.alerts.opened.map(a => a.id)).toEqual(['measurement_stale']);
  });

  it('does not open measurement_stale without any landing impressions', async () => {
    gsc({ current: 0, previous: 0 });
    ledger('page');
    const report = await go(TODAY, { measureFn: async () => ({}) });
    expect(report.alerts.opened.map(a => a.id)).not.toContain('measurement_stale');
  });
});
