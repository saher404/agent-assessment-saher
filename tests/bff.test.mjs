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

test("控制台始终使用北京时间，跨年和带偏移的时间只转换一次", async () => {
  const { beijingTime } = await import("../server/web/bff.js");
  assert.equal(beijingTime("2026-12-12T09:58:42.658Z"), "2026-12-12 17:58:42");
  assert.equal(beijingTime("2026-12-31T16:00:01Z"), "2027-01-01 00:00:01");
  assert.equal(beijingTime("2027-01-01T00:00:01+08:00"), "2027-01-01 00:00:01");
  assert.equal(beijingTime(null), "—");
  assert.equal(beijingTime("invalid"), "—");
});

test("运行展示使用中文任务、状态、触发来源及耗时，保留原始标识", async () => {
  const { runDisplay } = await import("../server/web/bff.js");
  const run = Object.freeze({ run_short_id: "abc123", agent_name: "baseline-scanner", trigger_source: "manual", status: "succeeded", started_at: "2026-12-12T09:58:42.658Z", duration_ms: 20336 });
  assert.deepEqual(runDisplay(run), ["abc123", "基线巡检", "手动触发", "成功", "2026-12-12 17:58:42", "20.34 秒"]);
  const poll = { ...run, agent_name: "host-triage", status: "running", trigger_source: "cron:*/15 * * * * @Asia/Shanghai", duration_ms: null };
  assert.deepEqual(runDisplay(poll).slice(1, 4), ["应急轮询", "定时触发（每 15 分钟）", "运行中"]);
  assert.equal(runDisplay({ ...run, duration_ms: 0 })[5], "0 毫秒");
  assert.equal(runDisplay({ ...run, trigger_source: "cron:0 */6 * * * @Asia/Shanghai" })[2], "定时触发（每 6 小时）");
});

test("报告展示本地化结论与时间，保留规则编号、主机名和普通文字", async () => {
  const { reportText, splitRow } = await import("../server/web/bff.js");
  assert.equal(reportText("结论：**insufficient**，生成：2026-12-12T18:04:00Z"), "结论：**证据不足**，生成：2026-12-13 02:04:00");
  assert.equal(reportText("FILE-002 / bj-centos79 / IR-failed-42 / success.log"), "FILE-002 / bj-centos79 / IR-failed-42 / success.log");
  assert.deepEqual(splitRow("| FILE-002 | a \\| b | unknown |"), ["FILE-002", "a | b", "unknown"]);
});

test("报告名称不把文件名中的 UTC 时间当成本地时间，也不重复案件号", async () => {
  const { reportName } = await import("../server/web/bff.js");
  assert.equal(reportName({ name: "host-baseline-20261212100000000-a1234bcd.md", workflow: "baseline" }), "基线巡检报告 · a1234bcd");
  assert.equal(reportName({ name: "IR-20261212-BJ1.md", case_id: "IR-20261212-BJ1", workflow: "triage" }), "应急排查报告 · IR-20261212-BJ1");
});

test("JSON 报告翻译字段和状态，仅转换时间，保留标识符和证据值", async () => {
  const { reportJson } = await import("../server/web/bff.js");
  const value = { case_id: "IR-TEST", verdict: "insufficient", generated_at: "2026-12-12T18:04:00Z", checks: [{ status: "unknown", observed: "pass" }] };
  const preview = reportJson(JSON.stringify(value));
  assert.match(preview, /案件编号.*IR-TEST/);
  assert.match(preview, /结论.*证据不足/);
  assert.match(preview, /生成时间.*2026-12-13 02:04:00/);
  assert.match(preview, /状态.*未知/);
  assert.match(preview, /实际观测.*pass/);
});

const fileId = "host-baseline-20261212104935217-a1b2c3d4";
const shortId = "a1b2c3d4e5f6";
function baselinePair(root, id = fileId, fields = {}) {
  const dir = path.join(root, "baseline-agent", "reports");
  writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({
    host_id: "bj-centos79", workflow: "host-baseline", app_run_id: `guest-${id}`,
    model_call: { outcome: "ok" }, model_analysis: { overall_risk: "high", summary: "测试主机需优先整改。" }, ...fields,
  }));
  writeFileSync(path.join(dir, `${id}.md`), "# 固定样本\n");
}
function successfulRun(id = fileId, run_short_id = shortId) {
  const output = { ok: true, workflow: "host-baseline", app_run_id: `guest-${id}`, reports: [`${id}.json`, `${id}.md`] };
  return { run_short_id, agent_name: "baseline-scanner", status: "succeeded",
    result_json: JSON.stringify({ ok: true, exitCode: 0, stdout: JSON.stringify(output) + "\n" }) };
}

test("同名报告先合并再搜索和限量，Markdown 预览保留 JSON 的主机和 AI 结论", () => {
  const root = reportsFixture();
  baselinePair(root);
  const [item] = listReports(root, "baseline", { query: "bj-centos79", limit: 1 });
  assert.equal(item.name, `${fileId}.md`);
  assert.equal(item.host, "bj-centos79");
  assert.equal(item.analysis_source, "ai");
  assert.equal(item.overall_risk, "high");
  assert.equal(item.analysis_summary, "测试主机需优先整改。");
  assert.equal(listReports(root, "baseline", { limit: 2 }).length, 2);
  for (const query of ["高风险", "优先整改", "a1b2c3d4"]) assert.equal(listReports(root, "baseline", { query })[0].name, item.name);
});

test("同一时刻两次巡检只按调度产物和 Guest 标识关联，失败、冲突、坏结果不串单", () => {
  const root = reportsFixture();
  const other = fileId.replace("a1b2c3d4", "00ac0001");
  baselinePair(root);
  baselinePair(root, other, { host_id: "lab-a" });
  const run = successfulRun();
  const second = successfulRun(other, "123456abcdef");
  const options = { runs: [second, run], query: shortId };
  const [item] = listReports(root, "baseline", options);
  assert.equal(item?.host, "bj-centos79");
  assert.equal(item.run_short_id, shortId);
  assert.equal(listReports(root, "baseline", { ...options, query: second.run_short_id })[0].host, "lab-a");
  for (const bad of [{ status: "failed" }, { result_json: "{" }, { agent_name: "host-triage" },
    { result_json: run.result_json.replace("guest-", "wrong-") }, { result_json: run.result_json.replaceAll(fileId, `../${fileId}`) }]) {
    assert.deepEqual(listReports(root, "baseline", { ...options, runs: [{ ...run, ...bad }] }), []);
  }
  assert.deepEqual(listReports(root, "baseline", { ...options, runs: [run, successfulRun(fileId, "abcdef123456")] }), []);
});

test("规则兜底与 AI 分开标注，损坏 JSON 不妨碍查看原报告，不用执行成功代替风险", () => {
  const root = reportsFixture();
  baselinePair(root, fileId, { model_call: { outcome: "error" }, analysis_error: { error_class: "timeout" },
    model_analysis: { fallback: true, overall_risk: "medium", summary: "固定规则建议" } });
  const find = () => listReports(root, "baseline", { query: fileId })[0];
  assert.equal(find().analysis_source, "rules");
  assert.equal(find().overall_risk, "medium");
  writeFileSync(path.join(root, "baseline-agent", "reports", fileId + ".json"), "{");
  assert.equal(find().name, fileId + ".md");
  assert.equal(find().overall_risk, undefined);
  assert.equal(find().analysis_source, undefined);
});

test("运行记录与报告中心双向关联，按编号搜索，调度不可用仍能读取本地报告", async (t) => {
  const root = reportsFixture();
  baselinePair(root);
  const item = successfulRun();
  const scheduler = fakeScheduler({ async runs() { return { runs: [item] }; } });
  const { server, base } = await listen(createBffHandler({ tokens: TOKENS, scheduler, dataDir: root }).handler);
  t.after(() => server.close());
  const { cookie } = await login(base, VIEWER);
  const get = async (route) => (await fetch(`${base}/api/v1/${route}`, { headers: { cookie } })).json();
  const [run] = (await get("runs")).runs;
  assert.equal(run.report?.name, fileId + ".md");
  const [report] = (await get("reports?q=" + shortId)).reports;
  assert.deepEqual(report, run.report);
  assert.equal(report.run_short_id, shortId);
  scheduler.runs = async () => { throw new Error("offline"); };
  const [unlinked] = (await get("reports?workflow=baseline&q=bj-centos79")).reports;
  assert.equal(unlinked.overall_risk, "high");
  assert.equal(unlinked.run_short_id, undefined);
});

test("报告关联查询只取有界基线历史，避开默认二十次应急轮询窗口", async () => {
  const client = createSchedulerClient({runner: async args => {
    assert.deepEqual(args, ["scheduler", "runs", "--agent", "baseline-scanner", "--limit", "200", "--json"]);
    return JSON.stringify({ runs: Array.from({length: 201}, () => successfulRun()) });
  }});
  assert.equal((await client.runs(200, "baseline-scanner")).runs.length, 200);
});

test("报告标题使用运行编号，区分 AI 研判、规则兜底和缺失结论", async () => {
  const { reportName, conclusionText } = await import("../server/web/bff.js");
  const item = { name: fileId + ".md", workflow: "baseline", run_short_id: shortId, overall_risk: "high", analysis_source: "ai" };
  assert.equal(reportName(item), `基线巡检报告 · ${shortId}`);
  assert.equal(conclusionText(item), "AI 研判 · 高风险");
  assert.equal(conclusionText({ ...item, analysis_source: "rules" }), "规则兜底 · 高风险");
  assert.equal(conclusionText({ workflow: "baseline", status: "succeeded" }), "暂无研判");
  assert.equal(conclusionText({ workflow: "triage", verdict: "insufficient" }), "证据不足");
});
