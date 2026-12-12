---
name: pjangler-plane-state-mapping
description: Use when mapping Plane lanes. Test owner sources.
---

# PJangler Plane state mapping

- Resolve owner repos before editing: `krebs/adapters/tp/plane.sh` belongs to the 33GOD root Git repo; `flume/templates/hermes-agent` is a separate hermes-agent-template Git submodule; Flume pins its gitlink; PJangler consumes the Krebs adapter by resolver and owns its contract suites. Never patch role-local adapter copies.
- Use isolated worktrees per owner and push branches in dependency order: template commit, Flume gitlink; Krebs adapter commit; PJangler test/evidence commit. Never stage dirty shared checkout files or land main without explicit review.
- Stage the canonical `plane.sh` into a disposable `.tp/adapters/` tree above a fixture `.project.json`, with optional `role.yaml`; replace curl with a recording stub. Assert the exact PATCH target and same-issue read-back, no PATCH for invalid mappings, and single-PATCH behavior.
- For PJangler tests, add suite to `scripts/run-tests.mjs` and grant `PJ_TICKET_PROVIDER_ADAPTERS` by suite name in `tests/helpers/hermetic-env.mjs`; its first import must be `./helpers/hermetic-suite.mjs`. Set the env override to the Krebs worktree when running cross-repo tests before integration; otherwise it silently tests the shared checkout's old adapter.
- Render the template with real `copier copy -T --trust --defaults -d target_repo=fixture -d role=pm -d ticket_provider=plane <template> <scratch>`; avoid raw Jinja compilation because the Copier environment supplies the `strftime` filter.
- Distinguish focused normal-runner success from the full-suite result; report pre-existing failures and never label branches installed/deployed before integration.
