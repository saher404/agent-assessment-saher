"""YAML 的受限子集解析器（Python 标准库约束下使用）。

只支持 `knowledge/assets.yml` 这类结构性配置用到的写法：

- 块映射 `key: value`、块序列 `- item`、`- key: value`
- 缩进嵌套（只允许空格；出现制表符直接报错）
- 注释 `#`（仅在行首或前置空白时生效，引号内不生效）
- 标量：裸字符串、单引号、双引号；`true/false`、`null/~`、整数
- 空映射值可跟嵌套块

刻意**不支持**锚点、别名、标签、多文档、块标量（`|`、`>`）、流式集合（`[]`、`{}`）。
遇到这些写法立即抛 `YamlSubsetError`，避免"看起来解析了、其实语义不同"。
"""

from __future__ import annotations

import re
from typing import Any, List, Tuple

_INT_RE = re.compile(r"^[+-]?\d+$")


class YamlSubsetError(ValueError):
    """YAML 写法超出支持的子集。"""


def _strip_comment(text: str) -> str:
    """去掉行尾注释；引号内的 `#` 保留。"""
    in_single = False
    in_double = False
    for index, char in enumerate(text):
        if char == "'" and not in_double:
            in_single = not in_single
        elif char == '"' and not in_single:
            in_double = not in_double
        elif char == "#" and not in_single and not in_double:
            if index == 0 or text[index - 1] in " \t":
                return text[:index].rstrip()
    if in_single or in_double:
        raise YamlSubsetError("引号未闭合")
    return text.rstrip()


def _parse_scalar(raw: str) -> Any:
    text = raw.strip()
    if not text:
        return None
    if text[0] in "|>":
        raise YamlSubsetError("不支持块标量（| 或 >）")
    if text[0] in "[{":
        raise YamlSubsetError("不支持流式集合（[] 或 {}）")
    if text[0] in "&*!":
        raise YamlSubsetError("不支持锚点、别名或标签")
    if text.startswith("---") or text.startswith("..."):
        raise YamlSubsetError("不支持多文档标记")
    if text[0] == "'":
        if len(text) < 2 or not text.endswith("'"):
            raise YamlSubsetError("单引号标量未闭合")
        return text[1:-1].replace("''", "'")
    if text[0] == '"':
        if len(text) < 2 or not text.endswith('"'):
            raise YamlSubsetError("双引号标量未闭合")
        body = text[1:-1]
        out = []
        index = 0
        while index < len(body):
            char = body[index]
            if char == "\\":
                if index + 1 >= len(body):
                    raise YamlSubsetError("双引号标量转义不完整")
                nxt = body[index + 1]
                mapping = {"n": "\n", "t": "\t", '"': '"', "\\": "\\"}
                if nxt not in mapping:
                    raise YamlSubsetError("不支持的双引号转义: \\" + nxt)
                out.append(mapping[nxt])
                index += 2
                continue
            out.append(char)
            index += 1
        return "".join(out)
    lowered = text.lower()
    if lowered in ("true", "false"):
        return lowered == "true"
    if lowered in ("null", "~"):
        return None
    if _INT_RE.match(text):
        return int(text)
    return text


def _split_key_value(text: str, lineno: int) -> Tuple[str, str]:
    """按第一个位于引号外的 `:` 拆分映射项。"""
    in_single = False
    in_double = False
    for index, char in enumerate(text):
        if char == "'" and not in_double:
            in_single = not in_single
        elif char == '"' and not in_single:
            in_double = not in_double
        elif char == ":" and not in_single and not in_double:
            rest = text[index + 1 :]
            if rest == "" or rest[0] in " \t":
                key = text[:index].strip()
                if not key:
                    raise YamlSubsetError(f"第 {lineno} 行缺少键名")
                return key, rest.strip()
    raise YamlSubsetError(f"第 {lineno} 行缺少 ':'，不是受支持的映射项")


class _Parser:
    def __init__(self, lines: List[Tuple[int, str, int]]):
        self.lines = lines

    def parse(self) -> Any:
        if not self.lines:
            return None
        value, index = self._parse_block(0, self.lines[0][0])
        if index != len(self.lines):
            indent, text, lineno = self.lines[index]
            raise YamlSubsetError(f"第 {lineno} 行缩进不一致（{indent} 空格）: {text!r}")
        return value

    def _parse_block(self, index: int, indent: int) -> Tuple[Any, int]:
        if index >= len(self.lines):
            return None, index
        current_indent, text, _ = self.lines[index]
        if current_indent != indent:
            raise YamlSubsetError("缩进层级不一致")
        if text.startswith("- "):
            return self._parse_sequence(index, indent)
        if text == "-":
            raise YamlSubsetError("不支持空的序列项")
        return self._parse_mapping(index, indent)

    def _parse_sequence(self, index: int, indent: int) -> Tuple[List[Any], int]:
        items: List[Any] = []
        while index < len(self.lines):
            current_indent, text, lineno = self.lines[index]
            if current_indent < indent:
                break
            if current_indent > indent:
                raise YamlSubsetError(f"第 {lineno} 行缩进过深")
            if not text.startswith("- "):
                break
            payload = text[2:].strip()
            if not payload:
                # `-` 后为空：该项由下一层的块提供
                index += 1
                if index >= len(self.lines) or self.lines[index][0] <= indent:
                    items.append(None)
                    continue
                value, index = self._parse_block(index, self.lines[index][0])
                items.append(value)
                continue
            if ":" in payload and _looks_like_mapping(payload):
                # `- key: value` 形式，需要把同一层的后续键并进这个映射
                mapping, index = self._parse_inline_mapping(payload, index, indent, lineno)
                items.append(mapping)
                continue
            items.append(_parse_scalar(payload))
            index += 1
        return items, index

    def _parse_inline_mapping(
        self, payload: str, index: int, indent: int, lineno: int
    ) -> Tuple[dict, int]:
        mapping = {}
        key, rest = _split_key_value(payload, lineno)
        if rest:
            mapping[key] = _parse_scalar(rest)
            index += 1
        else:
            index += 1
            if index < len(self.lines) and self.lines[index][0] > indent + 1:
                value, index = self._parse_block(index, self.lines[index][0])
                mapping[key] = value
            else:
                mapping[key] = None
        # 同一序列项下继续出现的更深缩进的映射键
        child_indent = indent + 2
        while index < len(self.lines):
            current_indent, text, line_no = self.lines[index]
            if current_indent != child_indent:
                break
            if text.startswith("- "):
                break
            key, rest = _split_key_value(text, line_no)
            if rest:
                mapping[key] = _parse_scalar(rest)
                index += 1
            else:
                index += 1
                if index < len(self.lines) and self.lines[index][0] > child_indent:
                    value, index = self._parse_block(index, self.lines[index][0])
                    mapping[key] = value
                else:
                    mapping[key] = None
        return mapping, index

    def _parse_mapping(self, index: int, indent: int) -> Tuple[dict, int]:
        mapping = {}
        while index < len(self.lines):
            current_indent, text, lineno = self.lines[index]
            if current_indent < indent:
                break
            if current_indent > indent:
                raise YamlSubsetError(f"第 {lineno} 行缩进过深")
            if text.startswith("- "):
                break
            key, rest = _split_key_value(text, lineno)
            if key in mapping:
                raise YamlSubsetError(f"第 {lineno} 行重复的键: {key}")
            if rest:
                mapping[key] = _parse_scalar(rest)
                index += 1
            else:
                index += 1
                if index < len(self.lines) and self.lines[index][0] > indent:
                    value, index = self._parse_block(index, self.lines[index][0])
                    mapping[key] = value
                else:
                    mapping[key] = None
        return mapping, index


def _looks_like_mapping(payload: str) -> bool:
    try:
        _split_key_value(payload, 0)
    except YamlSubsetError:
        return False
    return True


def loads(text: str) -> Any:
    """解析受支持的 YAML 子集。"""
    lines: List[Tuple[int, str, int]] = []
    for lineno, raw in enumerate(text.splitlines(), start=1):
        if not raw.strip():
            continue
        stripped_left = raw.lstrip(" ")
        if stripped_left.startswith("\t"):
            raise YamlSubsetError(f"第 {lineno} 行使用制表符缩进")
        body = _strip_comment(stripped_left)
        if not body:
            continue
        if body in ("---", "...") or body.startswith("--- ") or body.startswith("... "):
            raise YamlSubsetError(f"第 {lineno} 行：不支持多文档标记")
        indent = len(raw) - len(stripped_left)
        lines.append((indent, body, lineno))
    return _Parser(lines).parse()


def load_file(path: str) -> Any:
    with open(path, "r", encoding="utf-8") as handle:
        return loads(handle.read())
