# Measure indexing across sites, make a paused site cost nothing

> **Executor instruction:** Follow step by step, check each verify criterion before moving on. If a
> STOP condition occurs: stop and report, do not improvise.
>
> **Drift check (first):** `git diff --stat d550de2..HEAD -- src/lib/index-status.js src/steps/index-check.js src/steps/watch.js src/commands/watch.js src/lib/state.js src/commands/run.js src/commands/improve.js src/lib/config.js src/lib/dashboard.js src/commands/dashboard.js src/lib/projects.js bin/seo.js test/run-pipeline.test.js`
> If an in-scope file changed since planning: reconcile against the live code; a mismatch is a STOP.

## Meta
- Planned at: commit `d550de2`, 2026-11-30
- Challengers: ran architecture, risk (always), product (the scope came from the orchestrator's triage, not from a user decision). Skipped: design (CLI output only), simplicity (four changes, user asked for seo-cli to be adapted). Drift check: ran by the orchestrator, no drift.
- Sibling plans (independent, no ordering): `apps/topf-secret/docs/plans/2026-11-30-web-share-meta.md`, `apps/sprachverliebt/docs/plans/2026-11-30-web-share-image-and-favicon.md`.

## Brief
- **Request:** "mach bitte mal ein seo-audit" of topf-secret, zeit and sprachverliebt, then "plan-it für alle drei", then "beachte auch seo-cli, das müssen wir dann auch entsprechend optimieren. Recherchiere auch aktuelle google updates und generell websearch für best practises."
- **Deepened brief:** One cross-site plan that makes the indexing state of every site measurable over time and stops seo-cli from spending on sites where Google's own guidance says only time and quality help, measured by URL Inspection on a fixed URL set per site.

## Problem
Google indexes 0 of 20 URLs on zeit, 1 of 18 on topf-secret and 0 of 3 on sprachverliebt (`seo/index-status.json`, 2026-11-23 to 2026-11-30), while events (82 of 97) and rafaelalex.de (72 of 74), same domain, stack and pipeline, are indexed. Diagnosis is `clean` everywhere. seo-cli cannot show whether anything moves:

- Index history exists only as the git log of `seo/index-status.json`, and the stored `lastCrawlTime` is frozen while a URL's verdict is unchanged (`src/lib/index-status.js:94-111`), so the file cannot say when Google last crawled a stuck site. `seo dashboard` reads neither that file nor `alerts.json` (`src/lib/dashboard.js:229-254`).
- `paused: true` blocks only queue candidates (`src/lib/queue.js:92,108`). `assessAlerts` (`src/commands/run.js:559`, up to 3 Sonnet calls), `discover` (`run.js:582-587`, SerpAPI), an untargeted `seo improve` and the watcher's resubmit (`src/steps/watch.js:356-363`) still run. The config comment says "only reverts run" (`src/lib/config.js:100`).

Research (2026-11-30, Appendix): Google staff describe site-wide "Crawled - currently not indexed" as the quality systems being unconvinced by the site overall; new sites take time; repeated recrawl requests speed nothing up; shrinking a site does not raise its quality; no source supports a subdomain-to-subdirectory move, and events refutes the subdomain as the cause.

## Goal
1. `seo watch` records a history row whenever a site's index counts change (and weekly otherwise), with live crawl recency; `seo dashboard` shows indexed share, 28-day change, last Google crawl and, with `--live`, 28-day impressions for all sites side by side.
2. A site with `paused: true` makes zero LLM, SerpAPI and resubmit calls in `seo run`, `seo watch` and an untargeted `seo improve`.
3. The owner can run the reviews in "Validation of the Bet" from the dashboard alone.

## Non-Goals
- New pages, merges or prunes on the three sites before the review dates. Rewrites are not excluded: once the learning plan's step 15 has unpaused a site, its index rewrites run there, capped at one PR a run (owner decision 2026-11-30).
- Moving sites to subdirectories or own domains.
- Cross-site link tooling: rafaelalex.de already links all three hosts; links document discovery, and the pages are already crawled.
- A launch grace period for `site_not_indexed` (drafted, removed after the challenge round: no current site would benefit, see Challenge Result).
- Changing prompts or the standard quality mode (`CLAUDE.md:148,150`).

## Out of Scope (Files)
- `src/prompts/*`: byte-identical rule.
- `src/lib/index-status.js` `saveIndexStatus`: the frozen `lastCrawlTime` is what keeps an unchanged day commit-free; the history file carries crawl recency instead.
- `src/lib/watch.js`, `src/lib/queue.js`: alert rules and the `new_page` brake stay as they are.
- `.github/workflows/seo-reusable.yml` (pinned by SHA in site repos, `events/.github/workflows/seo.yml:26`), `n8n/`.

## Solution

### Approach
A history file written by the watcher from the live inspection result, a dashboard section that reads it, and a pause that really stops spending. Rows are written on count changes plus a weekly heartbeat, so the watcher adds no daily commit. The past is backfilled once from git, locally, because the workflow checkout is shallow.

### Steps
1. New `src/lib/index-history.js`: `INDEX_HISTORY_FILE = 'seo/index-history.jsonl'`. `summarize(entries, date)` takes live inspection entries, sets entries with `coverageState: 'unknown'` aside as `unchecked` (as `src/lib/watch.js:310` does) and returns `{ date, total, indexed, crawled_not_indexed, discovered, unknown_to_google, other, unchecked, last_crawl, crawled_30d }` (`indexed` via `isIndexed`, `src/lib/index-status.js:135`; `last_crawl` = newest `lastCrawlTime` as UTC date or null; `crawled_30d` = entries crawled in the 30 days before `date`). `appendHistory(cwd, row)`: skip when `unchecked > 0`; write when one of the count fields (`total` to `other`) differs from the newest row or the newest row is 7 or more days old; a row for an existing date replaces it; the file is always rewritten sorted by date. `loadHistory(cwd)` returns rows sorted by date, tolerating a missing file and skipping unparsable lines. → verify: `npx vitest run test/index-history.test.js` green, one test per branch (unchanged counts, changed counts, heartbeat, same-date replace, unchecked skipped, unknown not counted as indexed, corrupt line, out-of-order input sorted).
2. `src/steps/watch.js:386-391`: keep `checked.current` (returned by `src/steps/index-check.js:36`) and, when not `dryRun`, call `appendHistory(cwd, summarize(checked.current, today))` in its own try/catch that pushes a warning. `src/commands/watch.js:45`: add `INDEX_HISTORY_FILE` to `files`. `src/lib/state.js:15`: add it to `STATE_FILES`. → verify: `npx vitest run test/watch-step.test.js test/state.test.js` green with new cases (history written from the live entries on a normal run, not on a dry run; the file is in the watch subset).
3. New command `seo index-history --backfill [--commit]` (`src/commands/index-history.js`, registered in `bin/seo.js` next to `index-status`, :114): reads `git log --format='%H %cI' -- seo/index-status.json` in `cwd`, `git show <sha>:seo/index-status.json` per commit, builds rows through `summarize` with the UTC date and `last_crawl`/`crawled_30d` set to null (the stored crawl times are frozen), skips snapshots with `unchecked > 0` as the live path does, merges them with existing rows by date (existing rows win), rewrites the file sorted. A shallow clone (`git rev-parse --is-shallow-repository` prints `true`; the workflow checks out with `fetch-depth: 200`) exits 1 with a message to run it locally. `--commit` uses `commitState({ files: [INDEX_HISTORY_FILE], reason: 'index-history' })`. → verify: `npx vitest run test/index-history-cmd.test.js` green (temp git repo: three commits give three ordered rows; a pre-existing newer live row survives and stays last; shallow repo exits 1).
4. `src/lib/dashboard.js` `projectSummary` (:229): add `index: { indexed, total, share, delta28, last_crawl, crawled_30d, open_alerts, impressions28 }` from `index-status.json`, the history (row closest to 28 days back; null when shorter) and `alerts.json`; `impressions28` only with `live`, from the existing `liveSnapshot` (:215-226); missing files give `index: null`. `src/commands/dashboard.js`: one table "Index" above the keyword funnel, sorted by share ascending. `src/lib/projects.js:29-44`: confirm `walk` reaches `apps/zeit/app`; raise the depth only if it does not. → verify: `npx vitest run test/dashboard.test.js test/dashboard-cmd.test.js` green with new cases (full data, no history, no index file); `SEO_PROJECT_ROOTS=$HOME/Developer/apps:$HOME/Developer/web node bin/seo.js dashboard` lists events, zeit, topf-secret, sprachverliebt and the personal site.
5. Pause. `src/commands/run.js`: skip `assessAlerts` (:559) when `config.paused`; `discovering` (:582) gets `&& !config.paused`; when either is skipped for that reason, the run report says so in one line ("paused: assessment and discovery skipped"), so a paused run is not read as a quiet one. The submit for owner-merged PRs in `reconcileState` (:405) stays: a merge is an explicit owner action. `src/steps/watch.js:356` `resubmitClean`: return `[]` when `config.paused`. `src/commands/improve.js`, CLI entry only: without `--slug` and with `config.paused`, print "paused: true, nothing rewritten", write an idle report when `--report` is set, exit 0; a named `--slug` (with `--merge-from`, `--brief`) keeps working, because the workflow's `slug` input is an explicit owner request (`.github/workflows/seo-reusable.yml:21-24,238-242`). Update the comment at `src/lib/config.js:100`. → verify: extend the paused case at `test/run-pipeline.test.js:942` (assess and discover fakes not called), add cases to `test/watch-step.test.js` (no submit while paused) and `test/improve-cmd.test.js` (untargeted: no LLM call, report written; `--slug`: unchanged).
6. Docs: `README.md` (command list, pause semantics, `SEO_PROJECT_ROOTS` example) and `CLAUDE.md` (state file list; history is written on change, crawl recency lives there). → verify: `grep -n "index-history" README.md CLAUDE.md` matches in both.
7. After merge (orchestrator, not the executor), and only after each site's daily watcher has run once with the new version (its history then carries a row with a non-null `last_crawl`; without it the baseline shows no crawl recency): per site repo `git pull --ff-only`, then `seo index-history --backfill --commit`; then `seo dashboard --live`, pasted into `docs/index-baseline-2026-12.md` with the Search Console "Links" totals (linking sites, top linked pages) for events and zeit from the owner's browser. → verify: five repos carry `seo/index-history.jsonl` sorted by date, each with at least one row whose `last_crawl` is not null; the baseline file holds both tables.

### Affected Files
- `src/lib/index-history.js`, `src/commands/index-history.js` (new), `bin/seo.js`
- `src/steps/watch.js`, `src/commands/watch.js`, `src/lib/state.js`
- `src/commands/run.js`, `src/commands/improve.js`, `src/lib/config.js` (comment)
- `src/lib/dashboard.js`, `src/commands/dashboard.js`, `src/lib/projects.js` (only if depth is short)
- `test/index-history.test.js`, `test/index-history-cmd.test.js` (new); `test/watch-step.test.js`, `test/state.test.js`, `test/run-pipeline.test.js`, `test/dashboard.test.js`, `test/dashboard-cmd.test.js`, `test/improve-cmd.test.js`
- `README.md`, `CLAUDE.md`, `docs/index-baseline-2026-12.md` (step 7)

### Conventions
- State files go to the default branch with `[skip ci]` through `commitState` (`src/lib/state.js:33-49`, `CLAUDE.md:9,154-170`); the branch is not always `main` (`CLAUDE.md:102`).
- Secondary checks only warn (`src/steps/watch.js:411-420`); dependencies are injected as defaulted parameters (signature at `src/steps/watch.js:381`).
- Tests: vitest, `npx vitest run test/<file>.test.js` (`CLAUDE.md:29`); reuse the mock harness of `test/run-pipeline.test.js`, fakes only at API boundaries.
- Code, comments, CLI output in English.

## Edge Cases
- Quota-cut run: rows with `unchecked > 0` are skipped, so a bad day never looks like a deindexing.
- Sitemap grows or shrinks: `total` changes, a row is written; the dashboard shows the share.
- Backfilled rows carry no crawl recency; the dashboard prints "n/a" for them and for sites without 28 days of history.
- A paused site with an open revert: reverts still run (`auto_revert` governs them).
- CLI code is `main` for every site (`README.md:118`): steps 2 and 5 go live for all five sites at merge. Unpaused sites change only by the extra state file.
- A local backfill from a stale clone would overwrite newer rows: step 7 pulls first, and the merge keeps existing rows.

## Known Costs
- No documented test shows what moves a page out of "Crawled - currently not indexed"; the learning plan's index rule is that test on these sites.
- Keeping the history file and backfill (product challenger proposed dropping both): one command, one state file in five repos and five backfill commits, in exchange for a trend and real crawl recency, which the snapshot alone cannot give.
- A paused site gets no resubmit after a real technical fix; the owner unpauses or submits the sitemap by hand.

## Done Criteria
- [ ] `npx vitest run test/index-history.test.js test/index-history-cmd.test.js test/watch-step.test.js test/state.test.js test/dashboard.test.js test/dashboard-cmd.test.js test/run-pipeline.test.js test/improve-cmd.test.js` → exit 0 (the full suite runs once in `/ship`, `CLAUDE.md:29`)
- [ ] `node bin/seo.js index-history --help` → exit 0
- [ ] `grep -n "paused" src/commands/run.js src/commands/improve.js src/steps/watch.js` → matches in all three
- [ ] `git diff --stat d550de2..HEAD -- src/prompts src/lib/watch.js src/lib/queue.js .github` → empty
- [ ] `git status` → only files from the affected-files list

## STOP Conditions
- The named locations do not match the descriptions (drift).
- A verify criterion fails twice after a serious fix attempt.
- The fix needs a prompt file, the reusable workflow, `n8n/`, `saveIndexStatus` or the alert rules.
- `checked.current` does not carry fresh `lastCrawlTime` values (then crawl recency needs another source; report).
- Adding the history file to `STATE_FILES` changes what a full `seo run` commits in a way `test/state.test.js` forbids.

## Validation of the Bet
These are review dates, not commitments: nothing is reverted automatically. Owner decision 2026-11-30: the three sites are optimised again once the learning plan (`2026-11-30-measurement-and-learning-loop.md`, step 15) is live, with index rewrites measured on index status and stopped by that plan's index rule when they bring no gain. `paused` stays the switch for a deliberate stop.
- **zeit**, 2027-01-15, fixed 10 URLs of `apps/zeit/app/seo/baseline-2026-10-07.md`. 6 or more indexed with `/`: keep the weekly run. 4 or 5: review again on 2027-03-01, no change. 3 or fewer: the owner chooses between ending SEO work for zeit and building pages strangers use and share, as the guest pages do for events; the Links comparison of step 7 (events against zeit) is the evidence for that choice. The earlier plan's "investigate the subdomain" branch is closed. From the unpause on, the 10 fixed URLs are no longer untreated (index rewrites may touch them): the review then reads the count as the result of time plus rewrites, and the learning plan's index rule, not this count, says whether the rewrites helped.
- **topf-secret**, 2027-03-01, all sitemap URLs. `/` plus half of the recipe pages indexed: keep the overlays running. Fewer than 3 indexed: the owner decides on `RECIPE_PAGES_INDEX=0`. In between: review again on 2027-05-01.
- **sprachverliebt**: observed only (three pages, no decision attached).

## Maintenance Notes
- FAQ rich results ended 2026-05-07; `faq` frontmatter stays for readers. A future prompt change may drop the "People Also Ask" framing.
- New state files must be added to `STATE_FILES` and, when the watcher writes them, to the subset in `src/commands/watch.js`.

## Open Questions
- Scope (answered 2026-11-30): measure, test and keep optimising on all sites; see the learning plan.
- Step 7 needs the owner's Search Console session for the Links report (not in the API).

## Challenge Result
19 raw concerns, 12 after dedupe.
- **Accepted:** frozen `lastCrawlTime` and `unknown` counted as indexed (architecture + risk): history is built from `checked.current`, `unknown` set aside, backfilled rows carry no crawl fields.
- **Accepted:** crawl fields would cause a daily commit (architecture + risk): change key is the counts only, plus the weekly heartbeat.
- **Accepted:** backfill ordering and clobbering (architecture + risk): merge by date, sorted rewrite, pull before backfill, UTC dates.
- **Accepted:** `seo improve --slug` on a paused site would silently do nothing (architecture + risk): only the untargeted call is gated, `--force` dropped, idle report written.
- **Accepted:** launch grace lifts the `new_page` brake, discards paid assessments, re-triggers a resubmit just before the review date, and has no beneficiary (sprachverliebt has 3 URLs, below `SITE_MIN_URLS`; topf-secret is paused) (architecture + risk + product): the grace period is removed; `paused` stops resubmits instead; the sibling plans lose their `launched` step.
- **Accepted, then withdrawn:** sprachverliebt is not paused (risk): its plan set `paused: true`; removed on 2026-11-30 (owner decision).
- **Accepted:** test duplication and two wrong line references (architecture): `test/run-pipeline.test.js:942` extended; `run.js:582`, `commands/watch.js:45`.
- **Accepted:** validation bands had gaps and non-decisions (risk + product): middle bands defined, dates named reviews, sprachverliebt observed only.
- **Accepted:** indexing is a lagging signal (product): `impressions28` under `--live`.
- **Accepted:** the Links report had no consumer (product): named as evidence for the zeit review.
- **Rejected:** none.
- **Evaluation (2026-11-30), merged:** done criterion names the affected test files instead of `npm test`; paused skips show in the run report; backfill goes through `summarize` and names the shallow check; step 7 waits for one live watcher run per site. Step 5 has no dependency on steps 1 to 4 and may ship first as its own PR, because it is the step that stops spend. Not merged: dropping the "history file is in the watch subset" test (it pins the only thing that makes the watcher commit the file; a miss would be silent). Turning the backfill command into a local script belongs to the item below.
- **Zur Diskussion:** drop the history file and the backfill and keep only a dashboard table over the current snapshot (product; saves one command, one state file in five repos, five backfill commits). Kept for now: the snapshot's crawl dates are frozen, so without history the dashboard cannot show whether Google still crawls a site. Owner 2026-11-30: history is wanted. Settled, kept.

## Delegate spec

## Task: Index history, cross-site dashboard and a real pause in seo-cli
**Goal:** `npm test` green with the new tests; a paused config makes no LLM, SerpAPI or resubmit call; `seo dashboard` prints an Index table for all projects under `SEO_PROJECT_ROOTS`.
**Context:** Repo `~/Developer/apps/seo-cli`, branch from `main` at `d550de2`. Watch flow `src/steps/watch.js:381-443` (index check :386-391, resubmit :356-363); live entries from `src/steps/index-check.js:36`; frozen crawl times `src/lib/index-status.js:94-111`; `isIndexed` :135; state commit `src/lib/state.js:15,33-49`; run flow `src/commands/run.js:559,582-587`; dashboard `src/lib/dashboard.js:215-254`; paused test `test/run-pipeline.test.js:942`. Conventions: injected dependencies, secondary checks only warn, vitest with fakes at API boundaries, English.
**Affected files:** as listed under "Affected Files".
**Out of Scope:** `src/prompts/*` (byte-identical), `saveIndexStatus` (keeps unchanged days commit-free), `src/lib/watch.js` and `src/lib/queue.js` (alert rules, brake), `.github/workflows/seo-reusable.yml` (pinned by SHA), `n8n/`.
**Steps:** steps 1 to 6 above, in order, each with its verify command. Step 7 is the orchestrator's.
**Done criteria (all):** the five checks under "Done Criteria".
**STOP conditions:** the five under "STOP Conditions".

## Appendix: research sources (2026-11-30)
- Mueller on site-wide "Crawled - currently not indexed" and on shrinking a site: seroundtable.com/google-crawled-discovered-currently-not-indexed-42507.html (2026-11-11)
- Mueller on quality, AI content and re-examination: seroundtable.com/google-crawled-not-indexed-quality-ai-content-41701.html (2026-07-16)
- New sites take time: seroundtable.com/google-new-sites-time-value-42489.html (2026-11-10)
- "Lost faith" after removed programmatic pages: seroundtable.com/google-lose-faith-42032.html (2026-09-07)
- Recrawl requests: developers.google.com/search/docs/crawling-indexing/ask-google-to-recrawl
- Indexing API scope (JobPosting, BroadcastEvent only): developers.google.com/search/apis/indexing-api/v3/quickstart
- Gen-AI content guidance (updated 2026-10-01): developers.google.com/search/docs/fundamentals/using-gen-ai-content
- FAQ rich results ended 2026-05-07: developers.google.com/search/docs/appearance/structured-data/faqpage
- 2026 updates (core: March, May, November; spam: March, June, August, September): status.search.google.com/summary
- Not found: any 2026 source for subdomain moves, for churn as a signal, or for a measured effect of directories and app store links on indexing.
