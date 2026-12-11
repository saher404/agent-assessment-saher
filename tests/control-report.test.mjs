import assert from "node:assert/strict";
import test from "node:test";

import { createApiServer, listen } from "../server/api.mjs";
import { ControlStore } from "../server/control-store.mjs";
import { buildTaskReport, renderTaskMarkdown } from "../server/report.mjs";

const SECRET = "s".repeat(40);
const TOKENS = [
  { token: "operator-token-0001", role: "operator" },
  { token: "viewer-token-000001", role: "viewer" },
  { token: "agent-lab-a-token-01", role: "agent", hosts: ["lab-a"] },
];

function taskFixture(overrides = {}) {
  return {
    taskId: "task-1",
    workflow: "baseline",
    status: "partial",
    policyVersion: "policy-v1",
    requestedBy: "ops",
    createdAt: "2026-12-11T00:00:00Z",
    updatedAt: "2026-12-11T00:05:00Z",
    hosts: {
      "lab-a": {
        status: "succeeded",
        errorClass: null,
        resultRef: "reports/a",
        result: {
          rules_version: "baseline-rules-v1",
          platform: { id: "ubuntu", version: "24.04", eol: false },
          counts: { pass: 11, fail: 1, unknown: 0, not_applicable: 0 },
          findings: [
            { rule_id: "SSH-001", status: "fail" },
            { rule_id: "OS-001", status: "pass" },
          ],
          coverage: { ssh: "ok" },
        },
        ...overrides,
      },
      "lab-b": {
        status: "failed",
        errorClass: "gateway_unavailable",
        resultRef: null,
        result: null,
      },
    },
  };
}

test("报告 JSON 保留逐主机状态与结果摘要", () => {
  const report = buildTaskReport(taskFixture());
  assert.equal(report.task_id, "task-1");
  assert.equal(report.hosts.length, 2);
  const a = report.hosts.find((host) => host.host_id === "lab-a");
  assert.equal(a.rules_version, "baseline-rules-v1");
  assert.equal(a.counts.fail, 1);
  assert.equal(a.findings.length, 2);
  const b = report.hosts.find((host) => host.host_id === "lab-b");
  assert.equal(b.status, "failed");
  assert.equal(b.error_class, "gateway_unavailable");
  assert.equal(b.counts, null);
});

test("报告 Markdown 含逐主机结论、规则表与 EOL 标识", () => {
  const markdown = renderTaskMarkdown(buildTaskReport(taskFixture()));
  assert.ok(markdown.includes("# 任务报告 · baseline"));
  assert.ok(markdown.includes("**lab-a**"));
  assert.ok(markdown.includes("pass 11 / fail 1"));
  assert.ok(markdown.includes("| SSH-001 | fail |"));
  assert.ok(markdown.includes("gateway_unavailable"));

  const eol = renderTaskMarkdown(
    buildTaskReport(
      taskFixture({
        result: {
          rules_version: "baseline-rules-v1",
          platform: { id: "centos", version: "7", eol: true },
          counts: { pass: 10, fail: 1, unknown: 0, not_applicable: 0 },
          findings: [{ rule_id: "OS-001", status: "fail" }],
        },
        status: "succeeded",
        errorClass: null,
      })
    )
  );
  assert.ok(eol.includes("已停止维护"));
  assert.ok(eol.includes("**EOL 风险**"));
});

test("报告接口：JSON、Markdown 与未知任务", async () => {
  const store = new ControlStore();
  store.requestDevice({ hostId: "lab-a", platform: "ubuntu", agentVersion: "0.3.0" });
  store.approveDevice("lab-a", { operator: "oncall-a" });
  const created = store.createTask({ workflow: "baseline", hostIds: ["lab-a"], policyVersion: "p" });
  store.claimTask({ hostId: "lab-a" });
  store.startTask({ taskId: created.task.taskId, hostId: "lab-a" });
  store.reportTask({
    taskId: created.task.taskId,
    hostId: "lab-a",
    status: "succeeded",
    result: {
      rules_version: "baseline-rules-v1",
      platform: { id: "ubuntu", version: "24.04", eol: false },
      counts: { pass: 12, fail: 0, unknown: 0, not_applicable: 0 },
      findings: [{ rule_id: "OS-001", status: "pass" }],
    },
  });

  const server = createApiServer({ store, tokens: TOKENS, secret: SECRET });
  const { baseUrl } = await listen(server);
  try {
    const jsonResponse = await fetch(`${baseUrl}/api/v1/tasks/${created.task.taskId}/report`, {
      headers: { authorization: "Bearer viewer-token-000001" },
    });
    assert.equal(jsonResponse.status, 200);
    const body = await jsonResponse.json();
    assert.equal(body.hosts[0].counts.pass, 12);

    const mdResponse = await fetch(`${baseUrl}/api/v1/tasks/${created.task.taskId}/report?format=md`, {
      headers: { authorization: "Bearer viewer-token-000001" },
    });
    assert.equal(mdResponse.status, 200);
    assert.match(mdResponse.headers.get("content-type"), /text\/markdown/);
    assert.ok((await mdResponse.text()).includes("| OS-001 | pass |"));

    const missing = await fetch(`${baseUrl}/api/v1/tasks/task-missing/report`, {
      headers: { authorization: "Bearer viewer-token-000001" },
    });
    assert.equal(missing.status, 404);

    const anonymous = await fetch(`${baseUrl}/api/v1/tasks/${created.task.taskId}/report`);
    assert.equal(anonymous.status, 401);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    store.close();
  }
});


test("任务报告包含模型研判建议", () => {
  const store = new ControlStore();
  try {
    store.requestDevice({ hostId: "lab-a", platform: "ubuntu", agentVersion: "0.4.0" });
    store.approveDevice("lab-a", { operator: "ops" });
    const created = store.createTask({ workflow: "baseline", hostIds: ["lab-a"], policyVersion: "p" });
    const taskId = created.task.taskId;
    store.claimTask({ hostId: "lab-a" });
    store.reportTask({
      taskId,
      hostId: "lab-a",
      status: "succeeded",
      result: {
        platform: { id: "ubuntu", version: "24.04", eol: false },
        counts: { pass: 1, fail: 1 },
        rules_version: "baseline-rules-v1",
        coverage: {},
        findings: [{ rule_id: "SSH-001", status: "fail" }],
      },
    });
    store.saveAdvisory({
      taskId,
      hostId: "lab-a",
      advisory: {
        conclusion: "suspicious",
        confidence: "medium",
        summary: "SSH 允许 root 登录，需要人工确认。",
        evidence_refs: ["SSH-001"],
        advice: [{ action: "确认 root 登录策略", priority: "medium", rationale: "SSH-001 失败", requires_approval: true }],
      },
      actor: "operator",
      detail: { model: "fake" },
    });
    const report = buildTaskReport(store.getTask(taskId));
    assert.equal(report.hosts[0].model_advisory.conclusion, "suspicious");
    const markdown = renderTaskMarkdown(report);
    assert.ok(markdown.includes("模型研判（建议）"));
    assert.ok(markdown.includes("需人工批准"));
  } finally {
    store.close();
  }
});
