---
name: gib-counted-visit-delivery-review
description: Use when reviewing GIB visits. Prove durable recovery.
---
# Counted challenge visit verification

- Exercise the real `ChallengeStore` in an isolated XDG profile with `GIB_NET=off`; never reuse the player's profile, even for a rendered review. Missing storage may start empty, but malformed existing storage must fail closed so it cannot unlock a new counted visit.
- Inject a write failure after the first stroke is reserved and before completion. Require transactional rollback, a retained reservation and no displayed counted result until persistence succeeds; a successful in-memory result is not evidence of a saved result.
- Verify atomic temporary-file replacement and inspect the return of every transition write. Test interruption during a rolling stroke with separate OS processes, then cold-launch twice to prove the stroke replays once and progress does not reset. Use `native/tools/qa/challenge_process_restart.py` where present rather than same-process node recreation alone.
- Read the pending-visit brief as a player. A recoverable counted stroke must offer RESUME, not tell the player the visit ended or the next attempt is PRACTICE.
- Render actual entry, tier selection, Look first, HUD, clear/miss results and final-table inspection at short-screen/content-scale and iOS safe-inset sizes. Assert Look first forbids strokes and retains the selected tier on return.
- Check pixels as well as control geometry. A return button can be clickable in synthetic tests while hidden behind another CanvasLayer; require visible BACK TO RESULT pixels and return to the unchanged result/table.
- Run the full native gate when adding a QA scenario or play entrypoint. Scenario-inventory and `play.opened` source guards can become stale while focused challenge tests stay green.
- Distinguish simulated Linux source renders from physical-device or APK/IPA proof. Require observed process exit codes: capture completion before a shutdown abort is not a green run.
- Reconcile concurrent main changes in the isolated worktree with `git pull --no-rebase origin main`; preserve uncalled-stroke, drill-counting, date-refresh and shared-store fixes. Never repair a shared checkout by stash/reset/rebase or discard unknown UID files.
- Complete delivery through the existing ship-lock queue and mobile-deploy-hub dry run then real run. Verify the public build revision contains the landed change; an older successful build is not delivery. Never start a second bump while the queued dry-then-real deployment is running.
