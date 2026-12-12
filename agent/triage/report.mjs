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
  for (const ref of refs) {
    if (!ref || typeof ref !== "object") throw new TriageReportError("证据引用不是对象");
    const entry = index.get(ref.package_id);
    if (!entry) throw new TriageReportError(`证据引用指向未知包: ${ref.package_id}`);
    if (entry.document.group !== ref.group) throw new TriageReportError("证据组不匹配");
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
  const base = `${caseDocument.host_id} 的调查结果显示，`;
  switch (evaluation.verdict) {
    case "explained":
      return `${base}可信登录、同会话已完成动作与独立授权在账户、动作类别与时间上吻合，仅解释本案时间窗内的行为。`;
    case "suspected":
      return `${base}存在可信归属的已完成特权动作且超出已知授权，仍缺少证明未经授权的独立事实。`;
    case "confirmed":
      return `${base}同会话内已完成动作有独立、可溯源的拒绝授权材料，建议升级处置并人工确认范围。`;
    default:
      {
        const issues = evaluation.gaps.map(g => g.group ? `${label(g.group)}覆盖不足` : g.detail);
        return `${base}${issues.slice(0, 3).join("，") || "证据不足"}。暂时无法确认是否发生入侵。`;
      }
  }
}

export function buildTriageReport({
  appRunId,
  caseDocument,
  evaluation,
  packages,
  generatedAt,
  independent = false,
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

  if (independent) {
    document.investigation_window = caseDocument.window;
    document.observed_ranges = Object.entries(packages).flatMap(([group, item]) =>
      (item.document.coverage_detail?.sources ?? []).map(source => ({
        group, source: source.name, status: source.status, records: source.records,
        from: source.observed_from ?? null, to: source.observed_to ?? null,
      })));
  }
  validate(document, loadReportSchema());
  return document;
}

// 清单查询结果单独落盘，不创建案件或把“没有新增”当成安全结论。
export function writeEmptyCheck(directory, { hostId, appRunId, now, cursor, page }) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,150}$/.test(appRunId)) throw new TriageReportError("排查编号无效");
  const record = {
    schema_version: 1, kind: "triage-no-new-cases", report_id: appRunId, app_run_id: appRunId,
    host_id: hostId, generated_at: now, cursor, total: page.total ?? 0, model_calls: 0,
    rpc_calls: page.call ? [page.call] : [],
  };
  const markdown = [
    `# 应急排查记录 · ${hostId}`, "", "**无新增案件**", "",
    `- 目标主机：${hostId}`, `- 排查时间：${now}`, `- 排查编号：${appRunId}`,
    `- 已发布案件：${record.total} 个`, "- 本次新增或更新：0 个", "",
    "## 本次排查范围", "",
    "已查询该主机的授权案件清单。没有待处理的新案件或新修订，本次未调用模型，也未进行实时主机扫描。不能据此判断主机是否遭到入侵。", "",
    "## 下一步", "",
    "如有新的异常线索，请按授权流程发布对应时间窗的案件或补充证据，再点击「立即排查」。已有案件可在报告中心按主机或案件编号查询。", "",
    `- 网关查询编号：${page.call?.call_id ?? "未记录"}`, "",
  ].join("\n");
  mkdirSync(directory, { recursive: true });
  const names = [`${appRunId}.json`, `${appRunId}.md`];
  writeFileSync(path.join(directory, names[0]), JSON.stringify(record, null, 2) + "\n", { flag: "wx" });
  writeFileSync(path.join(directory, names[1]), markdown, { flag: "wx" });
  return names;
}

const labels = new Map(Object.entries({
  explained: "操作有授权依据", insufficient: "证据不足", suspected: "疑似异常", confirmed: "有证据支持失陷",
  auth: "登录认证", activity: "会话活动", maintenance: "维护授权", complete: "完整", partial: "部分覆盖",
  missing: "缺失", unavailable: "不可用", unknown: "未知", trusted: "可信", skewed: "存在偏差",
  private: "内网", public: "公网", loopback: "本机回环", open: "待处置", closed: "已结案",
  awaiting_review: "待复核", reopened: "已重开", success: "成功", failure: "失败", none: "无",
  ssh_login: "SSH 登录", privilege_action: "特权操作", session_open: "会话开始", session_close: "会话结束",
  maintenance_authorization: "维护授权", satisfied: "满足", not_satisfied: "不满足",
  covered: "匹配授权", denied: "明确拒绝", uncovered: "未匹配授权", conflict: "授权冲突",
  ambiguous: "归属不唯一", unlinked: "无法归属", low: "低", medium: "中", high: "高",
  authorized_maintenance: "授权维护", unauthorized_access: "未授权访问", benign_explained: "正常行为可解释",
}));
const label = key => labels.get(key) ?? key;
// 证据字段只作为单行文本。分隔符与换行不能插入报告结构。
const cell = value => String(value ?? "—").replace(/[\r\n\t|`<>*]/g, " ").trim() || "—";
const clock = new Intl.DateTimeFormat("zh-CN", {timeZone:"Asia/Shanghai", year:"numeric", month:"2-digit",
  day:"2-digit", hour:"2-digit", minute:"2-digit", second:"2-digit", hourCycle:"h23"});
function beijing(text) {
  return text.replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})\b/g, value =>
    Number.isFinite(Date.parse(value)) ? clock.format(new Date(value)).replaceAll("/", "-") : value);
}

function sourceTable(profiles) {
  return ["| 来源代号 | 范围 | 成功 | 失败 | 未知 | 首次观测 | 最后观测 |", "|---|---|---|---|---|---|---|",
    ...profiles.map(p => `| ${cell(p.source_ref || "无代号（汇总）")} | ${label(p.source_scope)} | ${p.successful} | ${p.failed} | ${p.unknown} | ${p.first_at} | ${p.last_at} |`)];
}

function reviewLines(report) {
  const {chain, failed_then_success: hit, source_scopes: scopes, source_profiles: sources} = report.signals;
  const { coverage, action_count, covered_action_count, denied_action_count, uncovered_action_count } = report;
  const conflicts = chain.actions.filter(a => a.status === "conflict").length;
  const lines = ["## 证据链核对", "", "| 环节 | 观测事实 | 能确认的范围 |", "|---|---|---|",
    `| 登录认证 | 成功 ${report.login_count} 次，失败 ${report.failed_login_count} 次 | ${report.login_count ? "有成功记录，仍需核实操作者" : "没有观察到成功登录"} |`,
    `| 会话归属 | 会话开始 ${chain.session_starts} 条 | ${chain.linked_actions} 次操作能唯一关联登录，${chain.unlinked_actions} 次归属不明 |`,
    `| 特权操作 | 已完成 ${action_count} 次 | ${action_count ? "仅核对已完成的操作，详见下表" : "没有观察到已完成的特权操作，无法确认后续影响"} |`,
    `| 维护授权 | 批准 ${report.grant_count} 条，拒绝 ${report.denial_count} 条 | 匹配 ${covered_action_count} 次，拒绝 ${denied_action_count} 次，未匹配 ${uncovered_action_count} 次，冲突 ${conflicts} 次 |`, "",
    "### 登录来源", "",
    `- 成功登录按来源统计，公网 ${scopes.public} 次，内网 ${scopes.private} 次，本机回环 ${scopes.loopback} 次，未知 ${scopes.unknown} 次。`,
    hit.detected
      ? `- **需核实** 同一来源 ${cell(hit.source_ref)} 的账户 ${cell(hit.account_ref)} 在 ${hit.success_at} 登录成功，此前 10 分钟内失败 ${hit.failures} 次。请核实是否为本人重试或自动化运维。`
      : "- 在可关联的记录中，未发现同一来源、同一账户在 10 分钟内至少 3 次失败后成功登录。",
    "- 来源使用脱敏代号。失败仅表明发生过尝试，缺少代号的记录不能确认来自同一处。", ""];
  if (sources.length) {
    lines.push(`优先展示成功登录次数较多的来源，其次按失败次数排序。共 ${sources.length} 个分组。`, "",
      ...sourceTable(sources.slice(0, 5)), "");
  }
  if (chain.actions.length) {
    lines.push("### 操作与授权核对", "", "下表编号对应完整时间线。授权按账户、操作类别、目标和有效时间匹配。",
      "", "| 操作编号与时间 | 账户与类别 | 登录 | 批准 | 拒绝 | 核对结果 |", "|---|---|---|---|---|---|");
    const number = index => index == null ? "—" : `#${index + 1}`;
    for (const row of chain.actions) {
      const event = report.timeline[row.action];
      lines.push(`| ${number(row.action)} ${event.observed_at} | ${cell(event.account_ref)} · ${cell(event.command_class)} | ${number(row.login)} | ${number(row.grant)} | ${number(row.denial)} | ${label(row.status)} |`);
    }
    lines.push("");
  }
  lines.push("### 值班核实事项", "");
  if (Object.values(report.clock).includes("skewed")) lines.push("- 存在时钟偏差，先核对各来源的时间，再判断事件先后与授权时段。");
  if (coverage.auth !== "complete" || coverage.activity !== "complete") lines.push("- 登录或会话记录覆盖不足，请核对下方观测范围，补齐对应时段的审计记录。");
  if (chain.unlinked_actions) lines.push("- 对归属不明的操作，请核对审计会话与登录记录，不能只凭账户相同认定为同一人。");
  if (conflicts || denied_action_count) lines.push("- 请值班负责人复核拒绝记录、变更范围和实际影响，保留对应操作证据。");
  if (coverage.maintenance !== "complete" || uncovered_action_count) lines.push("- 请变更负责人补充该时段的工单及审批范围。缺少授权记录不代表操作未经批准。");
  if (!action_count) lines.push("- 如需确认登录后的实际行为，请补充该时间窗的操作审计记录。");
  if (report.verdict === "explained") lines.push("- 请核实工单对应的操作者。匹配授权只解释表中关联的操作。");
  lines.push("- 本次未采集进程、网络连接、持久化配置和文件完整性证据。当前结论不代表整机安全。", "");
  return lines;
}

export function renderTriageMarkdown(report) {
  const lines = [];
  const independent = Boolean(report.investigation_window);
  const analysis = report.model_analysis;
  lines.push(`# ${independent ? "主机应急排查报告" : "应急案件报告"} · ${report.case_id}`);
  lines.push("", "本报告时间均为北京时间。", "");
  if (independent) {
    const window = report.investigation_window;
    lines.push(`- 目标主机：${report.host_id}`, `- 调查时间窗：${beijing(window.start)} 至 ${beijing(window.end)}（最近 24 小时）`,
      `- 观测统计：成功登录 ${report.login_count} 次，失败登录 ${report.failed_login_count} 次，已完成特权操作 ${report.action_count} 次`,
      "- 本次范围：登录认证、会话活动、失败登录尝试和维护授权。进程、网络、持久化、文件完整性不在本次调查范围。", "");
  }
  lines.push("## 主机调查结论", "",
    `- 规则结论：**${label(report.verdict)}**（${report.rule_id}），案件状态 \`${label(report.case_status)}\``,
    "", `> ${report.summary}`, "");
  if (analysis) lines.push(`> **AI 研判** ${cell(analysis.conclusion_statement || analysis.summary)}`, "");
  else if (independent) lines.push("> **AI 研判**：本次模型研判不可用，下面仅展示规则结论和可核实证据。", "");
  if (independent && report.signals?.chain) lines.push(...reviewLines(report));
  lines.push("## 证据覆盖", "", "| 证据组 | 覆盖 | 时钟 |", "|---|---|---|");
  for (const item of report.evidence_packages) lines.push(`| ${label(item.group)} | ${label(item.coverage)} | ${label(item.clock)} |`);
  lines.push("");
  if (report.observed_ranges?.length) {
    const sourceLabels = {journal:"系统日志", auth_log:"认证日志", maintenance:"维护授权", ok:"可用", rotated:"已轮转", missing:"缺失", unavailable:"不可用", not_configured:"未配置"};
    lines.push("### 各来源观测范围", "", "以下范围是采集器报告的可观测区间，不能据此证明日志连续完整。", "",
      "| 证据组 | 来源 | 状态 | 记录数 | 起始时间 | 结束时间 |", "|---|---|---|---|---|---|");
    for (const item of report.observed_ranges) lines.push(`| ${label(item.group)} | ${sourceLabels[item.source] ?? item.source} | ${sourceLabels[item.status] ?? item.status} | ${item.records} | ${beijing(item.from ?? "—")} | ${beijing(item.to ?? "—")} |`);
    lines.push("");
  }
  lines.push("## 判定依据", "");
  for (const check of report.checks) lines.push(`- ${check.rule_id}（${label(check.outcome)}）：${check.reason}`);
  if (report.gaps.length) lines.push("", "## 证据缺口", "", ...report.gaps.map(g => g.group ? `- ${label(g.group)}仅能按实际覆盖范围判断，当前状态为${label(report.coverage[g.group])}。` : `- ${g.detail}`));
  if (report.counter_evidence.length) lines.push("", "## 反证", "", ...report.counter_evidence.map(item => `- ${item.detail}`));
  if (report.impact_scope.length) lines.push("", "## 影响范围", "", ...report.impact_scope.map(item => `- ${beijing(item.observed_at)} 账户 \`${cell(item.account_ref)}\` 会话 \`${cell(item.session_ref)}\` 操作类别 \`${cell(item.command_class)}\``));
  if (analysis) {
    lines.push("", "## AI 研判详情", "", `- 建议结论：${label(analysis.proposed_verdict)}（规则结论：${label(report.verdict)}）`,
      `- 优先级：${label(analysis.priority)}，置信度：${label(analysis.confidence)}`, "", `> ${cell(analysis.summary)}`, "");
    if (analysis.session_attribution?.length) {
      lines.push("### 会话归属复核", "");
      for (const item of analysis.session_attribution) {
        lines.push(`- ${cell(item.account_ref)} · ${cell(item.session_ref)}（可信度${label(item.attribution_confidence)}） ${cell(item.rationale)}`,
          `  - 依据 ${item.evidence_refs.join("、") || "未提供事件引用"}`);
      }
      lines.push("");
    }
    if (analysis.hypotheses?.length) lines.push("### 假设与反证", "", ...analysis.hypotheses.flatMap(item => [`- **${label(item.hypothesis)}**（${label(item.confidence)}）`, ...item.supporting_facts.map(f => `  - 支持：${cell(f)}`), ...item.contradicting_facts.map(f => `  - 反证：${cell(f)}`)]), "");
    lines.push("### 影响判断", "", `- 级别：${label(analysis.impact_assessment.level)}`, `- 范围：${cell(analysis.impact_assessment.scope)}`, `- 依据：${cell(analysis.impact_assessment.rationale)}`, "");
    if (analysis.gaps?.length) lines.push("### AI 指出的补证", "", ...analysis.gaps.map(item => `- ${cell(item.area)}：${cell(item.why_it_matters)}`), "");
    if (analysis.recommended_actions?.length) lines.push("### 处置建议", "", ...analysis.recommended_actions.map(item => `- [${item.priority}] ${item.approval_required ? "**须人工批准** " : ""}${cell(item.action)}。${cell(item.rationale)}（依据 ${item.evidence_refs?.join("、") || "未提供事件引用"}）`), "");
    if (analysis.verdict_alignment.comment) lines.push(`- 复核说明 ${cell(analysis.verdict_alignment.comment)}`);
    lines.push(`- 与规则结论：${analysis.verdict_alignment.agrees ? "一致" : "存在分歧"}`, ...analysis.limitations.map(item => `- 边界：${cell(item)}`), "");
  } else if (report.analysis_error) lines.push("", "## AI 研判详情", "", `- 本次模型研判不可用：${report.analysis_error.error_class}，规则结论不受影响。`, "");
  lines.push("## 下一步", "", ...report.next_actions.map(action => `- ${action}`), "", "## 网关与模型", "");
  lines.push(`- 生成时间 ${report.generated_at}，应用运行编号 ${report.app_run_id}`,
    `- 修订 ${report.revision}，规则版本 ${report.rules_version}`);
  if (!report.rpc_calls.length) lines.push("- 网关调用：无");
  else for (const call of report.rpc_calls) lines.push(`- 网关调用 ${call.call_id} · ${call.method} → ${call.status}`);
  const planning = {read_activity:"读取会话活动", read_maintenance:"读取维护授权", human_review:"转人工复核", summarize:"汇总"};
  if (report.model_call) lines.push(`- 补证规划 ${report.model_call.model ?? "—"}，调用编号 ${report.model_call.call_id}，动作 ${planning[report.model_call.action] ?? report.model_call.action}`);
  lines.push("");
  const profiles = report.signals?.source_profiles;
  if (profiles?.length > 5) lines.push(`## 全部登录来源（${profiles.length} 个分组）`, "", ...sourceTable(profiles), "");
  lines.push(`## 完整时间线（${report.timeline.length} 条）`, "", "事件编号按时间顺序从 1 开始。每行末尾标明证据组和原始事件指针。", "");
  for (const [index, item] of report.timeline.entries()) {
    const ref = item.evidence_ref;
    const info = [item.account_ref, item.session_ref, item.audit_session_ref, item.source_ref, item.command_class]
      .filter(Boolean).map(cell).join(" · ");
    lines.push(`- #${index + 1} ${item.observed_at} ${label(item.event_type)} ${label(item.result)} ${info} · ${label(ref.group)}${ref.pointer}`);
  }
  lines.push("", `## 证据引用（${report.evidence_refs.length} 条）`, "");
  for (const item of report.evidence_packages) {
    if (item.coverage === "missing") continue;
    lines.push(`- ${label(item.group)} \`${item.package_id}\` · SHA-256 \`${item.sha256}\``);
  }
  lines.push("", "时间线每行的事件指针与对应证据包编号组合，可定位到本次调查的具体记录。", "");
  return beijing(`${lines.join("\n")}\n`);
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
