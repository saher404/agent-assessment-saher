-- 基线发现生命周期 v1（T05）。
-- 语义：attempt 记录一次运行尝试；observations 按决策幂等键去重；
-- findings 用部分唯一索引保证"同一资产最多一个打开周期"；watermarks 防旧批次倒车；
-- report_jobs 与业务事务同批提交，崩溃后可从已提交数据重建报告。

CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS attempts (
  attempt_id TEXT PRIMARY KEY,
  app_run_id TEXT NOT NULL UNIQUE,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  run_status TEXT NOT NULL,          -- running | success | incomplete | failed
  error_class TEXT,
  message TEXT,
  snapshot_id TEXT,
  snapshot_sha256 TEXT,
  policy_version TEXT,
  rules_version TEXT,
  trigger_context TEXT
);

CREATE TABLE IF NOT EXISTS observations (
  observation_id INTEGER PRIMARY KEY AUTOINCREMENT,
  attempt_id TEXT NOT NULL REFERENCES attempts(attempt_id),
  asset_key TEXT NOT NULL,
  check_id TEXT NOT NULL,
  snapshot_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  observed_at TEXT NOT NULL,
  verdict TEXT NOT NULL,
  rule_ids TEXT NOT NULL,
  policy_version TEXT NOT NULL,
  rules_version TEXT NOT NULL,
  applied INTEGER NOT NULL,          -- 1 推进状态；0 迟到/重复的历史观测
  transition TEXT NOT NULL,          -- opened|updated|kept|closed|none|duplicate
  finding_id TEXT,
  payload_json TEXT NOT NULL,
  -- 决策幂等键：资产键 + snapshot + policy + rules
  UNIQUE (asset_key, snapshot_id, policy_version, rules_version)
);

CREATE TABLE IF NOT EXISTS findings (
  finding_id TEXT PRIMARY KEY,
  asset_key TEXT NOT NULL,
  check_id TEXT NOT NULL,
  status TEXT NOT NULL,              -- open | closed
  cycle INTEGER NOT NULL,
  opened_at TEXT NOT NULL,
  opened_snapshot_id TEXT NOT NULL,
  last_snapshot_id TEXT NOT NULL,
  policy_version TEXT NOT NULL,
  closed_at TEXT,
  closed_snapshot_id TEXT,
  close_evidence_json TEXT,
  previous_finding_id TEXT,
  review_reason TEXT
);

-- 同一资产最多一个打开周期（部分唯一索引由 SQLite 原生支持）。
CREATE UNIQUE INDEX IF NOT EXISTS ux_findings_open ON findings(asset_key) WHERE status = 'open';

CREATE TABLE IF NOT EXISTS watermarks (
  asset_key TEXT PRIMARY KEY,
  seq INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS report_jobs (
  job_id INTEGER PRIMARY KEY AUTOINCREMENT,
  attempt_id TEXT NOT NULL REFERENCES attempts(attempt_id),
  format TEXT NOT NULL,              -- json | md
  status TEXT NOT NULL,              -- pending | written
  path TEXT,
  created_at TEXT NOT NULL,
  written_at TEXT,
  UNIQUE (attempt_id, format)
);

CREATE INDEX IF NOT EXISTS ix_observations_attempt ON observations(attempt_id);
CREATE INDEX IF NOT EXISTS ix_findings_asset ON findings(asset_key);
CREATE INDEX IF NOT EXISTS ix_report_jobs_status ON report_jobs(status);

-- T07：网关与模型调用的关联记录（与业务事务同批提交，报告可追溯）。
CREATE TABLE IF NOT EXISTS rpc_calls (
  call_id TEXT PRIMARY KEY,
  attempt_id TEXT NOT NULL REFERENCES attempts(attempt_id),
  method TEXT NOT NULL,
  status INTEGER,
  evidence_id TEXT,
  duration_ms INTEGER,
  user_agent TEXT,
  error_class TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS model_calls (
  call_id TEXT PRIMARY KEY,
  attempt_id TEXT NOT NULL REFERENCES attempts(attempt_id),
  model TEXT,
  response_id TEXT,
  outcome TEXT NOT NULL,             -- ok | error
  error_class TEXT,
  usage_json TEXT,
  started_at TEXT,
  finished_at TEXT
);

CREATE INDEX IF NOT EXISTS ix_rpc_calls_attempt ON rpc_calls(attempt_id);
CREATE INDEX IF NOT EXISTS ix_model_calls_attempt ON model_calls(attempt_id);
