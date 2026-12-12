---
name: voxxy-speech-events-source-review
description: Use when reviewing speech facts. Verify source-only gates.
---
# Speech-event source review

- Pin the worktree, branch, base and full candidate commit before running checks; recheck HEAD and clean status after verification so another worker cannot silently invalidate the verdict.
- Run core and CLI suites with inherited PYTHONPATH, PYTHONHOME and VIRTUAL_ENV cleared and COLUMNS=200. Use each package's own interpreter: the core environment lacks CLI-only dependencies such as typer and tomli_w. Keep pytest basetemp and independent probes under the active profile's scratch directory; disable pytest cache and bytecode when source must remain read-only.
- Drive all seven public synthesis boundaries through ASGI or registered MCP Client calls, not reconstructed wrappers. Compare statuses, headers and response bytes/data against the specified prior candidate with observation disabled, local capture enabled and a rejecting fake Dapr transport; public definitions alone do not prove behavior unchanged.
- Exercise actual missing-voice resolution, a chained repository exception, vendor 400, transcoding failure and real cache-directory collision. Inspect MCP error results, framework logs/stderr and facts for private sentinels with capture enabled and disabled; suppressing only vendor messages leaves other exception paths exposed.
- Assert omitted MCP voice facts say unknown while the synthesis call still receives the configured default. Assert handled OpenAI missing-voice responses retain their status/envelope and record voice_not_found rather than generic invalid_input.
- Recheck cancellation propagation, one fact across nested helpers and fallback attempts, Dapr CloudEvents content type/full envelope, independent total deadline, and a single pending slot under cancellation-resistant capture. A bounded request wait does not mean an uncooperative capture task has terminated.
- Keep source-stage PASS separate from live completion. A disabled production observer, proposed/unregistered event names and fake transport receipts provide no permission for activation, push, merge, deployment or live synthesis. Require owner contract approval, separate activation authority, archive-matched real success/failure with measured interval and a fresh waybill before a live publishing ticket can close.
