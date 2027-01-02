import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { hermeticEnv, suiteGrants } from "./helpers/hermetic-env.mjs";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { installerFingerprint, VERIFIED_BMAD_INSTALLERS, type BmadInstallerPackage } from "../src/bmad/verified-installers";
import { BMAD_INSTALLER_VERSION, resolveBmadInstallerPackage } from "../src/parity/rules";

// PJAN-180 REAL-INSTALLER ORACLE (network/cache-backed; fails, never skips).
//
// 1. Every fingerprint in VERIFIED_BMAD_INSTALLERS reproduces from its version,
//    and the production pin is listed (bumping the pin without verifying fails).
//    The list gates the targeted `_bmad/scripts` restore: a package outside it
//    never has its bytes trusted.
// 2. PJ_BMAD_INSTALLER resolves: a fake script is declined as unverified, a real
//    package entry resolves to its package.
//
// Usage: node tests/pjan-180-surface-oracle.mjs [--version <v>] [--print-fingerprint]
const argv = process.argv.slice(2);
const only = argv.includes("--version") ? argv[argv.indexOf("--version") + 1] : undefined;
const printFingerprint = argv.includes("--print-fingerprint");
if (argv.includes("--version") && !only) throw new Error("--version needs a value");

const scratch = realpathSync(mkdtempSync("/tmp/pjan-180-oracle-"));
const home = join(scratch, "home");
process.env.HOME = home;
process.env.XDG_STATE_HOME = join(scratch, "state");
process.env.XDG_CONFIG_HOME = join(scratch, "config");
process.env.TMPDIR = join(scratch, "tmp");
process.env.GIT_CEILING_DIRECTORIES = "/tmp";
process.env.CI = "true";
process.env.NO_COLOR = "1";
process.env.FORCE_COLOR = "0";
delete process.env.PJ_BMAD_INSTALLER;
delete process.env.BMAD_EXTERNAL_MODULES_CACHE;
for (const dir of [home, process.env.XDG_CONFIG_HOME, process.env.TMPDIR]) mkdirSync(dir!, { recursive: true });
/**
 * The real installer's env: the oracle's own isolation above, named key by key
 * (PJAN-193), plus exactly what SUITE_PASSTHROUGH grants this suite's launcher
 * (PJAN-198, one source of truth): the GitHub token and the TLS trust anchors
 * (SSL_CERT_FILE / NODE_EXTRA_CA_CERTS, the PJAN-196 TLS decision). npm's cache
 * is $HOME/.npm, i.e. the scratch home above, cold like a CI runner.
 */
const installerEnv = () => hermeticEnv({
  HOME: home, XDG_STATE_HOME: process.env.XDG_STATE_HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
  TMPDIR: process.env.TMPDIR, GIT_CEILING_DIRECTORIES: "/tmp", CI: "true", FORCE_COLOR: "0", NO_COLOR: "1",
  npm_config_update_notifier: "false", npm_config_fund: "false",
}, { pass: suiteGrants("tests/pjan-180-surface-oracle.mjs", { required: true }) });

// PJAN-198 (acceptance 3): a cheap probe mode that skips the 30-minute network
// run and answers one question through the REAL env chain — launcher preamble
// -> launcher's SUITE_GRANTS forwarding -> this bundled child -> installerEnv()
// — namely which names the installer child would actually receive.
// tests/pjan-198-installer-env-sentinel.mjs plants sentinel trust anchors and
// reads them back from a grandchild spawned with exactly installerEnv().
if (argv.includes("--probe-env")) {
  const probe = spawnSync(
    process.execPath,
    ["-e", "process.stdout.write(JSON.stringify({ SSL_CERT_FILE: process.env.SSL_CERT_FILE ?? null, NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS ?? null, HTTP_PROXY: process.env.HTTP_PROXY ?? null, PJAN198_UNGRANTED: process.env.PJAN198_UNGRANTED ?? null }))"],
    { env: installerEnv(), encoding: "utf8" },
  );
  if (probe.status !== 0) throw new Error(`PJAN-180 env probe child failed: ${probe.stderr}`);
  console.log(`PROBE_ENV ${probe.stdout.trim()}`);
  process.exit(0);
}
const put = (path: string, text: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
let checks = 0;
const pass = (label: string) => { checks++; console.log(`PASS ${label}`); };

function fail(message: string): never {
  throw new Error(`PJAN-180 SURFACE ORACLE FAILED: ${message}`);
}

// ---------------------------------------------------------------------------
// The installer under test
// ---------------------------------------------------------------------------

async function resolvePackage(version: string): Promise<Required<Pick<BmadInstallerPackage, "root" | "entry" | "version">>> {
  const pkg = await resolveBmadInstallerPackage(version);
  if (!pkg.root || !pkg.entry || !pkg.version) fail(`bmad-method@${version} did not resolve: ${pkg.reason}`);
  return { root: pkg.root, entry: pkg.entry, version: pkg.version };
}

try {
  // 1. Fingerprints.
  const listed = Object.entries(VERIFIED_BMAD_INSTALLERS);
  const versions = only ? [only] : [...new Set([BMAD_INSTALLER_VERSION, ...listed.map(([, version]) => version)])];
  if (!only) {
    for (const [fingerprint, version] of listed) {
      const actual = installerFingerprint((await resolvePackage(version)).root);
      if (actual !== fingerprint) fail(`bmad-method ${version} fingerprint ${actual} does not reproduce the listed ${fingerprint}`);
    }
    const pin = installerFingerprint((await resolvePackage(BMAD_INSTALLER_VERSION)).root);
    if (!Object.hasOwn(VERIFIED_BMAD_INSTALLERS, pin)) {
      fail(`the production pin bmad-method ${BMAD_INSTALLER_VERSION} (installer ${pin}) is not in VERIFIED_BMAD_INSTALLERS; run mise run bmad:verify-surface ${BMAD_INSTALLER_VERSION}`);
    }
    pass(`fingerprints: ${listed.length} listed installer(s) reproduce and the pin ${BMAD_INSTALLER_VERSION} is verified`);
  }

  for (const version of versions) {
    const pkg = await resolvePackage(version);
    const fingerprint = installerFingerprint(pkg.root);
    console.log(`-- bmad-method ${pkg.version} installer ${fingerprint.slice(0, 12)} (${pkg.root})`);

    // E7 PJ_BMAD_INSTALLER: a fake script is declined; the real entry resolves.
    {
      const fake = join(scratch, "fake-installer.mjs");
      put(fake, "#!/usr/bin/env node\nprocess.exit(0);\n");
      process.env.PJ_BMAD_INSTALLER = fake;
      try {
        const resolved = await resolveBmadInstallerPackage(version);
        // PJAN-166 (9b89ef7) classifies the decline: an unverifiable package, not a resolution miss.
        assert.deepEqual(resolved, { reason: "PJ_BMAD_INSTALLER is not a bmad-method package", failure: "unverified" });
        process.env.PJ_BMAD_INSTALLER = pkg.entry;
        assert.deepEqual(await resolveBmadInstallerPackage(version), { root: pkg.root, entry: pkg.entry, version: pkg.version });
      } finally { delete process.env.PJ_BMAD_INSTALLER; }
    }
    pass(`${version} E7 PJ_BMAD_INSTALLER fake script is declined; the real entry resolves to its package`);

    if (printFingerprint) console.log(`VERIFIED_BMAD_INSTALLERS entry: "${fingerprint}": "${pkg.version}",`);
  }
  console.log(`PJAN-180 surface oracle: ${checks} checkpoint groups passed`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
