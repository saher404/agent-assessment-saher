// 测试辅助：在独立进程里处理一批评估，用于并发与崩溃场景。
import { readFileSync } from "node:fs";

import { Store } from "../../agent/store.mjs";

const [dbPath, evaluationPath, appRunId] = process.argv.slice(2);
const evaluation = JSON.parse(readFileSync(evaluationPath, "utf8"));
const store = new Store(dbPath);
const attemptId = store.createAttempt({ appRunId, trigger: { kind: "test" } });
store.applyEvaluation({ attemptId, evaluation, now: evaluation.snapshot.captured_at });
store.finishAttempt({
  attemptId,
  runStatus: "success",
  snapshotId: evaluation.snapshot.snapshot_id,
  policyVersion: evaluation.snapshot.policy_version,
  rulesVersion: "rules-v1",
});
store.close();
console.log(JSON.stringify({ attemptId }));
