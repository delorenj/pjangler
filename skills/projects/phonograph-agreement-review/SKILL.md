---
name: phonograph-agreement-review
description: "Use for working agreements. Pin drafts, separate acceptance."
---

# Phonograph coordination proposal checks

- Reuse `docs/productization/WORKING-AGREEMENT.md`; keep technical truth in EMBED-API.md, the phase-2 spec and INTEGRATING-THE-PANEL.md rather than drafting a second API contract.
- Name the exact unsent draft by a hash in its linked handoff. Refresh that hash whenever the draft changes; answers and feedback are not acceptance. Populate acceptance only for explicit agreement to the same identified revision by each party.
- Separate ordinary authorized source delivery from client sends: a readable diff is not permission to contact TriNote, and the coordination lane is not a personal-review or PM code-merge gate.
- Require merge/conflict review to preserve both contributors' intended source changes AND tests; branch history and immutable widget/SRI files alone do not preserve source semantics.
- Give each open operating commitment an owner and concrete confirm/adjust/defer action. Defer actual legal, pricing, credential and deployment decisions to their existing owning lanes.
- Ground current-status statements in dated evidence. An old deploy plan is not proof of today's staging/rollback availability; a source change is not a live deployment receipt.
- Require staging evidence to contain nonsecret key identifiers/vault references and sanitized commands/results only. Report absence-of-content checks with pass/fail and counts, never matching text or tokens.
- Check patient retention against the current source guard and readiness documents. Do not present `retain=true` as an available patient option merely because encryption is proposed.
- When adding a handoff under docs/productization, update its README link and `tests/test_levers_json.py` inventory together; preserve concurrently added readiness entries rather than loosening the inventory check.
- When invoking the main Python venv from Hermes, unset inherited PYTHONPATH/PYTHONHOME first, then let pg-env.sh add Vinyl. Hermes site-packages from another Python ABI can make a working venv look broken; prove imports with a clean environment before installing or repairing anything.
