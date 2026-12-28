# PJAN-266: final speech-prefix amendment to PJAN-254

This is an additive wording correction, not a replacement interface or approval loop. The latest operator direction supersedes only older speech-order/template clauses in `scope-and-verification.md` and PJAN-254: final speech starts exactly `Crank. <registered project_name>.`. All other acceptance and safety constraints remain.

## Current source and authorized delta

Read-only inspection of `delorenj/agents` at `f08d96be3d270dd3702fc933deff269c6ceeb48c` found `tools/jev-clairic/bin/crank-attended-alert:215` directly passing `f"{name} needs me attended."` to `earshot say --seat auto`. `identity()` reads `.project.json` and `process()` owns durable deduplication and delivery fences. The existing source path contains no summarization at that handoff. This observation is not proof of final downstream TTS input.

Change the existing bounded deterministic template to `Crank. <registered project_name>. needs me attended.` using that same manifest identity and persistent state. Do not admit free-form model output, fabricate an agent identity, append caller/location diagnostics, relax an identity refusal, reset dedup state, or create another notifier. Preserve absent/ambiguous/invalid identity refusal.

## Acceptance and evidence

1. Exercise the real facade process and real delivery entrypoint with private HOME/XDG/Crank state and fake outbound delivery. Record the exact final text presented for TTS, not just the prompt, a helper result, or facade argument before a possible downstream rewrite. Show the prefix survives without summarization. If the final delivery boundary cannot be exercised safely, report that exact unperformed check; never substitute plausible output.
2. Include supported project-name fixtures, missing/invalid identity, hostile free-text requests and opaque terminal/pane/session sentinel values. None of the latter may enter final speech. No arbitrary model text may enter final TTS input.
3. Re-run the entire existing attended-alert regression suite, including actual pane, attention and PM facade callers: shared/restarted/concurrent dedup, distinct blockers, resolution/rearm, unknown observation and interrupted/timeout sends, state failures and refusal/no-retry. Keep parked/no-send SILENCE and normal interactive replies unchanged, alongside the direct-officer origin marker from PJAN-265. Use existing safe isolated tests; do not inspect or force live cranks.
4. Inspect owning `delorenj/agents` instructions and required native checks from the dispatched worktree. Run applicable checks, report actual exits and remaining gaps, then obtain independent SPEC and QUALITY review against the exact candidate. No new implementation starts in this PM callback. Reviewed source landing/push is authorized without another permission question; actual protected or approval-tool refusals stop the affected operation.
5. Before source completion, fetch origin and prove the delivered candidate is on remote main. Return exact candidate/landing revisions, review findings, commands/results, final fake TTS-input evidence and source/install status in canonical callbacks to earshot-pm and 33god-pm. Source-only completion is not live integration success.

## Ownership and forbidden overlap

- PJangler owns only this existing shared Crank source correction and its isolated tests/minimal component documentation after Krebs dispatch.
- Root worker `sa-0-213f4ce9` exclusively owns read-only actual live spawn/gateway/hook/natural-fire verification and eventual EARS-173 closure. Do not duplicate those reads or overlap its source ownership.
- Earshot's installed hook remains reviewed `21cf326`; no consumer/hook edits, new notifier/clock/global mute, gateway restart, eligibility/input/permission/schedule changes, or forced speech.
- Installation or activation is not implied by source-delivery authority. Report the actual status separately and coordinate any remaining activation with its owner; do not perform it from this intake.

## Ready continuation

After Krebs dispatch, read PJAN-266, this amendment and the existing SPEC/companion; reuse delivered PJAN-254 and PJAN-265. Work in an isolated PJAN-266 branch in the owning repository, change only the narrow existing seam/tests/docs, verify the final fake TTS boundary and non-regressions, get independent review, and land through the owner repository's permitted source-delivery path. Preserve unrelated checkout changes and all current holds. Root does the live proof separately.
