#!/usr/bin/env node
// T08 评测入口：固定数据/时钟/策略，比较朴素基线、完整规则与两个单规则移除。
// 用法：
//   node evaluation/run.mjs --split holdout --variant full
//   node evaluation/run.mjs --split holdout --variant all
//   node evaluation/run.mjs --split all --variant all --out evaluation/out/latest.json
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Store } from "../agent/store.mjs";
import { loadInventory, loadRules } from "../agent/rules.mjs";
import * as full from "./baselines/full.mjs";
import * as basic from "./baselines/basic.mjs";
import * as withoutCoverage from "./baselines/without_coverage.mjs";
import * as withoutRebuildGuard from "./baselines/without_rebuild_guard.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const VARIANTS = {
  full,
  basic,
  without_coverage: withoutCoverage,
  without_rebuild_guard: withoutRebuildGuard,
};
const SPLITS = JSON.parse(readFileSync(path.join(ROOT, "evaluation", "splits.json"), "utf8"));
const TRUTH = JSON.parse(readFileSync(path.join(ROOT, "evaluation", "truth.json"), "utf8"));
const INVENTORY = loadInventory(path.join(ROOT, "knowledge", "assets.yml"));
const RULES = loadRules(path.join(ROOT, "knowledge", "rules.yml"));

function computeMetrics(samples) {
  const metrics = {
    totals: samples.length,
    verdict_match: 0,
    false_positive: 0,
    false_negative: 0,
    review: 0,
    missed_open: 0,
    missed_close: 0,
    error_close: 0,
    denominators: {
      expected_pass: 0,
      expected_violation: 0,
      expected_review: 0,
      expected_open: 0,
      expected_kept: 0,
      expected_closed: 0,
    },
    notes: [],
  };
  for (const row of samples) {
    if (row.verdict === row.expected_verdict) metrics.verdict_match += 1;
    if (row.expected_verdict === "PASS") metrics.denominators.expected_pass += 1;
    if (row.expected_verdict === "VIOLATION") metrics.denominators.expected_violation += 1;
    if (row.expected_verdict === "REVIEW") metrics.denominators.expected_review += 1;
    if (row.expected_verdict === "PASS" && row.verdict === "VIOLATION") metrics.false_positive += 1;
    if (row.expected_verdict === "VIOLATION" && row.verdict !== "VIOLATION") metrics.false_negative += 1;
    if (row.verdict === "REVIEW") metrics.review += 1;
    if (row.expected_lifecycle === "opened") metrics.denominators.expected_open += 1;
    if (row.expected_lifecycle === "kept") metrics.denominators.expected_kept += 1;
    if (row.expected_lifecycle === "closed") metrics.denominators.expected_closed += 1;
    if (row.expected_lifecycle === "opened" && row.lifecycle !== "opened") metrics.missed_open += 1;
    if (row.expected_lifecycle === "closed" && row.lifecycle !== "closed") metrics.missed_close += 1;
    if (row.expected_lifecycle !== "closed" && row.lifecycle === "closed") metrics.error_close += 1;
  }
  if (metrics.totals === 0) metrics.notes.push("无适用样本");
  for (const [key, value] of Object.entries(metrics.denominators)) {
    if (value === 0) metrics.notes.push(`${key}: 无适用样本`);
  }
  return metrics;
}

export function runEvaluation({ split = "holdout", variant = "full" } = {}) {
  if (!VARIANTS[variant]) throw new Error(`未知变体: ${variant}`);
  if (!["dev", "holdout", "all"].includes(split)) throw new Error(`未知 split: ${split}`);
  const groups = split === "all" ? ["dev", "holdout"] : [split];
  const samples = [];
  const sequences = [];
  for (const group of groups) {
    for (const sequence of SPLITS.groups[group]) {
      const directory = path.join(ROOT, sequence.path);
      const files = readdirSync(directory)
        .filter((name) => name.endsWith(".json"))
        .sort();
      const store = new Store(":memory:");
      try {
        for (const file of files) {
          const snapshot = JSON.parse(readFileSync(path.join(directory, file), "utf8"));
          const evaluation = VARIANTS[variant].assess({
            snapshot,
            inventory: INVENTORY,
            rules: RULES,
            store,
          });
          const attemptId = store.createAttempt({
            appRunId: `eval-${variant}-${snapshot.snapshot_id}`,
            startedAt: snapshot.captured_at,
            trigger: { kind: "evaluation", sequence: sequence.sequence },
          });
          const transitions = store.applyEvaluation({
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
          for (const check of evaluation.checks) {
            const asset = `${check.project}/${check.service}`;
            const expected = TRUTH.samples[snapshot.snapshot_id]?.[asset];
            if (!expected) {
              throw new Error(`缺少人工真值: ${snapshot.snapshot_id} ${asset}`);
            }
            const transition =
              transitions.find((item) => item.asset_key === check.asset_key)?.transition ?? "none";
            samples.push({
              group,
              sequence: sequence.sequence,
              source: sequence.source,
              snapshot_id: snapshot.snapshot_id,
              asset,
              expected_verdict: expected.verdict,
              expected_lifecycle: expected.lifecycle,
              verdict: check.verdict,
              lifecycle: transition,
              rule_ids: check.rule_ids,
              missing: check.missing,
            });
          }
        }
      } finally {
        store.close();
      }
      sequences.push({ group, sequence: sequence.sequence, source: sequence.source, snapshots: files.length });
    }
  }
  return { split, variant, groups, sequences, samples, metrics: computeMetrics(samples) };
}

export function runCli(argv = process.argv.slice(2)) {
  const option = (name, fallback) => {
    const index = argv.indexOf(name);
    return index >= 0 ? argv[index + 1] : fallback;
  };
  const workflow = option("--workflow", "baseline");
  if (workflow === "host-triage") {
    return {
      exitCode: 3,
      payload: {
        ok: false,
        workflow,
        error_class: "not_implemented",
        message: "host-triage 评测依赖 IR-T3/IR-T4 的规则与状态机，尚未实现",
      },
    };
  }
  if (workflow !== "baseline") {
    return { exitCode: 2, payload: { ok: false, error_class: "invalid_input", message: `未知 workflow: ${workflow}` } };
  }
  const split = option("--split", "holdout");
  const variant = option("--variant", "full");
  const variants = variant === "all" ? Object.keys(VARIANTS) : [variant];
  const results = [];
  try {
    for (const name of variants) results.push(runEvaluation({ split, variant: name }));
  } catch (error) {
    return { exitCode: 2, payload: { ok: false, error_class: "invalid_input", message: String(error.message) } };
  }
  const out = option("--out", null);
  if (out) {
    mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    writeFileSync(path.resolve(out), `${JSON.stringify(results, null, 2)}\n`);
  }
  return { exitCode: 0, payload: results };
}

function renderTable(results) {
  const lines = [];
  lines.push("| 变体 | 样本 | 判定一致 | 误报 | 漏报 | 待复核 | 漏开单 | 漏关闭 | 错误关闭 |");
  lines.push("|---|---|---|---|---|---|---|---|---|");
  for (const result of results) {
    const m = result.metrics;
    lines.push(
      `| ${result.variant} | ${m.totals} | ${m.verdict_match} | ${m.false_positive} | ${m.false_negative} | ${m.review} | ${m.missed_open} | ${m.missed_close} | ${m.error_close} |`
    );
  }
  return lines.join("\n");
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const { exitCode, payload } = runCli();
  if (exitCode === 0) {
    console.log(renderTable(payload));
    console.log("");
    console.log(JSON.stringify(payload, null, 2));
  } else {
    console.error(JSON.stringify(payload, null, 2));
  }
  process.exit(exitCode);
}
