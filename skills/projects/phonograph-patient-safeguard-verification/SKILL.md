---
name: phonograph-patient-safeguard-verification
description: "Use for Phonograph patient guards. Separate source proof."
---

# Patient safeguard verification

- Generalize safeguards to every patient-class embedded room, not one tenant; only exact operator `data_class=synthetic` permits demo features. Missing, malformed, or unreadable policy must fail closed and room classification must not regain rights.
- Guard actual sends and retry/fallback/queued execution, then discard stale in-flight results after reclassification; request-time settings validation alone does not protect workers.
- Validate participant, settings, retain and consent requests before mutating names/tuners or registering rooms; inject policy withdrawal during default processing and existing-room update validation to test this boundary.
- Keep demo and golden fixtures explicitly synthetic rather than weakening production defaults; also classify the panel demo explicitly.
- Run the repo-native whole gate using `env -u PYTHONPATH -u PYTHONHOME PHONOGRAPH_PYTHON=<main-venv>/bin/python3 VINYL_CHECKOUT=<vinyl-checkout> heavy mise run test`; inherited Python packages can mismatch the selected venv. Run `tests.test_patient` separately and capture both exit codes and unittest summaries.
- Keep local fake-recognizer socket and negative-marker evidence distinct from real staging TLS/private mTLS, covered translation, edge/native/temp/crash scans and host encryption/swap/core receipts. Mark absent external evidence NOT RUN and retain dependency ownership.
- Do not invent a covered-provider approval knob for the legacy gateway; refuse patient MT until its reviewed route exists. Billing clearance is not coverage.
- When adding a readiness document under `docs/productization`, add its README link and update `DocsTests.EXPECTED` in `tests/test_levers_json.py`; preserve compliance-disclaimer tests.
- Describe external signing-key JSON reload tests as migration/reopen checks, never encrypted-backup restore evidence; deployment wiring and recovery are separate gates.
