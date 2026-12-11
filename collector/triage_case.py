"""应急案件登记与只读证据发布（IR-T1）。

一次 collect：按白名单主机与 UTC 时间窗登记/更新案件，发布 auth / activity / maintenance
三组不可变证据包（摘要外置），revision 递增，旧修订保留。
"""

from __future__ import annotations

import argparse
import contextlib
import hashlib
import json
import os
import random
import sys
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

from . import schema as schema_module
from . import yamlite
from .triage_sources import (
    GROUPS,
    GROUP_SOURCES,
    HostSources,
    FixtureSources,
    format_utc,
    parse_auth_log_line,
    parse_journal_record,
    parse_maintenance_record,
    parse_utc,
)

DEFAULT_ROOT = os.environ.get("HOST_TRIAGE_ROOT", "/var/lib/host-triage")
SCHEMA_DIR = os.path.join("schemas", "triage-case.schema.json")
CLOCK_TOLERANCE_SECONDS = 5

EXIT_OK = 0
EXIT_INPUT = 2
EXIT_UNAVAILABLE = 3
EXIT_INTEGRITY = 4


class CaseError(ValueError):
    """登记/采集输入不合法。"""


class IntegrityError(RuntimeError):
    """已发布内容与记录的摘要不一致。"""


def canonical_bytes(document: Any) -> bytes:
    return (json.dumps(document, sort_keys=True, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")


def sha256_hex(payload: bytes) -> str:
    return hashlib.sha256(payload).hexdigest()


def load_allowed_hosts(path: Optional[str]) -> List[str]:
    if not path:
        return []
    try:
        document = yamlite.load_file(path)
    except yamlite.YamlSubsetError as error:
        raise CaseError(f"{path}: {error}") from error
    hosts = document.get("triage_hosts") if isinstance(document, dict) else None
    if not isinstance(hosts, list):
        raise CaseError(f"{path}: 缺少 triage_hosts")
    result = []
    for item in hosts:
        if isinstance(item, dict) and isinstance(item.get("host_id"), str):
            result.append(item["host_id"])
        elif isinstance(item, str):
            result.append(item)
    if not result:
        raise CaseError(f"{path}: triage_hosts 为空")
    return result


def load_case_spec(path: str) -> Dict[str, Any]:
    try:
        with open(path, "r", encoding="utf-8") as handle:
            spec = json.load(handle)
    except (OSError, json.JSONDecodeError) as error:
        raise CaseError(f"案件文件读取失败: {error}") from error
    for key in ("case_id", "host_id", "window", "clue"):
        if key not in spec:
            raise CaseError(f"案件文件缺少 {key}")
    case_id = spec["case_id"]
    if not isinstance(case_id, str) or not case_id.startswith("IR-"):
        raise CaseError("case_id 必须以 IR- 开头")
    window = spec["window"]
    if not isinstance(window, dict) or "start" not in window or "end" not in window:
        raise CaseError("window 需要 start/end")
    start = parse_utc(window["start"])
    end = parse_utc(window["end"])
    if end <= start:
        raise CaseError("window.end 必须晚于 start")
    clue = spec["clue"]
    if not isinstance(clue, dict) or clue.get("type") not in ("ssh_login", "privileged_action", "other"):
        raise CaseError("clue.type 不合法")
    return spec


def _event_id(event: Dict[str, Any]) -> str:
    key = "|".join(
        str(event.get(field) or "")
        for field in ("host_id", "observed_at", "event_type", "result", "account_ref", "session_ref", "command_class", "source_ref", "target", "granted_to", "audit_session_ref")
    )
    return f"evt-{hashlib.sha256(key.encode('utf-8')).hexdigest()[:12]}"


def _dedupe(events: List[Dict[str, Any]]) -> Tuple[List[Dict[str, Any]], int]:
    buckets: Dict[Tuple[Any, ...], List[Dict[str, Any]]] = {}
    fields = ("host_id", "event_type", "result", "observed_at", "account_ref",
              "command_class", "source_ref", "target", "granted_to")
    for event in events:
        buckets.setdefault(tuple(event.get(field) for field in fields), []).append(event)
    merged = []
    duplicates = 0
    session_fields = ("session_ref", "audit_session_ref")
    for records in buckets.values():
        # Most specific identities first; never let a missing-session record bridge conflicts.
        records = sorted(records, key=lambda e: (
            -sum(bool(e.get(k)) for k in session_fields),
            str(e.get("source") or ""), str(e.get("session_ref") or ""),
            str(e.get("audit_session_ref") or "")))
        groups = []
        for event in records:
            exact = [g for g in groups if all(g.get(k) == event.get(k) for k in session_fields)]
            compatible = [g for g in groups if all(
                not g.get(k) or not event.get(k) or g.get(k) == event.get(k)
                for k in session_fields
            ) and not set(g.get("sources", [])).intersection(event.get("sources", []))]
            candidates = exact if exact else compatible
            if len(candidates) == 1:
                target = candidates[0]
                target["sources"] = sorted(set(target.get("sources", [])) | set(event.get("sources", [])))
                for key in session_fields:
                    if not target.get(key) and event.get(key):
                        target[key] = event[key]
                duplicates += 1
            else:
                groups.append({**event, "sources": list(event.get("sources", []))})
        merged.extend(groups)
    return sorted(merged, key=lambda e: (e["observed_at"], e["event_type"],
                  e.get("account_ref") or "", e.get("session_ref") or "",
                  e.get("audit_session_ref") or "", e.get("source_ref") or "")), duplicates


def _group_events(
    group: str,
    reads: Dict[str, Any],
    host_id: str,
    window: Dict[str, str],
    allowed_accounts: List[str],
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]], List[Dict[str, Any]]]:
    events: List[Dict[str, Any]] = []
    parsed_all: List[Dict[str, Any]] = []
    source_meta: List[Dict[str, Any]] = []
    for name in GROUP_SOURCES[group]:
        read = reads.get(name) or {"status": "missing"}
        status = read.get("status", "missing")
        parsed: List[Dict[str, Any]] = []
        if name == "journal" and status == "ok":
            for record in read.get("records", []):
                parsed.extend(parse_journal_record(record, host_id))
        elif name == "auth_log" and status in ("ok", "rotated"):
            year = int(window["start"][:4])
            offset = int((reads.get("_meta") or {}).get("local_offset_seconds", 0))
            start_month = int(window["start"][5:7])
            for line in read.get("lines", []):
                parsed.extend(parse_auth_log_line(line, host_id, year, offset, start_month))
        elif name == "maintenance" and status == "ok":
            for record in read.get("records", []):
                event = parse_maintenance_record(record, host_id)
                if event:
                    parsed.append(event)
        in_group = [event for event in parsed if event["group"] == group]
        # 时钟偏差检测保留窗口±1h 的记录；是否有本案事件由窗口内事件决定。
        start_bound = parse_utc(window["start"]) - timedelta(seconds=3600)
        end_bound = parse_utc(window["end"]) + timedelta(seconds=3600)
        parsed_all.extend(
            event
            for event in in_group
            if start_bound <= parse_utc(event["observed_at"]) <= end_bound
        )
        if group == "maintenance":
            # 维护授权按「覆盖案件窗口」纳入，而不是要求 granted_from 落在窗口内。
            def _overlaps(event: Dict[str, Any]) -> bool:
                start = event.get("observed_at") or ""
                end = event.get("granted_to") or start
                return start <= window["end"] and end >= window["start"]

            in_window = [event for event in in_group if _overlaps(event)]
        else:
            in_window = [
                event for event in in_group if window["start"] <= event["observed_at"] <= window["end"]
            ]
        # 无关账户数据不进入证据包（只保留白名单账户）；维护授权的 operator_ref 已是代号，不做同样过滤。
        filtered_accounts = 0
        kept: List[Dict[str, Any]] = []
        for event in in_window:
            account = event.get("account_ref")
            if group != "maintenance" and account and account not in allowed_accounts:
                # 失败登录（尤其未知账户）本身是线索，不因账户白名单丢弃。
                is_failed_login = event["event_type"] == "ssh_login" and event["result"] == "failure"
                if not is_failed_login:
                    filtered_accounts += 1
                    continue
            kept.append(event)
        in_window = kept
        observed = sorted(event["observed_at"] for event in in_window)
        notes = list(read.get("notes", []))
        if filtered_accounts:
            notes.append(f"filtered_accounts={filtered_accounts}")
        source_meta.append(
            {
                "name": name,
                "status": status,
                "observed_from": read.get("observed_from") or (observed[0] if observed else None),
                "observed_to": read.get("observed_to") or (observed[-1] if observed else None),
                "records": len(in_window),
                "deduped": 0,
                "notes": notes,
            }
        )
        events.extend(in_window)
    return events, parsed_all, source_meta


def _coverage(group: str, source_meta: List[Dict[str, Any]]) -> str:
    statuses = [item["status"] for item in source_meta if item["name"] in GROUP_SOURCES[group]]
    if not statuses:
        return "unavailable"
    if all(status == "ok" for status in statuses):
        return "complete"
    if any(status in ("ok", "rotated") for status in statuses):
        return "partial"
    if group == "maintenance" and statuses == ["not_configured"]:
        return "partial"
    return "unavailable" if all(status in ("missing", "unavailable") for status in statuses) else "partial"


def _clock(events: List[Dict[str, Any]], window: Dict[str, str]) -> Dict[str, Any]:
    if not events:
        return {"status": "unknown", "max_skew_seconds": None}
    start = parse_utc(window["start"])
    end = parse_utc(window["end"])
    in_window = [event for event in events if start <= parse_utc(event["observed_at"]) <= end]
    if in_window:
        return {"status": "trusted", "max_skew_seconds": 0}
    # 所有记录都落在窗口外：整体偏移，视为时钟不可信。
    moments = [parse_utc(event["observed_at"]) for event in events]
    latest = max(moments)
    earliest = min(moments)
    skew = int((latest - end).total_seconds()) if latest > end else int((start - earliest).total_seconds())
    return {"status": "skewed", "max_skew_seconds": abs(skew)}


def build_package(
    group: str,
    *,
    case_id: str,
    host_id: str,
    revision: int,
    window: Dict[str, str],
    reads: Dict[str, Any],
    allowed_accounts: List[str],
) -> Tuple[Dict[str, Any], bytes]:
    events, parsed_all, source_meta = _group_events(group, reads, host_id, window, allowed_accounts)
    deduped, duplicates = _dedupe(events)
    for item in source_meta:
        item["deduped"] = duplicates if len(source_meta) > 1 else 0
    coverage = _coverage(group, source_meta)
    clock = _clock(parsed_all, window)
    if group == "maintenance" and parsed_all:
        # 授权记录的时间窗覆盖案件窗口即可，其 granted_from 早于窗口不算时钟偏差。
        clock = {"status": "trusted", "max_skew_seconds": 0}
    package_id = f"ev-{case_id}-{revision}-{group}"
    for event in deduped:
        event.pop("group", None)
        event["event_id"] = _event_id(event)
        event["evidence_id"] = package_id
        event["sources"] = sorted(event.get("sources", [event["source"]]))
    document = {
        "triage_schema_version": 1,
        "package_id": package_id,
        "case_id": case_id,
        "host_id": host_id,
        "revision": revision,
        "group": group,
        "window": {"start": window["start"], "end": window["end"]},
        "platform_family": (reads.get("_meta") or {}).get("platform_family", "unknown"),
        "coverage_detail": {"status": coverage, "sources": source_meta},
        "clock": clock,
        "events": deduped,
        "event_count": len(deduped),
    }
    return document, canonical_bytes(document)


def _signature(packages: Dict[str, Dict[str, Any]]) -> str:
    payload = {
        group: {
            # Publication-local references change each revision; semantic fields must not be lost.
            "window": document["window"],
            "events": [
                {key: value for key, value in event.items() if key != "evidence_id"}
                for event in document["events"]
            ],
            "coverage": document["coverage_detail"],
            "clock": document["clock"],
        }
        for group, document in packages.items()
    }
    return sha256_hex(canonical_bytes(payload))


def _manifest_keys(path: str) -> set:
    keys = set()
    if not os.path.exists(path):
        return keys
    with open(path, "r", encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line:
                continue
            try:
                record = json.loads(line)
            except json.JSONDecodeError:
                continue
            keys.add((record.get("kind"), record.get("revision"), record.get("path")))
    return keys


def _repair_interrupted_publish(
    root: str,
    paths: Dict[str, str],
    host_id: str,
    case_id: str,
    latest: Dict[str, Any],
    index: Dict[str, Any],
) -> Dict[str, Any]:
    """Publish is a sequence of atomic writes; a crash can leave case.json ahead of manifest/index.

    Retrying must register the already-written revision instead of silently reusing a publish_seq,
    otherwise the service cursor can skip a case. Repair is idempotent: records already present in
    the append-only manifest are not appended twice.
    """
    revision = int(latest["revision"])
    publish_seq = int(latest.get("publish_seq", 0))
    current = index.get("latest") or {}
    if current.get("revision") == revision and int(index.get("publish_seq", 0)) >= publish_seq:
        return index
    existing = _manifest_keys(paths["manifest"])
    records: List[Dict[str, Any]] = []
    for group in latest.get("evidence_groups", []):
        relative = f"evidence/{host_id}/{case_id}/{revision}/{group['group']}.json"
        if ("evidence", revision, relative) not in existing:
            records.append(
                {
                    "kind": "evidence",
                    "case_id": case_id,
                    "revision": revision,
                    "group": group["group"],
                    "path": relative,
                    "sha256": group["sha256"],
                }
            )
    case_relative = f"cases/{host_id}/{case_id}/revisions/{revision:04d}.json"
    case_path = os.path.join(root, case_relative)
    if not os.path.exists(case_path):
        # Crash after case.json but before its revision archive: rebuild from the committed payload.
        with open(os.path.join(paths["case_dir"], "case.json"), "rb") as handle:
            _atomic_write(case_path, handle.read())
    with open(case_path, "rb") as handle:
        case_sha = sha256_hex(handle.read())
    if ("case", revision, case_relative) not in existing:
        records.append(
            {
                "kind": "case",
                "case_id": case_id,
                "revision": revision,
                "path": case_relative,
                "sha256": case_sha,
            }
        )
    if records:
        _append_manifest(paths, records)
    repaired = dict(index)
    repaired.update(
        {
            "triage_schema_version": 1,
            "host_id": host_id,
            "publish_seq": max(int(index.get("publish_seq", 0)), publish_seq),
            "latest": {
                "case_id": case_id,
                "revision": revision,
                "path": case_relative,
                "sha256": case_sha,
            },
            "cases": sorted(set(index.get("cases", [])) | {case_id}),
        }
    )
    _atomic_write(os.path.join(paths["index"], f"{host_id}.json"), canonical_bytes(repaired))
    return repaired


def _ensure_layout(root: str, host_id: str, case_id: str) -> Dict[str, str]:
    paths = {
        "case_dir": os.path.join(root, "cases", host_id, case_id),
        "revisions": os.path.join(root, "cases", host_id, case_id, "revisions"),
        "evidence": os.path.join(root, "evidence", host_id, case_id),
        "index": os.path.join(root, "index"),
        "locks": os.path.join(root, "locks"),
        "manifest": os.path.join(root, "manifest.jsonl"),
    }
    for key in ("evidence", "index", "locks"):
        os.makedirs(paths[key], exist_ok=True)
    return paths


@contextlib.contextmanager
def hold_lock(root: str, host_id: str):
    locks = os.path.join(root, "locks")
    os.makedirs(locks, exist_ok=True)
    lock_path = os.path.join(locks, f"{host_id}-triage.lock")
    deadline = time.monotonic() + 10
    handle = None
    while handle is None:
        try:
            handle = os.open(lock_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        except FileExistsError:
            try:
                age = time.time() - os.path.getmtime(lock_path)
            except OSError:
                age = 0
            if age > 120:
                with contextlib.suppress(OSError):
                    os.unlink(lock_path)
                continue
            if time.monotonic() > deadline:
                raise RuntimeError(f"获取案件锁超时: {lock_path}")
            time.sleep(0.2)
    try:
        os.write(handle, str(os.getpid()).encode())
        os.close(handle)
        yield
    finally:
        with contextlib.suppress(OSError):
            os.unlink(lock_path)


def _atomic_write(path: str, payload: bytes) -> None:
    directory = os.path.dirname(path)
    os.makedirs(directory, exist_ok=True)
    temporary = os.path.join(directory, f".tmp-{os.getpid()}-{random.randrange(1 << 30):x}")
    with open(temporary, "wb") as handle:
        handle.write(payload)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(temporary, path)


def _read_json(path: str) -> Optional[Dict[str, Any]]:
    try:
        with open(path, "r", encoding="utf-8") as handle:
            return json.load(handle)
    except FileNotFoundError:
        return None
    except json.JSONDecodeError as error:
        raise IntegrityError(f"JSON 损坏: {path}") from error


def _append_manifest(paths: Dict[str, str], records: List[Dict[str, Any]]) -> None:
    descriptor = os.open(paths["manifest"], os.O_CREAT | os.O_APPEND | os.O_WRONLY, 0o600)
    try:
        for record in records:
            os.write(descriptor, canonical_bytes(record))
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def collect_case(
    *,
    spec: Dict[str, Any],
    root: str,
    sources: Any,
    schema_dir: str,
    allowed_hosts: List[str],
    now: str,
    status: str = "open",
) -> Dict[str, Any]:
    host_id = spec["host_id"]
    if allowed_hosts and host_id not in allowed_hosts:
        raise CaseError(f"主机不在白名单: {host_id}")
    case_id = spec["case_id"]
    window = {"start": spec["window"]["start"], "end": spec["window"]["end"]}
    clue = {
        "type": spec["clue"]["type"],
        "summary": str(spec["clue"]["summary"])[:200],
        "source": spec["clue"].get("source", "operator"),
    }
    case_schema = schema_module.load_schema(os.path.join(schema_dir, "triage-case.schema.json"))
    evidence_schema = schema_module.load_schema(os.path.join(schema_dir, "triage-evidence.schema.json"))

    with hold_lock(root, host_id):
        paths = _ensure_layout(root, host_id, case_id)
        index = _read_json(os.path.join(paths["index"], f"{host_id}.json")) or {}
        latest = _read_json(os.path.join(paths["case_dir"], "case.json"))
        if latest:
            index = _repair_interrupted_publish(root, paths, host_id, case_id, latest, index)
        last_published = int(latest.get("publish_seq", 0)) if latest else 0
        publish_seq = max(int(index.get("publish_seq", 0)), last_published) + 1
        revision = int(latest["revision"]) + 1 if latest else 1

        reads = sources.read(window)
        allowed_accounts = list(spec.get("allowed_accounts") or ["root"])
        packages: Dict[str, Dict[str, Any]] = {}
        payloads: Dict[str, bytes] = {}
        digests: Dict[str, str] = {}
        for group in GROUPS:
            document, payload = build_package(
                group,
                case_id=case_id,
                host_id=host_id,
                revision=revision,
                window=window,
                reads=reads,
                allowed_accounts=allowed_accounts,
            )
            schema_module.validate(document, evidence_schema)
            packages[group] = document
            payloads[group] = payload
            digests[group] = sha256_hex(payload)

        # 幂等：内容与上一修订完全一致时不新增 revision。
        if latest:
            previous_signature = latest.get("content_signature")
            current_signature = _signature(packages)
            if (previous_signature == current_signature
                    and latest.get("clue") == clue
                    and latest.get("status") == status
                    and latest.get("window") == window):
                return {
                    "ok": True,
                    "case_id": case_id,
                    "revision": latest["revision"],
                    "idempotent": True,
                    "evidence_groups": latest["evidence_groups"],
                }

        case_document = {
            "triage_schema_version": 1,
            "case_id": case_id,
            "host_id": host_id,
            "revision": revision,
            "created_at": now,
            "window": window,
            "clue": clue,
            "status": status,
            "evidence_groups": [
                {
                    "group": group,
                    "package_id": packages[group]["package_id"],
                    "sha256": digests[group],
                    "coverage": packages[group]["coverage_detail"]["status"],
                    "window": window,
                    "event_count": packages[group]["event_count"],
                }
                for group in GROUPS
            ],
            "content_signature": _signature(packages),
            "publish_seq": publish_seq,
        }
        schema_module.validate(case_document, case_schema)

        manifest_records: List[Dict[str, Any]] = []
        for group in GROUPS:
            relative = os.path.join("evidence", host_id, case_id, str(revision), f"{group}.json")
            _atomic_write(os.path.join(root, relative), payloads[group])
            manifest_records.append(
                {
                    "kind": "evidence",
                    "case_id": case_id,
                    "revision": revision,
                    "group": group,
                    "path": relative.replace(os.sep, "/"),
                    "sha256": digests[group],
                }
            )
        case_payload = canonical_bytes(case_document)
        case_relative = os.path.join("cases", host_id, case_id, "revisions", f"{revision:04d}.json")
        # case.json first: a crash before it leaves no case directory for ListCases to trip over.
        _atomic_write(os.path.join(paths["case_dir"], "case.json"), case_payload)
        _atomic_write(os.path.join(root, case_relative), case_payload)
        manifest_records.append(
            {
                "kind": "case",
                "case_id": case_id,
                "revision": revision,
                "path": case_relative.replace(os.sep, "/"),
                "sha256": sha256_hex(case_payload),
            }
        )
        _append_manifest(paths, manifest_records)

        index.update(
            {
                "triage_schema_version": 1,
                "host_id": host_id,
                "publish_seq": publish_seq,
                "latest": {
                    "case_id": case_id,
                    "revision": revision,
                    "path": case_relative.replace(os.sep, "/"),
                    "sha256": sha256_hex(case_payload),
                },
                "cases": sorted(
                    set(index.get("cases", [])) | {case_id}
                ),
            }
        )
        _atomic_write(os.path.join(paths["index"], f"{host_id}.json"), canonical_bytes(index))

        return {
            "ok": True,
            "case_id": case_id,
            "host_id": host_id,
            "revision": revision,
            "publish_seq": publish_seq,
            "idempotent": False,
            "evidence_groups": case_document["evidence_groups"],
        }


def verify(root: str, case_id: Optional[str] = None) -> int:
    manifest_path = os.path.join(root, "manifest.jsonl")
    if not os.path.exists(manifest_path):
        print(json.dumps({"ok": False, "error": "manifest 不存在", "path": manifest_path}, ensure_ascii=False))
        return EXIT_INPUT
    problems = []
    checked = 0
    with open(manifest_path, "r", encoding="utf-8") as handle:
        for lineno, line in enumerate(handle, start=1):
            line = line.strip()
            if not line:
                continue
            record = json.loads(line)
            if case_id and record.get("case_id") != case_id:
                continue
            checked += 1
            path = os.path.join(root, record["path"])
            try:
                with open(path, "rb") as payload:
                    actual = sha256_hex(payload.read())
            except OSError as error:
                problems.append({"line": lineno, "error": str(error)})
                continue
            if actual != record["sha256"]:
                problems.append(
                    {"line": lineno, "path": record["path"], "expected": record["sha256"], "actual": actual}
                )
    result = {"ok": not problems, "checked": checked, "problems": problems}
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return EXIT_OK if not problems else EXIT_INTEGRITY


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="主机应急案件登记与证据发布")
    parser.add_argument("--collect", action="store_true", help="登记并采集一次案件修订")
    parser.add_argument("--verify", action="store_true", help="校验已发布证据的摘要")
    parser.add_argument("--case-file", default=None, help="案件定义 JSON")
    parser.add_argument("--root", default=DEFAULT_ROOT, help="案件与证据根目录")
    parser.add_argument("--schemas", default="schemas", help="schema 目录")
    parser.add_argument("--fixtures", default=None, help="用固定来源目录代替真实宿主来源")
    parser.add_argument("--auth-log", default="/var/log/auth.log", help="auth.log 路径")
    parser.add_argument("--maintenance-file", default=None, help="维护授权记录 JSON")
    parser.add_argument("--allowed-hosts", default=None, help="主机白名单 YAML")
    parser.add_argument("--now", default=None, help="固定登记时间（UTC）")
    return parser


def main(argv: Optional[List[str]] = None) -> int:
    args = build_parser().parse_args(argv)
    if args.verify:
        return verify(args.root, None)
    if not args.collect or not args.case_file:
        print(json.dumps({"ok": False, "error": "需要 --collect 与 --case-file"}, ensure_ascii=False))
        return EXIT_INPUT
    try:
        spec = load_case_spec(args.case_file)
        allowed = load_allowed_hosts(args.allowed_hosts)
        now = args.now or format_utc(datetime.now(timezone.utc))
        parse_utc(now)
        sources = (
            FixtureSources(args.fixtures)
            if args.fixtures
            else HostSources(auth_log_path=args.auth_log, maintenance_path=args.maintenance_file)
        )
        result = collect_case(
            spec=spec,
            root=args.root,
            sources=sources,
            schema_dir=args.schemas,
            allowed_hosts=allowed,
            now=now,
        )
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return EXIT_OK
    except CaseError as error:
        print(json.dumps({"ok": False, "error_class": "invalid_input", "message": str(error)}, ensure_ascii=False))
        return EXIT_INPUT
    except (IntegrityError, schema_module.SchemaError, schema_module.ValidationError) as error:
        print(json.dumps({"ok": False, "error_class": "integrity", "message": str(error)}, ensure_ascii=False))
        return EXIT_INTEGRITY


if __name__ == "__main__":
    sys.exit(main())
