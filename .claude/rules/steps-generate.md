---
paths:
  - "src/steps/generate.js"
  - "src/steps/validate.js"
  - "src/prompts/generate.md"
  - "test/generate.test.js"
  - "test/validate.test.js"
  - "test/unsourced-statistic.test.js"
  - "test/strict.test.js"
---
# generate and validate

- **generate** (`src/steps/generate.js`): Calls Claude Opus (`MODELS.generate`, `GENERATE_MAX_TOKENS` = 32000, since adaptive thinking on Opus 5.6 counts against `max_tokens`; effort set explicitly to `high`, interactive calls carry the server-side `default` refusal fallback) with a prompt assembled from `src/prompts/generate.md` and a style doc.
- Outputs markdown with YAML frontmatter. Placeholders `CANONICAL_URL`, `BASE_URL`, `SITE_NAME` are replaced post-generation.
- The call goes through the Message Batches API by default (`batch_generation: true`, half the interactive price), falling back to an interactive request if the batch errors or does not finish within the wait cap; `--dry-run` forces interactive since a preview should not wait on a batch.

- **validate** (`src/steps/validate.js`): Pure function, no I/O.
- Checks frontmatter fields, meta title/description lengths, FAQ count, body word count (800-1400), keyword density, entity coverage, em-dash/emoji, umlauts written as ae/oe/ue, fabricated-claim patterns, and on every project unsourced statistics (`STATISTIC`: a share of a group such as "70 Prozent der Gäste", "8 von 10", "jeder dritte", "laut einer Studie"; advice and terms such as "Puffer von 10 Prozent" are no statistic) without a link in the paragraph or a `sources:` entry (error `Unsourced statistic`; under strict a percent-sign sentence is already `Unsourced number` and not repeated).
- The events and topf-secret assessments named exactly these invented figures; `STATISTICS_RULE` in `generate.js` tells generate and improve. Returns `{ ok, errors, warnings }`. Up to 2 generation attempts per keyword.
