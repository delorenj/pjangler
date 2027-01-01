# Board routing projection

The project registry knows which project claims which Plane board. Its answer also holds checkout
paths, agents, notebook and automation settings, and its address takes writes, all without a token
(it is a loopback service). A consumer that only routes tickets (first: the n8n Bloodbank node,
once it runs in a container, INFR-185) gets the board claims alone, from a separate listener:

- **Contract:** [`contracts/board-routing.schema.json`](../contracts/board-routing.schema.json),
  `pjangler.board-routing.v1`. It is closed: a registry field it does not name never leaves.
- **Source:** `src/project/boardRouting.ts`. The schema is generated from it
  (`node tests/pjan-243-board-routing-regressions.mjs --write`, after `npm run build`).
- **Proof:** `node scripts/run-tests.mjs pjan-243` (disposable registries, made-up tokens).

```bash
pj routing show                                          # print this host's board claims, read-only
PJ_ROUTING_TOKEN_SHA256=<digest> pj routing serve        # GET http://127.0.0.1:8798/v1/board-routing
```

Nothing runs this service today. Starting it, giving a container a way to reach it and issuing its
token are separate decisions. The registry service itself is unchanged: same routes, same clients.

## What a reader gets

One entry in `claims` per project that claims a Plane board, sorted by `project_id`. A project
needs no agent to be listed. Projects on another provider or without a board are left out.

| Field | Meaning |
| --- | --- |
| `project_id` | The canonical project id, which is also the repository name the bus uses. |
| `board_id`, `workspace`, `identifier` | The board. `workspace` and `identifier` are absent when the project does not say. |
| `scope_labels`, `scope_default` | How projects sharing one board divide its tickets: a ticket carrying one of a project's labels is that project's; the one with `scope_default` takes the rest. |
| `state` | `current`, or `last-known` when the project's `.project.json` could not be read just now (moved, deleted, invalid) and the registry still serves what it said last. |

`conflicts` names every board whose claims do not fit together: a missing or repeated label, two
defaults or different workspaces (the same rule `pj` applies when a project joins a board), or
different identifiers for the one board. The claims are still listed. A reader that gets such a ticket should
leave it unrouted and say so, not pick one.

`provenance` names the owner and carries the SHA-256 of the exact registry answer plus the time it
was read, so two answers can be compared.

## Precedence

`precedence` states it in the document itself, so a reader does not have to know it:

- **Project identity and board claims are canonical here.** Another source's claim on a board
  listed here does not count; it may only fill a missing `workspace` or `identifier`.
- **Fleet activation is not stated here.** Which agent answers for a project, and whether commands
  may reach it, is Flume's `flume.hermes-routing.v1`. That document calls its own board claims a
  fallback that yields to this one, so the two never compete.

## Who may read it

A caller sends `Authorization: Bearer <token>`. The service is configured with the token's SHA-256
(`PJ_ROUTING_TOKEN_SHA256`), so it never holds the token. Two digests, comma-separated, are
accepted while a token is being replaced: add the new one, restart, move the readers over, drop the
old one, restart. It does not start with no digest, with more than two, or with anything that is
not a digest. Tokens under 32 characters are refused even when their digest is configured.

A caller without a valid token gets `401 {"ok":false,"code":"unauthorized"}` for every path and
method, and the registry is not asked. Flume's projection works the same way with its own token.
The transport is plain HTTP and the default address is loopback; putting it on any other address
means deciding who else can see that network.

## When it has no answer

The registry is asked for every request (which also makes it re-read the manifests), and the
service keeps no copy:

| Answer | When |
| --- | --- |
| `503 registry-unavailable` | The registry service does not answer within 15 s, redirects, or answers with an error (its PostgreSQL is away, for example). |
| `503 registry-malformed` | Not JSON, another `schema_version`, a project without a status, a claim written as anything but text, or a value outside the contract's shapes (a path or a vault reference in a name or a label). One bad project refuses the whole document: a partial table would route tickets to the wrong place without saying so. |

Keeping the last good answer through an outage is the reader's job, because only the reader knows
how old its copy is. The responses carry a code; the service log adds which project and field,
never a value, a path or a token.
