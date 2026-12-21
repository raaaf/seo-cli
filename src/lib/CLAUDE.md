# src/lib: watcher, signals and shared modules

Path-bound rules for `src/lib/` (and `src/lib/signals/`). Cross-cutting rules, commands and the state file table: root `CLAUDE.md`. Run/improve pipeline steps: `src/steps/CLAUDE.md`. Prompt templates: `src/prompts/CLAUDE.md`.

## Wegweiser

Topic rules load by path from `.claude/rules/` (read the file directly if it is not in context); signal store: `src/lib/signals/CLAUDE.md`.

- `.claude/rules/lib-inbound-links.md`: inbound links: eligibility, Haiku judge, `seo links`
- `.claude/rules/lib-watch.md`: index-check, daily watcher, alerts, health alerts, page history
- `.claude/rules/lib-crawl-checks.md`: watcher checks ai_crawler_blocked and structured_data
- `.claude/rules/lib-diagnose-assess.md`: index alert diagnosis, resubmit, assessment, content owners
- `.claude/rules/lib-assessed-rewrite.md`: carrying out assessments, prune proposals, followups
- `.claude/rules/lib-bing.md`: Bing second signal: errors, watcher, weekly query refresh
- `.claude/rules/lib-rybbit.md`: Rybbit engagement data: errors, cache, scoring
- `.claude/rules/lib-conversational.md`: AI-Mode query buckets, not wired into discover
- `.claude/rules/lib-claude.md`: Anthropic SDK wrapper, Claude Code backend, MODELS

## Constraints in the lib files

- GSC auth supports a service account and an OAuth2 desktop app, the token is cached at `~/.seo-cli-token.json`. Queries ask for the API ceiling of 25000 rows and warn when a response comes back at exactly that size: the old 500-row cap truncated silently and every aggregate built on it was a biased sample.
- SerpAPI searches are counted in `seo/budget.json` (per project and month, limit `budget.serpapi_per_month`, default 60); once per process the free `account.json` is read and its `total_searches_left` caps the remainder.
- `seo/budget.json` also counts `subscription: { calls, usd_equivalent }`, which is never checked against a limit; `assertBudget` throws `BudgetExceededError` (run ends `budget_exceeded`, exit 0).
- A corrupt change ledger (`src/lib/changes.js`) throws, it never reads as empty.
- `commitState` compares against the repo's default branch (`getDefaultBranch`, not always `main`: sprachverliebt uses `master`); a full commit (no `files`) also deletes the `RETIRED_STATE_FILES` still on that branch.
- `sanitizeUntrusted` (`src/lib/template.js`) strips `<<<`/`>>>` fence markers from substituted values; `fillTemplate` never re-scans substituted content.
- `SEO_THRESHOLDS` is consumed by `validate.js` and `pr.js`; `src/lib/frontmatter.js` is the one frontmatter parser.
- `createBranchAndCommit` never forces.
- Index verdicts: `PASS` is indexed, `NEUTRAL`/`FAIL` not; only an entry without a verdict falls back to Google's not-indexed wordings, listed in one place because that wording drifts.
- `MIN_TREATED` and `MIN_HOLDOUT` in `src/lib/learning.js` stay `null` until the backtest `test/eval/measure-backtest.mjs` exits 0; nothing in the run calls it yet.
