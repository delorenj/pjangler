---
name: ears5-device-fixture
description: Use when testing EARS-5. Run isolated emulator safely.
---
# EARS-5 isolated device verification

- Use `~/code/earshot/.worktrees/ears-5-guided-beta` and verify its current branch/commit before testing; never select the S26. Start the dedicated `EARS5_Isolated_API36` on port 5580 with `-no-window -no-audio -no-snapshot`; it is a no-audio rig, not evidence of human hearing or real telephony.
- Run `ANDROID_ADB_SERVER_PORT=5043 EARS5_EVIDENCE_DIR=$TMPDIR/ears5-fixture-proof python3 scripts/fixtures/run_ears5_device.py`. Isolate the adb server from another session's 5037; the harness itself pins `emulator-5580`, checks the AVD name, uses loopback-only HTTPS, and tears down its fixture process. Inspect `ears5-device-combined.log` for **`OK (4 tests)` and four individual status code 0**, not merely shell exit 0.
- Trust the fixture's committed localhost CA only through the beta-debug variant's network security config under `app/src/androidTestBeta/fixture/`; never change release TLS or broaden trust to arbitrary user CAs. Test the beta release merged manifest lacks `networkSecurityConfig` after modifying variant wiring. The fixture key is intentionally nonproduction and must never be reused for remote access.
- Treat the OS notification prompt retry as **not yet verified**: the green test taps Retry but grants permission via UiAutomation. A separate attempted UI test failed to summon the OS dialog after emulator permission resets. Do not claim callback success without a fresh-state OS dialog and user-facing result.
- Fixture LISTs are signed/read-only for two channels, and a configured receipt POST excludes operator telemetry; they do not prove buyer bucket playback, audible sound or a real call. Keep raw logs in private scratch and final claims bounded to actual test output.
