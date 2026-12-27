# Producer scope and acceptance

## Ownership

- PJAN-265 / pjangler-pm: existing Crank launcher producers in `~/.agents/tools/jev-clairic`, Git owner `delorenj/agents`.
- EARS-173 / earshot-pm: `~/code/earshot/host/hermes/earshot-say.py`, installation and actual spawn-to-hook regression, without restarting the shared gateway.
- PJAN-254: completed source-only shared alert facade at agents `4e20f65d23d4868bb7e2ef84d7646c8efee55211`. Preserve trusted project identity, evidence gating, durable deduplication, unknown-send safety and refusal handling.
- 33god-pm: root integration and separate current legacy schedule-intent disposition. Do not duplicate its existing request or scope into another notifier/clock.

## Existing seams

1. `bin/crank-pane:222-233`: direct headless `hermes chat` child environment. Preserve configured officer profile and eligibility checks.
2. `bin/crank-attention:384-406`: direct Hermes/override child environment. Candybar job name is `crank-attention-officer`; the executable is `crank-attention`. Preserve gate/backoff and `CRANK_ATTENTION_OFFICER` override.
3. `hermes/cron-jobs.json` legacy beat: scheduler runs the agent; brief scripts are child processes, so exporting an environment variable there cannot affect the parent hook. Use the existing Crank-scoped session carrier only if supported; coordinate any unavailable owner seam instead of mutating generic cron or global profile configuration.

Offer: `CRANK_MACHINE_ORIGIN=1` only at the scoped officer boundary. It is not an accepted contract until EARS-173 responds. Do not reuse `HERMES_CRON_SESSION` merely to mute speech: it also changes unrelated scheduling/routing behavior. Prove actual shell-hook environment propagation and non-leakage; source inspection alone is insufficient.

## Isolated acceptance matrix

| Path | Required result |
| --- | --- |
| Per-session officer with default/custom profile | Agreed origin reaches actual hook; final summary silent |
| Attention default/override | Same origin; unchanged/no-officer/backoff paths unaffected |
| Legacy scheduler agent | Actual scoped carriage or exact owner blocker; paused/no-attempt is not executed proof |
| Repeated parked/no-send finals | No automatic Earshot command |
| Accepted/suppressed explicit facade alerts | Real evidence eligible once; repeated unchanged blocker silent |
| Restart, concurrent callers, uncertain send/state failure | Existing durable facade safety preserved |
| Independent normal CLI/Telegram | Existing configured speech eligibility unchanged; no sticky origin |
| Approval/provider/input eligibility holds | Remain held; no retry or approval inferred from a receipt |

EARS-173 retains the joined test; producer tests may fake delivery and use temporary state but cannot replace that joined proof. No real speech, pane input or production Redis mutation for this intake.

## Legacy observation

Historical retirement is recorded in PJAN-216 and source documentation. At the read-only audit, Candybar `crank-beat` was enabled every five minutes, but its external Hermes job was paused and recent triggers failed with no observed execution attempt. Its contribution to hearing is unproved. Installed legacy brief lacks the source's facade-instruction injection. Ask the existing owner to reconcile intent separately; do not disable, resume or install as a side effect of marker work.

## Verification and delivery

Component BMAD/Krebs, independent SPEC then QUALITY reviews, relevant required repository gates, and ordinary reviewed main landing without another sign-off. Report exact source/installed revisions and effect separately. Return a canonical callback to both owners with ticket, accepted marker/carrier, check results, durable receipt and next action; a comment or transport ACK alone is not owner execution. The original diagnosis provides strong timestamp/length correlation, not an exact generation/playback join.
