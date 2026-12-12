---
name: private-mux-review-safety
description: Use when reviewing mux rigs. Audit hooks and teardown.
---

# Private mux rig safety review

- Audit inherited shell startup variables as well as HOME/XDG/socket directories: `ENV` can make an interactive `/bin/sh` source an absolute operator hook even after HOME is replaced. Exercise the real rig with a harmless scratch-only hook and retain its execution marker before accepting a no-hooks assertion.
- Treat failed enumeration as unknown, never proof of absence: `session not in output` accepts an empty response or error. Fault the actual CLI cleanup/enumeration commands through prevalidated private executable wrappers, then independently query the same private socket using the real binary.
- Validate private tmux teardown independently of zellij session disappearance: ignored kill-server errors can leave an attached client/server running. After a fault test, clean only the exact session/socket from that test's result metadata using the real absolute binaries and private environment.
- Preserve committed evidence during read-only review: run evidence verifiers against a scratch copy when they regenerate manifests, and compare the stored hash manifest to the untouched checkout separately. Give all builds unique scratch CARGO_TARGET_DIR values with absolute pinned CARGO/RUSTC/RUSTDOC.
