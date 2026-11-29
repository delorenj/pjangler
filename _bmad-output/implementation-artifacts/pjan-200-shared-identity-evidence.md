# PJAN-200 candidate evidence — 2026-11-28

Candidate source is scoped to the isolated worktree. Independent SPEC/QUALITY reviews and landing remain with the parent; this is implementation evidence, not a self-review.

## Acceptance map

| Acceptance | Evidence |
| --- | --- |
| Declared shared board in multiple insertion orders, dry-run unchanged | `tests/project-identity-regressions.mjs`: three permutations retain TOLT board/identifier/scopes; legacy YAML roundtrip; dry run leaves registry untouched. |
| Real production service persistence and convergence | `tests/pjan-80-registry-regressions.mjs`: child registry service, uniquely named disposable PostgreSQL DB, injected provider; reads all three manifest/index/SQL identities, provenance and scopes; repeat/refresh/reindex leave manifest contents and SQL row versions unchanged. Dry run leaves manifests, fleet and SQL untouched. |
| Collisions and provider isolation | Legacy and init validation reject undeclared/duplicate label/multiple defaults/different-board identifier claims. Production service reports the same conflicts without rewriting recorded evidence. Existing identity tests cover archived diagnostics, provider-listing failure and workspace/provider boundaries; new relocation tests protect destination claims. |
| Red/green proof | Before repair: `pjan200-red-identity.log` exited 1 on two new shared-board assertions; after repair: `pjan200-final-project-identity-regressions.log` exited 0. |
| PJAN-75 and gates | PJAN-75 suite exits 0. Final typecheck and build exit 0. Final `npm test` exits 1 with the **same 36 failures and one quarantined failure** as the baseline (134 attempted, 97 passed). |

## Logs and exits

All paths below share `/home/delorenj/.hermes/profiles/pjangler-pm/cache/scratch/pjan200-delivery/`:

- `pjan200-red-identity.log` — exit 1 (new expected red assertions before repair).
- `pjan200-final-project-identity-regressions.log` — exit 0.
- `pjan200-final-shared-board-scope-regressions.log` — exit 0.
- `pjan200-final-pjan-80-registry-regressions.log` — exit 0.
- `pjan200-final-pjan-75-regressions.log` — exit 0.
- `pjan200-final-project-registry-regressions.log` — exit 1; same baseline Skillex `E_RECEIPT_UNSAFE_PATH` at `/` during CLI init, outside this ticket's identity scope.
- `pjan200-final-typecheck.log` — exit 0.
- `pjan200-final-build.log` — exit 0.
- `pjan200-final-npm-test.log` — exit 1, baseline-matched failures (134 attempted, 97 passed, 36 failed, one quarantined).
- `baseline-test.log` — baseline comparison (134 attempted, 97 passed, 36 failed, one quarantined). Sorted `FAIL`/`QUARANTINED` suite names match the final run exactly.

## SPEC rework at `bddc1e5` (F1/F2)

The independent SPEC gate at `/home/delorenj/.hermes/profiles/pjangler-pm/cache/scratch/pjan200-spec-bddc1e5/review-report.md` returned **FAIL**. F1: init compared raw board IDs and exempted pairwise identifier matches, so whitespace-normalized claimants with two existing defaults escaped full-group validation. F2: reconciliation checked the first workspace containing identical board-ID text rather than the recorded workspace. Both were fixed without broadening the sharing exemption. This note documents implementation only; independent SPEC re-review and QUALITY remain pending.

- Added reproductions before repair: `f1f2-red-identity.log` exits 1 with the false incompatible-project error for independent workspace bindings; `f1f2-red-service.log` exits 1 because init accepts an undeclared claimant of a whitespace-normalized board. The reviewer independently reproduced the full-group two-default acceptance via the same production service.
- After repair: `f1f2-green-identity.log` exits 0; `f1f2-final-service.log` exits 0. The latter exercises both workspace isolation with manifest/service/SQL readback and normalized init refusal for undeclared sharing and two existing defaults, with SQL row versions unchanged on refused plans.
- `f1f2-shared.log`, `f1f2-pjan75.log`, `f1f2-typecheck.log`, and `f1f2-build.log` each exit 0. `f1f2-npm-test.log` exits 1: 134 attempted, 97 passed, 36 failed, one quarantined; failing suite and quarantine names match `baseline-test.log` exactly (no newly failing suite). Its JSON exit receipt is `f1f2-npm-test.json`.
- All rework logs and JSON receipts are under `/home/delorenj/.hermes/profiles/pjangler-pm/cache/scratch/pjan200-delivery/`. The PostgreSQL fixture was an isolated cluster at that path's `pgdata`, Unix socket port 55437; no live registry or Plane operation was run. Reviewers should independently recheck both F1 and F2 against the new commit rather than relying on these receipts.

No Plane mutation, live registry apply, board relink or other repository changes were made. Independent reviewers should inspect the coordinator's exact candidate commit and re-exercise disposable persistence against an isolated service/database before landing.
