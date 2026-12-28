---
id: SPEC-pjan-254-crank-attended-alerts
companions:
  - scope-and-verification.md
  - final-speech-prefix-amendment.md
sources: []
---

# Deterministic attended-session alerts for every Crank caller

## Why

Fix the attendance gap for the 33GOD initiative crank; build it for all Crank Earshot notifications, exactly one neighbouring abstraction level up. Jarad needs a recognizable Crank-and-project request when genuinely human-only intervention blocks work, without hearing the same unresolved blocker each fire. This is the existing shared Crank workflow, not a new voice platform or contract. PJAN-266 amends PJAN-254's spoken wording only; the latest amendment controls any older project-first wording in the companion.

## Capabilities

- **CAP-1**
  - **intent:** Identify Crank and the registered project before the attendance request, using trusted identity and deterministic bounded speech.
  - **success:** Eligible final TTS input starts exactly `Crank. <registered project_name>.` and retains the existing `needs me attended.` request. Actual facade/delivery-entrypoint tests capture those final bytes with fake delivery, prove no summarizer removes the prefix, and show no arbitrary model text, guessed agent identity or terminal/pane/session identifiers reach speech. Missing/untrusted identity and raw detector-only conditions stay silent.
- **CAP-2**
  - **intent:** Alert once per unresolved logical blocker across repeated fires and process restarts, becoming eligible again after resolution.
  - **success:** Repeated blockers, changed screens, concurrent and restarted callers cannot duplicate alerts. Verified resolution followed by recurrence permits one fresh alert; unknown observations do not resolve a blocker. Delivery uncertainty persists without blind replay; broken state stays silent.
- **CAP-3**
  - **intent:** Keep safe work moving while human-only work remains held.
  - **success:** Approval/login restrictions, provider and approval-tool refusals, operator drafts and guarded input remain intact. Notification never approves, changes permission or retries a refused action. Independent safe work and normal interactive replies remain unchanged.
- **CAP-4**
  - **intent:** Keep one shared attendance policy for all existing Crank callers.
  - **success:** Shared engine, attention officer and PM callers use the same existing persistent facade. Root's initiative crank consumes that seam without copying identity, deduplication or speech logic; PJAN-265's direct-officer origin marker and parked/no-send SILENCE remain unchanged.

## Constraints

- Current implementation home remains `~/.agents/tools/jev-clairic` in `delorenj/agents`, using existing manifest identity, persistent state and `earshot say --seat auto`. PJAN-266 is a small amendment to delivered PJAN-254, not a rebuild.
- Every eligible Crank attendance utterance begins exactly `Crank. <registered project_name>.`; no guessed identity or terminal/pane/session identifiers anywhere in final speech. A generic registered project requires trusted manifest/registry evidence; absent, invalid or ambiguous identity retains the existing refusal, without fallback guessing.
- Watchdog, tool-health and unattended-tab keys alone remain local attention, not human attendance. Preserve admission, eligibility, deduplication keys/state format, cross-caller/restart/concurrency behavior, resolution, uncertainty fences, state-failure and refusal/no-retry behavior.
- The original parent prompt handback remains delivered history. Global `~/.agents/AGENTS.md` and Root's canonical skill/initiative-crank integration remain parent-owned. Inspect later overlap before any minimal documentation correction; do not overwrite another owner's source.
- Root worker `sa-0-213f4ce9` exclusively owns actual live spawn/gateway/hook/natural-fire verification and eventual EARS-173 closure. Earshot's reviewed hook `21cf326` remains untouched. Do not duplicate its read-only verification.
- Krebs alone dispatches implementation. The dispatched worker uses isolation and component BMAD; independent SPEC and QUALITY review of the exact candidate and required owner-repository gates precede already-authorized source landing/push. Actual tool refusals remain binding; no redundant permission question or protected-denial bypass.
- Canonical handbacks to earshot-pm and 33god-pm must carry the exact candidate, independent review/checks and captured final fake TTS input, distinguishing source landing, installation and live effect.

## Non-goals

- New notifier, clock, voice platform, fallback channel, identity scraper, Earshot consumer ownership or multi-owner agreement loop.
- Eligibility/input/permission/schedule changes, process/session binding, terminal topology, enrollment, legacy beat changes, global mute or gateway restart.
- Live speech, forced natural fires, live spawn/hook/gateway inspection, or implying successful source delivery proves live integration or hearing.

## Success signal

Through the real facade and delivery entrypoint, an isolated eligible blocker produces exactly `Crank. <registered project_name>. needs me attended.` at the fake final TTS boundary. Repeated/parked/no-send observations stay silent; unchanged persistence and safety regressions pass. Independent review and checks establish source delivery only. Root separately owns live integration and EARS-173 closure.
