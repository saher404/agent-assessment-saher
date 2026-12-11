"""关键文件哈希与漂移（Stage 2）：只保存 SHA-256，不保存文件内容。

用途：发现关键配置文件的非预期变更；参考基线由操作者首次生成并受控保存。
"""

import hashlib
import json
import os
import tempfile

DEFAULT_PATHS = (
    "/etc/passwd",
    "/etc/shadow",
    "/etc/group",
    "/etc/ssh/sshd_config",
    "/etc/sudoers",
    "/etc/crontab",
)


def _read(path):
    with open(path, "rb") as handle:
        return handle.read()


def hash_files(paths=DEFAULT_PATHS, read=_read):
    hashes = {}
    for path in paths:
        try:
            data = read(path)
        except OSError:
            hashes[path] = None
            continue
        hashes[path] = hashlib.sha256(data).hexdigest()
    return hashes


def diff_hashes(reference, current):
    changed, missing = [], []
    for path, digest in reference.items():
        if path not in current:
            missing.append(path)
        elif current[path] != digest:
            changed.append(path)
    added = [path for path in current if path not in reference]
    return {"changed": sorted(changed), "missing": sorted(missing), "added": sorted(added)}


def load_reference(path):
    with open(path, "r", encoding="utf-8") as handle:
        document = json.load(handle)
    if not isinstance(document, dict) or not all(isinstance(v, (str, type(None))) for v in document.values()):
        raise ValueError("参考基线格式不合法")
    return document


def save_reference(path, hashes):
    directory = os.path.dirname(os.path.abspath(path))
    os.makedirs(directory, exist_ok=True)
    handle = tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=directory, delete=False)
    try:
        json.dump(hashes, handle, ensure_ascii=False, indent=2, sort_keys=True)
        handle.write("\n")
        handle.flush()
        os.fsync(handle.fileno())
        handle.close()
        os.replace(handle.name, path)
    finally:
        if not handle.closed:
            handle.close()
