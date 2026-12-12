---
name: pilot-owner-intake
description: Use when reconciling PX intake. Preserve holds and slots.
---

# Bounded Pilot owner intake

Load `pilot`, `krebs`, and `bloodbank-integration` first. An owner-intake request is authority for normal Backlog acceptance and triage, not implementation dispatch, protected recovery, or enabling automatic writers.

1. Run supported discovery with `PILOT_READ_ONLY=1`: `px whoami`, `px task list`, `px show` for open candidates and holds, and `px status --json`. Treat supplied historical states as hints; an already-running ticket is not a Backlog acceptance target.
2. Read the committed launch declaration and the owning role scope. Count only unheld/non-review In Progress tickets as implementation occupancy. Keep held questions and human-owned tickets completely untouched.
3. Locate the role's existing `.scripts/board-lease.py`. In Pilot it is `agents/hermes/pm/.scripts/board-lease.py`; the shared lock is `agents/hermes/pm/runtime/wip-driver.lock`. Do not accidentally create a second repo-root runtime lock. Use the launcher's exact owner or one literal `hermes:pilot-pm:<turn-tag>` for acquire/held/refresh/release. Back off on another fresh owner and release before waiting.
4. Fresh-read before each normal intake. Accept Backlog to Todo with supported `px move`; complete triage with enumerated testable criteria and `lifecycle:triaged` last. Never claim, touch working labels, start workers, clear holds, or invoke an automatic reconciliation apply. If scopes collide, add and verify a real `px link add A B --blocks` before enabling downstream triage. Select the next independent candidate rather than pretending a blocked dependency consumes a slot.
5. A description update reporting `update_unverified` may have landed. Read back through `px show`; compare the complete submitted Markdown against `description_text` and inspect stored HTML and preservation of ownership/state. Never replay merely because verification failed. A matching text readback is evidence for that intake description, not permission to weaken the CLI verifier or a provider-atomicity claim.
6. Read back accepted tickets and relations, verify old holds/questions remain unchanged, release the lease, then report execution separately: accepted/triaged, ready, gateway queued, and actually started are different facts. `px status` can describe a dependency-blocked ticket as `wait-slot`; the verified relation remains the dependency evidence. Never infer start from an ETA.
7. Reply to the requesting PM through canonical `bloodbank.agent.invocation.start`, `data.target_agent_id`, with no ticket-action context. Include precise exclusions and no-action/reply-needed wording to prevent a receipt loop. Verify the queued lifecycle receipt when claiming gateway acceptance.

## Attribution

Set event `data.repo` explicitly to `pilot`. The generic Krebs decision helper may derive `PX` from `.project.json`'s identifier when no `project_slug` exists. Do not mutate the registry-owned binding to fix it; use the canonical publisher with explicit repo data. If a bad event escaped, publish a transparent metadata correction rather than altering immutable history.

## Safety boundary

A cooperative lease and fresh read serialize cooperating PM passes only. They do not prevent a native human write racing the provider commit. Keep unsupported protected automatic writers disabled; capability/refusal implementation can proceed without pretending the server guarantee exists.
