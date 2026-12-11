"""控制面备份工具测试：在线备份、完整性、清单与保留策略。"""

import json
import os
import sqlite3
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

from tools.backup_control_plane import run_backup


def make_db(path, value="row-1"):
    connection = sqlite3.connect(path)
    try:
        connection.execute("CREATE TABLE devices (host_id TEXT PRIMARY KEY)")
        connection.execute("INSERT INTO devices VALUES (?)", (value,))
        connection.commit()
    finally:
        connection.close()


class BackupTests(unittest.TestCase):
    def test_backup_copies_rows_and_writes_manifest(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            db = root / "control.db"
            make_db(db)
            result = run_backup(str(db), str(root / "backups"), now=datetime(2026, 12, 12, tzinfo=timezone.utc))
            self.assertTrue(result["ok"])
            backup = Path(result["backup"])
            self.assertEqual(backup.name, "control-plane-20261212T000000Z")
            if os.name == "posix":
                self.assertEqual(oct(backup.stat().st_mode & 0o777), "0o700")
                self.assertEqual(oct((backup / "control.db").stat().st_mode & 0o777), "0o600")

            copied = sqlite3.connect(str(backup / "control.db"))
            try:
                rows = copied.execute("SELECT host_id FROM devices").fetchall()
            finally:
                copied.close()
            self.assertEqual(rows, [("row-1",)])

            manifest = json.loads((backup / "manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(manifest["integrity"], "ok")
            self.assertIn("control.db", manifest["files"])
            self.assertEqual(len(manifest["files"]["control.db"]["sha256"]), 64)

    def test_prunes_old_backups(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            db = root / "control.db"
            make_db(db)
            out = str(root / "backups")
            run_backup(str(db), out, keep=1, now=datetime(2026, 12, 12, 0, 0, 0, tzinfo=timezone.utc))
            second = run_backup(str(db), out, keep=1, now=datetime(2026, 12, 12, 0, 1, 0, tzinfo=timezone.utc))
            self.assertEqual(len(second["pruned"]), 1)
            self.assertEqual(len([p for p in Path(out).iterdir() if p.is_dir()]), 1)

    def test_copies_tokens_and_pki_privately(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            db = root / "control.db"
            make_db(db)
            tokens = root / "tokens.json"
            tokens.write_text("[]", encoding="utf-8")
            pki = root / "pki"
            (pki / "server").mkdir(parents=True)
            (pki / "ca").mkdir()
            (pki / "ca" / "ca.pem").write_text("CA", encoding="utf-8")
            (pki / "server" / "server.pem").write_text("CERT", encoding="utf-8")
            (pki / "server" / "server.key").write_text("KEY", encoding="utf-8")

            result = run_backup(str(db), str(root / "backups"), pki_dir=str(pki), tokens_path=str(tokens))
            backup = Path(result["backup"])
            for name in ("tokens.json", "ca.pem", "server.pem", "server.key"):
                copied = backup / name
                self.assertTrue(copied.is_file(), name)
                if os.name == "posix":
                    self.assertEqual(oct(copied.stat().st_mode & 0o777), "0o600", name)
            manifest = json.loads((backup / "manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(set(manifest["files"]), {"control.db", "tokens.json", "ca.pem", "server.pem", "server.key"})

    def test_missing_database_raises(self):
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaises(FileNotFoundError):
                run_backup(str(Path(directory) / "nope.db"), str(Path(directory) / "backups"))


if __name__ == "__main__":
    unittest.main()
