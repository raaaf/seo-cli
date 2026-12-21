---
paths:
  - "src/lib/claude.js"
  - "src/lib/claude-code.js"
  - "src/lib/models.js"
  - ".github/workflows/seo-reusable.yml"
  - "test/claude.test.js"
  - "test/claude-code.test.js"
---
# Claude backends and models

| File | Role |
|---|---|
| `src/lib/claude.js` | Anthropic SDK wrapper. Singleton client, up to 4 total attempts on 502/503/529. Top-level `cache_control: ephemeral` (the marker lands on the last cacheable block; the system prompts are below the cache minimum), so pause_turn resumes and retries read the prompt from the cache. `complete({ batch: true })` submits a single-request Message Batch, polls, and falls back to an interactive call on error (a failed poll or result read cancels the batch first), non-success, or wait-cap timeout; the batch is tried once per call, so a retry never submits a second one. The interactive call streams (`messages.stream(...).finalMessage()`); a response (batch or interactive) that ends at `stop_reason: max_tokens` throws instead of reaching `validate.js` truncated. With `CLAUDE_CODE_OAUTH_TOKEN` set, `complete()` goes through `claude-code.js` first (`SEO_LLM_BACKEND=api` or `backend: 'api'` force the API, batch is ignored there). An error repeats that call on the API; a limit without family, an auth error or a timeout switches all later calls to the API for good, an Opus/Sonnet limit only that family; after 60 minutes the process stays on the API with `batch: false`. `getLlmStats()` / `resetLlmState()` expose and clear the counters and fallbacks (`report.llm`). |
| `src/lib/claude-code.js` | `completeViaClaudeCode` and `ClaudeCodeError` (`kind`: `limit`, `auth`, `timeout`, `error`; `family` on a model-family limit). Runs `claude -p` in an empty temp dir with an env allowlist (`CLAUDE_CODE_MAX_OUTPUT_TOKENS` = `maxTokens`, at least `MIN_OUTPUT_TOKENS` 4096: the `--json-schema` tool wrapping made the judge's 304-token budget fail there) (no `ANTHROPIC_API_KEY`, `GITHUB_TOKEN`, `SERPAPI_KEY`; `MAX_THINKING_TOKENS=0` for `MODELS.judge`, as on the API path), 8 minute timeout, prompt on stdin, schema via `--json-schema`. Claude Code is pinned to 2.1.292 in `seo-reusable.yml`, installed only when the token secret exists. Token: `claude setup-token`, valid one year, rotate by replacing the secret in every project repo. |
| `src/lib/models.js` | `MODELS`: single source of truth for Claude model ids (`generate` = Opus 5.6, `default` = Sonnet 5.5, `judge` = Haiku 5.5). Consumed by `generate.js` and `claude.js`. |
