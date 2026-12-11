"""Stage 4 决策库测试：批次幂等、标签、撤销抑制与查询。"""

import json
import tempfile
import unittest
from pathlib import Path

from alerts.normalize import ingest
from alerts.store import AlertStore
from alerts.suppress import reduce_alerts


def alert(alert_id="a1", observed_at="2026-12-11T00:00:00Z", severity="medium", host="lab-a", rule="R-1"):
    return {
        "alert_id": alert_id,
        "source": "edr",
        "rule_id": rule,
        "observed_at": observed_at,
        "host_id": host,
        "severity": severity,
        "source_scope": "public",
        "title": "login",
    }


def prepare(rows):
    alerts, rejected = ingest(rows)
    result = reduce_alerts(alerts)
    return alerts, result["records"], len(rejected)


class StoreTests(unittest.TestCase):
    def test_import_persists_decisions_and_raw(self):
        alerts, records, rejected = prepare([alert("a1"), alert("a2", observed_at="2026-12-11T00:05:00Z")])
        store = AlertStore()
        outcome = store.import_decisions(sha256="sha-1", alerts=alerts, records=records, rejected=rejected)
        self.assertEqual(outcome, {"imported": 2, "idempotent": False})
        first = store.get_alert("a1")
        self.assertEqual(first["decision"], "kept")
        self.assertEqual(first["host_id"], "lab-a")
        self.assertEqual(json.loads(first["raw_json"])["alert_id"], "a1")
        second = store.get_alert("a2")
        self.assertEqual(second["decision"], "suppressed")
        self.assertEqual(second["duplicate_of"], "a1")
        store.close()

    def test_same_batch_is_idempotent(self):
        alerts, records, rejected = prepare([alert("a1")])
        store = AlertStore()
        store.import_decisions(sha256="sha-1", alerts=alerts, records=records, rejected=rejected)
        again = store.import_decisions(sha256="sha-1", alerts=alerts, records=records, rejected=rejected)
        self.assertTrue(again["idempotent"])
        self.assertEqual(again["imported"], 0)
        store.close()

    def test_new_batch_does_not_duplicate_existing_alerts(self):
        first = prepare([alert("a1")])
        store = AlertStore()
        store.import_decisions(sha256="sha-1", alerts=first[0], records=first[1], rejected=0)
        second = prepare([alert("a1"), alert("a2", rule="R-2")])
        outcome = store.import_decisions(sha256="sha-2", alerts=second[0], records=second[1], rejected=0)
        self.assertEqual(outcome["imported"], 1, "已存在告警不应重复插入")
        self.assertEqual(len(store.list_alerts()), 2)
        store.close()

    def test_label_and_override_are_audited(self):
        alerts, records, _ = prepare([alert("a1", severity="high"), alert("a2", observed_at="2026-12-11T00:05:00Z")])
        store = AlertStore()
        store.import_decisions(sha256="sha-1", alerts=alerts, records=records, rejected=0)
        store.label("a2", "false_positive", "oncall-a", note="业务批量任务")
        self.assertEqual(store.list_alerts(host_id="lab-a")[0]["alert_id"], "a1")
        suppressed = store.list_alerts(decision="suppressed")
        self.assertEqual([item["alert_id"] for item in suppressed], ["a2"])

        store.override("a2", decision="kept", operator="oncall-b", reason="复核为真实告警")
        self.assertEqual(store.get_alert("a2")["decision"], "kept")
        self.assertEqual(store.get_alert("a2")["reason"], "override:复核为真实告警")
        history = store.history("a2")
        self.assertEqual(history["labels"][0]["label"], "false_positive")
        self.assertEqual(history["overrides"][0]["operator"], "oncall-b")
        store.close()

    def test_unknown_label_and_alert_are_rejected(self):
        store = AlertStore()
        with self.assertRaises(KeyError):
            store.label("missing", "benign", "oncall-a")
        alerts, records, _ = prepare([alert("a1")])
        store.import_decisions(sha256="sha-1", alerts=alerts, records=records, rejected=0)
        with self.assertRaises(ValueError):
            store.label("a1", "not-a-label", "oncall-a")
        store.close()

    def test_file_backed_store_survives_reopen(self):
        with tempfile.TemporaryDirectory() as directory:
            path = str(Path(directory) / "alerts.db")
            alerts, records, _ = prepare([alert("a1")])
            first = AlertStore(path)
            first.import_decisions(sha256="sha-1", alerts=alerts, records=records, rejected=0)
            first.close()
            second = AlertStore(path)
            self.assertEqual(second.get_alert("a1")["decision"], "kept")
            again = second.import_decisions(sha256="sha-1", alerts=alerts, records=records, rejected=0)
            self.assertTrue(again["idempotent"], "重启后同一批次仍然幂等")
            second.close()
