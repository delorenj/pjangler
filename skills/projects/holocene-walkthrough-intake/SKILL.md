---
name: holocene-walkthrough-intake
description: Use when triaging walkthroughs. Preserve routing ownership.
---
# Walkthrough pilot intake

- Load `krebs`, `pilot`, `project-lifecycle`, `bloodbank-integration` and the repository's owner-intake skill before board writes.
- Resolve canonical project identity from the nearest manifest and verify with `pj info <project_id>`; repository basename and fleet profile are not project identity.
- Re-read parent-ticket comments before filing component intake because another PM may have created the tickets while source assessment ran. Reuse existing catalog/navigation work and component tickets.
- Keep Holocene's durable review state and UI separate from Bloodbank's dispatch adapter. A Harvest-only application publisher rule does not implicitly expand when an operator authorizes a feedback feature; resolve the boundary with its owner rather than adding another publisher or native agent-wake plugin.
- Accept independent home, revision and persistence work without gating it on unrelated rollout holds. Require actual integrated reply and retry/restart evidence before completion; a queued command, completed turn or historical seed artifact is not the walkthrough feedback loop.
- Preserve reviewed HTML and dependent assets, not just a mutable URL. Keep annotations on the original revision and mark stale anchors visibly; constrain any annotation message bridge without granting app-origin access.
- If `px task update` reports `update_unverified`, inspect full read-back text/HTML before retrying. Normalize only demonstrated provider formatting, such as an inserted blank line after a heading, and verify protected fields. Do not replay a landed write.
- Add the triaged marker last, release the board lease, and use read-only Krebs status afterward. Another fresh lease owner is another pass even if it uses the same agent ID; never overwrite it to post an extra update.
