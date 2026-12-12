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

function summaryOf(file, fullPath, workflow) {
  const stat = statSync(fullPath);
  const base = file.replace(/\.(md|json)$/, "");
  const summary = {
    name: file,
    workflow,
    format: path.extname(file).slice(1),
    size: stat.size,
    updated_at: stat.mtime.toISOString(),
    id: base,
  };
  if (summary.format === "json" && stat.size <= 2 * 1024 * 1024) {
    try {
      const doc = JSON.parse(readFileSync(fullPath, "utf8"));
      summary.verdict = doc.verdict ?? doc.result?.verdict ?? null;
      summary.host = doc.host_id ?? doc.host?.host_id ?? null;
      summary.status = doc.status ?? null;
      summary.case_id = doc.case_id ?? doc.case?.case_id ?? null;
      summary.rules_version = doc.rules_version ?? null;
    } catch {
      // 报告损坏不影响列表
    }
  }
  return summary;
}

export function listReports(root, workflow, { limit = 50, query = "" } = {}) {
  const dir = rootFor(root, workflow);
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw new ReportError("unavailable", "报告目录不可读");
  }
  const needle = String(query ?? "").trim().toLowerCase();
  const files = entries
    .filter((entry) => entry.isFile() && NAME_PATTERN.test(entry.name))
    .map((entry) => summaryOf(entry.name, path.join(dir, entry.name), workflow))
    .filter((item) => {
      if (!needle) return true;
      return [item.name, item.id, item.verdict, item.status, item.case_id, item.host].filter(Boolean).join(" ").toLowerCase().includes(needle);
    })
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  const capped = files.slice(0, Math.max(1, Math.min(limit, 200)));
  // 同一报告同时有 json/md 时只保留较新的格式条目，避免列表成对出现
  const seen = new Map();
  for (const item of capped) {
    const current = seen.get(item.id);
    if (!current || item.updated_at > current.updated_at) seen.set(item.id, item);
  }
  return [...seen.values()];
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
