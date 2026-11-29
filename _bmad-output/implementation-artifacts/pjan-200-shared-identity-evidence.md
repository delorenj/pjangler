# PJAN-200 candidate evidence — 2026-11-28

Candidate source is scoped to the isolated worktree. Independent SPEC and QUALITY gates passed for `f931c9d` (reports in profile scratch); the integrated candidate below needs fresh independent verification and parent-owned landing.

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

The independent SPEC gate at `/home/delorenj/.hermes/profiles/pjangler-pm/cache/scratch/pjan200-spec-bddc1e5/review-report.md` returned **FAIL**. F1: init compared raw board IDs and exempted pairwise identifier matches, so whitespace-normalized claimants with two existing defaults escaped full-group validation. F2: reconciliation checked the first workspace containing identical board-ID text rather than the recorded workspace. Both were fixed without broadening the sharing exemption. Independent SPEC and QUALITY gates subsequently passed `f931c9d` (their reports live under `/home/delorenj/.hermes/profiles/pjangler-pm/cache/scratch/pjan200-spec-f931c9d/` and `pjan200-quality-f931c9d/`). The integrated candidate still requires independent verification.

- Added reproductions before repair: `f1f2-red-identity.log` exits 1 with the false incompatible-project error for independent workspace bindings; `f1f2-red-service.log` exits 1 because init accepts an undeclared claimant of a whitespace-normalized board. The reviewer independently reproduced the full-group two-default acceptance via the same production service.
- After repair: `f1f2-green-identity.log` exits 0; `f1f2-final-service.log` exits 0. The latter exercises both workspace isolation with manifest/service/SQL readback and normalized init refusal for undeclared sharing and two existing defaults, with SQL row versions unchanged on refused plans.
- `f1f2-shared.log`, `f1f2-pjan75.log`, `f1f2-typecheck.log`, and `f1f2-build.log` each exit 0. `f1f2-npm-test.log` exits 1: 134 attempted, 97 passed, 36 failed, one quarantined; failing suite and quarantine names match `baseline-test.log` exactly (no newly failing suite). Its JSON exit receipt is `f1f2-npm-test.json`.
- All rework logs and JSON receipts are under `/home/delorenj/.hermes/profiles/pjangler-pm/cache/scratch/pjan200-delivery/`. The PostgreSQL fixture was an isolated cluster at that path's `pgdata`, Unix socket port 55437; no live registry or Plane operation was run. Reviewers should independently recheck both F1 and F2 against the new commit rather than relying on these receipts.

## Current-main integration and N1 correction

- Fetched and merged `origin/main` at **`2924a6733221cd57e75730f810d5427a48edb219`**, which includes local main `acdc01889cedba1ca7a9a1ea466bab0b2c5a7cb4` plus a subsequent CI commit, with `git pull --no-rebase origin main`. The merge commit is `d5dfb90a12c8b40abf6795a0e9e2db1588886edd`, parents `f931c9daba71a8bcc6904ba5ac3c1aa4b5218c02` and `2924a6733221cd57e75730f810d5427a48edb219`. There were no conflicts and no edits or branch switches in the dirty main checkout.
- Addressed QUALITY's nonblocking N1 by moving the `tests/project-identity-regressions.mjs` fixture cleanup after the appended reconciliation cases, before its failure exit. No production source changed after `f931c9d`.
- Every integrated command below used isolated HOME/XDG/npm cache and mapped `/tmp` in bubblewrap, with PostgreSQL explicitly pinned to the disposable `pgdata`, Unix socket port 55437 and `postgres` admin DB. Logs and JSON exit receipts are under `/home/delorenj/.hermes/profiles/pjangler-pm/cache/scratch/pjan200-delivery/`.
- `integrated-identity`, `integrated-shared`, `integrated-pjan80` (real disposable service, SQL, manifests, repeat/reindex), `integrated-implicit`, `integrated-pjan75`, `integrated-registry-consumers`, `integrated-typecheck`, and `integrated-build`: **exit 0** each.
- `integrated-project-registry`: **exit 1** at the Skillex `E_RECEIPT_UNSAFE_PATH` CLI-init guard. The same test against a disposable worktree at exact `origin/main` (`origin2924a67-project-registry`) exits 1 on the same guard.
- `integrated-npm-test`: **exit 1**, 132 attempted, 98 passed, 34 failed, zero quarantined. Exact `origin/main` baseline `origin2924a67-npm-test`: **exit 1**, 132 attempted, 98 passed, 34 failed, zero quarantined. The sets of failing and quarantined suite names are equal; no new failing suite. Both focused shared-identity and PJAN-75 suites pass inside the full run. This is baseline attribution, not a claim that the full suite is green.
- The disposable database query found no `pjan80_%` or `pjan200_%` databases remaining after tests; cluster was stopped. No live registry/fleet apply or Plane mutation occurred.

No Plane mutation, live registry apply, board relink or other repository changes were made. Independent reviewers should inspect the coordinator's exact candidate commit and re-exercise disposable persistence against an isolated service/database before landing.
