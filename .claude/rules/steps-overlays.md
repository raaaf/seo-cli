---
paths:
  - "src/steps/overlay.js"
  - "src/steps/validate.js"
  - "src/steps/discover.js"
  - "src/lib/catalog.js"
  - "src/lib/recipe-catalog.js"
  - "src/lib/github.js"
  - "src/prompts/overlay.md"
  - "src/prompts/recipe-overlay.md"
  - "src/steps/watch.js"
  - "src/lib/watch.js"
  - ".github/workflows/seo-reusable.yml"
  - "test/catalog.test.js"
  - "test/overlay.test.js"
  - "test/recipe-overlay.test.js"
---
# page contract, catalog, overlays

- **page contract, catalog, overlays** (shop projects, all opt-in, `src/lib/catalog.js`, `src/steps/overlay.js`, prompt `src/prompts/overlay.md`): `page_contract` in `seo.config.yaml` adds project rules to `validate` (`body_words` replaces 800-1400, `require`/`forbid` fields, `products` count, existence in the catalog and `max_overlap` against existing pages, `lowercase`, `meta_title_suffix` shortens the title limit, `facts_denylist` regexes fail unless the catalog states the match word for word), `reserved_slugs` are refused as slugs (validate and discover).
- `loadCatalog` (`catalog_url`, `safeFetch`, 10 s, once per process, shape check, `null` without the key) is the fact source: `run` loads it once and skips discover and generate while it is unreachable (improve and overlays too need it: overlays skip), `seo check` fails.
- `generate.md`, `greenfield.md` and `improve.md` get `{{catalog}}` (untrusted block) and `{{contract}}` (`pageRulesSection`, empty without configuration). `contractOptions(config, catalog, cwd, locale)` builds the extra `validate` options for run, improve and check.
- `discover` drops queries whose every page/query row sits under `/shop` (only with `overlays` set).
- Overlays: `overlays.products`/`overlays.categories` directories of `meta_title`/`meta_description`/`intro` files; `prepareOverlay` runs at the end of `prepareImprove` when no landing page qualifies (so `seo run` and `seo improve` both reach it), writes one overlay with `MODELS.default`, validates with `validateOverlay` (2 attempts, no fact-check call, the denylist against the catalog is the gate) and returns the same shape `publishImprove` takes, with a `branch` field (`seo/improve/product-<slug>`, a git ref cannot hold `:`).
- Start mode (no `/shop/` row in GSC), and any run where no shop page clears the impression floor: first catalog product without an overlay file.
- Keys `product:<slug>`/`category:<key>` (`overlayKey`/`parseOverlayKey` in `lib/improvements.js`) go into `improvements.json` and `changes.json`; `urlToSlug` maps overlay URLs to them (`overlay: true`, only when `overlays` is set), `normalizeUrl` keeps `?category=` on shop URLs, and the measure step takes controls of the same kind only.
- `seo check` routes files inside the overlay directories to `validateOverlay`.
- `watch.check_deploy: true` adds `not_deployed:<key>` alerts: `liveChecks` input of `evaluateWatch`, built from GitHub rather than the weekly-filled ledger: `listRecentlyMergedSeoPRs` (`lib/github.js`) lists PRs of `config.repo` on `seo/new/*` and `seo/improve/*` merged between 14 days and 24 hours ago, the key and URL come from the changed files (default-locale landing file of a `seo/new/` PR to its page URL, overlay file to its overlay key/URL); new pages by HEAD, 404 on two days in a row opens, overlays by GET: live when one of their fields shows (`<title>` containing `meta_title`, the meta description equal to `meta_description`, the page text containing `intro`); fields the shop sets itself (catalog `own_seo_fields`, `ownOverlayFields`) win over the file and are not compared, an overlay with only such fields closes its alert as `shadowed` (unreachable catalog: every field compared, warning).
- `prepareOverlay` never targets a product whose three fields are all the shop's own (`overlayFullyOwned`), it would not show (Lametta card, 2026-11-26 to 2026-12-21); a GitHub error is a warning and leaves the alerts alone, `ok: null` (5xx, fetch failure, no local file) decides nothing, `watch()` takes injectable `fetchPage`, `listPRs` and `now`, state `deploy_pending` exists only while a check is pending, an open alert is re-checked by its stored URL after the 14-day window and resolves on a successful check, or as `removed` when its file is gone from disk.
- Overlay pages are left out of the landing page traffic totals, and an overlay target that fails validation twice gets the normal cooldown entry with `failed: true`. The watcher clears an alert's `resubmitted_at` when its diagnosis turns `technical`, so a later fix resubmits again (still at most every 7 days).
- The reusable workflow's `op_vault` input (default `development`) names the vault of the shared `seo-cli` item; every field, the Google pair included, comes from there.

- **recipe overlays** (recipe sites without landing pages, today topf-secret; `overlays.recipes` plus `recipe_catalog_url`, `src/lib/recipe-catalog.js`, prompt `src/prompts/recipe-overlay.md`): the recipe pages come from the app's database, so their text around the recipe lives in one overlay file per recipe, `<overlays.recipes>/<slug>.md` (frontmatter `meta_title`, `meta_description`, `intro` as JSON strings so the backend reads them without a YAML parser, body = `notes`, the "Gut zu wissen" section, 2 to 4 plain paragraphs, 80 to 250 words; intro 30 to 80 words).
- Key `recipe:<slug>`, URL `<base_url><overlays.recipe_path, default /rezept>/<slug>` (`urlToSlug`/`overlayUrl`).
- Fact source is the recipe catalog (`{ version: 1, recipes: [{ slug, url, title, summary, servings, totalTimeMinutes, ingredients, steps, tags, dietTags }] }`, the published recipes as their pages show them, `loadRecipeCatalog`, 10 s, once per process).
- `validateOverlay` for a recipe: lengths (title minus `page_contract.meta_title_suffix`), no markup or links, no unsourced statistic, the recipe must be in the catalog, and every number of the text must appear in the recipe (`numbersNotInRecipe`: amounts, times, servings, step numbers; no calories, temperatures or times of its own).
- Selection in `prepareImprove`: an assessed `deindexed`/`site_not_indexed` alert whose URL is a recipe page (`recipeKeyForUrl` in `pickAssessedPage`, also `annotateFollowups`) goes straight to `prepareOverlay` with the assessment as `diagnosis`; otherwise the GSC pick finds no landing page and `prepareOverlay` takes the recipe page with the strongest GSC case, else the first recipe without an overlay.
- The assess prompt gets `RECIPE_SCOPE` for recipe pages (only the text around the recipe changes) and never asks for `merge_into`. `readLandingPages`/`getExistingPages` return `[]` without `landing_path`, so `seo run` works on such a site with `max_new_pages_per_month: 0`.
- `seo check` loads the recipe catalog for recipe overlay files.
