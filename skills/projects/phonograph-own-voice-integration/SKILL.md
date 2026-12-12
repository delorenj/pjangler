---
name: phonograph-own-voice-integration
description: "Use for own-voice QA. Separate clips from listener TTS."
---

# Own-voice integration verification

- Inspect the actual embedder candidate before claiming adoption: a listener voice picker posting text to `/tts` cannot select the original speaker's session clone. Speaker-bound playback must fetch the source segment's server-rendered `/clips` audio.
- Identify a clone from the served clip's `X-Vox-Voice-Source: reference`, not the speaker's newest enrollment state or `X-Vox-Engine`; a queued house clip can play after enrollment becomes ready. Missing, stock and unknown headers must disclose standard voice.
- Verify the header is exposed by CORS for own-voice rooms, and test disclosure through floor requeue, autoplay refusal, end and retry. Preserve non-auto behavior.
- Exercise both listener directions with distinct saved preferences, assert no own clips and no `/tts` requests, then test one participant withdrawing consent without erasing the other's reference.
- Keep constant-microphone browser fixtures and fake-reference payloads separate from audible identity: they prove routing/fallback only. Run the actual staging `tools/smoke_live.py --own-voice` identity gate with runtime-generated house voices and its similarity margin before claiming real clone proof.
- Use generated synthetic house samples without inventing a real-person-consent prerequisite; require the approved translation route, isolated staging, ephemeral key and matching model. Never restore owner-funded routing for the smoke.
- Cut a new frozen panel release after changing the working JS; never modify an existing version or manifest hash. Update the integration guide's version/SRI and run release-integrity tests.
- Land independently reviewed safe partial source under valid delivery authority, but retain the ticket on a dependency hold when embedder adoption or real identity evidence is missing; record concrete owners, commands and prerequisites in the linked source note.
