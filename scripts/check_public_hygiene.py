#!/usr/bin/env python3
"""Tier-1 public-repository structural hygiene scanner for syz51/fleet-hub.

Rejects accidentally committed Tailscale domains, RFC 6598 CGNAT IPs, absolute
local home directory paths, private key blocks, and known secret token prefixes.
Contains zero private literals; host-specific private deny-patterns belong
exclusively in local Tier-2 pre-push configuration.
"""

from __future__ import annotations

import pathlib
import re
import subprocess
import sys

FORBIDDEN_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("tailnet-domain", re.compile(r"\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.tail[a-z0-9-]+\.ts\.net\b", re.IGNORECASE)),
    ("tailnet-cgnat-ip", re.compile(r"\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b")),
    (
        "local-home-path",
        re.compile(r'(?:^|[\s"\'`(=:])/(?:Users|home)/(?!(?:alice|bob|ops|user|example|runner|ubuntu|ci|dev|test)/)[A-Za-z0-9._-]+/'),
    ),
    ("private-key-block", re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----")),
    ("github-token", re.compile(r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{20,}\b")),
    ("api-secret-token", re.compile(r"\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{20,}\b")),
    ("aws-access-key", re.compile(r"\bAKI[AD][0-9A-Z]{16}\b")),
]

SKIP_PATHS = {
    "scripts/check_public_hygiene.py",
    "scripts/test_check_public_hygiene.py",
}


def scan_text(rel_path: str, text: str) -> list[str]:
    findings: list[str] = []
    for lineno, line in enumerate(text.splitlines(), start=1):
        for rule_name, pattern in FORBIDDEN_PATTERNS:
            if pattern.search(line):
                findings.append(f"{rel_path}:{lineno}: matched forbidden pattern '{rule_name}'")
    return findings


def tracked_files(repo_root: pathlib.Path) -> list[pathlib.Path]:
    res = subprocess.run(
        ["git", "-C", str(repo_root), "ls-files", "-z"],
        check=True,
        capture_output=True,
    )
    items = [p for p in res.stdout.decode("utf-8").split("\0") if p]
    if not items:
        return [
            p
            for p in sorted(repo_root.rglob("*"))
            if p.is_file() and ".git" not in p.parts and ".blood" not in p.parts
        ]
    return [repo_root / p for p in items]


def check_repo(repo_root: pathlib.Path) -> list[str]:
    all_findings: list[str] = []
    for path in tracked_files(repo_root):
        rel = path.relative_to(repo_root).as_posix()
        if rel in SKIP_PATHS or not path.exists():
            continue
        try:
            raw = path.read_bytes()
        except OSError as exc:
            all_findings.append(f"{rel}:0: unable to read file: {exc}")
            continue
        if b"\x00" in raw:
            continue
        text = raw.decode("utf-8", errors="replace")
        all_findings.extend(scan_text(rel, text))
    return all_findings


def main(argv: list[str]) -> int:
    root = pathlib.Path(argv[1]).resolve() if len(argv) > 1 else pathlib.Path(__file__).resolve().parent.parent
    findings = check_repo(root)
    if findings:
        for item in findings:
            print(item, file=sys.stderr)
        print(f"public hygiene check FAILED ({len(findings)} violation(s))", file=sys.stderr)
        return 1
    print("public hygiene check OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
