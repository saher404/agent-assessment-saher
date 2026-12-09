// 完整规则：T04 执行器（回放时钟取快照采集时刻）。
import { evaluate as rulesEvaluate } from "../../agent/rules.mjs";

export const name = "full";
export const description = "完整 R01–R04 规则";

export function assess({ snapshot, inventory, rules, store }) {
  return rulesEvaluate({
    snapshot,
    inventory,
    rules,
    now: snapshot.captured_at,
    priorByAsset: store.priorByAsset(),
  });
}
