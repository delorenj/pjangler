---
name: release-note-immutability-regressions
description: Use for note integrity fixes. Probe prune and legacy seams.
---
# Release-note integrity at publication boundaries

- Interleave real Release, older delivery/prune, then newer delivery with changed words and range; same-version rerun alone cannot prove a snapshot stays immutable across jobs.
- Preserve only the canonical notes metadata key when binary retention removes a version; do not retain its APK/IPA or create a second snapshot store to protect pending/failed Release notes.
- Distinguish missing receipt fields with property presence, not truthiness; explicit null, false, or malformed current note values must refuse instead of freezing legacy absence.
- Keep saved schema readers backward compatible with unknown previous revision; enforce complete provenance at new-plan creation and render historical ambiguity as unknown without rewriting saved bytes.
- Gate public-edition-only publication on the same version/revision-bound snapshot even when the device pointer is kept; reference the exact protected canonical object with explicit existing-access wording rather than copying private note text or granting public access.
- Run entrypoint regressions with injected fetch and writer plus fake gh and Android inspection, isolated HOME/locks/events, and an uninjected-network refusal so source proof cannot touch production.
