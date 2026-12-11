"""常驻 Agent 入口测试：不连网、不采集，验证参数校验与循环行为。"""

import contextlib
import io
import json
import unittest

from baseline import agent_cli
from baseline.agent import AgentError


class FakeAgent:
    def __init__(self, results):
        self.results = list(results)
        self.calls = 0

    def run_once(self):
        item = self.results[min(self.calls, len(self.results) - 1)]
        self.calls += 1
        if isinstance(item, Exception):
            raise item
        return item


def run_cli(args, agent, sleeps=None):
    recorded = sleeps if sleeps is not None else []
    buffer = io.StringIO()
    with contextlib.redirect_stdout(buffer):
        code = agent_cli.main(args, sleep=lambda seconds: recorded.append(seconds), build=lambda _: agent)
    lines = [json.loads(line) for line in buffer.getvalue().splitlines() if line.strip()]
    return code, lines


ARGS = [
    "--control-url",
    "https://127.0.0.1:8788",
    "--host-id",
    "lab-a",
    "--key",
    "k.pem",
    "--cert",
    "c.pem",
    "--ca",
    "ca.pem",
]


class AgentCliTests(unittest.TestCase):
    def test_once_runs_single_task(self):
        agent = FakeAgent([{"ok": True, "idle": False, "task_id": "task-1"}])
        code, lines = run_cli(ARGS + ["--once"], agent)
        self.assertEqual(code, 0)
        self.assertEqual(agent.calls, 1)
        self.assertEqual(lines[-1]["event"], "agent_run")
        self.assertEqual(lines[-1]["task_id"], "task-1")
        self.assertTrue(lines[-1]["ok"])

    def test_max_runs_and_interval(self):
        agent = FakeAgent([{"ok": True, "idle": True}])
        sleeps = []
        code, lines = run_cli(ARGS + ["--max-runs", "2", "--interval", "5"], agent, sleeps)
        self.assertEqual(code, 0)
        self.assertEqual(agent.calls, 2)
        self.assertEqual(sleeps, [5])
        self.assertEqual(len([line for line in lines if line["event"] == "agent_run"]), 2)

    def test_agent_error_marks_failure(self):
        agent = FakeAgent([AgentError("unauthenticated", "bad cert")])
        code, lines = run_cli(ARGS + ["--once"], agent)
        self.assertEqual(code, 1)
        self.assertEqual(lines[0]["event"], "agent_error")
        self.assertEqual(lines[0]["kind"], "unauthenticated")
        self.assertEqual(lines[-1]["error_class"], "unauthenticated")

    def test_rejects_non_https_and_bad_interval(self):
        agent = FakeAgent([{"ok": True}])
        code, lines = run_cli(
            ["--control-url", "http://127.0.0.1:8787", "--host-id", "a", "--key", "k", "--cert", "c", "--ca", "ca", "--once"],
            agent,
        )
        self.assertEqual(code, 2)
        self.assertEqual(lines[0]["event"], "agent_config_error")
        code, _ = run_cli(ARGS + ["--interval", "0", "--once"], agent)
        self.assertEqual(code, 2)

    def test_unexpected_exception_does_not_crash_loop(self):
        agent = FakeAgent([RuntimeError("boom"), {"ok": True, "idle": True}])
        code, lines = run_cli(ARGS + ["--max-runs", "2"], agent, [])
        self.assertEqual(code, 1)
        self.assertEqual([line["event"] for line in lines], ["agent_error", "agent_run", "agent_run"])


if __name__ == "__main__":
    unittest.main()
