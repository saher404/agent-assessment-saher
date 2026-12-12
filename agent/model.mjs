// 模型适配器（T06）：真实 facade 与固定回放共用同一接口；输出按契约校验。
import { randomUUID } from "node:crypto";

import { assertSchema, validate } from "./validate.mjs";

export const ACTIONS = Object.freeze(["summarize", "read_previous", "read_change", "human_review"]);

export class ModelError extends Error {
  constructor(kind, message, details = {}) {
    super(message);
    this.name = "ModelError";
    this.kind = kind;
    this.details = details;
  }
}

function stripCodeFence(text) {
  const trimmed = String(text ?? "").trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenced ? fenced[1].trim() : trimmed;
}

function outputText(payload) {
  if (typeof payload.output_text === "string" && payload.output_text.trim() !== "") {
    return payload.output_text;
  }
  const parts = [];
  for (const item of payload.output ?? []) {
    for (const content of item.content ?? []) {
      if (typeof content.text === "string") parts.push(content.text);
    }
  }
  return parts.join("");
}

// 真实通道：daemon 的 OpenAI 兼容 facade（Responses wire，已在 T01 验证）。
export function createLiveAdapter({
  baseUrl,
  apiKey,
  model = process.env.BASELINE_MODEL || "deepseek-flash",
  timeoutMs = 60000,
  fetchImpl = fetch,
}) {
  if (typeof baseUrl !== "string" || baseUrl === "" || typeof apiKey !== "string" || apiKey === "") {
    throw new ModelError("configuration", "缺少模型通道配置（baseUrl/apiKey）");
  }
  const endpoint = `${baseUrl.replace(/\/+$/, "")}/responses`;

  return {
    name: "live",
    model,
    async generate(prompt, { system, maxOutputTokens = 2000 } = {}) {
      const callId = `model-${randomUUID()}`;
      const startedAt = new Date().toISOString();
      let response;
      try {
        response = await fetchImpl(endpoint, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model,
            input: [
              { role: "system", content: [{ type: "input_text", text: system ?? "" }] },
              { role: "user", content: [{ type: "input_text", text: prompt }] },
            ],
            max_output_tokens: maxOutputTokens,
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        const kind = error?.name === "AbortError" || error?.name === "TimeoutError" ? "timeout" : "unavailable";
        throw new ModelError(kind, `模型请求失败: ${error?.message ?? error}`, {
          callId,
          startedAt,
          finishedAt: new Date().toISOString(),
          model,
        });
      }
      const text = await response.text();
      const finishedAt = new Date().toISOString();
      if (!response.ok) {
        throw new ModelError(
          response.status === 401 || response.status === 403 ? "unauthorized" : "unavailable",
          `模型通道 HTTP ${response.status}`,
          { callId, startedAt, finishedAt, model }
        );
      }
      let payload;
      try {
        payload = JSON.parse(text);
      } catch {
        throw new ModelError("invalid_output", "模型通道响应不是 JSON", {
          callId,
          startedAt,
          finishedAt,
          model,
        });
      }
      // Upstream error/completion status must not be treated as usable output.
      if (typeof payload.status === "string" && payload.status !== "completed") {
        throw new ModelError("invalid_output", `模型响应未完成: ${payload.status}`, {
          callId,
          model: payload.model ?? model,
          responseId: payload.id ?? "",
          startedAt,
          finishedAt,
        });
      }
      return {
        callId,
        model: payload.model ?? model,
        responseId: payload.id ?? "",
        text: outputText(payload),
        finishReason: payload.status ?? "",
        usage: payload.usage ?? null,
        startedAt,
        finishedAt,
      };
    },
  };
}

// 固定回放：与真实适配器同接口，测试与离线评测使用。
export function createReplayAdapter(responses = []) {
  const queue = [...responses];
  let index = 0;
  return {
    name: "replay",
    async generate() {
      if (queue.length === 0) throw new ModelError("unavailable", "回放序列已用尽");
      const item = queue.shift();
      index += 1;
      const callId = item.callId ?? `replay-${index}`;
      if (item.error) {
        throw new ModelError(item.error, item.message ?? "回放错误", {
          callId,
          model: item.model ?? "replay-model",
          startedAt: "2026-12-09T02:05:00Z",
          finishedAt: "2026-12-09T02:05:01Z",
        });
      }
      return {
        callId,
        model: item.model ?? "replay-model",
        responseId: item.responseId ?? `replay-${index}`,
        text: item.text ?? JSON.stringify(item.plan ?? {}),
        finishReason: "completed",
        usage: item.usage ?? { total_tokens: 0 },
        startedAt: "2026-12-09T02:05:00Z",
        finishedAt: "2026-12-09T02:05:01Z",
      };
    },
  };
}

export function loadPlanSchema(schema) {
  assertSchema(schema);
  return schema;
}

export function loadAnalysisSchema(schema) {
  assertSchema(schema);
  return schema;
}

function callRecord(result) {
  return {
    call_id: result.callId,
    model: result.model,
    response_id: result.responseId,
    finish_reason: result.finishReason,
    started_at: result.startedAt,
    finished_at: result.finishedAt,
    outcome: "ok",
    error_class: null,
    usage: result.usage ?? null,
  };
}

function parsePlanText(result, label) {
  const rawText = result.text ?? "";
  try {
    return JSON.parse(stripCodeFence(rawText));
  } catch {
    throw new ModelError("invalid_output", `${label}不是合法 JSON`, {
      callId: result.callId,
      model: result.model,
      responseId: result.responseId,
      text: rawText.slice(0, 300),
      startedAt: result.startedAt,
      finishedAt: result.finishedAt,
    });
  }
}

function assertAnalysisConsistency(analysis, context) {
  const expected = new Set(context.checks.map((check) => check.asset_key));
  const seen = new Set();
  for (const finding of analysis.findings) {
    if (!expected.has(finding.asset_key)) {
      throw new ModelError("invalid_output", `模型分析了未提供的资产: ${finding.asset_key}`, {});
    }
    if (seen.has(finding.asset_key)) {
      throw new ModelError("invalid_output", `模型重复分析资产: ${finding.asset_key}`, {});
    }
    seen.add(finding.asset_key);
    const verdict = context.checks.find((check) => check.asset_key === finding.asset_key).verdict;
    const allowed = {
      VIOLATION: new Set(["confirmed_out_of_policy", "possible_out_of_policy"]),
      REVIEW: new Set(["possible_out_of_policy", "indeterminate"]),
      PASS: new Set(["compliant", "indeterminate"]),
    }[verdict];
    if (!allowed || !allowed.has(finding.exposure)) {
      throw new ModelError(
        "invalid_output",
        `模型结论与规则判定不一致: ${finding.asset_key} ${verdict} -> ${finding.exposure}`,
        {}
      );
    }
    for (const evidenceId of finding.evidence_ids) {
      if (!context.evidence_ids.includes(evidenceId)) {
        throw new ModelError("fabricated_evidence", `模型引用了未提供的证据: ${evidenceId}`, {
          fabricated: [evidenceId],
        });
      }
    }
  }
  if (seen.size !== expected.size) {
    throw new ModelError("invalid_output", "模型分析未覆盖全部检查项", {
      missing_assets: [...expected].filter((asset) => !seen.has(asset)),
    });
  }
}

// 研判阶段：模型只基于代码事实写分析，不改变规则判定与生命周期。
export async function analyzeFindings({ adapter, schema, systemPrompt, context }) {
  let result;
  try {
    result = await adapter.generate(`输入 JSON:\n${JSON.stringify(context, null, 2)}`, {
      system: systemPrompt,
    });
  } catch (error) {
    if (error instanceof ModelError) throw error;
    throw new ModelError("unavailable", String(error?.message ?? error), {});
  }
  const analysis = parsePlanText(result, "模型研判");
  try {
    validate(analysis, schema);
  } catch (error) {
    throw new ModelError("invalid_output", `模型研判不符合契约: ${error.message}`, {
      callId: result.callId,
      model: result.model,
      responseId: result.responseId,
      startedAt: result.startedAt,
      finishedAt: result.finishedAt,
    });
  }
  try {
    assertAnalysisConsistency(analysis, context);
  } catch (error) {
    if (error instanceof ModelError) {
      error.details = {
        ...(error.details ?? {}),
        callId: result.callId,
        model: result.model,
        responseId: result.responseId,
        startedAt: result.startedAt,
        finishedAt: result.finishedAt,
      };
      throw error;
    }
    throw error;
  }
  return { analysis, call: callRecord(result) };
}

// 调用模型并校验输出：动作白名单、证据引用真实存在、结构符合 schema。
export async function planNextStep({
  adapter,
  schema,
  systemPrompt,
  context,
  allowedActions,
  evidenceIds,
}) {
  let result;
  try {
    result = await adapter.generate(`输入 JSON:\n${JSON.stringify(context, null, 2)}`, {
      system: systemPrompt,
    });
  } catch (error) {
    if (error instanceof ModelError) throw error;
    throw new ModelError("unavailable", String(error?.message ?? error), {});
  }

  const rawText = result.text ?? "";
  let plan;
  try {
    plan = JSON.parse(stripCodeFence(rawText));
  } catch {
    throw new ModelError("invalid_output", "模型输出不是合法 JSON", {
      callId: result.callId,
      model: result.model,
      responseId: result.responseId,
      text: rawText.slice(0, 300),
      startedAt: result.startedAt,
      finishedAt: result.finishedAt,
    });
  }

  try {
    validate(plan, schema);
  } catch (error) {
    throw new ModelError("invalid_output", `模型输出不符合契约: ${error.message}`, {
      callId: result.callId,
      model: result.model,
      responseId: result.responseId,
      text: rawText.slice(0, 300),
      startedAt: result.startedAt,
      finishedAt: result.finishedAt,
    });
  }

  if (!allowedActions.includes(plan.action)) {
    throw new ModelError("invalid_output", `动作不在允许集合: ${plan.action}`, {
      callId: result.callId,
      model: result.model,
      responseId: result.responseId,
      text: rawText.slice(0, 300),
      startedAt: result.startedAt,
      finishedAt: result.finishedAt,
    });
  }
  const allowed = new Set(evidenceIds);
  const fabricated = (plan.evidence_ids ?? []).filter((id) => !allowed.has(id));
  if (fabricated.length > 0) {
    throw new ModelError("fabricated_evidence", `模型引用了未提供的证据 ID: ${fabricated.join(",")}`, {
      callId: result.callId,
      model: result.model,
      responseId: result.responseId,
      fabricated,
      startedAt: result.startedAt,
      finishedAt: result.finishedAt,
    });
  }

  return {
    plan,
    call: {
      call_id: result.callId,
      model: result.model,
      response_id: result.responseId,
      finish_reason: result.finishReason,
      started_at: result.startedAt,
      finished_at: result.finishedAt,
      outcome: "ok",
      error_class: null,
      usage: result.usage ?? null,
    },
  };
}
