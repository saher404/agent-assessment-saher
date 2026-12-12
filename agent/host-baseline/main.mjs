// 主机基线 Guest 工作流：从 OctoBus baseline-evidence 读主机事实快照，
// 调用镜像内 Python 规则评估 15 条基线，生成报告。不直接访问宿主机。
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";

import { createGateway } from "../gateway.mjs";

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

function renderMarkdown(report) {
  const lines = [
    `# 主机基线巡检报告 · ${report.snapshot_id}`,
    "",
    `- 主机：\`${report.host_id}\``,
    `- 应用运行 ID：\`${report.app_run_id}\``,
    `- 快照：\`${report.snapshot_id}\`（sha256 \`${report.snapshot_sha256}\`）`,
    `- 采集时间：${report.captured_at}`,
    `- 规则版本：\`${report.rules_version}\``,
    `- 统计：pass ${report.counts.pass ?? 0} / fail ${report.counts.fail ?? 0} / unknown ${report.counts.unknown ?? 0} / n/a ${report.counts.not_applicable ?? 0} / excepted ${report.counts.excepted ?? 0}`,
    "",
    "## 检查项",
    "",
    "| 规则 | 标题 | 严重性 | 结论 | 说明 |",
    "|---|---|---|---|---|",
  ];
  for (const finding of report.findings) {
    lines.push(
      `| ${finding.rule_id} | ${finding.title} | ${finding.severity} | ${finding.status} | ${String(finding.detail ?? "").replace(/\|/g, "\\|")} |`
    );
  }
  lines.push("", "## 覆盖", "");
  for (const [domain, status] of Object.entries(report.coverage ?? {})) lines.push(`- ${domain}: \`${status}\``);
  lines.push("", "> 主机基线为只读规则评估；修复由运维执行，Agent 不自动处置。");
  return lines.join("\n");
}

export function runHostBaseline(env = process.env) {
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

  return gateway.getSnapshot(selector, { hostId }).then((fetched) => {
    const snapshot = fetched.snapshot;
    const facts = snapshot.host_facts?.facts;
    if (!facts || typeof facts !== "object") {
      throw new Error("快照不含 host_facts：请先发布主机基线快照");
    }
    const factsPath = `/tmp/${appRunId}-facts.json`;
    writeFileSync(factsPath, JSON.stringify(facts), { mode: 0o600 });
    const evaluated = spawnSync("python3", ["-c", PY_EVAL, factsPath], {
      env: { ...process.env, PYTHONPATH: "/opt/baseline" },
      encoding: "utf8",
      timeout: 30000,
    });
    if (evaluated.status !== 0) {
      throw new Error(`Python 规则评估失败: ${(evaluated.stderr || "").trim().slice(0, 300)}`);
    }
    const result = JSON.parse(evaluated.stdout);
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
      findings: result.findings.map((item) => ({ rule_id: item.rule_id, status: item.status })),
      reports: [`${base}.json`, `${base}.md`],
    };
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runHostBaseline()
    .then((summary) => {
      console.log(JSON.stringify(summary));
    })
    .catch((error) => {
      console.error(JSON.stringify({ ok: false, error: error.message }));
      process.exit(3);
    });
}
