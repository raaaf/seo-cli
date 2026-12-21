---
paths:
  - "src/steps/generate.js"
  - "src/steps/pr.js"
  - "src/steps/counterpart.js"
  - "src/steps/counterpart-loop.js"
  - "src/steps/improve.js"
  - "src/steps/validate.js"
  - "src/commands/run.js"
  - "src/prompts/counterpart.md"
  - "test/counterpart.test.js"
---
# multi-locale and counterpart-locale

## Multi-locale support

When `config.locales` has more than one entry, `generateForLocale` runs for each locale. The `landing_path` is rewritten by substituting the locale segment (e.g. `/de/` to `/en/`). `pr.js` injects `hreflang` blocks into frontmatter for multi-locale pages.

## Counterpart-locale support

- A separate, orthogonal model from multi-locale: when `config.counterpart_locale` is set (e.g. `en`) and differs from the default locale, every successfully generated+validated default-locale page also gets a counterpart page (`src/steps/counterpart.js`, prompt `src/prompts/counterpart.md`).
- Unlike multi-locale hreflang pages, the counterpart gets its **own** slug (chosen by the model, checked for collisions across both locale directories) and both pages share the bare `/{slug}` URL space (no locale prefix), reciprocally linked via an `alternate:` frontmatter field (`linkAlternates` in `counterpart.js`).
- `validate()` accepts a `{ counterpart: true }` option that skips the German-specific denylist and source-keyword/entity checks for the adapted page while keeping structural and brand-casing checks. A counterpart failure after 2 attempts is logged and skipped.
- In `run` the pair ships together or not at all: the keyword stays `proposed` and becomes `validation_failed` (with a `note`, counter `counterpart_failures`) after the second dropped run; in `improve` the rewrite is kept and the PR says to sync by hand.
- `improve` reuses this flow through `generateValidatedCounterpart` (`src/steps/counterpart-loop.js`) with `fixedSlug`, so the existing counterpart keeps its slug.
- Both `run` and `improve` pass `matchCounts: true`, so a counterpart whose steps/checklist/faq counts differ from its source is a validation error and gets one retry (the site's landing-sync test requires equal counts).
