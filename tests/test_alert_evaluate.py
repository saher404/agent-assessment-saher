"""Stage 4 降噪评测：固定真值、固定窗口，指标必须带分母。"""

import unittest

from alerts.evaluate import evaluate


def alert(alert_id, observed_at="2026-12-11T00:00:00Z", severity="medium", host="lab-a", rule="R-1"):
    return {
        "alert_id": alert_id,
        "source": "edr",
        "rule_id": rule,
        "observed_at": observed_at,
        "host_id": host,
        "severity": severity,
        "source_scope": "public",
        "title": "t",
    }


ALERTS = [
    alert("dup-1"),
    alert("dup-2", observed_at="2026-12-11T00:05:00Z"),
    alert("maint-1", observed_at="2026-12-11T00:20:00Z", rule="R-3"),
    alert("real-1", observed_at="2026-12-11T02:00:00Z", severity="high", rule="R-4"),
    alert("real-2", observed_at="2026-12-11T02:05:00Z", rule="R-5"),
]
TRUTH = {"dup-1": "keep", "dup-2": "suppress", "maint-1": "suppress", "real-1": "keep", "real-2": "keep"}
WINDOWS = [{"id": "CHG-1", "host_id": "lab-a", "start": "2026-12-11T00:10:00Z", "end": "2026-12-11T00:30:00Z"}]


class EvaluateTests(unittest.TestCase):
    def test_metrics_with_denominators(self):
        result = evaluate(ALERTS, TRUTH, maintenance_windows=WINDOWS)
        self.assertEqual(result["input"], 5)
        self.assertEqual(result["labeled"], 5)
        self.assertEqual(result["truth_suppress"], 2)
        self.assertEqual(result["truth_keep"], 3)
        self.assertEqual(result["false_suppression"], [])
        self.assertEqual(result["false_suppression_rate"], 0.0)
        self.assertEqual(result["missed_suppression"], [])
        self.assertEqual(result["decision_accuracy"], 1.0)
        self.assertEqual(result["high_severity_false_suppression"], [])
        self.assertEqual(result["suppressed_by_reason"]["duplicate_window"], 1)
        self.assertEqual(result["suppressed_by_reason"]["maintenance_window"], 1)

    def test_high_severity_is_never_marked_suppressed(self):
        alerts = [alert("h1", severity="high"), alert("h2", severity="high", observed_at="2026-12-11T00:01:00Z")]
        result = evaluate(alerts, {"h1": "keep", "h2": "keep"})
        self.assertEqual(result["false_suppression"], [])
        records = {item["alert_id"]: item for item in result["records"]}
        self.assertEqual(records["h2"]["decision"], "kept")

    def test_missed_suppression_is_reported(self):
        # 真值认为可抑制，但窗口设置让它保留：应计入 missed，而不是误抑制
        result = evaluate(
            [alert("x1"), alert("x2", observed_at="2026-12-11T01:00:00Z")],
            {"x1": "keep", "x2": "suppress"},
        )
        self.assertEqual(result["missed_suppression"], ["x2"])
        self.assertEqual(result["missed_suppression_rate"], 1.0)
        self.assertEqual(result["false_suppression"], [])

    def test_unlabeled_alerts_are_excluded_from_accuracy(self):
        result = evaluate(ALERTS, {"real-1": "keep"})
        self.assertEqual(result["labeled"], 1)
        self.assertEqual(result["decision_accuracy"], 1.0)

    def test_evaluation_is_deterministic(self):
        first = evaluate(ALERTS, TRUTH, maintenance_windows=WINDOWS)
        second = evaluate(ALERTS, TRUTH, maintenance_windows=WINDOWS)
        self.assertEqual(first["records"], second["records"])
        self.assertEqual(first["suppressed_by_reason"], second["suppressed_by_reason"])

    def test_invalid_rows_are_reported_not_counted(self):
        broken = ALERTS + [{"alert_id": "bad"}]
        result = evaluate(broken, TRUTH, maintenance_windows=WINDOWS)
        self.assertEqual(len(result["rejected"]), 1)
        self.assertEqual(result["input"], 5)
