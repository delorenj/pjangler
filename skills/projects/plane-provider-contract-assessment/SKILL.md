---
name: plane-provider-contract-assessment
description: Use when assessing Plane guards. Trace all writers.
---
# Plane provider contract assessment

Keep assessment-only authorization separate from implementation, fixtures and publication. Read the live bound ticket first and stop on holds; generic dispatch language cannot expand an explicit read-only restriction.

- Pin running backend/worker/beat/frontend image digests and deployed-file hashes; a version tag or upstream source is not runtime provenance. Read only selected Docker metadata, not credential-bearing environment dumps.
- Trace API and native session paths, inherited PUT updates, public comments, intake, bulk/automation, catalog changes, parent deletion/cascades, retention and maintenance. A custom PATCH handler is not the complete writer boundary.
- Follow framework saves: a nominal description/archive save may write stale loaded protected fields; QuerySet/bulk writes bypass model-save hooks. Require common serialization or provably narrow non-overwriting updates.
- Treat mutable hold-label and state catalog semantics as protected inputs. A label rename/deletion can alter hold meaning without changing membership. Unknown policy identity fails closed.
- Inspect authentication, throttling, middleware and validation before promising zero failed-request effects. API-key last-used saves can occur before handler transactions; a domain rollback does not undo them. Define bookkeeping boundaries and prove them in separately authorized fixtures.
- Separate revision protection, target/payload/guard-bound operation identity, unknown-outcome reconciliation and authoritative lease fencing. A cooperative local lease, accepted header, timestamp or desired-state readback proves none of these.
- Resolve authorized retained receipts before new-mutation guards, without requiring a live target; operation-ID knowledge is not read permission. An absent/denied/expired receipt stays unknown and never authorizes a new-ID retry.
- Distinguish serialized generation fencing from physical commit-before-TTL guarantees. A check before an arbitrary transaction pause is not commit-time TTL enforcement.
- Keep database triggers/grants, external SQL and dynamic writers explicitly unknown unless inspected. Do not describe a source scan as a deployed race test.
- Preserve exact reviewed report candidates and hash-bind the independent verdict. Carry nonblocking refinements in a separate handback note rather than silently changing the reviewed files.

Propose barrier-controlled tests against actual native/API/background paths in isolated DB/broker fixtures only after separate authorization. Keep capability/refusal delivery and read-only owner routing useful while the unproven protected automatic writer remains gated. A proposal is neither implemented nor deployed support.
