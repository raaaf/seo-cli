import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import * as yaml from 'js-yaml';
import chalk from 'chalk';
import inquirer from 'inquirer';
import { saveConfig, DEFAULTS } from '../lib/config.js';
import { detectProject } from '../lib/detect.js';
import { analyzeSite } from '../lib/analyze-site.js';
import { generateStyleDoc } from '../lib/generate-style-doc.js';

export async function initCommand() {
  const cwd = process.cwd();
  const configPath = join(cwd, 'seo.config.yaml');

  let existing = {};
  if (existsSync(configPath)) {
    // The file as written, not loadConfig(): saving must not add defaults or normalise values.
    existing = yaml.load(readFileSync(configPath, 'utf8')) || {};
    console.log(chalk.gray('Found existing seo.config.yaml — updating.\n'));
  }

  // `locales` may be hand-written as a string or left empty. Normalised before anything costs money.
  const currentLocales = [existing.locales].flat().filter(Boolean);
  if (!currentLocales.length && existing.locale) currentLocales.push(existing.locale);

  // Step 1: detect from filesystem
  const detected = detectProject(cwd);

  // Step 2: ask only for URL + repo (minimum needed to start)
  const bootstrap = await inquirer.prompt([
    {
      type: 'input',
      name: 'repo',
      message: 'GitHub Repo (owner/name):',
      default: existing.repo || detected.repo || '',
      validate: v => v.includes('/') || 'Format: owner/name',
    },
    {
      type: 'input',
      name: 'gsc_property',
      message: 'Website URL (as in Google Search Console):',
      default: existing.gsc_property || detected.gsc_property || '',
      validate: v => v.startsWith('http') || 'Must start with http(s)://',
    },
  ]);

  // Step 3: Claude reads the site and extracts everything
  let siteData = {};
  process.stdout.write(chalk.blue(`\nAnalysing ${bootstrap.gsc_property}...`));
  try {
    siteData = await analyzeSite(bootstrap.gsc_property);
    process.stdout.write(chalk.green(' done.\n\n'));
    console.log(chalk.gray(`  Topic:    ${siteData.topic}`));
    console.log(chalk.gray(`  Clusters: ${(siteData.clusters || []).join(', ')}`));
    console.log(chalk.gray(`  CTA:      ${siteData.primary_cta}`));
    console.log(chalk.gray(`  Locale:   ${siteData.locale}`));
    console.log('');

    const styleDocPath = existing.style_doc || detected.style_doc || 'docs/writing-style.md';
    process.stdout.write(chalk.blue(`  Analysing writing style...`));
    try {
      const written = await generateStyleDoc(bootstrap.gsc_property, styleDocPath, cwd);
      detected.style_doc = styleDocPath;
      process.stdout.write(chalk.green(written === null ? ` kept the existing ${styleDocPath}\n\n` : ` saved to ${styleDocPath}\n\n`));
    } catch (e) {
      process.stdout.write(chalk.yellow(` skipped (${e.message})\n\n`));
    }
  } catch (e) {
    process.stdout.write(chalk.yellow(` failed (${e.message})\n\n`));
  }

  // Step 4: only confirm/override what Claude extracted + landing path
  const localeChoices = [
    { name: 'German only', value: ['de'] },
    { name: 'English only', value: ['en'] },
    { name: 'German + English (both in one run)', value: ['de', 'en'] },
  ];
  // A list prompt matches its default by identity, so the current value must be one of the choices' own.
  let localeChoice = localeChoices.find(c => JSON.stringify(c.value) === JSON.stringify(currentLocales));
  if (currentLocales.length && !localeChoice) {
    localeChoice = { name: `Keep current (${currentLocales.join(', ')})`, value: currentLocales };
    localeChoices.push(localeChoice);
  }

  const capChoices = [
    { name: '1 — slow, maximum control', value: 1 },
    { name: '2 — good rhythm (recommended)', value: 2 },
    { name: '4 — aggressive', value: 4 },
  ];
  if (existing.weekly_cap != null && !capChoices.some(c => c.value === existing.weekly_cap)) {
    capChoices.push({ name: `Keep current (${existing.weekly_cap})`, value: existing.weekly_cap });
  }

  const answers = await inquirer.prompt([
    {
      type: 'input',
      name: 'landing_path',
      message: 'Where should generated pages be saved?',
      default: existing.landing_path || detected.landing_path || 'resources/landing/de/',
      validate: v => {
        if (!v || v.startsWith('/') || v.includes('..')) {
          return 'Use a relative path that stays inside the project (e.g. resources/landing/de/)';
        }
        return true;
      },
    },
    {
      type: 'list',
      name: 'weekly_cap',
      message: 'How many new pages per week?',
      choices: capChoices,
      default: existing.weekly_cap ?? 2,
    },
    {
      type: 'list',
      name: 'locales',
      message: 'Which language(s) should pages be generated in?',
      choices: localeChoices,
      default: localeChoice?.value ?? localeChoices[0].value,
    },
    {
      type: 'confirm',
      name: 'confirm_analysis',
      message: `Does the analysis look right?`,
      default: true,
      when: () => !!siteData.topic,
    },
  ]);

  // Allow manual correction if analysis was wrong
  let finalSiteData = siteData;
  let corrected = {};
  if (answers.confirm_analysis === false) {
    // Pressing enter keeps what the file already says; the analysis only fills gaps.
    const clusters = existing.clusters?.length ? existing.clusters : siteData.clusters || [];
    const primaryCta = existing.primary_cta || siteData.primary_cta || 'trial_signup';
    const ctaChoices = [
      { name: 'Sign up for free', value: 'trial_signup' },
      { name: 'Book a demo', value: 'book_demo' },
      { name: 'Get in touch', value: 'contact' },
      { name: 'Download the app', value: 'download_app' },
      { name: 'Learn more / newsletter', value: 'learn_more' },
    ];
    if (!ctaChoices.some(c => c.value === primaryCta)) {
      ctaChoices.push({ name: `Keep current (${primaryCta})`, value: primaryCta });
    }
    const correction = await inquirer.prompt([
      {
        type: 'input',
        name: 'topic',
        message: 'What does this website do and for whom?',
        default: existing.topic || siteData.topic || '',
      },
      {
        type: 'input',
        name: 'clusters',
        message: 'Topic clusters (comma-separated):',
        default: clusters.join(', '),
      },
      {
        type: 'list',
        name: 'primary_cta',
        message: 'What should visitors do?',
        choices: ctaChoices,
        default: primaryCta,
      },
    ]);
    corrected = {
      topic: correction.topic,
      clusters: correction.clusters.split(',').map(s => s.trim()).filter(Boolean),
      primary_cta: correction.primary_cta,
    };
    finalSiteData = { ...siteData, ...corrected };
  }

  // What init works out on its own; it only fills keys the existing file does not have.
  const derived = {
    project: bootstrap.repo.split('/')[1],
    base_url: bootstrap.gsc_property.replace(/\/$/, ''),
    site_name: finalSiteData.topic?.split(' ').slice(0, 3).join(' ') || bootstrap.repo.split('/')[1],
    primary_cta: finalSiteData.primary_cta || detected.primary_cta || DEFAULTS.primary_cta,
    style_doc: detected.style_doc || null,
    score_cutoff: DEFAULTS.score_cutoff,
    clusters: finalSiteData.clusters || detected.clusters || [],
    topic: finalSiteData.topic || '',
  };
  // An earlier init whose analysis failed left these empty: an empty value must not override this one's.
  const empty = (v) => v == null || v === '' || (Array.isArray(v) && v.length === 0);
  const kept = Object.fromEntries(Object.entries(existing).filter(([key, v]) => !(key in derived && empty(v))));
  const config = {
    ...derived,
    ...kept,
    // A moved site takes its base_url along.
    ...(existing.gsc_property && existing.gsc_property !== bootstrap.gsc_property ? { base_url: derived.base_url } : {}),
    ...corrected,
    repo: bootstrap.repo,
    gsc_property: bootstrap.gsc_property,
    landing_path: answers.landing_path,
    weekly_cap: answers.weekly_cap,
    locales: answers.locales,
    locale: answers.locales[0],
  };

  saveConfig(config, cwd);
  console.log(chalk.green('\nConfig saved to seo.config.yaml'));
  console.log(chalk.gray('\nNext:'));
  console.log(chalk.white('  seo run --dry-run'));
}
