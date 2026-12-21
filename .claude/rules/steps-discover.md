---
paths:
  - "src/steps/discover.js"
  - "src/lib/similarity.js"
  - "src/lib/cannibalization.js"
  - "src/lib/exclude-terms.js"
  - "src/lib/keywords.js"
  - "src/lib/serpapi.js"
  - "src/prompts/score.md"
  - "src/prompts/greenfield.md"
  - "test/discover.test.js"
  - "test/similarity.test.js"
  - "test/cannibalization.test.js"
  - "test/exclude-terms.test.js"
  - "test/keywords.test.js"
  - "test/serp-priority.test.js"
---
# discover, greenfield, new-page cap

- **discover** (`src/steps/discover.js`): Pulls the last 28 days of Search Console data (positions 8-25, filtered by `min_impressions`). Scores each candidate keyword via Claude + SerpAPI. Saves results to `seo/keywords.json` in the target project.
- Each keyword stores `serp_features` with `checked_at`; `getPending` orders by `serpPriority` (score minus 2 for informational intent with an AI Overview whose `ai_overview_cites_us` is exactly `false`, `null` means no evidence; features older than 60 days are ignored), the stored score stays unchanged.
- The SERP cache holds reference hostnames, `cites_us` is computed from the current `base_url` on read.

- Three guards keep the backlog free of duplicates. `lib/similarity.js` rejects a candidate whose significant tokens match an existing keyword or slug (a word-order variant such as "webdesign freelancer preise" next to "freelancer webdesign preise") before it is scored.
- `lib/cannibalization.js` counts how many of our own landing pages already rank for that exact query and rejects the candidate from two up: the query is contested from the inside, and a new page joins that fight instead of winning it.
- For everything fuzzier, the scoring prompt receives the existing slugs and titles and returns `covered_by` when a published page already answers the question; that keyword is skipped with a note.
- Separately, `exclude_terms` (`lib/exclude-terms.js`, e.g. `[webflow]`) names services the site does not offer: a keyword or greenfield slug naming one (word start, case-insensitive) is skipped before any SERP or model call, from every source, and an already proposed keyword with such a term goes to `skip` at the start of discover.
- It exists because portfolio-2025 got three honest "I don't build with Webflow" pages from GSC demand: the style doc steers the text, this list steers the topics.

Greenfield (inventing keywords without GSC demand) is **opt-in** via `greenfield: true` and off by default. An empty backlog is a valid result: it means the topic space is covered. It used to top up whenever GSC yielded fewer keywords than `weekly_cap`, which guaranteed pages every week whether or not topics existed, and is how the target projects accumulated 70 pages for about 50 topics. Greenfield suggestions pass the slug, collision and word-order checks (against each other too) before any SerpAPI search, so a dropped suggestion costs no search.

New pages are capped per project and calendar month (`max_new_pages_per_month`, default 4; Google's scaled-content-abuse policy). `newPagesThisMonth` in `lib/keywords.js` counts keywords by `pr_opened_at` (open or merged, not rejected); `reconcileState` backfills the date from the PR's creation date. At 0 left the run skips discover (no SerpAPI or scoring spend) and goes to the improve path, which does not count.
