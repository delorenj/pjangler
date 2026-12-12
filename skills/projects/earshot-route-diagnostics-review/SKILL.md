---
name: earshot-route-diagnostics-review
description: Use when reviewing media routes. Verify actual consumers.
version: 1.0.0
author: Nous Research
license: MIT
metadata:
  hermes:
    tags: [earshot, testing, acceptance-review]
    related_skills: [code-reviewer, earshot-freshness-review]
---
# Earshot media-route acceptance review

## When to Use

Use for local-only acceptance reviews of Earshot route and silent-playback diagnostics.

## Procedure

- Freeze the exact candidate with `git archive` into a unique 0700 directory under the active profile's scratch root before executing review probes; keep the candidate worktree and outside repositories read-only.
- Distinguish Android's `AudioManager.getAudioDevicesForAttributes` policy prediction from `MediaPlayer.getRoutedDevice` evidence for the running player; the SDK documents the former as anticipated routing, so a successful start alone does not verify its prediction.
- Exercise the actual controller start and resume gates with different route and level observations; preserving the first snapshot and an aggregate zero bit does not retain the later observation's route and level.
- Feed fixture beacons through the real Holocene `validate_heard` before local Earshot status/trace consumers; an additive field can serialize correctly on the phone yet be dropped before JSONL persistence. Blank claim/call state paths and disable network, subprocesses, facts and wake hooks before importing the proxy.
- Test a current heartbeat followed by an older durable receipt delivered later; status must order audio observations by observation time rather than receipt time or it can display stale routing as fresh.
- Run default and beta JVM suites sequentially with Java 21, the installed Android SDK, and offline Gradle when dependencies are cached; preserve each edition's XML results because both editions write the same result directory.
- Treat source-string checks and manually constructed beacon round trips as wiring/serialization evidence only; require behavioral normal-audio and TTS start/resume, alarm exclusion, beta/private suppression and restored-outbox fixtures for acceptance.
- Keep any proxy repair outside the Earshot checkpoint's authority; retaining playback telemetry also requires adding it to the proxy's telemetry-only exclusion so it does not become Bloodbank fact data.
