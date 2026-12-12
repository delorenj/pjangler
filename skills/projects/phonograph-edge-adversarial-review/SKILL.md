---
name: phonograph-edge-adversarial-review
description: "Use for edge review. Cross socket, SNI and Host identities."
---

# Adversarial edge review

- Load `code-reviewer` and `phonograph-real-edge-verification`; review the exact requested SHA against its parent without source edits.
- Cross actual socket, TLS SNI, HTTP Host and client-certificate combinations against real Caddy. Host-only negative cases miss shared certificate-cache and unmatched-host behavior.
- Inspect response bodies and real RoomManager state before calling an HTTP 200 an authorization bypass. Unmatched Caddy hosts can return an empty 200 without selecting an upstream handler; report that as a refusal-contract mismatch, not data access.
- Compare the full API identifier contract to edge route character classes. Preserve embedded periods in opaque external IDs while still refusing standalone `.`/`..`, percent escapes and traversal; exercise create/read/transcript/delete through the real edge.
- Keep independent socket probes in profile scratch and inherit only candidate fixture setup, not candidate assertions. Exercise actual CLI renderer/fetcher refusal paths, capture redacted receipts, and remove generated CA private keys/storage afterward.
- Do not treat green source suites as installed service, public ACME, cross-host firewall/VPC, vault recovery, rollout or patient authorization evidence. Preserve these as explicit unrun gates.
