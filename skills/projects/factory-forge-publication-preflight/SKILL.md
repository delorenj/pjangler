---
name: factory-forge-publication-preflight
description: Use when preflighting forge publication. Inspect every exit.
---
# Factory forge publication preflight

- Read the complete shell wrapper before running a non-dry forge; deploy/publish opt-outs need not disable Git commits, pushes, ledger writes, or failure cleanup.
- Treat an unconditional push with a `pull --rebase --autostash` retry as incompatible with a no-rebase/no-autostash task, even when the checkout is isolated or the first push is expected to succeed.
- Require a real pause before publication for independent spec and quality review of the exact candidate; a mechanical verifier plus implementer self-score does not supply those reviews.
- Check the served container's bind mount against the wrapper's script-relative build destination; a worktree-local successful build does not update a canonical-checkout mount.
- Use `FACTORY_FORGE_STATE` under the active profile's scratch directory for an authorized dry run; dry mode still creates lock, traffic and prompt files and queries recent traffic, despite skipping the agent and ledger.
- Use the wrapper's Python selection check (`yaml`, `PIL`, `playwright`) and launch local Chromium without model calls; a Python on PATH can lack Playwright while the mise Python has it.
- Report a blocker when existing flags cannot enforce explicit-only staging/commits and review-before-publication. Never bypass it through a Git shim, agent test seam, forced push failure, or modified wrapper.
