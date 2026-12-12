---
name: voxxy-character-sounds-verification
description: Use when reviewing character audio. Probe delivery holds.
---
# Character-sounds delivery verification

Review the foundation against the live ticket's publication lane and `_bmad-output/specs/spec-character-sounds/acceptance.md`; do not substitute Hermes whole-reply integration for foundation acceptance.

- Run core, CLI and non-live provider suites in the isolated worktree with inherited Python paths cleared. Set `COLUMNS=200` for CLI rendering tests; isolate `HERMES_HOME` for provider tests so the operator's configured voice cannot invalidate fixture defaults. Exclude live synthesis explicitly.
- Test exclusive-create collisions with a pre-existing orphan asset. Failed imports may remove only files that invocation created; manifest rollback must preserve originals.
- Exercise sink publication with a real awaiting `asyncio.Queue` subscriber and event-loop debug enabled. Queue mutation belongs on the owner loop even when decoding and file I/O belong off-loop.
- Hold one interjection reservation past its persisted crash lease, then attempt a second reservation from another process. A live output owner must remain exclusive; a dead process must not leave a permanent hold. TTL-only tests do not prove live exclusivity.
- Drive real CLI-to-fake-ASGI sink delivery for both zero listeners and publication exceptions. Assert one synthesis, reuse of composed audio for local fallback, successful-player cooldown commit and failed-player abort.
- Expire a fallback receipt with no subsequent sink traffic, then issue an ordinary complete-reply synthesis in the same scope. Assert the lock was released, the interjection is eligible again, and late acknowledgements cannot commit stale holds. Also test shutdown and repeated acknowledgement cleanup.
- Decode synthetic fixture output to prove cue and speech ordering across raw/local/out/sink/via and lossy formats; forwarding flags or checking duration alone is insufficient.
- Keep final independent specification and quality verdicts pinned to the exact tested commit. Store final PM acceptance separately when updating an evidence document would change that candidate. Local-only acceptance does not grant push, merge or activation permission.

Use the canonical project's ignored BMAD renderer when an isolated worktree lacks generated tooling; keep all source edits in the authorized worktree. Never repair tooling by changing the shared source checkout.
