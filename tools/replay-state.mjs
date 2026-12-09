#!/usr/bin/env node
// 用真实快照按序驱动规则 + 状态机 + 报告，验证开单/保留/关闭与报告重建。
// 用法：node tools/replay-state.mjs --snapshots <dir> --db <path> --reports <dir> [--workflow baseline]
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { evaluate, loadInventory, loadRules } from "../agent/rules.mjs";
import { Store } from "../agent/store.mjs";
import { flushReports } from "../agent/report.mjs";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const inventory = loadInventory(path.join(root, "knowledge", "assets.yml"));
const rules = loadRules(path.join(root, "knowledge", "rules.yml"));

const args = process.argv.slice(2);
const option = (name, fallback = null) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
};
const snapshotDir = option("--snapshots");
const dbPath = option("--db");
const reportDir = option("--reports");
if (!snapshotDir || !dbPath || !reportDir) {
  console.error("用法: node tools/replay-state.mjs --snapshots <dir> --db <path> --reports <dir>");
  process.exit(2);
}

const files = readdirSync(snapshotDir)
  .filter((name) => name.endsWith(".json"))
  .sort();
const store = new Store(dbPath);
const summary = [];

for (const name of files) {
  const snapshot = JSON.parse(readFileSync(path.join(snapshotDir, name), "utf8"));
  const evaluation = evaluate({
    snapshot,
    inventory,
    rules,
    now: snapshot.captured_at,
    priorByAsset: store.priorByAsset(),
  });
  const appRunId = `replay-${snapshot.snapshot_id}`;
  const attemptId = store.createAttempt({ appRunId, trigger: { kind: "replay", snapshot: snapshot.snapshot_id } });
  const results = store.applyEvaluation({
    attemptId,
    evaluation: {
      snapshot: {
        snapshot_id: snapshot.snapshot_id,
        seq: snapshot.seq,
        policy_version: snapshot.policy_version,
        host_id: snapshot.host_id,
        captured_at: snapshot.captured_at,
      },
      checks: evaluation.checks,
    },
    now: snapshot.captured_at,
  });
  store.finishAttempt({
    attemptId,
    runStatus: "success",
    snapshotId: snapshot.snapshot_id,
    policyVersion: snapshot.policy_version,
    rulesVersion: evaluation.rules_version,
    finishedAt: snapshot.captured_at,
  });
  summary.push({
    snapshot_id: snapshot.snapshot_id,
    checks: evaluation.checks.map((check) => ({
      asset_key: check.asset_key,
      verdict: check.verdict,
      close_eligible: check.close_eligible,
      transition: results.find((item) => item.asset_key === check.asset_key)?.transition ?? "none",
    })),
    open_findings: store.countOpenFindings(),
  });
}

const reports = flushReports(store, reportDir);
const findings = store.listFindings().map((finding) => ({
  asset_key: finding.asset_key,
  status: finding.status,
  cycle: finding.cycle,
  opened: finding.opened_snapshot_id,
  closed: finding.closed_snapshot_id,
}));
store.close();

console.log(JSON.stringify({ snapshots: summary, findings, reports }, null, 2));
