"""告警决策库（Stage 4）：SQLite 持久化、批次幂等、人工标签与撤销抑制留痕。

数据库位于受控主机，包含原始告警 JSON；不进入仓库、报告或日志。
降噪决策仍由 `alerts.suppress` 计算，本模块只负责保存与审计，不重新判定。
"""

import json
import sqlite3
from datetime import datetime, timezone

SCHEMA = """
CREATE TABLE IF NOT EXISTS batches (
  sha256 TEXT PRIMARY KEY,
  imported_at TEXT NOT NULL,
  accepted INTEGER NOT NULL,
  rejected INTEGER NOT NULL,
  report TEXT
);
CREATE TABLE IF NOT EXISTS alerts (
  alert_id TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL,
  group_key TEXT NOT NULL,
  rule_id TEXT NOT NULL,
  host_id TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  severity TEXT NOT NULL,
  source TEXT NOT NULL,
  decision TEXT NOT NULL,
  reason TEXT,
  duplicate_of TEXT,
  group_id TEXT,
  batch_sha TEXT NOT NULL,
  raw_json TEXT
);
CREATE TABLE IF NOT EXISTS labels (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  alert_id TEXT NOT NULL,
  label TEXT NOT NULL,
  operator TEXT NOT NULL,
  note TEXT,
  at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS overrides (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  alert_id TEXT NOT NULL,
  decision TEXT NOT NULL,
  reason TEXT,
  operator TEXT NOT NULL,
  at TEXT NOT NULL
);
"""

LABELS = ("true_positive", "false_positive", "benign", "unknown")


def now_iso():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class AlertStore:
    def __init__(self, path=":memory:"):
        self.db = sqlite3.connect(path)
        self.db.executescript(SCHEMA)

    def close(self):
        self.db.close()

    def import_decisions(self, *, sha256, alerts, records, rejected, report=None, at=None):
        """保存一次导入；同一 sha 只处理一次，返回 inserted/idempotent。"""
        at = at or now_iso()
        try:
            self.db.execute(
                "INSERT INTO batches (sha256, imported_at, accepted, rejected, report) VALUES (?, ?, ?, ?, ?)",
                (sha256, at, len(alerts), rejected, report),
            )
        except sqlite3.IntegrityError:
            self.db.rollback()
            return {"imported": 0, "idempotent": True}
        by_id = {alert["alert_id"]: alert for alert in alerts}
        decisions = {record["alert_id"]: record for record in records}
        inserted = 0
        for alert_id, alert in by_id.items():
            record = decisions.get(alert_id, {})
            cursor = self.db.execute(
                """INSERT OR IGNORE INTO alerts
                   (alert_id, fingerprint, group_key, rule_id, host_id, observed_at, severity, source,
                    decision, reason, duplicate_of, group_id, batch_sha, raw_json)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    alert_id,
                    alert.get("fingerprint"),
                    alert.get("group_key"),
                    alert.get("rule_id"),
                    alert.get("host_id"),
                    alert.get("observed_at"),
                    alert.get("severity"),
                    alert.get("source"),
                    record.get("decision", "kept"),
                    record.get("reason"),
                    record.get("duplicate_of"),
                    record.get("group_id"),
                    sha256,
                    json.dumps(alert.get("raw"), ensure_ascii=False),
                ),
            )
            inserted += cursor.rowcount
        self.db.commit()
        return {"imported": inserted, "idempotent": False}

    def get_batch(self, sha256):
        row = self.db.execute(
            "SELECT sha256, imported_at, accepted, rejected, report FROM batches WHERE sha256 = ?", (sha256,)
        ).fetchone()
        if not row:
            return None
        return dict(zip(["sha256", "imported_at", "accepted", "rejected", "report"], row))

    def get_alert(self, alert_id):
        row = self.db.execute("SELECT * FROM alerts WHERE alert_id = ?", (alert_id,)).fetchone()
        if not row:
            return None
        columns = [item[0] for item in self.db.execute("SELECT * FROM alerts LIMIT 0").description]
        return dict(zip(columns, row))

    def list_alerts(self, *, host_id=None, decision=None, severity=None, limit=200):
        clauses, params = [], []
        for field, value in (("host_id", host_id), ("decision", decision), ("severity", severity)):
            if value:
                clauses.append(f"{field} = ?")
                params.append(value)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        rows = self.db.execute(
            f"SELECT alert_id, rule_id, host_id, observed_at, severity, decision, reason, group_id "
            f"FROM alerts {where} ORDER BY observed_at, alert_id LIMIT ?",
            (*params, limit),
        ).fetchall()
        return [dict(zip(["alert_id", "rule_id", "host_id", "observed_at", "severity", "decision", "reason", "group_id"], row)) for row in rows]

    def label(self, alert_id, label, operator, note=None, at=None):
        if label not in LABELS:
            raise ValueError(f"未知标签 {label}")
        if not self.get_alert(alert_id):
            raise KeyError(f"告警 {alert_id} 不存在")
        self.db.execute(
            "INSERT INTO labels (alert_id, label, operator, note, at) VALUES (?, ?, ?, ?, ?)",
            (alert_id, label, operator, note, at or now_iso()),
        )
        self.db.commit()

    def override(self, alert_id, *, decision, operator, reason, at=None):
        """撤销/改变抑制决策；保留原决策历史，不删除原始告警。"""
        if decision not in ("kept", "suppressed"):
            raise ValueError("decision 只能是 kept/suppressed")
        alert = self.get_alert(alert_id)
        if not alert:
            raise KeyError(f"告警 {alert_id} 不存在")
        at = at or now_iso()
        self.db.execute(
            "INSERT INTO overrides (alert_id, decision, reason, operator, at) VALUES (?, ?, ?, ?, ?)",
            (alert_id, decision, reason, operator, at),
        )
        self.db.execute(
            "UPDATE alerts SET decision = ?, reason = ? WHERE alert_id = ?",
            (decision, f"override:{reason}", alert_id),
        )
        self.db.commit()

    def history(self, alert_id):
        labels = self.db.execute(
            "SELECT label, operator, note, at FROM labels WHERE alert_id = ? ORDER BY seq", (alert_id,)
        ).fetchall()
        overrides = self.db.execute(
            "SELECT decision, reason, operator, at FROM overrides WHERE alert_id = ? ORDER BY seq", (alert_id,)
        ).fetchall()
        return {
            "labels": [dict(zip(["label", "operator", "note", "at"], row)) for row in labels],
            "overrides": [dict(zip(["decision", "reason", "operator", "at"], row)) for row in overrides],
        }
