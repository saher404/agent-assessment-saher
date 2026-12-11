// 受限调查循环（Stage 3）：模型只能在允许动作内选择下一组只读证据。
// 与 IO 分离：规划、取数、重新评估都由调用方注入，便于固定回放与预算测试。
//
// 约束：
// - maxRounds 由规则/任务预算决定，不允许无限补证；
// - 只接受 read_activity/read_maintenance；summarize/human_review 表示停止；
// - 同一证据组不重复取；停止原因写入 trace，便于报告与审计；
// - 任何一步失败都保留已取得的证据，由调用方决定上报或标记不完整。

export const FETCH_ACTIONS = {
  read_activity: "activity",
  read_maintenance: "maintenance",
};

export async function runInvestigation({
  maxRounds,
  packages,
  allowedActionsFor,
  plan,
  fetchGroup,
  evaluate,
  trace = [],
}) {
  if (!Number.isInteger(maxRounds) || maxRounds < 0) {
    throw new Error("maxRounds 必须是非负整数");
  }
  let evaluation = evaluate();
  let lastPlan = null;
  let lastCall = null;
  let supplements = 0;
  let stopReason = "budget";
  const hypotheses = new Map();

  while (supplements < maxRounds) {
    const round = trace.length + 1;
    const allowed = allowedActionsFor(packages);
    const planned = await plan({
      round,
      allowedActions: allowed,
      evaluation,
      evidenceIds: Object.values(packages).map((item) => item.document.package_id),
    });
    for (const hypothesis of planned.plan.hypotheses ?? []) {
      hypotheses.set(hypothesis.statement, {
        statement: hypothesis.statement,
        status: hypothesis.status,
        evidence_refs: hypothesis.evidence_refs ?? [],
        round,
      });
    }
    const entry = {
      round,
      action: planned.plan.action,
      reason: planned.plan.reason ?? null,
      allowed_actions: allowed,
      hypotheses: (planned.plan.hypotheses ?? []).map((item) => item.statement),
    };
    trace.push(entry);
    lastPlan = planned.plan;
    lastCall = planned.call;

    const group = FETCH_ACTIONS[planned.plan.action];
    if (!group) {
      stopReason = planned.plan.action === "human_review" ? "human_review" : "planner_stop";
      break;
    }
    if (packages[group]) {
      stopReason = "already_fetched";
      break;
    }
    const fetched = await fetchGroup(group);
    packages[group] = fetched.package;
    entry.fetched = group;
    supplements += 1;
    evaluation = evaluate();
    stopReason = supplements >= maxRounds ? "budget" : "continue";
  }

  return {
    evaluation,
    lastPlan,
    lastCall,
    supplements,
    trace,
    stopReason,
    hypotheses: [...hypotheses.values()],
  };
}
