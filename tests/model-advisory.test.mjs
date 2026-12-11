import assert from "node:assert/strict";
import test from "node:test";

import { AdvisoryError, buildAdvisoryInput, reviewTask, validateAdvisory } from "../server/model-advisory.mjs";

function taskWith(hostStatus = "succeeded", result = null) {
  return {
    taskId: "task-1",
    workflow: "baseline",
    hostIds: ["lab-a"],
    hosts: {
      "lab-a": {
        status: hostStatus,
        result:
          result ??
          {
            platform: { id: "ubuntu", version: "24.04", eol: false },
            counts: { pass: 1, fail: 1 },
            rules_version: "baseline-rules-v1",
            coverage: { ssh: "ok" },
            findings: [
              { rule_id: "SSH-001", status: "fail" },
              { rule_id: "AUTH-001", status: "pass" },
            ],
          },
      },
    },
  };
}

const VALID = {
  conclusion: "suspicious",
  confidence: "medium",
  summary: "SSH 允许 root 登录属于真实偏差，但未发现其他异常，需要人工确认该主机的管理方式。",
  evidence_refs: ["SSH-001"],
  advice: [
    {
      action: "确认 root 直连是否为主机既定管理方式",
      priority: "medium",
      rationale: "SSH-001 失败且其余规则正常",
      requires_approval: true,
    },
  ],
};

function adapterReturning(text, model = "fake-model") {
  return {
    model,
    async generate() {
      return { text, model, responseId: "resp-1", startedAt: "t0", finishedAt: "t1" };
    },
  };
}

test("合法研判通过校验并返回调用信息", async () => {
  const result = await reviewTask({
    adapter: adapterReturning(JSON.stringify(VALID)),
    task: taskWith(),
    hostId: "lab-a",
  });
  assert.equal(result.advisory.conclusion, "suspicious");
  assert.equal(result.call.model, "fake-model");
  assert.equal(result.call.response_id, "resp-1");
});

test("前后带说明文字的 JSON 可被提取", async () => {
  const wrapped = `分析如下：\n${JSON.stringify(VALID)}\n以上为建议。`;
  const result = await reviewTask({ adapter: adapterReturning(wrapped), task: taskWith(), hostId: "lab-a" });
  assert.equal(result.advisory.conclusion, "suspicious");
});

test("伪造规则引用被拒绝", async () => {
  const bad = { ...VALID, evidence_refs: ["SSH-999"] };
  await assert.rejects(
    reviewTask({ adapter: adapterReturning(JSON.stringify(bad)), task: taskWith(), hostId: "lab-a" }),
    (error) => error instanceof AdvisoryError && error.kind === "invalid_output"
  );
});

test("非法结论与缺审批字段被拒绝", async () => {
  await assert.rejects(
    reviewTask({ adapter: adapterReturning(JSON.stringify({ ...VALID, conclusion: "pwned" })), task: taskWith(), hostId: "lab-a" }),
    (error) => error.kind === "invalid_output"
  );
  const noApproval = { ...VALID, advice: [{ ...VALID.advice[0], requires_approval: "yes" }] };
  await assert.rejects(
    reviewTask({ adapter: adapterReturning(JSON.stringify(noApproval)), task: taskWith(), hostId: "lab-a" }),
    (error) => error.kind === "invalid_output"
  );
});

test("非成功任务不允许研判", () => {
  assert.throws(() => buildAdvisoryInput(taskWith("failed"), "lab-a"), (error) => error.kind === "conflict");
});

test("校验函数拒绝缺字段与超长摘要", () => {
  assert.throws(() => validateAdvisory({ ...VALID, summary: "短" }, ["SSH-001"]), (error) => error.kind === "invalid_output");
  assert.throws(() => validateAdvisory({ ...VALID, advice: [] }, ["SSH-001"]), (error) => error.kind === "invalid_output");
});
