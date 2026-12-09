# Learning from traffic: a holdout group and one pooled comparison across all sites

> **Executor instruction:** Follow step by step, check each verify criterion before moving on. If a
> STOP condition occurs: stop and report, do not improvise.
>
> **Drift check (first):** `git diff --stat 09de3dd..HEAD -- src/lib/measure.js src/steps/measure.js src/lib/queue.js src/steps/queue.js src/commands/run.js src/lib/changes.js src/lib/github.js src/lib/watch.js src/steps/watch.js src/lib/state.js src/lib/dashboard.js src/commands/dashboard.js .github/workflows/seo-reusable.yml test/eval/measure-backtest.mjs`
> `09de3dd` is stage A' (branch `worktree-agent-a04269d4615991639`) on top of `4f51a5f`; every line number below is from that commit. A mismatch in a named location is a STOP.

## Meta
- Planned at: commit `09de3dd`, 2026-11-30. Replaces stages B1 and B2 of `2026-11-30-measurement-and-learning-loop.md`.
- Challengers: architecture and risk (always), product (new behaviour), simplicity (part of the scope was set by the planner). Design skipped: no UI beyond dashboard rows. Drift check: run by the orchestrator, all empty. The body runs to about 1,900 words for four stages; details are in the appendices.
- Order: stage 1 (steps 1 to 3, ends in a gate), stage 2 (steps 4 to 6, draws start collecting), stage 3 (steps 7 to 9), stage 4 (steps 10 and 11). Four `/delegate` runs; a pin bump after stage 2 starts the draws (step 12).
- Gate result (2026-11-30): stage 1 is built (`feature/pooled-learning-stage-1`, three commits on `09de3dd`), but arm (e) exited 1: two of four sites gave pairs, 76 in total, 13 picker-like (minimum 15); the spread of `y` was 0.7 to 1.1 against the assumed 0.47, and on one site 24 % of the variance lay between pseudo dates. Owner decision the same day: stage 2 starts anyway, because real holdouts are better data than pseudo pairs; the gate moves in front of stage 3. No limit was changed.

## Brief
- **Request:** "Lernen aus Traffic neu planen: Gruppenvergleich über alle Sites statt Urteil je Seite." Earlier: "mir ist nur wichtig, dass zuverlässig läuft, historie und zukunft betrachtet und permanent optimiert und testet und lernt."
- **Deepened brief:** Every GSC pick is drawn at random: three in four are executed, one is held back. Both groups are measured alike from the day of the draw, corrected for the site trend. One comparison across all sites decides per action type whether it is suspended or preferred, by a rule and group size a backtest on real data confirmed beforehand. Mail and dashboard show the state and the next possible decision. The single-page rule stays for reverts.
- **Owner decisions (2026-11-30):** the comparison runs inside every site's weekly run, which reads the other sites' ledgers through the GitHub API; the customer shop (`raaaf/shop-alex`) takes part in full, holdouts included; the queue reacts by itself (suspend and prefer). Holdout share stays one in four.

## Problem
The single-page rule calls a 1.5x lift positive in 33.9 % of cases and 13.8 % of untouched pages too (events backtest), so 41 merged changes carry no verdict. Without an untreated group, regression to the mean cannot be told from an effect. The queue order is a constant (`src/lib/queue.js:9`). A CI job sees only its own repo, so no site has enough data alone. Readings without a verdict store no page ratio (`src/lib/measure.js:192-200`), and `predictedOf` drops `source` (`queue.js:161`).

## Goal
- Backtest arm (e) on real GSC data of four sites: at the group size it fixes, the rule prefers or suspends a type without effect in at most 10 % of draws each, suspends a 1.25x lift in at most 5 %, and prefers a 1.5x lift in at least 80 %.
- Every `rewrite`, `snippet_test` and `faq` pick with source `gsc` is drawn before it starts; both arms are recorded and their `d28` reading carries the raw effect.
- One decision per key and cohort, the same on every site after at most one further run, as one sentence in the mail and with progress on the dashboard.
- `learning_blind` opens when the pool cannot be read, readings carry no raw effect, the holdout share is off, or a pool token expires within 21 days.

## Non-Goals
- Changing `verdictFor`, `isRevertCandidate` or the revert step.
- Learning effects below 1.5x: not detectable at this traffic (see Known Costs).
- An automatic rule on index outcomes: stage A' records them, step 10 shows them; a rule needs 8 outcomes per site, which zeit (4 pages) cannot reach.
- Site data or private repo names in the public repo `raaaf/seo-cli`. `d56` readings for learning.

## Out of Scope (Files)
- `src/prompts/*`, `src/steps/generate.js`, `validate.js`, `review.js`, `verify.js`, `src/steps/revert.js`: the page pipeline and reverts work.
- `src/lib/improvements.js`: draws never become improvements entries (four consumers would read them as rewrites).
- `n8n/seo-trigger.json`: stale against the live n8n; the mail template changes in n8n itself (orchestrator).

## Solution

### Approach
Randomisation removes what control pages could not: both groups come from the same picker, so regression to the mean hits both. The unit is the draw, not the merged change: both arms are recorded when drawn and measured from that day by one function, so a pick whose PR failed or merged late stays in its group (intention to treat). The per-page number is continuous (log of the page ratio over the ratio of the rest of the site). Arms are compared within each site and pooled; a permutation test within sites gives the error rate in both directions. Each cohort is decided once. The backtest fixes the group size before real draws exist. Decisions live in `seo/learning.json` per site and are adopted from the pool in a fixed order, so sites converge and a failed pool read changes nothing.

### Steps: stage 1 (raw effect, rule, gate)
Exact locations, rules and the verify command of steps 1 to 12 are in `## Appendix: step details`. A step is done only when its verify there passes.

1. `src/lib/measure.js`: pure `rawEffect`; `src/steps/measure.js` adds `raw` to every rewrite reading. `verdictFor` untouched.
2. New pure `src/lib/learning.js`: `compare` and `decide`.
3. `test/eval/measure-backtest.mjs`: arm (e); its result sets `MIN_TREATED` and `MIN_HOLDOUT`. Exit 1 is a STOP.

### Steps: stage 2 (draws)
4. `src/lib/queue.js`: `predictedOf` returns `source`; `drawArm` gives every eligible GSC pick its arm at each of the three places an entry can start (reserved slot, cap loop, `nextInLine`); a holdout gets status `holdout` and uses no room.
5. `src/lib/changes.js`, `src/commands/run.js`, `src/steps/queue.js`: every draw of both arms is written to `changes.draws` when it starts; a holdout is not executed and not picked again for 70 days; a draw keeps its arm for 70 days.
6. `src/steps/measure.js`, `src/lib/watch.js`: `measureDraw` measures both arms from `drawn_at`; draws are covered by `measurement_stale`; never revert candidates.

### Steps: stage 3 (pool, reaction, alert)
7. Pool and reaction: `getPoolFile` with its own read token; new `src/steps/learning.js` reads all ledgers, adopts or takes decisions and writes `seo/learning.json`; `run.js` calls it between `measure` and the queue; a suspended key is blocked, a promoted key is collected more often and wins ties.
8. `evaluateHealth`: alert `learning_blind`.
9. `.github/workflows/seo-reusable.yml`: the pool values reach only the step that runs `seo`; the notify payload gains `learning`.

### Steps: stage 4 (dashboard, docs)
10. Dashboard: sections "Learning" and "Upcoming".
11. Docs: `README.md`, root `CLAUDE.md`, `src/lib/CLAUDE.md`, `src/steps/CLAUDE.md`.

### Steps: orchestrator (each only after the owner confirms)
12. After stage 2: pin bumps, so draws start. After stage 3: tokens and pool values into 1Password, then pin bumps, then the n8n mail.

### Affected Files
Listed per stage in the three tasks of the Delegate spec.

### Conventions
In `## Appendix: conventions` (pure rules in `lib`, I/O in `steps`, secondary steps never fail a run, no secret in any output, named test files only).

## Edge Cases
Nine cases, each bound to a test or a report line, in `## Appendix: edge cases` (failed or late PRs, pages changed by something else, pages that leave GSC, a suspended key's free slot, two sites deciding at once, sites without a ledger, paused sites, changes merged before this plan).

## Known Costs
Full list in `## Appendix: known costs`. The three that matter: one in four GSC picks does nothing for 10 weeks, on the customer shop too; the first decision per type comes after 6 to 7 months at the earliest (`faq:gsc`), a year or more for the others; only effects of about 1.5x are learned, a type that helps by 20 % is kept, not preferred.

## Done Criteria
Stage 1:
- [ ] `npx vitest run test/measure.test.js test/measure-step.test.js test/learning.test.js` → exit 0
- [ ] the backtest command of step 3 → exit 0, tables in the report, `MIN_TREATED`/`MIN_HOLDOUT` equal the printed size (open: exit 1 on 2026-11-30, both constants are `null`; must hold before stage 3)
- [ ] `grep -n "MIN_CONTROLS = 12\|MAX_DISPERSION = 4" src/lib/measure.js` → two matches
- [ ] `git status` → only stage 1 files

Stage 2:
- [ ] `npx vitest run test/queue.test.js test/queue-step.test.js test/run-pipeline.test.js test/changes.test.js test/measure-step.test.js test/watch.test.js` → exit 0
- [ ] `git diff 09de3dd -- src/lib/improvements.js src/steps/revert.js` → empty; `git status` → only stage 2 files

Stage 3:
- [ ] `npx vitest run test/queue.test.js test/queue-step.test.js test/run-pipeline.test.js test/learning-step.test.js test/watch.test.js test/watch-step.test.js test/state.test.js` → exit 0
- [ ] `actionlint .github/workflows/seo-reusable.yml` → exit 0; `grep -n "group: seo-" .github/workflows/seo-reusable.yml` → one match
- [ ] `grep -rn "GITHUB_TOKEN" src/steps/learning.js` → no match
- [ ] `node /Users/rafael/Developer/apps/seo-cli/bin/seo.js run --dry-run --report /tmp/seo-dry.json` in `/Users/rafael/Developer/apps/events` → exit 0, `jq -r '.learning.summary' /tmp/seo-dry.json` prints one line of at most 200 characters
- [ ] `git status` → only stage 3 files

Stage 4:
- [ ] `npx vitest run test/dashboard.test.js test/dashboard-cmd.test.js` → exit 0
- [ ] the two greps of step 11 → as stated; `git status` → only stage 4 files

## STOP Conditions
- The named locations do not match the descriptions.
- A verify criterion fails twice after a serious fix attempt.
- The backtest exits 1 or cannot reach GSC: report the tables, tune nothing, do not start stage 3 (stage 2 may run, owner decision 2026-11-30).
- A change is needed in `verdictFor`, `isRevertCandidate`, `src/prompts/`, the page pipeline, `src/steps/revert.js` or `src/lib/improvements.js`.
- Draws cannot be kept out of `changes.entries` without touching brake, recrawl or assessment code.

## Validation of the Bet
- **Works when:** by 2027-03-31 the line over all GSC picks rests on at least 40 treated and 12 held-out draws with a raw effect, each site's holdout share lies between 15 and 35 %, no `learning_blind` is open, and all sites show the same decisions.
- **Owner decides when:** that line shows an effect at or below 1.0 with a lower-tail p of at most 0.05: the owner is asked whether GSC picks pause. Nothing acts on the line by itself.
- **Rollback when:** the backtest rerun on 2027-03-31 prefers a type without effect in more than 20 % of draws: stop passing `learning` to `buildQueue` and `collectCandidates`; draws and readings stay. `learning.holdout: false` stops new draws on one site.

## Maintenance Notes
Five rules (new GSC queue type, changes to the rule, a new site, token renewal, the picker proxy) in `## Appendix: maintenance notes`.

## Open Questions
- The backtest needs local Google credentials; assumed: `GOOGLE_APPLICATION_CREDENTIALS` as in the earlier backtest (owner told, not confirmed).
- Tokens of the organisation `rafaelalex-dev` may need an approval there; checked in step 12.
- `docs/plans/` is tracked in the public repo and this plan names private repos: assumed it stays uncommitted until the owner says otherwise.

## Challenge Result
29 concerns from four challengers (architecture, risk, product, simplicity), 22 after dedupe: 18 accepted (three in part), 1 rejected, 1 part deferred, 3 scope cuts left to the owner. Six were convergent. One line per concern in `## Appendix: challenge result in full`.

- **Zur Diskussion** (hooks in the appendix):
  - Build stage 3 later (simplicity): nothing to decide for about 6 months; must ship by 2027-02. Kept now.
  - Drop "Upcoming" and the index-outcome line on the dashboard (product + simplicity): no rule consumes them.
  - Drop the line over all GSC picks (simplicity) against making it the headline (product). Kept as headline.
  - Suspend only, no preferring (simplicity): contradicts the owner's "suspend and prefer". Kept.
  - Planner's own cut: no automatic rule on index outcomes.

## Delegate spec

## Task: Stage 1, raw effect, pooled comparison rule and its backtest gate
**Goal:** the stage 1 done criteria hold; the backtest exits 0 and fixes the minimum group size.
**Context:** Repo `/Users/rafael/Developer/apps/seo-cli`, on top of commit `09de3dd`. Verdict rule `src/lib/measure.js:189-209` (constants :12-21, `buildControls` :166-181), measure step `src/steps/measure.js:82-121` (page maps :38-51, `touched` :106-108), backtest `test/eval/measure-backtest.mjs` (`collectPairs` :154-177, picker flag :172-174, `nullSimulation` :204-222, seeded `rng`, per-site `cache`). Conventions: `## Appendix: conventions`.
**Affected files:** `src/lib/measure.js`, `src/steps/measure.js`, `src/lib/learning.js` (new), `test/eval/measure-backtest.mjs`, `test/measure.test.js`, `test/measure-step.test.js`, `test/learning.test.js` (new)
**Out of Scope:** `verdictFor`, `isRevertCandidate`, everything listed for stages 2 and 3, and the files under "Out of Scope (Files)".
**Steps:** steps 1 to 3 above, in order, each with the details and verify command from `## Appendix: step details`; rules and protocol in the appendices after it. Step 3 needs Google credentials; without them stop after `node --check` and report. The backtest tables go into the report, never into a commit or PR text.
**Done criteria (all):** the four stage 1 checks.
**STOP conditions:** the five under "STOP Conditions".

## Task: Stage 2, draws of both arms and their measurement
**Goal:** the stage 2 done criteria hold.
**Context:** on top of `feature/pooled-learning-stage-1`; the backtest gate is not a precondition here (Meta, gate result). Queue `src/lib/queue.js:88-161` (`blockedReason` :111-119, loop :129-140, reserved slot and cap :142-147, `nextInLine` :156, `predictedOf` :161), candidates `src/steps/queue.js:25-94` (`claimed` :29), run `src/commands/run.js` (`whyOf` :67, queue :629-637, `runEntry` and execution :686-716, warning :756-759, seasons :775), ledger `src/lib/changes.js:18-52`, measure loop `src/steps/measure.js:127`, `overdueReadings` in `src/lib/watch.js`.
**Affected files:** `src/lib/queue.js`, `src/steps/queue.js`, `src/commands/run.js`, `src/lib/changes.js`, `src/steps/measure.js`, `src/lib/watch.js`, `test/eval/measure-backtest.mjs`, the matching test files (`test/queue-step.test.js` new if absent)
**Out of Scope:** as stage 1, plus `rawEffect`, `compare`, `decide` and their constants (changed only with a backtest rerun), and everything of stage 3.
**Steps:** steps 4 to 6 above, in order, each with the details and verify command from `## Appendix: step details`; edge cases in `## Appendix: edge cases`.
**Done criteria (all):** the two stage 2 checks.
**STOP conditions:** the five under "STOP Conditions".

## Task: Stage 3, pool across sites, queue reaction, alert
**Goal:** the stage 3 done criteria hold.
**Context:** as stage 2, on top of it, and only after the rerun of arm (e) with real holdouts exited 0 and set `MIN_TREATED`/`MIN_HOLDOUT`. GitHub client `src/lib/github.js:9-19,208-219`, state `src/lib/state.js:17`, candidates `src/steps/queue.js:71-86`, run `src/commands/run.js` (`measure` :540, `collectCandidates` :629, report :801), health `src/lib/watch.js:422-438` and its caller `src/steps/watch.js:531`, workflow `seo-reusable.yml:78-80,110-176,232,563-624`, child environment allowlist `src/lib/claude-code.js:113-125`.
**Affected files:** `src/lib/github.js`, `src/steps/learning.js` (new), `src/lib/state.js`, `src/lib/queue.js`, `src/steps/queue.js`, `src/commands/run.js`, `src/lib/watch.js`, `src/steps/watch.js`, `.github/workflows/seo-reusable.yml`, the matching test files (`test/learning-step.test.js` new)
**Out of Scope:** as stage 2, plus the dashboard and all docs (stage 4). Step 12 is the orchestrator's.
**Steps:** steps 7 to 9 above, in order, each with the details and verify command from `## Appendix: step details`.
**Done criteria (all):** the five stage 3 checks.
**STOP conditions:** the five under "STOP Conditions".

## Task: Stage 4, dashboard and docs
**Goal:** the stage 4 done criteria hold.
**Context:** as stage 3, on top of it. Dashboard `src/lib/dashboard.js:264`, `src/commands/dashboard.js:33`; shape of `seo/learning.json` and of `changes.draws` in the appendices.
**Affected files:** `src/lib/dashboard.js`, `src/commands/dashboard.js`, `test/dashboard.test.js`, `test/dashboard-cmd.test.js`, `README.md`, `CLAUDE.md`, `src/lib/CLAUDE.md`, `src/steps/CLAUDE.md`
**Out of Scope:** every other file under `src/` and the workflow.
**Steps:** steps 10 and 11 above, each with the details and verify command from `## Appendix: step details`.
**Done criteria (all):** the two stage 4 checks.
**STOP conditions:** the five under "STOP Conditions".

## Appendix: step details
- **Step 1.** `src/lib/measure.js`: pure `rawEffect({ target, site })`, both `{ before, after }`: `null` when `target.before.impressions < MIN_TARGET_IMPRESSIONS`; metric as `verdictFor` (:195-196); returns `{ metric, r, site_r, log }` with `log = ln(r / site_r)`, both ratios `(after + 1) / (before + 1)`. `src/steps/measure.js`: for rewrite kinds, `site` is the sum over `baselinePages` plus `baselineOthers` (and the after maps) without `touched` and the target's URLs; the reading returned at :120 gains `raw`. `verdictFor` is untouched. → verify: `npx vitest run test/measure.test.js test/measure-step.test.js` green with new cases (raw on positive, neutral, `control`, `dispersion` readings; `null` under the volume floor; none on `overlap`, `missing`, kind `new`); `git diff 09de3dd -- test/measure.test.js` shows additions only.
- **Step 2.** New pure `src/lib/learning.js`: `compare(units, { seed })` and `decide(result, minimums)`, rules in `## Appendix: rules of learning.js`. Exports `RULE_VERSION = 1` and the seeded PRNG, which arm (e) of the backtest imports instead of its own copy (`measure-backtest.mjs:54`). → verify: `npx vitest run test/learning.test.js` green, one test per branch (stratum without both groups ignored, clamp, weights, deterministic p values for a seed, `promoted`, `suspended`, `kept`, an effect below 1.0 without a low p is `kept`, below the minimums).
- **Step 3.** `test/eval/measure-backtest.mjs`: arm (e), protocol in `## Appendix: backtest arm (e)`, built on `rawEffect`, `compare` and `decide`; exit 1 when no group size passes. → verify: `node --check` exit 0; then `node test/eval/measure-backtest.mjs /Users/rafael/Developer/apps/events /Users/rafael/Developer/web/rafaelalex.de /Users/rafael/Developer/kunden/alex/shop /Users/rafael/Developer/apps/zeit/app` exits 0 and prints the smallest passing size; set `MIN_TREATED` and `MIN_HOLDOUT` in `learning.js` to it. Exit 1 is a STOP with the tables.
- **Step 4.** `src/lib/queue.js`: `predictedOf` (:161) also returns `source`. Pure `isHoldout(slug, isoWeek, type)`: sha256 of the three joined by `|`, first byte mod 4 is 0. Pure `drawArm(entry, { draws, exempt, today, config })`: `null` (not drawn) unless the entry is `rewrite`, `snippet_test` or `faq` with source `gsc`, its slug is not in `exempt`, and `config.learning?.holdout !== false`; otherwise the `arm` of a stored draw of the same slug and type younger than 70 days, else `holdout` or `treated` by `isHoldout`. `buildQueue` takes `draws` and `exempt` (a `Set` of slugs; `run.js` builds it once from `activeSeasons(config.seasons)` as at :775, never inside the queue, because `activeSeasons` takes a `Date` and warns on every call). Every eligible entry gets `arm`. One helper decides a start, and only for an entry that would be chosen at that moment (room is free): an entry with arm `holdout` gets status `holdout`, is not chosen and does not count in `chosen`, so the room stays free; behind a full cap a holdout-arm entry stays `deferred` with reason `cap` exactly like a treated one, so both arms are recorded under the same condition. The helper it is used for the reserved slot (:144, the next `AUTO_TYPES` entry then takes it) and in the cap loop (:145-147, the next eligible entry moves up); a holdout's `touches` stay in `taken` (:136). Entries deferred by the cap keep their `arm`; `nextInLine` (:156) returns them with it. → verify: `npx vitest run test/queue.test.js` green with new cases (draw deterministic, 20 to 30 % over 400 slugs; no room, draft or reserved slot used by a holdout; sibling cannot edit the page; season page, alert-sourced rewrite and `overlay` never drawn; a stored draw's arm wins over the hash; `learning.holdout: false` draws nothing; cap-deferred entry carries its arm; with no room left a holdout-arm entry is `deferred`, not `holdout`; with room 1, two holdout-arm entries ahead of a treated one give two holdouts and one chosen).
- **Step 5.** `src/lib/changes.js` (:20-22): `draws: []` beside `entries`, missing key loads empty. `src/commands/run.js` (:686-716, :756-759): when an entry with an `arm` starts (first line of `runEntry`, and for a `holdout` entry instead of running it, also when it comes from `nextInLine`) and no draw of its slug and type younger than 70 days exists, append `{ id: 'draw:<slug>:<type>:<date>', arm, key: '<type>:gsc', slug, type, urls, drawn_at: today, baseline: null, readings: { d28: null } }`. A treated draw is written before `prepareEntry`, so a failed or unopened PR keeps its unit. A holdout is not prepared and not counted by the not-opened warning. Nothing is written on a dry run. `src/steps/queue.js:29`: `claimed` starts with the slugs of `holdout` draws younger than 70 days, so no picker takes them; a treated draw whose PR failed may be picked again and runs without a new draw. → verify: `npx vitest run test/run-pipeline.test.js test/changes.test.js test/queue-step.test.js` green (no LLM call and no PR for a holdout; one draw per started entry of each arm; a failing `prepareEntry` still leaves the treated draw; a holdout reached through `nextInLine` is recorded and skipped; a second run in the window writes no second draw; holdout slug skipped for 70 days; old `changes.json` loads).
- **Step 6.** `src/steps/measure.js`: `measureDraw(draw)`, the only path for both arms: windows from `windowsFor(draw.drawn_at)`, `d28` only, reading `{ measured_at, window, raw, reason? }`, no verdict. `raw` is `rawEffect` as in step 1; `reason: 'overlap'` and `raw: null` when an entry of `changes.entries` touching its URLs merged between baseline start and window end, except, for a treated draw, the first entry of the same slug and `predicted.type` merged on or after `drawn_at`; baseline at or above the volume floor and no row after: `raw.log = -ln 4` with `raw.missing: true` (both arms); under the floor: `raw: null`, `reason: 'volume'`. The loop (:127) takes entries and draws in one list ordered by due date, so `maxReadings` and the deadline (:138) cut both alike. A draw is never a revert candidate. `overdueReadings` (`src/lib/watch.js`) covers draws. `test/eval/measure-backtest.mjs`, arm (e): holdout draws of the given project dirs with a `d28` `raw` join the pairs as picker-like pairs (they are untouched pages a real picker chose), so the rerun before stage 3 rests on real picks; `node --check` exit 0. → verify: `npx vitest run test/measure-step.test.js test/watch.test.js` green (treated and holdout draw with equal data get equal `raw`; treated draw is not `overlap` because of its own entry, but is because of a second one; holdout is `overlap` when its page is changed; missing page reads the floor in both arms; with `maxReadings: 1` the earlier due item is measured whichever list it is in; overdue draw opens `measurement_stale`).
- **Step 7.** Pool. `src/lib/github.js`: `getPoolFile({ repo, path })` with its own client from `SEO_POOL_TOKEN_<OWNER>` only, never `GITHUB_TOKEN_<OWNER>` (:10-16 would then route this repo's writes through a read token); it asks for the raw media type (the JSON form returns empty content above 1 MB); it may share the request code of `getFileAt`; a repo probe tells "unreadable" (throws; a token without access answers 404 like a missing file, :208-218) from "file missing" (`null`). New `src/steps/learning.js`: `learn({ config, cwd, today, dryRun, warnings })` reads the own ledger from disk and `seo/changes.json` plus `seo/learning.json` of every other repo in `SEO_POOL_REPOS`, applies the adoption order of the rules appendix, otherwise calls `compare` and `decide`, and writes `seo/learning.json` (shape in the rules appendix, added to `STATE_FILES`, `src/lib/state.js:17`). Any unreadable repo, or no `SEO_POOL_REPOS` at all: no new decision, stored ones apply, `pool.failed_runs` counts up (only when `GITHUB_ACTIONS` is set, so a local run without pool values never opens the alert), one warning that never contains a token; counts and the report line are still computed from what was read. It copies `SEO_POOL_TOKEN_EXPIRES` (a date) to `pool.token_expires` and composes `summary`: one sentence of at most 200 characters in the language of the report's other owner-facing strings, leading with the line over all GSC picks (effect, p, group sizes), then the next possible decision, then the number of earlier changes without a comparison group. `run.js`: called after `measure` (:540) and before `collectCandidates` (:629), skipped when paused; result into `report.learning`, `buildQueue` and `collectCandidates`. Reaction: a suspended key is `blocked` with reason `learned` in `blockedReason` (:111-119), so the next eligible entry takes the slot. A promoted key (a) sorts before other entries of equal rank, after the alert tie-break and before the score (`queue.js` sort); (b) for `rewrite:gsc` or `snippet_test:gsc`, `steps/queue.js:71` collects the GSC pick also in a week that generates pages and drops it again when the picked type's key is not the promoted one; (c) for `faq:gsc`, `pickQuestionPage` (:84) runs with `limit: 2`. → verify: `npx vitest run test/learning-step.test.js test/run-pipeline.test.js test/state.test.js test/queue.test.js test/queue-step.test.js` green (adopts a foreign decision by the order; ignores another `rule` version; unreadable repo and repo without access keep the stored state; missing file is an empty ledger; empty `SEO_POOL_REPOS` decides nothing; own repo never fetched; dry run writes nothing; token never in a warning; summary within 200 characters; suspended key blocked and the next entry chosen; one test per promoted type for (a), (b), (c); a local run without pool values leaves `failed_runs` alone); `grep -n "SEO_POOL" src/lib/claude-code.js` → no match (the LLM child's environment allowlist, :113-125, must not pass the tokens on).
- **Step 8.** `src/lib/watch.js` `evaluateHealth` (:422) takes `learning` (parsed `seo/learning.json`) and `draws`; `src/steps/watch.js:531` loads both. `learning_blind` opens when the site is not paused and one holds, named in `detail.reason`: `pool.failed_runs >= 2`; `pool.read_at` older than 16 days while a run happened in the last 9; 6 or more draw readings measured in the last 90 days all lack `raw`; `pool.token_expires` is at most 21 days away; the site has 20 or more draws in the last 180 days and its holdout share is under 10 % or over 45 %. It resolves when none holds. → verify: `npx vitest run test/watch.test.js test/watch-step.test.js` green, one test per open branch and one resolve.
- **Step 9.** `.github/workflows/seo-reusable.yml`: one non-fatal load step in run mode for `SEO_POOL_REPOS`, `SEO_POOL_TOKEN_RAAAF`, `SEO_POOL_TOKEN_RAFAELALEX_DEV` and `SEO_POOL_TOKEN_EXPIRES`, without `export-env`, with an `id`; its outputs are passed as `env:` of the step "Run seo" (:232) only. The notify payload (:620) gains `learning`. The concurrency group (:78-80) stays: it is what keeps the daily watcher from overwriting a run's `changes.json`. → verify: `actionlint` exit 0; each `SEO_POOL_` name appears only in the load step and in the `env:` of "Run seo".
- **Step 10.** Dashboard (`src/lib/dashboard.js:264`, `src/commands/dashboard.js:33`): "Learning" from the newest `seo/learning.json` of all projects (the line over all GSC picks first, marked "report only"; per key: state, treated and held-out against the minimums, effect, next possible decision; the number of earlier changes without a comparison group; a warning line when the projects' files show different decisions for a key), per project and arm the draws drawn, executed (a matching entry exists), measured and dropped (`overlap`, `volume`), the median baseline impressions per arm, and "n of m pages not indexed at the change are indexed now"; "Upcoming": readings due in 14 days, draws ending, decisions ending. → verify: `npx vitest run test/dashboard.test.js test/dashboard-cmd.test.js` green with new cases.
- **Step 11.** Docs: `README.md` (draws, pool secrets with placeholder repo names, `learning.json`, alert, payload field, switch `learning.holdout`), root `CLAUDE.md` (state file table), `src/lib/CLAUDE.md`, `src/steps/CLAUDE.md`. → verify: `grep -ln "learning_blind" README.md src/lib/CLAUDE.md` names both; `grep -l "learning.json" CLAUDE.md src/steps/CLAUDE.md` names both; `grep -c "shop-alex\|rezepte-app\|portfolio-2025" README.md` is 0.
- **Step 12 (orchestrator, only after the owner confirms).** In this order: two fine-grained tokens (contents read; `raaaf`: portfolio-2025, rezepte-app, sprachverliebt, shop-alex; `rafaelalex-dev`: events, zeit), `SEO_POOL_REPOS` and `SEO_POOL_TOKEN_EXPIRES` into the 1Password item `seo-cli`; check who can edit workflows in the shop repo; then pin bumps in six repos; n8n mail prints `learning.summary`. Before that, after stage 2 is merged: pin bumps in the six repos so draws start collecting. → verify: after the next weekly run `seo/changes.json` of an unpaused site has a `draws` key; after the stage 3 bump each unpaused site's `seo/learning.json` shows `pool.failed_runs: 0` and the mail carries the summary sentence.

## Appendix: conventions
- Pure rules in `src/lib/`, I/O in `src/steps/`, injected dependencies (`watch()` takes `measureFn`, `src/steps/watch.js:436`).
- Secondary steps never fail a run: they push to `warnings` (`run.js:540` wraps `measure` in try/catch; `learn` the same).
- State is written only when it changed. Secrets are never printed, also not in errors.
- vitest with fakes at API boundaries only; run the named files, never `npm test`. English code and comments, no em-dashes.

## Appendix: edge cases
- A site with treated draws but no holdouts yet (or the reverse) adds nothing to the comparison until it has both; its counts show as progress.
- A draw whose page is changed by a season, alert, revert or second rewrite PR in its window reads `overlap` and drops out; the dashboard counts drops per arm.
- A treated draw whose PR fails, stays open for review or merges weeks later stays a treated unit measured from `drawn_at`. A later successful run on the same page uses the same draw.
- A page with a baseline above the floor and no GSC row after the draw counts as the floor (`-ln 4`) in both arms, not as missing data.
- A suspended key creates no picks and no draws; its slot goes to the next eligible entry, and when there is none the run opens fewer PRs and the summary says why. After 180 days it runs again and a new cohort starts.
- Two sites decide in the same hour from different snapshots: each acts on its own decision for one run; at the next run both adopt the one with the lowest `(decided_at, origin)`.
- sprachverliebt and topf-secret have no `changes.json` on the default branch: file missing is an empty ledger, not a failure.
- Paused sites (zeit, topf-secret) make no picks and no draws, and `learning_blind` stays closed there.
- The changes merged before this plan have no draw: counted as `legacy`, named in the summary, never decided on.

## Appendix: maintenance notes
- A new queue type that picks from GSC data must be added to the drawn types in `drawArm`, or it is never compared.
- Any change to `rawEffect`, `compare` or `decide` raises `RULE_VERSION` and reruns the backtest. Its tables go into the delegate report; the public repo gets only "passed" and the chosen size.
- A new site: add its repo to `SEO_POOL_REPOS` and to the token of its owner.
- Renewing a pool token: update `SEO_POOL_TOKEN_EXPIRES` with it.
- The backtest's picker-like pairs (top fifth by trend) only approximate what the pickers choose. On 2027-03-31 compare the standard deviation of the real holdouts' `y` with the scaled value arm (e) used; when it is larger, rerun arm (e) with it and raise the minimums.

## Appendix: known costs
- One in four GSC picks does nothing for 10 weeks, on the customer shop too (owner decision). `learning.holdout: false` in a site's config ends it there.
- Slow: about 5 GSC picks a week across the sites, most of them `faq`. The rule now tests at 5 % in both directions, so the backtest will likely fix 45 treated and 15 held out rather than 30 and 10: `faq:gsc` reaches its first decision after roughly 6 to 7 months, `rewrite:gsc` and `snippet_test:gsc` after a year or more. The line over all GSC picks together comes months earlier and is report-only.
- Intention to treat measures "picking this type", not "a merged rewrite": failed PRs and slow recrawls dilute the effect, so a real 1.5x can read as 1.25x. The rule therefore must not suspend at 1.25x, and it prefers such a type less often.
- Only large effects are learned: at the measured noise (factor about 1.6 between untouched pages) a 1.25x effect needs several hundred pages. A type that helps by 20 % is kept, not preferred.
- Stage 3 is built months before its first decision; two read tokens expire after a year at most and sit in six repos' CI, the customer's included. `learning.json` puts pooled counts and effects (no URLs, no repo names) into every site repo.
- Holdouts start before the rule is proven (owner decision 2026-11-30 after the gate failed). With the spread the first run measured, a 1.5x effect probably needs about 100 treated and 35 held-out draws per type, a year and a half at 5 GSC picks a week (planner's estimate, not a backtest result). If the rerun confirms that, per-type decisions are out of reach and only the line over all GSC picks remains.
- No automatic stop on index outcomes: unpausing zeit and topf-secret relies on `max_prs_per_run: 1` and the monthly budget.

## Appendix: challenge result in full
29 concerns from four challengers, 22 after dedupe. Convergent: units filtered on one arm only (architecture + risk), ways into the treated group without a draw (architecture + risk), decisions that differ between sites (architecture + risk), the backtest proving less than it claims (architecture + risk), suspension without a test (risk + product), "Upcoming" (product + simplicity).

- **Accepted, convergent:** treated units existed only after a merged PR and lost `missing` pages, holdouts did not; a failed pick was redrawn the next week; review sites start windows late: the unit is now the draw, recorded for both arms when it starts, measured by one function from `drawn_at`; a page gone from GSC counts as the floor in both arms; a draw keeps its arm for 70 days (steps 4 to 6, Unit rule).
- **Accepted, convergent:** the reserved slot and `nextInLine` bypassed the draw, season pages and `overlay:gsc` counted as treated without holdouts: every start path calls `drawArm`; only draws are units (step 4, Unit rule).
- **Accepted, convergent:** sites read the pool at different moments, so "deterministic" was wrong; no tie-break, no rule version; a failed secret load let one site decide alone: order `(decided_at, origin)` per cohort number, `rule` version, no decision without a complete pool (step 7, rules, edge cases).
- **Accepted, convergent:** backtest on all targets while pickers choose outliers; lift arrives at once; the 10 % limit equalled the test level: spread scaled to picker-like pairs, limits on the 95 % upper bound, test level 5 %, suspension limit moved to 1.25x (Appendix arm (e)).
- **Accepted, convergent:** `suspended` at `effect <= 1.0` without a test hit a type without effect in every second cohort and idled the weekly FAQ slot for 180 days: lower-tail p of at most 0.05 required; free slot defined (rules, edge cases).
- **Accepted (architecture):** `activeSeasons` takes a `Date`, returns objects and warns on every call: `run.js` computes the exempt slugs once and passes a `Set` (step 4).
- **Accepted (architecture):** "prefer" changed nothing for `faq` and had no test: promotion defined per type plus a tie rule (step 7).
- **Accepted (architecture):** a token without access answers 404 like a missing file; files over 1 MB come back empty; `evaluateHealth` had no learning inputs: repo probe as a verify case, raw media type, new parameters named (steps 7 and 8).
- **Accepted (risk):** validation reran a synthetic test and nothing could stop holdouts on one site: share check in `learning_blind`, baseline balance on the dashboard, switch `learning.holdout`, real numbers in Validation of the Bet.
- **Accepted (risk):** pool tokens in the whole job's environment: passed only to the step that runs `seo` (step 9); collaborators of the shop repo checked in step 12.
- **Accepted (risk):** `pool.repos` put private repo names into other repos, backtest tables into a public PR: counts and a hashed origin only; tables go to the delegate report (rules, maintenance notes, step 11).
- **Accepted (risk):** a cap on readings could starve holdouts: entries and draws are measured in one list by due date (step 6).
- **Accepted (product):** the line over all GSC picks answers "does the pipeline help" months before any type: it leads the mail sentence and Validation of the Bet; still acts on nothing.
- **Accepted (product):** the mail depended on an n8n edit outside the done criteria: `report.learning.summary` is composed and checked in the repo (step 7, done criteria).
- **Accepted (product):** token expiry was a README note: `learning_blind` opens 21 days before (steps 7, 8, 12).
- **Accepted (product):** a `promoted` decision lapsed after 180 days while a rewrite cohort needs longer: it holds until the next cohort decides; only `suspended` expires (rules).
- **Accepted (product):** history was silently undecidable: the summary and the dashboard say how many earlier changes have no comparison group and why (steps 7 and 10).
- **Accepted (simplicity):** stage 2 spanned about 20 files: split into stage 2 (draws) and stage 3 (pool and reaction). Its deferral is under "Zur Diskussion".
- **Rejected (architecture):** the daily watcher could overwrite a run's new draws in `changes.json`: run and watch are one job in one concurrency group per repo (`seo-reusable.yml:78-80`), they never overlap; a done criterion pins the group.
- **Rejected in part (architecture):** `pool.read_at` causes a weekly commit: the run commits state every week anyway, and the date has day precision. **(risk):** holdout pages inflate the site ratio: they are untreated pages and count the same way for both arms.
- **Deferred (risk):** A/A pairs of one pseudo date share shocks the draws treat as independent: the backtest prints the share of variance between dates within a site; revisit the draw protocol when it is above 10 %.
- **Zur Diskussion:**
  - Build stage 3 later (simplicity): stages 1 and 2 collect all data; the pool has nothing to decide for about 6 months, and tokens age unused. Must ship by 2027-02 to keep the validation date. Kept now, because the owner asked for a system that reacts by itself.
  - Drop the dashboard section "Upcoming" and the line on index outcomes (product + simplicity): no rule consumes them; "Learning" already shows the next possible decision. Saves part of step 10 and its tests.
  - Drop the line over all GSC picks (simplicity) against making it the headline (product): it mixes types and shows a number the rule never acts on. Kept as headline.
  - Suspend only, no preferring (simplicity): removes the upper test, one backtest limit and the wider collection in step 7. Contradicts the owner's "suspend and prefer"; kept.
  - Planner's own cut: no automatic rule on index outcomes (zeit has 4 pages, a rule needs 8 outcomes per site).
- **Evaluation (2026-11-30), all merged:** only an entry that would be chosen becomes a holdout, so both arms are recorded under the same condition (step 4); a local run never counts as a failed pool read, and a grep pins that the LLM child cannot see the pool tokens (step 7); step 12 has a verify and a pin bump after stage 2; dashboard and docs are a fourth run; the PRNG is shared with the backtest; the dashboard warns when sites show different decisions; the picker proxy is rechecked against real holdouts. Not merged: a narrower token for the shop, because the owner decided that every site's run reads the whole pool.

## Appendix: rules of `learning.js`
- **Unit:** a draw (`changes.draws`) of any pool repo whose `d28` reading has a non-null `raw`. Nothing else is a unit: entries without a draw (season pages, alert rewrites, overlays, everything merged before this plan) are counted as `legacy` only. `y` is `raw.log` clamped to plus or minus `ln 4`.
- **Cohort:** per key, cohort `n` holds the units with `drawn_at` after the `decided_at` of the decision of cohort `n - 1` (all units for cohort 1).
- **Statistic:** stratum is the repo. For each stratum with at least one treated and one held-out unit: `d = mean(y treated) - mean(y held out)`, weight `w = nt * nh / (nt + nh)`. `T` is the weighted mean of `d`; `effect = exp(T)`; `nt` and `nh` are summed over those strata.
- **p values:** 2,000 permutations of the labels within each stratum with a PRNG seeded from a hash of the key and the cohort's unit ids (sorted); `p_up` is the share with `T* >= T`, `p_low` the share with `T* <= T`.
- **Decision**, taken once per cohort, at the first run with a complete pool read where `nt >= MIN_TREATED` and `nh >= MIN_HOLDOUT`: `promoted` when `p_up <= 0.05` and `effect >= 1.25`; `suspended` when `p_low <= 0.05` and `effect < 1.0`; else `kept`. `promoted` holds until the next cohort of the key is decided; `suspended` holds until `decided_at + 180 days`, then the key runs again; `kept` changes nothing. Before the minimums the state is `collecting`.
- **Adoption:** a decision carries `{ state, cohort, treated, holdout, effect, p_up, p_low, decided_at (ISO timestamp), until, origin, rule }`; `origin` is the first 8 hex characters of the sha256 of the deciding repo's name and is copied unchanged when adopted. Per key and cohort number, the decision with the lowest `(decided_at, origin)` found in the own file or any pool file wins. Decisions with another `rule` than `RULE_VERSION` are ignored.
- **Line over all GSC picks:** `compare` over the units of all keys together, all cohorts; reported with effect, both p values and group sizes, marked "report only". No code path acts on it.
- **`seo/learning.json`:** `{ version: 1, rule, updated, summary, pool: { read_at, repos (a count), failed (a count), failed_runs, token_expires }, keys: { "<key>": { state, cohort, treated, holdout, effect, p_up, p_low, decided_at, until, origin, rule } }, all_gsc: { treated, holdout, effect, p_up, p_low }, legacy }`. No URLs and no repo names.

## Appendix: backtest arm (e)
- **Rerun before stage 3:** when the pool holds at least 15 holdout draws with a `d28` `raw` (about four months after the stage 2 pin bump), with those draws counted as picker-like pairs. The first run (2026-11-30) exited 1 on the picker minimum.
- **Pairs:** the A/A pairs of every given project dir (all targets, `d28`, as `collectPairs` builds them) with `rawEffect` computed from the cached page maps; pairs with `raw` null are dropped. Printed per site: number of pairs, standard deviation of `y`, and the share of the variance of `y` that lies between pseudo dates.
- **Spread of picked pages:** pickers choose outliers, so `s = max(1, sd(y of picker-like pairs) / sd(y of all pairs))` over all sites together (picker flag, :172-174). Fewer than 15 picker-like pairs in total is exit 1. Every `y` is scaled around its site mean by `s` before the draws. `s` is printed.
- **Sizes:** (15, 5), (30, 10), (45, 15), (60, 20) treated and held out. A size above the number of pairs is "not computable".
- **Draws:** 2,000 per size with a fixed seed: pairs drawn without replacement, each site in proportion to its share of pairs, labels assigned at random within the site in the ratio 3 to 1. For lifts 0.67, 1.0, 1.25 and 1.5, `ln(lift)` is added to the treated `y` before the clamp; then `compare` (500 permutations) and `decide`.
- **Limits per size**, each met only when the 95 % upper bound of the share (lower bound for the last) is inside it: `promoted` at lift 1.0 at most 10 %; `suspended` at lift 1.0 at most 10 %; `suspended` at lift 1.25 at most 5 % (a 1.5x effect diluted by late merges and recrawls); `promoted` at lift 1.5 at least 80 %. For information: `promoted` at 1.25, `suspended` at 0.67.
- **Result:** the smallest size inside all four limits is printed as `MIN_TREATED` and `MIN_HOLDOUT`; none: exit 1. Limits, sizes, clamp, test level and the 1.25 threshold are fixed here and never tuned on this data.
