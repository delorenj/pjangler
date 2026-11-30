// PJAN-197: what a suite does when the kernel's per-thread scheduler accounting
// (/proc/self/schedstat) cannot be read, decided once and testable without a
// second operating system.
//
// The blocked-time checks in tests/pjan-77-notebook-hooks-capture.ts need it to
// tell "the hook blocked" from "a neighbour held the CPU". Without it they
// cannot run, and a check that did not run is not coverage:
//
// - Linux always has the file for a normal kernel (CONFIG_SCHED_INFO is on in
//   every mainstream distribution kernel and in the CI images). A Linux host
//   without it is a broken environment, so the check FAILS: the suite must not
//   quietly lose a gate on the one platform that can run it.
// - Anywhere else the file does not exist; the check is SKIPPED with a reason
//   (a node:test skip, which the runner reports), never passed. CPU-time p95
//   and the wall-clock fastest-sample checks still run on every platform; only
//   the third measure is missing, and that is reduced coverage, not equivalent
//   coverage.
/**
 * @param {{ platform: string, available: boolean }} input
 * @returns {{ action: "check" } | { action: "fail", reason: string } | { action: "skip", reason: string }}
 */
export function blockedTimePolicy({ platform, available }) {
  if (available) return { action: "check" };
  if (platform === "linux") {
    return { action: "fail", reason: "/proc/self/schedstat is unreadable on Linux (no CONFIG_SCHED_INFO, or /proc is hidden): the blocked-time check cannot run, and a missing gate is a failure here, not a pass" };
  }
  return { action: "skip", reason: `no /proc/self/schedstat on ${platform}: blocked-time check NOT run (CPU p95 and fastest-wall still ran); reduced coverage, not equivalent` };
}
