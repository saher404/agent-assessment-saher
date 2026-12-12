// 应急只读网关客户端（IR-T4）：ListCases/GetCaseEvidence，带 call id、摘要校验与错误分类。
import { createHash, randomUUID } from "node:crypto";

export class TriageGatewayError extends Error {
  constructor(kind, message, details = {}) {
    super(message);
    this.name = "TriageGatewayError";
    this.kind = kind;
    this.details = details;
  }
}

function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

export function createTriageGateway({
  baseUrl,
  token,
  capset = "triage-reader",
  instance = "lab-triage",
  appRunId = "run-unknown",
  fetchImpl = fetch,
  timeoutMs = 5000,
  maxEvidenceBytes = 1024 * 1024,
  userAgent = "triage-agent/0.1.0",
}) {
  if (typeof baseUrl !== "string" || baseUrl === "" || typeof token !== "string" || token === "") {
    throw new TriageGatewayError("configuration", "缺少应急网关地址或 capset token");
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
        throw new TriageGatewayError("unavailable", `网关请求失败: ${error?.message ?? error}`, {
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
      throw new TriageGatewayError(kind, `网关 HTTP ${response.status}: ${String(payload?.message ?? text).slice(0, 200)}`, {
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

  function decode(payload, { expectedCaseId = null, expectedRevision = null, expectedGroup = null } = {}) {
    if (!payload || typeof payload.jsonUtf8 !== "string" || typeof payload.sha256 !== "string") {
      throw new TriageGatewayError("integrity", "证据包缺少 jsonUtf8/sha256", { error_class: "integrity" });
    }
    const raw = Buffer.from(payload.jsonUtf8, "base64");
    if (raw.length > maxEvidenceBytes) {
      throw new TriageGatewayError("integrity", "证据超过大小上限", { error_class: "integrity" });
    }
    const actual = sha256Hex(raw);
    if (actual !== payload.sha256) {
      throw new TriageGatewayError("integrity", "证据摘要不一致", { error_class: "integrity" });
    }
    let document;
    try {
      document = JSON.parse(raw.toString("utf8"));
    } catch {
      throw new TriageGatewayError("integrity", "证据不是合法 JSON", { error_class: "integrity" });
    }
    if (expectedCaseId && document.case_id !== expectedCaseId) {
      throw new TriageGatewayError("integrity", "证据案件与请求不一致", { error_class: "integrity" });
    }
    if (expectedRevision && document.revision !== expectedRevision) {
      throw new TriageGatewayError("integrity", "证据修订与请求不一致", { error_class: "integrity" });
    }
    if (expectedGroup && document.group !== expectedGroup) {
      throw new TriageGatewayError("integrity", "证据组与请求不一致", { error_class: "integrity" });
    }
    return { document, raw, sha256: actual };
  }

  return {
    name: "triage-connect",
    async listCases({ hostId, cursor = "", limit = 5, prefix }) {
      const { payload, call: callInfo } = await call("triage.v1.TriageService/ListCases", {
        hostId,
        cursor,
        limit,
        ...(prefix ? { prefix } : {}),
      });
      const cases = (payload?.cases ?? []).map((item) => ({
        case_id: item.caseId ?? item.case_id,
        host_id: item.hostId ?? item.host_id,
        revision: item.revision,
        status: item.status,
        window: { start: item.windowStart ?? item.window_start, end: item.windowEnd ?? item.window_end },
        clue: { type: item.clueType ?? item.clue_type },
        publish_seq: item.publishSeq ?? item.publish_seq,
        created_at: item.createdAt ?? item.created_at,
      }));
      return {
        cases,
        next_cursor: payload?.nextCursor ?? payload?.next_cursor ?? "",
        total: payload?.total ?? cases.length,
        call: callInfo,
      };
    },
    async getCaseEvidence({ hostId, caseId, revision, group }) {
      const { payload, call: callInfo } = await call("triage.v1.TriageService/GetCaseEvidence", {
        hostId,
        caseId,
        revision,
        group,
      });
      const decoded = decode(payload, { expectedCaseId: caseId, expectedRevision: revision, expectedGroup: group });
      return {
        document: decoded.document,
        sha256: decoded.sha256,
        evidenceId: payload.evidenceId ?? payload.evidence_id,
        call: { ...callInfo, evidence_id: payload.evidenceId ?? payload.evidence_id },
      };
    },
  };
}
