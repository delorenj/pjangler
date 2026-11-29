#!/usr/bin/env python3
"""Focused repair of the evidence sandbox, never a test/product patch.

The first capture mounted host /, whose root-owned inode becomes UID 65534
inside bubblewrap's namespace. Skillex correctly refuses that ancestry. Use a
private, user-owned root tmpfs, reattach host children read-only, then bind only
the ticket worktree and scratch writable. Rerun failed suites only, not npm test.
"""
import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import tempfile
import time

ROOT = Path.cwd().resolve()
HERE = Path(__file__).resolve().parent
SCRATCH_BASE = Path.home() / ".hermes/profiles/pjangler-pm/cache/scratch"
SCRATCH = Path(tempfile.mkdtemp(prefix="pjan57-focused-", dir=SCRATCH_BASE))
for name in ("tmp", "home", "npm-cache"):
    (SCRATCH / name).mkdir()
ENV = {k: v for k, v in os.environ.items() if k in ("PATH", "LANG", "LC_ALL", "USER", "LOGNAME", "TZ", "DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR")}
ENV.update(HOME=str(SCRATCH / "home"), TMPDIR=str(SCRATCH / "tmp"), PYTHONDONTWRITEBYTECODE="1", GIT_CONFIG_GLOBAL="/dev/null", GIT_CONFIG_NOSYSTEM="1", npm_config_cache=str(SCRATCH / "npm-cache"), npm_config_update_notifier="false", PJ_SKIP_KREBS_SCOPE="1", PJ_PROJECT_REGISTRY=str(SCRATCH / "registry.yaml"))
for kind, suffix in (("CONFIG", ".config"), ("DATA", ".local/share"), ("STATE", ".local/state"), ("CACHE", ".cache")):
    ENV[f"XDG_{kind}_HOME"] = str(SCRATCH / "home" / suffix)
BOX = ["bwrap", "--die-with-parent", "--tmpfs", "/"]
for child in sorted(Path("/").iterdir()):
    if child.name in ("dev", "proc", "tmp"):
        continue
    if child.is_symlink():
        BOX.extend(["--symlink", os.readlink(child), str(child)])
    else:
        BOX.extend(["--ro-bind", str(child), str(child)])
BOX.extend(["--bind", str(ROOT), str(ROOT), "--bind", str(SCRATCH), str(SCRATCH), "--bind", str(SCRATCH / "tmp"), "/tmp", "--dev-bind", "/dev", "/dev", "--proc", "/proc", "--chdir", str(ROOT), "--"])
TOKEN = ""
MANIFEST = {"target": subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip(), "started_at": datetime.datetime.now(datetime.timezone.utc).isoformat(), "purpose": __doc__, "receipts": []}

def clean(text):
    if TOKEN:
        text = text.replace(TOKEN, "<REDACTED_GITHUB_TOKEN>")
    for old, new in sorted(((str(ROOT), "<REPO>"), (str(SCRATCH), "<SCRATCH>"), (str(Path.home()), "<HOME>")), key=lambda p: -len(p[0])):
        text = text.replace(old, new)
    return re.sub(r"\x1b\[[0-9;]*[a-zA-Z]", "", text)

def save():
    (HERE / "focused-manifest.json").write_text(clean(json.dumps(MANIFEST, indent=2)) + "\n")

def run(name, command, timeout=300, extra=None):
    started = time.monotonic()
    raw_path = SCRATCH / f"{name}.raw"
    with raw_path.open("wb") as output:
        p = subprocess.Popen(["heavy", *BOX, *command], env={**ENV, **(extra or {})}, stdout=output, stderr=subprocess.STDOUT, start_new_session=True)
        try:
            code = p.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            os.killpg(p.pid, signal.SIGTERM)
            try:
                p.wait(timeout=10)
            except subprocess.TimeoutExpired:
                os.killpg(p.pid, signal.SIGKILL)
                p.wait()
            code = 124
    raw = raw_path.read_bytes()
    text = clean(raw.decode(errors="replace"))
    bounded = len(text) > 60000
    if bounded:
        text = text[:30000] + "\n[receipt bounded: middle omitted; original SHA-256 in manifest]\n" + text[-30000:]
    path = HERE / f"{name}.txt"
    path.write_text(text)
    (HERE / f"{name}.exit").write_text(str(code) + "\n")
    MANIFEST["receipts"].append({"name": name, "command": command, "exit": code, "timeout_seconds": timeout, "duration_seconds": round(time.monotonic()-started, 2), "raw_bytes": len(raw), "raw_sha256": hashlib.sha256(raw).hexdigest(), "receipt_sha256": hashlib.sha256(path.read_bytes()).hexdigest(), "bounded": bounded})
    save()
    print(name, code, flush=True)
    return code

pg_bin = subprocess.check_output(["pg_config", "--bindir"], env=ENV, text=True).strip()
(SCRATCH / "pgsocket").mkdir()
run("focused-pg-init", [pg_bin + "/initdb", "-D", str(SCRATCH / "pgdata"), "--auth=trust", "--no-locale", "--encoding=UTF8"], 30)
import socket
with socket.socket() as sock:
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
assert run("focused-pg-start", [pg_bin + "/pg_ctl", "-D", str(SCRATCH / "pgdata"), "-l", str(SCRATCH / "pg-output"), "-o", f"-h 127.0.0.1 -p {port} -k {SCRATCH / 'pgsocket'}", "-w", "start"], 30) == 0
ENV.update(PGHOST="127.0.0.1", PGPORT=str(port), PGUSER="delorenj", PGDATABASE="postgres", PJ_TEST_ADMIN_DATABASE="postgres", PJANGLER_REQUIRE_DISPOSABLE_POSTGRES="1")
run("sandbox-identity", ["sh", "-c", "id; stat -c '%u %g %n' / /tmp; node --version; copier --version; node -p 'JSON.stringify(require(\"./node_modules/@delorenj/skillex/package.json\").version)'"], 30)
run("generated-focused", ["node", "tests/generated-project-lifecycle-regressions.mjs"])
run("probe-build-focused", ["python3", "_bmad-output/implementation-artifacts/issue-evidence/PJAN-57/build-tree-probe.py"], 30)
run("tree-probe-focused", ["node", str(SCRATCH / "tmp" / "pjan57-tree-probe.mjs")])
# No secret input: run the actual managed shell script on existing bytes.
run("comment-only-focused", ["python3", "-c", "from pathlib import Path; import subprocess,hashlib,os; p=Path(os.environ['TMPDIR'])/'comment-only'; p.mkdir(); (p/'.env').write_text('KEEP=original\\n'); (p/'.env.op').write_text('# no project secrets\\n'); before=hashlib.sha256((p/'.env').read_bytes()).hexdigest(); r=subprocess.run([str(Path.cwd()/'templates/commonproject/template/.mise/scripts/materialize-env.sh')],cwd=p); after=hashlib.sha256((p/'.env').read_bytes()).hexdigest(); print('script_exit',r.returncode,'before',before,'after',after,'unchanged',before==after); assert r.returncode==0 and before==after"], 30)
# The original full process may still be capturing; wait for the receipt, not rerun it.
for _ in range(180):
    if (HERE / "full-test.exit").exists():
        break
    time.sleep(2)
text = (HERE / "full-test.txt").read_text()
# Prefer the saved status-only view (not bounded) when available.
status = HERE / "full-test-status.txt"
if status.exists():
    text = status.read_text()
failed = []
for line in text.splitlines():
    match = re.match(r"\[\s*\d+/\d+\] (\S+) \.\.\. (?:FAIL|TIMEOUT)", line)
    if match and match[1] not in failed:
        failed.append(match[1])
MANIFEST["failed_suites_selected"] = failed
for name in failed:
    if name == "generated-project-lifecycle-regressions":
        continue
    run("focused-" + name, ["node", f"tests/{name}.mjs"], 180)
# Read the token only for real remote contracts and never save the value.
auth = subprocess.run(["gh", "auth", "token"], capture_output=True, text=True, timeout=15)
if auth.returncode == 0:
    TOKEN = auth.stdout.strip()
MANIFEST["github_token_available"] = bool(TOKEN)
run("bmad-real-focused", ["npm", "run", "test:bmad-installer-contract"], 300, {"GITHUB_TOKEN": TOKEN} if TOKEN else {})
run("bmad-config-authority-focused", ["npm", "run", "test:bmad-config-authority"], 420, {"GITHUB_TOKEN": TOKEN} if TOKEN else {})
run("focused-pg-stop", [pg_bin + "/pg_ctl", "-D", str(SCRATCH / "pgdata"), "-m", "immediate", "-w", "stop"], 30)
MANIFEST["finished_at"] = datetime.datetime.now(datetime.timezone.utc).isoformat()
save()
