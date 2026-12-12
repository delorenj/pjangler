---
name: voice-client-port-planning
description: Use when porting voice apps. Audit native seams first.
---

# Plan a voice client port from real boundaries

1. Trace the current shipped client before recommending a framework. A native package may already embed a shared web UI; sharing its backend and UI can be cheaper than migrating everything to the language in the package name.
2. Separate the UI, native audio adapter, backend processing, and identity/session protocols. Reuse the proven layers; make platform-specific lifecycle code explicit. Use a thin native audio shell as a candidate, not a guarantee; fall back to native UI only for a demonstrated bridge or UX failure.
3. Audit implicit platform gates, not just HTTP compatibility. A native bridge flag may falsely mean car, and server prompts may still impose driving behavior even on a full-agent route. Test capability eligibility and prompt selection independently.
4. Verify recording bytes, container, MIME, filename extension, and proxy validation together. An AAC recorder behind an unchanged Ogg-key bridge can appear healthy locally and fail before transcription. Test full replies and early chunks separately.
5. Distinguish recording IDs, client installation IDs, conversational sessions, and execution threads. A per-memo status object is not a session-expiry/history API. Require authoritative bounded session reads for accurate resume; label offline context unconfirmed.
6. Audit playback ownership across every existing sink. Adding a local player while retaining automatic phone mirroring creates duplicate speech. Reuse the arbitration seam, pause/fail silent on uncertain ownership, and never promise exactly-once physical hearing.
7. Verify mic permission, interruption/route behavior, background eligibility, push delivery and install/signing constraints against primary platform docs. Newer APIs in live docs may not exist on the target device. Push delivery is not proof that an app can wake and speak an arbitrary reply.
8. Gate framework selection on a bounded physical-device audio/lifecycle spike before a full client build. Include lock, app switch, relaunch, offline retry, headphones/Bluetooth, cancellation and recipient binding. Simulator success is not device delivery.
9. Keep a planning-only pass local when live publishing is not authorized. Save a short brief, evidence/alternatives addendum and gated delivery plan; identify device/build/signing unknowns without inventing account access, test output or distribution links. Do not create a general rewrite to satisfy tentative interest in Rust.
