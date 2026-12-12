---
name: gib-metered-ipa-provenance
description: Use when GIB IPA metadata is absent. Verify hub outbox.
---
# Metered IPA provenance

- Compare fresh public `latest.json` and collector dry-run candidate before assuming a URL was rejected; an absent URL cannot have an artifact HEAD result.
- Inspect the exact deployed hub tag's `tools/ci/commands/deliver.mjs` and `tools/ci/lib/latest.mjs` plus the originating iOS and deliver job logs. A metered link after successful device install can intentionally leave iOS key and URL null.
- Read the original run's iOS receipt and, if authorized, read-only stat and SHA-256 of its retained Mac outbox IPA. Match candidate version, commit, build, size and hash across the pointer, run and retained bytes; never expose private device identifiers.
- Treat the retained development IPA as neither a public URL nor TestFlight evidence. If no supported same-candidate publication exists, request a hub-owned fix; do not synthesize a URL, manually change the pointer or weaken the collector.
- After a supported reviewed correction, re-read the candidate and verify real no-redirect HEAD and collector dry-run and normal readback; missing Apple/tester proof remains separate.
