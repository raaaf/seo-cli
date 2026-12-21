---
paths:
  - "src/lib/rybbit.js"
  - "src/lib/measure.js"
  - "src/lib/signals/rybbit.js"
  - "src/steps/measure.js"
  - "src/steps/improve.js"
  - "src/steps/assess.js"
  - "src/commands/run.js"
  - "test/rybbit.test.js"
  - "test/rybbit-signals.test.js"
---
# Rybbit signal

- **rybbit** (`src/lib/rybbit.js`, `src/lib/signals/rybbit.js`, opt-in `rybbit.enabled` with `url`, `site_id`, `macro_goal`, `micro_goals`, key `RYBBIT_API_KEY`): what visitors do after the click, per landing page. Active only when the config is complete and the key exists (otherwise one warning).
- `rybbitRequest` sends the key as a Bearer header, talks https only, uses `redirect: 'manual'` and treats every 3xx as an error (following a redirect would hand the key to another host); failures become `RybbitError({ method, kind, status })` with a fixed message (`key_rejected`, `rate_limited`, `unavailable`, `error`), two in a row or `key_rejected` end the Rybbit calls of the process.
- The signal store caches the raw answers 7 days under `<site>:<endDate>:<kind>:<startDate>`; the window is the last 4 complete weeks (28 days) and ends on the last full Sunday so keys stay stable for a week; a dry run reads but never writes.
- `pageStats` (pure) groups entry pages over `urlToSlug` (path variants, query, locale). "Einstiege" are sessions that begin on the page.
- A goal is `null` (not measured, never 0) when the call failed, the name is not found or the goal has no conversion on the whole site in the window; `micro` is `null` as soon as one micro goal is. AI visitors are a lower bound (referrer or `utm_source` of known AI hosts, the larger of the two per path).
- `seo run` writes `report.rybbit = { window, totals, ai_sources, pages (top 10, 5+ entries), missing_goals }` or `{ error }` (the mail shows that as a task); goal calls only for the top 10 pages and pages with 30+ entries.
- Every `d28`/`d56` reading gets a `rybbit` field (`null` on failure) and later runs fill only that field for readings with `rybbit: null` (window younger than 90 days), never the verdict.
- `improve` multiplies the score of a GSC candidate by 1.25 with 30+ entries and known zero conversions (main and side goals), and always logs the Rybbit numbers in the reason; the improve and assess prompts get an engagement block only when the page had entries.
