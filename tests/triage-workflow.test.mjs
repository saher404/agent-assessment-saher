// IR-T4 双角色工作流：无案件空闲、单案补证、重试、去重、人工确认与生成的项目文件。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createReplayAdapter } from "../agent/model.mjs";
import { TriageGatewayError } from "../agent/triage/gateway.mjs";
import {
  applyManualAction,
  loadTriageAssets,
  runCase,
  runPoll,
} from "../agent/triage/main.mjs";
import { TriageStore } from "../agent/triage/store.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SAMPLE = path.join(ROOT, "samples", "triage");
const CASE_ID = "IR-LAB-AUTH-0001";
const HOST = "lab-a";
const NOW = "2026-12-09T18:00:00Z";

const ASSETS = loadTriageAssets(ROOT);

function loadPackages() {
  const packages = {};
  for (const group of ["auth", "activity", "maintenance"]) {
    const raw = readFileSync(path.join(SAMPLE, "evidence", HOST, CASE_ID, "1", `${group}.json`));
    packages[group] = {
      document: JSON.parse(raw.toString("utf8")),
      sha256: createHash("sha256").update(raw).digest("hex"),
    };
  }
  return packages;
}

const PACKAGES = loadPackages();
const SUMMARY = {
  case_id: CASE_ID,
  host_id: HOST,
  revision: 1,
  status: "open",
  window: { start: "2026-12-09T01:00:00Z", end: "2026-12-09T01:10:00Z" },
  clue: { type: "ssh_login" },
  publish_seq: 1,
  created_at: "2026-12-09T18:00:00Z",
};

class FakeGateway {
  constructor({ cases = [], failing = new Set() } = {}) {
    this.cases = cases;
    this.failing = failing;
    this.calls = [];
    this.counter = 0;
  }

  call(method) {
    this.counter += 1;
    return { call_id: `call-fake-${this.counter}`, method, status: 200, duration_ms: 1 };
  }

  async listCases({ hostId, cursor = "", limit = 5 }) {
    const from = Number(cursor || 0);
    const selected = this.cases
      .filter((item) => item.publish_seq > from)
      .sort((left, right) => left.publish_seq - right.publish_seq)
      .slice(0, limit);
    return {
      cases: selected,
      next_cursor: selected.length > 0 ? String(selected[selected.length - 1].publish_seq) : "",
      total: this.cases.length,
      call: this.call("triage.v1.TriageService/ListCases"),
    };
  }

  async getCaseEvidence({ hostId, caseId, revision, group }) {
    const key = `${caseId}:${revision}:${group}`;
    this.calls.push(key);
    if (this.failing.has(key)) {
      throw new TriageGatewayError("unavailable", "取证失败", {
        call_id: "call-fail",
        method: "triage.v1.TriageService/GetCaseEvidence",
        status: 503,
        error_class: "unavailable",
      });
    }
    const entry = PACKAGES[group];
    return {
      document: entry.document,
      sha256: entry.sha256,
      evidenceId: entry.document.package_id,
      call: {
        ...this.call("triage.v1.TriageService/GetCaseEvidence"),
        evidence_id: entry.document.package_id,
      },
    };
  }
}

function plan(action, refs) {
  return { plan: { action, reason: "测试", evidence_refs: refs, missing: [] } };
}

function triageAnalysis(context) {
  return {
    summary: "模型研判：基于时间线、覆盖与授权事实给出解释、假设与处置建议。",
    conclusion_statement: "根据当前证据，尚不足以确认主机被入侵，建议补充活动与授权材料后再研判。",
    proposed_verdict: context.code_verdict,
    priority: context.code_verdict === "confirmed" ? "P0" : "P2",
    confidence: "medium",
    session_attribution: [],
    hypotheses: [
      {
        hypothesis: context.code_verdict === "confirmed" ? "unauthorized_access" : "unknown",
        confidence: "low",
        supporting_facts: ["输入事实有限"],
        contradicting_facts: [],
      },
    ],
    impact_assessment: {
      level: context.code_verdict === "confirmed" ? "confirmed" : "none",
      scope: "本案窗口",
      rationale: "仅依据输入事实判断，未发现额外影响。",
    },
    gaps: [],
    recommended_actions: [],
    verdict_alignment: { agrees: true, comment: "" },
    limitations: ["仅覆盖案件窗口"],
  };
}

function workflowAdapter(items) {
  const replay = createReplayAdapter(items);
  let counter = 0;
  return {
    name: "replay-with-analysis",
    async generate(prompt, options = {}) {
      if (String(options.system ?? "").includes("主机应急 · 模型研判")) {
        const context = JSON.parse(prompt.replace(/^输入 JSON:\n/, ""));
        counter += 1;
        return {
          callId: `model-analysis-${counter}`,
          model: "replay-model",
          responseId: `replay-analysis-${counter}`,
          text: JSON.stringify(triageAnalysis(context)),
          finishReason: "completed",
          usage: { total_tokens: 0 },
          startedAt: "2026-12-09T02:05:00Z",
          finishedAt: "2026-12-09T02:05:01Z",
        };
      }
      return replay.generate(prompt, options);
    },
  };
}

async function withStore(fn) {
  const directory = mkdtempSync(path.join(tmpdir(), "triage-wf-"));
  const store = new TriageStore(path.join(directory, "state.db"));
  const reportDir = path.join(directory, "reports");
  try {
    return await fn({ store, reportDir, directory });
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

test("无案件：空闲返回，不调用模型", async () => {
  await withStore(async ({ store, reportDir }) => {
    const gateway = new FakeGateway({ cases: [] });
    const adapter = createReplayAdapter([]);
    const result = await runPoll({
      gateway,
      adapter,
      store,
      ...ASSETS,
      hostId: HOST,
      reportDir,
      now: NOW,
    });
    assert.equal(result.ok, true);
    assert.equal(result.idle, true);
    assert.equal(store.listReports({ hostId: HOST, caseId: CASE_ID }).length, 0);
  });
});

test("单案：auth → 模型补证 activity/maintenance → explained 报告", async () => {
  await withStore(async ({ store, reportDir }) => {
    const gateway = new FakeGateway({ cases: [SUMMARY] });
    const adapter = workflowAdapter([
      plan("read_maintenance", [PACKAGES.auth.document.package_id]),
      plan("read_activity", [PACKAGES.auth.document.package_id]),
    ]);
    const result = await runPoll({
      gateway,
      adapter,
      store,
      ...ASSETS,
      hostId: HOST,
      reportDir,
      now: NOW,
      appRunId: "run-triage-1",
    });
    assert.equal(result.ok, true);
    assert.equal(result.idle, false);
    const first = result.results[0];
    assert.equal(first.app_run_id, "run-triage-1");
    assert.equal(first.verdict, "explained");
    assert.equal(first.rpc_calls, 3);
    assert.equal(first.model_calls, 3);
    assert.equal(first.supplement_rpc, 2);
    assert.equal(store.getCursor(HOST).last_publish_seq, 1);
    const history = store.priorLoginObservations({ hostId: HOST, before: "2026-12-09T02:00:00Z" });
    assert.equal(history.available, true);
    assert.equal(history.entries.length, 1);
    assert.equal(history.entries[0].account_ref, "triage-demo");
    const stored = store.getReport({
      hostId: HOST,
      caseId: CASE_ID,
      revision: 1,
      rulesVersion: ASSETS.rules.version,
    });
    assert.equal(stored.report.verdict, "explained");
    assert.ok(readFileSync(first.reports[0], "utf8").includes("explained"));
  });
});

test("重复处理同一修订：直接返回已有报告，不再调模型", async () => {
  await withStore(async ({ store, reportDir }) => {
    const gateway = new FakeGateway({ cases: [SUMMARY] });
    const firstAdapter = workflowAdapter([
      plan("read_maintenance", [PACKAGES.auth.document.package_id]),
      plan("read_activity", [PACKAGES.auth.document.package_id]),
    ]);
    await runCase({
      gateway,
      adapter: firstAdapter,
      store,
      ...ASSETS,
      hostId: HOST,
      summary: SUMMARY,
      reportDir,
      now: NOW,
      appRunId: "run-1",
    });
    const emptyAdapter = createReplayAdapter([]);
    const duplicate = await runCase({
      gateway,
      adapter: emptyAdapter,
      store,
      ...ASSETS,
      hostId: HOST,
      summary: SUMMARY,
      reportDir,
      now: NOW,
      appRunId: "run-2",
    });
    assert.equal(duplicate.duplicate, true);
    assert.equal(store.listReports({ hostId: HOST, caseId: CASE_ID }).length, 1);
  });
});

test("取证失败：记录失败且不推进游标，重试后成功", async () => {
  await withStore(async ({ store, reportDir }) => {
    const failing = new FakeGateway({
      cases: [SUMMARY],
      failing: new Set([`${CASE_ID}:1:auth`]),
    });
    const adapter = workflowAdapter([
      plan("read_maintenance", [PACKAGES.auth.document.package_id]),
      plan("read_activity", [PACKAGES.auth.document.package_id]),
    ]);
    const failed = await runPoll({
      gateway: failing,
      adapter,
      store,
      ...ASSETS,
      hostId: HOST,
      reportDir,
      now: NOW,
    });
    assert.equal(failed.ok, false);
    assert.equal(failed.results[0].error_class, "unavailable");
    assert.equal(failed.blocked_case.case_id, CASE_ID);
    assert.equal(failed.blocked_case.error_class, "unavailable");
    assert.equal(store.getCursor(HOST), null);
    assert.equal(store.listReports({ hostId: HOST, caseId: CASE_ID }).length, 0);

    const recovered = new FakeGateway({ cases: [SUMMARY] });
    const retryAdapter = workflowAdapter([
      plan("read_maintenance", [PACKAGES.auth.document.package_id]),
      plan("read_activity", [PACKAGES.auth.document.package_id]),
    ]);
    const retried = await runPoll({
      gateway: recovered,
      adapter: retryAdapter,
      store,
      ...ASSETS,
      hostId: HOST,
      reportDir,
      now: NOW,
    });
    assert.equal(retried.ok, true);
    assert.equal(store.getCursor(HOST).last_publish_seq, 1);
  });
});

test("模型编造证据：运行失败、报告不落库、游标不前移", async () => {
  await withStore(async ({ store, reportDir }) => {
    const gateway = new FakeGateway({ cases: [SUMMARY] });
    const adapter = workflowAdapter([plan("summarize", ["ev-IR-NOT-EXIST-1-auth"])]);
    const result = await runPoll({
      gateway,
      adapter,
      store,
      ...ASSETS,
      hostId: HOST,
      reportDir,
      now: NOW,
    });
    assert.equal(result.ok, false);
    assert.equal(result.results[0].error_class, "fabricated_evidence");
    assert.equal(store.getCursor(HOST), null);
    assert.equal(store.listReports({ hostId: HOST, caseId: CASE_ID }).length, 0);
  });
});

test("人工确认/重开留痕", async () => {
  await withStore(async ({ store, reportDir }) => {
    const gateway = new FakeGateway({ cases: [SUMMARY] });
    const adapter = workflowAdapter([
      plan("read_maintenance", [PACKAGES.auth.document.package_id]),
      plan("read_activity", [PACKAGES.auth.document.package_id]),
    ]);
    await runPoll({ gateway, adapter, store, ...ASSETS, hostId: HOST, reportDir, now: NOW });

    const closed = applyManualAction({
      store,
      hostId: HOST,
      caseId: CASE_ID,
      action: "confirm",
      operatorRef: "oncall-a",
      reason: "已核实",
      revision: 1,
    });
    assert.equal(closed.status, "closed");
    const reopened = applyManualAction({
      store,
      hostId: HOST,
      caseId: CASE_ID,
      action: "reopen",
      operatorRef: "oncall-b",
      reason: "新材料",
      revision: 1,
    });
    assert.equal(reopened.status, "open");
    assert.equal(store.listManualActions({ hostId: HOST, caseId: CASE_ID }).length, 2);
  });
});

test("保留两个手动入口，唯一定时任务为每 6 小时的基线巡检", () => {
  const source = readFileSync(path.join(ROOT, "agent-compose.yml"), "utf8");
  assert.ok(source.includes("baseline-scanner"));
  assert.ok(source.includes("host-triage"));
  assert.ok(source.includes("baseline-guest:t09"));
  assert.ok(source.includes("agent/host-baseline/main.mjs"));
  assert.ok(source.includes("function main("));
  assert.equal((source.match(/scheduler\.cron\(/g) ?? []).length, 1);
  assert.match(source, /scheduler\.cron\("baseline-scan", "0 \*\/6 \* \* \*"/);
  const triage = source.split("  host-triage:")[1];
  assert.match(triage, /function main\(payload\)/);
  assert.doesNotMatch(triage, /scheduler\.cron|host-triage-poll/);
});


test("跨主机案件被拒绝：不取数、不调模型、游标不前进", async () => {
  await withStore(async ({ store, reportDir }) => {
    const foreign = { ...SUMMARY, host_id: "lab-b" };
    const gateway = new FakeGateway({ cases: [foreign] });
    const adapter = workflowAdapter([plan("read_maintenance", [PACKAGES.auth.document.package_id])]);
    const result = await runPoll({
      gateway,
      adapter,
      store,
      ...ASSETS,
      hostId: HOST,
      reportDir,
      now: NOW,
    });
    assert.equal(result.ok, false);
    assert.equal(result.blocked_case.error_class, "forbidden");
    assert.equal(store.getCursor(HOST), null);
    assert.equal(store.listReports({ hostId: HOST, caseId: CASE_ID }).length, 0);
  });
});


test("案件摘要缺少 host_id 时拒绝处理（fail-closed）", async () => {
  await withStore(async ({ store, reportDir }) => {
    const { host_id, ...withoutHost } = SUMMARY;
    const gateway = new FakeGateway({ cases: [withoutHost] });
    const adapter = workflowAdapter([plan("read_maintenance", [PACKAGES.auth.document.package_id])]);
    const result = await runPoll({
      gateway,
      adapter,
      store,
      ...ASSETS,
      hostId: HOST,
      reportDir,
      now: NOW,
    });
    assert.equal(result.ok, false);
    assert.equal(result.blocked_case.error_class, "invalid_input");
    assert.equal(store.getCursor(HOST), null);
  });
});

test("手动排查无新增案件仍生成可核验的独立记录，不推进游标或伪造结论", async () => {
  await withStore(async ({ store, reportDir }) => {
    const gateway = new FakeGateway({ cases: [] });
    for (const appRunId of ["triage-run-1", "triage-run-2"]) {
      const result = await runPoll({ gateway, store, hostId: HOST, reportDir, now: NOW, appRunId });
      assert.equal(result.idle, true);
      assert.equal(result.app_run_id, appRunId);
      assert.equal(result.reports.length, 2);
      const base = path.join(reportDir, appRunId);
      const record = JSON.parse(readFileSync(`${base}.json`, "utf8"));
      assert.equal(record.kind, "triage-no-new-cases");
      assert.equal(record.host_id, HOST);
      assert.equal(record.app_run_id, appRunId);
      assert.equal(record.report_id, appRunId);
      assert.equal(record.rpc_calls[0].method, "triage.v1.TriageService/ListCases");
      assert.equal(record.verdict, undefined);
      assert.equal(record.model_calls, 0);
      const md = readFileSync(`${base}.md`, "utf8");
      assert.match(md, /无新增案件/);
      assert.match(md, /不能据此判断主机是否/);
    }
    assert.equal(store.getCursor(HOST)?.last_publish_seq ?? 0, 0);
  });
});

const DAY = {start:"2026-12-08T18:00:00Z",end:NOW};
function onDemandGateway() {
  const gateway = new FakeGateway();
  gateway.listCases = async ({hostId, prefix, cursor, limit}) => {
    assert.equal(hostId, HOST);
    assert.equal(cursor, "");
    assert.equal(limit, 1);
    assert.match(prefix, /^IR-OD-[0-9a-f]{24}$/);
    return {cases:[{...SUMMARY,case_id:prefix,window:DAY,publish_seq:700}],call:gateway.call("triage.v1.TriageService/ListCases")};
  };
  const fetch = gateway.getCaseEvidence.bind(gateway);
  gateway.getCaseEvidence = async request => {
    const row = await fetch(request);
    row.document = {...row.document, case_id:request.caseId, window:DAY};
    return row;
  };
  return gateway;
}

test("重复手动排查同一主机每次新采集、独立研判、独立报告，不消费案件游标", async () => {
  const {runOnDemand} = await import("../agent/triage/main.mjs");
  await withStore(async ({store,reportDir}) => {
    const gateway = onDemandGateway(), requests = [], reports = [];
    for (const n of [1,2]) {
      const adapter = workflowAdapter([plan("summarize",[PACKAGES.auth.document.package_id])]);
      const analysisAdapter = workflowAdapter([]);
      let analysisCalls = 0;
      const result = await runOnDemand({gateway,store,reportDir,hostId:HOST,adapter,...ASSETS,now:NOW,
        analysisAdapter:{generate(...args){analysisCalls++;return analysisAdapter.generate(...args);}},
        appRunId:`triage-test-${n}`,publish:async request=>{requests.push(request);}});
      assert.equal(result.ok,true,result.message);
      assert.equal(result.model_analysis.ok,true);
      assert.equal(analysisCalls,1);
      assert.equal(result.host_id,HOST);
      assert.equal(result.case_id,requests.at(-1).caseId);
      assert.equal(result.reports.length,2);
      const doc = JSON.parse(readFileSync(path.join(reportDir,`${result.report_id}.json`),"utf8"));
      assert.deepEqual(doc.investigation_window,DAY);
      assert.equal(doc.app_run_id,`triage-test-${n}`);
      assert.equal(doc.rpc_calls.length,4);
      assert.match(readFileSync(path.join(reportDir,`${result.report_id}.md`),"utf8"),/调查时间窗/);
      assert.equal(store.getCursor(HOST),null);
      reports.push(result.report_id);
    }
    assert.equal(requests.length,2);
    assert.equal(new Set(reports).size,2);
    assert.deepEqual(gateway.calls.map(key=>key.split(":").at(-1)).sort(),["activity","activity","auth","auth","maintenance","maintenance"]);
  });
});

test("发布失败、空清单、跨机、旧时间窗与错案均不得回退到历史案件或空记录", async () => {
  const {runOnDemand} = await import("../agent/triage/main.mjs");
  await withStore(async ({store,reportDir})=>{
    for (const state of ["unavailable","empty","foreign","wrongId","stale","wrongEvidence"]) {
      const gateway = onDemandGateway();
      const list = gateway.listCases;
      gateway.listCases = async opts=>{
        const page = await list(opts);
        if(state==="empty")page.cases=[];
        if(state==="foreign")page.cases[0].host_id="bj-centos79";
        if(state==="wrongId")page.cases[0].case_id=CASE_ID;
        if(state==="stale")page.cases[0].window={start:"2026-12-01T18:00:00Z",end:"2026-12-02T18:00:00Z"};
        return page;
      };
      if (state==="wrongEvidence")gateway.getCaseEvidence=async()=>({document:{...PACKAGES.auth.document,host_id:"bj-centos79"}});
      const result = await runOnDemand({gateway,store,reportDir,hostId:HOST,adapter:createReplayAdapter([]),...ASSETS,now:NOW,
        appRunId:`triage-${state}`,publish:async()=>{if(state==="unavailable")throw new Error("采集不可用");}});
      assert.equal(result.ok,false,state);
      assert.equal(result.idle,undefined);
      assert.equal(result.reports,undefined);
    }
    assert.equal(existsSync(reportDir),false);
  });
});

test("独立排查的模型不可用时仍生成标明降级的规则报告",async()=>{
  const {runOnDemand} = await import("../agent/triage/main.mjs");
  const {ModelError} = await import("../agent/model.mjs");
  await withStore(async ({store,reportDir})=>{
    const result=await runOnDemand({gateway:onDemandGateway(),store,reportDir,hostId:HOST,...ASSETS,now:NOW,
      adapter:{async generate(){throw new ModelError("timeout","超时",{});}},appRunId:"triage-offline",publish:async()=>{}});
    assert.equal(result.ok,true,result.message);
    assert.equal(result.model_analysis.ok,false);
    const doc=JSON.parse(readFileSync(path.join(reportDir,`${result.report_id}.json`),"utf8"));
    assert.equal(doc.analysis_error.error_class,"timeout");
    assert.equal(doc.model_analysis,null);
    assert.equal(doc.rpc_calls.length,4);
  });
});
