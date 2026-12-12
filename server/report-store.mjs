// 只读展示 Guest 报告：目录固定、文件名白名单，不接受请求拼接路径。
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

export const WORKFLOWS = ["baseline", "triage"];

export class ReportError extends Error {
  constructor(kind, message) {
    super(message);
    this.name = "ReportError";
    this.kind = kind;
  }
}

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,160}\.(md|json)$/;

function rootFor(root, workflow) {
  if (!WORKFLOWS.includes(workflow)) throw new ReportError("invalid_input", "未知报告类型");
  return path.join(root, workflow === "baseline" ? "baseline-agent" : "baseline-triage", "reports");
}

const RISK_NAMES = new Map([["critical", "严重风险"], ["high", "高风险"], ["medium", "中风险"], ["low", "低风险"]]);

// 调度运行编号、Guest 运行编号和文件名相互独立。只接受成功运行明确返回的文件。
function baselineOutputs(runs) {
  const matches = new Map();
  for (const run of runs) {
    if (run.agent_name !== "baseline-scanner" || run.status !== "succeeded" || !run.run_short_id) continue;
    try {
      const result = typeof run.result_json === "string" ? JSON.parse(run.result_json) : run.result_json;
      if (!result?.ok || result.exitCode !== 0) continue;
      const output = JSON.parse(result.stdout);
      if (!output?.ok || output.workflow !== "host-baseline" || !output.app_run_id || !Array.isArray(output.reports)) continue;
      const ids = new Set(output.reports.filter(name => typeof name === "string" && NAME_PATTERN.test(name))
        .map(name => path.parse(name).name));
      if (ids.size !== 1) continue;
      const [id] = ids;
      matches.set(id, matches.has(id) ? null : { runId: run.run_short_id, appId: output.app_run_id });
    } catch {
      // 旧工作流或不完整的结果不参与关联，不按时间猜测。
    }
  }
  return matches;
}

function summaryOf(dir, workflow, id, files, match) {
  const name = files.md ?? files.json;
  const stat = statSync(path.join(dir, name), { throwIfNoEntry: false });
  if (!stat?.isFile()) return null;
  const summary = { name, workflow, id, format: path.extname(name).slice(1), size: stat.size, updated_at: stat.mtime.toISOString() };
  if (!files.json) return summary;
  const fullPath = path.join(dir, files.json);
  try {
    const info = files.md ? statSync(fullPath) : stat;
    summary.updated_at = new Date(Math.max(stat.mtimeMs, info.mtimeMs)).toISOString();
    if (info.size > 2 * 1024 * 1024) return summary;
    const doc = JSON.parse(readFileSync(fullPath, "utf8"));
    summary.verdict = doc.verdict ?? doc.result?.verdict ?? null;
    summary.host = doc.host_id ?? doc.host?.host_id ?? null;
    summary.status = doc.status ?? null;
    summary.case_id = doc.case_id ?? doc.case?.case_id ?? null;
    summary.rules_version = doc.rules_version ?? null;
    if (match && match.appId === doc.app_run_id) summary.run_short_id = match.runId;
    const analysis = doc.model_analysis;
    if (workflow === "baseline" && RISK_NAMES.has(analysis?.overall_risk)) {
      const fallback = analysis.fallback || doc.analysis_error || doc.model_call?.outcome === "error";
      summary.analysis_source = fallback ? "rules" : "ai";
      summary.overall_risk = analysis.overall_risk;
      if (typeof analysis.summary === "string") summary.analysis_summary = analysis.summary.trim().slice(0, 1200);
    }
  } catch {
    // 成对文件写入中或 JSON 损坏时，Markdown 仍然可读。
  }
  return summary;
}

export function listReports(root, workflow, { limit = 50, query = "", runs = [], linkedOnly = false } = {}) {
  const dir = rootFor(root, workflow);
  const matches = workflow === "baseline" ? baselineOutputs(runs) : new Map();
  if (linkedOnly && !matches.size) return [];
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw new ReportError("unavailable", "报告目录不可读");
  }
  // 先归并同名文件，再查询、排序和限量。预览用 Markdown，元数据取配套 JSON。
  const groups = new Map();
  for (const entry of entries) {
    if (!entry.isFile() || !NAME_PATTERN.test(entry.name)) continue;
    const { name: id, ext } = path.parse(entry.name);
    if (linkedOnly && !matches.get(id)) continue;
    if (!groups.has(id)) groups.set(id, {});
    groups.get(id)[ext.slice(1)] = entry.name;
  }
  const needle = String(query ?? "").trim().toLowerCase();
  const reports = [];
  for (const [id, files] of groups) {
    const item = summaryOf(dir, workflow, id, files, matches.get(id));
    if (!item || (linkedOnly && !item.run_short_id)) continue;
    if (needle && ![files.md, files.json, item.verdict, item.status, item.case_id, item.host, item.run_short_id,
      item.overall_risk, RISK_NAMES.get(item.overall_risk), item.analysis_summary].filter(Boolean).join(" ").toLowerCase().includes(needle)) continue;
    reports.push(item);
  }
  return reports.sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, Math.max(1, Math.min(limit, 200)));
}

export function readReport(root, workflow, name) {
  if (typeof name !== "string" || !NAME_PATTERN.test(name)) {
    throw new ReportError("invalid_input", "报告名称不合法");
  }
  const dir = rootFor(root, workflow);
  const full = path.resolve(dir, name);
  if (path.dirname(full) !== path.resolve(dir)) throw new ReportError("invalid_input", "路径越界");
  const stat = statSync(full, { throwIfNoEntry: false });
  if (!stat || !stat.isFile()) throw new ReportError("not_found", "报告不存在");
  if (stat.size > 4 * 1024 * 1024) throw new ReportError("invalid_input", "报告过大");
  return { name, contentType: name.endsWith(".md") ? "text/markdown; charset=utf-8" : "application/json; charset=utf-8", body: readFileSync(full, "utf8") };
}
