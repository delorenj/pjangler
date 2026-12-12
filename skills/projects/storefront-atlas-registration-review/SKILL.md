---
name: storefront-atlas-registration-review
description: Use when reviewing Atlas entries. Prove real hub joins.
---
# Storefront Atlas registration

- Check Git ownership before planning a platform pointer bump: `git ls-tree HEAD 33god-platform` returning `040000 tree` means the platform is tracked directly in 33GOD, not a submodule requiring a second repository commit.
- In an isolated 33GOD worktree, set `GOD_SOURCE_ROOT=/home/delorenj/code/33GOD` for dependency resolution. The registry still loads from the script-relative platform ROOT; verify this distinction in current source before relying on it.
- Regenerate with `mise run platform:atlas`, validate with `python3 33god-platform/scripts/atlas.py check`, and run `python3 -m unittest discover -s 33god-platform/tests -p 'test_atlas*.py'`.
- Exercise the real join with `python3 33god-platform/scripts/atlas.py hubs --out <scratch-dir>`, without `--publish`. Require `monetization.components` to contain `store` and `unjoined` not to contain `monetization`; a healthy skill alone does not prove placement.
- Compare regenerated outputs against the exact candidate and use a parent-commit negative control when source-root indirection could conceal the tested registry.
- Attribute broad platform validation or audit failures against the exact parent before treating them as regressions; never silently call a failing global gate green.
- Land the platform registration before the storefront documentation row, and distinguish local generated hubs evidence from any served/public Atlas update. Publication restrictions still apply independently of code landing.
