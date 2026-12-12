"""host-triage 证据采集（Stage 3）：从任务 scope 生成案件证据包。

只在目标机本地读取 journal/secure/维护授权；产出结构化白名单事件包，交由控制面做规则评估与研判。
不调用模型，不做处置。
"""

from datetime import datetime
from hashlib import sha256

from collector.triage_case import build_package
from collector.triage_sources import HostSources

GROUPS = ("auth", "activity", "maintenance")
MAX_WINDOW_SECONDS = 24 * 3600
MAX_EVENTS_PER_GROUP = 2000


class TriageScopeError(ValueError):
    pass


def _parse_utc(value):
    try:
        return datetime.strptime(value, "%Y-%m-%dT%H:%M:%SZ")
    except (TypeError, ValueError) as error:
        raise TriageScopeError(f"时间必须是 YYYY-MM-DDTHH:MM:SSZ: {value}") from error


def validate_scope(scope):
    if not isinstance(scope, dict):
        raise TriageScopeError("scope 必须是对象")
    case_id = scope.get("case_id")
    if not isinstance(case_id, str) or not case_id.startswith("IR-") or len(case_id) > 64:
        raise TriageScopeError("case_id 必须是 IR- 前缀的字符串")
    revision = scope.get("revision", 1)
    if not isinstance(revision, int) or revision < 1 or revision > 1000:
        raise TriageScopeError("revision 必须是 1-1000 的整数")
    window = scope.get("window")
    if not isinstance(window, dict):
        raise TriageScopeError("缺少 window")
    start = _parse_utc(window.get("start"))
    end = _parse_utc(window.get("end"))
    if end <= start:
        raise TriageScopeError("window.end 必须晚于 start")
    if (end - start).total_seconds() > MAX_WINDOW_SECONDS:
        raise TriageScopeError("窗口不能超过 24 小时")
    authorizations = scope.get("maintenance_authorizations", [])
    if not isinstance(authorizations, list) or any(not isinstance(item, dict) for item in authorizations):
        raise TriageScopeError("maintenance_authorizations 必须是对象数组")
    groups = scope.get("groups", list(GROUPS))
    if not isinstance(groups, list) or not groups or any(group not in GROUPS for group in groups):
        raise TriageScopeError("groups 必须是 auth/activity/maintenance 的非空子集")
    allowed_accounts = scope.get("allowed_accounts", [])
    if not isinstance(allowed_accounts, list) or any(not isinstance(item, str) for item in allowed_accounts):
        raise TriageScopeError("allowed_accounts 必须是字符串数组")
    return {
        "case_id": case_id,
        "revision": revision,
        "window": {"start": window["start"], "end": window["end"]},
        "groups": groups,
        "allowed_accounts": allowed_accounts,
        "maintenance_path": scope.get("maintenance_path"),
        "maintenance_authorizations": authorizations,
    }


def collect_triage(scope, host_id, sources_factory=None):
    parsed = validate_scope(scope)
    factory = sources_factory or (
        lambda: HostSources(maintenance_path=parsed["maintenance_path"])
    )
    sources = factory()
    reads = sources.read(parsed["window"])
    if parsed["maintenance_authorizations"]:
        reads["maintenance"] = {
            "status": "ok",
            "records": parsed["maintenance_authorizations"],
            "notes": ["operator-provided authorizations"],
        }
    packages = {}
    for group in parsed["groups"]:
        document, canonical = build_package(
            group,
            case_id=parsed["case_id"],
            host_id=host_id,
            revision=parsed["revision"],
            window=parsed["window"],
            reads=reads,
            allowed_accounts=parsed["allowed_accounts"],
        )
        if len(document.get("events") or []) > MAX_EVENTS_PER_GROUP:
            raise TriageScopeError(f"{group} 证据事件超过 {MAX_EVENTS_PER_GROUP}，请缩小窗口")
        packages[group] = {
            "document": document,
            "sha256": sha256(canonical).hexdigest(),
        }
    return {
        "kind": "triage_evidence",
        "case_id": parsed["case_id"],
        "revision": parsed["revision"],
        "host_id": host_id,
        "window": parsed["window"],
        "platform_family": (reads.get("_meta") or {}).get("platform_family", "unknown"),
        "groups": parsed["groups"],
        "packages": packages,
    }
