---
name: milkshake-regression-handoff
description: Use when accepting billing regressions. Preserve safety.
---

# Accept a scoped Milkshake regression handoff

Use with `krebs`, `pilot`, `project-lifecycle`, `hindsight` and relevant BMAD skills. This procedure accepts and triages; it never dispatches implementation.

- Verify the bound board and current checkout before treating historical evidence as current. Read the completed ticket live, including owner holds; leave completed work intact and never write to a `lifecycle:human` ticket.
- Deduplicate the entire scoped board before creating a regression. Inspect plausible existing open tickets rather than using titles alone. File one narrow ticket with an idempotency key when no equivalent exists.
- Read the reproduction source and execution log before accepting the finding. Keep prior passing checks, skipped tests, sandbox limitations and unverified full-suite results separate. A missing sandbox-local reference file is not automatically an application defect, and an exit-zero skipped test is not a passing database proof.
- Preserve scratch-origin evidence outside pruned cache before another worker depends on it. Copy raw logs, the probe and the execution journal byte-for-byte into ignored owned runtime evidence; keep hashes and distinguish inspecting someone else's execution from rerunning it yourself. Check the actual journal location.
- Scope readiness to the regression: connect its acceptance criteria to current doctrine, decisions, runbook and architecture; do not regenerate unrelated sprint tracking or rewrite historical completion records.
- Acquire the existing owning board lease for short board writes with one literal owner for the entire turn. Milkshake's scaffold lives under `agents/hermes/pm/.scripts/`, not necessarily root `.scripts/`; its lock is `agents/hermes/pm/runtime/wip-driver.lock`. Accept Backlog to Todo as PM intake, rank before adding `lifecycle:triaged`, make triaged the final ticket mutation, verify and release. Never claim or manually dispatch.
- Carry the operator's prohibitions into the ticket itself so a later Krebs-dispatched turn inherits them. Milkshake's canonical checkout is editable-installed production: local repair means a non-installed isolated snapshot/worktree, not changing main without a push. Do not auto-land, deploy or restart under isolated repair authority.
- Require independent spec and quality review in the ticket even if the live scope registry does not request automatic review. That registry flag does not waive explicit acceptance criteria.
- Preview the decision builder and inspect its repo identity. If `.project.json` lacks `project_slug`, the helper can substitute board identifier `MILK` for canonical repo slug `milkshake`. Do not alter the manifest to fix one event. Correct only repo-bearing metadata in the built envelope in memory, validate against the canonical Bloodbank schema, retain that exact envelope in owned runtime and publish through the sanctioned publisher with truthful carrier identity.
- Verify decision arrival by exact event id at Candystore's `/events/<id>/raw`; do not infer durability from a successful publish or an unfiltered events page. API query parameter guesses can be silently ignored.
- Read final `px status` immediately before the receipt. Krebs can dispatch during the intake; distinguish a ready Todo ticket from an actually started implementation using its recorded invocation. State who owns the next action, preserve the lease release, and never ask for software signoff.
