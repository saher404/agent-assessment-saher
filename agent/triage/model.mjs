// 应急研判的模型适配：复用 T06 的真实/回放通道与契约校验，但校验证据引用而非证据 ID。
import { randomUUID } from "node:crypto";

import { ModelError } from "../model.mjs";
import { assertSchema, validate } from "../validate.mjs";

export const TRIAGE_ACTIONS = Object.freeze([
  "read_activity",
  "read_maintenance",
  "summarize",
  "human_review",
]);

export function loadTriagePlanSchema(schema) {
  assertSchema(schema);
  return schema;
}

function stripCodeFence(text) {
  const trimmed = String(text ?? "").trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenced ? fenced[1].trim() : trimmed;
}

export function buildTriageContext({ caseDocument, evaluation, evidenceIds, allowedActions }) {
  return {
    case: {
      case_id: caseDocument.case_id,
      host_id: caseDocument.host_id,
      revision: caseDocument.revision,
      window: caseDocument.window,
    },
    verdict: evaluation.verdict,
    rule_id: evaluation.rule_id,
    coverage: evaluation.coverage,
    gaps: evaluation.gaps.map((gap) => ({ code: gap.code, detail: gap.detail })),
    allowed_actions: allowedActions,
    evidence_ids: evidenceIds,
  };
}

export function validateTriagePlan(plan, { allowedActions, evidenceRefs }) {
  if (!allowedActions.includes(plan.action)) {
    throw new ModelError("invalid_output", `动作不在允许集合: ${plan.action}`, {});
  }
  const known = new Set(evidenceRefs);
  const fabricated = [];
  for (const ref of plan.evidence_refs ?? []) {
    const base = String(ref).split("#")[0];
    if (!known.has(ref) && !known.has(base)) fabricated.push(ref);
  }
  if (fabricated.length > 0) {
    throw new ModelError("fabricated_evidence", `模型引用了未提供的证据: ${fabricated.join(",")}`, {
      fabricated,
    });
  }
  return plan;
}

export async function planTriage({
  adapter,
  schema,
  systemPrompt,
  caseDocument,
  evaluation,
  evidenceIds,
  allowedActions,
}) {
  const context = buildTriageContext({ caseDocument, evaluation, evidenceIds, allowedActions });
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

  try {
    validateTriagePlan(plan, { allowedActions, evidenceRefs: evidenceIds });
  } catch (error) {
    throw new ModelError(error.kind ?? "invalid_output", error.message, {
      callId: result.callId,
      model: result.model,
      responseId: result.responseId,
      fabricated: error.details?.fabricated,
      startedAt: result.startedAt,
      finishedAt: result.finishedAt,
    });
  }

  return {
    plan,
    call: {
      call_id: result.callId ?? `model-${randomUUID()}`,
      model: result.model,
      response_id: result.responseId,
      action: plan.action,
      finish_reason: result.finishReason ?? "completed",
      started_at: result.startedAt,
      finished_at: result.finishedAt,
      outcome: "ok",
      error_class: null,
      usage: result.usage ?? null,
    },
  };
}
