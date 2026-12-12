---
name: realtime-playback-verification
description: "Use when testing realtime audio. Guard I/O and ownership."
---

# Realtime playback verification

- Test the actual playback helper with a private paced Python stdin consumer and a 4096-byte pipe; schedule a 20ms callback and assert it runs before the write completes, because mock cutoffs cannot expose event-loop backpressure.
- Use a bounded queue and nonblocking writer; do not await a blocking write thread inside receive, because receiving barge-in must remain independent of sink progress.
- Commit playback timing from the pre-write clock only for successful bytes; compare cutoff to private consumer byte receipts with an explicit approximation tolerance.
- Test non-reading and closed-pipe consumers; require bounded abort/reap and zero credit for failed writes, because happy-path pacing alone misses stalls and false success.
- Retain and shield an in-flight threaded resource acquisition until bounded completion, then unload its owned resource; cancel twice during acquisition to prove cleanup cannot orphan a late result.
- Run the real CLI in a private guarded Python child against an admitted fatal response and assert nonzero exit after cleanup; separately prove successful goodbye drains while failure and termination abort.
- Clear cached credential entries before tests and install fake keys via dictionary setitem, not setattr on cached properties, because setattr may evaluate and read the real credential before patching.
- Use subprocess and socket guards with an explicit private-fixture allowlist; run a fresh-process unseeded audit guard and report forbidden launch attempts, not just test pass counts.
- Keep synthetic pipe evidence separate from physical speaker, microphone, AEC and next-utterance acceptance; service or credit refusal is a blocker rather than a speaker pass.
