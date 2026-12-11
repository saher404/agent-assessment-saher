"""跨语言 mTLS 端到端：Node 控制面 + Python Agent 用真实设备证书完成任务闭环。

仅本机回环；需要 node 与 openssl，缺少时跳过。
"""

import json
import os
import shutil
import subprocess
import tempfile
import time
import unittest
from pathlib import Path

from baseline.agent import AgentClient, https_transport
from tests.test_baseline import Collector, runner_for

ROOT = Path(__file__).resolve().parents[1]
SECRET = "s" * 40
OPERATOR = "operator-token-0001"
NODE = shutil.which("node")
OPENSSL = shutil.which("openssl")


def issue(directory, *args):
    output = subprocess.run(
        [NODE, str(ROOT / "tools" / "issue-cert.mjs"), "--out-dir", directory, *args],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=True,
    )
    return json.loads(output.stdout)


def wait_startup(process, timeout=30):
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
            return payload
    raise RuntimeError("等待控制面启动超时")


def call(url, method, path, token=None, body=None, verify=True):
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


@unittest.skipIf(NODE is None or OPENSSL is None, "需要 node 与 openssl")
class MtlsE2ETests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        base = self.directory.name
        self.server = issue(base, "--server")
        self.device = issue(base, "--host-id", "lab-a")
        env = {
            **os.environ,
            "CONTROL_SECRET": SECRET,
            "CONTROL_TOKENS": json.dumps(
                [
                    {"token": OPERATOR, "role": "operator"},
                    {"token": "agent-lab-a-token-01", "role": "agent", "hosts": ["lab-a"]},
                ]
            ),
            "CONTROL_PORT": "0",
            "CONTROL_DB": str(Path(base) / "control.db"),
            "CONTROL_MTLS_PORT": "0",
            "CONTROL_MTLS_KEY": self.server["key"],
            "CONTROL_MTLS_CERT": self.server["cert"],
            "CONTROL_MTLS_CA": self.server["ca"],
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
            startup = wait_startup(self.process)
            self.url = startup["url"]
            self.mtls_url = startup["mtlsUrl"]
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

    def test_device_certificate_agent_loop(self):
        status, payload = call(
            self.url,
            "POST",
            "/api/v1/devices/request",
            OPERATOR,
            {
                "hostId": "lab-a",
                "platform": "ubuntu",
                "agentVersion": "0.4.0-stage2",
                "certificateFingerprint": self.device["fingerprint"],
            },
        )
        self.assertEqual(status, 201, payload)
        self.assertEqual(call(self.url, "POST", "/api/v1/devices/lab-a/approve", OPERATOR, {})[0], 200)
        status, created = call(
            self.url,
            "POST",
            "/api/v1/tasks",
            OPERATOR,
            {"workflow": "baseline", "hostIds": ["lab-a"], "policyVersion": "policy-v1", "clientRequestId": "mtls-e2e"},
        )
        self.assertEqual(status, 201, created)
        task_id = created["task"]["taskId"]

        agent = AgentClient(
            https_transport(self.mtls_url, self.device["key"], self.device["cert"], self.server["ca"]),
            host_id="lab-a",
            collector_factory=lambda: Collector(
                runner_for(), host_id="lab-a", clock=lambda: "2026-12-11T00:00:00Z"
            ).collect(),
        )
        result = agent.run_once()
        self.assertTrue(result["ok"], result)

        status, task = call(self.url, "GET", f"/api/v1/tasks/{task_id}", OPERATOR)
        self.assertEqual(status, 200)
        self.assertEqual(task["status"], "succeeded")
        self.assertEqual(task["hosts"]["lab-a"]["result"]["platform"]["id"], "ubuntu")

    def test_unbound_certificate_is_rejected(self):
        status, payload = call(
            self.url,
            "POST",
            "/api/v1/devices/request",
            OPERATOR,
            {
                "hostId": "lab-a",
                "platform": "ubuntu",
                "agentVersion": "0.4.0-stage2",
                "certificateFingerprint": "f" * 64,
            },
        )
        self.assertEqual(status, 201, payload)
        call(self.url, "POST", "/api/v1/devices/lab-a/approve", OPERATOR, {})
        transport = https_transport(self.mtls_url, self.device["key"], self.device["cert"], self.server["ca"])
        agent = AgentClient(transport, host_id="lab-a", collector_factory=lambda: {})
        result = agent.run_once()
        self.assertFalse(result["ok"], result)
        self.assertEqual(result["error_class"], "unauthenticated")


if __name__ == "__main__":
    unittest.main()
