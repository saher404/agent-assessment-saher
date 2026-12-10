# T07 定时业务闭环：实测记录

> 注（2026-12-10）：M01 起模型契约扩展为“补证规划 + 结构化研判”两段；本文件只记录当时的单段模型闭环。
> 权威契约见 `docs/contracts.md` §5 与 `docs/development-status.md`。

2026-12-09 17:10–17:30（上海时间）。目标：把「GetSnapshot → 校验 → 初判 → 模型规划 → 可选补证 → 重判 → 事务提交 → 报告」串成一条可追溯的真实运行。

## 1. 交付物

| 文件 | 说明 |
|---|---|
| `agent/gateway.mjs` | Connect RPC 客户端：call ID、User-Agent、摘要校验、错误分类、只读重试一次 |
| `agent/main.mjs` | 工作流编排 + CLI；回放时钟；失败分类与退出码 |
| `agent/scheduler.js` | 调度脚本：下发 capset token、卷挂载、失败向外层传播、支持指定快照回放 |
| `deploy/Guest.Dockerfile` | 派生镜像 `baseline-guest:t07`：代码/规则/契约 + `yaml` 依赖 |
| `tests/workflow.test.mjs` | 10 个端到端用例（假网关 + 固定模型回放 + 真实规则/状态/报告） |

## 2. 云端闭环（真实 OctoBus + 真实 DeepSeek）

前置：`docker build -t baseline-guest:t07`、`agent-compose up`、状态卷
`volumes: [{source: /data/baseline-agent, target: /var/lib/baseline-agent}]`。
运行方式（回放历史快照，时钟取 `captured_at`）：

```sh
docker exec -w /data/work agent-compose agent-compose scheduler run baseline-scanner \
  --payload '{"snapshot_id":"lab-a-000005"}'
```

| 快照 | 应用运行 ID | 判定（demo/console） | 生命周期 | 模型动作 | RPC 数 | 模型响应 ID |
|---|---|---|---|---|---|---|
| `000004` | `baseline-20261209092507350-dba21b4f` | VIOLATION（R01） | opened | summarize | 1 | `dc6f4937-…` |
| `000005` | `baseline-20261209092509852-c2e5225f` | REVIEW（zero_running_replicas） | kept | read_previous | 2 | `3a91b184-…` |
| `000006` | `baseline-20261209092514281-c81c30be` | PASS（R03） | closed | summarize | 1 | `15dba19f-…` |
| `000070` | `baseline-20261209092213221-b6c52080` | PASS | none | summarize | 1 | `3e587132-…` |
| 自然 cron（latest） | 每次 1 条 | 按最新快照 | — | — | 1 | — |

`demo-b/console` 全程 PASS，未受影响。

## 3. 状态与关闭证据

状态库在宿主持久卷 `deploy/data/baseline-agent/state.db`（105 KB 量级）：

```text
finding: lab-a/demo/console/demo-console-host-publish/8080/tcp  closed  cycle 1
         open@lab-a-000004  closed@lab-a-000006
close_evidence: {"before":{"snapshot_id":"lab-a-000004","last_snapshot_id":"lab-a-000005","policy_version":"policy-v1"},
                 "after":{"snapshot_id":"lab-a-000006","policy_version":"policy-v1"},
                 "rule_ids":["R03","R04"]}
transitions: opened 1 / kept 1 / closed 1 / none（含 demo-b 与合规批）
```

报告同时写入 `deploy/data/baseline-agent/reports/<app_run_id>.{json,md}`；关闭批报告已归档到
[t07-close-report.json](t07-close-report.json) 与 [t07-close-report.md](t07-close-report.md)：
`run_status=success`、报告含 `rpc_calls`（`call-c7e39b4e…`）与 `model_call`（`15dba19f…`）。

## 4. 网关审计关联（A04）

OctoBus access.log 的 `user_agent` 字段为 `baseline-agent/0.2.0 <app_run_id> <call_id>`，例如：

```text
09:25:13 200 GetSnapshot  baseline-agent/0.2.0 baseline-20261209092509852-c2e5225f call-d47278d7-3e18-4ddd-ad33-bba01a21dced
09:25:14 200 GetSnapshot  baseline-agent/0.2.0 baseline-20261209092514281-c81c30be call-c7e39b4e-77b4-4e36-a064-a5985f4ee40d
```

同一 app run 的两次调用（快照 + 上一批）在审计中可区分；`call-c7e39b4e…` 与关闭批报告里的
`rpc_calls[0].call_id` 完全一致。

## 5. 关键实现决定与踩到的问题

1. **capset token 下发**：调度运行时读不到 `process.env`，`workspaceId` 又要求预建工作区。
   最终用 `scheduler.state` 播种一次 token（`scheduler run --payload '{"capset_token":"…"}'`），
   之后每轮通过 `sandboxEnv` 以 secret 形式传给 Guest。token 只存在于 daemon 状态与 `.env`，
   不出现在生成的项目文件中。
2. **状态持久化**：`scheduler.exec` 的 `volumes` 源路径必须是 **daemon 容器内可见**的路径，
   因此用 `/data/baseline-agent`（宿主 `deploy/data/baseline-agent`）；`sticky` 并未复用 sandbox。
3. **回放时钟**：历史快照若用墙钟评估会被判 `stale_snapshot`；指定快照回放时改用 `captured_at`，
   但落库时间戳仍用真实时钟，避免"结束早于开始"。
4. **失败传播**：应用退出码非 0 时调度脚本抛错，外层 run 状态为 `failed`（已实测一次
   "缺少 token" 的失败记录）。
5. **模型与网关调用同事务**：`rpc_calls`/`model_calls` 与业务写入在同一 SQLite 事务提交，
   报告从已提交记录重建。

## 6. 未决项

- A05/A06 的完整采证（整改前后报告对、缺样本回放、消融）在 T08 完成；本卡已具备复跑命令。
- 自然 cron 每 15 分钟运行一次（latest 快照），本卡验证了手动与 cron 两条入口；T09 会验证重启后继续。
- `scheduler.state` 中的 capset token 属于部署侧凭据，交接时只记录播种命令，不导出值。
