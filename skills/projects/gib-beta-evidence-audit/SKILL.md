---
name: gib-beta-evidence-audit
description: Use when auditing GIB beta evidence. Verify each gate.
---
# Current-candidate beta audit

Use `project-lifecycle`, `krebs` and `mobile-devex` for ticket and release operations. This procedure gathers evidence; it grants no deployment, store-write, cohort-change or ticket-verdict authority.

1. Read the live bound ticket and comments before work. Use the project UUID from the request or `.project.json` on every Plane tool call. Stop on a hold, review marker or superseding state.
2. Read `docs/beta-launch.md` and `admin/launch/beta-gates.json`. Snapshot the public build page and `latest.json`; verify both artifact URLs, version, full commit and build numbers. A hub `.spike` IPA and device install are not external TestFlight evidence.
3. Run the existing collector dry run, then `node native/tools/qa/collect-receipts.mjs --json`. Exit 0 means collection completed, not gate success. Inspect `written`, `changes`, source errors and each missing requirement. Preserve UNKNOWN rather than manufacturing PASS receipts. Never introduce another scheduling clock.
4. Read back the bearer-only loopback `/api/launch` using the approved cockpit token resolved at use time; never print or persist the token. Treat unavailable sources as unavailable, even with HTTP 200. If the cockpit reports a board-read bound error, independently paginate the project-bound board to the final page before classifying owner bugs. That independent result does not repair the cockpit source.
5. Prove bridge ancestry with `git merge-base --is-ancestor` against the actual published commit. Reconcile each recorded release failure with fixes and successful later gate logs, not only overall run success. If `gh run view --log --job` yields an empty log, use `gh api repos/<owner>/<repo>/actions/jobs/<job>/logs`. A `HUB_EVENT_SENT` marker proves logged hub emission, not independent bus receipt.
6. Audit novice report contents: fresh profile, exact candidate, tutorial completion, successful shot and called shot on intended devices. Seeded scenario completion and report `success` are insufficient. Require current production trust and two-device match evidence separately.
7. Land a sanitized dated audit and minimal evidence snapshots: no tester emails/IDs, device IDs, full board dumps or credentials. Give each gate an owner and executable next step, reuse existing tickets, distinguish recommendations from applied verdicts, and keep UNKNOWN evidence separate from runtime PASS receipts. Delegate code changes and obtain independent review where required.
8. Verify publication and pushed paths before the authorized handback. Close an evidence audit when its handoff criteria are met even if launch gates remain unknown; do not close incomplete implementation or claim beta readiness.

## Decision-event safeguard

Inspect the decision helper's dry-run envelope before publishing: legacy helpers may resolve the board identifier as `data.repo` and default the carrier to Claude. GIB requires `data.repo = green-in-between` with truthful Hermes actor metadata. Do not change `.project.json` or shared helper code to work around this during an audit. Preserve and explicitly supersede a misattributed event rather than silently rewriting history. Land any tracked decision trail the invocation produced.
