#!/usr/bin/env bash
set -euo pipefail

workspace="${GITHUB_WORKSPACE:?}"
python="$workspace/.venv/bin/python"
test_file="$workspace/tests/deploy/test_runner_workspace_gc.py"

"$python" -m pytest -q "$test_file::test_refuses_to_run_as_root"
cd /tmp
runuser -u nobody -- env PYTHONDONTWRITEBYTECODE=1 "$python" -m pytest \
    -c /dev/null -p no:cacheprovider "$test_file"
