# PJAN-57 current recheck receipts — 2026-11-29

Target: `ed80fff3953c0fa81dc1788a697f030be8fc22f7`, `@delorenj/pjangler@1.5.73`, CommonProject `d00d0e63a90186cce50b885c8717131eae45df91`. Parent supplied live ticket authority. Only the ticket evidence record and this directory are candidate changes; no source, registered suite, dependency lock, template, board or release configuration was edited.

## Outcome and applicability

- Build/typecheck, recipe ownership suite, secret dogfood and explicit PJAN-147 opt-out: exit 0.
- Packed CLI + actual Copier: **exit 0 on focused recovery**, `736492` bytes, `73` archive entries. Generated suite uses the explicitly local BMAD fixture (6.12.1), **not** the real installer. Immediate returned/direct audits, repeat init and two migrations pass. Scratch-only tree instrument: **82 entries**, repeat-init `[]`, migrations `[[],[]]`; regular bytes + hidden names + symlink link text, not dereferenced target bytes. `.git` excluded; suite checks one HEAD/clean status independently.
- Actual `test:bmad-installer-contract`: exit 0 (initial and focused). Actual `test:bmad-config-authority`: exit 1 in initial sandbox, **0 corrected focused**; fresh init and actual installed BMB scripts, rows 1–7, three setup/repair rounds, Core help readback, scripts-only restore. Resolved bmb v2.2.2/cis v0.3.2 under current verified production pin 6.12.1. Token read with `gh auth token` only into process memory and passed to these two contracts, never command arguments or saved config/output.
- One aggregate `npm test`: **exit 1, 133 attempted steps, 99 pass / 34 fail**, including five repository gates. Its typecheck/build and all five gates passed. Every failed suite was rerun individually after correcting evidence-runner isolation: **34/34 exit 0** (33 `focused-<suite>` receipts plus `generated-focused`). There was **no second aggregate run**. This is decomposed recovery, **not a green aggregate exit**.
- Former PJAN-166 metadata boundary suite passes in aggregate. The current source queries exact `6.3.1-next.12`/`.13` releases and accepts scalar/single-array metadata instead of the historical broad-list assertion. Crank drift passes, and both installed source digests equal the vendored files (read-only check, not a skip).

**PM disposition needed:** independent review of this exact candidate, and explicit acceptance of decomposed recovery as criterion 6's applicable gate (or a later correctly isolated aggregate if a literal single-green-run is required). No unresolved lifecycle product defect was demonstrated. Do not restore the old PJAN-166 hold, silently waive a failure, or require another npm release.

## Why the first aggregate was red

The initial evidence sandbox used `bwrap --ro-bind / /`. In its unprivileged user namespace, host-root-owned ancestors map to UID 65534. Skillex's real ancestor check (`node_modules/@delorenj/skillex/dist/index.js`, `inspectParents`) accepts UID 0 or current UID 1000, and correctly refuses UID 65534. Initial packed init failed at `skills.project-manifest`, before its intended installer-failure assertion. Several other suites reported downstream `partial`/refusal outcomes from this same boundary.

The correction is **only in evidence support**: `run-focused.py` creates a private root tmpfs (UID 1000), mounts host children read-only, then binds the ticket worktree and private scratch writable. `/tmp` is a bind of that private scratch, because the existing helper explicitly selects `/tmp`; the host system temp directory is not the fixture destination. The [root identity control](root-identity-control.json) records the two real `stat` outputs. [sandbox-identity.txt](sandbox-identity.txt) records UID 1000 for `/` and `/tmp`, actual Node v26.4.0, Copier 9.14.0, installed Skillex 0.4.10. Existing suites/helpers and production ownership rules are unchanged. Both private trust-auth PostgreSQL clusters were started and stopped with recorded exits; no live database, project registry, board or init was used.

The first driver inherited a Python-launcher TMPDIR pointing at an operator private cache rather than the active Hermes scratch root. It did **not** use the host system `/tmp`; the focused driver explicitly uses active-profile scratch. The checked-in drivers now construct that profile scratch path from `Path.home()`. Early bare Copier probing also hit ambient PYTHONPATH contamination; clean driver environments omit PYTHONPATH/PYTHONHOME, and the actual Copier executable then runs successfully. Neither tool was reinstalled or patched.

## Receipt contract

- `manifest.json`: initial commands, real numeric exits, bounds/durations, original byte counts and SHA-256, redacted receipt SHA-256.
- `focused-manifest.json`: corrected commands/exits and the exact 34 failed suite names selected from the original run; includes 43 recorded steps and no nonzero exit.
- `<name>.txt` / `<name>.exit`: captured stdout+stderr and numeric process exit. Drivers exit 0 after collecting even when a child fails; **child `.exit` is authoritative**, not driver status.
- `full-test.txt`: bounded head/tail of the original 710037-byte aggregate, omission marked. `full-test-status.txt` keeps every gate/suite status and summary; `full-test-failure-excerpts.txt` keeps the first 2400 characters of each of the 34 failures. No omitted payload is represented as passed. Original aggregate SHA-256 is in the manifest.
- `source-digests.json`: current source/helper/suite/template hashes. `crank-source-digests.json`: read-only installed/vendored comparison. Old `../receipts/`, previous manifests/reviews and npm1.3.0 provenance remain historical and untouched.
- `finalize-receipts.py`: verifies all recorded exit files and receipt hashes, derives bounded failure/status views from the original actual capture, and computes source/crank digests. Private raw sources are ephemeral, not required for reading the durable verdict, and not release links.

Path prefixes are replaced with `<HOME>`, `<REPO>`, `<SCRATCH>`; only verbose middle regions are omitted with a marker. Token strings were not present in durable receipts; bounded common-token/private-key screening found no matches. This is not a cryptographic attestation check or exhaustive secret-security audit. Local npm install reported seven moderate dependency vulnerabilities; no `npm audit fix` or dependency mutation was attempted.

## Reproduction / exact command families

All heavy work uses `heavy` inside the support drivers; every test child is additionally hermetic through the repository preamble. Use a fresh isolated ticket worktree with the recorded submodule initialized, and inspect the drivers before running them. `run-recheck.py` intentionally retains the **initial, known-invalid root-bind sandbox** to reproduce its failure, not as the recommended normal gate. `run-focused.py` is the corrected sandbox and consumes existing failed statuses; do not blindly rerun the whole matrix.

```text
npm ci --ignore-scripts
npm run build
npm run typecheck
node tests/pjan-57-lifecycle-recipes-regressions.mjs
node tests/pjan-57-dogfood-regressions.mjs
node tests/generated-project-lifecycle-regressions.mjs
node tests/pjan-147-env-materialization-opt-out-regressions.mjs
npm run check:submodules -- --recursive --archive --npm
npm test                                           # exactly one attempt
python3 .../PJAN-57/build-tree-probe.py
node <private-scratch>/pjan57-tree-probe.mjs
node tests/<each-failed-suite>.mjs                  # failed suites only, corrected sandbox
npm run test:bmad-installer-contract                # bounded 300s
npm run test:bmad-config-authority                  # bounded 420s
```

Each full argv is in the two manifests. Real installer commands use current production pin 6.12.1, no retired broad-metadata policy. Public package1.3.0 was **not** re-downloaded here; historical digest/provenance and reviews are preserved in the parent ledger. No npm publish, GitHub release, new tag, main push/merge or Plane action is part of this candidate. Parent must retain `[skip ci]` on any eventual main landing tip to avoid an unintended release.
