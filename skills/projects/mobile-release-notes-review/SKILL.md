---
name: mobile-release-notes-review
description: Use when reviewing build notes. Probe binding and reruns.
---
# Canonical mobile build-note review

- Review both the specified release tree and current landed source; export committed trees into profile scratch with `git archive` instead of switching the shared checkout or updating refs.
- Drive exported `deliver`, `release`, and `publishPages` entrypoints over private receipts and an in-memory object transport; shim only external `gh` and block uninjected fetch so review cannot publish or read a live bucket.
- Use a verified, already-installed metered iOS receipt to exercise real delivery without Xcode, staged binaries, device commands, or extra app-specific implementation.
- Test ordinary same-version reruns with changed candidate words and previous-range endpoints; assert saved object bytes win and wrong build SHA fails before writes.
- Deliver an older platform after a newer deploy advanced the top-level pointer; assert note persistence and SHA validation use the delivered version, not only `latest.version`.
- Remove only the plan receipt while retaining valid lane receipts and plan outputs, then restore it on a rerun; transport loss must not become an immutable claim that no author supplied notes.
- Regenerate a page with a matching version but mismatched snapshot SHA, and with different current Android/iOS versions; verify every offered build gets its own correctly bound notes even without an APK-history entry.
- Exercise empty structured arrays, missing authors, old metadata without note objects, and HTML metacharacters separately; accepted schema shape does not establish the required human-readable sections exist.
- Compare Release text against a later page when artifact download availability differs between jobs; independent successful publication paths must not create contradictory canonical snapshots.
- Include newer public-edition page entrypoints in regression scope without opening private notes or weakening bucket access policy.
