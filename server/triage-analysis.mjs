// 控制面 host-triage 分析：复用现有 triage 规则与研判提示，不改变判定权。
// 证据包来自目标机 Agent（只含白名单字段）；模型只在手动触发时调用。
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { analyzeTriage, buildTriageAnalysisContext, loadTriageAnalysisSchema } from "../agent/triage/model.mjs";
import { evaluateTriage, loadTriageRules } from "../agent/triage/rules.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const RULES = loadTriageRules(path.join(ROOT, "knowledge", "triage-rules.yml"));
const SCHEMA = loadTriageAnalysisSchema(
  JSON.parse(readFileSync(path.join(ROOT, "schemas", "triage-analysis.schema.json"), "utf8"))
);
const PROMPT = readFileSync(path.join(ROOT, "agent", "triage", "prompts", "analysis.md"), "utf8");

export class TriageAnalysisError extends Error {
  constructor(kind, message) {
    super(message);
    this.name = "TriageAnalysisError";
    this.kind = kind;
  }
}

function caseDocumentOf(result) {
  if (!result || result.kind !== "triage_evidence") {
    throw new TriageAnalysisError("invalid_input", "任务结果不是 triage_evidence");
  }
  if (typeof result.case_id !== "string" || typeof result.host_id !== "string") {
    throw new TriageAnalysisError("invalid_input", "证据缺少 case_id/host_id");
  }
  if (!result.window || typeof result.window.start !== "string" || typeof result.window.end !== "string") {
    throw new TriageAnalysisError("invalid_input", "证据缺少窗口");
  }
  return {
    case_id: result.case_id,
    host_id: result.host_id,
    revision: result.revision ?? 1,
    window: result.window,
  };
}

function packagesOf(result) {
  const packages = {};
  for (const [group, entry] of Object.entries(result.packages ?? {})) {
    if (!entry || !entry.document) continue;
    packages[group] = { document: entry.document, sha256: entry.sha256 ?? null };
  }
  if (Object.keys(packages).length === 0) throw new TriageAnalysisError("invalid_input", "证据包为空");
  return packages;
}

export function evaluateTriageResult(result) {
  const caseDocument = caseDocumentOf(result);
  const packages = packagesOf(result);
  const evaluation = evaluateTriage({ caseDocument, packages, rules: RULES });
  return { caseDocument, packages, evaluation };
}

export async function analyzeTriageResult({ adapter, result }) {
  if (!adapter) throw new TriageAnalysisError("configuration", "未配置模型通道");
  const { caseDocument, evaluation, packages } = evaluateTriageResult(result);
  const evidenceIds = Object.values(packages).map((entry) => entry.document.package_id);
  const context = buildTriageAnalysisContext({ caseDocument, evaluation, evidenceIds });
  let lastText = null;
  let lastMeta = null;
  const bridged = {
    model: adapter.model,
    async generate(user, { system } = {}) {
      const response = await adapter.generate({ system, user, maxTokens: 6000 });
      lastText = response.text;
      lastMeta = { finish_reason: response.finishReason ?? null, usage: response.usage ?? null };
      return {
        text: response.text,
        model: response.model,
        responseId: response.responseId,
        finishReason: response.finishReason,
        startedAt: response.startedAt,
        finishedAt: response.finishedAt,
        usage: response.usage,
      };
    },
  };
  let parsed;
  try {
    parsed = await analyzeTriage({
      adapter: bridged,
      schema: SCHEMA,
      systemPrompt: PROMPT,
      context,
    });
  } catch (error) {
    if (lastText && process.env.TRIAGE_DEBUG_RAW === "1") {
      try {
        writeFileSync("/tmp/triage-model-failure.txt", lastText, { mode: 0o600 });
        writeFileSync("/tmp/triage-model-failure.json", JSON.stringify(lastMeta ?? {}), { mode: 0o600 });
      } catch {
        // 调试文件写入失败不影响主错误
      }
    }
    throw error;
  }
  return { caseDocument, evaluation, analysis: parsed.analysis, call: parsed.call, evidenceIds };
}
