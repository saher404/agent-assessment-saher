#!/usr/bin/env node
// T08 评测入口：基线（四配置）与应急（整案 + 两项单规则移除）。
// 用法：
//   node evaluation/run.mjs --split holdout --variant full
//   node evaluation/run.mjs --split holdout --variant all
//   node evaluation/run.mjs --workflow host-triage --split all --variant all
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Store } from "../agent/store.mjs";
import { loadInventory, loadRules } from "../agent/rules.mjs";
import { evaluateTriage, loadTriageRules } from "../agent/triage/rules.mjs";
import { assertEvidenceRefs } from "../agent/triage/report.mjs";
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

const TRIAGE_TRUTH = JSON.parse(
  readFileSync(path.join(ROOT, "evaluation", "triage-truth.json"), "utf8")
);
const TRIAGE_RULES = loadTriageRules(path.join(ROOT, "knowledge", "triage-rules.yml"));
const TRIAGE_VARIANTS = ["full", "without_session_attribution", "without_authorization_check"];
const TRIAGE_DATA = path.join(ROOT, "evaluation", "data", "triage");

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
    return runTriageCli(options());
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

  function options() {
    return {
      split: option("--split", "holdout"),
      variant: option("--variant", "full"),
      out: option("--out", null),
    };
  }
}

function runTriageCli({ split, variant, out }) {
  const variants = variant === "all" ? TRIAGE_VARIANTS : [variant];
  for (const name of variants) {
    if (!TRIAGE_VARIANTS.includes(name)) {
      return { exitCode: 2, payload: { ok: false, error_class: "invalid_input", message: `未知应急变体: ${name}` } };
    }
  }
  let results;
  try {
    results = variants.map((name) => runTriageEvaluation({ split, variant: name }));
  } catch (error) {
    return { exitCode: 2, payload: { ok: false, error_class: "invalid_input", message: String(error.message) } };
  }
  if (out) {
    mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    writeFileSync(path.resolve(out), `${JSON.stringify(results, null, 2)}\n`);
  }
  return { exitCode: 0, payload: { workflow: "host-triage", results } };
}

function loadTriageCase(name) {
  const directory = path.join(TRIAGE_DATA, name);
  const caseDocument = JSON.parse(readFileSync(path.join(directory, "case.json"), "utf8"));
  const packages = {};
  for (const group of ["auth", "activity", "maintenance"]) {
    const raw = readFileSync(path.join(directory, `${group}.json`));
    packages[group] = {
      document: JSON.parse(raw.toString("utf8")),
      sha256: createHash("sha256").update(raw).digest("hex"),
    };
  }
  return { caseDocument, packages };
}

function applyTriageVariant(variant, packages) {
  const selected = JSON.parse(JSON.stringify(packages));
  if (variant === "without_session_attribution") {
    for (const event of selected.activity.document.events) {
      delete event.audit_session_ref;
      delete event.session_ref;
    }
  }
  if (variant === "without_authorization_check") {
    selected.maintenance.document.events = [];
  }
  return selected;
}

export function runTriageEvaluation({ split = "holdout", variant = "full" } = {}) {
  if (!TRIAGE_VARIANTS.includes(variant)) throw new Error(`未知应急变体: ${variant}`);
  if (!["dev", "holdout", "all"].includes(split)) throw new Error(`未知 split: ${split}`);
  const groups = split === "all" ? ["dev", "holdout"] : [split];
  const names = groups.flatMap((group) => SPLITS.triage?.[group] ?? []);
  const rows = [];
  for (const name of names) {
    const truth = TRIAGE_TRUTH.cases[name];
    if (!truth) throw new Error(`缺少应急真值: ${name}`);
    const { caseDocument, packages } = loadTriageCase(name);
    const selected = applyTriageVariant(variant, packages);
    const mismatch = Object.entries(selected).find(
      ([, entry]) => entry.document.case_id !== caseDocument.case_id
    );
    if (mismatch) {
      rows.push({
        name,
        group: truth.group,
        expected: truth.expected,
        actual: "rejected",
        citation_ok: false,
        gaps: [],
        reason: `证据包 ${mismatch[1].document.package_id} 属于另一个案件`,
      });
      continue;
    }
    let evaluation;
    let citationOk = false;
    try {
      evaluation = evaluateTriage({ caseDocument, packages: selected, rules: TRIAGE_RULES });
      assertEvidenceRefs(evaluation.evidence_refs, selected);
      citationOk = true;
    } catch (error) {
      rows.push({
        name,
        group: truth.group,
        expected: truth.expected,
        actual: "rejected",
        citation_ok: false,
        gaps: [],
        reason: String(error.message ?? error),
      });
      continue;
    }
    rows.push({
      name,
      group: truth.group,
      expected: truth.expected,
      actual: evaluation.verdict,
      citation_ok: citationOk,
      gaps: evaluation.gaps.map((gap) => gap.code),
      required_gaps_ok:
        !truth.required_gaps ||
        truth.required_gaps.every((code) => evaluation.gaps.some((gap) => gap.code === code)),
      reason: "",
    });
  }
  return { workflow: "host-triage", split, variant, cases: rows, metrics: computeTriageMetrics(rows) };
}

function computeTriageMetrics(rows) {
  const metrics = {
    totals: rows.length,
    verdict_match: 0,
    false_confirmed: 0,
    missed_escalation: 0,
    insufficient: 0,
    rejected: 0,
    citation_ok: 0,
    required_gaps_ok: 0,
    denominators: {
      expected_explained: 0,
      expected_suspected: 0,
      expected_confirmed: 0,
      expected_insufficient: 0,
      expected_rejected: 0,
    },
    notes: [],
  };
  for (const row of rows) {
    if (row.actual === row.expected) metrics.verdict_match += 1;
    if (row.actual === "confirmed" && row.expected !== "confirmed") metrics.false_confirmed += 1;
    if (row.expected === "confirmed" && row.actual !== "confirmed") metrics.missed_escalation += 1;
    if (row.actual === "insufficient") metrics.insufficient += 1;
    if (row.actual === "rejected") metrics.rejected += 1;
    if (row.citation_ok) metrics.citation_ok += 1;
    if (row.required_gaps_ok !== false) metrics.required_gaps_ok += 1;
    const key = `expected_${row.expected}`;
    metrics.denominators[key] = (metrics.denominators[key] ?? 0) + 1;
  }
  if (metrics.totals === 0) metrics.notes.push("无适用样本");
  for (const [key, value] of Object.entries(metrics.denominators)) {
    if (value === 0) metrics.notes.push(`${key}: 无适用样本`);
  }
  return metrics;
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

function renderTriageTable(results) {
  const lines = [];
  lines.push("| 变体 | 案件 | 判定一致 | 误判失陷 | 漏升级 | 转人工 | 拒绝 | 引用完整 | 缺口一致 |");
  lines.push("|---|---|---|---|---|---|---|---|---|");
  for (const result of results) {
    const m = result.metrics;
    lines.push(
      `| ${result.variant} | ${m.totals} | ${m.verdict_match} | ${m.false_confirmed} | ${m.missed_escalation} | ${m.insufficient} | ${m.rejected} | ${m.citation_ok} | ${m.required_gaps_ok} |`
    );
  }
  return lines.join("\n");
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const { exitCode, payload } = runCli();
  if (exitCode === 0) {
    if (payload.workflow === "host-triage") {
      console.log(renderTriageTable(payload.results));
    } else {
      console.log(renderTable(payload));
    }
    console.log("");
    console.log(JSON.stringify(payload, null, 2));
  } else {
    console.error(JSON.stringify(payload, null, 2));
  }
  process.exit(exitCode);
}
