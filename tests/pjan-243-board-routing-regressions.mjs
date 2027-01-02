import "./helpers/hermetic-suite.mjs";
// PJAN-243: the board claims of the project registry, and nothing else of it, for a reader in a container.
// Everything runs against disposable registries on loopback and made-up tokens; no live registry, database, credential
// or fixed port is touched. `--write` rewrites contracts/board-routing.schema.json from the shape in the source.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test, { after } from "node:test";
import { pathToFileURL } from "node:url";
import { bundleSrc } from "./helpers/bundle-src.mjs";
import { hermeticEnv } from "./helpers/hermetic-env.mjs";

const root = resolve(import.meta.dirname, "..");
const cli = join(root, "dist", "index.js");
const buildDir = mkdtempSync(join(root, ".board-routing-build-"));
const dir = mkdtempSync(join(tmpdir(), "pjan-243-"));
process.on("exit", () => { for (const path of [buildDir, dir]) rmSync(path, { recursive: true, force: true }); });
const load = async (name) => {
  const outfile = join(buildDir, `${name}.mjs`);
  bundleSrc({ entryPoints: [join(root, "src", "project", `${name}.ts`)], outfile });
  return import(pathToFileURL(outfile).href);
};
const { boardRoutingJsonSchema } = await load("boardRouting");
const { createRegistryService } = await load("registryService");

const sha = (value) => createHash("sha256").update(value).digest("hex");
// Every private-looking value carries this word, so one search proves none of them left the registry.
const SECRET = "must-not-leave";
const ALPHA = "11111111-1111-4111-8111-111111111111", SHARED = "22222222-2222-4222-8222-222222222222", CLASH = "33333333-3333-4333-8333-333333333333";
const plane = (board_id, extra = {}) => ({ type: "plane", state: "linked", workspace: "acme", identifier: "KEY", board_id, board_url: `https://${SECRET}.test/board`, ...extra });
const project = (id, ticket_provider, extra = {}) => ({
  project_id: id, slug: id, name: `${SECRET} name`, description: SECRET, repo_path: `/home/${SECRET}/${id}`, domains: [SECRET], source_artifacts: [SECRET],
  agents: { pm: { key_ref: `op://${SECRET}/key`, role_dir: `/home/${SECRET}/agents` } }, notebook: { notebook_id: SECRET }, automation: { url: SECRET },
  ...(ticket_provider === undefined ? {} : { ticket_provider }), ...extra,
});
const answer = (projects, { stale = {}, ...rest } = {}) => ({
  schema_version: 1, notebook: { base_url: `http://${SECRET}.test` }, projects: Object.fromEntries(projects.map((row) => [row.project_id, row])),
  domains: { midi: { project_id: "midi", repo_path: `/home/${SECRET}/midi`, ticket_provider: plane("domain-board") } },
  __registry_hashes: {}, __registry_baseline: { [SECRET]: {} },
  __registry_status: Object.fromEntries(projects.map(({ project_id: id }) => [id, { status: stale[id] ?? "ok", error: stale[id] ? `ENOENT /home/${SECRET}/${id}` : null, manifest_path: `/home/${SECRET}/${id}/.project.json` }])),
  ...rest,
});
const fixture = () => answer([
  project("zeta", plane("zeta-board", { workspace: undefined, identifier: null })),
  project("alpha", plane(ALPHA, { identifier: "ALPHA" })),
  // Enrolled, claims a board, has no agent: the Hermes registry has never heard of it.
  project("agentless", plane("agentless-board", { type: undefined }), { agents: {} }),
  project("game", plane(SHARED, { scope_label: " Repo:Game ", scope_default: true })),
  project("forge", plane(SHARED, { scope_label: "repo:forge" })),
  project("first", plane(CLASH)),
  project("second", plane(CLASH, { identifier: "TWO" })),
  project("gone", plane("gone-board")),
  project("legacy", { type: "Plane", project_id: "legacy-board", scope_labels: ["repo:b", "area/ui", "REPO:B"] }),
  // None of these claims a Plane board.
  project("cards", { type: "trello", board_id: "trello-board" }),
  project("none", { type: "none", state: "skipped" }),
  project("unlinked", plane("")),
  project("silent", undefined),
], { stale: { gone: "missing" } });
const claim = (project_id, board_id, extra = {}) => ({ project_id, board_id, workspace: "acme", identifier: "KEY", scope_labels: [], scope_default: false, state: "current", ...extra });

/** A registry that answers whatever a test tells it to, and counts what it is asked. */
const upstream = { status: 200, body: "", asked: [] };
const say = (value) => { upstream.status = 200; upstream.body = typeof value === "string" ? value : JSON.stringify(value); };
const registry = createServer((request, response) => {
  upstream.asked.push(`${request.method} ${request.url}`);
  response.writeHead(upstream.status, { "content-type": "application/json", ...(upstream.status === 302 ? { location: `http://${SECRET}.test/` } : {}) });
  response.end(upstream.body);
});
const listen = async (port = 0) => { registry.listen(port, "127.0.0.1"); await once(registry, "listening"); return registry.address().port; };
const close = async () => { registry.closeAllConnections(); registry.close(); await once(registry, "close"); };
const port = await listen(), REGISTRY = `http://127.0.0.1:${port}`;
after(() => registry.close());

/** Run the CLI to its end. Never spawnSync: the registry it asks lives in this process. */
async function pj(args, env = {}) {
  const child = spawn(process.execPath, [cli, ...args], { env: hermeticEnv(env), stdio: ["ignore", "pipe", "pipe"], timeout: 20_000 });
  let stdout = "", stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const [status] = await once(child, "close");
  return { status, stdout, stderr };
}
const show = (location = REGISTRY) => pj(["routing", "show", "--registry", location]);

test("the committed contract is the shape the source enforces, closed at every level", async () => {
  const path = join(root, "contracts", "board-routing.schema.json");
  const schema = await boardRoutingJsonSchema();
  if (process.argv.includes("--write")) writeFileSync(path, `${JSON.stringify(schema, null, 2)}\n`);
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), schema, "run: node tests/pjan-243-board-routing-regressions.mjs --write");
  (function closed(node, at) {
    if (node?.type === "object") assert.equal(node.additionalProperties, false, `${at} lets unnamed fields through`);
    if (node && typeof node === "object") for (const [key, value] of Object.entries(node)) closed(value, `${at}.${key}`);
  })(schema, "contract");
});

test("the projection holds every project's board claim and none of the registry's other fields", async () => {
  say(fixture());
  upstream.asked = [];
  const out = await show();
  assert.equal(out.status, 0, out.stderr);
  assert.ok(!out.stdout.includes(SECRET), "a field outside the contract left the registry");
  assert.ok(!/\/home\/|op:\/\//.test(out.stdout));
  assert.deepEqual(upstream.asked, ["GET /v1/registry"], "the projection only ever reads");
  const { claims, conflicts, provenance, ...head } = JSON.parse(out.stdout);
  assert.deepEqual(head, {
    contract: "pjangler.board-routing.v1",
    precedence: { project_identity: "canonical", board_claims: "canonical", fleet_activation: "not-stated" },
  });
  assert.equal(provenance.source_sha256, sha(JSON.stringify(fixture())));
  assert.deepEqual([provenance.owner, provenance.source, provenance.source_schema_version], ["pjangler", "pjangler-project-registry", 1]);
  assert.ok(Math.abs(Date.parse(provenance.read_at) - Date.now()) < 60_000);
  assert.deepEqual(claims, [
    claim("agentless", "agentless-board"),
    claim("alpha", ALPHA, { identifier: "ALPHA" }),
    claim("first", CLASH),
    claim("forge", SHARED, { scope_labels: ["repo:forge"] }),
    claim("game", SHARED, { scope_labels: ["repo:game"], scope_default: true }),
    claim("gone", "gone-board", { state: "last-known" }),
    { project_id: "legacy", board_id: "legacy-board", scope_labels: ["area/ui", "repo:b"], scope_default: false, state: "current" },
    claim("second", CLASH, { identifier: "TWO" }),
    { project_id: "zeta", board_id: "zeta-board", scope_labels: [], scope_default: false, state: "current" },
  ]);
  // The two that share a board on purpose say who takes what. The other two do not, and the document says so.
  assert.deepEqual(conflicts, [{ board_id: CLASH, project_ids: ["first", "second"], reason: "each participant needs a nonempty scope_label" }]);
});

test("claims on one board that do not fit together are all listed, and named as a conflict", async () => {
  const cases = {
    "duplicate scope_label: repo:a": [{ scope_label: "repo:a" }, { scope_label: "Repo:A" }],
    "multiple scope_default participants": [{ scope_label: "repo:a", scope_default: true }, { scope_label: "repo:b", scope_default: true }],
    "different provider, workspace or board": [{ scope_label: "repo:a" }, { scope_label: "repo:b", workspace: "other" }],
    "different identifiers": [{ scope_label: "repo:a" }, { scope_label: "repo:b", identifier: "TWO" }],
    "duplicate scope_label: area/ui": [{ scope_labels: ["repo:a", "area/ui"] }, { scope_labels: ["Area/UI", "repo:b"] }],
  };
  for (const [reason, [one, two]] of Object.entries(cases)) {
    say(answer([project("one", plane(SHARED, one)), project("two", plane(SHARED, two))]));
    const { claims, conflicts } = JSON.parse((await show()).stdout);
    assert.deepEqual(claims.map(({ project_id }) => project_id), ["one", "two"], reason);
    assert.deepEqual(conflicts, [{ board_id: SHARED, project_ids: ["one", "two"], reason }]);
  }
  for (const [one, two] of [
    [{ scope_label: "repo:a" }, { scope_label: "repo:b", scope_default: true }],
    [{ scope_labels: ["repo:a", "area/ui"], scope_default: true }, { scope_labels: ["repo:b"] }],
    [{ scope_label: "repo:a", identifier: undefined }, { scope_label: "repo:b", identifier: "key" }],
  ]) {
    say(answer([project("one", plane(SHARED, one)), project("two", plane(SHARED, two))]));
    assert.deepEqual(JSON.parse((await show()).stdout).conflicts, [], JSON.stringify([one, two]));
  }
});

const one = (provider, extra) => answer([project("alpha", provider, extra)]);
const broken = {
  "not JSON": `{"projects": ${SECRET}`,
  "an empty answer": "",
  "a list": [SECRET],
  "another schema version": { ...fixture(), schema_version: 2 },
  "no projects": { ...fixture(), projects: undefined },
  "a list of projects": { ...fixture(), projects: [SECRET] },
  "no statuses": { ...fixture(), __registry_status: undefined },
  "a project without a status": { ...fixture(), __registry_status: {} },
  "a project id that is no slug": answer([project(`${SECRET} X`, plane(ALPHA))]),
  "a record that is no mapping": { ...one(plane(ALPHA)), projects: { alpha: SECRET } },
  "a record of another project": { ...one(plane(ALPHA)), projects: { alpha: project(SECRET, plane(ALPHA)) } },
  "a provider that is no mapping": one([SECRET]),
  ...Object.fromEntries(Object.entries({
    "a provider type that is no text": { type: [SECRET] },
    "a board id that is no text": { board_id: [SECRET] },
    "a path where the board belongs": { board_id: `/home/${SECRET}` },
    "a vault reference where the workspace belongs": { workspace: `op://${SECRET}/x` },
    "an address where the identifier belongs": { identifier: `a@${SECRET}.test` },
    "a vault reference as a scope label": { scope_label: `op://${SECRET}/x` },
    "a Windows path as a scope label": { scope_label: `C:\\Users\\${SECRET}` },
    "a path inside a scope label": { scope_label: `see /home/${SECRET}` },
    "a home path inside a scope label": { scope_label: `dir=~/${SECRET}` },
    "a scope label that is no text": { scope_label: [7] },
    "a default that is no boolean": { scope_default: SECRET },
  }).map(([what, extra]) => [what, one(plane(ALPHA, extra))])),
};

test("a registry it cannot read whole gives no projection, and the refusal repeats none of it", async () => {
  for (const [what, value] of Object.entries(broken)) {
    say(value);
    const out = await show();
    assert.equal(out.status, 1, what);
    assert.equal(out.stdout, "", what);
    assert.ok(out.stderr.trim() && !out.stderr.includes(SECRET) && !/\n\s+at /.test(out.stderr), `${what}: ${out.stderr}`);
  }
  const file = await show(join(dir, `${SECRET}.yaml`));
  assert.equal(file.status, 1);
  assert.match(file.stderr, /not a file/);
  assert.ok(!file.stderr.includes(dir), "the refusal names a host path");
});

const token = randomBytes(32).toString("hex"), next = randomBytes(32).toString("hex"), short = "x".repeat(31);
async function serve(digests, run, location = REGISTRY) {
  const child = spawn(process.execPath, [cli, "routing", "serve", "--registry", location, "--port", "0"], { env: hermeticEnv({ PJ_ROUTING_TOKEN_SHA256: digests }), stdio: ["ignore", "pipe", "pipe"] });
  let log = "", out = "";
  child.stderr.on("data", (chunk) => { log += chunk; });
  try {
    await new Promise((done, fail) => {
      child.stdout.on("data", (chunk) => { out += chunk; if (out.includes("\n")) done(); });
      child.once("exit", (code) => fail(new Error(`the service left with ${code}: ${log}`)));
    });
    await run(JSON.parse(out).url, () => log, child);
  } finally { child.kill("SIGKILL"); }
}
const get = async (url, bearer, init = {}) => {
  const response = await fetch(url, { ...init, headers: bearer === undefined ? {} : { authorization: bearer } });
  return { status: response.status, body: await response.json(), headers: response.headers };
};

test("only a caller with the token reads it, and a caller without one learns nothing else", async () => {
  say(fixture());
  await serve([sha(token), sha(next)].join(","), async (url, log) => {
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/v1\/board-routing$/);
    for (const bearer of [`Bearer ${token}`, `bearer ${next}`]) {
      const ok = await get(url, bearer);
      assert.equal(ok.status, 200);
      assert.equal(ok.headers.get("cache-control"), "no-store");
      assert.equal(ok.body.claims.length, 9);
      assert.ok(!JSON.stringify(ok.body).includes(SECRET));
    }
    upstream.asked = [];
    const denied = [undefined, "", "Bearer", "Bearer ", `Bearer ${"0".repeat(64)}`, `Bearer ${sha(token)}`, token, `Basic ${token}`, `Bearer ${token} `.repeat(2), `Bearer ${token}x`];
    for (const bearer of denied) {
      for (const [target, method] of [[url, "GET"], [new URL("/elsewhere", url), "GET"], [url, "POST"]]) {
        const no = await get(target, bearer, { method });
        assert.deepEqual([no.status, no.body, no.headers.get("www-authenticate")], [401, { ok: false, code: "unauthorized" }, "Bearer"], `${bearer?.slice(0, 7)} ${method}`);
      }
    }
    // The token in the address is not a credential, and nothing of the registry itself is reachable through here.
    assert.equal((await get(`${url}?token=${token}`)).status, 401);
    for (const path of ["/v1/registry", "/v1/index", "/health"]) assert.equal((await get(new URL(path, url), `Bearer ${token}`)).status, 404, path);
    for (const method of ["POST", "PUT", "DELETE"]) assert.equal((await get(url, `Bearer ${token}`, { method })).status, 405, method);
    const odd = await new Promise((done, fail) => httpRequest({ host: "127.0.0.1", port: new URL(url).port, path: "//[", headers: { authorization: `Bearer ${token}` } }, (response) => { response.resume(); done(response.statusCode); }).on("error", fail).end());
    assert.equal(odd, 404, "a request target that is no address gets an answer, not a crash");
    assert.deepEqual(upstream.asked, [], "a refused caller makes the registry do work");
    assert.equal(log(), "");
  });
  // A token too short to be a secret stays useless even when someone configured its digest.
  await serve(sha(short), async (url) => { assert.equal((await get(url, `Bearer ${short}`)).status, 401); });
});

test("a registry that breaks or goes away is refused, never answered from memory, and comes back by itself", async () => {
  say(fixture());
  await serve(sha(token), async (url, log, child) => {
    const ask = () => get(url, `Bearer ${token}`);
    const first = await ask();
    for (const [what, value] of Object.entries(broken)) {
      say(value);
      const down = await ask();
      assert.deepEqual([down.status, down.body], [503, { ok: false, code: "registry-malformed" }], what);
    }
    for (const status of [302, 404, 500, 503]) {
      // What the registry says when PostgreSQL is away: an error text that may hold paths.
      Object.assign(upstream, { status, body: JSON.stringify({ error: `/home/${SECRET}/.project.json`, code: "registry_unavailable" }) });
      const down = await ask();
      assert.deepEqual([down.status, down.body], [503, { ok: false, code: "registry-unavailable" }], `HTTP ${status}`);
    }
    await close();
    const gone = await ask();
    assert.deepEqual([gone.status, gone.body], [503, { ok: false, code: "registry-unavailable" }]);
    assert.match(log(), /gave no answer \(ECONNREFUSED\)/);
    await listen(port);
    say(answer([project("alpha", plane(ALPHA))]));
    const back = await ask();
    assert.deepEqual([back.status, back.body.claims.length], [200, 1], "an edited claim is visible at once");
    assert.notEqual(back.body.provenance.source_sha256, first.body.provenance.source_sha256);
    assert.ok(!log().includes(SECRET) && !log().includes(token), "the log repeats a value");
    child.kill("SIGTERM");
    assert.deepEqual(await once(child, "exit"), [0, null]);
  });
});

test("the service does not start without a usable digest or without a registry service to ask", async () => {
  const start = (digests, location = REGISTRY) => pj(["routing", "serve", "--registry", location, "--port", "0"], digests === undefined ? {} : { PJ_ROUTING_TOKEN_SHA256: digests });
  for (const [digests, says] of [[undefined, /is not set/], [" , ", /is not set/], [token.slice(0, 63), /not a lowercase SHA-256/], [sha(token).toUpperCase(), /not a lowercase SHA-256/], [[1, 2, 3].map((n) => sha(String(n))).join(","), /more than two/]]) {
    const out = await start(digests);
    assert.deepEqual([out.status, out.stdout], [1, ""]);
    assert.match(out.stderr, says);
    assert.ok(!digests?.trim().replace(",", "") || !out.stderr.includes(digests), "the refusal repeats what was configured");
  }
  assert.match((await start(sha(token), join(dir, "registry.yaml"))).stderr, /not a file/);
});

/** The two tables the real registry service keeps, in memory, so its real answer can be projected without a database. */
function memoryPool(rows) {
  const pool = new EventEmitter();
  const query = async (sql, values = []) => {
    if (/^SELECT \* FROM pjangler_index\.projects/.test(sql)) return { rows: structuredClone(rows) };
    if (/^UPDATE pjangler_index\.projects SET status/.test(sql)) { Object.assign(rows.find(({ project_id }) => project_id === values[0]), { status: values[1], error: values[2] }); return { rows: [] }; }
    if (/^\s*INSERT INTO pjangler_index\.projects/.test(sql)) { Object.assign(rows.find(({ project_id }) => project_id === values[0]), { snapshot: JSON.parse(values[2]), content_hash: values[3], status: "ok", error: null }); return { rows: [] }; }
    return { rows: [] };
  };
  return Object.assign(pool, { query, async connect() { return { query, release() {} }; }, async end() {} });
}

test("against the real registry service: an edit shows at once, a lost manifest leaves a last-known claim", async () => {
  const path = join(dir, "real", ".project.json");
  mkdirSync(join(dir, "real"));
  const manifest = (ticket_provider) => writeFileSync(path, JSON.stringify({ project_id: "real", project_name: SECRET, agents: {}, ticket_provider }));
  manifest(plane(ALPHA));
  const service = await createRegistryService({ pool: memoryPool([{ project_id: "real", manifest_path: path, snapshot: {}, content_hash: "", status: "ok", error: null, indexed_at: null }]), port: 0 });
  try {
    const claims = async () => { const out = await show(service.url); assert.equal(out.status, 0, out.stderr); assert.ok(!out.stdout.includes(SECRET) && !out.stdout.includes(dir)); return JSON.parse(out.stdout).claims; };
    assert.deepEqual(await claims(), [claim("real", ALPHA)]);
    manifest(plane(SHARED, { scope_label: "repo:real" }));
    const edited = claim("real", SHARED, { scope_labels: ["repo:real"] });
    assert.deepEqual(await claims(), [edited]);
    rmSync(path);
    assert.deepEqual(await claims(), [{ ...edited, state: "last-known" }]);
    manifest(plane(ALPHA));
    assert.deepEqual(await claims(), [claim("real", ALPHA)]);
  } finally { await service.close(); }
});
