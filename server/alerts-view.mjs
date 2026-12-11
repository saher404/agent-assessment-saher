// 告警报告只读视图（Stage 4/5）：控制面读取 CLI 产出的报告文件，不写回、不再判定。
// 只接受目录内 *.json，字段白名单化；不返回原始告警正文。
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.json$/;
const MAX_FILES = 50;
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_RECORDS = 200;

export class AlertViewError extends Error {
  constructor(kind, message) {
    super(message);
    this.name = "AlertViewError";
    this.kind = kind;
  }
}

function sanitizeRecord(record) {
  if (!record || typeof record !== "object") return null;
  return {
    alert_id: typeof record.alert_id === "string" ? record.alert_id : null,
    fingerprint: typeof record.fingerprint === "string" ? record.fingerprint : null,
    severity: typeof record.severity === "string" ? record.severity : null,
    decision: record.decision === "suppressed" ? "suppressed" : "kept",
    reason: typeof record.reason === "string" ? record.reason : null,
    duplicate_of: typeof record.duplicate_of === "string" ? record.duplicate_of : null,
    group_id: typeof record.group_id === "string" ? record.group_id : null,
  };
}

function sanitizeReport(name, document) {
  const metrics = document?.metrics && typeof document.metrics === "object" ? document.metrics : {};
  const records = Array.isArray(document?.records) ? document.records : [];
  return {
    name,
    input: Number.isFinite(metrics.input) ? metrics.input : null,
    kept: Number.isFinite(metrics.kept) ? metrics.kept : null,
    suppressed: Number.isFinite(metrics.suppressed) ? metrics.suppressed : null,
    suppressed_by_reason: metrics.suppressed_by_reason ?? {},
    high_severity_input: Number.isFinite(metrics.high_severity_input) ? metrics.high_severity_input : null,
    high_severity_kept: Number.isFinite(metrics.high_severity_kept) ? metrics.high_severity_kept : null,
    groups: Array.isArray(document?.groups) ? document.groups.length : null,
    rejected: Array.isArray(document?.rejected) ? document.rejected.length : 0,
    records: records.slice(0, MAX_RECORDS).map(sanitizeRecord).filter(Boolean),
    truncated: records.length > MAX_RECORDS,
  };
}

export function listAlertReports(directory) {
  if (!directory) throw new AlertViewError("configuration", "未配置告警报告目录");
  let names;
  try {
    names = readdirSync(directory);
  } catch (error) {
    throw new AlertViewError("unavailable", `无法读取告警报告目录: ${error.code ?? "error"}`);
  }
  const entries = [];
  for (const name of names.filter((item) => SAFE_NAME.test(item))) {
    const full = path.join(directory, name);
    let info;
    try {
      info = statSync(full);
    } catch {
      continue;
    }
    if (!info.isFile() || info.size > MAX_BYTES) continue;
    entries.push({ name, full, mtime: info.mtimeMs });
  }
  entries.sort((a, b) => b.mtime - a.mtime);
  return entries.slice(0, MAX_FILES).map(({ name, full }) => {
    let document = {};
    try {
      document = JSON.parse(readFileSync(full, "utf8"));
    } catch {
      document = {};
    }
    const report = sanitizeReport(name, document);
    delete report.records;
    return report;
  });
}

export function readAlertReport(directory, name) {
  if (!SAFE_NAME.test(String(name ?? ""))) {
    throw new AlertViewError("invalid_input", "报告名不合法");
  }
  const full = path.join(directory, name);
  let raw;
  try {
    const info = statSync(full);
    if (!info.isFile() || info.size > MAX_BYTES) throw new AlertViewError("invalid_input", "报告不可用");
    raw = readFileSync(full, "utf8");
  } catch (error) {
    if (error instanceof AlertViewError) throw error;
    throw new AlertViewError("not_found", "报告不存在");
  }
  let document;
  try {
    document = JSON.parse(raw);
  } catch {
    throw new AlertViewError("invalid_input", "报告不是合法 JSON");
  }
  return sanitizeReport(name, document);
}
