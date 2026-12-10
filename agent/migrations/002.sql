-- T10：模型研判结果与尝试关联；与报告任务同库，报告可重建。
CREATE TABLE IF NOT EXISTS attempt_analysis (
  attempt_id TEXT PRIMARY KEY,
  analysis_json TEXT,
  error_class TEXT,
  message TEXT,
  created_at TEXT NOT NULL
);
