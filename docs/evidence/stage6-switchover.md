# Stage 6：停用旧测试性 cron（2026-12-12）

用户在 2026-12-12 明确批准按 `docs/switchover-plan.md` 停用两个测试触发。执行方：本 Agent；对象：项目自有杭州云开发机。

## 1. 执行前状态

云端工作树 HEAD：`b0f4c05`（应用前）。调度器列表：

```text
SCHEDULER     AGENT             TRIGGER           KIND  SOURCE  ENABLED
3f8ff6ce7852  baseline-scanner  baseline-scan     cron  script  true
12776f315c5e  host-triage       host-triage-poll  cron  script  true
```

运行历史（UTC，最后 8 条）在 17:45Z 仍有两个 cron 的 `succeeded` 记录。

## 2. 变更

提交 `2cc4cc3`（`ops-stop-legacy-test-crons-per-switchover-plan`）：

- `agent/scheduler.js`：移除 `scheduler.cron("baseline-scan", ...)`，保留 `main(payload)` 手动入口；
- `agent/triage/scheduler.js`：移除 `scheduler.cron("host-triage-poll", ...)`，保留 `main(payload)`；
- `node tools/build-project.mjs` 重新生成 `agent-compose.yml`，`--check` 一致；
- `docker exec -w /data/work agent-compose agent-compose up` 应用（输出 trigger `updated`）。

## 3. 执行后状态

```text
SCHEDULER  AGENT  TRIGGER  KIND  SOURCE  ENABLED
(空)
```

## 4. 数据保留

- `deploy/data/baseline-agent/reports/`：历史 JSON/Markdown 报告仍在（最后 `baseline-20261211174500908-*.json|md`）；
- `deploy/data/baseline-triage/reports/` 与 `state.db` 仍在；
- 未删除任何状态卷、报告、案件或证据；未 `stop`/`down` 任何容器。

## 5. 后续观察

在 18:00Z（02:00 +08）边界后复核 `scheduler runs`，确认没有新的自然触发；见 `docs/progress.md` 当日记录。
回滚方式见切换预案（恢复两个 `scheduler.cron` 注册并 `up`）。
