---
name: flume-provision-fresh-verification
description: 'Use when repairing provision. Prove fresh reads safely.'
---

# Flume provisioning verification

- Isolate provisioning changes in a worktrunk worktree and use fake op/provider endpoints; live reconciliation needs separate owner approval because it can delete or rotate credentials.
- Model a persisted edit plus stale ordinary read in the fixture, and run the previous provision.ts via an esbuild onLoad override from `git show`; this proves the unsafe rollback without replacing tracked source or touching live providers.
- Use invocation-scoped `--cache=false` and immutable item IDs for identity item preflight/readback; verify both section-qualified Access values and unique field-ID references before binding.
- Delete only after a normal failed edit and fresh confirmed absence of both Access fields, then require successful DELETE plus GET/404 before reporting deleted; parse/read/timeout/signal/binding/receipt uncertainty must retain the token and block retries for reconciliation.
- Preflight any existing Access fields before minting, compare provider inventory and historical secret-free receipts, and never auto-clear a stranded field; repeat apply must not mint/delete replacements.
- Run normal `npm ci` in new Flume worktrees because `--ignore-scripts` can leave the git Skillex dependency without dist; initialize the existing pinned Hermes template submodule before CLI tests.
- Redirect unchanged legacy mkdtemp `/tmp` prefixes through a test-only preload into the profile TMPDIR; the main test runner hardcodes `/tmp`, so use bounded direct suite execution when scratch containment is required.
- Reproduce failing lifecycle/identity checks with the baseline provisioner before attributing them to this patch; report gateway fixture failures explicitly rather than claiming full-suite success or expanding into lifecycle repairs.
