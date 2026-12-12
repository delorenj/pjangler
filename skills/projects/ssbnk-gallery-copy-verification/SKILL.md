---
name: ssbnk-gallery-copy-verification
description: Use when verifying gallery Copy. Exercise real clipboard.
---
# Gallery Copy verification

- Run `npm run build` in `ui/`, then run `ui/tests/gallery.cjs` using the dependency/browser setup in `ui/tests/README.md`; the runner starts and stops its own controlled gallery fixture and isolated Chromium. Describe fixture checks as local verification, never production evidence.
- Verify actual clipboard reads after successful multi/single copy. Use controlled failure injection only for denied/unavailable clipboard and delayed settlement; do not present a mock as real clipboard proof.
- Delay `writeText` settlement and try deselecting and paging. The browser API cannot cancel an issued clipboard write: lock selection/page-changing controls until settlement rather than merely suppressing stale success messages. Verify controls unlock after success and rejection.
- Cover named keyboard selection in grid/list, preserved view-switch selection, ordinary asset-link navigation, display-order URL deduplication, zero-selection clipboard preservation, page/reload clearing, empty gallery, and failure/retry.
- Keep regression scripts and fixtures committed with the implementation so evidence can be repeated after scratch cleanup.
