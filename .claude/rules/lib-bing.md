---
paths:
  - "src/lib/bing.js"
  - "src/lib/watch.js"
  - "src/lib/diagnose.js"
  - "src/lib/signals/bing.js"
  - "src/steps/watch.js"
  - "src/steps/discover.js"
  - "src/steps/generate.js"
  - "test/bing*.test.js"
  - "test/signals-bing.test.js"
  - "test/run-bing-refresh.test.js"
---
# Bing signal

- **bing** (`src/lib/bing.js`, `src/lib/signals/bing.js`, opt-in `bing.enabled`, key `BING_WEBMASTER_KEY`): a second signal next to GSC, Bing feeds ChatGPT search and Copilot.
- `bingRequest` goes through `safeFetch` (15 s) and repackages every failure into `BingError({ method, kind, status })` with a fixed message, because `safeFetch` messages carry the URL and so the key; `kind` is `key_rejected` (400 with ErrorCode 3, 401, 403), `rate_limited`, `unavailable` or `error`; two failures in a row (or `key_rejected`) end the Bing calls of the process.
- `parseBingDate` maps dates before 2000 (Bing's year 0001) to `null`, and "crawled" means a real `LastCrawledDate`.
- The watcher calls Bing live (no cache): `GetUserSites` (site missing warns once, marker `bing.site_missing_warned`), `GetCrawlIssues`, and `GetUrlInfo` for 10 sitemap URLs a day (Bing throttles it after 10 per host with ErrorCode 5 ThrottleHost, read as `rate_limited`; `bingPicks`: URLs without a stored `bing.crawled` value first, then those stored `false`, two slots always recheck URLs stored `true`; each group sorted and rotated by `dayNumber * 10 mod count`, `dayNumber` from `today`).
- Booleans land in `alerts.json` under `bing.crawled` (pruned to the sitemap, with `issues_pending`, `site_pending`, `last_ok`).
- `evaluateWatch` takes one new input `bing`: `null` (off, no key, site missing) changes nothing, `{ error }` only feeds `bing_blind`, else `{ urls, issues, crawled }` drives `bing_crawl_issues` and `bing_site_not_crawled` (2-day hysteresis). Bing never counts towards `failures`/`watch_blind` and never lands in `errors`.
- `diagnoseAlerts` takes an optional `bing` client and sets `bing: { crawled }` on the URL entries, refreshed on every run when it changed, never part of `cause`/`codes`.
- `seo run` refreshes the queries weekly (`refreshBingQueries`, filtered before storing: no `@`, 6+ digits, phone numbers, over 120 characters, tracker probes); `generate` appends `bingQuestionsFor(keyword)` to `people_also_ask` at run time, `discover` uses them in the greenfield branch before `discoverGreenfield` (`source: 'bing'`, no cannibalization check since that needs GSC page rows).
- Not used by `improve`, `measure` or `traffic_drop`.
