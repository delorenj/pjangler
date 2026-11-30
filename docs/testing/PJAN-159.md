# PJAN-159 coverage follow-up — review checkpoint (not accepted)

Base revision: `e08da735d46185571a7e3a3a84a4e48f2e263b91`.
Production source, `.c8rc.json`, floor, and test selection (apart from registering the new suite) were unchanged. All probes use disposable git repositories and in-memory notebook client seams. The added suite has 32 behavioral tests covering six named hotspots; it imports the hermetic preamble first and uses the shared inline-sourcemap bundler.

## Executed evidence

All paths below are absolute under `/home/delorenj/.hermes/profiles/pjangler-pm/cache/scratch/pjan159/`. The worktree is `/home/delorenj/code/33GOD/pjangler/.worktrees/PJAN-159-coverage-followup`.

| Command | Base result | Candidate result |
| --- | --- | --- |
| `npm run test:coverage` | 145/145 suites passed, exit 143 after suite runner during c8 report (`base-test-coverage.log`, `.exit`) | 146/146 suites passed, exit 143 after suite runner during c8 report (`final-test-coverage.log`, `.exit`) |
| `NODE_OPTIONS=--max-old-space-size=12288 node_modules/.bin/c8 report` | exit 0 (`base-c8-report-regen.log`) | exit 0 (`final-c8-report.log`) |
| `npm run coverage:check` after report | exit 0 (`base-coverage-check.log`, `.exit`) | exit 0 (`final-coverage-check.log`) |
| `NODE_OPTIONS=--max-old-space-size=12288 node_modules/.bin/c8 report --reporter=json --report-dir=<scratch>/final-istanbul --temp-directory=coverage/tmp` | exit 0, base report initially in worktree `coverage-istanbul/coverage-final.json` (later removed) | exit 0 (`final-c8-json.log`, `final-istanbul/coverage-final.json`) |
| `node scripts/run-tests.mjs pjan-159` | n/a | exit 0 (`final-runner.log`), typecheck/build and 1/1 suite passed |
| `node scripts/check-hermetic-test-env.mjs` and `node scripts/check-bundle-sourcemaps.mjs` | n/a | exit 0, 143 registered suites pass the preamble check; bundles carry inline maps |

Measured totals (c8 report; **not** an AC3 gain):

| Metric | Base | Candidate |
| --- | --- | --- |
| Lines | 95.43% (43052/45109) | 96.59% (43576/45110) |
| Statements | 95.44% (43053/45110) | 96.59% (43577/45111) |
| Functions | 92.26% (1861/2017) | 92.26% (1861/2017) |
| Branches | 88.27% (14527/16457) | 88.26% (14526/16457) |
| `src/` function inventory | 1737/1886 | 1737/1886 |

The base and candidate total include migrations/scripts separately (130 audited files: 4 migrations, 14 scripts, 112 src). The functions below use `fnMap` from the same c8 Istanbul JSON format, not a statement-hit proxy:

| Hotspot | Base | Candidate | Residual uncovered functions |
| --- | --- | --- | --- |
| `src/parity/skill-roots.ts` | 52/64 | 52/64 | modeText, isBytecode, authoredOnly, skillContentIdentical, describeQuarantine, empty, inventoryOf, firstHazard, finalText, undoStep, failed, rollback |
| `src/notebook/module.ts` | 30/41 | 30/41 | decodeCursor, encodeCursor, repairSkillProjection, repairBindingProjection, create, provisionResolved, reconcileOverview, sync, listSources, captureList, validateBaseline |
| `src/recipes/NotebookRecipe.ts` | 7/14 | 7/14 | integrationEnvironment, setBinding, applyExternal, commitExternal, refreshPlan, observeExternal, printNextSteps |
| `src/parity/rules.ts` | 226/231 | 226/231 | templateScript, ownsTask, manualHookLine, errorText, describeRewrite |
| `src/parity/skills.ts` | 43/49 | 43/49 | canonicalSkillPath, bmadInstallerCopy, resolvesWithoutRegistry, withLock.home, skip, apply |
| `src/parity/mise-toml.ts` | 46/49 | 46/49 | shortCommand, fail, runLines |

The suite proves these behaviors through assertions, but c8's `v8-to-istanbul` remapper credits statement lines from a multi-source esbuild inline map without crediting the V8 function ranges to the original `src` paths. An isolated c8 run of this suite (`isolated-run.log`, `isolated-report/coverage-final.json`) has statement hits but **zero** `fnMap` entries for the target `src` files; raw V8 data contains positive `modeText`, `decodeCursor`, and `integrationEnvironment` invocation counts. A test-only TS loader probe (`source2-run.log`, `source2-report/coverage-final.json`) showed positive mapped function counts in isolation, but adding a second representation of the same source to the whole-suite report increased the function denominator from 2017 to 3023; it is not comparable and the loader was removed. The statement increase in the candidate is therefore not evidence of the required **covered `src` functions** gain. No coverage floor/config or source code was weakened to mask this gap.

**Hold:** AC3 and AC4 are unmet. `npm run test:coverage` itself did not exit 0 in either run, and the function inventory has no increase. The candidate is a review checkpoint of meaningful tests, not an accepted completion. Investigate the remap pipeline or adopt a single coverage representation before landing; do not raise the ratchet based on the statement change alone. PJAN-157's shared bundler is used as required; its inline map is insufficient for the function AC in this multi-source bundle. No PJAN-197 files changed.
