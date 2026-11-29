"""Verify the CI loopback forwarder without a PostgreSQL server."""

import os
import shutil
import signal
import socket
import socketserver
import subprocess
import threading
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "scripts/ci-postgres-forward.sh"


class EchoHandler(socketserver.BaseRequestHandler):
    def handle(self) -> None:
        self.request.sendall(self.request.recv(1024))


@pytest.mark.skipif(shutil.which("socat") is None, reason="socat is not installed")
def test_forwarder_proxies_loopback_traffic(tmp_path: Path) -> None:
    with socketserver.ThreadingTCPServer(("127.0.0.1", 0), EchoHandler) as target:
        target.daemon_threads = True
        server = threading.Thread(target=target.serve_forever, daemon=True)
        server.start()
        try:
            with socket.socket() as reservation:
                reservation.bind(("127.0.0.1", 0))
                local_port = reservation.getsockname()[1]
            result = subprocess.run(
                ["bash", str(SCRIPT), str(local_port), "127.0.0.1", str(target.server_address[1])],
                env={**os.environ, "RUNNER_TEMP": str(tmp_path)},
                capture_output=True,
                text=True,
                check=True,
                timeout=15,
            )
            forwarder = int(result.stdout.strip())
            try:
                with socket.create_connection(("127.0.0.1", local_port), timeout=5) as client:
                    client.sendall(b"probe")
                    assert client.recv(5) == b"probe"
            finally:
                os.kill(forwarder, signal.SIGTERM)
        finally:
            target.shutdown()
            server.join()


def test_forwarder_requires_arguments() -> None:
    result = subprocess.run(["bash", str(SCRIPT)], capture_output=True, text=True, check=False)
    assert result.returncode == 2
    assert "Usage:" in result.stderr


def test_forwarder_reports_blocked_loopback(tmp_path: Path) -> None:
    timeout = tmp_path / "timeout"
    timeout.write_text("#!/bin/sh\nexit 124\n")
    timeout.chmod(0o755)
    result = subprocess.run(
        ["bash", str(SCRIPT), "15432", "postgres", "5432"],
        env={
            **os.environ,
            "PATH": f"{tmp_path}:{os.environ['PATH']}",
            "RUNNER_TEMP": str(tmp_path),
        },
        capture_output=True,
        text=True,
        check=False,
        timeout=15,
    )
    assert result.returncode != 0
    assert "loopback port check timed out" in result.stderr


@pytest.mark.skipif(shutil.which("socat") is None, reason="socat is not installed")
def test_forwarder_rejects_an_occupied_port(tmp_path: Path) -> None:
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        result = subprocess.run(
            ["bash", str(SCRIPT), str(listener.getsockname()[1]), "127.0.0.1", "5432"],
            env={**os.environ, "RUNNER_TEMP": str(tmp_path)},
            capture_output=True,
            text=True,
            check=False,
            timeout=15,
        )
    assert result.returncode != 0
    assert "already in use" in result.stderr
