---
title: 'PJAN-197 deterministic hooks/capture functional fixtures'
type: 'bugfix'
created: '2026-11-30'
status: 'in-progress'
baseline_commit: '5b6a9e8bfb8faa406e6372f3e4201d8b20c50282'
route: 'dispatch'
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="accepted Plane ticket PJAN-197 and standing owner delivery policy">

## Intent

Fix PJAN-197 for the hooks/capture suite; cover the neighbouring class of functional fixtures in that suite, not a new framework (belsky-doctrine). Functional success assertions must test notebook behavior rather than the host's ability to schedule work within production deadlines. Keep genuine deadline/fail-open behavior independently exercised.

The accepted ticket supplies five enumerated criteria. Preserve ambiguous dispatch durability, bounded explicit retry, no duplicate notes, journal recovery, successful canary receipts and envelopes, abort propagation, teardown and prompt-return coverage. Characterize each reported failure without claiming a shared historical cause. Explain and verify missing-schedstat coverage and the existing three-of-nineteen blocking allowance. Run ordinary and bounded-contention checks.

## Boundaries & Constraints

**Always:** preserve production-default deadlines and safety/durability semantics. Use narrow, restored test dependencies or a minimal production-default-preserving seam when needed; inspect real mechanisms before choosing. Keep actual durable state and semantic evidence checks. Scope covers only the named suite and supporting test seams/coverage.

**Never:** globally remove timeouts; fabricate passing product/API results; broad retries, skips or weakened diagnostics hiding genuine failures; blanket clock replacement covering the real deadline tests; production/operator data; new scheduling; PJAN-195/196 scope; submodule source changes. No arbitrary-starvation SLA.

## I/O & Edge-Case Matrix

| Scenario | Input / state | Expected behavior |
|---|---|---|
| Functional capture lifecycle | isolated Git/state and fake service, controlled operational scheduling | primed/captured/succeeded and persisted identity/envelope/duplicate checks remain real |
| Ambiguous remote dispatch | first create throws after dispatch | durable bounded exhaustion; explicit retry reconciles without duplicate |
| Real deadline/failure | controlled expiry, Git/projector child timeout, expired admission lock, non-timeout storage error | specific existing fail-open/exhaustion/integrity outcomes, not interchangeable diagnostics |
| Timing portability | absent schedstat; 0/3/4 over-budget calls | loud reduced-coverage report; policy boundary pinned, no equivalence claim |

</frozen-after-approval>

## Code Map

- `tests/pjan-77-notebook-hooks-capture.ts`: functional lifecycle/canaries, scheduler sampling, real slow-call instrumentation.
- `tests/helpers/`: existing hermetic/bundle helpers; add only a narrowly owned fixture helper if it makes restoration/proof clearer.
- `src/notebook/hooks.ts`: SessionStart uses performance.now independently of runtime.now; projector children hard-code 5000ms.
- `src/notebook/git-evidence.ts`: deadline-bounded snapshots and worker Git children; some use default limits.
- `src/notebook/state.ts`: Date.now admission lock expiry and scan; elapsed SessionEnd warning alone is not integrity failure.
- `src/notebook/capture.ts`, `module.ts`: finite worker/operator retry and evidence selection.
- `tests/pjan-77-test-runner.mjs`: actual bundled invocation; do not restore CI slack.
- Baseline report: profile scratch `pjan197-baseline/investigation.md`; 11 complete runs passed at baseline `5b6a9e8bfb8faa406e6372f3e4201d8b20c50282`. Forced probes establish reachable distinct paths, not historical attribution.

## Tasks & Acceptance

**Execution:**
- [x] `tests/pjan-77-notebook-hooks-capture.ts` and any tightly scoped test helper — separate functional scheduling assumptions from real timeout behavior; keep all capture evidence assertions.
- [x] Focused regression coverage — pin clock/restoration/child-operation boundaries and distinct forced failure diagnostics; do not rely on passing soak counts alone.
- [x] Existing timing comments/checks — correct scheduler residual claims and make portability/threshold trade-offs explicit; retain sensitivity unless justified otherwise.
- [x] This spec — append implementation decisions and exact verification/review evidence.

**Acceptance Criteria:**
1. Given the five author-reported failure paths, when characterized deterministically or reproduced under bounded contention, then logs distinguish deadline expiry, child timeout, lock expiry and diagnostic assumptions with revision/command/affinity/run evidence.
2. Given functional success fixtures, when host scheduling is delayed, then notebook behavior is checked without incidental production-deadline races; real timeout/fail-open paths remain tested separately with specific outcomes.
3. Given ambiguous dispatch and recovery, when explicit retry and canaries run, then durability, bounded attempts, no duplicate notes, journal reconciliation, receipt/envelope evidence and actual abort/teardown/return checks remain effective.
4. Given missing schedstat or sparse blocked outliers, when policy is exercised, then reduced coverage is explicit and zero/three/four boundaries are pinned without silently changing thresholds.
5. Given the exact candidate, when ordinary and documented bounded-contention runs plus affected existing checks and independent review execute, then all required evidence passes or blockers are reported honestly.

## Implementation Notes

- Execution discipline: you are the coding worker, not the ticket carrier. Do not mutate Plane, assign anyone, push, merge, land, delete worktrees or touch any other checkout. Do not stash/autostash/reset/rebase/switch or discard foreign files. Use `git add -- <owned paths>` and `git commit --only -- <owned paths>` if committing the candidate; include PJAN-197 in the commit message. Preserve this spec's frozen intent. Parent obtains independent review then supervises publication under the verified ordinary grant.
- Run CPU/memory-heavy jobs exceeding one minute through `heavy`. Put temporary probes and logs under `/home/delorenj/.hermes/profiles/pjangler-pm/cache/scratch/`, never system temp. Existing baseline harness there records safe private burner containment; read it before reusing. Do not edit dependency lockfiles or submodule source.
- Ordinary delivery authorized by live ticket without restrictions and `~/.agents/AGENTS.md` standing grant. Isolated worktree: `/home/delorenj/code/33GOD/pjangler/.worktrees/PJAN-197-starvation`, branch `PJAN-197-starvation`. Shared checkout and old recovery worktree are not this worker's files. No new ticket or state transition to begin.
- No user-visible intent gaps or irreversible operations are required. Technical dependency seams are implementer choices bounded by the criteria; investigate the smallest approach rather than prescribing broad mocks.

## Spec Change Log

- Candidate at baseline `5b6a9e8bfb8faa406e6372f3e4201d8b20c50282`: only the hooks/capture suite changed. A finally-restored functional boundary freezes the monotonic and wall clocks and grants bounded child-operation scheduling headroom while continuing to run actual Git/projector commands against the isolated fixture. The measured canaries use that boundary only around functional calls; their real wall/CPU/schedstat sampling remains outside. Production code and deadlines did not change.
- Forced paths separately assert persisted incomplete baseline on monotonic deadline exhaustion; transient expired-own-lock state-integrity and cleanup; real Git child ETIMEDOUT leading to worker retry exhaustion; real Python installer ETIMEDOUT and conflict; and non-timeout fsync fail-open with a diagnostic distinct from timeout. Existing ambiguous dispatch, explicit retry, journal reconciliation, duplicate rejection and >=20 receipt/envelope canaries remain.
- The residual blocked measure includes starved synchronous children; missing schedstat now says reduced coverage while retaining CPU and fastest-wall checks. Existing three-of-nineteen allowance remains; synthetic zero/three/four and missing-schedstat CPU-regression boundaries run in the suite.

## Review Triage Log

- Independent reviewer not available in this subagent runtime; parent must conduct spec-compliance and adversarial review of the exact candidate before publication. No claim of independent review is made.

## Verification

- Final candidate checks after hermetic child-environment repair: `npm run typecheck && node tests/pjan-193-env-allowlist-regressions.mjs && node tests/pjan-77-notebook-hooks-capture.mjs`: exit 0, 7 env-allowlist groups and hooks/capture `ok`. `heavy npm run test:pjan-77 && heavy node tests/pjan-198-operator-home-guard.mjs && heavy node tests/pjan-193-env-allowlist-regressions.mjs`: exit 0; all seven notebook suites and both guard suites passed. `heavy npm run build` passed before the last test-only change; no production source changed. `git diff --check`: exit 0. No production source/lockfile/submodule changes.
- Candidate bounded run script: `/home/delorenj/.hermes/profiles/pjangler-pm/cache/scratch/pjan197-candidate/check.py`, invoked `heavy python3 .../check.py`. Actual suite command `node --import /home/delorenj/.hermes/profiles/pjangler-pm/cache/scratch/pjan197-baseline/scratch-containment.mjs tests/pjan-77-notebook-hooks-capture.mjs`, and contended command prefixed `taskset -c 0`. Containment preload only relocates temporary artifacts to profile scratch (see baseline investigation); it does not replace clocks/timers. Final run normal affinity CPUs 0–31, 0 burners: exit 0 in 81.337s (ran concurrently with adjacent checks). Six private-group burners and suite on CPU 0: exit 0 in 77.435s. Outer watchdog 100s/run, burners self-expire at 110s; all six terminated/reaped with -15 and `/proc` PIDs absent. Exact commands, PIDs, starts and results in `.../pjan197-candidate/runs.json`; logs in `normal.log` and `burn6-cpu0.log`. Both contain hooks/capture `ok`. These are bounded trials, not arbitrary-starvation guarantees.
- Remaining: independent review and final integration/landed-content checks belong to parent; historical organic failures were not reproduced at baseline and forced paths do not establish their original causes.
