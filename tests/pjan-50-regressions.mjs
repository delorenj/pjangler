import "./helpers/hermetic-suite.mjs";
// PJAN-50 — cancellation must remain distinct from completion, and Plane issue
// hydration must expose comments and attachments across API response variants.
//
// The adapters are canonical in Krebs (`krebs/adapters/tp/`); this suite reads
// and runs the same copy `provisionTicketProviderBoard` resolves.
//
// Fully hermetic: every adapter call uses a staged adapter tree and a recording
// curl stub. No request can reach a live Plane board.
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { hermeticEnv } from "./helpers/hermetic-env.mjs";
import { findTpAdapters, tpAdaptersFailure } from "./helpers/tp-adapters.mjs";

const root = resolve(import.meta.dirname, "..");
const cleanup = [];
const BOARD = "board-pjan-50";
const WORKSPACE = "fixture-workspace";
const ISSUE = "issue-pjan-50";
const KEY = "fixture-plane-key";
const BASE = `https://plane.delo.sh/api/v1/workspaces/${WORKSPACE}`;

function tempDir(label) {
  const path = mkdtempSync(join(tmpdir(), `pjan-50-${label}-`));
  cleanup.push(path);
  return path;
}

/**
 * The canonical adapter directory, resolved by the shared helper in
 * tests/helpers/tp-adapters.mjs (PJAN-198). The resolution contract — env
 * override first, then the checkout walk-up, never the scratch-home fallback —
 * is documented there and exercised by tests/pjan-23-regressions.mjs §9.
 */
const { found: ADAPTERS, candidates: ADAPTER_CANDIDATES } = findTpAdapters({ startDir: root });
assert.ok(ADAPTERS, tpAdaptersFailure(ADAPTER_CANDIDATES));

/**
 * Adapters resolve their board binding from the nearest .project.json ABOVE
 * their own directory, so every run gets a throwaway `.tp/adapters/` tree whose
 * manifest carries exactly this suite's fixture binding.
 */
function stagePlane() {
  const dir = tempDir("stage");
  const adapter = join(dir, ".tp", "adapters", "plane.sh");
  mkdirSync(dirname(adapter), { recursive: true });
  writeFileSync(adapter, readFileSync(join(ADAPTERS, "plane.sh"), "utf8"));
  chmodSync(adapter, 0o755);
  writeFileSync(
    join(dir, ".project.json"),
    `${JSON.stringify({ ticket_provider: { type: "plane", workspace: WORKSPACE, board_id: BOARD } }, null, 2)}\n`,
  );
  return adapter;
}

function makeCurlStub() {
  const bin = tempDir("bin");
  const stub = join(bin, "curl");
  writeFileSync(
    stub,
    `#!/usr/bin/env python3
import json, os, sys

args=sys.argv[1:]
method="GET"; url=""; body=""; headers=[]; outfile=""; headerfile=""; writeout=""
i=0
while i < len(args):
    arg=args[i]
    if arg == "-X": method=args[i+1]; i += 2
    elif arg == "-H": headers.append(args[i+1]); i += 2
    elif arg == "-d": body=args[i+1]; i += 2
    elif arg == "-o": outfile=args[i+1]; i += 2
    elif arg == "-D": headerfile=args[i+1]; i += 2
    elif arg == "-w": writeout=args[i+1]; i += 2
    elif arg.startswith("-"): i += 1
    else: url=arg; i += 1

with open(os.environ["PJAN50_LOG"], "a") as fh:
    fh.write(json.dumps({"method":method,"url":url,"body":body,"headers":headers}) + "\\n")

for row in json.load(open(os.environ["PJAN50_RESPONSES"])):
    if row["method"] == method and row["url"] == url:
        if outfile:
            with open(outfile, "w") as fh: fh.write(row["body"])
        else:
            sys.stdout.write(row["body"])
        if headerfile:
            with open(headerfile, "w") as fh: fh.write("HTTP/1.1 200 OK\\r\\n")
        if writeout:
            sys.stdout.write(writeout.replace("%{http_code}", "200"))
        sys.exit(0)
sys.stderr.write("no fixture for %s %s\\n" % (method,url))
sys.exit(22)
`,
  );
  chmodSync(stub, 0o755);
  return bin;
}

const curlBin = makeCurlStub();

function response(method, path, body) {
  return { method, url: `${BASE}/${path}`, body: JSON.stringify(body) };
}

function runPlane(args, responses) {
  const adapter = stagePlane();
  const log = join(tempDir("log"), "requests.jsonl");
  const fixture = join(tempDir("responses"), "responses.json");
  const home = tempDir("home");
  writeFileSync(fixture, JSON.stringify(responses));
  const result = spawnSync("sh", [adapter, ...args], {
    cwd: root,
    encoding: "utf8",
    env: hermeticEnv({
      PATH: `${curlBin}:/usr/bin:/bin`,
      HOME: home,
      HERMES_FLEET_ENV: join(home, "missing-fleet.env"),
      PLANE_API_KEY: KEY,
      PJAN50_LOG: log,
      PJAN50_RESPONSES: fixture,
    }),
  });
  const requests = existsSync(log)
    ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line))
    : [];
  return { ...result, requests };
}

const states = [
  { id: "state-done", name: "Done", group: "completed" },
  { id: "state-rejected", name: "Rejected", group: "cancelled" },
  { id: "state-cancelled", name: "Cancelled", group: "cancelled" },
];
const issue = {
  id: ISSUE,
  sequence_id: 50,
  name: "Plane hydration",
  description_html: "<p>Inspect <strong>attachments</strong> first.</p>",
  state: "state-cancelled",
  // get_issue resolves the issue's label IDs against the project label
  // catalog it fetches alongside the states map (Krebs bd4bb40).
  labels: ["label-scope-pm"],
};
const labelsCatalog = [{ id: "label-scope-pm", name: "scope:pm" }];
const comments = [
  { id: "comment-1", comment_html: "<p>List response</p>" },
  { id: "comment-2", comment_html: "<p>Second note</p>" },
];
const attachments = [
  {
    id: "attachment-1",
    attributes: { name: "demo.mov", type: "video/quicktime", size: 12345 },
    asset: "workspace/uuid-demo.mov",
    asset_url: "/api/assets/v2/demo.mov",
    created_at: "2026-08-04T10:00:00Z",
    updated_at: "2026-08-04T10:01:00Z",
    is_uploaded: true,
  },
];

try {
  // `cancelled` is a first-class normalized state on supported providers.
  assert.match(
    readFileSync(join(ADAPTERS, "trello.sh"), "utf8"),
    /cancelled\).*Cancelled/,
    "Trello must map normalized cancelled to a concrete list",
  );

  // Plane cancellation selects the concrete state named Cancelled. It must not
  // pick an arbitrary cancelled-group state and must never fall through to Done.
  {
    const responses = [
      response("GET", `projects/${BOARD}/states/`, { results: states }),
      response("PATCH", `projects/${BOARD}/issues/${ISSUE}/`, { sequence_id: 50 }),
      response("GET", `projects/${BOARD}/issues/${ISSUE}/`, issue),
    ];
    const run = runPlane(["transition", ISSUE, "cancelled"], responses);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout.trim(), "ok 50");
    assert.equal(run.requests.length, 3);
    assert.deepEqual(JSON.parse(run.requests[1].body), { state: "state-cancelled" });
    assert.notEqual(JSON.parse(run.requests[1].body).state, "state-done");
  }

  const issueResponses = (commentBody, attachmentBody) => [
    // State collections may also be bare lists; exercise that response shape.
    response("GET", `projects/${BOARD}/states/`, states),
    // get_issue fetches the label catalog unconditionally (no failure
    // fallback, unlike comments/attachments), so every success case needs it.
    response("GET", `projects/${BOARD}/labels/`, { results: labelsCatalog }),
    response("GET", `projects/${BOARD}/issues/${ISSUE}/`, issue),
    response("GET", `projects/${BOARD}/issues/${ISSUE}/comments/`, commentBody),
    response("GET", `projects/${BOARD}/issues/${ISSUE}/issue-attachments/`, attachmentBody),
  ];

  // Plane currently returns bare arrays for some collection endpoints.
  {
    const run = runPlane(["get_issue", ISSUE], issueResponses(comments, attachments));
    assert.equal(run.status, 0, run.stderr);
    const hydrated = JSON.parse(run.stdout);
    assert.equal(hydrated.state, "Cancelled");
    assert.equal(hydrated.state_type, "cancelled");
    assert.deepEqual(hydrated.labels, ["scope:pm"], "get_issue must resolve label IDs against the project catalog");
    assert.deepEqual(hydrated.comments.map(({ id, body }) => ({ id, body })), [
      { id: "comment-1", body: "List response" },
      { id: "comment-2", body: "Second note" },
    ]);
    assert.deepEqual(hydrated.attachments, [
      {
        id: "attachment-1",
        name: "demo.mov",
        type: "video/quicktime",
        size: 12345,
        asset: "workspace/uuid-demo.mov",
        url: "/api/assets/v2/demo.mov",
        created_at: "2026-08-04T10:00:00Z",
        updated_at: "2026-08-04T10:01:00Z",
        is_uploaded: true,
      },
    ]);
    assert.ok(
      run.requests.some(
        (entry) => entry.url === `${BASE}/projects/${BOARD}/issues/${ISSUE}/issue-attachments/`,
      ),
      "get_issue must hydrate Plane attachment metadata",
    );
  }

  // Older/self-hosted Plane versions may paginate both collections.
  {
    const run = runPlane(
      ["get_issue", ISSUE],
      issueResponses({ results: comments, next_page_results: false }, { results: attachments, next_page_results: false }),
    );
    assert.equal(run.status, 0, run.stderr);
    const hydrated = JSON.parse(run.stdout);
    assert.equal(hydrated.comments.length, 2);
    assert.equal(hydrated.attachments.length, 1);
  }

  // Attachment hydration is additive: an unavailable optional endpoint must
  // leave the core issue readable with an explicit empty attachment list.
  // Only the attachments fixture is dropped — comments and labels carry their
  // own availability contract (tolerated and required, respectively).
  {
    const withoutAttachmentFixture = issueResponses({ results: comments }, []).filter(
      ({ url }) => !url.endsWith("issue-attachments/"),
    );
    const run = runPlane(["get_issue", ISSUE], withoutAttachmentFixture);
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(JSON.parse(run.stdout).attachments, []);
  }

  // PJAN-172: `pj init` applies the standard schema (and adopts the default
  // state) ONLY to a board the adapter says it just created. `created` is the
  // whole safety basis for that, so its meaning is pinned on the canonical
  // adapter: true only when this call's POST ran, false when it linked an
  // existing board by name or identifier.
  //
  // The field lives in Krebs (pjangler only reads it). An adapter that predates
  // it prints no `created`, which pjangler reads as "cannot tell" and never
  // touches a schema, so that is a loud notice here and not a failure; once the
  // field exists, its semantics are enforced.
  {
    const listUrl = "projects/?per_page=200";
    const created = { id: "board-new", identifier: "NEWB" };
    const existing = [{ id: "board-old", name: "pjan-172-repo", identifier: "OLD" }];
    const createArgs = ["create_board", "pjan-172-repo", "NEWB", "fixture"];

    const fresh = runPlane(createArgs, [
      response("GET", listUrl, { results: [] }),
      response("POST", "projects/", created),
    ]);
    assert.equal(fresh.status, 0, fresh.stderr);
    assert.equal(fresh.requests.filter((entry) => entry.method === "POST").length, 1, "a new board is one POST");
    const freshOut = JSON.parse(fresh.stdout);
    assert.equal(freshOut.board_id, "board-new");

    const linked = runPlane(createArgs, [response("GET", listUrl, { results: existing }), response("GET", "projects/board-old/", existing[0])]);
    assert.equal(linked.status, 0, linked.stderr);
    assert.equal(linked.requests.filter((entry) => entry.method === "POST").length, 0, "an existing board is never POSTed");
    const linkedOut = JSON.parse(linked.stdout);
    assert.equal(linkedOut.board_id, "board-old");

    if ("created" in freshOut || "created" in linkedOut) {
      assert.equal(freshOut.created, true, "create_board must say created:true after its POST");
      assert.equal(linkedOut.created, false, "create_board must say created:false when it linked an existing board");
    } else {
      console.log("  NOTICE PJAN-172: the Krebs plane.sh create_board does not print `created` yet; new boards will not get the init-time schema until it does (patch: PJAN-172 Krebs hunk)");
    }
  }

  console.log("PJAN-50 regressions: passed");
} finally {
  for (const path of cleanup.reverse()) rmSync(path, { recursive: true, force: true });
}
