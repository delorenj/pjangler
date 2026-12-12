---
name: bb60-disposable-rehearsal-prep
description: Use when preparing BB60 rehearsals. Gate candidate evidence.
---

# BB60 disposable final rehearsal

- Keep prior runs immutable; prepare a new named run from the exact reviewed Git commit with `rehearse.py prepare`, using an existing scratch `build-case/repo` node_modules as `--deps-repo` when the historical worktree has disappeared. Never touch the primary checkout or live board.
- Copy only host-installed `nats-py` module into the run's private dependencies. mise's Python may differ from the launcher Python. Provide the private module to the mise-selected Python while keeping `/usr/bin/python3` without it: the unchanged sidecar test asserts that the system interpreter fails import. A scratch `sitecustomize.py` on PYTHONPATH can conditionally insert the copied module path except for `/usr/bin/python3`.
- Preserve symlink targets for the launcher's Python within the bwrap hidden home; binding the venv alone may omit the resolved interpreter. Resolve direct `git` arguments to the guard via an explicit mounted Python command before bwrap starts; host-side executable resolution may otherwise bypass the private PATH.
- Run unchanged package `npm test`, `npm run build`, the full `mise run smoketest:schemas` chain, and each of its 12 component tasks independently; inspect every exit and raw log hash. A green candidate is not proof that a newer current main is green: preserve the latter's raw failure and compare fleet source/test Git blobs across reviewed original, candidate and current main.
- Run harness mechanical self-test separately; it proves only fixture isolation and guard mechanics. Leave all five worker fixture journals untouched. Freeze a manifest with hashes and the exact worker tasks. After actual workers return checkpoints, obtain independent SPEC and QUALITY reviews of the exact checkpoint and copy those reports into the case before a separate worker handback turn; pending review need not be mislabeled a lifecycle hold.
