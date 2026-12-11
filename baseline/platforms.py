"""平台识别：从 os-release 判定发行版家族、支持状态与 EOL 风险。"""

SUPPORTED_FAMILIES = {
    "ubuntu": "debian",
    "debian": "debian",
    "centos": "rhel",
}

# 已知停止维护的版本；命中时报告中必须显式提示，不得暗示仍有厂商安全更新。
EOL_VERSIONS = {
    "centos": {"7": "CentOS Linux 7 已于 2024-06-30 停止维护"},
}


def parse_os_release(text):
    """解析 os-release 的 KEY=VALUE 行，忽略注释与非法行。"""
    result = {}
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key:
            result[key] = value
    return result


def detect_platform(os_release_text, arch=None):
    fields = parse_os_release(os_release_text)
    distro = (fields.get("ID") or "").lower()
    version = (fields.get("VERSION_ID") or "").strip()
    major = version.split(".")[0] if version else ""
    family = SUPPORTED_FAMILIES.get(distro)
    supported = family is not None
    eol_notes = []
    if distro in EOL_VERSIONS and major in EOL_VERSIONS[distro]:
        eol_notes.append(EOL_VERSIONS[distro][major])
    return {
        "id": distro or "unknown",
        "version": version or "unknown",
        "major": major or "unknown",
        "family": family or "unknown",
        "arch": arch or fields.get("ARCH") or "unknown",
        "name": fields.get("PRETTY_NAME") or distro or "unknown",
        "supported": supported,
        "eol": bool(eol_notes),
        "eol_notes": eol_notes,
    }
