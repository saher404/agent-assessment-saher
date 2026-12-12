# 新旧调度切换预案（Stage 6 历史记录）

> 旧测试调度已于 2026-12-12 经批准[完成切换](evidence/stage6-switchover.md)。下文保留执行前的预案。当前两个定时任务见[迁移验收](evidence/stage9-migration-and-acceptance.md)，不要重复执行旧预案。

## 1. 切换对象

当前云端 `agent-compose` 项目有两个测试性 cron（2026-12-11 只读核对）：

| 名称 | scheduler | 触发 | 来源 | 目的 |
|---|---|---|---|---|
| `baseline-scanner` / `baseline-scan` | `3f8ff6ce7852` | `*/15 * * * *` | `agent/scheduler.js` | 容器端口基线巡检（测试） |
| `host-triage` / `host-triage-poll` | `12776f315c5e` | `*/15 * * * *` | `agent/triage/scheduler.js` | 主机应急轮询（测试） |

触发器由脚本内 `scheduler.cron(...)` 注册，经 `tools/build-project.mjs` 生成 `agent-compose.yml`，再由
`docker exec -w /data/work agent-compose agent-compose up` 应用。CLI 没有单独 enable/disable 子命令。

## 2. 前置条件（全部满足才可申请停用）

1. 新控制面、Ubuntu/Debian 与 CentOS 7.9 Agent、三类任务（alert/baseline/host-triage）在授权测试主机上完成至少一次真实运行；
2. 新系统任务状态、报告、审计、重启恢复均通过；
3. 旧测试数据（`deploy/data/baseline-agent`、`deploy/data/baseline-triage`、`/var/lib/baseline-collector`、`/var/lib/host-triage`）已确认保留策略；
4. 已记录当前 `git rev-parse HEAD`、`agent-compose scheduler ls --json`、`scheduler runs` 最近记录；
5. 用户明确批准停用对象、影响、回滚方式。

## 3. 停用步骤（获批后执行）

```bash
cd /root/agent-assessment
git rev-parse HEAD                      # 记录回滚点
docker exec -w /data/work agent-compose agent-compose scheduler ls --json > /tmp/scheduler-before.json

# 1) 仅移除两个 cron 注册，保留 main() 手动入口：
#    - agent/scheduler.js 中 scheduler.cron("baseline-scan", ...)
#    - agent/triage/scheduler.js 中 scheduler.cron("host-triage-poll", ...)
# 2) 生成一致性检查与应用
node tools/build-project.mjs --check
docker exec -w /data/work agent-compose agent-compose up

# 3) 核对
docker exec -w /data/work agent-compose agent-compose scheduler ls
docker exec -w /data/work agent-compose agent-compose scheduler runs --limit 5
```

期望：`scheduler ls` 不再显示 cron 触发器；`scheduler runs` 不再出现新的自然运行；历史报告/案件仍可读；
新系统任务继续成功。

## 4. 回滚

```bash
git checkout <记录的提交> -- agent/scheduler.js agent/triage/scheduler.js agent-compose.yml
node tools/build-project.mjs --check
docker exec -w /data/work agent-compose agent-compose up
```

回滚后确认 `scheduler ls` 恢复两个 cron，并在下一个 15 分钟边界看到运行。

## 5. 数据保留与边界

- **不删除**任何状态卷、报告、案件、证据目录；停用只影响后续调度。
- 不修改 `deploy/compose.yml`、不重建 OctoBus/agent-compose 容器、不改安全组。
- 不在未获批准时执行 `docker stop` 或 `down` 作为“快速停用”；这会连带影响采集/网关，不属本预案。
- 停用后的首日人工检查一次 `scheduler runs` 与磁盘占用，确认无残留自然运行。

## 6. 证据归档

执行后把以下内容写入 `docs/progress.md` 与 `docs/evidence/stage6-switchover.md`：
执行人、时间（上海/UTC）、`scheduler ls` 前后对比、`runs` 取样、报告/案件可读性检查、回滚点提交、用户批准记录。
