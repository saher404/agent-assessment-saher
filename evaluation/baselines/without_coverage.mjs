// 去掉地址族/副本覆盖检查：把"覆盖不足"退化为合规（保留时效、网络、身份检查）。
import { evaluate as rulesEvaluate } from "../../agent/rules.mjs";

export const name = "without_coverage";
export const description = "把覆盖不足当作合规，其余逻辑不变";

const COVERAGE_PREFIXES = ["ipv4:", "ipv6:", "replicas:"];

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
    const coverage = check.missing.filter((item) =>
      COVERAGE_PREFIXES.some((prefix) => item.startsWith(prefix))
    );
    const others = check.missing.filter(
      (item) => !COVERAGE_PREFIXES.some((prefix) => item.startsWith(prefix))
    );
    if (coverage.length === 0 || others.length > 0) return check;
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
