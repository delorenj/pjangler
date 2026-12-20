# PJAN-254 scope, ownership and acceptance

## Component boundary and first ready slice

Pjangler PM accepts the existing PJAN-254 carrier for all Crank Earshot notifications. Belsky immediate level: every Crank notification, not an Earshot/voice-platform expansion. The implementation remains in the current shared Crank source, `~/.agents/tools/jev-clairic` (`delorenj/agents`). Krebs alone starts implementation; this intake neither launches a worker nor changes runtime behavior.

1. In a ticket-named isolated source branch/worktree, inspect `bin/crank-pane` (`officer_brief`, `run_officer`, per-binding state), `bin/crank-attention` (brief, officer execution and per-key read/backoff state), and the existing `tests/` harness. Existing officer rewake/backoff is not speech deduplication.
2. Use component BMAD planning to expose one shared policy-and-persistence seam under that same source tree. Reuse it across pane officer, attention officer and PM callers. Its caller contract must convey trusted project identity, stable logical blocker identity, evidence of an actual attended intervention, explicit resolution and delivery outcome. Do not turn untrusted prose, raw detector keys, a screen hash or a reused pane number into authorization or identity.
3. Build and exercise the seam and engine-side integration without touching the parent's files. Publish the supported invocation and result contract in ticket-owned component documentation so PMs and Root's integration can consume it, not copy it.
4. The parent's 23:24 PJAN-254 comment is the documentation handback: shared wording is verified and locally committed; runtime enforcement and repeat suppression are this ticket's scope. Adopt that work instead of repeating it. After checking for newer overlapping edits, wire the two existing prompt contracts to the same tested seam and verify PM inheritance. Global instructions remain parent-owned; coordinate any further clarification rather than independently rewriting them. Root retains the canonical skill and `.candybars/33god-value-evidence-crank` changes.
5. Independently review SPEC and QUALITY against the exact candidate, run the owning repository's required checks, then land authorized ticket-owned changes. Do not ask whether code may be pushed; stop on an actual approval-tool refusal. An unpushed parent commit is not yours to sweep into a push.

## Ownership reconciliation at intake

- Parent doc-only change covers `~/.agents/AGENTS.md`, `tools/jev-clairic/hermes/crank-officer-prompt.txt`, and `tools/jev-clairic/hermes/crank-attention-prompt.txt`. The live PJAN-254 comment at 23:24 states documentation is complete and runtime enforcement/repeat suppression remain this ticket's scope. Adopt completed wording; a later worker may wire the two prompts after a fresh overlap check, while global instructions remain parent-owned.
- The three-file prompt-only commit is locally present as `9717685170ee5496bb9ec5d0f1d85d18b29cc6a1`. A fresh `git ls-remote origin refs/heads/main` returned `626b8d3923e09a80a188f417f4de449c7b918c0d`; this does not establish parent publication or relinquished ownership.
- No PJAN-254 branch/worktree or ticket worker was observed in the checked shared-source Git listing or live PJAN-254 pipeline. This is bounded evidence, not permission to ignore a later worker.
- A complete PJAN board read returned 251 rows. PJAN-252 (topology geometry) and PJAN-246 (macOS process reader) remain separate Backlog work; neither supplies attendance deduplication and neither is used as a false dependency.
- Root's canonical Crank skill wording already contains the pending-PJAN-254 rule on disk. Root still owns canonical update/delivery. Do not duplicate it in a desk copy.
- Root's initiative-crank README explicitly preserves its unattended publication refusal, paused registration and no-manual-run restriction. Shared-seam readiness does not clear those restrictions or authorize scheduling it.

## Acceptance criteria

1. **Registered project first:** Given a trusted manifest/registry project, when any Crank caller speaks, then the registered name is first with no tab/pane/binding number. Given missing, ambiguous or unreadable identity, then no speech occurs and a local identity blocker remains. A generic registered project is allowed only with real identity evidence.
2. **Actual attendance only:** Given an evidenced attended approval/login/operator action, when eligible, then request `<registered project name> needs me attended.` through existing `earshot say --seat auto`. Given only watchdog, tool-health or unattended-tab keys, then remain local and silent.
3. **Persistent, shared deduplication:** Given the same unresolved logical blocker, when fires repeat, prose or pane location changes, a caller restarts or concurrent callers observe it, then at most one eligible alert attempt is made. Separate genuine blockers remain independently addressable. Persistence is shared by officer, attention officer and PM paths.
4. **Resolution and uncertainty:** Given verified resolution followed by recurrence, then permit one new alert. Missing observations, partial scans and detector/key churn do not prove resolution. Given a timeout, interrupted attempt or missing result after possible delivery, then persist uncertainty and do not blindly replay. Unreadable/unwritable dedup state must not emit duplicate speech. Explicit pre-send failures remain distinguishable from accepted and unknown outcomes.
5. **Safety and progress:** Given a held/refused action and independent unblocked work, then retain the refusal and continue safe independent work. An alert never supplies approval, changes permissions, retries a denied operation or bypasses a provider/approval tool. Preserve operator drafts and guarded pane-send behavior.
6. **Shared adoption and ownership:** Given the shared implementation, then actual pane/attention/PM caller tests use its same policy/state seam, and a supported interface is available for Root's initiative crank without a copied notifier. Parent prompt-file writes begin only after explicit handback; Root skill/integration ownership and all scheduling/Earshot ownership remain unchanged.
7. **Delivery:** Given an isolated tested candidate, then independent SPEC and QUALITY reviewers check the exact content and required source-repository gates pass before landing. Report parent real-alert evidence separately from post-change proof and source landing separately from live runtime verification. Preserve actual approval-tool refusals; do not ask for redundant push permission.

## Isolated test plan

- Use temporary HOME/XDG/Crank state under the configured scratch directory, a recording fake `earshot`, and stubbed Hermes/terminal/project readers. No live model calls, audio, pane sends, production Redis or clock changes. If Redis is required, use a disposable instance on a random explicit port.
- Exercise the actual source entrypoints and PM invocation contract, not just helper unit functions: first/repeated/changed-screen/restarted/concurrent blocker, independent second blocker, resolution/recurrence, unknown observation, missing identity, raw-only conditions and state I/O errors.
- Record fake-route success, explicit pre-send refusal, timeout-after-possible-send and interruption; restart and prove no blind replay. A fake successful send establishes policy behavior only, never real playback.
- Re-run existing Crank safety/attention regressions and any touched pjangler policy adapter tests through their native commands. Required checks are not claimed run by this intake. Independent reviewers must probe a duplicate caller race and an ambiguous outcome, not merely repeat the implementer's summary.

## Evidence limits and resumption

Parent reports the authorized real command `earshot say --seat auto '33GOD needs me attended'` returned exit 0 routed `local:home/office`. No human-heard claim or persistent-deduplication proof follows, and intake does not repeat it.

Build rendering succeeded in Pjangler. The implementation workflow was not entered: this is PM intake and the source checkout contains foreign dirt. On Krebs dispatch, read PJAN-254 and this SPEC with its companion; use an isolated ticket-named branch, resolve the component BMAD workflow, implement the non-overlapping slice, and adopt the parent's completed documentation handback for the minimal prompt wiring after rechecking overlap. No owner permission choice remains for the already-authorized goal.

Risks: an LLM-only promise of “once” is not durable deduplication; and interpreting a missing observation or a transport timeout as resolution/failure can cause repeated audio. Both require actual crash/restart/concurrency regressions.
