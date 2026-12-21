---
paths:
  - "src/lib/seasons.js"
  - "src/steps/discover.js"
  - "src/steps/improve.js"
  - "src/commands/run.js"
  - "test/seasons.test.js"
---
# seasons

## Seasons

- **Seasons:** `seasons: [{ name, peak: 'MM-DD', lead_weeks: 10, keywords: [], pages: [slug] }]` in `seo.config.yaml` (default `[]`), for sites without GSC history.
- `activeSeasons` (`src/lib/seasons.js`) returns the seasons whose window `[peak - lead_weeks * 7 days, peak]` contains today (nearest upcoming peak, year wrap works, UTC dates), nearest peak first, with `peak` as YYYY-MM-DD; malformed entries are skipped with a warning. discover scores season keywords not yet in `keywords.json` through `scoreAndSave` (same duplicate, cannibalization and slug guards, `source: 'season'`, `season: <name>`), independent of `greenfield`, never re-scoring a known keyword; the `{{season}}` placeholder of `score.md` renders empty for every other keyword.
- They count toward `max_new_pages_per_month` like any proposed keyword. improve: `pickSeasonPage` takes the first listed page of an active season that exists, is not in `exclude_slugs`, is outside the 56-day cooldown and was not successfully rewritten in the last 300 days, and it wins over the GSC pick (reason `Saison <name>, Peak <date>`, via `targetedPage`).
- `seo run` adds `report.seasons = [{ name, peak, seeded, refreshed }]` (new season keywords that were not skipped; slug of the published seasonal rewrite or null). In `seo run` a seasonal rewrite also runs in weeks that generate pages; the GSC pick stays limited to empty-backlog weeks.
- A seasonal rewrite that ends without a PR records a `failed` improvement entry (56-day cooldown, not a refresh for the 300-day rule).
