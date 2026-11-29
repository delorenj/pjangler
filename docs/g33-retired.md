# g33 is retired

g33 is retired (2026-11-28). The companion layer is gone from pjangler: there is no
enrollment, no adapter, no `bmad.g33-companion` rule, no update boundary and no
pre-update capture/restore/rollback. BMAD updates run the plain pinned installer with
no g33 gate. Two rules finish the job in every project:

- `bmad.g33-retire` removes the footprint g33 left behind. It runs first, so one
  `pj migrate --all` clears the footprint; nothing waits on it. `pj init` runs it as
  an optional phase: what it cannot remove (a hand-edited override) is an advisory
  and never fails init.
- `bmad.integrity` compares every installed BMAD skill file under the CLI skill
  roots with the hashes in `_bmad/_config/files-manifest.csv`, so skills the
  retired companion's capture/restore left stale are reported and repaired. The
  repair re-runs the installer at the version that wrote those hashes when it is a
  verified installer (a repo on 6.12.4 is repaired with 6.12.4, not downgraded to
  the 6.12.1 pin). An unverified install newer than the pin is reported and not
  fixable, because the pin would downgrade it; one behind the pin is upgraded to it.

```sh
pj audit                                   # lists both rules for the repo
pj migrate bmad.g33-retire --dry-run       # the plan: every file it would touch
pj migrate bmad.g33-retire                 # retire g33 in this repo
pj migrate bmad.integrity                  # re-run the installed (verified) BMAD version over drifted skills
pj migrate --all                           # retire first, then scaffold, version, integrity
```

What `bmad.g33-retire` removes: the five `_bmad/custom/{bmad-build,bmad-prd,bmad-spec,bmad-architecture,bmad-code-review}.toml`
overrides (deleted only when byte-identical to the g33 template; a hand-edited
one has its g33 lines stripped when that is provably lossless, otherwise it is
left alone and reported as a conflict, result `partial`, file named), the
`[modules.g33]` table and its comment, the `g33:` section of `_bmad/config.yaml`,
`_bmad/g33/`, `_bmad/_config/g33-mapping.json`, the g33 module entry in
`_bmad/_config/manifest.yaml`, the 33GOD Integration rows of the help CSVs, the
`.project.json` `bmad.companion` block (and `bmad` itself when that leaves it
empty), and the `g33-33god-integration` skill (deselected through skillex, then
its catalog link unlinked; a real directory there is a conflict). `--dry-run`
writes nothing and lists the plan. A second run is a no-op.


The module name `g33` is still filtered out of the installer's `--modules` list, so a
repo that still lists it in its manifest never asks the installer to fetch it. That is
not a gate. `bmad.g33-retire` and its embedded template bytes are the only place pjangler
still names g33.
