"""受限 JSON Schema 校验器（Python 标准库约束下使用）。

只实现本项目 schema 用到的关键字；**载入 schema 时遇到未知关键字立即报错**，
避免出现"看起来校验了、其实被忽略"的假象。
"""

from __future__ import annotations

import json
import re
from typing import Any, Dict

ALLOWED_KEYWORDS = {
    "$schema",
    "$id",
    "title",
    "description",
    "type",
    "properties",
    "required",
    "additionalProperties",
    "items",
    "enum",
    "const",
    "oneOf",
    "anyOf",
    "minItems",
    "maxItems",
    "minLength",
    "maxLength",
    "pattern",
    "minimum",
    "maximum",
}

_ANNOTATIONS = {"$schema", "$id", "title", "description"}
_TYPES = {
    "object",
    "array",
    "string",
    "integer",
    "number",
    "boolean",
    "null",
}


class SchemaError(ValueError):
    """schema 本身不合法（例如使用了未实现的关键字）。"""


class ValidationError(ValueError):
    """实例不满足 schema。"""


def load_schema(path: str) -> Dict[str, Any]:
    with open(path, "r", encoding="utf-8") as handle:
        schema = json.load(handle)
    _check_schema(schema, path="$")
    return schema


def _check_schema(schema: Any, path: str) -> None:
    if not isinstance(schema, dict):
        raise SchemaError(f"{path}: schema 必须是对象")
    for keyword in schema:
        if keyword not in ALLOWED_KEYWORDS:
            raise SchemaError(f"{path}: 未实现的关键字 {keyword!r}")
    if "type" in schema:
        value = schema["type"]
        if value not in _TYPES:
            raise SchemaError(f"{path}.type: 不支持的类型 {value!r}")
    if "required" in schema:
        if not isinstance(schema["required"], list):
            raise SchemaError(f"{path}.required 必须是数组")
    if "properties" in schema:
        if not isinstance(schema["properties"], dict):
            raise SchemaError(f"{path}.properties 必须是对象")
        for name, sub in schema["properties"].items():
            _check_schema(sub, f"{path}.properties.{name}")
    if "additionalProperties" in schema:
        value = schema["additionalProperties"]
        if isinstance(value, dict):
            _check_schema(value, f"{path}.additionalProperties")
        elif not isinstance(value, bool):
            raise SchemaError(f"{path}.additionalProperties 必须是布尔或 schema")
    if "items" in schema:
        _check_schema(schema["items"], f"{path}.items")
    for keyword in ("oneOf", "anyOf"):
        if keyword in schema:
            if not isinstance(schema[keyword], list) or not schema[keyword]:
                raise SchemaError(f"{path}.{keyword} 必须是非空数组")
            for index, sub in enumerate(schema[keyword]):
                _check_schema(sub, f"{path}.{keyword}[{index}]")
    if "enum" in schema:
        if not isinstance(schema["enum"], list):
            raise SchemaError(f"{path}.enum 必须是数组")
    if "pattern" in schema:
        try:
            re.compile(schema["pattern"])
        except re.error as error:
            raise SchemaError(f"{path}.pattern 不是合法正则: {error}") from error


def _type_matches(instance: Any, expected: str) -> bool:
    if expected == "object":
        return isinstance(instance, dict)
    if expected == "array":
        return isinstance(instance, list)
    if expected == "string":
        return isinstance(instance, str)
    if expected == "integer":
        return isinstance(instance, int) and not isinstance(instance, bool)
    if expected == "number":
        return isinstance(instance, (int, float)) and not isinstance(instance, bool)
    if expected == "boolean":
        return isinstance(instance, bool)
    if expected == "null":
        return instance is None
    return False


def _fail(path: str, message: str) -> None:
    raise ValidationError(f"{path or '$'}: {message}")


def validate(instance: Any, schema: Dict[str, Any], path: str = "$") -> None:
    if "const" in schema and instance != schema["const"]:
        _fail(path, f"期望等于 {schema['const']!r}，实际为 {instance!r}")
    if "enum" in schema and instance not in schema["enum"]:
        _fail(path, f"取值 {instance!r} 不在 {schema['enum']!r} 中")
    if "type" in schema and not _type_matches(instance, schema["type"]):
        _fail(path, f"期望类型 {schema['type']}，实际为 {type(instance).__name__}")

    if isinstance(instance, str):
        if "minLength" in schema and len(instance) < schema["minLength"]:
            _fail(path, f"长度 {len(instance)} 小于 {schema['minLength']}")
        if "maxLength" in schema and len(instance) > schema["maxLength"]:
            _fail(path, f"长度 {len(instance)} 大于 {schema['maxLength']}")
        if "pattern" in schema and re.search(schema["pattern"], instance) is None:
            _fail(path, f"字符串 {instance!r} 不匹配 {schema['pattern']!r}")

    if isinstance(instance, (int, float)) and not isinstance(instance, bool):
        if "minimum" in schema and instance < schema["minimum"]:
            _fail(path, f"{instance} 小于 {schema['minimum']}")
        if "maximum" in schema and instance > schema["maximum"]:
            _fail(path, f"{instance} 大于 {schema['maximum']}")

    if isinstance(instance, dict):
        for required in schema.get("required", []):
            if required not in instance:
                _fail(path, f"缺少必需字段 {required!r}")
        properties = schema.get("properties", {})
        for name, value in instance.items():
            if name in properties:
                validate(value, properties[name], f"{path}.{name}")
            else:
                extra = schema.get("additionalProperties", True)
                if extra is False:
                    _fail(path, f"存在未声明的字段 {name!r}")
                elif isinstance(extra, dict):
                    validate(value, extra, f"{path}.{name}")

    if isinstance(instance, list):
        if "minItems" in schema and len(instance) < schema["minItems"]:
            _fail(path, f"元素数 {len(instance)} 小于 {schema['minItems']}")
        if "maxItems" in schema and len(instance) > schema["maxItems"]:
            _fail(path, f"元素数 {len(instance)} 大于 {schema['maxItems']}")
        if "items" in schema:
            for index, value in enumerate(instance):
                validate(value, schema["items"], f"{path}[{index}]")

    if "oneOf" in schema:
        matched = _count_matches(instance, schema["oneOf"])
        if matched != 1:
            _fail(path, f"oneOf 期望恰好匹配 1 个分支，实际 {matched}")
    if "anyOf" in schema:
        if _count_matches(instance, schema["anyOf"]) == 0:
            _fail(path, "anyOf 没有任何分支匹配")


def _count_matches(instance: Any, branches: list) -> int:
    matched = 0
    for branch in branches:
        try:
            validate(instance, branch)
        except ValidationError:
            continue
        matched += 1
    return matched
