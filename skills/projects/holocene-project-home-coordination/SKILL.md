---
name: holocene-project-home-coordination
description: Use when agreeing project URLs. Separate delivery gates.
---
# Project-home coordination

Load `holocene-owner-intake`, `pilot`, `krebs` and `bloodbank-integration` first.

- Resolve canonical project identity through the existing manifest-backed PJangler registry; repository basenames and Plane identifiers are metadata, not URL aliases.
- Settle external HTTPS host/path, one-segment encoding, unknown/conflicting identity behavior and route ownership before implementation. Record the contract on the Holocene ticket under the board-driver lease, preserving lane, labels and ordering during coordination-only turns.
- Separate agreement, deployed route availability and full-pilot acceptance. A directory-command integration may proceed against the contract before the complete pilot; never make the pilot and its required integration mutually blocking.
- Verify route availability against the real serving frontend. Read container Compose labels to discover its port before a read-only request; a public authentication redirect proves neither route existence nor the authenticated experience.
- Send only the authorized coordination reply through Bloodbank, naming the owning ticket and delivery boundary. Suppress acknowledgement loops explicitly; do not dispatch implementation or feedback as a side effect of opening a project home.
- If Krebs concurrently picks up a ticket, leave its pipeline labels alone. An independent coordination turn is not the implementation turn.
- Verify a posted comment through provider HTML if the derived text has added paragraph indentation; do not replay a successful write to satisfy whitespace-sensitive checks.
