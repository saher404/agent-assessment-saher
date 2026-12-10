// 发现生命周期与故障恢复（T05）。
//
// 不变量：
// - 决策幂等键 = 资产键 + snapshot_id + policy_version + rules_version（唯一约束）。
// - 同一资产最多一个打开周期（SQLite 部分唯一索引）。
// - 水位检查与状态变更在同一事务内完成；旧批次只留历史观测，不倒车。
// - report_jobs 与业务写入同事务提交，崩溃后可从已提交数据重建报告。

import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";

const MIGRATION_SQL = readFileSync(new URL("./migrations/001.sql", import.meta.url), "utf8");
const MIGRATION_SQL_2 = readFileSync(new URL("./migrations/002.sql", import.meta.url), "utf8");

export function nowIso(date = new Date()) {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function shortHash(...parts) {
  return createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 16);
}

function parseJsonOr(value, fallback) {
  try {
    return value ? JSON.parse(value) : fallback;
  } catch {
    return fallback;
  }
}

export class Store {
  constructor(dbPath) {
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA busy_timeout = 10000;");
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.#migrate();
  }

  #migrate() {
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);"
    );
    const applied = this.db.prepare("SELECT version FROM schema_migrations WHERE version = 1").get();
    if (applied) {
      this.#migrateAnalysis();
      return;
    }
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.exec(MIGRATION_SQL);
      this.db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (1, ?)").run(nowIso());
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    this.#migrateAnalysis();
  }

  #migrateAnalysis() {
    const applied = this.db.prepare("SELECT version FROM schema_migrations WHERE version = 2").get();
    if (applied) return;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.exec(MIGRATION_SQL_2);
      this.db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (2, ?)").run(nowIso());
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  close() {
    this.db.close();
  }

  // ---------------------------------------------------------------- attempts

  createAttempt({ appRunId, startedAt = nowIso(), trigger = null }) {
    const attemptId = randomUUID();
    this.db
      .prepare(
        "INSERT INTO attempts (attempt_id, app_run_id, started_at, run_status, trigger_context) VALUES (?, ?, ?, 'running', ?)"
      )
      .run(attemptId, appRunId, startedAt, trigger === null ? null : JSON.stringify(trigger));
    return attemptId;
  }

  finishAttempt({
    attemptId,
    runStatus,
    errorClass = null,
    message = null,
    snapshotId = null,
    snapshotSha256 = null,
    policyVersion = null,
    rulesVersion = null,
    finishedAt = nowIso(),
  }) {
    this.db
      .prepare(
        `UPDATE attempts
            SET finished_at = ?, run_status = ?, error_class = ?, message = ?,
                snapshot_id = COALESCE(?, snapshot_id),
                snapshot_sha256 = COALESCE(?, snapshot_sha256),
                policy_version = COALESCE(?, policy_version),
                rules_version = COALESCE(?, rules_version)
          WHERE attempt_id = ?`
      )
      .run(finishedAt, runStatus, errorClass, message, snapshotId, snapshotSha256, policyVersion, rulesVersion, attemptId);
  }

  recordIncompleteAttempt({
    appRunId,
    errorClass,
    message = null,
    trigger = null,
    startedAt = nowIso(),
    finishedAt = nowIso(),
  }) {
    const attemptId = randomUUID();
    this.db
      .prepare(
        `INSERT INTO attempts
           (attempt_id, app_run_id, started_at, finished_at, run_status, error_class, message, trigger_context)
         VALUES (?, ?, ?, ?, 'incomplete', ?, ?, ?)`
      )
      .run(attemptId, appRunId, startedAt, finishedAt, errorClass, message, trigger === null ? null : JSON.stringify(trigger));
    return attemptId;
  }

  // ---------------------------------------------------------------- 生命周期

  #applyLifecycle(check, snapshot, now) {
    const assetKey = check.asset_key;
    const open = this.db
      .prepare("SELECT * FROM findings WHERE asset_key = ? AND status = 'open'")
      .get(assetKey);

    if (check.verdict === "VIOLATION") {
      if (!open) {
        const previous = this.db
          .prepare("SELECT finding_id, cycle FROM findings WHERE asset_key = ? ORDER BY cycle DESC LIMIT 1")
          .get(assetKey);
        const cycle = (previous?.cycle ?? 0) + 1;
        const findingId = `f-${shortHash(assetKey, cycle, snapshot.snapshot_id)}`;
        this.db
          .prepare(
            `INSERT INTO findings
               (finding_id, asset_key, check_id, status, cycle, opened_at, opened_snapshot_id,
                last_snapshot_id, policy_version, previous_finding_id)
             VALUES (?, ?, ?, 'open', ?, ?, ?, ?, ?, ?)`
          )
          .run(
            findingId,
            assetKey,
            check.check_id,
            cycle,
            now,
            snapshot.snapshot_id,
            snapshot.snapshot_id,
            check.policy_version,
            previous?.finding_id ?? null
          );
        return { transition: "opened", findingId };
      }
      this.db
        .prepare("UPDATE findings SET last_snapshot_id = ?, review_reason = NULL WHERE finding_id = ?")
        .run(snapshot.snapshot_id, open.finding_id);
      return { transition: "updated", findingId: open.finding_id };
    }

    if (!open) {
      return { transition: "none", findingId: null };
    }

    if (check.verdict === "REVIEW") {
      this.db
        .prepare("UPDATE findings SET last_snapshot_id = ?, review_reason = ? WHERE finding_id = ?")
        .run(snapshot.snapshot_id, "review_insufficient_evidence", open.finding_id);
      return { transition: "kept", findingId: open.finding_id };
    }

    // PASS：事务内重新核对策略可比性与关闭资格，避免先读到的 prior 过期。
    if (open.policy_version !== check.policy_version) {
      this.db
        .prepare("UPDATE findings SET last_snapshot_id = ?, review_reason = ? WHERE finding_id = ?")
        .run(snapshot.snapshot_id, "policy_version_changed", open.finding_id);
      return { transition: "kept", findingId: open.finding_id };
    }
    const evidence = {
      before: {
        snapshot_id: open.opened_snapshot_id,
        last_snapshot_id: open.last_snapshot_id,
        policy_version: open.policy_version,
      },
      after: { snapshot_id: snapshot.snapshot_id, policy_version: check.policy_version },
      rule_ids: check.rule_ids,
    };
    this.db
      .prepare(
        `UPDATE findings
            SET status = 'closed', closed_at = ?, closed_snapshot_id = ?,
                last_snapshot_id = ?, close_evidence_json = ?, review_reason = NULL
          WHERE finding_id = ?`
      )
      .run(now, snapshot.snapshot_id, snapshot.snapshot_id, JSON.stringify(evidence), open.finding_id);
    return { transition: "closed", findingId: open.finding_id };
  }

  // 入参 evaluation 形如 rules.evaluate() 的返回值，外加 snapshot 元数据。
  // rpcCalls / modelCalls 与业务写入同事务提交，报告可追溯且崩溃后一致。
  applyEvaluation({ attemptId, evaluation, now = nowIso(), rpcCalls = [], modelCalls = [] }) {
    const snapshot = evaluation.snapshot;
    if (!snapshot || !snapshot.snapshot_id) throw new Error("evaluation.snapshot 缺少 snapshot_id");
    const results = [];
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const check of evaluation.checks) {
        const existing = this.db
          .prepare(
            `SELECT observation_id, transition FROM observations
              WHERE asset_key = ? AND snapshot_id = ? AND policy_version = ? AND rules_version = ?`
          )
          .get(check.asset_key, snapshot.snapshot_id, check.policy_version, check.rules_version);
        if (existing) {
          results.push({ asset_key: check.asset_key, transition: "duplicate", finding_id: null, stale: false });
          continue;
        }

        const watermark = this.db
          .prepare("SELECT seq FROM watermarks WHERE asset_key = ?")
          .get(check.asset_key);
        const stale = watermark ? snapshot.seq <= watermark.seq : false;

        let transition = "none";
        let findingId = null;
        if (!stale) {
          const outcome = this.#applyLifecycle(check, snapshot, now);
          transition = outcome.transition;
          findingId = outcome.findingId;
        }

        this.db
          .prepare(
            `INSERT INTO observations
               (attempt_id, asset_key, check_id, snapshot_id, seq, observed_at, verdict, rule_ids,
                policy_version, rules_version, applied, transition, finding_id, payload_json)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            attemptId,
            check.asset_key,
            check.check_id,
            snapshot.snapshot_id,
            snapshot.seq,
            now,
            check.verdict,
            JSON.stringify(check.rule_ids ?? []),
            check.policy_version,
            check.rules_version,
            stale ? 0 : 1,
            transition,
            findingId,
            JSON.stringify(check)
          );

        if (!stale) {
          this.db
            .prepare(
              `INSERT INTO watermarks (asset_key, seq, updated_at) VALUES (?, ?, ?)
               ON CONFLICT(asset_key) DO UPDATE SET seq = excluded.seq, updated_at = excluded.updated_at`
            )
            .run(check.asset_key, snapshot.seq, now);
        }
        results.push({ asset_key: check.asset_key, transition, finding_id: findingId, stale });
      }

      for (const call of rpcCalls) {
        this.db
          .prepare(
            `INSERT OR REPLACE INTO rpc_calls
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
            `INSERT OR REPLACE INTO model_calls
               (call_id, attempt_id, model, response_id, outcome, error_class, usage_json, started_at, finished_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            call.call_id,
            attemptId,
            call.model ?? null,
            call.response_id ?? null,
            call.outcome ?? "ok",
            call.error_class ?? null,
            call.usage === undefined || call.usage === null ? null : JSON.stringify(call.usage),
            call.started_at ?? null,
            call.finished_at ?? null
          );
      }

      for (const format of ["json", "md"]) {
        this.db
          .prepare(
            "INSERT OR IGNORE INTO report_jobs (attempt_id, format, status, created_at) VALUES (?, ?, 'pending', ?)"
          )
          .run(attemptId, format, now);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return results;
  }

  // ---------------------------------------------------------------- 查询

  // 模型研判与尝试关联：分析失败不影响已提交的规则结论。
  recordAnalysis({ attemptId, analysis = null, errorClass = null, message = null, modelCall = null, now = nowIso() }) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare(
          `INSERT OR REPLACE INTO attempt_analysis
             (attempt_id, analysis_json, error_class, message, created_at)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(
          attemptId,
          analysis === null ? null : JSON.stringify(analysis),
          errorClass ?? null,
          message ?? null,
          now
        );
      if (modelCall) {
        this.db
          .prepare(
            `INSERT OR REPLACE INTO model_calls
               (call_id, attempt_id, model, response_id, outcome, error_class, usage_json, started_at, finished_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            modelCall.call_id,
            attemptId,
            modelCall.model ?? null,
            modelCall.response_id ?? null,
            modelCall.outcome ?? "ok",
            modelCall.error_class ?? null,
            modelCall.usage === undefined || modelCall.usage === null ? null : JSON.stringify(modelCall.usage),
            modelCall.started_at ?? null,
            modelCall.finished_at ?? null
          );
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  getAnalysis(attemptId) {
    const row = this.db.prepare("SELECT * FROM attempt_analysis WHERE attempt_id = ?").get(attemptId);
    if (!row) return null;
    return {
      analysis: row.analysis_json ? parseJsonOr(row.analysis_json, null) : null,
      error_class: row.error_class,
      message: row.message,
    };
  }

  // 不完整运行（网关/模型失败）只记录诊断信息，不触碰发现与水位。
  recordDiagnostics({ attemptId, rpcCalls = [], modelCalls = [] }) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const call of rpcCalls) {
        this.db
          .prepare(
            `INSERT OR REPLACE INTO rpc_calls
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
            nowIso()
          );
      }
      for (const call of modelCalls) {
        this.db
          .prepare(
            `INSERT OR REPLACE INTO model_calls
               (call_id, attempt_id, model, response_id, outcome, error_class, usage_json, started_at, finished_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            call.call_id,
            attemptId,
            call.model ?? null,
            call.response_id ?? null,
            call.outcome ?? "ok",
            call.error_class ?? null,
            call.usage === undefined || call.usage === null ? null : JSON.stringify(call.usage),
            call.started_at ?? null,
            call.finished_at ?? null
          );
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  priorByAsset() {
    const rows = this.db
      .prepare("SELECT asset_key, policy_version FROM findings WHERE status = 'open'")
      .all();
    const map = {};
    for (const row of rows) {
      map[row.asset_key] = { open: true, policy_version: row.policy_version, asset_key: row.asset_key };
    }
    return map;
  }

  getFinding(findingId) {
    return this.db.prepare("SELECT * FROM findings WHERE finding_id = ?").get(findingId) ?? null;
  }

  getOpenFinding(assetKey) {
    return (
      this.db.prepare("SELECT * FROM findings WHERE asset_key = ? AND status = 'open'").get(assetKey) ?? null
    );
  }

  listFindings() {
    return this.db.prepare("SELECT * FROM findings ORDER BY asset_key, cycle").all();
  }

  countOpenFindings() {
    return this.db.prepare("SELECT COUNT(*) AS count FROM findings WHERE status = 'open'").get().count;
  }

  getAttempt(attemptId) {
    return this.db.prepare("SELECT * FROM attempts WHERE attempt_id = ?").get(attemptId) ?? null;
  }

  listObservations(attemptId) {
    return this.db
      .prepare("SELECT * FROM observations WHERE attempt_id = ? ORDER BY observation_id")
      .all(attemptId);
  }

  listRpcCalls(attemptId) {
    return this.db
      .prepare("SELECT * FROM rpc_calls WHERE attempt_id = ? ORDER BY created_at, call_id")
      .all(attemptId);
  }

  listModelCalls(attemptId) {
    return this.db
      .prepare("SELECT * FROM model_calls WHERE attempt_id = ? ORDER BY call_id")
      .all(attemptId);
  }

  countObservations(assetKey) {
    return this.db
      .prepare("SELECT COUNT(*) AS count FROM observations WHERE asset_key = ?")
      .get(assetKey).count;
  }

  pendingReportJobs(attemptId = null) {
    if (attemptId) {
      return this.db
        .prepare("SELECT * FROM report_jobs WHERE attempt_id = ? AND status = 'pending' ORDER BY job_id")
        .all(attemptId);
    }
    return this.db.prepare("SELECT * FROM report_jobs WHERE status = 'pending' ORDER BY job_id").all();
  }

  markReportWritten(jobId, reportPath) {
    this.db
      .prepare("UPDATE report_jobs SET status = 'written', path = ?, written_at = ? WHERE job_id = ?")
      .run(reportPath, nowIso(), jobId);
  }
}
