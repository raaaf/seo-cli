import { readFileSync, existsSync } from 'fs';
import { execFileSync } from 'child_process';
import { basename, dirname, join } from 'path';
import chalk from 'chalk';
import { loadKeywords } from '../lib/keywords.js';
import { validate } from '../steps/validate.js';
import { parseFrontmatter } from '../lib/frontmatter.js';
import { loadConfig, isStrict, defaultLocale, CONFIG_FILE } from '../lib/config.js';
import { strictValidateOpts } from '../lib/landings.js';
import { loadCatalog, contractOptions } from '../lib/catalog.js';
import { loadRecipeCatalog } from '../lib/recipe-catalog.js';
import { overlayKeyOfFile, parseOverlay, validateOverlay } from '../steps/overlay.js';

function slugFromPath(filePath) {
  return basename(filePath).replace(/\.md$/i, '');
}

// Recover the target keyword for a page so validate() can run its keyword-aware checks.
// Falls back to the slug words when the keyword entry is missing — the hard gate checks
// (frontmatter, lengths, fabricated claims, em-dash, emoji, digits) do not depend on it.
function keywordFor(slug, keywordsData, frontmatter) {
  const entry = keywordsData.keywords.find(k => k.target_slug === slug)
    || keywordsData.keywords.find(k => k.target_slug === frontmatter?.slug);
  if (entry) {
    return { keyword: entry.keyword, expected_entities: entry.expected_entities || [] };
  }
  return { keyword: slug.replace(/-/g, ' '), expected_entities: [] };
}

// `quality: strict` in the project's config, or --strict. A project without a config file is standard.
export function wantsStrict(cwd, flag) {
  if (flag) return true;
  try {
    return isStrict(loadConfig(cwd));
  } catch {
    return false;
  }
}

// The file's content at a git ref, or null when it does not exist there (a new page).
function readAtRef(cwd, ref, file) {
  try {
    return execFileSync('git', ['show', `${ref}:./${file}`], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
}

export async function checkCommand(files, opts = {}) {
  const cwd = process.cwd();
  const strict = wantsStrict(cwd, opts.strict);
  const keywordsData = loadKeywords(cwd);

  const targets = (files && files.length)
    ? files
    : [];

  if (targets.length === 0) {
    console.error(chalk.red('seo check: no markdown files given. Pass the PR\'s changed .md files as arguments.'));
    process.exit(2);
  }

  // Projects with a page contract or overlays keep their rules in seo.config.yaml; others have no config here.
  const config = existsSync(join(cwd, CONFIG_FILE)) ? loadConfig(cwd) : null;
  let catalog = null;
  if (config?.catalog_url) {
    try {
      catalog = await loadCatalog(config);
    } catch (e) {
      console.error(chalk.red(`seo check: ${e.message}`));
      process.exit(1);
    }
  }
  // Recipe overlays are checked against the published recipe they describe.
  let recipes = null;
  if (config?.recipe_catalog_url) {
    try {
      recipes = await loadRecipeCatalog(config);
    } catch (e) {
      console.error(chalk.red(`seo check: ${e.message}`));
      process.exit(1);
    }
  }
  const validateOpts = config ? contractOptions(config, catalog, cwd, defaultLocale(config)) : {};

  // Validates one page's markdown. Shared by the PR version and the baseline version of a file.
  const checkMarkdown = (file, markdown, { quiet = false } = {}) => {
    if (quiet) {
      // The baseline pass only feeds the comparison: keep its output out of the log.
      const orig = console.log;
      console.log = () => {};
      try {
        return checkMarkdown(file, markdown);
      } finally {
        console.log = orig;
      }
    }
    const log = (...a) => console.log(...a);
    const abs = join(cwd, file);
    const overlay = config?.overlays ? overlayKeyOfFile(config, file) : null;
    if (overlay) {
      log(chalk.bold(`\nChecking ${file} (overlay ${overlay})`));
      const { fields, error } = parseOverlay(markdown);
      const res = error
        ? { errors: [error], warnings: [] }
        : validateOverlay(fields, { key: overlay, contract: config.page_contract, catalog, recipes });
      res.errors.forEach(e => log(chalk.red(`    ✗ ${e}`)));
      res.warnings.forEach(w => log(chalk.yellow(`    ⚠ ${w}`)));
      return res;
    }
    const slug = slugFromPath(file);
    const { parsed } = parseFrontmatter(markdown);
    const keyword = keywordFor(slug, keywordsData, parsed);
    log(chalk.bold(`\nChecking ${file} (keyword: "${keyword.keyword}")`));
    const { errors, warnings } = validate(markdown, keyword, { ...strictValidateOpts({}, dirname(abs), [slug], strict), ...validateOpts });
    return { errors, warnings };
  };

  const results = [];
  for (const file of targets) {
    const abs = join(cwd, file);
    if (!existsSync(abs)) {
      results.push({ file, errors: [`File not found: ${file}`], warnings: [] });
      continue;
    }
    const markdown = readFileSync(abs, 'utf8');
    let { errors, warnings } = checkMarkdown(file, markdown);
    errors = [...errors];
    warnings = [...warnings];
    // --baseline <ref>: an error the page already had on <ref> was not introduced by this PR
    // (a seo PR touches older pages to add related_pages). It is reported, but does not block.
    if (opts.baseline && errors.length) {
      const before = readAtRef(cwd, opts.baseline, file);
      if (before !== null) {
        const old = new Set(checkMarkdown(file, before, { quiet: true }).errors);
        const kept = [];
        for (const e of errors) {
          if (old.has(e)) {
            warnings.push(`Pre-existing on ${opts.baseline}: ${e}`);
            console.log(chalk.yellow(`    ⚠ not blocking, already on ${opts.baseline}: ${e}`));
          } else {
            kept.push(e);
          }
        }
        errors = kept;
      }
    }
    results.push({ file, ok: errors.length === 0, errors, warnings });
  }

  const failed = results.filter(r => (r.errors || []).length > 0);
  const report = {
    ok: failed.length === 0,
    checked: results.length,
    failed: failed.length,
    pages: results.map(r => ({ file: r.file, errors: r.errors || [], warnings: r.warnings || [] })),
  };

  // Machine-readable line for CI to parse (prefixed for easy grep)
  console.log('\nSEO_CHECK_JSON=' + JSON.stringify(report));

  if (!report.ok) {
    console.log(chalk.red(`\nseo check FAILED: ${failed.length}/${results.length} page(s) have errors`));
    process.exit(1);
  }
  console.log(chalk.green(`\nseo check PASSED: ${results.length} page(s) clean`));
}
