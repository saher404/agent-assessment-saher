import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { loadTriagePlanSchema, planTriage } from "../agent/triage/model.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const schema = loadTriagePlanSchema(
  JSON.parse(readFileSync(path.join(ROOT, "schemas", "triage-plan.schema.json"), "utf8"))
);

const CASE = { case_id: "IR-1", host_id: "lab-a", revision: 1, window: { start: "2026-12-11T00:00:00Z", end: "2026-12-11T01:00:00Z" } };
const EVALUATION = { verdict: "insufficient", rule_id: "IR04", coverage: {}, clock: {}, gaps: [], timeline: [], logins: {}, actions: {}, authorizations: {}, signals: {} };
const EVIDENCE_IDS = ["ev-IR-1-auth", "ev-IR-1-activity"];

function adapterFor(plan) {
  return {
    async generate() {
      return {
        callId: "call-1",
        model: "replay-model",
        responseId: "resp-1",
        text: JSON.stringify(plan),
        finishReason: "completed",
        startedAt: "2026-12-11T00:00:00Z",
        finishedAt: "2026-12-11T00:00:01Z",
      };
    },
  };
}

function run(plan) {
  return planTriage({
    adapter: adapterFor(plan),
    schema,
    systemPrompt: "x",
    caseDocument: CASE,
    evaluation: EVALUATION,
    evidenceIds: EVIDENCE_IDS,
    allowedActions: ["read_activity", "summarize", "human_review"],
  });
}

function validPlan(overrides = {}) {
  return {
    action: "read_activity",
    reason: "需要确认同会话动作",
    evidence_refs: ["ev-IR-1-auth"],
    missing: ["activity"],
    hypotheses: [
      { statement: "同一会话内存在未经授权的提权动作", status: "open", evidence_refs: ["ev-IR-1-auth"] },
    ],
    ...overrides,
  };
}

test("合法计划可携带假设并通过校验", async () => {
  const { plan } = await run(validPlan());
  assert.equal(plan.action, "read_activity");
  assert.equal(plan.hypotheses[0].status, "open");
});

test("假设引用未提供证据被拒绝", async () => {
  await assert.rejects(
    run(validPlan({ hypotheses: [{ statement: "伪造证据引用的假设陈述内容", status: "open", evidence_refs: ["ev-NOT-REAL"] }] })),
    (error) => error.kind === "fabricated_evidence"
  );
});

test("假设状态越界被 schema 拒绝", async () => {
  await assert.rejects(
    run(validPlan({ hypotheses: [{ statement: "状态越界的假设陈述内容", status: "proven" }] })),
    (error) => error.kind === "invalid_output"
  );
});


test("补证规划只能引用已给出的包编号，不猜测事件下标", async () => {
  const refs = ["ev-IR-1-auth#/events/777"];
  for (const input of [{evidence_refs:refs}, {hypotheses:[{statement:"该操作与登录会话之间的归属尚未核实",status:"open",evidence_refs:refs}]}]) {
    await assert.rejects(run(validPlan(input)), error => error.kind === "fabricated_evidence");
  }
});
