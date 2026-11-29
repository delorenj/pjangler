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

No Plane mutation, live registry apply, board relink or other repository changes were made. Independent reviewers should inspect the coordinator's exact candidate commit and re-exercise disposable persistence against an isolated service/database before landing.
