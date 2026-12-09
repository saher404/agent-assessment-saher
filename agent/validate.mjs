// 受限 JSON Schema 校验器（Node 侧），与 Python 采集器保持同样的关键字子集。
// 载入 schema 时遇到未实现的关键字立即报错，避免"看起来校验了"。

const ANNOTATIONS = new Set(["$schema", "$id", "title", "description"]);
const TYPES = new Set(["object", "array", "string", "integer", "number", "boolean", "null"]);
const KEYWORDS = new Set([
  ...ANNOTATIONS,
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
]);

export class SchemaError extends Error {}
export class ValidationError extends Error {}

export function assertSchema(schema, path = "$") {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    throw new SchemaError(`${path}: schema 必须是对象`);
  }
  for (const keyword of Object.keys(schema)) {
    if (!KEYWORDS.has(keyword)) throw new SchemaError(`${path}: 未实现的关键字 ${keyword}`);
  }
  if (schema.type !== undefined && !TYPES.has(schema.type)) {
    throw new SchemaError(`${path}.type: 不支持的类型 ${String(schema.type)}`);
  }
  if (schema.properties !== undefined) {
    if (!schema.properties || typeof schema.properties !== "object") {
      throw new SchemaError(`${path}.properties 必须是对象`);
    }
    for (const [name, sub] of Object.entries(schema.properties)) {
      assertSchema(sub, `${path}.properties.${name}`);
    }
  }
  if (schema.additionalProperties !== undefined) {
    if (typeof schema.additionalProperties === "object") {
      assertSchema(schema.additionalProperties, `${path}.additionalProperties`);
    } else if (typeof schema.additionalProperties !== "boolean") {
      throw new SchemaError(`${path}.additionalProperties 必须是布尔或 schema`);
    }
  }
  if (schema.items !== undefined) assertSchema(schema.items, `${path}.items`);
  for (const keyword of ["oneOf", "anyOf"]) {
    if (schema[keyword] !== undefined) {
      if (!Array.isArray(schema[keyword]) || schema[keyword].length === 0) {
        throw new SchemaError(`${path}.${keyword} 必须是非空数组`);
      }
      schema[keyword].forEach((sub, index) => assertSchema(sub, `${path}.${keyword}[${index}]`));
    }
  }
  if (schema.enum !== undefined && !Array.isArray(schema.enum)) {
    throw new SchemaError(`${path}.enum 必须是数组`);
  }
  if (schema.required !== undefined && !Array.isArray(schema.required)) {
    throw new SchemaError(`${path}.required 必须是数组`);
  }
  if (schema.pattern !== undefined) {
    try {
      new RegExp(schema.pattern);
    } catch (error) {
      throw new SchemaError(`${path}.pattern 不是合法正则: ${error.message}`);
    }
  }
}

function matchesType(value, expected) {
  switch (expected) {
    case "object":
      return value !== null && typeof value === "object" && !Array.isArray(value);
    case "array":
      return Array.isArray(value);
    case "string":
      return typeof value === "string";
    case "integer":
      return Number.isInteger(value);
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "boolean":
      return typeof value === "boolean";
    case "null":
      return value === null;
    default:
      return false;
  }
}

function deepEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function fail(path, message) {
  throw new ValidationError(`${path || "$"}: ${message}`);
}

export function validate(value, schema, path = "$") {
  if (schema.const !== undefined && !deepEqual(value, schema.const)) {
    fail(path, `期望等于 ${JSON.stringify(schema.const)}`);
  }
  if (schema.enum !== undefined && !schema.enum.some((item) => deepEqual(item, value))) {
    fail(path, `取值 ${JSON.stringify(value)} 不在枚举内`);
  }
  if (schema.type !== undefined && !matchesType(value, schema.type)) {
    fail(path, `期望类型 ${schema.type}`);
  }
  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength) fail(path, "长度过短");
    if (schema.maxLength !== undefined && value.length > schema.maxLength) fail(path, "长度过长");
    if (schema.pattern !== undefined && !new RegExp(schema.pattern).test(value)) {
      fail(path, `不匹配 ${schema.pattern}`);
    }
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) fail(path, "小于最小值");
    if (schema.maximum !== undefined && value > schema.maximum) fail(path, "大于最大值");
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) fail(path, "元素过少");
    if (schema.maxItems !== undefined && value.length > schema.maxItems) fail(path, "元素过多");
    if (schema.items !== undefined) {
      value.forEach((item, index) => validate(item, schema.items, `${path}[${index}]`));
    }
  }
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    for (const name of schema.required ?? []) {
      if (!(name in value)) fail(path, `缺少必需字段 ${name}`);
    }
    const properties = schema.properties ?? {};
    for (const [name, item] of Object.entries(value)) {
      if (properties[name] !== undefined) {
        validate(item, properties[name], `${path}.${name}`);
      } else if (schema.additionalProperties === false) {
        fail(path, `存在未声明字段 ${name}`);
      } else if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
        validate(item, schema.additionalProperties, `${path}.${name}`);
      }
    }
  }
  if (schema.oneOf !== undefined) {
    const matched = schema.oneOf.filter((branch) => {
      try {
        validate(value, branch);
        return true;
      } catch {
        return false;
      }
    }).length;
    if (matched !== 1) fail(path, `oneOf 期望恰好 1 个分支匹配，实际 ${matched}`);
  }
  if (schema.anyOf !== undefined) {
    const matched = schema.anyOf.some((branch) => {
      try {
        validate(value, branch);
        return true;
      } catch {
        return false;
      }
    });
    if (!matched) fail(path, "anyOf 没有任何分支匹配");
  }
}
