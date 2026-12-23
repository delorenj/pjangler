import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

export interface BindingRequest {
  principal: { agent_id: string; plane_member_uuid: string };
  identity: { harness: string; native_session_id: string; session_incarnation: string; certified: boolean };
  turn: number | "current";
  as_of_binding_rev?: number;
}
export type BindingResult = { status: "bound" | "unbound" | "pending" | "unknown"; [key: string]: unknown };
export interface LookupOptions { executable?: string; timeoutMs?: number; signal?: AbortSignal; env?: NodeJS.ProcessEnv; }
const LIMIT = 65536;
const uuid = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
const ticketPattern = new RegExp(`^plane:${uuid}:${uuid}$`);
const sources = new Set(["explicit", "correction", "late_repair", "dispatch", "claim", "inherited", "match"]);
const positive = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;
const text = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.trim() === v;
const unknown = (diagnostic: string): BindingResult => ({ status: "unknown", diagnostic });

/** Read only; the caller supplies identity certified by ASM, not inferred from cwd. */
export async function lookupBinding(input: BindingRequest, options: LookupOptions = {}): Promise<BindingResult> {
  const id = input?.identity;
  const p = input?.principal;
  if (!id || id.certified !== true || !text(id.harness) || !text(id.native_session_id) || !text(id.session_incarnation) || id.session_incarnation === "uncertified" || id.harness.includes(":") || !/^[^:]+:.+$/.test(id.session_incarnation) || !p || !text(p.agent_id) || !text(p.plane_member_uuid)) return unknown("uncertified_identity");
  if (!(input.turn === "current" || positive(input.turn)) || (input.as_of_binding_rev !== undefined && !positive(input.as_of_binding_rev))) return unknown("bad_request");
  const request = { principal: { agent_id: p.agent_id, plane_member_uuid: p.plane_member_uuid }, binding_key: `${id.harness}:${id.native_session_id}:${id.session_incarnation}`, turn: input.turn, ...(input.as_of_binding_rev === undefined ? {} : { as_of_binding_rev: input.as_of_binding_rev }) };
  const body = JSON.stringify(request);
  if (Buffer.byteLength(body) > LIMIT) return unknown("input_oversized");
  if (options.signal?.aborted) return unknown("cancelled");
  return new Promise((resolve) => {
    let done = false;
    let stdout: Buffer[] = [], size = 0, stderrSize = 0;
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(options.executable ?? "krebs", ["authority", "binding", "--json"], { shell: false, detached: process.platform !== "win32", stdio: ["pipe", "pipe", "pipe"], env: options.env });
    } catch {
      resolve(unknown("spawn_error"));
      return;
    }
    const terminate = () => {
      try { if (child.pid && process.platform !== "win32") process.kill(-child.pid, "SIGKILL"); else child.kill("SIGKILL"); } catch { /* already exited */ }
      child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy();
    };
    const finish = (result: BindingResult, kill = false) => {
      if (done) return;
      done = true; clearTimeout(timer); options.signal?.removeEventListener("abort", abort);
      if (kill) terminate();
      resolve(result);
    };
    const abort = () => finish(unknown("cancelled"), true);
    const timer = setTimeout(() => finish(unknown("timeout"), true), Math.max(1, Math.min(options.timeoutMs ?? 5000, 30000)));
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) abort();
    child.on("error", (err: NodeJS.ErrnoException) => finish(unknown(err.code === "ENOENT" ? "missing_executable" : "spawn_error"), true));
    child.stdin.on("error", () => {});
    child.stdout.on("data", (chunk: Buffer) => { size += chunk.length; if (size > LIMIT) finish(unknown("output_oversized"), true); else stdout.push(chunk); });
    child.stderr.on("data", (chunk: Buffer) => { stderrSize += chunk.length; if (stderrSize > LIMIT) finish(unknown("output_oversized"), true); });
    child.on("close", (code) => {
      if (done) return;
      if (code !== 0) return finish(unknown(({ 1: "internal_error", 2: "bad_request", 3: "refused_or_conflict", 4: "upstream_unknown" } as Record<number, string>)[code ?? -1] ?? "nonzero_exit"));
      let value: any;
      try { value = JSON.parse(Buffer.concat(stdout).toString("utf8")); } catch { return finish(unknown("malformed_response")); }
      if (!value || typeof value !== "object" || Array.isArray(value) || !["bound", "unbound", "pending", "unknown"].includes(value.status)) return finish(unknown("invalid_response"));
      if (value.status === "bound") {
        if (!text(value.ticket_key) || !ticketPattern.test(value.ticket_key) || !sources.has(value.source) || !positive(value.binding_rev) || !positive(value.from_turn) || !(value.to_turn === null || (positive(value.to_turn) && value.to_turn > value.from_turn)) || !value.evidence || typeof value.evidence !== "object" || Array.isArray(value.evidence)) return finish(unknown("invalid_bound_response"));
        if ((request.as_of_binding_rev !== undefined && value.binding_rev > request.as_of_binding_rev) || (request.turn !== "current" && (request.turn < value.from_turn || (value.to_turn !== null && request.turn >= value.to_turn)))) return finish(unknown("invalid_bound_response"));
      }
      finish(value as BindingResult);
    });
    if (!done) child.stdin.end(body);
  });
}
