---
id: SPEC-pjan-254-crank-attended-alerts
companions:
  - scope-and-verification.md
sources: []
---

# Project-first attended-session alerts for every Crank caller

## Why

Fix the attendance gap for the 33GOD initiative crank; build it for all Crank Earshot notifications, exactly one neighbouring abstraction level up. Jarad needs a recognizable project-first request when genuinely human-only intervention is blocking work, without hearing the same unresolved blocker each fire. This is a shared Crank workflow change, not a new voice platform.

## Capabilities

- **CAP-1**
  - **intent:** Identify the registered project before every Crank utterance and request attendance only for an evidenced human-only blocker.
  - **success:** Officer, attention-officer and PM-path tests capture speech beginning with a trusted registered project name; attendance wording is `<registered project name> needs me attended.` Missing identity and raw detector-only conditions produce no speech.
- **CAP-2**
  - **intent:** Alert once per unresolved logical blocker, including across repeated fires and process restarts, and become eligible again after resolution.
  - **success:** A repeated blocker, a changed screen, a concurrent caller and a restarted caller cannot produce duplicate alerts. Verified resolution followed by recurrence permits one fresh alert; unknown observations do not resolve a blocker. Delivery uncertainty is persisted and never blindly replayed.
- **CAP-3**
  - **intent:** Keep safe work moving while human-only work remains held.
  - **success:** Tests retain approval and login restrictions, provider/approval-tool refusals and independent work progress. Neither a notification nor its receipt approves, bypasses or retries a refused action.
- **CAP-4**
  - **intent:** Give every existing Crank caller one shared attendance policy instead of a caller-specific notifier.
  - **success:** Shared engine, attention officer and PM workflow use the same persistent notification seam, and Root's initiative crank can consume its documented interface without copying identity, deduplication or speech logic.

## Constraints

- Current implementation home is `~/.agents/tools/jev-clairic` in `delorenj/agents`; work stays there. Use existing project manifest/registry identity and `earshot say --seat auto`. See the companion for ownership and exact paths.
- Every Crank utterance starts with the registered project name, never a tab, pane, binding or numeric substitute. A generic registered project is valid only with trusted manifest/registry evidence; never guess from a tab or force `33GOD` as an unverified fallback.
- Watchdog, tool-health and unattended-tab keys alone are local agent attention, not attendance requests. Only independently evidenced human-only intervention qualifies.
- Deduplication is durable across fires and callers and keyed by the logical project/blocker, not changing screen text, physical terminal location or firing count. State failures stay local; ambiguity is not permission to resend.
- Parent owns the completed prompt-only change. Its 23:24 PJAN-254 comment explicitly hands runtime enforcement and repeat suppression back to this ticket. Adopt that wording and permit only the implementation-required two-prompt wiring after checking there is no newer overlapping work; `~/.agents/AGENTS.md` remains parent-owned. Root owns the canonical skill update and initiative-crank integration.
- Preserve refusals, operator drafts, guarded pane input and existing agent/Earshot/Candybar ownership. No new clock, provider, voice platform, fallback notification channel or direct consumer changes.
- A Krebs-dispatched worker follows component BMAD in isolation, runs isolated regression tests and obtains independent SPEC and QUALITY review before landing. Standing code-delivery approval avoids a permission question but cannot override an actual approval-tool refusal.

## Non-goals

- New Earshot consumer ownership, devices, routing, provider selection or a general notification service.
- Reworking process/session binding, terminal topology, enrollment, the paused legacy beat or scheduling.
- Editing Root's `.candybars/33god-value-evidence-crank`, canonical skill sources or the parent's reserved documentation files before handback.
- Live speech during PM intake, automatic approval of held actions, or claiming that a successful send was heard.

## Success signal

An evidenced attended-session blocker causes one project-first call through the existing active-seat route. Repeated fires remain quiet, resolution rearms, and unrelated work advances. Isolated actual-caller tests and independent review establish the shared implementation; source delivery and any live playback are reported separately. The parent-reported real alert is route evidence only, not human-heard or post-change deduplication proof.
