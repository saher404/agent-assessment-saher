// T04 领域判据测试：表驱动覆盖 R01–R04 与边界。
// 运行：node --test tests/rules.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  RulesError,
  VERDICT,
  evaluate,
  isIPv6,
  isLoopbackIPv4,
  loadInventory,
  loadRules,
  resolvePointer,
} from "../agent/rules.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const RULES = loadRules(path.join(ROOT, "knowledge", "rules.yml"));
const INVENTORY = loadInventory(path.join(ROOT, "knowledge", "assets.yml"));
const NOW = "2026-12-09T02:05:30Z";

function targetOf({
  project = "demo",
  checkId = "demo-console-host-publish",
  bindings = [],
  coverage = { identity: "known", ipv4: "observed", ipv6: "disabled_verified", replicas: "complete" },
  reasons = null,
  networkMode = "bridge_nat",
  expectedReplicas = 1,
  instances = undefined,
} = {}) {
  const resolved = instances ?? [
    {
      instance_ref: "replica-1",
      state: "running",
      network_mode: networkMode,
      declared_ports: [{ container_port: 8080, protocol: "tcp" }],
      bindings,
    },
  ];
  const target = {
    project,
    service: "console",
    check_id: checkId,
    coverage,
    expected_replicas: expectedReplicas,
    instances: resolved,
  };
  if (reasons) target.coverage_reasons = reasons;
  return target;
}

function snapshotOf({
  targets = [targetOf()],
  capturedAt = "2026-12-09T02:05:00Z",
  clock = "normal",
  policyVersion = "policy-v1",
  collectionStatus = "complete",
  seq = 4,
} = {}) {
  return {
    schema_version: 1,
    snapshot_id: `lab-a-${String(seq).padStart(6, "0")}`,
    host_id: "lab-a",
    seq,
    captured_at: capturedAt,
    inventory_version: "lab-v1",
    policy_version: policyVersion,
    collector_version: "0.1.0",
    source: "fixtures",
    clock_status: clock,
    collection_status: collectionStatus,
    targets,
  };
}

function runCase(caseItem) {
  const result = evaluate({
    snapshot: caseItem.snapshot,
    inventory: caseItem.inventory ?? INVENTORY,
    rules: caseItem.rules ?? RULES,
    now: caseItem.now ?? NOW,
    prior: caseItem.prior ?? null,
  });
  const check = caseItem.project
    ? result.checks.find((item) => item.project === caseItem.project)
    : result.checks[0];
  assert.ok(check, `找不到 ${caseItem.project ?? "第一个"} 检查项`);
  return { result, check };
}

const LOOPBACK = { container_port: 8080, protocol: "tcp", host_ip: "127.0.0.1", host_port: 18080 };
const ALL_ADDRESS = { container_port: 8080, protocol: "tcp", host_ip: "0.0.0.0", host_port: 18080 };
const IPV6_ALL = { container_port: 8080, protocol: "tcp", host_ip: "::", host_port: 18080 };

const CASES = [
  {
    name: "R03 回环发布且覆盖完整 → PASS",
    snapshot: snapshotOf({ targets: [targetOf({ bindings: [LOOPBACK] })] }),
    expect: { verdict: VERDICT.PASS, rule: "R03" },
  },
  {
    name: "R01 全地址发布 → VIOLATION",
    snapshot: snapshotOf({ targets: [targetOf({ bindings: [ALL_ADDRESS] })] }),
    expect: { verdict: VERDICT.VIOLATION, rule: "R01" },
  },
  {
    name: "R01 IPv6 发布 → VIOLATION",
    snapshot: snapshotOf({ targets: [targetOf({ bindings: [IPV6_ALL] })] }),
    expect: { verdict: VERDICT.VIOLATION, rule: "R01" },
  },
  {
    name: "仅 EXPOSE 声明、无实际发布 → PASS",
    snapshot: snapshotOf({ targets: [targetOf({ bindings: [] })] }),
    expect: { verdict: VERDICT.PASS, rule: "R03" },
  },
  {
    name: "R02 地址族未观察 → REVIEW（不得当作无发布）",
    snapshot: snapshotOf({
      targets: [
        targetOf({
          coverage: { identity: "known", ipv4: "unknown", ipv6: "unknown", replicas: "complete" },
          reasons: { ipv4: "inspect_failed", ipv6: "inspect_failed" },
        }),
      ],
      collectionStatus: "partial",
    }),
    expect: { verdict: VERDICT.REVIEW, rule: "R02", missingIncludes: "ipv4:inspect_failed" },
  },
  {
    name: "R01 优先于部分覆盖：已证实的违规仍成立",
    snapshot: snapshotOf({
      targets: [
        targetOf({
          bindings: [ALL_ADDRESS],
          coverage: { identity: "known", ipv4: "observed", ipv6: "unknown", replicas: "partial" },
          reasons: { replicas: "replicas_missing", ipv6: "replicas_missing" },
        }),
      ],
      collectionStatus: "partial",
    }),
    expect: { verdict: VERDICT.VIOLATION, rule: "R01" },
  },
  {
    name: "R02 期望副本为零 / 无运行实例 → REVIEW",
    snapshot: snapshotOf({
      targets: [
        targetOf({
          expectedReplicas: 0,
          instances: [],
          coverage: { identity: "known", ipv4: "observed", ipv6: "disabled_verified", replicas: "complete" },
        }),
      ],
    }),
    expect: { verdict: VERDICT.REVIEW, rule: "R02", missingIncludes: "zero_running_replicas" },
  },
  {
    name: "R02 host 网络不可判定 → REVIEW",
    snapshot: snapshotOf({ targets: [targetOf({ networkMode: "host" })] }),
    expect: { verdict: VERDICT.REVIEW, rule: "R02", missingIncludes: "network_unsupported" },
  },
  {
    name: "R02 身份未知 → REVIEW",
    snapshot: snapshotOf({
      targets: [
        targetOf({
          coverage: { identity: "unknown", ipv4: "unknown", ipv6: "unknown", replicas: "unknown" },
          reasons: { identity: "labels_missing" },
        }),
      ],
    }),
    expect: { verdict: VERDICT.REVIEW, rule: "R02", missingIncludes: "identity:labels_missing" },
  },
  {
    name: "R02 快照过期 → REVIEW",
    snapshot: snapshotOf({ capturedAt: "2026-12-09T00:00:00Z" }),
    expect: { verdict: VERDICT.REVIEW, rule: "R02", missingIncludes: "stale_snapshot" },
  },
  {
    name: "R02 采集时钟回退 → REVIEW",
    snapshot: snapshotOf({ clock: "backwards" }),
    expect: { verdict: VERDICT.REVIEW, rule: "R02", missingIncludes: "clock_backwards" },
  },
  {
    name: "R02 策略版本不可比 → REVIEW",
    snapshot: snapshotOf({ policyVersion: "policy-v0" }),
    expect: { verdict: VERDICT.REVIEW, rule: "R02", missingIncludes: "policy_version_mismatch" },
  },
  {
    name: "同名服务不同项目互不影响",
    snapshot: snapshotOf({
      targets: [
        targetOf({ bindings: [LOOPBACK] }),
        targetOf({ project: "demo-b", checkId: "demo-b-console-host-publish", bindings: [ALL_ADDRESS] }),
      ],
    }),
    project: "demo",
    expect: { verdict: VERDICT.PASS, rule: "R03" },
  },
];

test("表驱动：R01–R04 与边界", async (t) => {
  for (const caseItem of CASES) {
    await t.test(caseItem.name, () => {
      const { check } = runCase(caseItem);
      assert.equal(check.verdict, caseItem.expect.verdict);
      assert.ok(
        check.rule_ids.includes(caseItem.expect.rule),
        `rule_ids=${JSON.stringify(check.rule_ids)} 不含 ${caseItem.expect.rule}`
      );
      for (const needle of caseItem.expect.missingIncludes ? [caseItem.expect.missingIncludes] : []) {
        assert.ok(
          check.missing.includes(needle),
          `missing=${JSON.stringify(check.missing)} 不含 ${needle}`
        );
      }
    });
  }
});

test("同名对照项目的违规独立成立", () => {
  const snapshot = snapshotOf({
    targets: [
      targetOf({ bindings: [LOOPBACK] }),
      targetOf({ project: "demo-b", checkId: "demo-b-console-host-publish", bindings: [ALL_ADDRESS] }),
    ],
  });
  const { result } = runCase({ snapshot });
  const demo = result.checks.find((item) => item.project === "demo");
  const demoB = result.checks.find((item) => item.project === "demo-b");
  assert.equal(demo.verdict, VERDICT.PASS);
  assert.equal(demoB.verdict, VERDICT.VIOLATION);
  assert.notEqual(demo.asset_key, demoB.asset_key);
});

test("证据引用能定位回快照原始值", () => {
  const snapshot = snapshotOf({ targets: [targetOf({ bindings: [ALL_ADDRESS] })] });
  const { check } = runCase({ snapshot });
  const violation = check.facts.find((fact) => fact.kind === "binding_out_of_policy");
  assert.ok(violation, "缺少违规事实");
  assert.equal(violation.ref.evidence_id, snapshot.snapshot_id);
  const value = resolvePointer(snapshot, violation.ref.pointer);
  assert.equal(value.host_ip, "0.0.0.0");
  assert.equal(value.host_port, 18080);
  assert.ok(check.evidence_refs.some((item) => item.pointer === violation.ref.pointer));
});

test("R04 关闭资格：策略可比且资产一致才为真", () => {
  const snapshot = snapshotOf({ targets: [targetOf({ bindings: [LOOPBACK] })] });
  const { check } = runCase({
    snapshot,
    prior: { open: true, policy_version: "policy-v1" },
  });
  assert.equal(check.verdict, VERDICT.PASS);
  assert.equal(check.close_eligible, true);
  assert.ok(check.rule_ids.includes("R04"));

  const { check: notComparable } = runCase({
    snapshot,
    prior: { open: true, policy_version: "policy-v0" },
  });
  assert.equal(notComparable.close_eligible, false);

  const { check: stillViolation } = runCase({
    snapshot: snapshotOf({ targets: [targetOf({ bindings: [ALL_ADDRESS] })] }),
    prior: { open: true, policy_version: "policy-v1" },
  });
  assert.equal(stillViolation.close_eligible, false);
  assert.equal(stillViolation.verdict, VERDICT.VIOLATION);
});

test("no_host_publish 策略下回环发布也是违规", () => {
  const inventory = {
    policy_version: "policy-v1",
    hosts: [
      {
        host_id: "lab-a",
        targets: [
          {
            project: "demo",
            service: "console",
            check_id: "demo-console-host-publish",
            policy: "no_host_publish",
            expected_replicas: 1,
            container_ports: [{ port: 8080, protocol: "tcp" }],
          },
        ],
      },
    ],
  };
  const { check } = runCase({
    snapshot: snapshotOf({ targets: [targetOf({ bindings: [LOOPBACK] })] }),
    inventory,
  });
  assert.equal(check.verdict, VERDICT.VIOLATION);
});

test("规则禁用后同一用例的结论发生变化（消融可见）", () => {
  const snapshot = snapshotOf({ targets: [targetOf({ bindings: [ALL_ADDRESS] })] });
  const disabled = {
    rulesVersion: RULES.rulesVersion,
    rules: new Map(RULES.rules),
  };
  disabled.rules.set("R01", { ...disabled.rules.get("R01"), enabled: false });
  const { check } = runCase({ snapshot, rules: disabled });
  assert.equal(check.verdict, VERDICT.PASS);
  assert.equal(check.rule_ids.includes("R01"), false);
});

test("规则表 fail-closed：未知 ID 与未注册执行器", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "rules-"));
  try {
    const baseRule = (id, executor) => `
  - id: ${id}
    version: 1
    kind: violation
    description: x
    applies_to: [ipv4_loopback_only]
    executor: ${executor}
    enabled: true`;
    const unknownIdPath = path.join(directory, "unknown-id.yml");
    await writeFile(
      unknownIdPath,
      `rules_version: rules-v9
rules:${baseRule("R01", "binding_out_of_policy")}${baseRule("R02", "insufficient_coverage")}${baseRule("R03", "compliance_confirmed")}${baseRule("R04", "remediation_closed")}${baseRule("R99", "binding_out_of_policy")}`
    );
    assert.throws(() => loadRules(unknownIdPath), RulesError);

    const unknownExecutorPath = path.join(directory, "unknown-executor.yml");
    await writeFile(
      unknownExecutorPath,
      `rules_version: rules-v9
rules:${baseRule("R01", "does_not_exist")}${baseRule("R02", "insufficient_coverage")}${baseRule("R03", "compliance_confirmed")}${baseRule("R04", "remediation_closed")}`
    );
    assert.throws(() => loadRules(unknownExecutorPath), RulesError);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("主机地址判定", () => {
  assert.equal(isIPv6("::"), true);
  assert.equal(isIPv6("127.0.0.1"), false);
  assert.equal(isLoopbackIPv4("127.0.0.1"), true);
  assert.equal(isLoopbackIPv4("127.1.2.3"), true);
  assert.equal(isLoopbackIPv4("0.0.0.0"), false);
  assert.equal(isLoopbackIPv4("10.0.0.1"), false);
});
