---
name: owner-directed-rehold-recovery
description: Use when an owner answers re-holds. Verify safe requeue.
---

# Named-ticket owner disposition

Use only for an explicit owner disposition naming tickets whose new hold is solely a repeated source-publication permission question. This is not authority for a board sweep, protected automatic hold removal, source/runtime repair, or implementation dispatch. Load `krebs`, `pilot`, and the owning repo's PM guidance first.

1. Read the bound board, scope, committed launch declaration, named tickets and complete comments through `px`. Distinguish the obsolete repeated question from actual local-only/no-push instructions and product, credential, spend or human decisions. If `lifecycle:human` is present, write nothing on that ticket. If live authority conflicts, stop on that ticket and report the exact conflict rather than choosing again.
2. Verify the prior implementation invocation has actually ended using `px status <ref> --json` and its CandyStore-backed invocation records. Require a terminal outcome and end timestamp for the relevant delegation, with no pending, running or detached successor. An assistant's final response, missing `agent:working`, or historical session summary is not enough.
3. Find the role's existing board-driver lease and runtime path; never create a second repo-root lock. Acquire with the launcher's exact owner, or select one literal `hermes:<agent_id>:<turn-tag>` and reuse it for held/refresh/release. Back off on another fresh owner.
4. Fresh-read before each mutation. Record the owner's bounded execution route in a short signed comment: isolated local-only worktree, scoped edits, exact-path local commits, independent specification/quality review and evidence; no push, merge, main landing, deployment or service restart. Preserve all stronger existing restrictions and acceptance criteria. Do not rewrite historical hold questions.
5. If requeue is explicitly authorized, use the ordinary owning-PM `px release` workflow while the obsolete hold is still present. Read back Todo with the hold intact, triaged retained, existing queue order and unrelated fields unchanged. A human hold or concurrent authority change is a stop condition, not permission to retry.
6. Remove only the obsolete repeated-question hold as the final ticket mutation, through a supported label delta on a fresh read. Verify lane, preserved labels, authority comment and safety constraints. Never clear another hold merely because it shares a lifecycle label with the obsolete question.
7. Release the lease. Read-only status distinguishes ready from queued or started; Krebs alone restarts implementation. Do not claim implementation resumed from an ETA and do not invoke an acknowledgment agent turn when the caller says the final response suffices.
8. Retain evidence in the owning project memory and record the consequential decision with correct repo and actor metadata. Report recurring re-holds to the named repair owner without repairing shared prompts or runtime in this bounded operation.

A failed verifier may follow a successful write: inspect the live ticket before retrying any mutation or comment. Keep original authority and hold history intact.
