// pj's one door to crank (delorenj/crank). pj is the control surface: it writes the project's crank
// block and knows projects and panes. Bindings, fires, policy resolution and the ledger belong to the
// `crank` command, and everything pj needs from them goes through here.

import { spawn, spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";

export const LEDGER_VIEWS = ["history", "goals", "flags", "periods", "stats"] as const;
export type LedgerView = (typeof LEDGER_VIEWS)[number];

/** A refusal with a message meant for the operator as it stands. */
export class CrankPolicyError extends Error {}

export function crankBin(env: NodeJS.ProcessEnv = process.env): string {
  return env.CRANK_BIN?.trim() || join(env.HOME?.trim() || homedir(), ".local", "bin", "crank");
}

const missing = () => new CrankPolicyError(`the crank command is not installed at ${crankBin()} (it ships with delorenj/crank)`);

/** Hand the terminal to crank. Returns its exit code. */
export function forwardCrank(args: string[]): number {
  const run = spawnSync(crankBin(), args, { stdio: "inherit" });
  if (run.error) throw missing();
  return run.status ?? 1;
}

const DEADLINE_MS = 60_000;

/** Run crank and collect what it prints. `failure` is set when it exited non-zero, or gave no answer in a
 *  minute: the dashboard must never hang on it. */
export function runCrank(args: string[], input = ""): Promise<{ stdout: string; failure?: string }> {
  return new Promise((done, reject) => {
    const child = spawn(crankBin(), args, { stdio: "pipe", timeout: Number(process.env.CRANK_DEADLINE_MS) || DEADLINE_MS, killSignal: "SIGKILL" });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.stdin.on("error", () => {}); // crank may exit without reading it
    child.on("error", () => reject(missing()));
    child.on("close", (code) => {
      const why = child.killed ? `crank ${args[0]} was stopped: no answer in time` : stderr.trim().replace(/^✗ /, "") || `crank ${args[0]} exited ${code}`;
      done(code === 0 ? { stdout } : { stdout, failure: why });
    });
    child.stdin.end(input);
  });
}

export async function crankJson<T>(args: string[], input?: string): Promise<T> {
  const { stdout, failure } = await runCrank([...args, "--json"], input);
  if (failure) throw new CrankPolicyError(failure);
  return JSON.parse(stdout) as T;
}

/** Record this project's crank as it now stands. Best effort: turning crank on or off must work while
 *  the ledger is down, and the next fire of a live session records the period anyway. */
export async function recordPeriod(project: { root: string; slug: string }, policy: { enabled: boolean; interval: string }): Promise<void> {
  const change = policy.enabled ? ["open", "--interval", policy.interval] : ["close"];
  await runCrank(["period", ...change, "--root", project.root, "--project", project.slug]).catch(() => {});
}
