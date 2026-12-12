import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { createBffHandler } from "../server/bff-api.mjs";
import { listReports, readReport } from "../server/report-store.mjs";
import { createSchedulerClient } from "../server/scheduler-client.mjs";

const OPERATOR = "operator-token-bff-0001";
const VIEWER = "viewer-token-bff-000001";
const TOKENS = [
  { token: OPERATOR, role: "operator" },
  { token: VIEWER, role: "viewer" },
];

function reportsFixture() {
  const root = mkdtempSync(path.join(tmpdir(), "bff-reports-"));
  mkdirSync(path.join(root, "baseline-agent", "reports"), { recursive: true });
  mkdirSync(path.join(root, "baseline-triage", "reports"), { recursive: true });
  writeFileSync(path.join(root, "baseline-agent", "reports", "baseline-1.md"), "# 基线报告\nPASS");
  writeFileSync(
    path.join(root, "baseline-agent", "reports", "baseline-1.json"),
    JSON.stringify({ status: "succeeded", rules_version: "rules-v1" })
  );
  writeFileSync(path.join(root, "baseline-triage", "reports", "tr-1.md"), "# 应急报告\ninsufficient");
  return root;
}

function fakeScheduler(overrides = {}) {
  return {
    calls: [],
    async project() {
      return { project: { name: "baseline-agent", current_revision: 10, agent_count: 2, scheduler_count: 2 }, agents: [{ name: "baseline-scanner" }], schedulers: [] };
    },
    async runs() {
      return { project: { name: "baseline-agent" }, runs: [{ run_short_id: "abc123", agent_name: "baseline-scanner", status: "succeeded" }] };
    },
    async run(agent, payload) {
      this.calls.push({ agent, payload });
      return { id: "run-1", short_id: "run1", agent_name: agent, status: "succeeded" };
    },
    ...overrides,
  };
}

async function listen(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return { server, base: `http://127.0.0.1:${port}` };
}

async function login(base, token) {
  const response = await fetch(`${base}/api/v1/session`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token }),
  });
  assert.equal(response.status, 201);
  const cookie = response.headers.get("set-cookie").split(";")[0];
  const body = await response.json();
  return { cookie, csrf: body.csrf, role: body.role };
}

test("scheduler client 构造 CLI 参数并解析 JSON", async () => {
  const calls = [];
  const client = createSchedulerClient({
    runner: async (args) => {
      calls.push({ args });
      return JSON.stringify({ ok: true, runs: [{ run_short_id: "r1" }] });
    },
  });
  const result = await client.run("baseline-scanner", { snapshot_id: "lab-a-1" });
  assert.equal(result.ok, true);
  assert.deepEqual(calls[0].args.slice(0, 2), ["scheduler", "run"]);
  assert.ok(calls[0].args.includes("baseline-scanner"));
  assert.ok(calls[0].args.includes("--payload"));
  const runs = await client.runs(5);
  assert.equal(runs.runs[0].run_short_id, "r1");
});

test("scheduler client 拒绝非法 agent 与非法输出", async () => {
  const client = createSchedulerClient({ runner: async () => "not-json" });
  await assert.rejects(client.run("bad agent!"), (error) => error.kind === "invalid_input");
  await assert.rejects(client.status(), (error) => error.kind === "invalid_output");
});

test("报告列表去重、读取与目录穿越拒绝", () => {
  const root = reportsFixture();
  const baseline = listReports(root, "baseline");
  assert.equal(baseline.length, 1, "同一报告 json/md 只保留一条");
  assert.equal(baseline[0].id, "baseline-1");
  const report = readReport(root, "baseline", "baseline-1.md");
  assert.match(report.body, /基线报告/);
  assert.throws(() => readReport(root, "baseline", "../baseline-triage/reports/tr-1.md"), (error) => error.kind === "invalid_input");
});

test("BFF：登录、查看、触发、viewer 拒绝与案件动作", async () => {
  const root = reportsFixture();
  const scheduler = fakeScheduler();
  const { handler } = createBffHandler({ tokens: TOKENS, scheduler, dataDir: root });
  const { server, base } = await listen(handler);
  try {
    const viewer = await login(base, VIEWER);
    const overview = await fetch(`${base}/api/v1/overview`, { headers: { cookie: viewer.cookie } });
    assert.equal(overview.status, 200);
    const session = await fetch(`${base}/api/v1/session`, { headers: { cookie: viewer.cookie } });
    assert.equal(session.status, 200);
    assert.equal((await session.json()).role, "viewer");

    const denied = await fetch(`${base}/api/v1/runs`, {
      method: "POST",
      headers: { cookie: viewer.cookie, "x-csrf-token": viewer.csrf, "content-type": "application/json" },
      body: JSON.stringify({ agent: "baseline-scanner", payload: {} }),
    });
    assert.equal(denied.status, 403);

    const operator = await login(base, OPERATOR);
    const triggered = await fetch(`${base}/api/v1/runs`, {
      method: "POST",
      headers: { cookie: operator.cookie, "x-csrf-token": operator.csrf, "content-type": "application/json" },
      body: JSON.stringify({ agent: "baseline-scanner", payload: {} }),
    });
    assert.equal(triggered.status, 201);
    assert.equal(scheduler.calls[0].agent, "baseline-scanner");

    const reports = await fetch(`${base}/api/v1/reports?workflow=triage`, { headers: { cookie: operator.cookie } });
    assert.equal(reports.status, 200);
    const body = await reports.json();
    assert.equal(body.reports[0].workflow, "triage");

    const report = await fetch(`${base}/api/v1/reports/triage/tr-1.md`, { headers: { cookie: operator.cookie } });
    assert.equal(report.status, 200);
    assert.match(await report.text(), /应急报告/);

    const confirm = await fetch(`${base}/api/v1/cases/IR-20261212-01/confirm`, {
      method: "POST",
      headers: { cookie: operator.cookie, "x-csrf-token": operator.csrf, "content-type": "application/json" },
      body: JSON.stringify({ reason: "授权核对完成", revision: 1 }),
    });
    assert.equal(confirm.status, 201);
    assert.equal(scheduler.calls.at(-1).payload.action, "confirm");

    const csrfMissing = await fetch(`${base}/api/v1/runs`, {
      method: "POST",
      headers: { cookie: operator.cookie, "content-type": "application/json" },
      body: JSON.stringify({ agent: "baseline-scanner", payload: {} }),
    });
    assert.equal(csrfMissing.status, 403);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("BFF：未登录与非法案件参数", async () => {
  const root = reportsFixture();
  const { handler } = createBffHandler({ tokens: TOKENS, scheduler: fakeScheduler(), dataDir: root });
  const { server, base } = await listen(handler);
  try {
    const unauth = await fetch(`${base}/api/v1/runs`);
    assert.equal(unauth.status, 401);
    const operator = await login(base, OPERATOR);
    const badCase = await fetch(`${base}/api/v1/cases/not-a-case/confirm`, {
      method: "POST",
      headers: { cookie: operator.cookie, "x-csrf-token": operator.csrf, "content-type": "application/json" },
      body: JSON.stringify({ reason: "x" }),
    });
    assert.equal(badCase.status, 400);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
