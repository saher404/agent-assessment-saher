import copy
import unittest
from collector.triage_case import _signature

class SignatureTests(unittest.TestCase):
    def sample(self):
        return {"maintenance": {"window": {"start": "2026-12-09T01:00:00Z", "end": "2026-12-09T02:00:00Z"}, "events": [{"event_id": "evt-one", "evidence_id": "ev-case-1-maintenance", "granted_to": "2026-12-09T01:30:00Z", "target": "host-a", "source_ref": "ticket-one", "audit_session_ref": "audit-1"}], "coverage_detail": {"status": "complete"}, "clock": {"status": "trusted"}}}

    def test_semantic_changes_change_signature(self):
        original = self.sample()
        for field, value in [("granted_to", "2026-12-09T01:10:00Z"), ("target", "host-b"), ("source_ref", "ticket-two"), ("audit_session_ref", "audit-2")]:
            with self.subTest(field=field):
                changed = copy.deepcopy(original)
                changed["maintenance"]["events"][0][field] = value
                self.assertNotEqual(_signature(original), _signature(changed))

    def test_publication_ids_do_not_change_signature(self):
        original = self.sample()
        changed = copy.deepcopy(original)
        changed["maintenance"]["events"][0]["evidence_id"] = "ev-case-2-maintenance"
        self.assertEqual(_signature(original), _signature(changed))

    def test_window_changes_change_signature(self):
        original = self.sample()
        changed = copy.deepcopy(original)
        changed["maintenance"]["window"]["end"] = "2026-12-09T03:00:00Z"
        self.assertNotEqual(_signature(original), _signature(changed))

    def test_authorization_change_publishes_new_revision(self):
        import tempfile
        import json
        import shutil
        from tests.test_triage_collector import collect, FIXTURES
        from pathlib import Path
        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as variant:
            shutil.copytree(FIXTURES / "authorized-maintenance", variant, dirs_exist_ok=True)
            code, first = collect(root, variant)
            self.assertEqual(code, 0)
            p = Path(variant) / "sources.json"
            sources = json.loads(p.read_text())
            record = sources["maintenance"]["records"][0]
            record["target"] = "different-target"
            p.write_text(json.dumps(sources))
            code, second = collect(root, variant)
            self.assertEqual(code, 0)
            self.assertEqual(second["revision"], first["revision"] + 1)
            code, repeated = collect(root, variant)
            self.assertEqual(code, 0)
            self.assertTrue(repeated["idempotent"])

    def test_clue_change_publishes_revision(self):
        import tempfile
        import json
        import shutil
        from tests.test_triage_collector import collect, FIXTURES
        from pathlib import Path
        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as variant:
            shutil.copytree(FIXTURES / "authorized-maintenance", variant, dirs_exist_ok=True)
            code, first = collect(root, variant)
            self.assertEqual(code, 0)
            p = Path(variant) / "case.json"
            spec = json.loads(p.read_text())
            spec["clue"]["summary"] = "Additional investigation context"
            p.write_text(json.dumps(spec))
            code, second = collect(root, variant)
            self.assertEqual(code, 0)
            self.assertEqual(second["revision"], first["revision"] + 1)
            code, again = collect(root, variant)
            self.assertEqual(code, 0)
            self.assertTrue(again["idempotent"])
