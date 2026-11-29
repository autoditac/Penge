import json
import runpy
import subprocess
from pathlib import Path

import pytest

GUARD = Path(__file__).parents[2] / "deploy/runner/penge-runner-bpf-check.py"


@pytest.mark.parametrize(
    "missing",
    [None, "egress", "ingress", "sd_fw_egress", "sd_fw_ingress", "wrong-pin", "pin-error"],
)
def test_guard_requires_both_pinned_and_systemd_filters(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], missing: str | None
) -> None:
    entries = [
        {"id": 10, "name": "penge_dns_egress", "attach_type": "cgroup_inet_egress"},
        {"id": 11, "name": "penge_loopback_ingress", "attach_type": "cgroup_inet_ingress"},
        {"id": 12, "name": "sd_fw_egress", "attach_type": "cgroup_inet_egress"},
        {"id": 13, "name": "sd_fw_ingress", "attach_type": "cgroup_inet_ingress"},
    ]
    excluded = {"egress": 10, "ingress": 11, "sd_fw_egress": 12, "sd_fw_ingress": 13}
    excluded_id = excluded.get(missing) if missing is not None else None
    attached = [entry for entry in entries if entry["id"] != excluded_id]

    def fake_bpftool(arguments: list[str]) -> bytes:
        if "cgroup" in arguments:
            return json.dumps(attached).encode()
        if arguments[-1].endswith("penge_runner_dns"):
            if missing == "pin-error":
                raise subprocess.CalledProcessError(1, arguments)
            if missing == "wrong-pin":
                return b'{"id":99}'
            return b'{"id":10}'
        if arguments[-1].endswith("penge_runner_loopback_ingress"):
            return b'{"id":11}'
        raise AssertionError(f"Unexpected bpftool call: {arguments}")

    monkeypatch.setattr(subprocess, "check_output", fake_bpftool)
    if missing is None:
        runpy.run_path(str(GUARD))
    else:
        with pytest.raises(SystemExit) as result:
            runpy.run_path(str(GUARD))
        assert result.value.code == 1
        assert "Runner DNS filter verification failed" in capsys.readouterr().err
