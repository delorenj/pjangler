---
name: voice-reply-audio-scoping
description: Use when scoping voice cues. Verify reply ownership.
---

# Voice reply audio scoping

- Trace whole-file, provider chunk and sentence-consumer paths before selecting a cue insertion seam. Frame one logical reply, not each TTS invocation or upload part.
- Treat a persona text-rewrite hook as text-only. Keep sound assets separate from rewritten words and cloning references; bracketed sound words do not prove audio insertion.
- Make the reply owner supply completion, safe boundaries, abort and fallback context. End-of-segment flushes and provider iterator completion are not reply completion. Leave effects off on unsupported surfaces rather than repeat framing.
- Track cue emission separately from speech emission. A jingle alone cannot suppress eligible speech fallback; fallback must not repeat an intro, and aborted or partial replies get no pending outro.
- Require local asset import/inspection/removal, bounded normalization and persistent effects storage. Preserve original recordings and provenance; do not infer missing audio from transcription.
- Declare cooldown scope and cross-invocation persistence. Test fake-clock restarts, concurrent reservations, crash expiry and cancellation without adding another scheduler or daemon.
- Use fake providers and labelled synthetic tones to verify order, unchanged speech, opt-out, broken-asset recovery, duration caps and fractional selection outcomes. Codec conversion needs appropriate tolerances; fixture proof is not live activation.
- Separate reusable character policy/composition ownership from the runtime's reply lifecycle ownership. A fleet coordination board is not evidence of a source repo's board binding; route missing ownership explicitly.
