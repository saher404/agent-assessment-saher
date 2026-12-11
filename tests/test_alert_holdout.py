"""Stage 4 留出样例漂移测试：固定文件、固定窗口，指标不得随代码改动漂移。"""

import json
import unittest
from pathlib import Path

from alerts.evaluate import evaluate

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "evaluation" / "alerts"


def load(name):
    return json.loads((DATA / name).read_text(encoding="utf-8"))


class HoldoutTests(unittest.TestCase):
    def test_holdout_metrics(self):
        result = evaluate(
            load("holdout-alerts.json"),
            load("holdout-truth.json"),
            maintenance_windows=load("holdout-maintenance.json"),
        )
        self.assertEqual(result["input"], 8)
        self.assertEqual(result["labeled"], 8)
        self.assertEqual(result["truth_suppress"], 2)
        self.assertEqual(result["truth_keep"], 6)
        self.assertEqual(result["false_suppression"], [])
        self.assertEqual(result["false_suppression_rate"], 0.0)
        self.assertEqual(result["missed_suppression"], [])
        self.assertEqual(result["missed_suppression_rate"], 0.0)
        self.assertEqual(result["high_severity_false_suppression"], [])
        self.assertEqual(result["decision_accuracy"], 1.0)
        self.assertEqual(result["suppressed_by_reason"], {"duplicate_window": 1, "maintenance_window": 1})
        self.assertEqual(result["groups"], 4)

    def test_high_severity_pair_stays_visible(self):
        result = evaluate(load("holdout-alerts.json"), load("holdout-truth.json"))
        records = {item["alert_id"]: item for item in result["records"]}
        self.assertEqual(records["x1"]["decision"], "kept")
        self.assertEqual(records["x2"]["decision"], "kept")
        self.assertEqual(records["x2"]["reason"], "duplicate_window_high_severity")

    def test_truth_covers_every_alert(self):
        alerts = load("holdout-alerts.json")
        truth = load("holdout-truth.json")
        self.assertEqual(sorted(item["alert_id"] for item in alerts), sorted(truth.keys()))
