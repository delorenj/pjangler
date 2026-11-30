import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { build, buildSync } from "esbuild";
import { hermeticEnv } from "./hermetic-env.mjs";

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
// tests/ must not import esbuild or spawn its CLI anywhere else: the guard
// (check:bundle-sourcemaps, tests/pjan-157-bundle-sourcemap-guard.mjs) fails
// any test file that does, naming the file.

function resolveOptions(options) {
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
 * suite needs beyond the defaults (--external:x, --banner:js=..., --define:...).
 */
export function esbuildArgs(entries, { outfile, outdir, format = "esm", packages = "external", extra = [] } = {}) {
  if ((outfile === undefined) === (outdir === undefined)) throw new Error("esbuildArgs: pass exactly one of outfile or outdir");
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
  return spawnSync(ESBUILD_BIN, esbuildArgs(entries, options), { encoding: "utf8", ...spawnOptions, env });
}
