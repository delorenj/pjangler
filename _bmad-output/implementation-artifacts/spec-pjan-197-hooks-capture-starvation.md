---
title: 'PJAN-197 deterministic hooks/capture functional fixtures'
type: 'bugfix'
created: '2026-11-30'
status: 'done'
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

- Independent reviews completed against candidate `e6976df10759b9f92219069394aa2480d3c2accb`. Blind #1 medium/patch: Date.now freeze prevents acquireLock timeout/recovery after failed unlink; actual state.ts:615,644,670 and bounded fault probe establish hang. Edge #1 medium/patch: same busy-lock infinite-wait root cause, independently reproduced. Preserve operational fixture isolation while keeping lock-wait safety bounded and test it.
- Blind #2 medium/patch, Edge #2 medium/patch, Verification #2 medium/patch: successful forced-lock/child-timeout setup outside functionalFixture retains 4100ms priming race. Wrap successful prerequisites, restore dependencies before the intended fault. Controlled setup probes establish actual failed-open versus expected primed.
- Blind #3 medium/patch: fault interceptors overwrite timeout without validating source bounds; removed-deadline private mutant passes. Verify actual incoming production child deadline options before accelerated error-mapping probes; add focused rejection proof without increasing production defaults.
- Blind #4 medium/patch, Verification #1 medium/patch: synthetic blockedPolicy is disconnected from measured consumer; runtime live-policy mutation accepts four while added checks stay green. Use one evaluator for synthetic and live spans, including unavailable-schedstat CPU/fastest-wall rejection and distinguish synthetic from real skip reporting.
- Blind #5 low/patch: forced deadline probe unconditionally deletes incoming own performance.now descriptor. Straightforward descriptor save/restore; verify restoration after exceptions as well as success.
- Review positive evidence: independent normal+six-burner runs pass; real abort/teardown/return mutants are rejected. KEEP original capture durability/evidence checks, production defaults, real deadline block, hermetic env and private scratch containment. No deferred intent question or production change is required by these patches.

- Review patch on `e6976df10759b9f92219069394aa2480d3c2accb`: the functional fixture leaves `Date.now` real for lock waits/recovery, while extending only its own admission-lock lease during the fixture. A real, live 10-second busy lock rejects a 30ms contender within one second without removal; replacing it with an expired lock exercises recovery and release through the same fixture boundary. Successful lock and worker-timeout prerequisites now use the functional boundary and restore it before fault injection. The Git-diff and projector interceptors validate the actual finite positive production timeout before substituting 1ms; a caught worker error is reasserted outside the worker's error mapping. Measured and synthetic blocked spans share one evaluator; missing-schedstat synthetic probes reject CPU and fastest-wall regressions without printing a false host skip. The forced-deadline probe restores its incoming own `performance.now` descriptor on success and exception, then restores the original descriptor.
- Focused review-fix checks (only edited suite and its child-environment guard): `node tests/pjan-77-notebook-hooks-capture.mjs` returned `pjan-77 notebook hooks/capture: ok`; `node tests/pjan-193-env-allowlist-regressions.mjs` passed all 7 groups; `npm run typecheck` and `git diff --check` exited 0. The `pjan197-review-gaps/setup-clock.log` probe recorded real 4100ms setup returning `failed-open` unwrapped versus `primed` controlled. `pjan197-review-blind/lock-fault.log` recorded 400 wait iterations over 2151ms with the old frozen Date.now advancing 0ms and an outer 15s timeout; the new actual-lock fixture regression exits normally. Scratch mutation script `.../pjan197-candidate/mutation.mjs` bundles this suite and changes only the bundled production Git-diff and Python installer timeout options: `removed-child-timeouts.mjs` rejects `git diff ... got undefined` and `removed-projector-timeout.mjs` rejects `python install ... got undefined` (both exit 1); unmutated focused suite passes. No production source or deadline was changed.

## Verification

- Final candidate checks after hermetic child-environment repair: `npm run typecheck && node tests/pjan-193-env-allowlist-regressions.mjs && node tests/pjan-77-notebook-hooks-capture.mjs`: exit 0, 7 env-allowlist groups and hooks/capture `ok`. `heavy npm run test:pjan-77 && heavy node tests/pjan-198-operator-home-guard.mjs && heavy node tests/pjan-193-env-allowlist-regressions.mjs`: exit 0; all seven notebook suites and both guard suites passed. `heavy npm run build` passed before the last test-only change; no production source changed. `git diff --check`: exit 0. No production source/lockfile/submodule changes.
- Candidate bounded run script: `/home/delorenj/.hermes/profiles/pjangler-pm/cache/scratch/pjan197-candidate/check.py`, invoked `heavy python3 .../check.py`. Actual suite command `node --import /home/delorenj/.hermes/profiles/pjangler-pm/cache/scratch/pjan197-baseline/scratch-containment.mjs tests/pjan-77-notebook-hooks-capture.mjs`, and contended command prefixed `taskset -c 0`. Containment preload only relocates temporary artifacts to profile scratch (see baseline investigation); it does not replace clocks/timers. Final run normal affinity CPUs 0–31, 0 burners: exit 0 in 81.337s (ran concurrently with adjacent checks). Six private-group burners and suite on CPU 0: exit 0 in 77.435s. Outer watchdog 100s/run, burners self-expire at 110s; all six terminated/reaped with -15 and `/proc` PIDs absent. Exact commands, PIDs, starts and results in `.../pjan197-candidate/runs.json`; logs in `normal.log` and `burn6-cpu0.log`. Both contain hooks/capture `ok`. These are bounded trials, not arbitrary-starvation guarantees.
- Remaining: independent review and final integration/landed-content checks belong to parent; historical organic failures were not reproduced at baseline and forced paths do not establish their original causes.

## Concurrent Main Reconciliation

- Integrated `origin/main` at `e08da735d46185571a7e3a3a84a4e48f2e263b91` into reviewed candidate `30f689b69d5055c38c981273f86e712c48c2129f` with the required `git pull --no-rebase origin main`. Only the owned `tests/pjan-77-notebook-hooks-capture.ts` conflicted; no foreign source conflict was resolved. The landed product files, deterministic regression suite, `tests/helpers/blocked-time-policy.mjs`, runner registration, release and setup changes remain byte-for-byte equal to `origin/main`. No push, landing or Plane write is part of this reconciliation.
- The landed product semantics supersede the earlier characterization assertions above: any Git spawn error is failure even with status 0, capture Git timeouts raise retryable `TIMEOUT`, projector timeout outcomes are `TIMEOUT`/unverified with rollback, and admission exempts its held token from expiry scans while revalidating ownership before writing. SessionStart budget text follows the actual baseline completeness. These are preserved unchanged, not patched back to the candidate's obsolete expectations.
- Removed the candidate's redundant forced monotonic-deadline, expired-own-lock, Git child timeout and projector timeout probes; the independently landed `tests/pjan-197-starvation-regressions.{mjs,ts}` owns those product assertions and their durable baseline checks. Retained the independent capture functional boundary, actual receipt/envelope/journal/duplicate/traceability assertions, non-timeout storage diagnostic, real abort/teardown/prompt-return checks, and actual busy-lock timeout/recovery through the functional boundary. Removed the admission-record lease rewrite entirely: `Date.now` remains real and no lock record is intercepted. Functional child headroom first validates the finite positive incoming production timeout, then runs actual children with finite test-only headroom; no product deadline changed.
- Synthetic and measured canaries call one evaluator, which delegates schedstat availability to the unchanged landed `blockedTimePolicy`. CPU p95 and fastest-wall assertions run before the platform policy; synthetic cases pin Linux missing-accounting failure, non-Linux skip, and both CPU and fastest-wall rejection without issuing a false host skip. Real non-Linux skips use `node:test`, and live blocked counts remain logged. Retained `SLOW_BUDGET_MS = 1_000` and all relative slow-call/inconclusive checks. Updated the no-fetch diagnostic to accept the landed conditional incomplete-baseline wording. Timing comments now explicitly include synchronous-child scheduling in the parent residual rather than claiming scheduler independence.
- Focused integration checks: `heavy python3 /home/delorenj/.hermes/profiles/pjangler-pm/cache/scratch/pjan197-reconcile/check.py` ran the changed hooks/capture launcher (57.893s), landed PJAN-197 regression launcher (5.677s), and `npm run typecheck` (3.322s), all exit 0. The Node launchers used the existing scratch-containment preload only to relocate self-deleting temporary files and propagate that relocation to child Node processes; no clock or result interception was added by the harness. `hooks-capture.log` reports SessionStart 0/19 over 2000ms and SessionEnd 0/19 over 250ms, both allowed 3, then `ok`; `starvation-regressions.log` reports `pjan-197 starvation regressions: ok`. Exact commands/results are in `.../pjan197-reconcile/checks.json`; typecheck output is in `typecheck.log`. Full final verification and integrated-candidate review remain with parent. Earlier candidate verification above is historical, not a claim about the reconciled content.

## Final Candidate Evidence

- Independent final integrated-candidate review: PASS for `2b576693febeb2035e23e82cf21f20b106321ebd`, no actionable findings. Reviewer executed actual hooks/capture launcher normally (29.901s), with six private burners and suite pinned CPU0 (54.584s), plus deterministic PJAN-197 launcher (3.781s); all exit 0. Both hooks runs reported 0/19 blocked outliers for start/end. Clock-descriptor restoration and bounded lock TIMEOUT probes passed. Three deliberately broken scratch bundles (missing Git deadline, missing projector deadline, weakened common policy) were rejected. Burners terminated/reaped; PIDs absent. Review and exact commands/status evidence: profile scratch `pjan197-review-blind/integrated-2b57669/{review.md,identity.json,results.json,probe-results.json,burner-cleanup.json}`. Non-Linux behavior was exercised synthetically, not claimed as a macOS execution.
- Parent-supervised final checks on that exact candidate all exit 0: typecheck, build, lock parity, all seven `test:pjan-77` notebook launcher suites, deterministic PJAN-197 launcher, PJAN-193 env allowlist and PJAN-198 operator-home guard. Hooks/capture completed in 29.176s; no cancelled or unexecuted suite was counted as passing. Commands and exits: profile scratch `pjan197-final-checks/results.json`, status PASS, logs per check. Tests use real fixture Git/state/projector operations; containment preload only redirects ephemeral paths.
- AC1: bounded baseline and controlled mechanisms recorded without historical causal claims. AC2: monotonic functional deadline and finite validated child headroom are isolated from real deadline checks; real Date.now safety remains. AC3: actual durability/retry/no-duplicate/journal/envelope/canary assertions and abort/deadline/teardown/return checks passed. AC4: common evaluator's zero/three/four and platform cases execute; missing accounting fails Linux and explicitly skips elsewhere, preserving CPU/fastest checks. AC5: normal+bounded contention, adjacent checks, and independent exact-candidate review passed. Production defaults remain unchanged; arbitrary starvation immunity and deployment are not claimed.
- This finalization changes only this evidence document; reviewed application/test bytes remain unchanged. Ordinary publication and the final Plane evidence handback are the carrier's remaining delivery operations.
