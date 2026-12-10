// 报告生成（T05）：只从已提交的数据库记录重建 JSON 与 Markdown。
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

function parseOr(value, fallback) {
  if (value === null || value === undefined || value === "") return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

export function buildReport(store, attemptId) {
  const attempt = store.getAttempt(attemptId);
  if (!attempt) throw new Error(`attempt 不存在: ${attemptId}`);
  const observations = store.listObservations(attemptId);

  const findings = observations.map((row) => {
    const payload = parseOr(row.payload_json, {});
    return {
      asset_key: row.asset_key,
      check_id: row.check_id,
      verdict: row.verdict,
      lifecycle: row.transition,
      applied: row.applied === 1,
      finding_id: row.finding_id,
      rule_ids: parseOr(row.rule_ids, []),
      evidence_refs: payload.evidence_refs ?? [],
      observed: payload.observed ?? null,
      expected: payload.expected ?? null,
      missing: payload.missing ?? [],
      next_action: payload.next_action ?? null,
      snapshot_id: row.snapshot_id,
      seq: row.seq,
      observed_at: row.observed_at,
    };
  });

  const rpcCalls = store.listRpcCalls(attemptId).map((row) => ({
    call_id: row.call_id,
    method: row.method,
    status: row.status,
    evidence_id: row.evidence_id,
    duration_ms: row.duration_ms,
    user_agent: row.user_agent,
    error_class: row.error_class,
  }));
  const modelCalls = store.listModelCalls(attemptId).map((row) => ({
    call_id: row.call_id,
    model: row.model,
    response_id: row.response_id,
    outcome: row.outcome,
    error_class: row.error_class,
    usage: parseOr(row.usage_json, null),
    started_at: row.started_at,
    finished_at: row.finished_at,
  }));
  const analysisRow = store.getAnalysis(attemptId);

  return {
    schema_version: 1,
    app_run_id: attempt.app_run_id,
    attempt_id: attempt.attempt_id,
    started_at: attempt.started_at,
    finished_at: attempt.finished_at,
    run_status: attempt.run_status,
    error_class: attempt.error_class,
    trigger_context: parseOr(attempt.trigger_context, null),
    snapshot_id: attempt.snapshot_id,
    snapshot_sha256: attempt.snapshot_sha256,
    policy_version: attempt.policy_version,
    rules_version: attempt.rules_version,
    findings,
    rpc_calls: rpcCalls,
    model_call: modelCalls[0] ?? null,
    model_calls: modelCalls,
    model_analysis: analysisRow?.analysis ?? null,
    analysis_error: analysisRow?.error_class
      ? { error_class: analysisRow.error_class, message: analysisRow.message }
      : null,
  };
}

export function renderMarkdown(report) {
  const lines = [];
  lines.push(`# 基线巡检报告${report.snapshot_id ? ` · ${report.snapshot_id}` : ""}`);
  lines.push("");
  lines.push("## 运行");
  lines.push("");
  lines.push(`- 应用运行 ID：\`${report.app_run_id}\``);
  lines.push(`- 运行状态：\`${report.run_status}\``);
  lines.push(`- 开始 / 结束：${report.started_at} / ${report.finished_at ?? "-"}`);
  lines.push(`- 快照：\`${report.snapshot_id ?? "-"}\`（sha256 \`${report.snapshot_sha256 ?? "-"}\`）`);
  lines.push(`- 策略 / 规则版本：\`${report.policy_version ?? "-"}\` / \`${report.rules_version ?? "-"}\``);
  if (report.error_class) lines.push(`- 错误分类：\`${report.error_class}\``);
  lines.push("");
  lines.push("## 检查项");
  lines.push("");
  lines.push("| 资产键 | 判定 | 生命周期 | 发现 ID | 缺失 |");
  lines.push("|---|---|---|---|---|");
  for (const item of report.findings) {
    lines.push(
      `| \`${item.asset_key}\` | ${item.verdict} | ${item.lifecycle} | \`${item.finding_id ?? "-"}\` | ${
        item.missing.length > 0 ? item.missing.join(", ") : "-"
      } |`
    );
  }
  lines.push("");
  if (report.model_analysis) {
    lines.push("## 模型研判");
    lines.push("");
    lines.push(`**优先级**：${report.model_analysis.priority}；**置信度**：${report.model_analysis.confidence}`);
    lines.push("");
    lines.push(report.model_analysis.summary);
    lines.push("");
    for (const item of report.model_analysis.findings) {
      lines.push(`### \`${item.asset_key}\``);
      lines.push("");
      lines.push(`- 暴露判断：${item.exposure}（误报风险：${item.false_positive_risk}）`);
      lines.push(`- 分析：${item.analysis}`);
      lines.push(`- 业务影响：${item.business_impact}`);
      lines.push(`- 建议：${item.recommended_action}`);
      lines.push("");
    }
    if (report.model_analysis.cross_finding_notes.length > 0) {
      lines.push("跨资产观察：");
      for (const note of report.model_analysis.cross_finding_notes) lines.push(`- ${note}`);
      lines.push("");
    }
    for (const step of report.model_analysis.next_steps) lines.push(`- 下一步：${step}`);
    for (const limit of report.model_analysis.limitations) lines.push(`- 边界：${limit}`);
    lines.push("");
  } else if (report.analysis_error) {
    lines.push("## 模型研判");
    lines.push("");
    lines.push(`- 本次模型研判不可用：\`${report.analysis_error.error_class}\`（规则结论不受影响）`);
    lines.push("");
  }
  lines.push("## 证据引用");
  lines.push("");
  for (const item of report.findings) {
    const refs = item.evidence_refs
      .map((ref) => `\`${ref.evidence_id}#${ref.pointer}\``)
      .join("、");
    lines.push(`- \`${item.asset_key}\`：${refs || "无"}`);
  }
  lines.push("");
  lines.push("## 网关与模型调用");
  lines.push("");
  if (report.rpc_calls.length === 0) {
    lines.push("- 网关调用：无");
  } else {
    for (const call of report.rpc_calls) {
      lines.push(
        `- RPC \`${call.call_id}\` ${call.method} → ${call.status ?? "-"}（evidence \`${call.evidence_id ?? "-"}\`）`
      );
    }
  }
  if (report.model_call) {
    lines.push(
      `- 模型 \`${report.model_call.model ?? "-"}\`，本地调用 \`${report.model_call.call_id}\`，供应商响应 ID \`${report.model_call.response_id || "-"}\``
    );
  } else {
    lines.push("- 模型调用：无");
  }
  lines.push("");
  return `${lines.join("\n")}\n`;
}

// 把待生成报告落盘；崩溃后再次调用即可从已提交数据补齐，不会重复开单。
export function flushReports(store, outputDir, attemptId = null) {
  mkdirSync(outputDir, { recursive: true });
  const written = [];
  for (const job of store.pendingReportJobs(attemptId)) {
    const report = buildReport(store, job.attempt_id);
    const name = job.format === "json" ? `${report.app_run_id}.json` : `${report.app_run_id}.md`;
    const file = path.join(outputDir, name);
    const payload = job.format === "json" ? `${JSON.stringify(report, null, 2)}\n` : renderMarkdown(report);
    const temporary = `${file}.tmp`;
    writeFileSync(temporary, payload, "utf8");
    renameSync(temporary, file);
    store.markReportWritten(job.job_id, file);
    written.push(file);
  }
  return written;
}
