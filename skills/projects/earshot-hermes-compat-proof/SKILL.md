---
name: earshot-hermes-compat-proof
description: Use when testing Hermes compat. Isolate and join receipts.
---
# Hermes ntfy compatibility proof

- Resolve execution/publication authority from the live bound ticket and latest comments before edits; an explicit cross-repo grant must name both Earshot and earshot-relay. Delegate code and landing from the PM role.
- Use the maintained relay `examples/hermes-ntfy-spike.py` for bounded transport proof. Set the invoking named profile HERMES_HOME and its cache/scratch TMPDIR explicitly; the fixture creates a separate disposable home and clears inherited production environment. Never reuse another worker's rig or credentials.
- Verify installed CLI syntax. The reviewed Hermes build required `hermes send --to ntfy:phone`, relative script filenames under the throwaway home's scripts directory, and `--no-agent --deliver ntfy:phone --no-wrap-response` for deterministic cron output. Recheck help/source on newer versions.
- Keep NTFY_TOPIC unset and never start the subscribing gateway against the publish-only relay. Give Hermes only the distinct compat send token as NTFY_TOKEN; read receipts with the main fixture token. Assert compat denial on an existing receipt and MCP, not merely status output.
- Correlate each actual entrypoint's exact unique nonce, bucket object, message ID, selected device and app-generated receipt hops. Require finished for playback Tested; stored or no devices establishes transport only. State the per-receipt deadline and polling bounds.
- Establish the device's empty initial listing before upload. Use a dedicated emulator and explicit ADB server/serial on every call. If synthesis fails, try the repo-documented eSpeak fixture remedy with checked download provenance before declaring the device path blocked; retain actual engine setup and error output. Never weaken app TLS or use the owner's S26.
- Distinguish a directly triggered no-agent one-shot from LLM execution and automatic wall-clock wakeup. One-shot tests are bounded execution; recurring schedules belong exclusively to Candybar.
- Fault-test cleanup and false-green assertions. A cron-removal timeout must still stop listeners; child process groups can outlive CLI exits and rewrite a deleted home. Print cleanup success only after jobs, owned processes and runtime absence are verified. Inject mismatched bodies and permissive auth responses to prove failure is detected.
- Scope emulator completion honestly: no-audio is not audibility; run-as settings are not UI setup; an isolated anonymous reader is not SigV4 enforcement; no physical-phone or locked-screen claim follows.
- Check repository visibility before linking evidence: public relay documentation must have a self-contained public receipt rather than relying on a private Earshot link. Publish sanitized reports and independent review through artifacts, never raw token-bearing device logs.
