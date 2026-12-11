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

export function loadTriageAnalysisSchema(schema) {
  assertSchema(schema);
  return schema;
}

function stripCodeFence(text) {
  const trimmed = String(text ?? "").trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenced ? fenced[1].trim() : trimmed;
}

function extractJsonObjects(text) {
  const results = [];
  for (let cursor = 0; cursor < text.length; cursor += 1) {
    if (text[cursor] !== "{") continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let index = cursor; index < text.length; index += 1) {
      const char = text[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === '"') inString = false;
        continue;
      }
      if (char === '"') inString = true;
      else if (char === "{") depth += 1;
      else if (char === "}") {
        depth -= 1;
        if (depth === 0) {
          results.push(text.slice(cursor, index + 1));
          cursor = index;
          break;
        }
      }
    }
  }
  return results;
}

function parseJsonText(result) {
  const raw = result.text ?? "";
  const candidates = [stripCodeFence(raw), ...extractJsonObjects(raw)];
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      // 尝试下一个候选
    }
  }
  throw new ModelError(
    "invalid_output",
    `模型研判不是合法 JSON（长度 ${raw.length}，finish_reason=${result.finishReason ?? "unknown"}）`,
    {
    callId: result.callId,
    model: result.model,
    responseId: result.responseId,
    text: raw.slice(0, 300),
    startedAt: result.startedAt,
    finishedAt: result.finishedAt,
  });
}

function callRecord(result) {
  return {
    call_id: result.callId,
    model: result.model,
    response_id: result.responseId,
    finish_reason: result.finishReason ?? "completed",
    started_at: result.startedAt,
    finished_at: result.finishedAt,
    outcome: "ok",
    error_class: null,
    usage: result.usage ?? null,
  };
}

function allowedRef(ref, evidenceIds) {
  const base = String(ref).split("#")[0];
  return evidenceIds.includes(ref) || evidenceIds.includes(base);
}

export function buildTriageAnalysisContext({ caseDocument, evaluation, evidenceIds, investigation = null }) {
  return {
    case: {
      case_id: caseDocument.case_id,
      host_id: caseDocument.host_id,
      revision: caseDocument.revision,
      window: caseDocument.window,
    },
    code_verdict: evaluation.verdict,
    rule_id: evaluation.rule_id,
    coverage: evaluation.coverage,
    clock: evaluation.clock,
    gaps: evaluation.gaps.map((gap) => ({ code: gap.code, detail: gap.detail })),
    timeline: evaluation.timeline.map((item) => ({
      observed_at: item.observed_at,
      event_type: item.event_type,
      result: item.result,
      account_ref: item.account_ref,
      session_ref: item.session_ref,
      audit_session_ref: item.audit_session_ref,
      source_ref: item.source_ref,
      source_scope: item.source_scope,
      command_class: item.command_class,
      evidence_ref: item.evidence_ref,
    })),
    logins: evaluation.logins,
    actions: evaluation.actions,
    authorizations: evaluation.authorizations,
    signals: evaluation.signals,
    evidence_ids: evidenceIds,
    investigation,
    known_limitations: [
      "输入为脱敏事实摘要，不含原始日志、完整 IP、命令行原文",
      "auditd 未启用或日志轮转时，会话归属与覆盖存在边界",
    ],
  };
}

const RISKY_ACTION = /隔离|封禁|禁用|删除|杀进程|重启|下线|阻断|改密|重置/;

function assertAnalysisConsistency(analysis, context) {
  for (const item of analysis.recommended_actions ?? []) {
    for (const ref of item.evidence_refs ?? []) {
      if (!allowedRef(ref, context.evidence_ids)) {
        throw new ModelError("fabricated_evidence", `处置建议引用了未提供的证据: ${ref}`, { fabricated: [ref] });
      }
    }
    if (RISKY_ACTION.test(item.action) && item.approval_required !== true) {
      throw new ModelError(
        "invalid_output",
        `高风险处置必须先经人工批准: ${item.action.slice(0, 40)}`,
        {}
      );
    }
  }
  for (const item of analysis.session_attribution) {
    for (const ref of item.evidence_refs) {
      if (!allowedRef(ref, context.evidence_ids)) {
        throw new ModelError("fabricated_evidence", `模型引用了未提供的证据: ${ref}`, {
          fabricated: [ref],
        });
      }
    }
  }
  if (typeof analysis.conclusion_statement !== "string" || analysis.conclusion_statement.trim().length < 20) {
    throw new ModelError("invalid_output", "缺少面向值班人员的结论陈述", {});
  }
  if (analysis.impact_assessment.level === "confirmed" && context.code_verdict !== "confirmed") {
    throw new ModelError(
      "invalid_output",
      `模型影响判断与代码判定不一致: ${context.code_verdict} -> confirmed`,
      {}
    );
  }
  if (analysis.proposed_verdict !== context.code_verdict && analysis.verdict_alignment.agrees === true) {
    throw new ModelError("invalid_output", "模型建议结论与代码判定不同，但 verdict_alignment 声称一致", {});
  }
  if (analysis.verdict_alignment.agrees === false && analysis.verdict_alignment.comment.trim() === "") {
    throw new ModelError("invalid_output", "模型不同意代码判定时必须说明具体分歧", {});
  }
}

export async function analyzeTriage({ adapter, schema, systemPrompt, context }) {
  let result;
  try {
    result = await adapter.generate(`输入 JSON:\n${JSON.stringify(context, null, 2)}`, {
      system: systemPrompt,
    });
  } catch (error) {
    if (error instanceof ModelError) throw error;
    throw new ModelError("unavailable", String(error?.message ?? error), {});
  }
  const analysis = parseJsonText(result);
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

function assertPlanHypotheses(plan, evidenceIds) {
  for (const item of plan.hypotheses ?? []) {
    for (const ref of item.evidence_refs ?? []) {
      if (!allowedRef(ref, evidenceIds)) {
        throw new ModelError("fabricated_evidence", `假设引用了未提供的证据: ${ref}`, { fabricated: [ref] });
      }
    }
  }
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
    assertPlanHypotheses(plan, evidenceIds);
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
