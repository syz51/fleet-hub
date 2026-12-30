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
        sub_hits = hygiene.scan_text("bad.toml", "url = 'https://a.b.tail9f0e1.ts.net'\n")
        self.assertTrue(any("tailnet-domain" in h for h in sub_hits), sub_hits)

    def test_rejects_tailnet_cgnat_ip(self) -> None:
        hits = hygiene.scan_text("bad.toml", "ip = '100.110.191.23'\n")
        self.assertTrue(any("tailnet-cgnat-ip" in h for h in hits), hits)

    def test_rejects_local_home_path_and_allows_generic_placeholders(self) -> None:
        hits = hygiene.scan_text("bad.toml", 'path = "/Users/jdoe/work/app"\n')
        self.assertTrue(any("local-home-path" in h for h in hits), hits)
        linux_hits = hygiene.scan_text("bad.toml", 'path = "/home/person123/project"\n')
        self.assertTrue(any("local-home-path" in h for h in linux_hits), linux_hits)
        self.assertEqual(hygiene.scan_text("ok_test.blood", 'p = "/Users/alice/work/app"\n'), [])
        self.assertEqual(hygiene.scan_text("ok_test.blood", 'p = "/home/ops/.ssh/id_ed25519"\n'), [])

    def test_rejects_github_token(self) -> None:
        token = "ghp_" + ("a" * 36)
        hits = hygiene.scan_text("bad.env", f"TOKEN={token}\n")
        self.assertTrue(any("github-token" in h for h in hits), hits)

    def test_rejects_api_secret_and_aws_keys(self) -> None:
        api_key = "sk-proj-" + ("x" * 24)
        hits = hygiene.scan_text("bad.env", f"API_KEY={api_key}\n")
        self.assertTrue(any("api-secret-token" in h for h in hits), hits)
        aws_key = "AKIA" + ("1234ABCD" * 2)
        aws_hits = hygiene.scan_text("bad.env", f"AWS={aws_key}\n")
        self.assertTrue(any("aws-access-key" in h for h in aws_hits), aws_hits)

    def test_rejects_private_key(self) -> None:
        hits = hygiene.scan_text("bad.pem", "-----BEGIN OPENSSH PRIVATE KEY-----\n")
        self.assertTrue(any("private-key-block" in h for h in hits), hits)

    def test_tier1_rules_contain_zero_personal_domain_rules(self) -> None:
        rule_names = {name for name, _ in hygiene.FORBIDDEN_PATTERNS}
        self.assertNotIn("personal-domain", rule_names)
        repo_root = pathlib.Path(__file__).resolve().parent.parent
        self.assertEqual(hygiene.check_repo(repo_root), [])


if __name__ == "__main__":
    unittest.main()
