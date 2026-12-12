---
name: storefront-purchase-attribution-candidate
description: Use when tagging buys. Join links to issuer fixtures.
---
# Store purchase attribution candidate

- Read store and product instructions, gate policy, checkout page, shared issuer and private-ledger tests before editing; the store owns buy links and the shared issuer, while the product repo may own the manual email template.
- Build a source handoff only inside the authorized checkout gate. Validate one nonempty ASCII `utm_source` (1–150 alphanumeric/dash/underscore) before adding `client_reference_id=src_<value>` to the Payment Link URL. Stripe allows 200 characters, silently drops invalid references, and sends valid ones to the Checkout Session: https://docs.stripe.com/payment-links/url-parameters. Keep the original buy link when missing or rejected.
- Keep source parsing in the shared issuer against the verified Checkout Session from the pinned link, not a redirect or buyer email. Store an optional validated source field without changing old untagged ledger rows or the read-only fulfilment snapshot status contract.
- Treat purchase source as optional attribution, never payment identity: a baseline-issued row may carry a valid `src_` Checkout reference without a saved source. Preserve the first-issuance source (or absence) through resend, reverify and recipient correction even when the later reference changes, disappears or becomes invalid; keep payment identity, recipient, refund and dispute checks intact.
- Prove an upgrade using a baseline-issuer-produced tagged-session ledger fixture opened with the candidate, plus two-order read-only snapshot tests under source drift. Both deadlines must survive without changed ledger bytes or metadata; never add an unclassified snapshot refusal for optional metadata.
- Join a rendered buy-link fixture to the exact same synthetic Checkout Session ID and issuer outstanding row. Distinguish a local fixture whose ID resembles `cs_live_*` from a real Stripe TEST transaction; never claim live purchase or test-mode API proof unless exercised.
- Run the store Node tests, build/leak check, shared issuer suite and product licensing suite with `TMPDIR` in the active profile's scratch; no live Stripe secrets, signing key, customer email or deploy.
- Consult the live consent owner before recording runtime/phone replies. When EARS-36/FLUME-105's private feedback writer is absent, do not create a parallel queue or treat a reply/email as consent; document the unfulfilled dependency and leave the candidate for independent review.
