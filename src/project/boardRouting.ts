/**
 * Which Plane boards the enrolled projects claim, for a reader that must not see the rest (PJAN-243).
 *
 * The Bloodbank n8n node reads the whole registry (`GET /v1/registry`) to learn that. In a container it should not:
 * that answer also holds checkout paths, agents, notebook and automation settings, and the same address takes writes,
 * all without a token. This is a second, separate listener that gives out the board claims alone, as one closed
 * document (contracts/board-routing.schema.json), to callers holding a token. The registry service is not changed.
 *
 * It reads the registry again for every request and keeps no copy. A registry it cannot read whole gives no answer at
 * all, never a partial or an older one; keeping the last good answer through an outage is the reader's job, because
 * only the reader knows how old its copy is. Whether claims on a shared board fit together is `sharedBoardConflict`'s
 * verdict, the rule `pj` applies when a project joins a board, plus one of its own: one board has one identifier.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { z } from "zod";
import { isRegistryServiceLocation, resolveRegistryLocation } from "./registryClient";
import { sharedBoardConflict, type SharedBoardClaim } from "./ticketScope";

export const BOARD_ROUTING_CONTRACT = "pjangler.board-routing.v1";
export const BOARD_ROUTING_PATH = "/v1/board-routing";
export const BOARD_ROUTING_PORT = 8798;
/** The SHA-256 digests (hex) of the one or two tokens that may read: two only while a token is being replaced. */
export const BOARD_ROUTING_TOKENS_ENV = "PJ_ROUTING_TOKEN_SHA256";
/** A shorter token is refused even when its digest is configured, so a guessable one can never be put into service. */
const TOKEN_MIN = 32;
const UPSTREAM_TIMEOUT_MS = 15_000;

const PROJECT_ID = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

/**
 * The document's shape. It is also the second filter: a path or a vault reference written into a claimed field is
 * refused, not served. Loaded on use, so no other `pj` command pays for zod.
 */
async function boardRoutingShape() {
  const { z } = await import("zod");
  const projectId = z.string().max(128).regex(PROJECT_ID);
  const slug = z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,126}[A-Za-z0-9])?$/);
  const label = z.string().min(1).max(128).regex(/^(?!.*(?:^|[^A-Za-z0-9])[/~]|.*\\)\S[^\r\n]*$/);
  return z.strictObject({
    contract: z.literal(BOARD_ROUTING_CONTRACT),
    provenance: z.strictObject({
      owner: z.literal("pjangler"),
      source: z.literal("pjangler-project-registry"),
      source_schema_version: z.literal(1),
      source_sha256: z.string().regex(/^[0-9a-f]{64}$/).describe("Digest of the exact registry answer this document was made from."),
      read_at: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
    }),
    precedence: z.strictObject({
      project_identity: z.literal("canonical"),
      board_claims: z.literal("canonical").describe("A claim here beats any other source's claim on the same board; another source may only fill a missing workspace or identifier."),
      fleet_activation: z.literal("not-stated").describe("Nothing here says whether an agent takes commands: ask flume.hermes-routing."),
    }),
    claims: z.array(z.strictObject({
      project_id: projectId,
      board_id: slug,
      workspace: slug.optional(),
      identifier: slug.optional(),
      scope_labels: z.array(label).describe("Lowercase, each once, sorted. A ticket carrying one of them belongs to this project."),
      scope_default: z.boolean().describe("This project takes the board's tickets that carry none of the declared labels."),
      state: z.enum(["current", "last-known"]).describe("last-known: the project's manifest could not be read just now, so this is what it said last."),
    })).describe("One per project that claims a Plane board, with or without an agent, sorted by project_id."),
    conflicts: z.array(z.strictObject({
      board_id: slug,
      project_ids: z.array(projectId).min(2),
      reason: z.string().min(1).max(200).describe("For a person reading it; not a code."),
    })).describe("Boards whose claims do not fit together: nobody can say who takes which ticket, or they contradict each other about the board. The claims are listed all the same: do not pick one."),
  });
}
export type BoardRouting = z.infer<Awaited<ReturnType<typeof boardRoutingShape>>>;
type Claim = BoardRouting["claims"][number];

/** The committed contract is this, and a test holds the two together. */
export async function boardRoutingJsonSchema(): Promise<Record<string, unknown>> {
  const { z } = await import("zod");
  const { $schema, ...schema } = z.toJSONSchema(await boardRoutingShape()) as Record<string, unknown>;
  return {
    $schema,
    $id: "https://schemas.33god.dev/pjangler/board-routing.v1.json",
    title: `Project board claims (${BOARD_ROUTING_CONTRACT})`,
    description: "The board claims a consumer without access to the project registry may read: which enrolled project claims which Plane board, and how projects sharing one divide its tickets. Closed on purpose: a registry field that is not named here never leaves the registry.",
    ...schema,
  };
}

export type BoardRoutingErrorCode = "registry-unavailable" | "registry-malformed";
/** `message` may name a project and a field, never a value or a path: it reaches the service log, and only `code` a caller. */
export class BoardRoutingError extends Error {
  constructor(readonly code: BoardRoutingErrorCode, message: string) { super(message); this.name = "BoardRoutingError"; }
}
const malformed = (message: string) => new BoardRoutingError("registry-malformed", message);
const unavailable = (message: string) => new BoardRoutingError("registry-unavailable", message);

type Row = Record<string, unknown>;
const mapping = (value: unknown): Row | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Row) : undefined;
const blank = (value: unknown) => value === undefined || value === null;

/** A project's claim on a Plane board; undefined when it has none. A claim in a shape nobody reads is refused, not skipped. */
function claimOf(id: string, project: Row, state: Claim["state"]): Claim | undefined {
  if (blank(project.ticket_provider)) return undefined;
  const provider = mapping(project.ticket_provider);
  if (!provider) throw malformed(`the ticket_provider of ${id} is not a mapping`);
  const text = (field: string): string | undefined => {
    const value = provider[field];
    if (!blank(value) && typeof value !== "string") throw malformed(`ticket_provider.${field} of ${id} is not text`);
    return (value as string | null | undefined)?.trim() || undefined;
  };
  if ((text("type")?.toLowerCase() ?? "plane") !== "plane") return undefined;
  // `project_id` is what the oldest manifests call the board.
  const board = text("board_id") ?? text("project_id");
  if (!board) return undefined;
  const declared = provider.scope_label ?? provider.scope_labels ?? [];
  const labels = Array.isArray(declared) ? declared : [declared];
  if (!labels.every((value): value is string => typeof value === "string")) throw malformed(`a scope label of ${id} is not text`);
  if (!blank(provider.scope_default) && typeof provider.scope_default !== "boolean") throw malformed(`ticket_provider.scope_default of ${id} is not true or false`);
  const workspace = text("workspace"), identifier = text("identifier");
  return {
    project_id: id, board_id: board, ...(workspace ? { workspace } : {}), ...(identifier ? { identifier } : {}),
    scope_labels: [...new Set(labels.map((value) => value.trim().toLowerCase()).filter(Boolean))].sort(),
    scope_default: provider.scope_default === true, state,
  };
}

/** Why the claims on one board do not fit together, judged on exactly what the document says about them. */
function conflictOf(claims: readonly Claim[]): string | undefined {
  // The rule takes one label per claim, so a project with several stands in once for each, and is the default once.
  const shared = claims.flatMap(({ workspace, board_id, scope_labels, scope_default }): SharedBoardClaim[] =>
    (scope_labels.length ? scope_labels : [undefined]).map((scope_label, at) => ({ type: "plane", workspace, board_id, scope_label, scope_default: scope_default && at === 0 })));
  if (claims.length < 2) return undefined;
  const identifiers = new Set(claims.flatMap(({ identifier }) => identifier?.toLowerCase() ?? []));
  return sharedBoardConflict(shared) ?? (identifiers.size > 1 ? "different identifiers" : undefined);
}

/** Project the exact bytes of a registry answer. Throws rather than answer from one any part of which it does not understand. */
export async function projectBoardRouting(source: string, now = new Date()): Promise<BoardRouting> {
  let parsed: unknown;
  // The parser quotes what it choked on, so its message goes nowhere.
  try { parsed = JSON.parse(source); } catch { throw malformed("the registry's answer is not JSON"); }
  const root = mapping(parsed);
  if (!root) throw malformed("the registry's answer is not a mapping");
  if (root.schema_version !== 1) throw malformed("the registry's schema_version is not 1");
  const projects = mapping(root.projects), statuses = mapping(root.__registry_status);
  if (!projects || !statuses) throw malformed("the registry's answer has no projects or no status of them");

  const claims: Claim[] = [], boards = new Map<string, Claim[]>();
  for (const id of Object.keys(projects).sort()) {
    if (!PROJECT_ID.test(id)) throw malformed("a project id is not a canonical lowercase slug");
    const project = mapping(projects[id]);
    if (!project) throw malformed(`the record of ${id} is not a mapping`);
    if (!blank(project.project_id) && project.project_id !== id) throw malformed(`the record of ${id} names another project`);
    // "missing" and "invalid" mean the registry still serves what the manifest said when it could last be read.
    const status = Object.hasOwn(statuses, id) ? mapping(statuses[id])?.status : undefined;
    if (typeof status !== "string") throw malformed(`the registry does not say whether ${id} is current`);
    const claim = claimOf(id, project, status === "ok" ? "current" : "last-known");
    if (!claim) continue;
    claims.push(claim);
    boards.set(claim.board_id, [...(boards.get(claim.board_id) ?? []), claim]);
  }
  const conflicts = [...boards].sort(([a], [b]) => (a < b ? -1 : 1)).flatMap(([board_id, claimants]) => {
    const reason = conflictOf(claimants);
    return reason ? [{ board_id, project_ids: claimants.map(({ project_id }) => project_id), reason }] : [];
  });
  const projection = (await boardRoutingShape()).safeParse({
    contract: BOARD_ROUTING_CONTRACT,
    provenance: {
      owner: "pjangler", source: "pjangler-project-registry", source_schema_version: 1,
      source_sha256: createHash("sha256").update(source).digest("hex"), read_at: now.toISOString(),
    },
    precedence: { project_identity: "canonical", board_claims: "canonical", fleet_activation: "not-stated" },
    claims, conflicts,
  } satisfies BoardRouting);
  if (projection.success) return projection.data;
  const where = projection.error.issues.slice(0, 5).map(({ path: [list, at, ...field] }) =>
    list === "claims" && typeof at === "number" ? `${field.join(".")} of ${claims[at]!.project_id}` : String(list));
  throw malformed(`a claimed value is not in the contract's shape: ${[...new Set(where)].join("; ")}`);
}

/** The registry service to ask. A file (`PJ_PROJECT_REGISTRY`) has no word on which manifest is current, so it does not do. */
function registryService(location?: string): string {
  const resolved = resolveRegistryLocation(location);
  if (!isRegistryServiceLocation(resolved)) throw new Error("The board claims come from the registry service: give its http(s) address, not a file");
  return resolved;
}

/** Ask the registry service. Its own error texts name host paths, so only the HTTP status or the network code is kept. */
export async function readBoardRouting(registry?: string): Promise<BoardRouting> {
  const location = registryService(registry);
  let source: string;
  try {
    const response = await fetch(`${location}/v1/registry`, { redirect: "error", signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
    if (!response.ok) { await response.body?.cancel(); throw unavailable(`the registry answered HTTP ${response.status}`); }
    source = await response.text();
  } catch (error) {
    if (error instanceof BoardRoutingError) throw error;
    const { name, cause } = error as Error & { cause?: { code?: unknown } };
    throw unavailable(`the registry gave no answer (${name === "TimeoutError" ? name : typeof cause?.code === "string" ? cause.code : "unknown"})`);
  }
  return projectBoardRouting(source);
}

/** The digests from the environment. None, a third one or anything that is not a digest stops the service from starting. */
export function boardRoutingTokenDigests(value: string | undefined): Buffer[] {
  const digests = (value ?? "").split(",").map((part) => part.trim()).filter(Boolean);
  if (!digests.length) throw new Error(`${BOARD_ROUTING_TOKENS_ENV} is not set: it holds the SHA-256 (hex) of the token a reader must send`);
  if (digests.length > 2) throw new Error(`${BOARD_ROUTING_TOKENS_ENV} holds more than two digests; two is for replacing a token`);
  if (digests.some((digest) => !/^[0-9a-f]{64}$/.test(digest))) throw new Error(`${BOARD_ROUTING_TOKENS_ENV} holds something that is not a lowercase SHA-256 in hex (it takes the digest, never the token)`);
  return digests.map((digest) => Buffer.from(digest, "hex"));
}

function authorized(header: string | undefined, digests: readonly Buffer[]): boolean {
  const token = /^Bearer ([^\s]+)$/i.exec(header ?? "")?.[1];
  if (!token || token.length < TOKEN_MIN) return false;
  const given = createHash("sha256").update(token).digest();
  // Every digest is compared, so the time taken does not say which one matched.
  return digests.map((digest) => timingSafeEqual(digest, given)).some(Boolean);
}

/** Serve the projection, read again for every request. Loopback unless told otherwise. */
export async function startBoardRoutingServer(options: { registry?: string; digests: readonly Buffer[]; host?: string; port?: number }): Promise<{ server: Server; url: string }> {
  const registry = registryService(options.registry);
  const server = createServer(async (request, response) => {
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers });
      response.end(`${JSON.stringify(body)}\n`);
    };
    const refuse = (status: number, code: string, headers?: Record<string, string>) => send(status, { ok: false, code }, headers);
    try {
      request.resume();
      // Before the path and the method: a caller without a token learns nothing about what is here.
      if (!authorized(request.headers.authorization, options.digests)) return refuse(401, "unauthorized", { "www-authenticate": "Bearer" });
      if ((request.url ?? "").split("?")[0] !== BOARD_ROUTING_PATH) return refuse(404, "not-found");
      if (request.method !== "GET") return refuse(405, "method-not-allowed", { allow: "GET" });
      send(200, await readBoardRouting(registry));
    } catch (error) {
      const known = error instanceof BoardRoutingError;
      console.error(`pjangler routing: ${known ? `${error.code}: ${error.message}` : "internal-error"}`);
      if (response.headersSent) response.destroy();
      else if (known) refuse(503, error.code);
      else refuse(500, "internal-error");
    }
  });
  const host = options.host ?? "127.0.0.1";
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(options.port ?? BOARD_ROUTING_PORT, host, resolve); });
  const address = server.address();
  return { server, url: `http://${host.includes(":") ? `[${host}]` : host}:${typeof address === "object" && address ? address.port : options.port}${BOARD_ROUTING_PATH}` };
}
