---
name: gib-eventcatalog-owner-check
description: Use when checking GIB catalog. Compare owner output.
---
# GIB EventCatalog owner check

- Read the live GIB `server/schemas/gib/catalog.json` and `server/tests/event_catalog.rs` before claiming coverage; the local test intentionally asserts `unregistered` and does not prove publication.
- Check HOLYF-2's live status and Holyfields main for an EventCatalog generator/output. Bloodbank's sandbox site is a read-only consumer; BB-26/V3-010 created the Holyfields tracker rather than generating the catalog. Bloodbank's own canonical schema policy does not transfer GIB schema ownership.
- Run `cargo test --locked --manifest-path server/Cargo.toml --test event_catalog` to verify the GIB handoff, then compare the actual generated/published inventory's `(kind,type)` and every declared `schemaref` against the current GIB rows and schema files. Check referenced schema targets, artifact revision, and availability in the configured consumer before claiming POOL-154 AC4.
- If no generated artifact or generation path exists, report HOLYF-2 as the concrete external blocker; an empty site or running container is not completion. Keep a bounded, reproducible handoff and do not duplicate the owner generator in GIB.
