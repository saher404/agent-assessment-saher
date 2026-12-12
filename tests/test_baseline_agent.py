"""Agent 流程的离线测试：注入传输与采集器，覆盖认领、成功上报、空闲与失败。"""

import unittest

from baseline.agent import AgentClient, AgentError
from tests.test_baseline import Collector, runner_for


class FakeTransport:
    def __init__(self, claim_status=200, claim_body=None, report_status=200):
        self.claim_status = claim_status
        self.claim_body = claim_body
        self.report_status = report_status
        self.calls = []

    def __call__(self, method, path, body=None):
        self.calls.append({"method": method, "path": path, "body": body})
        if path == "/api/v1/agent/claim":
            return self.claim_status, self.claim_body
        if path == "/api/v1/agent/report":
            return self.report_status, {"task": {"taskId": body.get("taskId")}}
        return 404, {"error": {"kind": "not_found"}}

    def report_call(self):
        return [call for call in self.calls if call["path"] == "/api/v1/agent/report"][-1]


def collector_factory():
    return Collector(
        runner_for(),
        host_id="lab-a",
        clock=lambda: "2026-12-11T00:00:00Z",
        process_reader=lambda: {"status": "ok", "scanned": 50, "suspicious": []},
    ).collect()


class AgentTests(unittest.TestCase):
    def test_claim_then_collect_and_report(self):
        transport = FakeTransport(
            claim_body={"task": {"taskId": "task-1", "workflow": "baseline"}, "envelope": "v1.abc.def"}
        )
        agent = AgentClient(transport, host_id="lab-a", collector_factory=collector_factory)
        result = agent.run_once()
        self.assertTrue(result["ok"])
        self.assertFalse(result["idle"])
        self.assertEqual(result["task_id"], "task-1")
        self.assertEqual(result["counts"].get("fail", 0), 0)

        report = transport.report_call()["body"]
        self.assertEqual(report["status"], "succeeded")
        self.assertEqual(report["envelope"], "v1.abc.def")
        self.assertEqual(report["result"]["rules_version"], "baseline-rules-v1")
        self.assertEqual(report["result"]["platform"]["id"], "ubuntu")
        self.assertFalse(report["result"]["platform"]["eol"])
        self.assertEqual(len(report["result"]["findings"]), 15)
        self.assertNotIn("facts", report["result"], "不得回传原始事实/日志")

    def test_idle_when_no_task(self):
        transport = FakeTransport(claim_status=404, claim_body={"error": {"kind": "not_found"}})
        agent = AgentClient(transport, host_id="lab-a", collector_factory=collector_factory)
        result = agent.run_once()
        self.assertEqual(result, {"ok": True, "idle": True})
        self.assertEqual(len(transport.calls), 1, "空闲时不应上报")

    def test_claim_forbidden(self):
        transport = FakeTransport(claim_status=403, claim_body={"error": {"kind": "forbidden"}})
        agent = AgentClient(transport, host_id="lab-a", collector_factory=collector_factory)
        result = agent.run_once()
        self.assertFalse(result["ok"])
        self.assertEqual(result["error_class"], "forbidden")
        self.assertFalse(any(call["path"].endswith("/report") for call in transport.calls))

    def test_collection_failure_reports_failed(self):
        def broken():
            raise RuntimeError("collector crashed")

        transport = FakeTransport(claim_body={"task": {"taskId": "task-2"}, "envelope": "v1.x.y"})
        agent = AgentClient(transport, host_id="lab-a", collector_factory=broken)
        result = agent.run_once()
        self.assertFalse(result["ok"])
        report = transport.report_call()["body"]
        self.assertEqual(report["status"], "failed")
        self.assertEqual(report["errorClass"], "internal")

    def test_report_failure_raises(self):
        transport = FakeTransport(claim_body={"task": {"taskId": "task-3"}, "envelope": "e"}, report_status=409)
        agent = AgentClient(transport, host_id="lab-a", collector_factory=collector_factory)
        with self.assertRaises(AgentError):
            agent.report("task-3", "e", "succeeded", result={"counts": {}})


    def test_profile_exception_downgrades_fail(self):
        collector = Collector(
            runner_for({("ufw", "status"): "Status: inactive\n"}),
            host_id="lab-a",
            clock=lambda: "2026-12-11T00:00:00Z",
            process_reader=lambda: {"status": "ok", "scanned": 50, "suspicious": []},
        ).collect()
        profile = {
            "exceptions": [
                {
                    "rule_id": "FW-001",
                    "reason": "lab network firewall handled upstream",
                    "owner": "ops",
                    "expires_at": "2027-01-01",
                }
            ]
        }
        transport = FakeTransport(
            claim_body={
                "task": {"taskId": "task-p", "workflow": "baseline", "scope": {"profile": profile}},
                "envelope": "v1.p",
            }
        )
        agent = AgentClient(transport, host_id="lab-a", collector_factory=lambda: collector)
        result = agent.run_once()
        self.assertTrue(result["ok"])
        report = transport.report_call()["body"]["result"]
        firewall = next(item for item in report["findings"] if item["rule_id"] == "FW-001")
        self.assertEqual(firewall["status"], "excepted")
        self.assertTrue(report["exceptions"])

    def test_rejects_unsupported_workflow(self):
        transport = FakeTransport(
            claim_body={"task": {"taskId": "task-3", "workflow": "alert"}, "envelope": "v1.y.z"}
        )
        agent = AgentClient(transport, host_id="lab-a", collector_factory=lambda: self.fail("不应采集"))
        result = agent.run_once()
        self.assertFalse(result["ok"])
        self.assertEqual(result["error_class"], "unsupported_workflow")
        report = transport.report_call()["body"]
        self.assertEqual(report["status"], "failed")
        self.assertEqual(report["errorClass"], "unsupported_workflow")
        self.assertNotIn("result", report)


if __name__ == "__main__":
    unittest.main()

