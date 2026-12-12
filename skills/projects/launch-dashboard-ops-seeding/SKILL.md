---
name: launch-dashboard-ops-seeding
description: Use when seeding launch dashboards. Reconcile runtime first.
---
# Launch dashboard runtime seeding

- Read the committed `.launch.yaml`, its named contract, latest ticket comments, shared catalog, and existing `<role>/runtime/launch-dashboard.json` before drafting ops. A concurrent PM may already have a richer owner runbook. Preserve existing items, status, evidence and repo-owned launch-pass notes; use targeted `--ops` replacements rather than treating an empty snapshot as current.
- Build the ops and a proposed data file only in this profile's scratch. Use the deployed `launch-dashboard.py` `apply_ops` on a copy to inspect refusals, then `--check --data` and `--render --data --out <scratch>` for a nonpublishing preview. Rerun this against fresh runtime just before publishing.
- Keep unproven requirements as visible gaps; do not mark `met` or `na` from a ticket state, old console note or inference. Link existing agent tickets where they genuinely own a gate. A `lifecycle:blocked` ticket can be an agent blocker despite the renderer's generic “waiting on you” language: do not manufacture a human chore merely to zero the gap.
- When replacing project-specific steps, change dependents' `after` links before removing duplicates. The ops list runs in order, is capped at 40 entries and a refusal may coexist with applied siblings; inspect each receipt, then verify runtime state. `--ops` publishes even if an individual op is refused.
- Public publication is dashboard-only, not authority for Play/App Store/product/board writes. Never publish private addresses, tester identities, vault refs, sign-in codes, or ticket gist text containing those. Never check the final publish item from a submission or review status; actual store availability is separate.
- After the supported `--ops` publish, require an `ok` receipt and fetch both `index.html` and `dashboard.json` anonymously. The artifacts publisher adds a UTF-8 BOM to public HTML; compare fetched HTML after stripping the BOM with the local render, and compare public JSON byte-for-byte. Check live gap and step counts plus `--check`, and verify tracked git status did not gain your edits.
