// 模型研判（advisory）：只基于任务结果中的规则事实生成建议，不改变代码判定与生命周期。
// 只对手动触发的已成功任务调用模型，轮询/调度不会自动触发。
import { ModelClientError } from "./model-client.mjs";

export class AdvisoryError extends Error {
  constructor(kind, message) {
    super(message);
    this.name = "AdvisoryError";
    this.kind = kind;
  }
}

export const CONCLUSIONS = ["normal", "suspicious", "confirmed", "insufficient"];
export const PRIORITIES = ["high", "medium", "low"];

const SYSTEM_PROMPT = `你是安全运营研判助手。只依据给定的规则事实给出建议，用于辅助人工复核。
要求：
- 不声称执行过任何命令、不虚构证据、不引用未提供的规则 ID；
- 结论只是建议，最终判定由代码规则与人工决定；
- 输出严格 JSON，字段：conclusion（normal|suspicious|confirmed|insufficient）、confidence（low|medium|high）、
  summary（80-500 字中文）、evidence_refs（规则 ID 数组）、advice（数组，1-5 项，每项 {action, priority: high|medium|low,
  rationale, requires_approval: true|false}）；
- 证据不足时 conclusion 用 insufficient，并说明缺什么。`;

export function buildAdvisoryInput(task, hostId) {
  const host = task?.hosts?.[hostId];
  if (!host) throw new AdvisoryError("invalid_input", `任务不包含主机 ${hostId}`);
  if (host.status !== "succeeded" || !host.result) {
    throw new AdvisoryError("conflict", `主机状态为 ${host.status}，只有成功任务可研判`);
  }
  const result = host.result;
  const findings = Array.isArray(result.findings) ? result.findings : [];
  return {
    workflow: task.workflow,
    task_id: task.taskId,
    host_id: hostId,
    platform: result.platform ?? null,
    counts: result.counts ?? null,
    rules_version: result.rules_version ?? null,
    coverage: result.coverage ?? null,
    findings: findings.map((item) => ({ rule_id: item.rule_id, status: item.status })),
    rule_ids: findings.map((item) => item.rule_id),
    limitations: [
      "只读采集，未包含进程命令行、文件内容或登录历史",
      "模型建议不改变规则判定与生命周期",
    ],
  };
}

function extractJsonObject(text) {
  const start = text.indexOf("{");
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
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
      if (depth === 0) return text.slice(start, index + 1);
    }
  }
  return null;
}

function parseJson(text) {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const candidates = [trimmed];
  const extracted = extractJsonObject(trimmed);
  if (extracted && extracted !== trimmed) candidates.push(extracted);
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      // 尝试下一个候选
    }
  }
  throw new AdvisoryError("invalid_output", "模型输出不是合法 JSON");
}

export function validateAdvisory(value, ruleIds) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new AdvisoryError("invalid_output", "研判结果必须是对象");
  }
  if (!CONCLUSIONS.includes(value.conclusion)) throw new AdvisoryError("invalid_output", `非法 conclusion: ${value.conclusion}`);
  if (!["low", "medium", "high"].includes(value.confidence)) throw new AdvisoryError("invalid_output", "非法 confidence");
  if (typeof value.summary !== "string" || value.summary.length < 20 || value.summary.length > 800) {
    throw new AdvisoryError("invalid_output", "summary 长度不合法");
  }
  const refs = Array.isArray(value.evidence_refs) ? value.evidence_refs : [];
  for (const ref of refs) {
    if (!ruleIds.includes(ref)) throw new AdvisoryError("invalid_output", `引用了未提供的规则: ${ref}`);
  }
  const advice = Array.isArray(value.advice) ? value.advice : [];
  if (advice.length === 0 || advice.length > 5) throw new AdvisoryError("invalid_output", "advice 数量不合法");
  for (const item of advice) {
    if (!item || typeof item.action !== "string" || item.action.length < 2 || item.action.length > 200) {
      throw new AdvisoryError("invalid_output", "advice.action 不合法");
    }
    if (!PRIORITIES.includes(item.priority)) throw new AdvisoryError("invalid_output", "advice.priority 不合法");
    if (typeof item.rationale !== "string" || item.rationale.length < 5 || item.rationale.length > 400) {
      throw new AdvisoryError("invalid_output", "advice.rationale 不合法");
    }
    if (item.requires_approval !== true && item.requires_approval !== false) {
      throw new AdvisoryError("invalid_output", "advice.requires_approval 必须是布尔值");
    }
  }
  return {
    conclusion: value.conclusion,
    confidence: value.confidence,
    summary: value.summary,
    evidence_refs: refs,
    advice,
  };
}

export async function reviewTask({ adapter, task, hostId, now = () => new Date().toISOString() }) {
  if (!adapter) throw new AdvisoryError("configuration", "未配置模型通道");
  const input = buildAdvisoryInput(task, hostId);
  const user = `规则事实如下（JSON）：\n${JSON.stringify(input)}\n只输出 JSON。`;
  let result;
  try {
    result = await adapter.generate({ system: SYSTEM_PROMPT, user });
  } catch (error) {
    if (error instanceof ModelClientError) throw new AdvisoryError(error.kind, error.message);
    throw new AdvisoryError("unavailable", `模型调用失败: ${error.message}`);
  }
  const advisory = validateAdvisory(parseJson(result.text), input.rule_ids);
  return {
    advisory,
    call: {
      model: result.model ?? adapter.model ?? null,
      response_id: result.responseId ?? null,
      started_at: result.startedAt ?? null,
      finished_at: result.finishedAt ?? null,
      generated_at: now(),
      usage: result.usage ?? null,
    },
  };
}
