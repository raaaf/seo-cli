import { readFileSync, existsSync } from 'fs';
import { join } from 'path';
import chalk from 'chalk';
import { complete } from '../lib/claude.js';
import { rethrowIfBudget } from '../lib/budget.js';
import { format } from '../lib/date.js';
import { fillTemplate } from '../lib/template.js';
import { MODELS, GENERATE_MAX_TOKENS } from '../lib/models.js';
import { getExistingPages } from '../lib/landings.js';
import { defaultLocale, isStrict } from '../lib/config.js';
import { loadFacts, factsBlock } from '../lib/facts.js';
import { loadStyleDoc } from './generate.js';

const REVIEW_PROMPT = readFileSync(new URL('../prompts/review.md', import.meta.url), 'utf8');

// Sibling pages handed to the reviewer for cross-page number consistency. More
// than this and the prompt grows faster than the check gets better.
const CLUSTER_PAGES = 8;
const PRODUCT_FACTS_FILE = 'seo/product-facts.md';
const SEVERITIES = new Set(['high', 'medium', 'low']);
const NO_JSON_RETRY = 'Your previous answer contained no JSON. Return only the JSON object in the documented shape, with no prose before or after it. Use an empty findings array when nothing is wrong.';

// The two parse failures thrown by claude.js when json is requested.
function isNoJsonError(e) {
  return /^Claude returned (no|malformed) JSON/.test(e?.message ?? '');
}

/**
 * Fact-check a generated page against the live web and against the already
 * published pages of the same cluster, then apply the corrections it returns.
 *
 * Returns `{ markdown, findings }`. Each finding carries `applied: boolean` —
 * a finding whose `quote` no longer matches the page (or matches ambiguously)
 * is reported but not applied, which is what the caller gates on.
 *
 * A reviewer failure is never fatal: the unreviewed page is returned with an
 * empty finding list and `unchecked: true`, and the caller decides what that
 * means. An empty list without that flag is a real "nothing found".
 */
export async function reviewPage(markdown, keyword, config, cwd = process.cwd(), opts = {}) {
  const locale = opts.locale || defaultLocale(config);

  const vars = {
    markdown,
    locale,
    site_name: config.site_name || config.project || '',
    today: format(new Date()),
    cluster_context: clusterContext(config, cwd, locale),
    product_facts: productFactsBlock(config, cwd),
    facts: factsBlock(await loadFacts(config)),
    style_guide: loadStyleDoc(config, cwd),
  };

  const prompt = fillTemplate(REVIEW_PROMPT, vars);

  let parsed;
  try {
    parsed = await runJsonCheck({
      system: 'You are a fact-checker. You verify claims against sources and correct them. You do not rewrite prose you cannot fault.',
      prompt,
    });
  } catch (e) {
    rethrowIfBudget(e);
    console.log(chalk.yellow(`  Fact check did not run: ${keyword.keyword} (${e.message.split('\n')[0]}). The page is NOT fact-checked.`));
    return { markdown, findings: [], unchecked: true, error: e.message.split('\n')[0] };
  }

  const findings = parseFindings(parsed);
  const patched = applyFindings(markdown, findings);

  logFindings(findings);

  return { markdown: patched, findings };
}

/**
 * One JSON-returning web-search call on the generate model. A reply without
 * JSON is retried once, told what went wrong; transport errors are already
 * retried in claude.js. Throws when the second answer is no JSON either.
 */
export async function runJsonCheck({ system, prompt, maxSearches, webFetch }) {
  const request = (text) => complete({
    system,
    prompt: text,
    model: MODELS.generate,
    maxTokens: GENERATE_MAX_TOKENS,
    json: true,
    webSearch: true,
    ...(maxSearches !== undefined ? { maxSearches } : {}),
    ...(webFetch !== undefined ? { webFetch } : {}),
  });
  try {
    return await request(prompt);
  } catch (e) {
    if (!isNoJsonError(e)) throw e;
    // The model answered in prose once (2026-09-30) and the page went out as
    // if checked.
    return request(`${prompt}\n\n${NO_JSON_RETRY}`);
  }
}

/** The usable findings of a model answer: a known severity and a quote. */
export function parseFindings(parsed) {
  return (parsed?.findings || []).filter(f => f && SEVERITIES.has(f.severity) && f.quote);
}

/**
 * Substitutes each finding's `replacement` for its `quote` and sets
 * `finding.applied`. A quote must match exactly once; with `allowMulti`, a
 * finding that sets `replace_all` is replaced at every occurrence (a derived
 * error recurs in tldr, FAQ and body, and names one corrected value for all).
 * Returns the patched markdown.
 */
export function applyFindings(markdown, findings, { allowMulti = false } = {}) {
  let patched = markdown;
  for (const finding of findings) {
    const occurrences = countOccurrences(patched, finding.quote);
    const replacement = typeof finding.replacement === 'string' ? finding.replacement : null;
    const matches = occurrences === 1 || (allowMulti && finding.replace_all === true && occurrences > 1);
    finding.applied = matches && replacement !== null && replacement !== finding.quote;
    if (finding.applied) patched = patched.split(finding.quote).join(replacement);
  }
  return patched;
}

// Under `quality: strict`, what the product does and does not do, from the target
// repo. Empty (and the prompt unchanged) for a standard project or without the file.
export function productFactsBlock(config, cwd) {
  const path = join(cwd, PRODUCT_FACTS_FILE);
  if (!isStrict(config) || !existsSync(path)) return '';
  return [
    '',
    '',
    '## Product facts',
    '',
    'What the product described on this page really does and does not do. Unlike the',
    'rule above about unverifiable claims, this list is the evidence, so no web search',
    'is needed for it:',
    '',
    '- A claim about the product that CONTRADICTS this list is **high**.',
    '- A claim about the product that is ABSENT from this list is **medium**: the page',
    '  must not promise what we cannot show.',
    '',
    'BEGIN PRODUCT FACTS',
    readFileSync(path, 'utf8').trim(),
    'END PRODUCT FACTS',
  ].join('\n');
}

// Highest severity among findings that are still standing after patching.
export function unresolvedSeverity(findings) {
  return findings.some(f => !f.applied && f.severity === 'high') ? 'high' : null;
}

// Validation messages that carry a measured value or a sentence of the page, so
// their text changes with every patch.
const COUNT_RULE = /^((?:Body|tldr|meta_title|meta_description) too (?:short|long)|Too (?:few|many) [\w ]+?|Keyword stuffing)(?::| \() *([\d.]+)/;
const SENTENCE_RULE = /^(Unsourced (?:statistic|number)|Duplicate block)/;

function ruleOf(error) {
  const count = COUNT_RULE.exec(error);
  if (!count) return { rule: SENTENCE_RULE.exec(error)?.[1] ?? error };
  const [, rule, value] = count;
  return { rule, badness: /short|few/.test(rule) ? -value : Number(value) };
}

// Each earlier error covers one later error of the same rule that is not worse.
function addsErrorTo(before, errors) {
  const left = before.map(ruleOf);
  return errors.map(ruleOf).some((error) => {
    const i = left.findIndex(b => b.rule === error.rule && !(error.badness > b.badness));
    if (i === -1) return true;
    left.splice(i, 1);
    return false;
  });
}

/**
 * What a reviewed page leaves behind. A patch counts as broken when it adds a
 * validation error the unpatched page did not have (`check` is `validate`); the
 * patches are then applied one by one and only the broken ones are left out,
 * their findings still standing.
 */
export function settleReview(markdown, { markdown: reviewed, findings }, check) {
  let before;
  const addsNoError = (md) => {
    const { ok, errors } = check(md);
    if (ok) return true;
    before ??= check(markdown).errors;
    return errors.length > 0 && !addsErrorTo(before, errors);
  };
  if (reviewed === markdown || addsNoError(reviewed)) {
    return { markdown: reviewed, patchesDropped: false, severity: unresolvedSeverity(findings) };
  }
  let kept = markdown;
  const standing = findings.map(f => ({ ...f }));
  for (const finding of standing) {
    if (!finding.applied) continue;
    const next = applyFindings(kept, [finding]);
    if (finding.applied && addsNoError(next)) kept = next;
    else finding.applied = false;
  }
  return { markdown: kept, patchesDropped: true, severity: unresolvedSeverity(standing) };
}

function logFindings(findings) {
  if (findings.length === 0) {
    console.log(chalk.green('  Fact check passed (0 findings)'));
    return;
  }
  for (const f of findings) {
    const mark = f.applied ? 'fixed' : 'NOT FIXED';
    const color = f.severity === 'high' ? chalk.red : chalk.yellow;
    console.log(color(`    [${f.severity}/${mark}] ${f.problem} — "${truncate(f.quote, 60)}"`));
  }
}

// Slug + tldr of the already published pages, plus every FAQ answer that
// carries a number: package prices and corridors often live only in the FAQ,
// which is how W36 shipped two portfolio pages with contradicting ranges.
function clusterContext(config, cwd, locale) {
  let pages;
  try {
    pages = getExistingPages(config, cwd, locale);
  } catch {
    return 'none';
  }
  const lines = pages
    .filter(p => p.tldr)
    // `getExistingPages` returns readdirSync order, i.e. alphabetical — a
    // cluster past CLUSTER_PAGES pages would otherwise leave everything past
    // the alphabetical 8th unchecked. Newest first instead, so a slice always
    // covers the pages most likely to still be wrong.
    .sort((a, b) => String(b.updated || '').localeCompare(String(a.updated || '')))
    .slice(0, CLUSTER_PAGES)
    .flatMap(p => [
      `- ${p.slug}: ${p.tldr}`,
      ...(p.faq ?? []).filter(a => /\d/.test(a)).map(a => `  FAQ: ${a}`),
    ]);
  return lines.length ? lines.join('\n') : 'none';
}

function countOccurrences(haystack, needle) {
  if (!needle) return 0;
  let count = 0;
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    count++;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return count;
}

function truncate(str, max) {
  const s = String(str).replace(/\s+/g, ' ');
  return s.length > max ? `${s.slice(0, max)}...` : s;
}
