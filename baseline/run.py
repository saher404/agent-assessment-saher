"""基线采集 CLI（Stage 2）：在本机只读采集并输出证据与判定摘要。

用法：
  python -m baseline.run --host-id devbox --out /tmp/devbox-evidence.json
  python -m baseline.run --host-id devbox --print-summary

约定：完整证据只写到 --out（受控主机），终端只打印平台、覆盖与规则计数，不含原始字段。
"""

import argparse
import json
import os
import sys
import tempfile

from baseline.collect import Collector
from baseline.exceptions import ProfileError, load_profiles, profile_for
from baseline.hashes import hash_files, load_reference, save_reference
from baseline.rules import RULES, evaluate
from baseline.runner import RunnerError, subprocess_runner

EXIT_OK = 0
EXIT_INPUT = 2
EXIT_INTEGRITY = 4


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


def main(argv=None):
    parser = argparse.ArgumentParser(description="本机只读基线采集与判定")
    parser.add_argument("--host-id", required=True)
    parser.add_argument("--out", default=None, help="完整证据输出（受控主机）")
    parser.add_argument("--print-summary", action="store_true")
    parser.add_argument("--profile-file", default=None, help="主机角色/例外 JSON（host_id -> profile）")
    parser.add_argument("--hash-reference", default=None, help="关键文件参考哈希 JSON；不存在时创建")
    args = parser.parse_args(argv)

    try:
        evidence = Collector(
            subprocess_runner, host_id=args.host_id, clock=None, hash_reader=hash_files
        ).collect()
    except RunnerError as error:
        print(json.dumps({"ok": False, "error": str(error)}, ensure_ascii=False))
        return EXIT_INPUT

    profile = None
    if args.profile_file:
        try:
            profiles = load_profiles(args.profile_file)
            profile = profile_for(profiles, args.host_id, {rule["id"] for rule in RULES})
        except (OSError, ProfileError) as error:
            print(json.dumps({"ok": False, "error": f"profile 不可用: {error}"}, ensure_ascii=False))
            return EXIT_INPUT
    hash_reference = None
    if args.hash_reference:
        try:
            if os.path.exists(args.hash_reference):
                hash_reference = load_reference(args.hash_reference)
            else:
                save_reference(args.hash_reference, evidence["facts"]["file_hashes"]["hashes"])
                evidence["facts"]["file_hashes"]["reference_created"] = True
        except (OSError, ValueError) as error:
            print(json.dumps({"ok": False, "error": f"哈希参考不可用: {error}"}, ensure_ascii=False))
            return EXIT_INPUT
    report = evaluate(evidence, profile=profile, hash_reference=hash_reference)
    if args.out:
        atomic_write(args.out, {"evidence": evidence, "report": report})

    summary = {
        "ok": True,
        "host_id": args.host_id,
        "platform": {
            "id": (report.get("platform") or {}).get("id"),
            "version": (report.get("platform") or {}).get("version"),
            "family": (report.get("platform") or {}).get("family"),
            "eol": report.get("eol"),
        },
        "coverage": evidence["coverage"],
        "counts": report["counts"],
        "exceptions": report.get("exceptions"),
        "hash_reference": args.hash_reference,
        "findings": [{"rule_id": item["rule_id"], "status": item["status"]} for item in report["findings"]],
    }
    if args.print_summary or not args.out:
        print(json.dumps(summary, ensure_ascii=False))
    return EXIT_OK


if __name__ == "__main__":
    sys.exit(main())
