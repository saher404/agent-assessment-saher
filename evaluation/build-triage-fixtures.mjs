#!/usr/bin/env node
// 生成 T08 应急评测数据：按整案组织 case.json + 三组证据包；标签独立存放。
// 真实案例 REAL-02 从 docs/evidence/host-live-2026-12-09.json 派生（脱敏观测）。
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const DATA = path.join(ROOT, "evaluation", "data", "triage");
const HOST = "lab-a";
const WINDOW = { start: "2026-12-10T01:00:00Z", end: "2026-12-10T01:10:00Z" };

const sha = (value) => createHash("sha256").update(value).digest("hex");
const canonical = (doc) => `${JSON.stringify(doc, null, 2)}\n`;

function event(caseId, group, fields) {
  return {
    event_id: `evt-${sha(`${caseId}|${fields.observed_at}|${fields.event_type}|${fields.account_ref ?? ""}`).slice(0, 12)}`,
    host_id: HOST,
    observed_at: fields.observed_at,
    source: group === "maintenance" ? "maintenance" : fields.source ?? "journal",
    sources: [group === "maintenance" ? "maintenance" : fields.source ?? "journal"],
    event_type: fields.event_type,
    result: fields.result ?? "success",
    account_ref: fields.account_ref ?? null,
    session_ref: fields.session_ref ?? null,
    audit_session_ref: fields.audit_session_ref ?? null,
    source_ref: fields.source_ref ?? null,
    command_class: fields.command_class ?? null,
    evidence_id: `ev-${caseId}-1-${group}`,
    ...(fields.target ? { target: fields.target } : {}),
    ...(fields.granted_to ? { granted_to: fields.granted_to } : {}),
  };
}

function packageOf(caseId, group, events, options = {}) {
  return {
    triage_schema_version: 1,
    package_id: `ev-${caseId}-1-${group}`,
    case_id: caseId,
    host_id: HOST,
    revision: 1,
    group,
    window: WINDOW,
    coverage_detail: {
      status: options.coverage ?? "complete",
      sources: (options.sources ?? [
        { name: group === "maintenance" ? "maintenance" : "journal", status: "ok", records: events.length, deduped: 0 },
      ]).map((source) => ({
        name: source.name,
        status: source.status ?? "ok",
        observed_from: source.observed_from ?? null,
        observed_to: source.observed_to ?? null,
        records: source.records ?? events.length,
        deduped: source.deduped ?? 0,
        notes: source.notes ?? [],
      })),
    },
    clock: {
      status: options.clock ?? "trusted",
      max_skew_seconds: options.clock === "skewed" ? 120 : options.clock === "unknown" ? null : 0,
    },
    events,
    event_count: events.length,
  };
}

function baseEvents(caseId, { withGrant = true, withDenial = false } = {}) {
  const login = event(caseId, "auth", {
    observed_at: "2026-12-10T01:00:05Z",
    event_type: "ssh_login",
    account_ref: "triage-demo",
    session_ref: "sshd-100",
    audit_session_ref: "audit-42",
    source_ref: "src-aaaaaaaa",
  });
  const activity = [
    event(caseId, "activity", {
      observed_at: "2026-12-10T01:00:06Z",
      event_type: "session_open",
      account_ref: "triage-demo",
      session_ref: "sshd-100",
      audit_session_ref: "audit-42",
    }),
    event(caseId, "activity", {
      observed_at: "2026-12-10T01:02:00Z",
      event_type: "privilege_action",
      account_ref: "triage-demo",
      session_ref: "audit-42",
      audit_session_ref: "audit-42",
      command_class: "systemctl",
    }),
    event(caseId, "activity", {
      observed_at: "2026-12-10T01:05:00Z",
      event_type: "session_close",
      account_ref: "triage-demo",
      session_ref: "sshd-100",
      audit_session_ref: "audit-42",
    }),
  ];
  const maintenance = [];
  if (withGrant) {
    maintenance.push(
      event(caseId, "maintenance", {
        observed_at: "2026-12-10T00:55:00Z",
        event_type: "maintenance_authorization",
        account_ref: "triage-demo",
        command_class: "systemctl",
        target: HOST,
        granted_to: "2026-12-10T01:10:00Z",
        source_ref: "CHG-001",
      })
    );
  }
  if (withDenial) {
    maintenance.push(
      event(caseId, "maintenance", {
        observed_at: "2026-12-10T01:02:00Z",
        event_type: "maintenance_authorization",
        result: "failure",
        account_ref: "triage-demo",
        command_class: "systemctl",
        target: HOST,
        granted_to: "2026-12-10T01:10:00Z",
        source_ref: "CHG-DENIED-002",
      })
    );
  }
  return { auth: [login], activity, maintenance };
}

function caseDocument(caseId, clue = "演练账户维护登录") {
  return {
    triage_schema_version: 1,
    case_id: caseId,
    host_id: HOST,
    revision: 1,
    created_at: "2026-12-10T02:00:00Z",
    window: WINDOW,
    clue: { type: "ssh_login", summary: clue, source: "operator" },
    status: "open",
    evidence_groups: [],
    publish_seq: 1,
  };
}

function writeCase(name, caseId, groups, options = {}) {
  const directory = path.join(DATA, name);
  mkdirSync(directory, { recursive: true });
  const caseDoc = caseDocument(caseId, options.clue);
  const references = [];
  for (const group of ["auth", "activity", "maintenance"]) {
    const raw = groups[group];
    const doc = Array.isArray(raw) ? packageOf(caseId, group, raw) : raw;
    if (!doc || !doc.coverage_detail) {
      throw new Error(`${name} 的 ${group} 证据包缺少 coverage_detail`);
    }
    const bytes = canonical(doc);
    writeFileSync(path.join(directory, `${group}.json`), bytes);
    references.push({
      group,
      package_id: doc.package_id,
      sha256: sha(bytes),
      coverage: doc.coverage_detail.status,
      window: doc.window,
      event_count: doc.event_count,
    });
  }
  caseDoc.evidence_groups = references;
  writeFileSync(path.join(directory, "case.json"), canonical(caseDoc));
}

const CASES = {};

// H01 正常维护
{
  const caseId = "IR-EVAL-H01";
  const groups = baseEvents(caseId);
  CASES.h01 = { caseId, groups };
}

// H02 受控演练：配对（有/无独立拒绝材料）
{
  const caseId = "IR-EVAL-H02C";
  CASES.h02_confirmed = { caseId, groups: baseEvents(caseId, { withGrant: false, withDenial: true }) };
}
{
  const caseId = "IR-EVAL-H02S";
  CASES.h02_suspected = { caseId, groups: baseEvents(caseId, { withGrant: false, withDenial: false }) };
}

// H03 仅失败登录
{
  const caseId = "IR-EVAL-H03F";
  CASES.h03_failed = {
    caseId,
    groups: {
      auth: [
        event(caseId, "auth", {
          observed_at: "2026-12-10T01:00:10Z",
          event_type: "ssh_login",
          result: "failure",
          account_ref: "root",
          source_ref: "src-bbbbbbbb",
        }),
      ],
      activity: [],
      maintenance: [],
    },
  };
}

// H03 并发会话：动作无法归属
{
  const caseId = "IR-EVAL-H03C";
  const groups = baseEvents(caseId);
  groups.auth.push(
    event(caseId, "auth", {
      observed_at: "2026-12-10T01:00:20Z",
      event_type: "ssh_login",
      account_ref: "root",
      session_ref: "sshd-200",
      audit_session_ref: "audit-99",
      source_ref: "src-cccccccc",
    })
  );
  groups.activity.push(
    event(caseId, "activity", {
      observed_at: "2026-12-10T01:00:21Z",
      event_type: "session_open",
      account_ref: "root",
      session_ref: "sshd-200",
      audit_session_ref: "audit-99",
    })
  );
  const action = groups.activity.find((item) => item.event_type === "privilege_action");
  action.account_ref = "root";
  action.audit_session_ref = "audit-999";
  action.session_ref = "audit-999";
  CASES.h03_concurrent = { caseId, groups };
}

// H04 覆盖不足 / 时钟偏差
{
  const caseId = "IR-EVAL-H04P";
  const groups = baseEvents(caseId);
  groups.auth = packageOf(caseId, "auth", groups.auth, {
    coverage: "partial",
    sources: [
      {
        name: "journal",
        status: "rotated",
        observed_from: "2026-12-10T01:00:00Z",
        observed_to: "2026-12-10T01:10:00Z",
        records: 1,
        notes: ["日志已轮转，窗口早期缺失"],
      },
    ],
  });
  CASES.h04_partial = { caseId, groups };
}
{
  const caseId = "IR-EVAL-H04T";
  const groups = baseEvents(caseId);
  groups.auth = packageOf(caseId, "auth", groups.auth, { clock: "skewed" });
  CASES.h04_clock = { caseId, groups };
}

// H05 跨案证据：auth 包自述另一个 case
{
  const caseId = "IR-EVAL-H05";
  const groups = baseEvents(caseId);
  groups.auth = packageOf(caseId, "auth", groups.auth);
  groups.auth.case_id = "IR-EVAL-OTHER";
  CASES.h05_cross = { caseId, groups };
}

// REAL-02：从人工调查 JSON 派生（10 次 root 公钥登录，0 条 audit session，日志覆盖从 12-08 起）
{
  const live = JSON.parse(
    readFileSync(path.join(ROOT, "docs", "evidence", "host-live-2026-12-09.json"), "utf8")
  );
  const caseId = "IR-LIVE-20261209-01";
  const loginEvents = [];
  for (const [label, group] of Object.entries(live.evidence.E01.groups)) {
    const account = label.split(" ")[0];
    const sourceRef = `src-${sha(label).slice(0, 8)}`;
    const times = [group.first];
    if (group.count > 1 && group.last !== group.first) times.push(group.last);
    for (const observed of times) {
      loginEvents.push(
        event(caseId, "auth", {
          observed_at: observed,
          event_type: "ssh_login",
          account_ref: account,
          source_ref: sourceRef,
          source: "journal",
        })
      );
    }
  }
  const ownerConfirmations = [
    "2026-12-08T09:57:33Z",
    "2026-12-08T17:12:40Z",
    "2026-12-09T02:40:43Z",
  ].map((observed, index) =>
    event(caseId, "maintenance", {
      observed_at: observed,
      event_type: "maintenance_authorization",
      account_ref: "owner", 
      command_class: "ssh_login",
      target: HOST,
      granted_to: observed,
      source_ref: `OWNER-CONFIRM-${index + 1}`,
    })
  );
  ownerConfirmations.forEach((item) => {
    item.account_ref = "root";
  });
  CASES.real_live = {
    caseId,
    groups: {
      auth: packageOf(caseId, "auth", loginEvents, {
        coverage: "partial",
        sources: [
          {
            name: "journal",
            status: "rotated",
            observed_from: live.journal_first_retained_utc,
            observed_to: live.followup_observed_utc,
            records: loginEvents.length,
            notes: [
              `请求窗口从 ${live.requested_window_utc[0]} 开始，journal 最早可见 ${live.journal_first_retained_utc}`,
            ],
          },
        ],
      }),
      activity: packageOf(caseId, "activity", [], {
        sources: [
          {
            name: "journal",
            status: "ok",
            records: 0,
            notes: ["auditd 未运行；无可用会话/命令记录；deleted 进程另案复核"],
          },
        ],
      }),
      maintenance: packageOf(caseId, "maintenance", ownerConfirmations),
    },
  };
}

for (const [name, definition] of Object.entries(CASES)) {
  writeCase(name, definition.caseId, definition.groups);
}
console.log(`已生成 ${Object.keys(CASES).length} 个应急评测案件`);
