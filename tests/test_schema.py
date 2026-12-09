"""受限 JSON Schema 校验器测试：通过面、拒绝面、以及 schema 自身的错误。"""

import json
import tempfile
import unittest
from pathlib import Path

from collector import schema as schema_module

ROOT = Path(__file__).resolve().parents[1]
SCHEMA_PATH = ROOT / "schemas" / "snapshot.schema.json"

VALID_SNAPSHOT = {
    "schema_version": 1,
    "snapshot_id": "lab-a-000001",
    "host_id": "lab-a",
    "seq": 1,
    "captured_at": "2026-12-09T02:05:00Z",
    "inventory_version": "lab-v1",
    "policy_version": "policy-v1",
    "collector_version": "0.1.0",
    "source": "fixtures",
    "clock_status": "normal",
    "collection_status": "complete",
    "targets": [
        {
            "project": "demo",
            "service": "console",
            "check_id": "demo-console-host-publish",
            "coverage": {
                "identity": "known",
                "ipv4": "observed",
                "ipv6": "disabled_verified",
                "replicas": "complete",
            },
            "expected_replicas": 1,
            "instances": [
                {
                    "instance_ref": "replica-1",
                    "state": "running",
                    "network_mode": "bridge_nat",
                    "bindings": [],
                }
            ],
        }
    ],
}


class SchemaValidationTests(unittest.TestCase):
    def setUp(self):
        self.schema = schema_module.load_schema(str(SCHEMA_PATH))

    def test_valid_snapshot_passes(self):
        schema_module.validate(json.loads(json.dumps(VALID_SNAPSHOT)), self.schema)

    def test_missing_required_field(self):
        document = json.loads(json.dumps(VALID_SNAPSHOT))
        del document["clock_status"]
        with self.assertRaises(schema_module.ValidationError) as captured:
            schema_module.validate(document, self.schema)
        self.assertIn("clock_status", str(captured.exception))

    def test_unknown_field_rejected(self):
        document = json.loads(json.dumps(VALID_SNAPSHOT))
        document["extra"] = True
        with self.assertRaises(schema_module.ValidationError) as captured:
            schema_module.validate(document, self.schema)
        self.assertIn("extra", str(captured.exception))

    def test_enum_violation(self):
        document = json.loads(json.dumps(VALID_SNAPSHOT))
        document["source"] = "manual"
        with self.assertRaises(schema_module.ValidationError):
            schema_module.validate(document, self.schema)

    def test_integer_rejects_bool(self):
        document = json.loads(json.dumps(VALID_SNAPSHOT))
        document["seq"] = True
        with self.assertRaises(schema_module.ValidationError):
            schema_module.validate(document, self.schema)

    def test_unknown_keyword_in_schema_fails_closed(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "bad.schema.json"
            path.write_text(json.dumps({"type": "object", "format": "date-time"}), encoding="utf-8")
            with self.assertRaises(schema_module.SchemaError) as captured:
                schema_module.load_schema(str(path))
            self.assertIn("format", str(captured.exception))

    def test_oneOf_requires_exactly_one(self):
        document = {"value": 5}
        branch = {"properties": {"value": {"type": "integer"}}}
        two_matches = {"oneOf": [branch, branch]}
        with self.assertRaises(schema_module.ValidationError):
            schema_module.validate(document, two_matches)
        one_match = {"oneOf": [branch, {"properties": {"value": {"type": "string"}}}]}
        schema_module.validate(document, one_match)


if __name__ == "__main__":
    unittest.main()
