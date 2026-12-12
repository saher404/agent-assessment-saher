"""Stage 2 基线采集与规则的离线测试：固定命令输出，不调用真实主机。"""

import unittest

from baseline.collect import Collector
from baseline.platforms import detect_platform, parse_os_release
from baseline.rules import evaluate

UBUNTU_OS = """PRETTY_NAME="Ubuntu 24.04.5 LTS"
NAME="Ubuntu"
ID=ubuntu
VERSION_ID="24.04"
"""
DEBIAN_OS = """PRETTY_NAME="Debian GNU/Linux 12 (bookworm)"
ID=debian
VERSION_ID="12"
"""
CENTOS_OS = """PRETTY_NAME="CentOS Linux 7 (Core)"
ID="centos"
VERSION_ID="7"
"""

CLEAN_PROCESSES = {"status": "ok", "scanned": 120, "suspicious": []}
CLEAN_HASHES = {"/etc/passwd": "a" * 64, "/etc/shadow": "b" * 64}


def clean_collector(runner, host_id="lab-a", **kwargs):
    return Collector(
        runner,
        host_id=host_id,
        process_reader=lambda: dict(CLEAN_PROCESSES),
        hash_reader=lambda: dict(CLEAN_HASHES),
        **kwargs,
    )


SSHD_GOOD = """permitrootlogin no
passwordauthentication no
"""


def runner_for(overrides=None):
    outputs = {
        ("cat", "/etc/os-release"): UBUNTU_OS,
        ("uname", "-m"): "x86_64\n",
        ("sshd", "-T"): SSHD_GOOD,
        ("cat", "/etc/passwd"): "root:x:0:0:root:/root:/bin/bash\ntech:x:1000:1000::/home/tech:/bin/bash\n",
        ("getent", "shadow", "-s", "shadow"): "root:$6$hash:19000:0:99999:7:::\ntech:!:19000:0:99999:7:::\n",
        ("stat", "-c", "%a %U %G %n", "/etc/cron.d", "/etc/cron.daily", "/etc/crontab"): (
            "755 root root /etc/cron.d\n755 root root /etc/cron.daily\n644 root root /etc/crontab\n"
        ),
        ("systemctl", "list-unit-files", "--type=service", "--state=enabled", "--no-legend"): (
            "ssh.service enabled\ncron.service enabled\n"
        ),
        ("ss", "-lntu"): "Netid State  Local Address:Port\nudp UNCONN 127.0.0.53:53\n",
        ("df", "-P", "/"): "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/root 40000000 20000000 18000000 53% /\n",
        ("dpkg-query", "-W", "-f=${Package} ${Version}\n"): "bash 5.2\nopenssh-server 1:9\n",
        ("sysctl", "-n", "kernel.randomize_va_space", "net.ipv4.ip_forward", "fs.protected_hardlinks"): "2\n0\n1\n",
        ("ufw", "status"): "Status: active\n",
        ("firewall-cmd", "--state"): "running\n",
        ("systemctl", "is-active", "auditd"): "active\n",
        ("test", "-d", "/var/log/audit"): "",
        ("journalctl", "--disk-usage"): "Archived and active journals take up 120.0M in the file system.\n",
        ("stat", "-c", "%a %U %G %n", "/etc/passwd", "/etc/shadow", "/etc/ssh/sshd_config", "/etc/sudoers"): (
            "644 root root /etc/passwd\n640 root shadow /etc/shadow\n600 root root /etc/ssh/sshd_config\n440 root root /etc/sudoers\n"
        ),
    }
    outputs.update(overrides or {})

    def runner(command):
        key = tuple(command)
        if key not in outputs:
            return {"status": "missing", "stdout": "", "stderr": "not found"}
        value = outputs[key]
        if isinstance(value, dict):
            return value
        return {"status": "ok", "stdout": value, "stderr": ""}

    return runner


class PlatformTests(unittest.TestCase):
    def test_parse_os_release(self):
        fields = parse_os_release(UBUNTU_OS)
        self.assertEqual(fields["ID"], "ubuntu")
        self.assertEqual(fields["VERSION_ID"], "24.04")

    def test_supported_platforms(self):
        self.assertEqual(detect_platform(UBUNTU_OS)["family"], "debian")
        self.assertEqual(detect_platform(DEBIAN_OS)["family"], "debian")
        centos = detect_platform(CENTOS_OS)
        self.assertEqual(centos["family"], "rhel")
        self.assertTrue(centos["eol"], "CentOS 7 必须标记 EOL")

    def test_unknown_platform(self):
        platform = detect_platform("ID=arch\nVERSION_ID=2026\n")
        self.assertFalse(platform["supported"])
        self.assertEqual(platform["family"], "unknown")


class CollectorTests(unittest.TestCase):
    def test_ubuntu_facts_and_coverage(self):
        evidence = clean_collector(runner_for(), host_id="lab-a", clock=lambda: "2026-12-11T00:00:00Z").collect()
        facts = evidence["facts"]
        self.assertEqual(facts["platform"]["id"], "ubuntu")
        self.assertEqual(facts["ssh"]["effective"]["permitrootlogin"], "no")
        self.assertEqual(facts["accounts"]["uid0_accounts"], ["root"])
        self.assertEqual(facts["accounts"]["empty_password_accounts"], [])
        self.assertEqual(facts["cron"]["world_writable"], [])
        self.assertEqual(facts["disk"]["root_use_percent"], 53)
        self.assertEqual(facts["packages"]["manager"], "dpkg")
        self.assertEqual(set(evidence["coverage"].values()), {"ok"})

    def test_centos_uses_rpm_and_reports_missing_commands(self):
        overrides = {
            ("cat", "/etc/os-release"): CENTOS_OS,
            ("rpm", "-qa"): "bash-4.2\nopenssh-server-7.4\n",
            ("dpkg-query", "-W", "-f=${Package} ${Version}\n"): {"status": "missing", "stdout": "", "stderr": "not found"},
        }
        evidence = clean_collector(runner_for(overrides), host_id="lab-c", clock=lambda: "2026-12-11T00:00:00Z").collect()
        self.assertEqual(evidence["facts"]["packages"]["manager"], "rpm")
        self.assertEqual(evidence["facts"]["packages"]["count"], 2)

    def test_shadow_unreadable_is_partial_not_clean(self):
        overrides = {
            ("getent", "shadow", "-s", "shadow"): {"status": "error", "stdout": "", "stderr": "permission denied"},
        }
        evidence = clean_collector(runner_for(overrides), host_id="lab-a").collect()
        self.assertEqual(evidence["facts"]["accounts"]["status"], "partial")


class RuleTests(unittest.TestCase):
    def test_healthy_ubuntu_all_pass(self):
        report = evaluate(clean_collector(runner_for(), host_id="lab-a").collect(), hash_reference=CLEAN_HASHES)
        self.assertEqual(report["counts"].get("fail", 0), 0, report["findings"])
        self.assertEqual(report["counts"].get("unknown", 0), 0, report["findings"])

    def test_centos_eol_fails_platform_rule(self):
        overrides = {("cat", "/etc/os-release"): CENTOS_OS}
        report = evaluate(clean_collector(runner_for(overrides), host_id="lab-c").collect())
        platform_finding = [item for item in report["findings"] if item["rule_id"] == "OS-001"][0]
        self.assertEqual(platform_finding["status"], "fail")
        self.assertTrue(report["eol"])

    def test_missing_facts_are_unknown_not_pass(self):
        overrides = {
            ("sshd", "-T"): {"status": "missing", "stdout": "", "stderr": "sshd not found"},
            ("stat", "-c", "%a %U %G %n", "/etc/cron.d", "/etc/cron.daily", "/etc/crontab"): {
                "status": "error",
                "stdout": "",
                "stderr": "stat failed",
            },
        }
        report = evaluate(clean_collector(runner_for(overrides), host_id="lab-a").collect())
        by_id = {item["rule_id"]: item["status"] for item in report["findings"]}
        self.assertEqual(by_id["SSH-001"], "unknown")
        self.assertEqual(by_id["SSH-002"], "unknown")
        self.assertEqual(by_id["CRON-001"], "unknown")

    def test_world_writable_cron_and_extra_uid0_fail(self):
        overrides = {
            ("stat", "-c", "%a %U %G %n", "/etc/cron.d", "/etc/cron.daily", "/etc/crontab"): "777 root root /etc/cron.d\n",
            ("cat", "/etc/passwd"): "root:x:0:0::/root:/bin/bash\nbackdoor:x:0:0::/root:/bin/bash\n",
        }
        report = evaluate(clean_collector(runner_for(overrides), host_id="lab-a").collect())
        by_id = {item["rule_id"]: item["status"] for item in report["findings"]}
        self.assertEqual(by_id["CRON-001"], "fail")
        self.assertEqual(by_id["AUTH-002"], "fail")

    def test_kernel_firewall_and_file_rules(self):
        overrides = {
            ("sysctl", "-n", "kernel.randomize_va_space", "net.ipv4.ip_forward", "fs.protected_hardlinks"): "0\n1\n0\n",
            ("ufw", "status"): "Status: inactive\n",
            ("stat", "-c", "%a %U %G %n", "/etc/passwd", "/etc/shadow", "/etc/ssh/sshd_config", "/etc/sudoers"): (
                "666 root root /etc/passwd\n640 root shadow /etc/shadow\n600 root root /etc/ssh/sshd_config\n440 root root /etc/sudoers\n"
            ),
        }
        report = evaluate(clean_collector(runner_for(overrides), host_id="lab-a").collect())
        by_id = {item["rule_id"]: item["status"] for item in report["findings"]}
        self.assertEqual(by_id["KRN-001"], "fail")
        self.assertEqual(by_id["KRN-002"], "fail")
        self.assertEqual(by_id["FW-001"], "fail")
        self.assertEqual(by_id["FILE-001"], "fail")

    def test_centos_uses_firewalld(self):
        overrides = {
            ("cat", "/etc/os-release"): CENTOS_OS,
            ("ufw", "status"): {"status": "missing", "stdout": "", "stderr": "not found"},
            ("firewall-cmd", "--state"): "running\n",
        ("systemctl", "is-active", "auditd"): "active\n",
        ("test", "-d", "/var/log/audit"): "",
        ("journalctl", "--disk-usage"): "Archived and active journals take up 120.0M in the file system.\n",
        }
        evidence = clean_collector(runner_for(overrides), host_id="lab-c").collect()
        self.assertEqual(evidence["facts"]["firewall"]["manager"], "firewalld")
        self.assertTrue(evidence["facts"]["firewall"]["active"])

    def test_firewalld_not_running_is_inactive_not_error(self):
        overrides = {
            ("cat", "/etc/os-release"): CENTOS_OS,
            ("ufw", "status"): {"status": "missing", "stdout": "", "stderr": "not found"},
            ("firewall-cmd", "--state"): {"status": "error", "stdout": "", "stderr": "not running", "returncode": 252},
        }
        evidence = clean_collector(runner_for(overrides), host_id="lab-c").collect()
        self.assertEqual(evidence["coverage"]["firewall"], "ok")
        self.assertEqual(evidence["facts"]["firewall"]["manager"], "firewalld")
        self.assertFalse(evidence["facts"]["firewall"]["active"])
        statuses = {item["rule_id"]: item["status"] for item in evaluate(evidence)["findings"]}
        self.assertEqual(statuses["FW-001"], "fail")

    def test_profile_exception_downgrades_only_fail(self):
        from datetime import datetime, timezone

        overrides = {
            ("ufw", "status"): "Status: inactive\n",
        }
        evidence = clean_collector(runner_for(overrides), host_id="lab-a").collect()
        report = evaluate(
            evidence,
            profile={"role": "docker-host", "exceptions": [
                {"rule_id": "FW-001", "reason": "依赖云安全组", "owner": "ops-a", "expires_at": "2027-01-31"}
            ]},
            now=datetime(2026, 12, 11, tzinfo=timezone.utc),
        )
        by_id = {item["rule_id"]: item for item in report["findings"]}
        self.assertEqual(by_id["FW-001"]["status"], "excepted")
        self.assertEqual(by_id["FW-001"]["exception"]["owner"], "ops-a")
        self.assertEqual(report["counts"]["excepted"], 1)
        self.assertEqual(report["exceptions"]["applied"], ["FW-001"])

    def test_insecure_service_and_disk_pressure(self):
        overrides = {
            ("systemctl", "list-unit-files", "--type=service", "--state=enabled", "--no-legend"): "telnet.socket enabled\n",
            ("df", "-P", "/"): "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/root 100 95 5 95% /\n",
        }
        report = evaluate(clean_collector(runner_for(overrides), host_id="lab-a").collect())
        by_id = {item["rule_id"]: item["status"] for item in report["findings"]}
        self.assertEqual(by_id["SVC-001"], "fail")
        self.assertEqual(by_id["RES-001"], "fail")


class AuditRuleTests(unittest.TestCase):
    def _finding(self, overrides):
        collector = Collector(
            runner_for(overrides),
            host_id="lab-a",
            clock=lambda: "2026-12-11T00:00:00Z",
            process_reader=lambda: {"status": "ok", "scanned": 1, "suspicious": []},
        )
        report = evaluate(collector.collect())
        return next(item for item in report["findings"] if item["rule_id"] == "LOG-001")

    def test_auditd_active_passes(self):
        self.assertEqual(self._finding({})["status"], "pass")

    def test_auditd_inactive_fails(self):
        self.assertEqual(self._finding({("systemctl", "is-active", "auditd"): "inactive\n"})["status"], "fail")

    def test_auditd_unknown_is_unknown(self):
        finding = self._finding({("systemctl", "is-active", "auditd"): {"status": "missing", "stdout": "", "stderr": ""}})
        self.assertEqual(finding["status"], "unknown")


class RuleMetaTests(unittest.TestCase):
    def test_findings_include_action_meta(self):
        evidence = Collector(runner_for(), host_id="lab-a", clock=lambda: "2026-12-11T00:00:00Z").collect()
        report = evaluate(evidence)
        for finding in report["findings"]:
            self.assertIn("observed", finding)
            self.assertTrue(finding.get("expected"), finding["rule_id"])
            self.assertTrue(finding.get("remediation"), finding["rule_id"])
            self.assertTrue(finding.get("validation"), finding["rule_id"])
