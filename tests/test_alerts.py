"""Stage 4 降噪内核测试：固定输入、固定窗口，不调用模型或外部服务。"""

import unittest

from alerts.normalize import AlertError, ingest, normalize
from alerts.suppress import reduce_alerts


def alert(alert_id="a1", observed_at="2026-12-11T00:00:00Z", severity="medium", host="lab-a", rule="R-1", account=None, scope="public"):
    return {
        "alert_id": alert_id,
        "source": "edr",
        "rule_id": rule,
        "observed_at": observed_at,
        "host_id": host,
        "severity": severity,
        "source_scope": scope,
        "account_ref": account,
        "title": "suspicious login",
    }


class NormalizeTests(unittest.TestCase):
    def test_required_fields_and_enums(self):
        with self.assertRaises(AlertError):
            normalize({"alert_id": "a1"})
        with self.assertRaises(AlertError):
            normalize({**alert(), "severity": "critical"})
        with self.assertRaises(AlertError):
            normalize({**alert(), "observed_at": "2026-12-11 00:00:00"})
        with self.assertRaises(AlertError):
            normalize({**alert(), "source_scope": "internet"})

    def test_fingerprint_and_group_key(self):
        first = normalize(alert())
        same = normalize({**alert(), "alert_id": "a2"})
        other_host = normalize({**alert(), "host_id": "lab-b"})
        self.assertEqual(first["fingerprint"], same["fingerprint"])
        self.assertNotEqual(first["group_key"], other_host["group_key"])
        self.assertEqual(first["raw"]["alert_id"], "a1", "原始告警保留")

    def test_ingest_rejects_duplicate_input_with_line_numbers(self):
        accepted, rejected = ingest([alert(), alert(), {**alert(), "alert_id": "a9", "host_id": "lab-z"}])
        self.assertEqual(len(accepted), 2)
        self.assertEqual(rejected[0]["kind"], "duplicate_input")
        self.assertEqual(rejected[0]["line"], 2)


class SuppressTests(unittest.TestCase):
    def test_duplicate_inside_window_suppressed_with_reason(self):
        alerts = ingest([alert("a1"), alert("a2", observed_at="2026-12-11T00:05:00Z")])[0]
        result = reduce_alerts(alerts)
        records = {item["alert_id"]: item for item in result["records"]}
        self.assertEqual(records["a1"]["decision"], "kept")
        self.assertEqual(records["a2"]["decision"], "suppressed")
        self.assertEqual(records["a2"]["reason"], "duplicate_window")
        self.assertEqual(records["a2"]["duplicate_of"], "a1")
        self.assertEqual(result["metrics"]["suppressed_by_reason"]["duplicate_window"], 1)

    def test_duplicate_outside_window_kept(self):
        alerts = ingest([alert("a1"), alert("a2", observed_at="2026-12-11T01:00:00Z")])[0]
        result = reduce_alerts(alerts)
        records = {item["alert_id"]: item for item in result["records"]}
        self.assertEqual(records["a2"]["decision"], "kept")

    def test_high_severity_never_silently_suppressed(self):
        alerts = ingest(
            [alert("a1", severity="high"), alert("a2", severity="high", observed_at="2026-12-11T00:01:00Z")]
        )[0]
        result = reduce_alerts(alerts)
        records = {item["alert_id"]: item for item in result["records"]}
        self.assertEqual(records["a2"]["decision"], "kept")
        self.assertEqual(records["a2"]["reason"], "duplicate_window_high_severity")
        self.assertEqual(result["metrics"]["high_severity_kept"], 2)

    def test_maintenance_window_suppresses_medium_but_not_high(self):
        alerts = ingest(
            [
                alert("a1", observed_at="2026-12-11T00:10:00Z", severity="medium"),
                alert("a2", observed_at="2026-12-11T00:10:00Z", severity="high", rule="R-2"),
            ]
        )[0]
        result = reduce_alerts(
            alerts,
            maintenance_windows=[{"id": "CHG-1", "host_id": "lab-a", "start": "2026-12-11T00:00:00Z", "end": "2026-12-11T01:00:00Z"}],
        )
        records = {item["alert_id"]: item for item in result["records"]}
        self.assertEqual(records["a1"]["decision"], "suppressed")
        self.assertEqual(records["a1"]["maintenance_window"], "CHG-1")
        self.assertEqual(records["a2"]["decision"], "kept")

    def test_correlation_groups_by_host_without_hiding_alerts(self):
        alerts = ingest(
            [
                alert("a1", rule="R-1"),
                alert("a2", rule="R-2", observed_at="2026-12-11T00:20:00Z"),
                alert("b1", host="lab-b", rule="R-3"),
            ]
        )[0]
        result = reduce_alerts(alerts)
        groups = result["groups"]
        self.assertEqual(len(groups), 2)
        grouped = {item["alert_id"]: item.get("group_id") for item in result["records"]}
        self.assertEqual(grouped.get("a1"), grouped.get("a2"))
        self.assertNotEqual(grouped.get("a1"), grouped.get("b1"))
        self.assertEqual(result["metrics"]["kept"], 3, "关联不改变保留状态")

    def test_alters_only_metadata_keeps_original_records(self):
        alerts = ingest([alert("a1")])[0]
        result = reduce_alerts(alerts)
        self.assertEqual(len(result["records"]), 1)
        self.assertEqual(alerts[0]["raw"]["alert_id"], "a1")
        self.assertEqual(result["metrics"]["input"], 1)
