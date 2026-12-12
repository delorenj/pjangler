---
name: candystore-pm-scaffold-verification
description: Use when syncing PM scripts. Verify canonical scope safely.
---
# Verify a scripts-only PM scaffold sync

Delegate code changes and independent review; the PM coordinates and verifies landing.

- Capture tracked, staged and untracked baselines before Flume remediation. `--scripts-only` refreshes the whole script bundle, not only the named launch driver. Preserve locally modified scripts and have the worker revert only incidental edits it made, never another writer's changes.
- Compare intended launch driver and companion prompt byte-for-byte against the installed canonical template. Keep the final commit limited to those intended paths; do not hand-edit generated lifecycle behavior.
- Exercise the actual CLI with isolated declarations under the active profile scratch directory. Put a rejecting/logging `px` stub first in PATH: live monitor and brief must stay quiet, live apply must refuse without board calls, absent/steady must report steady, and launch must retain its snapshot through fixture read responses. Never test launch apply against a real board.
- Run the actual checkout monitor without changing its declaration. An absent declaration should remain steady; supporting live is not authority to declare the product live.
- Run `flume audit . --rules hermes.launch-mode --json`. Check the requested rule independently of `hostOk`; a passing project rule does not establish host-wide health. If advertised `--agent` scoping is rejected, use the repository-bound audit without it when the repository has only the intended desk; do not repair Flume under scaffold-sync scope.
- Verify the commit on remote main and a clean scoped checkout before handback. `git unpushed` scans the host: own findings for touched repositories, not unrelated fleet work.
- Inspect the MCP client's actual error attribute. Installed versions may expose `isError` or `is_error`; detect it instead of assuming one spelling. An attribute error before a guarded mutation means the write was not sent; read live before retrying uncertain writes.
