"""基线规则（Stage 2）：对规范化事实做确定性判定。

规则只读取采集事实，不做 IO；事实缺失时返回 unknown，平台不适用时返回 not_applicable。
每条规则带 ID、标题、严重性、适用平台家族与证据字段，便于报告追溯。
"""

RULES_VERSION = "baseline-rules-v1"

INSECURE_SERVICES = {"telnet.socket", "vsftpd.service", "rsh.socket", "rlogin.socket"}

DISK_WARN_PERCENT = 90


def _finding(rule, status, detail, evidence=None):
    return {
        "rule_id": rule["id"],
        "title": rule["title"],
        "status": status,
        "severity": rule["severity"],
        "detail": detail,
        "evidence": evidence or {},
    }


def _platform_supported(facts):
    platform = facts.get("platform") or {}
    if not platform or platform.get("id") in (None, "unknown"):
        return _finding(RULE_PLATFORM, "unknown", "无法识别发行版", {"field": "facts.platform"})
    if not platform.get("supported"):
        return _finding(RULE_PLATFORM, "fail", f"不支持的发行版 {platform.get('id')} {platform.get('version')}", {"field": "facts.platform"})
    if platform.get("eol"):
        return _finding(RULE_PLATFORM, "fail", "；".join(platform.get("eol_notes") or ["已停止维护"]), {"field": "facts.platform"})
    return _finding(RULE_PLATFORM, "pass", f"{platform.get('id')} {platform.get('version')} 在支持范围", {"field": "facts.platform"})


def _ssh(facts, key, rule, bad_value="yes", good_values=("no",)):
    ssh = facts.get("ssh") or {}
    if ssh.get("status") != "ok":
        return _finding(rule, "unknown", "sshd 生效配置不可用", {"field": "facts.ssh.status"})
    value = (ssh.get("effective") or {}).get(key)
    if value is None:
        return _finding(rule, "unknown", f"未取得 {key}", {"field": f"facts.ssh.effective.{key}"})
    normalized = value.strip().lower()
    if normalized in good_values:
        return _finding(rule, "pass", f"{key}={value}", {"field": f"facts.ssh.effective.{key}"})
    if normalized == bad_value:
        return _finding(rule, "fail", f"{key}={value} 不符合最小暴露要求", {"field": f"facts.ssh.effective.{key}"})
    return _finding(rule, "unknown", f"{key}={value} 需人工确认", {"field": f"facts.ssh.effective.{key}"})


RULE_PLATFORM = {
    "id": "OS-001",
    "title": "操作系统在支持范围内",
    "severity": "high",
    "families": ["debian", "rhel"],
}
RULE_SSH_ROOT = {
    "id": "SSH-001",
    "title": "禁止 root 直接登录",
    "severity": "high",
    "families": ["debian", "rhel"],
}
RULE_SSH_PASSWORD = {
    "id": "SSH-002",
    "title": "关闭 SSH 口令认证",
    "severity": "medium",
    "families": ["debian", "rhel"],
}
RULE_EMPTY_PASSWORD = {
    "id": "AUTH-001",
    "title": "不存在空口令账户",
    "severity": "high",
    "families": ["debian", "rhel"],
}
RULE_UID0 = {
    "id": "AUTH-002",
    "title": "UID 0 账户只有 root",
    "severity": "high",
    "families": ["debian", "rhel"],
}
RULE_CRON = {
    "id": "CRON-001",
    "title": "定时任务目录不可全局写",
    "severity": "medium",
    "families": ["debian", "rhel"],
}
RULE_SERVICES = {
    "id": "SVC-001",
    "title": "未启用明文远程管理服务",
    "severity": "high",
    "families": ["debian", "rhel"],
}
RULE_ASLR = {
    "id": "KRN-001",
    "title": "内核地址空间随机化启用",
    "severity": "medium",
    "families": ["debian", "rhel"],
}
RULE_IP_FORWARD = {
    "id": "KRN-002",
    "title": "未开启 IPv4 转发",
    "severity": "low",
    "families": ["debian", "rhel"],
}
RULE_FIREWALL = {
    "id": "FW-001",
    "title": "主机防火墙已启用",
    "severity": "high",
    "families": ["debian", "rhel"],
}
RULE_FILE_HASH = {
    "id": "FILE-002",
    "title": "关键文件哈希与参考基线一致",
    "severity": "high",
    "families": ["debian", "rhel"],
}
RULE_PROCESS = {
    "id": "PROC-001",
    "title": "无可疑可执行文件路径的进程",
    "severity": "high",
    "families": ["debian", "rhel"],
}
RULE_FILE_PERMS = {
    "id": "FILE-001",
    "title": "敏感系统文件不可全局写",
    "severity": "high",
    "families": ["debian", "rhel"],
}
RULE_DISK = {
    "id": "RES-001",
    "title": "根分区容量未接近耗尽",
    "severity": "medium",
    "families": ["debian", "rhel"],
}


RULE_AUDIT = {
    "id": "LOG-001",
    "title": "审计子系统（auditd）已启用",
    "severity": "high",
    "families": ["debian", "rhel"],
}


def _audit(facts):
    audit = facts.get("audit") or {}
    if audit.get("status") != "ok":
        return _finding(RULE_AUDIT, "unknown", "审计状态不可用", {"field": "facts.audit.status"})
    if audit.get("active") is True:
        detail = "auditd active，日志目录" + ("存在" if audit.get("log_dir") else "缺失")
        return _finding(RULE_AUDIT, "pass", detail, {"field": "facts.audit.active"})
    if audit.get("active") is False:
        return _finding(RULE_AUDIT, "fail", "auditd 未启用", {"field": "facts.audit.active"})
    return _finding(RULE_AUDIT, "unknown", "未识别 auditd 状态", {"field": "facts.audit.active"})


def _empty_password(facts):
    accounts = facts.get("accounts") or {}
    if accounts.get("status") == "missing":
        return _finding(RULE_EMPTY_PASSWORD, "unknown", "账户信息不可用", {"field": "facts.accounts.status"})
    if accounts.get("status") == "partial":
        return _finding(RULE_EMPTY_PASSWORD, "unknown", "shadow 不可读，无法确认空口令", {"field": "facts.accounts.status"})
    empty = accounts.get("empty_password_accounts") or []
    if empty:
        return _finding(RULE_EMPTY_PASSWORD, "fail", f"存在空口令账户: {', '.join(empty)}", {"field": "facts.accounts.empty_password_accounts"})
    return _finding(RULE_EMPTY_PASSWORD, "pass", "未观察到空口令账户", {"field": "facts.accounts.empty_password_accounts"})


def _uid0(facts):
    accounts = facts.get("accounts") or {}
    if accounts.get("status") == "missing":
        return _finding(RULE_UID0, "unknown", "账户信息不可用", {"field": "facts.accounts.status"})
    uid0 = accounts.get("uid0_accounts") or []
    extra = [name for name in uid0 if name != "root"]
    if extra:
        return _finding(RULE_UID0, "fail", f"额外 UID 0 账户: {', '.join(extra)}", {"field": "facts.accounts.uid0_accounts"})
    return _finding(RULE_UID0, "pass", "仅 root 为 UID 0" if "root" in uid0 else "未观察到 UID 0 账户", {"field": "facts.accounts.uid0_accounts"})


def _cron(facts):
    cron = facts.get("cron") or {}
    if cron.get("status") != "ok":
        return _finding(RULE_CRON, "unknown", "定时任务目录不可读", {"field": "facts.cron.status"})
    writable = cron.get("world_writable") or []
    if writable:
        return _finding(RULE_CRON, "fail", f"全局可写: {', '.join(writable)}", {"field": "facts.cron.world_writable"})
    return _finding(RULE_CRON, "pass", "定时任务目录权限正常", {"field": "facts.cron.entries"})


def _services(facts):
    services = facts.get("services") or {}
    if services.get("status") != "ok":
        return _finding(RULE_SERVICES, "unknown", "服务清单不可用", {"field": "facts.services.status"})
    enabled = set(services.get("enabled") or [])
    bad = sorted(enabled & INSECURE_SERVICES)
    if bad:
        return _finding(RULE_SERVICES, "fail", f"已启用不安全服务: {', '.join(bad)}", {"field": "facts.services.enabled"})
    return _finding(RULE_SERVICES, "pass", "未启用已知不安全服务", {"field": "facts.services.enabled"})


def _disk(facts):
    disk = facts.get("disk") or {}
    if disk.get("status") != "ok" or disk.get("root_use_percent") is None:
        return _finding(RULE_DISK, "unknown", "根分区容量不可用", {"field": "facts.disk.status"})
    percent = disk["root_use_percent"]
    if percent >= DISK_WARN_PERCENT:
        return _finding(RULE_DISK, "fail", f"根分区使用率 {percent}%", {"field": "facts.disk.root_use_percent"})
    return _finding(RULE_DISK, "pass", f"根分区使用率 {percent}%", {"field": "facts.disk.root_use_percent"})


def _kernel(facts):
    kernel = facts.get("kernel") or {}
    if kernel.get("status") != "ok":
        return _finding(RULE_ASLR, "unknown", "内核参数不可用", {"field": "facts.kernel.status"})
    value = kernel.get("randomize_va_space")
    if value is None:
        return _finding(RULE_ASLR, "unknown", "未取得 randomize_va_space", {"field": "facts.kernel.randomize_va_space"})
    if value >= 2:
        return _finding(RULE_ASLR, "pass", f"randomize_va_space={value}", {"field": "facts.kernel.randomize_va_space"})
    return _finding(RULE_ASLR, "fail", f"randomize_va_space={value}（应为 2）", {"field": "facts.kernel.randomize_va_space"})


def _ip_forward(facts):
    kernel = facts.get("kernel") or {}
    if kernel.get("status") != "ok" or kernel.get("ip_forward") is None:
        return _finding(RULE_IP_FORWARD, "unknown", "net.ipv4.ip_forward 不可用", {"field": "facts.kernel.ip_forward"})
    if kernel["ip_forward"]:
        return _finding(RULE_IP_FORWARD, "fail", "net.ipv4.ip_forward=1（非路由器主机应关闭）", {"field": "facts.kernel.ip_forward"})
    return _finding(RULE_IP_FORWARD, "pass", "net.ipv4.ip_forward=0", {"field": "facts.kernel.ip_forward"})


def _firewall(facts):
    firewall = facts.get("firewall") or {}
    if firewall.get("status") != "ok" or firewall.get("active") is None:
        return _finding(RULE_FIREWALL, "unknown", f"防火墙状态不可用（{firewall.get('manager')}）", {"field": "facts.firewall.status"})
    if firewall["active"]:
        return _finding(RULE_FIREWALL, "pass", f"{firewall.get('manager')} 已启用", {"field": "facts.firewall.active"})
    return _finding(RULE_FIREWALL, "fail", f"{firewall.get('manager')} 未启用", {"field": "facts.firewall.active"})


def _file_perms(facts):
    files = facts.get("files") or {}
    if files.get("status") != "ok":
        return _finding(RULE_FILE_PERMS, "unknown", "敏感文件权限不可读", {"field": "facts.files.status"})
    writable = files.get("world_writable") or []
    if writable:
        return _finding(RULE_FILE_PERMS, "fail", f"全局可写: {', '.join(writable)}", {"field": "facts.files.world_writable"})
    return _finding(RULE_FILE_PERMS, "pass", "敏感文件权限正常", {"field": "facts.files.entries"})


def _processes(facts):
    processes = facts.get("processes") or {}
    if processes.get("status") != "ok":
        return _finding(RULE_PROCESS, "unknown", "进程可执行路径不可读", {"field": "facts.processes.status"})
    suspicious = processes.get("suspicious") or []
    if suspicious:
        summary = ", ".join(f"pid {item['pid']} {item['kind']}" for item in suspicious[:10])
        return _finding(RULE_PROCESS, "fail", f"可疑可执行路径: {summary}", {"field": "facts.processes.suspicious"})
    return _finding(RULE_PROCESS, "pass", f"扫描 {processes.get('scanned', 0)} 个进程，未发现可疑可执行路径", {"field": "facts.processes.scanned"})


def _file_hashes(facts, reference):
    hashes = facts.get("file_hashes") or {}
    if hashes.get("status") != "ok":
        return _finding(RULE_FILE_HASH, "unknown", "关键文件哈希不可用", {"field": "facts.file_hashes.status"})
    if not reference:
        return _finding(RULE_FILE_HASH, "unknown", "尚无参考基线，需先生成", {"field": "facts.file_hashes.hashes"})
    from baseline.hashes import diff_hashes

    diff = diff_hashes(reference, hashes.get("hashes") or {})
    if diff["changed"] or diff["missing"]:
        detail = f"变化 {len(diff['changed'])}、缺失 {len(diff['missing'])}"
        return _finding(RULE_FILE_HASH, "fail", detail, {"field": "facts.file_hashes.hashes", "diff": diff})
    return _finding(RULE_FILE_HASH, "pass", "关键文件哈希与参考一致", {"field": "facts.file_hashes.hashes"})


EVALUATORS = {
    "OS-001": _platform_supported,
    "SSH-001": lambda facts: _ssh(facts, "permitrootlogin", RULE_SSH_ROOT, bad_value="yes", good_values=("no", "prohibit-password")),
    "SSH-002": lambda facts: _ssh(facts, "passwordauthentication", RULE_SSH_PASSWORD, bad_value="yes", good_values=("no",)),
    "AUTH-001": _empty_password,
    "AUTH-002": _uid0,
    "CRON-001": _cron,
    "SVC-001": _services,
    "RES-001": _disk,
    "KRN-001": _kernel,
    "KRN-002": _ip_forward,
    "FW-001": _firewall,
    "FILE-001": _file_perms,
    "PROC-001": _processes,
    "FILE-002": lambda facts: _file_hashes(facts, None),
    "LOG-001": _audit,
}

RULES = [
    RULE_PLATFORM,
    RULE_SSH_ROOT,
    RULE_SSH_PASSWORD,
    RULE_EMPTY_PASSWORD,
    RULE_UID0,
    RULE_CRON,
    RULE_SERVICES,
    RULE_DISK,
    RULE_ASLR,
    RULE_IP_FORWARD,
    RULE_FIREWALL,
    RULE_FILE_PERMS,
    RULE_PROCESS,
    RULE_FILE_HASH,
    RULE_AUDIT,
]


def evaluate(evidence, profile=None, now=None, hash_reference=None):
    facts = evidence.get("facts") or {}
    family = (facts.get("platform") or {}).get("family", "unknown")
    findings = []
    for rule in RULES:
        if family != "unknown" and family not in rule["families"]:
            findings.append(_finding(rule, "not_applicable", f"不适用于 {family}", {"field": "facts.platform.family"}))
            continue
        if rule["id"] == "FILE-002":
            findings.append(_file_hashes(facts, hash_reference))
        else:
            findings.append(EVALUATORS[rule["id"]](facts))
    exception_notes = {"applied": [], "expired": [], "notes": []}
    if profile:
        from baseline.exceptions import apply_exceptions

        findings, exception_notes = apply_exceptions(findings, profile, now=now)
    from baseline.rule_meta import RULE_META

    for finding in findings:
        meta = RULE_META.get(finding.get("rule_id"), {})
        finding.setdefault("observed", finding.get("detail"))
        for key in ("check", "expected", "risk", "remediation", "validation"):
            if key in meta and not finding.get(key):
                finding[key] = meta[key]
    counts = {}
    for finding in findings:
        counts[finding["status"]] = counts.get(finding["status"], 0) + 1
    return {
        "schema_version": 1,
        "rules_version": RULES_VERSION,
        "host_id": evidence.get("host_id"),
        "platform": facts.get("platform"),
        "coverage": evidence.get("coverage"),
        "findings": findings,
        "counts": counts,
        "exceptions": exception_notes,
        "eol": bool((facts.get("platform") or {}).get("eol")),
    }
