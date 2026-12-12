---
name: hermes-delivery-hook-draft-review
description: Use when drafting ack hooks. Verify actual send evidence.
---

# Review Hermes delivery-acknowledgement proposals

- Inspect the live tracked source revision and checked upstream revision separately; a fork's API is not proof of upstream support. Cite immutable, reachable source links and record the review date.
- Trace send-result construction before treating success as acknowledgement. Telegram `unconfirmed_media_result` can return `success=True` with an ambiguous flag after a lost acknowledgement; a deferred uploader may then log delivered. Require positive adapter acknowledgement evidence, not the success boolean or log alone.
- Model identity after adapter chunking and transformation. Recovery can prepend a marker and rechunk a partially delivered response; do not identify equivalent retry items by position, attachment index, text or time. Allow unknown lineage and forbid logical-item deduplication when correspondence is unproven.
- Distinguish exact submitted bytes from source files and platform-retained bytes. Voice conversion and deferred-upload copies can be deleted before observers run; propose capability-aware bounded owned handoff or explicit unavailable payloads, not an unbounded callback on transient paths.
- Separate model completion, streaming, internal turn-cleanup callbacks, platform acknowledgement, device playback and human hearing. None alone proves the next boundary.
- Independently re-review the final document hash after semantic fixes. Check all acceptance criteria, citations and Markdown structure; source-range existence alone does not prove the claim inside the range.
- Keep draft landing authority separate from upstream filing authority. A reviewed issue draft does not implement the hook or satisfy a supported-seam release gate.
