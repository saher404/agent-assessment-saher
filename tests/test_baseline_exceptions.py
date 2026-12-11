"""Stage 2 例外机制测试：只降级 fail、必须带责任人/期限、到期失效并留痕。"""

import json
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

from baseline.exceptions import (
    ProfileError,
    apply_exceptions,
    load_profiles,
    profile_for,
    validate_profile,
)

RULE_IDS = {"SSH-001", "FW-001", "KRN-002", "AUTH-001"}


def finding(rule_id, status):
    return {"rule_id": rule_id, "title": rule_id, "status": status, "severity": "high", "detail": "", "evidence": {}}


def profile(**items):
    return {"role": "docker-host", "exceptions": items.get("exceptions", [])}


NOW = datetime(2026, 12, 11, tzinfo=timezone.utc)


class ValidateTests(unittest.TestCase):
    def test_valid_profile(self):
        validate_profile(profile(exceptions=[{"rule_id": "FW-001", "reason": "依赖安全组", "owner": "ops", "expires_at": "2027-01-31"}]), RULE_IDS)

    def test_unknown_rule_is_rejected(self):
        with self.assertRaises(ProfileError):
            validate_profile(profile(exceptions=[{"rule_id": "NOPE", "reason": "x", "owner": "ops", "expires_at": "2027-01-31"}]), RULE_IDS)

    def test_missing_owner_or_bad_expiry_is_rejected(self):
        with self.assertRaises(ProfileError):
            validate_profile(profile(exceptions=[{"rule_id": "FW-001", "reason": "x", "expires_at": "2027-01-31"}]), RULE_IDS)
        with self.assertRaises(ProfileError):
            validate_profile(profile(exceptions=[{"rule_id": "FW-001", "reason": "x", "owner": "ops", "expires_at": "31/01/2027"}]), RULE_IDS)

    def test_duplicate_exception_is_rejected(self):
        item = {"rule_id": "FW-001", "reason": "x", "owner": "ops", "expires_at": "2027-01-31"}
        with self.assertRaises(ProfileError):
            validate_profile(profile(exceptions=[item, dict(item)]), RULE_IDS)


class ApplyTests(unittest.TestCase):
    def test_active_exception_downgrades_fail_only(self):
        findings = [finding("FW-001", "fail"), finding("SSH-001", "pass")]
        result, notes = apply_exceptions(
            findings,
            profile(exceptions=[{"rule_id": "FW-001", "reason": "依赖云安全组", "owner": "ops-a", "expires_at": "2027-01-31"}]),
            now=NOW,
        )
        self.assertEqual(result[0]["status"], "excepted")
        self.assertEqual(result[0]["exception"]["owner"], "ops-a")
        self.assertEqual(result[1]["status"], "pass")
        self.assertEqual(notes["applied"], ["FW-001"])

    def test_exception_does_not_hide_unknown(self):
        findings = [finding("FW-001", "unknown")]
        result, notes = apply_exceptions(
            findings,
            profile(exceptions=[{"rule_id": "FW-001", "reason": "依赖云安全组", "owner": "ops", "expires_at": "2027-01-31"}]),
            now=NOW,
        )
        self.assertEqual(result[0]["status"], "unknown")
        self.assertTrue(any("unknown" in note for note in notes["notes"]))

    def test_expired_exception_keeps_fail_and_is_reported(self):
        findings = [finding("FW-001", "fail")]
        result, notes = apply_exceptions(
            findings,
            profile(exceptions=[{"rule_id": "FW-001", "reason": "旧例外", "owner": "ops", "expires_at": "2026-01-01"}]),
            now=NOW,
        )
        self.assertEqual(result[0]["status"], "fail")
        self.assertEqual(result[0]["exception_expired"], "2026-01-01")
        self.assertEqual(notes["expired"], ["FW-001"])

    def test_no_profile_is_noop(self):
        findings = [finding("FW-001", "fail")]
        result, notes = apply_exceptions(findings, None, now=NOW)
        self.assertEqual(result[0]["status"], "fail")
        self.assertEqual(notes["applied"], [])


class ProfileFileTests(unittest.TestCase):
    def test_load_and_lookup(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "profiles.json"
            path.write_text(
                json.dumps({"lab-a": {"role": "docker-host", "exceptions": [
                    {"rule_id": "FW-001", "reason": "依赖云安全组", "owner": "ops", "expires_at": "2027-01-31"}
                ]}}),
                encoding="utf-8",
            )
            profiles = load_profiles(str(path))
            profile_value = profile_for(profiles, "lab-a", RULE_IDS)
            self.assertEqual(profile_value["role"], "docker-host")
            self.assertIsNone(profile_for(profiles, "lab-b", RULE_IDS))

    def test_lookup_validates(self):
        with self.assertRaises(ProfileError):
            profile_for({"lab-a": {"exceptions": [{"rule_id": "NOPE"}]}}, "lab-a", RULE_IDS)
