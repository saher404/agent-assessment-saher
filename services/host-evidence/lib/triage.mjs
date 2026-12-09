// 只读应急证据服务的核心逻辑：不依赖 OctoBus SDK，便于离线回归。
//
// 数据布局与 IR-T1 采集器一致：
//   <root>/cases/<host>/<case_id>/case.json
//   <root>/cases/<host>/<case_id>/revisions/<NNNN>.json
//   <root>/evidence/<host>/<case_id>/<revision>/<group>.json
//   <root>/manifest.jsonl（摘要外置，服务只读不校验 manifest）
//
// 约束（docs/host-triage.md）：清单有界；固定 revision 与固定证据组；
// 拒绝跨主机/跨案件；摘要冲突与缺数据按不同错误返回。

import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

export const CODES = {
  INVALID_ARGUMENT: "INVALID_ARGUMENT",
  NOT_FOUND: "NOT_FOUND",
  UNAVAILABLE: "UNAVAILABLE",
  PERMISSION_DENIED: "PERMISSION_DENIED",
};

export class TriageError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "TriageError";
    this.code = code;
    this.details = details;
  }
}

const HOST_RE = /^[a-z0-9][a-z0-9-]*$/;
const CASE_RE = /^IR-[A-Za-z0-9-]+$/;
const PREFIX_RE = /^[A-Za-z0-9-]{0,64}$/;
const UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const GROUPS = new Set(["auth", "activity", "maintenance"]);
const STATUSES = new Set(["open", "awaiting_review", "closed"]);
const CLUE_TYPES = new Set(["ssh_login", "privileged_action", "other"]);

const DEFAULT_MAX_BYTES = 1024 * 1024;
const DEFAULT_PAGE = 20;
const MAX_PAGE = 100;

export function normalizeConfig(config = {}) {
  const triageRoot = config.triageRoot;
  if (typeof triageRoot !== "string" || triageRoot.length === 0) {
    throw new TriageError(CODES.UNAVAILABLE, "triageRoot 未配置");
  }
  if (typeof config.hostId !== "string" || !HOST_RE.test(config.hostId)) {
    throw new TriageError(CODES.UNAVAILABLE, "hostId 未正确配置");
  }
  const allowedHosts =
    Array.isArray(config.allowedHosts) && config.allowedHosts.length > 0
      ? [...config.allowedHosts]
      : [config.hostId];
  if (!allowedHosts.includes(config.hostId)) {
    throw new TriageError(CODES.UNAVAILABLE, "allowedHosts 必须包含 hostId");
  }
  const maxEvidenceBytes = Number.isInteger(config.maxEvidenceBytes)
    ? config.maxEvidenceBytes
    : DEFAULT_MAX_BYTES;
  const maxPageSize = Number.isInteger(config.maxPageSize) ? config.maxPageSize : MAX_PAGE;
  return {
    triageRoot,
    hostId: config.hostId,
    allowedHosts,
    maxEvidenceBytes,
    maxPageSize: Math.min(maxPageSize, MAX_PAGE),
  };
}

function pickField(request, camel, snake) {
  if (request && request[camel] !== undefined) return request[camel];
  if (request && request[snake] !== undefined) return request[snake];
  return undefined;
}

export function requireHost(request, limits) {
  const hostId = pickField(request, "hostId", "host_id");
  if (typeof hostId !== "string" || hostId.length === 0) {
    throw new TriageError(CODES.INVALID_ARGUMENT, "缺少 host_id");
  }
  if (!HOST_RE.test(hostId)) {
    throw new TriageError(CODES.INVALID_ARGUMENT, "host_id 不合法");
  }
  if (hostId !== limits.hostId || !limits.allowedHosts.includes(hostId)) {
    throw new TriageError(CODES.PERMISSION_DENIED, "拒绝跨主机读取");
  }
  return hostId;
}

function parseLimit(value, limits) {
  if (value === undefined || value === 0) return Math.min(DEFAULT_PAGE, limits.maxPageSize);
  if (!Number.isInteger(value) || value < 1 || value > limits.maxPageSize) {
    throw new TriageError(CODES.INVALID_ARGUMENT, "limit 超出允许范围");
  }
  return value;
}

function parseCursor(value) {
  if (value === undefined || value === "") return 0;
  if (typeof value !== "string" || !/^\d{1,10}$/.test(value)) {
    throw new TriageError(CODES.INVALID_ARGUMENT, "cursor 不合法");
  }
  return Number(value);
}

function parseSince(value) {
  if (value === undefined || value === "") return null;
  if (typeof value !== "string" || !UTC_RE.test(value)) {
    throw new TriageError(CODES.INVALID_ARGUMENT, "since 必须是 UTC 时间");
  }
  return value;
}

function parsePrefix(value) {
  if (value === undefined || value === "") return null;
  if (typeof value !== "string" || !PREFIX_RE.test(value)) {
    throw new TriageError(CODES.INVALID_ARGUMENT, "prefix 不合法");
  }
  return value;
}

function parseRevision(value) {
  if (!Number.isInteger(value) || value < 1) {
    throw new TriageError(CODES.INVALID_ARGUMENT, "revision 必须是正整数");
  }
  return value;
}

function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

async function readJson(file) {
  let raw;
  try {
    raw = await readFile(file);
  } catch (error) {
    if (error && error.code === "ENOENT") return null;
    throw new TriageError(CODES.UNAVAILABLE, "元数据读取失败");
  }
  try {
    return JSON.parse(raw.toString("utf8"));
  } catch {
    throw new TriageError(CODES.UNAVAILABLE, "元数据不是合法 JSON");
  }
}

async function safeReaddir(directory) {
  try {
    return await readdir(directory);
  } catch (error) {
    if (error && error.code === "ENOENT") return null;
    throw new TriageError(CODES.UNAVAILABLE, "目录读取失败");
  }
}

function assertCase(document, hostId, caseId) {
  if (!document || typeof document !== "object") {
    throw new TriageError(CODES.UNAVAILABLE, "案件结构不合法");
  }
  if (document.triage_schema_version !== 1) {
    throw new TriageError(CODES.UNAVAILABLE, "案件 schema 版本不匹配");
  }
  if (document.case_id !== caseId || document.host_id !== hostId) {
    throw new TriageError(CODES.UNAVAILABLE, "案件归属与请求不一致");
  }
  if (!Number.isInteger(document.revision) || document.revision < 1) {
    throw new TriageError(CODES.UNAVAILABLE, "案件修订号不合法");
  }
  if (!Number.isInteger(document.publish_seq) || document.publish_seq < 0) {
    throw new TriageError(CODES.UNAVAILABLE, "案件发布序号不合法");
  }
  if (!STATUSES.has(document.status)) {
    throw new TriageError(CODES.UNAVAILABLE, "案件状态不合法");
  }
  if (!document.clue || !CLUE_TYPES.has(document.clue.type)) {
    throw new TriageError(CODES.UNAVAILABLE, "案件线索类型不合法");
  }
  if (!document.window || !UTC_RE.test(document.window.start) || !UTC_RE.test(document.window.end)) {
    throw new TriageError(CODES.UNAVAILABLE, "案件时间窗不合法");
  }
  if (typeof document.created_at !== "string" || !UTC_RE.test(document.created_at)) {
    throw new TriageError(CODES.UNAVAILABLE, "案件登记时间不合法");
  }
  if (!Array.isArray(document.evidence_groups)) {
    throw new TriageError(CODES.UNAVAILABLE, "案件缺少证据组");
  }
}

function summaryOf(document) {
  return {
    caseId: document.case_id,
    hostId: document.host_id,
    revision: document.revision,
    status: document.status,
    windowStart: document.window.start,
    windowEnd: document.window.end,
    clueType: document.clue.type,
    publishSeq: document.publish_seq,
    createdAt: document.created_at,
  };
}

export async function listCases(limits, request = {}) {
  const hostId = requireHost(request, limits);
  const limit = parseLimit(pickField(request, "limit", "limit"), limits);
  const cursor = parseCursor(pickField(request, "cursor", "cursor"));
  const since = parseSince(pickField(request, "since", "since"));
  const prefix = parsePrefix(pickField(request, "prefix", "prefix"));

  const names = await safeReaddir(path.join(limits.triageRoot, "cases", hostId));
  if (!names) return { cases: [], nextCursor: "", total: 0 };

  const matched = [];
  for (const name of names.filter((item) => CASE_RE.test(item)).sort()) {
    const document = await readJson(path.join(limits.triageRoot, "cases", hostId, name, "case.json"));
    if (!document) {
      throw new TriageError(CODES.UNAVAILABLE, "案件缺少 case.json");
    }
    assertCase(document, hostId, name);
    if (prefix && !document.case_id.startsWith(prefix)) continue;
    if (since && document.created_at < since) continue;
    matched.push(document);
  }
  matched.sort((left, right) => left.publish_seq - right.publish_seq || left.case_id.localeCompare(right.case_id));
  const total = matched.length;
  const remaining = matched.filter((item) => item.publish_seq > cursor);
  const page = remaining.slice(0, limit);
  const nextCursor = remaining.length > limit ? String(page[page.length - 1].publish_seq) : "";
  return { cases: page.map(summaryOf), nextCursor, total };
}

function assertPackage(document, expected) {
  if (!document || typeof document !== "object") {
    throw new TriageError(CODES.UNAVAILABLE, "证据包结构不合法");
  }
  if (document.triage_schema_version !== 1) {
    throw new TriageError(CODES.UNAVAILABLE, "证据包 schema 版本不匹配");
  }
  if (
    document.package_id !== expected.packageId ||
    document.case_id !== expected.caseId ||
    document.host_id !== expected.hostId ||
    document.revision !== expected.revision ||
    document.group !== expected.group
  ) {
    throw new TriageError(CODES.UNAVAILABLE, "证据包归属与请求不一致");
  }
  if (!Array.isArray(document.events) || document.event_count !== document.events.length) {
    throw new TriageError(CODES.UNAVAILABLE, "证据包事件计数不一致");
  }
}

export async function getCaseEvidence(limits, request = {}) {
  const hostId = requireHost(request, limits);
  const caseId = pickField(request, "caseId", "case_id");
  if (typeof caseId !== "string" || !CASE_RE.test(caseId)) {
    throw new TriageError(CODES.INVALID_ARGUMENT, "case_id 不合法");
  }
  const revision = parseRevision(pickField(request, "revision", "revision"));
  const group = pickField(request, "group", "group");
  if (typeof group !== "string" || !GROUPS.has(group)) {
    throw new TriageError(CODES.INVALID_ARGUMENT, "group 必须是 auth/activity/maintenance");
  }

  const caseDir = path.join(limits.triageRoot, "cases", hostId, caseId);
  const entries = await safeReaddir(caseDir);
  if (!entries) {
    throw new TriageError(CODES.NOT_FOUND, "案件不存在");
  }
  const revisionFile = path.join(
    caseDir,
    "revisions",
    `${String(revision).padStart(4, "0")}.json`
  );
  const document = await readJson(revisionFile);
  if (!document) {
    throw new TriageError(CODES.NOT_FOUND, "案件修订不存在");
  }
  assertCase(document, hostId, caseId);
  if (document.revision !== revision) {
    throw new TriageError(CODES.UNAVAILABLE, "案件修订号与文件名不一致");
  }
  const reference = (document.evidence_groups || []).find((item) => item && item.group === group);
  if (!reference) {
    throw new TriageError(CODES.NOT_FOUND, "该修订没有此证据组");
  }

  const file = path.join(limits.triageRoot, "evidence", hostId, caseId, String(revision), `${group}.json`);
  let raw;
  try {
    raw = await readFile(file);
  } catch (error) {
    if (error && error.code === "ENOENT") {
      throw new TriageError(CODES.NOT_FOUND, "证据包不存在");
    }
    throw new TriageError(CODES.UNAVAILABLE, "证据包读取失败");
  }
  if (raw.length > limits.maxEvidenceBytes) {
    throw new TriageError(CODES.UNAVAILABLE, "证据超过大小上限");
  }
  const digest = sha256Hex(raw);
  if (digest !== reference.sha256) {
    throw new TriageError(CODES.UNAVAILABLE, "证据摘要与案件修订不一致", {
      reason: "digest_mismatch",
    });
  }
  let documentPackage;
  try {
    documentPackage = JSON.parse(raw.toString("utf8"));
  } catch {
    throw new TriageError(CODES.UNAVAILABLE, "证据包不是合法 JSON");
  }
  assertPackage(documentPackage, {
    packageId: reference.package_id,
    caseId,
    hostId,
    revision,
    group,
  });
  return {
    evidenceId: reference.package_id,
    jsonUtf8: raw.toString("base64"),
    sha256: digest,
    revision,
    group,
    eventCount: documentPackage.event_count,
  };
}
