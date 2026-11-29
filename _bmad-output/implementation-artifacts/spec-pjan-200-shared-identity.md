---
title: 'PJAN-200 preserve declared shared-board identity'
type: bugfix
created: '2026-11-28'
status: in-progress
baseline_commit: 42a423c04ffe731e9da886d6f34689e18f9197f7
review_loop_iteration: 0
context: []
---

Fix TOLT identity for every deliberately shared provider-board participant (pillar `belsky-doctrine`); stop at this neighbouring level.

<frozen-after-approval reason="Delegated accepted PJAN-200 scope; completion authorized by parent">

## Intent

**Problem:** Reconciliation stores a single board claimant, filters other valid participants before provider verification, then proposes destructive demotion. Legacy registry and init duplicate checks also reject deliberate sharing. Provider identity must remain provider-owned.

**Approach:** Reuse existing `ticket_provider.scope_label` / `scope_default` declarations to recognize compatible sharing, not a hardcoded TOLT exception or blanket duplicate waiver. The Flume handbook's operator-owned `tolt-shared-board` and `tolt-shared-identifier` exceptions are read-only authority confirming the existing three participants; do not import Flume implementation or change its policy. Keep provider/workspace/board identity checks and provenance intact. Existing scope metadata is not permission to share different boards or conflicting labels/defaults.

## Boundaries & Constraints

**Always:** All source writes are confined to this isolated `PJAN-200-shared-identity` worktree. Preserve all shared main WIP, other worktrees and unrelated files. Ordinary source repair only. Use a real throwaway production registry service and uniquely named disposable PostgreSQL database, isolated home/credentials and injected providers. All scratch and logs go below the profile scratch directory (TMPDIR). Existing tests that insist on /tmp must execute in a private mount namespace with /tmp bound to profile scratch, not host /tmp. Use installed Codex CLI for implementation if feasible; no recursive teams. Do not review your own implementation: parent separately commissions SPEC then QUALITY gates.

**Ask First:** A real unresolved policy ambiguity or a requirement needing effects outside this source boundary.

**Never:** Plane mutation; live registry/fleet apply; board relink/split/create; routing, account, credential or permission changes; restarts; schedules; other repo edits; stash/autostash/reset/discard; main branch switching, editing, push or merge; weakening assertions or gates; self-certifying independent review. No TOLT hardcode where declarations suffice. Parent owns landing and ticket handback. Commit only explicit ticket paths using `git add -- paths` and `git commit --only -- paths`; message includes PJAN-200.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|---|---|---|---|
| Shared board | Three TOLT declarations, unique repo labels, one default, injected Plane facts; several insertion orders | All linked to recorded board, correct TOLT provider identifier, scopes intact; dry run writes nothing | No demotion or identity deletion |
| Persistence | Stale confirmed identities in disposable real service | Apply writes correct identity to manifests/index; confirmation and scope preserved; repeat/refresh/reindex no churn | No service stub substitution |
| Accidental collision | Undeclared duplicate, different-board participant, duplicate scope label, multiple defaults | Reject or clearly report false binding; preserve recorded evidence rather than silently accepting | No blanket waiver |
| Provider boundaries | Same identifier across providers/workspaces, archived board, failed listing | Isolation and archived diagnostics retained; provider failure non-destructive | No invented provenance |
| Compatibility | Legacy YAML load/save and init checks | Compatible sharing accepted, collisions still refused | Retain all prior safety regressions |

</frozen-after-approval>

## Code Map

- `src/project/identity.ts`: `reconcileProjectIdentity`, `reconcileOneProject`, claimed-board map, provider-confirmed stamps and degraded preservation. Current claim key lacks workspace and last insertion wins. All claimants must remain visible for collision decisions.
- `src/project/ticketScope.ts`: existing scope projection; canonical place for a bounded reusable compatible-sharing predicate/diagnostic consumed by reconciliation and validation.
- `src/project/index.ts`: legacy `validateProjectRegistry` and `validateNoDuplicateProject` init checks. Service loader intentionally validates only index structure to keep other projects readable; report service collisions during reconciliation without turning every legacy binding into an unreadable registry.
- `src/project/manifestIndex.ts`, `registryService.ts`, `registryClient.ts`: production manifest persistence and index seams; only change if evidence requires it.
- `tests/project-identity-regressions.mjs`, `shared-board-scope-regressions.mjs`, `pjan-80-registry-regressions.mjs`, `project-registry-regressions.mjs`: reuse these established seams. The real service runs as a child because synchronous registry client would deadlock an in-process server.
- `tests/helpers/hermetic-suite.mjs`, `hermetic-env.mjs`: mandatory first import/environment allowlist. Prefer extending existing PG-granted suites over new grants. `/tmp` currently wins scratch selection; private bwrap binding enforces delegated scratch constraint without unrelated harness redesign.
- Flume `contracts/handbook.yaml:502-531`: read-only operator declaration for tolt, tower-of-dumb-things, lost-things-forge. No new runtime dependency.
- `_bmad-output/implementation-artifacts/spec-pjan-80-project-registry.md`: manifest-owned definition; index refresh may update derived state but not silently rewrite canonical bindings.

## Tasks & Acceptance

**Execution:**
- [ ] Add failing hermetic shared identity and declaration-compatibility cases through existing test seams; retain logs before repair.
- [ ] Repair claimant accounting and narrow reusable sharing validation in `identity.ts`, `ticketScope.ts`, `index.ts`.
- [ ] Extend real disposable PostgreSQL/production-service regression to apply and read back all three manifests and SQL rows, then repeat reconciliation/refresh/reindex with no churn. Cover YAML and touched init checks.
- [ ] Run focused identity/shared-board/registry suites and PJAN-75 preservation, then actual typecheck/build/npm test. Attribute any failure against the exact baseline without weakening gates.
- [ ] Record bounded evidence/AC map and candidate handoff, commit explicit ticket paths only; leave independent reviews and landing to parent.

**Acceptance Criteria:**
- Given all three declared TOLT participants, when all-project dry run uses injected provider facts in multiple insertion orders, then all retain linkage/identity with no fixture manifest, registry or fleet writes.
- Given disposable production service/database fixtures, when apply runs and service/index/manifests are read back, then board/workspace/identifier/provenance/scopes survive, and repeat plus refresh/reindex do not churn. YAML and init paths preserve compatible sharing too.
- Given undeclared/different-board/conflicting sharing claims, when validated/reconciled, then they are rejected or clearly reported; isolation, archived diagnostics and degraded preservation survive.
- Given the destructive baseline, when new regressions run before/after repair, then retained red/green output proves the fix; existing PJAN-75 incomplete-agent declaration test still runs.
- Given final source, when typecheck/build/npm test execute hermetically, then actual outputs/exits are recorded, baseline failures distinguished, and parent receives SPEC/QUALITY verification instructions.

## Spec Change Log

## Design Notes

No new routing system or handbook loader: canonical manifest scopes express deliberate participation, while validation requires same provider/workspace/nonempty board with distinct nonempty labels and at most one default. Consider all participants, not just a pair of last claimants. Single-owner collisions should be diagnosed non-destructively rather than opportunistically stripping another recorded claimant.

## Verification

Commands: `node tests/project-identity-regressions.mjs`; `node tests/shared-board-scope-regressions.mjs`; affected registry and init suites; `node tests/pjan-75-regressions.mjs`; `npm run typecheck`; `npm run build`; `npm test`. Record absolute scratch log paths and exits. Independent reviewers must inspect exact candidate commit and re-exercise disposable persistence, not merely formatted reports.

### Implementation execution context

The coordinating worker has already prepared a disposable Postgres cluster: PGHOST=/home/delorenj/.hermes/profiles/pjangler-pm/cache/scratch/pjan200-delivery/pgsocket, PGPORT=55437, PGUSER=delorenj. Use its postgres admin database only to create/drop uniquely named test databases; never default to host PostgreSQL. Do not start/stop this cluster; coordinator owns its lifecycle. Logs/scratch base is /home/delorenj/.hermes/profiles/pjangler-pm/cache/scratch/pjan200-delivery. Repository node_modules is linked and pinned CommonProject submodule initialized. Baseline source archive exists at the scratch base/baseline for red-before proof and baseline attribution. Coordinator separately runs baseline gates; focus on test-first implementation and final focused/gate runs, then leave commit to coordinator. Never recurse into other agents. Explicitly export TMPDIR to the profile scratch base in shell commands (the login shell otherwise rewrites it). You are already inside a private bwrap mapping of /tmp and ~/.claude/tmp onto profile scratch. No need to nest bwrap. Parent handles independent reviews after your implementation, no self-review. Preserve plan frozen intent. Do not run another BMAD workflow, install tooling or mutate skills; coordinator loaded required workflows and owns the spec boundary.
