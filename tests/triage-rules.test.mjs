// IR-T3 研判规则：四类结论、会话归属、授权匹配、证据引用与确定性。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { ModelError, createReplayAdapter } from "../agent/model.mjs";
import { loadTriageRules, evaluateTriage } from "../agent/triage/rules.mjs";
import {
  TriageReportError,
  buildTriageReport,
  flushTriageReports,
  loadReportSchema,
  renderTriageMarkdown,
} from "../agent/triage/report.mjs";
import { loadTriagePlanSchema, planTriage } from "../agent/triage/model.mjs";
import { TriageStore } from "../agent/triage/store.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SAMPLE = path.join(ROOT, "samples", "triage");
const CASE_ID = "IR-LAB-AUTH-0001";
const RULES = loadTriageRules(path.join(ROOT, "knowledge", "triage-rules.yml"));
const CASE = JSON.parse(
  readFileSync(path.join(SAMPLE, "cases", "lab-a", CASE_ID, "case.json"), "utf8")
);
const PLAN_SCHEMA = loadTriagePlanSchema(
  JSON.parse(readFileSync(path.join(ROOT, "schemas", "triage-plan.schema.json"), "utf8"))
);
const PROMPT = readFileSync(path.join(ROOT, "agent", "triage", "prompts", "triage.md"), "utf8");
const NOW = "2026-12-09T18:00:00Z";

function loadPackages() {
  const packages = {};
  for (const group of ["auth", "activity", "maintenance"]) {
    const raw = readFileSync(
      path.join(SAMPLE, "evidence", "lab-a", CASE_ID, "1", `${group}.json`)
    );
    packages[group] = {
      document: JSON.parse(raw.toString("utf8")),
      sha256: createHash("sha256").update(raw).digest("hex"),
    };
  }
  return packages;
}

function clone(packages) {
  return JSON.parse(JSON.stringify(packages));
}

function evaluate(packages) {
  return evaluateTriage({ caseDocument: CASE, packages, rules: RULES });
}

function evidenceIdsOf(packages) {
  return Object.values(packages).map((entry) => entry.document.package_id);
}

test("H01：可信登录 + 同会话动作 + 匹配授权 → explained", () => {
  const packages = loadPackages();
  const result = evaluate(packages);
  assert.equal(result.verdict, "explained");
  assert.equal(result.rule_id, "IR01");
  assert.equal(result.actions.completed, 1);
  assert.equal(result.actions.covered, 1);
  assert.equal(result.actions.uncovered, 0);
  assert.equal(result.checks.find((check) => check.rule_id === "IR01").outcome, "satisfied");
  assert.equal(result.gaps.length, 0);
  assert.equal(result.impact_scope.length, 0);
  assert.ok(result.evidence_refs.length > 0);
  const again = evaluate(loadPackages());
  assert.deepEqual(result, again, "固定输入两次研判应一致");
});

test("超出授权且无独立材料 → suspected（IR02）", () => {
  const packages = loadPackages();
  packages.maintenance.document.events = [];
  const result = evaluate(packages);
  assert.equal(result.verdict, "suspected");
  assert.equal(result.rule_id, "IR02");
  assert.equal(result.actions.uncovered, 1);
  assert.equal(result.checks.find((check) => check.rule_id === "IR02").outcome, "satisfied");
  assert.equal(result.checks.find((check) => check.rule_id === "IR03").outcome, "not_satisfied");
  assert.ok(result.next_actions.some((action) => action.includes("核实")));
});

test("独立拒绝授权材料 → confirmed（IR03）", () => {
  const packages = loadPackages();
  const maintenance = packages.maintenance.document;
  maintenance.events = [
    {
      event_id: "evt-denial000001",
      host_id: "lab-a",
      observed_at: "2026-12-09T01:02:00Z",
      source: "maintenance",
      sources: ["maintenance"],
      event_type: "maintenance_authorization",
      result: "failure",
      account_ref: "triage-demo",
      session_ref: null,
      audit_session_ref: null,
      source_ref: "CHG-DENIED-0003",
      command_class: "systemctl",
      granted_to: "2026-12-09T01:10:00Z",
      target: "lab-a",
      evidence_id: maintenance.package_id,
    },
  ];
  const result = evaluate(packages);
  assert.equal(result.verdict, "confirmed");
  assert.equal(result.rule_id, "IR03");
  assert.equal(result.authorizations.denials, 1);
  assert.equal(result.impact_scope.length, 1);
  assert.ok(result.impact_scope[0].evidence_ref.pointer.startsWith("/events/"));
  assert.equal(result.checks.find((check) => check.rule_id === "IR03").outcome, "satisfied");
});

test("只有失败登录 → insufficient（IR04）", () => {
  const packages = loadPackages();
  packages.auth.document.events = [
    {
      event_id: "evt-failed000001",
      host_id: "lab-a",
      observed_at: "2026-12-09T01:00:10Z",
      source: "journal",
      sources: ["journal"],
      event_type: "ssh_login",
      result: "failure",
      account_ref: "root",
      session_ref: null,
      audit_session_ref: null,
      source_ref: "src-aaaaaaaa",
      command_class: null,
      evidence_id: packages.auth.document.package_id,
    },
  ];
  const result = evaluate(packages);
  assert.equal(result.verdict, "insufficient");
  assert.equal(result.rule_id, "IR04");
  assert.equal(result.logins.successful.length, 0);
  assert.ok(result.counter_evidence.some((item) => item.code === "failed_logins_present"));
});

test("无法把特权动作归给登录 → insufficient，不因账号相同升级", () => {
  const packages = loadPackages();
  const sudo = packages.activity.document.events.find(
    (event) => event.event_type === "privilege_action"
  );
  sudo.audit_session_ref = null;
  sudo.session_ref = null;
  const result = evaluate(packages);
  assert.equal(result.verdict, "insufficient");
  assert.ok(result.gaps.some((gap) => gap.code === "actions_without_session"));
});

test("两个会话分别产生动作 → 不合并，仍为 insufficient/不确认", () => {
  const packages = loadPackages();
  const sudo = packages.activity.document.events.find(
    (event) => event.event_type === "privilege_action"
  );
  sudo.audit_session_ref = "audit-99";
  const result = evaluate(packages);
  assert.equal(result.verdict, "insufficient");
  assert.ok(result.gaps.some((gap) => gap.code === "actions_without_session"));
  assert.equal(result.checks.find((check) => check.rule_id === "IR03").outcome, "not_satisfied");
});

test("覆盖不足/时钟偏差 → insufficient 且缺口可见", () => {
  const partial = clone(loadPackages());
  partial.activity.document.coverage_detail.status = "partial";
  const partialResult = evaluate(partial);
  assert.equal(partialResult.verdict, "insufficient");
  assert.ok(partialResult.gaps.some((gap) => gap.code === "coverage_activity_partial"));

  const skewed = clone(loadPackages());
  skewed.auth.document.clock.status = "skewed";
  const skewedResult = evaluate(skewed);
  assert.equal(skewedResult.verdict, "insufficient");
  assert.ok(skewedResult.gaps.some((gap) => gap.code === "clock_skewed"));
});

test("同一会话映射到多个登录 → 转人工（insufficient）", () => {
  const packages = loadPackages();
  const duplicate = JSON.parse(
    JSON.stringify(packages.auth.document.events[0])
  );
  duplicate.event_id = "evt-duplicate001";
  duplicate.account_ref = "root";
  duplicate.session_ref = "sshd-9999";
  packages.auth.document.events.push(duplicate);
  const result = evaluate(packages);
  assert.equal(result.verdict, "insufficient");
  assert.ok(result.gaps.some((gap) => gap.code === "ambiguous_session_attribution"));
});

test("报告生成：schema 校验、引用可解析、JSON/Markdown 落盘", () => {
  const packages = loadPackages();
  const evaluation = evaluate(packages);
  const report = buildTriageReport({
    appRunId: "run-triage-1",
    caseDocument: CASE,
    evaluation,
    packages,
    generatedAt: NOW,
    caseStatus: "open",
    rpcCalls: [{ call_id: "call-1", method: "triage.v1.TriageService/GetCaseEvidence", status: 200 }],
  });
  assert.equal(report.verdict, "explained");
  assert.equal(report.signals.login_baseline.status, "unavailable");
  assert.equal(report.signals.source_scopes.public, 1);
  assert.equal(report.report_id, `tr-${CASE_ID}-1-${evaluation.rules_version}`);
  assert.ok(loadReportSchema());
  assert.ok(renderTriageMarkdown(report).includes("应急案件报告"));

  const directory = mkdtempSync(path.join(tmpdir(), "triage-reports-"));
  const store = new TriageStore(path.join(directory, "state.db"));
  try {
    const { attemptId } = store.beginAttempt({
      appRunId: "run-triage-1",
      hostId: "lab-a",
      caseId: CASE_ID,
      revision: 1,
      rulesVersion: evaluation.rules_version,
      startedAt: NOW,
    });
    store.recordOutcome({
      attemptId,
      hostId: "lab-a",
      caseId: CASE_ID,
      revision: 1,
      rulesVersion: evaluation.rules_version,
      reportDocument: report,
      now: NOW,
    });
    const written = flushTriageReports(store, path.join(directory, "reports"), {
      hostId: "lab-a",
      caseId: CASE_ID,
    });
    assert.equal(written.length, 2);
    assert.deepEqual(
      JSON.parse(readFileSync(written[0], "utf8")).verdict,
      "explained"
    );
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("证据不足报告：缺口中的空引用可通过 schema 校验", () => {
  const packages = loadPackages();
  packages.activity.document.events = [];
  packages.maintenance.document.events = [];
  const evaluation = evaluate(packages);
  assert.equal(evaluation.verdict, "insufficient");
  const report = buildTriageReport({
    appRunId: "run-triage-insufficient",
    caseDocument: CASE,
    evaluation,
    packages,
    generatedAt: NOW,
  });
  assert.equal(report.verdict, "insufficient");
  assert.ok(report.gaps.some((gap) => gap.evidence_ref === null));
});

test("登录基线：unavailable / new / candidate / stable", () => {
  const packages = loadPackages();
  const base = { caseDocument: CASE, packages, rules: RULES };
  const unavailable = evaluateTriage(base);
  assert.equal(unavailable.signals.login_baseline.status, "unavailable");

  const entries = [
    { account_ref: "triage-demo", source_ref: "src-a", observed_at: "2026-12-07T10:00:00Z" },
    { account_ref: "triage-demo", source_ref: "src-a", observed_at: "2026-12-08T10:00:00Z" },
    { account_ref: "triage-demo", source_ref: "src-a", observed_at: "2026-12-09T00:30:00Z" },
  ];
  const stable = evaluateTriage({ ...base, loginHistory: { available: true, entries } });
  assert.equal(stable.signals.login_baseline.status, "stable");
  assert.equal(stable.signals.login_baseline.accounts[0].days, 3);

  const candidate = evaluateTriage({
    ...base,
    loginHistory: { available: true, entries: entries.slice(0, 2) },
  });
  assert.equal(candidate.signals.login_baseline.status, "candidate");

  const fresh = evaluateTriage({
    ...base,
    loginHistory: { available: true, entries: [] },
  });
  assert.equal(fresh.signals.login_baseline.status, "new");
});

test("失败后成功：10 分钟内 3 次失败后成功触发放大器", () => {
  const packages = loadPackages();
  const auth = packages.auth.document;
  const failures = ["2026-12-09T01:00:00Z", "2026-12-09T01:00:01Z", "2026-12-09T01:00:02Z"].map(
    (observed, index) => ({
      event_id: `evt-failed-${index}`,
      host_id: "lab-a",
      observed_at: observed,
      source: "journal",
      sources: ["journal"],
      event_type: "ssh_login",
      result: "failure",
      account_ref: "triage-demo",
      session_ref: null,
      audit_session_ref: null,
      source_ref: "src-aaaaaaaa",
      source_scope: "public",
      command_class: null,
      evidence_id: auth.package_id,
    })
  );
  auth.events = [...failures, ...auth.events];
  const result = evaluateTriage({ caseDocument: CASE, packages, rules: RULES });
  assert.equal(result.signals.failed_then_success.detected, true);
  assert.equal(result.signals.failed_then_success.failures, 3);
  assert.equal(result.signals.source_scopes.public, 1);
});

test("编造证据引用不能写入报告", () => {
  const packages = loadPackages();
  const evaluation = evaluate(packages);
  const broken = JSON.parse(JSON.stringify(evaluation));
  broken.evidence_refs[0].pointer = "/events/99";
  assert.throws(
    () =>
      buildTriageReport({
        appRunId: "run-triage-bad",
        caseDocument: CASE,
        evaluation: broken,
        packages,
        generatedAt: NOW,
      }),
    TriageReportError
  );
});

test("模型计划：合法引用通过，伪造引用/越界动作被拒", async () => {
  const packages = loadPackages();
  const evaluation = evaluate(packages);
  const evidenceIds = evidenceIdsOf(packages);
  const allowed = evaluation.allowed_actions;

  const okAdapter = createReplayAdapter([
    {
      plan: {
        action: "summarize",
        reason: "证据已足够",
        evidence_refs: [evidenceIds[0]],
        missing: [],
      },
    },
  ]);
  const ok = await planTriage({
    adapter: okAdapter,
    schema: PLAN_SCHEMA,
    systemPrompt: PROMPT,
    caseDocument: CASE,
    evaluation,
    evidenceIds,
    allowedActions: allowed,
  });
  assert.equal(ok.plan.action, "summarize");
  assert.ok(ok.call.call_id);

  const fabricated = createReplayAdapter([
    {
      plan: {
        action: "summarize",
        reason: "x",
        evidence_refs: ["ev-IR-NOT-EXIST-1-auth"],
        missing: [],
      },
    },
  ]);
  await assert.rejects(
    planTriage({
      adapter: fabricated,
      schema: PLAN_SCHEMA,
      systemPrompt: PROMPT,
      caseDocument: CASE,
      evaluation,
      evidenceIds,
      allowedActions: allowed,
    }),
    (error) => error instanceof ModelError && error.kind === "fabricated_evidence"
  );

  const illegalAction = createReplayAdapter([
    { plan: { action: "read_change", reason: "x", evidence_refs: [], missing: [] } },
  ]);
  await assert.rejects(
    planTriage({
      adapter: illegalAction,
      schema: PLAN_SCHEMA,
      systemPrompt: PROMPT,
      caseDocument: CASE,
      evaluation,
      evidenceIds,
      allowedActions: allowed,
    }),
    (error) => error instanceof ModelError && error.kind === "invalid_output"
  );
});
