// 应急案件状态库：报告按 (host, case, revision, rules_version) 去重；
// 人工确认/重开单独留痕；游标只前进不倒退；旧版晚到不改写最新状态。

import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";

import { nowIso } from "../store.mjs";

const MIGRATION_SQL = `
CREATE TABLE IF NOT EXISTS triage_attempts (
  attempt_id TEXT PRIMARY KEY,
  app_run_id TEXT NOT NULL,
  host_id TEXT NOT NULL,
  case_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  rules_version TEXT NOT NULL,
  run_status TEXT NOT NULL DEFAULT 'running',
  error_class TEXT,
  message TEXT,
  report_id TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  trigger_context TEXT,
  UNIQUE (host_id, case_id, revision, rules_version)
);

CREATE TABLE IF NOT EXISTS triage_reports (
  report_id TEXT PRIMARY KEY,
  host_id TEXT NOT NULL,
  case_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  rules_version TEXT NOT NULL,
  verdict TEXT NOT NULL,
  report_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (host_id, case_id, revision, rules_version)
);

CREATE TABLE IF NOT EXISTS triage_manual_actions (
  action_id TEXT PRIMARY KEY,
  host_id TEXT NOT NULL,
  case_id TEXT NOT NULL,
  action TEXT NOT NULL,
  operator_ref TEXT NOT NULL,
  reason TEXT,
  based_on_revision INTEGER,
  from_status TEXT,
  to_status TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS triage_case_state (
  host_id TEXT NOT NULL,
  case_id TEXT NOT NULL,
  status TEXT NOT NULL,
  latest_revision INTEGER NOT NULL,
  latest_verdict TEXT,
  reopen_reason TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (host_id, case_id)
);

CREATE TABLE IF NOT EXISTS triage_cursor (
  host_id TEXT PRIMARY KEY,
  last_publish_seq INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS triage_rpc_calls (
  call_id TEXT PRIMARY KEY,
  attempt_id TEXT NOT NULL,
  method TEXT NOT NULL,
  status INTEGER,
  evidence_id TEXT,
  duration_ms INTEGER,
  user_agent TEXT,
  error_class TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS triage_model_calls (
  call_id TEXT PRIMARY KEY,
  attempt_id TEXT NOT NULL,
  model TEXT,
  response_id TEXT,
  action TEXT,
  outcome TEXT NOT NULL,
  error_class TEXT,
  usage_json TEXT,
  started_at TEXT,
  finished_at TEXT
);

CREATE INDEX IF NOT EXISTS ix_triage_attempts_case ON triage_attempts (host_id, case_id);
CREATE INDEX IF NOT EXISTS ix_triage_reports_case ON triage_reports (host_id, case_id, revision);
CREATE INDEX IF NOT EXISTS ix_triage_manual_case ON triage_manual_actions (host_id, case_id);
CREATE INDEX IF NOT EXISTS ix_triage_rpc_attempt ON triage_rpc_calls (attempt_id);
CREATE INDEX IF NOT EXISTS ix_triage_model_attempt ON triage_model_calls (attempt_id);
`;

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export class TriageStore {
  constructor(dbPath) {
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA busy_timeout = 10000;");
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec(MIGRATION_SQL);
  }

  close() {
    this.db.close();
  }

  beginAttempt({
    appRunId,
    hostId,
    caseId,
    revision,
    rulesVersion,
    startedAt = nowIso(),
    trigger = null,
  }) {
    const attemptId = randomUUID();
    const result = this.db
      .prepare(
        `INSERT OR IGNORE INTO triage_attempts
           (attempt_id, app_run_id, host_id, case_id, revision, rules_version, run_status, started_at, trigger_context)
         VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?)`
      )
      .run(
        attemptId,
        appRunId,
        hostId,
        caseId,
        revision,
        rulesVersion,
        startedAt,
        trigger ? JSON.stringify(trigger) : null
      );
    const attempt = this.db
      .prepare(
        "SELECT * FROM triage_attempts WHERE host_id = ? AND case_id = ? AND revision = ? AND rules_version = ?"
      )
      .get(hostId, caseId, revision, rulesVersion);
    const report = this.getReport({ hostId, caseId, revision, rulesVersion });
    return {
      attemptId: attempt.attempt_id,
      existing: result.changes === 0,
      attempt,
      report,
    };
  }

  recordOutcome({
    attemptId,
    hostId,
    caseId,
    revision,
    rulesVersion,
    reportDocument,
    publishSeq = null,
    rpcCalls = [],
    modelCalls = [],
    now = nowIso(),
  }) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const existing = this.getReport({ hostId, caseId, revision, rulesVersion });
      if (existing) {
        this.db.exec("COMMIT");
        return { reportId: existing.report_id, duplicate: true, report: existing.report };
      }
      const reportId = reportDocument.report_id;
      this.db
        .prepare(
          `INSERT INTO triage_reports
             (report_id, host_id, case_id, revision, rules_version, verdict, report_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          reportId,
          hostId,
          caseId,
          revision,
          rulesVersion,
          reportDocument.verdict,
          JSON.stringify(reportDocument),
          now
        );
      this.db
        .prepare(
          "UPDATE triage_attempts SET run_status = 'success', finished_at = ?, report_id = ? WHERE attempt_id = ?"
        )
        .run(now, reportId, attemptId);

      const state = this.getCaseState({ hostId, caseId });
      if (!state) {
        this.db
          .prepare(
            `INSERT INTO triage_case_state
               (host_id, case_id, status, latest_revision, latest_verdict, reopen_reason, updated_at)
             VALUES (?, ?, 'open', ?, ?, NULL, ?)`
          )
          .run(hostId, caseId, revision, reportDocument.verdict, now);
      } else if (revision >= state.latest_revision) {
        const reopened = state.status === "closed" ? "new_material" : state.reopen_reason;
        this.db
          .prepare(
            `UPDATE triage_case_state
               SET status = ?, latest_revision = ?, latest_verdict = ?, reopen_reason = ?, updated_at = ?
             WHERE host_id = ? AND case_id = ?`
          )
          .run(
            state.status === "closed" ? "open" : state.status,
            revision,
            reportDocument.verdict,
            reopened,
            now,
            hostId,
            caseId
          );
      }

      if (Number.isInteger(publishSeq)) {
        const cursor = this.getCursor(hostId);
        if (!cursor || publishSeq > cursor.last_publish_seq) {
          this.db
            .prepare(
              `INSERT INTO triage_cursor (host_id, last_publish_seq, updated_at) VALUES (?, ?, ?)
               ON CONFLICT(host_id) DO UPDATE SET last_publish_seq = excluded.last_publish_seq, updated_at = excluded.updated_at`
            )
            .run(hostId, publishSeq, now);
        }
      }

      for (const call of rpcCalls) {
        this.db
          .prepare(
            `INSERT OR REPLACE INTO triage_rpc_calls
               (call_id, attempt_id, method, status, evidence_id, duration_ms, user_agent, error_class, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            call.call_id,
            attemptId,
            call.method,
            call.status ?? null,
            call.evidence_id ?? null,
            call.duration_ms ?? null,
            call.user_agent ?? null,
            call.error_class ?? null,
            now
          );
      }
      for (const call of modelCalls) {
        this.db
          .prepare(
            `INSERT OR REPLACE INTO triage_model_calls
               (call_id, attempt_id, model, response_id, action, outcome, error_class, usage_json, started_at, finished_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            call.call_id,
            attemptId,
            call.model ?? null,
            call.response_id ?? null,
            call.action ?? null,
            call.outcome ?? "ok",
            call.error_class ?? null,
            call.usage === undefined || call.usage === null ? null : JSON.stringify(call.usage),
            call.started_at ?? null,
            call.finished_at ?? null
          );
      }

      this.db.exec("COMMIT");
      return { reportId, duplicate: false, report: reportDocument };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  recordFailure({ attemptId, errorClass, message, now = nowIso() }) {
    this.db
      .prepare(
        "UPDATE triage_attempts SET run_status = 'failed', error_class = ?, message = ?, finished_at = ? WHERE attempt_id = ?"
      )
      .run(errorClass ?? null, message ?? null, now, attemptId);
  }

  recordManualAction({
    hostId,
    caseId,
    action,
    operatorRef,
    reason,
    basedOnRevision,
    now = nowIso(),
  }) {
    if (action !== "confirm" && action !== "reopen") {
      throw new Error("action 只能是 confirm 或 reopen");
    }
    if (!Number.isSafeInteger(basedOnRevision) || basedOnRevision < 1) {
      throw new Error("basedOnRevision must be a positive integer revision");
    }
    const toStatus = action === "confirm" ? "closed" : "open";
    const actionId = `ma-${randomUUID()}`;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const state = this.getCaseState({ hostId, caseId });
      if (!state) throw new Error("案件状态不存在");
      if (state.latest_revision !== basedOnRevision) {
        throw new Error("revision conflict: review the latest case revision");
      }
      this.db
        .prepare(
          `INSERT INTO triage_manual_actions
             (action_id, host_id, case_id, action, operator_ref, reason, based_on_revision, from_status, to_status, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          actionId,
          hostId,
          caseId,
          action,
          operatorRef,
          reason ?? null,
          basedOnRevision ?? null,
          state.status,
          toStatus,
          now
        );
      this.db
        .prepare(
          "UPDATE triage_case_state SET status = ?, reopen_reason = ?, updated_at = ? WHERE host_id = ? AND case_id = ?"
        )
        .run(toStatus, action === "reopen" ? reason ?? null : state.reopen_reason, now, hostId, caseId);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return this.getCaseState({ hostId, caseId });
  }

  getReport({ hostId, caseId, revision, rulesVersion }) {
    const row = this.db
      .prepare(
        `SELECT * FROM triage_reports
         WHERE host_id = ? AND case_id = ? AND revision = ? AND rules_version = ?`
      )
      .get(hostId, caseId, revision, rulesVersion);
    return row ? { ...row, report: parseJson(row.report_json) } : null;
  }

  getLatestReport({ hostId, caseId }) {
    const row = this.db
      .prepare(
        "SELECT * FROM triage_reports WHERE host_id = ? AND case_id = ? ORDER BY revision DESC LIMIT 1"
      )
      .get(hostId, caseId);
    return row ? { ...row, report: parseJson(row.report_json) } : null;
  }

  listReports({ hostId, caseId, limit = 100 }) {
    return this.db
      .prepare(
        "SELECT * FROM triage_reports WHERE host_id = ? AND case_id = ? ORDER BY revision ASC LIMIT ?"
      )
      .all(hostId, caseId, limit)
      .map((row) => ({ ...row, report: parseJson(row.report_json) }));
  }

  listAllReports({ hostId, limit = 1000 }) {
    return this.db
      .prepare("SELECT * FROM triage_reports WHERE host_id = ? ORDER BY created_at ASC, revision ASC LIMIT ?")
      .all(hostId, limit)
      .map((row) => ({ ...row, report: parseJson(row.report_json) }));
  }

  // 登录基线：从已提交报告的时间线提取历史成功登录（不含当前案件）。
  priorLoginObservations({ hostId, before }) {
    const reports = this.listAllReports({ hostId });
    const entries = [];
    const seen = new Set();
    for (const row of reports) {
      for (const item of row.report?.timeline ?? []) {
        if (item.event_type !== "ssh_login" || item.result !== "success") continue;
        if (!item.observed_at || (before && item.observed_at >= before)) continue;
        const account = item.account_ref ?? "unknown";
        const source = item.source_ref ?? null;
        const key = `${item.observed_at}|${account}|${source ?? ""}`;
        if (seen.has(key)) continue;
        seen.add(key);
        entries.push({ account_ref: account, source_ref: source, observed_at: item.observed_at });
      }
    }
    return { available: reports.length > 0, entries };
  }

  getCaseState({ hostId, caseId }) {
    return (
      this.db
        .prepare("SELECT * FROM triage_case_state WHERE host_id = ? AND case_id = ?")
        .get(hostId, caseId) ?? null
    );
  }

  listManualActions({ hostId, caseId }) {
    return this.db
      .prepare(
        "SELECT * FROM triage_manual_actions WHERE host_id = ? AND case_id = ? ORDER BY created_at ASC"
      )
      .all(hostId, caseId);
  }

  getAttempt(attemptId) {
    return this.db.prepare("SELECT * FROM triage_attempts WHERE attempt_id = ?").get(attemptId) ?? null;
  }

  getCursor(hostId) {
    return this.db.prepare("SELECT * FROM triage_cursor WHERE host_id = ?").get(hostId) ?? null;
  }

  listRpcCalls(attemptId) {
    return this.db
      .prepare("SELECT * FROM triage_rpc_calls WHERE attempt_id = ? ORDER BY created_at, call_id")
      .all(attemptId);
  }

  listModelCalls(attemptId) {
    return this.db
      .prepare("SELECT * FROM triage_model_calls WHERE attempt_id = ? ORDER BY call_id")
      .all(attemptId);
  }
}
