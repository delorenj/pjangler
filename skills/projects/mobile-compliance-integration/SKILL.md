---
name: mobile-compliance-integration
description: Use when sharing mobile compliance scans. Verify coverage.
---

# Shared mobile compliance integration

- Derive hub apps and required lanes from `~/code/mobile-deploy-hub/tools/ci/policy.json`, not historical skill examples. Compare with PJangler's registered checkouts before saying “all mobile apps.” Deduplicate alternate checkouts but retain distinct app roots within one repo. Obtain explicit owner dispositions for apps outside the hub and alternate upload workflows.
- Integrate one adapter at the existing hub seam and inherit it through onboarding. Do not copy installers across agents or apps. Hooks do not enforce custom upload commands, phone CI entry points or direct consoles.
- Require positive native coverage independently of exit zero or CLEAR. Missing exports, web-only scans, pruned build folders, unreadable files and omitted source types are unknown. Never build or export native projects merely to scan without authority.
- Treat the scanner as supplementary static analysis. Start advisory-only unless an explicit reviewed release policy says otherwise. Bind readiness attestations to current source and artifact identity; stale unrelated attestations do not prove readiness.
- Evaluate an exact revision, including helpers and data, with an isolated HOME and sanitized override variables. Distinguish environment sanitation from an actual OS network sandbox. Verify license/attribution requirements and preserve any existing license or rollout hold.
- Verify owner enrollment before expecting triaged work to dispatch. A linked board with no registered dispatcher owner requires an explicit ownership disposition through Flume, not parent-launched implementation or an invented owner.
- Preserve bounded fixture receipts durably outside scratch. Separate fixture behavior, real app baseline, installed workflow and published release proof. Do not present one as another.

## Regression cases

Exercise web-only CLEAR with no native platform, generated paths under pruned build directories, absent iOS in a dual-platform app, omitted Objective-C++ source, unreadable input, override sanitation, missing helpers/data, stale readiness, custom upload hook nontriggers, timeouts and malformed output. Reconfirm against the pinned revision; a version label is not an immutable pin.
