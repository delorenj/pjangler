import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface ScanEntry { name: string; path: string; cause?: string; pulse?: number; project_id?: string }
export interface GraveyardState {
  resurrections: Array<{ path: string; name: string; date: string }>;
  last_scan: null | { date: string; roots: string[]; dead: ScanEntry[]; alive: ScanEntry[]; finished: ScanEntry[]; archived?: ScanEntry[]; unversioned: ScanEntry[] };
}
export function statePath(env: NodeJS.ProcessEnv = process.env): string {
  return env.PJ_GRAVEYARD_STATE || join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "pjangler", "graveyard.json");
}
export function readState(path: string): GraveyardState {
  if (!existsSync(path)) return { resurrections: [], last_scan: null };
  const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<GraveyardState>;
  if (!raw || typeof raw !== "object") throw new Error("invalid graveyard state");
  return { resurrections: raw.resurrections ?? [], last_scan: raw.last_scan ?? null };
}
export function writeState(path: string, state: GraveyardState): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(state, null, 1) + "\n");
}
export function tokens(text: string): Set<string> {
  return new Set(text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(t => t.length >= 3));
}
export function overlaps(a: string, b: string): boolean {
  const other = tokens(b); return [...tokens(a)].some(t => other.has(t));
}
export function initHint(name: string): void {
  try {
    const state = readState(statePath());
    const hit = [...(state.last_scan?.dead ?? []), ...(state.last_scan?.archived ?? [])]
      .find(r => overlaps(name, `${r.name} ${r.project_id ?? ""}`));
    if (hit) {
      const evidence = [hit.cause, hit.pulse === undefined ? undefined : `pulse ${hit.pulse}`].filter(Boolean).join(", ");
      console.error(`graveyard: you already started something like this — ${hit.name}${evidence ? ` (${evidence})` : ""}. See: pj graveyard --match ${name}`);
    }
  } catch { /* advice never blocks init */ }
}
