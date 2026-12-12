// The API, report downloads and identifiers keep their original wire values.
const labels = new Map(Object.entries({
  operator: "操作员", viewer: "只读用户", admin: "管理员", auditor: "审计员",
  "baseline-scanner": "基线巡检", "host-triage": "应急排查", "baseline-agent": "安全运营",
  baseline: "基线巡检", triage: "应急排查", manual: "手动触发", cron: "定时触发",
  scheduled: "定时触发", trigger: "事件触发", webhook: "外部触发", api: "接口触发",
  succeeded: "成功", success: "成功", successful: "成功", failed: "失败", failure: "失败",
  error: "异常", timed_out: "超时", timeout: "超时", running: "运行中", started: "已启动",
  pending: "待执行", queued: "排队中", waiting: "等待中", cancelled: "已取消", canceled: "已取消",
  skipped: "已跳过", completed: "已完成", done: "已完成", idle: "空闲", aborted: "已中止",
  enabled: "已启用", disabled: "已停用", confirm: "确认结案", reopen: "重开案件",
  explained: "已解释", suspected: "疑似异常", suspicious: "可疑", confirmed: "已证实",
  insufficient: "证据不足", open: "待处置", closed: "已结案", reopened: "已重开",
  pass: "通过", fail: "未通过", unknown: "未知", not_applicable: "不适用", "n/a": "不适用",
  excepted: "已豁免", ok: "正常", normal: "正常", missing: "缺失", available: "可用",
  unavailable: "不可用", partial: "部分覆盖", complete: "完整", rotated: "日志已轮转",
  critical: "严重", high: "高", medium: "中", low: "低", info: "提示", none: "无",
  fallback: "规则兜底", accepted: "已接受", rejected: "已拒绝", stale: "已过期",
  awaiting_review: "待复核", satisfied: "满足", not_satisfied: "不满足", trusted: "可信", skewed: "存在偏差",
  authorized_maintenance: "授权维护", unauthorized_access: "未授权访问", benign_explained: "正常行为可解释",
  public: "公网", private: "内网", loopback: "本机回环", observed: "已观测", not_observed: "未观测到",
  covered: "已匹配授权", denied: "明确拒绝", uncovered: "未匹配授权", conflict: "授权冲突",
  ambiguous: "归属不唯一", unlinked: "无法归属", fabricated_evidence: "引用无法核实", invalid_output: "格式校验失败",
  auth: "身份验证", activity: "操作记录", journal: "系统日志", auth_log: "认证日志", ssh_login: "SSH 登录",
  session_open: "会话开始", session_close: "会话结束", privilege_action: "特权操作", maintenance_authorization: "维护授权",
  "host-baseline": "主机基线", sessions: "登录会话", processes: "进程", accounts: "账户", network: "网络", persistence: "持久化",
  authorization: "授权记录", authentication: "身份验证", maintenance: "维护授权", files: "文件",
}));
const label = (value) => labels.get(String(value).toLowerCase()) ?? (value || "—");
const tones = {
  good: ["succeeded", "success", "successful", "completed", "ok", "pass", "explained", "normal", "closed"],
  bad: ["failed", "failure", "error", "timeout", "timed_out", "fail", "confirmed", "critical"],
  active: ["running", "started", "pending", "queued", "waiting", "open", "reopened"],
  warn: ["insufficient", "suspected", "suspicious", "partial", "unknown", "high"],
};
function tone(value) {
  return Object.keys(tones).find(key => tones[key].includes(String(value).toLowerCase())) ?? "neutral";
}

const clock = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});
export function beijingTime(value) {
  if (value == null || value === "") return "—";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "—";
  return clock.format(date).replaceAll("/", "-");
}

function triggerText(source) {
  const value = String(source ?? "").trim();
  if (!/^cron\b/i.test(value)) return label(value);
  const cron = value.replace(/^cron[:\s]*/i, "").split("@")[0].trim().replace(/\s+/g, " ");
  if (cron === "*/15 * * * *") return "定时触发（每 15 分钟）";
  if (cron === "0 */6 * * *") return "定时触发（每 6 小时）";
  return "定时触发";
}
function duration(value) {
  if (value == null || !Number.isFinite(Number(value)) || value < 0) return "—";
  if (value < 1000) return `${value} 毫秒`;
  return `${Number((value / 1000).toFixed(2))} 秒`;
}
export function runDisplay(run) {
  return [run.run_short_id ?? run.short_id ?? run.id ?? "—", label(run.agent_name),
    triggerText(run.trigger_source || run.trigger_kind), label(run.status),
    beijingTime(run.started_at), duration(run.duration_ms)];
}

const timestamp = /\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})\b/g;
function localTimes(text) {
  return text.replace(timestamp, value => {
    const local = beijingTime(value);
    return local === "—" ? value : local;
  });
}
export function reportText(text) {
  return localTimes(text).replace(/(?<![\w./@-])(?:n\/a|[a-z][a-z_]*(?:-[a-z]+)*)(?![\w./@-])/g,
    word => labels.get(word) ?? word);
}
export function splitRow(line) {
  return line.trim().slice(1, -1).split(/(?<!\\)\|/).map(s => s.trim().replaceAll("\\|", "|"));
}

const $ = id => document.getElementById(id);
function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function badge(status) {
  return element("span", label(status), `badge ${tone(status)}`);
}
function row(values) {
  const tr = element("tr");
  for (const value of values) {
    const cell = element("td");
    cell.append(value);
    tr.append(cell);
  }
  return tr;
}

// Render only the subset produced by Guest. Neither HTML nor links in reports are executed.
function inline(parent, text) {
  for (const part of text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g)) {
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      const value = part.slice(1, -1);
      parent.append(element("code", labels.get(value) ?? localTimes(value)));
    } else if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      parent.append(element("strong", reportText(part.slice(2, -2))));
    } else parent.append(reportText(part));
  }
  return parent;
}
function reportTable(lines, index, parent) {
  const wrap = element("div", null, "table-wrap");
  const table = element("table");
  const header = table.createTHead().insertRow();
  const columns = splitRow(lines[index]);
  for (const text of columns) header.append(inline(element("th"), text));
  const body = table.createTBody();
  index += 2;
  while (index < lines.length && /^\|.*\|$/.test(lines[index])) {
    const tr = body.insertRow();
    splitRow(lines[index++]).forEach((text, i) => {
      const cell = tr.insertCell();
      if (["结论", "状态", "覆盖"].includes(columns[i]) && labels.has(text)) cell.append(badge(text));
      else inline(cell, text);
    });
  }
  wrap.append(table);
  parent.append(wrap);
  return index;
}
function reportFileId(report) {
  const base = report.name.replace(/\.(md|json)$/, "");
  if (report.kind === "triage-no-new-cases") return base.slice(-8);
  return base.replace(/^host-baseline-\d{17}-/, "").replace(/^tr-(?=IR-)/, "");
}
export function reportName(report) {
  const title = report.kind === "triage-no-new-cases" ? "应急排查记录" : `${label(report.workflow)}报告`;
  const parts = [title, report.run_short_id ?? reportFileId(report)];
  if (report.run_short_id && report.case_id) parts.push(report.case_id);
  return parts.join(" · ");
}

const reportKeys = new Map(Object.entries({
  workflow: "工作流", report_id: "报告编号", host_id: "主机", app_run_id: "工作流内部编号", case_id: "案件编号",
  revision: "修订版本", rules_version: "规则版本", policy_version: "策略版本", schema_version: "格式版本",
  triage_schema_version: "应急报告版本", snapshot_id: "快照编号", snapshot_sha256: "快照 SHA-256",
  generated_at: "生成时间", captured_at: "采集时间", observed_at: "观测时间", started_at: "开始时间",
  finished_at: "完成时间", updated_at: "更新时间", duration_ms: "耗时（毫秒）", verdict: "结论",
  status: "状态", severity: "严重性", case_status: "案件状态", summary: "摘要", rule_id: "规则编号",
  checks: "判定依据", findings: "检查结果", counts: "统计", observed: "实际观测", expected: "期望",
  risk: "风险", remediation: "修复建议", validation: "验证方式", evidence: "证据", detail: "详情",
  title: "标题", coverage: "覆盖情况", exceptions: "例外", timeline: "时间线", reason: "原因",
  source: "来源", event_type: "事件类型", result: "结果", group: "证据组", clock: "时钟",
  evidence_refs: "证据引用", evidence_packages: "证据包", model_analysis: "模型分析", model_call: "模型调用",
  analysis_error: "分析异常", rpc_calls: "网关调用", model: "模型", method: "方法", outcome: "执行结果",
  call_id: "调用编号", response_id: "响应编号", priority: "优先级", overall_risk: "总体风险", confidence: "置信度",
  signals: "调查线索", source_profiles: "登录来源统计", source_ref: "来源代号", source_scope: "来源范围",
  first_at: "首次观测", last_at: "最后观测", chain: "证据链", actions: "操作记录", action: "操作",
  linked_actions: "已关联操作数", unlinked_actions: "未关联操作数", session_starts: "会话开始数",
  failed_then_success: "失败后成功", source_scopes: "来源范围统计", login_baseline: "历史登录参照",
  login: "登录", grant: "批准", denial: "拒绝", session: "会话", session_ref: "会话代号", account_ref: "账户代号",
  gaps: "证据缺口", next_actions: "后续动作", impact_scope: "影响范围", counter_evidence: "反证",
  required_confirmations: "待确认事项", next_steps: "下一步", residual_risks: "残余风险", priority_actions: "优先处置",
}));
const enumFields = new Set(["workflow", "status", "case_status", "verdict", "outcome", "severity", "coverage",
  "clock", "source", "result", "event_type", "group", "overall_risk", "confidence", "proposed_verdict",
  "authentication", "session", "privilege_action", "authorization", "source_scope", "hypothesis"]);
export function reportJson(source) {
  // Match complete quoted strings, never keys inside escaped text. Keep numeric evidence verbatim.
  const token = /"([a-z_0-9]+)"(\s*:\s*)(?:"([a-z_\-]+)")?|"(?:\\.|[^"\\])*"/g;
  return localTimes(source).replace(token, (original, key, separator, value) => {
    if (!key) return original;
    const field = reportKeys.get(key) ?? labels.get(key) ?? key;
    const text = value && enumFields.has(key) ? label(value) : value;
    return `"${field}"${separator}${value ? JSON.stringify(text) : ""}`;
  });
}
export function foldReportSection(title) {
  return /^(?:完整时间线|证据引用|全部登录来源)（\d+ (?:条|个分组)）$/.test(title);
}

function renderReport(parent, source, name) {
  parent.replaceChildren();
  if (name.endsWith(".json") || (source.length > 250000 && !source.startsWith("# 主机应急排查报告"))) {
    parent.append(element("pre", name.endsWith(".json") ? reportJson(source) : reportText(source)));
    return;
  }
  const lines = source.split(/\r?\n/).map(line => line.trim());
  let section = parent;
  let rules = false;
  for (let i = 0; i < lines.length;) {
    const line = lines[i++];
    if (!line) continue;
    if (line.startsWith("|") && /^\|(?:\s*:?-+:?\s*\|)+$/.test(lines[i] ?? "")) {
      i = reportTable(lines, i - 1, section);
      continue;
    }
    const heading = /^(#{1,3}) (.+)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      section = parent;
      if (level < 3) rules = heading[2] === "逐条巡检明细";
      if ((rules && level === 3) || (level === 2 && foldReportSection(heading[2]))) {
        section = element("details");
        section.append(inline(element("summary"), heading[2]));
        parent.append(section);
      } else parent.append(inline(element(`h${level + 1}`), heading[2]));
    } else if (line.startsWith("- ")) {
      if (section.lastElementChild?.tagName !== "UL") section.append(element("ul"));
      section.lastElementChild.append(inline(element("li"), line.slice(2)));
    } else if (line.startsWith("> ")) section.append(inline(element("blockquote"), line.slice(2)));
    else section.append(inline(element("p"), line));
  }
}

let csrf = "";
let role = "";
let runs = [];
let agentFilter = "";
let busy = false;
let generation = 0;
let refreshTimer, noticeTimer;
const pages = { runs: 1, reports: 1 };
const requests = new Map();
function message(text, error = false) {
  clearTimeout(noticeTimer);
  const box = $("message");
  box.textContent = text;
  box.hidden = !text;
  box.classList.toggle("error", error);
  if (text) noticeTimer = setTimeout(() => { box.hidden = true; }, error ? 8500 : 5000);
}

async function api(path, options = {}) {
  const headers = {};
  if (options.body != null) headers["content-type"] = "application/json";
  if (options.method && csrf) headers["x-csrf-token"] = csrf;
  const response = await fetch(`/api/v1/${path}`, { ...options, credentials: "same-origin", headers });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    if (response.status === 401 && role && !options.signal?.aborted) setSession(null);
    const detail = data?.error?.message;
    const fallback = response.status === 401 ? "请重新登录" : `请求失败（${response.status}）`;
    throw new Error(response.status >= 500 ? "服务暂时不可用，请稍后重试" :
      (detail || fallback).replace(/operator/g, "操作员").replace(/case_id/g, "案件编号").replace(/agent\b/gi, "任务"));
  }
  return response;
}
async function jsonApi(path, options) {
  return (await api(path, options)).json();
}
function failure(error) {
  if (error.name !== "AbortError") message(error instanceof TypeError ? "加载失败，请检查网络连接后重试" : error.message, true);
}
// Cancel obsolete reads on a new query or logout. Never replay a mutation.
async function load(key, path, apply) {
  requests.get(key)?.abort();
  const controller = new AbortController();
  requests.set(key, controller);
  try {
    const data = await jsonApi(path, { signal: controller.signal });
    if (!controller.signal.aborted && role) apply(data);
  } finally {
    if (requests.get(key) === controller) requests.delete(key);
  }
}
function updateActions() {
  const readOnly = role !== "operator";
  for (const button of document.querySelectorAll(".tasks button, #case-form button")) {
    button.disabled = readOnly || busy || !$(button.closest("form") ? "case-host" : "run-host").value;
    button.title = readOnly ? "只读用户无法提交操作" : button.id === "run-triage" ? "采集所选主机最近 24 小时的授权日志，独立研判并生成报告" : "";
  }
}
function overview(data) {
  const { project, agents = [], hosts = [], triggers } = data;
  $("updated").textContent = `更新于 ${beijingTime(data.generated_at)}（北京时间）`;
  $("project").textContent = project ? `${label(project.name)} · 修订版 ${project.current_revision ?? "—"}` : "未获取到项目信息";
  $("host-count").textContent = hosts.length;
  $("agent-count").textContent = project?.agent_count ?? agents.length;
  // 手动入口也会标记 scheduler_enabled，需要核对实际 cron 注册表。
  const active = Array.isArray(triggers) ? triggers.filter(t => t.kind === "cron" && t.scheduler_enabled && t.trigger_enabled) : null;
  $("scheduler-count").textContent = active?.length ?? "—";
  for (const [name, id] of [["baseline-scanner", "baseline-enabled"], ["host-triage", "triage-enabled"]]) {
    const agent = agents.find(a => a.name === name);
    const enabled = active?.some(t => t.agent_name === name);
    const node = $(id);
    if (name === "host-triage") {
      node.textContent = enabled == null ? "调度状态未知" : enabled ? "检测到定时任务，请核对配置" : "仅手动触发 · 最近 24 小时";
    } else {
      node.textContent = enabled == null ? "调度状态未知" : enabled ? "每 6 小时定时巡检" : "定时调度已停用";
    }
    node.className = `schedule ${enabled && name === "baseline-scanner" ? "good" : "neutral"}`;
    node.title = agent?.image ? `运行镜像 ${agent.image}` : "";
  }
  for (const id of ["run-host", "case-host"]) {
    const select = $(id);
    const selected = select.value;
    select.replaceChildren(...hosts.map(host => new Option(host, host)));
    if (hosts.includes(selected)) select.value = selected;
    else if (selected || !hosts.length) select.insertBefore(new Option("请选择目标主机", "", true, true), select.firstChild);
  }
  updateActions();
}
function showStats() {
  const groups = new Map([["good", "成功"], ["bad", "失败"], ["active", "执行中"], ["neutral", "其他"]]);
  const counts = new Map();
  for (const run of runs) {
    const style = tone(run.status);
    const group = groups.has(style) ? style : "neutral";
    counts.set(group, (counts.get(group) ?? 0) + 1);
  }
  $("recent-count").textContent = `最近 ${runs.length} 次`;
  $("legend").replaceChildren();
  $("bar").replaceChildren();
  for (const [style, name] of groups) {
    const count = counts.get(style) ?? 0;
    const item = element("span", name, style);
    item.append(element("b", count));
    $("legend").append(item);
    if (count) {
      const segment = element("span", null, style);
      segment.style.flex = String(count);
      $("bar").append(segment);
    }
  }
}

function pageTable(id, items, renderRow, size, pager) {
  const table = $(id);
  const body = table.tBodies[0];
  const max = Math.max(1, Math.ceil(items.length / size));
  const page = pages[id] = Math.min(max, pages[id]);
  const headings = table.tHead.rows[0].cells;
  body.replaceChildren(...items.slice((page - 1) * size, page * size).map(item => {
    const tr = renderRow(item);
    Array.from(tr.cells).forEach((cell, i) => { cell.dataset.heading = headings[i].textContent; });
    return tr;
  }));
  if (!items.length) {
    const cell = body.insertRow().insertCell();
    cell.className = "empty";
    cell.colSpan = table.tHead.rows[0].cells.length;
    cell.textContent = id === "runs" ? "暂无符合条件的运行记录" : "暂无符合条件的报告";
  }
  pager.replaceChildren(element("span", `共 ${items.length} 条`));
  if (max === 1) return;
  function step(text, delta, disabled) {
    const button = element("button", text);
    button.disabled = disabled;
    button.onclick = () => {
      pages[id] += delta;
      pageTable(id, items, renderRow, size, pager);
      table.scrollIntoView({ block: "nearest" });
    };
    return button;
  }
  pager.append(step("上一页", -1, page === 1), `${page} / ${max}`, step("下一页", 1, page === max));
}
function renderRuns() {
  const status = $("run-status").value;
  const filtered = runs.filter(run => (!agentFilter || run.agent_name === agentFilter) && (!status || run.status === status));
  pageTable("runs", filtered, run => {
    const columns = runDisplay(run);
    columns[3] = badge(run.status);
    if (run.report?.host) {
      const task = element("div", columns[1]);
      task.append(element("small", run.report.host, "secondary"));
      columns[1] = task;
    }
    const reports = run.reports ?? (run.report ? [run.report] : []);
    if (reports.length) {
      const links = element("div", null, "run-reports");
      for (const report of reports) {
        const empty = report.kind === "triage-no-new-cases";
        const text = empty ? "查看记录" : reports.length > 1 ? `查看 ${report.case_id}` : "查看报告";
        links.append(viewButton(report, text));
        if (empty) links.append(element("small", "无新增案件", "secondary"));
      }
      columns.push(links);
    } else {
      columns.push(run.triage_idle ? "无新增案件" : run.triage_duplicate ? "该修订已处理" : "—");
    }
    return row(columns);
  }, $("overview").hidden ? 20 : 8, $("run-pages"));
}
function loadRuns() {
  return load("runs", "runs?limit=20", data => {
    runs = data.runs ?? [];
    const select = $("run-status");
    const previous = select.value;
    const options = new Set(runs.map(run => run.status).filter(Boolean));
    if (previous) options.add(previous);
    select.replaceChildren(new Option("全部状态", ""), ...Array.from(options, s => new Option(label(s), s)));
    select.value = previous;
    showStats();
    renderRuns();
  });
}
export function conclusionText(report) {
  if (report.kind === "triage-no-new-cases") return "无新增案件";
  if (report.workflow === "triage") return report.verdict ? label(report.verdict) : "暂无结论";
  if (!report.overall_risk) return report.verdict ? label(report.verdict) : "暂无研判";
  const source = report.analysis_source === "rules" ? "规则兜底" : "AI 研判";
  return `${source} · ${label(report.overall_risk)}风险`;
}
function conclusion(report, compact) {
  const block = element("div", null, compact ? "report-result" : "report-summary");
  const risk = report.overall_risk;
  const style = ({ critical: "bad", high: "bad", medium: "warn", low: "good" })[risk] ?? tone(report.verdict);
  const text = conclusionText(report);
  block.append(element("span", text, risk || report.verdict ? `badge ${style}` : "muted"));
  if (report.analysis_summary) {
    const summary = element("div", reportText(report.analysis_summary), "analysis-text");
    if (compact) summary.title = summary.textContent;
    block.append(summary);
  }
  return block;
}
function reportPath(report) {
  return `reports/${report.workflow}/${encodeURIComponent(report.name)}`;
}
async function openReport(report) {
  const current = generation;
  const path = reportPath(report);
  const source = await (await api(path)).text();
  if (current !== generation) return;
  $("report-title").textContent = [reportName(report), report.host, "北京时间"].filter(Boolean).join(" · ");
  $("download").href = `/api/v1/${path}?download=1`;
  const article = $("report-view");
  renderReport(article, source, report.name);
  if (report.overall_risk) article.prepend(conclusion(report, false));
  article.hidden = false;
  if (!$("reader").open) $("reader").showModal();
  $("reader").scrollTop = 0;
}
function viewButton(report, text) {
  const view = element("button", text, "link");
  view.onclick = async () => {
    view.disabled = true;
    try { await openReport(report); }
    catch (error) { failure(error); }
    finally { view.disabled = false; }
  };
  return view;
}
function reportRow(report) {
  const link = element("a", "下载");
  link.href = `/api/v1/${reportPath(report)}?download=1`;
  const actions = element("div");
  actions.append(viewButton(report, "查看"), link);
  const title = element("div", report.kind === "triage-no-new-cases" ? "应急排查记录" : `${label(report.workflow)}报告`, "report-name");
  title.title = report.name;
  title.append(element("small", `报告编号 ${reportFileId(report)}`, "secondary"));
  const size = report.size >= 1024 ? `${(report.size / 1024).toFixed(1)} KB` : `${report.size} 字节`;
  const runId = element("span", report.run_short_id ?? "未关联", report.run_short_id ? "run-id" : "muted");
  return row([title, report.host || "未记录", runId, size, beijingTime(report.updated_at), conclusion(report, true), actions]);
}
function loadReports() {
  const params = new URLSearchParams();
  const workflow = $("report-workflow").value;
  const query = $("report-q").value.trim();
  if (workflow) params.set("workflow", workflow);
  if (query) {
    const match = [...labels].find(([key, text]) => text === query && !key.includes("-"));
    params.set("q", match?.[0] ?? query);
  }
  return load("reports", `reports?${params}`, data => {
    pageTable("reports", data.reports ?? [], reportRow, 12, $("report-pages"));
  });
}
async function refresh() {
  if (!role) return;
  const results = await Promise.allSettled([load("overview", "overview", overview), loadRuns(), loadReports()]);
  const failed = results.find(r => r.status === "rejected" && r.reason.name !== "AbortError");
  if (failed && role) failure(failed.reason);
}
async function submit(path, body, action) {
  if (busy || role !== "operator") return;
  const current = generation;
  busy = true;
  updateActions();
  const investigating = body.agent === "host-triage";
  if (investigating) {
    $("triage-action").textContent = "排查中…";
    message(`正在排查 ${body.payload.host_id} 最近 24 小时的登录、会话活动和维护授权，请稍候。`);
  } else message(`正在提交${action}…`);
  try {
    const { run = {} } = await jsonApi(path, { method: "POST", body: JSON.stringify(body) });
    if (current !== generation) return;
    const id = run.run_short_id ?? run.short_id ?? run.id;
    message(`${action}：${label(run.status)}${id ? `（${id}）` : ""}`, tone(run.status) === "bad");
    if (path.startsWith("cases/") && tone(run.status) === "good") $("case-form").reset();
    pages.runs = 1;
    if (investigating) {
      agentFilter = "";
      $("run-status").value = "";
      pages.reports = 1;
      $("report-workflow").value = "";
      $("report-q").value = "";
      for (const tab of document.querySelectorAll("#run-tabs button")) tab.setAttribute("aria-pressed", String(!tab.dataset.agent));
    }
    await refresh();
    if (current !== generation || !investigating || !id) return;
    const completed = runs.find(item => item.run_short_id === id || item.run_id === id);
    if (completed?.report && !completed.triage_idle) {
      message(`应急排查完成（${id}），可在运行记录或报告中心查看。`);
      if (!$("reader").open && !$("run-panel").hidden) await openReport(completed.report);
    } else if (completed?.triage_idle && completed.report) message(`无新增案件，本次未开展研判。可在运行记录查看排查记录（${id}）`);
    else if (completed?.triage_idle) message(`无新增案件，暂未找到排查记录（${id}）`);
    else if (completed?.triage_duplicate) message(`该修订已处理，请在报告中心按案件编号查看原报告（${id}）`);
    else if (tone(run.status) === "bad") message(`应急排查未完成（${id}），请核对证据采集和服务状态。`, true);
  } catch (error) { failure(error); }
  finally {
    if (current === generation) {
      busy = false;
      $("triage-action").textContent = "立即排查";
      updateActions();
    }
  }
}
function navigate() {
  const links = [...document.querySelectorAll("nav a")];
  if (role) message("");
  const current = links.find(link => link.hash === location.hash) ?? links[0];
  for (const link of links) {
    if (link === current) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  const view = current.hash;
  $("overview").hidden = $("all-runs").hidden = view !== "#home";
  $("run-panel").hidden = !["#home", "#records"].includes(view);
  $("report-panel").hidden = view !== "#reports-center";
  $("case-panel").hidden = view !== "#cases";
  pages.runs = 1;
  renderRuns();
  window.scrollTo(0, 0);
}
function setSession(data) {
  generation++;
  csrf = data?.csrf ?? "";
  role = data?.role ?? "";
  $("triage-action").textContent = "立即排查";
  busy = false;
  message("");
  $("app").hidden = $("who").hidden = !role;
  $("login-panel").hidden = Boolean(role);
  $("role-label").textContent = label(role);
  $("token").value = "";
  if (role) {
    navigate();
    refresh();
    return;
  }
  for (const request of requests.values()) request.abort();
  clearInterval(refreshTimer);
  $("interval").value = "0";
  $("reader").close();
  $("case-form").reset();
  $("report-search").reset();
  $("run-status").replaceChildren(new Option("全部状态", ""));
  agentFilter = "";
  for (const tab of document.querySelectorAll("#run-tabs button")) tab.setAttribute("aria-pressed", String(!tab.dataset.agent));
  for (const id of ["host-count", "agent-count", "scheduler-count", "baseline-enabled", "triage-enabled", "project", "updated", "recent-count"]) $(id).textContent = "—";
  $("report-view").hidden = true;
  for (const id of ["report-view", "run-host", "case-host", "report-pages", "run-pages", "legend", "bar"]) $(id).replaceChildren();
  for (const id of ["reports", "runs"]) $(id).tBodies[0].replaceChildren();
  runs = [];
  pages.reports = 1;
  updateActions();
}

function start() {
  const tick = () => { $("now").textContent = beijingTime(new Date()); };
  tick();
  setInterval(tick, 1000);
  window.addEventListener("hashchange", navigate);
  $("collapse").onclick = () => {
    const compact = $("app").classList.toggle("compact");
    $("collapse").setAttribute("aria-expanded", String(!compact));
    $("collapse").setAttribute("aria-label", compact ? "展开导航" : "收起导航");
  };
  $("login-form").onsubmit = async event => {
    event.preventDefault();
    const submitter = event.currentTarget.querySelector("button");
    submitter.disabled = true;
    try {
      setSession(await jsonApi("session", { method: "POST", body: JSON.stringify({ token: $("token").value }) }));
    } catch (error) { failure(error); }
    finally { submitter.disabled = false; }
  };
  $("logout").onclick = async () => {
    try {
      await api("session", { method: "DELETE" });
      setSession(null);
    } catch (error) { failure(error); }
  };
  $("refresh-all").onclick = refresh;
  $("interval").onchange = () => {
    clearInterval(refreshTimer);
    const seconds = Number($("interval").value);
    if (seconds) refreshTimer = setInterval(() => {
      if (!document.hidden && !busy && !requests.size) refresh();
    }, seconds * 1000);
  };
  for (const [id, agent] of [["run-baseline", "baseline-scanner"], ["run-triage", "host-triage"]]) {
    $(id).onclick = () => submit("runs", { agent, payload: { host_id: $("run-host").value } }, label(agent));
  }
  $("run-host").onchange = $("case-host").onchange = updateActions;
  $("case-form").onsubmit = event => {
    event.preventDefault();
    const action = event.submitter?.dataset.action;
    if (!action) return;
    const caseId = $("case-id").value.trim();
    const reason = $("case-reason").value.trim();
    if (!/^IR-[A-Za-z0-9._-]{1,80}$/.test(caseId)) return message("请填写以 IR- 开头的案件编号", true);
    if (reason.length < 2) return message("请填写至少两个字的处置原因", true);
    submit(`cases/${encodeURIComponent(caseId)}/${action}`, {
      hostId: $("case-host").value, reason, revision: Number($("case-revision").value),
    }, label(action));
  };
  $("refresh-runs").onclick = () => loadRuns().catch(failure);
  $("run-status").onchange = () => { pages.runs = 1; renderRuns(); };
  const tabs = document.querySelectorAll("#run-tabs button");
  for (const button of tabs) button.onclick = () => {
    for (const tab of tabs) tab.setAttribute("aria-pressed", String(tab === button));
    agentFilter = button.dataset.agent;
    pages.runs = 1;
    renderRuns();
  };
  function search() {
    pages.reports = 1;
    loadReports().catch(failure);
  }
  $("report-search").onsubmit = event => { event.preventDefault(); search(); };
  $("report-workflow").onchange = $("refresh-reports").onclick = search;
  $("case-panel").querySelector("a").onclick = () => {
    $("report-workflow").value = "triage";
    $("report-q").value = "";
    search();
  };
  $("close-report").onclick = () => $("reader").close();
  $("reader").onclose = () => {
    $("report-view").hidden = true;
    $("report-view").replaceChildren();
    $("download").removeAttribute("href");
  };
  jsonApi("session").then(setSession).catch(() => setSession(null));
}
if (typeof document !== "undefined") start();
