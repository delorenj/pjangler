---
name: wingman-corpus-tuning-review
description: "Use for Wingman tuning. Separate accuracy and typing guards."
---

# Wingman corpus tuning and review

- Read the live ticket and delivery policy first; audit retained sample timestamps before requiring new collection. A historical seven-calendar-day window with declared missing dates may meet the ticket; do not invent latest-week or every-day requirements.
- Deduplicate sample identities within each replay set and report cross-set overlap explicitly. Labeled archive copies also exist in dated raw directories; summing their counts exaggerates coverage.
- Freeze membership, truth and content hashes before tuning; validate hashes on every replay. A later seal proves later reruns only, never retroactive integrity.
- Label new samples from independently inspected UI evidence, not classifier predictions. Mark semantically ambiguous screens unresolved and exclude them from scored truth without calling them correct.
- Compare wrong classifications, UNKNOWN abstentions and formerly correct cases separately. Moving a misread to UNKNOWN is an abstention, not recovery of its true state.
- Commit only trimmed synthetic fixtures, never real screens. Keep raw screens, manifests and private row-level replay local; persist privacy-safe aggregate evidence and scripts outside pruned scratch.
- Review both classifier consumers: precise state inference and conservative `prompt_box` refusal have different thresholds. Never weaken typing refusal merely to eliminate classifier false positives.
- Probe a real permission menu below old spinner/interrupt text before allowing stale bell overrides. Probe automatic conditions against implicit-choice rules and quoted/indented scroll-control prose against actual down-arrow overlays.
- Exercise `act.send` only with the existing offline FakePane to prove refusal means zero submissions and zero keys. Check longer overlay prefixes against retained local screens without printing private text.
- Run `uv run pytest` and `uv run ruff check src tests` on the exact reviewed candidate and integrated main. Require independent adversarial review; green replay scores do not disprove adjacent synthetic regressions.
