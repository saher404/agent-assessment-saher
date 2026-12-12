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
import { buildTriageAnalysisContext, loadTriagePlanSchema, planTriage } from "../agent/triage/model.mjs";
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

function loginSeries(overrides = {}) {
  const packages = loadPackages();
  const auth = packages.auth.document;
  const [success] = auth.events;
  const failures = [0, 1, 2].map(i => ({
    ...success, event_id: `evt-failed-${i}`, observed_at: `2026-12-09T01:00:0${i}Z`,
    session_ref: null, audit_session_ref: null, result: "failure", ...overrides,
  }));
  auth.events = [...failures, success];
  return packages;
}

test("失败后成功：同账户同来源十分钟内三次失败，仅作关联线索", () => {
  const result = evaluate(loginSeries());
  const { failed_then_success: signal, source_profiles: profiles, chain } = result.signals;
  assert.equal(signal.detected, true);
  assert.equal(signal.failures, 3);
  assert.equal(signal.source_ref, profiles[0].source_ref);
  assert.equal(profiles[0].failed, 3);
  assert.equal(profiles[0].successful, 1);
  assert.equal(result.signals.source_scopes.public, 1);
  assert.equal(chain.authentication, "observed");
  assert.equal(chain.privilege_action, "observed");
  assert.equal(result.verdict, "explained");
});

test("失败来源不同、缺标识、跨账户、同时或超窗均不串联", () => {
  for (const change of [{source_ref:"src-different"}, {source_scope:"private"}, {source_ref:null},
    {account_ref:null}, {account_ref:"other"}, {observed_at:"2026-12-09T00:50:04Z"},
    {observed_at:"2026-12-09T01:00:05Z"}]) {
    const { signals } = evaluate(loginSeries(change));
    assert.equal(signals.failed_then_success.detected, false, JSON.stringify(change));
    assert.equal(signals.failed_then_success.failures, 0);
    assert.ok(signals.source_profiles.some(p => p.failed === 3));
  }
});

test("逐操作引用仅指向匹配的登录和授权，冲突与时钟偏差转人工", () => {
  const packages = loadPackages();
  const records = packages.maintenance.document.events;
  const grant = records[0];
  records.unshift({...grant, target:"elsewhere", event_id:"evt-other"});
  const result = evaluate(packages);
  const [trace] = result.signals.chain.actions;
  assert.equal(result.timeline[trace.login].event_type, "ssh_login");
  assert.equal(result.timeline[trace.action].event_type, "privilege_action");
  assert.equal(result.timeline[trace.grant].evidence_ref.pointer, "/events/1");
  assert.equal(trace.status, "covered");
  assert.ok(!result.checks[0].evidence_refs.some(r => r.group === "maintenance" && r.pointer === "/events/0"));
  records.push({...grant, result:"failure", event_id:"evt-denied"});
  const conflict = evaluate(packages);
  assert.equal(conflict.signals.chain.actions[0].status, "conflict");
  assert.equal(conflict.verdict, "insufficient");
  records.pop();
  packages.activity.document.clock.status = "skewed";
  assert.equal(evaluate(packages).verdict, "insufficient");
});

test("不能将特权操作归属到晚于该操作的登录或已关闭的会话", () => {
  for (const at of ["2026-12-09T01:00:01Z", "2026-12-09T01:05:30Z"]) {
    const packages = loadPackages();
    packages.activity.document.events[1].observed_at = at;
    const result = evaluate(packages);
    assert.equal(result.verdict, "insufficient");
    assert.equal(result.signals.chain.actions[0].status, "unlinked");
  }
});

test("独立排查：无模型也能复核四环节、来源与逐项依据，明细放到最后", () => {
  const packages = loginSeries();
  const report = buildTriageReport({appRunId:"test-depth", caseDocument:CASE, packages,
    evaluation:evaluate(packages), generatedAt:NOW, independent:true});
  const md = renderTriageMarkdown(report);
  for (const key of ["主机调查结论", "证据链核对", "登录来源", "操作与授权核对", "同一来源", "不代表", "时间线", "证据引用", "北京时间", "09:00:05"]) assert.ok(md.includes(key),key);
  assert.ok(md.indexOf("## 下一步") < md.indexOf("## 完整时间线"));
  assert.match(md, /#1 .*维护授权/);
  assert.doesNotMatch(md, /T01:00:05Z/);
  assert.ok(md.includes(report.signals.failed_then_success.source_ref));
  assert.ok(md.includes("/events/3"));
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


test("大量失败登录压缩展示，模型仍能看到关联登录、动作、授权与完整统计", () => {
  const packages = loginSeries();
  const events = packages.auth.document.events;
  for (let i = 0; i < 100; i++) events.unshift({...events[0],event_id:`fail-${i}`,source_ref:`src-${i}`});
  const evaluation = evaluate(packages);
  const context = buildTriageAnalysisContext({caseDocument:CASE,evaluation,evidenceIds:evidenceIdsOf(packages)});
  assert.equal(context.inventory.total, evaluation.timeline.length);
  assert.equal(context.inventory.omitted_failures + context.timeline.length, context.inventory.total);
  assert.ok(context.inventory.omitted_failures > 0);
  assert.equal(context.logins.failed_count, 103);
  assert.equal(context.inventory.source_groups, 101);
  for (const type of ["ssh_login", "privilege_action", "maintenance_authorization"]) {
    assert.ok(context.timeline.some(e => e.event_type === type && e.result === "success" && e.evidence_ref.includes("#/events/")));
  }
  assert.equal(context.timeline.find(e => e.index === context.signals.chain.actions[0].action).event_type, "privilege_action");
  assert.equal(evaluation.timeline.length,108);
});


test("维护证据缺失不能凭空升为疑似异常；时间线与证据指针逐条对应", () => {
  const packages = loadPackages();
  packages.maintenance.document.coverage_detail.status = "partial";
  for (const events of [packages.maintenance.document.events, []]) {
    packages.maintenance.document.events = events;
    const evaluation = evaluate(packages);
    assert.equal(evaluation.verdict, "insufficient");
    const report = buildTriageReport({appRunId:"partial",caseDocument:CASE,packages,evaluation,generatedAt:NOW,independent:true});
    const markdown = renderTriageMarkdown(report);
    assert.match(markdown, /缺少授权记录不代表操作未经批准/);
    assert.match(markdown, /主机调查结论/);
    for (const [i, event] of report.timeline.entries()) {
      assert.ok(markdown.split("\n").some(line => line.startsWith(`- #${i+1} `) && line.includes(event.evidence_ref.pointer)));
    }
  }
});

test("旧报告没有证据链时不编造零记录，模型输出不得插入伪造章节", () => {
  const packages = loadPackages();
  const report = buildTriageReport({appRunId:"legacy",caseDocument:CASE,packages,evaluation:evaluate(packages),generatedAt:NOW,independent:true});
  delete report.signals.source_profiles;
  delete report.signals.chain;
  assert.doesNotMatch(renderTriageMarkdown(report), /证据链核对/);
  report.model_analysis = {
    summary:"样本文本\n## 错误的主机调查结论", conclusion_statement:"请人工复核。", proposed_verdict:"explained",confidence:"medium",
    priority:"P1", session_attribution:[], hypotheses:[], impact_assessment:{level:"none",scope:"本案",rationale:"样本"},
    verdict_alignment:{agrees:true,comment:""},limitations:[], recommended_actions:[{action:"操作需批准",priority:"P0",rationale:"样本",approval_required:true,evidence_refs:["ev-1"]}],
  };
  const md = renderTriageMarkdown(report);
  assert.doesNotMatch(md, /^## 错误的主机调查结论/m);
  assert.match(md,/须人工批准/);
});
