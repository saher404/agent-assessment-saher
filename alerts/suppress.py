"""确定性降噪（Stage 4）：维护窗口、重复折叠、实体关联。

原则：原始告警全部保留并逐条记录处置（kept/suppressed）与理由；高严重度默认不被抑制；
模型不参与删除/压制，只可在后续阶段对已保留的告警做研判。
"""

from datetime import datetime, timezone

DEFAULT_CONFIG = {
    "duplicate_window_seconds": 600,
    "correlation_window_seconds": 3600,
    "high_severities": ("high",),
    "suppress_high_severity": False,
}


def _parse(value):
    return datetime.strptime(value, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)


def _seconds(a, b):
    return (a - b).total_seconds()


def _in_maintenance(alert, windows):
    moment = _parse(alert["observed_at"])
    for window in windows:
        if window.get("host_id") and window["host_id"] != alert["host_id"]:
            continue
        start = _parse(window["start"])
        end = _parse(window["end"])
        if start <= moment <= end:
            return window
    return None


def reduce_alerts(alerts, *, maintenance_windows=None, config=None):
    cfg = {**DEFAULT_CONFIG, **(config or {})}
    windows = maintenance_windows or []
    records = []
    kept = []
    high_severities = set(cfg["high_severities"])
    duplicate_window = cfg["duplicate_window_seconds"]
    correlation_window = cfg["correlation_window_seconds"]

    last_seen = {}
    for alert in sorted(alerts, key=lambda item: (item["observed_at"], item["alert_id"])):
        record = {
            "alert_id": alert["alert_id"],
            "fingerprint": alert["fingerprint"],
            "group_key": alert["group_key"],
            "severity": alert["severity"],
            "decision": "kept",
            "reason": None,
            "duplicate_of": None,
            "group_id": None,
        }
        window = _in_maintenance(alert, windows)
        high = alert["severity"] in high_severities
        if window:
            if high and not cfg["suppress_high_severity"]:
                record["reason"] = "maintenance_window_high_severity"
            else:
                record["decision"] = "suppressed"
                record["reason"] = "maintenance_window"
                record["maintenance_window"] = window.get("id")
        if record["decision"] == "kept":
            previous = last_seen.get(alert["group_key"])
            moment = _parse(alert["observed_at"])
            if previous and _seconds(moment, previous[1]) <= duplicate_window:
                if high and not cfg["suppress_high_severity"]:
                    record["reason"] = "duplicate_window_high_severity"
                else:
                    record["decision"] = "suppressed"
                    record["reason"] = "duplicate_window"
                    record["duplicate_of"] = previous[0]
            else:
                last_seen[alert["group_key"]] = (alert["alert_id"], moment)
        if record["decision"] == "kept":
            kept.append(alert)
        records.append(record)

    groups = _correlate(kept, correlation_window)
    by_alert = {record["alert_id"]: record for record in records}
    for group in groups:
        for alert_id in group["alert_ids"]:
            by_alert[alert_id]["group_id"] = group["group_id"]
            by_alert[alert_id]["group_reason"] = "same_host_window" if group["kind"] == "host" else "shared_entities"

    suppressed = [record for record in records if record["decision"] == "suppressed"]
    reason_counts = {}
    for record in suppressed:
        reason_counts[record["reason"]] = reason_counts.get(record["reason"], 0) + 1
    high_kept = [alert for alert in kept if alert["severity"] in high_severities]
    return {
        "records": records,
        "groups": groups,
        "metrics": {
            "input": len(records),
            "kept": len(kept),
            "suppressed": len(suppressed),
            "suppressed_by_reason": reason_counts,
            "groups": len(groups),
            "high_severity_input": sum(1 for alert in alerts if alert["severity"] in high_severities),
            "high_severity_kept": len(high_kept),
        },
        "config": cfg,
    }


def _correlate(kept, window_seconds):
    """同一主机的保留告警在时间窗内聚成一组；不改变单条告警的保留状态。"""
    groups = []
    buckets = {}
    for alert in sorted(kept, key=lambda item: (item["observed_at"], item["alert_id"])):
        moment = _parse(alert["observed_at"])
        bucket = buckets.get(alert["host_id"])
        if bucket and _seconds(moment, bucket["last"]) <= window_seconds:
            bucket["alert_ids"].append(alert["alert_id"])
            bucket["last"] = moment
            continue
        bucket = {"host_id": alert["host_id"], "alert_ids": [alert["alert_id"]], "last": moment}
        buckets[alert["host_id"]] = bucket
        groups.append(bucket)
    result = []
    for index, bucket in enumerate(groups, start=1):
        result.append(
            {
                "group_id": f"grp-{index:03d}",
                "kind": "host",
                "host_id": bucket["host_id"],
                "alert_ids": bucket["alert_ids"],
                "first": bucket["alert_ids"][0],
            }
        )
    return result
