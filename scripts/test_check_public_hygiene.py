#!/usr/bin/env python3
"""Unit tests for scripts/check_public_hygiene.py."""

from __future__ import annotations

import pathlib
import sys
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import check_public_hygiene as hygiene  # noqa: E402


class TestPublicHygiene(unittest.TestCase):
    def test_clean_example_config_passes(self) -> None:
        sample = 'bind = "127.0.0.1"\nhost = "node-a"\nrepo = "example/service"\n'
        self.assertEqual(hygiene.scan_text("config.example.toml", sample), [])

    def test_rejects_tailnet_domain(self) -> None:
        hits = hygiene.scan_text("bad.toml", "url = 'https://box.tail1234ab.ts.net'\n")
        self.assertTrue(any("tailnet-domain" in h for h in hits), hits)

    def test_rejects_tailnet_cgnat_ip(self) -> None:
        hits = hygiene.scan_text("bad.toml", "ip = '100.110.191.23'\n")
        self.assertTrue(any("tailnet-cgnat-ip" in h for h in hits), hits)

    def test_rejects_github_token(self) -> None:
        token = "ghp_" + ("a" * 36)
        hits = hygiene.scan_text("bad.env", f"TOKEN={token}\n")
        self.assertTrue(any("github-token" in h for h in hits), hits)

    def test_rejects_private_key(self) -> None:
        hits = hygiene.scan_text("bad.pem", "-----BEGIN OPENSSH PRIVATE KEY-----\n")
        self.assertTrue(any("private-key-block" in h for h in hits), hits)


if __name__ == "__main__":
    unittest.main()
