---
paths:
  - "src/steps/review.js"
  - "src/steps/verify.js"
  - "src/commands/verify.js"
  - "src/commands/live-check.js"
  - "src/prompts/review.md"
  - "src/prompts/verify.md"
  - "test/review.test.js"
  - "test/verify.test.js"
  - "test/live-check.test.js"
  - "test/eval/verify-history.mjs"
---
# fact-check and verify

- **fact-check** (`src/steps/review.js`): Extracts checkable claims (laws, thresholds, deadlines, customs, brand and product names, third-party prices, cited studies) and verifies them with the server-side `web_search` tool, plus the tldr of every published page in the locale for cross-page number consistency.
- It also reads the page against itself: a price corridor, lead time or calculation that the tldr, FAQ and body state differently is a medium finding, and needs no search because the page is its own evidence.
- It also receives the project's style doc (the same one `generate.js` loads): a price or pricing rule that contradicts a canonical value there is a medium finding too, and the style doc outranks the sibling-page cluster when the two disagree, since the cluster can itself be wrong.
- Corrections apply only when the quoted text matches exactly once. A high-severity finding it could not patch drops the page; everything else is patched, revalidated and logged.
- A fact check that returns no JSON is retried once with an explicit JSON-only instruction; if it still fails, `reviewPage` returns `unchecked: true` instead of an empty finding list, `run` skips the page and the keyword stays `proposed` for the next run and `improve` keeps the rewrite but opens the PR with a warning that the facts were not checked.
- Off via `fact_check: false`, skipped in dry runs.

- **verify** (`src/steps/verify.js`, prompt `src/prompts/verify.md`, `src/commands/verify.js`): the gate's independent second fact pass on the final PR head, no access to the first pass's findings, `quality: strict` only (others: `skipped`, exit 0).
- Reuses `runJsonCheck`, `parseFindings` and `applyFindings` from `review.js`.
- Rules: derived numbers are recomputed, law claims need the official wording in `statute_checks` (an entry without a quote becomes a blocking finding; a claim the model cannot quote is hedged by a patch instead, so a failed EUR-Lex/BMF fetch can drop a correct reference), verify gets `webFetch` and 20 searches/fetches per call (`VERIFY_MAX_SEARCHES`, the statute page itself from gesetze-im-internet.de), third-party prices need the vendor's page today (else the patch removes the figure).
- Every finding is blocking unless patched; a quote that recurs is replaced everywhere only when the finding sets `replace_all`. At most 2 rounds per page (round 2 only after a patch), `assertBudget` before each call, a verifier that cannot run or answers twice without JSON blocks (exit 3).
- Missing files (`--merge-from`), overlays and markdown outside the landing directories are skipped. `--commit` writes the patches through `commitToBranch` and prints `VERIFY_HEAD_SHA=<sha>`; `--pr` replaces the section between the `seo-verify` markers in the PR body (read-modify-write through `gh api`).
- Gate status `fact_blocked` (see `seo-reusable.yml`) is exit 3, a failed push, or a patch that breaks `seo check`. A `GITHUB_TOKEN` push triggers no PR workflow: a project with PR CI would hit `checks_timeout` (none today).
- `page_contract.forbidden_claims` is the deterministic counterpart (regexes, always an error, `validate.js`). Acceptance eval: `test/eval/verify-history.mjs` (real API, not in `npm test`). `seo live-check` (`src/commands/live-check.js`) reuses the watcher's `isLive`/`fetchLive` and `expectedLive`.
