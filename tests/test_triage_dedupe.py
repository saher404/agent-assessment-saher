import copy
import unittest
from collector.triage_case import _dedupe, _event_id

class DedupeTests(unittest.TestCase):
    def sample(self):
        return {"host_id": "lab-a", "observed_at": "2026-12-09T01:00:00Z", "event_type": "ssh_login", "result": "failure", "account_ref": "unknown-user", "session_ref": None, "command_class": None, "source_ref": "src-one", "source": "journal", "sources": ["journal"]}

    def test_conflicting_semantic_fields_remain_distinct(self):
        for field, value in [("source_ref", "src-two"), ("target", "host-b"), ("granted_to", "2026-12-09T02:00:00Z"), ("host_id", "lab-b")]:
            with self.subTest(field=field):
                first = self.sample()
                second = copy.deepcopy(first)
                second[field] = value
                events, duplicates = _dedupe([first, second])
                self.assertEqual(len(events), 2)
                self.assertEqual(duplicates, 0)
                self.assertNotEqual(_event_id(first), _event_id(second))

    def test_same_event_across_sources_merges(self):
        first = self.sample()
        second = copy.deepcopy(first)
        second.update(source="auth_log", sources=["auth_log"])
        events, duplicates = _dedupe([first, second])
        self.assertEqual(len(events), 1)
        self.assertEqual(duplicates, 1)
        self.assertEqual(events[0]["sources"], ["auth_log", "journal"])
