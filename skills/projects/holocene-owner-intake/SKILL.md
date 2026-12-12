---
name: holocene-owner-intake
description: Use when triaging Holocene intake. Verify existing fixes.
---
# Holocene bounded owner intake

Load `krebs`, `pilot`, `project-lifecycle` and `pillars`. Normal authorized owner intake is board coordination, not implementation dispatch or rollout authority.

1. Read the live binding and board through supported read-only `px` commands. Read the committed root `.launch.yaml`; absence means steady, not an unknown launch cut. Holocene's installed role scripts live under `agents/hermes/pm/.scripts/`, not a repo-root `.scripts/`. Do not invoke or bypass the launch writer in an inactive mode.
2. Acquire `agents/hermes/pm/runtime/wip-driver.lock` with one literal `hermes:holocene-pm:<turn-tag>` owner and reuse it for every held/refresh/release. Back off on another fresh owner. Count slots using Krebs status: held and review tickets occupy none.
3. Before accepting harvested defect tickets, inspect current source, scoped Git history and existing regression tests. Harvest can file a historical defect after another ticket already repaired it. Re-run focused local tests without source edits or startup side effects; do not dispatch duplicate implementation merely because a fresh Backlog ticket exists.
4. Distinguish a source-fixed defect under an existing rollout hold from a resolved defect with completed delivery evidence. Keep the first out of repeat implementation and name the exact rollout owner; close the second with a short evidence link. Never remove the held parent's labels or revalidate its deployment by restarting anything.
5. If named candidates need no implementation, inspect the next ordinary eligible Backlog item. Bound it to authorized local source work when rollout, real configuration migration or synthesis is forbidden. Preserve the owner's goal, add enumerated testable criteria, and preserve held neighbors' contracts and assigned owners.
6. Fresh-read before writes and stop on concurrent acceptance, a hold or another working turn. Use supported `px task update --description-file`, `move ... Todo`, `rank` and label delta commands. An `update_unverified` response may follow a successful description write: compare full submitted Markdown with read-back `description_text`, inspect stored HTML and protected fields, then continue without replay if it matches. Add `lifecycle:triaged` as the final ticket mutation.
7. Save before/after reads and verify held tickets' lane, labels, owner, description, comments and ordering remain unchanged. Release the lease before observing Krebs. Ready, published, gateway queued and actually started are separate evidence levels; never infer start from an ETA or call implementation yourself.
8. For decision events use explicit `data.repo=holocene`. The generic Krebs helper can derive the board identifier instead of the repo slug. Use canonical `bb-emit` envelope identity, never emit Plane ticket facts, and use final response rather than another PM invocation when the requester forbids acknowledgement loops.

Retain durable signed project context in the `holocene` Hindsight bank; keep full machine evidence in scratch/evidence files, not ticket comments. No new clocks, profile pin changes, publication or restart is implied by intake authority.
