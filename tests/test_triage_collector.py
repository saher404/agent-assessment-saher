"""IR-T1 应急案件登记与证据采集测试。"""

from __future__ import annotations

import contextlib
import io
import json
import shutil
import tempfile
import unittest
from pathlib import Path

from collector import triage_case

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT / "tests" / "fixtures" / "triage"
SCHEMAS = ROOT / "schemas"
ALLOWED_HOSTS = ROOT / "knowledge" / "triage-hosts.yml"
NOW = "2026-12-09T18:00:00Z"


def run_cli(arguments):
    buffer = io.StringIO()
    with contextlib.redirect_stdout(buffer):
        code = triage_case.main(arguments)
    text = buffer.getvalue().strip()
    return code, (json.loads(text) if text else None)


def collect(root, fixture_dir, extra=None):
    arguments = [
        "--collect",
        "--case-file",
        str(Path(fixture_dir) / "case.json"),
        "--root",
        str(root),
        "--schemas",
        str(SCHEMAS),
        "--fixtures",
        str(fixture_dir),
        "--allowed-hosts",
        str(ALLOWED_HOSTS),
        "--now",
        NOW,
    ]
    if extra:
        arguments.extend(extra)
    return run_cli(arguments)


def evidence_path(root, case_id, revision, group):
    return Path(root) / "evidence" / "lab-a" / case_id / str(revision) / f"{group}.json"


def read_package(root, case_id, revision, group):
    return json.loads(evidence_path(root, case_id, revision, group).read_text(encoding="utf-8"))


class TriageCollectorTests(unittest.TestCase):
    def test_authorized_maintenance_case(self):
        with tempfile.TemporaryDirectory() as root:
            code, result = collect(root, FIXTURES / "authorized-maintenance")
            self.assertEqual(code, 0, result)
            self.assertEqual(result["revision"], 1)
            self.assertEqual(result["publish_seq"], 1)
            self.assertFalse(result["idempotent"])

            auth = read_package(root, "IR-LAB-AUTH-0001", 1, "auth")
            activity = read_package(root, "IR-LAB-AUTH-0001", 1, "activity")
            maintenance = read_package(root, "IR-LAB-AUTH-0001", 1, "maintenance")

            # journal 与 auth.log 的同一条登录只计一次，并保留两个来源。
            self.assertEqual(auth["event_count"], 1)
            self.assertEqual(sorted(auth["events"][0]["sources"]), ["auth_log", "journal"])
            self.assertEqual(auth["events"][0]["event_type"], "ssh_login")
            self.assertEqual(auth["events"][0]["result"], "success")
            self.assertEqual(auth["events"][0]["source_scope"], "public")
            self.assertEqual(activity["event_count"], 3)
            self.assertEqual(maintenance["event_count"], 1)
            self.assertEqual(auth["coverage_detail"]["status"], "complete")
            self.assertEqual(maintenance["coverage_detail"]["status"], "complete")
            self.assertEqual(auth["clock"]["status"], "trusted")

            # 脱敏：原始 IP 不落盘，来源代号保留。
            raw = evidence_path(root, "IR-LAB-AUTH-0001", 1, "auth").read_text(encoding="utf-8")
            self.assertNotIn("198.51.100.10", raw)
            self.assertIn("src-", raw)
            self.assertNotIn('"label"', raw)

            code, verified = run_cli(["--verify", "--root", str(root)])
            self.assertEqual(code, 0)
            self.assertEqual(verified["checked"], 4)

    def test_revision_increment_and_idempotency(self):
        with tempfile.TemporaryDirectory() as root:
            code, first = collect(root, FIXTURES / "authorized-maintenance")
            self.assertEqual(code, 0)
            code, again = collect(root, FIXTURES / "authorized-maintenance")
            self.assertEqual(code, 0)
            self.assertTrue(again["idempotent"])
            self.assertEqual(again["revision"], 1)

            with tempfile.TemporaryDirectory() as variant:
                shutil.copytree(FIXTURES / "authorized-maintenance", variant, dirs_exist_ok=True)
                sources = json.loads((Path(variant) / "sources.json").read_text(encoding="utf-8"))
                sources["journal"]["records"].append(
                    {
                        "observed_at": "2026-12-09T01:06:00Z",
                        "MESSAGE": "Failed password for root from 203.0.113.9 port 3333 ssh2",
                        "_PID": "500",
                        "_COMM": "sshd",
                    }
                )
                (Path(variant) / "sources.json").write_text(json.dumps(sources), encoding="utf-8")
                code, second = collect(root, variant)
                self.assertEqual(code, 0, second)
                self.assertEqual(second["revision"], 2)
                self.assertFalse(second["idempotent"])
                self.assertTrue((Path(root) / "cases/lab-a/IR-LAB-AUTH-0001/revisions/0001.json").exists())
                self.assertTrue((Path(root) / "cases/lab-a/IR-LAB-AUTH-0001/revisions/0002.json").exists())
                auth2 = read_package(root, "IR-LAB-AUTH-0001", 2, "auth")
                self.assertEqual(auth2["event_count"], 2)

    def test_source_failure_is_explicit(self):
        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as variant:
            shutil.copytree(FIXTURES / "authorized-maintenance", variant, dirs_exist_ok=True)
            sources = json.loads((Path(variant) / "sources.json").read_text(encoding="utf-8"))
            sources["journal"] = {"status": "unavailable", "records": [], "notes": ["journald 停用"]}
            sources["auth_log"] = {"status": "missing", "lines": []}
            (Path(variant) / "sources.json").write_text(json.dumps(sources), encoding="utf-8")
            code, result = collect(root, variant)
            self.assertEqual(code, 0, result)
            auth = read_package(root, "IR-LAB-AUTH-0001", 1, "auth")
            self.assertEqual(auth["coverage_detail"]["status"], "unavailable")
            self.assertEqual(auth["event_count"], 0)
            notes = json.dumps(auth["coverage_detail"], ensure_ascii=False)
            self.assertIn("journald 停用", notes)

    def test_rotated_log_marks_partial(self):
        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as variant:
            shutil.copytree(FIXTURES / "authorized-maintenance", variant, dirs_exist_ok=True)
            sources = json.loads((Path(variant) / "sources.json").read_text(encoding="utf-8"))
            sources["auth_log"]["status"] = "rotated"
            sources["auth_log"]["retained_from"] = "2026-12-09T01:04:00Z"
            (Path(variant) / "sources.json").write_text(json.dumps(sources), encoding="utf-8")
            code, result = collect(root, variant)
            self.assertEqual(code, 0, result)
            auth = read_package(root, "IR-LAB-AUTH-0001", 1, "auth")
            self.assertEqual(auth["coverage_detail"]["status"], "partial")

    def test_clock_skew_detected(self):
        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as variant:
            shutil.copytree(FIXTURES / "authorized-maintenance", variant, dirs_exist_ok=True)
            sources = json.loads((Path(variant) / "sources.json").read_text(encoding="utf-8"))
            sources["journal"]["records"].append(
                {
                    "observed_at": "2026-12-09T01:10:30Z",
                    "MESSAGE": "Accepted publickey for root from 203.0.113.11 port 5555 ssh2",
                    "_PID": "600",
                    "_COMM": "sshd",
                }
            )
            (Path(variant) / "sources.json").write_text(json.dumps(sources), encoding="utf-8")
            code, result = collect(root, variant)
            self.assertEqual(code, 0, result)
            auth = read_package(root, "IR-LAB-AUTH-0001", 1, "auth")
            # 窗口内仍有事件时，边界外的一条不算整体时钟偏移。
            self.assertEqual(auth["clock"]["status"], "trusted")
            self.assertEqual(auth["event_count"], 1)

        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as variant:
            shutil.copytree(FIXTURES / "authorized-maintenance", variant, dirs_exist_ok=True)
            sources = json.loads((Path(variant) / "sources.json").read_text(encoding="utf-8"))
            for record in sources["journal"]["records"]:
                record["observed_at"] = record["observed_at"].replace("2026-12-09T01:", "2026-12-09T02:")
            for index, line in enumerate(sources["auth_log"]["lines"]):
                sources["auth_log"]["lines"][index] = line.replace(" 01:", " 02:")
            (Path(variant) / "sources.json").write_text(json.dumps(sources), encoding="utf-8")
            code, result = collect(root, variant)
            self.assertEqual(code, 0, result)
            auth = read_package(root, "IR-LAB-AUTH-0001", 1, "auth")
            self.assertEqual(auth["clock"]["status"], "skewed")
            self.assertGreater(auth["clock"]["max_skew_seconds"], 0)

    def test_tamper_detected(self):
        with tempfile.TemporaryDirectory() as root:
            collect(root, FIXTURES / "authorized-maintenance")
            path = evidence_path(root, "IR-LAB-AUTH-0001", 1, "activity")
            path.write_bytes(path.read_bytes() + b" ")
            code, result = run_cli(["--verify", "--root", str(root)])
            self.assertEqual(code, 4)
            self.assertFalse(result["ok"])
            self.assertEqual(len(result["problems"]), 1)

    def test_host_whitelist(self):
        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as variant:
            shutil.copytree(FIXTURES / "authorized-maintenance", variant, dirs_exist_ok=True)
            case = json.loads((Path(variant) / "case.json").read_text(encoding="utf-8"))
            case["host_id"] = "lab-z"
            (Path(variant) / "case.json").write_text(json.dumps(case), encoding="utf-8")
            code, result = collect(root, variant)
            self.assertEqual(code, 2)
            self.assertEqual(result["error_class"], "invalid_input")

    def test_ssh_failure_and_invalid_user_are_kept(self):
        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as variant:
            shutil.copytree(FIXTURES / "authorized-maintenance", variant, dirs_exist_ok=True)
            sources = json.loads((Path(variant) / "sources.json").read_text(encoding="utf-8"))
            sources["journal"]["records"].append(
                {
                    "observed_at": "2026-12-09T01:07:00Z",
                    "MESSAGE": "Invalid user ghost from 192.0.2.9 port 5555",
                    "_PID": "700",
                    "_COMM": "sshd",
                }
            )
            sources["auth_log"]["lines"].append(
                "Dec  9 01:07:00 lab-a sshd[700]: Invalid user ghost from 192.0.2.9 port 5555"
            )
            (Path(variant) / "sources.json").write_text(json.dumps(sources), encoding="utf-8")
            code, result = collect(root, variant)
            self.assertEqual(code, 0, result)
            auth = read_package(root, "IR-LAB-AUTH-0001", 1, "auth")
            self.assertEqual(auth["event_count"], 2)
            failure = [event for event in auth["events"] if event["result"] == "failure"][0]
            self.assertEqual(failure["account_ref"], "ghost")
            self.assertEqual(sorted(failure["sources"]), ["auth_log", "journal"])
            self.assertNotIn("192.0.2.9", evidence_path(root, "IR-LAB-AUTH-0001", 1, "auth").read_text(encoding="utf-8"))

    def test_audit_session_mapping_and_denial(self):
        with tempfile.TemporaryDirectory() as root:
            code, result = collect(root, FIXTURES / "authorized-maintenance")
            self.assertEqual(code, 0, result)
            auth = read_package(root, "IR-LAB-AUTH-0001", 1, "auth")
            activity = read_package(root, "IR-LAB-AUTH-0001", 1, "activity")
            self.assertEqual(auth["events"][0]["audit_session_ref"], "audit-42")
            sudo = [event for event in activity["events"] if event["event_type"] == "privilege_action"][0]
            self.assertEqual(sudo["audit_session_ref"], "audit-42")

        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as variant:
            shutil.copytree(FIXTURES / "authorized-maintenance", variant, dirs_exist_ok=True)
            sources = json.loads((Path(variant) / "sources.json").read_text(encoding="utf-8"))
            sources["maintenance"]["records"].append(
                {
                    "operator_ref": "tech-a",
                    "target": "demo",
                    "action_class": "systemctl",
                    "ticket": "CHG-DENIED-0002",
                    "granted_from": "2026-12-09T00:55:00Z",
                    "granted_to": "2026-12-09T01:10:00Z",
                    "decision": "denied",
                }
            )
            (Path(variant) / "sources.json").write_text(json.dumps(sources), encoding="utf-8")
            code, result = collect(root, variant)
            self.assertEqual(code, 0, result)
            maintenance = read_package(root, "IR-LAB-AUTH-0001", 1, "maintenance")
            results = sorted(event["result"] for event in maintenance["events"])
            self.assertEqual(results, ["failure", "success"])

    def test_source_scope_classification(self):
        from collector.triage_sources import source_scope

        self.assertEqual(source_scope("198.51.100.10"), "public")
        self.assertEqual(source_scope("10.1.2.3"), "private")
        self.assertEqual(source_scope("172.20.3.4"), "private")
        self.assertEqual(source_scope("127.0.0.1"), "loopback")
        self.assertEqual(source_scope("::1"), "loopback")
        self.assertEqual(source_scope("not-an-ip"), "unknown")

    def test_labels_stay_outside_evidence(self):
        labels = json.loads((FIXTURES / "simulated-compromise" / "labels.json").read_text(encoding="utf-8"))
        self.assertEqual(labels["marker"], "simulated_compromise")
        with tempfile.TemporaryDirectory() as root:
            code, result = collect(root, FIXTURES / "simulated-compromise")
            self.assertEqual(code, 0, result)
            for group in ("auth", "activity", "maintenance"):
                package = read_package(root, "IR-LAB-SIM-0003", 1, group)
                self.assertNotIn("label", package)
                self.assertNotIn("verdict", package)
            maintenance = read_package(root, "IR-LAB-SIM-0003", 1, "maintenance")
            # 没有工单文件是"未配置"，与"已观察零条"区分。
            self.assertEqual(maintenance["coverage_detail"]["sources"][0]["status"], "not_configured")
            self.assertEqual(maintenance["coverage_detail"]["status"], "partial")

    def test_different_sessions_are_not_merged(self):
        with tempfile.TemporaryDirectory() as root:
            code, result = collect(root, FIXTURES / "different-session")
            self.assertEqual(code, 0, result)
            auth = read_package(root, "IR-LAB-CONTROL-0002", 1, "auth")
            self.assertEqual(auth["event_count"], 2)
            sessions = {event["session_ref"] for event in auth["events"]}
            self.assertEqual(sessions, {"sshd-100", "sshd-300"})
            activity = read_package(root, "IR-LAB-CONTROL-0002", 1, "activity")
            sudo = [event for event in activity["events"] if event["event_type"] == "privilege_action"]
            self.assertEqual(sudo[0]["session_ref"], "audit-99")


if __name__ == "__main__":
    unittest.main()
