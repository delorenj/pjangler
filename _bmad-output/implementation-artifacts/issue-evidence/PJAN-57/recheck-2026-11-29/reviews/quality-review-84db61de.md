# PJAN-57 — independent QUALITY review

- **Candidate:** `84db61de7d6a1ac7f3d8315701c1d84498fe41f4`.
- **Verdict: PASS** — evidence accuracy and bounded support-code review. **Required fixes: none.**
- **Acceptance recommendation:** QUALITY supports accepting the decomposed recovery for criterion 6 and closing the stated PJAN-57 scope after the parent records its gate disposition and the independent SPEC verdict for this same SHA. This is not a claim of a green aggregate, a release approval, or a board mutation.
- Reviewed source base: `ed80fff3953c0fa81dc1788a697f030be8fc22f7`, package `1.5.73`, initialized CommonProject `d00d0e63a90186cce50b885c8717131eae45df91`.
- Candidate inventory: **133 changed files total**, all the main evidence record and its new recheck directory; no production code, registered test, quarantine, dependency lock, template gitlink or release configuration changes. Git status was clean before and after independent execution.
- SHA-256 of canonical JSON mapping every changed path to its SHA-256 (`json.dumps(mapping, sort_keys=True).encode()`): `72bb4b8d446784b7c3f9947d26201459a2078c11af717be792d6b1970dfcc304`.
- Independent audit, including all 133 per-file hashes: `/home/delorenj/.hermes/profiles/pjangler-pm/cache/scratch/pjan57-current-quality-receipt-audit.json`; SHA-256 `a9af8205db5078e8ffd8bae580c31281fa6a60a18b28d5e2bf853c3b2ad03a41`.

## Findings and independent verification

### 1. Receipt integrity and recovery coverage — PASS

Independently parsed both manifests and all their receipt files. **60/60 recorded log SHA-256 values and numeric exit files agree** (17 initial steps, 43 focused steps). All **20/20 source digest entries** match current bytes. Both installed/vendored Crank file comparisons match the saved hashes and current bytes.

The unbounded status view has **133 step statuses: 99 PASS, 34 FAIL**, with the aggregate summary agreeing and quarantine-failing zero. Its failed suite sequence equals `focused-manifest.json.failed_suites_selected` exactly, with no missing or duplicate selected suite. Mapping the generated lifecycle suite to `generated-focused`, and each other name to `focused-<suite>`, finds **34/34 zero-exit recovery receipts**, **33 ordinary focused suite invocations plus generated-focused**, no missing recovery and no extra substituted focused suite. The other nine focused steps are PostgreSQL lifecycle, identity, tree-probe generation/execution, comment-only materializer, and the two real installer contracts. The generated-suite `continue` at `run-focused.py:112–113` is therefore deliberate de-duplication, not a hidden skip.

The original `npm test` remains **exit 1**. The initial standalone generated/tree-probe/config-authority failures remain recorded as failures. No driver exit is used as a surrogate test exit. Commands are actual subprocess invocations through `heavy`/`bwrap`, not constructed PASS text. The corrected manifest targets the same source base as the original. The main document expressly preserves historical versus current results.

### 2. Sandbox attribution — independently supported, not universalized

Executed an **unchanged scratch copy** of `root-identity-control.py` with `python3 -B -I`; never ran its evidence-writing candidate copy. Both controls returned exit 0:

```text
original --ro-bind / /:  65534 65534 /
corrected private /:    1000 1000 /
corrected private /tmp: 1000 1000 /tmp
```

This independently reproduces the ownership change asserted by the evidence. Current installed Skillex `dist/index.js:222–244` traverses parents and refuses owners other than root or the current user; its recorded UID-65534 refusal at `/` is consistent with that actual check. Original failure receipts directly show the unsafe-ancestor error in import/skills/generated/hermetic-canary/registry paths; other receipts show downstream `partial`, missing activation, or failed-init assertions. The generated suite originally stopped **before** its injected BMAD-failure assertion and now completes. The correction preserves the ownership rule, production code and test assertions rather than bypassing them.

The bounded excerpts do **not** individually establish the same immediate mechanism for every assertion in all 34 suites (some truncate before diagnostics). Accordingly I do not infer that every unrelated assertion has independently proved identical causation. What is demonstrated is a real shared invalid sandbox boundary, multiple matching direct diagnostics, and exact unchanged-suite recovery coverage with a corrected root. That is sufficient support for the document's bounded statements and decomposed acceptance; it is not proof of aggregate interaction/order independence. No unresolved source defect is established by these receipts.

### 3. Safety and support code — PASS for this captured execution

Read `run-recheck.py`, `run-focused.py`, `root-identity-control.py`, and `finalize-receipts.py`; all parse successfully without creating candidate bytecode. Read actual suite/runner and hermetic-environment boundaries in support of the review.

- Initial bad root-bind runner is intentionally historical reproduction and is explicitly labeled unsuitable for normal gates in README:36. It is not secretly offered as the corrected runner.
- Drivers use real wait return codes, bounded execution, raw-byte hashes and explicit marked output omission. Full status and first failure excerpts retain all 34 failed suite identities. Saved source digests match the unchanged tests/helpers; no new quarantine or skip mutation is in this candidate.
- Fixture HOME/XDG/Git/npm state and writable scratch are private; sandbox `/tmp` is a bind of private scratch, not the host system temp. Real PostgreSQL was configured on disposable loopback ports with strict disposable-test mode, and both captured clusters have successful stop receipts. No live project, registry or board operation is shown.
- Reproduction caution, **not a current blocking finding:** the focused driver does not wrap all work after PostgreSQL start in `try/finally`, unlike the initial driver. An exceptional future invocation could leave its private cluster running. The actual candidate records stop exit 0; these scripts are inspect-before-run capture tools, not a general unattended runner.
- Reproduction caution, **not a current blocking finding:** the finalizer contains capture-specific `/133` parsing and embeds aggregate exit/pass numbers. It is not an independent generic aggregate oracle. Independent status parsing above confirms those numbers for this capture; receipt hashes alone are not execution attestation.

### 4. Product proof and claim boundaries — PASS

- Packed generated receipt reports the actual package `1.5.73`, **736,492 bytes / 73 entries**, and its suite source invokes real `npm pack`, extraction, packed CLI and Copier. It honestly declares a local BMAD installer fixture rather than calling that fixture the real installer.
- Corrected tree receipt reports **82 non-.git entries**, hidden names, repeat-init delta `[]`, migrations `[[],[]]`, seven supported roots and no listed unsupported roots. The evidence correctly limits hashing to regular bytes and **literal symlink text**, not referent bytes. Separate suite assertions cover HEAD/clean Git status. No target-preservation claim stronger than this is inferred.
- Real BMAD installer contract exits 0 initially and focused. Real config-authority contract initially exits 1, focused exits 0, and its source fails rather than skips unavailable real prerequisites. Corrected receipt reports fresh init, BMB `v2.2.2`, CIS `v0.3.2`, contract rows 1–7, repeat setup/repair x3 and scripts-only restore.
- Secret/materializer evidence is scoped correctly: fake-op success/failure and the actual managed shell script, not live 1Password materialization. Comment-only receipt reports script exit 0 and equal SHA-256 `7f2f184a826e00f2c6e49f3f8e8accc14c88fb196d1186bae7091aaf6e5691af`; explicit opt-out is distinguished from runtime comment-only no-op.
- The old metadata-boundary and Crank failures are historical, not current holds; saved aggregate status marks the current suites PASS, and installed/vendored Crank hashes agree.
- Historical npm 1.3.0 provenance remains historical and was not reverified here. No new npm release is needed by the stated scope.

### 5. Credentials, links and honesty — PASS within stated limits

Resolved every relative Markdown link in the main evidence record and recheck README against the checkout: **no broken local links**. External historical URLs were not network-revalidated.

Screened all 133 changed text files for common GitHub token, AWS key, private-key header and Authorization/Bearer patterns: **no matching credential material**. This is not an exhaustive secrets audit. The GitHub token is a real credential read in memory for the two real installer contracts; an unqualified claim that *no real credential was used at all* would be inaccurate. The candidate correctly distinguishes that token from live vault/1Password injection, and does not save its value in the durable commands/receipts. Raw captures and their recorded hashes are not cryptographic provenance attestations.

## Acceptance disposition

**Evidence accuracy: PASS. Product acceptance: recommend closeable for the supplied seven criteria**, with the parent explicitly recording acceptance of the decomposed gate and independent same-SHA SPEC/QUALITY verdicts. There is no supplied literal single-green-aggregate requirement to invent, nor a product fix to demand merely from the invalid-sandbox run. Coverage rationale is complete original suite-status inventory plus exact failed-suite recovery, real installer contracts, packed lifecycle/Copier, secret safety and unchanged-tree proof. The aggregate itself must still be reported as red; a later correctly isolated aggregate would add interaction confidence, not retroactively change exit 1.

No full suite, long contract, source mutation, receipt regeneration, board request, merge or publication was performed by this reviewer. Only scratch audit/control files and this verdict were created. Preserve `[skip ci]` on any authorized main landing tip as instructed; this verdict does not itself land it.
