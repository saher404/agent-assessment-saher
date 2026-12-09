// Connect RPC 网关客户端（T06/T07）：从 Guest 只读取数，校验摘要与结构。
import { createHash, randomUUID } from "node:crypto";

export class GatewayError extends Error {
  constructor(kind, message, details = {}) {
    super(message);
    this.name = "GatewayError";
    this.kind = kind;
    this.details = details;
  }
}

const METHOD_SNAPSHOT = "baseline.v1.EvidenceService/GetSnapshot";
const METHOD_CHANGE = "baseline.v1.EvidenceService/GetChangeRecord";

function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

export function createGateway({
  baseUrl,
  token,
  capset = "baseline-reader",
  instance = "lab-evidence",
  appRunId = "run-unknown",
  fetchImpl = fetch,
  timeoutMs = 5000,
  maxEvidenceBytes = 1024 * 1024,
  userAgent = "baseline-agent/0.2.0",
}) {
  if (typeof baseUrl !== "string" || baseUrl === "" || typeof token !== "string" || token === "") {
    throw new GatewayError("configuration", "缺少网关地址或 capset token");
  }
  const base = baseUrl.replace(/\/+$/, "");

  async function call(method, body) {
    const callId = `call-${randomUUID()}`;
    const url = `${base}/capsets/${capset}/connect/${instance}/${method}`;
    const startedAt = Date.now();
    let response;
    let text = "";
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        response = await fetchImpl(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`,
            "user-agent": `${userAgent} ${appRunId} ${callId}`,
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
        text = await response.text();
      } catch (error) {
        if (attempt === 0) continue;
        throw new GatewayError("unavailable", `网关请求失败: ${error?.message ?? error}`, {
          call_id: callId,
          method,
          error_class: "unavailable",
        });
      }
      if (response.status < 500) break;
    }
    const durationMs = Date.now() - startedAt;
    let payload = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = null;
    }
    if (!response.ok) {
      const kind =
        response.status === 401
          ? "unauthenticated"
          : response.status === 403
            ? "permission_denied"
            : response.status === 404
              ? "not_found"
              : response.status === 400
                ? "invalid"
                : "unavailable";
      throw new GatewayError(kind, `网关 HTTP ${response.status}: ${String(payload?.message ?? text).slice(0, 200)}`, {
        call_id: callId,
        method,
        status: response.status,
        error_class: kind,
        duration_ms: durationMs,
      });
    }
    return {
      payload,
      call: {
        call_id: callId,
        method,
        status: response.status,
        duration_ms: durationMs,
        user_agent: `${userAgent} ${appRunId} ${callId}`,
      },
    };
  }

  function decodeEvidence(payload, { expectedSnapshotId = null } = {}) {
    if (!payload || typeof payload.jsonUtf8 !== "string" || typeof payload.sha256 !== "string") {
      throw new GatewayError("integrity", "证据包缺少 jsonUtf8/sha256", { error_class: "integrity" });
    }
    const raw = Buffer.from(payload.jsonUtf8, "base64");
    if (raw.length > maxEvidenceBytes) {
      throw new GatewayError("integrity", "证据超过大小上限", { error_class: "integrity" });
    }
    const actual = sha256Hex(raw);
    if (actual !== payload.sha256) {
      throw new GatewayError("integrity", "证据摘要不一致", { error_class: "integrity" });
    }
    let document;
    try {
      document = JSON.parse(raw.toString("utf8"));
    } catch {
      throw new GatewayError("integrity", "证据不是合法 JSON", { error_class: "integrity" });
    }
    if (expectedSnapshotId && document.snapshot_id !== expectedSnapshotId) {
      throw new GatewayError("integrity", "证据 ID 与请求不一致", { error_class: "integrity" });
    }
    return { document, raw, sha256: actual };
  }

  return {
    name: "connect",
    async getSnapshot(selector, { hostId }) {
      const body = { hostId, ...selector };
      const { payload, call: callInfo } = await call(METHOD_SNAPSHOT, body);
      const decoded = decodeEvidence(payload, { expectedSnapshotId: selector.snapshotId ?? null });
      if (decoded.document.host_id !== hostId) {
        throw new GatewayError("integrity", "快照主机与请求不一致", { error_class: "integrity" });
      }
      return {
        snapshot: decoded.document,
        raw: decoded.raw,
        sha256: decoded.sha256,
        evidenceId: payload.evidenceId ?? decoded.document.snapshot_id,
        call: { ...callInfo, evidence_id: payload.evidenceId ?? decoded.document.snapshot_id },
      };
    },
    async getChangeRecord({ hostId, snapshotId, project, service }) {
      const { payload, call: callInfo } = await call(METHOD_CHANGE, {
        hostId,
        snapshotId,
        project,
        service,
      });
      const decoded = decodeEvidence(payload);
      return {
        document: decoded.document,
        raw: decoded.raw,
        sha256: decoded.sha256,
        evidenceId: payload.evidenceId,
        call: { ...callInfo, evidence_id: payload.evidenceId },
      };
    },
  };
}
