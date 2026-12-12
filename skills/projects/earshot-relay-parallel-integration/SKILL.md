---
name: earshot-relay-parallel-integration
description: Use when relay owners overlap. Isolate and preflight merges.
---

# Parallel relay integration

- Work in an isolated worktrunk branch when the owner has an active relay checkout; never reset, stash, switch, or stage the owner's files.
- Read the ticket and independent review first, then reconcile the owner's assigned fixes to avoid duplicate code.
- Commit only explicit owned paths and push the branch before integration attempts so conflicts cannot strand local work.
- Before landing, check the original checkout is clean and the owner's fix is pushed; `git merge-tree --write-tree origin/main <branch>` can expose conflicts without mutating either checkout, but inspect its output for `CONFLICT` even if it exits zero.
- If owner-owned files conflict, leave the pushed branch intact for a coordinated integration rather than resolving the owner's implementation on speculation.
- Run fixture tests, generated OpenAPI check, lint and Docker smoke separately from live provider/device verification; a stubbed PCM/lead-in test is not a paid provider or phone playback proof.
