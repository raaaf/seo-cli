import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

const { collectCandidates } = await import('../src/steps/queue.js');
const { saveChanges } = await import('../src/lib/changes.js');

const NOW = new Date('2026-11-30T09:00:00Z');
const config = { project: 'demo', landing_path: 'content/de/', locale: 'de', locales: ['de'], base_url: 'https://example.com', merge_proposals: false, prune_proposals: false };
const rows = ['page-a', 'page-b'].map(slug => ({ url: `https://example.com/${slug}`, query: `${slug} kosten`, position: 12, impressions: 500, clicks: 5 }));
const draw = (slug, arm, drawnAt) => ({ id: `draw:${slug}:rewrite:${drawnAt}`, arm, slug, type: 'rewrite', drawn_at: drawnAt, readings: { d28: null } });

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'seo-queue-step-'));
  mkdirSync(join(dir, 'content/de'), { recursive: true });
  for (const slug of ['page-a', 'page-b']) writeFileSync(join(dir, `content/de/${slug}.md`), `---\nslug: ${slug}\n---\nbody`);
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

// The slug of the rewrite candidate with the given draws in the ledger.
async function pickedWith(draws) {
  saveChanges({ version: 1, entries: [], draws, skipped: [] }, dir);
  const out = await collectCandidates({ config, cwd: dir, today: NOW, fetchRows: async () => rows });
  return out.find(c => c.type === 'rewrite')?.slug;
}

describe('collectCandidates and holdout draws', () => {
  it('picks a page again that no draw holds out', async () => {
    const free = await pickedWith([]);
    expect(['page-a', 'page-b']).toContain(free);
    expect(await pickedWith([draw(free, 'treated', '2026-11-20')])).toBe(free);
  });

  it('leaves the page of a holdout draw younger than 70 days to no picker, and takes it again after that', async () => {
    const held = await pickedWith([]);
    const other = held === 'page-a' ? 'page-b' : 'page-a';
    expect(await pickedWith([draw(held, 'holdout', '2026-09-21')])).toBe(held);
    expect(await pickedWith([draw(held, 'holdout', '2026-09-22')])).toBe(other);
  });

  it('leaves the counterpart of a held-out page to no picker, in both directions', async () => {
    writeFileSync(join(dir, 'content/de/page-a.md'), '---\nslug: page-a\nalternate: page-b\n---\nbody');
    expect(await pickedWith([draw('page-a', 'holdout', '2026-11-20')])).toBeUndefined();
    expect(await pickedWith([draw('page-b', 'holdout', '2026-11-20')])).toBeUndefined();
    expect(await pickedWith([draw('page-a', 'treated', '2026-11-20')])).toBeDefined();
  });
});
