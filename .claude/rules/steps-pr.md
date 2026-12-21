---
paths:
  - "src/steps/pr.js"
  - "src/commands/check.js"
  - "src/commands/run.js"
  - "src/lib/github.js"
  - ".github/workflows/seo-reusable.yml"
  - "test/pr.test.js"
  - "test/pr-seo-check.test.js"
  - "test/check.test.js"
  - "test/github.test.js"
  - "test/run.test.js"
  - "test/run-pipeline.test.js"
---
# gate and pr

**gate** (`seo-reusable.yml`, step "Gate"): `seo check` runs with `--baseline <default branch>`, so an error an older page already had there (a seo PR touches it only to add `related_pages`) is a warning `Pre-existing on <ref>: ...`, not a block; new pages and new errors still block. The merge goes through `PUT pulls/{n}/merge` with the verified head sha, the branch is deleted by API: `gh pr merge --delete-branch` also checks out the base branch locally and failed on the dirty working tree, which reported merged PRs as `merge_failed` and skipped deploy dispatch, sitemap submit and IndexNow.

- **pr** (`src/steps/pr.js`): One PR per keyword on `seo/new/<slug of the default-locale page>`, branched off and opened against the repo's default branch (`getDefaultBranch`), carrying all locale files and the counterpart of that keyword and nothing else (no state files, those go to `main` through `commitState`).
- `injectHreflang` runs over all pages of the run before they are grouped by keyword. The PR body has an SEO check table.
- The keyword entry stores `pr_url` and `sitemap_slugs`; the reconcile step at the next run sets it `published` when the PR is merged (closed without merge is `rejected` and never proposed again; `seo/sitemap-pending.json` is retired, `commitState` deletes it from the default branch).
- A branch that already exists (`BRANCH_EXISTS`, an open PR for the same keyword) skips that keyword with a warning and sets it back to `proposed`, one failing PR never stops the others.
- Branches never linger as orphans: a branch whose `openPR` failed is deleted right away (`deleteBranch`), and the reconcile step deletes the head branch of a PR that was closed without merge, so `BRANCH_EXISTS` only ever means a live PR.
- The gate that auto-merges such a PR also resubmits the sitemap to Google and, when `indexnow_key` is set, pushes all sitemap URLs to IndexNow (Bing, Yandex, Seznam, Naver) via `seo indexnow`.
