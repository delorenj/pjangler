---
name: phonograph-usage-acceptance
description: "Use for Phonograph usage QA. Guard fake provider boundaries."
---

# Phonograph usage acceptance

- Reuse `tests/test_usage_verification.py` for the synthetic embed HTTP/ingest → ledger → operator CLI/customer API proof; it exercises overlap, replacement, duplicate stop, purge and tenant isolation. Do not substitute fixture rows for actual execution of the embed path.
- Clear the inherited Hermes `PYTHONPATH` when running the owning Python interpreter: `env -u PYTHONPATH PHONOGRAPH_PYTHON=/home/delorenj/code/phonograph/.venv/bin/python3 VINYL_CHECKOUT=/home/delorenj/HeyMa/components/vinyl PHONOGRAPH_USAGE_EVIDENCE=1 mise run test tests.test_usage_verification`. Otherwise a different Python version's numpy extensions can shadow the project venv.
- Inject both `VoiceCatalog(opener=FakeVoxxy(), environ={})` and fake synthesis into an App fixture. Replacing synthesis alone leaves `/tts` voice validation calling live Voxxy `/voices`; outage fallback can hide that request while the test passes.
- Run whole-suite verification under a loopback-only egress guard and inspect attempted dispatches, not only successful connections. Literal loopback and localhost child servers are needed by panel tests. A swallowed external catalog lookup can coexist with a green suite; attribute it before claiming isolation.
- Distinguish local synthetic stand-in counters from real TriNote usage and vendor billing. Fake token usage and decode timing prove accounting paths, not running cost. Preserve unknown tokens as null; do not infer GPU lifetime or invoice amounts from TTS audio seconds.
- Use the landed `docs/productization/PHONOGRAPH-3-VERIFICATION.md` as the repeatable acceptance and cost-input mapping. Keep provider billing, production verification, patient safety and capacity outside this synthetic proof.
