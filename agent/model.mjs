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
    async generate(prompt, { system } = {}) {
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
            max_output_tokens: 2000,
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
          `模型通道 HTTP ${response.status}: ${text.slice(0, 200)}`,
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
