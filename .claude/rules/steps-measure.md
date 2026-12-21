---
paths:
  - "src/steps/measure.js"
  - "src/steps/revert.js"
  - "src/steps/track.js"
  - "src/lib/measure.js"
  - "src/lib/changes.js"
  - "test/measure.test.js"
  - "test/measure-step.test.js"
  - "test/changes.test.js"
  - "test/revert.test.js"
  - "test/track.test.js"
  - "test/eval/measure-backtest.mjs"
---
# measure, revert, track

- **measure** (`src/steps/measure.js`, pure rules in `src/lib/measure.js`, ledger in `src/lib/changes.js`): runs right after the reconcile.
- `reconcileState` adds a `seo/changes.json` entry per merged PR (only with a real `mergedAt`; a separate backfill pass covers PRs merged in the last 90 days (by merge date) without an entry and retries unreadable ones; PRs that were read but never qualify, no real merge date or older, go to `skipped` in `changes.json` and are not read again; a rewrite stored without its counterpart gets the counterpart URL once the `alternate:` is on disk).
- Each due reading (`d28` = merge+8..+35, `d56` = merge+36..+63, baseline merge-28..-1, due 3 days after the window ends) costs up to three `queryPageTotals` calls, no LLM.
- New pages get absolute values; rewrites a verdict against control pages (same language, no ledger entry merged in merge-28..merge+63), strict rules: 90th/10th percentile of `r` plus 1.3x/0.7x the median, at least 12 controls, `insufficient_data` reasons `volume` (baseline only, so a collapsed page stays measurable)/`control`/`dispersion`/`overlap`/`missing` (target had a baseline but no GSC row in the reading window, never read as zero).
- A target URL that maps to no landing page gets `unmapped: true` once and is never measured (counted under `unmapped`). `d56` is only computed once `d28` exists.
- With fewer than 12 landing controls the other site URLs of the GSC rows join them (`controls_source: 'site'` on the reading, dispersion limit halved, never a `revert_candidate`). Two negative readings with effect <= 0.7 set `revert_candidate` and warn.
- **revert** (`src/steps/revert.js`, Etappe C, switch `auto_revert: false`, default on): right after measure, `seo run` (not dry runs) takes back every `rewrite` entry with `revert_candidate` and no `revert` field: the files of the rewrite PR named after the page and its counterpart (`pageNames` from `urls` and `slug`; other pages' link edits stay) go back to their content at the merge commit's first parent, in one PR on `seo/revert/<slug>` that goes into `report.prs` as kind `revert` and merges through the gate like any other (owner decision 2026-11-26).
- Never when the PR removed or renamed files (`deletes_or_moves_pages`), when a file changed on the default branch since the merge (`changed_since`, blob sha against the merge commit), or when the old version fails the gate's `seo check` rules (`previous_version_fails_check`, local `validate`, skipped for catalog/overlay projects).
- The decision lands on the ledger entry as `revert: { status: opened|skipped|superseded, date, pr_url?, reason? }` and is never revisited; `superseded` = the page was rewritten and merged again after it; an open rewrite PR of the page and GitHub errors (also `BRANCH_EXISTS`) leave no mark and retry next run.
- An opened revert writes an improvements entry with `revert: true` (normal cooldown, before the improve pick so the page is not rewritten in the same run; not a refresh for the 300-day season rule) and its merge becomes ledger kind `revert`, measured like a rewrite but never a revert candidate itself.
- `report.reverts` lists every decision. A window without any landing page impressions is an error: warning, nothing saved. Errors never stop the run, `--dry-run` writes nothing.
- Draws of `seo/changes.json` are measured in the same loop: `measureDraw` gives each one `d28` only, for both arms the same way (`rawEffect` against the rest of the site, no verdict, `raw: null` with reason `overlap` or `volume` when dropped, the treated arm's own PR is no overlap), and entries and draws are one list by the day their first reading falls due, so `maxReadings` and the deadline cut both alike.
- `overdueReadings` of `src/lib/watch.js` counts overdue draws with `d28` only. Result in `report.measurement` (counts and this run's changes only).
- Control building is `buildControls` in `src/lib/measure.js` (shared with `test/eval/measure-backtest.mjs`, a manual replay on untouched pages against real GSC, not part of `npm test`; a change to `verdictFor` or `buildControls` reruns it).
- Options: the daily watcher (`seo watch`, not on a dry run, not after a failed traffic check, after the first `saveAlerts`) calls `measure({ rybbit: false, maxReadings: 6, deadlineMs: 120000 })`: at most 6 readings and 120 s, the rest waits for the next day; `rybbit: false` makes no Rybbit call and stores `rybbit: null` (only when `rybbit.enabled`), which the weekly run's backfill fills in.
- An entry with `index_base` (`{ date, indexed }`: `seo run` stores it on the improvements entry once the PR is open, from the last `index-status.json` snapshot, and not at all when the snapshot does not know the page; on a keyword for a new page it is `indexed: false`) gets `index: { indexed }` on every reading, from the current snapshot (any of its URLs indexed; `null` when unknown).

**track** (`src/steps/track.js`): Appends GSC page/query performance to `seo/rankings/YYYY-WW.csv`. Gitignored in target projects.
