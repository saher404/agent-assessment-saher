"""告警研判（Stage 4）：模型只对已保留告警做结构化解释，不能改变降噪决策。

- 输入只含脱敏事实（规则、主机、严重度、时间、分组），不含原始日志或字段正文；
- 输出经结构校验：alert_id 必须来自输入，verdict 受枚举限制，禁止 decision/suppressed 字段；
- 模型不可用或输出非法时抛 ReviewError，调用方保留规则结果并标注研判不可用。
"""

import json

VERDICTS = ("true_positive", "false_positive", "benign", "uncertain")
MAX_CONTEXT_ALERTS = 50


class ReviewError(Exception):
    def __init__(self, kind, message):
        super().__init__(message)
        self.kind = kind


def build_review_context(kept_alerts, groups, max_alerts=MAX_CONTEXT_ALERTS):
    allowed = {alert["alert_id"] for alert in kept_alerts[:max_alerts]}
    return {
        "alerts": [
            {
                "alert_id": alert["alert_id"],
                "rule_id": alert["rule_id"],
                "host_id": alert["host_id"],
                "severity": alert["severity"],
                "observed_at": alert["observed_at"],
                "source_scope": alert["source_scope"],
            }
            for alert in kept_alerts[:max_alerts]
        ],
        "groups": [
            {"group_id": group["group_id"], "host_id": group["host_id"], "alert_ids": group["alert_ids"]}
            for group in groups
        ],
        "known_limitations": [
            "输入为脱敏事实，不含原始日志和完整字段",
            "降噪决策由确定性规则给出，模型不得改写",
        ],
        "allowed_alert_ids": sorted(allowed),
    }


def _strip_fence(text):
    stripped = text.strip()
    if stripped.startswith("```"):
        stripped = stripped.strip("`")
        if stripped.startswith("json"):
            stripped = stripped[4:]
    return stripped.strip()


def validate_review(review, allowed_ids):
    if not isinstance(review, dict):
        raise ReviewError("invalid_output", "研判必须是对象")
    for forbidden in ("decision", "suppressed", "suppress"):
        if forbidden in review:
            raise ReviewError("invalid_output", f"模型不得输出 {forbidden}")
    summary = review.get("summary")
    if not isinstance(summary, str) or len(summary.strip()) < 10:
        raise ReviewError("invalid_output", "缺少 summary")
    analyses = review.get("analyses")
    if not isinstance(analyses, list) or not analyses:
        raise ReviewError("invalid_output", "缺少 analyses")
    seen = set()
    for item in analyses:
        if not isinstance(item, dict):
            raise ReviewError("invalid_output", "analyses 项必须是对象")
        alert_id = item.get("alert_id")
        if alert_id not in allowed_ids:
            raise ReviewError("fabricated_evidence", f"引用了未提供的告警 {alert_id}")
        if alert_id in seen:
            raise ReviewError("invalid_output", f"重复分析同一告警 {alert_id}")
        seen.add(alert_id)
        if item.get("verdict") not in VERDICTS:
            raise ReviewError("invalid_output", f"未知 verdict {item.get('verdict')}")
        if not isinstance(item.get("rationale"), str) or len(item["rationale"].strip()) < 5:
            raise ReviewError("invalid_output", "rationale 过短")
        refs = item.get("evidence_refs", [])
        if not isinstance(refs, list) or any(ref not in allowed_ids for ref in refs):
            raise ReviewError("fabricated_evidence", "证据引用不在输入内")
    actions = review.get("recommended_actions", [])
    if not isinstance(actions, list):
        raise ReviewError("invalid_output", "recommended_actions 必须是数组")
    for action in actions:
        if not isinstance(action, dict) or not isinstance(action.get("action"), str):
            raise ReviewError("invalid_output", "处置建议缺少 action")
        if action.get("approval_required") is not True:
            raise ReviewError("invalid_output", "处置建议必须标记人工批准")
    return review


async def review_alerts(adapter, system_prompt, context):
    try:
        result = await adapter.generate(f"输入 JSON:\n{json.dumps(context, ensure_ascii=False, indent=2)}", system=system_prompt)
    except ReviewError:
        raise
    except Exception as error:  # noqa: BLE001 - 统一归类为研判不可用
        raise ReviewError("unavailable", str(error)) from error
    try:
        review = json.loads(_strip_fence(result.get("text", "")))
    except json.JSONDecodeError as error:
        raise ReviewError("invalid_output", "研判不是合法 JSON") from error
    validate_review(review, set(context["allowed_alert_ids"]))
    return {"review": review, "call": result.get("call_id") or result.get("callId")}
