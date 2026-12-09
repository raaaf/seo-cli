# A measurement that yields verdicts, a holdout group, and a queue that learns from both

> **Executor instruction:** Follow step by step, check each verify criterion before moving on. If a
> STOP condition occurs: stop and report, do not improvise.
>
> **Drift check (first):** `git diff --stat 4f51a5f..HEAD -- src/lib/measure.js src/steps/measure.js src/steps/watch.js src/lib/watch.js src/commands/watch.js src/lib/queue.js src/steps/queue.js src/commands/run.js src/lib/changes.js src/lib/state.js src/lib/dashboard.js .github/workflows/seo-reusable.yml`
> `4f51a5f` is the sibling plan `2026-11-30-index-history-and-quiet-pause.md` on top of `origin/main`
> `2451db3`; every line number below is from that commit. A mismatch in a named location is a STOP.

## Status (2026-11-30): stopped at step 2, the backtest missed
Step 1 and the backtest script exist on branch `worktree-agent-a4e585466d80629ca` (`e4380c0`, on top of the sibling plan `4f51a5f`), unmerged. `node test/eval/measure-backtest.mjs` exited 1; steps 3 to 15 are not started. Numbers (d28 reading, thresholds in brackets):
- **events**, 6 pseudo dates, 59 pairs: A/A positive 13.8 % (15), negative 12.1 % (15), twice negative 8.7 % of 46 (5): missed. Lift 1.5x called positive 33.9 % (50): missed. Picker-like: 11 pairs (minimum 15), positive 20.0 %, lift 45.5 %. Null simulation not computable (10 effects, 14 needed). Due ledger readings recomputed: 4 neutral, 1 `volume`. Eligible controls today: 17.
- **rafaelalex.de**, 2 pseudo dates, 17 pairs (minimum 40): A/A positive 17.6 %, negative 23.5 %, twice negative 22.2 % of 9, lift 17.6 %. Picker-like: 2 pairs. Due readings: 2 positive, 1 neutral. Eligible controls today: 10.
- **Reading:** the looser rule yields verdicts, but on events it sees a 1.5x lift in one case of three while calling one untouched page in seven positive, so a single-page verdict says little. rafaelalex.de has too little history to judge. As the Approach says, the plan stops here; no threshold was tuned. What follows is the owner's decision.

## Stage A' (owner decision 2026-11-30, after the missed backtest)
The owner decided: build what does not depend on the verdict rule, keep the old strict rule, and plan learning from traffic again as a group comparison across sites (a new `/plan-it`; stages B1 and B2 below are superseded until then). Stage A' replaces stage A. It builds on `4f51a5f`, not on `e4380c0`.

**Steps** (text of the numbered stage A steps below applies, with these changes):
- 1'. No rule change: `MIN_CONTROLS`, `MAX_DISPERSION`, `SITE_CONTROLS_MAX_DISPERSION`, `verdictFor` and `isRevertCandidate` stay as they are, no `rule` marker. Only the pure refactor: control building of `src/steps/measure.js:88-109` moves into `buildControls` in `src/lib/measure.js` (take it from `e4380c0`, `git show e4380c0:src/lib/measure.js`, without its rule changes). Take `test/eval/measure-backtest.mjs` from `e4380c0` unchanged in protocol (`git show e4380c0:test/eval/measure-backtest.mjs`), adapted only where it reads `rule`/`spread` fields that no longer exist; it is not run in this stage. → verify: `npx vitest run test/measure.test.js test/measure-step.test.js` green with no changed expectation; `git diff 4f51a5f..HEAD -- test/measure.test.js` empty; `node --check test/eval/measure-backtest.mjs` exit 0.
- 2. Dropped (the backtest ran, result under "Status").
- 3. As written, without the sentence on old `dispersion` readings (they stay as they are).
- 4. As written.
- 5. `run_stale` and `measurement_stale` as written (holdouts do not exist). `learning_blind` is dropped: with the old rule it would open at once on events and could not resolve; it belongs to the new learning plan.
- 6. As written.
- 7. As written, but the payload gains `measurement` only (no `learning`).
- 8. As written; verify greps `measurement_stale` instead of `learning_blind`.

**Affected files:** the stage A list, without the rule tests' changed expectations.

**Done criteria (all):**
- [ ] `npx vitest run test/measure.test.js test/measure-step.test.js test/watch.test.js test/watch-step.test.js test/run-pipeline.test.js test/page-history.test.js test/state.test.js test/dashboard.test.js test/dashboard-cmd.test.js` → exit 0
- [ ] `grep -n "MIN_CONTROLS = 12\|MAX_DISPERSION = 4" src/lib/measure.js` → two matches
- [ ] `grep -rn "learning_blind\|rule: 2" src/` → no match
- [ ] `yq '.' .github/workflows/seo-reusable.yml > /dev/null` (or `actionlint`) → exit 0; `HC_PING_KEY` only in the load step and the ping step
- [ ] `git status` clean, `git diff --stat 4f51a5f..HEAD` → only stage A files

**STOP conditions:** the first, second, fourth-listed ("A change is needed in `src/prompts/` ...") of "STOP Conditions", plus: any step needs a change to the verdict rule.

**Orchestrator afterwards (each only after the owner confirms):** step 14 without the backtest (`HC_PING_KEY`, one pin bump, one `watch` dispatch, then the other four). Step 15 (unpause) waits for the new learning plan.

## Meta
- Planned at: commit `d550de2`, 2026-11-30; refreshed the same day against `4f51a5f` (`origin/main` `2451db3` had moved by #132 to #136, plus the sibling plan), see "Drift refresh" in the Challenge Result
- Challengers: ran architecture, risk (always), product (new behaviour, most of the scope was set by the planner), simplicity (only two scope points were decided by the owner). Skipped: design (no UI). Drift check: ran by the orchestrator.
- Order: sibling plan, then stage A, B1, B2. Each stage is one `/delegate` run and one PR.

## Brief
- **Request:** "du darfst seo-cli komplett verändern. mir ist nur wichtig, dass zuverlässig läuft, historie und zukunft betrachtet und permanent optimiert und testet und lernt."
- **Deepened brief:** Keep the pipeline, rebuild the feedback loop: measure daily and on every site, with a verdict rule proven on untouched pages (false alarms) and on an injected lift (detection), hold back a random quarter of the picks as a comparison group, let the queue do less of what fails and more of what works, tell the owner in the mail what was learned, and alert when the system stops measuring, running or learning.
- **Owner decisions (2026-11-30):** holdout share is one in four; zeit, topf-secret and sprachverliebt are optimised too, success there is measured on index status.

## Problem
30 merged changes in 8 weeks (events 13, rafaelalex.de 13, zeit 4) produced no verdict. All four due rewrite readings ended `insufficient_data: dispersion`: `verdictFor` needs 12 controls whose ratios spread by at most a factor of 4 (`src/lib/measure.js:12,15,176`), which sites with 31 to 41 landing pages rarely meet. `measure` runs only inside `seo run` (`src/commands/run.js:515`), so a site without a weekly run is never measured (zeit). The queue stores `predicted` (`run.js:672`) and nothing reads it; the type order is a constant (`src/lib/queue.js:9`). Rewrites go to pages with outlier numbers, so part of every later change is regression to the mean (`measure.js:160-163`), and no untreated group exists. No alert fires when measurement yields nothing or when the external trigger stops. Weekly rankings are gitignored and lost on the runner (`src/lib/dashboard.js:67-117` reads files that never exist in CI). The run mail carries no measurement (`seo-reusable.yml:578-588`).

## Goal
- Stage A, checked by the backtest on events and rafaelalex.de: on untouched pages the rule calls at most 15 % positive and 15 % negative, and at most 5 % negative twice; an injected 1.5x lift on such pages is called positive in at least half the cases. Readings appear within a day of being due, on every site. Weekly page history is committed. Three alerts and a heartbeat cover "not measuring", "not running", "not learning".
- Stage B1, started only when the null simulation of the backtest stays at or below 10 %: one in four GSC picks is held out and measured; the queue suspends a key whose results are no better than its comparison group and runs a key that clearly beats it more often; the mail shows verdicts and progress towards the next decision.
- Stage B2: the dashboard shows the same per site and pooled, and what is due.

## Non-Goals
- Changing prompts from learned results (prompts stay byte-identical, `src/prompts/CLAUDE.md`).
- Pooling results across sites inside CI: a run sees only its own repo. Suspension and promotion are per site; the dashboard pools for the owner as a second, manual signal.
- Seasonality derived from last year's data: the sites have data since May 2026. Revisit when `seo/page-history.jsonl` holds 56 weeks (June 2027); until then season peaks come from `seasons` in `seo.config.yaml`.
- Index outcomes for the 30 existing changes (no base state was recorded).

## Out of Scope (Files)
- `src/prompts/*`, `src/steps/generate.js`, `validate.js`, `review.js`, `verify.js`: the page pipeline works.
- `src/steps/revert.js`: unchanged; its trigger `isRevertCandidate` gets stricter in step 1.
- `src/lib/improvements.js`: holdouts never become improvements entries (their consumers would read them as rewrites).
- `src/lib/index-status.js` `saveIndexStatus`: see sibling plan.
- `n8n/seo-trigger.json`: the trigger stays; step 15 changes site data and the mail template in n8n.

## Solution

### Approach
The rule already compares a page with the median of control pages and their 10th and 90th percentile. That stays valid when landing-page controls spread widely (a wide band gives "neutral"), so the dispersion gate for landing controls goes and the minimum drops from 12 to 8; site-wide controls keep their gate and stay a hint. Whether the looser rule is safe and useful is decided by data: a backtest replays it on untouched pages, with and without an injected lift, and stage A ships only if the Goal numbers hold. The same backtest simulates the learning rule on untouched pages; stage B1 starts only if that rule rarely decides on noise. If it cannot detect a 1.5x lift, the result is that these sites cannot learn from traffic yet, and the plan stops there instead of producing neutral verdicts. Holdouts live in their own array of `changes.json`, so brake, recrawl lock, assessment prompt, revert step and cooldown code never see them. Learning is derived from the ledger on every run and stored nowhere.

### Steps: stage A (measurement, history, monitoring)
1. `src/lib/measure.js`: `MIN_CONTROLS` 8 (it also drives `selectControls` :155 and the site fallback, `src/steps/measure.js:101`); remove `MAX_DISPERSION`, give `SITE_CONTROLS_MAX_DISPERSION` the literal 2 (today `MAX_DISPERSION / 2`, :17) and apply the gate at :176 only when `siteControls`; `verdictFor` returns `spread` (p90/p10) and `rule: 2`; `isRevertCandidate` (:202) additionally needs `controls >= 12` on both readings. Move the control building of `src/steps/measure.js:88-109` into a pure `buildControls` in `lib/measure.js` that the step calls. The step sets `rule: 2` on every rewrite reading, the early `overlap` and `missing` returns (:76, :84) included: `learning_blind` counts by that marker. → verify: `npx vitest run test/measure.test.js test/measure-step.test.js` green after updating the dispersion and 12-control cases (wide landing spread gives `neutral` with `spread`; 7 controls give `control`; site controls keep `dispersion` at a spread above 2; no revert candidate below 12 controls; `overlap` and `missing` readings carry `rule: 2`).
2. New `test/eval/measure-backtest.mjs <project dir>...` (real GSC through the local token, not in `npm test`, pattern `test/eval/verify-history.mjs`), built on `buildControls` and `verdictFor`, protocol in the Appendix: (a) every due ledger reading recomputed without writing; (b) A/A on untouched pages, all targets and picker-like targets; (c) the same targets with a 1.5x lift; (d) null simulation of the learning rule; (e) exit 1 when a stage A Goal number is missed or an arm is below its minimum n, exit 3 when only (d) is over its limit. The thresholds are fixed before the run: nothing is tuned on the test data. → verify: run for `/Users/rafael/Developer/apps/events` and `/Users/rafael/Developer/web/rafaelalex.de`; exit 0 or 3, tables in the report. Exit 1 is a STOP with the output.
3. `src/steps/measure.js:24`: options `rybbit` (default as today; `false` writes `rybbit: null`, the existing backfill :141-153 fills it in the weekly run), `maxReadings` and `deadlineMs`; a stored reading with `reason: 'dispersion'` and no `rule` counts as empty, so the four old ones are measured again. `src/steps/watch.js`: after the first `saveAlerts` (:437), when the traffic check did not fail and not `dryRun`, call `measure({ rybbit: false, maxReadings: 6, deadlineMs: 120000 })` through an injectable `measureFn`; result in `report.measurement`, failures as warnings. `src/commands/watch.js:46`: add `CHANGES_FILE` to `files`. → verify: `npx vitest run test/measure-step.test.js test/watch-step.test.js` green with new cases (watcher writes a reading; none on a dry run or after a failed traffic check; cap and deadline leave the rest for the next day; old dispersion reading replaced; no Rybbit warning).
4. Index outcome. `src/commands/run.js`: when a PR is opened (:672 and the new-page path :639), store `index_base: { date, indexed }` on the improvements or keyword entry: for an existing page from `loadIndexStatus`, for a new page `indexed: false` (it is in no snapshot yet); `ledgerEntry` (:310-316) copies it. `src/steps/measure.js`: every reading of an entry with `index_base` gets `index: { indexed }` from the current snapshot (`isIndexed`), `null` without one. → verify: new cases in `test/run-pipeline.test.js` and `test/measure-step.test.js` (base carried from pick to ledger; new page starts as not indexed; reading carries the state; old entries untouched).
5. Health alerts: pure `evaluateHealth(state, health, today)` in `src/lib/watch.js` with the `open`/`close` helpers (:275-286), called in `src/steps/watch.js` after `measure` and before the last save, which must also happen when the index check failed (:450-457). `run_stale`: not paused, newest `mode: run` line of `seo/runs.jsonl` older than 9 days (no file, no alert). `measurement_stale`: the traffic check saw landing impressions and a reading due for more than 7 days is empty on a mapped entry or, from stage B1 on, a holdout. `learning_blind`: at least 8 landing pages, and 6 or more `rule: 2` readings of the last 90 days are all `insufficient_data`. → verify: `npx vitest run test/watch.test.js test/watch-step.test.js` green, one test per open and resolve branch, including a site without impressions and one with 4 pages (no alert).
6. Page history. New `src/lib/page-history.js`: `seo/page-history.jsonl`, one row per week (ending Sunday) and landing page plus one `_site` row (`clicks`, `impressions`, `position`). The watcher fills up to 4 missing complete weeks per run out of the last 70 weeks through `queryPageTotals`, skipped after a failed traffic check. Add to `STATE_FILES` (`src/lib/state.js:16`) and the watch subset. Dashboard (`src/lib/dashboard.js`, `src/commands/dashboard.js:33-79`): Movers and a 28-day-against-previous line per site read this file. → verify: `npx vitest run test/page-history.test.js test/watch-step.test.js test/state.test.js test/dashboard.test.js test/dashboard-cmd.test.js` green (at most 4 weeks per run, existing weeks untouched, sorted rewrite, corrupt line skipped, Movers from the file).
7. `.github/workflows/seo-reusable.yml`: (a) load `HC_PING_KEY` from the shared 1Password item like the notify webhook (:126-134, non-fatal); (b) a step after Watch (:253-268) with `if: always()`, in both modes: slug `seo-watch-` plus `project` from `seo.config.yaml` lowercased to `[a-z0-9-]`; `curl -fsS -m 10 --retry 3` to `https://hc.rafaelalex.synology.me/ping/<key>/<slug>?create=1`, or `/<slug>/fail?create=1` when the Watch step failed; every curl failure ends in `::warning::`, never fails the job; skipped without the key; key never echoed; (c) the notify payload (:578-588) gains `measurement` and `learning` from the report (`learning` is null until stage B1). → verify: `actionlint .github/workflows/seo-reusable.yml` (or `yq` parse) exit 0; `grep -c "HC_PING_KEY" .github/workflows/seo-reusable.yml` → load step and ping step only.
8. Docs: `README.md` (alerts, heartbeat secret, payload fields, page history), root `CLAUDE.md` (state file table) and the nested `src/lib/CLAUDE.md` and `src/steps/CLAUDE.md` where the measure and watcher rules live since #133. → verify: `grep -ln "learning_blind" README.md CLAUDE.md src/lib/CLAUDE.md src/steps/CLAUDE.md` names `README.md` and at least one `CLAUDE.md`.

### Steps: stage B1 (holdout and learning rule)
9. Holdout, data model and queue. `src/lib/changes.js`: `holdouts: []` next to `entries` (entry shape plus `of`, `picked_at`; `id: holdout:<slug>:<date>`; missing key loads as empty). `src/lib/queue.js`: `predictedOf` (:161) also carries `source`; pure `isHoldout(slug, isoWeek, type)` (sha256 of the three, first byte mod 4 is 0); in `buildQueue`, right after `blockedReason` (:130) and before draft, cap and reserved-slot accounting (:132-147), a `rewrite`, `snippet_test` or `faq` with source `gsc` that is drawn and is not a page of a season peaking within 70 days gets status `holdout`; its `touches` still go into `taken`. `src/commands/run.js` (:660-690): a `holdout` entry is not prepared and not counted by the "selected but not opened" warning (:729); it appends a `holdouts` entry with `picked_at: today`, URLs, `predicted`, and `merged_at` = today plus the site's usual merge delay: the median days from `date` to `merged_at` over the `seo/improvements.json` entries of the last 180 days that carry both (0 without data). → verify: `npx vitest run test/queue.test.js test/run-pipeline.test.js test/changes.test.js` green with new cases (draw deterministic and 20 to 30 % over 400 slugs; season page exempt; a holdout takes no cap, draft or reserved slot and its page is not edited by a sibling; no PR and no LLM call; merge delay from improvements; old `changes.json` loads).
10. Holdout, measurement and pickers. `src/steps/measure.js`: `holdouts` are measured like rewrites, never revert candidates, URLs count as touched. `src/steps/queue.js:25-95`: slugs with a holdout younger than 70 days are passed to every picker as `skip`, `pickQuestionPage` (:84) included. → verify: `npx vitest run test/measure-step.test.js test/queue.test.js` green with new cases (holdout gets readings with `rule: 2`; never a revert candidate; no control for other entries; skipped by pickers for 70 days).
11. New pure `src/lib/learning.js`: `summarize({ entries, holdouts, indexHistory, today })`, rules in the Appendix. `buildQueue` takes `learning`: a suspended key is blocked with reason `learned`; `src/steps/queue.js:71` collects the rewrite or snippet pick also in weeks that generate pages when its key is promoted (the FAQ pick already runs every week, :81-88). `run.js` passes it and writes `report.learning` (per key: counts, medians, net, state, and progress such as "5 of 8 treated, 2 of 6 held out"), plus one warning per suspended or promoted key. → verify: `npx vitest run test/learning.test.js test/queue.test.js` green, one test per rule branch (below the minimums, suspended on traffic, promoted, suspended on index, site-control readings ignored, `predicted` without `source`, suspension ends 180 days after the newest counted entry).

### Steps: stage B2 (dashboard and docs)
12. Dashboard (`src/lib/dashboard.js`, `src/commands/dashboard.js:33-79`): "Learning" per project and pooled over all projects (the `report.learning` fields, plus predicted score next to measured effect per entry); "Upcoming" with dates (readings due, holdouts ending, suspensions ending, season peaks from `seasons`, deferred entries of `seo/queue.json` as next picks). → verify: `npx vitest run test/dashboard.test.js test/dashboard-cmd.test.js` green with new cases; `node bin/seo.js dashboard` prints both sections for events.
13. Docs as in step 8 for stages B1 and B2 (holdouts, learning rule, dashboard sections). → verify: `grep -ln "holdout" README.md CLAUDE.md src/lib/CLAUDE.md src/steps/CLAUDE.md` names `README.md` and at least one `CLAUDE.md`.

### Steps: orchestrator
14. Before the stage A merge: run the backtest; it gates the merge. After it: `HC_PING_KEY` into 1Password, pin bump in one site repo, one `watch` run there by `workflow_dispatch`, and the auto-created check in Healthchecks shows the ping (this proves `?create=1` and that the GitHub runner reaches the NAS, which a ping from the Mac does not). Only then the other four pin bumps.
15. After stage B2, each item only after the owner confirms: n8n mail template shows `measurement` and `learning`; for zeit and topf-secret set `max_prs_per_run: 1`, `budget.usd_per_month: 10` and (zeit) `max_new_pages_per_month: 0`, switch the weekly run on in n8n, then remove `paused: true`; rerun the backtest 8 weeks later.

### Affected Files
- Stage A: `src/lib/measure.js`, `src/steps/measure.js`, `src/steps/watch.js`, `src/lib/watch.js`, `src/commands/watch.js`, `src/commands/run.js` (`index_base`), `src/lib/page-history.js` (new), `src/lib/state.js`, `src/lib/dashboard.js`, `src/commands/dashboard.js`, `.github/workflows/seo-reusable.yml`, `test/eval/measure-backtest.mjs` (new), `test/measure.test.js`, `test/measure-step.test.js`, `test/watch.test.js`, `test/watch-step.test.js`, `test/run-pipeline.test.js`, `test/page-history.test.js` (new), `test/state.test.js`, `test/dashboard.test.js`, `test/dashboard-cmd.test.js`, `README.md`, `CLAUDE.md`, `src/lib/CLAUDE.md`, `src/steps/CLAUDE.md`
- Stage B1: `src/lib/changes.js`, `src/lib/queue.js`, `src/steps/queue.js`, `src/commands/run.js`, `src/steps/measure.js`, `src/lib/learning.js` (new), the matching test files
- Stage B2: `src/lib/dashboard.js`, `src/commands/dashboard.js`, their two test files, `README.md`, `CLAUDE.md`, `src/lib/CLAUDE.md`, `src/steps/CLAUDE.md`

### Conventions
- Pure rules in `src/lib/`, I/O in `src/steps/`, injected dependencies (`watch()` takes `diagnose`, `submit`, `fetchPage`: `src/steps/watch.js:388`).
- Secondary checks never fail the watcher: they push to `warnings` (`src/steps/watch.js:421,432`). Only index and traffic failures are `errors`.
- Write state only when it changed; the page history adds one commit a week, nothing else adds commits on a quiet day.
- vitest with fakes at API boundaries only; during work run the named test files, never `npm test` (`CLAUDE.md:30`).
- English code and comments; no em-dashes. Secrets never printed.

## Edge Cases
- A site with fewer than 8 landing pages (zeit, 4): site-wide controls with the kept gate; such readings are a hint, never feed learning or reverts; the index outcome is what the site learns from.
- A site without landing impressions: `measure` warns as today; `measurement_stale` and `learning_blind` do not open.
- A holdout page that gets a season, assessed, merge or revert PR in its window: the overlap rule makes its reading `insufficient_data: overlap`.
- Since #136 every rewrite, snippet test, FAQ answer and revert merges through the gate by itself; only `merge` and `prune` open as drafts, and they are no traffic keys. So the treated group is not a subset the owner chose, and treated and held-out picks differ only by the draw. A PR the gate rejects is in neither group.
- Reverts merge by themselves too: a wrong "twice negative" now takes a page back without the owner. The guard is the 12-control requirement of `isRevertCandidate` and the 5 % limit of the backtest.
- FAQ answers run every week (#134) next to the other GSC pick: up to two pages a week count as touched for 16 weeks. On a site with 31 to 41 landing pages that can leave fewer than 8 controls, and every reading then ends `insufficient_data: control`. The backtest replays past dates and does not show this; its part (a) prints the number of eligible controls today, and `learning_blind` reports it in operation.
- Weekly run and daily watch both write `changes.json`: one concurrency group per repo (`seo-reusable.yml:78-80`).
- Code is live on every site at merge, the workflow changes only after the pin bump: the CLI works with either workflow version (the heartbeat and the two payload fields are additive).
- Holdouts remove at most seven URLs from the control pool of a 91-day window (two GSC picks a week, one in four held out).
- A holdout whose due reading stays empty opens `measurement_stale` like a mapped entry.

## Known Costs
- One in four GSC picks does nothing for 10 weeks (owner decision).
- Index rewrites on sites Google does not index cost LLM budget, against Google's statement that repeated changes do not help (owner decision). Step 15 caps it at one PR a run and 10 USD a month; the index rule stops it after 8 measured rewrites without a gain over the rest of the site.
- Per-site learning is slow: 8 treated and 6 held-out readings of one key need about 24 picks: roughly six months for `faq:gsc` (one pick a week), longer for `rewrite:gsc` and `snippet_test:gsc`, which run only in weeks without a new page. Until then the owner sees single verdicts and the progress line; the pooled dashboard view is the earlier, manual signal.
- Kept against the simplicity review: page history, `run_stale` and `learning_blind`, the committed backtest, the "Upcoming" section (see Challenge Result).

## Done Criteria
Stage A:
- [ ] `npx vitest run test/measure.test.js test/measure-step.test.js test/watch.test.js test/watch-step.test.js test/run-pipeline.test.js test/page-history.test.js test/state.test.js test/dashboard.test.js test/dashboard-cmd.test.js` → exit 0
- [ ] `node test/eval/measure-backtest.mjs /Users/rafael/Developer/apps/events /Users/rafael/Developer/web/rafaelalex.de` → exit 0 or 3, tables in the report
- [ ] `grep -rn "MAX_DISPERSION" src/ | grep -v SITE_CONTROLS` → no match
- [ ] `git status` → only stage A files

Stage B1:
- [ ] `npx vitest run test/queue.test.js test/run-pipeline.test.js test/changes.test.js test/learning.test.js test/measure-step.test.js` → exit 0
- [ ] `node /Users/rafael/Developer/apps/seo-cli/bin/seo.js run --dry-run --report /tmp/seo-dry.json` in `/Users/rafael/Developer/apps/events` → exit 0, `jq '.queue, .learning' /tmp/seo-dry.json` both non-null
- [ ] `git status` → only stage B1 files

Stage B2:
- [ ] `npx vitest run test/dashboard.test.js test/dashboard-cmd.test.js` → exit 0
- [ ] `node bin/seo.js dashboard` → "Learning" and "Upcoming" printed for events
- [ ] `git status` → only stage B2 files

## STOP Conditions
- The named locations do not match the descriptions beyond what the sibling plan changed.
- A verify criterion fails twice after a serious fix attempt.
- The backtest exits 1 (a stage A Goal number missed, or an arm below its minimum n) or cannot reach GSC: report the tables, change nothing further, tune no threshold.
- The backtest exits 3 (null simulation above 10 %): stage A may ship, stage B1 is not started. This gate is the simulation of the learning rule, not the single-page detection share.
- A change is needed in `src/prompts/`, the page pipeline, `src/steps/revert.js` or `src/lib/improvements.js`.
- Holdouts cannot be kept out of `changes.entries` without touching brake, recrawl or assessment code.

## Validation of the Bet
- **Works when:** by 2027-02-01 events and rafaelalex.de each show at least 6 `rule: 2` readings, of which at least one is not neutral, and at least 2 measured holdouts; no `learning_blind` alert is open; and the `_site` row of each shows 28-day clicks and impressions against the 28 days before stage A went live, next to those counts.
- **Rollback when:** the backtest rerun of step 15 shows more than 20 % positive or negative on untouched pages: restore the landing dispersion gate, clear readings with `rule: 2`, and check by hand every revert PR merged since.
- **Index bet (owner decision):** reviewed on the index rule's numbers at the sibling plan's dates (zeit 2027-01-15, topf-secret 2027-03-01).

## Maintenance Notes
- A new action type needs a `type:source` key that `learning.js` can group, or it lands in `legacy`.
- Any change to `verdictFor` or `buildControls` reruns the backtest; its output belongs in the PR.

## Open Questions
- Healthchecks slug pings with `?create=1` are assumed to work on the NAS instance (checked in step 14 from a GitHub runner, after the first pin bump and before the other four). The auto-created checks expect a ping a day with one hour of grace; the owner may widen the grace.

## Challenge Result
36 raw concerns from four challengers, 25 after dedupe.
- **Accepted, convergent (architecture + risk + product):** the backtest only proved that the rule answers, not that it detects anything, and its targets were not the pages a picker chooses: lift arm with a detection share in the Goal, picker-like targets, dates 28 days apart, shared `buildControls`.
- **Accepted, convergent (architecture + risk):** site-wide controls would have given zeit verdicts on loose controls: their gate stays, they never feed learning; the edge case is corrected.
- **Accepted, convergent (architecture + risk):** the holdout draw came after cap and draft accounting and would cost a slot or leave the page editable: drawn before the accounting, touches kept.
- **Accepted, convergent (architecture + risk + product + simplicity):** a median of 3 holdouts is noise: minimums 8 treated and 6 held out, net at most 0.8; the timeline is stated.
- **Accepted, convergent (risk + product):** unpausing spends at once and contradicted the sibling plan: caps and budget before the unpause, n8n first, sibling plan's validation rewritten to the owner's decision.
- **Accepted (architecture):** holdout and treated windows started at different points: holdout `merged_at` is shifted by the site's usual merge delay.
- **Accepted (architecture):** improvements entries for holdouts would be read as rewrites by four consumers: none are written; pickers get the slugs as `skip`.
- **Accepted (architecture + simplicity):** `index_base` came up to a week late and stored URL lists per entry: recorded at PR time, comparison rate derived from `seo/index-history.jsonl`, no cohort lists, no `late` flag, old entries excluded.
- **Accepted (architecture):** suspension ended entry by entry: it lasts 180 days from the newest counted entry.
- **Accepted (risk):** alerts that could never resolve on sites without impressions or with 4 pages; old dispersion readings counted: conditions added, old readings remeasured, `rule: 2` marker.
- **Accepted (risk):** heartbeat step could fail the job, built a broken `/fail` URL, missed run days, had no slug rule: workflow step (now 7) rewritten.
- **Accepted (risk):** `measure` ahead of the alert save and without a bound: runs after the first save with a cap of 6 readings and a 120 s deadline.
- **Accepted (risk):** looser rule and reverts: `isRevertCandidate` keeps 12 controls.
- **Accepted (risk):** backtest needs local credentials and stage A is live on merge: the orchestrator runs it before the merge; rollback clears `rule: 2` readings.
- **Accepted (product):** nothing reached the owner's mail: payload fields, n8n template, progress line.
- **Accepted (product):** results could only brake: a promoted key also runs in weeks that generate pages.
- **Accepted (product):** validation tested machinery only: outcome line from the `_site` row.
- **Accepted (product):** "Upcoming" showed only the system's calendar: next picks and season peaks added.
- **Accepted (risk):** README names Thursday, n8n runs Wednesday: fixed in the stage A docs step.
- **Rejected:** rerun the backtest in stage B with simulated holdouts (architecture): at most three URLs leave a pool of 31 to 41.
- **Rejected:** storing the index cohort as a capped list (risk): replaced by the derived rate.
- **Evaluation (2026-11-30), merged:** `rule: 2` on every reading, `overlap` and `missing` included, and a literal for the site-control spread; the backtest protocol is written out (pseudo dates, previous window, minimum n) and its 5/95 retuning is gone, a miss is a STOP; a null simulation of the learning rule is added and gates stage B1 instead of the single-page detection share; new pages start with `index_base.indexed = false`; the holdout step is split in two; the merge delay comes from `improvements.json` (`queue` is set on 1 of 26 ledger entries); `predicted` without `source` gets a key; selective merging is named as a bias; `measurement_stale` covers holdouts; page history and Movers move to stage A; stage B is split into B1 and B2 with three delegate specs; done criteria use absolute paths; the heartbeat is checked from a GitHub runner. Not merged: memoising `windowPages` (`queryPageTotals` already caches per window, `src/lib/gsc.js:214`).
- **Drift refresh (2026-11-30):** `origin/main` had moved from `d550de2` to `2451db3` (#132 to #136) while the plan was written; the local `main` was behind. Line numbers are refreshed against `4f51a5f`. #134 added the `faq` queue type, a GSC pick in every week: it is drawn for the holdout like `rewrite` and `snippet_test` and gets the key `faq:gsc`. #136 lets every PR except `merge` and `prune` merge through the gate: the selective-merge bias named by the evaluation no longer exists and is replaced by the edge cases on self-merging reverts and on the shrinking control pool. #133 moved rules into nested `CLAUDE.md` files: the docs steps name them. The README carries no weekday for the weekly run, so the "Thursday" fix is dropped.
- **Zur Diskussion (simplicity):** drop `seo/page-history.jsonl` and read Movers live from Google (saves one state file and a weekly commit in five repos; Google keeps 16 months, so the file pays off from 2027). Kept: the owner asked for history.
- **Zur Diskussion (simplicity):** drop `run_stale` and `learning_blind`, keep `measurement_stale` and the heartbeat (the heartbeat covers a dead trigger; "blind" would only show on the dashboard). Kept: `learning_blind` is the alert that would have reported today's state.
- **Zur Diskussion (simplicity):** drop the prediction check (no decision attached). Reduced to a column in the dashboard, no statistic.
- **Zur Diskussion (simplicity):** run the backtest once as an analysis instead of committing it (the rerun in step 15 and after rule changes would be by hand). Kept.
- **Zur Diskussion (simplicity):** drop "Upcoming" and the pooled view. Kept: the owner asked for a look ahead, and pooling is the only early signal.

## Delegate spec

## Task: Stage A, measurement that yields verdicts, daily, with history and self-monitoring
**Goal:** the stage A done criteria hold; the backtest exits 0 or 3 for events and rafaelalex.de.
**Context:** Repo `/Users/rafael/Developer/apps/seo-cli`, on top of commit `4f51a5f` (the sibling plan). Verdict rule `src/lib/measure.js:165-206` (constants :11-20), measure step `src/steps/measure.js:24-184` (Rybbit :28,:53-63,:141-153; early returns :76,:84; controls :88-109), watcher `src/steps/watch.js:388-457` (index history :398-404, traffic :411, evaluate :435, saves :437,:456), alert helpers `src/lib/watch.js:275-286` (`watch_blind` :379-384 as exemplar), watch commit `src/commands/watch.js:46`, ledger entries `src/commands/run.js:310-342,639,672`, state files `src/lib/state.js:16`, dashboard `src/lib/dashboard.js:67-117,263`, `src/commands/dashboard.js:33-79`, workflow `seo-reusable.yml:126-134,253-268,578-588`. Conventions: pure rules in `lib`, injected dependencies, secondary checks only warn, no commit on a quiet day.
**Affected files:** the stage A list under "Affected Files".
**Out of Scope:** `src/prompts/*` and the page pipeline, `src/steps/revert.js`, `src/lib/improvements.js`, `saveIndexStatus`, `n8n/`, everything listed for stages B1 and B2.
**Steps:** steps 1 to 8 above, in order, each with its verify command; the backtest protocol is in the Appendix. Step 2 needs the local Google token (`~/.seo-cli-token.json`); without it, stop after writing the script and report.
**Done criteria (all):** the four stage A checks.
**STOP conditions:** the six under "STOP Conditions".

## Task: Stage B1, holdout group and learning in the queue
**Goal:** the stage B1 done criteria hold.
**Context:** as stage A, after stage A merged and its backtest exited 0 (exit 3 means this task is not started). Queue `src/lib/queue.js:88-161` (rank :9, reserved-slot types :12, draft types :17, locks :111-119, accounting :129-147, `predictedOf` :161), candidates `src/steps/queue.js:25-95` (GSC pick :63-80, FAQ pick :81-88), execution `src/commands/run.js:660-733` (`prepared.queue` :672), ledger `src/lib/changes.js:8-52` (kinds :8), index history from the sibling plan (`src/lib/index-history.js`), learning rules in the Appendix.
**Affected files:** the stage B1 list under "Affected Files".
**Out of Scope:** as stage A, plus the verdict rule (changed only with a backtest rerun) and the dashboard.
**Steps:** steps 9 to 11 above, in order, each with its verify command.
**Done criteria (all):** the three stage B1 checks.
**STOP conditions:** the six under "STOP Conditions".

## Task: Stage B2, learning and upcoming work on the dashboard, docs
**Goal:** the stage B2 done criteria hold.
**Context:** as stage B1, after it merged. Dashboard `src/lib/dashboard.js:67-117,263`, `src/commands/dashboard.js:33-116`; input is `report.learning` as written by step 11, `changes.holdouts`, `seo/queue.json`, `seasons` from `seo.config.yaml`.
**Affected files:** the stage B2 list under "Affected Files".
**Out of Scope:** everything outside the dashboard and the two docs files.
**Steps:** steps 12 and 13 above. Steps 14 and 15 are the orchestrator's.
**Done criteria (all):** the three stage B2 checks.
**STOP conditions:** the six under "STOP Conditions".

## Appendix: backtest protocol (step 2)
- **Pseudo dates:** per site, pseudo merge dates 28 days apart, from the first date with a complete 28-day baseline and a complete 28-day window before it, to the last date whose `d28` window is complete (GSC lag of 3 days). `d56` numbers use the dates that have that window.
- **Part (a)** also prints, per site, how many untouched landing pages with at least 50 impressions exist today, with a warning below 8.
- **Targets:** per pseudo date, every landing page of the default locale with at least 100 baseline impressions that no ledger entry touches between baseline start and `d56` end. Controls through `buildControls`, exactly as the step builds them.
- **Previous window:** the 28 days directly before the baseline window. Picker-like targets are the top fifth by baseline impressions over previous-window impressions.
- **Arms:** A/A (shares of positive, negative, twice negative) and lift (after-window clicks and impressions times 1.5: share positive), each for all targets and for picker-like targets, per site, with n.
- **Minimum n** per site and arm, counted in target-date pairs: 40 for all targets, 15 for picker-like targets, 20 for "twice negative". Below it the arm counts as missed (exit 1): a share from fewer pairs proves nothing.
- **Null simulation of the learning rule:** 1,000 draws with a fixed seed per site; each draw takes 8 picker-like pairs as "treated" and 6 others as "held out", computes `effect` as in the learning Appendix and `net` as the ratio of the two medians. Reported: share of draws with `net <= 0.8` or `net >= 1.25`. Limit 10 %; above it the script exits 3. With fewer than 14 picker-like pairs the simulation counts as above the limit.
- **Fixed in advance:** percentiles 10/90, 15 % / 15 % / 5 % / 50 %, the 10 % limit and the minimum n. A miss is reported, never tuned away on the same data.

## Appendix: rules of `learning.js`
- **Input:** entries and holdouts whose `merged_at` lies in the last 180 days. Reading used: `d56` when it has a verdict other than `insufficient_data`, else `d28`. Readings with `controls_source: 'site'` or without `rule: 2` are ignored. `effect` is the page's ratio divided by the control median.
- **Keys:** `type:source` from `predicted` (`rewrite:gsc`, `snippet_test:gsc`, `faq:gsc`, `rewrite:alert`, `overlay:alert`, `refresh:season`, ...); a `predicted` without `source` gives `<type>:unknown`; entries without `predicted` go to `legacy:<kind>`; both are reported only.
- **Traffic keys** (`rewrite:gsc`, `snippet_test:gsc`, `faq:gsc`): `treated = { n, median_effect, positive, neutral, negative }`; `holdout` the same from `holdouts` with matching `of`; `net = treated.median_effect / holdout.median_effect`. With `treated.n >= 8` and `holdout.n >= 6`: `suspended` when `net <= 0.8`, `promoted` when `net >= 1.25`.
- **Index keys** (entries with `index_base.indexed === false`): `gained` = entries indexed at the reading. Comparison rate from `seo/index-history.jsonl`: between the row nearest before the base date and the row nearest before the reading date, the growth of the site's indexed count minus the treated gains, over the not-indexed count at the base minus the treated entries. `suspended` when 8 or more outcomes are known and `gained / n` is not above the mean comparison rate.
- **Duration:** a suspension or promotion holds until 180 days after the `merged_at` of the newest entry that counted towards it; then the key is tested again.
