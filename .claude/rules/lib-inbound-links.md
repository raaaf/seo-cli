---
paths:
  - "src/lib/inbound-links.js"
  - "src/lib/landings.js"
  - "src/steps/link-judge.js"
  - "src/steps/pr.js"
  - "src/steps/improve.js"
  - "src/commands/links.js"
  - "src/prompts/link-judge.md"
  - "test/inbound-links.test.js"
  - "test/link-judge.test.js"
  - "test/links-cmd.test.js"
  - "test/landings.test.js"
---
# inbound links

- **inbound links** (`src/lib/inbound-links.js`, `src/steps/link-judge.js`, `buildInboundLinkFiles`/`tryInboundLinkFiles` in `lib/landings.js`, `src/commands/links.js`; switch `inbound_links: false`, default on): a new page linked out but nothing linked to it (13 of about 30 pages had fewer than 3 inbound links, 4 had none).
- Code decides eligibility, a model only judges topic. `eligibleSources` (pure) takes pages of the same locale that are not the target, do not link to it yet and have fewer than 4 `related_pages` (the cap `generate.md` asks for) and a form `addRelatedPage` can edit (no inline list, no CRLF).
- A token-overlap gate was tried first and dropped: title boilerplate (`ablauf`, `checkliste`, `price`) drove the picks even after filtering site-generic tokens.
- `judgeLinkSources` makes one `complete()` call per target with `MODELS.judge` (Haiku 5.5, `claude.js` sets thinking to `disabled` for it), prompt `link-judge.md` (slug, title and meta description per candidate in an untrusted block, no body), score 0 unrelated / 1 adjacent / 2 same need, the model lists only 1 and 2 (omitted = 0, `maxTokens` = min(8000, 256 + 48 per candidate)); code keeps only score 2, drops slugs not in the candidate list, prefers pages with fewer `related_pages` (no hubs), then input order, and takes `max`.
- The reason (at most 8 words) goes into the PR body. Invalid JSON gets one retry, then no links and a warning; any other judge error becomes the warning `Inbound links skipped` in `tryInboundLinkFiles`, the PR ships without the extra files.
- `addRelatedPage` is a text edit like `repointRelatedPages`: it appends to the existing list in its own style or inserts the list before the closing `---`.
- `createPRs` adds the edits of each new page to the PR files (`exclude` = the PR's own pages plus sources an earlier PR of the same run already edits, since sibling PRs branch from one checkout), `prepareImprove` does the same for a rewritten page with fewer than 3 inbound links (pages in the PR or deleted by a merge are neither edited nor counted).
- `seo links` plans all pages of the default and counterpart locale below 3 inbound links in one PR on `seo/links/<week>` and prints the LLM cost (existing branch: warning, exit 0; nothing to do: no PR; `--dry-run` writes no PR or page, but the judge calls are booked in `seo/budget.json`).
