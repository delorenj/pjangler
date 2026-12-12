---
name: manual-issuer-fixture-rehearsal
description: Use when rehearsing manual issuers. Isolate all services.
version: 1.0.0
author: Nous Research
license: MIT
metadata:
  hermes:
    tags: [licensing, testing, fixtures, operations]
    related_skills: [earshot-launch-polish]
---
# Service-free manual issuer rehearsal

## When to Use

Use for manual-payment/issuance operator rehearsals without service credentials,
and for regression coverage around retries, delivery correction and crash safety.

## Procedure

- Keep production issuer input/mode/custody checks unchanged; put synthetic-provider behavior in a separate CLI with a required fixture-only flag so operators cannot accidentally disable live safeguards.
- Require a fresh owned 0700 outside-Git workspace and 0600 files; reject every symlink ancestor, not just the final component, because aliases can hide a Git tree.
- Invoke the existing CLI under fake provider/vault seams and actively block network/subprocess IO while exercising it; a mock that merely returns plausible output does not verify the operational path.
- Generate throwaway signing material only in memory, capture signed exports, assert saved token/payload/ID stability across processes, and print only fixed safe status summaries so the walkthrough never becomes a token log.
- Give cold operators individual commands, exact safe outputs, expected refusal exit codes and cleanup; test that same sequence with subprocesses rather than relying only on imported unit tests.
- For recipient corrections, require an existing issuance, independently approved private evidence reference, explicit delivery-only confirmation, provider-derived current destination and stable-original-payment reverification; never change the original signed payload/hash or invent an identity-proof procedure.
- Exercise time advancement after a failed initial alert; eligibility must depend on missing durable stage state, not a short age window that can expire before retry.
- Whitelist known payment holds when parsing reconciliation output; treat provider, permission, schema and unknown errors as sanitized nonzero failures, never an empty successful queue.
- Reproduce remote-accepted/local-save-failed duplicates explicitly; a local outbox alone cannot prove remote exactly-once. Keep activation paused until the owner chooses delivery semantics or authorizes a verified idempotent receiver.
- Label synthetic provider evidence separately from real TEST-mode payments/refunds, mailbox receipts, notification receipts and scheduler activation; missing services must remain explicit gates.

Earshot implementation references (verify the current checkout before reuse):
`scripts/licensing/rehearse.py`, `tests/licensing/test_operator_cli.py`,
`docs/runbooks/fixture-operator-rehearsal.md`, `docs/verification/ears-9.md`.
