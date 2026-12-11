"""控制面备份工具（Stage 5 运维）：SQLite 在线备份 + 令牌/PKI 复制 + 完整性清单。

用法：
  python3 tools/backup_control_plane.py \
    --db /root/control-plane/data/control.db \
    --out /root/control-plane/backups \
    --pki /root/control-plane/pki \
    --tokens /root/control-plane/tokens.json \
    --keep 7

输出目录权限 0700；控制台数据库用 sqlite3 备份 API（WAL 下也安全），
复制后对副本执行 integrity_check；清单元数据不含密钥内容。
"""

import argparse
import hashlib
import json
import os
import shutil
import sqlite3
import sys
from datetime import datetime, timezone

EXIT_OK = 0
EXIT_INPUT = 2
EXIT_FAILED = 1

OPTIONAL_COPIES = [
    ("pki/ca/ca.pem", "pki"),
    ("pki/server/server.pem", "pki"),
    ("pki/server/server.key", "pki"),
    ("tokens.json", "tokens"),
]


def sha256_file(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(65536), b""):
            digest.update(chunk)
    return digest.hexdigest()


def backup_database(db_path, target):
    source = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    try:
        destination = sqlite3.connect(target)
        try:
            source.backup(destination)
            check = destination.execute("PRAGMA integrity_check").fetchone()
        finally:
            destination.close()
    finally:
        source.close()
    if not check or check[0] != "ok":
        raise RuntimeError(f"备份完整性检查失败: {check}")
    return "ok"


def copy_file(source, target):
    shutil.copy2(source, target)
    os.chmod(target, 0o600)
    return sha256_file(target)


def prune(out_dir, keep):
    entries = []
    for name in os.listdir(out_dir):
        full = os.path.join(out_dir, name)
        if os.path.isdir(full) and name.startswith("control-plane-"):
            entries.append((os.path.getmtime(full), full))
    entries.sort(reverse=True)
    removed = []
    for _, full in entries[keep:]:
        shutil.rmtree(full, ignore_errors=True)
        removed.append(os.path.basename(full))
    return removed


def run_backup(db_path, out_dir, pki_dir=None, tokens_path=None, keep=7, now=None):
    if not os.path.isfile(db_path):
        raise FileNotFoundError(f"数据库不存在: {db_path}")
    stamp = (now or datetime.now(timezone.utc)).strftime("%Y%m%dT%H%M%SZ")
    target_dir = os.path.join(out_dir, f"control-plane-{stamp}")
    os.makedirs(target_dir, mode=0o700, exist_ok=False)
    os.chmod(target_dir, 0o700)

    files = {}
    db_target = os.path.join(target_dir, "control.db")
    files["control.db"] = {"sha256": None, "bytes": os.path.getsize(db_path), "kind": "sqlite"}
    integrity = backup_database(db_path, db_target)
    os.chmod(db_target, 0o600)
    files["control.db"]["sha256"] = sha256_file(db_target)
    files["control.db"]["bytes"] = os.path.getsize(db_target)

    for relative, kind in OPTIONAL_COPIES:
        if kind == "pki":
            if not pki_dir:
                continue
            source = os.path.join(pki_dir, relative[len("pki/"):])
            target_name = os.path.basename(source)
        else:
            if not tokens_path or not os.path.isfile(tokens_path):
                continue
            source = tokens_path
            target_name = "tokens.json"
        if not os.path.isfile(source):
            continue
        target = os.path.join(target_dir, target_name)
        files[target_name] = {"sha256": copy_file(source, target), "bytes": os.path.getsize(target), "kind": kind}

    manifest = {
        "created_at": (now or datetime.now(timezone.utc)).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source_db": os.path.abspath(db_path),
        "integrity": integrity,
        "files": files,
    }
    manifest_path = os.path.join(target_dir, "manifest.json")
    with open(manifest_path, "w", encoding="utf-8") as handle:
        json.dump(manifest, handle, ensure_ascii=False, indent=2, sort_keys=True)
        handle.write("\n")
    os.chmod(manifest_path, 0o600)

    removed = prune(out_dir, keep) if keep > 0 else []
    return {"ok": True, "backup": target_dir, "manifest": manifest_path, "pruned": removed}


def main(argv=None):
    parser = argparse.ArgumentParser(description="控制面备份")
    parser.add_argument("--db", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--pki", default=None)
    parser.add_argument("--tokens", default=None)
    parser.add_argument("--keep", type=int, default=7)
    args = parser.parse_args(argv)

    try:
        result = run_backup(args.db, args.out, pki_dir=args.pki, tokens_path=args.tokens, keep=args.keep)
    except (FileNotFoundError, OSError, RuntimeError) as error:
        print(json.dumps({"ok": False, "error": str(error)}, ensure_ascii=False))
        return EXIT_INPUT if isinstance(error, FileNotFoundError) else EXIT_FAILED
    print(json.dumps(result, ensure_ascii=False))
    return EXIT_OK


if __name__ == "__main__":
    sys.exit(main())
