"""跨语言端到端：Node 控制面（standalone）+ Python 基线 Agent 完成一次任务闭环。

仅本机回环；Node 不可用时跳过。验证：设备审批 → 任务创建 → Agent 认领 → 只读采集 →
规则判定 → 回传结果 → 报告接口可读，且未审批设备不能建任务。
"""

import json
import os
import shutil
import subprocess
import tempfile
import time
import unittest
from pathlib import Path

from baseline.agent import AgentClient, bearer_transport
from tests.test_baseline import Collector, runner_for

ROOT = Path(__file__).resolve().parents[1]
SECRET = "s" * 40
OPERATOR = "operator-token-0001"
AGENT_TOKEN = "agent-lab-a-token-01"
NODE = shutil.which("node")


def wait_for_url(process, timeout=20):
    deadline = time.time() + timeout
    while time.time() < deadline:
        line = process.stdout.readline()
        if not line:
            if process.poll() is not None:
                raise RuntimeError("控制面提前退出")
            continue
        try:
            payload = json.loads(line)
        except json.JSONDecodeError:
            continue
        if payload.get("event") == "control_plane_started":
            return payload["url"]
    raise RuntimeError("等待控制面启动超时")


def call(url, method, path, token=None, body=None):
    import http.client
    from urllib.parse import urlparse

    parsed = urlparse(url)
    connection = http.client.HTTPConnection(parsed.hostname, parsed.port, timeout=10)
    headers = {}
    if token:
        headers["authorization"] = f"Bearer {token}"
    payload = None
    if body is not None:
        payload = json.dumps(body)
        headers["content-type"] = "application/json"
    try:
        connection.request(method, path, body=payload, headers=headers)
        response = connection.getresponse()
        text = response.read().decode("utf-8")
        return response.status, (json.loads(text) if text else None)
    finally:
        connection.close()


@unittest.skipIf(NODE is None, "需要 node 才能跑控制面端到端")
class ControlPlaneAgentE2ETests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        env = {
            **os.environ,
            "CONTROL_SECRET": SECRET,
            "CONTROL_TOKENS": json.dumps(
                [
                    {"token": OPERATOR, "role": "operator"},
                    {"token": AGENT_TOKEN, "role": "agent", "hosts": ["lab-a"]},
                ]
            ),
            "CONTROL_PORT": "0",
            "CONTROL_DB": str(Path(self.directory.name) / "control.db"),
        }
        self.process = subprocess.Popen(
            [NODE, str(ROOT / "server" / "standalone.mjs")],
            cwd=str(ROOT),
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        try:
            self.url = wait_for_url(self.process)
        except Exception:
            self.process.kill()
            raise

    def tearDown(self):
        self.process.terminate()
        try:
            self.process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            self.process.kill()
        for stream in (self.process.stdout, self.process.stderr):
            if stream:
                stream.close()
        self.directory.cleanup()

    def test_baseline_task_loop_end_to_end(self):
        status, _ = call(self.url, "POST", "/api/v1/devices/request", OPERATOR, {
            "hostId": "lab-a",
            "platform": "ubuntu",
            "agentVersion": "0.4.0-stage2",
        })
        self.assertEqual(status, 201)
        status, _ = call(self.url, "POST", "/api/v1/devices/lab-a/approve", OPERATOR, {})
        self.assertEqual(status, 200)

        status, created = call(self.url, "POST", "/api/v1/tasks", OPERATOR, {
            "workflow": "baseline",
            "hostIds": ["lab-a"],
            "policyVersion": "policy-v1",
            "clientRequestId": "e2e-1",
        })
        self.assertEqual(status, 201, created)
        task_id = created["task"]["taskId"]

        agent = AgentClient(
            bearer_transport(self.url, AGENT_TOKEN),
            host_id="lab-a",
            collector_factory=lambda: Collector(
                runner_for(), host_id="lab-a", clock=lambda: "2026-12-11T00:00:00Z"
            ).collect(),
        )
        result = agent.run_once()
        self.assertTrue(result["ok"], result)
        self.assertEqual(result["counts"].get("fail", 0), 0, result)

        status, task = call(self.url, "GET", f"/api/v1/tasks/{task_id}", OPERATOR)
        self.assertEqual(status, 200)
        self.assertEqual(task["status"], "succeeded")
        self.assertEqual(task["hosts"]["lab-a"]["result"]["platform"]["id"], "ubuntu")

        # 报告接口返回 Markdown，包含规则结论
        import http.client
        from urllib.parse import urlparse

        parsed = urlparse(self.url)
        connection = http.client.HTTPConnection(parsed.hostname, parsed.port, timeout=10)
        try:
            connection.request("GET", f"/api/v1/tasks/{task_id}/report?format=md", headers={"authorization": f"Bearer {OPERATOR}"})
            response = connection.getresponse()
            markdown = response.read().decode("utf-8")
            self.assertEqual(response.status, 200)
            self.assertIn("## 逐主机结果", markdown)
            self.assertIn("| OS-001 | pass |", markdown)
        finally:
            connection.close()

    def test_unapproved_device_cannot_create_task(self):
        status, _ = call(self.url, "POST", "/api/v1/devices/request", OPERATOR, {
            "hostId": "lab-a",
            "platform": "ubuntu",
            "agentVersion": "0.4.0-stage2",
        })
        self.assertEqual(status, 201)
        status, payload = call(self.url, "POST", "/api/v1/tasks", OPERATOR, {
            "workflow": "baseline",
            "hostIds": ["lab-a"],
            "policyVersion": "policy-v1",
        })
        self.assertEqual(status, 403, payload)


if __name__ == "__main__":
    unittest.main()
