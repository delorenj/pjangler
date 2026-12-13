// Adapted from project-graveyard, Apache-2.0.
import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve, sep } from "node:path";

const skip = new Set(["node_modules", ".venv", "venv", ".tox", "vendor", ".cache", "Library", "__pycache__", ".npm", ".cargo", "go", ".local", ".Trash", "dist", "build"]);
const markers = new Set(["package.json", "pyproject.toml", "requirements.txt", "go.mod", "Cargo.toml", "Gemfile", "composer.json", "index.html"]);
export function canonical(path: string): string {
  const expanded = path === "~" ? homedir() : path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
  try { return realpathSync(expanded); } catch { return resolve(expanded); }
}
function walk(root: string, visit: (path: string, names: string[]) => boolean): void {
  function descend(path: string, depth: number): void {
    if (depth > 4) return;
    try {
      const entries = readdirSync(path, { withFileTypes: true });
      if (!visit(path, entries.filter(e => {
        if (e.isDirectory()) return false;
        if (!e.isSymbolicLink()) return true;
        try { return !statSync(join(path, e.name)).isDirectory(); } catch { return true; }
      }).map(e => e.name))) return;
      for (const entry of entries) if (entry.isDirectory() && !entry.name.startsWith(".") && !skip.has(entry.name)) descend(join(path, entry.name), depth + 1);
    } catch { /* inaccessible directories are not scannable */ }
  }
  try { if (statSync(root).isDirectory()) descend(root, 0); } catch { /* missing root */ }
}
/** Python str ordering: by code point, not UTF-16 unit (they differ for astral vs U+E000-U+FFFF). */
export function codePointCompare(a: string, b: string): number {
  const A = [...a], B = [...b];
  for (let i = 0; i < Math.min(A.length, B.length); i++) {
    const d = A[i]!.codePointAt(0)! - B[i]!.codePointAt(0)!;
    if (d) return d;
  }
  return A.length - B.length;
}
/** Python sorted(Path): compares the path's parts list, each part by code point. */
export function pathCompare(a: string, b: string): number {
  const A = a.split(sep), B = b.split(sep);
  for (let i = 0; i < Math.min(A.length, B.length); i++) {
    const d = codePointCompare(A[i]!, B[i]!);
    if (d) return d;
  }
  return A.length - B.length;
}
export function findRepos(roots: string[]): string[] {
  const result = new Set<string>();
  for (const input of roots) walk(canonical(input), path => {
    if (existsSync(join(path, ".git"))) result.add(canonical(path));
    return true;
  });
  return [...result].sort(pathCompare);
}
export function findUnversioned(roots: string[], repos: string[]): string[] {
  const found = new Set<string>();
  for (const input of roots) {
    const root = canonical(input);
    walk(root, (path, names) => {
      const p = canonical(path);
      if (repos.some(r => p === r || p.startsWith(r + sep))) return false;
      if (path !== root && names.some(n => markers.has(n)) && !existsSync(join(path, ".git"))) {
        found.add(p); return false;
      }
      return true;
    });
  }
  return [...found].sort(pathCompare);
}
export const pathName = basename;
