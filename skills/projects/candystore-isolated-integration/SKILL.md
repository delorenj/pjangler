---
name: candystore-isolated-integration
description: Use when landing DB source. Test on disposable PostgreSQL.
---

# CandyStore isolated integration

- Confirm the bound ticket still permits ordinary source delivery and is In Progress without holds before merging; a source grant is not a PM merge approval or live deployment grant.
- Preserve the main checkout's unrelated dirty event log; compare its diff hash before and after. Integrate the exact independently reviewed candidate via `git pull --no-rebase origin main`, then `git merge --no-ff --no-edit <reviewed-branch>`; stop on foreign-file conflicts.
- For post-integration tests, start a new `pgvector/pgvector:pg16` container bound to a randomly assigned `127.0.0.1` port with an obviously disposable `candystore_test` database. Set BOTH `CANDYSTORE_TEST_DATABASE_URL` and `CANDYS31_TEST_DATABASE_URL` to that instance and `CANDYSTORE_REQUIRE_DB=1`; quarantine `DATABASE_URL` to an `.invalid` host. Wait past the image initialization server restart and confirm `vector` is available. Never point any fixture at the live DB.
- Run `mise exec -- python -m pytest tests/ -v` when the mise test task selects system pytest without psycopg2, and `mise run lint`; capture raw logs under this profile's scratch directory. Docker removal belongs in an EXIT trap.
- Verify scope and diff check against the premerge main SHA, exact candidate ancestry and path content, remote `refs/heads/main` after push, then remove only the clean merged worktree and delete its merged branch. `git unpushed` scans the entire fleet: report the target repo separately from unrelated repositories without changing them.
