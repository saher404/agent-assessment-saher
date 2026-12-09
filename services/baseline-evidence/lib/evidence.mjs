// 只读证据的核心逻辑：不依赖 OctoBus SDK，便于离线回归。
//
// 数据布局与 T02 采集器一致：
//   <root>/snapshots/<host_id>/<seq:06d>.json
//   <root>/index/<host_id>.json
//   <root>/changes/<host_id>/*.json   （变更记录，可选）
//
// 约束（docs/contracts.md §3）：只接受有界选择器；拒绝跨主机 ID 与客户端路径；
// 校验快照自述字段与索引摘要；参数/响应大小上限取自实例配置。

import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

export const CODES = {
  INVALID_ARGUMENT: "INVALID_ARGUMENT",
  NOT_FOUND: "NOT_FOUND",
  UNAVAILABLE: "UNAVAILABLE",
  PERMISSION_DENIED: "PERMISSION_DENIED",
};

export class EvidenceError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "EvidenceError";
    this.code = code;
    this.details = details;
  }
}

const HOST_RE = /^[a-z0-9][a-z0-9-]*$/;
const SNAPSHOT_RE = /^([a-z0-9][a-z0-9-]*)-(\d{6})$/;
const COMPONENT_RE = /^[a-z0-9][a-z0-9-]*$/;
const DEFAULT_MAX_BYTES = 1024 * 1024;

export function normalizeConfig(config = {}) {
  const evidenceRoot = config.evidenceRoot;
  if (typeof evidenceRoot !== "string" || evidenceRoot.length === 0) {
    throw new EvidenceError(CODES.UNAVAILABLE, "evidenceRoot 未配置");
  }
  const maxEvidenceBytes = Number.isInteger(config.maxEvidenceBytes)
    ? config.maxEvidenceBytes
    : DEFAULT_MAX_BYTES;
  const allowedHosts = Array.isArray(config.allowedHosts) && config.allowedHosts.length > 0
    ? [...config.allowedHosts]
    : null;
  return { evidenceRoot, maxEvidenceBytes, allowedHosts };
}

export function requireHost(hostId, allowedHosts) {
  if (typeof hostId !== "string" || !HOST_RE.test(hostId)) {
    throw new EvidenceError(CODES.INVALID_ARGUMENT, "host_id 不合法");
  }
  if (allowedHosts && !allowedHosts.includes(hostId)) {
    throw new EvidenceError(CODES.PERMISSION_DENIED, "host 不在允许列表内");
  }
  return hostId;
}

function parseSnapshotId(value) {
  if (typeof value !== "string") {
    throw new EvidenceError(CODES.INVALID_ARGUMENT, "snapshot id 必须是字符串");
  }
  const match = SNAPSHOT_RE.exec(value);
  if (!match) {
    throw new EvidenceError(CODES.INVALID_ARGUMENT, "snapshot id 格式不合法");
  }
  return { id: value, host: match[1], seq: Number(match[2]) };
}

function pickField(request, camel, snake) {
  if (request && request[camel] !== undefined) return { present: true, value: request[camel] };
  if (request && request[snake] !== undefined) return { present: true, value: request[snake] };
  return { present: false, value: undefined };
}

export function parseSelector(request = {}) {
  // 实机（OctoBus + protobuf-es）把 oneof 解码成
  //   { selector: { case: "latest" | "snapshotId" | "previousOf", value } }
  // 单元测试与本地调用使用平铺字段，两种形状都要支持。
  const union = request.selector;
  if (union && typeof union === "object" && typeof union.case === "string" && union.case !== "") {
    if (union.case === "latest") {
      if (union.value !== true) {
        throw new EvidenceError(CODES.INVALID_ARGUMENT, "latest 只接受显式 true");
      }
      return { kind: "latest" };
    }
    if (union.case === "snapshotId" || union.case === "snapshot_id") {
      return { kind: "id", target: parseSnapshotId(union.value) };
    }
    if (union.case === "previousOf" || union.case === "previous_of") {
      return { kind: "previousOf", target: parseSnapshotId(union.value) };
    }
    throw new EvidenceError(CODES.INVALID_ARGUMENT, "未知的选择器");
  }

  const latest = pickField(request, "latest", "latest");
  const snapshotId = pickField(request, "snapshotId", "snapshot_id");
  const previousOf = pickField(request, "previousOf", "previous_of");
  const present = [];
  if (latest.present && latest.value === true) present.push("latest");
  if (snapshotId.present && typeof snapshotId.value === "string" && snapshotId.value !== "") {
    present.push("snapshotId");
  }
  if (previousOf.present && typeof previousOf.value === "string" && previousOf.value !== "") {
    present.push("previousOf");
  }
  if (present.length !== 1) {
    throw new EvidenceError(CODES.INVALID_ARGUMENT, "必须且只能指定一个选择器");
  }
  if (present[0] === "latest") {
    return { kind: "latest" };
  }
  if (present[0] === "snapshotId") {
    return { kind: "id", target: parseSnapshotId(snapshotId.value) };
  }
  return { kind: "previousOf", target: parseSnapshotId(previousOf.value) };
}

function snapshotFile(root, hostId, seq) {
  return path.join(root, "snapshots", hostId, `${String(seq).padStart(6, "0")}.json`);
}

function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

async function readEvidenceFile(file, maxBytes) {
  let raw;
  try {
    raw = await readFile(file);
  } catch (error) {
    if (error && error.code === "ENOENT") {
      throw new EvidenceError(CODES.NOT_FOUND, "证据不存在");
    }
    throw new EvidenceError(CODES.UNAVAILABLE, "证据读取失败");
  }
  if (raw.length > maxBytes) {
    throw new EvidenceError(CODES.UNAVAILABLE, "证据超过大小上限");
  }
  let document;
  try {
    document = JSON.parse(raw.toString("utf8"));
  } catch {
    throw new EvidenceError(CODES.UNAVAILABLE, "证据不是合法 JSON");
  }
  return { raw, document, sha256: sha256Hex(raw) };
}

async function readJson(file) {
  let raw;
  try {
    raw = await readFile(file);
  } catch (error) {
    if (error && error.code === "ENOENT") return null;
    throw new EvidenceError(CODES.UNAVAILABLE, "索引读取失败");
  }
  try {
    return JSON.parse(raw.toString("utf8"));
  } catch {
    throw new EvidenceError(CODES.UNAVAILABLE, "索引不是合法 JSON");
  }
}

function assertOwner(document, hostId, snapshotId) {
  if (!document || typeof document !== "object") {
    throw new EvidenceError(CODES.UNAVAILABLE, "证据结构不合法");
  }
  if (document.host_id !== hostId) {
    throw new EvidenceError(CODES.UNAVAILABLE, "证据主机与请求不一致");
  }
  if (snapshotId && document.snapshot_id !== snapshotId) {
    throw new EvidenceError(CODES.UNAVAILABLE, "证据 ID 与请求不一致");
  }
}

function toBlob(evidenceId, read) {
  return {
    evidenceId,
    jsonUtf8: read.raw.toString("base64"),
    sha256: read.sha256,
  };
}

async function loadSnapshot(limits, hostId, snapshotId, seq) {
  const file = snapshotFile(limits.evidenceRoot, hostId, seq);
  const read = await readEvidenceFile(file, limits.maxEvidenceBytes);
  assertOwner(read.document, hostId, snapshotId);
  if (read.document.seq !== seq) {
    throw new EvidenceError(CODES.UNAVAILABLE, "证据序号与请求不一致");
  }
  return read;
}

export async function resolveSnapshot(limits, hostId, request) {
  const host = requireHost(hostId, limits.allowedHosts);
  const selector = parseSelector(request);

  if (selector.kind === "latest") {
    const index = await readJson(path.join(limits.evidenceRoot, "index", `${host}.json`));
    if (!index) throw new EvidenceError(CODES.NOT_FOUND, "该主机尚无已发布快照");
    const attempt = index.last_attempt;
    if (attempt && attempt.status === "failed") {
      throw new EvidenceError(CODES.UNAVAILABLE, "最近一次采集失败，拒绝回退到旧快照", {
        reason: "recent_collection_failed",
        error_class: attempt.error_class ?? null,
      });
    }
    if (!Number.isInteger(index.latest_seq)) {
      throw new EvidenceError(CODES.UNAVAILABLE, "索引缺少最新序号");
    }
    const read = await loadSnapshot(limits, host, index.latest_snapshot_id, index.latest_seq);
    if (index.latest_sha256 && read.sha256 !== index.latest_sha256) {
      throw new EvidenceError(CODES.UNAVAILABLE, "证据摘要与索引不一致");
    }
    return toBlob(read.document.snapshot_id, read);
  }

  const target = selector.target;
  if (target.host !== host) {
    throw new EvidenceError(CODES.PERMISSION_DENIED, "拒绝跨主机的快照 ID");
  }

  if (selector.kind === "id") {
    const read = await loadSnapshot(limits, host, target.id, target.seq);
    return toBlob(read.document.snapshot_id, read);
  }

  // previous_of：先确认目标存在，再取严格小于它的最大序号。
  await loadSnapshot(limits, host, target.id, target.seq);
  const directory = path.join(limits.evidenceRoot, "snapshots", host);
  let names;
  try {
    names = await readdir(directory);
  } catch (error) {
    if (error && error.code === "ENOENT") {
      throw new EvidenceError(CODES.NOT_FOUND, "该主机尚无已发布快照");
    }
    throw new EvidenceError(CODES.UNAVAILABLE, "快照目录读取失败");
  }
  const candidates = names
    .map((name) => /^(\d{6})\.json$/.exec(name))
    .filter(Boolean)
    .map((match) => Number(match[1]))
    .filter((seq) => seq < target.seq);
  if (candidates.length === 0) {
    throw new EvidenceError(CODES.NOT_FOUND, "没有更早的批次");
  }
  const seq = Math.max(...candidates);
  const snapshotId = `${host}-${String(seq).padStart(6, "0")}`;
  const read = await loadSnapshot(limits, host, snapshotId, seq);
  return toBlob(read.document.snapshot_id, read);
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    const output = {};
    for (const key of Object.keys(value).sort()) output[key] = stableValue(value[key]);
    return output;
  }
  return value;
}

function canonicalBytes(document) {
  return Buffer.from(`${JSON.stringify(stableValue(document))}\n`, "utf8");
}

function assertChangeRecord(record) {
  const required = ["change_id", "target", "from_snapshot_id", "to_snapshot_id", "changed_at", "source", "changes"];
  for (const key of required) {
    if (record[key] === undefined) {
      throw new EvidenceError(CODES.UNAVAILABLE, `变更记录缺少字段 ${key}`);
    }
  }
  if (!Array.isArray(record.changes)) {
    throw new EvidenceError(CODES.UNAVAILABLE, "变更记录的 changes 必须是数组");
  }
}

export async function resolveChanges(limits, hostId, request = {}) {
  const host = requireHost(hostId, limits.allowedHosts);
  const snapshotField = pickField(request, "snapshotId", "snapshot_id");
  if (!snapshotField.present) {
    throw new EvidenceError(CODES.INVALID_ARGUMENT, "缺少 snapshot_id");
  }
  const target = parseSnapshotId(snapshotField.value);
  if (target.host !== host) {
    throw new EvidenceError(CODES.PERMISSION_DENIED, "拒绝跨主机的快照 ID");
  }
  const projectField = pickField(request, "project", "project");
  const serviceField = pickField(request, "service", "service");
  if (!projectField.present || !serviceField.present) {
    throw new EvidenceError(CODES.INVALID_ARGUMENT, "缺少 project 或 service");
  }
  if (!COMPONENT_RE.test(projectField.value) || !COMPONENT_RE.test(serviceField.value)) {
    throw new EvidenceError(CODES.INVALID_ARGUMENT, "project/service 不合法");
  }

  // 先确认快照存在，保证返回的引用可解析。
  await loadSnapshot(limits, host, target.id, target.seq);

  const directory = path.join(limits.evidenceRoot, "changes", host);
  let names = [];
  try {
    names = await readdir(directory);
  } catch (error) {
    if (!error || error.code !== "ENOENT") {
      throw new EvidenceError(CODES.UNAVAILABLE, "变更目录读取失败");
    }
  }

  const matches = [];
  for (const name of names.filter((item) => item.endsWith(".json")).sort()) {
    const read = await readEvidenceFile(path.join(directory, name), limits.maxEvidenceBytes);
    assertChangeRecord(read.document);
    const record = read.document;
    const recordTarget = record.target || {};
    if (recordTarget.project !== projectField.value || recordTarget.service !== serviceField.value) continue;
    if (record.to_snapshot_id !== target.id && record.from_snapshot_id !== target.id) continue;
    matches.push(record);
  }

  const document = {
    schema_version: 1,
    host_id: host,
    snapshot_id: target.id,
    project: projectField.value,
    service: serviceField.value,
    match: matches.length > 0 ? "records" : "none",
    changes: matches,
  };
  const raw = canonicalBytes(document);
  if (raw.length > limits.maxEvidenceBytes) {
    throw new EvidenceError(CODES.UNAVAILABLE, "证据超过大小上限");
  }
  return {
    evidenceId: `change:${target.id}:${projectField.value}:${serviceField.value}`,
    jsonUtf8: raw.toString("base64"),
    sha256: sha256Hex(raw),
  };
}
