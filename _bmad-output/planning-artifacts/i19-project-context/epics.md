---
status: draft
stepsCompleted:
  - prerequisites-and-requirements
  - epic-design
  - story-decomposition
  - bounded-validation
inputDocuments:
  - https://github.com/delorenj/33GOD/blob/538b0a1/_bmad-output/planning-artifacts/prds/prd-33GOD-2026-12-20/prd.md
  - https://github.com/delorenj/33GOD/blob/538b0a1/_bmad-output/planning-artifacts/prds/prd-33GOD-2026-12-20/addendum.md
  - https://github.com/delorenj/33GOD/blob/538b0a1/_bmad-output/planning-artifacts/architecture/architecture-i19-value-evidence-2026-12-20/ARCHITECTURE-SPINE.md
  - https://github.com/delorenj/33GOD/blob/538b0a1/_bmad-output/planning-artifacts/value-evidence-build-flow.md
contract: pj-i19-ad1-ad6/2
owner: pjangler-pm
publication: committed-source-documents
planning_revision: 2026-12-23-r3-settlement
workflow_mode: unattended-owner-delegation
binding_authority: krebs-i19-authority/3
---

# PJangler I-19 — Project context epic breakdown

## Overview

Resolve cwd for this intake; build trustworthy project context for every supported session intake. Cwd supplies advisory project context, never session or ticket identity. This is the PJangler `project.identity` contribution to [33GOD-193](https://plane.delo.sh/33god/browse/33GOD-193/), not another root backlog. [33GOD-194](https://plane.delo.sh/33god/browse/33GOD-194/) may reuse source-qualified evidence without adopting historical tickets into provenance trees.

The final PRD, addendum A7 and final architecture AD-1/6 govern. Reconciliation retains the existing epic and three stories, isolated characterization and singular owners, adding only the independent r3 lookup story PJAN-264. This revision records the settled Krebs terms, preserves the separate project-context offer and keeps Fibonacci planning estimates and explicit recovery constraints. No new approval of the build is requested.

The 2026-12-23 desk direction authorizes committing and pushing this epics document and the [r3 contract answer](contract-answer-r3.md); it supersedes their earlier local-only restriction. It does not authorize publishing the private PJAN-257 fixtures or retrying its recorded tool-consent refusal. No runtime activation, access change, workspace migration, new clock or paid evaluation is included. Independent reviews remain agent-owned, not operator sign-off. The draft marker applies only to the separate project-context carrier offer, not the settled Krebs authority contract.

## Requirements Inventory

### Functional Requirements

- **FR-19.1:** Resolve nearest enclosing `.project.json` and cross-check the existing registry. Preserve canonical project identity separately from provider, declared workspace, immutable board ID, display prefix and shared-board scope.
- **FR-19.2:** Return an eligible default board only for a registered, nonconflicting, complete linked Plane binding explicitly in the 33god workspace. Never turn a helper's workspace default into a declaration.
- **FR-19.3:** Absent/malformed/unregistered/stale/unavailable/conflicting context, missing board, Trello and out-of-workspace binding produce distinguishable reasons. Intake warns once per native session and continues.
- **FR-19.4:** Unbound cwd removes only the default board; explicit ticket refs and prior/dispatch/claim bindings survive. Two same-cwd sessions remain independent.
- **FR-20/21 boundary:** Initial explicit prompt ref wins, otherwise held binding precedes matching. Once bound, later mentions alone cannot rebind; only authorized explicit correction is effective next turn. PJangler supplies context, not these decisions.
- **FR-11 boundary:** Native hook/request equality and continuation/child evidence are runtime/gateway/ASM responsibilities. Unproven identity remains unknown, not inferred from directory or time.
- **I-20/AD-8 boundary:** Source-linked characterization can proceed independently; fixtures or ticket closure are not independently verified outcomes, deployed coverage or accounting authority.

Other FR-1..18 work remains with its named owners; this component plan does not claim full initiative coverage.

### NonFunctional Requirements

- Fail-open resolution/intake; no lifecycle transition, binding deletion or session-wide block on missing context.
- Separate observed manifest/index identity, source revision and freshness from eligibility. Missing facts remain null/unknown with reasons.
- Bounded hook consumption within the owner's shared budget; timeout/failure continues and retries on the next prompt. The addendum's two-second warm intake target is proposed for the whole intake, not a measured PJangler resolver result.
- No hidden manifest/index refresh, enrollment, repair, reindex, provider write or migration in the intake read.
- Isolated characterization uses private HOME/XDG/registry and profile scratch, with no inherited secrets or live provider/hook/model calls. Preserve fixture manifest/index bytes.
- Krebs alone dispatches implementation. No board lease or local marker is a provider CAS. Code requires independent specification and quality review; PM does not edit code.

### Additional Requirements

- Reuse current manifest, info and shared-scope seams delivered through PJAN-80/200. No second registry, session detector, binding store, hook publisher or invented `/v1/resolve?cwd=` route.
- Reconcile PJAN-243 projection needs without duplicating its authenticated n8n seam. Preserve PJAN-231 relocation restrictions and PJAN-87 holds.
- Bloodbank owns intake warning presentation/dedupe, native-hook contracts and facts; BB-97 is its agreement and BB-98 its existing fixture carrier. Pilot owns qualified ticket lookup/provider writes through PX-54. Root/Grolf owns the Krebs agreement through 33GOD-195. Candystore and gateway own usage joins and retained accounting.
- Only the directly affected PJangler/Bloodbank context mapping must be agreed before changing this producer/consumer seam. Do not make unrelated spend reports, lineage-cache implementation, full harness rollout or value reporting prerequisites of local characterization or a bounded context adapter.
- Existing desk Candybar owns attendance. No second timer or PM schedule. Epic/desk relations are coordination links, not provenance parents.

### UX Design Requirements

No new UI or starter template. A warning names the actual unavailable-default-board reason in one line without blocking work. The session-aware intake owns warning-once behavior; PJangler does not persist warning state by cwd. No review/build confirmation chore for Jarad.

### FR Coverage Map

| Requirement | Epic 1 stories / bounded contribution |
|---|---|
| FR-19.1 / AD-1 | 1.1 exact identity offer; 1.2 existing-source fixtures; 1.3 context adapter |
| FR-19.2 | 1.1 declared eligibility; 1.2 missing-workspace and shared-board cases; 1.3 no inferred defaults |
| FR-19.3 | 1.1 reason vocabulary; 1.2 negative cases; 1.3 Bloodbank warning/fail-open consumption |
| FR-19.4 | 1.1 ownership contract; 1.3 explicit/prior-binding preservation and two-session isolation |
| FR-20/21 | 1.1 required Krebs terms; 1.3 consumes accepted binding behavior only |
| FR-11 | 1.1 native evidence boundary; runtime owners prove actual hook-to-request joins |
| I-20 / AD-8 | 1.2 source-qualified evidence only; no outcome or spend inflation |

## Epic List

### Epic 1: Start sessions with trustworthy project and board context

[PJAN-255](https://plane.delo.sh/33god/browse/PJAN-255/). Start work in any directory without guessing a board or losing an explicit ticket. One epic consolidates the shared identity seam; no separate infrastructure/platform epic or new database is needed. FRs covered: FR-19, with bounded FR-20/21/11 input contracts.

## Epic 1: Start sessions with trustworthy project and board context

### Story 1.1: Agree project-context and native-session owner contracts

[PJAN-256](https://plane.delo.sh/33god/browse/PJAN-256/).

As the intake integration owner,
I want an exact project-context offer and the binding-owner response,
So that identity is consumed without duplicating another owner's authority.

**Kind:** Shared-contract coordination; consumes the relevant 33GOD-195 binding terms. **Own-work estimate:** 3 Fibonacci points. Existing native board value M is only the pre-migration carrier, not a claim that Fibonacci is supported.

**r3 superseding disposition:** PJAN-256's authority-mapping deliverable is satisfied by the [r3 answer](contract-answer-r3.md) under the desk's explicit settlement. The acceptance text below records the original offer. Any outstanding affected-owner project-context/carrier mapping is allocated to PJAN-258, not a reason to keep PJAN-256 open or hold PJAN-264. PJAN-258's existing dependencies and all named holds remain in force.

**Acceptance Criteria (historical offer; allocation above supersedes its closure gate):**

**Given** final AD-6 and Bloodbank's existing consumer disposition,
**When** PJangler offers `pj-i19-ad1-ad6/2`,
**Then** retain a concrete proposed field map, reason vocabulary, source/freshness distinctions and the bounded no-hidden-mutation contract,
**And** Bloodbank accepts or counters the exact affected revision before shared edits; no deployed endpoint or registered schema is invented.

**Given** the binding boundary in 33GOD-195,
**When** root/Grolf returns its affected terms,
**Then** name harness/native session and prompt ordering, durable decision identity/version, initial precedence, next-turn correction, idempotent retry/recovery and conflict handling,
**And** an unbound default board cannot erase explicit/prior bindings or trigger a lifecycle start. A verified interactive binding outranks a stale launch header; proven dispatch work remains separate and unresolved conflicts remain unknown.

**Given** shared-board, unregistered, missing-workspace, stale, conflicting and unavailable context,
**When** eligibility is evaluated,
**Then** canonical project and qualified board namespace stay distinct and every ineligible case has a reason,
**And** warning dedupe belongs to Bloodbank's native-session boundary, not a cwd cache.

**Given** runtime, spend or lineage requirements outside the context adapter,
**When** assessing readiness,
**Then** record those owner boundaries without requiring every remote subsystem to finish before bounded context work,
**And** do not close this agreement based on architecture-final, ACK, silence or an unallocated wire map.

Owned paths: existing PM contract packet and this component planning document. No implementation dispatch merely to wait for agreement. The directional dependency is 33GOD-195 -> PJAN-256 -> PJAN-258; there is no self-link to PJAN-256.

### Story 1.2: Characterize existing project-to-board identity offline

[PJAN-257](https://plane.delo.sh/33god/browse/PJAN-257/).

As an intake consumer,
I want reproducible fixture evidence for existing project-context reads,
So that missing or stale evidence cannot be mistaken for a verified board.

**Kind:** Independent local work; no external seam agreement prerequisite. **Own-work estimate:** 3 Fibonacci points, native M pending Pilot's points support. Resume the preserved candidate rather than creating another implementation.

**Acceptance Criteria:**

**Given** pinned PJangler source and disposable private fixtures,
**When** nearest-manifest, readProjectInfo and shared-scope seams run,
**Then** record actual root/nested/nearer manifests, normalized/conflicting identity, absent/malformed/unindexed/stale/unavailable context, missing/out-of-workspace/Trello bindings and valid/conflicting shared scopes,
**And** distinguish current behavior from proposed eligibility; do not falsify characterization to match a future adapter.

**Given** fixture HOME/XDG/registry and no inherited secrets,
**When** reads repeat or fail,
**Then** manifest/index bytes remain intact and external effects are absent,
**And** no live registry/provider/hook/network/model call, enrollment/reindex or host configuration is used. An injected registry fixture does not prove the real loader is effect-free.

**Given** immutable inputs, source pins and command exits,
**When** independent specification and quality reviews examine the candidate,
**Then** retain actual findings and resolve test-isolation and classification defects,
**And** fixture counts never claim first-turn native binding, warning integration, request attribution or fleet coverage.

Ownership and recovery: one Krebs-dispatched delegated worker; outputs stay in the existing private `offline-characterization/` checkpoint and scratch. No production source/test edits, commit, push, upload, PR or deployment. Read its HANDOFF.md first: the report/checksum describe the rejected original, not the unverified repairs. The recorded denied repair-test action may not be retried, rephrased or bypassed without its actual approval; general build approval is not that consent. Planning does not repeat the action or erase its hold. Preserve the candidate and the independent failed reviews.

### Story 1.3: Integrate accepted project context at the existing intake seam

[PJAN-258](https://plane.delo.sh/33god/browse/PJAN-258/).

As an operator starting a supported session,
I want trustworthy project context without losing an explicit ticket or established binding,
So that an unbound directory does not interrupt work or invent attribution.

**Kind:** Shared producer/consumer integration. **Own-work estimate:** 5 Fibonacci points; native L is the temporary supported carrier until points support exists. Prerequisites: Story 1.1's affected contract and Story 1.2's current-source findings; no future-story dependency.

**Acceptance Criteria:**

**Given** accepted PJangler/Bloodbank context mapping and the relevant Krebs preservation terms,
**When** the existing source seam is adapted,
**Then** supply canonical project, declared provider/workspace/board/scope, source/freshness and reasoned eligibility,
**And** do not add another registry, binding store, session detector, hook publisher or assumed endpoint. Do not edit another component's code from this repo.

**Given** absent/malformed/unregistered/stale/unavailable/conflicting, no-board, Trello or out-of-workspace context,
**When** Bloodbank consumes the adapter result,
**Then** warn once per native session, continue normally and preserve explicit/prior binding precedence,
**And** two sessions in the same directory do not share warning or binding state. A directory, fallback ID or timestamp cannot establish binding or child inheritance.

**Given** isolated accepted-owner cases,
**When** timeout/failure, repeated callbacks and two same-cwd sessions are exercised,
**Then** consumer behavior is reproducible and fail-open, retrying next prompt without ticket-state changes,
**And** independent review distinguishes adapter behavior from separately owned per-harness native runtime/request-join proof.

Integration remains contract-dependent. Its board hold and directed PJAN-256/PJAN-257 prerequisites are authoritative; no dispatch or runtime rollout is implied by this plan. Preserve actual publication, access and denied-action restrictions.

## Exact PJangler offer: pj-i19-ad1-ad6/2

This is a proposed value-object field map, not an event type, endpoint or installed API. Revision 1 remains historical in the existing PM contract packet. Revision 2 narrows the gate to affected consumers and answers Bloodbank's request to separate source observations from eligibility.

- Input: `cwd` for one resolution observation. Neither input nor response creates a session binding.
- Response: `contract_revision`; `project {id, manifest_path, registered_path}`; `board {provider, workspace, id, identifier, scope_label, scope_default, binding_state}`; `source {manifest_digest, index_revision, observed_at, registry_status, freshness}`; `eligibility {default_board_eligible, reason}`. Unknown scalars are null; `freshness` is `current|stale|unknown`, and `registry_status` is `indexed|not_indexed|stale|unavailable|conflict|unknown`. Source paths are local diagnostics, not bus payloads.
- `reason` is exactly one of `eligible|manifest_absent|manifest_malformed|identity_missing|identity_conflict|project_unregistered|registry_unavailable|registry_stale|path_mismatch|board_missing|binding_incomplete|provider_unsupported|workspace_missing|workspace_ineligible|scope_conflict`. The adapter reports the first failed check in that order, retaining source diagnostics separately; it never marks an unknown check eligible. Bloodbank may counter this ordering before implementation.
- `default_board_eligible=true` requires corroborated registered location/identity, complete linked Plane binding, declared 33god workspace and compatible shared scope. Missing workspace is not filled by a URL default. No hidden refresh/repair or network call is permitted by this proposed read contract.
- Bloodbank maps this value object to its canonical input carrier, warning reason and session dedupe. The exact carrier and contract-test revision must be named by both affected owners; local observations cannot certify remote freshness.
- Proposed contract cases `pji-context-cases/2`: eligible root/nested/nearer; no/malformed/conflicting identity; unregistered; unavailable/stale/path mismatch; no/incomplete board; Trello; missing/foreign workspace; shared-scope success/conflict; read repeat leaves bytes unchanged; timeout continues; same-cwd sessions independent; explicit/prior binding survives every ineligible result. These are planned vectors, not executed tests.
- Needed from **33GOD-195**: sole Krebs binding/start authority; durable decision lookup keyed by harness/native session, qualified ticket ID and source/evidence/version; native prompt/turn ordering plus submission time; initial explicit > held > matching; later mentions do not rebind; explicit correction next turn with retained intervals; idempotent intake/retry with unknown outcomes; verified interactive versus stale-header and independent dispatch conflict treatment; no lifecycle start from context/intake; proven-child inheritance with independent explicit-child preservation. Equal/concurrent order without evidence stays unknown. PJangler does not implement lineage storage/cuts or the atomic estimate/child-count/start decision, nor wait for unrelated cache/report completion to characterize cwd.

## r3 settlement amendment (2026-12-23)

This amendment supersedes earlier statements that the Krebs authority terms need peer re-approval. The historical project-context offer remains above for source continuity; it is not a second binding contract. The [committed answer](contract-answer-r3.md) maps every PJangler question to authority §8 and maps `pji-context-cases/2` to §5.3 tier 4 only. A contract defect is commented with its section number on PJAN-256 and 33GOD-195 while work continues against r3.

### Story 1.4: Read authoritative session binding through the Krebs JSON CLI

[PJAN-264](https://plane.delo.sh/33god/browse/PJAN-264/). Serve every supported PJangler intake consumer through one read-only Adapter, not another binding store. Own-work estimate: 3 Fibonacci points (native M compatibility carrier).

**Given** a caller-supplied certified binding key, principal, turn and optional pinned binding revision, **when** pj reads a binding, **then** invoke `krebs authority binding --json` with JSON stdin and return the validated qualified ticket/source/version/interval/evidence with distinct `bound|unbound|pending|unknown` statuses. Do not guess identity from cwd or reconstruct precedence locally.

**Given** context failure or an unavailable, timed-out, invalid or refused authority response, **when** lookup completes, **then** preserve uncertainty with explicit diagnostics, never erase a prior binding, write to the authority or start lifecycle work. Bound subprocess lifetime, output and cancellation. Context cases belong only to the match tier; certified explicit, dispatch/claim and inherited assertions stay with Krebs.

**Given** isolated fake authority executables and actual adapter/CLI entry points, **when** normal, pinned-revision, failure and independent-session cases run, **then** preserve the request and response contract with no live authority/provider/registry calls. Reuse applicable r3 V14-V18 and V34. Independent specification/quality review and the repository gate precede source landing. Fixture proof is not real authority integration proof.

This bounded lookup is independent of PJAN-257's characterization and PJAN-258's context producer/consumer mapping; it does not read their private candidate or retry the denied repair-test action. Its implementation can proceed against r3 before 33GOD-207 exists. Real end-to-end authority proof remains with that upstream implementation and subsequent consumer integration, not a contract re-approval. The old PJAN-256 -> PJAN-258 and PJAN-257 -> PJAN-258 relations remain; no new dependency routes around them. Existing holds on PJAN-87, PJAN-231, PJAN-257 and PX-30/PX-36 remain unchanged. Krebs alone dispatches the new implementation story.

## Validation and handback

- The existing epic and its three original stories are reused. PJAN-264 adds only the newly requested independent authority lookup; it does not duplicate characterization or the context producer/consumer integration.
- Every owned FR-19 consequence is mapped; broader FR-20/21/11 are explicit producer/consumer boundaries. UI, starter-template and database setup are not applicable.
- Story 1.2 is contract-independent; 1.3 retains its preceding local-story dependencies. Story 1.4 builds directly against settled r3 and does not wait for renewed operator sign-off or whole-fleet cutover.
- The separate context field/carrier allocation remains in PJAN-258; r3 authority terms are settled. The draft marker is not a hold on PJAN-264.
- Installed `px estimate` accepts XS/S/M/L/XL only; a numeric 3 dry-run is refused. Planned points are 3/3/5/3; native M/M/L/M are temporary mapped carriers, not a points migration. Existing PX-57 owns that capability; do not invent a second migration.
- Historical fixture results and failed reviews are retained in their existing handoff, not rerun in this planning turn. Actual board writes, checks, held consent ownership and executable next steps belong in the dated durable checkpoint; live status remains on Plane.
- Current attendance is the root `i19-desk` Candybar per the build-flow amendment. No clock changed here.
- Consequential basis: Pillar 2 Dogfood the Platform; Pillar 3 Build LEGO, Not Statues; Pillar 4 Adapter; Belsky boundary is supported session intakes, not a new registry or universal session platform.
