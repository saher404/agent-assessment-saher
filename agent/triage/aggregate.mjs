// 多主机案件聚合（Stage 3）：把同一事件线索下各主机的案件汇成调查视图。
// 约束：不合并跨主机的会话/账号归属；只按来源代号等可核对字段建立关联；
// 风险等级取各主机结论的最大值，但聚合结果不输出单一 verdict，避免过度断言。

export const VERDICT_RANK = { confirmed: 3, suspected: 2, explained: 1, insufficient: 0 };

const RISK_BY_RANK = { 3: "high", 2: "medium", 1: "low", 0: "none" };

export class AggregateError extends Error {
  constructor(message) {
    super(message);
    this.name = "AggregateError";
  }
}

function assertCase(item) {
  if (!item || typeof item !== "object") throw new AggregateError("案件必须是对象");
  for (const key of ["case_id", "host_id", "verdict"]) {
    if (typeof item[key] !== "string" || item[key].length === 0) {
      throw new AggregateError(`案件缺少 ${key}`);
    }
  }
  if (!(item.verdict in VERDICT_RANK)) throw new AggregateError(`未知结论 ${item.verdict}`);
}

export function aggregateCases(cases, { incidentId = null } = {}) {
  const latest = new Map();
  for (const item of cases) {
    assertCase(item);
    const key = item.case_id;
    const previous = latest.get(key);
    if (!previous || (item.revision ?? 0) > (previous.revision ?? 0)) latest.set(key, item);
  }

  const hosts = [...latest.values()]
    .map((item) => ({
      case_id: item.case_id,
      host_id: item.host_id,
      revision: item.revision ?? null,
      verdict: item.verdict,
      window: item.window ?? null,
      source_refs: [...new Set(item.source_refs ?? [])].sort(),
      evidence_refs: item.evidence_refs ?? [],
    }))
    .sort((a, b) => a.host_id.localeCompare(b.host_id) || a.case_id.localeCompare(b.case_id));

  const bySource = new Map();
  for (const host of hosts) {
    for (const source of host.source_refs) {
      if (!bySource.has(source)) bySource.set(source, new Set());
      bySource.get(source).add(host.host_id);
    }
  }
  const sharedSources = [...bySource.entries()]
    .filter(([, hostIds]) => hostIds.size > 1)
    .map(([source_ref, hostIds]) => ({ source_ref, hosts: [...hostIds].sort() }))
    .sort((a, b) => a.source_ref.localeCompare(b.source_ref));

  const maxRank = hosts.reduce((max, host) => Math.max(max, VERDICT_RANK[host.verdict]), 0);
  const notes = [];
  if (hosts.length === 1) notes.push("仅一个主机案件，未做跨主机关联");
  if (sharedSources.length === 0 && hosts.length > 1) notes.push("未发现共享来源代号，主机间关联未成立");
  if (hosts.some((host) => host.verdict === "insufficient")) notes.push("存在证据不足主机，聚合结论不覆盖其未解部分");
  notes.push("跨主机聚合不合并会话与账号归属，各主机结论独立成立");

  return {
    schema_version: 1,
    incident_id: incidentId,
    hosts,
    links: { shared_sources: sharedSources },
    risk: RISK_BY_RANK[maxRank],
    notes,
  };
}
