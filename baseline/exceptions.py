"""基线例外（Stage 2）：按主机角色/责任人/到期时间接受已知风险。

规则判定保持确定性；例外只作用于 `fail`，不掩盖 `unknown`（采集不足不能靠例外通过）。
例外必须带 reason/owner/expires_at；到期自动失效并在结果里留痕，便于审计与清理。
"""

import json
from datetime import datetime, timezone

VALID_STATUS = ("pass", "fail", "unknown", "not_applicable", "excepted")


class ProfileError(ValueError):
    pass


def parse_expiry(value):
    try:
        return datetime.strptime(value, "%Y-%m-%d").replace(tzinfo=timezone.utc)
    except (TypeError, ValueError) as error:
        raise ProfileError(f"expires_at 必须是 YYYY-MM-DD: {value}") from error


def validate_profile(profile, rule_ids):
    if not isinstance(profile, dict):
        raise ProfileError("profile 必须是对象")
    exceptions = profile.get("exceptions", [])
    if not isinstance(exceptions, list):
        raise ProfileError("exceptions 必须是数组")
    seen = set()
    for item in exceptions:
        if not isinstance(item, dict):
            raise ProfileError("例外项必须是对象")
        rule_id = item.get("rule_id")
        if rule_id not in rule_ids:
            raise ProfileError(f"未知规则 {rule_id}")
        if rule_id in seen:
            raise ProfileError(f"规则 {rule_id} 存在重复例外")
        seen.add(rule_id)
        for key in ("reason", "owner"):
            if not isinstance(item.get(key), str) or not item[key].strip():
                raise ProfileError(f"例外 {rule_id} 缺少 {key}")
        parse_expiry(item.get("expires_at"))
    return profile


def apply_exceptions(findings, profile, now=None):
    """返回 (findings, notes)。只降级 fail；unknown 不会被例外掩盖。"""
    exceptions = {item["rule_id"]: item for item in (profile or {}).get("exceptions", [])}
    now = now or datetime.now(timezone.utc)
    applied, expired, notes = [], [], []
    result = []
    for finding in findings:
        item = dict(finding)
        exception = exceptions.get(item["rule_id"])
        if exception and item["status"] == "fail":
            expiry = parse_expiry(exception["expires_at"])
            if expiry >= now:
                item["status"] = "excepted"
                item["exception"] = {
                    "reason": exception["reason"],
                    "owner": exception["owner"],
                    "expires_at": exception["expires_at"],
                }
                applied.append(item["rule_id"])
            else:
                item["exception_expired"] = exception["expires_at"]
                expired.append(item["rule_id"])
        elif exception and item["status"] == "unknown":
            notes.append(f"{item['rule_id']} 采集中断，例外不适用于 unknown")
        result.append(item)
    if expired:
        notes.append(f"以下例外已过期，按原判定处理: {', '.join(expired)}")
    return result, {"applied": applied, "expired": expired, "notes": notes}


def load_profiles(path):
    with open(path, "r", encoding="utf-8") as handle:
        document = json.load(handle)
    if not isinstance(document, dict):
        raise ProfileError("profile 文件必须是对象（host_id -> profile）")
    return document


def profile_for(profiles, host_id, rule_ids):
    profile = (profiles or {}).get(host_id)
    if profile is None:
        return None
    return validate_profile(profile, rule_ids)
