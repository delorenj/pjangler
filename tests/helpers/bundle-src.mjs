import { spawnSync } from "node:child_process";
import { existsSync, realpathSync, symlinkSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { build, buildSync } from "esbuild";
import { hermeticEnv, hermeticScratch } from "./hermetic-env.mjs";

export const ESBUILD_BIN = join(resolve(import.meta.dirname, "..", ".."), "node_modules", ".bin", "esbuild");

// The one place a test bundles code with esbuild (PJAN-157).
//
// A suite that bundles src/ and runs the bundle only counts toward `c8` when
// the bundle carries a source map: without one V8 reports the bundle file, c8
// has nothing to remap it onto, and every src/ function the suite exercised is
// invisible. About 50 suites shipped without a map and hid ~300 functions
// (functions 78% reported, ~90% real). The map is inline so nothing lands in
// the tree, and .c8rc.json's `exclude-after-remap` makes c8 filter by the
// remapped src/ path, so a bundle in a scratch dir outside the repo counts too.
//
// Make the map impossible to forget instead of remembered per suite:
//
//   bundleSrc({ entryPoints: [...], outfile, format: "esm" })   // JS API, sync
//   await bundleSrcAsync({ ... })                                // JS API, async
//   bundleSrcCli([entry], { outfile })                           // the esbuild CLI, hermetic env
//   spawnSync(ESBUILD_BIN, esbuildArgs([entry], { outfile }), ...) // when a suite must own the spawn
//
// Defaults: bundle, platform node, format esm, packages external (the shipped
// CLI is built the same way, and Node resolves bare imports from the repo's
// node_modules), logLevel warning, sourcemap inline. A suite's own options win,
// except sourcemap, which is always inline: a suite that asks for another value
// or "false" is a bug the guard (scripts/check-bundle-sourcemaps.mjs) exists
// to catch, so the helper refuses it here too.
//
// Tree shaking stays at esbuild's default (on). PJAN-157 measured the whole
// suite both ways: with it off the denominators did not move (44,993 statements
// either way, so tree shaking inflates nothing) while the credited lines fell
// from 95.42% to 93.77% and functions from 92.20% to 91.46%, because the
// unshaken dead code of one bundle is reported uncovered against the same src/
// range another bundle ran.
//
// `packages: "bundle"` is the opt-out of externalising node_modules, for the
// one suite that needs a self-contained bundle.
//
// A bundle must NOT be written under node_modules (PJAN-241). Node keeps no
// source-map cache for a module whose path contains node_modules, so a bundle in
// node_modules/.cache carries its inline map for nothing: c8 cannot remap it to
// src/*.ts and credits the suite with no coverage at all (measured in PJAN-159:
// pjan-141-142 reported 0 files; skill-roots.ts read 50/63 as-is and 67/67 once
// its bundles were moved). Every helper below therefore REFUSES an outfile or
// outdir with a node_modules segment. It refuses rather than silently relocating
// because the caller owns the path: it reads the file back, imports it, hands it
// to a child and removes it, and a bundle that quietly landed somewhere else
// would leave those steps pointing at a file that does not exist. A throw names
// the fix at the one line that is wrong. bundleDir() is that fix: a scratch dir
// outside node_modules (and outside any git work tree) with a node_modules link
// beside the bundle, so the externalised bare imports still resolve.
//
//   const dir = bundleDir("pjan-123-");           // remove it with rmSync(dir, { recursive: true, force: true })
//   bundleSrc({ ..., outfile: join(dir, "x.mjs") });
//
// tests/ must not import esbuild or spawn its CLI anywhere else: the guard
// (check:bundle-sourcemaps, tests/pjan-157-bundle-sourcemap-guard.mjs) fails
// any test file that does, naming the file.

/** The path with its nearest existing ancestor resolved through symlinks (the rest, not yet created, stays lexical). */
function realish(path) {
  let head = path;
  const tail = [];
  while (!existsSync(head) && dirname(head) !== head) { tail.unshift(head.slice(dirname(head).length + 1)); head = dirname(head); }
  let real = head;
  try { real = realpathSync(head); } catch { /* keep the lexical head */ }
  return join(real, ...tail);
}

/**
 * Throw when `path` has a node_modules segment (see PJAN-241 above), judged lexically and again after resolving
 * symlinks in the nearest existing ancestor, so an alias to node_modules is refused too. `who` names the caller;
 * `base` is what a relative path resolves against (the process cwd by default; the spawn cwd or absWorkingDir
 * when the bundler runs elsewhere).
 */
function refuseNodeModules(who, path, base = process.cwd()) {
  if (path === undefined) return;
  const absolute = resolve(base, String(path));
  if (absolute.split(sep).includes("node_modules") || realish(absolute).split(sep).includes("node_modules")) {
    throw new Error(
      `${who}: refusing to write a bundle under node_modules (${path}). Node keeps no source map for modules under node_modules, `
        + "so c8 cannot remap the bundle to src/ and the suite's coverage is lost. Use bundleDir() from tests/helpers/bundle-src.mjs "
        + "for the bundle's directory: it is outside node_modules and links node_modules so externals still resolve.",
    );
  }
}

/**
 * A fresh scratch directory for bundles: outside node_modules and outside any git work tree (hermeticScratch),
 * with a node_modules link to the repo's so a bundle written here resolves its external bare imports. The caller
 * removes it (rmSync(dir, { recursive: true, force: true })) the way it removed its old bundle file.
 */
export function bundleDir(prefix) {
  const dir = hermeticScratch(prefix);
  symlinkSync(join(resolve(import.meta.dirname, "..", ".."), "node_modules"), join(dir, "node_modules"), "dir");
  return dir;
}

function resolveOptions(options) {
  for (const path of [options.outfile, options.outdir]) refuseNodeModules("bundleSrc", path, options.absWorkingDir ?? process.cwd());
  const { packages = "external", sourcemap, ...rest } = options;
  if (sourcemap !== undefined && sourcemap !== "inline") {
    throw new Error(`bundleSrc: sourcemap must be "inline" (got ${JSON.stringify(sourcemap)}); c8 cannot see a bundle without one`);
  }
  return {
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "warning",
    ...rest,
    ...(packages === "bundle" ? {} : { packages }),
    sourcemap: "inline",
  };
}

export function bundleSrc(options) {
  return buildSync(resolveOptions(options));
}

export function bundleSrcAsync(options) {
  return build(resolveOptions(options));
}

/**
 * Argument list for the esbuild CLI, same defaults as bundleSrc (esbuild's CLI already logs warnings). `entries` is a
 * path or a list of them; give `outfile` or `outdir`; `extra` holds the flags a
 * suite needs beyond the defaults (--external:x, --banner:js=..., --define:...; not --outfile/--outdir). `cwd` is where a relative
 * outfile/outdir resolves (bundleSrcCli passes its spawn cwd).
 */
export function esbuildArgs(entries, { outfile, outdir, format = "esm", packages = "external", extra = [], cwd = process.cwd() } = {}) {
  if ((outfile === undefined) === (outdir === undefined)) throw new Error("esbuildArgs: pass exactly one of outfile or outdir");
  const override = extra.find((flag) => /^--out(file|dir)=/.test(flag));
  if (override !== undefined) throw new Error(`esbuildArgs: ${override} in extra would override the checked outfile/outdir; pass it as outfile or outdir`);
  refuseNodeModules("esbuildArgs", outfile ?? outdir, cwd);
  return [
    ...(Array.isArray(entries) ? entries : [entries]),
    "--bundle", ...(packages === "bundle" ? [] : [`--packages=${packages}`]), "--platform=node", `--format=${format}`, "--sourcemap=inline",
    outfile !== undefined ? `--outfile=${outfile}` : `--outdir=${outdir}`,
    ...extra,
  ];
}

/**
 * Run the esbuild CLI with esbuildArgs() under a hermetic child env and return
 * the spawnSync result (status, stdout, stderr). `spawnOptions` (cwd, maxBuffer,
 * a hermeticEnv() of its own) override the defaults.
 */
export function bundleSrcCli(entries, options, { env = hermeticEnv(), ...spawnOptions } = {}) {
  return spawnSync(ESBUILD_BIN, esbuildArgs(entries, { cwd: spawnOptions.cwd ?? process.cwd(), ...options }), { encoding: "utf8", ...spawnOptions, env });
}
