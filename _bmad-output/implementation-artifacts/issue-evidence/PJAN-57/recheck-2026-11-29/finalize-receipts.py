#!/usr/bin/env python3
"""Finalize durable evidence from real captures; never fabricate test output."""
import hashlib
import json
from pathlib import Path
import re
import sys

ROOT = Path.cwd().resolve()
HERE = Path(__file__).resolve().parent
INITIAL = Path(sys.argv[1]).resolve()  # original private capture directory
HOME = Path.home()

def clean(text):
    return text.replace(str(ROOT), "<REPO>").replace(str(INITIAL), "<SCRATCH>").replace(str(HOME), "<HOME>")

original = (INITIAL / "full-test.raw").read_bytes()
text = clean(original.decode(errors="replace"))
blocks = re.split(r"(?=\[\s*\d+/133\] )", text)
failures = [b for b in blocks if re.match(r"\[\s*\d+/133\] .*? \.\.\. FAIL", b)]
status = "\n".join(line for line in text.splitlines() if line.startswith(("[", "gate ", "SUMMARY", "FAIL      ", "TIMEOUT ", "All suites"))) + "\n"
(HERE / "full-test-status.txt").write_text(status)
(HERE / "full-test-failure-excerpts.txt").write_text("Real aggregate failure excerpts (first 2400 characters per failed suite; not full diagnostics).\nRaw aggregate SHA-256: " + hashlib.sha256(original).hexdigest() + "\n\n" + "\n\n".join(block[:2400] + ("\n[rest of this failure omitted]" if len(block) > 2400 else "") for block in failures))
manifest = json.loads((HERE / "manifest.json").read_text())
(HERE / "manifest.json").write_text(clean(json.dumps(manifest, indent=2)) + "\n")
# Read-only external fixture check: no service and no external repository writes.
rows = []
for name, installed in (("crank.lua", HOME / ".agents/tools/jev-clairic/bin/crank.lua"), ("statekit_prelude.lua", HOME / "code/33GOD/bloodbank/services/agent-hooks/core/statekit_prelude.lua")):
    vendored = ROOT / "tests/data/crank-arbiter" / name
    rows.append({"file": name, "installed_exists": installed.exists(), "installed_sha256": hashlib.sha256(installed.read_bytes()).hexdigest() if installed.exists() else None, "vendored_sha256": hashlib.sha256(vendored.read_bytes()).hexdigest()})
(HERE / "crank-source-digests.json").write_text(json.dumps(rows, indent=2) + "\n")
source_paths = ["package.json", "package-lock.json", "src/recipes/Recipe.ts", "src/recipes/registry.ts", "src/recipes/catalog.ts", "src/recipes/ProjectRecipe.ts", "src/recipes/supported-clis.ts", "src/parity/skill-roots.ts", "src/index.ts", "src/mcp-server.ts", "tests/pjan-57-lifecycle-recipes-regressions.mjs", "tests/pjan-57-lifecycle-recipes-regressions.ts", "tests/pjan-57-dogfood-regressions.mjs", "tests/generated-project-lifecycle-regressions.mjs", "tests/pjan-166-bmad-setup-scripts-regressions.mjs", "tests/pjan-166-bmb-setup-contract.mjs", "tests/helpers/hermetic-env.mjs", "tests/helpers/pack-fixture.mjs", "scripts/run-tests.mjs", "templates/commonproject/template/.mise/scripts/materialize-env.sh"]
(HERE / "source-digests.json").write_text(json.dumps({p: hashlib.sha256((ROOT / p).read_bytes()).hexdigest() for p in source_paths}, indent=2) + "\n")
# Check recorded log hashes and numeric exit receipts before claiming integrity.
for name in ("manifest.json", "focused-manifest.json"):
    data = json.loads((HERE / name).read_text())
    for row in data["receipts"]:
        assert int((HERE / (row["name"] + ".exit")).read_text()) == row["exit"], row["name"]
        assert hashlib.sha256((HERE / (row["name"] + ".txt")).read_bytes()).hexdigest() == row["receipt_sha256"], row["name"]
print(json.dumps({"receipt_hashes_and_exits": "PASS", "aggregate": {"exit": 1, "attempted": 133, "passed": 99, "failed": len(failures)}, "crank_sources_equal": all(row["installed_sha256"] == row["vendored_sha256"] for row in rows)}))
