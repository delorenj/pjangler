---
name: host-lock-root-verification
description: "Use when fixing lock roots. Prove cross-HOME exclusion."
version: 1.0.0
author: Hermes
license: MIT
metadata:
  hermes:
    tags: [locking, node, testing]
    related_skills: [worktrunk, mobile-devex]
---

# Shared host lock-root changes

## When to Use

Use for bounded mobile-deploy-hub effective-root fixes or reviews across agent profiles, deploy jobs and catch-up consumers.

- Inspect the installed CLI wrapper, service environment and OS account home before selecting a default root; `os.homedir()` follows process HOME and can split profile sessions from a runner. Use `os.userInfo().homedir` for a same-account default, or the existing explicit host-root setting across accounts. Never hard-code a personal path.
- Keep the explicit root override first and lazy so hermetic tests and installations without account lookup can still use it. Do not add another lock authority or let resource-observation helpers derive their own root.
- Test default selection in separate Node processes with different HOME values without acquiring anything in the real default root. Test both lease-versus-withLock directions with the real CLI/library against one injected temporary root, swap HOME roles, preserve owner bytes while blocked, and verify successful acquisition after release.
- Keep CLI fixtures local: omit host-key files when they would cause peer forwarding, disable device connection, point adb at a nonexistent fixture path, inject event/lock roots, and synchronize job readiness causally rather than sleeping.
- Inventory legacy lock, queue, Reservation and emulator roots read-only before a separately authorized cutover. Existing work must drain in its original roots; never silently migrate, copy or delete live ownership. A pushed source candidate is not a runtime cutover.
- Preserve an exact base/candidate, test logs and exit codes, pushed-branch readback, migration risks and an independent-review command in scratch evidence. Run the full repository check through heavy, and do not land a candidate while independent review remains pending.
