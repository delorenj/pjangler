import "./helpers/hermetic-suite.mjs";
// PID-2/3/4 — board identity is READ from the provider, never invented.
//
// Four code paths used to mint a board identifier from `slug.slice(0, 4)` and
// none of them read back what Plane actually assigned, so the registry spent
// months insisting the Holocene board was called `HOLPM` when Plane calls it
// `HOLOC`. These tests hold three lines:
//
//   1. the minters are gone, and what replaced them is labelled a PROPOSAL;
//   2. `pj project identity` reads the truth back and repairs both stores
//      without touching anything it was not asked to touch;
//   3. the drifted shape — "linked" behind a board nobody confirmed — is no
//      longer representable in the registry at all, and neither is the shape
//      that replaced it: a provider that assigns no identifiers claiming it
//      assigned one.
//
// No network: the Plane client is injected.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { buildSync } from "esbuild";
import YAML from "yaml";

const root = resolve(import.meta.dirname, "..");
const cleanup = [];
let failures = 0;

function makeDir(name) {
  const dir = mkdtempSync(join(tmpdir(), `pjan-identity-${name}-`));
  cleanup.push(dir);
  return dir;
}

function check(label, fn) {
  try {
    fn();
    console.log(`  ok   ${label}`);
  } catch (error) {
    failures += 1;
    console.log(`  FAIL ${label}: ${error?.message ?? error}`);
  }
}

async function checkAsync(label, fn) {
  try {
    await fn();
    console.log(`  ok   ${label}`);
  } catch (error) {
    failures += 1;
    console.log(`  FAIL ${label}: ${error?.message ?? error}`);
  }
}

// Bundle the modules under test at their module boundary. This is dependency
// injection, not a production bypass: the Plane client is the only seam.
const bundleDir = makeDir("bundle");
function bundle(entry, name) {
  const out = join(bundleDir, `${name}.cjs`);
  buildSync({
    entryPoints: [join(root, entry)],
    bundle: true,
    platform: "node",
    format: "cjs",
    outfile: out,
    logLevel: "silent",
  });
  return createRequire(import.meta.url)(out);
}

const projectApi = bundle("src/project/index.ts", "project-api");
const identityApi = bundle("src/project/identity.ts", "identity-api");

const {
  buildTicketProviderBlock,
  planProjectInit,
  loadProjectRegistry,
  proposeProjectIdentifier,
  saveProjectRegistry,
  validateProjectRegistry,
} = projectApi;
const { DEAD_AGENT_IDS, applyHermesIdentifiers, readHermesAgentBoards, reconcileProjectIdentity } = identityApi;

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const BOARD = {
  shared: "eb302959-0eac-48da-8fd5-ae1666bd500f",
  holocene: "727a2b17-a1dd-46f6-b583-afa5a2d2cdae",
  ssbnk: "ce150fc4-bfd9-4b6f-9f14-6468c18616e3",
  jimb: "a8a12be1-b3ab-44f4-ab24-abe8829aeb72",
  gone: "d7f7b5f6-78a7-49e7-928b-d5016783efd8",
  momo: "94fb34d5-9b31-4437-8a42-54002c734de0",
  agentboard: "eaa6316e-c8f8-4552-b1a8-bf4a61ce0063",
  delodocs: "b0a93110-2801-4524-a491-927c5b125da8",
  twin33god: "11111111-1111-4111-8111-111111111111",
  twinAutomaticai: "22222222-2222-4222-8222-222222222222",
  // Archived. This is `flume`: a board retired months ago whose name still
  // matches a live repo exactly, and whose states/labels/issues Plane reports
  // as zero for as long as it stays archived.
  retired: "bf5663f0-8d37-41c6-97a3-437d45d64523",
  // A second archived board, so the key-collision case can be exercised
  // without two records claiming one identifier — the registry forbids that.
  retiredKey: "33333333-3333-4333-8333-333333333333",
};

/**
 * A fleet registry shaped like the real one: hand-maintained, mixed quoting,
 * one block sequence that is NOT indented, and an agent whose repo has no
 * pjangler record at all (`holocene` — the reason `--all` cannot iterate the
 * project registry).
 */
function writeHermesRegistry(dir) {
  const path = join(dir, "agents-registry.yaml");
  writeFileSync(
    path,
    [
      "schema_version: 1",
      "gateways:",
      "  bloodbank:",
      "    scope: fleet",
      "agents:",
      "  holocene-pm:",
      "    repo: holocene",
      "    role: pm",
      "    project_path: /nowhere/holocene",
      "    plane:",
      "      workspace: 33god",
      `      project_id: ${BOARD.holocene}`,
      "      identifier: HOLPM",
      "    hindsight:",
      "      recall_banks:",
      "      - holocene",
      "      - exec-office",
      "  ssbnk-pm:",
      "    repo: ssbnk",
      "    role: pm",
      "    project_path: SSBNK_REPO",
      "    plane:",
      "      workspace: 33god",
      `      project_id: ${BOARD.ssbnk}`,
      "      identifier: SSBN",
      "  james-brennan-pm:",
      "    repo: james-brennan",
      "    role: pm",
      "    plane:",
      "      workspace: automaticai",
      `      project_id: ${BOARD.jimb}`,
      "      identifier: ''",
      "  condaleeza:",
      "    repo: automatic-ai",
      "    role: reporter",
      "  coachingagentframework-pm:",
      "    repo: coachingagentframework",
      "    role: pm",
      "    plane:",
      "      workspace: 33god",
      `      project_id: ${BOARD.gone}`,
      "      identifier: COAPM",
      "",
    ].join("\n"),
    "utf8",
  );
  return path;
}

function writeProjectRegistry(dir, ssbnkRepo) {
  const path = join(dir, "projects.yaml");
  writeFileSync(
    path,
    [
      "schema_version: 1",
      "projects:",
      "  ssbnk:",
      "    name: ssbnk",
      "    slug: ssbnk",
      `    repo_path: ${ssbnkRepo}`,
      '    description: ""',
      "    status: active",
      "    source_artifacts: []",
      "    template:",
      "      commonproject:",
      "        enabled: true",
      "        primary_language: python",
      "    ticket_provider:",
      "      type: plane",
      "      workspace: 33god",
      "      identifier: SSBN",
      '      board_id: ""',
      "      state: planned",
      "    agents: {}",
      "    created_at: 2026-01-01T00:00:00.000Z",
      "    updated_at: 2026-01-01T00:00:00.000Z",
      "",
    ].join("\n"),
    "utf8",
  );
  return path;
}

/** The Plane truth these fixtures drifted away from. */
function planeBoards(workspace) {
  if (workspace === "33god") {
    return new Map([
      [BOARD.holocene, { id: BOARD.holocene, identifier: "HOLOC", name: "Holocene", workspace, archived: false }],
      [BOARD.ssbnk, { id: BOARD.ssbnk, identifier: "SSBNK", name: "SSBNK", workspace, archived: false }],
      [BOARD.momo, { id: BOARD.momo, identifier: "MOMO", name: "Momo", workspace, archived: false }],
      [BOARD.agentboard, { id: BOARD.agentboard, identifier: "ABRD", name: "AgentBoard", workspace, archived: false }],
      // The trap: a real board whose key equals what a `slug.slice(0, 4)`
      // minter would produce for a completely different project.
      [BOARD.delodocs, { id: BOARD.delodocs, identifier: "DOCS", name: "DeloDocs", workspace, archived: false }],
      [BOARD.twin33god, { id: BOARD.twin33god, identifier: "TWN1", name: "Twin", workspace, archived: false }],
      // Plane lists archived projects alongside live ones and marks them only
      // with `archived_at`. Nothing else in the listing distinguishes them.
      [BOARD.retired, { id: BOARD.retired, identifier: "RETIRE", name: "Retired", workspace, archived: true }],
      [BOARD.retiredKey, { id: BOARD.retiredKey, identifier: "RTIRD", name: "Retired Two", workspace, archived: true }],
    ]);
  }
  if (workspace === "automaticai") {
    return new Map([
      [BOARD.jimb, { id: BOARD.jimb, identifier: "JIMB", name: "James Brennan", workspace, archived: false }],
      // Two live boards genuinely share a name — "MarketJangler" does, today.
      [BOARD.twinAutomaticai, { id: BOARD.twinAutomaticai, identifier: "TWN2", name: "Twin", workspace, archived: false }],
    ]);
  }
  return new Map();
}

function baseRecord(overrides = {}) {
  return {
    name: "Fixture",
    slug: "fixture",
    repo_path: "/tmp/fixture",
    description: "",
    status: "active",
    source_artifacts: [],
    template: { commonproject: { enabled: true, primary_language: "python" } },
    ticket_provider: { type: "plane", workspace: "33god", identifier: "FIX", board_id: "", state: "planned" },
    agents: {},
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

/** An instant standing in for "the provider answered". */
const CONFIRMED = "2026-08-28T00:00:00.000Z";

function registryOf(...records) {
  const projects = {};
  for (const record of records) projects[record.slug] = record;
  return { schema_version: 1, projects };
}

function sharedRecord(slug, scope_label, scope_default = false, changes = {}) {
  return baseRecord({
    slug, name: slug, repo_path: `/tmp/${slug}`,
    ticket_provider: {
      type: "plane", workspace: "33god", board_id: BOARD.shared, identifier: "STALE",
      identifier_source: "provider", identifier_fetched_at: CONFIRMED, board_confirmed_at: CONFIRMED,
      state: "linked", scope_label, ...(scope_default ? { scope_default: true } : {}), ...changes,
    },
  });
}

function participants() {
  return [
    sharedRecord("tower-of-dumb-things", "repo:game", true),
    sharedRecord("lost-things-forge", "repo:forge"),
    sharedRecord("tolt", "repo:root"),
  ];
}

function rejects(fn, pattern, label) {
  assert.throws(fn, (error) => {
    assert.match(error.message, pattern, `${label}: got "${error.message}"`);
    return true;
  }, label);
}

// ---------------------------------------------------------------------------

console.log("PID-3: the minters are dead");

check("no code path is named `deriveProjectIdentifier` any more", () => {
  for (const file of ["src/project/index.ts", "src/mcp-server.ts", "src/index.ts"]) {
    assert.doesNotMatch(readFileSync(join(root, file), "utf8"), /deriveProjectIdentifier/, file);
  }
});

check("mcp-server no longer mints an identifier inline", () => {
  const source = readFileSync(join(root, "src", "mcp-server.ts"), "utf8");
  assert.doesNotMatch(source, /slice\(\s*0\s*,\s*4\s*\)/, "the inline slice minter must be gone");
  assert.match(source, /proposeProjectIdentifier\(/, "MCP must use the shared proposer");
});

check("a proposed identifier is only ever a proposal", () => {
  assert.equal(proposeProjectIdentifier("Holocene"), "HOLO");
  const block = buildTicketProviderBlock({ identifier: proposeProjectIdentifier("Holocene") });
  assert.equal(block.identifier_source, "proposed");
  assert.equal(block.state, "planned");
});

check("a board id alone cannot produce a linked board", () => {
  const block = buildTicketProviderBlock({ identifier: "HOLO", boardId: BOARD.holocene });
  assert.equal(block.board_id, BOARD.holocene);
  assert.equal(block.identifier_source, "proposed");
  assert.equal(block.state, "planned", "an unconfirmed identifier may not back a link");
});

check("a provider-confirmed identifier links, and records when it was read", () => {
  const block = buildTicketProviderBlock({
    identifier: "HOLOC",
    identifierSource: "provider",
    identifierFetchedAt: "2026-08-28T00:00:00.000Z",
    boardId: BOARD.holocene,
  });
  assert.equal(block.state, "linked");
  assert.equal(block.identifier_source, "provider");
  assert.equal(block.identifier_fetched_at, "2026-08-28T00:00:00.000Z");
  // Reading a key back out of Plane FOR THIS BOARD confirmed the binding too,
  // so the caller need not say the same thing twice.
  assert.equal(block.board_confirmed_at, "2026-08-28T00:00:00.000Z");
});

check("a confirmed board links on Trello, whose key is a proposal forever", () => {
  const block = buildTicketProviderBlock({
    type: "trello",
    identifier: "INT",
    boardConfirmedAt: "2026-08-28T00:00:00.000Z",
    boardId: "687535e9873b89478afef689",
  });
  assert.equal(block.state, "linked", "Trello confirmed the board, which is the whole basis of a link");
  assert.equal(block.identifier_source, "proposed", "and never confirmed the key, because it has none to give");
  assert.equal(block.identifier_fetched_at, undefined);
  assert.equal(block.board_confirmed_at, "2026-08-28T00:00:00.000Z");
});

check("a confirmed board does NOT link on Plane behind a proposed key", () => {
  const block = buildTicketProviderBlock({
    identifier: "MOMO",
    boardConfirmedAt: "2026-08-28T00:00:00.000Z",
    boardId: BOARD.holocene,
  });
  assert.equal(block.state, "planned", "Plane names its own boards; a guess may not wear its authority");
});

console.log("");
console.log("PID-4: the drifted shape is unrepresentable");

check("R1 rejects a ticket_provider.state outside the lifecycle", () => {
  const record = baseRecord();
  record.ticket_provider.state = "active";
  rejects(() => validateProjectRegistry(registryOf(record)), /state must be one of planned \| linked \| skipped/, "R1");
});

check("R2 rejects an identifier_source outside provider|proposed", () => {
  const record = baseRecord();
  record.ticket_provider.identifier_source = "guessed";
  rejects(() => validateProjectRegistry(registryOf(record)), /identifier_source must be one of provider \| proposed/, "R2");
});

check("R3 rejects a link behind a board binding nobody confirmed", () => {
  const unconfirmed = baseRecord();
  Object.assign(unconfirmed.ticket_provider, { board_id: BOARD.holocene, state: "linked" });
  rejects(
    () => validateProjectRegistry(registryOf(unconfirmed)),
    /board binding is not provider-confirmed[\s\S]*pj project identity --all --apply/,
    "R3 without a confirmation",
  );

  const noBoard = baseRecord();
  Object.assign(noBoard.ticket_provider, { board_confirmed_at: CONFIRMED, state: "linked" });
  rejects(() => validateProjectRegistry(registryOf(noBoard)), /board binding is not provider-confirmed/, "R3 without a board");
});

check("R3a rejects a provider-sourced identifier nothing was read back for", () => {
  const noRead = baseRecord();
  Object.assign(noRead.ticket_provider, { identifier: "HOLOC", identifier_source: "provider" });
  rejects(
    () => validateProjectRegistry(registryOf(noRead)),
    /identifier_source is "provider" but no identifier was read back/,
    "R3a without a read instant",
  );

  const noIdentifier = baseRecord();
  Object.assign(noIdentifier.ticket_provider, {
    identifier: "", identifier_source: "provider", identifier_fetched_at: CONFIRMED,
  });
  rejects(
    () => validateProjectRegistry(registryOf(noIdentifier)),
    /no identifier was read back/,
    "R3a without an identifier",
  );
});

check("R3b keeps a Plane link honest — its key is Plane's, or it is not linked", () => {
  const guessed = baseRecord();
  Object.assign(guessed.ticket_provider, {
    board_id: BOARD.holocene, board_confirmed_at: CONFIRMED, identifier_source: "proposed", state: "linked",
  });
  rejects(
    () => validateProjectRegistry(registryOf(guessed)),
    /"linked" on plane, which assigns its own identifiers, but identifier_source="proposed"/,
    "R3b with a proposal",
  );

  const unstamped = baseRecord();
  Object.assign(unstamped.ticket_provider, {
    board_id: BOARD.holocene, board_confirmed_at: CONFIRMED, state: "linked",
  });
  rejects(() => validateProjectRegistry(registryOf(unstamped)), /assigns its own identifiers/, "R3b unstamped");
});

check("R3 accepts a provider-confirmed Plane link", () => {
  const record = baseRecord();
  Object.assign(record.ticket_provider, {
    board_id: BOARD.holocene,
    board_confirmed_at: CONFIRMED,
    identifier: "HOLOC",
    identifier_source: "provider",
    identifier_fetched_at: CONFIRMED,
    state: "linked",
  });
  validateProjectRegistry(registryOf(record));
});

check("R3 accepts an HONEST Trello link — confirmed board, admitted proposal", () => {
  // The record this whole rule split exists for. `intelliforia` is genuinely
  // bound to a live Trello board, and `INT` is genuinely a prefix we chose.
  // Under the old single rule it had to lie about one to keep the other, and
  // the live SSOT duly carried `identifier_source: provider` for a key Trello
  // has no concept of.
  const record = baseRecord({
    ticket_provider: {
      type: "trello",
      workspace: "",
      identifier: "INT",
      identifier_source: "proposed",
      board_id: "687535e9873b89478afef689",
      board_confirmed_at: CONFIRMED,
      state: "linked",
    },
  });
  validateProjectRegistry(registryOf(record));
});

check("R4 rejects two projects owning one board in one workspace", () => {
  const linked = (slug, identifier) => {
    const record = baseRecord({ slug, name: slug, repo_path: `/tmp/${slug}` });
    Object.assign(record.ticket_provider, {
      identifier,
      board_id: BOARD.holocene,
      board_confirmed_at: CONFIRMED,
      identifier_source: "provider",
      identifier_fetched_at: CONFIRMED,
      state: "linked",
    });
    return record;
  };
  rejects(
    () => validateProjectRegistry(registryOf(linked("one", "ONE"), linked("two", "TWO"))),
    /Duplicate project board_id/,
    "R4",
  );
});

check("R4 exempts the empty board_id 22 records legitimately share", () => {
  const planned = (slug, identifier) =>
    baseRecord({
      slug,
      name: slug,
      repo_path: `/tmp/${slug}`,
      ticket_provider: { type: "plane", workspace: "33god", identifier, board_id: "", state: "planned" },
    });
  validateProjectRegistry(registryOf(planned("one", "ONE"), planned("two", "TWO"), planned("three", "THREE")));
});

check("R4 is scoped: the same board id in another workspace is a different board", () => {
  const linked = (slug, workspace, identifier) => {
    const record = baseRecord({ slug, name: slug, repo_path: `/tmp/${slug}` });
    Object.assign(record.ticket_provider, {
      workspace,
      identifier,
      board_id: BOARD.holocene,
      board_confirmed_at: CONFIRMED,
      identifier_source: "provider",
      identifier_fetched_at: CONFIRMED,
      state: "linked",
    });
    return record;
  };
  validateProjectRegistry(registryOf(linked("one", "33god", "ONE"), linked("two", "automaticai", "TWO")));
});

check("R5 lets one identifier exist in two workspaces — the global key never could", () => {
  const record = (slug, workspace) => {
    const entry = baseRecord({ slug, name: slug, repo_path: `/tmp/${slug}` });
    Object.assign(entry.ticket_provider, { workspace, identifier: "AAI" });
    return entry;
  };
  validateProjectRegistry(registryOf(record("one", "33god"), record("two", "AutomaticAI")));
  // …and case never opens a second door inside one workspace.
  rejects(
    () => validateProjectRegistry(registryOf(record("one", "33god"), record("two", "33GOD"))),
    /Duplicate project identifier: AAI/,
    "R5 same workspace",
  );
});

check("provenance survives a registry write — the owned-key trap", () => {
  // mergeYamlMapping only persists keys listed in TICKET_PROVIDER_OWNED_KEYS.
  // A new field missing from that list is silently dropped on the next write,
  // which would quietly restore the exact drift this change removes.
  const dir = makeDir("owned-keys");
  const record = baseRecord({ slug: "owned", name: "owned", repo_path: join(dir, "repo") });
  Object.assign(record.ticket_provider, {
    identifier: "HOLOC",
    board_id: BOARD.holocene,
    board_confirmed_at: "2026-08-28T00:00:00.000Z",
    identifier_source: "provider",
    identifier_fetched_at: "2026-08-28T00:00:00.000Z",
    state: "linked",
  });
  const path = join(dir, "projects.yaml");
  saveProjectRegistry(registryOf(record), path);
  // Write twice: the second pass goes through the CST merge, not the initial
  // stringify, and that is the path that drops unowned keys.
  saveProjectRegistry(loadProjectRegistry(path), path);
  const provider = loadProjectRegistry(path).projects.owned.ticket_provider;
  assert.equal(provider.identifier_source, "provider");
  assert.equal(provider.identifier_fetched_at, "2026-08-28T00:00:00.000Z");
  assert.equal(provider.board_confirmed_at, "2026-08-28T00:00:00.000Z", "board provenance is owned too");
  assert.equal(provider.state, "linked");
});

console.log("");
console.log("PID-2: pj project identity");

const scenario = () => {
  const dir = makeDir("identity");
  const ssbnkRepo = join(dir, "ssbnk");
  mkdirSync(ssbnkRepo, { recursive: true });
  const hermesRegistryPath = writeHermesRegistry(dir);
  writeFileSync(
    hermesRegistryPath,
    readFileSync(hermesRegistryPath, "utf8").replace("SSBNK_REPO", ssbnkRepo),
    "utf8",
  );
  return { dir, hermesRegistryPath, registryPath: writeProjectRegistry(dir, ssbnkRepo) };
};

await checkAsync("--all iterates the FLEET registry, not the project registry", async () => {
  const { hermesRegistryPath, registryPath } = scenario();
  const report = await reconcileProjectIdentity({
    hermesRegistryPath,
    registryPath,
    all: true,
    fetchBoards: async (workspace) => planeBoards(workspace),
  });
  // `holocene` has no pjangler record at all; iterating the 1-entry project
  // registry would never have seen it.
  const holocene = report.resolutions.find((entry) => entry.agentId === "holocene-pm");
  assert.equal(holocene.status, "drift");
  assert.equal(holocene.liveIdentifier, "HOLOC");
  assert.equal(holocene.slug, undefined, "holocene is not in the project registry");
  assert.equal(report.checked, 5, "every fleet agent is examined");
});

await checkAsync("a dry run reports the repair and writes nothing", async () => {
  const { hermesRegistryPath, registryPath } = scenario();
  const before = { hermes: readFileSync(hermesRegistryPath, "utf8"), projects: readFileSync(registryPath, "utf8") };
  const report = await reconcileProjectIdentity({
    hermesRegistryPath,
    registryPath,
    all: true,
    fetchBoards: async (workspace) => planeBoards(workspace),
  });
  assert.equal(report.apply, false);
  assert.deepEqual(
    report.changes.hermes.map((change) => [change.agentId, change.from, change.to]),
    [
      ["holocene-pm", "HOLPM", "HOLOC"],
      ["ssbnk-pm", "SSBN", "SSBNK"],
      ["james-brennan-pm", "", "JIMB"],
    ],
  );
  // REPORTED, not deleted. The handbook grants project-registry three fields in
  // the agent registry -- board identifier, id and workspace -- and removing a
  // whole row is `agent_operational_records`, which Flume owns.
  assert.deepEqual(report.changes.hermesDeleted, []);
  assert.ok(
    report.resolutions.some((entry) =>
      entry.agentId === "coachingagentframework-pm"
      && entry.status === "dead"
      && /flume offboard coachingagentframework-pm/.test(entry.detail)),
    "an abandoned agent is named, with the command that can remove it",
  );
  assert.equal(readFileSync(hermesRegistryPath, "utf8"), before.hermes, "a dry run must not write");
  assert.equal(readFileSync(registryPath, "utf8"), before.projects, "a dry run must not write");
});

await checkAsync("--apply repairs both stores and touches nothing else", async () => {
  const { hermesRegistryPath, registryPath } = scenario();
  const before = readFileSync(hermesRegistryPath, "utf8");
  await reconcileProjectIdentity({
    hermesRegistryPath,
    registryPath,
    all: true,
    apply: true,
    now: new Date("2026-08-28T12:00:00.000Z"),
    fetchBoards: async (workspace) => planeBoards(workspace),
  });

  const after = readFileSync(hermesRegistryPath, "utf8");
  const parsed = YAML.parse(after);
  assert.equal(parsed.agents["holocene-pm"].plane.identifier, "HOLOC");
  assert.equal(parsed.agents["ssbnk-pm"].plane.identifier, "SSBNK");
  assert.equal(parsed.agents["james-brennan-pm"].plane.identifier, "JIMB", "a second workspace resolves too");
  assert.equal(
    Object.hasOwn(parsed.agents, "coachingagentframework-pm"), true,
    "the abandoned agent's row survives -- pjangler reports it, Flume removes it",
  );
  assert.equal(Object.keys(parsed.agents).length, 5, "no agent row was removed");

  // Surgery, not a rewrite: everything the command was not asked to change
  // survives byte for byte, including a block sequence the YAML serializer
  // would otherwise reindent and an unrelated top-level section.
  assert.match(after, /^schema_version: 1\ngateways:\n {2}bloodbank:\n {4}scope: fleet\n/);
  assert.match(after, /\n {6}recall_banks:\n {6}- holocene\n {6}- exec-office\n/, "sequence style must survive");
  const changedLines = after.split("\n").filter((line) => !before.includes(line));
  assert.deepEqual(changedLines.sort(), [
    "      identifier: HOLOC",
    "      identifier: JIMB",
    "      identifier: SSBNK",
  ]);

  const provider = loadProjectRegistry(registryPath).projects.ssbnk.ticket_provider;
  assert.equal(provider.identifier, "SSBNK");
  assert.equal(provider.identifier_source, "provider");
  assert.equal(provider.identifier_fetched_at, "2026-08-28T12:00:00.000Z");
  // The record carried no board_id; the fleet agent for this repo did. That
  // join is a recorded binding, not a guess, so the link is legitimate — and
  // recovering it is what turned 7 "(planned, provider)" records with no board
  // into real links.
  assert.equal(provider.board_id, BOARD.ssbnk, "the fleet's binding for this repo is recovered");
  assert.equal(provider.board_confirmed_at, "2026-08-28T12:00:00.000Z");
  assert.equal(provider.state, "linked");
});

await checkAsync("a failed fetch PRESERVES the recorded identifier", async () => {
  const { hermesRegistryPath, registryPath } = scenario();
  const before = readFileSync(hermesRegistryPath, "utf8");
  const report = await reconcileProjectIdentity({
    hermesRegistryPath,
    registryPath,
    all: true,
    apply: true,
    fetchBoards: async () => {
      throw new Error("plane.delo.sh unreachable");
    },
  });
  assert.equal(report.ok, false);
  assert.equal(report.changes.hermes.length, 0, "an outage must never rewrite identifiers");
  assert.ok(report.resolutions.some((entry) => entry.status === "error" && /preserved/.test(entry.detail)));
  assert.match(readFileSync(hermesRegistryPath, "utf8"), /identifier: HOLPM/, "the old value is still there");
  // An outage now leaves the registry BYTE-IDENTICAL. It used to differ, because
  // the abandoned agent was deleted on the way past regardless of what Plane
  // said; that deletion is Flume's now, so an outage writes nothing at all.
  assert.equal(readFileSync(hermesRegistryPath, "utf8"), before, "an outage writes nothing");
});

await checkAsync("a board Plane no longer has PRESERVES the recorded identifier", async () => {
  const { hermesRegistryPath, registryPath } = scenario();
  const report = await reconcileProjectIdentity({
    hermesRegistryPath,
    registryPath,
    all: true,
    apply: true,
    fetchBoards: async () => new Map(),
  });
  assert.equal(report.changes.hermes.length, 0);
  const holocene = report.resolutions.find((entry) => entry.agentId === "holocene-pm");
  assert.equal(holocene.status, "board-missing");
  assert.match(holocene.detail, /preserved/);
  assert.match(readFileSync(hermesRegistryPath, "utf8"), /identifier: HOLPM/);
});

await checkAsync("a single target leaves every other agent alone", async () => {
  const { hermesRegistryPath, registryPath } = scenario();
  const report = await reconcileProjectIdentity({
    hermesRegistryPath,
    registryPath,
    target: "ssbnk",
    apply: true,
    fetchBoards: async (workspace) => planeBoards(workspace),
  });
  assert.equal(report.checked, 1);
  const parsed = YAML.parse(readFileSync(hermesRegistryPath, "utf8"));
  assert.equal(parsed.agents["ssbnk-pm"].plane.identifier, "SSBNK");
  assert.equal(parsed.agents["holocene-pm"].plane.identifier, "HOLPM", "out of scope, untouched");
  assert.equal(Object.hasOwn(parsed.agents, "coachingagentframework-pm"), true, "out of scope, not deleted");
});

check("the fleet reader survives agents with no board at all", () => {
  const { hermesRegistryPath } = scenario();
  const agents = readHermesAgentBoards(hermesRegistryPath);
  const condaleeza = agents.find((agent) => agent.agentId === "condaleeza");
  assert.equal(condaleeza.boardId, "");
  assert.equal(condaleeza.identifier, "");
});

check("the surgical writer refuses an edit that would change anything else", () => {
  const { hermesRegistryPath } = scenario();
  const before = readFileSync(hermesRegistryPath, "utf8");
  // Targeting an agent that does not exist would ADD one; the guard must catch
  // the divergence rather than write a registry nobody asked for.
  assert.throws(
    () => applyHermesIdentifiers(hermesRegistryPath, new Map([["ghost-pm", "GHOST"]]), []),
    /changed more than the targeted identifiers|agent count changed/,
  );
  assert.equal(readFileSync(hermesRegistryPath, "utf8"), before, "a refused edit must not reach disk");
});

check("the abandoned agents are named, not modelled as triage", () => {
  assert.deepEqual([...DEAD_AGENT_IDS], ["coachingagentframework-pm"]);
});

// PJAN-136: tonnybox-pm was listed as dead because its ROLE pointed at a board
// Plane had hard-deleted, while the project stayed live on TONNY. A live agent
// in that list is skipped before its board is ever read, so identity repair
// could never see it again.
await checkAsync("tonnybox-pm is resolved against its live board, not reported dead", async () => {
  const dir = makeDir("tonnybox-live");
  const hermesRegistryPath = join(dir, "agents-registry.yaml");
  const registryPath = join(dir, "projects.yaml");
  writeFileSync(registryPath, "schema_version: 1\nprojects: {}\n", "utf8");
  writeFileSync(
    hermesRegistryPath,
    [
      "schema_version: 1",
      "agents:",
      "  tonnybox-pm:",
      "    repo: tonnybox",
      "    role: pm",
      "    project_path: /nonexistent/TonnyBox",
      "    plane:",
      "      workspace: 33god",
      "      project_id: 7e2557f9-861f-4cc7-8929-9b7f514c7fc3",
      "      identifier: TONNY",
      "",
    ].join("\n"),
    "utf8",
  );
  const report = await reconcileProjectIdentity({
    hermesRegistryPath,
    registryPath,
    all: true,
    fetchBoards: async () =>
      new Map([
        [
          "7e2557f9-861f-4cc7-8929-9b7f514c7fc3",
          { id: "7e2557f9-861f-4cc7-8929-9b7f514c7fc3", identifier: "TONNY", name: "TonnyBox", workspace: "33god", archived: false },
        ],
      ]),
  });
  const tonnybox = report.resolutions.find((entry) => entry.agentId === "tonnybox-pm");
  assert.ok(tonnybox, "tonnybox-pm is examined");
  assert.equal(tonnybox.status, "ok", `tonnybox-pm resolves against TONNY, got ${tonnybox.status}: ${tonnybox.detail ?? ""}`);
  assert.equal(tonnybox.liveIdentifier, "TONNY");
});

console.log("");
console.log("PID-5: the project registry is reconciled record by record");

// Two thirds of the real registry has no Hermes agent at all, so an
// agent-driven pass could never see it — which is why 15 records still carried
// an identifier nobody had ever confirmed. These fixtures walk the records.

const TRELLO = { live: "687535e9873b89478afef689", gone: "000000000000000000000000" };

function projectFixture() {
  const dir = makeDir("projects");
  const repo = (slug, manifestProvider) => {
    const path = join(dir, slug);
    mkdirSync(path, { recursive: true });
    if (manifestProvider) {
      writeFileSync(join(path, ".project.json"), `${JSON.stringify({ ticket_provider: manifestProvider }, null, 2)}\n`, "utf8");
    }
    return path;
  };
  const record = (slug, provider, manifestProvider) =>
    baseRecord({ slug, name: slug, repo_path: repo(slug, manifestProvider), ticket_provider: provider });

  const registry = registryOf(
    // Board recovered from the repo's own manifest.
    record("recovered", { type: "plane", workspace: "33god", identifier: "RECO", board_id: "", state: "planned" },
      { type: "plane", workspace: "33god", board_id: BOARD.holocene }),
    // The board lives in a workspace the record names wrongly.
    record("relocated", { type: "plane", workspace: "33god", identifier: "JAME", board_id: "", state: "planned" },
      { type: "plane", workspace: "automaticai", board_id: BOARD.jimb }),
    // Unbound, and squatting on a live board key that belongs to someone else.
    record("shadow", { type: "plane", workspace: "33god", identifier: "HOLOC", board_id: "", state: "planned" }),
    // Unbound, harmless identifier.
    record("proposal", { type: "plane", workspace: "33god", identifier: "PROP", board_id: "", state: "planned" }),
    // A link behind a board Plane no longer has.
    record("ghost", {
      type: "plane", workspace: "33god", identifier: "GHOS", board_id: BOARD.gone,
      identifier_source: "provider", identifier_fetched_at: "2026-01-01T00:00:00.000Z",
      board_confirmed_at: "2026-01-01T00:00:00.000Z", state: "linked",
    }),
    // A second record pointing at a board another record already owns.
    record("thief", { type: "plane", workspace: "33god", identifier: "THIE", board_id: "", state: "planned" },
      { type: "plane", workspace: "33god", board_id: BOARD.holocene }),
    // An operator's explicit decision.
    record("skipped-record", { type: "plane", workspace: "33god", identifier: "SKIP", board_id: "", state: "skipped" }),
    // Trello: the board is the only thing the provider can confirm.
    record("trello-live", { type: "trello", workspace: "", identifier: "TRL", board_id: TRELLO.live, state: "planned" }),
    record("trello-dead", {
      type: "trello", workspace: "", identifier: "DEAD", board_id: TRELLO.gone,
      identifier_source: "proposed", board_confirmed_at: "2026-01-01T00:00:00.000Z", state: "linked",
    }),
    // A provider this command does not speak.
    record("linear-record", { type: "linear", workspace: "", identifier: "LIN", board_id: "L1", state: "planned" }),
    // Nothing recorded points at a board, but exactly one live board carries
    // this record's own name. This is `momo`, whose identifier wave 2 blanked.
    record("momo", { type: "plane", workspace: "33god", identifier: "", board_id: "", state: "planned" },
      { type: "plane", workspace: "33god", identifier: "MOMO", board_id: "" }),
    // Same, with a proposed key on the record that Plane will overwrite.
    record("agentboard", { type: "plane", workspace: "33god", identifier: "AGEN", board_id: "", state: "planned",
      identifier_source: "proposed" }),
    // The trap. Its manifest says DOCS, and Plane's DOCS is DeloDocs. An
    // unstamped manifest key is a `slug.slice(0, 4)` proposal, so it resolves
    // nothing — this is the original bug, offered a second entrance.
    record("docsidian", { type: "plane", workspace: "33god", identifier: "DOCS", board_id: "", state: "planned" },
      { type: "plane", workspace: "33god", identifier: "DOCS", board_id: "" }),
    // A manifest key the manifest itself certifies came from the provider.
    record("keyed", { type: "plane", workspace: "33god", identifier: "", board_id: "", state: "planned" },
      { type: "plane", workspace: "33god", identifier: "SSBNK", identifier_source: "provider", board_id: "" }),
    // Its name matches two live boards. There is no right answer to pick.
    record("twin", { type: "plane", workspace: "33god", identifier: "TWIN", board_id: "", state: "planned",
      identifier_source: "proposed" }),
    // Unbound, and the ONLY board carrying its name is archived. This is the
    // flume case: the name hint fired, the archived board was adopted, and
    // every later read of it came back empty.
    record("retired", { type: "plane", workspace: "33god", identifier: "", board_id: "", state: "planned" }),
    // Unbound, proposing the key an ARCHIVED board happens to hold. A live
    // board owning a key is a real collision; a retired one is not competing
    // for anything, and stripping the proposal would deny a repo a key it is
    // entitled to claim.
    record("retired-key", { type: "plane", workspace: "33god", identifier: "RTIRD", board_id: "", state: "planned" }),
    // Already bound to an archived board, deliberately. The binding is the
    // only pointer anyone has to it, so it is kept — but it must be reported.
    record("retired-bound", {
      type: "plane", workspace: "33god", identifier: "RETIRE", board_id: BOARD.retired,
      identifier_source: "provider", identifier_fetched_at: "2026-01-01T00:00:00.000Z",
      board_confirmed_at: "2026-01-01T00:00:00.000Z", state: "linked",
    }),
  );
  const registryPath = join(dir, "projects.yaml");
  saveProjectRegistry(registry, registryPath);
  const hermesRegistryPath = join(dir, "agents-registry.yaml");
  writeFileSync(hermesRegistryPath, "schema_version: 1\nagents: {}\n", "utf8");
  return { dir, registryPath, hermesRegistryPath };
}

const trelloSeam = async (boardId) =>
  boardId === TRELLO.live ? { id: boardId, name: "Intelforia", closed: false } : null;

async function runProjects(fixture, overrides = {}) {
  return reconcileProjectIdentity({
    hermesRegistryPath: fixture.hermesRegistryPath,
    registryPath: fixture.registryPath,
    all: true,
    now: new Date("2026-08-28T12:00:00.000Z"),
    fetchBoards: async (workspace) => planeBoards(workspace),
    fetchTrelloBoard: trelloSeam,
    ...overrides,
  });
}

await checkAsync("every record is examined, agent or no agent", async () => {
  const fixture = projectFixture();
  const report = await runProjects(fixture);
  assert.equal(report.checked, 0, "this fleet has no agents at all");
  assert.equal(report.projectsChecked, 18, "and every project record is still reconciled");
});

await checkAsync("a board is recovered from the repo's own manifest, never guessed", async () => {
  const fixture = projectFixture();
  await runProjects(fixture, { apply: true });
  const provider = loadProjectRegistry(fixture.registryPath).projects.recovered.ticket_provider;
  assert.equal(provider.board_id, BOARD.holocene);
  assert.equal(provider.identifier, "HOLOC", "the identifier comes from Plane, not from the manifest");
  assert.equal(provider.identifier_source, "provider");
  assert.equal(provider.state, "linked");
});

await checkAsync("the workspace follows the board, so a wrong one is corrected", async () => {
  const fixture = projectFixture();
  await runProjects(fixture, { apply: true });
  const provider = loadProjectRegistry(fixture.registryPath).projects.relocated.ticket_provider;
  assert.equal(provider.workspace, "automaticai", "the board lives where Plane says it does");
  assert.equal(provider.identifier, "JIMB");
  assert.equal(provider.state, "linked");
});

await checkAsync("an unconfirmed identifier that shadows a live board key is dropped", async () => {
  const fixture = projectFixture();
  const report = await runProjects(fixture, { apply: true });
  const provider = loadProjectRegistry(fixture.registryPath).projects.shadow.ticket_provider;
  assert.equal(provider.identifier, "", "HOLOC belongs to Holocene, and nothing bound this record to it");
  assert.equal(provider.identifier_source, undefined);
  assert.equal(provider.state, "planned");
  const resolution = report.projects.find((entry) => entry.slug === "shadow");
  assert.match(resolution.detail, /belongs to "Holocene"/, "the report must name the board it collided with");
});

await checkAsync("an unbound identifier that shadows nothing survives as a labelled proposal", async () => {
  const fixture = projectFixture();
  await runProjects(fixture, { apply: true });
  const provider = loadProjectRegistry(fixture.registryPath).projects.proposal.ticket_provider;
  assert.equal(provider.identifier, "PROP");
  assert.equal(provider.identifier_source, "proposed", "the R3 latent trap: never a bare unstamped value");
  assert.equal(provider.identifier_fetched_at, undefined, "nothing was read, so no read instant may be claimed");
});

await checkAsync("a Plane board nobody could find is reported, never cleared", async () => {
  // Plane's v1 API cannot enumerate the workspaces a token can see, so "not in
  // the workspaces we searched" is never proof of deletion — and the recorded
  // board id is the only thing that could ever find it again.
  const fixture = projectFixture();
  const report = await runProjects(fixture, { apply: true });
  const provider = loadProjectRegistry(fixture.registryPath).projects.ghost.ticket_provider;
  assert.equal(provider.board_id, BOARD.gone, "the id survives");
  assert.equal(provider.state, "linked");
  assert.equal(report.projects.find((entry) => entry.slug === "ghost").status, "preserved");
  assert.equal(report.ok, false, "and the exit code carries the unresolved binding");
  assert.ok(report.errors.some((error) => error.startsWith("ghost:") && /binding preserved/.test(error)));
});

await checkAsync("a board another record already owns is never stolen", async () => {
  const fixture = projectFixture();
  await runProjects(fixture, { apply: true });
  const projects = loadProjectRegistry(fixture.registryPath).projects;
  assert.equal(projects.recovered.ticket_provider.board_id, BOARD.holocene);
  assert.equal(projects.thief.ticket_provider.board_id, "", "R4 must never be reachable through recovery");
  assert.equal(projects.thief.ticket_provider.state, "planned");
});

await checkAsync("an operator's explicit skip is a decision, not drift", async () => {
  const fixture = projectFixture();
  await runProjects(fixture, { apply: true });
  const provider = loadProjectRegistry(fixture.registryPath).projects["skipped-record"].ticket_provider;
  assert.equal(provider.state, "skipped");
  assert.equal(provider.identifier_source, "proposed");
});

await checkAsync("Trello confirms the BOARD, which is all Trello has to confirm", async () => {
  const fixture = projectFixture();
  await runProjects(fixture, { apply: true });
  const projects = loadProjectRegistry(fixture.registryPath).projects;
  const live = projects["trello-live"].ticket_provider;
  assert.equal(live.state, "linked");
  assert.equal(live.identifier, "TRL", "Trello assigns no identifier; the prefix on the record is all there is");
  assert.equal(live.identifier_source, "proposed", "and a prefix Trello echoes back is not a prefix Trello chose");
  assert.equal(live.identifier_fetched_at, undefined, "no key was read back, so no read instant may be claimed");
  assert.equal(live.board_confirmed_at, "2026-08-28T12:00:00.000Z", "what WAS confirmed is the board");
  const dead = projects["trello-dead"].ticket_provider;
  assert.equal(dead.state, "planned", "a board Trello 404s cannot back a link");
  assert.equal(dead.board_id, "");
});

await checkAsync("a record whose name matches exactly one live board is recovered", async () => {
  // Wave 2 BLANKED momo's identifier: the recovery path only followed recorded
  // board ids, momo had none anywhere, and a live board called "Momo" sat
  // three feet away the whole time.
  const fixture = projectFixture();
  const report = await runProjects(fixture, { apply: true });
  const projects = loadProjectRegistry(fixture.registryPath).projects;

  const momo = projects.momo.ticket_provider;
  assert.equal(momo.board_id, BOARD.momo);
  assert.equal(momo.identifier, "MOMO", "and the key comes from Plane, not from the manifest that hinted at it");
  assert.equal(momo.identifier_source, "provider");
  assert.equal(momo.state, "linked");
  assert.match(report.projects.find((entry) => entry.slug === "momo").detail, /recovered by an exact match/);

  // agentboard's own proposal was AGEN. Plane calls it ABRD, and Plane wins.
  const agentboard = projects.agentboard.ticket_provider;
  assert.equal(agentboard.board_id, BOARD.agentboard);
  assert.equal(agentboard.identifier, "ABRD", "AGEN was always a guess");
  assert.equal(agentboard.state, "linked");
});

await checkAsync("an archived board is never adopted by a name hint, and the refusal says why", async () => {
  // `flume`'s repo was bound to a Plane board archived three months earlier
  // purely because the names matched. Plane then reported that board's 9
  // states, 10 labels and 11 issues as zero across the board, and every tool
  // downstream concluded it was looking at a brand new empty project.
  const fixture = projectFixture();
  const report = await runProjects(fixture, { apply: true });
  const provider = loadProjectRegistry(fixture.registryPath).projects.retired.ticket_provider;
  assert.equal(provider.board_id, "", "an archived board is not a board this may bind to");
  assert.notEqual(provider.state, "linked");
  const entry = report.projects.find((row) => row.slug === "retired");
  assert.match(entry.detail, /ARCHIVED/, "and the refusal must name the reason, not report 'no board found'");
  assert.match(entry.detail, /Retired/, "naming the board the user can go unarchive");
});

await checkAsync("a binding already pointing at an archived board is kept, but never kept quiet", async () => {
  const fixture = projectFixture();
  const report = await runProjects(fixture, { apply: true });
  const provider = loadProjectRegistry(fixture.registryPath).projects["retired-bound"].ticket_provider;
  assert.equal(provider.board_id, BOARD.retired, "a deliberate binding is the only pointer to that board");
  assert.equal(provider.state, "linked");
  const entry = report.projects.find((row) => row.slug === "retired-bound");
  assert.match(entry.detail, /ARCHIVED/);
  assert.equal(
    report.errors.some((error) => /retired-bound.*ARCHIVED/s.test(error)),
    true,
    "a board whose every collection reads empty may not pass as a quiet success",
  );
});

await checkAsync("an archived board does not veto the identifier it is sitting on", async () => {
  // RTIRD is held by a board nobody can use. `shadow` proves a LIVE board's
  // key is stripped from a record squatting on it; this proves an archived
  // board's key is not, because a retired board is not competing for it.
  const fixture = projectFixture();
  await runProjects(fixture, { apply: true });
  const projects = loadProjectRegistry(fixture.registryPath).projects;
  assert.equal(projects["retired-key"].ticket_provider.identifier, "RTIRD", "an archived key is free to claim");
  assert.equal(projects.shadow.ticket_provider.identifier, "", "while a LIVE key is still stripped");
});

await checkAsync("a manifest key the provider never stamped resolves NOTHING", async () => {
  const fixture = projectFixture();
  await runProjects(fixture, { apply: true });
  const provider = loadProjectRegistry(fixture.registryPath).projects.docsidian.ticket_provider;
  assert.equal(provider.board_id, "", "DOCS is DeloDocs' board, and this record is not DeloDocs");
  assert.equal(provider.identifier, "", "a proposal that shadows a live key is dropped, not honoured");
  assert.equal(provider.state, "planned");
});

await checkAsync("a manifest key the provider DID stamp resolves its board", async () => {
  const fixture = projectFixture();
  await runProjects(fixture, { apply: true });
  const provider = loadProjectRegistry(fixture.registryPath).projects.keyed.ticket_provider;
  assert.equal(provider.board_id, BOARD.ssbnk, "identifier_source: provider is what makes a key evidence");
  assert.equal(provider.identifier, "SSBNK");
  assert.equal(provider.state, "linked");
});

await checkAsync("two live boards matching one record is refused out loud", async () => {
  const fixture = projectFixture();
  const report = await runProjects(fixture, { apply: true });
  const provider = loadProjectRegistry(fixture.registryPath).projects.twin.ticket_provider;
  assert.equal(provider.board_id, "", "there are 69 boards and 25 records; a coin flip is a wrong link");
  assert.equal(provider.state, "planned");
  const resolution = report.projects.find((entry) => entry.slug === "twin");
  assert.match(resolution.detail, /matches 2 boards/);
  assert.match(resolution.detail, /refused rather than guessed/);
  assert.ok(report.errors.some((error) => error.startsWith("twin:") && /refusing to choose/.test(error)));
});

await checkAsync("a provider this command does not speak is left entirely alone", async () => {
  const fixture = projectFixture();
  const report = await runProjects(fixture, { apply: true });
  const provider = loadProjectRegistry(fixture.registryPath).projects["linear-record"].ticket_provider;
  assert.equal(provider.board_id, "L1");
  assert.equal(provider.identifier, "LIN");
  assert.equal(provider.identifier_source, undefined);
  assert.equal(report.projects.find((entry) => entry.slug === "linear-record").status, "preserved");
});

await checkAsync("a second --apply changes nothing", async () => {
  const fixture = projectFixture();
  const first = await runProjects(fixture, { apply: true });
  assert.ok(first.changes.projects.length > 0, "the first pass must have work to do");
  const settled = readFileSync(fixture.registryPath, "utf8");
  // A later instant must not re-stamp an identity nothing changed about,
  // otherwise the SSOT is rewritten on every run and never reaches a fixed point.
  const second = await runProjects(fixture, { apply: true, now: new Date("2026-09-01T00:00:00.000Z") });
  assert.deepEqual(second.changes.projects, [], "reconciliation must be idempotent");
  assert.equal(readFileSync(fixture.registryPath, "utf8"), settled, "and must not touch the file");
});

await checkAsync("a Plane outage parks every Plane record", async () => {
  const fixture = projectFixture();
  const before = loadProjectRegistry(fixture.registryPath).projects;
  const report = await runProjects(fixture, {
    apply: true,
    fetchBoards: async () => { throw new Error("plane.delo.sh unreachable"); },
  });
  assert.equal(report.ok, false);
  assert.equal(
    report.projects.filter((entry) => entry.type === "plane").every((entry) => entry.status === "preserved"),
    true,
    "a half-repaired registry with no record of which half is worse than an unrepaired one",
  );
  const after = loadProjectRegistry(fixture.registryPath).projects;
  for (const slug of Object.keys(before)) {
    if (before[slug].ticket_provider.type !== "plane") continue;
    assert.deepEqual(after[slug].ticket_provider, before[slug].ticket_provider, slug);
  }
  // Trello is a different provider; a Plane outage says nothing about it.
  assert.equal(after["trello-live"].ticket_provider.state, "linked");
});

await checkAsync("the repo's .project.json is read and never written", async () => {
  const fixture = projectFixture();
  const manifest = join(fixture.dir, "recovered", ".project.json");
  const before = readFileSync(manifest, "utf8");
  await runProjects(fixture, { apply: true });
  assert.equal(readFileSync(manifest, "utf8"), before, "25 rewritten manifests is the blast radius that caused this");
});

console.log("");
check("declared sharing roundtrips YAML; conflicting declarations are refused", () => {
  for (const records of [participants(), participants().reverse()]) {
    const dir = makeDir("shared-yaml");
    const path = join(dir, "projects.yaml");
    const registry = registryOf(...records);
    writeFileSync(path, YAML.stringify(registry));
    validateProjectRegistry(loadProjectRegistry(path));
    saveProjectRegistry(registry, path);
    assert.deepEqual(loadProjectRegistry(path).projects.tolt.ticket_provider, registry.projects.tolt.ticket_provider);
  }
  for (const changes of [{ scope_label: undefined }, { scope_label: 3 }, { scope_default: "yes" }, { scope_label: undefined, workspace: "33god " }, { scope_label: "repo:one" }, { scope_default: true }, { board_id: BOARD.holocene }]) {
    assert.throws(() => validateProjectRegistry(registryOf(sharedRecord("one", "repo:one", true), sharedRecord("two", "repo:two", false, changes))), /Duplicate project (board_id|identifier)|shared board/);
  }
});

await checkAsync("all declared claimants reconcile without demotion or churn", async () => {
  for (const records of [participants(), participants().reverse(), [participants()[1], participants()[2], participants()[0]]]) {
    const dir = makeDir("shared-identity");
    const registryPath = join(dir, "projects.yaml");
    const hermesRegistryPath = join(dir, "agents.yaml");
    writeFileSync(hermesRegistryPath, "schema_version: 1\nagents: {}\n");
    writeFileSync(registryPath, YAML.stringify(registryOf(...records)));
    const fixture = { registryPath, hermesRegistryPath };
    const fetchBoards = async (workspace) => workspace === "33god"
      ? new Map([[BOARD.shared, { id: BOARD.shared, identifier: "TOLT", name: "TOLT", workspace, archived: false }]]) : new Map();
    const before = readFileSync(registryPath, "utf8");
    const dry = await runProjects(fixture, { fetchBoards });
    assert.equal(dry.ok, true, JSON.stringify(dry.errors));
    assert.equal(readFileSync(registryPath, "utf8"), before);
    assert.deepEqual(dry.projects.map(({ status }) => status), ["linked", "linked", "linked"]);
    const applied = await runProjects(fixture, { apply: true, fetchBoards });
    assert.equal(applied.ok, true, JSON.stringify(applied.errors));
    for (const record of Object.values(loadProjectRegistry(registryPath).projects)) {
      assert.equal(record.ticket_provider.board_id, BOARD.shared);
      assert.equal(record.ticket_provider.identifier, "TOLT");
      assert.ok(record.ticket_provider.scope_label);
    }
    assert.equal((await runProjects(fixture, { apply: true, fetchBoards })).changes.projects.length, 0);
  }
});

check("init inherits declared scopes but refuses conflicts", () => {
  const dir = makeDir("shared-init");
  const registryPath = join(dir, "projects.yaml");
  const records = participants();
  saveProjectRegistry(registryOf(...records.slice(0, 2)), registryPath);
  const targetDir = join(dir, "tolt");
  mkdirSync(targetDir);
  writeFileSync(join(targetDir, ".project.json"), JSON.stringify({
    project_id: "tolt", project_name: "tolt", project_description: "",
    ticket_provider: records[2].ticket_provider, agents: {},
  }));
  const input = {
    name: "tolt", targetDir, registryPath, pjanglerRoot: root,
    projectSlug: "tolt", boardId: BOARD.shared, projectIdentifier: "STALE",
    skipPlane: true, provisionTicketBoard: false, scaffold: false,
  };
  assert.equal(planProjectInit(input).project.ticket_provider.scope_label, "repo:root");
  const invalid = JSON.parse(readFileSync(join(targetDir, ".project.json"), "utf8"));
  invalid.ticket_provider.scope_label = "repo:forge";
  writeFileSync(join(targetDir, ".project.json"), JSON.stringify(invalid));
  assert.throws(() => planProjectInit(input), /Project board_id already registered/);
});

for (const dir of cleanup) rmSync(dir, { recursive: true, force: true });
await checkAsync("shared claimants move together without apply-order churn", async () => {
  const dir = makeDir("shared-relocation");
  const registryPath = join(dir, "projects.yaml");
  const hermesRegistryPath = join(dir, "agents.yaml");
  writeFileSync(hermesRegistryPath, "schema_version: 1\nagents: {}\n");
  const records = participants();
  for (const record of records) {
    record.repo_path = join(dir, record.slug);
    mkdirSync(record.repo_path);
    writeFileSync(join(record.repo_path, ".project.json"), JSON.stringify({
      project_id: record.slug,
      ticket_provider: { type: "plane", workspace: "automaticai", board_id: BOARD.shared },
    }));
  }
  saveProjectRegistry(registryOf(...records), registryPath);
  const fetchBoards = async (workspace) => workspace === "automaticai"
    ? new Map([[BOARD.shared, { id: BOARD.shared, workspace, identifier: "TOLT", name: "TOLT", archived: false }]]) : new Map();
  const report = await runProjects({ registryPath, hermesRegistryPath }, { apply: true, fetchBoards });
  assert.equal(report.ok, true, JSON.stringify(report.errors));
  for (const record of Object.values(loadProjectRegistry(registryPath).projects)) {
    assert.equal(record.ticket_provider.workspace, "automaticai");
    assert.equal(record.ticket_provider.board_id, BOARD.shared);
  }
  assert.equal((await runProjects({ registryPath, hermesRegistryPath }, { apply: true, fetchBoards })).changes.projects.length, 0);
});

await checkAsync("identical board IDs in separate workspaces reconcile against their own provider scope", async () => {
  const dir = makeDir("shared-workspaces");
  const registryPath = join(dir, "projects.yaml");
  const hermesRegistryPath = join(dir, "agents.yaml");
  writeFileSync(hermesRegistryPath, "schema_version: 1\nagents: {}\n");
  saveProjectRegistry(registryOf(
    sharedRecord("workspace-one", "repo:one"),
    sharedRecord("workspace-two", "repo:two", false, { workspace: "automaticai" }),
  ), registryPath);
  const fixture = { registryPath, hermesRegistryPath };
  const fetchBoards = async (workspace) => new Map([[BOARD.shared, {
    id: BOARD.shared, workspace, identifier: "TOLT", name: "TOLT", archived: false,
  }]]);
  const report = await runProjects(fixture, { apply: true, fetchBoards });
  assert.equal(report.ok, true, JSON.stringify(report.errors));
  for (const record of Object.values(loadProjectRegistry(registryPath).projects)) {
    assert.equal(record.ticket_provider.board_id, BOARD.shared);
    assert.equal(record.ticket_provider.identifier, "TOLT");
    assert.equal(record.ticket_provider.state, "linked");
  }
  assert.equal((await runProjects(fixture, { apply: true, fetchBoards })).changes.projects.length, 0);
});

await checkAsync("a relocation into another claimant's workspace preserves both bindings", async () => {
  const dir = makeDir("shared-boundary");
  const registryPath = join(dir, "projects.yaml");
  const hermesRegistryPath = join(dir, "agents.yaml");
  writeFileSync(hermesRegistryPath, "schema_version: 1\nagents: {}\n");
  const other = sharedRecord("other", "repo:other", false, { workspace: "automaticai" });
  saveProjectRegistry(registryOf(sharedRecord("moving", "repo:moving"), other), registryPath);
  const fetchBoards = async (workspace) => workspace === "automaticai"
    ? new Map([[BOARD.shared, { id: BOARD.shared, workspace, identifier: "TOLT", name: "TOLT", archived: false }]]) : new Map();
  const report = await runProjects({ registryPath, hermesRegistryPath }, { apply: true, fetchBoards });
  assert.equal(report.ok, false);
  assert.match(report.errors.join(" "), /incompatible project/);
  assert.equal(loadProjectRegistry(registryPath).projects.moving.ticket_provider.workspace, "33god");
});

if (failures) {
  console.log(`project identity regressions: ${failures} assertion(s) failed`);
  process.exit(1);
}
console.log("project identity regressions passed");
