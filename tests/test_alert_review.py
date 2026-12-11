"""Stage 4 告警研判测试：注入假模型，验证结构校验与不可用语义。"""

import asyncio
import json
import unittest

from alerts.review import ReviewError, build_review_context, review_alerts, validate_review

ALERTS = [
    {
        "alert_id": "a1",
        "rule_id": "R-1",
        "host_id": "lab-a",
        "severity": "medium",
        "observed_at": "2026-12-11T00:00:00Z",
        "source_scope": "public",
    },
    {
        "alert_id": "a2",
        "rule_id": "R-2",
        "host_id": "lab-b",
        "severity": "high",
        "observed_at": "2026-12-11T00:10:00Z",
        "source_scope": "private",
    },
]
GROUPS = [{"group_id": "grp-001", "host_id": "lab-a", "alert_ids": ["a1"]}]


def context():
    return build_review_context(ALERTS, GROUPS)


def review(overrides=None):
    payload = {
        "summary": "两条告警中一条与批量任务重合，建议人工复核来源。",
        "analyses": [
            {
                "alert_id": "a1",
                "verdict": "false_positive",
                "rationale": "与已知批量任务时间重合。",
                "evidence_refs": ["a1"],
            },
            {
                "alert_id": "a2",
                "verdict": "true_positive",
                "rationale": "高严重度且来源为私网。",
                "evidence_refs": ["a2"],
            },
        ],
        "recommended_actions": [
            {"action": "核对 a1 对应主机任务", "approval_required": True}
        ],
        "limitations": ["仅覆盖导入窗口"],
    }
    payload.update(overrides or {})
    return payload


class FakeAdapter:
    def __init__(self, text, fail=None):
        self.text = text
        self.fail = fail
        self.calls = []

    async def generate(self, prompt, system=None):
        self.calls.append({"prompt": prompt, "system": system})
        if self.fail:
            raise RuntimeError(self.fail)
        return {"text": self.text, "call_id": "call-1"}


def run(adapter):
    return asyncio.run(review_alerts(adapter=adapter, system_prompt="sys", context=context()))


class ContextTests(unittest.TestCase):
    def test_context_excludes_raw_and_limits(self):
        ctx = context()
        for alert in ctx["alerts"]:
            self.assertNotIn("raw", alert)
            self.assertNotIn("title", alert)
        self.assertEqual(ctx["allowed_alert_ids"], ["a1", "a2"])
        limited = build_review_context(ALERTS, GROUPS, max_alerts=1)
        self.assertEqual(limited["allowed_alert_ids"], ["a1"])


class ReviewTests(unittest.TestCase):
    def test_valid_review_passes(self):
        result = run(FakeAdapter(json.dumps(review())))
        self.assertEqual(result["call"], "call-1")
        self.assertEqual(result["review"]["analyses"][0]["verdict"], "false_positive")

    def test_code_fence_is_tolerated(self):
        fenced = "```json\n" + json.dumps(review()) + "\n```"
        result = run(FakeAdapter(fenced))
        self.assertEqual(len(result["review"]["analyses"]), 2)

    def test_fabricated_alert_is_rejected(self):
        payload = review()
        payload["analyses"][0]["alert_id"] = "a-missing"
        with self.assertRaises(ReviewError) as raised:
            run(FakeAdapter(json.dumps(payload)))
        self.assertEqual(raised.exception.kind, "fabricated_evidence")

    def test_unknown_verdict_is_rejected(self):
        payload = review()
        payload["analyses"][0]["verdict"] = "attack"
        with self.assertRaises(ReviewError) as raised:
            run(FakeAdapter(json.dumps(payload)))
        self.assertEqual(raised.exception.kind, "invalid_output")

    def test_model_cannot_output_decision(self):
        payload = review()
        payload["decision"] = "suppressed"
        with self.assertRaises(ReviewError) as raised:
            run(FakeAdapter(json.dumps(payload)))
        self.assertIn("不得输出", str(raised.exception))

    def test_action_requires_approval(self):
        payload = review()
        payload["recommended_actions"] = [{"action": "隔离主机", "approval_required": False}]
        with self.assertRaises(ReviewError) as raised:
            run(FakeAdapter(json.dumps(payload)))
        self.assertEqual(raised.exception.kind, "invalid_output")

    def test_invalid_json_and_unavailable_are_classified(self):
        with self.assertRaises(ReviewError) as raised:
            run(FakeAdapter("not-json"))
        self.assertEqual(raised.exception.kind, "invalid_output")
        with self.assertRaises(ReviewError) as raised:
            run(FakeAdapter("", fail="model down"))
        self.assertEqual(raised.exception.kind, "unavailable")

    def test_validate_is_exported(self):
        validate_review(review(), {"a1", "a2"})
        with self.assertRaises(ReviewError):
            validate_review({"summary": "x"}, {"a1"})
