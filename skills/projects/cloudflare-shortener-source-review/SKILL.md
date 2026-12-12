---
name: cloudflare-shortener-source-review
description: Use when auditing shorteners. Probe real Worker budgets.
---
# Cloudflare shortener source review

- Extract the exact committed candidate into profile scratch and hash tracked files before running npm/Wrangler checks; dry-run builds and local D1 artifacts must not modify the reviewed checkout.
- Run the actual bundled Worker with Miniflare D1 and the committed migration; control only external Turnstile verification, and probe wrong action, hostname, rejected tokens, same-IP contention, global-budget contention, slug collisions, reports, pause and takedown. Successful-insert triggers do not prove attempt-rate protection: repeated invalid tokens must be measured before siteverify as a separate gate.
- Set the Miniflare module root/cwd to the extracted candidate and configure its public route hostname; unrelated cwd traversal and origin validation failures are harness failures, not application defects.
- Consume a Worker response body before introducing artificial browser transport delay; delaying an unread response can outlive its workerd request context and make a test adapter fabricate failures.
- Use a disposable browser inside an owned hidden workspace for UI/clipboard probes. Test native clipboard success and denial separately; Chrome CDP `Browser.grantPermissions` with `clipboardReadWrite` and `clipboardSanitizedWrite` grants the real clipboard path, while an empty permission list denies it. Read back the workspace clipboard, and record user activation at the post-fetch write.
- Distinguish local controlled-verifier browser evidence from real public Turnstile/browser acceptance. A source review cannot certify live routing, permissions, cost, default phone clipboard behavior or challenge validation.
- Count the random alphabet and unique symbols before alleging an indexing defect; a 32-entry alphabet containing a duplicate remains in-bounds for `byte & 31` and causes only bias.
- Preserve valid redirects and slug tombstones when proposing limiter/IP/report retention; bucket pruning and successful-link lifetime are separate decisions.
- Reconcile current ticket authorization and reserved paths against stale README gates; do not invent operator re-approval or a reserved-route blocker when the live request explicitly permits the scoped rollout and reserved 404s.
