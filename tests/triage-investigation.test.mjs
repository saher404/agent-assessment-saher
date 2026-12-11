import assert from "node:assert/strict";
import test from "node:test";

import { runInvestigation } from "../agent/triage/investigation.mjs";

function harness(actions, { maxRounds = 2, initial = { auth: { document: { package_id: "ev-auth" } } } } = {}) {
  const packages = { ...initial };
  const calls = { plan: [], fetch: [], evaluate: 0 };
  const queue = [...actions];
  const plan = async (input) => {
    calls.plan.push(input);
    const action = queue.length > 0 ? queue.shift() : "summarize";
    return { plan: { action, reason: `round-${input.round}` }, call: { call_id: `call-${input.round}` } };
  };
  const fetchGroup = async (group) => {
    calls.fetch.push(group);
    return { package: { document: { package_id: `ev-${group}` } }, call: { call_id: `rpc-${group}` } };
  };
  const evaluate = () => {
    calls.evaluate += 1;
    return { verdict: "insufficient", fetched: Object.keys(packages) };
  };
  const allowedActionsFor = (current) => {
    const allowed = ["summarize", "human_review"];
    if (!current.activity) allowed.push("read_activity");
    if (!current.maintenance) allowed.push("read_maintenance");
    return allowed;
  };
  return { packages, calls, plan, fetchGroup, evaluate, allowedActionsFor, maxRounds };
}

test("按模型选择取证据并在 summarize 停止", async () => {
  const h = harness(["read_activity", "summarize"], { maxRounds: 3 });
  const result = await runInvestigation({
    maxRounds: h.maxRounds,
    packages: h.packages,
    allowedActionsFor: h.allowedActionsFor,
    plan: h.plan,
    fetchGroup: h.fetchGroup,
    evaluate: h.evaluate,
  });
  assert.deepEqual(h.calls.fetch, ["activity"]);
  assert.equal(result.supplements, 1);
  assert.equal(result.stopReason, "planner_stop");
  assert.equal(result.trace.length, 2);
  assert.equal(result.trace[0].fetched, "activity");
  assert.equal(result.trace[1].action, "summarize");
  assert.equal(h.calls.evaluate, 2, "初始一次 + 每次取数后一次");
});

test("预算耗尽后不再规划", async () => {
  const h = harness(["read_activity", "read_maintenance"], { maxRounds: 1 });
  const result = await runInvestigation({
    maxRounds: h.maxRounds,
    packages: h.packages,
    allowedActionsFor: h.allowedActionsFor,
    plan: h.plan,
    fetchGroup: h.fetchGroup,
    evaluate: h.evaluate,
  });
  assert.equal(h.calls.plan.length, 1);
  assert.equal(result.supplements, 1);
  assert.equal(result.stopReason, "budget");
});

test("不接受允许清单外的动作，也不执行取数", async () => {
  const h = harness(["read_activity"], { maxRounds: 2 });
  const plan = async (input) => {
    h.calls.plan.push(input);
    return { plan: { action: "run_shell", reason: "越权" }, call: { call_id: "c" } };
  };
  const result = await runInvestigation({
    maxRounds: h.maxRounds,
    packages: h.packages,
    allowedActionsFor: h.allowedActionsFor,
    plan,
    fetchGroup: h.fetchGroup,
    evaluate: h.evaluate,
  });
  assert.deepEqual(h.calls.fetch, []);
  assert.equal(result.stopReason, "planner_stop");
});

test("重复取同一组证据被拒绝", async () => {
  const h = harness(["read_activity"], { maxRounds: 2 });
  const result = await runInvestigation({
    maxRounds: h.maxRounds,
    packages: h.packages,
    allowedActionsFor: h.allowedActionsFor,
    plan: h.plan,
    fetchGroup: h.fetchGroup,
    evaluate: h.evaluate,
  });
  assert.equal(result.supplements, 1);
  // 第二次规划仍选 read_activity 时停止，且不重复取数
  const again = harness(["read_activity", "read_activity"]);
  const second = await runInvestigation({
    maxRounds: again.maxRounds,
    packages: again.packages,
    allowedActionsFor: again.allowedActionsFor,
    plan: again.plan,
    fetchGroup: again.fetchGroup,
    evaluate: again.evaluate,
  });
  assert.deepEqual(again.calls.fetch, ["activity"]);
  assert.equal(second.stopReason, "already_fetched");
});

test("human_review 直接停止，不再补证", async () => {
  const h = harness(["human_review"]);
  const result = await runInvestigation({
    maxRounds: h.maxRounds,
    packages: h.packages,
    allowedActionsFor: h.allowedActionsFor,
    plan: h.plan,
    fetchGroup: h.fetchGroup,
    evaluate: h.evaluate,
  });
  assert.equal(result.stopReason, "human_review");
  assert.deepEqual(h.calls.fetch, []);
});

test("取数失败向上抛出且保留已有证据", async () => {
  const h = harness(["read_activity"]);
  const failingFetch = async () => {
    throw new Error("gateway down");
  };
  await assert.rejects(
    runInvestigation({
      maxRounds: h.maxRounds,
      packages: h.packages,
      allowedActionsFor: h.allowedActionsFor,
      plan: h.plan,
      fetchGroup: failingFetch,
      evaluate: h.evaluate,
    }),
    /gateway down/
  );
  assert.deepEqual(Object.keys(h.packages), ["auth"]);
});

test("maxRounds 非法时立即失败", async () => {
  const h = harness([]);
  await assert.rejects(
    runInvestigation({
      maxRounds: -1,
      packages: h.packages,
      allowedActionsFor: h.allowedActionsFor,
      plan: h.plan,
      fetchGroup: h.fetchGroup,
      evaluate: h.evaluate,
    }),
    /maxRounds/
  );
});

test("跨轮假设按陈述合并，保留最新状态", async () => {
  const packages = { auth: { document: { package_id: "ev-auth" } } };
  const plans = [
    { action: "read_activity", reason: "r1", hypotheses: [{ statement: "存在未授权提权", status: "open", evidence_refs: ["ev-auth"] }] },
    { action: "summarize", reason: "r2", hypotheses: [{ statement: "存在未授权提权", status: "refuted", evidence_refs: ["ev-auth", "ev-activity"] }] },
  ];
  const result = await runInvestigation({
    maxRounds: 3,
    packages,
    allowedActionsFor: (current) => {
      const allowed = ["summarize", "human_review"];
      if (!current.activity) allowed.push("read_activity");
      return allowed;
    },
    plan: async (input) => ({ plan: plans[input.round - 1], call: { call_id: `c${input.round}` } }),
    fetchGroup: async () => ({ package: { document: { package_id: "ev-activity" } } }),
    evaluate: () => ({ verdict: "insufficient" }),
  });
  assert.equal(result.hypotheses.length, 1);
  assert.equal(result.hypotheses[0].status, "refuted");
  assert.equal(result.trace[0].hypotheses[0], "存在未授权提权");
});
