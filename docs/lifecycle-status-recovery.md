# Lifecycle status migration recovery

`pj migrate project.no-lifecycle-status` removes the top-level key without reserializing unrelated JSON. It retains the original manifest inode and a receipt under `$HOME/.local/state/pjangler/status-recovery/operation-*` (private directory). This is an operation journal, not a `.bak` in the repository. The manifest and recovery directory must be on the same filesystem; otherwise the migration returns blocked without moving the manifest.

## Prerequisites and limits

This migration is supported on Linux with GNU `cp` from coreutils and `getfattr`
from attr available on PATH. On Debian/Ubuntu, install `coreutils attr acl`;
`setfattr`, `getfacl`, and `setfacl` from attr/acl are also required by the
metadata regression tests. If `getfattr` is missing, the command reports
`cannot verify extended attributes: spawnSync getfattr ENOENT`, returns
`blocked`, and leaves the manifest inode and bytes unchanged; install attr and
retry. Missing or incompatible `cp` also causes refusal before the manifest
moves. Non-Linux platforms and their native metadata/security models are not
currently supported by this migration; do not assume their `cp` is compatible.
Even on Linux, metadata verification is limited to attributes visible to the
running user; unsupported filesystems or security attributes may require
operator investigation.

The operation first links an anchor to the current inode and prepares a verified metadata-preserving copy before moving the manifest into the operation directory. It requires GNU `cp` and `getfattr`; unavailable tools or metadata that cannot be copied and verified cause a refusal before the move. UID, GID, mode, ACLs and extended attributes are verified; unsupported attributes or changes are refused rather than silently discarded. It reads the displaced inode, updates the prepared result, and publishes it using a no-replace hard link. It compares the original before and after publication. An unexpected path replacement is not overwritten; a conflict returns `blocked` if the original path was restored, or `partial` if publication or another path change occurred, and prints the recovery directory. If possible, a failed pre-publication operation restores the original only with a no-replace link. Never replace an intervening file automatically.

**This is not filesystem compare-and-swap.** A writer holding an old file descriptor can write after the final comparison or after the command exits. The original inode is retained on every successful operation as well as on failure, and remains writable via such a descriptor. An `applied` result does not prove no later writes occurred. Before cleanup, stop or coordinate all writers, inspect the receipt and compare the current manifest, `original`, and `anchor` (and `result`, if present). Reconcile any divergent edits manually without overwriting a newer writer. Only after verifying no writer can still hold an old descriptor may an operator remove that specific operation directory. A crash may leave a prepared receipt, an anchor, a displaced original, or a candidate; inspect all present files before restoring a missing manifest with a no-replace operation.

This retains manifest data outside the repository. Operators must protect their state directory and choose a retention policy appropriate for sensitive data. Cross-filesystem operation, insufficient permissions, or a conflicting path fail closed; no automatic registry-wide migration is implied.
