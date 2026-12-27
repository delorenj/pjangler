# crank-machine-origin-r1 — additive direct-officer amendment

Fix parked-summary speech for every **direct Crank officer invocation**, not an entire officer profile. This amendment is derived from the producer memlog and Earshot's accepted disposition; it does not rewrite the original all-path offer.

## Pinned agreement

- Producer offer remains byte-for-byte unchanged: [SPEC.md](SPEC.md), SHA-256 `647b5e3deb072bca140bf1054182b615a8c04ff5b669ca21aa608aef4d36a503`; [producer-contract.md](producer-contract.md), SHA-256 `3aff72164af821f2db58722fd6dc6eea4e96b49b3ce63e53ad7e1e009476cc1c`.
- Earshot's [accepted contract](https://github.com/delorenj/earshot/blob/16ca12e5a7ecb28037e22bf493fe2db54bfee28f/_bmad-output/specs/spec-crank-summary-silence/origin-contract.md), SHA-256 `d64307794a3248c1b9e5f126f8df19c18374ed46811c63290f1f52b009104ae7`; consumer SPEC SHA-256 `f81aa77a6db209f9d03598a152d02a63a9150cf1e642227a8034e4424b0882fd`.
- Read the original offer **with this amendment**. Original capability IDs remain stable. CAP-1 direct-officer source delivery can proceed independently; legacy remains an unresolved coverage limitation, not satisfaction of the original all-path success statement.

## Exact accepted wire

- Key `CRANK_MACHINE_ORIGIN`, exact string value `1`.
- Invocation-local child environment at `crank-pane.run_officer` and `crank-attention.run_officer`, preserving the configured officer profile and `CRANK_ATTENTION_OFFICER` command override.
- Correction to the original attention source lead: the actual subprocess spawn is lines 243–248; lines 384–406 are its caller. Apply the contract at the spawn, not merely at that caller.
- Canonical Earshot `post_llm_call` consumes the same exact environment value through Hermes's real shell-hook construction **before** automatic summary synthesis or queueing. Marked finals must not create an automatic summary worker.
- The marker grants no alert, input, dispatch, retry or approval eligibility. It suppresses automatic machine finals only. Explicit project-first, evidence-gated, persistent-dedup PJAN-254 facade calls keep their existing eligible/suppressed behavior.
- Never mutate parent `os.environ`, global or profile environment, shared sticky context or all jobs. No prompt heuristic and no `HERMES_CRON_SESSION` overloading.
- Absent, empty, `0`, `true` and every other non-`1` value must not newly suppress otherwise eligible interactive speech. Existing cron/kanban/quiet/owner gates still apply.

## Executable acceptance criteria

1. Both real direct officer spawn functions pass exactly `CRANK_MACHINE_ORIGIN=1` in a fresh child environment, including default/custom pane profiles and attention override. Parent environment and unrelated child launches stay unchanged.
2. Producer tests observe the actual spawned child environment, not just a mocked caller or prompt. EARS-173's joined tests must carry that value through actual Hermes shell-hook construction into canonical `post_llm_call`; repeated parked/no-send finals enqueue zero automatic speech commands.
3. Later independent and overlapping unmarked CLI/Telegram fixtures retain configured eligibility with no sticky marker. Negative marker values above never newly suppress speech.
4. The existing PJAN-254 facade, exercised with private durable state and fake delivery, still admits evidenced project-name-first attendance and suppresses unchanged blockers. Restart, concurrent calls, unknown/interrupted sends, state failures and refusal/no-retry behavior remain safe. The marker itself changes neither facade admission nor suppression.
5. Existing no-officer, failed/refused, backoff, guarded input, drafts, session eligibility and dispatch holds remain unchanged. No extra officer or pane input is introduced.
6. Legacy is covered only by an actual isolated scheduler → agent → hook proof or an explicit unavailable-owner-seam blocker. No brief-child export can stand in for parent-agent carriage; paused/no-attempt is not an executed test.
7. Source remains in the existing `delorenj/agents` `tools/jev-clairic` seams. Component BMAD, independent SPEC and QUALITY reviews, and required owner-repo checks precede ordinary reviewed main landing. Honor actual tool refusals; do not ask for renewed operator sign-off.
8. Handback distinguishes source landing, installation and observed effect; no playback claim follows from an upload/route receipt. EARS-173 owns canonical hook, source/install comparison and final joined proof after producer delivery. Return a canonical actionable source/test handback to earshot-pm, pjangler-pm and 33god-pm; do not send receipt-only acknowledgements or start duplicate workers.

## Legacy limits and owners

- **Carrier unresolved:** legacy is scheduler → Hermes agent → brief child. A child export cannot mark its already-running parent. No generic Hermes cron field, ContextVar bridge, scheduler patch or profile mute is accepted here. A required generic seam goes through its actual owner's maintenance route for an accepted bounded amendment.
- **Intent separate:** 33god-pm owns current legacy intent and scheduler-carriage ownership disposition. Historical PJAN-216 retirement, enabled Candybar, paused Hermes job and no-execution-attempt reports are different observations. None proves contribution to heard speech or authorizes disable/resume.
- **Installation separate:** the earlier audit found source/installed legacy brief drift. This is not execution proof or permission to install/reactivate. Preserve it as a limitation until the owner resolves it.
- Direct producer triage/source delivery need not wait for EARS-173 closure or separate legacy intent. This amendment cannot close full all-path EARS-173 coverage as passed.
- The intended PJAN-265 → EARS-173 blocking edge is **unproved** after Pilot `replacement_uncertain`. Both endpoint reads in this callback returned no relation. PX-67 owns supported reconciliation; do not use raw provider writes, blind retry, a reverse edge or a substitute dependency. Earshot's existing hold remains its owner's responsibility, not a producer prerequisite.

## Safety, tests and risks

No shared gateway restart, healthy crank pause, autoeditorpane, new notifier/clock, global mute, input/dispatch/eligibility change, permission change, audio or production-state test. Use isolated private state/fake delivery only. Do not change live scheduler/job state to obtain evidence.

Tests are specified, **not run by this callback**. Earshot's independent specification review passed for its pinned planning artifact; it is not producer implementation, runtime propagation or joined-test evidence.

Two risks drive review: (1) child-to-hook environment reconstruction can drop or leak the marker despite a correct launcher mapping; (2) direct-only evidence can be overstated as legacy/all-path coverage. Keep source tests and final joined consumer proof distinct, and retain the exact legacy blocker.
