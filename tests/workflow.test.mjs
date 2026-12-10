// T07 端到端工作流测试：假网关 + 固定模型回放 + 真实规则/状态机/报告。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { GatewayError } from "../agent/gateway.mjs";
import { createReplayAdapter } from "../agent/model.mjs";
import { Store } from "../agent/store.mjs";
import { loadAssets, runWorkflow } from "../agent/main.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ASSETS = loadAssets(ROOT);
const CAPTURED = "2026-12-09T02:05:00Z";
const DEMO_KEY = "lab-a/demo/console/demo-console-host-publish/8080/tcp";

function makeStore() {
  const directory = mkdtempSync(path.join(tmpdir(), "baseline-wf-"));
  const store = new Store(path.join(directory, "state.db"));
  return {
    directory,
    store,
    reportDir: path.join(directory, "reports"),
    cleanup() {
      try {
        store.close();
      } catch {
        // 已关闭
      }
      rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}

function snapshotOf({ seq, bindings = [], instances, coverage, collectionStatus = "complete" }) {
  return {
    schema_version: 1,
    snapshot_id: `lab-a-${String(seq).padStart(6, "0")}`,
    host_id: "lab-a",
    seq,
    captured_at: CAPTURED,
    inventory_version: "lab-v1",
    policy_version: "policy-v1",
    collector_version: "0.1.0",
    source: "fixtures",
    clock_status: "normal",
    collection_status: collectionStatus,
    targets: [
      {
        project: "demo",
        service: "console",
        check_id: "demo-console-host-publish",
        coverage:
          coverage ?? { identity: "known", ipv4: "observed", ipv6: "disabled_verified", replicas: "complete" },
        expected_replicas: 1,
        instances:
          instances ??
          [
            {
              instance_ref: "replica-1",
              state: "running",
              network_mode: "bridge_nat",
              declared_ports: [{ container_port: 8080, protocol: "tcp" }],
              bindings,
            },
          ],
      },
    ],
  };
}

const VIOLATION = snapshotOf({
  seq: 4,
  bindings: [{ container_port: 8080, protocol: "tcp", host_ip: "0.0.0.0", host_port: 18080 }],
});
const GONE = snapshotOf({
  seq: 5,
  instances: [],
  coverage: { identity: "known", ipv4: "unknown", ipv6: "unknown", replicas: "partial" },
  collectionStatus: "partial",
});
const LOOPBACK = snapshotOf({
  seq: 6,
  bindings: [{ container_port: 8080, protocol: "tcp", host_ip: "127.0.0.1", host_port: 18080 }],
});

class FakeGateway {
  constructor({ latest = null, byId = {}, previousOf = {}, changes = {}, failSnapshot = false } = {}) {
    this.latest = latest;
    this.byId = byId;
    this.previousOf = previousOf;
    this.changes = changes;
    this.failSnapshot = failSnapshot;
    this.calls = [];
  }

  async getSnapshot(selector, { hostId }) {
    const callId = `call-fake-${this.calls.length + 1}`;
    if (this.failSnapshot) {
      throw new GatewayError("unauthenticated", "capset token is required", {
        call_id: callId,
        method: "baseline.v1.EvidenceService/GetSnapshot",
        status: 401,
        error_class: "unauthenticated",
        duration_ms: 2,
      });
    }
    let snapshot;
    if (selector.latest) snapshot = this.latest;
    else if (selector.snapshotId) snapshot = this.byId[selector.snapshotId];
    else if (selector.previousOf) snapshot = this.previousOf[selector.previousOf];
    if (!snapshot) {
      throw new GatewayError("not_found", "证据不存在", {
        call_id: callId,
        method: "baseline.v1.EvidenceService/GetSnapshot",
        status: 404,
        error_class: "not_found",
      });
    }
    assert.equal(snapshot.host_id, hostId);
    const raw = Buffer.from(`${JSON.stringify(snapshot)}\n`, "utf8");
    const call = {
      call_id: callId,
      method: "baseline.v1.EvidenceService/GetSnapshot",
      status: 200,
      duration_ms: 3,
      user_agent: `fake ${callId}`,
      evidence_id: snapshot.snapshot_id,
    };
    this.calls.push(call);
    return {
      snapshot,
      raw,
      sha256: createHash("sha256").update(raw).digest("hex"),
      evidenceId: snapshot.snapshot_id,
      call,
    };
  }

  async getChangeRecord({ hostId, snapshotId, project, service }) {
    const callId = `call-fake-${this.calls.length + 1}`;
    const document = this.changes[`${snapshotId}:${project}:${service}`];
    if (!document) throw new GatewayError("not_found", "无变更记录", { call_id: callId, status: 404 });
    const call = {
      call_id: callId,
      method: "baseline.v1.EvidenceService/GetChangeRecord",
      status: 200,
      duration_ms: 2,
      user_agent: `fake ${callId}`,
      evidence_id: `change:${snapshotId}`,
    };
    this.calls.push(call);
    return { document, evidenceId: `change:${snapshotId}`, call };
  }
}

function baselineAnalysis(context) {
  const exposure = {
    VIOLATION: "confirmed_out_of_policy",
    REVIEW: "possible_out_of_policy",
    PASS: "compliant",
  };
  return {
    summary: "模型研判：基于代码事实分析绑定与覆盖，给出风险与处置建议。",
    priority: context.checks.some((check) => check.verdict === "VIOLATION") ? "P1" : "none",
    confidence: "high",
    findings: context.checks.map((check) => ({
      asset_key: check.asset_key,
      exposure: exposure[check.verdict],
      analysis: "实际 bindings 与策略要求的差异已在输入中给出，覆盖与时钟状态支撑该判断。",
      business_impact: "仅限输入能支撑的暴露面影响，不声称公网可达。",
      false_positive_risk: "low",
      recommended_action: "按策略整改绑定并在下一批快照复查。",
      evidence_ids: [context.evidence_ids[0]],
    })),
    cross_finding_notes: [],
    next_steps: ["整改后等待下一批快照复查"],
    limitations: ["公网可达性未核验"],
  };
}

function workflowAdapter(items, analysisBuilder = baselineAnalysis) {
  const replay = createReplayAdapter(items);
  let counter = 0;
  return {
    name: "replay-with-analysis",
    async generate(prompt, options = {}) {
      if (String(options.system ?? "").includes("基线巡检 · 模型研判")) {
        const context = JSON.parse(prompt.replace(/^输入 JSON:\n/, ""));
        counter += 1;
        return {
          callId: `model-analysis-${counter}`,
          model: "replay-model",
          responseId: `replay-analysis-${counter}`,
          text: JSON.stringify(analysisBuilder(context)),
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

function planAdapter(action, { evidenceIds = ["lab-a-000004"], extra = {} } = {}) {
  return workflowAdapter([
    {
      plan: { action, reason: "测试规划", evidence_ids: evidenceIds, missing: [], ...extra },
    },
  ]);
}

async function run(context, { gateway, model, appRunId, selector = { latest: true }, now = CAPTURED, ...rest }) {
  return runWorkflow({
    gateway,
    model,
    store: context.store,
    assets: ASSETS,
    hostId: "lab-a",
    selector,
    now,
    reportDir: context.reportDir,
    appRunId,
    ...rest,
  });
}

test("违规样本：一次成功发现并生成可追溯报告", async () => {
  const context = makeStore();
  try {
    const gateway = new FakeGateway({ latest: VIOLATION, byId: { "lab-a-000004": VIOLATION } });
    const result = await run(context, { gateway, model: planAdapter("summarize"), appRunId: "run-wf-violation" });
    assert.equal(result.exitCode, 0);
    assert.equal(result.summary.checks[0].verdict, "VIOLATION");
    assert.equal(result.summary.checks[0].transition, "opened");
    assert.equal(result.summary.rpc_calls.length, 1);
    assert.ok(result.summary.model_call.response_id);
    assert.equal(context.store.countOpenFindings(), 1);

    const jsonPath = result.summary.reports.find((file) => file.endsWith(".json"));
    const report = JSON.parse(readFileSync(jsonPath, "utf8"));
    assert.equal(report.app_run_id, "run-wf-violation");
    assert.equal(report.rpc_calls.length, 1);
    assert.ok(report.model_call.call_id);
    assert.equal(report.findings[0].verdict, "VIOLATION");
  } finally {
    context.cleanup();
  }
});

test("证据不足：模型选择查上一批，补证后仍是 REVIEW 且最多一次追加 RPC", async () => {
  const context = makeStore();
  try {
    const gateway = new FakeGateway({
      latest: VIOLATION,
      byId: { "lab-a-000004": VIOLATION },
      previousOf: { "lab-a-000005": VIOLATION },
    });
    await run(context, { gateway, model: planAdapter("summarize"), appRunId: "run-wf-a" });

    const reviewGateway = new FakeGateway({
      latest: GONE,
      byId: { "lab-a-000005": GONE },
      previousOf: { "lab-a-000005": VIOLATION },
    });
    const result = await run(context, {
      gateway: reviewGateway,
      model: planAdapter("read_previous", { evidenceIds: ["lab-a-000005"] }),
      appRunId: "run-wf-b",
    });
    assert.equal(result.exitCode, 0);
    assert.equal(result.summary.checks[0].verdict, "REVIEW");
    assert.equal(result.summary.checks[0].transition, "kept");
    assert.equal(result.summary.supplement.method, "GetSnapshot");
    assert.equal(result.summary.rpc_calls.length, 2);
    assert.equal(reviewGateway.calls.length, 2);
    assert.equal(context.store.countOpenFindings(), 1);
  } finally {
    context.cleanup();
  }
});

test("证据不足：模型选择查变更记录", async () => {
  const context = makeStore();
  try {
    const gateway = new FakeGateway({
      latest: GONE,
      byId: { "lab-a-000005": GONE },
      changes: { "lab-a-000005:demo:console": { schema_version: 1, snapshot_id: "lab-a-000005", changes: [] } },
    });
    const result = await run(context, {
      gateway,
      model: planAdapter("read_change", { evidenceIds: ["lab-a-000005"] }),
      appRunId: "run-wf-change",
    });
    assert.equal(result.exitCode, 0);
    assert.equal(result.summary.supplement.method, "GetChangeRecord");
    assert.ok(result.summary.supplement.evidence_id.startsWith("change:"));
    assert.equal(gateway.calls.length, 2);
  } finally {
    context.cleanup();
  }
});

test("伪造证据：运行不完整，不改动已提交状态", async () => {
  const context = makeStore();
  try {
    const gateway = new FakeGateway({ latest: VIOLATION });
    const result = await run(context, {
      gateway,
      model: planAdapter("summarize", { evidenceIds: ["lab-a-999999"] }),
      appRunId: "run-wf-fabricated",
    });
    assert.equal(result.exitCode, 3);
    assert.equal(result.error.error_class, "fabricated_evidence");
    assert.equal(context.store.countOpenFindings(), 0);
    assert.equal(context.store.getAttempt(result.attemptId).run_status, "incomplete");
    assert.equal(context.store.listModelCalls(result.attemptId).length, 1);
  } finally {
    context.cleanup();
  }
});

test("模型非法 JSON / 超时：归为 incomplete 且保留错误调用", async () => {
  const context = makeStore();
  try {
    const gateway = new FakeGateway({ latest: VIOLATION });
    const invalid = await run(context, {
      gateway,
      model: createReplayAdapter([{ text: "not json" }]),
      appRunId: "run-wf-invalid",
    });
    assert.equal(invalid.exitCode, 3);
    assert.equal(invalid.error.error_class, "invalid_output");

    const timeout = await run(context, {
      gateway,
      model: createReplayAdapter([{ error: "timeout" }]),
      appRunId: "run-wf-timeout",
    });
    assert.equal(timeout.exitCode, 3);
    assert.equal(timeout.error.error_class, "timeout");
    assert.equal(context.store.listModelCalls(timeout.attemptId)[0].outcome, "error");
  } finally {
    context.cleanup();
  }
});

test("模型故障不会覆盖此前的成功判定", async () => {
  const context = makeStore();
  try {
    const gateway = new FakeGateway({ latest: VIOLATION });
    await run(context, { gateway, model: planAdapter("summarize"), appRunId: "run-wf-ok" });
    assert.equal(context.store.countOpenFindings(), 1);

    const failing = await run(context, {
      gateway,
      model: createReplayAdapter([{ error: "unavailable", message: "upstream down" }]),
      appRunId: "run-wf-down",
    });
    assert.equal(failing.exitCode, 3);
    assert.equal(context.store.countOpenFindings(), 1);
    const attempts = context.store.db.prepare("SELECT run_status FROM attempts ORDER BY started_at").all();
    assert.deepEqual(attempts.map((row) => row.run_status), ["success", "incomplete"]);
  } finally {
    context.cleanup();
  }
});

test("同一快照重复运行：第二次为 duplicate，不重复开单", async () => {
  const context = makeStore();
  try {
    const gateway = new FakeGateway({ latest: VIOLATION });
    await run(context, { gateway, model: planAdapter("summarize"), appRunId: "run-wf-1" });
    const second = await run(context, { gateway, model: planAdapter("summarize"), appRunId: "run-wf-2" });
    assert.equal(second.exitCode, 0);
    assert.equal(second.summary.checks[0].transition, "duplicate");
    assert.equal(context.store.countOpenFindings(), 1);
    assert.equal(context.store.countObservations(DEMO_KEY), 1);
  } finally {
    context.cleanup();
  }
});

test("网关鉴权失败：incomplete 并记录失败的 RPC 调用", async () => {
  const context = makeStore();
  try {
    const gateway = new FakeGateway({ failSnapshot: true });
    const result = await run(context, { gateway, model: planAdapter("summarize"), appRunId: "run-wf-401" });
    assert.equal(result.exitCode, 3);
    assert.equal(result.error.error_class, "unauthenticated");
    const calls = context.store.listRpcCalls(result.attemptId);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].error_class, "unauthenticated");
  } finally {
    context.cleanup();
  }
});

test("回放时钟：用采集时刻判定历史快照", async () => {
  const wallContext = makeStore();
  const replayContext = makeStore();
  try {
    const gateway = new FakeGateway({ latest: VIOLATION, byId: { "lab-a-000004": VIOLATION } });
    const wallClock = await run(wallContext, {
      gateway,
      model: planAdapter("summarize"),
      appRunId: "run-wf-wall",
      now: "2026-12-09T12:00:00Z",
    });
    assert.equal(wallClock.summary.checks[0].verdict, "REVIEW");
    assert.ok(wallClock.summary.checks[0].missing.includes("stale_snapshot"));

    const replay = await run(replayContext, {
      gateway,
      model: planAdapter("summarize"),
      appRunId: "run-wf-replay",
      selector: { snapshotId: "lab-a-000004" },
      now: "2026-12-09T12:00:00Z",
      replayClock: "snapshot",
    });
    assert.equal(replay.summary.checks[0].verdict, "VIOLATION");
    assert.equal(replay.summary.checks[0].transition, "opened");
  } finally {
    wallContext.cleanup();
    replayContext.cleanup();
  }
});

test("清晰样本：仍然产生一次真实模型调用记录", async () => {
  const context = makeStore();
  try {
    const gateway = new FakeGateway({ latest: LOOPBACK });
    const result = await run(context, {
      gateway,
      model: planAdapter("summarize", { evidenceIds: ["lab-a-000006"] }),
      appRunId: "run-wf-pass",
    });
    assert.equal(result.exitCode, 0);
    assert.equal(result.summary.checks[0].verdict, "PASS");
    assert.equal(context.store.listModelCalls(result.attemptId).length, 2);
  } finally {
    context.cleanup();
  }
});
