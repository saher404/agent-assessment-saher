// 主机应急研判（IR01–IR04）：只消费已发布的三组证据包，输出可解释结论与证据引用。
// 规则计算与外部 IO 分开；相同输入、规则版本得到相同事实、结论与引用。

import { readFileSync } from "node:fs";
import YAML from "yaml";

export const VERDICT = {
  EXPLAINED: "explained",
  SUSPECTED: "suspected",
  CONFIRMED: "confirmed",
  INSUFFICIENT: "insufficient",
};

export const RULES_VERSION = "triage-rules-v2";
export const REQUIRED_GROUPS = ["auth", "activity", "maintenance"];

export class TriageRulesError extends Error {
  constructor(message) {
    super(message);
    this.name = "TriageRulesError";
  }
}

export function loadTriageRules(path) {
  let document;
  try {
    document = YAML.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new TriageRulesError(`规则文件读取失败: ${error.message}`);
  }
  if (!document || document.triage_rules_version !== RULES_VERSION) {
    throw new TriageRulesError("规则版本不匹配");
  }
  const authorization = document.authorization ?? {};
  return {
    version: document.triage_rules_version,
    clockToleranceSeconds: Number.isInteger(document.clock_tolerance_seconds)
      ? document.clock_tolerance_seconds
      : 5,
    maxSupplementRpc: Number.isInteger(document.max_supplement_rpc) ? document.max_supplement_rpc : 2,
    sessionMapToleranceSeconds: Number.isInteger(document.session_map_tolerance_seconds)
      ? document.session_map_tolerance_seconds
      : 2,
    requiredGroups: Array.isArray(document.required_groups) ? document.required_groups : REQUIRED_GROUPS,
    authorization: {
      requireAccountMatch: authorization.require_account_match !== false,
      requireActionClassMatch: authorization.require_action_class_match !== false,
      requireTargetMatch: authorization.require_target_match !== false,
      targetMayBeHost: authorization.target_may_be_host !== false,
    },
  };
}

function coverageOf(packages, group) {
  const status = packages[group]?.document?.coverage_detail?.status;
  return status ?? "missing";
}

function clockOf(packages, group) {
  const status = packages[group]?.document?.clock?.status;
  return status ?? "unknown";
}

function factsOf(packages) {
  const facts = [];
  for (const group of REQUIRED_GROUPS) {
    const packageDocument = packages[group];
    if (!packageDocument || !packageDocument.document) continue;
    const events = Array.isArray(packageDocument.document.events)
      ? packageDocument.document.events
      : [];
    events.forEach((event, index) => {
      facts.push({
        ...event,
        group,
        ref: {
          evidence_id: event.evidence_id,
          package_id: packageDocument.document.package_id,
          sha256: packageDocument.sha256 ?? null,
          group,
          pointer: `/events/${index}`,
        },
      });
    });
  }
  return facts.sort(
    (left, right) =>
      Date.parse(left.observed_at) - Date.parse(right.observed_at) ||
      String(left.event_id).localeCompare(String(right.event_id))
  );
}

function uniqueRefs(refs) {
  const seen = new Map();
  for (const ref of refs) {
    if (!ref) continue;
    const key = `${ref.package_id}#${ref.pointer}`;
    if (!seen.has(key)) seen.set(key, ref);
  }
  return [...seen.values()].sort((left, right) => keyOf(left).localeCompare(keyOf(right)));

  function keyOf(ref) {
    return `${ref.package_id}#${ref.pointer}`;
  }
}

function covers(entry, action, hostId, rules, { requireGrant = true } = {}) {
  if (!entry) return false;
  if (requireGrant && entry.result !== "success") return false;
  const authorization = rules.authorization;
  if (
    authorization.requireAccountMatch &&
    (!entry.account_ref || !action.account_ref || entry.account_ref !== action.account_ref)
  ) {
    return false;
  }
  if (
    authorization.requireActionClassMatch &&
    (!entry.command_class || !action.command_class || entry.command_class !== action.command_class)
  ) {
    return false;
  }
  if (authorization.requireTargetMatch) {
    const targetMatchesHost = entry.target === hostId;
    const targetMatchesAction = Boolean(action.target) && entry.target === action.target;
    if (!targetMatchesHost && !targetMatchesAction) return false;
  }
  const at = Date.parse(action.observed_at);
  const from = Date.parse(entry.observed_at);
  const to = entry.granted_to ? Date.parse(entry.granted_to) : Number.NaN;
  if (!Number.isFinite(at) || !Number.isFinite(from) || !Number.isFinite(to)) return false;
  return at >= from && at <= to;
}

function attributeLogins(action, logins, registrations, closes, toleranceSeconds) {
  const at = Date.parse(action.observed_at);
  return logins.filter(login => {
    const start = Date.parse(login.observed_at);
    if (!(start <= at)) return false;
    // 已有审计会话时不能用相邻注册覆盖它。缺失时只用同账户的成功注册。
    const audits = new Set();
    if (login.audit_session_ref) audits.add(login.audit_session_ref);
    else for (const reg of registrations) {
      const time = Date.parse(reg.observed_at);
      if (login.account_ref && login.account_ref === reg.account_ref && time <= at &&
          Math.abs(time - start) <= toleranceSeconds * 1000) audits.add(reg.audit_session_ref);
    }
    const same = action.audit_session_ref && audits.size
      ? audits.has(action.audit_session_ref)
      : action.session_ref && action.session_ref === login.session_ref;
    if (!same) return false;
    return !closes.some(close => {
      const end = Date.parse(close.observed_at);
      return start <= end && end < at && ((close.session_ref && close.session_ref === login.session_ref) ||
        (close.audit_session_ref && audits.has(close.audit_session_ref)));
    });
  });
}

function timelineOf(facts) {
  return facts.map((fact) => ({
    observed_at: fact.observed_at,
    source: fact.source,
    event_type: fact.event_type,
    result: fact.result,
    account_ref: fact.account_ref ?? null,
    session_ref: fact.session_ref ?? null,
    audit_session_ref: fact.audit_session_ref ?? null,
    source_ref: fact.source_ref ?? null,
    source_scope: fact.source_scope ?? null,
    command_class: fact.command_class ?? null,
    evidence_ref: fact.ref,
  }));
}

function scopeCounts(logins) {
  const counts = { loopback: 0, private: 0, public: 0, unknown: 0 };
  for (const login of logins) {
    const scope = login.source_scope && counts[login.source_scope] !== undefined ? login.source_scope : "unknown";
    counts[scope] += 1;
  }
  return counts;
}

// 来源代号仅在本案内分组。无代号记录可汇总计数，不能建立身份关联。
function sourceProfilesOf(logins) {
  const profiles = new Map();
  for (const login of logins) {
    const source_ref = login.source_ref || null;
    const source_scope = login.source_scope || "unknown";
    const key = JSON.stringify([source_ref, source_scope]);
    const row = profiles.get(key) ?? {
      source_ref, source_scope, successful: 0, failed: 0, unknown: 0,
      first_at: login.observed_at, last_at: login.observed_at,
    };
    if (login.result === "success") row.successful++;
    else if (login.result === "failure") row.failed++;
    else row.unknown++;
    row.last_at = login.observed_at;
    profiles.set(key, row);
  }
  return [...profiles.values()].sort((a,b) => b.successful - a.successful || b.failed - a.failed);
}

function failedThenSuccess(logins, windowSeconds = 600) {
  const failures = new Map();
  for (const login of logins) {
    if (!login.account_ref || !login.source_ref || login.account_ref === "unknown" || login.source_ref === "unknown") continue;
    const key = JSON.stringify([login.account_ref, login.source_ref, login.source_scope ?? "unknown"]);
    const time = Date.parse(login.observed_at);
    if (login.result === "failure") {
      if (!failures.has(key)) failures.set(key, []);
      failures.get(key).push(time);
    } else if (login.result === "success") {
      const recent = (failures.get(key) ?? []).filter(t => t < time && time - t <= windowSeconds * 1000);
      failures.delete(key);
      if (recent.length >= 3) return {
        detected: true, failures: recent.length, success_at: login.observed_at,
        account_ref: login.account_ref, source_ref: login.source_ref, window_seconds: windowSeconds,
      };
    }
  }
  return { detected: false, failures: 0, success_at: null, account_ref: null, source_ref: null, window_seconds: windowSeconds };
}

function baselineOf(account, loginHistory, windowStart) {
  if (!loginHistory?.available) {
    return { status: "unavailable", hits: 0, days: 0, clusters: 0 };
  }
  const entries = (loginHistory.entries ?? []).filter(
    (entry) => entry.account_ref === account && entry.observed_at < windowStart
  );
  if (entries.length === 0) return { status: "new", hits: 0, days: 0, clusters: 0 };
  const days = new Set(entries.map((entry) => entry.observed_at.slice(0, 10))).size;
  const clusters = new Set(entries.map((entry) => entry.source_ref || "unknown")).size;
  const status = entries.length >= 3 && days >= 2 && clusters <= 2 ? "stable" : "candidate";
  return { status, hits: entries.length, days, clusters };
}

function loginBaselineOf(successfulLogins, loginHistory, windowStart) {
  const accounts = [...new Set(successfulLogins.map((login) => login.account_ref ?? "unknown"))].map(
    (account) => ({ account_ref: account, ...baselineOf(account, loginHistory, windowStart) })
  );
  let status = "unavailable";
  if (loginHistory?.available && accounts.length > 0) {
    if (accounts.some((item) => item.status === "new")) status = "new";
    else if (accounts.some((item) => item.status === "candidate")) status = "candidate";
    else status = "stable";
  }
  return { status, accounts };
}

function impactOf(pairs, reason) {
  return pairs.map(({ action, login }) => ({
    account_ref: action.account_ref ?? null,
    session_ref: action.session_ref ?? null,
    audit_session_ref: action.audit_session_ref ?? null,
    command_class: action.command_class ?? null,
    observed_at: action.observed_at,
    login_evidence_ref: login?.ref ?? null,
    reason,
    evidence_ref: action.ref,
  }));
}

export function evaluateTriage({ caseDocument, packages = {}, rules, loginHistory = { available: false, entries: [] } }) {
  if (!caseDocument || typeof caseDocument.case_id !== "string") {
    throw new TriageRulesError("缺少案件元数据");
  }
  if (!rules || rules.version !== RULES_VERSION) {
    throw new TriageRulesError("规则版本不匹配");
  }
  const hostId = caseDocument.host_id;
  const facts = factsOf(packages);
  const coverage = Object.fromEntries(REQUIRED_GROUPS.map((group) => [group, coverageOf(packages, group)]));
  const clock = Object.fromEntries(REQUIRED_GROUPS.map((group) => [group, clockOf(packages, group)]));
  const gaps = [];
  const counterEvidence = [];

  for (const group of rules.requiredGroups) {
    if (coverage[group] !== "complete") {
      gaps.push({
        code: `coverage_${group}_${coverage[group]}`,
        group,
        detail: `证据组 ${group} 覆盖状态为 ${coverage[group]}`,
        evidence_ref: null,
      });
    }
  }
  if (REQUIRED_GROUPS.some((group) => clock[group] === "skewed")) {
    gaps.push({ code: "clock_skewed", detail: "至少一组证据的时钟不可信", evidence_ref: null });
  }

  const logins = facts.filter((fact) => fact.event_type === "ssh_login");
  const successfulLogins = logins.filter((fact) => fact.result === "success");
  const failedLogins = logins.filter((fact) => fact.result === "failure");
  const signals = {
    source_scopes: scopeCounts(successfulLogins),
    failed_then_success: failedThenSuccess(logins),
    login_baseline: loginBaselineOf(
      successfulLogins,
      loginHistory,
      caseDocument.window?.start ?? ""
    ),
    source_profiles: sourceProfilesOf(logins),
  };
  const completedActions = facts.filter(
    (fact) => fact.event_type === "privilege_action" && fact.result === "success"
  );
  const grants = facts.filter(
    (fact) => fact.event_type === "maintenance_authorization" && fact.result === "success"
  );
  const denials = facts.filter(
    (fact) => fact.event_type === "maintenance_authorization" && fact.result === "failure"
  );
  if (completedActions.length === 0) {
    gaps.push({ code: "no_completed_action", detail: "没有可归属的已完成特权动作", evidence_ref: null });
  }

  if (failedLogins.length > 0) {
    counterEvidence.push({
      code: "failed_logins_present",
      count: failedLogins.length,
      detail: "失败登录只表示尝试，不作为失陷依据",
      evidence_refs: failedLogins.map((fact) => fact.ref),
    });
  }

  const attributed = [];
  const ambiguous = [];
  const unattributed = [];
  const opened = facts.filter(f => f.event_type === "session_open" && f.result === "success");
  const sessionRegistrations = opened.filter(f => f.audit_session_ref);
  const closes = facts.filter(f => f.event_type === "session_close" && f.result === "success");
  for (const action of completedActions) {
    const matches = attributeLogins(
      action,
      successfulLogins,
      sessionRegistrations, closes,
      rules.sessionMapToleranceSeconds
    );
    if (matches.length === 1 && action.account_ref && matches[0].account_ref === action.account_ref) {
      attributed.push({ action, login: matches[0] });
    }
    else if (matches.length > 1) ambiguous.push({ action, logins: matches });
    else unattributed.push({ action });
  }
  if (ambiguous.length > 0) {
    gaps.push({
      code: "ambiguous_session_attribution",
      detail: "同一会话映射到多个登录，无法唯一归属",
      evidence_refs: ambiguous.flatMap((item) => item.logins.map((login) => login.ref)),
    });
  }
  if (unattributed.length > 0) {
    gaps.push({
      code: "actions_without_session",
      count: unattributed.length,
      detail: "存在无法归属到登录的特权动作",
      evidence_refs: unattributed.map((item) => item.action.ref),
    });
  }

  const covered = [];
  const uncovered = [];
  const denied = [];
  const conflicting = [];
  for (const pair of attributed) {
    const granted = grants.find((grant) => covers(grant, pair.action, hostId, rules));
    const deniedByRecord = denials.find((denial) =>
      covers(denial, pair.action, hostId, rules, { requireGrant: false })
    );
    pair.grant = granted;
    pair.denial = deniedByRecord;
    if (granted && deniedByRecord) {
      conflicting.push(pair);
      continue;
    }
    if (deniedByRecord) denied.push(pair);
    else if (granted) covered.push(pair);
    else uncovered.push(pair);
  }
  if (conflicting.length > 0) {
    gaps.push({
      code: "authorization_conflict",
      detail: "同一动作同时被授权与拒绝记录覆盖",
      evidence_refs: conflicting.flatMap(p => [p.login.ref, p.action.ref, p.grant.ref, p.denial.ref]),
    });
  }

  // 缺失的维护材料不能单独支持异常判断。有明确拒绝时仍保留证据供人工复核。
  const blocked = REQUIRED_GROUPS.some(group => coverage[group] !== "complete" || clock[group] === "skewed");
  if (successfulLogins.length === 0) {
    gaps.push({ code: "no_successful_login", detail: "窗口内没有成功登录", evidence_ref: null });
  }
  let verdict = VERDICT.INSUFFICIENT;
  let ruleId = "IR04";
  if (!blocked && attributed.length && !ambiguous.length && !conflicting.length && !unattributed.length) {
    if (uncovered.length) {
      verdict = VERDICT.SUSPECTED;
      ruleId = "IR02";
    } else if (denied.length) {
      verdict = VERDICT.CONFIRMED;
      ruleId = "IR03";
    } else {
      verdict = VERDICT.EXPLAINED;
      ruleId = "IR01";
    }
  }

  const checks = [
    {
      rule_id: "IR01",
      outcome: verdict === VERDICT.EXPLAINED ? "satisfied" : "not_satisfied",
      reason:
        verdict === VERDICT.EXPLAINED
          ? "可信登录、同会话动作与独立授权在账户、动作类别、时间上吻合"
          : "不满足已解释条件",
      evidence_refs: uniqueRefs([
        ...covered.flatMap((pair) => [pair.login.ref, pair.action.ref]),
        ...covered.map(pair => pair.grant.ref),
      ]),
    },
    {
      rule_id: "IR02",
      outcome: verdict === VERDICT.SUSPECTED ? "satisfied" : "not_satisfied",
      reason:
        verdict === VERDICT.SUSPECTED
          ? "存在可信归属但超出已知授权的已完成动作，仍缺独立核实材料"
          : "不满足高度可疑条件",
      evidence_refs: uniqueRefs([
        ...uncovered.flatMap((pair) => [pair.login.ref, pair.action.ref]),
        ...denied.flatMap((pair) => [pair.login.ref, pair.action.ref]),
      ]),
    },
    {
      rule_id: "IR03",
      outcome: verdict === VERDICT.CONFIRMED ? "satisfied" : "not_satisfied",
      reason:
        verdict === VERDICT.CONFIRMED
          ? "同会话已完成动作有独立、可溯源的拒绝授权材料"
          : "缺少独立核实材料，不得升级为已确认",
      evidence_refs: uniqueRefs([
        ...denied.flatMap((pair) => [pair.login.ref, pair.action.ref]),
        ...denied.map(pair => pair.denial.ref),
      ]),
    },
    {
      rule_id: "IR04",
      outcome: verdict === VERDICT.INSUFFICIENT ? "satisfied" : "not_satisfied",
      reason: verdict === VERDICT.INSUFFICIENT ? "证据不足或关键来源冲突" : "当前证据足以作出上述分类",
      evidence_refs: uniqueRefs(gaps.flatMap((gap) => gap.evidence_refs ?? [])),
    },
  ];

  const allowedActions = ["summarize", "human_review"];
  if (coverage.activity !== "complete") allowedActions.push("read_activity");
  if (coverage.maintenance !== "complete") allowedActions.push("read_maintenance");

  const nextActions = {
    [VERDICT.EXPLAINED]: [
      "请核对授权工单与实际执行记录。本案结论仅覆盖调查时间窗内的行为",
      "出现新的登录或特权动作时重新研判",
    ],
    [VERDICT.SUSPECTED]: [
      "向工单负责人核实该会话与动作是否在授权范围内",
      "保全登录、会话和操作审计记录",
      "确认是否存在未登记的变更或授权",
    ],
    [VERDICT.CONFIRMED]: [
      "升级为事件并通知值班负责人",
      "经负责人批准后按预案限制或隔离涉及的账户与会话",
      "保全证据并检查持久化与横向移动迹象",
    ],
    [VERDICT.INSUFFICIENT]: [
      "补充缺失的来源或延长日志保留后重新采集",
      "补充维护授权记录或由值班人员说明",
      "在补证前不对整机安全作出结论",
    ],
  }[verdict];

  const requiredConfirmations = {
    [VERDICT.EXPLAINED]: ["确认授权工单覆盖本案时间窗"],
    [VERDICT.SUSPECTED]: ["由值班人员确认该动作是否经授权"],
    [VERDICT.CONFIRMED]: ["由值班负责人确认处置范围与方式"],
    [VERDICT.INSUFFICIENT]: ["缺失来源、时间窗或授权信息需人工补齐"],
  }[verdict];

  // 每条已完成操作保留独立归属。下标指向本报告完整时间线，证据指针由该行提供。
  const index = new Map(facts.map((fact, i) => [fact, i]));
  const actions = [];
  for (const [status, pairs] of Object.entries({ covered, denied, uncovered, conflict: conflicting,
    ambiguous, unlinked: unattributed })) {
    for (const pair of pairs) actions.push({
      status, action: index.get(pair.action), login: index.get(pair.login) ?? null,
      grant: index.get(pair.grant) ?? null, denial: index.get(pair.denial) ?? null,
    });
  }
  signals.chain = {
    authentication: successfulLogins.length ? "observed" : "not_observed",
    session: opened.length ? "observed" : "not_observed",
    privilege_action: actions.length ? "observed" : "not_observed",
    authorization: grants.length + denials.length ? "observed" : "not_observed",
    session_starts: opened.length, linked_actions: attributed.length,
    unlinked_actions: unattributed.length + ambiguous.length,
    actions: actions.sort((a,b) => a.action - b.action),
  };

  const impactPairs = verdict === VERDICT.CONFIRMED ? denied : verdict === VERDICT.SUSPECTED ? uncovered : [];
  const evidenceRefs = uniqueRefs([
    ...checks.flatMap((check) => check.evidence_refs),
    ...facts.map((fact) => fact.ref),
  ]);

  return {
    verdict,
    rule_id: ruleId,
    rules_version: rules.version,
    checks,
    timeline: timelineOf(facts),
    logins: {
      successful: successfulLogins.map((fact) => ({
        account_ref: fact.account_ref ?? null,
        observed_at: fact.observed_at,
        source_ref: fact.source_ref ?? null,
        session_ref: fact.session_ref ?? null,
        audit_session_ref: fact.audit_session_ref ?? null,
        evidence_ref: fact.ref,
      })),
      failed_count: failedLogins.length,
    },
    actions: {
      completed: completedActions.length,
      attributed: attributed.length,
      covered: covered.length,
      uncovered: uncovered.length,
      denied: denied.length,
      unattributed: unattributed.length,
      ambiguous: ambiguous.length,
    },
    authorizations: {
      grants: grants.length,
      denials: denials.length,
    },
    signals,
    coverage,
    clock,
    impact_scope: impactOf(impactPairs, verdict),
    gaps,
    counter_evidence: counterEvidence,
    required_confirmations: requiredConfirmations,
    next_actions: nextActions,
    allowed_actions: allowedActions,
    evidence_refs: evidenceRefs,
  };
}
