// The places a project's board binding is copied to, shared by the commands that
// move one: `pj rename` (the key changes) and `pj rebind` (the board changes).
//
// Each helper takes "apply or only say", rewrites nothing it does not recognise,
// and reports what it found as a step outcome.

import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import YAML from "yaml";
import { rethrowOperationStopped, runChild } from "../lifecycle/operation";
import { atomicWrite } from "./identity";

export type ProjectionStatus = "planned" | "done" | "already" | "skipped" | "blocked" | "failed";

export interface ProjectionOutcome {
  status: ProjectionStatus;
  detail: string;
  files?: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// ---------------------------------------------------------------------------
// Hand-written YAML
// ---------------------------------------------------------------------------

/** Words a plain YAML scalar must not be, whatever the schema's mood. */
const YAML_WORDS = new Set(["Y", "N", "YES", "NO", "ON", "OFF", "NULL", "TRUE", "FALSE"]);

/** `value` written the way the scalar it replaces was written. */
function yamlScalarFor(value: string, originalSlice: string): string {
  const plainSafe = /^[A-Za-z][A-Za-z0-9]*$/.test(value) && !YAML_WORDS.has(value.toUpperCase());
  if (originalSlice.startsWith("'") && !originalSlice.startsWith("''")) return `'${value}'`;
  if (originalSlice.startsWith('"')) return `"${value}"`;
  return plainSafe ? value : `"${value}"`;
}

export interface YamlScalarEdit {
  path: string[];
  value: string;
}

/**
 * Replace single scalars in a hand-written YAML file, and nothing else: a
 * document round-trip would reflow its comments. Every path must already hold a
 * scalar. The result is parsed again and must differ by exactly these values.
 */
export function spliceYamlScalars(original: string, edits: readonly YamlScalarEdit[]): string {
  const document = YAML.parseDocument(original);
  if (document.errors.length) throw new Error("YAML is invalid");
  const expected = document.toJS() as unknown;
  const splices = edits.map(({ path, value }) => {
    const node = document.getIn(path, true) as unknown;
    if (!YAML.isScalar(node) || !node.range) throw new Error(`${path.join(".")} is not a single value`);
    let parent = expected;
    for (const key of path.slice(0, -1)) parent = isRecord(parent) ? parent[key] : undefined;
    if (isRecord(parent)) parent[path.at(-1)!] = value;
    return { start: node.range[0], end: node.range[1], value };
  });
  let text = original;
  for (const { start, end, value } of splices.sort((a, b) => b.start - a.start)) {
    text = `${text.slice(0, start)}${yamlScalarFor(value, original.slice(start, end))}${text.slice(end)}`;
  }
  if (JSON.stringify(YAML.parse(text)) !== JSON.stringify(expected)) {
    throw new Error(`the edit changed more than ${edits.map((edit) => edit.path.join(".")).join(", ")}`);
  }
  return text;
}

// ---------------------------------------------------------------------------
// AGENTS.md
// ---------------------------------------------------------------------------

export interface BoardLineEdit {
  /** Keys the `Board:` line may still quote, and the one it must quote. */
  oldIdentifiers: readonly string[];
  identifier: string;
  /** Set when the board itself changed: its name, and the ids its `Plane:` link carries. */
  board?: {
    name: string;
    id: string;
    workspace: string;
    oldIds: readonly string[];
  };
}

/**
 * Bring AGENTS.md's `Board:` line (`Board:  Name (KEY)`) and, when the board
 * changed, its `Plane:` link up to date. Prose that mentions the old key or id
 * is somebody's sentence and stays.
 */
export function projectAgentsMd(repoPath: string, edit: BoardLineEdit, apply: boolean): ProjectionOutcome {
  const link = join(repoPath, "AGENTS.md");
  if (!existsSync(link)) return { status: "skipped", detail: "no AGENTS.md" };
  const { identifier, oldIdentifiers, board } = edit;
  const shownOld = oldIdentifiers[0] ?? "";
  try {
    const path = realpathSync(link);
    const inside = relative(realpathSync(repoPath), path);
    if (inside.startsWith("..") || isAbsolute(inside)) {
      return { status: "skipped", detail: `AGENTS.md resolves outside the repo (${path}); left untouched` };
    }
    let boardLines = 0;
    let current = 0;
    let swappedKeys = 0;
    let swappedLinks = 0;
    const out = readFileSync(path, "utf8").split("\n").map((line) => {
      if (board && /^\s*Plane:/.test(line)) {
        const old = board.oldIds.find((id) => line.includes(id));
        if (!old) return line;
        swappedLinks += 1;
        return line
          .replace(new RegExp(`/[^/\\s]+/projects/${escapeRegExp(old)}`, "g"), () => `/${board.workspace}/projects/${board.id}`)
          .replaceAll(old, board.id);
      }
      if (!/^\s*Board:/.test(line)) return line;
      boardLines += 1;
      // Two boards can share a key across workspaces, so a new board's line is
      // current only once it also carries the new name.
      if (line.includes(`(${identifier})`) && (!board || line.includes(board.name))) { current += 1; return line; }
      let next = line;
      for (const old of board ? [...oldIdentifiers, identifier] : oldIdentifiers) {
        const swapped = board
          ? next.replace(new RegExp(`^(\\s*Board:\\s*).*?\\(${escapeRegExp(old)}\\)`), (_all, label: string) => `${label}${board.name} (${identifier})`)
          : next.replace(new RegExp(`\\(${escapeRegExp(old)}\\)`, "g"), () => `(${identifier})`);
        if (swapped !== next) { swappedKeys += 1; next = swapped; }
      }
      return next;
    });
    if (!swappedKeys && !swappedLinks) {
      if (!boardLines) return { status: "skipped", detail: "AGENTS.md has no Board: line" };
      return current
        ? { status: "already", detail: `Board: line already reads (${identifier})` }
        : { status: "skipped", detail: `no (${shownOld || "OLD"}) on the Board: line` };
    }
    if (apply) atomicWrite(path, out.join("\n"));
    const detail = [
      ...(swappedKeys ? [board ? `Board: -> ${board.name} (${identifier})` : `Board: (${shownOld}) -> (${identifier})`] : []),
      ...(swappedLinks ? ["Plane: link -> the new board"] : []),
    ].join("; ");
    return { status: apply ? "done" : "planned", detail, files: [path] };
  } catch (error) {
    rethrowOperationStopped(error);
    return { status: "failed", detail: message(error) };
  }
}

// ---------------------------------------------------------------------------
// Candystore's project projection
// ---------------------------------------------------------------------------

/** Ask Candystore to read the registry again. Idempotent; skipped where it is not checked out. */
export async function syncCandystoreProjects(home: string, env: NodeJS.ProcessEnv, apply: boolean): Promise<ProjectionOutcome> {
  const cwd = join(home, "code", "33GOD", "candystore");
  try {
    if (!statSync(cwd).isDirectory()) throw new Error("not a directory");
  } catch {
    return { status: "skipped", detail: `no candystore checkout at ${cwd}` };
  }
  if (!apply) return { status: "planned", detail: `mise run project:sync in ${cwd}` };
  const run = await runChild("mise", ["run", "project:sync"], { cwd, env, timeoutMs: 180_000, maxBuffer: 8 * 1024 * 1024 });
  if (run.error) {
    return (run.error as NodeJS.ErrnoException).code === "ENOENT"
      ? { status: "skipped", detail: "mise is not installed; run `mise run project:sync` in candystore" }
      : { status: "failed", detail: `mise run project:sync: ${run.error.message}` };
  }
  if (run.status !== 0) {
    const tail = `${run.stderr}${run.stdout}`.trim().split("\n").slice(-3).join(" | ").slice(0, 300);
    return { status: "failed", detail: `mise run project:sync exited ${run.status}${tail ? `: ${tail}` : ""}` };
  }
  return { status: "done", detail: "candystore project projection re-synced" };
}
