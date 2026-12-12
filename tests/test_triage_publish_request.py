import unittest
from datetime import datetime, timezone
from collector.triage_publish_request import parse_request, build_spec


class PublishRequestTests(unittest.TestCase):
    def test_authorized_hosts_and_fixed_window(self):
        for host in ("lab-a", "bj-centos79"):
            case = "IR-OD-" + "a" * 24
            spec = build_spec(*parse_request(f"{host} {case}\n".encode()),
                              now=datetime(2026, 1, 1, 0, 5, 6, tzinfo=timezone.utc))
            self.assertEqual(spec["host_id"], host)
            self.assertEqual(spec["case_id"], case)
            self.assertEqual(spec["window"], {"start":"2025-12-31T00:05:06Z", "end":"2026-01-01T00:05:06Z"})
            self.assertEqual(spec["clue"]["source"], "operator")
            self.assertNotIn("allowed_accounts", spec)

    def test_rejects_other_hosts_paths_and_extra_arguments(self):
        for line in [b"", b"other IR-OD-"+b"a"*24+b"\n", b"lab-a ../outside\n", b"lab-a IR-existing\n",
                     b"lab-a IR-OD-"+b"a"*24+b" 48h\n", b"lab-a IR-OD-"+b"a"*24+b"\nextra"]:
            with self.assertRaises(ValueError):
                parse_request(line)
