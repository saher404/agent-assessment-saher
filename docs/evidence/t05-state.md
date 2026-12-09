# T05 发现生命周期与故障恢复：实测记录

2026-12-09 16:45–17:20（上海时间）。目标：把 T04 的判定接到事务化状态机，保证重复/迟到/并发/崩溃都不会重复开单或错误关闭。

## 1. 交付物

| 文件 | 说明 |
|---|---|
| `agent/migrations/001.sql` | attempts / observations / findings / watermarks / report_jobs；部分唯一索引保证"同一资产最多一个打开周期" |
| `agent/store.mjs` | 决策幂等键、事务内水位复查、开单/保留/关闭/复发、报告任务登记、查询接口 |
| `agent/report.mjs` | 只从已提交记录重建 JSON 与 Markdown；原子落盘；`flushReports` 可在重启后补齐 |
| `tools/replay-state.mjs` | 用真实快照按序驱动规则 + 状态机 + 报告 |
| `tests/state.test.mjs` + `tests/helpers/*` | 12 个场景（含两个独立进程与崩溃注入） |

## 2. 离线回归

```text
node --test tests/state.test.mjs  → tests 12 / pass 12 / fail 0
```

覆盖：
1. 三批快照：开单 → 短暂消失保留 → 关闭（关闭记录含前后快照与规则 ID）；
2. 同一快照重复处理 → `duplicate`，观测数 1、发现数 1；
3. 迟到批次（seq 小于水位）→ `stale`，只留历史观测，不倒车；
4. 同名服务不同项目 → 两条独立发现，关闭 demo 不影响 demo-b；
5. 复发 → 新周期 `cycle=2` 且 `previous_finding_id` 指向上一期；
6. 策略更版 → 不自动关闭，`review_reason=policy_version_changed`；
7. 两个进程同时处理同一快照 → 活动发现数为 1、观测数为 1；
8. 提交前中断（子进程写后 `exit(9)` 不提交）→ 事务回滚，无半成品；
9. 提交后写报告前中断 → 重启 `flushReports` 从已提交数据补齐 2 份报告，重放同批仍为 `duplicate`；
10. 不完整尝试（模型/网关失败）→ 只追加 `incomplete` 记录，不改状态；
11. 报告内容含判定、生命周期、证据引用，Markdown 可读；
12. 规则引擎与状态机联通：R04 的 `close_eligible` 驱动真实关闭。

## 3. 真实快照端到端回放

```sh
node tools/replay-state.mjs --snapshots <REAL-01 四份快照目录> --db <state.db> --reports <dir>
```

| 快照 | demo/console 判定 | 迁移 | 活动发现数 |
|---|---|---|---|
| `lab-a-000004` | VIOLATION | **opened**（cycle 1） | 1 |
| `lab-a-000005` | REVIEW | **kept** | 1 |
| `lab-a-000006` | PASS（close_eligible） | **closed** | 0 |
| `lab-a-000007` | PASS | none | 0 |

最终 `findings`：`lab-a/demo/console/demo-console-host-publish/8080/tcp`，`status=closed`，`cycle=1`，`opened=lab-a-000004`，`closed=lab-a-000006`；`demo-b` 全程无发现。
共生成 8 份报告（4× JSON + 4× Markdown），JSON 3262 B / Markdown 938 B 量级。

## 4. 关键不变量

- **决策幂等键** = `asset_key + snapshot_id + policy_version + rules_version`（唯一约束）。
- **同一资产最多一个打开周期**：`CREATE UNIQUE INDEX ... WHERE status='open'`。
- **事务内复查**：`BEGIN IMMEDIATE` 内重读水位与打开的发现；先读到的 `prior` 只用于规则判定的 `close_eligible`，真正关闭以事务内状态为准。
- **报告与业务同事务**：`report_jobs` 在 `applyEvaluation` 的事务里登记，崩溃后 `flushReports` 从已提交数据重建，不重复开单。
- **失败只追加**：`recordIncompleteAttempt` 写 `run_status=incomplete`，不触碰发现与水位。

## 5. 未决项

- 报告中的 `rpc_calls` 与 `model_call` 目前为空，待 T07 接入真实网关与模型调用后填充。
- 云上状态库路径与卷挂载在 T07 落地；本卡用临时目录验证。
- `node:sqlite` 在本机与 Guest 均可用（Guest 侧已在 T03 验证），带 ExperimentalWarning，属预期。
