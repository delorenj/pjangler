---
name: dresscode-layout-delivery
description: "Use for dresscode Layout checks. Probe wide containers."
---

# Dresscode Layout verification

- Resolve IR assertions from shared `src/core/ir.js`, committed later direction in `epics.md`/`.memlog.md`, and current golds before interpreting old story literals; initial Story 1.4's version 1 example was superseded by IR v2.
- Exercise the actual `tailor` stage with a wide direct-parent container when changing aggregation; argument-spread maximum computation throws at roughly 130,000 members on V8 despite small golden corpora passing. Use a scan and test uniqueness/count without spreading the large test array.
- Distinguish valid score-derived tiers from malformed synthetic tiers; synthetic disagreement can prove unconditional member-maximum behavior but is not evidence that real overrides violate AD-4.
- Preserve value-bearing arrays and empty tables using shared `isValueBearing`; verify their paths once, while non-value containers remain section parents or ancestors rather than duplicate rows.
- Reorder fixtures with only target identity normalized; otherwise the alternate filename legitimately changes the root title and produces a false invariance failure.
- Require exact-candidate independent review after a behavioral repair, and distinguish local Node checks from actual Node 22/24/26 CI results. Preserve unchanged harvest and Candybar golds rather than regenerating to hide a regression.
