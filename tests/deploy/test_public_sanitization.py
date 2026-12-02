"""Regression guard ensuring private host, domain, and personal identifiers stay out of git.

All forbidden tokens are stored strictly as lowercase SHA-256 digests so the
test file itself never re-introduces private hostnames, street addresses,
account numbers, application UUIDs, or personal names into the repository.
"""

from __future__ import annotations

import hashlib
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).parents[2]

# SHA-256 digests of forbidden lowercase words/tokens:
# - private domain, hostname, and street identifiers
# - private LAN/VM IPv4 addresses
# - live Enable Banking application UUID and real Nordnet account numbers
# - real household first names and private storage-appliance label
FORBIDDEN_EXACT_TOKEN_SHA256 = {
    "3ddfa74641ff8e0cc284728e5150cc2bfc617ac0a366e7ee81c8fc74a205f3fa": "private-domain-root",
    "5a43150d0c770210efabd68008ae6f9199f52fb91b5737967e00c71db1d94074": "private-app-fqdn",
    "baa77628d723f61e4c19328fa0055c92e246895c16e5c1c758f6b3d0e437eb19": "private-host-fqdn",
    "0570b2e1873150b000c39c05d2798954086cde836be80b0a73ab244c15aa9044": "private-street-name",
    "9c5a3407b6971a5549e5f81e3ba43347d5ada068ba0d87685503ce9c01323dbf": "private-eb-app-uuid",
    "7fc306e98060f90338becd124a6c2e522b61bf7e429ee946868e599b81cbc99d": "private-account-1",
    "f3a3bbd277c84d2a11dd3adcaa7fec639ba6d1ed702c00dfd47d267e63ccedc4": "private-account-2",
    "122ffb67e45a3d200f89e0d3f26179dbd4b09e77d465b170ece7c2389b52edb2": "private-account-3",
    "b05fa2cccf65482515e27df6f3c48616b790a4fda6a7b98956b33a33439caa01": "private-name-1",
    "b0e28b52361ccc296795cdb6956329d2570dda297e556c0a1ad9bd8daf30530e": "private-name-2",
    "7a25faacaf8ea321215bc6c116ed40b971dee103c23bf573f8603a369a90c689": "private-name-3",
    "92293cc15e2d72061baac98c74af4d5bd99775cb44529864a74f86536eef197a": "private-lan-ip-1",
    "048669fa99e4447be4da6ab53d3373b6211345b36e91d41c1d841b0d6b75607f": "private-lan-ip-2",
    "55886f40e3c107082b948a694a42d7d9194e94703c6aa9a3c4ddcdacde9114c8": "private-hardware-phrase",
    "047de0f543c7e3596bb6dbd0e65f2c30357720a63eca423f08c52fae314f6806": "private-hardware-token",
}

_WORD_RE = re.compile(r"[a-z0-9]+(?:[.-][a-z0-9]+)*")
_PLAIN_WORD_RE = re.compile(r"[a-z0-9]+")


def _sha256(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _tracked_files() -> list[Path]:
    completed = subprocess.run(  # noqa: S603  # Fixed git invocation on repository root.
        ["/usr/bin/git", "ls-files", "-z"],
        cwd=ROOT,
        capture_output=True,
        check=True,
        text=True,
    )
    return [ROOT / entry for entry in completed.stdout.split("\0") if entry]


def _scan_text_for_forbidden_digests(
    text: str,
    digest_map: dict[str, str] = FORBIDDEN_EXACT_TOKEN_SHA256,
) -> set[str]:
    lowered = text.lower()
    candidates: set[str] = set()
    words = _PLAIN_WORD_RE.findall(lowered)
    candidates.update(words)
    for token in _WORD_RE.findall(lowered):
        candidates.add(token)
        if "." in token:
            parts = token.split(".")
            for start in range(len(parts)):
                for end in range(start + 1, len(parts) + 1):
                    candidates.add(".".join(parts[start:end]))
    # Also check adjacent two-word phrases (e.g. "household <device>") and prefix
    # stems such as "<name>123".
    for idx in range(len(words) - 1):
        candidates.add(f"{words[idx]} {words[idx + 1]}")
    for word in words:
        alpha_prefix = word.rstrip("0123456789")
        if alpha_prefix and alpha_prefix != word:
            candidates.add(alpha_prefix)

    violations: set[str] = set()
    for candidate in candidates:
        digest = _sha256(candidate)
        label = digest_map.get(digest)
        if label is not None:
            violations.add(label)
    return violations


def test_domain_suffix_candidates_detect_unlisted_subdomains() -> None:
    synthetic_domain_map = {
        _sha256("forbidden-private-host.internal"): "synthetic-domain-root",
    }

    assert _scan_text_for_forbidden_digests(
        "https://api.sub.forbidden-private-host.internal/v1",
        digest_map=synthetic_domain_map,
    ) == {"synthetic-domain-root"}
    assert _scan_text_for_forbidden_digests(
        "deploy/host/forbidden-private-host.internal.conf",
        digest_map=synthetic_domain_map,
    ) == {"synthetic-domain-root"}
    assert (
        _scan_text_for_forbidden_digests(
            "https://penge.example.test/ask",
            digest_map=synthetic_domain_map,
        )
        == set()
    )


def test_tracked_paths_use_neutral_host_naming() -> None:
    assert (ROOT / "deploy" / "host").is_dir()
    deploy_subdirs = {entry.name for entry in (ROOT / "deploy").iterdir() if entry.is_dir()}
    assert deploy_subdirs <= {"host", "runner"}

    bad_paths: list[str] = []
    for path in _tracked_files():
        rel = path.relative_to(ROOT).as_posix()
        path_violations = _scan_text_for_forbidden_digests(rel)
        if path_violations:
            bad_paths.append(rel)

    assert bad_paths == []


def test_tracked_files_contain_no_private_host_or_personal_identifiers() -> None:
    offenders: dict[str, list[str]] = {}
    for path in _tracked_files():
        if not path.is_file():
            continue
        raw = path.read_bytes()
        if b"\x00" in raw:
            continue
        text = raw.decode("utf-8", errors="ignore")
        violations = _scan_text_for_forbidden_digests(text)
        if violations:
            offenders[path.relative_to(ROOT).as_posix()] = sorted(violations)

    assert offenders == {}
