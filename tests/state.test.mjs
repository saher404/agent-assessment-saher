// T05 生命周期与恢复测试。
// 运行：node --test tests/state.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import { Store } from "../agent/store.mjs";
import { buildReport, flushReports, renderMarkdown } from "../agent/report.mjs";
import { VERDICT, evaluate, loadInventory, loadRules } from "../agent/rules.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const HELPERS = path.join(ROOT, "tests", "helpers");
const RULES = loadRules(path.join(ROOT, "knowledge", "rules.yml"));
const INVENTORY = loadInventory(path.join(ROOT, "knowledge", "assets.yml"));

const DEMO_KEY = "lab-a/demo/console/demo-console-host-publish/8080/tcp";
const DEMO_B_KEY = "lab-a/demo-b/console/demo-b-console-host-publish/8080/tcp";
const CAPTURED = "2026-12-09T02:05:00Z";

function makeStore() {
  const directory = mkdtempSync(path.join(tmpdir(), "baseline-state-"));
  return { directory, dbPath: path.join(directory, "state.db"), store: new Store(path.join(directory, "state.db")) };
}

function cleanup(context) {
  try {
    context.store.close();
  } catch {
    // 已关闭
  }
  rmSync(context.directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

function checkOf({
  assetKey = DEMO_KEY,
  checkId = "demo-console-host-publish",
  verdict,
  policyVersion = "policy-v1",
  rulesVersion = "rules-v1",
  closeEligible = false,
} = {}) {
  return {
    asset_key: assetKey,
    check_id: checkId,
    verdict,
    policy_version: policyVersion,
    rules_version: rulesVersion,
    close_eligible: closeEligible,
    rule_ids: verdict === "VIOLATION" ? ["R01"] : verdict === "PASS" ? ["R03"] : ["R02"],
    facts: [],
    evidence_refs: [{ evidence_id: "lab-a-000004", pointer: "/targets/0/coverage" }],
    observed: {},
    expected: {},
    missing: verdict === "REVIEW" ? ["ipv6:unknown"] : [],
    next_action: verdict === "VIOLATION" ? "remediate" : verdict === "REVIEW" ? "collect_evidence" : "none",
  };
}

function evaluationOf({ snapshotId = "lab-a-000004", seq = 4, checks }) {
  return {
    snapshot: {
      snapshot_id: snapshotId,
      seq,
      policy_version: "policy-v1",
      host_id: "lab-a",
      captured_at: CAPTURED,
    },
    checks,
  };
}

let runCounter = 0;
function apply(store, { seq, snapshotId, verdict, policyVersion, closeEligible, assetKey, checkId }) {
  runCounter += 1;
  const appRunId = `run-${seq}-${runCounter}`;
  const attemptId = store.createAttempt({ appRunId });
  const evaluation = evaluationOf({
    snapshotId,
    seq,
    checks: [checkOf({ verdict, policyVersion, closeEligible, assetKey, checkId })],
  });
  const results = store.applyEvaluation({ attemptId, evaluation, now: CAPTURED });
  store.finishAttempt({
    attemptId,
    runStatus: "success",
    snapshotId,
    policyVersion: policyVersion ?? "policy-v1",
    rulesVersion: "rules-v1",
  });
  return { attemptId, appRunId, result: results[0] };
}

function runNode(script, args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...args], { stdio: "ignore" });
    child.on("exit", (code) => resolve(code));
  });
}

test("三批快照：开单 → 短暂消失保留 → 关闭", async () => {
  const context = makeStore();
  try {
    const first = apply(context.store, { seq: 4, snapshotId: "lab-a-000004", verdict: "VIOLATION" });
    assert.equal(first.result.transition, "opened");
    assert.equal(context.store.countOpenFindings(), 1);
    const finding = context.store.getOpenFinding(DEMO_KEY);
    assert.equal(finding.cycle, 1);

    const second = apply(context.store, { seq: 5, snapshotId: "lab-a-000005", verdict: "REVIEW" });
    assert.equal(second.result.transition, "kept");
    assert.equal(context.store.countOpenFindings(), 1);

    const third = apply(context.store, {
      seq: 6,
      snapshotId: "lab-a-000006",
      verdict: "PASS",
      closeEligible: true,
    });
    assert.equal(third.result.transition, "closed");
    assert.equal(context.store.countOpenFindings(), 0);

    const closed = context.store.getFinding(finding.finding_id);
    assert.equal(closed.status, "closed");
    assert.equal(closed.closed_snapshot_id, "lab-a-000006");
    const evidence = JSON.parse(closed.close_evidence_json);
    assert.equal(evidence.before.snapshot_id, "lab-a-000004");
    assert.equal(evidence.after.snapshot_id, "lab-a-000006");
  } finally {
    cleanup(context);
  }
});

test("同一快照重复处理：不重复开单", async () => {
  const context = makeStore();
  try {
    apply(context.store, { seq: 4, snapshotId: "lab-a-000004", verdict: "VIOLATION" });
    const duplicate = apply(context.store, { seq: 4, snapshotId: "lab-a-000004", verdict: "VIOLATION" });
    assert.equal(duplicate.result.transition, "duplicate");
    assert.equal(context.store.countObservations(DEMO_KEY), 1);
    assert.equal(context.store.listFindings().length, 1);
  } finally {
    cleanup(context);
  }
});

test("迟到批次：只留历史观测，不推进状态", async () => {
  const context = makeStore();
  try {
    apply(context.store, { seq: 4, snapshotId: "lab-a-000004", verdict: "VIOLATION" });
    apply(context.store, { seq: 6, snapshotId: "lab-a-000006", verdict: "PASS", closeEligible: true });
    const late = apply(context.store, { seq: 5, snapshotId: "lab-a-000005", verdict: "VIOLATION" });
    assert.equal(late.result.stale, true);
    assert.equal(late.result.transition, "none");
    assert.equal(context.store.countOpenFindings(), 0);
  } finally {
    cleanup(context);
  }
});

test("同名服务不同项目：各自的发现独立", async () => {
  const context = makeStore();
  try {
    apply(context.store, { seq: 4, snapshotId: "lab-a-000004", verdict: "VIOLATION" });
    apply(context.store, {
      seq: 4,
      snapshotId: "lab-a-000004",
      verdict: "VIOLATION",
      assetKey: DEMO_B_KEY,
      checkId: "demo-b-console-host-publish",
    });
    assert.equal(context.store.countOpenFindings(), 2);
    apply(context.store, { seq: 6, snapshotId: "lab-a-000006", verdict: "PASS", closeEligible: true });
    assert.equal(context.store.countOpenFindings(), 1);
    assert.ok(context.store.getOpenFinding(DEMO_B_KEY));
  } finally {
    cleanup(context);
  }
});

test("复发：关闭后再次违规生成新周期并关联上一期", async () => {
  const context = makeStore();
  try {
    const first = apply(context.store, { seq: 4, snapshotId: "lab-a-000004", verdict: "VIOLATION" });
    const firstFinding = context.store.getOpenFinding(DEMO_KEY);
    apply(context.store, { seq: 5, snapshotId: "lab-a-000005", verdict: "PASS", closeEligible: true });
    apply(context.store, { seq: 6, snapshotId: "lab-a-000006", verdict: "VIOLATION" });
    const reopened = context.store.getOpenFinding(DEMO_KEY);
    assert.equal(reopened.cycle, 2);
    assert.equal(reopened.previous_finding_id, firstFinding.finding_id);
    assert.notEqual(reopened.finding_id, firstFinding.finding_id);
    assert.ok(first.attemptId);
  } finally {
    cleanup(context);
  }
});

test("策略更版：不自动关闭，留待人工确认", async () => {
  const context = makeStore();
  try {
    apply(context.store, { seq: 4, snapshotId: "lab-a-000004", verdict: "VIOLATION", policyVersion: "policy-v1" });
    const kept = apply(context.store, {
      seq: 5,
      snapshotId: "lab-a-000005",
      verdict: "PASS",
      policyVersion: "policy-v2",
      closeEligible: false,
    });
    assert.equal(kept.result.transition, "kept");
    const finding = context.store.getOpenFinding(DEMO_KEY);
    assert.equal(finding.status, "open");
    assert.equal(finding.review_reason, "policy_version_changed");
  } finally {
    cleanup(context);
  }
});

test("两个进程同时处理同一快照：活动发现数为 1", async () => {
  const context = makeStore();
  try {
    const evaluation = evaluationOf({
      snapshotId: "lab-a-000004",
      seq: 4,
      checks: [checkOf({ verdict: "VIOLATION" })],
    });
    const file = path.join(context.directory, "evaluation.json");
    writeFileSync(file, JSON.stringify(evaluation));
    const codes = await Promise.all([
      runNode(path.join(HELPERS, "apply-batch.mjs"), [context.dbPath, file, "run-child-a"]),
      runNode(path.join(HELPERS, "apply-batch.mjs"), [context.dbPath, file, "run-child-b"]),
    ]);
    assert.deepEqual(codes, [0, 0]);
    assert.equal(context.store.countOpenFindings(), 1);
    assert.equal(context.store.countObservations(DEMO_KEY), 1);
  } finally {
    cleanup(context);
  }
});

test("提交前中断：事务回滚，不留下半成品", async () => {
  const context = makeStore();
  try {
    const code = await runNode(path.join(HELPERS, "crash-before-commit.mjs"), [context.dbPath]);
    assert.equal(code, 9);
    assert.equal(context.store.getAttempt("crash-attempt"), null);
    assert.equal(context.store.listFindings().length, 0);
  } finally {
    cleanup(context);
  }
});

test("提交后写报告前中断：重启后从已提交数据补齐报告且不重复开单", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "baseline-report-"));
  const dbPath = path.join(directory, "state.db");
  try {
    let store = new Store(dbPath);
    const first = apply(store, { seq: 4, snapshotId: "lab-a-000004", verdict: "VIOLATION" });
    store.close(); // 模拟进程在写报告前退出

    store = new Store(dbPath);
    const files = flushReports(store, path.join(directory, "reports"));
    assert.equal(files.length, 2);
    const jsonPath = files.find((file) => file.endsWith(".json"));
    const report = JSON.parse(readFileSync(jsonPath, "utf8"));
    assert.equal(report.run_status, "success");
    assert.equal(report.snapshot_id, "lab-a-000004");
    assert.equal(report.findings.length, 1);
    assert.equal(report.findings[0].lifecycle, "opened");
    assert.ok(report.app_run_id);

    const replay = apply(store, { seq: 4, snapshotId: "lab-a-000004", verdict: "VIOLATION" });
    assert.equal(replay.result.transition, "duplicate");
    assert.equal(store.listFindings().length, 1);
    assert.equal(buildReport(store, first.attemptId).findings.length, 1);
    store.close();
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("不完整尝试：只追加运行记录，不改状态", async () => {
  const context = makeStore();
  try {
    apply(context.store, { seq: 4, snapshotId: "lab-a-000004", verdict: "VIOLATION" });
    const attemptId = context.store.recordIncompleteAttempt({
      appRunId: "run-model-down",
      errorClass: "unavailable",
      message: "model timeout",
    });
    const attempt = context.store.getAttempt(attemptId);
    assert.equal(attempt.run_status, "incomplete");
    assert.equal(attempt.error_class, "unavailable");
    assert.equal(context.store.listObservations(attemptId).length, 0);
    assert.equal(context.store.countOpenFindings(), 1);
  } finally {
    cleanup(context);
  }
});

test("报告内容包含判定、生命周期与证据引用", async () => {
  const context = makeStore();
  try {
    const first = apply(context.store, { seq: 4, snapshotId: "lab-a-000004", verdict: "VIOLATION" });
    const report = buildReport(context.store, first.attemptId);
    assert.equal(report.schema_version, 1);
    assert.equal(report.policy_version, "policy-v1");
    assert.equal(report.rules_version, "rules-v1");
    assert.equal(report.findings[0].verdict, VERDICT.VIOLATION);
    assert.equal(report.findings[0].evidence_refs[0].evidence_id, "lab-a-000004");
    const markdown = renderMarkdown(report);
    assert.match(markdown, /VIOLATION/);
    assert.match(markdown, /lab-a\/demo\/console/);
  } finally {
    cleanup(context);
  }
});

// ---------------------------------------------------------------- 规则与状态联通

function snapshotOf({ seq, bindings, instances, coverage }) {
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
    collection_status: "complete",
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

test("规则引擎与状态机联通：R04 关闭资格驱动真实关闭", async () => {
  const context = makeStore();
  try {
    const violation = snapshotOf({
      seq: 4,
      bindings: [{ container_port: 8080, protocol: "tcp", host_ip: "0.0.0.0", host_port: 18080 }],
    });
    const firstEvaluation = evaluate({
      snapshot: violation,
      inventory: INVENTORY,
      rules: RULES,
      now: CAPTURED,
      priorByAsset: context.store.priorByAsset(),
    });
    assert.equal(firstEvaluation.checks[0].verdict, VERDICT.VIOLATION);
    const attemptA = context.store.createAttempt({ appRunId: "run-rules-a" });
    context.store.applyEvaluation({
      attemptId: attemptA,
      evaluation: { snapshot: violation, checks: firstEvaluation.checks },
      now: CAPTURED,
    });

    const gone = snapshotOf({
      seq: 5,
      bindings: [],
      instances: [],
      coverage: { identity: "known", ipv4: "unknown", ipv6: "unknown", replicas: "partial" },
    });
    const secondEvaluation = evaluate({
      snapshot: gone,
      inventory: INVENTORY,
      rules: RULES,
      now: CAPTURED,
      priorByAsset: context.store.priorByAsset(),
    });
    assert.equal(secondEvaluation.checks[0].verdict, VERDICT.REVIEW);
    const attemptB = context.store.createAttempt({ appRunId: "run-rules-b" });
    context.store.applyEvaluation({
      attemptId: attemptB,
      evaluation: { snapshot: gone, checks: secondEvaluation.checks },
      now: CAPTURED,
    });
    assert.equal(context.store.countOpenFindings(), 1);

    const loopback = snapshotOf({
      seq: 6,
      bindings: [{ container_port: 8080, protocol: "tcp", host_ip: "127.0.0.1", host_port: 18080 }],
    });
    const thirdEvaluation = evaluate({
      snapshot: loopback,
      inventory: INVENTORY,
      rules: RULES,
      now: CAPTURED,
      priorByAsset: context.store.priorByAsset(),
    });
    assert.equal(thirdEvaluation.checks[0].verdict, VERDICT.PASS);
    assert.equal(thirdEvaluation.checks[0].close_eligible, true);
    const attemptC = context.store.createAttempt({ appRunId: "run-rules-c" });
    context.store.applyEvaluation({
      attemptId: attemptC,
      evaluation: { snapshot: loopback, checks: thirdEvaluation.checks },
      now: CAPTURED,
    });
    assert.equal(context.store.countOpenFindings(), 0);
  } finally {
    cleanup(context);
  }
});
