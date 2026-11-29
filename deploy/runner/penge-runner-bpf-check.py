#!/usr/bin/python3
import json
import subprocess
import sys

cgroup = "/sys/fs/cgroup/system.slice/penge-runner.service"

try:
    attached = json.loads(
        subprocess.check_output(  # noqa: S603 - fixed executable and cgroup
            ["/usr/sbin/bpftool", "-j", "cgroup", "show", cgroup, "effective"]
        )
    )
    for pin, direction in (
        ("/sys/fs/bpf/penge_runner_dns", "egress"),
        ("/sys/fs/bpf/penge_runner_loopback_ingress", "ingress"),
    ):
        program = json.loads(
            subprocess.check_output(  # noqa: S603 - pins are fixed constants
                ["/usr/sbin/bpftool", "-j", "prog", "show", "pinned", pin]
            )
        )
        if not any(
            entry["id"] == program["id"] and entry["attach_type"] == f"cgroup_inet_{direction}"
            for entry in attached
        ):
            raise RuntimeError(f"Runner {direction} filter is not attached")
    for direction in ("ingress", "egress"):
        if not any(
            entry["name"] == f"sd_fw_{direction}"
            and entry["attach_type"] == f"cgroup_inet_{direction}"
            for entry in attached
        ):
            raise RuntimeError(f"systemd IP {direction} filter is not attached")
except (subprocess.CalledProcessError, OSError, ValueError, KeyError, RuntimeError) as error:
    print(f"Runner DNS filter verification failed: {error}", file=sys.stderr)
    sys.exit(1)
