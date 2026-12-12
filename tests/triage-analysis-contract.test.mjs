import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { analyzeTriage, loadTriageAnalysisSchema } from "../agent/triage/model.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const schema = loadTriageAnalysisSchema(
  JSON.parse(readFileSync(path.join(ROOT, "schemas", "triage-analysis.schema.json"), "utf8"))
);

const CONTEXT = { evidence_ids: ["ev-IR-1-auth", "ev-IR-1-activity"], code_verdict: "insufficient" };

function baseAnalysis(overrides = {}) {
  return {
    summary: "模型研判：基于时间线与覆盖事实，当前证据不足以确认失陷，建议补充授权材料。",
    conclusion_statement: "当前证据不足以确认主机被入侵，缺少同会话已完成动作与独立授权材料。",
    proposed_verdict: "insufficient",
    priority: "P2",
    confidence: "medium",
    session_attribution: [],
    hypotheses: [
      {
        hypothesis: "unknown",
        confidence: "low",
        supporting_facts: ["仅有一次登录记录"],
        contradicting_facts: [],
      },
    ],
    impact_assessment: { level: "none", scope: "本案窗口", rationale: "没有已完成的影响动作。" },
    gaps: [{ area: "活动证据", why_it_matters: "无法关联登录与动作。" }],
    recommended_actions: [],
    verdict_alignment: { agrees: true, comment: "" },
    limitations: ["仅覆盖案件窗口"],
    ...overrides,
  };
}

function adapterFor(analysis) {
  return {
    async generate() {
      return {
        callId: "call-1",
        model: "replay-model",
        responseId: "resp-1",
        text: JSON.stringify(analysis),
        finishReason: "completed",
        startedAt: "2026-12-11T00:00:00Z",
        finishedAt: "2026-12-11T00:00:01Z",
      };
    },
  };
}

async function run(analysis) {
  return analyzeTriage({ adapter: adapterFor(analysis), schema, systemPrompt: "x", context: CONTEXT });
}

test("合法研判：结论陈述与处置建议通过", async () => {
  const { analysis } = await run(
    baseAnalysis({
      recommended_actions: [
        {
          action: "向工单负责人核对本次登录与动作是否在授权范围内",
          priority: "P1",
          rationale: "授权材料缺失，需要人工确认。",
          approval_required: false,
          evidence_refs: ["ev-IR-1-auth"],
        },
      ],
    })
  );
  assert.equal(analysis.proposed_verdict, "insufficient");
  assert.equal(analysis.recommended_actions.length, 1);
});

test("高风险处置缺少 approval_required 被拒绝", async () => {
  await assert.rejects(
    run(
      baseAnalysis({
        recommended_actions: [
          {
            action: "隔离该主机并封禁相关账户",
            priority: "P0",
            rationale: "存在疑似入侵迹象。",
            approval_required: false,
            evidence_refs: ["ev-IR-1-auth"],
          },
        ],
      })
    ),
    (error) => error.kind === "invalid_output" && /人工批准/.test(error.message)
  );
});

test("高风险处置声明人工批准后通过", async () => {
  const { analysis } = await run(
    baseAnalysis({
      recommended_actions: [
        {
          action: "评估隔离该主机（需负责人批准后执行）",
          priority: "P0",
          rationale: "疑似入侵但证据尚不充分。",
          approval_required: true,
          evidence_refs: ["ev-IR-1-auth"],
        },
      ],
    })
  );
  assert.equal(analysis.recommended_actions[0].approval_required, true);
});

test("处置建议引用未提供证据被拒绝", async () => {
  await assert.rejects(
    run(
      baseAnalysis({
        recommended_actions: [
          {
            action: "核对授权记录",
            priority: "P1",
            rationale: "需要独立材料。",
            approval_required: false,
            evidence_refs: ["ev-IR-NOT-PROVIDED"],
          },
        ],
      })
    ),
    (error) => error.kind === "fabricated_evidence"
  );
});

test("缺少结论陈述被 schema 拒绝", async () => {
  const analysis = baseAnalysis();
  delete analysis.conclusion_statement;
  await assert.rejects(run(analysis), (error) => error.kind === "invalid_output");
});


test("同包不存在的事件不能被引用，允许实际展示的事件与包级引用", async () => {
  const context = {...CONTEXT, timeline:[{evidence_ref:"ev-IR-1-auth#/events/2"}]};
  const attempt = ref => analyzeTriage({context, schema, systemPrompt:"x", adapter:adapterFor(baseAnalysis({
    recommended_actions:[{action:"核对登录会话与维护工单的时间",priority:"P1",rationale:"当前材料需要人工确认。",approval_required:false,evidence_refs:[ref]}],
  }))});
  await attempt("ev-IR-1-auth#/events/2");
  await attempt("ev-IR-1-activity");
  for (const ref of ["ev-IR-1-auth#/events/20", "ev-IR-1-activity#/events/2", "ev-IR-1-auth#abc"]) {
    await assert.rejects(attempt(ref), error => error.kind === "fabricated_evidence");
  }
});
