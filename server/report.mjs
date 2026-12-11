// 任务报告渲染（Stage 2/5 基础）：从已提交任务状态生成 JSON 与 Markdown，不触发新采集。
// 报告只读取 control store 中的任务与结果摘要，不接触原始证据卷或目标主机。

export function buildTaskReport(task) {
  const hosts = Object.entries(task.hosts).map(([hostId, host]) => {
    const result = host.result ?? null;
    return {
      host_id: hostId,
      status: host.status,
      error_class: host.errorClass,
      result_ref: host.resultRef,
      rules_version: result?.rules_version ?? null,
      platform: result?.platform ?? null,
      counts: result?.counts ?? null,
      findings: result?.findings ?? null,
      model_advisory: host.modelAdvisory ?? null,
      coverage: result?.coverage ?? null,
      eol: Boolean(result?.platform?.eol),
    };
  });
  return {
    schema_version: 1,
    task_id: task.taskId,
    workflow: task.workflow,
    status: task.status,
    policy_version: task.policyVersion,
    requested_by: task.requestedBy,
    created_at: task.createdAt,
    updated_at: task.updatedAt,
    hosts,
  };
}

function statusLine(host) {
  const parts = [`- **${host.host_id}**：\`${host.status}\``];
  if (host.error_class) parts.push(`错误 \`${host.error_class}\``);
  if (host.rules_version) parts.push(`规则 \`${host.rules_version}\``);
  if (host.counts) {
    parts.push(
      `pass ${host.counts.pass ?? 0} / fail ${host.counts.fail ?? 0} / unknown ${host.counts.unknown ?? 0} / n/a ${host.counts.not_applicable ?? 0}`
    );
  }
  if (host.eol) parts.push("**EOL 风险**");
  return parts.join("；");
}

export function renderTaskMarkdown(report) {
  const lines = [];
  lines.push(`# 任务报告 · ${report.workflow}`);
  lines.push("");
  lines.push(`- 任务：\`${report.task_id}\``);
  lines.push(`- 状态：\`${report.status}\``);
  lines.push(`- 策略版本：\`${report.policy_version}\``);
  lines.push(`- 更新时间：${report.updated_at ?? "-"}`);
  lines.push("");
  lines.push("## 逐主机结果");
  lines.push("");
  for (const host of report.hosts) {
    lines.push(statusLine(host));
    if (host.platform) {
      const eol = host.eol ? "（已停止维护）" : "";
      lines.push(`  - 平台：${host.platform.id} ${host.platform.version}${eol}`);
    }
    if (host.findings && host.findings.length > 0) {
      lines.push("");
      lines.push("| 规则 | 结论 |");
      lines.push("|---|---|");
      for (const item of host.findings) {
        lines.push(`| ${item.rule_id} | ${item.status} |`);
      }
      lines.push("");
    }
    if (host.model_advisory) {
      const advisory = host.model_advisory;
      lines.push("");
      lines.push(`### 模型研判（建议） · ${host.host_id}`);
      lines.push(`- 结论：\`${advisory.conclusion}\`（置信度 \`${advisory.confidence}\`）`);
      lines.push(`- 摘要：${advisory.summary}`);
      if (advisory.evidence_refs?.length) lines.push(`- 证据引用：${advisory.evidence_refs.join(", ")}`);
      for (const item of advisory.advice ?? []) {
        lines.push(`- [${item.priority}] ${item.action}（${item.requires_approval ? "需人工批准" : "无需批准"}）：${item.rationale}`);
      }
      lines.push("> 模型建议仅供参考，不改变规则判定与生命周期。");
    }
  }
  return lines.join("\n");
}
