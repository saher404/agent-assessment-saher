"""只读执行器与采集 CLI 测试：固定命令清单、缺失/超时分类、CLI 摘要不含原始事实。"""

import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from baseline import run as run_module
from baseline.runner import RunnerError, is_allowed, subprocess_runner


class RunnerTests(unittest.TestCase):
    def test_allows_only_listed_commands(self):
        self.assertTrue(is_allowed(["cat", "/etc/os-release"]))
        self.assertFalse(is_allowed(["cat", "/etc/shadow"]))
        with self.assertRaises(RunnerError):
            subprocess_runner(["rm", "-rf", "/"])

    def test_missing_binary_is_classified(self):
        result = subprocess_runner(["cat", "/etc/os-release"])
        self.assertIn(result["status"], {"ok", "missing"})
        with mock.patch("baseline.runner.subprocess.run", side_effect=FileNotFoundError()):
            self.assertEqual(subprocess_runner(["cat", "/etc/os-release"])["status"], "missing")
        with mock.patch("baseline.runner.subprocess.run", side_effect=OSError("boom")):
            self.assertEqual(subprocess_runner(["cat", "/etc/os-release"])["status"], "error")

    def test_timeout_is_error(self):
        import subprocess

        with mock.patch("baseline.runner.subprocess.run", side_effect=subprocess.TimeoutExpired(cmd="x", timeout=1)):
            self.assertEqual(subprocess_runner(["cat", "/etc/os-release"])["status"], "error")

    def test_nonzero_exit_is_missing_or_error(self):
        class Completed:
            def __init__(self, code):
                self.returncode = code
                self.stdout = ""
                self.stderr = "err"

        with mock.patch("baseline.runner.subprocess.run", return_value=Completed(127)):
            self.assertEqual(subprocess_runner(["cat", "/etc/os-release"])["status"], "missing")
        with mock.patch("baseline.runner.subprocess.run", return_value=Completed(3)):
            self.assertEqual(subprocess_runner(["cat", "/etc/os-release"])["status"], "error")


class CliTests(unittest.TestCase):
    def fake_runner(self, command):
        outputs = {
            ("cat", "/etc/os-release"): "ID=debian\nVERSION_ID=12\n",
            ("uname", "-m"): "x86_64",
            ("ufw", "status"): "Status: inactive\n",
        }
        key = tuple(command)
        if key in outputs:
            return {"status": "ok", "stdout": outputs[key], "stderr": ""}
        return {"status": "missing", "stdout": "", "stderr": "not found"}

    def run_cli(self, args):
        buffer = io.StringIO()
        with mock.patch.object(run_module, "subprocess_runner", side_effect=self.fake_runner):
            with contextlib.redirect_stdout(buffer):
                code = run_module.main(args)
        return code, json.loads(buffer.getvalue())

    def test_summary_has_no_raw_facts(self):
        with tempfile.TemporaryDirectory() as directory:
            out = str(Path(directory) / "evidence.json")
            code, summary = self.run_cli(["--host-id", "lab-a", "--out", out, "--print-summary"])
            self.assertEqual(code, 0, summary)
            self.assertTrue(summary["ok"])
            self.assertEqual(summary["platform"]["family"], "debian")
            self.assertIn("counts", summary)
            self.assertNotIn("facts", summary)
            self.assertNotIn("stdout", summary)
            stored = json.loads(Path(out).read_text(encoding="utf-8"))
            self.assertIn("facts", stored["evidence"])
            self.assertIn("findings", stored["report"])

    def test_profile_file_applies_exception(self):
        with tempfile.TemporaryDirectory() as directory:
            out = str(Path(directory) / "evidence.json")
            profile = Path(directory) / "profiles.json"
            profile.write_text(
                json.dumps({"lab-a": {"role": "docker-host", "exceptions": [
                    {"rule_id": "FW-001", "reason": "依赖云安全组", "owner": "ops", "expires_at": "2027-01-31"}
                ]}}),
                encoding="utf-8",
            )
            code, summary = self.run_cli(["--host-id", "lab-a", "--profile-file", str(profile)])
            self.assertEqual(code, 0, summary)
            statuses = {item["rule_id"]: item["status"] for item in summary["findings"]}
            self.assertEqual(statuses["FW-001"], "excepted")
            self.assertEqual(summary["exceptions"]["applied"], ["FW-001"])

    def test_bad_profile_file_returns_2(self):
        with tempfile.TemporaryDirectory() as directory:
            profile = Path(directory) / "profiles.json"
            profile.write_text(json.dumps({"lab-a": {"exceptions": [{"rule_id": "NOPE"}]}}), encoding="utf-8")
            code, summary = self.run_cli(["--host-id", "lab-a", "--profile-file", str(profile)])
            self.assertEqual(code, 2)
            self.assertFalse(summary["ok"])

    def test_missing_coverage_is_not_pass(self):
        code, summary = self.run_cli(["--host-id", "lab-a"])
        self.assertEqual(code, 0)
        statuses = {item["rule_id"]: item["status"] for item in summary["findings"]}
        self.assertEqual(statuses["SSH-001"], "unknown")
        self.assertEqual(statuses["AUTH-001"], "unknown")


if __name__ == "__main__":
    unittest.main()
