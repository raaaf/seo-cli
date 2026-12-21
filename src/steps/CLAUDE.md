# src/steps: the run and improve pipeline

Path-bound rules for the pipeline steps of `seo run` and `seo improve`. Cross-cutting rules, commands and the state file table: root `CLAUDE.md`. Watcher, signals and lib modules: `src/lib/CLAUDE.md`. Prompt templates: `src/prompts/CLAUDE.md`.

## Wegweiser

Step rules load by path from `.claude/rules/` (read the file directly if it is not in context):

- `.claude/rules/steps-discover.md`: Pipeline step discover: GSC demand, SERP priority, duplicate guards, greenfield opt-in, monthly cap
- `.claude/rules/steps-generate.md`: generate (model, batch) and validate (checks, unsourced statistics)
- `.claude/rules/steps-fact-check.md`: fact-check and the strict verify gate, live-check
- `.claude/rules/steps-pr.md`: gate merge rules, PR branches, BRANCH_EXISTS, sitemap/IndexNow
- `.claude/rules/steps-improve.md`: improve: page selection, rewrite, publish, merge-from, cluster guards
- `.claude/rules/steps-queue.md`: queue: ranking, locks, brake, cap, refresh, snippet_test, faq, holdout draws
- `.claude/rules/steps-overlays.md`: page_contract, shop and recipe overlays, check_deploy
- `.claude/rules/steps-measure.md`: measure readings and verdicts, auto revert, draws, track
- `.claude/rules/steps-seasons.md`: seasons for sites without GSC history
- `.claude/rules/steps-locales.md`: multi-locale hreflang and counterpart pages
