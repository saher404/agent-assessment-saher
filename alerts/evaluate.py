"""告警降噪评测（Stage 4）：固定真值集上计算误抑制/漏抑制，带分母。

真值来自独立标注（`truth[alert_id]` 为 `suppress` 或 `keep`），不取自模型输出。
指标：
- false_suppression：真实应保留却被抑制 —— 最危险的错误；
- missed_suppression：真实可抑制却被保留（人工队列成本）；
- high_severity_false_suppression：高危被误抑制，必须为 0；
- decision_accuracy：与真值一致的比例（分母为有真值的告警数）。
"""

from alerts.normalize import ingest
from alerts.suppress import reduce_alerts


def evaluate(alerts, truth, *, maintenance_windows=None, config=None):
    accepted, rejected = ingest(alerts)
    result = reduce_alerts(accepted, maintenance_windows=maintenance_windows, config=config)
    by_id = {record["alert_id"]: record for record in result["records"]}
    severities = {alert["alert_id"]: alert["severity"] for alert in accepted}

    labeled = [alert_id for alert_id in truth if alert_id in by_id]
    suppress_truth = [alert_id for alert_id in labeled if truth[alert_id] == "suppress"]
    keep_truth = [alert_id for alert_id in labeled if truth[alert_id] == "keep"]

    def suppressed(alert_id):
        return by_id[alert_id]["decision"] == "suppressed"

    false_suppression = [alert_id for alert_id in keep_truth if suppressed(alert_id)]
    missed_suppression = [alert_id for alert_id in suppress_truth if not suppressed(alert_id)]
    high_false = [alert_id for alert_id in false_suppression if severities.get(alert_id) == "high"]

    reasons = {}
    for record in result["records"]:
        if record["decision"] == "suppressed":
            reasons[record["reason"]] = reasons.get(record["reason"], 0) + 1

    def rate(numerator, denominator):
        return round(numerator / denominator, 4) if denominator else None

    return {
        "input": len(result["records"]),
        "rejected": rejected,
        "labeled": len(labeled),
        "truth_suppress": len(suppress_truth),
        "truth_keep": len(keep_truth),
        "false_suppression": false_suppression,
        "false_suppression_rate": rate(len(false_suppression), len(keep_truth)),
        "missed_suppression": missed_suppression,
        "missed_suppression_rate": rate(len(missed_suppression), len(suppress_truth)),
        "high_severity_false_suppression": high_false,
        "decision_accuracy": rate(len(labeled) - len(false_suppression) - len(missed_suppression), len(labeled)),
        "suppressed_by_reason": reasons,
        "groups": len(result["groups"]),
        "records": result["records"],
    }
