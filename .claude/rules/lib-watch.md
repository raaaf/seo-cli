---
paths:
  - "src/steps/index-check.js"
  - "src/steps/watch.js"
  - "src/lib/watch.js"
  - "src/lib/index-status.js"
  - "src/lib/index-history.js"
  - "src/lib/page-history.js"
  - "src/lib/runlog.js"
  - "src/commands/watch.js"
  - "src/commands/index-status.js"
  - ".github/workflows/seo-reusable.yml"
  - "test/watch.test.js"
  - "test/watch-step.test.js"
  - "test/index-status.test.js"
  - "test/index-history.test.js"
  - "test/index-history-cmd.test.js"
  - "test/page-history.test.js"
  - "test/runlog.test.js"
---
# index-check and watch

## Watcher (`seo watch`) and index alerts

- **index-check** (`src/steps/index-check.js`, `src/commands/index-status.js`): Inspects the live Google index state of every sitemap URL (150 ms apart, `fetchSitemapUrls` throws on a non-2xx answer or a body without `<urlset>`/`<sitemapindex>`, so a broken sitemap is a failed check, never an empty one; capped at 500, well inside the URL Inspection API quota of 2000/day and 600/min per property); a 5xx from Google is retried once after 5 s, a second failure fails the check and diffs it against `seo/index-status.json` from the previous run, reporting newly dropped, newly indexed and still-missing URLs.
- It exists because `zeit.rafaelalex.de` lost its whole index on 2026-08-04 and nobody noticed for five weeks: a quiet week and a silently deindexed one both print "nothing to do". A first run writes a baseline rather than claiming everything just dropped.
- `--commit` (the workflow now goes through `seo watch --commit` instead) pushes the snapshot straight to `main` through `commitState`, with `[skip ci]` in the message because portfolio-2025 deploys to FTP on every unfiltered push.

- **watch** (`src/steps/watch.js`, pure rules in `src/lib/watch.js`, `src/commands/watch.js`): the daily guard, no LLM, no SerpAPI, no budget.
- Runs `checkIndexStatus`, then compares landing page impressions of the last 7 complete days (ending today-3) with the 7 days before (`queryPageTotals` with `pageFilter: base_url`, rows mapped by `urlToSlug`).
- State in `seo/alerts.json`: `open` alerts (index alerts also carry `diagnosis`, see diagnose), `known_indexed` (URLs ever seen indexed), `traffic_pending`, `failures`, `last_resubmit`.
- `deindexed:<url>` comes from the current state (known_indexed but not indexed now), not from the daily diff, and resolves when indexed again.
- `site_not_indexed` is the site-level alert, independent of `known_indexed` so it fires on the first snapshot: with at least 5 judged URLs (`unknown` excluded) it opens below 20 percent indexed (detail `{ indexed, total }`) and resolves from 50 percent, in between it keeps its state.
- `traffic_drop` opens after 2 consecutive days over 40 percent loss at 200+ impressions in the comparison window and stores the compared volume as `reference`; it resolves once the week is back at 75 percent of that reference, also when the week fell under 200 impressions, and a day under the floor resets the pending count.
- `known_indexed` is pruned to the current sitemap, and a `deindexed` alert whose URL left it resolves with `reason: removed_from_sitemap`.
- A failed check (GSC or auth error) leaves its alerts alone and counts as a failure (2 in a row open `watch_blind`); it goes into `errors`, makes the report status `failed` and the command exit non-zero, but only after alerts, report and `--commit` are done.
- `--dry-run` writes neither `alerts.json` nor `index-status.json`.
- `unknown` index entries (quota) never overwrite the previous entry (`saveIndexStatus`), which also keeps `updated` stable when the entries are equal; entries that differ only in `lastCrawlTime` count as equal and keep the old one, so a recrawl alone makes no state commit.
- Status `alert` (opened or diagnosis changed), `resolved`, `watch_ok`. `--commit` goes through `commitState({ files })` with only `seo/alerts.json` and `seo/index-status.json`, so a quiet day makes no commit.
- After the first save the watcher measures a few due readings (see **measure**) and fills `seo/page-history.jsonl` (`src/lib/page-history.js`: one row per week ending Sunday and landing page plus a `_site` row, up to 4 missing weeks of the last 70 per run, newest first, existing weeks never touched, sorted rewrite only on change, a failing week keeps the earlier ones and warns).
- Both are skipped on a dry run and after a failed traffic check.
- Then `evaluateHealth` (pure, shares the `open`/`close` helpers with `evaluateWatch`) runs after the measurement and its save also happens when the index check failed: `run_stale` (not paused, the newest `mode: run` line of `seo/runs.jsonl` older than 9 days; no file or line, no alert), `measurement_stale` (the traffic check saw landing page impressions in one of its two weeks, also below the 200 floor of `traffic_drop`, and `overdueReadings` finds a reading empty 7 days after it fell due on a mapped entry; resolves when none is left or no impressions; a failed traffic check leaves it).
- `--commit` also pushes `seo/changes.json` and `seo/page-history.jsonl`. The workflow pings a Healthchecks heartbeat after the watch step.
- The watcher writes no run log; `seo run` and `seo improve` write `seo/last-run.json` and `seo/runs.jsonl` (52 lines) through `writeRunLog` in `src/lib/runlog.js` before their last `commitState`.

The reusable workflow takes `mode` (`run`|`watch`); in run mode `seo watch --commit` replaces the old `index-status --commit` step.
