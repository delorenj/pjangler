---
name: ssbnk-cli-copy-verification
description: Use when verifying CLI copy. Read back real paths safely.
---
# Verify multi-image CLI copying

- Run `uv run --project cli python -m unittest discover -s cli/tests -v` from the repo root; rerun against main after integration, since an editable worktree venv can import the wrong checkout.
- Independently probe stale absolute markers whose basename exists in configured directories; preserve the single-image basename fallback before modification-time scanning.
- Probe ledger identities containing JSON arrays, null, malformed JSON, wrong path types and missing files before older valid records; skip unusable records rather than hide valid captures.
- Prove copying with one actual `ssbnk get 3` invocation and `wl-paste --no-newline`: compare stdout to the expected marker-first paths plus final newline, and clipboard bytes to the newline-joined paths without that final newline. Include a filename with spaces.
- Preserve the existing clipboard before testing. Use bounded subprocess timeouts for every clipboard read. If the original clipboard cannot be read or has unsupported non-text formats, stop that probe without overwriting it; do not turn a read timeout into permission to erase user content. Prefer an isolated clipboard session when available.
- Restore captured text only if the clipboard still contains the test payload; do not overwrite concurrent user changes. Verify restoration. Record real results separately from mocked unit tests.
- Keep temporary fixtures in the active profile scratch directory. Delegate repository evidence-file changes and land them with the implementation; memory or scratch alone is not a shipped acceptance record.
