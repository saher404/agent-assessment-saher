"""Stage 2 进程可执行路径扫描与规则测试（不读取真实 /proc）。"""

import tempfile
import unittest
from pathlib import Path

from baseline.collect import read_process_exes
from baseline.rules import evaluate


def facts_with(processes):
    return {
        "platform": {"id": "ubuntu", "version": "24.04", "family": "debian", "supported": True, "eol": False},
        "ssh": {"status": "ok", "effective": {"permitrootlogin": "no", "passwordauthentication": "no"}},
        "accounts": {"status": "ok", "uid0_accounts": ["root"], "empty_password_accounts": []},
        "cron": {"status": "ok", "entries": [], "world_writable": []},
        "services": {"status": "ok", "enabled": []},
        "listeners": {"status": "ok", "non_loopback": []},
        "disk": {"status": "ok", "root_use_percent": 10},
        "packages": {"status": "ok", "manager": "dpkg", "count": 1},
        "kernel": {"status": "ok", "randomize_va_space": 2, "ip_forward": False, "protected_hardlinks": True},
        "firewall": {"status": "ok", "manager": "ufw", "active": True},
        "files": {"status": "ok", "entries": [], "world_writable": []},
        "processes": processes,
    }


class ProcessScanTests(unittest.TestCase):
    def test_classifies_temporary_and_deleted_executables(self):
        with tempfile.TemporaryDirectory() as directory:
            for name in ("101", "102", "103", "self"):
                (Path(directory) / name).mkdir()
            targets = {
                "101": "/usr/bin/sshd",
                "102": "/tmp/evil",
                "103": "/usr/bin/old (deleted)",
            }

            def fake_readlink(path):
                pid = Path(path).parent.name
                if pid in targets:
                    return targets[pid]
                raise FileNotFoundError(path)

            result = read_process_exes(directory, readlink=fake_readlink)
        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["scanned"], 3)
        self.assertEqual(
            result["suspicious"],
            [
                {"pid": 102, "kind": "temporary_directory_executable"},
                {"pid": 103, "kind": "deleted_executable"},
            ],
        )

    def test_no_evidence_means_unknown_not_pass(self):
        report = evaluate({"host_id": "lab-a", "facts": facts_with({"status": "missing", "scanned": 0, "suspicious": []}), "coverage": {}})
        by_id = {item["rule_id"]: item["status"] for item in report["findings"]}
        self.assertEqual(by_id["PROC-001"], "unknown")

    def test_suspicious_process_fails(self):
        report = evaluate(
            {
                "host_id": "lab-a",
                "facts": facts_with({"status": "ok", "scanned": 10, "suspicious": [{"pid": 5, "kind": "deleted_executable"}]}),
                "coverage": {"processes": "ok"},
            }
        )
        by_id = {item["rule_id"]: item["status"] for item in report["findings"]}
        self.assertEqual(by_id["PROC-001"], "fail")

    def test_clean_processes_pass(self):
        report = evaluate({"host_id": "lab-a", "facts": facts_with({"status": "ok", "scanned": 10, "suspicious": []}), "coverage": {}})
        by_id = {item["rule_id"]: item["status"] for item in report["findings"]}
        self.assertEqual(by_id["PROC-001"], "pass")


if __name__ == "__main__":
    unittest.main()
