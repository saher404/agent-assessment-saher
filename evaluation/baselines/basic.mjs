// 朴素基线：只看当前采到的 IPv4 绑定，映射消失即视为合规（不做覆盖/重建保护）。
import { assetKeyOf } from "../../agent/rules.mjs";

export const name = "basic";
export const description = "仅按当前 IPv4 映射判断，映射消失即合规";

function loopback(ip) {
  return typeof ip === "string" && ip.split(".")[0] === "127";
}

export function assess({ snapshot, inventory }) {
  const host = inventory.hosts.find((item) => item.host_id === snapshot.host_id);
  const checks = [];
  for (const target of snapshot.targets) {
    const policyTarget = host?.targets.find(
      (item) =>
        item.project === target.project &&
        item.service === target.service &&
        item.check_id === target.check_id
    );
    if (!policyTarget) continue;
    for (const port of policyTarget.container_ports) {
      const bindings = (target.instances || [])
        .flatMap((instance) => instance.bindings || [])
        .filter((binding) => binding.container_port === port.port && binding.protocol === port.protocol);
      const ipv4 = bindings.filter((binding) => !String(binding.host_ip).includes(":"));
      const outOfRange = ipv4.some((binding) => !loopback(binding.host_ip));
      const verdict = outOfRange ? "VIOLATION" : "PASS";
      checks.push({
        asset_key: assetKeyOf(snapshot.host_id, target, port),
        check_id: target.check_id,
        project: target.project,
        service: target.service,
        container_port: port.port,
        protocol: port.protocol,
        policy: policyTarget.policy,
        verdict,
        rule_ids: [verdict === "VIOLATION" ? "R01" : "BASIC"],
        rules_version: "basic-v1",
        policy_version: snapshot.policy_version,
        facts: [],
        evidence_refs: [],
        observed: { bindings, coverage: target.coverage, expected_replicas: target.expected_replicas },
        expected: {
          policy: policyTarget.policy,
          expected_replicas: policyTarget.expected_replicas,
          container_port: port.port,
          protocol: port.protocol,
        },
        missing: [],
        next_action: verdict === "VIOLATION" ? "remediate" : "none",
        close_eligible: verdict === "PASS",
      });
    }
  }
  return { snapshot_id: snapshot.snapshot_id, rules_version: "basic-v1", checks };
}
