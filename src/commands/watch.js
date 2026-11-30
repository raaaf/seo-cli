import chalk from 'chalk';
import { loadConfig } from '../lib/config.js';
import { commitState } from '../lib/state.js';
import { writeReport } from '../lib/runlog.js';
import { INDEX_STATUS_FILE } from '../lib/index-status.js';
import { INDEX_HISTORY_FILE } from '../lib/index-history.js';
import { CHANGES_FILE } from '../lib/changes.js';
import { PAGE_HISTORY_FILE } from '../lib/page-history.js';
import { ALERTS_FILE, formatAlertDetail } from '../lib/watch.js';
import { watch } from '../steps/watch.js';

/**
 * `seo watch`: the daily check without an LLM. `--commit` pushes only its own
 * files (alerts and index snapshot), and only when they changed. `--report`
 * writes the result for the workflow's notify step. It writes no run log: the
 * history belongs to the runs that do work.
 */
export async function watchCommand(opts = {}) {
  const cwd = process.cwd();
  const config = loadConfig(cwd);

  for (const key of ['gsc_property', 'base_url']) {
    if (!config[key]) {
      console.error(chalk.red(`watch: ${key} missing in seo.config.yaml`));
      process.exit(1);
    }
  }
  if (opts.commit && !config.repo) {
    console.error(chalk.red('watch: repo missing in seo.config.yaml, cannot commit'));
    process.exit(1);
  }

  const dryRun = opts.dryRun ?? false;
  const report = await watch({ config, cwd, dryRun });
  report.warnings.forEach(w => console.log(chalk.yellow(`  ${w}`)));
  report.alerts.opened.forEach(a => console.log(chalk.red(`  ALERT ${a.id}: ${formatAlertDetail(a.detail)}`)));
  // `updated` holds diagnosed index alerts and aggregated alerts whose detail changed; only the former have a diagnosis.
  report.alerts.updated.forEach(a => console.log(chalk.yellow(a.diagnosis
    ? `  diagnosis changed ${a.id}: ${a.diagnosis.cause} (${a.diagnosis.codes.join(', ') || 'no findings'})`
    : `  changed ${a.id}: ${formatAlertDetail(a.detail)}`)));
  if (report.alerts.resubmitted.length) console.log(chalk.green(`  resubmitted for ${report.alerts.resubmitted.length} clean alert(s).`));
  report.alerts.resolved.forEach(a => console.log(chalk.green(`  resolved ${a.id}${a.reason ? ` (${a.reason})` : ''}`)));
  report.errors.forEach(e => console.log(chalk.red(`  ${e}`)));
  console.log(`  watch: ${report.status}, ${report.open_alerts.length} open alert(s).`);

  if (opts.commit && !dryRun) {
    try {
      const committed = await commitState({ cwd, repo: config.repo, reason: 'watch', files: [ALERTS_FILE, INDEX_STATUS_FILE, INDEX_HISTORY_FILE, CHANGES_FILE, PAGE_HISTORY_FILE] });
      console.log(chalk.green(`  state committed to the default branch: ${committed.length ? committed.join(', ') : 'nothing changed'}.`));
    } catch (e) {
      report.warnings.push(`State commit failed: ${e.message}`);
      console.error(chalk.red(`  watch commit failed (non-fatal): ${e.message}`));
    }
  }
  if (opts.report) writeReport(opts.report, report);
  // Only now: the state and the report are out, the failed run still shows up in the workflow.
  if (report.status === 'failed') process.exitCode = 1;
}
