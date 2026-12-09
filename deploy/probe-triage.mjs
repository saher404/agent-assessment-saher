#!/usr/bin/env node
// IR-T2 云端探针：从 Guest 网络验证两套 capset 的合法方法与交叉拒绝。
// 由 deploy/README 中的 docker run 调用；每个请求带唯一 call id 便于审计关联。
import { createHash, randomUUID } from "node:crypto";

const BASE = process.env.TRIAGE_URL || "http://octobus:9000";
const HOST = process.env.TRIAGE_HOST || "lab-a";
const CASE = process.env.TRIAGE_CASE;
const REVISION = Number(process.env.TRIAGE_REVISION || "1");
const GROUP = process.env.TRIAGE_GROUP || "auth";

const IDS = {
  baseline: process.env.BASELINE_CAPSET || "baseline-reader",
  triage: process.env.TRIAGE_CAPSET || "triage-reader",
  acceptance: process.env.ACCEPTANCE_CAPSET || "triage-acceptance",
};
const TOKENS = {
  baseline: process.env.BASELINE_CAPSET_TOKEN || process.env.BASELINE_TOKEN || "",
  triage: process.env.TRIAGE_CAPSET_TOKEN || process.env.TRIAGE_TOKEN || "",
  acceptance: process.env.TRIAGE_ACCEPTANCE_TOKEN || process.env.ACCEPTANCE_TOKEN || "",
};
const INSTANCES = {
  baseline: process.env.BASELINE_INSTANCE || "lab-evidence",
  triage: process.env.TRIAGE_INSTANCE || "lab-triage",
};

async function call({ label, capset, instance, method, token, body, expect }) {
  const callId = `call-probe-${randomUUID()}`;
  const url = `${BASE}/capsets/${capset}/connect/${instance}/${method}`;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
      "user-agent": `triage-probe/0.1.0 ${callId}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  const text = await response.text();
  let payload = null;
  try {
    payload = JSON.parse(text);
  } catch {
    payload = null;
  }
  let digest = null;
  if (payload && typeof payload.jsonUtf8 === "string" && typeof payload.sha256 === "string") {
    const raw = Buffer.from(payload.jsonUtf8, "base64");
    const actual = createHash("sha256").update(raw).digest("hex");
    digest = { actual, matches: actual === payload.sha256 };
  }
  return {
    label,
    call_id: callId,
    http_status: response.status,
    code: payload?.code ?? null,
    message: payload?.message ?? null,
    evidence_id: payload?.evidenceId ?? null,
    digest,
    ok: response.status === expect,
    expected: expect,
  };
}

const plan = [
  {
    label: "triage ListCases（合法）",
    capset: IDS.triage,
    instance: INSTANCES.triage,
    method: "triage.v1.TriageService/ListCases",
    token: TOKENS.triage,
    body: { hostId: HOST, limit: 5 },
    expect: 200,
  },
  {
    label: "triage GetCaseEvidence（合法，固定修订）",
    capset: IDS.triage,
    instance: INSTANCES.triage,
    method: "triage.v1.TriageService/GetCaseEvidence",
    token: TOKENS.triage,
    body: { hostId: HOST, caseId: CASE, revision: REVISION, group: GROUP },
    expect: 200,
  },
  {
    label: "acceptance GetCaseEvidence（合法）",
    capset: IDS.acceptance,
    instance: INSTANCES.triage,
    method: "triage.v1.TriageService/GetCaseEvidence",
    token: TOKENS.acceptance,
    body: { hostId: HOST, caseId: CASE, revision: REVISION, group: GROUP },
    expect: 200,
  },
  {
    label: "acceptance ListCases（应拒绝）",
    capset: IDS.acceptance,
    instance: INSTANCES.triage,
    method: "triage.v1.TriageService/ListCases",
    token: TOKENS.acceptance,
    body: { hostId: HOST },
    expect: 404,
  },
  {
    label: "baseline token 调 triage（应拒绝）",
    capset: IDS.triage,
    instance: INSTANCES.triage,
    method: "triage.v1.TriageService/ListCases",
    token: TOKENS.baseline,
    body: { hostId: HOST },
    expect: 401,
  },
  {
    label: "triage token 调 baseline（应拒绝）",
    capset: IDS.baseline,
    instance: INSTANCES.baseline,
    method: "baseline.v1.EvidenceService/GetSnapshot",
    token: TOKENS.triage,
    body: { hostId: HOST, latest: true },
    expect: 401,
  },
  {
    label: "baseline 自身（回归）",
    capset: IDS.baseline,
    instance: INSTANCES.baseline,
    method: "baseline.v1.EvidenceService/GetSnapshot",
    token: TOKENS.baseline,
    body: { hostId: HOST, latest: true },
    expect: 200,
  },
];

const results = [];
for (const item of plan) {
  if (!item.token) {
    results.push({ label: item.label, skipped: "缺少 token" });
    continue;
  }
  results.push(await call(item));
}
console.log(JSON.stringify({ ok: results.every((item) => item.skipped || item.ok), results }, null, 2));
process.exit(results.every((item) => item.skipped || item.ok) ? 0 : 1);
