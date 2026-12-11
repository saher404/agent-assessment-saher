"""告警归一化（Stage 4）：脱敏 JSON/CSV 的行级校验与稳定指纹。

只接受白名单字段；缺失必需字段或非法枚举的行进入拒绝清单，不进入降噪。
"""

import hashlib
import json
from datetime import datetime, timezone

REQUIRED = ("alert_id", "source", "rule_id", "observed_at", "host_id", "severity")
SEVERITIES = ("high", "medium", "low", "info")
SCOPES = ("loopback", "private", "public", "unknown")
MAX_ROW_BYTES = 16 * 1024


class AlertError(ValueError):
    def __init__(self, kind, message):
        super().__init__(message)
        self.kind = kind


def parse_time(value):
    if not isinstance(value, str) or not value.endswith("Z"):
        raise AlertError("invalid_input", "observed_at 必须是 UTC ...Z")
    try:
        return datetime.strptime(value, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    except ValueError as error:
        raise AlertError("invalid_input", f"observed_at 不合法: {value}") from error


def _text(record, key, *, required=True, limit=200):
    value = record.get(key)
    if value is None:
        if required:
            raise AlertError("invalid_input", f"缺少 {key}")
        return None
    if not isinstance(value, str):
        raise AlertError("invalid_input", f"{key} 必须是字符串")
    value = value.strip()
    if required and not value:
        raise AlertError("invalid_input", f"{key} 不能为空")
    if len(value) > limit:
        raise AlertError("invalid_input", f"{key} 超过 {limit} 字符")
    return value


def normalize(record):
    if not isinstance(record, dict):
        raise AlertError("invalid_input", "告警必须是对象")
    for key in REQUIRED:
        if key not in record:
            raise AlertError("invalid_input", f"缺少 {key}")
    severity = _text(record, "severity", limit=10).lower()
    if severity not in SEVERITIES:
        raise AlertError("invalid_input", f"未知严重度 {severity}")
    scope = (record.get("source_scope") or "unknown").lower()
    if scope not in SCOPES:
        raise AlertError("invalid_input", f"未知来源范围 {scope}")
    observed_at = _text(record, "observed_at", limit=30)
    parse_time(observed_at)
    row_bytes = len(json.dumps(record, ensure_ascii=False).encode("utf-8"))
    if row_bytes > MAX_ROW_BYTES:
        raise AlertError("invalid_input", f"单行超过 {MAX_ROW_BYTES} 字节")
    alert = {
        "alert_id": _text(record, "alert_id", limit=80),
        "source": _text(record, "source", limit=40),
        "rule_id": _text(record, "rule_id", limit=80),
        "observed_at": observed_at,
        "host_id": _text(record, "host_id", limit=80),
        "severity": severity,
        "source_scope": scope,
        "account_ref": _text(record, "account_ref", required=False, limit=80),
        "title": _text(record, "title", required=False, limit=200) or "",
        "raw": record,
    }
    key = "|".join(
        str(alert[field] or "")
        for field in ("source", "rule_id", "observed_at", "host_id", "account_ref", "title")
    )
    alert["fingerprint"] = hashlib.sha256(key.encode("utf-8")).hexdigest()[:16]
    alert["group_key"] = "|".join(
        str(alert[field] or "")
        for field in ("rule_id", "host_id", "account_ref", "source_scope")
    )
    return alert


def ingest(rows):
    """逐行归一化；返回 (接受, 拒绝)。拒绝项带行号与原因，便于审计。"""
    accepted, rejected = [], []
    seen = set()
    for index, row in enumerate(rows):
        try:
            alert = normalize(row)
        except AlertError as error:
            rejected.append({"line": index + 1, "kind": error.kind, "message": str(error)})
            continue
        if alert["fingerprint"] in seen:
            rejected.append({"line": index + 1, "kind": "duplicate_input", "message": "重复导入"})
            continue
        seen.add(alert["fingerprint"])
        accepted.append(alert)
    return accepted, rejected
