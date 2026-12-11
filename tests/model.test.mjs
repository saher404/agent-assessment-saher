// T06 模型适配器测试：真实通道形状、回放通道、契约校验与错误分类。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  ModelError,
  createLiveAdapter,
  createReplayAdapter,
  loadPlanSchema,
  planNextStep,
} from "../agent/model.mjs";
import { assertSchema } from "../agent/validate.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const planSchema = loadPlanSchema(
  JSON.parse(readFileSync(path.join(ROOT, "schemas", "model-plan.schema.json"), "utf8"))
);

const SYSTEM = "system prompt";
const CONTEXT = { case: { snapshot_id: "lab-a-000004" }, checks: [], allowed_actions: [], evidence_ids: [] };
const ALLOWED = ["summarize", "read_previous", "human_review"];
const EVIDENCE = ["lab-a-000004"];

async function planWith(adapter, overrides = {}) {
  return planNextStep({
    adapter,
    schema: planSchema,
    systemPrompt: SYSTEM,
    context: CONTEXT,
    allowedActions: overrides.allowedActions ?? ALLOWED,
    evidenceIds: overrides.evidenceIds ?? EVIDENCE,
  });
}

test("回放通道：合法计划通过校验并保留调用标识", async () => {
  const adapter = createReplayAdapter([
    { plan: { action: "summarize", reason: "证据已足够", evidence_ids: ["lab-a-000004"], missing: [] } },
  ]);
  const { plan, call } = await planWith(adapter);
  assert.equal(plan.action, "summarize");
  assert.equal(call.outcome, "ok");
  assert.ok(call.call_id);
  assert.ok(call.response_id);
});

test("非法 JSON → invalid_output", async () => {
  const adapter = createReplayAdapter([{ text: "这不是 JSON" }]);
  await assert.rejects(planWith(adapter), (error) => {
    assert.ok(error instanceof ModelError);
    assert.equal(error.kind, "invalid_output");
    assert.ok(error.details.callId);
    return true;
  });
});

test("伪造证据 ID → fabricated_evidence", async () => {
  const adapter = createReplayAdapter([
    { plan: { action: "read_previous", reason: "x", evidence_ids: ["lab-a-999999"], missing: [] } },
  ]);
  await assert.rejects(planWith(adapter), (error) => {
    assert.equal(error.kind, "fabricated_evidence");
    assert.deepEqual(error.details.fabricated, ["lab-a-999999"]);
    return true;
  });
});

test("动作不在允许集合 → invalid_output", async () => {
  const adapter = createReplayAdapter([
    { plan: { action: "read_change", reason: "x", evidence_ids: ["lab-a-000004"], missing: [] } },
  ]);
  await assert.rejects(planWith(adapter), (error) => error.kind === "invalid_output");
});

test("额外字段（例如建议 URL）→ invalid_output", async () => {
  const adapter = createReplayAdapter([
    {
      plan: {
        action: "summarize",
        reason: "x",
        evidence_ids: ["lab-a-000004"],
        missing: [],
        url: "https://example.invalid/",
      },
    },
  ]);
  await assert.rejects(planWith(adapter), (error) => error.kind === "invalid_output");
});

test("代码块包裹的 JSON 可以解析", async () => {
  const adapter = createReplayAdapter([
    {
      text: '```json\n{"action":"human_review","reason":"q","evidence_ids":[],"missing":["owner"]}\n```',
    },
  ]);
  const { plan } = await planWith(adapter);
  assert.equal(plan.action, "human_review");
});

test("回放错误按分类抛出", async () => {
  const adapter = createReplayAdapter([{ error: "timeout", message: "模型超时" }]);
  await assert.rejects(planWith(adapter), (error) => error.kind === "timeout");
});

test("真实适配器：成功解析 Responses 形状", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return {
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          id: "resp-123",
          model: "deepseek-flash",
          status: "completed",
          output: [
            {
              content: [
                {
                  type: "output_text",
                  text: '{"action":"summarize","reason":"ok","evidence_ids":["lab-a-000004"],"missing":[]}',
                },
              ],
            },
          ],
          usage: { total_tokens: 120 },
        }),
    };
  };
  const adapter = createLiveAdapter({ baseUrl: "http://facade", apiKey: "token", model: "deepseek-flash", fetchImpl });
  const { plan, call } = await planWith(adapter);
  assert.equal(plan.action, "summarize");
  assert.equal(call.response_id, "resp-123");
  assert.equal(call.model, "deepseek-flash");
  assert.equal(calls[0].url, "http://facade/responses");
  assert.equal(calls[0].body.model, "deepseek-flash");
});

test("真实适配器：超时归类为 timeout", async () => {
  const fetchImpl = async () => {
    const error = new Error("timed out");
    error.name = "TimeoutError";
    throw error;
  };
  const adapter = createLiveAdapter({ baseUrl: "http://facade", apiKey: "token", fetchImpl });
  await assert.rejects(planWith(adapter), (error) => {
    assert.equal(error.kind, "timeout");
    assert.ok(error.details.callId);
    return true;
  });
});

test("真实适配器：401 归类为 unauthorized", async () => {
  const fetchImpl = async () => ({ ok: false, status: 401, text: async () => "denied" });
  const adapter = createLiveAdapter({ baseUrl: "http://facade", apiKey: "token", fetchImpl });
  await assert.rejects(planWith(adapter), (error) => error.kind === "unauthorized");
});

test("schema 载入 fail-closed", () => {
  assert.throws(() => assertSchema({ type: "object", format: "date-time" }));
});

test("真实适配器：错误响应正文不进入异常消息", async () => {
  const fetchImpl = async () => ({
    ok: false,
    status: 500,
    text: async () => "upstream-body-with-secret-token-value",
  });
  const adapter = createLiveAdapter({ baseUrl: "http://facade", apiKey: "token", fetchImpl });
  await assert.rejects(planWith(adapter), (error) => {
    assert.equal(error.kind, "unavailable");
    assert.ok(!String(error.message).includes("upstream-body"));
    assert.ok(!String(error.message).includes("secret-token-value"));
    return true;
  });
});

test("真实适配器：未完成状态即使文本可解析也拒绝", async () => {
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    text: async () =>
      JSON.stringify({
        id: "resp-failed",
        status: "failed",
        output: [
          {
            content: [
              {
                type: "output_text",
                text: '{"action":"summarize","reason":"ok","evidence_ids":["lab-a-000004"],"missing":[]}',
              },
            ],
          },
        ],
      }),
  });
  const adapter = createLiveAdapter({ baseUrl: "http://facade", apiKey: "token", fetchImpl });
  await assert.rejects(planWith(adapter), (error) => {
    assert.equal(error.kind, "invalid_output");
    assert.ok(String(error.message).includes("failed"));
    return true;
  });
});
