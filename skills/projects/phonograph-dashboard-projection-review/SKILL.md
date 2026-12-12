---
name: phonograph-dashboard-projection-review
description: Use for Phonograph dashboards. Prove safe source refresh.
---
# Phonograph dashboard projection review

- Reuse the shared asks-ledger linter and renderer; keep the repo adapter and reviewed quote seed in `tools/dashboard/`. Do not fork shared implementation or export full Plane snapshots.
- Select public labels from finite safe vocabularies; truncating private comments or exception text is not sanitization. Probe every public file, cached history and CLI output with synthetic canaries through the real refresh CLI.
- Recompute holds from lifecycle labels and dependency relations; unrelated latest comments cannot release an unresolved hold. Keep unsupported owners and next actions explicitly unknown.
- Match complete ticket-reference tokens when extracting dependency inputs; test prefix-colliding numbers in both comment/relation orders and reject attached token continuations.
- Verify each curated quote against its own freshly fetched source. Withdraw corrected quotes without importing replacement private text; a later outage must not resurrect withdrawn provenance.
- Exercise source initialization, shape, lint and render failures as well as fetch errors. Each publishable failure must replace an old current page with safe stale/unknown output and preserve last-success time.
- Treat Done as board completion, never live proof; cancel/reopen and newly held work must update the projection rather than freezing locally promoted stages.
- Publish only `dist/dashboard/` via artifacts share mode. Reuse the stable token/name recorded in `tools/dashboard/README.md`; publish refresh exits 0/current or 3/safe-stale, never an output-filesystem failure.
- Check the exact HTTPS page anonymously in isolated Chromium for unattended work: freshness, all drawers, Jarad waiting versus acting, dependencies, completed wording and mobile overflow. Report console exceptions separately from favicon/resource errors.
- Keep one-shot refresh-and-republish explicit; do not claim automatic freshness or install an independent recurring clock. Any recurrence belongs to Candybar.
