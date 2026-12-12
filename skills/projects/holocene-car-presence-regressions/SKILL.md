---
name: holocene-car-presence-regressions
description: Use when repairing car holds. Test delayed handoffs.
---

# Car presence regression boundaries

- Recheck the current call hold and callback ownership after asynchronous full-reply encoding, immediately before the native handoff; expiry or a call transition during encoding must not resurrect playback. Leave an unplayed reply queued without a strike, start, release, or late generic stop, and test the hang-up retry.
- Test both timer-evaluated expiry and expiry discovered by the delayed callback itself; a policy-helper test alone does not exercise the actual `main.tsx` playback closure.
- Reject timestamp-shaped but impossible calendar values by round-tripping UTC components; JavaScript `Date.parse` normalizes February 30 and 24:00. Exercise the operator read through cue and chunk handoffs, not only the parser.
- Install a per-test mock override after the fixture's own patches and unwind in reverse order; otherwise a fixture can restore the override rather than the original function. Test the actual retry fixture followed by existing call-cache tests, asserting original helper identities and no remaining Mock objects.
- Compare full-suite failure identifiers and traces against an exact parent extraction, then repeat the failing baseline subset under the current environment; a focused green suite cannot establish absence of test pollution.
- Build Pad into the active profile scratch directory for review-only verification; the normal `mise pad:build` writes the live-mounted `apps/agent-pad/dist` and is a deployment, not a harmless compile check.
