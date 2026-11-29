#!/usr/bin/env python3
"""Bounded PJAN-57 evidence-only recheck; run at the ticket worktree root.

Uses heavy + bubblewrap: the host is read-only except this worktree and a private
scratch directory. /tmp is a bind of private scratch (not the host's /tmp), since
the existing hermetic suite explicitly chooses /tmp. No source test is modified.
GitHub auth is read into memory for the two real installer contracts only.
"""
import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import socket
import subprocess
import tempfile
import time

ROOT = Path.cwd().resolve()
HERE = Path(__file__).resolve().parent
assert HERE.is_relative_to(ROOT), "run from this ticket worktree"
SCRATCH_BASE = Path.home() / ".hermes/profiles/pjangler-pm/cache/scratch"
SCRATCH = Path(tempfile.mkdtemp(prefix="pjan57-recheck-", dir=SCRATCH_BASE))
for name in ("tmp", "home", "npm-cache", "pgsocket"):
    (SCRATCH / name).mkdir()
ENV = {k: v for k, v in os.environ.items() if k in ("PATH", "LANG", "LC_ALL", "USER", "LOGNAME", "TZ", "DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR")}
ENV.update(HOME=str(SCRATCH / "home"), TMPDIR=str(SCRATCH / "tmp"), PYTHONDONTWRITEBYTECODE="1", GIT_CONFIG_GLOBAL="/dev/null", GIT_CONFIG_NOSYSTEM="1", npm_config_cache=str(SCRATCH / "npm-cache"), npm_config_fund="false", npm_config_update_notifier="false", PJ_SKIP_KREBS_SCOPE="1", PJ_PROJECT_REGISTRY=str(SCRATCH / "registry.yaml"))
for kind, suffix in (("CONFIG", ".config"), ("DATA", ".local/share"), ("STATE", ".local/state"), ("CACHE", ".cache")):
    ENV[f"XDG_{kind}_HOME"] = str(SCRATCH / "home" / suffix)
# heavy needs the actual user bus; these are plumbing, not fixture credentials.
BOX = ["bwrap", "--die-with-parent", "--ro-bind", "/", "/", "--bind", str(ROOT), str(ROOT), "--bind", str(SCRATCH), str(SCRATCH), "--bind", str(SCRATCH / "tmp"), "/tmp", "--dev-bind", "/dev", "/dev", "--proc", "/proc", "--chdir", str(ROOT), "--"]
MANIFEST = {"target": subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip(), "started_at": datetime.datetime.now(datetime.timezone.utc).isoformat(), "package_version": json.loads((ROOT / "package.json").read_text())["version"], "sandbox": "heavy; bubblewrap host read-only except ticket worktree and private scratch; /tmp bound to private scratch; clean HOME/XDG/Git/npm; private trust-auth PostgreSQL; no credential files", "receipts": []}
TOKEN = ""

def clean(text):
    if TOKEN:
        text = text.replace(TOKEN, "<REDACTED_GITHUB_TOKEN>")
    for old, new in sorted(((str(ROOT), "<REPO>"), (str(SCRATCH), "<SCRATCH>"), (str(Path.home()), "<HOME>")), key=lambda p: -len(p[0])):
        text = text.replace(old, new)
    text = re.sub(r"\x1b\[[0-9;]*[a-zA-Z]", "", text)
    return text

def save():
    (HERE / "manifest.json").write_text(clean(json.dumps(MANIFEST, indent=2)) + "\n")

def run(name, command, timeout=300, extra=None):
    start = time.monotonic()
    env = {**ENV, **(extra or {})}
    raw_path = SCRATCH / f"{name}.raw"
    with raw_path.open("wb") as output:
        p = subprocess.Popen(["heavy", *BOX, *command], env=env, stdout=output, stderr=subprocess.STDOUT, start_new_session=True)
        timed_out = False
        try:
            code = p.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            timed_out = True
            os.killpg(p.pid, signal.SIGTERM)
            try:
                p.wait(timeout=10)
            except subprocess.TimeoutExpired:
                os.killpg(p.pid, signal.SIGKILL)
                p.wait()
            code = 124
    raw = raw_path.read_bytes()
    text = clean(raw.decode(errors="replace"))
    # Keep real error headers, suite statuses, totals and trailers; hash raw bytes.
    bounded = len(text) > 90000
    if bounded:
        text = text[:45000] + "\n[receipt bounded: middle omitted; original byte count and SHA-256 below in manifest]\n" + text[-45000:]
    log = HERE / f"{name}.txt"
    log.write_text(text)
    (HERE / f"{name}.exit").write_text(f"{code}\n")
    row = {"name": name, "command": command, "exit": code, "timeout_seconds": timeout, "timed_out": timed_out, "duration_seconds": round(time.monotonic()-start, 2), "raw_bytes": len(raw), "raw_sha256": hashlib.sha256(raw).hexdigest(), "receipt_sha256": hashlib.sha256(log.read_bytes()).hexdigest(), "bounded": bounded}
    MANIFEST["receipts"].append(row)
    save()
    print(f"{name}: exit {code}; {row['duration_seconds']}s", flush=True)
    return code

save()
pg_started = False
pg_bin = ""
try:
    if run("dependencies", ["npm", "ci", "--ignore-scripts"], 300):
        raise RuntimeError("dependency installation blocked checks")
    run("toolchain", ["sh", "-c", "node --version; npm --version; copier --version; git submodule status; git status --short"], 30)
    pg_bin = subprocess.check_output(["pg_config", "--bindir"], env=ENV, text=True).strip()
    if run("pg-init", [pg_bin + "/initdb", "-D", str(SCRATCH / "pgdata"), "--auth=trust", "--no-locale", "--encoding=UTF8"], 30):
        raise RuntimeError("private PostgreSQL initialization failed")
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    if run("pg-start", [pg_bin + "/pg_ctl", "-D", str(SCRATCH / "pgdata"), "-l", str(SCRATCH / "postgres-output"), "-o", f"-h 127.0.0.1 -p {port} -k {SCRATCH / 'pgsocket'}", "-w", "start"], 30):
        raise RuntimeError("private PostgreSQL start failed")
    pg_started = True
    ENV.update(PGHOST="127.0.0.1", PGPORT=str(port), PGUSER="delorenj", PGDATABASE="postgres", PJ_TEST_ADMIN_DATABASE="postgres", PJANGLER_REQUIRE_DISPOSABLE_POSTGRES="1")
    run("build", ["npm", "run", "build"])
    run("typecheck", ["npm", "run", "typecheck"])
    run("recipes", ["node", "tests/pjan-57-lifecycle-recipes-regressions.mjs"])
    run("dogfood", ["node", "tests/pjan-57-dogfood-regressions.mjs"])
    run("generated", ["node", "tests/generated-project-lifecycle-regressions.mjs"])
    run("opt-out", ["node", "tests/pjan-147-env-materialization-opt-out-regressions.mjs"])
    run("package-submodules", ["npm", "run", "check:submodules", "--", "--recursive", "--archive", "--npm"])
    # Exactly one aggregate attempt; do not mask failed suites or change quarantine.
    run("full-test", ["npm", "test"], 1200)
    run("probe-build", ["python3", "_bmad-output/implementation-artifacts/issue-evidence/PJAN-57/build-tree-probe.py"], 30)
    run("tree-probe", ["node", str(SCRATCH / "tmp" / "pjan57-tree-probe.mjs")], 300)
    # Read the token outside the clean fixture HOME; never put it in command args/files.
    auth = subprocess.run(["gh", "auth", "token"], capture_output=True, text=True, timeout=15)
    if auth.returncode == 0:
        TOKEN = auth.stdout.strip()
    MANIFEST["github_token_available"] = bool(TOKEN)
    run("bmad-real", ["npm", "run", "test:bmad-installer-contract"], 300, {"GITHUB_TOKEN": TOKEN} if TOKEN else {})
    run("bmad-config-authority", ["npm", "run", "test:bmad-config-authority"], 420, {"GITHUB_TOKEN": TOKEN} if TOKEN else {})
finally:
    if pg_started:
        run("pg-stop", [pg_bin + "/pg_ctl", "-D", str(SCRATCH / "pgdata"), "-m", "immediate", "-w", "stop"], 30)
    MANIFEST["finished_at"] = datetime.datetime.now(datetime.timezone.utc).isoformat()
    save()
