---
name: gib-poster-proof-delivery
description: Use when making GIB posters. Separate proof and release.
---
# GIB pool-hall poster proofs

- Delegate artwork; keep generator scripts and renders in profile scratch, not application files.
- Read `site/DESIGN.md`, `site/README.md` section “What the page must never say”, and `tools/copy-gate.mjs` when no dedicated marketing policy exists. Check actual PDF-extracted copy, not only website copy; no practice-transfer or superiority claims without evidence.
- Verify `https://greeninbetween.com/#beta` with a read-only GET and source anchor. General beta signup is not Play closed-test enrollment. Never submit signup as a QR check.
- Use true 24×36-inch PDF page geometry, embedded fonts, scalable artwork and QR. Decode the final PNG and independently rasterized PDF at reduced sizes. Label illustration or target-look renders honestly.
- Do not treat OCR, coordinate checks or successful rasterization as competent visual approval. If pixels cannot be reliably inspected, hold creative/print approval explicitly; share only clearly marked requested draft concepts.
- Deliver curated PDF/PNG comparison artifacts through artifacts, not raw working directories. Verify returned remote bytes; the publisher may prepend a UTF-8 BOM to HTML, so compare decoded UTF-8-sig when this is the only difference.
- Keep printer ICC/output intent, bleed and physical color/QR proof separate from digital preflight; RGB review PDFs are not production-ready merely because their trim size is correct.
