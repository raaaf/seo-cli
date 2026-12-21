---
paths:
  - "src/lib/ai-crawlers.js"
  - "src/lib/structured-data.js"
  - "src/lib/onpage.js"
  - "src/lib/watch.js"
  - "src/steps/watch.js"
  - "test/ai-crawlers.test.js"
  - "test/structured-data.test.js"
  - "test/watch.test.js"
  - "test/watch-step.test.js"
---
# ai crawlers and structured data

- **ai crawlers and structured data** (`src/lib/ai-crawlers.js`, `src/lib/structured-data.js`, evaluators `evaluateAiCrawlers`/`evaluateStructuredData` in `src/lib/watch.js`, `checkCrawl` in `src/steps/watch.js`; switches `watch.ai_crawlers`/`watch.structured_data`, default on, set `false` to turn off): inputs `aiCrawlers`/`structuredData` of `evaluateWatch` follow the Bing convention (`null` untouched, `{ disabled: true }` closes the alerts by `kind` with reason `<check>_disabled`).
- `ai_crawler_blocked` is about the search bots in `AI_BOTS` (training bots only in `report.ai_crawlers`): robots.txt (exact token group before `*`, longest path wins, Allow wins a tie, any 4xx allows all, 5xx unknown; judged against `/` and all sitemap paths, only for bots with `robots: true`) opens at once; the live check (home plus one rotating sitemap URL per bot UA and a browser UA, blocked = status >= 400 or challenge while the browser gets 2xx) opens on the second run in a row and only for a token in `ai_crawlers.ok_seen` (set once when the bot was live `ok`), else a warning.
- `structured_data` fetches up to 10 landing pages a day (`bingSection(urls, today, 10)`; without `landing_path` the sitemap URLs, slug = path, and a failed index check leaves the alert untouched) plus those with an open or pending finding and opens a slug on the second run in a row (`pageCheck`: `jsonld_missing`, `jsonld_invalid`, `required:<Type>.<field>` from the per-type rules in `fieldGaps` (Recipe, LocalBusiness and its common subtypes, Product with Offer/AggregateRating/Review, Event, BreadcrumbList, VideoObject, SoftwareApplication, ProfilePage, WebSite; field lists from Google's structured data docs), plus `meta_noindex` (meta robots/googlebot or `X-Robots-Tag`) and `canonical_other` from `src/lib/onpage.js`, both only for a page in the sitemap: a landing page the site keeps out of it is excluded on purpose (zeit's noindex guides), and with the sitemap unknown such a page stays undecided; cut-off body, non-2xx or no `<html`/`<title` is unknown).
- Recommended gaps (`jsonld_missing` on a sitemap-discovered page without `landing_path`, SoftwareApplication `aggregateRating|review`, FAQ items in the frontmatter without a `FAQPage` type, report only since Google dropped FAQ rich results in June 2026; Google's non-critical issues, Article and Organization fields, missing meta description, canonical, `html lang`, og:title/description/image, missing or doubled h1, WebSite and Organization/Person entity on the home page) only land in `report.structured_data.recommended` as `[{ slug, fields }]`, never in state or alerts.
- One shared fetch pool (concurrency 5, deadline 60 s, injectable `fetchBot` and `crawlDeadlineMs`); undecided fetches change nothing and warn. State holds only `ai_crawlers.{pending, ok_seen}` and `structured_data.pending`, no report, so identical runs leave `alerts.json` byte-equal.
- A changed `detail` of an open alert is returned as `updated` and lands in `report.alerts.updated`. Neither check counts towards `failures` or `errors`.
