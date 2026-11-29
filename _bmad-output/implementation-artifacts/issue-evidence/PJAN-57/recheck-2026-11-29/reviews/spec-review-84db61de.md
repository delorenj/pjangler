# PJAN-57 independent current SPEC review

- **Candidate:** `84db61de7d6a1ac7f3d8315701c1d84498fe41f4` (`origin/PJAN-57-closeout-recheck` as locally recorded).
- **Exercised source:** `ed80fff3953c0fa81dc1788a697f030be8fc22f7`; package `1.5.73`; CommonProject `d00d0e63a90186cce50b885c8717131eae45df91`.
- **SPEC verdict: PASS** for the accepted documentation/evidence-reconstruction scope. No candidate-owned SPEC correction identified.
- **Ticket closeable now: NO — disposition/review pending, not a demonstrated product defect.** Independent recommendation: accept decomposed recovery for this closeout, and close after PM records its applicability decision and the parallel exact-candidate QUALITY verdict is acceptable. This SPEC review does **not** require a second aggregate solely to obtain one green process exit.
- Source/evidence review only; **not merge approval**, release approval, or a board action.

## What I actually inspected and verified

Read the current seven-criterion ledger in `_bmad-output/implementation-artifacts/issue-evidence/PJAN-57.md`, the recheck README, both manifests, failure/status views, support drivers and root-identity control. Read focused packed/tree/comment-only/opt-out and real-installer receipts; inspected lifecycle owner/registry/catalog and CLI/MCP dispatch excerpts, lifecycle regression assertions, the packed lifecycle suite, tree-probe builder, env dogfood assertions, supported-root/alias policy, aggregate runner/hermetic-environment code, development/release-policy excerpts, and preserved historical artifact/provenance/review receipts.

Read-only calculations returned:

- Exact HEAD matches the requested SHA; clean worktree. All 133 changed paths versus `ed80fff…` are within PJAN-57 evidence; no application, test registration, lock, template or release-policy delta.
- Both manifests name `ed80fff…`. **60/60 receipt hashes and numeric exit files match their manifest rows**; **20/20 source/helper/suite/template digest entries match current bytes**.
- Full status view has **133 steps: 99 PASS / 34 FAIL**. Its ordered failure list exactly equals `focused-manifest.json.failed_suites_selected`.
- Every failed suite maps to its original `node tests/<suite>.mjs` command, with exit **0**: 33 `focused-<suite>` rows and `generated-focused` for `generated-project-lifecycle-regressions`. The focused manifest contains **43 steps, none nonzero**. No substitution, missing failed suite, timeout-as-pass, or quarantine found.
- Historical implementation ancestry check (`452f91f…` ancestor of `v1.3.0`) returns **0**.

I ran **no tests**, created no environment, and made no repository, board, source, merge, publication or dependency changes. The only written artifact is this review under active-profile scratch. Full original aggregate bytes were not independently reread: the durable status/excerpt/log receipts and their hashes were inspected; the original capture was not found in the active-profile scratch location searched.

## Seven criteria

| Criterion | SPEC result | Basis and limits |
|---|---|---|
| 1. Traceable execution/review/release | PASS for reconstruction | Current source target, commands, numeric exits, hashes, historical verdict identities and release links are explicit. Old `dfaedd5…` PASS reviews are not presented as reviews of `84db61d…`. Candidate honestly leaves current independent reviews/PM decision pending; this report supplies current SPEC only. |
| 2. One lifecycle owner | PASS | `Recipe` exposes init/audit/migrate; one catalog registry dispatches owners. Registry uniqueness/dependency/cycle handling and tests at `tests/pjan-57-lifecycle-recipes-regressions.ts:174–208` cover ordering/selected/all/failure stop. CLI/MCP project init routes through that registry. The record correctly promises forward/idempotent recipe migration, not invented undo; package migration down is database tooling. |
| 3. Packaged CLI, real Copier, immediate audit/idempotence | PASS within stated fixture | Read suite assertions for actual npm pack/extraction, packed CLI, returned/direct clean audits before migration, no closure migrate-all, repeated init and two migrations, HEAD count/clean status. `generated-focused` records **736492 bytes / 73 entries**, exit 0. Actual Copier **9.14.0** is recorded. Tree instrument records **82 entries**, hidden names, regular bytes and symlink link text; deltas `[]` and `[[],[]]`. It does not hash dereferenced targets or `.git`; the candidate says so. BMAD is an expressly local fixture here, with real contracts separately evidenced. |
| 4. Env/secret safety | PASS within fake-op/real-script contract | Dogfood/opt-out receipts are exit 0. Inspected normalization, malformed-refusal, retained comment/literal/reference, foreign-hook and repeat-migration assertions. Recorded script success/failure coverage is expressly fake-op, not live vault proof. Current real-script comment-only receipt preserves the same existing `.env` SHA-256 and exits 0. PJAN-147 explicit false removes hook/script and preserves `.env`; it is not conflated with comment-only runtime no-op. |
| 5. Supported CLI matrix | PASS, bounded | Source declares seven roots; packed assertions inspect real directories/help and exclude 20 named roots. Tree receipt has `unsupportedPresent: []`. `.kimi/skills` is explicitly owned as a Skillex-only alias beside `.kimi-code`; `.agents` is canonical; `.zcode` is not `.zencoder`. No universal unknown-name claim is made. |
| 6. Regression/typecheck/applicable gates/current reviews | PASS as accurate evidence; final applicability pending | Build/typecheck, five aggregate repository gates and archive check are green. All failed aggregate suites have exact green focused recovery receipts. Both real BMAD contracts have green focused receipts; config authority names real scripts/rows 1–7/repeated repair. The exact-release PJAN-166 boundary suite and crank drift pass in aggregate; recorded installed/vendored crank digests agree. The aggregate remains **exit 1**, not a fresh full green run. Current QUALITY and PM applicability are outside this verdict. |
| 7. Historical npm 1.3.0 content/provenance | PASS as preserved historical evidence | Inspected historical digest (306859 bytes), 77-member content/markers, decoded provenance digest/tag/workflow/run and saved successful historical GitHub result. Digest and decoded provenance agree. Candidate correctly disclaims fresh download and cryptographic attestation verification. No new release is required or claimed. |

## Aggregate recovery: cause and sufficiency

The isolation explanation is grounded, not just asserted: recorded control shows the root-bind sandbox `/` owned by **65534**, corrected tmpfs `/` and scratch-bound `/tmp` by **1000**. Installed Skillex `inspectParents` rejects ancestors owned by neither UID 0 nor current UID. Failure excerpts directly show this ownership refusal, often naming `/`, for packed init and multiple skills/init/import suites. Several assertions instead show only downstream `partial`, absent results or failed init; some first-2400-character excerpts stop before diagnostics. **I cannot independently certify that every one of the 34 failures emitted that same error or had no additional cause.** The evidence does not justify that stronger universal statement.

Nevertheless, the exact failure-set recovery is complete and verified: unchanged suite commands over unchanged source all pass in the corrected sandbox. The runner executes suites in separate child processes, and each uses the common hermetic preamble; standalone execution is meaningful coverage rather than a replacement stub. Some environment details also differ (new scratch/private PostgreSQL), so this is controlled environment recovery, not a strict one-variable causal experiment for every failed assertion.

**Recommended applicability:** sufficient for this evidence-only PJAN-57 reconstruction once PM expressly accepts it. The reviewed repository guidance requires running the gates, and release CI requires its own green execution; I found no inspected rule requiring one literal green aggregate process specifically for this historical documentation closeout. Do not turn 99+34 decomposed successes into a claimed aggregate 133/133 exit 0, waive release CI, revive the cleared PJAN-166 hold, or demand a new publication. If PM has a separate binding single-green-run rule not present in the inspected material, that rule would change closeability, not this artifact-accuracy verdict.

## Recommended disposition

Record this **PASS on `84db61de…`**, await the parallel exact-candidate QUALITY result, and explicitly accept or reject the decomposed coverage. **Recommend acceptance and subsequent ticket closure**, with the red aggregate and recovery receipts retained. No SPEC-driven source repair, historical re-publication or automatic full rerun is warranted by the inspected evidence. This report grants no merge authority.
