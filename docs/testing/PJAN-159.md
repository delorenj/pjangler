# PJAN-159 coverage follow-up — review checkpoint (not accepted)

Base revision: `e08da735d46185571a7e3a3a84a4e48f2e263b91`; initial review checkpoint: `6136b7af193b6cae6553a612217945119d08d2ed`. The candidate commit SHA is the current branch `HEAD` (review-fix commit `d3b5fb70025c9cd9f0f69d080728c7be4f05ec3e`). Production source, `.c8rc.json`, floors, and test selection (apart from registering the new suite) are unchanged. All probes use disposable git repositories and in-memory notebook client seams. The added suite has 32 behavioral tests covering six named hotspots; it imports the hermetic preamble first and uses the shared inline-sourcemap bundler.

## Executed evidence

All paths below are absolute under `/home/delorenj/.hermes/profiles/pjangler-pm/cache/scratch/pjan159/`. The worktree is `/home/delorenj/code/33GOD/pjangler/.worktrees/PJAN-159-coverage-followup`.

| Command | Base result | Candidate result |
| --- | --- | --- |
| `npm run test:coverage` | 145/145 suites passed, exit 143 after suite runner during c8 report (`base-test-coverage.log`, `.exit`) | **Pre-review-fix candidate only**: 146/146 suites passed, exit 143 after suite runner during c8 report (`final-test-coverage.log`, `.exit`). This evidence predates the three assertion corrections and does not validate the final candidate. |
| `NODE_OPTIONS=--max-old-space-size=12288 node_modules/.bin/c8 report` | exit 0 (`base-c8-report-regen.log`) | exit 0 (`final-c8-report.log`) |
| `npm run coverage:check` after report | exit 0 (`base-coverage-check.log`, `.exit`) | exit 0 (`final-coverage-check.log`) |
| `node tests/pjan-159-residual-coverage.mjs` | n/a | exit 0, 32/32 tests pass (`postreview-direct.log`) |
| `node scripts/run-tests.mjs pjan-159` | n/a | exit 0 (`postreview-runner.log`), typecheck/build gates and 1/1 suite passed |
| `node scripts/check-hermetic-test-env.mjs` and `node scripts/check-bundle-sourcemaps.mjs` | n/a | exit 0, 143 registered suites pass the preamble check; bundles carry inline maps |

Measured totals (c8 report; **not** an AC3 gain):

| Metric | Base | Pre-review-fix candidate |
| --- | --- | --- |
| Lines | 95.43% (43052/45109) | 96.59% (43576/45110) |
| Statements | 95.44% (43053/45110) | 96.59% (43577/45111) |
| Functions | 92.26% (1861/2017) | 92.26% (1861/2017) |
| Branches | 88.27% (14527/16457) | 88.26% (14526/16457) |
| `src/` function inventory | 1737/1886 | 1737/1886 |

The base and candidate totals include migrations/scripts separately (130 audited files: 4 migrations, 14 scripts, 112 src). The function inventory uses `fnMap` from the same c8 Istanbul JSON format, not a statement-hit proxy:

| Hotspot | Base | Pre-review-fix candidate | Residual uncovered functions |
| --- | --- | --- | --- |
| `src/parity/skill-roots.ts` | 52/64 | 52/64 | modeText, isBytecode, authoredOnly, skillContentIdentical, describeQuarantine, empty, inventoryOf, firstHazard, finalText, undoStep, failed, rollback |
| `src/notebook/module.ts` | 30/41 | 30/41 | decodeCursor, encodeCursor, repairSkillProjection, repairBindingProjection, create, provisionResolved, reconcileOverview, sync, listSources, captureList, validateBaseline |
| `src/recipes/NotebookRecipe.ts` | 7/14 | 7/14 | integrationEnvironment, setBinding, applyExternal, commitExternal, refreshPlan, observeExternal, printNextSteps |
| `src/parity/rules.ts` | 226/231 | 226/231 | templateScript, ownsTask, manualHookLine, errorText, describeRewrite |
| `src/parity/skills.ts` | 43/49 | 43/49 | canonicalSkillPath, bmadInstallerCopy, resolvesWithoutRegistry, withLock.home, skip, apply |
| `src/parity/mise-toml.ts` | 46/49 | 46/49 | shortCommand, fail, runLines |

## ae07225 applicability (AC2 investigation)

`git show ae07225 -- tests/pjan-135-skill-roots-regressions.mjs tests/pjan-135-mise-hooks-regressions.mjs` changed an allowed-drift allowance into exact behavior assertions:

- The alias test comment became “Plain equality, no allowance for drift: a CLI alias pjangler supports must ship in the skillex it bundles”; the `PENDING_SKILLEX` allowance was removed and the test asserts exact equality against `PROJECT_CLI_ALIASES`.
- The supported-alias definitions in `src/parity/skill-roots.ts` gained explicit base-alias comments and no `additional`; the exact alias count was recorded in coverage (`49/63 -> 39/63` after this Skillex test change).
- `SKILLS_SYNC_TOOLS` was updated from a Skillex `0.1.1` string to the pinned `0.1.2` table, and the legacy string form is asserted as fixable drift/finding.

Applicability here: use explicit equality and reject temporary allowances. The PJAN-159 suite applies that principle to residual behavior, but it does **not** claim Skillex alias assertions already cover every PJAN-159 residual function; those functions require their own mapped assertions.

## Review corrections (bounded)

The independent review found three assertions that did not prove the target behavior. Corrections are test-only:

1. `notebook module captureList/validateBaseline`: replaced the optional branch with a deterministic receipt path — `queued` admission is checked, `claimCaptureReceipt` transitions to `processing`, `transitionCaptureReceipt` writes `blocked-missing-baseline`, and both `captureRetry` attempts reject with exact `INVALID_INPUT` messages before any worker mutates the durable receipt. `readCaptureReceipt` before/after deep-equality proves no retry counter or state changed.
2. `NotebookRecipe applyExternal/setBinding/commitExternal`: removed `undefined !== null`. Every `applied.data.journals` entry is now looked up by `operation_id` in `listRemoteMutationJournals`, and each durable journal is asserted uncommitted (`prepared` or `reconciled`), with matching `kind` and `project_slug`.
3. `skill-roots rollback/undoStep`: removed the outside-`.claude` filter. The after snapshot now compares a recursively masked tree to the pre-step snapshot so every `.claude` path, mode, link and byte is restored except the deliberately tampered `notes.txt`; the tampered bytes and `.claude/skills` contents are asserted separately.

Focused post-correction invalidations:

- `node tests/pjan-159-residual-coverage.mjs` — exit 0, 32/32 pass (`postreview-direct.log`).
- `node scripts/run-tests.mjs pjan-159` — exit 0, typecheck/build gates and 1/1 suite pass (`postreview-runner.log`).
- `node scripts/check-hermetic-test-env.mjs` and `node scripts/check-bundle-sourcemaps.mjs` — rerun before commit; results are in the final handback.

No rerun of the hours-long full coverage was performed; the earlier full-coverage evidence is explicitly pre-fix.

## AC2/AC3/AC4 assessment

AC2: The suite adds meaningful behavioral assertions for each named hotspot, including the corrected three. AC3: **unmet** — c8's `v8-to-istanbul` remapper credits statement lines from a multi-source esbuild inline map without crediting V8 function ranges to the original `src` paths. An isolated c8 run of this suite (`isolated-run.log`, `isolated-report/coverage-final.json`) has statement hits but **zero** `fnMap` entries for the target `src` files; raw V8 data contains positive `modeText`, `decodeCursor`, and `integrationEnvironment` invocation counts. A test-only TS loader probe showed mapped function counts in isolation, but a second representation of the same source increased the whole-suite function denominator from 2017 to 3023; it is not comparable and was removed. The statement increase is therefore not evidence of the required covered `src` functions gain. No coverage floor/config or source code was weakened to mask this gap.

AC4: **unmet**. Both the base and pre-review-fix candidate `npm run test:coverage` commands exited 143 after all suites passed, during the c8 report phase; the regenerated report and `npm run coverage:check` exited 0. This does not satisfy the required command exit.

## Named blocker and concrete next commands

Named blocker owner: the coverage source seam belongs to pjangler/PJAN-157 (shared bundler and its multi-source inline source map). There is no permission here to reopen or change that ticket. Do not land PJAN-159 until AC3 and AC4 pass.

Concrete executable next commands from the worktree, with the scratch path above:

```bash
# 1. Reproduce the attribution blocker without changing the committed suite:
node tests/pjan-159-residual-coverage.mjs
rm -rf coverage/tmp isolated-report
NODE_OPTIONS=--max-old-space-size=12288 node_modules/.bin/c8 --reporter=json --report-dir=<scratch>/isolated-report --temp-directory=coverage/tmp node tests/pjan-159-residual-coverage.mjs
node <scratch>/fn-inventory.mjs <scratch>/isolated-report/coverage-final.json

# 2. Fix the PJAN-157 coverage seam so exactly one mapped representation emits fnMap for src:
# - make the shared bundle reportable by v8-to-istanbul (or replace the suite's coverage import
#   with a single source representation that records functions), then rerun:
npm run test:coverage
npm run coverage:check

# 3. Only after both commands exit 0 and the hotspot fnMap inventory increases:
node <scratch>/fn-inventory.mjs coverage-istanbul/coverage-final.json
```

**Hold:** this candidate is a review checkpoint of meaningful tests, not an accepted completion. PJAN-157's shared bundler is used as required; its inline map is insufficient for the function AC in this multi-source bundle. No PJAN-197 files changed.
