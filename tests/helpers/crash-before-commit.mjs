// 测试辅助：模拟"事务提交前进程中断"——写入后不提交直接退出。
import { DatabaseSync } from "node:sqlite";

const [dbPath] = process.argv.slice(2);
const db = new DatabaseSync(dbPath);
db.exec("PRAGMA journal_mode = WAL;");
db.exec("BEGIN IMMEDIATE");
db.prepare(
  "INSERT INTO attempts (attempt_id, app_run_id, started_at, run_status) VALUES (?, ?, ?, 'running')"
).run("crash-attempt", "crash-run", "2026-12-09T02:00:00Z");
db.prepare(
  `INSERT INTO findings (finding_id, asset_key, check_id, status, cycle, opened_at, opened_snapshot_id, last_snapshot_id, policy_version)
   VALUES ('crash-finding', 'lab-a/demo/console/demo-console-host-publish/8080/tcp', 'demo-console-host-publish', 'open', 1, '2026-12-09T02:00:00Z', 'lab-a-000004', 'lab-a-000004', 'policy-v1')`
).run();
process.exit(9);
