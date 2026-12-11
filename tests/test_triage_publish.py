import contextlib
import io
import json
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from collector import triage_case
from tests.test_triage_collector import FIXTURES, collect


def read_state(root):
    with open(Path(root) / "index" / "lab-a.json", encoding="utf-8") as handle:
        index = json.load(handle)
    with open(Path(root) / "cases" / "lab-a" / "IR-LAB-AUTH-0001" / "case.json", encoding="utf-8") as handle:
        case = json.load(handle)
    return index, case


def append_event(variant):
    path = Path(variant) / "sources.json"
    sources = json.loads(path.read_text(encoding="utf-8"))
    sources["journal"]["records"].append({
        "observed_at": "2026-12-09T01:08:00Z",
        "MESSAGE": "Accepted publickey for root from 203.0.113.12 port 6666 ssh2",
        "_PID": "800",
        "_COMM": "sshd",
    })
    path.write_text(json.dumps(sources), encoding="utf-8")


def verify(root):
    buffer = io.StringIO()
    with contextlib.redirect_stdout(buffer):
        code = triage_case.verify(str(root))
    return code, json.loads(buffer.getvalue())


class PublishRecoveryTests(unittest.TestCase):
    def test_crash_after_case_file_is_repaired_by_retry(self):
        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as variant:
            shutil.copytree(FIXTURES / "authorized-maintenance", variant, dirs_exist_ok=True)
            code, first = collect(root, variant)
            self.assertEqual(code, 0)
            append_event(variant)
            with mock.patch.object(triage_case, "_append_manifest", side_effect=OSError("injected crash")):
                with self.assertRaises(OSError):
                    collect(root, variant)
            index, case = read_state(root)
            self.assertEqual(case["revision"], 2)
            self.assertEqual(index["publish_seq"], 1, "index must still be pre-crash")
            code, retried = collect(root, variant)
            self.assertEqual(code, 0, retried)
            self.assertEqual(retried["revision"], 2)
            self.assertTrue(retried["idempotent"])
            index, case = read_state(root)
            self.assertEqual(index["publish_seq"], 2)
            self.assertEqual(index["latest"]["revision"], 2)
            code, result = verify(root)
            self.assertEqual(code, 0, result)
            self.assertEqual(result["checked"], 8)

    def test_crash_after_manifest_does_not_duplicate_or_reuse_seq(self):
        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as variant:
            shutil.copytree(FIXTURES / "authorized-maintenance", variant, dirs_exist_ok=True)
            code, first = collect(root, variant)
            self.assertEqual(code, 0)
            append_event(variant)
            original = triage_case._append_manifest

            def append_then_crash(paths, records):
                original(paths, records)
                raise OSError("injected crash after append")

            with mock.patch.object(triage_case, "_append_manifest", side_effect=append_then_crash):
                with self.assertRaises(OSError):
                    collect(root, variant)
            code, retried = collect(root, variant)
            self.assertEqual(code, 0, retried)
            self.assertTrue(retried["idempotent"])
            index, case = read_state(root)
            self.assertEqual(index["publish_seq"], 2)
            code, result = verify(root)
            self.assertEqual(code, 0, result)
            self.assertEqual(result["checked"], 8, "manifest must not duplicate records")

            append_event(variant)
            code, third = collect(root, variant)
            self.assertEqual(code, 0, third)
            self.assertEqual(third["revision"], 3)
            self.assertEqual(third["publish_seq"], 3)
            index, case = read_state(root)
            self.assertEqual(index["publish_seq"], 3)
            self.assertEqual(case["revision"], 3)


    def test_crash_before_case_file_leaves_no_visible_case(self):
        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as variant:
            shutil.copytree(FIXTURES / "authorized-maintenance", variant, dirs_exist_ok=True)
            original = triage_case._atomic_write

            def fail_on_case_file(path, payload):
                if str(path).endswith("case.json"):
                    raise OSError("injected crash before case.json")
                original(path, payload)

            with mock.patch.object(triage_case, "_atomic_write", side_effect=fail_on_case_file):
                with self.assertRaises(OSError):
                    collect(root, variant)
            case_dir = Path(root) / "cases" / "lab-a" / "IR-LAB-AUTH-0001"
            self.assertFalse((case_dir / "case.json").exists())
            code, retried = collect(root, variant)
            self.assertEqual(code, 0, retried)
            self.assertEqual(retried["revision"], 1)
            self.assertEqual(retried["publish_seq"], 1)
            index, case = read_state(root)
            self.assertEqual(index["latest"]["revision"], 1)
            code, result = verify(root)
            self.assertEqual(code, 0, result)
            self.assertEqual(result["checked"], 4)
