import chalk from 'chalk';
import { parseFrontmatter } from '../lib/frontmatter.js';
import { SEO_THRESHOLDS, STRICT_THRESHOLDS } from '../lib/seo-thresholds.js';
import { findDuplicateBlocks } from '../lib/overlap.js';

const FABRICATED_PATTERNS = Object.freeze([
  /wir haben .{0,10}(kunden|paare|teams|nutzer|event)/i,
  /in den letzten .{0,5}jahren/i,
  /mehr als \d+ (kunden|paare|teams|nutzer)/i,
  /we (have )?helped .{0,20}customers/i,
  /over .{0,5}years of experience/i,
  // First-person consultant anecdotes / invented client stories
  /\b(in|aus) meiner praxis\b/i,
  /\bbaute ich\b/i,
  /\bein kunde (wollte|kam|bat|wünschte|fragte|brauchte)\b/i,
  /\bin (einem|meinem) (kunden|projekt)?projekt\b/i,
]);

// "für einen Kunden" is a client story unless its sentence is about the reader:
// a reader word and no first-person word anywhere in it.
const CLIENT_PHRASE = /\bfür einen (kunden|auftraggeber)\b/i;
const READER_WORD = /^(du|dir|dich|dein.*|euch|euer.*|eure.*)$/i;
const FIRST_PERSON_WORD = /^(ich|wir|uns|unser.*|mein.*|mir|mich)$/i;

// Recurring content slips the model reintroduces despite explicit prompt rules:
// anglicisms with established German equivalents, stale brand names, and outdated
// German tax thresholds. Surfaced as warnings (not gates) so they get caught in
// PR review. Extend as new slips recur (see seo-cli-content-review-patterns memory).
const CONTENT_DENYLIST = Object.freeze([
  { re: /\bedge[\s-]?cases?\b/i, msg: 'Anglicism "Edge Case(s)": use "Sonderfall/Randfall"' },
  { re: /\bcase stud(y|ies)\b/i, msg: 'Anglicism "Case Study/Studies": use "Fallstudie(n)"' },
  { re: /\blexoffice\b/i, msg: 'Stale brand "lexoffice": renamed to "Lexware Office" in 2024' },
  { re: /\b68\.?430\b/, msg: 'Stale 2025 tax value: 42% Grenzsteuersatz starts at 69.879 EUR in 2026, not 68.430' },
  { re: /\b11\.?604\b/, msg: 'Stale 2024 Grundfreibetrag 11.604: 2026 is ca. 12.348 EUR' },
  { re: /\b22\.?000\b.{0,20}\b50\.?000\b/, msg: 'Stale Kleinunternehmer thresholds 22.000/50.000: now 25.000/100.000' },
  {
    re: /(?:10[\s-]?jahren?|zehn jahren?)[\s\S]{0,120}?(?:auf\S{0,3}bewahr|archivier)|(?:auf\S{0,3}bewahr|archivier)[\s\S]{0,120}?(?:10[\s-]?jahren?|zehn jahren?)/i,
    msg: 'Stale Aufbewahrungsfrist "10 Jahre": Rechnungen/Buchungsbelege are 8 Jahre since 2025 (BEG IV)',
  },
  {
    re: /bruttoumsatz[\s\S]{0,400}?(?:kleinunternehmer|25\.000|100\.000)|(?:kleinunternehmer|25\.000|100\.000)[\s\S]{0,400}?bruttoumsatz/i,
    msg: 'Kleinunternehmer limits 25.000/100.000 EUR are net since 2025: write "Nettoumsatz", not "Bruttoumsatz"',
  },
  { re: /\breports?\b/i, msg: 'Anglicism "Report(s)": use "Berichte"' },
  { re: /\binsights?\b/i, msg: 'Anglicism "Insight(s)": use "Auswertungen"' },
]);

// Brands whose canonical casing the model often mangles. Warn on any occurrence
// that differs from the canonical form.
const BRAND_CASING = Object.freeze([
  'WordPress', 'JavaScript', 'TypeScript', 'GitHub', 'GitLab', 'PostgreSQL', 'macOS',
]);

// German words written with ae/oe/ue where the umlaut belongs. The model does
// this in headings more often than in prose, and it survived every prompt rule
// so far ("Nachtraege sauber regeln" shipped in W34).
//
// Two detectors, both deliberately narrow because a blanket ae/oe/ue rule would
// fire on Quelle, Steuer, aktuelle, Museum, Aerosol and hundreds more:
//
// 1. A closed list of forms that are unambiguous in German.
// 2. The page contradicting itself: the same word appears once transliterated
//    and once with the umlaut. That was exactly the W34 case, where the heading
//    read "Nachtraege" and the paragraph under it "Nachträge".
const TRANSLITERATED = Object.freeze([
  'fuer', 'ueber', 'koennen', 'koennte', 'muessen', 'muesste', 'waehrend', 'waehlen',
  'moeglich', 'moeglichkeit', 'groesse', 'groesser', 'natuerlich', 'zusaetzlich',
  'zusaetzliche', 'nachtraege', 'nachtraeglich', 'geschaeft', 'geschaeftlich',
  'hoehe', 'hoeher', 'loesung', 'loeschen', 'erhoehen', 'erhoehung', 'zaehlen',
  'regelmaessig', 'gemaess', 'massnahme', 'massnahmen', 'grundsaetzlich',
  'saemtliche', 'aehnlich', 'jaehrlich', 'taeglich', 'aendern',
  'unabhaengig', 'beruecksichtigen', 'verfuegbar', 'schliesslich', 'gaeste',
]);

const UMLAUT_BY_DIGRAPH = Object.freeze({ ae: 'ä', oe: 'ö', ue: 'ü' });

/** Restores umlauts in a transliterated word: "nachtraege" -> "nachträge". */
function restoreUmlauts(word) {
  return word.replace(/ae|oe|ue/g, m => UMLAUT_BY_DIGRAPH[m]);
}

/**
 * Transliterated umlauts in `text`. Returns the offending words, deduplicated.
 *
 * `skip` holds words that are legitimately spelled this way on this page, which
 * in practice means slugs: freelancer-webdesign-fuerth has to stay ASCII.
 */
export function findTransliteratedUmlauts(text, skip = new Set()) {
  const words = text.match(/\b[A-Za-zÄÖÜäöüß]+\b/g) || [];
  const present = new Set(words.map(w => w.toLowerCase()));
  // Keyed by lowercase so "fuer" and "FUER" count as one offender, valued with
  // the first spelling seen so the warning quotes what actually stands there.
  const hits = new Map();

  for (const word of words) {
    const lower = word.toLowerCase();
    if (skip.has(lower) || hits.has(lower) || !/ae|oe|ue/.test(lower)) continue;
    // Known form, or the page itself proves the umlaut spelling is meant.
    if (TRANSLITERATED.includes(lower) || present.has(restoreUmlauts(lower))) hits.set(lower, word);
  }
  return [...hits.values()];
}

// A number carrying a unit that makes it a checkable claim: percent or money.
const UNIT_NUMBER = /\d\s*(?:%|€|EUR\b|Euro\b)|(?:€|EUR\b)\s*\d/;
const HAS_LINK = /\]\([^)]+\)|https?:\/\//;

/** Sentences of `text` that state a percent or money figure, when `text` links nowhere. */
function unsourcedNumberSentences(text) {
  if (HAS_LINK.test(text)) return [];
  return text.split(/(?<=[.!?])\s+(?=[A-ZÄÖÜ])/).filter(sentence => UNIT_NUMBER.test(sentence));
}

// A statistical claim: a share or rate of a group ("70 Prozent der Gäste", "jeder dritte"), a
// ratio ("8 von 10") or a cited study. Google skipped events and topf-secret pages whose
// assessments named exactly these invented figures, so they need a source on every project.
// Advice and terms ("Puffer von 10 Prozent", "50 Prozent bei Start") are no statistic.
const STATISTIC = new RegExp([
  String.raw`\d\s*(?:%|Prozent\b)\s+(?:der|des|aller|deiner|eurer|ihrer|unserer|meiner|von)\b`,
  String.raw`\d\s*(?:%|percent\b)\s+of\b`,
  String.raw`\b\d+\s+von\s+\d+\b`,
  String.raw`\b\d+\s+(?:in|out of)\s+\d+\b`,
  String.raw`\bjede[rs]\s+(?:zweite|dritte|vierte|fünfte|zehnte)[rns]?\b`,
  String.raw`\b(?:one|every)\s+in\s+(?:two|three|four|five|ten)\b`,
  String.raw`\blaut\s+(?:einer\s+|der\s+|neuer\s+)?(?:Studie|Umfrage|Erhebung|Statistik|Untersuchung)\b`,
  String.raw`\b(?:Studien|Umfragen|Untersuchungen)\s+(?:zeigen|belegen|ergeben)\b`,
  String.raw`\baccording to (?:a |one |recent )?(?:study|survey|statistics)\b`,
  String.raw`\b(?:studies|surveys) (?:show|suggest|find)\b`,
].join('|'), 'i');

/** Sentences of `text` that state a statistic, when `text` links nowhere. */
export function unsourcedStatisticSentences(text) {
  if (HAS_LINK.test(text)) return [];
  return text.split(/(?<=[.!?])\s+(?=[A-ZÄÖÜ])/).filter(sentence => STATISTIC.test(sentence));
}

/** The client phrase of the first sentence that does not clearly speak about the reader, or null. */
function clientStoryPhrase(text) {
  for (const sentence of text.split(/(?<=[.!?])\s+|\n/)) {
    const match = sentence.match(CLIENT_PHRASE);
    if (!match) continue;
    const words = sentence.match(/\p{L}+/gu);
    const aboutReader = words.some(w => READER_WORD.test(w)) && !words.some(w => FIRST_PERSON_WORD.test(w));
    if (!aboutReader) return match[0];
  }
  return null;
}

/** Body paragraphs, tldr and FAQ answers: the text a figure can hide in. */
function figureParagraphs(parsed, body) {
  return [
    ...body.split(/\n\s*\n/),
    ...(parsed.tldr ? [String(parsed.tldr)] : []),
    ...(Array.isArray(parsed.faq) ? parsed.faq.map(f => String(f?.a ?? '')) : []),
  ];
}

/**
 * Strict-mode rules (`quality: strict`). Pure: the other pages' bodies come in
 * through `otherPages` ([{ slug, body }]), already without the page's own slug
 * and the pages being merged into it.
 */
function strictErrors({ parsed, body, otherPages }) {
  const errors = [];

  for (const hit of findDuplicateBlocks(body, otherPages)) {
    errors.push(`Duplicate block: ${(hit.share * 100).toFixed(0)}% of a paragraph repeats ${hit.slug} ("${hit.excerpt}...")`);
  }

  const faqCount = Array.isArray(parsed.faq) ? parsed.faq.length : 0;
  if (faqCount > STRICT_THRESHOLDS.faqMax) errors.push(`Too many FAQ entries (${faqCount}, max ${STRICT_THRESHOLDS.faqMax})`);

  const hasSources = Array.isArray(parsed.sources) && parsed.sources.length > 0;
  if (!hasSources) {
    for (const sentence of figureParagraphs(parsed, body).flatMap(unsourcedNumberSentences)) {
      errors.push(`Unsourced number: add a link or a sources: entry for "${sentence.replace(/\s+/g, ' ').slice(0, 80)}"`);
    }
  }

  return errors;
}

export function validate(markdown, keyword, opts = {}) {
  const errors = [];
  const warnings = [];
  const { counterpart = false, strict = false, otherPages = [], contract = null, catalog = null, existingPages = [], reservedSlugs = [] } = opts;

  const { parsed, body, matched, error } = parseFrontmatter(markdown);
  if (!matched) {
    errors.push('No YAML frontmatter found');
    return { ok: false, errors, warnings };
  }
  if (error) {
    errors.push(`Frontmatter YAML parse error: ${error.message}`);
    return { ok: false, errors, warnings };
  }

  // Required frontmatter fields
  const requiredFields = ['slug', 'meta_title', 'meta_description', 'hero', 'tldr', 'faq'];
  for (const field of contract?.require ?? []) {
    if (!requiredFields.includes(field)) requiredFields.push(field);
  }
  for (const field of requiredFields) {
    if (!(field in parsed)) errors.push(`Missing frontmatter field: ${field}`);
  }
  for (const field of contract?.forbid ?? []) {
    if (field in parsed) errors.push(`Forbidden frontmatter field (page contract): ${field}`);
  }
  if (reservedSlugs.includes(parsed.slug)) errors.push(`Slug "${parsed.slug}" is a reserved path of the site`);

  // meta_title length
  if (parsed.meta_title != null) {
    const len = String(parsed.meta_title).length;
    // The site appends its brand to every title, so the contract shortens both limits by that suffix.
    const suffixLen = contract?.meta_title_suffix?.length ?? 0;
    if (len < SEO_THRESHOLDS.metaTitle.shortWarn - suffixLen) warnings.push(`meta_title short (${len} chars, aim 50–60)`);
    const titleMax = SEO_THRESHOLDS.metaTitle.errorMax - suffixLen;
    if (len > titleMax) errors.push(`meta_title too long (${len} chars, max ${titleMax})`);
  }

  // meta_description length
  if (parsed.meta_description != null) {
    const len = String(parsed.meta_description).length;
    if (len < SEO_THRESHOLDS.metaDescription.shortWarn) warnings.push(`meta_description short (${len} chars, aim 140–160)`);
    if (len > SEO_THRESHOLDS.metaDescription.errorMax) errors.push(`meta_description too long (${len} chars, max 170)`);
  }

  // hero.headline exists and contains the keyword (all significant tokens, not
  // just the first word — a multi-word keyword must not pass on one shared token).
  // Keyword-presence is skipped for counterpart pages: they are a localized
  // adaptation and will not contain the source-locale keyword at all.
  const headline = parsed.hero?.headline;
  if (!headline) {
    errors.push('Missing hero.headline');
  } else if (!counterpart) {
    const missing = missingKeywordTokens(String(headline), keyword.keyword);
    if (missing.length) warnings.push(`hero.headline may not contain target keyword (missing: ${missing.join(', ')}): "${headline}"`);
  }

  // faq has entries
  const faqCount = Array.isArray(parsed.faq) ? parsed.faq.length : 0;
  if (faqCount < SEO_THRESHOLDS.faqMin) errors.push(`Too few FAQ entries (${faqCount}, min 3)`);

  // A service page (page_type: service) carries its substance in
  // steps/checklist/faq and states prices in prose, so the guide rules for
  // body length, tldr length and digit count below do not apply to it.
  const service = parsed.page_type === 'service';

  // Body word count — min 800 words (thin-content guard)
  const wordCount = body.split(/\s+/).filter(Boolean).length;
  if (service) {
    // no length rule
  } else if (contract?.body_words) {
    const [minWords, maxWords] = contract.body_words;
    if (wordCount < minWords) errors.push(`Body too short: ${wordCount} words (min ${minWords})`);
    if (wordCount > maxWords) errors.push(`Body too long: ${wordCount} words (max ${maxWords})`);
  } else {
    if (wordCount < SEO_THRESHOLDS.bodyWords.errorMin) errors.push(`Body too short: ${wordCount} words (min 800)`);
    if (wordCount > SEO_THRESHOLDS.bodyWords.longWarn) warnings.push(`Body very long: ${wordCount} words (aim 800–1200)`);
  }

  // No steps/FAQ/checklist sections in body (those belong in frontmatter)
  if (body.match(/^#{1,3}\s.*(FAQ|Häufige|Checklist|Schritt|Step)/im)) {
    warnings.push('Body contains structured sections (FAQ/Steps/Checklist) — these should be in frontmatter');
  }

  // Keyword presence, stuffing, and entity coverage all check for the source
  // keyword/entities in the body — meaningless for a counterpart page, which
  // deliberately does not contain the source-locale keyword.
  if (!counterpart) {
    // Keyword in body (all significant tokens)
    const missingInBody = missingKeywordTokens(body, keyword.keyword);
    if (missingInBody.length) {
      warnings.push(`Keyword "${keyword.keyword}" not fully present in body (missing: ${missingInBody.join(', ')})`);
    }

    // Stuffing check
    const keywordCount = (body.toLowerCase().match(new RegExp(escapeRegex(keyword.keyword.toLowerCase()), 'g')) || []).length;
    const density = wordCount > 0 ? keywordCount / wordCount : 0;
    if (density > 0.04) errors.push(`Keyword stuffing: ${(density * 100).toFixed(1)}% density (max 4%)`);

    // Entity coverage
    const entities = keyword.expected_entities || [];
    if (entities.length > 0) {
      const fullText = (JSON.stringify(parsed) + '\n' + body).toLowerCase();
      const missing = entities.filter(e => !fullText.includes(e.toLowerCase()));
      const coverage = (entities.length - missing.length) / entities.length;
      if (coverage < 0.6) {
        warnings.push(`Entity coverage ${(coverage * 100).toFixed(0)}% (aim 70%+). Missing: ${missing.join(', ')}`);
      }
    }
  }

  // tldr word count (40–60 words)
  if (parsed.tldr != null && !service) {
    const tldrWords = String(parsed.tldr).split(/\s+/).filter(Boolean).length;
    if (tldrWords < SEO_THRESHOLDS.tldrWords.errorMin) errors.push(`tldr too short: ${tldrWords} words (need ${SEO_THRESHOLDS.tldrWords.errorMin}-${SEO_THRESHOLDS.tldrWords.errorMax})`);
    if (tldrWords > SEO_THRESHOLDS.tldrWords.errorMax) errors.push(`tldr too long: ${tldrWords} words (need ${SEO_THRESHOLDS.tldrWords.errorMin}-${SEO_THRESHOLDS.tldrWords.errorMax})`);
  }

  // Information density: >= 5 digits in body. Not under strict: padding a page
  // with numbers is what produced unsourced figures in the first place.
  const digitCount = (body.match(/\d/g) || []).length;
  if (!strict && !service && digitCount < 5) errors.push(`Too few digits in body: ${digitCount} (min 5 — include concrete numbers)`);

  if (strict) errors.push(...strictErrors({ parsed, body, otherPages }));

  // Every project: a statistic needs a link in its paragraph or a `sources:` entry. Strict
  // already reports the percent sentences as "Unsourced number", so those are not repeated.
  if (!(Array.isArray(parsed.sources) && parsed.sources.length > 0)) {
    for (const sentence of figureParagraphs(parsed, body).flatMap(unsourcedStatisticSentences)) {
      if (strict && UNIT_NUMBER.test(sentence)) continue;
      errors.push(`Unsourced statistic: add a source link or a sources: entry, or say it without the figure: "${sentence.replace(/\s+/g, ' ').slice(0, 80)}"`);
    }
  }

  errors.push(...tonalityErrors(markdown));

  // No fabricated claims
  for (const pattern of FABRICATED_PATTERNS) {
    if (pattern.test(body)) {
      errors.push(`Fabricated claim detected: "${body.match(pattern)?.[0]}"`);
    }
  }
  const clientStory = clientStoryPhrase(body);
  if (clientStory) errors.push(`Fabricated claim detected: "${clientStory}"`);

  // Recurring content slips (anglicisms, stale brands/facts). Scan frontmatter +
  // body so issues inside FAQ/meta fields are caught too. Strip URLs, relative
  // link targets, and slug tokens first so lowercase brand names inside links
  // or internal-link slugs (e.g. .../cm-wordpress, /wordpress-website-erstellen-lassen,
  // a related_pages slug entry) don't trip the casing/denylist checks.
  const fullScan = (JSON.stringify(parsed) + '\n' + body)
    .replace(/https?:\/\/\S+/g, '')
    .replace(/\]\(\/[^)]*\)/g, '')
    .replace(/\b[a-z0-9]+(?:-[a-z0-9]+){2,}\b/g, '');

  // CONTENT_DENYLIST is German-specific (anglicisms, German tax/legal facts) and
  // would false-positive on an entire English counterpart page — skip it there.
  if (!counterpart) {
    for (const { re, msg } of CONTENT_DENYLIST) {
      const m = fullScan.match(re);
      if (m) warnings.push(`${msg} (found "${m[0].trim()}")`);
    }
  }

  // Umlauts written as ae/oe/ue. German-only, so not on a counterpart page.
  if (!counterpart) {
    const slugWords = new Set(
      (JSON.stringify(parsed).match(/[a-z0-9]+(?:-[a-z0-9]+)+/g) || [])
        .flatMap(slug => slug.split('-'))
    );
    const transliterated = findTransliteratedUmlauts(fullScan, slugWords);
    if (transliterated.length) {
      warnings.push(`Umlauts written as ae/oe/ue: ${transliterated.map(w => `"${w}"`).join(', ')}`);
    }
  }

  // Brand casing: flag any non-canonical spelling of a known brand
  for (const canonical of BRAND_CASING) {
    const found = fullScan.match(new RegExp(`\\b${escapeRegex(canonical)}\\b`, 'gi')) || [];
    const wrong = found.find(f => f !== canonical);
    if (wrong) warnings.push(`Brand casing: write "${canonical}", not "${wrong}"`);
  }

  // Weak citations: markdown links to bare homepages used as evidence
  const homepageCites = body.match(/\]\(https?:\/\/[^/)]+\/?\)/g) || [];
  for (const cite of homepageCites) {
    warnings.push(`Homepage-only citation (link deep or drop it): ${cite}`);
  }

  if (contract) errors.push(...checkContract({ contract, parsed, body, catalog, existingPages }));

  const ok = errors.length === 0;

  if (!ok) {
    console.log(chalk.red('  Validation failed:'));
    errors.forEach(e => console.log(chalk.red(`    ✗ ${e}`)));
  }
  warnings.forEach(w => console.log(chalk.yellow(`    ⚠ ${w}`)));
  if (ok) console.log(chalk.green(`  Validation passed (${wordCount} body words, ${faqCount} FAQ, ${warnings.length} warnings)`));

  return { ok, errors, warnings };
}

/** Em-dash, double-hyphen separator and emoji in `text`. Shared by pages and overlays. */
export function tonalityErrors(text) {
  const errors = [];
  if (text.includes('—')) errors.push('Em-dash (—) found — use comma, colon or period');
  if (/(?<![-])\s--\s(?![-])/.test(text)) errors.push('Double-hyphen separator found — use em-dash alternative');
  if (/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(text)) errors.push('Emoji found — remove all emoji');
  return errors;
}

/** Error for the named text fields (`{ name: text }`) that contain uppercase letters. */
export function lowercaseErrors(texts) {
  const upper = Object.entries(texts).filter(([, v]) => typeof v === 'string' && /[A-ZÄÖÜ]/.test(v)).map(([k]) => k);
  return upper.length ? [`Uppercase letters (page contract is lowercase): ${upper.join(', ')}`] : [];
}

const normalizeFact = (text) => String(text).toLowerCase().replace(/\s+/g, ' ');

// The catalog as people write it: the shipping price in its common spellings (5,99 €, 5.99 euro),
// the delivery text, every product's material and sizes. Not JSON, where a price is 599.
function catalogFactText(catalog) {
  if (!catalog) return '';
  const euros = (catalog.shipping.cents / 100).toFixed(2);
  const prices = [euros, euros.replace('.', ',')].flatMap(n => ['€', 'eur', 'euro'].flatMap(u => [`${n} ${u}`, `${n}${u}`]));
  const facts = [...prices, catalog.shipping.delivery, ...catalog.products.flatMap(p => [p.material, ...p.sizes])];
  return normalizeFact(facts.filter(Boolean).join('\n'));
}

// One error per pattern, listing the distinct matches `isBad` rejects. An invalid pattern is an error, not a crash.
function patternErrors(text, patterns, { name, isBad, message }) {
  const errors = [];
  for (const pattern of patterns) {
    let re;
    try {
      re = new RegExp(pattern, 'gi');
    } catch {
      errors.push(`Invalid ${name} pattern: ${pattern}`);
      continue;
    }
    const bad = [...new Set([...text.matchAll(re)].map(m => m[0].trim()).filter(isBad))];
    if (bad.length) errors.push(`${message}: ${bad.map(m => `"${m}"`).join(', ')}`);
  }
  return errors;
}

/**
 * Matches of the fact denylist in `text` that the catalog does not state (see
 * `catalogFactText`). One error per pattern.
 */
export function unbackedClaimErrors(text, patterns, catalog) {
  const catalogText = catalogFactText(catalog);
  return patternErrors(text, patterns, {
    name: 'facts_denylist',
    isBad: m => !catalogText.includes(normalizeFact(m)),
    message: 'Claim not backed by the catalog',
  });
}

/**
 * Matches of the forbidden claims in `text`: phrases the project never allows,
 * with no catalog to back them (positioning rules, product claims the product
 * cannot keep). One error per pattern.
 */
export function forbiddenClaimErrors(text, patterns) {
  return patternErrors(text, patterns, { name: 'forbidden_claims', isBad: () => true, message: 'Forbidden claim (page contract)' });
}

/**
 * Page-contract rules that need the catalog or the other pages: product list
 * (count, existence, overlap), lowercase, fact denylist. Returns error strings.
 */
function checkContract({ contract, parsed, body, catalog, existingPages }) {
  const errors = [];

  if (contract.products && 'products' in parsed) {
    const { min = 1, max = Infinity, max_overlap: maxOverlap } = contract.products;
    if (!Array.isArray(parsed.products) || !parsed.products.every(p => typeof p === 'string')) {
      errors.push('products must be a list of catalog product slugs');
    } else {
      const products = [...new Set(parsed.products)];
      if (products.length < min) errors.push(`Too few products: ${products.length} (min ${min})`);
      if (products.length > max) errors.push(`Too many products: ${products.length} (max ${max})`);
      if (catalog) {
        const known = new Set(catalog.products.map(p => p.slug));
        const unknown = products.filter(p => !known.has(p));
        if (unknown.length) errors.push(`Products not in the catalog: ${unknown.join(', ')}`);
      }
      if (maxOverlap != null && products.length) {
        for (const page of existingPages) {
          if (page.slug === parsed.slug || !Array.isArray(page.products)) continue;
          const shared = products.filter(p => page.products.includes(p)).length;
          if (shared / products.length > maxOverlap) {
            errors.push(`Product overlap with "${page.slug}": ${shared} of ${products.length} products (max ${Math.round(maxOverlap * 100)} percent)`);
          }
        }
      }
    }
  }

  if (contract.lowercase) {
    const faq = Array.isArray(parsed.faq) ? parsed.faq : [];
    const texts = {
      meta_title: parsed.meta_title,
      meta_description: parsed.meta_description,
      tldr: parsed.tldr,
      ...Object.fromEntries(Object.entries(parsed.hero ?? {}).filter(([, v]) => typeof v === 'string').map(([k, v]) => [`hero.${k}`, v])),
      ...Object.fromEntries(faq.flatMap((f, i) => [[`faq[${i}].q`, f?.q], [`faq[${i}].a`, f?.a]])),
      ...Object.fromEntries((body.match(/^#{1,6}\s.*$/gm) || []).map((h, i) => [`heading ${i + 1}`, h])),
    };
    errors.push(...lowercaseErrors(texts));
  }

  if (contract.facts_denylist?.length) {
    errors.push(...unbackedClaimErrors(JSON.stringify(parsed) + '\n' + body, contract.facts_denylist, catalog));
  }

  if (contract.forbidden_claims?.length) {
    errors.push(...forbiddenClaimErrors(JSON.stringify(parsed) + '\n' + body, contract.forbidden_claims));
  }

  return errors;
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Lowercases and folds a string for keyword matching. Possessive apostrophes
// (straight or typographic, "'s" and trailing "s'") are dropped so "New Year's"
// matches the keyword "new years" instead of tempting an editor to strip the
// apostrophe from real copy. Umlauts fold to their digraphs so the ASCII keyword
// "web design fuerth" matches the copy "Fürth" and the other way round. This is
// matching only; the transliteration-error check above stays untouched.
function normalizeForMatch(str) {
  return String(str).toLowerCase()
    .replace(/(\w)['\u2019]s\b/g, '$1s').replace(/s['\u2019](?=\W|$)/g, 's')
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss');
}

// Tokens of `keyword` (lowercased) not present in `text`. Considers tokens of
// 4+ chars to skip short stop-words; falls back to all tokens when none qualify.
function missingKeywordTokens(text, keyword) {
  const tokens = normalizeForMatch(keyword).split(/\s+/).filter(Boolean);
  const significant = tokens.filter(t => t.length >= 4);
  const check = significant.length ? significant : tokens;
  const haystack = normalizeForMatch(text);
  return check.filter(t => !haystack.includes(t));
}
