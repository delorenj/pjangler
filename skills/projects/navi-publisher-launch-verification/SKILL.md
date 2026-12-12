---
name: navi-publisher-launch-verification
description: Use when changing publisher roles. Verify launch chain.
---
# Publisher roster and scheduler verification

- Trace the complete task-definition → scheduler-role → invocation-policy chain whenever adding a publisher task role. Assert `iam:PassRole` permits both the execution and task roles with the ECS service condition; checking S3/Settings access alone misses a schedule that can no longer launch.
- Exercise scheduled `surface.main` and live bundle projections with identical current-job, roster and verdict fixtures. Cover owner/unrostered suppression, current Settings-only assignee names, old/v1/missing verdicts, and known/unknown callers rather than testing one helper twice.
- Explicitly isolate `roster_settings` state across cold, warm and failed refresh cases. A test that assumes `_reading` is cold is order-dependent.
- Keep repository IAM proof separate from live IAM attachment and scheduled-launch proof. When deployment is excluded, report those runtime limits rather than placing a production test call or applying policies.
- Land only task commits from the isolated worktree when shared main contains unrelated local-only work. Honor protected-branch rejection by using the permitted PR route; verify remote ancestry and file scope before cleanup.
