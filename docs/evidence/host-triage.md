# IR-T4 双工作流运行与演练：实测记录

2026-12-09 23:45–00:15（上海时间）。目标：在同一项目中并列注册 `host-triage`，保留基线调度；用真实案件、
真实网关和真实模型跑通「清单 → 取证 → 初判 → 模型补证 → 复判 → 报告」，并留存人工确认/重开。

## 1. 交付物

| 文件 | 说明 |
|---|---|
| `agent/triage/gateway.mjs` | `ListCases`/`GetCaseEvidence` 客户端（call id、UA、摘要校验） |
| `agent/triage/main.mjs` | 轮询/单案/人工动作入口；最多两次补证；失败不推进游标 |
| `agent/triage/scheduler.js` | `host-triage-poll` 每 15 分钟；持久卷 + secret token |
| `tools/build-project.mjs` | 生成两个 agent 的项目文件（`baseline-scanner` + `host-triage`） |
| `tests/triage-workflow.test.mjs` | 7 个用例：空闲、补证、去重、失败重试、编造证据、人工动作、项目文件 |
| `deploy/compose.yml` | agent-compose 增加 `TRIAGE_CAPSET_TOKEN`（只给应急角色） |

镜像：`baseline-guest:t08`（含 `agent/triage`、两个 prompt、三组 schema）。

## 2. 注册与调度

```text
agent-compose ls
baseline-scanner  codex  baseline-guest:t08  docker  scheduler=true
host-triage       codex  baseline-guest:t08  docker  scheduler=true

agent-compose.yml：baseline-scan（*/15）与 host-triage-poll（*/15）并存
```

`node tools/build-project.mjs --check` 在云机通过。

## 3. 真实运行轨迹

| 案件 | 修订 | 结论 | 说明 |
|---|---|---|---|
| `IR-DRILL-20261209-01` | 4 / 5 | `insufficient` | 旧证据无 audit 关联、且只有登录没有特权动作 → 正确落"证据不足" |
| `IR-DRILL-20261209-02` | 1 / 2 | `insufficient` | 采集窗口包含更早一次会话，sudo 事件尚未归一；补丁后仍归"证据不足" |
| `IR-DRILL-20261209-03` | 1 | `explained` | 窄窗口 + 授权匹配；activity 时钟被误判，随后修正 |
| `IR-DRILL-20261209-06` | 1 | **`explained`** | 最终复核：三组 `complete`、时钟全 `trusted` |

最终案例 `IR-DRILL-20261209-06`（演练账户 `triage-demo` 登录并执行 `sudo id`，工单 `CHG-DRILL-0007`）：

```text
verdict=explained  clock={auth:trusted, activity:trusted, maintenance:trusted}
coverage={auth:complete, activity:complete, maintenance:complete}
rpc_calls=3  model_calls=2  supplement_rpc=2
model=deepseek-flash response=8716ee46-ef0b-47a1-9947-2b3b8c0ad9d3 action=read_maintenance
```

链路：`ListCases`（游标 8，total 3）→ 取 `auth` → 规则初判不足 → 模型选择 `read_maintenance`/`read_activity`
（两次真实调用）→ 复判 `explained` → 报告落库并写文件。报告已归档
[host-triage-report.json](host-triage-report.json)、[host-triage-report.md](host-triage-report.md)。

### 空闲与去重

- 再触发一次：`{"ok":true,"idle":true,"cursor":8,"total":3}`，未调用模型。
- 已处理修订再次进入队列时直接返回已有报告（离线用例覆盖）。

### 人工确认与重开

```text
confirm(oncall-a, revision 1): open → closed  "授权核对完毕"
reopen(operator, revision 2):  closed → open  "收到新的登录材料"
```

两版报告均保留；`triage_case_state.reopen_reason` 记录重开原因；旧修订报告仍可复查。

### 基线回归与并发

- `scheduler trigger baseline-scanner baseline-scan` 成功（最新快照 `lab-a-000146`，报告与新模型调用）。
- 两个角色同时触发：`both_baseline_rc=0`、`both_triage_rc=0`；基线成功、应急空闲，互不阻塞。

### 审计关联

`triage-reader` access.log 中 3 条记录与报告里的 `call_id` 一一对应：

```text
triage-agent/0.1.0 triage-20261209160524002-f78afa4e call-0caf8ba2-... 200
triage-agent/0.1.0 triage-20261209160524002-f78afa4e call-44fbbcc0-... 200
triage-agent/0.1.0 triage-20261209160524002-f78afa4e call-1e980a8e-... 200
```

模型响应 ID 与本地 `call_id` 写入报告 `model_call`；网关与模型调用同事务落库。

## 4. 实现中修正的真实问题

1. journald 的 sudo 记录没有 `sudo:` 前缀，需按 `SYSLOG_IDENTIFIER` 识别；
2. 登录事件本身没有 audit session，需用 systemd-logind 的 "New session N" 注册（同账户、±2s）补齐会话映射；
3. journald 与 auth.log 的同一 sudo 事件时间戳/会话字段不同，去重键需忽略 `audit-` 前缀差异；
4. 时钟判定不能用整份日志（窗口外记录会误报），改为"窗口内有事件即可信；整体偏移才 skewed"。

## 5. 限制与未决项

- 会话归属依赖 logind 注册或 audit session；两者都缺时保持 `insufficient`，不硬归因。
- 命令类之外的资产级目标不可从证据推断；报告建议人工核对。
- T08 的主机应急评测（`--workflow host-triage`、H01–H06）与 REAL-02 已由 T08 补齐，见 [evaluation.md](evaluation.md)。
- 演练账户与 sudoers 临时文件已在采集后清理。

## 2026-12-10 模型研判增强（M01）

本文件主体记录的是 M01 之前的“补证规划 + 规则判定”闭环；M01 后每案在取证结束、规则落库之后增加一次
**结构化研判**：模型输出时间线解释、会话归属置信度、假设与反证、影响边界、建议、`proposed_verdict`
和 `verdict_alignment`。代码校验证据引用、影响级别与判定一致性，最终 verdict 与案件状态仍由代码决定；
研判失败只写入 `analysis_error`，不改变已提交结果。

云端真实案件 `IR-LIVE-20261209-01` revision 6 已验证：`verdict=insufficient`、`analysis_error=null`、
`proposed_verdict=insufficient`、`verdict_alignment.agrees=true`。契约见 `docs/contracts.md` §5–§6 与
`schemas/triage-analysis.schema.json`；完整现状见 `docs/development-status.md`。
