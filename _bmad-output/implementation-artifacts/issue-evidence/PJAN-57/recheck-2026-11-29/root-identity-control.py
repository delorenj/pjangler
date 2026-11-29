#!/usr/bin/env python3
"""Read-only control comparing sandbox root ownership; save actual exits."""
import json
import os
from pathlib import Path
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
base = Path.home() / ".hermes/profiles/pjangler-pm/cache/scratch"
with tempfile.TemporaryDirectory(prefix="pjan57-identity-", dir=base) as private:
    commands = [
        ["heavy", "bwrap", "--ro-bind", "/", "/", "--dev-bind", "/dev", "/dev", "--proc", "/proc", "--", "/usr/bin/stat", "-c", "%u %g %n", "/"],
        ["heavy", "bwrap", "--tmpfs", "/", "--ro-bind", "/usr", "/usr", "--ro-bind", "/lib", "/lib", "--ro-bind", "/lib64", "/lib64", "--symlink", "usr/bin", "/bin", "--ro-bind", "/etc", "/etc", "--dev-bind", "/dev", "/dev", "--proc", "/proc", "--bind", private, "/tmp", "--", "/usr/bin/stat", "-c", "%u %g %n", "/", "/tmp"],
    ]
    rows = []
    env = {k: v for k, v in os.environ.items() if k in ("PATH", "HOME", "DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR", "LANG")}
    for command in commands:
        result = subprocess.run(command, capture_output=True, text=True, env=env, timeout=30)
        rows.append({"command": [arg.replace(private, "<SCRATCH>") for arg in command], "exit": result.returncode, "stdout": result.stdout, "stderr": result.stderr})
    (HERE / "root-identity-control.json").write_text(json.dumps(rows, indent=2) + "\n")
    print(json.dumps(rows))
