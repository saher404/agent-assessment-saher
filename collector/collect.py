"""宿主采样器：白名单资产 → 不可变快照 → manifest/index。

用法：
    python3 -m collector.collect --once [--root DIR] [--host-id ID]
    python3 -m collector.collect --verify --root DIR

设计约束（见 docs/contracts.md §2 与 AGENTS.md）：
- 只读 Docker 运行态，逐字段投影，原始 inspect 不落盘。
- 序号在锁内分配，快照走"临时文件 → fsync → 原子替换"，随后追加 manifest、原子替换 index。
- 摘要不写入快照本体，由 index/manifest 外部记录，故篡改可被 --verify 发现。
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
from datetime import datetime, timezone
from typing import Any, Dict, Iterator, List, Optional, Tuple

from . import schema as schema_mod
from . import yamlite
from .docker_source import ContainerView, DockerCliSource, FixtureSource, SourceUnavailable

COLLECTOR_VERSION = "0.1.0"
DEFAULT_ROOT = os.environ.get("BASELINE_SNAPSHOT_ROOT", "/var/lib/baseline-collector")
DEFAULT_INVENTORY = os.path.join("knowledge", "assets.yml")
DEFAULT_SCHEMAS = "schemas"
LOCK_STALE_SECONDS = 120
LOCK_WAIT_SECONDS = 10

EXIT_OK = 0
EXIT_INPUT = 2
EXIT_UNAVAILABLE = 3
EXIT_INTEGRITY = 4


class InputError(ValueError):
    """配置或输入不合法。"""


class IntegrityError(RuntimeError):
    """已发布内容与记录的摘要不一致。"""


# ---------------------------------------------------------------- 时间与序列化


def parse_utc(text: str) -> datetime:
    try:
        return datetime.strptime(text, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    except ValueError as error:
        raise InputError(f"时间格式必须是 YYYY-MM-DDTHH:MM:SSZ: {text!r}") from error


def format_utc(moment: datetime) -> str:
    return moment.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def canonical_bytes(document: Any) -> bytes:
    text = json.dumps(document, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return (text + "\n").encode("utf-8")


def sha256_hex(payload: bytes) -> str:
    return hashlib.sha256(payload).hexdigest()


# ---------------------------------------------------------------- 资产清单


def load_inventory(path: str) -> Dict[str, Any]:
    try:
        document = yamlite.load_file(path)
    except yamlite.YamlSubsetError as error:
        raise InputError(f"{path}: {error}") from error
    if not isinstance(document, dict):
        raise InputError(f"{path}: 顶层必须是映射")
    for key in ("inventory_version", "policy_version"):
        if not isinstance(document.get(key), str) or not document[key]:
            raise InputError(f"{path}: 缺少 {key}")
    hosts = document.get("hosts")
    if not isinstance(hosts, list) or not hosts:
        raise InputError(f"{path}: hosts 必须是非空数组")
    for host in hosts:
        if not isinstance(host, dict) or not isinstance(host.get("host_id"), str):
            raise InputError(f"{path}: 每个 host 需要 host_id")
        targets = host.get("targets")
        if not isinstance(targets, list) or not targets:
            raise InputError(f"{path}: host {host['host_id']} 需要非空 targets")
        for target in targets:
            for key in ("project", "service", "check_id"):
                if not isinstance(target.get(key), str) or not target[key]:
                    raise InputError(f"{path}: target 缺少 {key}")
            if not isinstance(target.get("expected_replicas"), int):
                raise InputError(f"{path}: target {target['service']} 缺少 expected_replicas")
            ports = target.get("container_ports")
            if not isinstance(ports, list) or not ports:
                raise InputError(f"{path}: target {target['service']} 缺少 container_ports")
            for port in ports:
                if not isinstance(port.get("port"), int) or port.get("protocol") not in ("tcp", "udp", "sctp"):
                    raise InputError(f"{path}: container_ports 项需要 port 与 protocol")
    return document


def inventory_for_host(document: Dict[str, Any], host_id: str) -> Dict[str, Any]:
    for host in document["hosts"]:
        if host["host_id"] == host_id:
            return host
    raise InputError(f"清单中没有 host_id={host_id}")


# ---------------------------------------------------------------- 单个目标的判定


def _labels_ok(view: ContainerView, project: str, service: str) -> Optional[str]:
    labels = view.labels
    if labels.get("com.docker.compose.project") != project:
        return "labels_missing"
    if labels.get("com.docker.compose.service") != service:
        return "labels_missing"
    if str(labels.get("com.docker.compose.oneoff", "")).lower() == "true":
        return "oneoff_container"
    return None


def _network_mode(view: ContainerView, source: Any) -> str:
    raw = (view.network_mode or "").strip().lower()
    if raw in ("host", "none"):
        return raw
    if raw.startswith("container:"):
        return "container"
    if raw in ("bridge", "default", ""):
        return "bridge_nat"
    # Compose 用户自定义网络下 NetworkMode 是网络名（如 demo_default），
    # 是否 bridge/NAT 要看网络驱动；驱动未知时按 other 转人工。
    drivers = [source.network_driver(name) for name in view.networks]
    if drivers and all(driver == "bridge" for driver in drivers):
        return "bridge_nat"
    return "other"


def _parse_bindings(view: ContainerView) -> Tuple[List[Dict[str, Any]], Optional[str]]:
    bindings: List[Dict[str, Any]] = []
    for key, entries in (view.ports or {}).items():
        parts = key.split("/")
        if len(parts) != 2 or not parts[0].isdigit() or parts[1] not in ("tcp", "udp", "sctp"):
            return [], "inspect_failed"
        container_port = int(parts[0])
        protocol = parts[1]
        if not entries:
            continue
        for entry in entries:
            host_ip = str((entry or {}).get("HostIp") or "")
            host_port = str((entry or {}).get("HostPort") or "")
            if not host_ip or not host_port.isdigit():
                return [], "inspect_failed"
            bindings.append(
                {
                    "container_port": container_port,
                    "protocol": protocol,
                    "host_ip": host_ip,
                    "host_port": int(host_port),
                }
            )
    bindings.sort(key=lambda item: (item["container_port"], item["protocol"], item["host_ip"], item["host_port"]))
    return bindings, None


def _declared_ports(view: ContainerView) -> List[Dict[str, Any]]:
    declared: List[Dict[str, Any]] = []
    for key in (view.exposed or {}):
        parts = key.split("/")
        if len(parts) == 2 and parts[0].isdigit() and parts[1] in ("tcp", "udp", "sctp"):
            declared.append({"container_port": int(parts[0]), "protocol": parts[1]})
    declared.sort(key=lambda item: (item["container_port"], item["protocol"]))
    return declared


def collect_target(source: Any, target: Dict[str, Any]) -> Dict[str, Any]:
    project = target["project"]
    service = target["service"]
    expected = int(target["expected_replicas"])
    views = source.list_service_containers(project, service)

    coverage = {"identity": "unknown", "ipv4": "unknown", "ipv6": "unknown", "replicas": "unknown"}
    reasons: Dict[str, str] = {}

    if not views:
        reasons["identity"] = "no_containers"
        reasons["replicas"] = "no_containers"
    else:
        identity_reason = None
        for view in views:
            identity_reason = _labels_ok(view, project, service)
            if identity_reason:
                break
        if identity_reason is None:
            coverage["identity"] = "known"
        else:
            reasons["identity"] = identity_reason

    running = [view for view in views if view.state == "running"]

    if coverage["identity"] == "known":
        if len(running) == expected:
            coverage["replicas"] = "complete"
        elif len(running) > expected:
            coverage["replicas"] = "partial"
            reasons["replicas"] = "replica_extra"
        elif len(running) == 0:
            coverage["replicas"] = "partial"
            reasons["replicas"] = "not_running"
        else:
            coverage["replicas"] = "partial"
            reasons["replicas"] = "replicas_missing"

    running.sort(key=lambda view: (view.created, view.ref))
    instances: List[Dict[str, Any]] = []
    unsupported_network = False
    binding_failure = False
    for index, view in enumerate(running, start=1):
        mode = _network_mode(view, source)
        if mode != "bridge_nat":
            unsupported_network = True
        bindings, failure = _parse_bindings(view)
        if failure:
            binding_failure = True
        instances.append(
            {
                "instance_ref": f"replica-{index}",
                "state": view.state if view.state in (
                    "running", "exited", "created", "paused", "restarting", "dead"
                ) else "unknown",
                "network_mode": mode,
                "declared_ports": _declared_ports(view),
                "bindings": bindings,
            }
        )

    if coverage["replicas"] == "complete" and coverage["identity"] == "known":
        if unsupported_network:
            reasons["ipv4"] = "network_unsupported"
            reasons["ipv6"] = "network_unsupported"
        elif binding_failure:
            reasons["ipv4"] = "inspect_failed"
            reasons["ipv6"] = "inspect_failed"
        else:
            coverage["ipv4"] = "observed"
            networks = sorted({name for view in running for name in view.networks})
            flags = [source.network_enable_ipv6(name) for name in networks]
            daemon_ipv6 = source.daemon_json_ipv6()
            if networks and all(flag is False for flag in flags) and daemon_ipv6 is not True:
                coverage["ipv6"] = "disabled_verified"
            else:
                coverage["ipv6"] = "observed"
    else:
        reasons.setdefault("ipv4", "replicas_missing")
        reasons.setdefault("ipv6", "replicas_missing")

    result: Dict[str, Any] = {
        "project": project,
        "service": service,
        "check_id": target["check_id"],
        "coverage": coverage,
        "expected_replicas": expected,
        "instances": instances,
    }
    if reasons:
        result["coverage_reasons"] = reasons
    return result


def batch_status(targets: List[Dict[str, Any]]) -> str:
    for target in targets:
        if target.get("coverage_reasons"):
            return "partial"
    return "complete"


# ---------------------------------------------------------------- 发布与索引


def _ensure_layout(root: str, host_id: str) -> Dict[str, str]:
    paths = {
        "snapshots": os.path.join(root, "snapshots", host_id),
        "index": os.path.join(root, "index"),
        "locks": os.path.join(root, "locks"),
        "manifest": os.path.join(root, "manifest.jsonl"),
    }
    for key in ("snapshots", "index", "locks"):
        os.makedirs(paths[key], exist_ok=True)
    return paths


@contextlib.contextmanager
def hold_lock(root: str, host_id: str) -> Iterator[None]:
    paths = _ensure_layout(root, host_id)
    lock_path = os.path.join(paths["locks"], f"{host_id}.lock")
    deadline = time.monotonic() + LOCK_WAIT_SECONDS
    handle = None
    while handle is None:
        try:
            handle = os.open(lock_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        except FileExistsError:
            try:
                age = time.time() - os.path.getmtime(lock_path)
            except OSError:
                age = 0
            if age > LOCK_STALE_SECONDS:
                with contextlib.suppress(OSError):
                    os.unlink(lock_path)
                continue
            if time.monotonic() > deadline:
                raise SourceUnavailable(f"获取采集锁超时: {lock_path}")
            time.sleep(0.2)
    try:
        os.write(handle, str(os.getpid()).encode())
        os.close(handle)
        yield
    finally:
        with contextlib.suppress(OSError):
            os.unlink(lock_path)


def read_index(paths: Dict[str, str], host_id: str) -> Dict[str, Any]:
    path = os.path.join(paths["index"], f"{host_id}.json")
    try:
        with open(path, "r", encoding="utf-8") as handle:
            document = json.load(handle)
    except FileNotFoundError:
        return {}
    except json.JSONDecodeError as error:
        raise IntegrityError(f"index 不是合法 JSON: {path}") from error
    if not isinstance(document, dict):
        raise IntegrityError(f"index 结构不合法: {path}")
    return document


def _next_seq(paths: Dict[str, str], host_id: str, index: Dict[str, Any]) -> int:
    candidates = []
    latest = index.get("latest_seq")
    if isinstance(latest, int):
        candidates.append(latest)
    directory = paths["snapshots"]
    for name in os.listdir(directory):
        stem, ext = os.path.splitext(name)
        if ext == ".json" and stem.isdigit():
            candidates.append(int(stem))
    return (max(candidates) if candidates else 0) + 1


def _atomic_write(path: str, payload: bytes) -> None:
    directory = os.path.dirname(path)
    temp = os.path.join(directory, f".tmp-{os.getpid()}-{random.randrange(1 << 30):x}")
    with open(temp, "wb") as handle:
        handle.write(payload)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(temp, path)


def write_index(paths: Dict[str, str], host_id: str, document: Dict[str, Any]) -> None:
    payload = canonical_bytes(document)
    _atomic_write(os.path.join(paths["index"], f"{host_id}.json"), payload)


def append_manifest(paths: Dict[str, str], record: Dict[str, Any]) -> None:
    line = canonical_bytes(record)
    descriptor = os.open(paths["manifest"], os.O_CREAT | os.O_APPEND | os.O_WRONLY, 0o600)
    try:
        os.write(descriptor, line)
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def publish(
    root: str,
    host_id: str,
    document: Dict[str, Any],
    schema_path: str,
) -> Dict[str, Any]:
    schema_document = schema_mod.load_schema(schema_path)
    schema_mod.validate(document, schema_document)

    paths = _ensure_layout(root, host_id)
    payload = canonical_bytes(document)
    digest = sha256_hex(payload)
    seq = int(document["seq"])
    snapshot_path = os.path.join(paths["snapshots"], f"{seq:06d}.json")

    if os.path.exists(snapshot_path):
        raise IntegrityError(f"快照已存在，拒绝覆盖: {snapshot_path}")

    _atomic_write(snapshot_path, payload)
    append_manifest(
        paths,
        {
            "host_id": host_id,
            "seq": seq,
            "snapshot_id": document["snapshot_id"],
            "sha256": digest,
            "captured_at": document["captured_at"],
            "collection_status": document["collection_status"],
            "collector_version": document["collector_version"],
            "source": document["source"],
            "path": os.path.relpath(snapshot_path, root).replace(os.sep, "/"),
        },
    )

    index = read_index(paths, host_id)
    finished_at = format_utc(datetime.now(timezone.utc))
    index.update(
        {
            "schema_version": 1,
            "host_id": host_id,
            "latest_snapshot_id": document["snapshot_id"],
            "latest_seq": seq,
            "latest_sha256": digest,
            "latest_captured_at": document["captured_at"],
            "last_success": {
                "seq": seq,
                "snapshot_id": document["snapshot_id"],
                "sha256": digest,
                "finished_at": finished_at,
            },
            "last_attempt": {
                "seq": seq,
                "status": "success",
                "error_class": None,
                "finished_at": finished_at,
            },
        }
    )
    write_index(paths, host_id, index)
    return {"seq": seq, "snapshot_id": document["snapshot_id"], "sha256": digest, "path": snapshot_path}


def record_failure(root: str, host_id: str, error_class: str, message: str) -> None:
    paths = _ensure_layout(root, host_id)
    index = read_index(paths, host_id)
    attempt = index.get("last_attempt") or {}
    seq = attempt.get("seq")
    if not isinstance(seq, int):
        seq = index.get("latest_seq") if isinstance(index.get("latest_seq"), int) else 0
    index.update(
        {
            "schema_version": 1,
            "host_id": host_id,
            "last_attempt": {
                "seq": seq,
                "status": "failed",
                "error_class": error_class,
                "finished_at": format_utc(datetime.now(timezone.utc)),
                "message": message[:200],
            },
        }
    )
    index.setdefault("latest_seq", 0)
    write_index(paths, host_id, index)


# ---------------------------------------------------------------- 主流程


def run_once(
    root: str,
    host_id: str,
    inventory_path: str,
    schema_path: str,
    source: Any,
    captured_at: str,
    pretty: bool = False,
) -> int:
    inventory = load_inventory(inventory_path)
    host = inventory_for_host(inventory, host_id)
    expected_source = "fixtures" if isinstance(source, FixtureSource) else "docker_cli"

    try:
        source.check_available()
    except SourceUnavailable as error:
        record_failure(root, host_id, "unavailable", str(error))
        print(json.dumps({"ok": False, "error_class": "unavailable", "message": str(error)}, ensure_ascii=False))
        return EXIT_UNAVAILABLE

    paths = _ensure_layout(root, host_id)
    try:
        with hold_lock(root, host_id):
            index = read_index(paths, host_id)
            seq = _next_seq(paths, host_id, index)
            targets = []
            for target in host["targets"]:
                try:
                    targets.append(collect_target(source, target))
                except SourceUnavailable as error:
                    raise SourceUnavailable(str(error)) from error

            status = batch_status(targets)
            previous = index.get("latest_captured_at")
            clock_status = "normal"
            if isinstance(previous, str) and captured_at < previous:
                clock_status = "backwards"
                if status == "complete":
                    status = "partial"

            document = {
                "schema_version": 1,
                "snapshot_id": f"{host_id}-{seq:06d}",
                "host_id": host_id,
                "seq": seq,
                "captured_at": captured_at,
                "inventory_version": inventory["inventory_version"],
                "policy_version": inventory["policy_version"],
                "collector_version": COLLECTOR_VERSION,
                "source": expected_source,
                "clock_status": clock_status,
                "collection_status": status,
                "targets": targets,
            }
            published = publish(root, host_id, document, schema_path)
    except SourceUnavailable as error:
        record_failure(root, host_id, "unavailable", str(error))
        print(json.dumps({"ok": False, "error_class": "unavailable", "message": str(error)}, ensure_ascii=False))
        return EXIT_UNAVAILABLE

    summary = {
        "ok": True,
        "snapshot_id": published["snapshot_id"],
        "seq": published["seq"],
        "sha256": published["sha256"],
        "path": published["path"],
        "collection_status": document["collection_status"],
        "clock_status": document["clock_status"],
        "source": document["source"],
    }
    print(json.dumps(summary, ensure_ascii=False, indent=2 if pretty else None))
    return EXIT_OK


def verify(root: str, host_id: Optional[str] = None) -> int:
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
            checked += 1
            try:
                record = json.loads(line)
                path = os.path.join(root, record["path"])
                with open(path, "rb") as snapshot:
                    payload = snapshot.read()
                actual = sha256_hex(payload)
                if actual != record["sha256"]:
                    problems.append(
                        {
                            "line": lineno,
                            "snapshot_id": record.get("snapshot_id"),
                            "expected": record.get("sha256"),
                            "actual": actual,
                        }
                    )
                elif host_id and record.get("host_id") != host_id:
                    problems.append({"line": lineno, "error": f"host_id 不匹配: {record.get('host_id')}"})
            except (KeyError, OSError, json.JSONDecodeError) as error:
                problems.append({"line": lineno, "error": str(error)})

    result = {"ok": not problems, "checked": checked, "problems": problems}
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return EXIT_OK if not problems else EXIT_INTEGRITY


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="容器端口发布基线巡检：宿主采样器")
    parser.add_argument("--once", action="store_true", help="执行一次采样并发布快照")
    parser.add_argument("--verify", action="store_true", help="校验已发布快照的摘要")
    parser.add_argument("--root", default=DEFAULT_ROOT, help="快照根目录")
    parser.add_argument("--host-id", default=None, help="主机标识（单主机清单可省略）")
    parser.add_argument("--inventory", default=DEFAULT_INVENTORY, help="资产清单路径")
    parser.add_argument("--schemas", default=DEFAULT_SCHEMAS, help="schema 目录")
    parser.add_argument("--fixtures", default=None, help="用固定样本目录代替 docker CLI")
    parser.add_argument("--now", default=None, help="固定采集时间（YYYY-MM-DDTHH:MM:SSZ）")
    parser.add_argument("--pretty", action="store_true", help="缩进输出摘要")
    return parser


def main(argv: Optional[List[str]] = None) -> int:
    args = build_parser().parse_args(argv)

    if args.verify:
        return verify(args.root, args.host_id)

    if not args.once:
        print("需要 --once 或 --verify", file=sys.stderr)
        return EXIT_INPUT

    schema_path = os.path.join(args.schemas, "snapshot.schema.json")
    source = FixtureSource(args.fixtures) if args.fixtures else DockerCliSource()

    try:
        if args.fixtures:
            inventory = load_inventory(args.inventory)
        else:
            inventory = load_inventory(args.inventory)
        host_id = args.host_id or inventory["hosts"][0]["host_id"]
        captured_at = args.now or format_utc(datetime.now(timezone.utc))
        parse_utc(captured_at)
    except InputError as error:
        print(json.dumps({"ok": False, "error_class": "invalid_input", "message": str(error)}, ensure_ascii=False))
        return EXIT_INPUT

    try:
        return run_once(
            root=args.root,
            host_id=host_id,
            inventory_path=args.inventory,
            schema_path=schema_path,
            source=source,
            captured_at=captured_at,
            pretty=args.pretty,
        )
    except IntegrityError as error:
        print(json.dumps({"ok": False, "error_class": "integrity", "message": str(error)}, ensure_ascii=False))
        return EXIT_INTEGRITY
    except schema_mod.ValidationError as error:
        print(json.dumps({"ok": False, "error_class": "invalid_input", "message": str(error)}, ensure_ascii=False))
        return EXIT_INPUT
    except schema_mod.SchemaError as error:
        print(json.dumps({"ok": False, "error_class": "configuration", "message": str(error)}, ensure_ascii=False))
        return EXIT_INPUT


if __name__ == "__main__":
    sys.exit(main())
