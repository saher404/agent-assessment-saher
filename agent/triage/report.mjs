// 应急报告：代码校验事实与证据引用后生成 JSON/Markdown；模型建议不写入判定事实。
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { validate } from "../validate.mjs";

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const SCHEMA_PATH = path.join(ROOT, "schemas", "triage-report.schema.json");

export class TriageReportError extends Error {
  constructor(message) {
    super(message);
    this.name = "TriageReportError";
  }
}

let cachedSchema = null;
export function loadReportSchema() {
  if (!cachedSchema) {
    cachedSchema = JSON.parse(readFileSync(SCHEMA_PATH, "utf8"));
  }
  return cachedSchema;
}

function packageIndex(packages) {
  const index = new Map();
  for (const group of ["auth", "activity", "maintenance"]) {
    const entry = packages[group];
    if (entry?.document?.package_id) index.set(entry.document.package_id, entry);
  }
  return index;
}

export function assertEvidenceRefs(refs, packages) {
  const index = packageIndex(packages);
  const seen = new Set();
  for (const ref of refs) {
    if (!ref || typeof ref !== "object") throw new TriageReportError("证据引用不是对象");
    const key = `${ref.package_id}#${ref.pointer}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const entry = index.get(ref.package_id);
    if (!entry) throw new TriageReportError(`证据引用指向未知包: ${ref.package_id}`);
    if (entry.sha256 !== ref.sha256) throw new TriageReportError("证据引用摘要不匹配");
    const match = /^\/events\/(\d+)$/.exec(ref.pointer);
    if (!match) throw new TriageReportError("证据指针不合法");
    const event = entry.document.events?.[Number(match[1])];
    if (!event) throw new TriageReportError("证据指针越界");
    if (event.evidence_id !== ref.evidence_id) throw new TriageReportError("证据引用事件不匹配");
  }
  return refs.length;
}

function summaryOf(evaluation, caseDocument) {
  const base = `案件 ${caseDocument.case_id} 修订 ${caseDocument.revision}：`;
  switch (evaluation.verdict) {
    case "explained":
      return `${base}可信登录、同会话已完成动作与独立授权在账户、动作类别与时间上吻合，仅解释本案时间窗内的行为。`;
    case "suspected":
      return `${base}存在可信归属的已完成特权动作且超出已知授权，仍缺少证明未经授权的独立事实。`;
    case "confirmed":
      return `${base}同会话内已完成动作有独立、可溯源的拒绝授权材料，建议升级处置并人工确认范围。`;
    default:
      return `${base}证据不足或关键来源冲突，不给出整机安全结论，需补证后重新研判。`;
  }
}

export function buildTriageReport({
  appRunId,
  caseDocument,
  evaluation,
  packages,
  generatedAt,
  caseStatus = "open",
  modelCall = null,
  modelAnalysis = null,
  analysisError = null,
  rpcCalls = [],
}) {
  const refs = [
    ...evaluation.evidence_refs,
    ...evaluation.checks.flatMap((check) => check.evidence_refs ?? []),
    ...evaluation.timeline.map((item) => item.evidence_ref),
    ...evaluation.impact_scope.map((item) => item.evidence_ref),
    ...evaluation.gaps.flatMap((gap) => gap.evidence_refs ?? []),
  ];
  assertEvidenceRefs(refs, packages);

  const evidencePackages = ["auth", "activity", "maintenance"].map((group) => {
    const entry = packages[group];
    return {
      group,
      package_id: entry?.document?.package_id ?? `${group}-missing`,
      sha256: entry?.sha256 ?? "0".repeat(64),
      coverage: entry?.document?.coverage_detail?.status ?? "missing",
      clock: entry?.document?.clock?.status ?? "unknown",
    };
  });

  const document = {
    triage_schema_version: 1,
    report_id: `tr-${caseDocument.case_id}-${caseDocument.revision}-${evaluation.rules_version}`,
    app_run_id: appRunId,
    case_id: caseDocument.case_id,
    host_id: caseDocument.host_id,
    revision: caseDocument.revision,
    rules_version: evaluation.rules_version,
    verdict: evaluation.verdict,
    rule_id: evaluation.rule_id,
    case_status: caseStatus,
    generated_at: generatedAt,
    summary: summaryOf(evaluation, caseDocument),
    timeline: evaluation.timeline,
    checks: evaluation.checks,
    evidence_packages: evidencePackages,
    evidence_refs: evaluation.evidence_refs,
    login_count: evaluation.logins.successful.length,
    failed_login_count: evaluation.logins.failed_count,
    action_count: evaluation.actions.completed,
    covered_action_count: evaluation.actions.covered,
    uncovered_action_count: evaluation.actions.uncovered,
    denied_action_count: evaluation.actions.denied,
    grant_count: evaluation.authorizations.grants,
    denial_count: evaluation.authorizations.denials,
    signals: evaluation.signals,
    coverage: evaluation.coverage,
    clock: evaluation.clock,
    impact_scope: evaluation.impact_scope,
    gaps: evaluation.gaps,
    counter_evidence: evaluation.counter_evidence,
    required_confirmations: evaluation.required_confirmations,
    next_actions: evaluation.next_actions,
    model_call: modelCall,
    model_analysis: modelAnalysis,
    analysis_error: analysisError,
    rpc_calls: rpcCalls,
  };

  validate(document, loadReportSchema());
  return document;
}

export function renderTriageMarkdown(report) {
  const lines = [];
  lines.push(`# 应急案件报告 · ${report.case_id}`);
  lines.push("");
  lines.push(`- 修订：${report.revision}（规则版本 \`${report.rules_version}\`）`);
  lines.push(`- 结论：**${report.verdict}**（${report.rule_id}），案件状态 \`${report.case_status}\``);
  lines.push(`- 生成：${report.generated_at}，应用运行 ID \`${report.app_run_id}\``);
  lines.push("");
  lines.push(`> ${report.summary}`);
  lines.push("");
  lines.push("## 证据覆盖");
  lines.push("");
  lines.push("| 组 | 覆盖 | 时钟 |");
  lines.push("|---|---|---|");
  for (const item of report.evidence_packages) {
    lines.push(`| ${item.group} | ${item.coverage} | ${item.clock} |`);
  }
  lines.push("");
  lines.push("## 判定依据");
  lines.push("");
  for (const check of report.checks) {
    lines.push(`- ${check.rule_id}（${check.outcome}）：${check.reason}`);
  }
  if (report.gaps.length > 0) {
    lines.push("");
    lines.push("## 缺口");
    lines.push("");
    for (const gap of report.gaps) lines.push(`- ${gap.code}：${gap.detail}`);
  }
  if (report.counter_evidence.length > 0) {
    lines.push("");
    lines.push("## 反证");
    lines.push("");
    for (const item of report.counter_evidence) lines.push(`- ${item.code}：${item.detail}`);
  }
  if (report.impact_scope.length > 0) {
    lines.push("");
    lines.push("## 影响范围");
    lines.push("");
    for (const item of report.impact_scope) {
      lines.push(
        `- ${item.observed_at} 账户 \`${item.account_ref ?? "-"}\` 会话 \`${item.session_ref ?? "-"}\` 命令类 \`${item.command_class ?? "-"}\``
      );
    }
  }
  lines.push("");
  lines.push("## 时间线");
  lines.push("");
  for (const item of report.timeline) {
    lines.push(
      `- ${item.observed_at} \`${item.event_type}\` ${item.result} 账户 \`${item.account_ref ?? "-"}\` 会话 \`${item.session_ref ?? "-"}\``
    );
  }
  if (report.model_analysis) {
    lines.push("");
    lines.push("## 模型研判");
    lines.push("");
    lines.push(`**优先级**：${report.model_analysis.priority}；**置信度**：${report.model_analysis.confidence}`);
    lines.push("");
    lines.push(`**模型建议结论**：${report.model_analysis.proposed_verdict}（代码判定：${report.verdict}）`);
    lines.push("");
    if (report.model_analysis.conclusion_statement) {
      lines.push(`> ${report.model_analysis.conclusion_statement}`);
      lines.push("");
    }
    lines.push(report.model_analysis.summary);
    lines.push("");
    if (report.model_analysis.hypotheses.length > 0) {
      lines.push("### 假设");
      lines.push("");
      for (const item of report.model_analysis.hypotheses) {
        lines.push(`- **${item.hypothesis}**（${item.confidence}）`);
        for (const fact of item.supporting_facts) lines.push(`  - 支持：${fact}`);
        for (const fact of item.contradicting_facts) lines.push(`  - 反证：${fact}`);
      }
      lines.push("");
    }
    lines.push("### 影响判断");
    lines.push("");
    lines.push(`- 级别：${report.model_analysis.impact_assessment.level}`);
    lines.push(`- 范围：${report.model_analysis.impact_assessment.scope}`);
    lines.push(`- 依据：${report.model_analysis.impact_assessment.rationale}`);
    lines.push("");
    if (report.model_analysis.recommended_actions.length > 0) {
      lines.push("### 建议");
      lines.push("");
      for (const item of report.model_analysis.recommended_actions) {
        lines.push(`- [${item.priority}] ${item.action}：${item.rationale}`);
      }
      lines.push("");
    }
    if (report.model_analysis.gaps.length > 0) {
      lines.push("### 仍缺证据");
      lines.push("");
      for (const item of report.model_analysis.gaps) {
        lines.push(`- ${item.area}：${item.why_it_matters}`);
      }
      lines.push("");
    }
    lines.push(
      `- 与代码判定：${report.model_analysis.verdict_alignment.agrees ? "一致" : "有分歧"}`
    );
    if (report.model_analysis.verdict_alignment.comment) {
      lines.push(`- 说明：${report.model_analysis.verdict_alignment.comment}`);
    }
    for (const limit of report.model_analysis.limitations) lines.push(`- 边界：${limit}`);
    lines.push("");
  } else if (report.analysis_error) {
    lines.push("");
    lines.push("## 模型研判");
    lines.push("");
    lines.push(`- 本次模型研判不可用：\`${report.analysis_error.error_class}\`（规则结论不受影响）`);
    lines.push("");
  }
  lines.push("## 下一步");
  lines.push("");
  for (const action of report.next_actions) lines.push(`- ${action}`);
  lines.push("");
  lines.push("## 网关与模型");
  lines.push("");
  if (report.rpc_calls.length === 0) lines.push("- 网关调用：无");
  for (const call of report.rpc_calls) {
    lines.push(`- RPC \`${call.call_id}\` ${call.method} → ${call.status}`);
  }
  lines.push(
    report.model_call
      ? `- 模型 \`${report.model_call.model ?? "-"}\`，动作 \`${report.model_call.action}\`，本地调用 \`${report.model_call.call_id}\``
      : "- 模型调用：无（确定性规则结论）"
  );
  lines.push("");
  lines.push("## 证据引用");
  lines.push("");
  for (const ref of report.evidence_refs) {
    lines.push(`- \`${ref.package_id}\`${ref.pointer}（sha256 \`${ref.sha256.slice(0, 16)}…\`）`);
  }
  lines.push("");
  return `${lines.join("\n")}\n`;
}

export function flushTriageReports(store, directory, { hostId, caseId }) {
  if (!hostId || !caseId) throw new TriageReportError("必须指定 hostId 与 caseId");
  mkdirSync(directory, { recursive: true });
  const written = [];
  for (const row of store.listReports({ hostId, caseId })) {
    const report = row.report;
    if (!report) throw new TriageReportError(`报告 JSON 损坏: ${row.report_id}`);
    const base = path.join(directory, row.report_id);
    writeFileSync(`${base}.json`, `${JSON.stringify(report, null, 2)}\n`);
    writeFileSync(`${base}.md`, renderTriageMarkdown(report));
    written.push(`${base}.json`, `${base}.md`);
  }
  return written;
}
