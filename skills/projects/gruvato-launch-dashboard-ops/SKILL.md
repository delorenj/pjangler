---
name: gruvato-launch-dashboard-ops
description: 'Operate Gruvato launch dashboard: verify, render, add items.'
---

# Gruvato Launch Dashboard Operations

The launch dashboard (`agents/hermes/pm/runtime/launch-dashboard.json`) is the single source of truth for every owner step the PM cannot finish without the owner. It is driven by `agents/hermes/pm/.scripts/launch-dashboard.py` and refreshed on every launch-pass `--apply`. In launch mode (`.launch.yaml` `mode: launch`) the dashboard must prove completeness for the finish line.

## Core Commands

Run from the repo root (`/home/delorenj/code/gruvato`):

```bash
# Quick snapshot shown to the PM each pass
python3 agents/hermes/pm/.scripts/launch-dashboard.py --brief

# Validate schema and rules (exit 0 = clean)
python3 agents/hermes/pm/.scripts/launch-dashboard.py --check

# Render the site and JSON (proves publishability)
python3 agents/hermes/pm/.scripts/launch-dashboard.py --render --out /tmp/test-dash

# Apply ops (upsert, check, uncheck, remove, requirement, marketplaces)
# ops is a JSON list or object with `dashboard` key; see launch-pass.py --apply
python3 agents/hermes/pm/.scripts/launch-dashboard.py --ops <ops.json>
```

## Dashboard Item Schema (launch-dashboard/1)

Every item in `data.items` must have:

| Field | Required | Rules |
|-------|----------|-------|
| `id` | yes | unique string |
| `order` | yes | integer, dispatch order |
| `title` | yes | short imperative title |
| `why` | yes | one-sentence rationale |
| `kind` | yes | one of: `account`, `console`, `legal`, `money`, `credential`, `device`, `decision`, `reply`, `publish` |
| `marketplace` | yes | `google_play` or `app_store` (must be in `data.marketplaces`) |
| `steps` | yes | non-empty list of strings; `publish`, `account`, `console`, `legal`, `money`, `credential` kinds need **≥2 steps**; first step of these kinds must contain a full `https://` URL |
| `done_when` | yes | agent-verifiable end state (not "owner says") |
| `recommend` | yes | concrete recommendation for the owner |
| `default` | conditional | required for kinds in `DEFAULT_KINDS` (`account`, `console`, `legal`, `money`, `credential`, `device`, `decision`); `null` for `publish`, `reply` |
| `refs` | no | array of ticket refs or catalog requirement ids |
| `artifacts` | no | array of `{label, url}` for evidence links |
| `after` | no | array of item ids this item follows |
| `covers` | no | array of catalog requirement ids this item satisfies |
| `status` | no | `open` or `done` (set by `check`/`uncheck` ops) |
| `evidence` | no | string, set when checked |
| `verified_at` | no | ISO timestamp, set when checked |

## Common Verification Workflow (for a dispatched ticket)

1. **Read the live ticket** (`px show GRUV-XXX --json`) and extract the enumerated acceptance criteria.
2. **Check current dashboard state** with `--brief` to see open items and gaps.
3. **Verify each AC** against the live dashboard JSON:
   - AC1 (exists): item with correct `kind` and `marketplace` is present
   - AC2 (steps): `steps` length ≥2 (for `publish` kind), first step has `https://` URL
   - AC3 (done_when): describes agent-verifiable end state
   - AC4 (recommend): non-empty string
   - AC5 (refs): includes required catalog ids and gating ticket refs
   - AC6 (validator): `--check` exits 0, no "missing publish step" gap for the marketplace
   - AC7 (render): `--render --out /tmp/test` exits 0, produces `index.html` + `dashboard.json`
4. **If item missing or fails ACs**: create an ops payload with `upsert` and apply via `--ops` (or via launch-pass `--apply`).
5. **Re-run `--check` and `--render`** to prove the fix.
6. **Comment evidence** on the ticket (`px comment GRUV-XXX -m "..."`) citing each AC and the command results.
7. **Close the ticket** (`px close GRUV-XXX -m "<one-line evidence>"`) — no review step required for dashboard wiring work.

## Pitfalls

- **Never hand-edit `launch-dashboard.json` directly.** All mutations go through `--ops` (or the launch pass's `--apply`). The file is rewritten on every render.
- **`kind: publish` items require `marketplace` and ≥2 steps.** The validator rejects items without both.
- **First step of `publish`, `account`, `console`, `legal`, `money`, `credential` must be a full HTTPS URL.** Relative paths, `play.google.com` without scheme, or `console` alone fail.
- **`done_when` must be agent-verifiable.** "Owner approves", "Jarad confirms", or "we are done" are not agent-verifiable. Use "Play Console shows production status and app is publicly available" or "Data safety section shows completed in Play Console API".
- **`default` is required for non-publish/reply kinds.** Omitting it for `console` or `legal` makes `--check` fail.
- **Gaps in `--brief` output are work, not decoration.** Every `waiting`, `publish`, `item`, `catalog`, `marketplace`, `board`, `unreadable` gap must be closed by adding a step, filing a ticket in the launch epic, or recording evidence with a `requirement` op.
- **Run from repo root.** The script resolves paths relative to the repo; running from `.scripts/` or `runtime/` breaks the catalog and data file resolution.
- **Catalog is read-only template.** `agents/hermes/pm/.scripts/lib/launch-marketplaces.json` defines requirement ids (`gp.production-release`, `gp.data-safety`, etc.). Do not edit it; reference its ids in `refs` and `covers`.
- **Dashboard ops are idempotent.** `upsert` on an existing `id` replaces the item; `check`/`uncheck` toggle `status` and set `evidence`/`verified_at`; `remove` deletes.

## Example Ops Payload (add a publish item)

```json
[
  {
    "op": "upsert",
    "item": {
      "id": "play-publish",
      "order": 150,
      "title": "Submit/publish the final Android build to Google Play production",
      "why": "Complete the consumer launch marketplace workflow for production availability",
      "kind": "publish",
      "marketplace": "google_play",
      "steps": [
        "Go to https://play.google.com/console and select the Gruvato app",
        "Review final build artifacts and metadata",
        "Submit to Google Play production track",
        "Monitor launch status and availability",
        "Record submission receipt and public launch time"
      ],
      "reply": "Play production submission completed and app live",
      "done_when": "Play Console shows production status and app is publicly available",
      "recommend": "Submit after all legal gates pass and critical bugs are fixed",
      "default": null,
      "refs": ["gp.production-release", "GRUV-160", "GRUV-159", "GRUV-224"],
      "artifacts": [{"label": "Play Console production status", "url": "https://play.google.com/console"}],
      "after": [],
      "covers": ["gp.production-release"]
    }
  }
]
```

Apply with:
```bash
python3 agents/hermes/pm/.scripts/launch-dashboard.py --ops /path/to/ops.json
```

## Evidence Comment Template

When handing back, comment with:
```
All ACs verified against live dashboard state:
- AC1: item id='play-publish', kind='publish', marketplace='google_play' present
- AC2: N steps, step 1 names https://play.google.com/console
- AC3: done_when = '...'
- AC4: recommend = '...'
- AC5: refs = ['gp.production-release', 'GRUV-160', ...]
- AC6: launch-dashboard.py --check exits 0, 0 problems
- AC7: launch-dashboard.py --render exits 0, N open items rendered, gaps: [list kinds]
```

Then close with `px close GRUV-XXX -m "Publish item already in dashboard; all ACs pass. No code changes needed."`
