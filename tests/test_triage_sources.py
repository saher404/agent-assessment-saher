import os
import tempfile
import unittest
from pathlib import Path

from collector.triage_sources import HostSources, parse_auth_log_line

WINDOW = {"start": "2026-12-09T01:00:00Z", "end": "2026-12-09T02:00:00Z"}

VALID = "Dec  9 01:05:00 lab-a sshd[100]: Accepted publickey for root from 203.0.113.5 port 5555 ssh2"


class AuthLogRotationTests(unittest.TestCase):
    def write(self, lines):
        directory = tempfile.mkdtemp()
        path = Path(directory) / "auth.log"
        path.write_text("\n".join(lines) + "\n", encoding="utf-8")
        return str(path)

    def test_unrelated_prefix_does_not_hide_rotation(self):
        path = self.write([
            "garbage line without timestamp",
            "-- Mark --",
            VALID.replace("Dec  9", "Dec  9").replace("01:05:00", "01:30:00"),
        ])
        sources = HostSources(auth_log_path=path)
        sources.local_offset_seconds = 0  # tests pin the collector timezone assumption
        read = sources._auth_log(WINDOW)
        self.assertEqual(read["status"], "rotated")
        self.assertEqual(read["retained_from"], "2026-12-09T01:30:00Z")

    def test_retained_prefix_is_complete(self):
        path = self.write([VALID.replace("01:05:00", "00:55:00"), VALID])
        sources = HostSources(auth_log_path=path)
        sources.local_offset_seconds = 0  # tests pin the collector timezone assumption
        read = sources._auth_log(WINDOW)
        self.assertEqual(read["status"], "ok")
        self.assertEqual(read["retained_from"], "2026-12-09T00:55:00Z")

    def test_all_unrelated_lines_are_not_flagged_rotated(self):
        path = self.write(["garbage", "-- Mark --"])
        sources = HostSources(auth_log_path=path)
        sources.local_offset_seconds = 0  # tests pin the collector timezone assumption
        read = sources._auth_log(WINDOW)
        self.assertEqual(read["status"], "ok")
        self.assertIsNone(read["retained_from"])


class CrossYearTests(unittest.TestCase):
    def test_january_line_in_december_window_rolls_year(self):
        line = "Jan  1 00:30:00 lab-a sshd[100]: Accepted publickey for root from 203.0.113.5 port 5555 ssh2"
        events = parse_auth_log_line(line, "lab-a", 2026, 0, 12)
        self.assertEqual(events[0]["observed_at"], "2027-01-01T00:30:00Z")

    def test_same_year_window_keeps_year(self):
        line = "Jan  1 00:30:00 lab-a sshd[100]: Accepted publickey for root from 203.0.113.5 port 5555 ssh2"
        events = parse_auth_log_line(line, "lab-a", 2026, 0, 1)
        self.assertEqual(events[0]["observed_at"], "2026-01-01T00:30:00Z")


@unittest.skipIf(os.name != "posix", "fake journalctl needs a POSIX shell")
class JournalRetentionTests(unittest.TestCase):
    def fake(self, earliest_epoch):
        directory = tempfile.mkdtemp()
        path = Path(directory) / "journalctl"
        path.write_text(
            "#!/bin/sh\n"
            'case "$*" in\n'
            "  *--output=json*) exit 0 ;;\n"
            f"  *) echo \"{earliest_epoch}.000000 host unit: msg\" ;;\n"
            "esac\n",
            encoding="utf-8",
        )
        path.chmod(0o755)
        return str(path)

    def test_retained_after_window_start_marks_rotated(self):
        sources = HostSources(journalctl=self.fake(1796781600))  # 2026-12-09T02:00:00Z
        read = sources._journal(WINDOW)
        self.assertEqual(read["status"], "rotated")
        self.assertTrue(any("保留起点" in note for note in read["notes"]))

    def test_retained_before_window_start_is_ok(self):
        sources = HostSources(journalctl=self.fake(1796764800))  # 2026-12-09T00:00:00Z
        read = sources._journal(WINDOW)
        self.assertEqual(read["status"], "ok")

    def test_unavailable_retention_keeps_ok(self):
        directory = tempfile.mkdtemp()
        path = Path(directory) / "journalctl"
        path.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        path.chmod(0o755)
        sources = HostSources(journalctl=str(path))
        read = sources._journal(WINDOW)
        self.assertEqual(read["status"], "ok")
        self.assertIsNone(sources._journal_earliest())


class PlatformLogPathTests(unittest.TestCase):
    def write_os_release(self, text):
        directory = tempfile.mkdtemp()
        path = Path(directory) / "os-release"
        path.write_text(text, encoding="utf-8")
        return str(path)

    def test_centos_uses_secure_log(self):
        osr = self.write_os_release('ID="centos"\nVERSION_ID="7"\n')
        sources = HostSources(os_release_path=osr)
        self.assertEqual(sources.platform_family, "rhel")
        self.assertEqual(sources.auth_log_path, "/var/log/secure")

    def test_debian_uses_auth_log(self):
        osr = self.write_os_release('ID=debian\nVERSION_ID="12"\n')
        sources = HostSources(os_release_path=osr)
        self.assertEqual(sources.auth_log_path, "/var/log/auth.log")

    def test_unknown_family_keeps_default_and_is_recorded(self):
        osr = self.write_os_release("ID=arch\n")
        sources = HostSources(os_release_path=osr)
        self.assertEqual(sources.platform_family, "unknown")
        self.assertEqual(sources.auth_log_path, "/var/log/auth.log")

    def test_explicit_path_overrides_detection(self):
        osr = self.write_os_release('ID="centos"\nVERSION_ID="7"\n')
        sources = HostSources(os_release_path=osr, auth_log_path="/tmp/custom.log")
        self.assertEqual(sources.auth_log_path, "/tmp/custom.log")
