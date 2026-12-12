---
name: holocene-pad-activity
description: Use when repairing pad activity. Verify private boundaries.
---

# Pad activity repair checks

- Derive pad status from the canonical hub snapshot, never another process or event detector, so the pad and dashboard cannot disagree about thinking.
- Keep evidence-only work recency separate from legacy fallback recency; provisioning and operator contact must not promote a never-worked agent.
- Allowlist public projection fields explicitly, including nested source freshness fields; strip source error text, counts, filesystem evidence, tickets, and context before a response reaches the anonymous pad origin.
- Restrict public activity identities to the registry's declared memo capability rule (`memo_common.registry_route`); retain the separate roster as the owner of target identity, names, colors, and avatars.
- Test route failures as well as success with Fastify injection; catch internal projection errors into a generic unavailable response rather than leaking exception text.
- Keep selected ID and memo capture independent of ranking; only an explicit tile or wheel choice may scroll to selection. Disable browser scroll anchoring in the reordered tile scroller.
- Measure actual labelled cue visibility inside the clipped tile viewport for hidden-worker counts; rendered rows are not proof that the operator can see a pulse.
- Preserve host tile caps and all existing motion restrictions except the specifically authorized thinking-label exception; verify the computed CSS cascade, concurrent workers, independent settlement, reduced motion, and non-driving noVideo.
- Run browser regressions against built pad assets with a loopback server and intercepted activity/roster/S3/upload traffic; do not exercise production audio or services to test a candidate.

## Local browser runner

Use `apps/agent-pad/tests/activity.browser.mjs` with `PLAYWRIGHT_MODULE` pointing to an installed `playwright-core/index.mjs` and `CHROMIUM_PATH` pointing to a non-Snap Chromium or Playwright headless-shell binary. Keep dependencies, the browser cache, and temporary profiles under the active profile's scratch directory (`TMPDIR`). Snap Chromium cannot create its singleton profile lock under the hidden Hermes scratch path; download a standalone headless shell instead of changing profile permissions or moving state into system temp.

When a shell guard misclassifies the bounded Vite build as a server, use Vite's programmatic build from `apps/agent-pad`:

```sh
node -e "import('vite').then(v => v.build({configLoader:'runner'}))"
```

Install locked workspace dependencies with `pnpm install --frozen-lockfile --ignore-scripts` before API builds if a new worktree lacks package-local modules. Keep this separate from standalone `apps/agent-pad` npm dependencies. Run API/pad focused tests, API/web/pad typechecks, and all requested builds. Report candidate verification separately from live propagation whenever live actions are explicitly excluded.
