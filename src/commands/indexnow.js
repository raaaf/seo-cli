import chalk from 'chalk';
import { loadConfig, defaultLocale, requireKeys } from '../lib/config.js';
import { fetchSitemapUrls, submitIndexNow } from '../lib/indexnow.js';

export async function indexnowCommand() {
  const cwd = process.cwd();
  const config = loadConfig(cwd);

  requireKeys(config, 'indexnow', ['base_url', 'indexnow_key']);

  const urls = await fetchSitemapUrls(config.base_url, fetch, defaultLocale(config));
  if (urls.length === 0) {
    console.log(chalk.yellow('indexnow: sitemap has no URLs'));
    process.exit(1);
  }

  const host = new URL(config.base_url).host;
  console.log(chalk.blue(`Submitting ${urls.length} URL(s) to IndexNow for ${host} ...`));

  try {
    const { status } = await submitIndexNow({ baseUrl: config.base_url, key: config.indexnow_key, urls });
    console.log(chalk.green(`IndexNow accepted (${status}).`));
  } catch (e) {
    console.error(chalk.red(`IndexNow submit failed: ${e.message}`));
    process.exit(1);
  }
}
