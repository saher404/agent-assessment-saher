"""把主机基线事实发布为 OctoBus baseline-evidence 可读快照。

在目标主机（或受控宿主机）上运行：采集只读事实 → 写入 evidenceRoot/snapshots/<host>/<seq>.json
并更新 index/<host>.json。Guest 通过 OctoBus GetSnapshot 读取，不直接访问宿主机。
"""

import argparse
import hashlib
import json
import os
import time

from baseline.collect import Collector
from baseline.runner import subprocess_runner

DEFAULT_ROOT = "/var/lib/baseline-collector"


def utc_now():
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def read_index(root, host_id):
    path = os.path.join(root, "index", f"{host_id}.json")
    try:
        with open(path, "r", encoding="utf-8") as handle:
            return json.load(handle)
    except (OSError, ValueError):
        return {"schema_version": 1, "host_id": host_id, "latest_seq": 0}


def write_atomic(path, payload):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.tmp-{os.getpid()}"
    with open(tmp, "w", encoding="utf-8") as handle:
        handle.write(payload)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(tmp, path)


def main(argv=None):
    parser = argparse.ArgumentParser(description="发布主机基线快照")
    parser.add_argument("--root", default=DEFAULT_ROOT)
    parser.add_argument("--host-id", required=True)
    parser.add_argument("--seq", type=int, default=0)
    parser.add_argument("--policy-version", default="policy-v1")
    args = parser.parse_args(argv)

    root = args.root
    index = read_index(root, args.host_id)
    seq = args.seq or int(index.get("latest_seq") or 0) + 1
    captured_at = utc_now()
    evidence = Collector(subprocess_runner, host_id=args.host_id, clock=lambda: captured_at).collect()
    coverage = evidence.get("coverage") or {}
    complete = bool(coverage) and all(value == "ok" for value in coverage.values())
    snapshot = {
        "schema_version": 1,
        "snapshot_id": f"{args.host_id}-{seq:06d}",
        "host_id": args.host_id,
        "seq": seq,
        "captured_at": captured_at,
        "inventory_version": "host-v1",
        "policy_version": args.policy_version,
        "collector_version": "0.4.0",
        "source": "host_collector",
        "clock_status": "normal",
        "collection_status": "complete" if complete else "partial",
        "targets": [],
        "host_facts": evidence,
    }
    canonical = json.dumps(snapshot, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    sha256 = hashlib.sha256(canonical).hexdigest()
    snapshot_path = os.path.join(root, "snapshots", args.host_id, f"{seq:06d}.json")
    write_atomic(snapshot_path, canonical.decode("utf-8"))
    index.update(
        {
            "schema_version": 1,
            "host_id": args.host_id,
            "latest_seq": seq,
            "latest_snapshot_id": snapshot["snapshot_id"],
            "latest_sha256": sha256,
            "latest_captured_at": captured_at,
            "last_success": {
                "seq": seq,
                "snapshot_id": snapshot["snapshot_id"],
                "sha256": sha256,
                "finished_at": captured_at,
            },
        }
    )
    write_atomic(os.path.join(root, "index", f"{args.host_id}.json"), json.dumps(index, ensure_ascii=False, sort_keys=True))
    print(
        json.dumps(
            {
                "ok": True,
                "host_id": args.host_id,
                "snapshot_id": snapshot["snapshot_id"],
                "sha256": sha256,
                "collection_status": snapshot["collection_status"],
                "coverage": coverage,
            },
            ensure_ascii=False,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
