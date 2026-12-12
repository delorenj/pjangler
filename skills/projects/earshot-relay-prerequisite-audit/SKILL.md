---
name: earshot-relay-prerequisite-audit
description: Use when integrating pairing. Gate on producer presence.
version: 1.0.0
author: Nous Research
license: MIT
metadata:
  hermes:
    tags: [earshot, integration, prerequisites]
    related_skills: [earshot-relay-parallel-integration, worktrunk]
---

# Relay prerequisite audit

## When to Use

Use for relay integration audits when dependent pairing branches reference a reviewed provider handoff producer.

## Procedure

- Verify fetched-main ancestry and actual producer paths before accepting dependent pairing work; a Done ticket is not source containment.
- Compare a copied producer-contract fixture with its exact named producer commit using AST source segments, without importing provider administration code. An equal excerpt establishes contract identity, not producer availability or IAM proof.
- If the required reviewed producer exists only on another owner's branch, checkpoint its exact SHA, absent paths and expected git exit statuses rather than silently expanding the integration scope.
- Preserve a documentation-only commit and push the owned integration branch when prerequisite checks block source merges. Label full-suite, pairing and agent-kit execution as not run; historical green reviews are not integrated-candidate evidence.
- Keep other workers' worktrees unchanged and leave prerequisite landing and exact-candidate independent reviews to the coordinating PM.
