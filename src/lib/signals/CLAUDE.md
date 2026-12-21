# src/lib/signals: signal store

`src/lib/signals/` stores external data with a TTL in the target project (`seo/signals/<name>.json`): written synchronously and only on change, entries older than twice the TTL pruned, shape-validated on read. The SERP adapter caches 30 days, `ai_overview_cites_us` is a hostname match on `ai_overview.references[].link`, and `getSerp` reads the cache before the key, budget and account checks.
