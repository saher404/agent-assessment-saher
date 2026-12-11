"""主机应急证据来源与解析（IR-T1）。

来源：journald、/var/log/auth.log、维护授权记录（操作者提供的 JSON）。
所有解析结果只是「结构化白名单字段」；完整 IP 变代号，命令行只保留命令类，无关账户被丢弃。
"""

import hashlib
import ipaddress
import json
import os
import re
import subprocess
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

UTC_FORMAT = "%Y-%m-%dT%H:%M:%SZ"
GROUPS = ("auth", "activity", "maintenance")
GROUP_SOURCES = {
    "auth": ("journal", "auth_log"),
    "activity": ("journal", "auth_log"),
    "maintenance": ("maintenance",),
}

SSHD_RE = re.compile(r"(Accepted|Failed)\s+(\S+)\s+for\s+(\S*)\s+from\s+(\S+)\s+port\s+(\d+)")
INVALID_USER_RE = re.compile(r"Invalid user\s+(\S*)\s+from\s+(\S+)\s+port\s+(\d+)")
CLOSED_USER_RE = re.compile(r"Connection closed by (?:invalid|authenticating) user\s+(\S*)\s+(\S+)\s+port\s+(\d+)")
SESSION_RE = re.compile(r"session\s+(opened|closed)\s+for\s+user\s+(\S+)")
SUDO_RE = re.compile(r"COMMAND=(.+)$")
SUDO_USER_RE = re.compile(r"sudo:\s+(\S+)\s*:")
SUDO_SUBJECT_RE = re.compile(r"^(\S+)\s*:")
LOGIND_RE = re.compile(r"New session (\d+) of user (\S+)\.")
SUDO_FAIL_RE = re.compile(r"sudo:\s+pam_unix\(sudo:auth\):\s+authentication failure")

AUTH_LOG_LINE_RE = re.compile(
    r"^(?P<month>[A-Z][a-z]{2})\s+(?P<day>\d{1,2})\s+(?P<time>\d{2}:\d{2}:\d{2})\s+\S+\s+"
    r"(?P<program>[^:\[]+)(?:\[(?P<pid>\d+)\])?:\s*(?P<message>.*)$"
)
RFC3339_LINE_RE = re.compile(
    r"^(?P<ts>\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))\s+\S+\s+"
    r"(?P<program>[^:\[]+)(?:\[(?P<pid>\d+)\])?:\s*(?P<message>.*)$"
)
MONTHS = {name: index for index, name in enumerate(
    ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"], start=1
)}


def parse_utc(text: str) -> datetime:
    return datetime.strptime(text, UTC_FORMAT).replace(tzinfo=timezone.utc)


def format_utc(moment: datetime) -> str:
    return moment.astimezone(timezone.utc).strftime(UTC_FORMAT)


def sha8(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:8]


def redact_ip(address: str) -> str:
    return f"src-{sha8(address)}"


def source_scope(address: str) -> str:
    """来源范围：只保留枚举，不保留原始地址。"""
    try:
        parsed = ipaddress.ip_address(address.split("%", 1)[0])
    except ValueError:
        return "unknown"
    if parsed.is_loopback:
        return "loopback"
    # 显式列私网/链路本地，避免把 TEST-NET 等文档网段误判为私网。
    private_networks = (
        ipaddress.ip_network("10.0.0.0/8"),
        ipaddress.ip_network("172.16.0.0/12"),
        ipaddress.ip_network("192.168.0.0/16"),
        ipaddress.ip_network("169.254.0.0/16"),
        ipaddress.ip_network("100.64.0.0/10"),
        ipaddress.ip_network("fc00::/7"),
        ipaddress.ip_network("fe80::/10"),
    )
    if any(parsed in network for network in private_networks if network.version == parsed.version):
        return "private"
    return "public"


def normalize_account(value: Optional[str]) -> Optional[str]:
    if not value:
        return None
    return value.split("(", 1)[0]


def sudo_account_of(message: str) -> Optional[str]:
    match = SUDO_USER_RE.search(message) or SUDO_SUBJECT_RE.match(message.strip())
    return normalize_account(match.group(1) if match else None)


def command_class(command: str) -> str:
    first = command.strip().split()[0] if command.strip() else ""
    first = first.strip("\"'")
    base = os.path.basename(first)
    return base if base else "unknown"


def _event(
    *,
    host_id: str,
    observed_at: str,
    source: str,
    group: str,
    event_type: str,
    result: str,
    account: Optional[str] = None,
    session: Optional[str] = None,
    audit_session: Optional[str] = None,
    source_ref: Optional[str] = None,
    scope: Optional[str] = None,
    command: Optional[str] = None,
) -> Dict[str, Any]:
    return {
        "host_id": host_id,
        "observed_at": observed_at,
        "source": source,
        "sources": [source],
        "group": group,
        "event_type": event_type,
        "result": result,
        "account_ref": account,
        "session_ref": session,
        "audit_session_ref": audit_session,
        "source_ref": source_ref,
        "source_scope": scope,
        "command_class": command,
    }


def parse_journal_record(record: Dict[str, Any], host_id: str) -> List[Dict[str, Any]]:
    message = str(record.get("MESSAGE") or "")
    if isinstance(record.get("observed_at"), str):
        observed = parse_utc(record["observed_at"])
    else:
        try:
            observed = datetime.fromtimestamp(int(record["__REALTIME_TIMESTAMP"]) / 1_000_000, tz=timezone.utc)
        except (KeyError, ValueError, TypeError):
            return []
    observed_at = format_utc(observed)
    pid = str(record.get("_PID") or "")
    audit_session = record.get("_AUDIT_SESSION")
    audit_ref = f"audit-{audit_session}" if audit_session else None
    session = f"sshd-{pid}" if pid else audit_ref
    events: List[Dict[str, Any]] = []

    match = SSHD_RE.search(message)
    if match:
        result = "success" if match.group(1) == "Accepted" else "failure"
        events.append(
            _event(
                host_id=host_id,
                observed_at=observed_at,
                source="journal",
                group="auth",
                event_type="ssh_login",
                result=result,
                account=match.group(3) or None,
                session=session,
                audit_session=audit_ref,
                source_ref=redact_ip(match.group(4)),
                scope=source_scope(match.group(4)),
            )
        )
        return events

    invalid = INVALID_USER_RE.search(message)
    if invalid:
        events.append(
            _event(
                host_id=host_id,
                observed_at=observed_at,
                source="journal",
                group="auth",
                event_type="ssh_login",
                result="failure",
                account=invalid.group(1) or None,
                session=None,
                source_ref=redact_ip(invalid.group(2)),
                scope=source_scope(invalid.group(2)),
            )
        )
        return events

    closed = CLOSED_USER_RE.search(message)
    if closed:
        events.append(
            _event(
                host_id=host_id,
                observed_at=observed_at,
                source="journal",
                group="auth",
                event_type="ssh_login",
                result="failure",
                account=closed.group(1) or None,
                session=None,
                source_ref=redact_ip(closed.group(2)),
                scope=source_scope(closed.group(2)),
            )
        )
        return events

    logind = LOGIND_RE.search(message)
    if logind:
        # systemd-logind 的会话注册：把登录和 sudo 的 audit session 接上。
        events.append(
            _event(
                host_id=host_id,
                observed_at=observed_at,
                source="journal",
                group="activity",
                event_type="session_open",
                result="success",
                account=logind.group(2),
                session=f"logind-{logind.group(1)}",
                audit_session=f"audit-{logind.group(1)}",
            )
        )
        return events

    match = SESSION_RE.search(message)
    if match:
        events.append(
            _event(
                host_id=host_id,
                observed_at=observed_at,
                source="journal",
                group="activity",
                event_type="session_open" if match.group(1) == "opened" else "session_close",
                result="success",
                account=normalize_account(match.group(2)),
                session=session,
                audit_session=audit_ref,
            )
        )
        return events

    if "sudo" in message or str(record.get("SYSLOG_IDENTIFIER") or record.get("_COMM") or "") == "sudo":
        sudo_session = f"audit-{audit_session}" if audit_session else None
        sudo_account = sudo_account_of(message)
        command = SUDO_RE.search(message)
        if command:
            events.append(
                _event(
                    host_id=host_id,
                    observed_at=observed_at,
                    source="journal",
                    group="activity",
                    event_type="privilege_action",
                    result="success",
                    account=sudo_account,
                    session=sudo_session,
                    audit_session=audit_ref,
                    command=command_class(command.group(1)),
                )
            )
        elif SUDO_FAIL_RE.search(message):
            events.append(
                _event(
                    host_id=host_id,
                    observed_at=observed_at,
                    source="journal",
                    group="activity",
                    event_type="privilege_action",
                    result="failure",
                    account=sudo_account,
                    session=sudo_session,
                    audit_session=audit_ref,
                )
            )
    return events


def parse_auth_log_line(
    line: str,
    host_id: str,
    default_year: int,
    local_offset_seconds: int = 0,
    start_month: int = 1,
) -> List[Dict[str, Any]]:
    stripped = line.strip()
    rfc3339 = RFC3339_LINE_RE.match(stripped)
    if rfc3339:
        raw = rfc3339.group("ts").replace("Z", "+00:00")
        try:
            observed = datetime.fromisoformat(raw).astimezone(timezone.utc)
        except ValueError:
            return []
        match = rfc3339
    else:
        match = AUTH_LOG_LINE_RE.match(stripped)
        if not match:
            return []
        month = MONTHS.get(match.group("month"))
        if not month:
            return []
        try:
            hour, minute, second = (int(part) for part in match.group("time").split(":"))
            # syslog timestamps omit the year; a window that starts in December can span January.
            year = default_year + 1 if start_month == 12 and month < start_month else default_year
            local_observed = datetime(
                year, month, int(match.group("day")), hour, minute, second
            )
            observed = (local_observed - timedelta(seconds=local_offset_seconds)).replace(
                tzinfo=timezone.utc
            )
        except ValueError:
            return []
    observed_at = format_utc(observed)
    pid = match.group("pid") or ""
    message = match.group("message")
    session = f"sshd-{pid}" if pid else None
    events: List[Dict[str, Any]] = []

    sshd = SSHD_RE.search(message)
    if sshd:
        events.append(
            _event(
                host_id=host_id,
                observed_at=observed_at,
                source="auth_log",
                group="auth",
                event_type="ssh_login",
                result="success" if sshd.group(1) == "Accepted" else "failure",
                account=sshd.group(3) or None,
                session=session,
                source_ref=redact_ip(sshd.group(4)),
                scope=source_scope(sshd.group(4)),
            )
        )
        return events

    invalid = INVALID_USER_RE.search(message)
    if invalid:
        events.append(
            _event(
                host_id=host_id,
                observed_at=observed_at,
                source="auth_log",
                group="auth",
                event_type="ssh_login",
                result="failure",
                account=invalid.group(1) or None,
                session=None,
                source_ref=redact_ip(invalid.group(2)),
                scope=source_scope(invalid.group(2)),
            )
        )
        return events

    closed = CLOSED_USER_RE.search(message)
    if closed:
        events.append(
            _event(
                host_id=host_id,
                observed_at=observed_at,
                source="auth_log",
                group="auth",
                event_type="ssh_login",
                result="failure",
                account=closed.group(1) or None,
                session=None,
                source_ref=redact_ip(closed.group(2)),
                scope=source_scope(closed.group(2)),
            )
        )
        return events

    session_match = SESSION_RE.search(message)
    if session_match:
        events.append(
            _event(
                host_id=host_id,
                observed_at=observed_at,
                source="auth_log",
                group="activity",
                event_type="session_open" if session_match.group(1) == "opened" else "session_close",
                result="success",
                account=normalize_account(session_match.group(2)),
                session=session,
            )
        )
        return events

    program = str(match.group("program") or "")
    if program == "sudo" or "sudo" in message:
        sudo_account = sudo_account_of(message)
        command = SUDO_RE.search(message)
        if command:
            events.append(
                _event(
                    host_id=host_id,
                    observed_at=observed_at,
                    source="auth_log",
                    group="activity",
                    event_type="privilege_action",
                    result="success",
                    account=sudo_account,
                    session=None,
                    command=command_class(command.group(1)),
                )
            )
        elif SUDO_FAIL_RE.search(message):
            events.append(
                _event(
                    host_id=host_id,
                    observed_at=observed_at,
                    source="auth_log",
                    group="activity",
                    event_type="privilege_action",
                    result="failure",
                    account=sudo_account,
                    session=None,
                )
            )
    return events


def parse_maintenance_record(record: Dict[str, Any], host_id: str) -> Optional[Dict[str, Any]]:
    granted_from = record.get("granted_from")
    if not isinstance(granted_from, str):
        return None
    return {
        "host_id": host_id,
        "observed_at": granted_from,
        "source": "maintenance",
        "sources": ["maintenance"],
        "group": "maintenance",
        "event_type": "maintenance_authorization",
        "result": "failure" if record.get("decision") == "denied" else "success",
        "account_ref": record.get("operator_ref"),
        "session_ref": None,
        "audit_session_ref": None,
        "source_ref": record.get("ticket"),
        "command_class": record.get("action_class"),
        "granted_to": record.get("granted_to"),
        "target": record.get("target"),
    }


class FixtureSources:
    """从固定目录读取来源记录，供离线回归与演练样本使用。"""

    def __init__(self, directory: str):
        self.directory = directory
        with open(os.path.join(directory, "sources.json"), "r", encoding="utf-8") as handle:
            self.document = json.load(handle)

    def read(self, window) -> Dict[str, Any]:
        result = {}
        journal = self.document.get("journal") or {}
        result["journal"] = {
            "status": journal.get("status", "missing"),
            "records": journal.get("records", []),
            "observed_from": journal.get("observed_from"),
            "observed_to": journal.get("observed_to"),
            "notes": journal.get("notes", []),
        }
        auth_log = self.document.get("auth_log") or {}
        result["auth_log"] = {
            "status": auth_log.get("status", "missing"),
            "lines": auth_log.get("lines", []),
            "retained_from": auth_log.get("retained_from"),
            "observed_from": auth_log.get("observed_from"),
            "observed_to": auth_log.get("observed_to"),
            "notes": auth_log.get("notes", []),
        }
        maintenance = self.document.get("maintenance") or {}
        result["maintenance"] = {
            "status": maintenance.get("status", "not_configured"),
            "records": maintenance.get("records", []),
            "notes": maintenance.get("notes", []),
        }
        result["_meta"] = {"local_offset_seconds": 0}
        return result


DEFAULT_LOG_BY_FAMILY = {
    "debian": "/var/log/auth.log",
    "rhel": "/var/log/secure",
}


def detect_host_family(os_release_path: str = "/etc/os-release") -> str:
    """按 os-release 判定日志家族；未知发行版返回 unknown，交由上层标记覆盖不足。"""
    try:
        with open(os_release_path, "r", encoding="utf-8", errors="replace") as handle:
            text = handle.read()
    except OSError:
        return "unknown"
    from baseline.platforms import detect_platform

    return detect_platform(text).get("family", "unknown")


class HostSources:
    """真实宿主来源：journalctl、auth.log/secure、维护授权文件。

    CentOS 7.9 使用 /var/log/secure；默认按 os-release 选择，调用方也可显式指定路径。
    """

    def __init__(
        self,
        auth_log_path: Optional[str] = None,
        maintenance_path: Optional[str] = None,
        journalctl: str = "journalctl",
        timeout: int = 20,
        os_release_path: str = "/etc/os-release",
    ):
        self.platform_family = detect_host_family(os_release_path)
        self.auth_log_path = auth_log_path or DEFAULT_LOG_BY_FAMILY.get(
            self.platform_family, "/var/log/auth.log"
        )
        self.maintenance_path = maintenance_path
        self.journalctl = journalctl
        self.timeout = timeout
        offset = datetime.now(timezone.utc).astimezone().utcoffset()
        self.local_offset_seconds = int(offset.total_seconds()) if offset else 0

    def _journal_earliest(self) -> Optional[str]:
        """Return the first retained journal timestamp, or None when it cannot be determined."""
        command = [self.journalctl, "--no-pager", "--output=short-unix"]
        try:
            process = subprocess.Popen(
                command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, universal_newlines=True
            )
        except OSError:
            return None
        try:
            line = process.stdout.readline() if process.stdout else ""
        finally:
            if process.stdout:
                process.stdout.close()
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
        line = (line or "").strip()
        if not line:
            return None
        try:
            epoch = float(line.split()[0])
        except (ValueError, IndexError):
            return None
        return format_utc(datetime.fromtimestamp(epoch, tz=timezone.utc))

    def _journal(self, window) -> Dict[str, Any]:
        since = int(parse_utc(window["start"]).timestamp())
        until = int(parse_utc(window["end"]).timestamp())
        command = [
            self.journalctl,
            "--since",
            f"@{since}",
            "--until",
            f"@{until}",
            "--output=json",
            "--no-pager",
        ]
        try:
            completed = subprocess.run(
                command,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                universal_newlines=True,
                timeout=self.timeout,
                check=False,
            )
        except (OSError, subprocess.TimeoutExpired) as error:
            return {"status": "unavailable", "records": [], "notes": [f"journalctl 失败: {error}"]}
        if completed.returncode != 0:
            return {
                "status": "unavailable",
                "records": [],
                "notes": [f"journalctl 退出码 {completed.returncode}"],
            }
        notes = []
        status = "ok"
        earliest = self._journal_earliest()
        if earliest and earliest > window["start"]:
            status = "rotated"
            notes.append(f"journal 保留起点 {earliest} 晚于窗口起点")
        records = []
        for line in completed.stdout.splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                records.append(json.loads(line))
            except json.JSONDecodeError:
                continue
        return {"status": status, "records": records, "notes": notes}

    def _auth_log(self, window) -> Dict[str, Any]:
        if not os.path.exists(self.auth_log_path):
            return {"status": "missing", "lines": [], "notes": ["auth.log 不存在"]}
        try:
            with open(self.auth_log_path, "r", encoding="utf-8", errors="replace") as handle:
                lines = [line.rstrip("\n") for line in handle if line.strip()]
        except OSError as error:
            return {"status": "unavailable", "lines": [], "notes": [f"auth.log 读取失败: {error}"]}
        retained_from = None
        start_year = int(window["start"][:4])
        start_month = int(window["start"][5:7])
        # The first log line is often unrelated (boot, cron); scan a bounded prefix for the
        # earliest timestamp we can actually interpret before declaring the file complete.
        for line in lines[:50]:
            candidate = parse_auth_log_line(
                line, "probe", start_year, self.local_offset_seconds, start_month
            )
            if candidate:
                retained_from = candidate[0]["observed_at"]
                break
        rotated = bool(retained_from and retained_from > window["start"])
        return {
            "status": "rotated" if rotated else "ok",
            "lines": lines,
            "retained_from": retained_from,
            "notes": ["auth.log 已轮转，窗口早期可能缺失"] if rotated else [],
        }

    def _maintenance(self, window) -> Dict[str, Any]:
        if not self.maintenance_path:
            return {"status": "not_configured", "records": [], "notes": ["未配置维护授权文件"]}
        if not os.path.exists(self.maintenance_path):
            return {"status": "missing", "records": [], "notes": ["维护授权文件不存在"]}
        try:
            with open(self.maintenance_path, "r", encoding="utf-8") as handle:
                document = json.load(handle)
        except (OSError, json.JSONDecodeError) as error:
            return {"status": "unavailable", "records": [], "notes": [f"维护记录读取失败: {error}"]}
        records = document.get("authorizations", document if isinstance(document, list) else [])
        return {"status": "ok", "records": records, "notes": []}

    def read(self, window) -> Dict[str, Any]:
        return {
            "journal": self._journal(window),
            "auth_log": self._auth_log(window),
            "maintenance": self._maintenance(window),
            "_meta": {
                "local_offset_seconds": self.local_offset_seconds,
                "platform_family": self.platform_family,
                "auth_log_path": self.auth_log_path,
            },
        }
