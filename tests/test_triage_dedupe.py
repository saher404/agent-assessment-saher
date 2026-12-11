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

    def test_conflicting_audit_sessions_are_preserved(self):
        first = self.sample()
        first.update(event_type="privilege_action", session_ref="audit-1", audit_session_ref="audit-1")
        second = copy.deepcopy(first)
        second.update(session_ref="audit-2", audit_session_ref="audit-2")
        forwarded = copy.deepcopy(first)
        forwarded.update(session_ref=None, audit_session_ref=None, source="auth_log", sources=["auth_log"])
        for records in [[first, second, forwarded], [forwarded, second, first]]:
            events, duplicates = _dedupe(copy.deepcopy(records))
            self.assertEqual(len(events), 3)
            self.assertEqual(duplicates, 0)

    def test_unique_missing_session_forwarding_merges_order_independently(self):
        first = self.sample()
        first.update(event_type="privilege_action", session_ref="audit-1", audit_session_ref="audit-1")
        forwarded = copy.deepcopy(first)
        forwarded.update(session_ref=None, audit_session_ref=None, source="auth_log", sources=["auth_log"])
        for records in [[first, forwarded], [forwarded, first]]:
            events, duplicates = _dedupe(copy.deepcopy(records))
            self.assertEqual(len(events), 1)
            self.assertEqual(duplicates, 1)
            self.assertEqual(events[0]["audit_session_ref"], "audit-1")
            self.assertEqual(events[0]["sources"], ["auth_log", "journal"])
