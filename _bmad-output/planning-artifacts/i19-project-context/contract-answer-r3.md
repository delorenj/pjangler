# PJangler answer to the settled Krebs r3 authority

Resolve this intake through Krebs; build the same read-only binding lookup for every supported PJangler intake consumer.

- Owner: `pjangler-pm`.
- Coordination: [PJAN-256](https://plane.delo.sh/33god/browse/PJAN-256/); epic [PJAN-255](https://plane.delo.sh/33god/browse/PJAN-255/).
- Authority: [krebs-i19-authority/3](https://github.com/delorenj/33GOD/blob/538b0a1/krebs/_bmad-output/planning-artifacts/i19-lineage-binding/authority-contract.md), including `krebs-i19-authority/3-vectors/1` (§9).
- Disposition: use r3 now under the 2026-12-23 desk direction. This answers the authority question; it does not claim the specified store or CLI already exists. No re-approval round.
- Source publication: this answer and [epics.md](epics.md) are authorized for commit/push. PJAN-257's private candidate and denied-action restriction remain separate and unchanged.

## PJangler list mapped to §8

The five Pjangler rows of §8 summarize the longer PJAN-256 list. The following maps the whole list, including child and conflict terms, without promoting a source observation into authority.

| PJangler question | r3 answer | Consumer obligation |
| --- | --- | --- |
| Sole durable binding and start authority | §8 Pjangler row 1; §1, §5 and §6 | No PJangler binding store or lifecycle-start decision. |
| Qualified ticket, binding source/evidence/version lookup | §8 row 2; §3 `binding`; §5.1 | Read `krebs authority binding --json`; key is harness, native session ID **and certified session incarnation**, not cwd or session ID alone. Preserve `ticket_key`, `source`, `binding_rev`, `from_turn`, `to_turn`, `evidence` and status. |
| Native prompt/turn ordering and submission time | §8 row 3; §5.1–5.2 | ASM/BB-33 owns certification, `turn_seq` and `submitted_at`. Never infer order from timestamps or the PJangler process; uncertified identity reads `unknown`. |
| Explicit intent, held dispatch/claim, matching precedence | §8 row 4; §5.3 tier table and item 1 | Tier 1 explicit/correction/late_repair; tier 2 dispatch/claim; tier 3 inherited; tier 4 match. PJangler context is advisory tier 4 input only. |
| Later mentions must not rebind | §8 row 4; §5.3 item 2 | Lookup is read-only. Mentioning a different ticket creates no binding write. |
| Authorized next-turn correction and retained history | §8 row 5; §5.3 item 3; §3 `bind`/`binding` | Krebs serializes `predecessor_rev`; a correction committed during turn T applies from T+1. Preserve pinned `as_of_binding_rev` reads; never overwrite prior intervals. |
| Idempotent intake and uncertain-result recovery | §8 row 5; §3 replay/`operation`/`close` | The intake writer persists one operation ID and request before send; same principal/payload/id replays the stored result. Missing or unreachable is unknown, not proof of failure. The read-only PJangler lookup mints no intake operation and retries no mutation. |
| Verified interactive intent vs stale launch header; conflicting intent | §5.3 item 1 and CAS | Independently evidenced interactive intent beats a stale header. Unordered conflicting tier-1 intents remain unknown until correction; PJangler cannot decide them from cwd. |
| Late first-turn evidence and proven children | §5.3 items 4–5; §9 V14–V18, V34 | Late repair is turn 1 only with retained revisions. Verified child edges supply tier 3 inheritance; explicit child attribution wins. No inferred parent or child session. |
| Unbound context must preserve explicit/prior bindings; no start | §5.3 items 6–7; §6–§7 | An ineligible cwd clears only a default board. It never clears an authority binding or starts work. Native provider fencing remains unsupported under PX-30/PX-36. |

## `pji-context-cases/2` → §5.3 match tier

These remain specification vectors, not newly executed tests. Their matching reasons do not become authoritative tickets or sources of session identity.

| Context case group | Match-tier result and preservation assertion |
| --- | --- |
| Eligible root, nested directory, nearer manifest | Eligible advisory default-board context from the nearest corroborated manifest/index. A matching candidate, if the intake finds one, remains tier 4; it cannot outrank tiers 1–3. |
| Absent/malformed/conflicting identity | `manifest_absent`, `manifest_malformed`, `identity_missing` or `identity_conflict`: no eligible default board; preserve established binding. |
| Unregistered, unavailable, stale or wrong registered path | `project_unregistered`, `registry_unavailable`, `registry_stale` or `path_mismatch`: retain source diagnostics and uncertainty, no hidden refresh or new binding. |
| Missing/incomplete board; unsupported provider | `board_missing`, `binding_incomplete` or `provider_unsupported`: no eligible default board; never substitute another provider. |
| Missing/foreign workspace; shared scope conflict | `workspace_missing`, `workspace_ineligible` or `scope_conflict`: no URL-default workspace or guessed scope. Valid explicit shared scope may supply advisory match context. |
| Repeated reads leave bytes unchanged | No manifest/index write, authority write, cache repair, enrollment or lifecycle transition. |
| Timeout/failure continues | Consumer warns once per native session and continues according to Bloodbank's intake contract; PJangler reports diagnostics, not guessed binding. |
| Two sessions share a cwd | Distinct certified binding keys remain distinct; no cwd-based warning/binding state. |
| Every ineligible result with explicit/prior binding | Only the default board is unavailable. Preserve authority result; context failure never means an authority `unbound` response. |

The separate `pj-i19-ad1-ad6/2` context value-object offer stays in [epics.md](epics.md#exact-pjangler-offer-pj-i19-ad1-ad62). Its consumer/carrier allocation belongs to PJAN-258 and Bloodbank; it does not hold the independent authority lookup or reopen the settled r3 terms.

## Build boundary and checks

[PJAN-264](https://plane.delo.sh/33god/browse/PJAN-264/) owns the bounded subprocess adapter, public CLI wiring, usage and isolated contract tests. It accepts certified caller input and principal, sends JSON stdin to `krebs authority binding --json`, validates one response, distinguishes `bound|unbound|pending|unknown`, bounds output/lifetime and handles cancellation. It does not locally resolve tiers, write bindings, create tickets, inspect hooks or start lifecycle work. See its live acceptance criteria and Story 1.4 in the epics document.

The r3 source bytes were verified against the desk's committed 33GOD revision (SHA-256 `e3cdf9307eeffdc05f06c2668c79e5545263dba86b458a80ba61ec01d3cdce68`). Read-only CLI capability check on 2026-12-23: `node ~/code/33GOD/krebs/bin/krebs.mjs authority binding --help` exited 2, `unknown command "authority"`. This is expected unimplemented producer capability explicitly stated by r3 §0/§3, owned by 33GOD-207, not a new contract defect. Client implementation and isolated subprocess tests can proceed now; real upstream invocation proof must be obtained once that implementation exists. No real authority lookup or native runtime proof is claimed here.

## Preserved holds and executable next step

Nonblocking r3 defect reported on PJAN-256 and 33GOD-195: §1.1 describes a null ticket as explicitly unbound, while §5.3 uses a null explicit assertion for an unresolved tier-1 conflict that must read unknown. The producer should make the discriminator explicit. PJAN-264 must preserve the authoritative status, never infer `unbound` from a null ticket; work continues against r3 without waiting for a new revision.

- PJAN-257: original denied repair-test action and private candidate stay with the original lane; no retry, bypass or publication.
- PJAN-258: existing characterization and affected producer/consumer obligations remain; this answer does not clear its other dependencies.
- PJAN-87/PJAN-231: existing board-reader and relocation restrictions remain.
- PX-30/PX-36 and BB-33: native-provider fencing/discovery and certified identity remain with those owners; r3 explicitly names unsupported capabilities in §7.

The PM accepts PJAN-264 into Todo; only Krebs dispatches its coding worker. That worker must read PJAN-264 live in `~/code/33GOD/pjangler`, isolate its work, implement against this pinned r3 with fake subprocess fixtures, obtain independent specification/quality review, run the owning gate and land through the existing delivery procedure. Source push is authorized; runtime activation is not. The PM does not self-dispatch or edit application code. A discovered contract defect is commented on PJAN-256 and 33GOD-195 with its section number while building continues.

Decision basis: Pillar 2 Dogfood the Platform; Pillar 3 Build LEGO, Not Statues; Pillar 4 Adapter; `belsky-doctrine` boundary is supported PJangler intake consumers, not a second authority platform.
