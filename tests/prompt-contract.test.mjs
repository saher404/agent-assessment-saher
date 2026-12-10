// 提示词契约：两份系统提示词必须覆盖 schema 中的动作/字段，且不出现对方的动作。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const baselinePrompt = readFileSync(path.join(ROOT, "agent", "prompts", "triage.md"), "utf8");
const triagePrompt = readFileSync(path.join(ROOT, "agent", "triage", "prompts", "triage.md"), "utf8");
const baselineAnalysis = readFileSync(path.join(ROOT, "agent", "prompts", "analysis.md"), "utf8");
const triageAnalysis = readFileSync(path.join(ROOT, "agent", "triage", "prompts", "analysis.md"), "utf8");
const baselineSchema = JSON.parse(
  readFileSync(path.join(ROOT, "schemas", "model-plan.schema.json"), "utf8")
);
const triageSchema = JSON.parse(
  readFileSync(path.join(ROOT, "schemas", "triage-plan.schema.json"), "utf8")
);
const baselineAnalysisSchema = JSON.parse(
  readFileSync(path.join(ROOT, "schemas", "baseline-analysis.schema.json"), "utf8")
);
const triageAnalysisSchema = JSON.parse(
  readFileSync(path.join(ROOT, "schemas", "triage-analysis.schema.json"), "utf8")
);

function assertContract(prompt, schema, name) {
  for (const action of schema.properties.action.enum) {
    assert.ok(prompt.includes(`\`${action}\``), `${name} 提示词缺少动作 ${action}`);
  }
  for (const field of schema.required) {
    assert.ok(prompt.includes(`\`${field}\``), `${name} 提示词缺少字段 ${field}`);
  }
  assert.ok(prompt.includes("严格 JSON"), `${name} 提示词缺少“严格 JSON”约束`);
  assert.ok(prompt.includes("自检"), `${name} 提示词缺少输出前自检`);
  assert.ok(prompt.includes("不得"), `${name} 提示词缺少禁止事项`);
}

test("基线提示词覆盖基线计划契约", () => {
  assertContract(baselinePrompt, baselineSchema, "基线");
  assert.ok(!baselinePrompt.includes("`read_activity`"), "基线提示词不应出现应急动作");
  assert.ok(!baselinePrompt.includes("`read_maintenance`"), "基线提示词不应出现应急动作");
  assert.ok(baselinePrompt.includes("不影响最终结论"), "基线提示词缺少边界声明");
});

test("应急提示词覆盖应急计划契约", () => {
  assertContract(triagePrompt, triageSchema, "应急");
  assert.ok(!triagePrompt.includes("`read_previous`"), "应急提示词不应出现基线动作");
  assert.ok(!triagePrompt.includes("`read_change`"), "应急提示词不应出现基线动作");
  assert.ok(triagePrompt.includes("verdict"), "应急提示词缺少 verdict 只读边界");
  assert.ok(triagePrompt.includes("不能改变 verdict"), "应急提示词缺少判定边界");
});

test("两份研判提示词覆盖研判契约", () => {
  for (const [name, prompt, schema] of [
    ["基线研判", baselineAnalysis, baselineAnalysisSchema],
    ["应急研判", triageAnalysis, triageAnalysisSchema],
  ]) {
    for (const field of schema.required) {
      assert.ok(prompt.includes(`\`${field}\``), `${name}提示词缺少字段 ${field}`);
    }
    assert.ok(prompt.includes("严格 JSON"), `${name}提示词缺少严格 JSON 约束`);
    assert.ok(prompt.includes("自检"), `${name}提示词缺少输出前自检`);
    assert.ok(prompt.includes("不得"), `${name}提示词缺少禁止事项`);
  }
  assert.ok(baselineAnalysis.includes("公网可达性"), "基线研判缺少可达性边界");
  assert.ok(triageAnalysis.includes("code_verdict"), "应急研判缺少代码判定边界");
  assert.ok(triageAnalysis.includes("impact_assessment"), "应急研判缺少影响判断字段");
});
