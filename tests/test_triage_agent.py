"""host-triage 证据采集测试：scope 校验、证据包结构、Agent 分支。"""

import unittest

from baseline.agent import AgentClient
from baseline.triage_agent import TriageScopeError, collect_triage
from tests.test_baseline_agent import FakeTransport

WINDOW = {"start": "2026-12-11T00:00:00Z", "end": "2026-12-11T01:00:00Z"}
SCOPE = {"case_id": "IR-20261211-01", "revision": 1, "window": WINDOW, "groups": ["auth", "activity"], "allowed_accounts": ["root"]}

READS = {
    "journal": {"status": "ok", "records": [], "notes": []},
    "auth_log": {
        "status": "ok",
        "lines": [
            "Dec 11 00:00:01 host sshd[100]: Accepted password for root from 203.0.113.5 port 2222 ssh2",
            "Dec 11 00:00:02 host sshd[100]: pam_unix(sshd:session): session opened for user root by (uid=0)",
        ],
        "retained_from": None,
        "notes": [],
    },
    "maintenance": {"status": "not_configured", "records": [], "notes": []},
    "_meta": {"platform_family": "rhel", "local_offset_seconds": 0},
}


class FakeSources:
    def __init__(self, reads):
        self.reads = reads

    def read(self, window):
        return self.reads


class TriageAgentTests(unittest.TestCase):
    def test_builds_evidence_packages(self):
        result = collect_triage(SCOPE, "lab-a", sources_factory=lambda: FakeSources(READS))
        self.assertEqual(result["kind"], "triage_evidence")
        self.assertEqual(result["platform_family"], "rhel")
        self.assertEqual(sorted(result["packages"]), ["activity", "auth"])
        auth = result["packages"]["auth"]["document"]
        self.assertEqual(auth["package_id"], "ev-IR-20261211-01-1-auth")
        self.assertGreaterEqual(len(auth["events"]), 1)
        self.assertEqual(len(result["packages"]["auth"]["sha256"]), 64)
        self.assertEqual(auth["events"][0]["evidence_id"], auth["package_id"])

    def test_operator_authorization_becomes_maintenance_package(self):
        scope = {
            **SCOPE,
            "groups": ["auth", "maintenance"],
            "maintenance_authorizations": [
                {
                    "operator_ref": "ops-1",
                    "granted_from": "2026-12-11T00:10:00Z",
                    "granted_to": "2026-12-11T00:50:00Z",
                    "action_class": "ssh_login",
                    "target": "lab-a",
                    "ticket": "CHG-1",
                    "decision": "approved",
                }
            ],
        }
        result = collect_triage(scope, "lab-a", sources_factory=lambda: FakeSources(READS))
        self.assertIn("maintenance", result["packages"])
        maintenance = result["packages"]["maintenance"]["document"]
        self.assertEqual(len(maintenance["events"]), 1)
        self.assertEqual(maintenance["events"][0]["event_type"], "maintenance_authorization")
        self.assertEqual(maintenance["events"][0]["result"], "success")

    def test_rejects_bad_scope(self):
        with self.assertRaises(TriageScopeError):
            collect_triage({**SCOPE, "case_id": "X-1"}, "lab-a", sources_factory=lambda: FakeSources(READS))
        with self.assertRaises(TriageScopeError):
            collect_triage({**SCOPE, "window": {"start": WINDOW["start"], "end": "2026-12-13T00:00:00Z"}}, "lab-a")
        with self.assertRaises(TriageScopeError):
            collect_triage({**SCOPE, "groups": ["auth", "nope"]}, "lab-a")

    def test_agent_reports_triage_evidence(self):
        transport = FakeTransport(
            claim_body={"task": {"taskId": "task-t", "workflow": "host-triage", "scope": SCOPE}, "envelope": "v1.t"}
        )
        agent = AgentClient(
            transport,
            host_id="lab-a",
            collector_factory=lambda: self.fail("不应采集基线"),
            triage_factory=lambda scope, host: collect_triage(scope, host, sources_factory=lambda: FakeSources(READS)),
        )
        result = agent.run_once()
        self.assertTrue(result["ok"])
        self.assertEqual(result["mode"], "triage")
        report = transport.report_call()["body"]
        self.assertEqual(report["status"], "succeeded")
        self.assertEqual(report["result"]["kind"], "triage_evidence")

    def test_agent_reports_invalid_scope(self):
        transport = FakeTransport(
            claim_body={"task": {"taskId": "task-t", "workflow": "host-triage", "scope": {"case_id": "bad"}}, "envelope": "v1.t"}
        )
        agent = AgentClient(
            transport,
            host_id="lab-a",
            collector_factory=lambda: self.fail("不应采集基线"),
            triage_factory=lambda scope, host: collect_triage(scope, host),
        )
        result = agent.run_once()
        self.assertFalse(result["ok"])
        self.assertEqual(result["error_class"], "invalid_input")
        self.assertEqual(transport.report_call()["body"]["status"], "failed")


if __name__ == "__main__":
    unittest.main()
