// IR-T4 双角色工作流：无案件空闲、单案补证、重试、去重、人工确认与生成的项目文件。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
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

test("生成的项目文件保留两个角色入口并注册两个 cron", () => {
  const source = readFileSync(path.join(ROOT, "agent-compose.yml"), "utf8");
  assert.ok(source.includes("baseline-scanner"));
  assert.ok(source.includes("host-triage"));
  assert.ok(source.includes("baseline-guest:t09"));
  assert.ok(source.includes("agent/host-baseline/main.mjs"));
  assert.ok(source.includes("function main("));
  assert.equal((source.match(/scheduler\.cron\(/g) ?? []).length, 2);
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
