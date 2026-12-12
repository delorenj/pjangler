---
name: dresscode-holdout-adversarial-review
description: "Use for holdout review. Probe value false positives."
---

# Holdout adversarial review

- Execute both the candidate and a scratch `git archive` of its exact base through `bin/dresscode.js fit --json` over the same frozen file; this proves the unchanged scorer's failure without checking out, editing or weakening the candidate.
- Compare module-path positives with glob, extglob, character-class and regex selector strings through real Fit; matching path punctuation does not establish executable wiring.
- Compare valid timestamps with impossible month/day and leap-year combinations; a value-shape sink must not describe malformed temporal strings as valid ISO timestamps without an explicit heuristic contract.
- Compare an identical offset timestamp as JSON string, quoted TOML string and native TOML `datetime`; format adapters preserve lexemes but change IR types, so a string-only sink can leave stronger timestamp evidence above the fold.
- Exercise the existing gold helper over a private scratch mismatch with `UPDATE_GOLD` unset, `0`, `true` and `1`; assert both exit status and file bytes so regeneration authority is proven without modifying committed golds.
- Keep all probes, base archives and reports under the active profile's scratch directory, then confirm candidate SHA and clean Git status; review permission does not authorize source repair or board writes.
