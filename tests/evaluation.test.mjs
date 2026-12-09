// T08 评测测试：真值一致性、确定性、消融差异与入口行为。
import { test } from "node:test";
import assert from "node:assert/strict";

import { runCli, runEvaluation } from "../evaluation/run.mjs";

function rowOf(result, snapshotId, asset = "demo/console") {
  const row = result.samples.find(
    (item) => item.snapshot_id === snapshotId && item.asset === asset
  );
  assert.ok(row, `找不到样本 ${snapshotId} ${asset}`);
  return row;
}

test("full 在留出组上完全符合人工真值", () => {
  const result = runEvaluation({ split: "holdout", variant: "full" });
  assert.ok(result.metrics.totals > 0);
  assert.equal(result.metrics.verdict_match, result.metrics.totals);
  assert.equal(result.metrics.false_positive, 0);
  assert.equal(result.metrics.false_negative, 0);
  assert.equal(result.metrics.missed_open, 0);
  assert.equal(result.metrics.missed_close, 0);
  assert.equal(result.metrics.error_close, 0);
});

test("确定性：相同输入两次运行结果一致", () => {
  const first = runEvaluation({ split: "holdout", variant: "full" });
  const second = runEvaluation({ split: "holdout", variant: "full" });
  assert.deepEqual(first, second);
});

test("朴素基线：漏报与错误关闭可观察", () => {
  const result = runEvaluation({ split: "all", variant: "basic" });
  assert.ok(result.metrics.false_negative >= 1, "应漏报 IPv6 越界");
  assert.ok(result.metrics.error_close >= 1, "容器消失时应错误关闭");
  assert.ok(result.metrics.missed_close >= 1, "应漏掉真正的关闭");
  const ipv6 = rowOf(result, "lab-a-000101");
  assert.equal(ipv6.verdict, "PASS");
  const gone = rowOf(result, "lab-a-000005");
  assert.equal(gone.lifecycle, "closed");
});

test("去掉地址族/副本覆盖：覆盖不足被误判为合规，但不触发错误关闭", () => {
  const result = runEvaluation({ split: "holdout", variant: "without_coverage" });
  const gap = rowOf(result, "lab-a-000103");
  assert.equal(gap.expected_verdict, "REVIEW");
  assert.equal(gap.verdict, "PASS");
  assert.equal(result.metrics.error_close, 0);
  const gone = rowOf(result, "lab-a-000005");
  assert.equal(gone.lifecycle, "kept", "零副本仍应保留");
});

test("去掉重建保护：实例消失被当作合规并错误关闭", () => {
  const result = runEvaluation({ split: "holdout", variant: "without_rebuild_guard" });
  assert.ok(result.metrics.error_close >= 2, "真实缺证批与重建序列都应被错误关闭");
  const gap = rowOf(result, "lab-a-000103");
  assert.equal(gap.verdict, "REVIEW", "覆盖不足仍应转人工");
});

test("dev 组样本也能被评测且真值齐全", () => {
  const result = runEvaluation({ split: "dev", variant: "full" });
  assert.ok(result.metrics.totals > 0);
  assert.equal(result.metrics.verdict_match, result.metrics.totals);
  assert.equal(result.metrics.error_close, 0);
});

test("未知变体与未知 split 报错", () => {
  assert.throws(() => runEvaluation({ split: "holdout", variant: "nope" }), /未知变体/);
  assert.throws(() => runEvaluation({ split: "nope", variant: "full" }), /未知 split/);
});

test("评测入口：基线可用，host-triage 明确未实现", () => {
  const baseline = runCli(["--split", "holdout", "--variant", "full"]);
  assert.equal(baseline.exitCode, 0);
  assert.equal(baseline.payload[0].variant, "full");

  const triage = runCli(["--workflow", "host-triage", "--split", "holdout", "--variant", "full"]);
  assert.equal(triage.exitCode, 3);
  assert.equal(triage.payload.error_class, "not_implemented");
});
