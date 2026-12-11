"""Stage 4 导入 CLI 测试：临时文件与固定输入，不访问网络。"""

import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path

from alerts import cli


def run_cli(args):
    buffer = io.StringIO()
    with contextlib.redirect_stdout(buffer):
        code = cli.main(args)
    return code, json.loads(buffer.getvalue())


def write(directory, name, content):
    path = Path(directory) / name
    path.write_text(content, encoding="utf-8")
    return str(path)


ALERTS = [
    {
        "alert_id": "a1",
        "source": "edr",
        "rule_id": "R-1",
        "observed_at": "2026-12-11T00:00:00Z",
        "host_id": "lab-a",
        "severity": "medium",
        "source_scope": "public",
        "title": "login",
    },
    {
        "alert_id": "a2",
        "source": "edr",
        "rule_id": "R-1",
        "observed_at": "2026-12-11T00:05:00Z",
        "host_id": "lab-a",
        "severity": "medium",
        "source_scope": "public",
        "title": "login",
    },
    {
        "alert_id": "a3",
        "source": "edr",
        "rule_id": "R-2",
        "observed_at": "2026-12-11T00:05:00Z",
        "host_id": "lab-a",
        "severity": "high",
        "source_scope": "public",
        "title": "priv",
    },
]


class CliTests(unittest.TestCase):
    def test_json_import_writes_report_and_manifest(self):
        with tempfile.TemporaryDirectory() as directory:
            source = write(directory, "alerts.json", json.dumps({"alerts": ALERTS}))
            out = str(Path(directory) / "report.json")
            store = str(Path(directory) / "store")
            code, summary = run_cli(["--input", source, "--out", out, "--store", store])
            self.assertEqual(code, 0, summary)
            self.assertFalse(summary["idempotent"])
            self.assertEqual(summary["metrics"]["input"], 3)
            self.assertEqual(summary["metrics"]["suppressed"], 1)
            self.assertEqual(summary["metrics"]["high_severity_kept"], 1)

            report = json.loads(Path(out).read_text(encoding="utf-8"))
            self.assertEqual(len(report["records"]), 3)
            self.assertEqual(report["input"]["rows"], 3)
            self.assertIn("sha256", report["input"])
            records = {item["alert_id"]: item for item in report["records"]}
            self.assertEqual(records["a2"]["reason"], "duplicate_window")
            self.assertEqual(records["a3"]["decision"], "kept")

            manifest = Path(store) / "manifest.jsonl"
            self.assertEqual(len(manifest.read_text(encoding="utf-8").strip().splitlines()), 1)

    def test_reimport_same_input_is_idempotent(self):
        with tempfile.TemporaryDirectory() as directory:
            source = write(directory, "alerts.json", json.dumps(ALERTS))
            out = str(Path(directory) / "report.json")
            store = str(Path(directory) / "store")
            first = run_cli(["--input", source, "--out", out, "--store", store])[1]
            code, second = run_cli(["--input", source, "--out", out, "--store", store])
            self.assertEqual(code, 0)
            self.assertTrue(second["idempotent"])
            self.assertEqual(second["report"], out)
            self.assertEqual(second["metrics"], first["metrics"])
            lines = (Path(store) / "manifest.jsonl").read_text(encoding="utf-8").strip().splitlines()
            self.assertEqual(len(lines), 1, "幂等导入不应重复写 manifest")

    def test_csv_import_and_row_rejection(self):
        with tempfile.TemporaryDirectory() as directory:
            header = "alert_id,source,rule_id,observed_at,host_id,severity,source_scope,title\n"
            rows = (
                "a1,edr,R-1,2026-12-11T00:00:00Z,lab-a,medium,public,login\n"
                "bad,edr,R-1,not-a-time,lab-a,medium,public,login\n"
            )
            source = write(directory, "alerts.csv", header + rows)
            out = str(Path(directory) / "report.json")
            code, summary = run_cli(["--input", source, "--format", "csv", "--out", out])
            self.assertEqual(code, 0, summary)
            self.assertEqual(summary["metrics"]["input"], 1)
            self.assertEqual(summary["rejected"], 1)
            report = json.loads(Path(out).read_text(encoding="utf-8"))
            self.assertEqual(report["rejected"][0]["kind"], "invalid_input")

    def test_maintenance_window_suppresses_medium_only(self):
        with tempfile.TemporaryDirectory() as directory:
            source = write(directory, "alerts.json", json.dumps(ALERTS))
            maintenance = write(
                directory,
                "maintenance.json",
                json.dumps([{"id": "CHG-1", "host_id": "lab-a", "start": "2026-12-10T00:00:00Z", "end": "2026-12-12T00:00:00Z"}]),
            )
            out = str(Path(directory) / "report.json")
            code, summary = run_cli(["--input", source, "--out", out, "--maintenance", maintenance])
            self.assertEqual(code, 0, summary)
            self.assertEqual(summary["metrics"]["suppressed"], 2, "窗口内的两条中危都应抑制")
            report = json.loads(Path(out).read_text(encoding="utf-8"))
            records = {item["alert_id"]: item for item in report["records"]}
            self.assertEqual(records["a1"]["reason"], "maintenance_window")
            self.assertEqual(records["a2"]["reason"], "maintenance_window")
            self.assertEqual(records["a3"]["decision"], "kept", "高危不因维护窗口抑制")

    def test_db_import_persists_and_is_idempotent(self):
        with tempfile.TemporaryDirectory() as directory:
            source = write(directory, "alerts.json", json.dumps(ALERTS))
            out = str(Path(directory) / "report.json")
            db = str(Path(directory) / "alerts.db")
            code, summary = run_cli(["--input", source, "--out", out, "--db", db])
            self.assertEqual(code, 0, summary)
            self.assertFalse(summary["idempotent"])

            from alerts.store import AlertStore

            store = AlertStore(db)
            self.assertEqual(store.get_alert("a1")["decision"], "kept")
            self.assertEqual(store.get_alert("a2")["decision"], "suppressed")
            store.close()

            code, again = run_cli(["--input", source, "--out", out, "--db", db])
            self.assertEqual(code, 0)
            self.assertTrue(again["idempotent"])
            self.assertEqual(again["report"], out)

    def test_evaluate_mode_outputs_denominators(self):
        with tempfile.TemporaryDirectory() as directory:
            source = write(directory, "alerts.json", json.dumps(ALERTS))
            truth = write(
                directory,
                "truth.json",
                json.dumps({"a1": "keep", "a2": "suppress", "a3": "keep"}),
            )
            out = str(Path(directory) / "metrics.json")
            code, summary = run_cli(["--input", source, "--truth", truth, "--out", out])
            self.assertEqual(code, 0, summary)
            self.assertEqual(summary["mode"], "evaluate")
            metrics = summary["metrics"]
            self.assertEqual(metrics["labeled"], 3)
            self.assertEqual(metrics["truth_keep"], 2)
            self.assertEqual(metrics["truth_suppress"], 1)
            self.assertEqual(metrics["false_suppression"], [])
            self.assertEqual(metrics["missed_suppression"], [])
            self.assertNotIn("records", metrics)
            on_disk = json.loads(Path(out).read_text(encoding="utf-8"))
            self.assertEqual(on_disk["truth_suppress"], 1)

    def test_evaluate_mode_rejects_bad_truth(self):
        with tempfile.TemporaryDirectory() as directory:
            source = write(directory, "alerts.json", json.dumps(ALERTS))
            bad = write(directory, "truth.json", "[]")
            code, summary = run_cli(["--input", source, "--truth", bad])
            self.assertEqual(code, 2)
            self.assertFalse(summary["ok"])

    def test_missing_input_returns_2(self):
        code, summary = run_cli(["--input", "does-not-exist.json"])
        self.assertEqual(code, 2)
        self.assertFalse(summary["ok"])

    def test_invalid_json_returns_2(self):
        with tempfile.TemporaryDirectory() as directory:
            source = write(directory, "bad.json", "{not-json")
            code, summary = run_cli(["--input", source])
            self.assertEqual(code, 2)
            self.assertFalse(summary["ok"])


if __name__ == "__main__":
    unittest.main()
