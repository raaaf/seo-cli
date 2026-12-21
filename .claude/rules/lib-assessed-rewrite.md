---
paths:
  - "src/lib/assessed-rewrite.js"
  - "src/steps/improve.js"
  - "src/steps/assess.js"
  - "src/commands/run.js"
  - "src/prompts/assess.md"
  - "src/prompts/improve.md"
  - "test/assessed-rewrite.test.js"
---
# assessed rewrite and removal proposals

- **Assessed rewrite** (`src/lib/assessed-rewrite.js`): an assessment is not a to-do list for the owner, it is carried out.
- The assess prompt lists the translation pairs (`alternate:`, `counterpartPairs`; they were taken for duplicates) and, for pages without a content owner, limits the actions to what a rewrite of the page itself can do (no merge, redirect, edits on other pages, Search Console or "wait").
- `prepareImprove` picks, after the season page and before the GSC pick, the oldest open `deindexed` or `site_not_indexed` alert with cause `clean`, actions and no `content_owner` whose page (a counterpart URL maps to its default-locale page via `alternate:`; a `site_not_indexed` alert offers its diagnosed URLs in order, one page per pick) is outside the cooldown, `exclude_slugs` and `skip` and was not rewritten since `assessed_at` (`pickAssessedPage`); the causes and actions become the diagnosis (`assessmentDiagnosis`, `improve.md` has an index-problem branch that trims sibling overlap and drops unsourced figures), `prepared.assessed` carries the alert id, a failed attempt gets the `failed` cooldown entry like a season.
- `seo run` does this also in weeks that generate pages, and when a season (or any other pick) holds the rewrite slot it prepares one extra assessed rewrite next to it (`prepareImprove({ assessedOnly, skip })`, `skip` = every page the first PR writes, so the two PRs never touch the same file; switch `assessed_rewrites: false`): events' Weihnachtsfeier and Silvester seasons would otherwise hold the slot until January.
- **Removal proposals** (`pickPrunePage`, `preparePrune`, switch `prune_proposals: false`): a page with an open `deindexed` alert (cause `clean`, no `content_owner`, no merge still to propose, no `prune_proposed_at`) that had at least 2 merged rewrites (`PRUNE_REWRITES`; failed, revert and prune entries do not count) with the last merge at least 60 days ago (`PRUNE_WAIT_DAYS`) gets one draft PR per run on `seo/prune/<slug>`: the page and its counterpart deleted and redirected (`buildMergeFiles`, no rewrite, no LLM call) to the assessment's `merge_into` or else the first indexed existing page of its `related_pages`; without an indexed target nothing happens.
- The gate holds the draft like a merge (deleting a live page is the owner's call), the alert gets `prune_proposed_at` so it proposes once, the improvements entry carries `prune: true` and never becomes a ledger entry. Report kind `prune` with `into`, followup `prune_proposed`.
- After the PRs `annotateFollowups` sets `followup` on every `report.assessments` entry: `rewritten` (with `pr_url`), `scheduled` (`not_before` = end of the cooldown), `owner`, `site` (site-wide alert) or `unmapped`; the mail shows that instead of the actions.
