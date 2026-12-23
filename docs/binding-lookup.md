# Read a Krebs session binding

`pj binding --json` reads one JSON request from stdin and emits one JSON result. Example:

```json
{"principal":{"agent_id":"example-agent","plane_member_uuid":"00000000-0000-0000-0000-000000000001"},"identity":{"harness":"hermes","native_session_id":"native-session","session_incarnation":"123:456","certified":true},"turn":"current","as_of_binding_rev":1}
```

The caller must supply the exact harness, native session ID and opaque `pid:start time` incarnation certified by ASM; `certified` is the caller's assertion, not a certification performed here. PJ never derives identity from cwd, process state, or a registry. Omit `as_of_binding_rev` for the latest authority view. Turn is a positive integer or `current`. The adapter sends `principal`, assembled `binding_key`, `turn` and optional revision on stdin to `krebs authority binding --json` without a shell. Krebs must be on PATH. It reads at most 64 KiB each of stdout and stderr, has a five-second default deadline, and kills the subprocess group on timeout or cancellation. No authority results are cached.

An authority response is returned with its status and fields intact. A local failure returns `{"status":"unknown","diagnostic":"..."}`; this does not assert an authority unbound state. Diagnostics distinguish missing executable, spawn error, timeout, cancellation, oversized input/output, malformed or invalid response, and upstream exit 1 (`internal_error`), 2 (`bad_request`), 3 (`refused_or_conflict`), 4 (`upstream_unknown`), and other nonzero exits. `unbound`, `pending`, and `unknown` are never inferred from a null ticket; in particular an unresolved explicit conflict can be `unknown`. Bound results require a qualified Plane ticket key, source, binding revision, turn interval and non-null object evidence. A bound revision newer than the requested pin or an interval excluding the requested numeric turn is rejected; `current` has no locally inferred turn.

The reusable `lookupBinding` adapter in `src/binding/lookup.ts` accepts the same request, with optional executable, deadline, environment and `AbortSignal` for embedding and tests. It does not resolve precedence or write to Krebs. `pji-context-cases/2` eligible context is only advisory tier-4 `match` input for the authority's separate intake; ineligible context removes only the default-board candidate. Neither can erase an existing binding or outrank `explicit`, `correction`, `late_repair`, `dispatch`, `claim` or `inherited`. The separate context mapping consumer belongs to PJAN-258.

The focused tests exercise the adapter and shipped CLI against disposable fake executables, not an authority implementation. Fake answers model read-side preservation of V14–V18 and V34, not the producer's ordering or writes. The real Krebs authority CLI is not implemented upstream at this revision; 33GOD-207 owns real end-to-end proof.
