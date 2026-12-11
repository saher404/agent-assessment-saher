"""告警导入与降噪 CLI（Stage 4）。

用法：
  python -m alerts.cli --input alerts.json --out report.json
  python -m alerts.cli --input alerts.csv --format csv --maintenance maintenance.json
  python -m alerts.cli --input alerts.json --out report.json --store decisions

约定：
- 只读取输入文件与可选的维护窗口/配置 JSON，不访问网络；
- 原始告警不复制进报告，报告只保留 alert_id/指纹/处置/理由；
- --store 目录写入 manifest.jsonl（输入 SHA-256、计数、报告路径），相同输入重复导入直接返回已有报告；
- 行级拒绝不影响其它行；退出码 0 表示处理完成（含部分行被拒），2 输入不可用，4 完整性冲突。
"""

import argparse
import csv
import hashlib
import json
import os
import sys
import tempfile
from pathlib import Path

from alerts.evaluate import evaluate as evaluate_labeled
from alerts.normalize import ingest
from alerts.store import AlertStore
from alerts.suppress import reduce_alerts

EXIT_OK = 0
EXIT_INPUT = 2
EXIT_INTEGRITY = 4


def read_input(path, fmt=None):
    text = Path(path).read_text(encoding="utf-8")
    fmt = (fmt or Path(path).suffix.lstrip(".")).lower()
    if fmt == "csv":
        reader = csv.DictReader(text.splitlines())
        rows = []
        for row in reader:
            rows.append({key: (value if value != "" else None) for key, value in row.items() if key})
        return rows
    document = json.loads(text)
    if isinstance(document, dict):
        document = document.get("alerts", [])
    if not isinstance(document, list):
        raise ValueError("JSON 输入必须是数组或包含 alerts 数组的对象")
    return document


def load_json(path, default):
    if not path:
        return default
    return json.loads(Path(path).read_text(encoding="utf-8"))


def atomic_write(path, payload):
    directory = os.path.dirname(os.path.abspath(path))
    os.makedirs(directory, exist_ok=True)
    handle = tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=directory, delete=False)
    try:
        json.dump(payload, handle, ensure_ascii=False, indent=2)
        handle.write("\n")
        handle.flush()
        os.fsync(handle.fileno())
        handle.close()
        os.replace(handle.name, path)
    finally:
        if not handle.closed:
            handle.close()


def manifest_entries(path):
    if not os.path.exists(path):
        return []
    entries = []
    with open(path, "r", encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if line:
                entries.append(json.loads(line))
    return entries


def append_manifest(path, record):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "a", encoding="utf-8") as handle:
        handle.write(json.dumps(record, ensure_ascii=False, sort_keys=True) + "\n")
        handle.flush()
        os.fsync(handle.fileno())


def build_report(alerts, maintenance, config):
    result = reduce_alerts(alerts, maintenance_windows=maintenance, config=config)
    return {
        "schema_version": 1,
        "metrics": result["metrics"],
        "config": result["config"],
        "groups": result["groups"],
        "records": result["records"],
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description="告警导入与确定性降噪")
    parser.add_argument("--input", required=True)
    parser.add_argument("--format", choices=["json", "csv"], default=None)
    parser.add_argument("--out", default=None, help="报告输出路径（JSON）")
    parser.add_argument("--maintenance", default=None, help="维护窗口 JSON 数组")
    parser.add_argument("--config", default=None, help="降噪配置 JSON 对象")
    parser.add_argument("--store", default=None, help="manifest 目录（幂等与审计）")
    parser.add_argument("--db", default=None, help="SQLite 决策库（保存决策与原始告警）")
    parser.add_argument("--truth", default=None, help="人工真值 JSON（alert_id -> suppress|keep），启用评测模式")
    args = parser.parse_args(argv)

    try:
        raw_bytes = Path(args.input).read_bytes()
    except OSError as error:
        print(json.dumps({"ok": False, "error": f"无法读取输入: {error}"}, ensure_ascii=False))
        return EXIT_INPUT
    input_sha = hashlib.sha256(raw_bytes).hexdigest()

    store = AlertStore(args.db) if args.db else None
    if store:
        existing = store.get_batch(input_sha)
        if existing and existing.get("report") and os.path.exists(existing["report"]):
            store.close()
            print(json.dumps({"ok": True, "idempotent": True, "report": existing["report"]}, ensure_ascii=False))
            return EXIT_OK

    if args.store:
        manifest = os.path.join(args.store, "manifest.jsonl")
        for entry in manifest_entries(manifest):
            if entry.get("input_sha256") == input_sha and entry.get("report") and os.path.exists(entry["report"]):
                print(json.dumps({"ok": True, "idempotent": True, "report": entry["report"], "metrics": entry.get("metrics")}, ensure_ascii=False))
                return EXIT_OK

    try:
        rows = read_input(args.input, args.format)
        maintenance = load_json(args.maintenance, [])
        config = load_json(args.config, {})
    except (OSError, ValueError, json.JSONDecodeError) as error:
        print(json.dumps({"ok": False, "error": f"输入不可用: {error}"}, ensure_ascii=False))
        return EXIT_INPUT

    if args.truth:
        try:
            truth = load_json(args.truth, {})
        except (OSError, json.JSONDecodeError) as error:
            print(json.dumps({"ok": False, "error": f"真值不可用: {error}"}, ensure_ascii=False))
            return EXIT_INPUT
        if not isinstance(truth, dict) or not truth:
            print(json.dumps({"ok": False, "error": "真值必须是非空对象"}, ensure_ascii=False))
            return EXIT_INPUT
        metrics = evaluate_labeled(rows, truth, maintenance_windows=maintenance, config=config)
        metrics.pop("records", None)
        if args.out:
            atomic_write(args.out, metrics)
        print(json.dumps({"ok": True, "mode": "evaluate", "metrics": metrics}, ensure_ascii=False))
        return EXIT_OK

    alerts, rejected = ingest(rows)
    report = build_report(alerts, maintenance, config)
    report["input"] = {"path": args.input, "sha256": input_sha, "rows": len(rows)}
    report["rejected"] = rejected

    if store:
        outcome = store.import_decisions(
            sha256=input_sha,
            alerts=alerts,
            records=report["records"],
            rejected=len(rejected),
            report=args.out,
        )
        store.close()
        if outcome["idempotent"]:
            print(json.dumps({"ok": True, "idempotent": True, "report": args.out}, ensure_ascii=False))
            return EXIT_OK

    if args.out:
        atomic_write(args.out, report)
    if args.store:
        append_manifest(
            os.path.join(args.store, "manifest.jsonl"),
            {"input_sha256": input_sha, "report": args.out, "metrics": report["metrics"], "rejected": len(rejected)},
        )

    summary = {"ok": True, "idempotent": False, "metrics": report["metrics"], "rejected": len(rejected)}
    if args.out:
        summary["report"] = args.out
    print(json.dumps(summary, ensure_ascii=False))
    return EXIT_OK


if __name__ == "__main__":
    sys.exit(main())
