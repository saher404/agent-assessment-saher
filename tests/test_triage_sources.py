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
