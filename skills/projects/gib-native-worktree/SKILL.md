---
name: gib-native-worktree
description: Use when building or testing GIB native code in a worktree.
---

# GIB native worktree

Repo `/home/delorenj/code/green-in-between`: Godot project at `native/godot`,
Rust at `native/crates`. Dispatched work happens in an isolated worktree,
never in the shared main checkout.

## Set up the worktree

A fresh worktree cannot build or test until three heavy/generated paths point
at the main checkout — symlink them absolute so relative-depth arithmetic
cannot bite:

```bash
git worktree add .worktrees/<slug> -b <branch> origin/main
cd .worktrees/<slug>
ln -s /home/delorenj/code/green-in-between/native/target native/target
ln -s /home/delorenj/code/green-in-between/native/godot/generated native/godot/generated
ln -s /home/delorenj/code/green-in-between/native/godot/bin/linux/libgib_godot.so native/godot/bin/linux/libgib_godot.so
```

- The links are untracked machine-local state: never `git add` them; commit
  only the ticket's own paths (`git commit --only -- <paths>`).
- Run the one-time import pass before any test:
  `godot --headless --path native/godot --import`. A fresh worktree has no
  `.godot/` import cache; resource preloads (fonts, the baked table) fail the
  parse with `Could not preload resource file` until it runs.
- Godot binary: `ls -d $HOME/.local/opt/godot-*/Godot_*_linux.x86_64`.

## Run a suite

```bash
XDG_DATA_HOME=$(mktemp -d) $GODOT --headless --path native/godot \
  --script res://tests/<name>.gd -- --gib-shot-export=<logdir>/<name>-shot.json
```

- Judge by the log, not the exit code alone: grep for `SCRIPT ERROR` /
  `ERROR:`; a green suite ends in `ok`. Isolate `XDG_DATA_HOME` per run so a
  test never reads the real user profile's save data.
- Rendered captures need a display and the GPU:
  `VK_ICD_FILENAMES=/usr/share/vulkan/icd.d/nvidia_icd.json xvfb-run -a
  -s "-screen 0 1280x2400x24" $GODOT --path native/godot
  --rendering-method mobile --rendering-driver vulkan --resolution 1080x2340
  --script res://tests/<capture>.gd -- --out-prefix=<prefix>`.
- The deploy's device jobs run the full godot-tests gate (100+ suites) and
  fail the whole run on one red suite — before landing a change that touches
  shared scene code, run `native/tools/ci/godot-tests.sh`, not only the
  ticket's own suites.

## Pitfalls

- `find_child()` takes at most 3 args — `find_child(pattern, recursive,
  owned)`; the type-filter argument exists only on `find_children()`. Four
  args is a parse error that blocks every suite, not a runtime nil.
- Never hand-edit files under `native/godot/generated/`; the bake/tilt tools
  rebuild them.

## Cleanup after landing

Merge to main and push first, then `git worktree remove --force
.worktrees/<slug>` (`--force` is required and safe: the refusal is only the
untracked symlinks) and `git branch -d <branch>`.