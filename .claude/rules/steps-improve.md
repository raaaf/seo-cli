---
paths:
  - "src/steps/improve.js"
  - "src/commands/improve.js"
  - "src/lib/landings.js"
  - "src/lib/improvements.js"
  - "src/prompts/improve.md"
  - "test/improve.test.js"
  - "test/improve-cmd.test.js"
  - "test/landings.test.js"
---
# improve and cluster guards

## improve

- **improve** (`src/steps/improve.js`, `src/commands/improve.js`): Runs when the backlog is empty, and standalone via `seo improve`. Aggregates live GSC page/query data per landing page of the default locale and picks the one with the strongest case.
- Scoring uses a page's *reachable* impressions, meaning those from queries at position 20 or better, not its total: the total counts long-tail queries at position 70 that no rewrite moves, and scoring on it sent the budget to pages that could not be helped (`onlineshop-erstellen-lassen`, 4690 impressions with 5 in reach, outranked `freelancer-webdesign-fuerth`, 786 with 759 in reach).
- A page with at least 30 percent of its impressions on page one whose CTR sits below half of what its position normally returns is a snippet problem (title and description); a page within reach of page one is a relevance problem; anything further out scores lowest.
- The CTR curve comes from published English-language studies, is not calibrated for German SERPs, and is used only to compare a page against itself. The rewrite gets the page's actual queries as context and may not claim services the page does not already claim.
- It also gets the project's style doc, with instructions that a price or pricing rule stated there overrides whatever figure the current page states. Rewritten slugs go into `seo/improvements.json` and are off the list for 56 days.
- The rewrite goes through the Message Batches API like `generate` (`batch_generation`), and `--dry-run` forces interactive; the fact check stays interactive because `complete()` rejects batch together with web search.
- The current page is validated first and its warnings and errors go into the prompt as `current_issues` (a headline without the keyword may be rewritten), so the rewrite fixes what the validator already flags; warnings that remain on the rewrite are listed in the PR body.
- When the rewritten page names an existing counterpart via `alternate:`, the counterpart is re-adapted from the checked rewrite (same slug, steps/checklist/faq counts must match) and ships in the same PR; if that fails twice the German rewrite is kept and the PR body says to sync by hand.
- The rewrite is split in `prepareImprove` (selection, rewrite, validation, fact check, no commit, no cooldown entry) and `publishImprove` (PR on `seo/improve/<slug>`, cooldown entry with `pr_url` only after the PR exists; `BRANCH_EXISTS` skips with a warning and sets no cooldown).
- `seo improve` runs prepare, `commitState`, publish, `commitState` (prepare sits inside the try/finally, so a budget or LLM error still writes the run log and commits state; a failing last commit is only logged and never replaces the original error); `seo run` calls the two halves itself.
- A merged rewrite PR keeps its cooldown entry (`merged_at` is set by the reconcile step), a closed one loses it.
- `seo improve --slug X --merge-from A,B` (`buildMergeFiles`, `lib/landings.js`) adds the merge to that PR: pages A and B deleted, `seo/redirects.json` entries to X (existing targets follow along), `related_pages` repointed.
- With `counterpart_locale`, the counterparts named by the merged pages' `alternate:` are deleted too and redirected to X's counterpart (else X), and `related_pages` of the counterpart locale are repointed.

Two cluster guards, added after an improve run pushed a page further into its neighbour's topic: `selectPage` drops every query another landing page ranks better for, before scoring, so a page is neither picked for nor rewritten towards impressions that belong elsewhere (the dropped ones are logged and kept on `page.foreignQueries`). For the fuzzier half, the prompt receives the slugs of all sibling pages and the instruction to trim, not extend, whatever reaches into their topics.
