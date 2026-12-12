---
name: monitoring-safe-event-intake
description: Use when triaging host events. Bound proofs before dispatch.
---

# Safe intake for monitoring event producers

Load `krebs`, `pilot`, `project-lifecycle`, `bloodbank-integration` and `monitoring-stack`. This procedure supplements their contracts; it never authorizes host changes or implementation dispatch.

## Accept existing work without manufacturing readiness

1. Read the existing tickets, comments, relations, local `.project.json`, role scope and committed launch declaration. Preserve the distinction between ordinary service failures and OOM source observations.
2. Read Bloodbank's current naming contract and schemas. Dry-run requested names with `bb-emit --check --data ''`; a proposed ticket title is not an approved event contract. Ask Bloodbank's owner to confirm canonical types, schema/SDK, count/window semantics, dedup identity and overlap rules. Publish only existing registered coordination/decision types.
3. Repair acceptance criteria in place: source scope, negative cases, bounded fixture tests, real trigger semantics, identity-correlated archive readback, trailing summary flush, exact `data.count`, bounded retry/state and independent review. An OnFailure handler must prove automatic restart behavior rather than assuming it observes each crash.
4. Require effective cgroup limits before any real OOM allocation, bounded aggregate memory/tasks/runtime and guaranteed cleanup. Abort if limits cannot be verified. A parser fixture is not proof of a real oomd kill; use isolated nested managers/VMs or report the unverified live path. Never exhaust the host or change host OOM policy to force a test.
5. Acquire one literal board-driver lease owner for the turn. Apply blocking holds and dependency relations before acceptance/triage makes a ticket dispatchable. Accept Backlog to Todo, order the queue, then add `lifecycle:triaged` as each ticket's final mutation. Never claim or dispatch implementation yourself. Release the lease before waiting for another owner.
6. Read back descriptions, preserved fields, holds, relation direction and numeric Todo sort order. Report accepted-but-held separately from ready or running. No production restart, universal drop-in or live activation is implied by source-delivery authorization.

## Recover a missing project enrollment through the supported path

When `px link --dry-run` refuses `unknown_board_mode` despite `px whoami` resolving the local board, inspect `pj list --json` and `pj info`. A local manifest can exist without registry enrollment. With scoped authorization, run `pj reindex --json` without a project-id from the canonical checkout, capture its large output to scratch, then verify `pj info <project-id> --json`. An explicit missing project-id cannot discover an unregistered manifest. Re-run dependency-link dry runs, write under the lease and verify both endpoints. Never bypass the mode guard through another API or hand-edit the shared registry.

## Recover an uncertain description write without replay

A `px task update` result of `update_unverified` can follow a successful write, including plain ASCII descriptions. Read the bound ticket once; compare normalized `description_text` with the submitted Markdown and inspect `description_html` plus protected fields. If it landed, continue only the remaining mutations. Append tool evidence to the existing Pilot issue rather than repeating the write or filing duplicate defects.

## Finish

Name the prerequisite and owning desk, link the existing tickets, and say whether owner coordination was merely published, queued, started or answered. Archive proof must use the live API's actual `correlationid` filter, an explicit time window and `total=false` where possible; unknown query parameters may be ignored. Do not mistake unrelated results or a transport receipt for owner agreement. Retain project facts with `monitoring-pm` provenance and record consequential choices with real pillar slugs.
