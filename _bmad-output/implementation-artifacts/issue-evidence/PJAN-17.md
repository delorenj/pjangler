# PJAN-17 — supported-project bootstrap/guidance (belsky-doctrine)

## Recovery candidate boundary (2026-11-29)

The immediately neighboring level is supported-project bootstrap/guidance, not a new workflow or provider abstraction. Recover only skipped-binding preservation, canonical Flume input refusal, provider-scoped current PM/review guidance, and the supported Plane adapter mirror. Global owner publication authority was verified independently for pjangler, Flume and Hermes. This phase publishes `PJAN-17-recovery` task branches for independent review; no main landing, Plane mutation, live rollout, configuration or credential changes.

Baselines: pjangler `ed80fff3953c0fa81dc1788a697f030be8fc22f7`; Flume `c3851872c687c63b022717e910b29c3adb9163d2`; Hermes `228edf107bac8a2f5c6969828f88cda306e98260`. Existing recovery branches and unrelated dirty main files remain untouched.

### Published recovery candidates

All three use branch `PJAN-17-recovery`. These are implementation candidates for independent parent review, not landed or deployed work.

| Owner | Tested source revision / remote commit | Isolated worktree |
| --- | --- | --- |
| pjangler | [`c83aadeac84b149b608dc1ab1fb361169869feaa`](https://github.com/delorenj/pjangler/commit/c83aadeac84b149b608dc1ab1fb361169869feaa); this evidence receives a separate documentation-only follow-up | `/home/delorenj/code/33GOD/pjangler/.worktrees/PJAN-17-recovery` |
| Flume | [`82fd70e9326b21c007a22258689db6d8978bbf6e`](https://github.com/delorenj/flume/commit/82fd70e9326b21c007a22258689db6d8978bbf6e); includes the F1/F2 review repairs below | `/home/delorenj/code/33GOD/flume/.worktrees/PJAN-17-recovery` |
| Hermes | [`898086f1fb500565b3471591ae986018b0e96e29`](https://github.com/delorenj/hermes-agent-template/commit/898086f1fb500565b3471591ae986018b0e96e29) | `/home/delorenj/code/33GOD/hermes-agent-template/.worktrees/PJAN-17-recovery` |

- pjangler preserves existing absent/none/skipped binding intent without an explicit supported selection or board link. The CLI no longer passes a derived display default as an explicit request. Preview keeps manifest/registry bytes unchanged; apply retains binding semantics while using the existing required-field and provenance normalization. Fresh-project Plane defaults and explicit supported opt-in remain. Two preflight provisioning fixtures now explicitly select Plane rather than relying on the removed implicit adoption behavior.
- Flume validates canonical input before prompts, validation effects, or Copier execution, refusing unsupported, malformed, untyped board-bearing and conflicting bindings. Current PM, launch and polish guidance is provider-gated without changing independent-review, launch/polish or owner-only human protections. No new Trello workflow is added.
- Hermes gates the consumed autonomous-review document on canonical Plane identity and states the existing Trello read-only boundary. Only the current canonical Plane adapter's one-line diagnostic drift is synchronized; Plane and Trello mirrors compare byte-identically with Krebs.
- Flume's committed `templates/hermes-agent` gitlink and materialized checkout both equal `898086f1fb500565b3471591ae986018b0e96e29`. Pjangler's unchanged CommonProject gitlink and checkout both equal `d00d0e63a90186cce50b885c8717131eae45df91`.

### Recovery verification (actual child exits)

All logs below share the prefix `/home/delorenj/.hermes/profiles/pjangler-pm/cache/scratch/pjan17-recovery-gates/`. Tests used committed isolated source, disposable HOME/XDG state, allowlisted environment and scratch-backed temporary files, not shared dirty source. PostgreSQL-dependent pjangler checks used a newly initialized PostgreSQL 17 cluster under scratch, Unix socket only (`listen_addresses=''`); the server was stopped after the gates. No live board services, fleet rollout, credentials, registry migration, or Plane writes were used.

| Command / boundary | Exit / result | Log |
| --- | --- | --- |
| pjangler `npm test` at `c83aade` | **0; typecheck/build passed; 133/133 suites passed**, 947.3 seconds including wrapper | `pjangler-full-final.log` |
| pjangler `node scripts/run-tests.mjs init-board-ingress pjan-211-init-preflight pjan-17` at `c83aade` | 0; typecheck/build; 6/6 selected suites passed | `pjangler-provider-final.log` |
| Flume focused runner (`pjan-17-provider pm-launch-mode pm-launch-copy-gate scaffold-conditional role-hire project-modes`) at `99e3ed7` | 0; typecheck/build; 6/6 suites passed | `flume-focused-final.log` |
| Flume final runner (`pjan-17-provider pm-launch-mode`) at `a63bdee` after test-only temporary-directory fallback | 0; typecheck/build; 2/2 suites passed; 12 rejection matrices through direct and recipe dry/apply paths, zero requests, unchanged bytes; both providers rendered through committed Hermes gitlink | `flume-provider-final.log` |
| Hermes pytest: `test_two_provider_dispatch.py test_plane_board_control.py test_ticket_provider_skip_contract.py test_tp_adapter_vendoring.py`, with canonical `KREBS_TP_ADAPTERS` | 0; 132 passed | `hermes-focused.log` |
| Consumed CommonProject `test_two_provider_binding.py` | 0; 5 passed | `commonproject-consumed.log` |
| Real Copier Plane and Trello render through pjangler's committed CommonProject pin, tasks skipped | 0; both canonical bindings/guidance verified; Plane workspace/project URL and Trello board URL correct | `commonproject-real-render.log` |
| All three scoped diffs `git diff --check`; both adapter mirror `cmp` checks | 0 | direct terminal output |

Initial namespace/device/ownership attempts were corrected in the disposable harness, not by weakening receipt safety. An initial full run lacking PostgreSQL was aborted (`pjangler-full-missing-pg-aborted.log`). The first complete PostgreSQL-backed run was 132/133, exit 1 (`pjangler-full.log`): the sole failing suite contained two implicit-provider provisioning fixtures directly affected by the new adoption contract. Those fixtures now explicitly select Plane; targeted and complete reruns both pass. No unrelated failure is silently attributed or fixed.

### Independent review F1/F2 repair (2026-11-29)

Independent reviewer `sa-0-b84b9b71` returned **FAIL** on the preceding Flume candidate: supported Plane/Trello identity bypassed both canonical `skipped` consent and present identity-field shape checks. The earlier passing gates did not cover these ordinary APPLY cases. Pjangler and Hermes had no actionable review findings and their source is unchanged in this repair.

Flume `82fd70e9326b21c007a22258689db6d8978bbf6e` repairs only those boundaries:

- **F1:** the canonical resolver now returns provider identity separately from its skipped provisioning grant. Prompt and direct-render entrypoints carry `state: skipped` into `skipPlane` before Copier env/credentials are prepared; the deferred external-board command rechecks the same negative grant before dispatch. Supported identity alone never cancels the skip. Ordinary `HireRecipe.init(... dryRun: false)` fixtures for **both Plane and Trello**, with no caller `local`/`skipPlane` workaround and disposable credentials available, pass through real Copier and the committed pin's real `42-ticket-provider.sh`: effective `SKIP_PLANE=1`, credentials scrubbed, adapter invocation **0**, canonical binding retained. Corresponding `deferred` positive controls reach each fixture adapter exactly once and link the fixture board, so a disconnected marker cannot produce a false PASS.
- **F2:** present `board_id` and `workspace` fields must be strings before the supported-provider return. The review's object Plane board, numeric Trello board and object Plane workspace cases join the permanent matrix: **15 cases**, each tested through Prompt/Validate/RunCopier direct commands and recipe dry/APPLY. Every rejection leaves repo paths/bytes unchanged, host config absent, Copier/credential/network-tool markers absent and fetch count **0**. Missing and empty supported identity strings retain their previous behavior; no unrelated schema is added.

Actual checks on the **committed isolated Flume revision** (same scratch log prefix as above):

| Command | Exit / result | Log |
| --- | --- | --- |
| `node scripts/run-tests.mjs pjan-17-provider pm-launch-mode pm-launch-copy-gate scaffold-conditional role-hire project-modes` | **0; typecheck/build; 6/6 selected suites passed**; bounded wrapper 106.0 seconds | `flume-review-fixes.log` |
| `node tests/pjan-17-provider-bindings.mjs` | **0**; F1 ordinary APPLY + positive controls; F2 15 matrices; zero live requests; both providers rendered through committed Hermes pin | `flume-review-fixes-details.log` |
| `node --check tests/pjan-17-provider-bindings.mjs`, `git diff --check` | 0 | terminal output |

The APPLY regression intentionally fences off unrelated host tasks: its Copier wrapper delegates rendering to real installed Copier, executes the pinned real board script with marker-only fixture adapters, then returns fixture status **42** after that board step exits **0**, preventing later gateway/profile effects. These are real recipe APPLY boundary regressions, **not a claim of successful end-to-end hires**. The test runner used a scratch-backed filesystem namespace, disposable HOME/XDG and an unshared network namespace. The consumer pin remains `898086f1fb500565b3471591ae986018b0e96e29`; no Hermes or deployed script was edited. Flume repair diff: `flume-review-fixes.diff`.

Flume task-branch push and `git ls-remote` both confirm `82fd70e9326b21c007a22258689db6d8978bbf6e`. This evidence is the only new pjangler change. Its unchanged 133-suite full gate was not repeated, per owner direction. **Parent independent re-review remains required; no main landing, Plane write, live board, deployment or credential change occurred.**

### Review and landing limits

Independent review is still required; no main merge or rollout occurred. Complete Flume/Hermes repository regressions were not run; only the named gates above are certified. Remote mains advanced independently: observed pjangler `15262e5fffba294f35113f176c53867380b94f64`, Flume `42e9b2469619852d1313cca3ab1bc3ac50d69086`, Hermes `22ba76dc8d3670c4883d69614cd6f39e74550a55`. A later landing must freshly reconcile source/authority, land dependencies before consumers and rerun affected checks against integrated source and actual nested checkout. Do not merge obsolete recovery branches wholesale.

`git unpushed` was executed and returned 1 for pre-existing host-wide unrelated work; it is not a clean-host claim or permission to alter other workers' changes. The worker-created Flume dependency symlink was removed after testing; candidate worktrees are retained for review. Scoped branch upstreams match their published tips. Historical sections below remain provenance only and do not override these recovery results.

## Historical change boundary

Candidate branches: pjangler `PJAN-17-two-providers`, CommonProject `PJAN-17-commonproject`, Hermes `PJAN-17-hermes-template`, Flume `PJAN-17-flume-guidance`, Krebs `PJAN-17-krebs-adapters`. No live board, deployment, or migration was changed. The protected CommonProject `AGENTS.md` was not edited. Published refs were checked with `git ls-remote`; this is review evidence, not a merge recommendation.

Pjangler's canonical manifest and Copier provenance checks now refuse unsupported explicit/legacy provider bindings before migrating, retaining the source records byte-for-byte. Missing/no-provider/skipped records never acquire an implicit Plane binding; an unbound canonical record has `type: none, state: skipped`. `board.schema` audits and migrations require an explicitly linked Plane board and never call `px` for Trello, Linear, missing or malformed types. The Hermes rendered sentinel gates its Plane-only lifecycle on the repository manifest and describes Trello as read-only for the supported operations; the disposable render regression exercises opposite render-time and manifest bindings. Flume's PM launch guidance assertion verifies its existing Plane guard.

## Executed checks

Logs below are absolute paths under `/home/delorenj/.hermes/profiles/pjangler-pm/cache/scratch/`. An exit is the child command's recorded status, not a shell wrapper's status. The tests use disposable fixtures; their CLI fixtures never call a live ticket service.

| Owner / command | Exit and result | Log |
| --- | --- | --- |
| Pjangler `node scripts/run-tests.mjs pjan-17-provider pjan-43 board-schema` after the unbound-contract fix | 0; 3/3 suites | `pjan17-r2-final-fix-target.log` |
| Pjangler targeted provider/board/read/CLI regression selection (`pjan-17 pjan-23 pjan-30 pjan-50 pjan-67-regressions pjan-72 pjan-87`) | 0; 12/12 suites | `pjan17-r2-targeted.log` |
| CommonProject provider binding pytest | 0; 5 passed | `pjan17-r2-common-provider.log` |
| Hermes `pytest -q tests/test_two_provider_dispatch.py` after rendered sentinel update | 0; 13 passed | `pjan17-r3-hermes-dispatch.log` |
| Flume PM launch-mode test against an isolated candidate tree and isolated built Skillex, with updated assertion copied in | 0; passed | `pjan17-r2-flume-candidate-isolated-pm-fixed.log` |
| Isolated Skillex `npm run build` in disposable directory | 0 | `pjan17-r2-skillex-isolated-build.log` |
| Pjangler final full `npm test`, after the unbound-contract fix | 1; 116/118 suites passed, including PJAN-17, PJAN-43 and board-schema; only `check:submodules` and PJAN-166 failed | `pjan17-r3-pjangler-full.log` |
| Pjangler initial full `npm test` (before final unbound-contract fix) | 1; 115/118 suites passed | `pjan17-r2-pjangler-full.log` |
| CommonProject full pytest | 1; 30 passed, 7 failed, 16 subtests passed | `pjan17-r2-common-full.log` |
| Hermes full pytest before sentinel wording change | 1; 880 passed, 3 failed | `pjan17-r2-hermes-candidate-full.log` |
| Flume worktree PM test, with installed unbuilt Skillex | 1; `ERR_MODULE_NOT_FOUND` for `@delorenj/skillex/dist/index.js` | `pjan17-r3-flume-pm.log` |

## Full-gate attribution and limits

- Pjangler initial full gate failed `check:submodules` because the candidate CommonProject pin `f0e4e7cfdd` is on the published PJAN-17 branch but not in local `main` (`de7a78b242`); no merge or main-branch alteration was permitted. Its PJAN-166 failure (`6.3.1-next.13 is not a published bmad-method release`) reproduces on the candidate and a disposable baseline checkout built at `ffeab8396f5e44db2c77fcb834bf3839e58952d0`, each exit 1 (`pjan17-r2-pjangler-candidate-166.log`, `pjan17-r2-pjangler-base-166-built.log`). The third `pjan-43-regressions` failure was introduced by the first fail-closed edit: it expected the missing-provider canonical contract to audit cleanly. That edit was corrected; the exact suite and new provider/board tests pass together in `pjan17-r2-final-fix-target.log` (exit 0).
- CommonProject's seven `test_skillex_integration.py` failures reproduce identically on a disposable git baseline at `de7a78b242d7ba16bbcb65789032c111f6b31d71`: `pjan17-r2-common-base-skillex-git.log` (exit 1, 7 failed, 2 passed). The expectation includes a missing `skills:sync` task. No unrelated Skillex template repair was attempted.
- Hermes's three `test_project_skills_policy.py` failures reproduce on its disposable baseline `cbc0d6a9957cdaedf4667dc104872d442afdc406`: `pjan17-r2-hermes-base-policy-retry.log` (exit 1, 3 failed, 48 passed). The policy script reports `status: blocked` (return 3); the candidate full suite reports the same three failures. No policy repair was attempted.
- Flume's worktree lacks the built `@delorenj/skillex/dist/index.js`; do not treat this environment failure as a passing full gate. Isolated dependency build and PM test provided an executable path without modifying installed/global packages. The first isolated candidate PM test also exposed an outdated assertion against the old unguarded guidance (exit 1); the PJAN-17 assertion was updated and the same isolated test passed. No complete Flume gate is certified.

## F1/F2 remediation on the pjangler candidate

`pj init` now validates the existing binding before considering an explicit provider override or default. It rejects Linear even with `--ticket-provider plane`, refuses to inherit a Trello board into Plane, and refuses a nonempty board without a declared provider. A boardless existing `none` binding can still select Trello explicitly. `pj project link` reads and validates the canonical `.project.json` before any credential lookup or provider request, rejects unsupported/missing/conflicting provider, board, and workspace bindings, and retains registry-only compatibility when no manifest exists. Neither rejection writes a manifest or registry row.

Verification on this candidate:

- `node scripts/run-tests.mjs init-board-ingress pjan-17-provider project-identity project-registry pjan-30 pjan-43 board-schema`: exit 0, 8/8 suites, with typecheck and build. The ingress suite checks unchanged registry/manifest bytes, zero `fetch` requests in both dry-run and apply rejection cases, plus registry-only Trello and supported Plane linking.
- `node /home/delorenj/.hermes/profiles/pjangler-pm/cache/scratch/pjan17-review-published-gla9ruvv/reproduce-binding-gaps.mjs /home/delorenj/code/33GOD/pjangler/.worktrees/PJAN-17-two-providers`: exit 0, failures 0, requests `[]` for all three canonical mismatch fixtures.
- `npm test`: exit 1, 117/118 suites passed. Only `check:submodules` failed: the pinned CommonProject PJAN-17 commit `f0e4e7cfdd` is not contained in the local CommonProject `main` at `de7a78b242`; this work did not alter or merge that branch. The PJAN-166 suite that previously failed passed on this run.
- After adding an adapter-invocation marker and a workspace-conflict fixture: `node scripts/run-tests.mjs init-board-ingress pjan-17-provider project-identity pjan-30 pjan-43 board-schema`: exit 0, 7/7 suites, with typecheck and build. `git diff --check`: exit 0.

## Final QUALITY residuals (Q1–Q4, 2026-11-18)

Published follow-up refs: pjangler `209817843b7af4423044cbd7f51cb00de06f6add`, Hermes `d5125a6db22de0eaaf5395c2a5174e690caefcfb`, Flume `1c25560711c8df79a5730afae3f86ac5edb7d790`. The CommonProject and Krebs candidate refs remain unchanged. These are review branches, not merges or deployment.

- Q1: `src/parity/rules.ts` honors explicit canonical provider fields even when board/workspace/identifier are absent, preserving `planned` instead of borrowing a stale role's Plane identity. The legacy role-only import stays isolated. `tests/pjan-17-canonical-binding-regressions.mjs` exercises Trello, Plane and legacy fixtures, repeated byte-stable migration and the audit's negative legacy warning.
- Q2: Hermes `template/.scripts/lib/ticket-provider.sh` rejects a board-bearing, untyped manifest before provider selection, including provisioning with either explicit provider. `tests/test_two_provider_dispatch.py` checks no adapter invocation and unchanged manifest for both providers and untyped spellings.
- Q3: `src/project/identity.ts` rejects a requested board different from a nonempty canonical board before any provider read, even when the registry has no board. The existing ingress suite tests Plane and Trello, both dry-run and apply, zero fetches and unchanged manifest/registry bytes. `tests/pjan-80-consumer-concurrency.ts` now starts from a genuinely boardless canonical state to retain its provider-read CAS test, then confirms same-board relinking does not erase unrelated concurrent fields.
- Q4: Hermes dispatcher refuses all board-bound Plane ops when the canonical workspace is absent or whitespace; `create_board` and `describe_board` retain their explicit provisioning/lookup paths. Negative tests include a stale role workspace and ambient env; `test_plane_board_control.py` records the actual fake-curl request log and asserts it is empty. Neither the Krebs adapter nor Hermes mirror changed.

Verification: pjangler targeted runner (typecheck and build included) `node scripts/run-tests.mjs pjan-17-canonical-binding init-board-ingress pjan-80-consumer-concurrency project-json-home-repo-path pjan-17-provider-parity`: exit 0, 5/5 suites. Hermes `env -u PYTHONPATH -u PYTHONHOME -u VIRTUAL_ENV KREBS_TP_ADAPTERS=/home/delorenj/code/33GOD/.worktrees/PJAN-17-krebs-adapters/krebs/adapters/tp pytest -q tests/test_two_provider_dispatch.py tests/test_plane_board_control.py tests/test_managed_execution_fence.py tests/test_ticket_provider_skip_contract.py tests/test_tp_adapter_vendoring.py`: exit 0, 134 passed. The explicit Krebs adapter path is necessary: default local main has a pre-existing `plane.sh` mirror mismatch. Flume's published gitlink pins exact Hermes SHA `d5125a6db22de0eaaf5395c2a5174e690caefcfb`; nested checkout and remote tracking matched without override. `git diff --check` and Hermes `bash -n` passed.

Full pjangler `npm test` after the fixture adjustment: 117/119 passed, with typecheck/build and all Q1/Q3/consumer suites passing. The only failures are `check:submodules` (candidate CommonProject commit is not contained in local CommonProject main; no main merge authorized) and `pjan-182-crank-interval-regressions` (the independently reproduced Redis schedule mismatch, outside PJAN-17). Overall full gate remains red; neither failure is claimed fixed.

## Integration attempt (2026-11-18)

Operator-authorized main landing: CommonProject `12cbdc7a80abc2f12ffabb58f03375dc0d074f84` contains `f0e4e7cfdd042c306a419e317fa2aea4b76666bf`; Hermes `d92eee9003cf514520b17764feb6fb26d26c6411` contains `d5125a6db22de0eaaf5395c2a5174e690caefcfb`; 33GOD Krebs docs merge `812152a2672b593402f865cd6d5d0ae0ce133e58` contains `0bcae3243ca807359612e973abb6017961cccf8e`. Pjangler merged the reviewed branch at `bdbc072b54581176e755b155a287345296da08d8` and advanced its CommonProject pin to integrated main at `a0b8123d31ecbea9cf1f78a598d96ca9592b02b2`. Parent 33GOD pinned Hermes and pjangler at `28fe00eb5229d51694cd39e6bdd85bd56c43572c`. Remote `main` refs were verified by `git ls-remote origin refs/heads/main` after each push; these commits are reachable on their respective remote mains.

Hermes merge conflicts in `docs/sentinel/architecture.md` and `template/.scripts/lib/ticket-provider.sh` combined the independent `lifecycle:human` hold guidance from main with the PJAN-17 removal of Linear. The integrated focused tests `pytest -q tests/test_two_provider_dispatch.py tests/test_plane_board_control.py tests/test_ticket_provider_skip_contract.py` passed 129/129, and `bash -n` passed. An attempted larger test command failed because `tests/test_managed_execution_fence.py` was absent (exit 4); another with vendoring passed 131 tests but failed the pre-existing `plane.sh` mirror mismatch against the Krebs checkout (exit 1). No mirror repair was claimed.

Pjangler integrated `npm run typecheck` and `npm run build` both exited 0 (`/home/delorenj/.hermes/profiles/pjangler-pm/cache/scratch/pjan17-integrated-typecheck.log`, `pjan17-integrated-build.log`). Integrated `npm test` passed typecheck/build and 119/120 suites, including `check:submodules`, all PJAN-17 suites and the crank arbiter suites, but stalled in `pjan-202-crank-panes` and was terminated by the 600-second command timeout (exit 124; `pjan17-integrated-test.log`). A second attempt was terminated while still running; it is not a successful gate. The focused integrated provider/ingress/board-schema runner passed 4/4 suites with typecheck/build (exit 0; `pjan17-integrated-focused.log`). No full-suite PASS is claimed.

**Concurrent-main caveat:** while landing, another actor rewrote pjangler `main` with a `pull --rebase --autostash` (visible in reflog). The resulting commit `bdbc072b` is the rebased PJAN-17 tip, not a merge commit containing the originally reviewed `877b5683`. `git merge-base --is-ancestor 877b5683 main` returned 1. A subsequent diff of the original candidate and current main over `src/project/identity.ts`, `src/parity/rules.ts`, and the canonical-binding regression test was empty; only the CommonProject gitlink differs (now pointing at integrated main). Preserve the published original branch until review of this ancestry caveat; do not claim original candidate containment.

Flume is **not landed**. Its merge against advanced main conflicted in `roles/pm.md`, `tests/pm-launch-mode.mjs`, and `templates/hermes-agent` (main's lifecycle:human/launch changes and Hermes gitlink). Only that attempted merge was aborted; its published `PJAN-17-flume-guidance` branch remains at `1c25560711c8df79a5730afae3f86ac5edb7d790`. Flume main's unrelated dirty bloodbank-events log and untracked provisioning spec were untouched. The parent Flume gitlink was not advanced. The remaining merge requires a reviewed combined resolution; no live deployment or board state was changed.