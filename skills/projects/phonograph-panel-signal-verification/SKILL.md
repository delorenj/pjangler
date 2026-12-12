---
name: phonograph-panel-signal-verification
description: "Use for panel signals. Separate local and host proof."
---

# Panel signal verification

- Name the next level as every panel embedder; keep turn and presence semantics in the shared Phonograph panel, not host-specific adapters.
- Work in a `wt switch -c <branch> -y` isolated branch from main; inspect `.config/wt.toml` hooks and discover worktree path via `wt list`. Preserve main's untracked runtime and foreign worktrees. Commit only explicit owned paths and push the branch; the parent handles review/landing.
- Trace `phonograph/pipeline/turns.py` turn events (`source`, `state`, `mode`, `deadline`, `send_in_s`, `server_time`), `phonograph/rooms.py` presence relay, and `phonograph/static/embed/v1/phonograph-panel.js` light/playback model against spec §6.3–6.6.
- Probe playback initiation at the actual `audio.play()` promise boundary: rejected or pending play must not claim hearing, close the mic gate, or send presence. Guard stop-before-accept and pair accepted start/end. Update old tests that expected false rejected-play events rather than preserving the lie.
- Never edit frozen numbered panel files. After changing working JS, run `python3 tools/panel_release.py cut <next-version>`, update integration-guide SRI from output, then `verify` and `mise run test tests.test_panel_release` (which checks the guide). Finish JS/DOM/e2e targeted tests and the full gate.
- In a worktree without `.venv`, plain `mise run test` may pick `python3` missing `sherpa_onnx`; reuse the existing repo venv without mutation: `env -u PYTHONPATH PHONOGRAPH_PYTHON=/home/delorenj/code/phonograph/.venv/bin/python heavy mise run test`. Removing inherited Hermes PYTHONPATH avoids incompatible NumPy 3.14 extensions under the repo's Python 3.12.
- `tests/test_panel_e2e.py` uses a separate-origin TriNote stand-in with fake recognizer/gateway/TTS. It proves Phonograph locally, never an actual TriNote sidebar acceptance. Record TriNote accepted revision, deployed environment, test org/flags/endpoint and approved separately billed route before a real two-person synthetic call. Do not access TriNote credentials or infer deployment from an old PR or reachable host.
