// The door from pj to the crank system of record (Postgres), which delorenj/crank owns. pj never
// talks to that database: it calls the `crank` command. Recording a change is best effort, because
// turning crank on or off must work while the ledger is down (crank keeps the write and replays it).

import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { CrankPolicyError, loadPolicy } from "./policy";

export const LEDGER_VIEWS = ["history", "goals", "flags", "periods", "stats"] as const;
export type LedgerView = (typeof LEDGER_VIEWS)[number];

export function crankBin(env: NodeJS.ProcessEnv = process.env): string {
  return env.CRANK_BIN?.trim() || join(env.HOME?.trim() || homedir(), ".local", "bin", "crank");
}

/** Record this project's crank as it now stands: on at an interval, or off. Safe to repeat. */
export function recordPeriod(project: { root: string; slug: string }, env: NodeJS.ProcessEnv = process.env): void {
  try {
    const policy = loadPolicy(project.root);
    const args = policy.enabled ? ["open", "--interval", policy.interval] : ["close"];
    spawnSync(crankBin(env), ["period", ...args, "--root", project.root, "--project", project.slug], { stdio: "ignore", timeout: 15_000, env });
  } catch {
    // the next fire of a live session records the period anyway
  }
}

/** Print one ledger view. Returns the exit code. */
export function showLedger(view: LedgerView, args: string[], env: NodeJS.ProcessEnv = process.env): number {
  const run = spawnSync(crankBin(env), [view, ...args], { stdio: "inherit", env });
  if (run.error) throw new CrankPolicyError(`the crank command is not installed at ${crankBin(env)} (it ships with delorenj/crank)`);
  return run.status ?? 1;
}
