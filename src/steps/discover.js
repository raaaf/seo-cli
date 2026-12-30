import { readFileSync } from 'fs';
import chalk from 'chalk';
import { querySearchAnalytics, queryPagePerformance } from '../lib/gsc.js';
import { getSerp, checkQuota } from '../lib/serpapi.js';
import { complete } from '../lib/claude.js';
import { rethrowIfBudget } from '../lib/budget.js';
import { loadKeywords, saveKeywords, upsertKeyword, getPending, KEYWORD_STATUS, isValidSlug } from '../lib/keywords.js';
import { format } from '../lib/date.js';
import { getExistingTitles, getExistingSlugs } from '../lib/landings.js';
import { fillTemplate } from '../lib/template.js';
import { icpBlock } from './generate.js';
import { findTokenSetDuplicate, isSameTokenSet } from '../lib/similarity.js';
import { matchExcludedTerm } from '../lib/exclude-terms.js';
import { competingPages, describeCompetitors } from '../lib/cannibalization.js';
import { formatCatalog, pageRulesSection } from '../lib/catalog.js';
import { readBingQueries, bingCandidates } from '../lib/signals/bing.js';
import { activeSeasons } from '../lib/seasons.js';

const SCORE_PROMPT = readFileSync(new URL('../prompts/score.md', import.meta.url), 'utf8');
const GREENFIELD_PROMPT = readFileSync(new URL('../prompts/greenfield.md', import.meta.url), 'utf8');
const GSC_GUARDRAIL = readFileSync(new URL('../prompts/_gsc-guardrail.md', import.meta.url), 'utf8');

const MAX_GSC_CANDIDATES = 20;
const MAX_SCORED_PER_RUN = 10;

const KEYWORD_TYPES = ['howto', 'comparison', 'service', 'guide', 'local_service'];

const KEYWORD_INTENTS = ['informational', 'commercial', 'transactional', 'navigational', 'local'];

const SCORE_SCHEMA = {
  type: 'object',
  properties: {
    score: { type: 'integer' },
    covered_by: { type: ['string', 'null'] },
    type: { type: 'string', enum: KEYWORD_TYPES },
    intent: { type: 'string', enum: KEYWORD_INTENTS },
    target_slug: { type: 'string' },
    expected_entities: { type: 'array', items: { type: 'string' } },
    content_gaps: { type: 'array', items: { type: 'string' } },
    reason: { type: 'string' },
  },
  required: ['score', 'covered_by', 'type', 'intent', 'target_slug', 'expected_entities', 'content_gaps', 'reason'],
  additionalProperties: false,
};

const GREENFIELD_SCHEMA = {
  type: 'object',
  properties: {
    keywords: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          keyword: { type: 'string' },
          target_slug: { type: 'string' },
          type: { type: 'string', enum: KEYWORD_TYPES },
          intent: { type: 'string', enum: KEYWORD_INTENTS },
          score: { type: 'integer' },
          expected_entities: { type: 'array', items: { type: 'string' } },
          content_gaps: { type: 'array', items: { type: 'string' } },
        },
        required: ['keyword', 'target_slug', 'type', 'intent', 'score', 'expected_entities', 'content_gaps'],
        additionalProperties: false,
      },
    },
  },
  required: ['keywords'],
  additionalProperties: false,
};

export async function discover(config, cwd = process.cwd(), { catalog = null } = {}) {
  console.log(chalk.blue('Discovering keywords...'));
  const quota = checkQuota();
  console.log(chalk.gray(`  SerpAPI: ${quota.used}/${quota.limit} used this month`));
  if (quota.remaining <= 0) {
    console.log(chalk.yellow('  SerpAPI quota exhausted: cached SERPs still work, the first keyword without one ends the run as budget_exceeded.'));
  }

  const data = loadKeywords(cwd);
  // A recorded word-order variant that no longer is one was skipped while 'ohne' and 'without'
  // counted as filler words: forget it, so it is scored again.
  data.keywords = data.keywords.filter((k) => {
    const variantOf = k.status === KEYWORD_STATUS.SKIP && /^Word-order variant of "(.+)"$/.exec(k.note ?? '')?.[1];
    return !variantOf || isSameTokenSet(k.keyword, variantOf);
  });
  const existingSlugs = data.keywords.map(k => k.target_slug).filter(Boolean);
  const doneKeywords = new Set(
    data.keywords.filter(k => [KEYWORD_STATUS.DONE, KEYWORD_STATUS.SKIP, KEYWORD_STATUS.PR_OPENED].includes(k.status)).map(k => k.keyword)
  );

  // Mark as done any keywords whose file already exists locally (merged PR). Only for
  // keywords without a pr_url: those with one belong to the reconcile step, which
  // publishes them (sitemap, ledger, monthly cap) once it can read the PR; a PR it
  // could not read this run must stay pr_opened for the next try.
  const existingFiles = getExistingSlugs(config, cwd, config.locale);
  let markedDone = 0;
  for (const kw of data.keywords) {
    if (kw.status === KEYWORD_STATUS.PR_OPENED && !kw.pr_url && kw.target_slug && existingFiles.includes(kw.target_slug)) {
      kw.status = KEYWORD_STATUS.DONE;
      markedDone++;
    }
  }
  if (markedDone > 0) console.log(chalk.gray(`  Marked ${markedDone} keyword(s) as done (files found locally)`));

  // A term added to exclude_terms after a keyword was proposed takes that keyword off the backlog too.
  for (const kw of data.keywords) {
    const term = kw.status === KEYWORD_STATUS.PROPOSED && matchExcludedTerm(kw.keyword, config.exclude_terms);
    if (term) {
      console.log(chalk.gray(`  Excluded topic: "${kw.keyword}" names "${term}", taking it off the backlog`));
      Object.assign(kw, { status: KEYWORD_STATUS.SKIP, note: `Excluded topic "${term}" (exclude_terms)` });
    }
  }

  // Same reason as in improve.js: on a domain property the sibling subdomains
  // are in the same result set. Unfiltered, they take the row limit and the
  // candidates are queries for a different site — scored, then discarded.
  const rows = await querySearchAnalytics(config.gsc_property, { pageFilter: config.base_url || null });
  const minImpressions = config.min_impressions ?? 5;
  const candidates = rows.filter(
    r => r.position >= 8 && r.position <= 25 && r.impressions >= minImpressions && !doneKeywords.has(r.keyword)
  );

  if (rows.length > 0) {
    console.log(chalk.gray(`  GSC data (top ${rows.length} queries):`));
    rows.slice(0, 10).forEach(r =>
      console.log(chalk.gray(`    pos ${r.position.toFixed(1).padStart(5)}  impr ${String(r.impressions).padStart(4)}  "${r.keyword}"`))
    );
  }
  console.log(chalk.gray(`  ${candidates.length} GSC candidates (pos 8–25, impr >= ${minImpressions})`));

  // Greenfield invents keywords instead of reading demand, so it is opt-in
  // (`greenfield: true` in seo.config.yaml): topping up guaranteed duplicate
  // pages. An empty backlog is a valid result: the topic space is covered.
  let pageRows = null;
  if (candidates.length > 0) {
    pageRows = await fetchPageRows(config);
    await scoreAndSave({ candidates, config, data, existingSlugs, existingFiles, pageRows, cwd });
  }

  // Seasonal keywords have no GSC history yet, so the calendar supplies them. They run through the same
  // guards and scoring as any candidate, whatever `greenfield` says, and never re-score a known keyword.
  for (const season of activeSeasons(config.seasons)) {
    const fresh = season.keywords.filter(keyword => !data.keywords.some(k => k.keyword === keyword));
    if (fresh.length === 0) continue;
    console.log(chalk.gray(`  Season ${season.name} (${season.evergreen ? 'evergreen' : `peak ${season.peak}`}): ${fresh.length} new keyword(s)`));
    const candidates = fresh.map(keyword => ({ keyword, impressions: 0, position: 0, clicks: 0 }));
    pageRows ??= await fetchPageRows(config);
    await scoreAndSave({ candidates, config, data, existingSlugs, existingFiles, pageRows, cwd, source: 'season', season });
  }

  const cap = config.weekly_cap ?? 2;
  let ready = getPending(data, config.score_cutoff).length;
  if (ready < cap && config.greenfield) {
    // Start mode: Bing questions with demand come before invented keywords. The cannibalization
    // check needs GSC page rows and does not apply here; the token duplicate guard and covered_by do.
    const bingRows = bingCandidates(readBingQueries(config, cwd), config).filter(r => !doneKeywords.has(r.keyword));
    if (bingRows.length > 0) {
      console.log(chalk.gray(`  ${bingRows.length} Bing candidate(s) (pos 8–25, impr >= ${Math.max(5, minImpressions)})`));
      await scoreAndSave({ candidates: bingRows, config, data, existingSlugs, existingFiles, cwd, source: 'bing', maxScored: cap - ready });
      ready = getPending(data, config.score_cutoff).length;
    }
  }
  if (ready < cap) {
    if (config.greenfield) {
      console.log(chalk.yellow(`  Only ${ready} keyword(s) from GSC (cap ${cap}) — topping up via greenfield.`));
      await discoverGreenfield({ config, data, existingSlugs, existingFiles, cwd, catalog });
    } else {
      console.log(chalk.gray(`  Only ${ready} keyword(s) from GSC (cap ${cap}). Greenfield is off, so no keywords are invented to fill the gap.`));
    }
  }

  saveKeywords(data, cwd);
  const newCount = data.keywords.filter(k => k.status === KEYWORD_STATUS.PROPOSED).length;
  console.log(chalk.green(`  Discover done. ${newCount} keyword(s) proposed.`));

  return data;
}

// A slug is unavailable if another keyword already claims it in keywords.json,
// or if a landing page with that slug already exists on disk (a merged page).
// The latter guards against re-proposing a slug whose keywords.json entry was
// lost because its PR never merged.
function isSlugTaken(targetSlug, keyword, data, existingFiles = [], reservedSlugs = []) {
  if (!targetSlug) return false;
  if (existingFiles.includes(targetSlug) || reservedSlugs.includes(targetSlug)) return true;
  return data.keywords.some(k => k.target_slug === targetSlug && k.keyword !== keyword);
}

function buildKeywordEntry({ keyword, source, season, score, type, intent, target_slug, expected_entities, content_gaps, serp, stats, scoreCutoff }) {
  if (score < scoreCutoff) {
    return { keyword, status: KEYWORD_STATUS.SKIP, score, discovered_at: format(new Date()) };
  }
  const entry = {
    keyword,
    status: KEYWORD_STATUS.PROPOSED,
    score,
    source,
    type,
    intent,
    target_slug,
    expected_entities: expected_entities || [],
    content_gaps: content_gaps || [],
    serp: { people_also_ask: serp.people_also_ask, related_searches: serp.related_searches },
    discovered_at: format(new Date()),
  };
  if (serp.features) entry.serp_features = { ...serp.features, checked_at: format(new Date()) };
  if (season) entry.season = season.name;
  if (stats) entry[source === 'bing' ? 'bing' : 'gsc'] = stats;
  return entry;
}

// Page/query rows for the cannibalization guard. A failure here must not stop
// discovery: without the rows the guard finds no competitors and the run
// continues on the two older guards.
async function fetchPageRows(config) {
  try {
    return await queryPagePerformance(config.gsc_property, { pageFilter: config.base_url || null });
  } catch (e) {
    console.log(chalk.yellow(`  Cannibalization check skipped: ${e.message}`));
    return [];
  }
}

const isShopUrl = (url) => {
  try {
    const path = new URL(url).pathname;
    return path === '/shop' || path.startsWith('/shop/');
  } catch {
    return false;
  }
};

// Queries whose every GSC row sits on a /shop URL (page/query rows, keys [page, query]).
function shopOnlyQueries(pageRows) {
  const onShop = new Map();
  for (const { keys: [page, query] = [] } of pageRows) {
    if (!page || !query) continue;
    onShop.set(query, (onShop.get(query) ?? true) && isShopUrl(page));
  }
  return new Set([...onShop].filter(([, only]) => only).map(([query]) => query));
}

async function scoreAndSave({ candidates, config, data, existingSlugs, existingFiles = [], pageRows = [], cwd, source = 'gsc', season = null, maxScored = MAX_SCORED_PER_RUN }) {
  const existingTitles = getExistingTitles(config.landing_path, cwd);
  const knownKeywords = data.keywords.map(k => k.keyword).filter(Boolean);
  let scored = 0;
  // GSC returns rows clicks-descending, but this band (pos 8-25) is almost
  // clickless by definition — a page at position 20 with 400 impressions is a
  // stronger candidate than one with 3 clicks and 12 impressions. Rank by
  // impressions before the run's candidate budget cuts the list.
  const ranked = [...candidates].sort((a, b) => b.impressions - a.impressions);
  const shopQueries = config.overlays ? shopOnlyQueries(pageRows) : new Set();
  for (const row of ranked.slice(0, MAX_GSC_CANDIDATES)) {
    const existing = data.keywords.find(k => k.keyword === row.keyword);
    if (existing?.score != null) continue;

    // Queries that only product and category pages answer belong to the overlays, not to a new topic page.
    if (shopQueries.has(row.keyword)) {
      console.log(chalk.gray(`  Shop query: "${row.keyword}" is answered by a /shop page, skipping`));
      continue;
    }

    // A service the site does not offer, however much demand it has.
    const excluded = matchExcludedTerm(row.keyword, config.exclude_terms);
    if (excluded) {
      console.log(chalk.gray(`  Excluded topic: "${row.keyword}" names "${excluded}", skipping`));
      upsertKeyword(data, {
        keyword: row.keyword,
        status: KEYWORD_STATUS.SKIP,
        score: 0,
        note: `Excluded topic "${excluded}" (exclude_terms)`,
        discovered_at: format(new Date()),
      });
      continue;
    }

    // Word-order variants of something we already have or already proposed.
    const duplicate = findTokenSetDuplicate(row.keyword, [...knownKeywords, ...existingSlugs, ...existingFiles]);
    if (duplicate) {
      console.log(chalk.gray(`  Duplicate intent: "${row.keyword}" is a word-order variant of "${duplicate}", skipping`));
      upsertKeyword(data, {
        keyword: row.keyword,
        status: KEYWORD_STATUS.SKIP,
        score: 0,
        note: `Word-order variant of "${duplicate}"`,
        discovered_at: format(new Date()),
      });
      continue;
    }

    // Pages we already have on this exact query. Two or more of them means the
    // query is contested from the inside, and a new page joins that instead of
    // winning it. Checked before scoring so it costs no SerpAPI call and no
    // model call.
    const competitors = competingPages(row.keyword, pageRows, existingFiles);
    if (competitors.length >= 2) {
      console.log(chalk.gray(`  Cannibalized: "${row.keyword}" already has ${competitors.length} own pages ranking (${describeCompetitors(competitors)}), skipping`));
      upsertKeyword(data, {
        keyword: row.keyword,
        status: KEYWORD_STATUS.SKIP,
        score: 0,
        note: `Already contested by own pages: ${describeCompetitors(competitors)}`,
        discovered_at: format(new Date()),
      });
      continue;
    }

    let serpData = { top_titles: [], top_snippets: [], people_also_ask: [], related_searches: [] };
    try {
      serpData = await getSerp(row.keyword, { locale: config.locale, baseUrl: config.base_url });
    } catch (e) {
      rethrowIfBudget(e);
      console.log(chalk.yellow(`  SerpAPI skip (${row.keyword}): ${e.message}`));
    }

    const prompt = buildScorePrompt(row.keyword, row, config, existingSlugs, serpData, existingTitles, cwd, season);
    let result;
    try {
      result = await complete({ system: 'You are an SEO expert.', prompt, json: true, schema: SCORE_SCHEMA });
    } catch (e) {
      rethrowIfBudget(e);
      console.log(chalk.yellow(`  Score skip (${row.keyword}): ${e.message}`));
      continue;
    }

    // The model's own coverage verdict, for the cases token comparison cannot
    // decide (different words, same question).
    if (result.covered_by) {
      console.log(chalk.gray(`  Already covered by ${result.covered_by}: skipping "${row.keyword}"`));
      upsertKeyword(data, {
        keyword: row.keyword,
        status: KEYWORD_STATUS.SKIP,
        score: 0,
        note: `Intent already covered by ${result.covered_by}`,
        discovered_at: format(new Date()),
      });
      continue;
    }

    if (!isValidSlug(result.target_slug)) {
      console.log(chalk.yellow(`  Skipping invalid slug from Claude: ${JSON.stringify(result.target_slug)}`));
      continue;
    }

    if (isSlugTaken(result.target_slug, row.keyword, data, existingFiles, config.reserved_slugs)) {
      console.log(chalk.gray(`  Slug collision: ${result.target_slug} already taken, skipping ${row.keyword}`));
      continue;
    }

    upsertKeyword(data, buildKeywordEntry({
      keyword: row.keyword,
      source,
      season,
      score: result.score,
      type: result.type,
      intent: result.intent,
      target_slug: result.target_slug,
      expected_entities: result.expected_entities,
      content_gaps: result.content_gaps,
      serp: serpData,
      stats: season ? null : { impressions: row.impressions, position: row.position, clicks: row.clicks },
      scoreCutoff: config.score_cutoff,
    }));
    if (result.score >= config.score_cutoff) scored++;
    if (scored >= maxScored) break;
  }
}

async function discoverGreenfield({ config, data, existingSlugs, existingFiles = [], cwd, catalog = null }) {
  const existingLandings = getExistingTitles(config.landing_path, cwd);

  const prompt = fillTemplate(GREENFIELD_PROMPT, {
    clusters: (config.clusters || []).join(', '),
    existing_slugs: existingSlugs.join(', ') || 'none',
    existing_landings: existingLandings.join(', ') || 'none',
    locale: config.locale || 'de',
    catalog: formatCatalog(catalog),
    contract: pageRulesSection(config.page_contract, catalog),
    icp: icpBlock(config, cwd),
  });

  let suggestions;
  try {
    suggestions = await complete({
      system: 'You are an SEO expert.',
      prompt,
      json: true,
      schema: GREENFIELD_SCHEMA,
    });
  } catch (e) {
    rethrowIfBudget(e);
    console.log(chalk.red(`  Greenfield failed: ${e.message}`));
    return;
  }

  const keywords = Array.isArray(suggestions) ? suggestions : suggestions.keywords || [];
  console.log(chalk.gray(`  Greenfield: ${keywords.length} suggestions from Claude`));

  // Filtered before SerpAPI: a suggestion that is dropped as a slug collision or word-order variant
  // must not cost one of the month's searches. Accepted suggestions join the comparison lists, so two
  // variants in the same answer are caught too.
  const accepted = [];
  const knownKeywords = data.keywords.map(k => k.keyword).filter(Boolean);
  for (const kw of keywords) {
    if (!kw.keyword) continue;

    if (!isValidSlug(kw.target_slug)) {
      console.log(chalk.yellow(`  Skipping invalid slug from Claude: ${JSON.stringify(kw.target_slug)}`));
      continue;
    }

    const excluded = matchExcludedTerm(kw.keyword, config.exclude_terms) || matchExcludedTerm(kw.target_slug, config.exclude_terms);
    if (excluded) {
      console.log(chalk.gray(`  Excluded topic: "${kw.keyword}" names "${excluded}", skipping`));
      continue;
    }

    if (isSlugTaken(kw.target_slug, kw.keyword, data, existingFiles, config.reserved_slugs)
      || accepted.some(a => a.target_slug === kw.target_slug && a.keyword !== kw.keyword)) {
      console.log(chalk.gray(`  Slug collision: ${kw.target_slug} already taken, skipping ${kw.keyword}`));
      continue;
    }

    const duplicate = findTokenSetDuplicate(kw.keyword, [
      ...knownKeywords,
      ...accepted.map(a => a.keyword),
      ...existingSlugs,
      ...existingFiles,
    ]);
    if (duplicate) {
      console.log(chalk.gray(`  Duplicate intent: "${kw.keyword}" is a word-order variant of "${duplicate}", skipping`));
      continue;
    }
    accepted.push(kw);
  }

  const serpResults = await Promise.all(
    accepted.map(async (kw) => {
      try {
        return await getSerp(kw.keyword, { locale: config.locale, baseUrl: config.base_url });
      } catch (e) {
        rethrowIfBudget(e);
        console.log(chalk.yellow(`    SerpAPI skip (${kw.keyword}): ${e.message}`));
        return null;
      }
    })
  );

  for (let i = 0; i < accepted.length; i++) {
    const kw = accepted[i];
    const serpData = serpResults[i] || { top_titles: [], top_snippets: [], people_also_ask: [], related_searches: [] };
    console.log(chalk.gray(`    SerpAPI: ${serpData.people_also_ask.length} PAA, ${serpData.related_searches.length} related for "${kw.keyword}"`));

    upsertKeyword(data, buildKeywordEntry({
      keyword: kw.keyword,
      source: 'greenfield',
      score: kw.score ?? config.score_cutoff,
      type: kw.type,
      intent: kw.intent,
      target_slug: kw.target_slug,
      expected_entities: kw.expected_entities,
      content_gaps: kw.content_gaps,
      serp: serpData,
      scoreCutoff: config.score_cutoff,
    }));
  }
}

// Seeded keywords have no Search Console history. A dated season explains the low volume with the
// coming peak; an evergreen one must not, or the scorer reads year-round demand as still building.
function seasonHint(season) {
  if (!season) return '';
  if (season.evergreen) {
    return `\n\nEvergreen keyword (${season.name}), added by the site owner: there is no search data for this site yet. Demand does not depend on a date. Judge fit, intent and the SERP, not the missing numbers.`;
  }
  return `\n\nSeasonal keyword (${season.name}, peak ${season.peak}): there is no search data yet and the current volume is low because demand builds towards the peak. Judge fit and intent, not the missing numbers.`;
}

function buildScorePrompt(keyword, row, config, existingSlugs, serpData, existingTitles = [], cwd, season = null) {
  const vars = {
    keyword: String(keyword).replace(/[\r\n]+/g, ' ').slice(0, 200),
    impressions: row.impressions,
    position: row.position.toFixed(1),
    clicks: row.clicks,
    clusters: (config.clusters || []).join(', '),
    existing_slugs: existingSlugs.join(', ') || 'none',
    existing_landings: existingTitles.join('\n') || 'none',
    serp_titles: serpData.top_titles.join('\n') || 'n/a',
    serp_snippets: serpData.top_snippets.join('\n') || 'n/a',
    people_also_ask: serpData.people_also_ask.join('\n') || 'n/a',
    serp_features: serpData.features ? Object.entries(serpData.features).filter(([, on]) => on).map(([name]) => name).join(', ') || 'none' : 'n/a',
    locale: config.locale || 'de',
    gsc_guardrail: GSC_GUARDRAIL,
    icp: icpBlock(config, cwd),
    season: seasonHint(season),
  };
  return fillTemplate(SCORE_PROMPT, vars);
}

