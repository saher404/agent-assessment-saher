// 基线领域判据执行器（T04）。
//
// 输入：已通过 schema 校验的快照、资产清单（含检查项策略）、规则文件、可注入时钟。
// 输出：每个 (资产, 检查项, 端口, 协议) 的判定、事实、证据引用与缺失维度。
// 规则文件与执行器都 fail-closed：未知规则 ID / 未注册执行器 / 未实现策略直接报错。

import { readFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";

export const VERDICT = Object.freeze({
  VIOLATION: "VIOLATION",
  REVIEW: "REVIEW",
  PASS: "PASS",
});

export const POLICIES = Object.freeze(["no_host_publish", "ipv4_loopback_only"]);
export const RULE_IDS = Object.freeze(["R01", "R02", "R03", "R04"]);

// 执行器注册表：规则文件只能引用这里存在的执行器，且 ID 必须匹配。
const EXECUTORS = Object.freeze({
  binding_out_of_policy: "R01",
  insufficient_coverage: "R02",
  compliance_confirmed: "R03",
  remediation_closed: "R04",
});

const RULE_KINDS = Object.freeze(["violation", "review", "compliance", "close"]);
const PROTOCOLS = Object.freeze(["tcp", "udp", "sctp"]);

export class RulesError extends Error {
  constructor(message) {
    super(message);
    this.name = "RulesError";
  }
}

function fail(message) {
  throw new RulesError(message);
}

function assertUtc(text, field) {
  if (typeof text !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(text)) {
    fail(`${field} 必须是 UTC 时间（YYYY-MM-DDTHH:MM:SSZ）`);
  }
  const value = Date.parse(text);
  if (!Number.isFinite(value)) fail(`${field} 不是可解析时间`);
  return value;
}

// ---------------------------------------------------------------- 加载与校验

export function loadRules(path) {
  let document;
  try {
    document = parseYaml(readFileSync(path, "utf8"));
  } catch (error) {
    fail(`规则文件读取失败: ${error.message}`);
  }
  if (!document || typeof document !== "object" || Array.isArray(document)) {
    fail("规则文件顶层必须是映射");
  }
  if (typeof document.rules_version !== "string" || document.rules_version.length === 0) {
    fail("规则文件缺少 rules_version");
  }
  if (!Array.isArray(document.rules) || document.rules.length === 0) {
    fail("规则文件缺少 rules 数组");
  }
  const byId = new Map();
  for (const rule of document.rules) {
    if (!rule || typeof rule !== "object" || Array.isArray(rule)) fail("规则项必须是映射");
    const id = rule.id;
    if (!RULE_IDS.includes(id)) fail(`未知规则 ID: ${String(id)}`);
    if (byId.has(id)) fail(`规则 ID 重复: ${id}`);
    if (!Number.isInteger(rule.version) || rule.version < 1) fail(`${id} 缺少合法的 version`);
    if (!RULE_KINDS.includes(rule.kind)) fail(`${id} 的 kind 不合法: ${String(rule.kind)}`);
    if (!Array.isArray(rule.applies_to) || rule.applies_to.length === 0) fail(`${id} 缺少 applies_to`);
    for (const policy of rule.applies_to) {
      if (!POLICIES.includes(policy)) fail(`${id} 引用了未实现的策略: ${String(policy)}`);
    }
    if (typeof rule.executor !== "string" || !(rule.executor in EXECUTORS)) {
      fail(`${id} 引用了未注册的执行器: ${String(rule.executor)}`);
    }
    if (EXECUTORS[rule.executor] !== id) fail(`${id} 与执行器 ${rule.executor} 不匹配`);
    if (typeof rule.description !== "string" || rule.description.length === 0) {
      fail(`${id} 缺少 description`);
    }
    byId.set(id, {
      id,
      version: rule.version,
      kind: rule.kind,
      description: rule.description,
      appliesTo: [...rule.applies_to],
      executor: rule.executor,
      enabled: rule.enabled !== false,
      params: rule.params && typeof rule.params === "object" ? { ...rule.params } : {},
    });
  }
  for (const id of RULE_IDS) {
    if (!byId.has(id)) fail(`规则文件缺少必需判据 ${id}`);
  }
  return { rulesVersion: document.rules_version, rules: byId };
}

export function loadInventory(path) {
  let document;
  try {
    document = parseYaml(readFileSync(path, "utf8"));
  } catch (error) {
    fail(`资产清单读取失败: ${error.message}`);
  }
  if (!document || typeof document !== "object") fail("资产清单顶层必须是映射");
  if (typeof document.policy_version !== "string" || !document.policy_version) {
    fail("资产清单缺少 policy_version");
  }
  if (!Array.isArray(document.hosts) || document.hosts.length === 0) fail("资产清单缺少 hosts");
  for (const host of document.hosts) {
    if (!host || typeof host.host_id !== "string") fail("host 缺少 host_id");
    if (!Array.isArray(host.targets) || host.targets.length === 0) fail(`${host.host_id} 缺少 targets`);
    for (const target of host.targets) {
      for (const key of ["project", "service", "check_id"]) {
        if (typeof target[key] !== "string" || !target[key]) fail(`target 缺少 ${key}`);
      }
      if (!POLICIES.includes(target.policy)) {
        fail(`target ${target.check_id} 的 policy 未实现: ${String(target.policy)}`);
      }
      if (!Number.isInteger(target.expected_replicas) || target.expected_replicas < 0) {
        fail(`target ${target.check_id} 的 expected_replicas 不合法`);
      }
      if (!Array.isArray(target.container_ports) || target.container_ports.length === 0) {
        fail(`target ${target.check_id} 缺少 container_ports`);
      }
      for (const port of target.container_ports) {
        if (!Number.isInteger(port.port) || !PROTOCOLS.includes(port.protocol)) {
          fail(`target ${target.check_id} 的 container_ports 项不合法`);
        }
      }
    }
  }
  return document;
}

// ---------------------------------------------------------------- 输入校验

export function assertSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== "object") fail("快照必须是对象");
  if (snapshot.schema_version !== 1) fail("快照 schema_version 必须是 1");
  for (const key of ["snapshot_id", "host_id", "captured_at", "policy_version", "collection_status"]) {
    if (typeof snapshot[key] !== "string" || !snapshot[key]) fail(`快照缺少 ${key}`);
  }
  assertUtc(snapshot.captured_at, "captured_at");
  if (!Number.isInteger(snapshot.seq) || snapshot.seq < 1) fail("快照 seq 不合法");
  if (!["complete", "partial", "failed"].includes(snapshot.collection_status)) {
    fail("collection_status 不合法");
  }
  if (!Array.isArray(snapshot.targets)) fail("快照缺少 targets");
  for (const target of snapshot.targets) {
    if (!target || typeof target !== "object") fail("target 必须是对象");
    for (const key of ["project", "service", "check_id"]) {
      if (typeof target[key] !== "string" || !target[key]) fail(`target 缺少 ${key}`);
    }
    const coverage = target.coverage || {};
    for (const key of ["identity", "ipv4", "ipv6", "replicas"]) {
      if (typeof coverage[key] !== "string") fail(`target ${target.check_id} 的 coverage 缺少 ${key}`);
    }
    if (!Array.isArray(target.instances)) fail(`target ${target.check_id} 缺少 instances`);
  }
}

// ---------------------------------------------------------------- 主机地址判定

export function isIPv6(hostIp) {
  return typeof hostIp === "string" && hostIp.includes(":");
}

export function isLoopbackIPv4(hostIp) {
  if (typeof hostIp !== "string") return false;
  const parts = hostIp.split(".");
  if (parts.length !== 4) return false;
  if (!parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)) return false;
  return Number(parts[0]) === 127;
}

function violatesPolicy(policy, binding) {
  if (policy === "no_host_publish") return true;
  if (policy === "ipv4_loopback_only") {
    // 契约：只允许零条发布或回环 IPv4；任何 IPv6 发布都越界。
    if (isIPv6(binding.host_ip)) return true;
    return !isLoopbackIPv4(binding.host_ip);
  }
  fail(`未知策略: ${policy}`);
}

function ref(snapshotId, pointer) {
  return { evidence_id: snapshotId, pointer };
}

function pointerOf(...parts) {
  return parts.map((part) => `/${part}`).join("");
}

// ---------------------------------------------------------------- 单个检查项

function evaluateCheck(context) {
  const {
    snapshot,
    targetIndex,
    target,
    policyTarget,
    port,
    rules,
    nowMs,
    prior,
  } = context;
  const rule = (id) => rules.rules.get(id);
  const enabled = (id) => rule(id).enabled;
  const reviewParams = rule("R02").params;
  const maxAge = Number.isFinite(reviewParams.max_snapshot_age_seconds)
    ? reviewParams.max_snapshot_age_seconds
    : 720;
  const tolerance = Number.isFinite(reviewParams.clock_tolerance_seconds)
    ? reviewParams.clock_tolerance_seconds
    : 60;

  const snapshotId = snapshot.snapshot_id;
  const targetPointer = pointerOf("targets", targetIndex);
  const facts = [];
  const missing = [];
  const evidenceRefs = [];
  const addRef = (item) => {
    if (!evidenceRefs.some((existing) => existing.pointer === item.pointer)) evidenceRefs.push(item);
  };
  addRef(ref(snapshotId, targetPointer));
  addRef(ref(snapshotId, `${targetPointer}/coverage`));

  const instances = Array.isArray(target.instances) ? target.instances : [];
  const coverage = target.coverage || {};
  const reasons = target.coverage_reasons || {};
  const policy = policyTarget.policy;

  const reviewVerdict = (ruleId, extraMissing, extraFacts = []) => ({
    verdict: VERDICT.REVIEW,
    ruleIds: [ruleId],
    facts: [...facts, ...extraFacts],
    evidenceRefs,
    missing: [...missing, ...extraMissing],
  });

  // 1. 时效（R02）
  if (enabled("R02")) {
    const freshness = [];
    if (snapshot.clock_status === "backwards") {
      freshness.push("clock_backwards");
    } else {
      const capturedMs = Date.parse(snapshot.captured_at);
      const ageSeconds = (nowMs - capturedMs) / 1000;
      if (ageSeconds < -tolerance) freshness.push("clock_skew_future");
      else if (ageSeconds > maxAge) freshness.push("stale_snapshot");
      facts.push({
        kind: "freshness",
        age_seconds: Math.round(ageSeconds),
        max_age_seconds: maxAge,
        ref: ref(snapshotId, "/captured_at"),
      });
    }
    if (freshness.length > 0) return reviewVerdict("R02", freshness);
  }

  // 2. 适用性：策略版本可比、策略已实现、网络已支持、身份可信
  if (enabled("R02")) {
    if (snapshot.policy_version !== context.inventory.policy_version) {
      return reviewVerdict("R02", ["policy_version_mismatch"]);
    }
    if (!POLICIES.includes(policy)) return reviewVerdict("R02", ["unknown_policy"]);
    const networks = new Set(instances.map((instance) => instance.network_mode));
    if (networks.size > 0 && [...networks].some((mode) => mode !== "bridge_nat")) {
      return reviewVerdict("R02", ["network_unsupported"], [
        {
          kind: "network_mode",
          values: [...networks].sort(),
          ref: ref(snapshotId, `${targetPointer}/instances/0/network_mode`),
        },
      ]);
    }
    if (coverage.identity !== "known") {
      return reviewVerdict("R02", [`identity:${reasons.identity ?? "unknown"}`]);
    }
    if (instances.length === 0 || target.expected_replicas === 0) {
      return reviewVerdict("R02", ["zero_running_replicas"]);
    }
  }

  // 3. R01：可归属的明确越界
  const violations = [];
  if (enabled("R01")) {
    instances.forEach((instance, instanceIndex) => {
      if (instance.state !== "running") return;
      (instance.bindings || []).forEach((binding, bindingIndex) => {
        if (binding.container_port !== port.port || binding.protocol !== port.protocol) return;
        const pointer = `${targetPointer}/instances/${instanceIndex}/bindings/${bindingIndex}`;
        facts.push({
          kind: "observed_binding",
          container_port: binding.container_port,
          protocol: binding.protocol,
          host_ip: binding.host_ip,
          host_port: binding.host_port,
          ref: ref(snapshotId, pointer),
        });
        addRef(ref(snapshotId, pointer));
        if (violatesPolicy(policy, binding)) {
          violations.push({
            kind: "binding_out_of_policy",
            policy,
            container_port: binding.container_port,
            protocol: binding.protocol,
            host_ip: binding.host_ip,
            host_port: binding.host_port,
            ref: ref(snapshotId, pointer),
          });
        }
      });
    });
    if (violations.length > 0) {
      return {
        verdict: VERDICT.VIOLATION,
        ruleIds: ["R01"],
        facts: [...facts, ...violations],
        evidenceRefs,
        missing: [],
      };
    }
  }

  // 4. R02：覆盖不足（不得把缺失当成"无发布"）
  if (enabled("R02")) {
    const gaps = [];
    if (coverage.replicas !== "complete") gaps.push(`replicas:${reasons.replicas ?? "unknown"}`);
    if (coverage.ipv4 !== "observed") gaps.push(`ipv4:${reasons.ipv4 ?? "unknown"}`);
    if (coverage.ipv6 !== "observed" && coverage.ipv6 !== "disabled_verified") {
      gaps.push(`ipv6:${reasons.ipv6 ?? "unknown"}`);
    }
    if (gaps.length > 0) {
      facts.push({
        kind: "coverage",
        coverage,
        ref: ref(snapshotId, `${targetPointer}/coverage`),
      });
      return reviewVerdict("R02", gaps);
    }
  }

  // 5. R03：全量合规
  if (!enabled("R03")) {
    return reviewVerdict("R02", ["compliance_rule_disabled"]);
  }
  facts.push({
    kind: "coverage",
    coverage,
    ref: ref(snapshotId, `${targetPointer}/coverage`),
  });

  // 6. R04：仅在已有打开发现、策略可比、本批 PASS 时标记可关闭（写入由 T05 负责）
  let closeEligible = false;
  const ruleIds = ["R03"];
  if (enabled("R04") && prior && prior.open === true) {
    const comparable = prior.policy_version === snapshot.policy_version;
    const sameAsset = !prior.asset_key || prior.asset_key === context.assetKey;
    closeEligible = comparable && sameAsset;
    ruleIds.push("R04");
    facts.push({
      kind: "close_eligibility",
      prior_policy_version: prior.policy_version ?? null,
      snapshot_policy_version: snapshot.policy_version,
      comparable,
      same_asset: sameAsset,
      ref: ref(snapshotId, `${targetPointer}/coverage`),
    });
  }

  return {
    verdict: VERDICT.PASS,
    ruleIds,
    facts,
    evidenceRefs,
    missing: [],
    closeEligible,
  };
}

// ---------------------------------------------------------------- 入口

export function evaluate({ snapshot, inventory, rules, now, prior = null, priorByAsset = null }) {
  assertSnapshot(snapshot);
  const nowMs = assertUtc(now ?? new Date().toISOString().replace(/\.\d{3}Z$/, "Z"), "now");

  const host = (inventory.hosts || []).find((item) => item.host_id === snapshot.host_id);
  if (!host) fail(`快照主机不在资产清单中: ${snapshot.host_id}`);

  const checks = [];
  snapshot.targets.forEach((target, targetIndex) => {
    const policyTarget = host.targets.find(
      (item) =>
        item.project === target.project &&
        item.service === target.service &&
        item.check_id === target.check_id
    );
    if (!policyTarget) {
      checks.push({
        asset_key: [snapshot.host_id, target.project, target.service, target.check_id].join("/"),
        check_id: target.check_id,
        verdict: VERDICT.REVIEW,
        rule_ids: ["R02"],
        facts: [],
        evidence_refs: [ref(snapshot.snapshot_id, pointerOf("targets", targetIndex))],
        observed: null,
        expected: null,
        missing: ["asset_not_in_inventory"],
        next_action: "collect_evidence",
        close_eligible: false,
        rules_version: rules.rulesVersion,
      });
      return;
    }
    for (const port of policyTarget.container_ports) {
      const assetKey = assetKeyOf(snapshot.host_id, target, port);
      const priorForAsset = priorByAsset
        ? priorByAsset[assetKey] ?? null
        : prior && (!prior.asset_key || prior.asset_key === assetKey)
          ? prior
          : null;
      const result = evaluateCheck({
        snapshot,
        inventory,
        targetIndex,
        target,
        policyTarget,
        port,
        rules,
        nowMs,
        prior: priorForAsset,
        assetKey,
      });
      checks.push({
        asset_key: assetKey,
        check_id: target.check_id,
        host_id: snapshot.host_id,
        project: target.project,
        service: target.service,
        container_port: port.port,
        protocol: port.protocol,
        policy: policyTarget.policy,
        verdict: result.verdict,
        rule_ids: result.ruleIds,
        rules_version: rules.rulesVersion,
        policy_version: snapshot.policy_version,
        facts: result.facts,
        evidence_refs: result.evidenceRefs,
        observed: {
          bindings: (target.instances || []).flatMap((instance) => instance.bindings || []),
          coverage: target.coverage,
          expected_replicas: target.expected_replicas,
        },
        expected: {
          policy: policyTarget.policy,
          expected_replicas: policyTarget.expected_replicas,
          container_port: port.port,
          protocol: port.protocol,
        },
        missing: result.missing,
        next_action:
          result.verdict === VERDICT.VIOLATION
            ? "remediate"
            : result.verdict === VERDICT.REVIEW
              ? "collect_evidence"
              : "none",
        close_eligible: result.closeEligible === true,
      });
    }
  });

  return {
    snapshot_id: snapshot.snapshot_id,
    host_id: snapshot.host_id,
    policy_version: snapshot.policy_version,
    rules_version: rules.rulesVersion,
    evaluated_at: new Date(nowMs).toISOString().replace(/\.\d{3}Z$/, "Z"),
    checks,
  };
}

// 稳定资产键：host/project/service/check_id/container_port/protocol。
export function assetKeyOf(hostId, target, port) {
  return [hostId, target.project, target.service, target.check_id, String(port.port), port.protocol].join("/");
}

// 供报告与测试使用：按 JSON Pointer 从快照取原始值。
export function resolvePointer(document, pointer) {
  if (pointer === "" || pointer === "/") return document;
  if (typeof pointer !== "string" || !pointer.startsWith("/")) fail("JSON Pointer 必须以 / 开头");
  return pointer
    .slice(1)
    .split("/")
    .map((token) => token.replace(/~1/g, "/").replace(/~0/g, "~"))
    .reduce((current, token) => (current == null ? undefined : current[token]), document);
}
