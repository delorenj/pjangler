---
name: gib-marketing-site
description: Use when changing the GIB marketing site.
---

# GreenInBetween marketing site lane

greeninbetween.com = static pages in `site/` plus a Cloudflare Worker (signup API, D1, beta-link
email) in `infra/`. No build step: `mise run site:deploy` ships the working tree as it is on disk.
Three tools pin the exact copy, so a copy change that misses one pin fails checks. Use for any
ticket touching `site/`, the signup Worker in `infra/`, or the beta-link email.

## Procedure

1. **Pin every occurrence before editing.** Grep the phrase across `site/ infra/ tools/` and update
   all of these in one commit:
   - the pages: `site/index.html`, `site/{privacy,terms,support,account-deletion}/index.html`,
     `site/404.html` (headers, hero CTA, beta section, meta/og descriptions)
   - `site/main.js` (signup success strings)
   - `infra/src/mail.js` (the beta-link email, text + html bodies)
   - `infra/test/mail.test.js` (asserts the mail's exact lines)
   - `tools/landing-check.mjs` (`want` arrays assert rendered beta-section lines verbatim; the beta
     board check lives inside the `descent` scenario)
   - `tools/copy-gate.mjs` RULES, with the prose they cite in `site/README.md` ("What the page must
     never say") and `site/DESIGN.md` ("Rules checked against the world") — rule and docs move together
2. **A fresh explicit owner instruction beats a dated check rule.** The copy gate is the repo's copy
   review, not a veto over the owner: when a ticket contradicts a pinned "never say" claim, update
   the RULES entry, the copy and the cited README/DESIGN lines in the same commit, with the new
   truth written where the rule points. Verify a rewritten regex fires on the old wording and passes
   the new before calling it done.
3. **Run the checks before landing:**
   ```bash
   node tools/copy-gate.mjs                                  # rules over pages + main.js + mail.js
   (cd infra && node --test test/*.test.js)                  # Worker + mail tests
   node tools/landing-check.mjs --serve site --out assets/review/landing/page \
     --only descent,headers,pages,contrast,form,load,overlap,sizes
   ```
   landing-check drives headless Chrome; external links are marked `external` and skipped, so
   outbound links (TestFlight, mailto) never break it.
4. **Land, then deploy.** Commit only the ticket's paths, `git pull --no-rebase origin main`, push,
   then from the main checkout:
   ```bash
   mise run site:deploy -- --dry-run   # validates bindings and the upload set
   mise run site:deploy                # applies D1 migrations, deploys Worker + site/
   ```
5. **Verify live, every time:**
   ```bash
   node tools/copy-gate.mjs --url https://greeninbetween.com/   # byte-compares live vs repo; pass, no drift
   curl -s https://greeninbetween.com/<page> | grep -o '<changed line>'   # per changed page
   mise run site:smoke                                         # live API + redirects
   ```

## Pitfalls

- **`site:deploy` ships what is on disk.** Land and push first, deploy from the main checkout, then
  prove live == repo with `copy-gate --url`; deploying a dirty or unmerged tree publishes unreviewed
  bytes.
- **The CSP refuses inline `style=`, `<style>`, `on*=` handlers and third-party loads**, and
  landing-check fails on them. Plain external `<a href>` links (TestFlight, mailto) are fine:
  navigation is not a CSP fetch.
- **`marketing/social/campaign.json` is a different gated surface** (off-site posts, gated with
  `copy-gate --file`). A "marketing site" ticket does not include it; name it as a follow-up instead
  of widening scope.
- **Regenerated `assets/review/landing/` screenshots are check byproducts.** The repo commits them
  only in dedicated review commits; keep them out of a copy-change commit.
- **Changed copy length can move layout** — always keep `overlap` and `sizes` in the landing-check
  scenarios, even for a one-line change.

## TestFlight / App Store Connect reads

Read-only TestFlight facts (beta groups, public links, build and review state) reuse the repo's own
plumbing: `native/tools/ci/testflight.mjs` exports `credentials({ admin: true })` and
`createAsc(...)`; the Admin key reads external groups, which the App Manager key 403s on.
`scripts/asc-beta-group-links.mjs` prints every beta group's public link (enabled, URL, limit).
Never write through this path from a site ticket.