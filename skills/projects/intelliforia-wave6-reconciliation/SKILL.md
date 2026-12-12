---
name: intelliforia-wave6-reconciliation
description: "Use for Wave 6 proof. Separate exit 0 from delivery."
---

# IntelliForia Wave 6 acceptance

- Treat Monday `run_summary()` exit 0 as terminal execution only: it ignores `deliver()` False, so a clean journal cannot prove notification delivery. Require existing server acceptance metadata (time/status/id, no client bodies or secrets) or checkpoint AC6/7 incomplete. Never send a test to fill the gap.
- Require private-source acceptance explicitly with `CAND44_REQUIRE_PRIVATE=1 CAND44_SOURCE=/home/delorenj/code/intelliforia uv run pytest -q tests/test_cand44_wave6_reconciliation.py`; ordinary public CI may skip private checks. Require every consumed file to match its named git revision and pushed ancestry before executing private copies.
- Parse active unit directives ignoring commented lines; exercise the actual wait, staging guard and Cait consumer with denied transports/process boundaries. Include commented-out guard and inverted-Cait negative controls because substring tests miss these regressions.
- Read exact invocation UUIDs via GET `/invocations/{id}` and distinguish tick/fire, actual start/finish and runner runtime; 04:15 New York is 09:15Z EST, 05:30 is 10:30Z EST. Preserve historical null cpuSeconds rather than manufacturing zero.
- Verify only an explicitly authorized ledger entry locally and inspect structured diff equality for all other jobs; verification does not certify the payload's intended effect.
