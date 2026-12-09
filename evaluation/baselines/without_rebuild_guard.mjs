// 去掉重建保护：目标实例消失（零运行副本）时当作合规，从而错误关闭旧发现。
import { evaluate as rulesEvaluate } from "../../agent/rules.mjs";

export const name = "without_rebuild_guard";
export const description = "目标实例消失即视为合规，其余逻辑不变";

export function assess({ snapshot, inventory, rules, store }) {
  const base = rulesEvaluate({
    snapshot,
    inventory,
    rules,
    now: snapshot.captured_at,
    priorByAsset: store.priorByAsset(),
  });
  const checks = base.checks.map((check) => {
    if (check.verdict !== "REVIEW") return check;
    if (!check.missing.includes("zero_running_replicas")) return check;
    return {
      ...check,
      verdict: "PASS",
      rule_ids: ["R03"],
      missing: [],
      next_action: "none",
      close_eligible: true,
    };
  });
  return { ...base, checks };
}
