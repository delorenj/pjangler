// PJAN-247: `pj graveyard` — autopsy dead projects (the pjangler registry by
// default, or directories you name) and rank the corpses worth resurrecting.
import { writeFileSync } from "node:fs";
import type { Command } from "commander";
import { loadProjectRegistry, projectRegistryPath } from "../project/index";
import { git } from "./autopsy";
import { runGraveyard, type RegistryProject } from "./report";
import { statePath } from "./state";

// Byte-compatible with upstream json.dump(obj, f, indent=1): ASCII-only
// escapes (ensure_ascii), no trailing newline, and Python float repr for the
// fields upstream computes as floats (0.0, not 0; 1e-05, not 0.00001), so
// --include-automated stays byte-for-byte with graveyard.py.
const PY_FLOAT_KEYS = new Set(["config_ratio"]);
const PY_FLOAT = "\u0001pyfloat:";

function pyFloatRepr(n: number): string {
  if (Number.isInteger(n)) return `${n}.0`;
  const abs = Math.abs(n);
  if (abs < 1e-4 || abs >= 1e16) return n.toExponential().replace(/e([+-])(\d)$/, "e$10$2");
  return String(n);
}

export function pythonJson(value: unknown): string {
  return JSON.stringify(value, (key, v) => (PY_FLOAT_KEYS.has(key) && typeof v === "number" && Number.isFinite(v) ? PY_FLOAT + pyFloatRepr(v) : v), 1)
    .replace(/"\\u0001pyfloat:([^"]+)"/g, "$1")
    .replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}

function positiveInt(label: string) {
  return (value: string): number => {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 0) throw new Error(`${label} must be a non-negative integer`);
    return n;
  };
}

export function registerGraveyardCli(program: Command): void {
  program
    .command("graveyard")
    .argument("[roots...]", "Directories to scan for git repos (default: every project in the pjangler registry)")
    .description("Autopsy dead projects (the registry, or directories you name): cause of death, patterns, and the corpse most worth resurrecting")
    .option("--registry <location>", "Registry service URL or fixture path (default: http://localhost:8764)")
    .option("--days <n>", "No commits in N days = dead", positiveInt("--days"), 45)
    .option("--json <path>", "Write the full machine-readable report to PATH")
    .option("--include-automated", "Count automated commits as activity (upstream-compatible output)")
    .option("--sweep-min <n>", "Minimum repositories in a seven-day sweep (default: 3)", (value: string) => { const n = positiveInt("--sweep-min")(value); if (n < 1) throw new Error("--sweep-min must be positive"); return n; }, 3)
    .option("--ignore-subject <regex>", "Ignore matching commit subjects (repeatable)", collect, [])
    .option("--include-foreign", "Include repos where you authored <20% of commits (clones, forks, work checkouts)")
    .option("--max <n>", "Stop after N repos", positiveInt("--max"), 60)
    .option("--redact", "Replace project names with project-1..n and hide paths, remotes and other names (for sharing)")
    .option("--me <email>", "Extra email you commit under (repeatable)", collect, [])
    .option("--no-art", "Skip the headstone")
    .option("--state <file>", "State file for relapse watch and necromancer mode (default: $PJ_GRAVEYARD_STATE, else $XDG_CONFIG_HOME/pjangler/graveyard.json)")
    .option("--no-state", "Do not read or write any state file")
    .option("--mark-resurrected <path-or-project-id>", "Record that a project was resurrected today; later scans hold it to that")
    .option("--match <text>", "Necromancer mode: list dead, archived or registered projects that overlap TEXT (no scan)")
    .action((roots: string[], options) => {
      const location = options.registry ?? projectRegistryPath();
      const state = options.state === false ? null : typeof options.state === "string" ? options.state : statePath();
      try {
        process.exitCode = runGraveyard({
          roots,
          days: options.days,
          json: options.json,
          includeForeign: Boolean(options.includeForeign),
          includeAutomated: Boolean(options.includeAutomated),
          sweepMin: options.sweepMin,
          ignoreSubject: options.ignoreSubject,
          max: options.max,
          redact: Boolean(options.redact),
          me: options.me,
          art: options.art !== false,
          state,
          markResurrected: options.markResurrected,
          match: options.match,
        }, {
          out: (line = "") => console.log(line),
          err: (line) => console.error(line),
          now: Date.now() / 1000,
          git,
          registry: () => Object.values(loadProjectRegistry(location).projects).map((p): RegistryProject => ({
            slug: p.slug, name: p.name, repo_path: p.repo_path, status: p.status, description: p.description,
          })),
          writeJson: (path, value) => writeFileSync(path, pythonJson(value)),
        });
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        if (options.json) console.log(JSON.stringify({ ok: false, error }, null, 2));
        else console.error(`graveyard failed: ${error}`);
        process.exitCode = 1;
      }
    });
}
