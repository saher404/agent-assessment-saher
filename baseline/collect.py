"""跨发行版基线采集（Stage 2）：只读命令 + 可注入执行器，输出规范化事实与覆盖状态。

设计约束：
- 只执行固定命令清单，不接受任意路径/命令；
- 命令失败、缺失或输出不可解析时，对应域标记 missing/error，规则得到 unknown 而不是 pass；
- 不采集环境变量、命令行明文、私钥内容或无关文件正文。
"""

import os

from baseline.hashes import hash_files
from baseline.platforms import detect_platform

SCHEMA_VERSION = 1
AGENT_VERSION = "0.4.0-stage2"

COMMANDS = {
    "os_release": ["cat", "/etc/os-release"],
    "arch": ["uname", "-m"],
    "sshd_effective": ["sshd", "-T"],
    "passwd": ["cat", "/etc/passwd"],
    "shadow_status": ["getent", "shadow", "-s", "shadow"],
    "cron_modes": ["stat", "-c", "%a %U %G %n", "/etc/cron.d", "/etc/cron.daily", "/etc/crontab"],
    "enabled_services": ["systemctl", "list-unit-files", "--type=service", "--state=enabled", "--no-legend"],
    "listeners": ["ss", "-lntu"],
    "disk_root": ["df", "-P", "/"],
    "auditd_active": ["systemctl", "is-active", "auditd"],
    "audit_log_dir": ["test", "-d", "/var/log/audit"],
    "journal_disk": ["journalctl", "--disk-usage"],
    "dpkg": ["dpkg-query", "-W", "-f=${Package} ${Version}\n"],
    "rpm": ["rpm", "-qa"],
    "sysctl": ["sysctl", "-n", "kernel.randomize_va_space", "net.ipv4.ip_forward", "fs.protected_hardlinks"],
    "ufw": ["ufw", "status"],
    "firewalld": ["firewall-cmd", "--state"],
    "file_modes": ["stat", "-c", "%a %U %G %n", "/etc/passwd", "/etc/shadow", "/etc/ssh/sshd_config", "/etc/sudoers"],
}

SUSPICIOUS_PREFIXES = ("/tmp/", "/var/tmp/", "/dev/shm/")


def _ok(result):
    return result.get("status") == "ok"


class Collector:
    def __init__(self, runner, host_id, agent_version=AGENT_VERSION, clock=None, process_reader=None, hash_reader=None):
        self.runner = runner
        self.host_id = host_id
        self.agent_version = agent_version
        self.clock = clock
        self.process_reader = process_reader or read_process_exes
        self.hash_reader = hash_reader or hash_files

    def _run(self, name):
        return self.runner(COMMANDS[name])

    def collect(self):
        results = {name: self._run(name) for name in COMMANDS}
        facts, coverage = {}, {}
        arch = (results["arch"].get("stdout") or "").strip() or None
        platform = detect_platform(results["os_release"].get("stdout") or "", arch=arch)
        facts["platform"] = platform
        coverage["platform"] = "ok" if _ok(results["os_release"]) else "missing"

        facts["ssh"] = parse_sshd(results["sshd_effective"])
        coverage["ssh"] = facts["ssh"]["status"]

        account = parse_accounts(results["passwd"], results["shadow_status"])
        facts["accounts"] = account
        coverage["accounts"] = account["status"]

        cron = parse_cron(results["cron_modes"])
        facts["cron"] = cron
        coverage["cron"] = cron["status"]

        services = parse_services(results["enabled_services"])
        facts["services"] = services
        coverage["services"] = services["status"]

        listeners = parse_listeners(results["listeners"])
        facts["listeners"] = listeners
        coverage["listeners"] = listeners["status"]

        disk = parse_disk(results["disk_root"])
        facts["disk"] = disk
        coverage["disk"] = disk["status"]

        audit = parse_audit(results["auditd_active"], results["audit_log_dir"], results["journal_disk"])
        facts["audit"] = audit
        coverage["audit"] = audit["status"]

        packages = parse_packages(results["dpkg"], results["rpm"], platform["family"])
        facts["packages"] = packages
        coverage["packages"] = packages["status"]

        kernel = parse_sysctl(results["sysctl"])
        facts["kernel"] = kernel
        coverage["kernel"] = kernel["status"]

        firewall = parse_firewall(results["ufw"], results["firewalld"], platform["family"])
        facts["firewall"] = firewall
        coverage["firewall"] = firewall["status"]

        files = parse_files(results["file_modes"])
        facts["files"] = files
        coverage["files"] = files["status"]

        processes = self.process_reader()
        facts["processes"] = processes
        coverage["processes"] = processes["status"]

        try:
            hashes = self.hash_reader()
            facts["file_hashes"] = {"status": "ok", "hashes": hashes}
        except OSError:
            facts["file_hashes"] = {"status": "missing", "hashes": {}}
        coverage["file_hashes"] = facts["file_hashes"]["status"]

        return {
            "schema_version": SCHEMA_VERSION,
            "host_id": self.host_id,
            "agent_version": self.agent_version,
            "collected_at": self.clock() if callable(self.clock) else None,
            "facts": facts,
            "coverage": coverage,
        }


def parse_sshd(result):
    if not _ok(result):
        return {"status": result.get("status", "missing"), "effective": {}}
    effective = {}
    for line in (result.get("stdout") or "").splitlines():
        line = line.strip()
        if not line or " " not in line:
            continue
        key, value = line.split(None, 1)
        effective[key.lower()] = value.strip()
    return {"status": "ok", "effective": effective}


def parse_accounts(passwd_result, shadow_result):
    if not _ok(passwd_result):
        return {"status": "missing", "uid0_accounts": [], "empty_password_accounts": []}
    uid0 = []
    for line in (passwd_result.get("stdout") or "").splitlines():
        parts = line.split(":")
        if len(parts) >= 3 and parts[2] == "0":
            uid0.append(parts[0])
    status = "ok"
    empty = []
    if _ok(shadow_result):
        for line in (shadow_result.get("stdout") or "").splitlines():
            parts = line.split(":")
            if len(parts) >= 2 and parts[1] == "":
                empty.append(parts[0])
    else:
        # 无权限读取 shadow 时不能把“无空口令”当成已确认。
        status = "partial"
    return {"status": status, "uid0_accounts": uid0, "empty_password_accounts": empty}


def parse_cron(result):
    if not _ok(result):
        return {"status": result.get("status", "missing"), "entries": [], "world_writable": []}
    entries = []
    world_writable = []
    for line in (result.get("stdout") or "").splitlines():
        parts = line.split()
        if len(parts) < 4:
            continue
        mode, owner, group, path = parts[0], parts[1], parts[2], " ".join(parts[3:])
        try:
            mode_value = int(mode, 8)
        except ValueError:
            continue
        entries.append({"path": path, "mode": mode, "owner": owner, "group": group})
        if mode_value & 0o002:
            world_writable.append(path)
    return {"status": "ok", "entries": entries, "world_writable": world_writable}


def parse_audit(active_result, dir_result, journal_result):
    state = (active_result.get("stdout") or "").strip().lower()
    if state in ("active", "activating"):
        active = True
    elif state in ("inactive", "failed"):
        active = False
    else:
        active = None
    if dir_result.get("status") == "ok":
        log_dir = True
    elif dir_result.get("status") == "error":
        log_dir = False
    else:
        log_dir = None
    journal = (journal_result.get("stdout") or "").strip() or None
    return {
        "status": "ok" if active is not None else "missing",
        "active": active,
        "log_dir": log_dir,
        "journal_disk": journal,
    }


def parse_services(result):
    if not _ok(result):
        return {"status": result.get("status", "missing"), "enabled": []}
    enabled = []
    for line in (result.get("stdout") or "").splitlines():
        parts = line.split()
        if parts:
            enabled.append(parts[0])
    return {"status": "ok", "enabled": enabled}


def parse_listeners(result):
    if not _ok(result):
        return {"status": result.get("status", "missing"), "non_loopback": []}
    non_loopback = []
    for line in (result.get("stdout") or "").splitlines()[1:]:
        parts = line.split()
        if len(parts) < 5:
            continue
        local = parts[4]
        address = local.rsplit(":", 1)[0] if ":" in local else local
        if address in ("127.0.0.1", "::1", "[::1]"):
            continue
        non_loopback.append({"proto": parts[0], "local": local, "address": address})
    return {"status": "ok", "non_loopback": non_loopback}


def parse_disk(result):
    if not _ok(result):
        return {"status": result.get("status", "missing"), "root_use_percent": None}
    lines = [line for line in (result.get("stdout") or "").splitlines() if line.strip()]
    if len(lines) < 2:
        return {"status": "error", "root_use_percent": None}
    parts = lines[-1].split()
    if len(parts) < 5:
        return {"status": "error", "root_use_percent": None}
    try:
        percent = int(parts[4].rstrip("%"))
    except ValueError:
        return {"status": "error", "root_use_percent": None}
    return {"status": "ok", "root_use_percent": percent}


def parse_packages(dpkg_result, rpm_result, family):
    if family == "debian":
        if _ok(dpkg_result):
            count = len([line for line in (dpkg_result.get("stdout") or "").splitlines() if line.strip()])
            return {"status": "ok", "manager": "dpkg", "count": count}
        return {"status": dpkg_result.get("status", "missing"), "manager": "dpkg", "count": 0}
    if family == "rhel":
        if _ok(rpm_result):
            count = len([line for line in (rpm_result.get("stdout") or "").splitlines() if line.strip()])
            return {"status": "ok", "manager": "rpm", "count": count}
        return {"status": rpm_result.get("status", "missing"), "manager": "rpm", "count": 0}
    return {"status": "unknown", "manager": "unknown", "count": 0}


def parse_sysctl(result):
    if not _ok(result):
        return {"status": result.get("status", "missing"), "randomize_va_space": None, "ip_forward": None, "protected_hardlinks": None}
    lines = [line.strip() for line in (result.get("stdout") or "").splitlines() if line.strip()]
    if len(lines) < 3:
        return {"status": "error", "randomize_va_space": None, "ip_forward": None, "protected_hardlinks": None}
    try:
        return {
            "status": "ok",
            "randomize_va_space": int(lines[0]),
            "ip_forward": int(lines[1]) == 1,
            "protected_hardlinks": int(lines[2]) == 1,
        }
    except ValueError:
        return {"status": "error", "randomize_va_space": None, "ip_forward": None, "protected_hardlinks": None}


def parse_firewall(ufw_result, firewalld_result, family):
    if family == "debian":
        result, manager = ufw_result, "ufw"
    elif family == "rhel":
        result, manager = firewalld_result, "firewalld"
    else:
        return {"status": "unknown", "manager": "unknown", "active": None}
    text = ((result.get("stdout") or "") + " " + (result.get("stderr") or "")).strip().lower()
    if not _ok(result):
        # firewalld 未运行时 firewall-cmd --state 将 "not running" 写到 stderr 并返回 252；
        # 这是可观察的真实状态（未启用），不是采集失败。
        if manager == "firewalld" and "not running" in text:
            return {"status": "ok", "manager": manager, "active": False}
        return {"status": result.get("status", "missing"), "manager": manager, "active": None}
    text = (result.get("stdout") or "").strip().lower()
    if manager == "ufw":
        active = "status: active" in text
    else:
        active = text == "running"
    return {"status": "ok", "manager": manager, "active": active}


def parse_files(result):
    if not _ok(result):
        return {"status": result.get("status", "missing"), "entries": [], "world_writable": []}
    entries = []
    world_writable = []
    for line in (result.get("stdout") or "").splitlines():
        parts = line.split()
        if len(parts) < 4:
            continue
        mode, owner, group, file_path = parts[0], parts[1], parts[2], " ".join(parts[3:])
        try:
            mode_value = int(mode, 8)
        except ValueError:
            continue
        entries.append({"path": file_path, "mode": mode, "owner": owner, "group": group})
        if mode_value & 0o002:
            world_writable.append(file_path)
    return {"status": "ok", "entries": entries, "world_writable": world_writable}


def _classify_exe(target):
    if target.endswith(" (deleted)"):
        return "deleted_executable"
    if any(target.startswith(prefix) for prefix in SUSPICIOUS_PREFIXES):
        return "temporary_directory_executable"
    return None


def read_process_exes(proc_root="/proc", readlink=os.readlink):
    """只读扫描 /proc/<pid>/exe；只记录可疑分类与 PID，不保存完整路径或命令行。"""
    try:
        entries = os.listdir(proc_root)
    except OSError:
        return {"status": "missing", "scanned": 0, "suspicious": []}
    scanned = 0
    suspicious = []
    for name in entries:
        if not name.isdigit():
            continue
        try:
            target = readlink(os.path.join(proc_root, name, "exe"))
        except OSError:
            continue
        scanned += 1
        kind = _classify_exe(target)
        if kind:
            suspicious.append({"pid": int(name), "kind": kind})
    suspicious.sort(key=lambda item: item["pid"])
    return {"status": "ok", "scanned": scanned, "suspicious": suspicious}
