# PJAN-262 — lifecycle packaging evidence

Base: `5c60aaab54292c6ffdbd20718d82be974dc78ea8`. This change fixes the class of npm package fixtures that trust npm's version-dependent JSON rather than the delivered artifact. No runner or coverage configuration changed.

## Diagnosis and repair

The failing fixture was `pjan-251-refusal-interleave`, not `generated-project-lifecycle-regressions`. It assumed `npm pack --dry-run --json` always returns an array. npm 11.17 returned an array; npm 12.0 returned an object keyed by package name, so `[0].files` threw despite pack exiting 0. On npm 12 the failure reproduced **both without coverage and under c8**; coverage was not the cause. The generated-project packaging suite passed both baseline modes and the original full gate. Logs: `pjan251-before-plain.log`, `pjan251-before-c8.log`, `before-plain.log`, `before-c8.log`.

The PJAN-251 fixture now packs into its own scratch and inspects the real tarball. The generated-project fixture checks the real tarball for the CLI, recovery guide, Copier configuration and lifecycle environment files. It repacks that actual artifact without the recovery guide and asserts the inventory check rejects it; it additionally removes each required path from the inventory and asserts rejection. This exercises the negative assertion on every normal and c8 run. All prior checks remain.

## Execution

Logs below are under `/home/delorenj/.hermes/profiles/pjangler-pm/cache/scratch/PJAN-262-evidence/` (scratch retention is temporary). Node 26.4/npm 12.0; pinned CommonProject gitlink initialized; npm ci completed. Build and typecheck each exited 0; final coverage also ran both. Heavy jobs ran in `heavy`; the suite hardcodes `/tmp`, so a private mount namespace bind-mounted profile scratch there, then dropped privileges to the normal user. The full gate used a 1 GiB *per-file* ceiling; c8's actual aggregate raw data reached ~11 GiB. No suite or coverage gate was skipped.

- After: focused both suites, no coverage and c8: **2/2 pass, exit 0**, including the negative real-tarball assertion: `final-focused-plain.log`, `final-focused-c8.log`.
- Final `npm run test:coverage`: **exit 1**, 157 attempted, 156 passed, 1 failed; both packaging suites passed. The sole failure is PJAN-261's known `src/project/domainOps.ts:211` guidance for `pj domain <arg> --apply`: `final-full-coverage.log`, including `FULL_GATE_EXIT=1`. Coverage: statements/lines 96.78%, branches 89.07%, functions 94.99%.
- Earlier full run before the PJAN-251 fixture repair reproduced the npm JSON failure plus PJAN-261: `candidate-full-coverage.log`, exit 1, 155/157 pass. An initial run with sudo's root HOME also produced unrelated Postgres auth and secret-gate failures; restoring user HOME removed them (`full-coverage.log`).

The profile scratch logs are not source artifacts and may expire. No publish, version bump, runner edit, board mutation, push, or merge performed.
