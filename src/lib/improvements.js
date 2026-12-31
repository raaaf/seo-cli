import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { format } from './date.js';

export const IMPROVEMENTS_FILE = 'seo/improvements.json';

// Days a page is off the improvement list after being rewritten. Long enough
// for Search Console to show whether the rewrite moved anything.
export const COOLDOWN_DAYS = 56;

export function loadImprovements(cwd = process.cwd()) {
  const path = join(cwd, IMPROVEMENTS_FILE);
  if (!existsSync(path)) return { version: 1, updated: null, entries: [] };
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    return { version: 1, updated: null, entries: [], ...parsed };
  } catch {
    return { version: 1, updated: null, entries: [] };
  }
}

export function saveImprovements(data, cwd = process.cwd()) {
  const path = join(cwd, IMPROVEMENTS_FILE);
  mkdirSync(dirname(path), { recursive: true });
  data.updated = format(new Date());
  writeFileSync(path, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

// `snippet`: a snippet test (title and description only). `faq`: FAQ answers to question searches. `held`: the PR is a draft waiting for the owner.
// `queue`: what the run queue predicted (`{ type, score, basis }`), carried into the change ledger.
export function recordImprovement(data, { slug, queries, snippet, faq, held, queue }) {
  data.entries.push({
    slug, date: format(new Date()), queries: queries.slice(0, 5),
    ...(snippet ? { snippet: true } : {}), ...(faq ? { faq: true } : {}), ...(held ? { held: true } : {}), ...(queue ? { queue } : {}),
  });
  return data;
}

/** Slugs improved within the cooldown window (`days`), relative to `today`. */
export function slugsInCooldown(data, today = new Date(), days = COOLDOWN_DAYS) {
  const cutoff = new Date(today.getTime() - days * 24 * 60 * 60 * 1000);
  return new Set(
    (data.entries || [])
      .filter(e => (e.closed_at || e.date) && new Date(e.closed_at || e.date) >= cutoff)
      .map(e => e.slug),
  );
}

/**
 * Overlay pages (shop product and category meta/intro) share improvements.json
 * and changes.json with landing pages. Their key carries a namespace so it can
 * never collide with a landing slug: `product:<slug>`, `category:<key>`, and for a
 * recipe site `recipe:<slug>`.
 */
export const overlayKey = (type, id) => `${type}:${id}`;

/** `{ type, id }` of an overlay key, null for a plain landing slug. */
export function parseOverlayKey(key) {
  const m = /^(product|category|recipe):(.+)$/.exec(String(key));
  return m ? { type: m[1], id: m[2] } : null;
}

/** Records a run that ended without a PR, so the page takes the normal cooldown. */
export function recordFailure(slug, cwd, queries = []) {
  const data = recordImprovement(loadImprovements(cwd), { slug, queries });
  data.entries.at(-1).failed = true;
  saveImprovements(data, cwd);
}
