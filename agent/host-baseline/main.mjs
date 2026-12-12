// 主机基线 Guest 工作流：OctoBus 读事实 → Python 15 条规则 → Guest 模型深度分析 → 报告。
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";

import { createGateway } from "../gateway.mjs";
import { ModelError, createLiveAdapter } from "../model.mjs";
import { validate } from "../validate.mjs";

const RULES_VERSION = "baseline-rules-v1";
const PY_EVAL = `import json, sys
from baseline.rules import evaluate
with open(sys.argv[1], "r", encoding="utf-8") as handle:
    facts = json.load(handle)
print(json.dumps(evaluate({"facts": facts}), ensure_ascii=False))
`;

function required(env, name) {
  const value = env[name];
  if (!value) throw new Error(`缺少环境变量 ${name}`);
  return value;
}

function parseJson(text) {
  const raw = String(text ?? "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const extracted = (() => {
    const start = raw.indexOf("{");
    if (start === -1) return null;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let index = start; index < raw.length; index += 1) {
      const char = raw[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === '"') inString = false;
        continue;
      }
      if (char === '"') inString = true;
      else if (char === "{") depth += 1;
      else if (char === "}") {
        depth -= 1;
        if (depth === 0) return raw.slice(start, index + 1);
      }
    }
    return null;
  })();
  for (const candidate of [raw, extracted].filter(Boolean)) {
    try {
      return JSON.parse(candidate);
    } catch {
      // try next
    }
  }
  throw new Error("模型输出不是合法 JSON");
}

function fallbackAnalysis(findings) {
  const failed = findings.filter((item) => item.status === "fail");
  const unknown = findings.filter((item) => item.status === "unknown");
  const rank = { high: 0, medium: 1, low: 2 };
  const sorted = [...failed].sort((a, b) => (rank[a.severity] ?? 9) - (rank[b.severity] ?? 9));
  return {
    summary:
      failed.length === 0
        ? `本次巡检未发现失败项${unknown.length ? `，有 ${unknown.length} 项证据不足` : ""}；仍需按验证项复核。`
        : `本次巡检有 ${failed.length} 项失败、${unknown.length} 项证据不足。优先处理高危配置，未知项需补充证据后再判定。`,
    overall_risk: failed.some((item) => item.severity === "high")
      ? "high"
      : failed.length
        ? "medium"
        : unknown.length
          ? "medium"
          : "low",
    key_findings:
      sorted.length > 0
        ? sorted.slice(0, 8).map((item) => ({
            rule_id: item.rule_id,
            risk: item.risk ?? item.detail ?? item.title,
            impact: `可能导致${item.title}相关暴露面扩大`,
          }))
        : [{ rule_id: findings[0]?.rule_id ?? "OS-001", risk: "未发现失败项", impact: "保持当前基线并定期复测" }],
    priority_actions:
      sorted.length > 0
        ? sorted.slice(0, 8).map((item) => ({
            priority: item.severity === "high" ? "P0" : item.severity === "medium" ? "P1" : "P2",
            action: item.remediation ?? "按规则说明修复",
            rationale: item.detail ?? item.title,
            evidence_refs: [item.rule_id],
            validation: item.validation ?? "复测该规则",
          }))
        : [{
            priority: "P2",
            action: "保持现有基线配置，并按周期复测",
            rationale: "本次未发现失败项",
            evidence_refs: [findings[0]?.rule_id ?? "OS-001"],
            validation: "下一次巡检保持 pass",
          }],
    remediation_plan: [
      {
        phase: "立即（0-24h）",
        actions: sorted.slice(0, 3).map((item) => item.remediation ?? item.title),
        success_criteria: "高危失败项完成修复并复测通过",
      },
    ],
    residual_risks: unknown.map((item) => `${item.rule_id}: ${item.detail ?? "证据不足"}`),
    next_steps: ["修复后重新触发基线巡检", "对 unknown 项补齐采集权限或参考基线"],
    limitations: ["模型分析不可用，本段由规则库兜底生成；修复前请人工复核变更影响。"],
    fallback: true,
  };
}

function validateAnalysis(analysis, ruleIds, schema) {
  if (!analysis || typeof analysis !== "object" || Array.isArray(analysis)) throw new Error("研判结果不是对象");
  validate(analysis, schema);
  for (const item of analysis.key_findings) {
    if (!ruleIds.includes(item.rule_id)) throw new Error(`模型引用了未提供的规则: ${item.rule_id}`);
  }
  for (const item of analysis.priority_actions) {
    for (const ref of item.evidence_refs) {
      if (!ruleIds.includes(ref)) throw new Error(`模型引用了未提供的规则: ${ref}`);
    }
  }
  return analysis;
}

function countChart(counts) {
  return `pass ${counts.pass ?? 0} / fail ${counts.fail ?? 0} / unknown ${counts.unknown ?? 0} / n/a ${counts.not_applicable ?? 0} / excepted ${counts.excepted ?? 0}`;
}

function renderMarkdown(report) {
  const lines = [
    `# 主机基线巡检报告 · ${report.host_id}`,
    "",
    `- 快照：\`${report.snapshot_id}\`（sha256 \`${report.snapshot_sha256}\`）`,
    `- 采集时间：${report.captured_at}`,
    `- 应用运行 ID：\`${report.app_run_id}\``,
    `- 规则版本：\`${report.rules_version}\``,
    `- 统计：${countChart(report.counts)}`,
    "",
    "## 检查结果总表",
    "",
    "| 规则 | 标题 | 严重性 | 结论 | 实际观测 |",
    "|---|---|---|---|---|",
  ];
  for (const item of report.findings) {
    lines.push(`| ${item.rule_id} | ${item.title} | ${item.severity} | ${item.status} | ${String(item.detail ?? "").replace(/\|/g, "\\|")} |`);
  }
  lines.push("", "## 逐条巡检明细", "");
  for (const item of report.findings) {
    lines.push(`### ${item.rule_id} ${item.title} — \`${item.status}\``, "");
    lines.push(`- 实际观测：${item.observed ?? item.detail ?? "-"}`);
    lines.push(`- 期望：${item.expected ?? "-"}`);
    if (item.risk) lines.push(`- 风险：${item.risk}`);
    if (item.remediation) lines.push(`- 修复建议：${item.remediation}`);
    if (item.validation) lines.push(`- 验证方式：${item.validation}`);
    if (item.evidence) lines.push(`- 证据字段：\`${JSON.stringify(item.evidence)}\``);
    lines.push("");
  }
  lines.push("## 覆盖", "");
  for (const [domain, status] of Object.entries(report.coverage ?? {})) lines.push(`- ${domain}: \`${status}\``);
  const analysis = report.model_analysis;
  lines.push("", "## 模型深度分析", "");
  if (!analysis) {
    lines.push(`> 模型分析不可用（${report.analysis_error?.error_class ?? "unknown"}）：请参考逐条修复建议。`);
  } else {
    lines.push(`- 总体风险：\`${analysis.overall_risk}\``);
    lines.push(`- 结论：${analysis.summary}`);
    if (analysis.fallback) lines.push("> 本段为规则库兜底建议，非模型输出。");
    lines.push("", "### 关键发现", "");
    for (const item of analysis.key_findings) {
      lines.push(`- \`${item.rule_id}\` ${item.risk}（影响：${item.impact}）`);
    }
    lines.push("", "### 优先处置", "");
    lines.push("| 优先级 | 动作 | 依据 | 验证 |");
    lines.push("|---|---|---|---|");
    for (const item of analysis.priority_actions) {
      lines.push(`| ${item.priority} | ${String(item.action).replace(/\|/g, "\\|")} | ${String(item.rationale).replace(/\|/g, "\\|")} | ${String(item.validation).replace(/\|/g, "\\|")} |`);
    }
    lines.push("", "### 分阶段整改", "");
    for (const phase of analysis.remediation_plan) {
      lines.push(`- **${phase.phase}**：${phase.actions.join("；")}；完成标准：${phase.success_criteria}`);
    }
    if (analysis.residual_risks?.length) {
      lines.push("", "### 残余风险", "");
      for (const item of analysis.residual_risks) lines.push(`- ${item}`);
    }
    if (analysis.next_steps?.length) {
      lines.push("", "### 下一步", "");
      for (const item of analysis.next_steps) lines.push(`- ${item}`);
    }
    if (analysis.limitations?.length) {
      lines.push("", "### 限制", "");
      for (const item of analysis.limitations) lines.push(`- ${item}`);
    }
    const call = report.model_call;
    if (call) {
      lines.push("", `> 模型：\`${call.model ?? "-"}\`，响应 ID：\`${call.response_id ?? "-"}\`，状态：\`${call.outcome ?? "-"}\``);
    }
  }
  lines.push("", "> 基线为只读规则评估；修复由运维执行，Agent 不自动处置。");
  return lines.join("\n");
}

export async function runHostBaseline(env = process.env) {
  const hostId = required(env, "BASELINE_HOST_ID");
  const reportsDir = required(env, "BASELINE_REPORTS_DIR");
  const appRunId = `host-baseline-${new Date().toISOString().replace(/[-:.TZ]/g, "")}-${randomUUID().slice(0, 8)}`;
  const gateway = createGateway({
    baseUrl: required(env, "BASELINE_GATEWAY_URL"),
    token: required(env, "BASELINE_CAPSET_TOKEN"),
    capset: "baseline-reader",
    instance: "lab-evidence",
    appRunId,
  });
  const selector = env.BASELINE_SNAPSHOT_ID ? { snapshotId: env.BASELINE_SNAPSHOT_ID } : { latest: true };
  const fetched = await gateway.getSnapshot(selector, { hostId });
  const snapshot = fetched.snapshot;
  const facts = snapshot.host_facts?.facts;
  if (!facts || typeof facts !== "object") throw new Error("快照不含 host_facts：请先发布主机基线快照");

  const factsPath = `/tmp/${appRunId}-facts.json`;
  writeFileSync(factsPath, JSON.stringify(facts), { mode: 0o600 });
  const evaluated = spawnSync("python3", ["-c", PY_EVAL, factsPath], {
    env: { ...process.env, PYTHONPATH: "/opt/baseline" },
    encoding: "utf8",
    timeout: 30000,
  });
  if (evaluated.status !== 0) throw new Error(`Python 规则评估失败: ${(evaluated.stderr || "").trim().slice(0, 300)}`);
  const result = JSON.parse(evaluated.stdout);
  const ruleIds = result.findings.map((item) => item.rule_id);

  let analysis = null;
  let analysisError = null;
  let modelCall = null;
  try {
    const adapter = createLiveAdapter({
      baseUrl: env.OPENAI_BASE_URL,
      apiKey: env.OPENAI_API_KEY,
      model: env.BASELINE_MODEL || "deepseek-flash",
      timeoutMs: Number(env.BASELINE_MODEL_TIMEOUT_MS ?? 90000),
    });
    const prompt = readFileSync(path.join("/opt/baseline", "agent", "host-baseline", "prompts", "analysis.md"), "utf8");
    const schema = JSON.parse(
      readFileSync(path.join("/opt/baseline", "schemas", "host-baseline-analysis.schema.json"), "utf8")
    );
    const context = {
      host_id: hostId,
      snapshot_id: snapshot.snapshot_id,
      captured_at: snapshot.captured_at,
      platform: facts.platform,
      counts: result.counts,
      coverage: result.coverage ?? facts.coverage ?? {},
      exceptions: result.exceptions ?? [],
      findings: result.findings.map((item) => ({
        rule_id: item.rule_id,
        title: item.title,
        severity: item.severity,
        status: item.status,
        observed: item.observed ?? item.detail,
        expected: item.expected,
        risk: item.risk,
        remediation: item.remediation,
        validation: item.validation,
        evidence: item.evidence,
      })),
    };
    const response = await adapter.generate(JSON.stringify(context), { system: prompt, maxOutputTokens: 4000 });
    modelCall = {
      call_id: response.callId,
      model: response.model,
      response_id: response.responseId,
      outcome: "ok",
      started_at: response.startedAt,
      finished_at: response.finishedAt,
      usage: response.usage,
    };
    analysis = validateAnalysis(parseJson(response.text), ruleIds, schema);
  } catch (error) {
    analysisError = { error_class: error instanceof ModelError ? error.kind : "invalid_output", message: String(error.message) };
    analysis = fallbackAnalysis(result.findings);
    modelCall = { call_id: null, model: env.BASELINE_MODEL || "deepseek-flash", response_id: null, outcome: "error", error_class: analysisError.error_class };
  }

  const report = {
    schema_version: 1,
    workflow: "host-baseline",
    app_run_id: appRunId,
    host_id: hostId,
    snapshot_id: snapshot.snapshot_id,
    snapshot_sha256: fetched.sha256,
    captured_at: snapshot.captured_at,
    policy_version: snapshot.policy_version,
    rules_version: RULES_VERSION,
    counts: result.counts,
    findings: result.findings,
    coverage: result.coverage ?? facts.coverage ?? {},
    exceptions: result.exceptions ?? [],
    model_analysis: analysis,
    model_call: modelCall,
    analysis_error: analysisError,
    rpc_calls: [fetched.call],
    generated_at: new Date().toISOString(),
  };
  mkdirSync(reportsDir, { recursive: true });
  const base = `host-baseline-${report.generated_at.replace(/[-:.TZ]/g, "")}-${randomUUID().slice(0, 8)}`;
  writeFileSync(path.join(reportsDir, `${base}.json`), JSON.stringify(report, null, 2));
  writeFileSync(path.join(reportsDir, `${base}.md`), renderMarkdown(report));
  return {
    ok: true,
    workflow: "host-baseline",
    app_run_id: appRunId,
    snapshot_id: snapshot.snapshot_id,
    counts: result.counts,
    analysis: analysis ? { overall_risk: analysis.overall_risk, actions: analysis.priority_actions.length, fallback: Boolean(analysis.fallback) } : null,
    reports: [`${base}.json`, `${base}.md`],
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runHostBaseline()
    .then((summary) => console.log(JSON.stringify(summary)))
    .catch((error) => {
      console.error(JSON.stringify({ ok: false, error: error.message }));
      process.exit(3);
    });
}
