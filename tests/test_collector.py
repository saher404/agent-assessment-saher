"""T02 采集器回归测试：三种契约用例 + 序号/锁/失败/时钟语义。"""

from __future__ import annotations

import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCHEMAS = ROOT / "schemas"
INVENTORY = ROOT / "knowledge" / "assets.yml"
FIXTURES = ROOT / "tests" / "fixtures" / "docker"
SCHEMA_PATH = SCHEMAS / "snapshot.schema.json"

if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from collector import collect  # noqa: E402


def run_cli(arguments):
    buffer = io.StringIO()
    with contextlib.redirect_stdout(buffer):
        code = collect.main(arguments)
    text = buffer.getvalue().strip()
    return code, (json.loads(text) if text else None)


def base_arguments(root, fixture, now="2026-12-09T02:05:00Z"):
    return [
        "--once",
        "--root",
        str(root),
        "--inventory",
        str(INVENTORY),
        "--schemas",
        str(SCHEMAS),
        "--fixtures",
        str(FIXTURES / fixture),
        "--host-id",
        "lab-a",
        "--now",
        now,
    ]


def read_snapshot(root, host_id="lab-a"):
    index_path = Path(root) / "index" / f"{host_id}.json"
    index = json.loads(index_path.read_text(encoding="utf-8"))
    snapshot_path = Path(root) / "snapshots" / host_id / f"{index['latest_seq']:06d}.json"
    return json.loads(snapshot_path.read_text(encoding="utf-8")), index, snapshot_path


def target_by_project(snapshot, project):
    for target in snapshot["targets"]:
        if target["project"] == project:
            return target
    raise AssertionError(f"找不到目标 {project}")


class ContractCaseTests(unittest.TestCase):
    """卡里要求先写的三种契约用例。"""

    def test_complete_zero_mapping(self):
        with tempfile.TemporaryDirectory() as root:
            code, output = run_cli(base_arguments(root, "complete-zero-mapping"))
            self.assertEqual(code, 0, output)
            self.assertEqual(output["collection_status"], "complete")
            snapshot, index, _ = read_snapshot(root)
            self.assertEqual(snapshot["collection_status"], "complete")
            self.assertEqual(index["latest_sha256"], output["sha256"])
            for project in ("demo", "demo-b"):
                target = target_by_project(snapshot, project)
                self.assertEqual(
                    target["coverage"],
                    {"identity": "known", "ipv4": "observed", "ipv6": "disabled_verified", "replicas": "complete"},
                )
                self.assertNotIn("coverage_reasons", target)
                self.assertEqual(target["instances"][0]["bindings"], [])

    def test_address_family_evidence_lost(self):
        with tempfile.TemporaryDirectory() as root:
            code, output = run_cli(base_arguments(root, "address-family-lost"))
            self.assertEqual(code, 0, output)
            self.assertEqual(output["collection_status"], "partial")
            snapshot, _, _ = read_snapshot(root)
            demo = target_by_project(snapshot, "demo")
            self.assertEqual(demo["coverage"]["ipv4"], "unknown")
            self.assertEqual(demo["coverage"]["ipv6"], "unknown")
            self.assertEqual(demo["coverage_reasons"]["ipv4"], "inspect_failed")
            self.assertEqual(target_by_project(snapshot, "demo-b")["coverage"]["ipv4"], "observed")

    def test_tampered_snapshot_detected(self):
        with tempfile.TemporaryDirectory() as root:
            code, _ = run_cli(base_arguments(root, "complete-zero-mapping"))
            self.assertEqual(code, 0)
            _, _, snapshot_path = read_snapshot(root)
            original = snapshot_path.read_bytes()
            snapshot_path.write_bytes(original + b" ")
            code, output = run_cli(["--verify", "--root", root, "--host-id", "lab-a"])
            self.assertEqual(code, collect.EXIT_INTEGRITY)
            self.assertFalse(output["ok"])
            self.assertEqual(len(output["problems"]), 1)
            self.assertIn("lab-a-000001", output["problems"][0]["snapshot_id"])

    def test_verify_clean_root(self):
        with tempfile.TemporaryDirectory() as root:
            run_cli(base_arguments(root, "complete-zero-mapping"))
            code, output = run_cli(["--verify", "--root", root, "--host-id", "lab-a"])
            self.assertEqual(code, 0)
            self.assertTrue(output["ok"])
            self.assertEqual(output["checked"], 1)


class CoverageTests(unittest.TestCase):
    def test_host_network_marks_unsupported(self):
        with tempfile.TemporaryDirectory() as root:
            code, output = run_cli(base_arguments(root, "host-network"))
            self.assertEqual(code, 0)
            self.assertEqual(output["collection_status"], "partial")
            snapshot, _, _ = read_snapshot(root)
            demo = target_by_project(snapshot, "demo")
            self.assertEqual(demo["instances"][0]["network_mode"], "host")
            self.assertEqual(demo["coverage_reasons"]["ipv4"], "network_unsupported")
            self.assertEqual(demo["coverage"]["ipv4"], "unknown")

    def test_compose_user_network_counts_as_bridge_nat(self):
        with tempfile.TemporaryDirectory() as root:
            code, output = run_cli(base_arguments(root, "user-network"))
            self.assertEqual(code, 0, output)
            self.assertEqual(output["collection_status"], "complete")
            snapshot, _, _ = read_snapshot(root)
            demo = target_by_project(snapshot, "demo")
            self.assertEqual(demo["instances"][0]["network_mode"], "bridge_nat")
            self.assertEqual(demo["coverage"]["ipv6"], "disabled_verified")
            self.assertEqual(
                demo["instances"][0]["bindings"],
                [{"container_port": 8080, "protocol": "tcp", "host_ip": "0.0.0.0", "host_port": 18080}],
            )

    def test_non_bridge_driver_marks_unsupported(self):
        with tempfile.TemporaryDirectory() as root:
            code, output = run_cli(base_arguments(root, "macvlan-network"))
            self.assertEqual(code, 0)
            self.assertEqual(output["collection_status"], "partial")
            snapshot, _, _ = read_snapshot(root)
            demo = target_by_project(snapshot, "demo")
            self.assertEqual(demo["instances"][0]["network_mode"], "other")
            self.assertEqual(demo["coverage_reasons"]["ipv4"], "network_unsupported")

    def test_clock_backwards_downgrades_status(self):
        with tempfile.TemporaryDirectory() as root:
            run_cli(base_arguments(root, "complete-zero-mapping", now="2026-12-09T12:00:00Z"))
            code, output = run_cli(base_arguments(root, "complete-zero-mapping", now="2026-12-09T11:00:00Z"))
            self.assertEqual(code, 0)
            self.assertEqual(output["clock_status"], "backwards")
            self.assertEqual(output["collection_status"], "partial")


class PublishingTests(unittest.TestCase):
    def test_sequence_and_manifest_grow(self):
        with tempfile.TemporaryDirectory() as root:
            run_cli(base_arguments(root, "complete-zero-mapping", now="2026-12-09T02:05:00Z"))
            code, output = run_cli(base_arguments(root, "complete-zero-mapping", now="2026-12-09T02:10:00Z"))
            self.assertEqual(code, 0)
            self.assertEqual(output["seq"], 2)
            manifest = (Path(root) / "manifest.jsonl").read_text(encoding="utf-8").strip().splitlines()
            self.assertEqual(len(manifest), 2)
            self.assertEqual([json.loads(line)["seq"] for line in manifest], [1, 2])
            _, index, snapshot_path = read_snapshot(root)
            self.assertEqual(index["latest_seq"], 2)
            self.assertEqual(
                index["latest_sha256"], collect.sha256_hex(snapshot_path.read_bytes())
            )

    def test_deterministic_bytes_for_same_inputs(self):
        with tempfile.TemporaryDirectory() as first, tempfile.TemporaryDirectory() as second:
            _, left = run_cli(base_arguments(first, "complete-zero-mapping"))
            _, right = run_cli(base_arguments(second, "complete-zero-mapping"))
            self.assertEqual(left["sha256"], right["sha256"])

    def test_daemon_unavailable_records_failure(self):
        with tempfile.TemporaryDirectory() as root:
            code, output = run_cli(base_arguments(root, "daemon-unavailable"))
            self.assertEqual(code, collect.EXIT_UNAVAILABLE)
            self.assertFalse(output["ok"])
            self.assertEqual(output["error_class"], "unavailable")
            index = json.loads((Path(root) / "index" / "lab-a.json").read_text(encoding="utf-8"))
            self.assertEqual(index["last_attempt"]["status"], "failed")
            self.assertEqual(index["last_attempt"]["error_class"], "unavailable")
            snapshots = list((Path(root) / "snapshots" / "lab-a").glob("*.json"))
            self.assertEqual(snapshots, [])
            self.assertFalse((Path(root) / "manifest.jsonl").exists())

    def test_concurrent_runs_get_unique_sequence(self):
        with tempfile.TemporaryDirectory() as root:
            processes = []
            for index in range(4):
                arguments = [
                    sys.executable,
                    "-m",
                    "collector.collect",
                    "--once",
                    "--root",
                    root,
                    "--inventory",
                    str(INVENTORY),
                    "--schemas",
                    str(SCHEMAS),
                    "--fixtures",
                    str(FIXTURES / "complete-zero-mapping"),
                    "--host-id",
                    "lab-a",
                    "--now",
                    f"2026-12-09T02:0{index}:00Z",
                ]
                processes.append(
                    subprocess.Popen(
                        arguments,
                        cwd=str(ROOT),
                        stdout=subprocess.PIPE,
                        stderr=subprocess.PIPE,
                        text=True,
                    )
                )
            results = [process.communicate() for process in processes]
            codes = [process.returncode for process in processes]
            self.assertEqual(codes, [0, 0, 0, 0], results)
            manifest = (Path(root) / "manifest.jsonl").read_text(encoding="utf-8").strip().splitlines()
            self.assertEqual(len(manifest), 4)
            self.assertEqual(sorted(json.loads(line)["seq"] for line in manifest), [1, 2, 3, 4])
            index = json.loads((Path(root) / "index" / "lab-a.json").read_text(encoding="utf-8"))
            self.assertEqual(index["latest_seq"], 4)


if __name__ == "__main__":
    unittest.main()
