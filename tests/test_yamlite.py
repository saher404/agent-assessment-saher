"""yamlite 子集解析测试：支持面与拒绝面都要有覆盖。"""

import unittest
from pathlib import Path

from collector import yamlite

ROOT = Path(__file__).resolve().parents[1]


class YamliteAcceptsTests(unittest.TestCase):
    def test_inventory_file_structure(self):
        document = yamlite.load_file(str(ROOT / "knowledge" / "assets.yml"))
        self.assertEqual(document["inventory_version"], "lab-v1")
        self.assertEqual(document["policy_version"], "policy-v1")
        targets = document["hosts"][0]["targets"]
        self.assertEqual([item["project"] for item in targets], ["demo", "demo-b"])
        self.assertEqual(targets[0]["container_ports"][0]["port"], 8080)
        self.assertEqual(targets[0]["container_ports"][0]["protocol"], "tcp")

    def test_scalars_comments_quotes(self):
        document = yamlite.loads(
            "\n".join(
                [
                    "# 顶部注释",
                    "name: demo  # 行尾注释",
                    "count: 3",
                    "enabled: true",
                    "missing: null",
                    "quoted: 'a: b'",
                    'double: "x\\ty"',
                    "nested:",
                    "  child: value",
                ]
            )
        )
        self.assertEqual(document["name"], "demo")
        self.assertEqual(document["count"], 3)
        self.assertIs(document["enabled"], True)
        self.assertIsNone(document["missing"])
        self.assertEqual(document["quoted"], "a: b")
        self.assertEqual(document["double"], "x\ty")
        self.assertEqual(document["nested"], {"child": "value"})


class YamliteRejectsTests(unittest.TestCase):
    def assert_rejected(self, text, message_fragment):
        with self.assertRaises(yamlite.YamlSubsetError) as captured:
            yamlite.loads(text)
        self.assertIn(message_fragment, str(captured.exception))

    def test_block_scalar(self):
        self.assert_rejected("key: |\n  text", "块标量")

    def test_anchor(self):
        self.assert_rejected("key: &anchor 1", "锚点")

    def test_flow_collection(self):
        self.assert_rejected("key: [1, 2]", "流式集合")

    def test_tab_indent(self):
        self.assert_rejected("key:\n\tchild: 1", "制表符")

    def test_multi_document(self):
        self.assert_rejected("---\nkey: 1", "多文档")

    def test_duplicate_key(self):
        self.assert_rejected("a: 1\na: 2", "重复的键")

    def test_unclosed_quote(self):
        self.assert_rejected("key: 'oops", "引号未闭合")


if __name__ == "__main__":
    unittest.main()
