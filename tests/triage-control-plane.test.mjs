import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createApiServer, listen } from "../server/api.mjs";
import { ControlStore } from "../server/control-store.mjs";
import { buildTaskReport, renderTaskMarkdown } from "../server/report.mjs";
import { analyzeTriageResult, evaluateTriageResult } from "../server/triage-analysis.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CASE_ID = "IR-LAB-AUTH-0001";
const SAMPLE = path.join(ROOT, "samples", "triage");
const SECRET = "s".repeat(40);
const TOKENS = [
  { token: "operator-token-0001", role: "operator" },
  { token: "viewer-token-000001", role: "viewer" },
];

function sampleCase() {
  return JSON.parse(readFileSync(path.join(SAMPLE, "cases", "lab-a", CASE_ID, "case.json"), "utf8"));
}

function samplePackages() {
  const packages = {};
  for (const group of ["auth", "activity", "maintenance"]) {
    const raw = readFileSync(path.join(SAMPLE, "evidence", "lab-a", CASE_ID, "1", `${group}.json`), "utf8");
    packages[group] = { document: JSON.parse(raw), sha256: "a".repeat(64) };
  }
  return packages;
}

function triageResult() {
  const caseDocument = sampleCase();
  return {
    kind: "triage_evidence",
    case_id: caseDocument.case_id,
    revision: caseDocument.revision,
    host_id: caseDocument.host_id,
    window: caseDocument.window,
    platform_family: "debian",
    packages: samplePackages(),
  };
}

function analysisFixture() {
  return {
    summary: "时间线与覆盖事实表明登录与动作可关联，未发现额外异常，建议人工确认授权材料后结案。",
    conclusion_statement: "当前证据支持已解释结论，但仍需人工确认授权材料与业务背景。",
    proposed_verdict: "explained",
    priority: "P2",
    confidence: "medium",
    session_attribution: [],
    hypotheses: [
      { hypothesis: "authorized_maintenance", confidence: "medium", supporting_facts: ["存在匹配授权"], contradicting_facts: [] },
    ],
    impact_assessment: { level: "none", scope: "本案窗口", rationale: "未发现未授权动作或持久化痕迹，影响范围限于本案窗口。" },
    gaps: [],
    recommended_actions: [],
    verdict_alignment: { agrees: true, comment: "" },
    limitations: ["仅覆盖案件窗口"],
  };
}

function fakeAdapter(analysis) {
  return {
    model: "fake-triage-model",
    async generate() {
      return {
        text: JSON.stringify(analysis),
        model: "fake-triage-model",
        responseId: "resp-triage-1",
        startedAt: "t0",
        finishedAt: "t1",
        usage: { total_tokens: 100 },
      };
    },
  };
}

test("服务端 triage 评估复用现有规则", () => {
  const { evaluation } = evaluateTriageResult(triageResult());
  assert.equal(evaluation.verdict, "explained");
  assert.equal(evaluation.rules_version, "triage-rules-v1");
});

test("服务端 triage 模型研判经 schema 校验", async () => {
  const review = await analyzeTriageResult({ adapter: fakeAdapter(analysisFixture()), result: triageResult() });
  assert.equal(review.analysis.proposed_verdict, "explained");
  assert.equal(review.call.model, "fake-triage-model");
});

test("API：host-triage 任务手动研判并写入任务/审计/报告", async () => {
  const store = new ControlStore();
  store.requestDevice({ hostId: "lab-a", platform: "ubuntu", agentVersion: "0.4.0" });
  store.approveDevice("lab-a", { operator: "ops" });
  const created = store.createTask({ workflow: "host-triage", hostIds: ["lab-a"], policyVersion: "p" });
  const taskId = created.task.taskId;
  store.claimTask({ hostId: "lab-a" });
  store.reportTask({ taskId, hostId: "lab-a", status: "succeeded", result: triageResult() });

  const server = createApiServer({ store, tokens: TOKENS, secret: SECRET, modelAdapter: fakeAdapter(analysisFixture()) });
  const { baseUrl } = await listen(server);
  try {
    const response = await fetch(`${baseUrl}/api/v1/tasks/${taskId}/review`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKENS[0].token}`, "content-type": "application/json" },
      body: JSON.stringify({ hostId: "lab-a" }),
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.kind, "triage");
    assert.equal(body.analysis.proposed_verdict, "explained");

    const task = store.getTask(taskId);
    assert.equal(task.hosts["lab-a"].triageAnalysis.proposed_verdict, "explained");
    assert.ok(store.listAudit().some((row) => row.action === "triage_model_review"));

    const report = buildTaskReport(task);
    assert.equal(report.hosts[0].triage.verdict, "explained");
    const markdown = renderTaskMarkdown(report);
    assert.ok(markdown.includes("应急案件"));
    assert.ok(markdown.includes("模型研判（建议）"));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    store.close();
  }
});

test("API：非 triage 证据或 viewer 被拒绝", async () => {
  const store = new ControlStore();
  store.requestDevice({ hostId: "lab-a", platform: "ubuntu", agentVersion: "0.4.0" });
  store.approveDevice("lab-a", { operator: "ops" });
  const created = store.createTask({ workflow: "host-triage", hostIds: ["lab-a"], policyVersion: "p" });
  const taskId = created.task.taskId;
  store.claimTask({ hostId: "lab-a" });
  store.reportTask({ taskId, hostId: "lab-a", status: "succeeded", result: { kind: "baseline" } });
  const server = createApiServer({ store, tokens: TOKENS, secret: SECRET, modelAdapter: fakeAdapter(analysisFixture()) });
  const { baseUrl } = await listen(server);
  try {
    const bad = await fetch(`${baseUrl}/api/v1/tasks/${taskId}/review`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKENS[0].token}`, "content-type": "application/json" },
      body: JSON.stringify({ hostId: "lab-a" }),
    });
    assert.equal(bad.status, 400);
    const viewer = await fetch(`${baseUrl}/api/v1/tasks/${taskId}/review`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKENS[1].token}`, "content-type": "application/json" },
      body: JSON.stringify({ hostId: "lab-a" }),
    });
    assert.equal(viewer.status, 403);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    store.close();
  }
});
