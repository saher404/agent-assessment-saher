// IR-T3 状态机：按案件修订/规则版本去重、游标单调、人工确认与重开、旧版晚到。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { TriageStore } from "../agent/triage/store.mjs";
import { evaluateTriage, loadTriageRules } from "../agent/triage/rules.mjs";
import { buildTriageReport, flushTriageReports } from "../agent/triage/report.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SAMPLE = path.join(ROOT, "samples", "triage");
const CASE_ID = "IR-LAB-AUTH-0001";
const HOST = "lab-a";
const RULES_VERSION = "triage-rules-v1";
const RULES = loadTriageRules(path.join(ROOT, "knowledge", "triage-rules.yml"));
const CASE = JSON.parse(readFileSync(path.join(SAMPLE, "cases", HOST, CASE_ID, "case.json"), "utf8"));

function withStore(fn) {
  const directory = mkdtempSync(path.join(tmpdir(), "triage-state-"));
  const store = new TriageStore(path.join(directory, "state.db"));
  try {
    return fn(store, directory);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

function fakeReport(revision, verdict = "suspected") {
  return {
    report_id: `tr-${CASE_ID}-${revision}-${RULES_VERSION}`,
    verdict,
  };
}

function record(store, { revision, publishSeq, verdict = "suspected" }) {
  const { attemptId } = store.beginAttempt({
    appRunId: `run-${revision}`,
    hostId: HOST,
    caseId: CASE_ID,
    revision,
    rulesVersion: RULES_VERSION,
    startedAt: "2026-12-09T18:00:00Z",
  });
  return store.recordOutcome({
    attemptId,
    hostId: HOST,
    caseId: CASE_ID,
    revision,
    rulesVersion: RULES_VERSION,
    reportDocument: fakeReport(revision, verdict),
    publishSeq,
    now: "2026-12-09T18:00:00Z",
  });
}

test("重复页/重试收敛：同一修订只写一份报告，游标只前进一步", () => {
  withStore((store) => {
    const first = store.beginAttempt({
      appRunId: "run-1",
      hostId: HOST,
      caseId: CASE_ID,
      revision: 1,
      rulesVersion: RULES_VERSION,
      startedAt: "2026-12-09T18:00:00Z",
    });
    assert.equal(first.existing, false);
    store.recordFailure({
      attemptId: first.attemptId,
      errorClass: "unavailable",
      message: "网关超时",
      now: "2026-12-09T18:00:01Z",
    });
    const retry = store.beginAttempt({
      appRunId: "run-2",
      hostId: HOST,
      caseId: CASE_ID,
      revision: 1,
      rulesVersion: RULES_VERSION,
      startedAt: "2026-12-09T18:00:02Z",
    });
    assert.equal(retry.existing, true);
    assert.equal(retry.attemptId, first.attemptId);

    const outcome = store.recordOutcome({
      attemptId: retry.attemptId,
      hostId: HOST,
      caseId: CASE_ID,
      revision: 1,
      rulesVersion: RULES_VERSION,
      reportDocument: fakeReport(1),
      publishSeq: 1,
      now: "2026-12-09T18:00:03Z",
    });
    assert.equal(outcome.duplicate, false);
    const duplicate = store.recordOutcome({
      attemptId: retry.attemptId,
      hostId: HOST,
      caseId: CASE_ID,
      revision: 1,
      rulesVersion: RULES_VERSION,
      reportDocument: fakeReport(1),
      publishSeq: 2,
      now: "2026-12-09T18:00:04Z",
    });
    assert.equal(duplicate.duplicate, true);
    assert.equal(store.listReports({ hostId: HOST, caseId: CASE_ID }).length, 1);
    assert.equal(store.getCursor(HOST).last_publish_seq, 1);
    assert.equal(store.getAttempt(retry.attemptId).run_status, "success");
  });
});

test("旧版晚到：报告保留但不改写最新状态与游标", () => {
  withStore((store) => {
    record(store, { revision: 3, publishSeq: 3, verdict: "explained" });
    record(store, { revision: 2, publishSeq: 2, verdict: "suspected" });
    const state = store.getCaseState({ hostId: HOST, caseId: CASE_ID });
    assert.equal(state.latest_revision, 3);
    assert.equal(state.latest_verdict, "explained");
    assert.equal(store.getCursor(HOST).last_publish_seq, 3);
    assert.equal(store.listReports({ hostId: HOST, caseId: CASE_ID }).length, 2);
  });
});

test("人工确认关闭与重开：留存操作者、所据版本和原因", () => {
  withStore((store) => {
    record(store, { revision: 1, publishSeq: 1, verdict: "suspected" });
    const closed = store.recordManualAction({
      hostId: HOST,
      caseId: CASE_ID,
      action: "confirm",
      operatorRef: "oncall-a",
      reason: "已与操作者核实",
      basedOnRevision: 1,
      now: "2026-12-09T18:10:00Z",
    });
    assert.equal(closed.status, "closed");

    const reopened = store.recordManualAction({
      hostId: HOST,
      caseId: CASE_ID,
      action: "reopen",
      operatorRef: "oncall-b",
      reason: "新材料显示授权不完整",
      basedOnRevision: 1,
      now: "2026-12-09T18:20:00Z",
    });
    assert.equal(reopened.status, "open");
    assert.equal(reopened.reopen_reason, "新材料显示授权不完整");

    const actions = store.listManualActions({ hostId: HOST, caseId: CASE_ID });
    assert.equal(actions.length, 2);
    assert.deepEqual(
      actions.map((item) => [item.action, item.from_status, item.to_status, item.operator_ref]),
      [
        ["confirm", "open", "closed", "oncall-a"],
        ["reopen", "closed", "open", "oncall-b"],
      ]
    );
  });
});

test("人工关闭后收到新材料：自动重开并保留新旧报告", () => {
  withStore((store) => {
    record(store, { revision: 1, publishSeq: 1, verdict: "explained" });
    store.recordManualAction({
      hostId: HOST,
      caseId: CASE_ID,
      action: "confirm",
      operatorRef: "oncall-a",
      reason: "解释充分",
      basedOnRevision: 1,
    });
    record(store, { revision: 2, publishSeq: 2, verdict: "suspected" });
    const state = store.getCaseState({ hostId: HOST, caseId: CASE_ID });
    assert.equal(state.status, "open");
    assert.equal(state.reopen_reason, "new_material");
    assert.equal(state.latest_revision, 2);
    assert.equal(store.listReports({ hostId: HOST, caseId: CASE_ID }).length, 2);
    assert.equal(store.getLatestReport({ hostId: HOST, caseId: CASE_ID }).revision, 2);
  });
});

test("游标单调：迟到的小发布序号不回退", () => {
  withStore((store) => {
    record(store, { revision: 1, publishSeq: 1 });
    record(store, { revision: 2, publishSeq: 5 });
    record(store, { revision: 3, publishSeq: 3 });
    assert.equal(store.getCursor(HOST).last_publish_seq, 5);
    assert.equal(store.getCaseState({ hostId: HOST, caseId: CASE_ID }).latest_revision, 3);
  });
});

test("真实规则报告落库与文件生成", () => {
  withStore((store, directory) => {
    const packages = {};
    for (const group of ["auth", "activity", "maintenance"]) {
      const raw = readFileSync(
        path.join(SAMPLE, "evidence", HOST, CASE_ID, "1", `${group}.json`)
      );
      packages[group] = {
        document: JSON.parse(raw.toString("utf8")),
        sha256: createHash("sha256").update(raw).digest("hex"),
      };
    }
    const evaluation = evaluateTriage({ caseDocument: CASE, packages, rules: RULES });
    const report = buildTriageReport({
      appRunId: "run-real",
      caseDocument: CASE,
      evaluation,
      packages,
      generatedAt: "2026-12-09T18:00:00Z",
    });
    const { attemptId } = store.beginAttempt({
      appRunId: "run-real",
      hostId: HOST,
      caseId: CASE_ID,
      revision: 1,
      rulesVersion: RULES_VERSION,
    });
    store.recordOutcome({
      attemptId,
      hostId: HOST,
      caseId: CASE_ID,
      revision: 1,
      rulesVersion: RULES_VERSION,
      reportDocument: report,
      publishSeq: 1,
    });
    const stored = store.getReport({
      hostId: HOST,
      caseId: CASE_ID,
      revision: 1,
      rulesVersion: RULES_VERSION,
    });
    assert.equal(stored.report.verdict, "explained");
    assert.equal(stored.verdict, "explained");

    const written = flushTriageReports(store, path.join(directory, "reports"), {
      hostId: HOST,
      caseId: CASE_ID,
    });
    assert.equal(written.length, 2);
    assert.ok(readFileSync(written[0], "utf8").includes(`"report_id": "tr-${CASE_ID}-1-${RULES_VERSION}"`));
  });
});


test("stale revision confirmation is rejected", () => {
  withStore((store) => {
    record(store, { revision: 1, publishSeq: 1, verdict: "explained" });
    record(store, { revision: 2, publishSeq: 2, verdict: "suspected" });
    assert.throws(() => store.recordManualAction({
      hostId: HOST, caseId: CASE_ID, action: "confirm",
      operatorRef: "oncall-a", reason: "reviewed old revision", basedOnRevision: 1,
    }), /revision/i);
    assert.equal(store.getCaseState({ hostId: HOST, caseId: CASE_ID }).status, "open");
    assert.equal(store.listManualActions({ hostId: HOST, caseId: CASE_ID }).length, 0);
  });
});


test("manual revision guard rejects invalid and future revisions without mutations", () => {
  withStore((store) => {
    record(store, { revision: 2, publishSeq: 2, verdict: "suspected" });
    for (const action of ["confirm", "reopen"]) {
      for (const basedOnRevision of [undefined, null, 0, -1, 1.5, "2", NaN, Infinity, 1, 3]) {
        assert.throws(() => store.recordManualAction({
          hostId: HOST, caseId: CASE_ID, action, operatorRef: "oncall-a",
          reason: "revision validation", basedOnRevision,
        }), /revision/i);
        assert.equal(store.getCaseState({ hostId: HOST, caseId: CASE_ID }).status, "open");
        assert.equal(store.listManualActions({ hostId: HOST, caseId: CASE_ID }).length, 0);
      }
    }
    const closed = store.recordManualAction({
      hostId: HOST, caseId: CASE_ID, action: "confirm", operatorRef: "oncall-a",
      reason: "reviewed current revision", basedOnRevision: 2,
    });
    assert.equal(closed.status, "closed");
    assert.equal(store.listManualActions({ hostId: HOST, caseId: CASE_ID }).length, 1);
  });
});
