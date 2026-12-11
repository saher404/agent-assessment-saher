import assert from "node:assert/strict";
import test from "node:test";

import { createApiServer, listen } from "../server/api.mjs";
import { ControlStore } from "../server/control-store.mjs";

const SECRET = "s".repeat(40);
const TOKENS = [
  { token: "operator-token-0001", role: "operator", hosts: ["lab-a"] },
  { token: "viewer-token-000001", role: "viewer" },
  { token: "agent-lab-a-token-01", role: "agent", hosts: ["lab-a"] },
  { token: "agent-lab-b-token-01", role: "agent", hosts: ["lab-b"] },
];

async function withApi(fn) {
  const store = new ControlStore();
  const server = createApiServer({ store, tokens: TOKENS, secret: SECRET });
  const { baseUrl } = await listen(server);
  try {
    await fn({ baseUrl, store });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    store.close();
  }
}

async function call(baseUrl, method, path, { token, body } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

test("健康检查与未鉴权请求", async () => {
  await withApi(async ({ baseUrl }) => {
    assert.equal((await call(baseUrl, "GET", "/healthz")).status, 200);
    assert.equal((await call(baseUrl, "GET", "/api/v1/devices")).status, 401);
    assert.equal((await call(baseUrl, "GET", "/api/v1/tasks", { token: "bad-token-000000000" })).status, 401);
    assert.equal((await call(baseUrl, "GET", "/nope")).status, 404);
  });
});

test("设备申请、批准、列表与越权", async () => {
  await withApi(async ({ baseUrl }) => {
    const requested = await call(baseUrl, "POST", "/api/v1/devices/request", {
      token: "operator-token-0001",
      body: { hostId: "lab-a", platform: "ubuntu", agentVersion: "0.3.0", requestedBy: "ops" },
    });
    assert.equal(requested.status, 201);
    assert.equal(requested.body.state, "pending");

    const approved = await call(baseUrl, "POST", "/api/v1/devices/lab-a/approve", {
      token: "operator-token-0001",
      body: { operator: "oncall-a" },
    });
    assert.equal(approved.status, 200);
    assert.equal(approved.body.state, "approved");

    assert.equal((await call(baseUrl, "GET", "/api/v1/devices", { token: "operator-token-0001" })).status, 200);
    assert.equal((await call(baseUrl, "GET", "/api/v1/devices", { token: "viewer-token-000001" })).status, 403);
    assert.equal(
      (await call(baseUrl, "POST", "/api/v1/devices/lab-b/approve", { token: "operator-token-0001", body: {} })).status,
      403,
      "操作员主机范围外不能批准设备"
    );
  });
});

test("任务发布：RBAC、未批准主机与幂等", async () => {
  await withApi(async ({ baseUrl }) => {
    await call(baseUrl, "POST", "/api/v1/devices/request", {
      token: "operator-token-0001",
      body: { hostId: "lab-a", platform: "ubuntu", agentVersion: "0.3.0" },
    });
    await call(baseUrl, "POST", "/api/v1/devices/lab-a/approve", { token: "operator-token-0001", body: {} });

    const payload = {
      workflow: "baseline",
      hostIds: ["lab-a"],
      policyVersion: "policy-v1",
      clientRequestId: "req-1",
    };
    const created = await call(baseUrl, "POST", "/api/v1/tasks", { token: "operator-token-0001", body: payload });
    assert.equal(created.status, 201);
    assert.equal(created.body.task.status, "queued");

    const duplicate = await call(baseUrl, "POST", "/api/v1/tasks", { token: "operator-token-0001", body: payload });
    assert.equal(duplicate.status, 200);
    assert.equal(duplicate.body.duplicate, true);
    assert.equal(duplicate.body.task.taskId, created.body.task.taskId);

    assert.equal(
      (await call(baseUrl, "POST", "/api/v1/tasks", { token: "viewer-token-000001", body: payload })).status,
      403,
      "viewer 不能创建任务"
    );
    assert.equal(
      (await call(baseUrl, "POST", "/api/v1/tasks", {
        token: "operator-token-0001",
        body: { ...payload, hostIds: ["lab-b"], clientRequestId: "req-2" },
      })).status,
      403,
      "超出主机范围"
    );
  });
});

test("Agent 认领与上报：主机绑定、envelope 防重放", async () => {
  await withApi(async ({ baseUrl }) => {
    await call(baseUrl, "POST", "/api/v1/devices/request", {
      token: "operator-token-0001",
      body: { hostId: "lab-a", platform: "ubuntu", agentVersion: "0.3.0" },
    });
    await call(baseUrl, "POST", "/api/v1/devices/lab-a/approve", { token: "operator-token-0001", body: {} });
    const created = await call(baseUrl, "POST", "/api/v1/tasks", {
      token: "operator-token-0001",
      body: { workflow: "host-triage", hostIds: ["lab-a"], policyVersion: "p" },
    });
    const taskId = created.body.task.taskId;

    assert.equal(
      (await call(baseUrl, "POST", "/api/v1/agent/claim", { token: "agent-lab-b-token-01", body: { hostId: "lab-a" } })).status,
      403,
      "其他主机 Agent 不能认领"
    );

    const claimed = await call(baseUrl, "POST", "/api/v1/agent/claim", {
      token: "agent-lab-a-token-01",
      body: { hostId: "lab-a" },
    });
    assert.equal(claimed.status, 200);
    assert.equal(claimed.body.task.taskId, taskId);
    assert.ok(claimed.body.envelope.split(".").length === 3);

    const reported = await call(baseUrl, "POST", "/api/v1/agent/report", {
      token: "agent-lab-a-token-01",
      body: {
        hostId: "lab-a",
        taskId,
        status: "succeeded",
        envelope: claimed.body.envelope,
        resultRef: "reports/a",
        result: { rules_version: "baseline-rules-v1", counts: { pass: 8 } },
      },
    });
    assert.equal(reported.status, 200);
    assert.equal(reported.body.task.status, "succeeded");
    assert.deepEqual(reported.body.task.hosts["lab-a"].result, { rules_version: "baseline-rules-v1", counts: { pass: 8 } });

    const replay = await call(baseUrl, "POST", "/api/v1/agent/report", {
      token: "agent-lab-a-token-01",
      body: { hostId: "lab-a", taskId, status: "succeeded", envelope: claimed.body.envelope },
    });
    assert.equal(replay.status, 403, "同一 envelope 不能重复使用");

    const fetched = await call(baseUrl, "GET", `/api/v1/tasks/${taskId}`, { token: "operator-token-0001" });
    assert.equal(fetched.body.status, "succeeded");
  });
});

test("取消任务与终态拒绝", async () => {
  await withApi(async ({ baseUrl }) => {
    await call(baseUrl, "POST", "/api/v1/devices/request", {
      token: "operator-token-0001",
      body: { hostId: "lab-a", platform: "ubuntu", agentVersion: "0.3.0" },
    });
    await call(baseUrl, "POST", "/api/v1/devices/lab-a/approve", { token: "operator-token-0001", body: {} });
    const created = await call(baseUrl, "POST", "/api/v1/tasks", {
      token: "operator-token-0001",
      body: { workflow: "alert", hostIds: ["lab-a"], policyVersion: "p" },
    });
    const taskId = created.body.task.taskId;
    assert.equal((await call(baseUrl, "POST", `/api/v1/tasks/${taskId}/cancel`, { token: "operator-token-0001", body: {} })).status, 200);
    assert.equal(
      (await call(baseUrl, "POST", `/api/v1/tasks/${taskId}/cancel`, { token: "operator-token-0001", body: {} })).status,
      409,
      "终态任务不能重复取消"
    );
    assert.equal((await call(baseUrl, "GET", `/api/v1/tasks/${taskId}`, { token: "viewer-token-000001" })).body.status, "cancelled");
  });
});


test("审计分页与 CSV 导出", async () => {
  await withApi(async ({ baseUrl }) => {
    const operator = TOKENS[0].token;
    await call(baseUrl, "POST", "/api/v1/devices/request", {
      token: operator,
      body: { hostId: "lab-a", platform: "ubuntu", agentVersion: "0.3.0" },
    });
    await call(baseUrl, "POST", "/api/v1/devices/lab-a/approve", { token: operator, body: {} });

    const page = await call(baseUrl, "GET", "/api/v1/audit?limit=1&offset=0", { token: operator });
    assert.equal(page.status, 200);
    assert.ok(page.body.total >= 1, JSON.stringify(page.body));
    assert.equal(page.body.rows.length, 1);
    assert.equal(page.body.limit, 1);

    const clamped = await call(baseUrl, "GET", "/api/v1/audit?limit=10000", { token: operator });
    assert.equal(clamped.body.limit, 200);

    const csvResponse = await fetch(`${baseUrl}/api/v1/audit?format=csv&limit=2`, {
      headers: { authorization: `Bearer ${operator}` },
    });
    assert.equal(csvResponse.status, 200);
    assert.match(csvResponse.headers.get("content-type"), /text\/csv/);
    const csv = await csvResponse.text();
    assert.ok(csv.startsWith('"at","action","host_id","actor","detail"'));
    assert.equal(csv.trim().split("\n").length, 3);

    assert.equal((await call(baseUrl, "GET", "/api/v1/audit")).status, 401);
  });
});


test("Agent 轮询记录最近心跳（空闲也记录）", async () => {
  await withApi(async ({ baseUrl }) => {
    const operator = TOKENS[0].token;
    const agentToken = TOKENS[2].token;
    await call(baseUrl, "POST", "/api/v1/devices/request", {
      token: operator,
      body: { hostId: "lab-a", platform: "ubuntu", agentVersion: "0.4.0" },
    });
    await call(baseUrl, "POST", "/api/v1/devices/lab-a/approve", { token: operator, body: {} });

    const before = await call(baseUrl, "GET", "/api/v1/devices", { token: operator });
    assert.equal(before.body.devices[0].lastSeenAt, null);

    // 没有任务时认领返回 404，但仍应记录心跳
    const idle = await call(baseUrl, "POST", "/api/v1/agent/claim", { token: agentToken, body: { hostId: "lab-a" } });
    assert.equal(idle.status, 404);

    const after = await call(baseUrl, "GET", "/api/v1/devices", { token: operator });
    assert.ok(after.body.devices[0].lastSeenAt, "空闲轮询也应更新 lastSeenAt");
  });
});


test("模型研判：operator 触发、写入任务与审计、viewer 与被拒任务", async () => {
  const store = new ControlStore();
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
  const adapter = {
    model: "fake-model",
    async generate() {
      return {
        text: JSON.stringify({
          conclusion: "suspicious",
          confidence: "medium",
          summary: "SSH 允许 root 登录，需要人工确认是否属于既定管理方式。",
          evidence_refs: ["SSH-001"],
          advice: [{ action: "确认 root 登录策略", priority: "medium", rationale: "SSH-001 失败", requires_approval: true }],
        }),
        model: "fake-model",
        responseId: "resp-1",
        startedAt: "t0",
        finishedAt: "t1",
      };
    },
  };
  const server = createApiServer({ store, tokens: TOKENS, secret: SECRET, modelAdapter: adapter });
  const { baseUrl } = await listen(server);
  try {
    const reviewed = await call(baseUrl, "POST", `/api/v1/tasks/${taskId}/review`, {
      token: TOKENS[0].token,
      body: { hostId: "lab-a" },
    });
    assert.equal(reviewed.status, 200, JSON.stringify(reviewed.body));
    assert.equal(reviewed.body.advisory.conclusion, "suspicious");
    assert.equal(reviewed.body.call.model, "fake-model");

    const task = await call(baseUrl, "GET", `/api/v1/tasks/${taskId}`, { token: TOKENS[0].token });
    assert.equal(task.body.hosts["lab-a"].modelAdvisory.conclusion, "suspicious");

    const audit = await call(baseUrl, "GET", "/api/v1/audit?limit=20", { token: TOKENS[0].token });
    assert.ok(audit.body.rows.some((row) => row.action === "model_review" && row.host_id === "lab-a"));

    const viewer = await call(baseUrl, "POST", `/api/v1/tasks/${taskId}/review`, {
      token: TOKENS[1].token,
      body: {},
    });
    assert.equal(viewer.status, 403);

    const queued = store.createTask({ workflow: "baseline", hostIds: ["lab-a"], policyVersion: "p" });
    const rejected = await call(baseUrl, "POST", `/api/v1/tasks/${queued.task.taskId}/review`, {
      token: TOKENS[0].token,
      body: {},
    });
    assert.equal(rejected.status, 409);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    store.close();
  }
});


test("triage 结果上限放宽到 256KB，基线仍为 8KB", async () => {
  await withApi(async ({ baseUrl }) => {
    const operator = TOKENS[0].token;
    const agentToken = TOKENS[2].token;
    await call(baseUrl, "POST", "/api/v1/devices/request", {
      token: operator,
      body: { hostId: "lab-a", platform: "ubuntu", agentVersion: "0.4.0" },
    });
    await call(baseUrl, "POST", "/api/v1/devices/lab-a/approve", { token: operator, body: {} });

    async function reportWith(workflow, padding) {
      const created = await call(baseUrl, "POST", "/api/v1/tasks", {
        token: operator,
        body: { workflow, hostIds: ["lab-a"], policyVersion: "p", scope: workflow === "host-triage" ? { case_id: "IR-1" } : {} },
      });
      const taskId = created.body.task.taskId;
      const claimed = await call(baseUrl, "POST", "/api/v1/agent/claim", { token: agentToken, body: { hostId: "lab-a" } });
      assert.equal(claimed.status, 200);
      const result = { kind: workflow === "host-triage" ? "triage_evidence" : "baseline", padding: "a".repeat(padding) };
      return call(baseUrl, "POST", "/api/v1/agent/report", {
        token: agentToken,
        body: { hostId: "lab-a", taskId, status: "succeeded", envelope: claimed.body.envelope, result },
      });
    }

    const baseline = await reportWith("baseline", 9000);
    assert.equal(baseline.status, 413);
    const triage = await reportWith("host-triage", 20000);
    assert.equal(triage.status, 200, JSON.stringify(triage.body));
  });
});
