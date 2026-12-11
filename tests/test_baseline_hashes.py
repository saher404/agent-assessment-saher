"""Stage 2 文件哈希与漂移测试：只存哈希，参考基线可控。"""

import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from baseline import run as run_module
from baseline.hashes import diff_hashes, hash_files, load_reference, save_reference
from baseline.rules import evaluate


def reading(files):
    def read(path):
        if path not in files:
            raise FileNotFoundError(path)
        return files[path].encode("utf-8")

    return read


def facts_with(hashes, status="ok"):
    return {
        "platform": {"id": "ubuntu", "version": "24.04", "family": "debian", "supported": True, "eol": False},
        "ssh": {"status": "ok", "effective": {"permitrootlogin": "no", "passwordauthentication": "no"}},
        "accounts": {"status": "ok", "uid0_accounts": ["root"], "empty_password_accounts": []},
        "cron": {"status": "ok", "entries": [], "world_writable": []},
        "services": {"status": "ok", "enabled": []},
        "listeners": {"status": "ok", "non_loopback": []},
        "disk": {"status": "ok", "root_use_percent": 10},
        "packages": {"status": "ok", "manager": "dpkg", "count": 1},
        "kernel": {"status": "ok", "randomize_va_space": 2, "ip_forward": False, "protected_hardlinks": True},
        "firewall": {"status": "ok", "manager": "ufw", "active": True},
        "files": {"status": "ok", "entries": [], "world_writable": []},
        "processes": {"status": "ok", "scanned": 3, "suspicious": []},
        "file_hashes": {"status": status, "hashes": hashes},
    }


class HashTests(unittest.TestCase):
    def test_hash_files_and_missing(self):
        hashes = hash_files(["/etc/passwd", "/etc/shadow"], read=reading({"/etc/passwd": "root:x:0:0"}))
        self.assertEqual(len(hashes["/etc/passwd"]), 64)
        self.assertIsNone(hashes["/etc/shadow"])

    def test_diff_hashes(self):
        reference = {"/a": "1", "/b": "2"}
        diff = diff_hashes(reference, {"/a": "9", "/c": "3"})
        self.assertEqual(diff["changed"], ["/a"])
        self.assertEqual(diff["missing"], ["/b"])
        self.assertEqual(diff["added"], ["/c"])

    def test_reference_roundtrip_and_validation(self):
        with tempfile.TemporaryDirectory() as directory:
            path = str(Path(directory) / "ref.json")
            save_reference(path, {"/a": "1" * 64})
            self.assertEqual(load_reference(path), {"/a": "1" * 64})
            Path(path).write_text(json.dumps({"a": 1}), encoding="utf-8")
            with self.assertRaises(ValueError):
                load_reference(path)

    def test_rule_unknown_without_reference_then_pass(self):
        hashes = {"/etc/passwd": "a" * 64}
        without = evaluate({"host_id": "lab-a", "facts": facts_with(hashes), "coverage": {}})
        status = {item["rule_id"]: item["status"] for item in without["findings"]}["FILE-002"]
        self.assertEqual(status, "unknown")
        with_ref = evaluate({"host_id": "lab-a", "facts": facts_with(hashes), "coverage": {}}, hash_reference=hashes)
        status = {item["rule_id"]: item["status"] for item in with_ref["findings"]}["FILE-002"]
        self.assertEqual(status, "pass")

    def test_rule_fails_on_change(self):
        facts = facts_with({"/etc/passwd": "b" * 64})
        report = evaluate({"host_id": "lab-a", "facts": facts, "coverage": {}}, hash_reference={"/etc/passwd": "a" * 64})
        finding = [item for item in report["findings"] if item["rule_id"] == "FILE-002"][0]
        self.assertEqual(finding["status"], "fail")
        self.assertEqual(finding["evidence"]["diff"]["changed"], ["/etc/passwd"])


class CliHashReferenceTests(unittest.TestCase):
    def fake_runner(self, command):
        outputs = {
            ("cat", "/etc/os-release"): "ID=debian\nVERSION_ID=12\n",
            ("uname", "-m"): "x86_64",
        }
        key = tuple(command)
        if key in outputs:
            return {"status": "ok", "stdout": outputs[key], "stderr": ""}
        return {"status": "missing", "stdout": "", "stderr": "not found"}

    def run_cli(self, args):
        buffer = io.StringIO()
        with mock.patch.object(run_module, "subprocess_runner", side_effect=self.fake_runner):
            with mock.patch.object(run_module, "hash_files", return_value={"/etc/passwd": "a" * 64}):
                with contextlib.redirect_stdout(buffer):
                    code = run_module.main(args)
        return code, json.loads(buffer.getvalue())

    def test_first_run_creates_reference_then_passes(self):
        with tempfile.TemporaryDirectory() as directory:
            reference = str(Path(directory) / "hashes.json")
            code, summary = self.run_cli(["--host-id", "lab-a", "--hash-reference", reference])
            self.assertEqual(code, 0, summary)
            self.assertTrue(Path(reference).exists())
            self.assertEqual(load_reference(reference), {"/etc/passwd": "a" * 64})
            statuses = {item["rule_id"]: item["status"] for item in summary["findings"]}
            self.assertEqual(statuses["FILE-002"], "unknown", "首次生成参考时无法比较")

            code, second = self.run_cli(["--host-id", "lab-a", "--hash-reference", reference])
            self.assertEqual(code, 0, second)
            statuses = {item["rule_id"]: item["status"] for item in second["findings"]}
            self.assertEqual(statuses["FILE-002"], "pass")


if __name__ == "__main__":
    unittest.main()
