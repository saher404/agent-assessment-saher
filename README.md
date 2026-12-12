# 安全运营 Agent · 基线巡检与主机应急排查

值班人员可以在中文控制台发起巡检、按运行编号查找报告、查看风险依据，并对主机应急案件确认结案或重开。控制台使用北京时间，报告原文保留原始标识和时间戳。

**2026-12-12 交付状态**　杭州已上线中文控制台和基线报告关联。百分制风险评分完成了设计与历史试算，尚未接入线上研判。

| 能力 | 当前状态 | 验证记录 |
|---|---|---|
| 主机基线巡检 | 15 条规则，报告展示实际观测、预期、证据、修复建议和验证方法。Guest 生成研判摘要、处置优先级和分阶段建议 | [X18 基线深度分析](docs/evidence/stage9-baseline-deep-analysis.md) |
| 中文控制台 | 已上线。运营总览、运行筛选与分页、报告中心、案件处置，支持手机布局 | [X19 中文界面与北京时间](docs/evidence/bff-console-zh.md) |
| 运行与报告关联 | 已上线。基线运行直达报告，支持按编号搜索，展示主机、研判来源、等级和摘要 | [X20 报告关联](docs/evidence/bff-run-reports.md) |
| 风险评分 | 仅试算。已用 3 份历史报告复算，未改变线上评级或历史报告 | [X21 评分方案](docs/baseline-risk-scoring.md) · [试算记录](docs/evidence/baseline-risk-scoring.md) |
| 主机应急排查 | 通过只读证据还原案件时间线，Guest 生成报告。人工确认结案和重开写入 Guest SQLite | [工作流与验收](docs/evidence/stage9-migration-and-acceptance.md) |

## 使用控制台

1. 在信任部署证书的浏览器中打开 `https://<杭州控制机>:46443`。操作员可发起任务，只读用户可浏览记录与报告。
2. 在「运营总览」选择 `lab-a` 或 `bj-centos79`。需要新任务时点击「立即巡检」或「立即轮询」。查看已有报告可直接进入「运行记录」或「报告中心」。
3. 在成功且已关联的基线运行旁点击「查看报告」。也可以复制**运行编号**，到「报告中心」输入编号并查询，核对目标主机和研判结论。运行成功只说明任务完成，风险等级和规则结果见报告。
4. 报告列表显示结论摘要。打开报告可查看完整结论、表格和可折叠的逐条明细。「下载原文」保留文件内容。页面中的时间按 `Asia/Shanghai` 显示，原文件不会被改写。

### 为什么有时显示「未关联」？

运行编号由调度器生成，报告编号来自文件名。BFF 核对调度返回的报告文件名和 Guest 内部运行编号，同名 Markdown 与 JSON 合并为一条记录。前者用于阅读，后者提供主机与研判信息。

- 运行记录筛选最近 20 次运行。报告中心单独查询最近 200 次**基线运行**来关联报告，默认每类返回最多 30 份匹配报告。
- 超出关联范围、缺少配套数据、标识冲突或调度历史不可用时，可按报告编号检索。若仍有主机信息，也可按主机查询。系统不按时间猜测归属。应急报告按案件结论查看。

## 如何理解风险等级

**线上研判**使用 [15 条基线规则](docs/host-baseline.md)，其中高危 10 条、中危 4 条、低危 1 条。Guest 根据检查结果调用模型生成低、中、高、严重四档定性评级。P0、P1、P2 表示整改优先级。基线风险本身不能证明主机已失陷。

**规则兜底**只在模型调用失败或输出未通过校验时使用。有高危项未通过就判高风险。没有高危项未通过，但有其他未通过项或未知项时判中风险。其余情况判低风险。页面区分「AI 研判」和「规则兜底」，历史报告缺少研判时显示「暂无研判」。

**X21 试行方案尚未上线。** 仅对未通过项按高危 20、中危 10、低危 5 分累加，封顶 100 分。低、中、高、严重分别对应 0–19、20–49、50–79、80–100 分。证据不足单列，低于 20 分且仍有未知项时暂不判低风险。固定快照试算中，`lab-a` 为 65 分，`bj-centos79` 为 70 分。详见[评分和补证规则](docs/baseline-risk-scoring.md)。

## 架构与部署

```text
浏览器 → 前端 BFF → agent-compose scheduler → Guest 工作流 → OctoBus（只读取证）
             │                               ├─ 基线巡检 baseline-scanner
             │                               ├─ 应急排查 host-triage
             │                               └─ 在 Guest 内按需调用模型
             └─ 只读展示 Guest 写入持久卷的报告
```

- 项目 `baseline-agent` 使用 `baseline-guest:t09`。基线巡检每 6 小时触发，应急轮询每 15 分钟触发。轮询无案件时不调用模型。
- `lab-a` 是杭州 Ubuntu 24.04 控制宿主机，本机定时发布快照。`bj-centos79` 是北京 CentOS 7.9 目标机，杭州经受控 SSH 通道每 15 分钟拉取证据。证据发布与浏览器请求独立。
- BFF 负责会话、权限校验、调度调用和报告读取，不直连 Agent、OctoBus 后端或模型。Guest 只经 OctoBus 授权的只读 RPC 取证。旧直连 mTLS 控制面已停止并归档。

### 已部署环境的只读检查

在杭州控制机核对基础服务与两个定时触发器。首次部署见[前端 BFF 部署](docs/deploy-bff.md)和[上游集成说明](docs/upstream.md)。

```bash
docker exec agent-compose agent-compose status --json
docker exec -w /data/work agent-compose agent-compose ls
docker exec -w /data/work agent-compose agent-compose scheduler ls --json
docker exec octobus octobus status
```

### 手动调度与证据发布（运维）

下列操作会创建真实运行、变更案件或发布证据。日常查看报告只需登录控制台。

```bash
# 基线巡检
docker exec -w /data/work agent-compose \
  agent-compose scheduler run baseline-scanner --json --payload '{}'

# 应急轮询（无案件时空闲、不调模型）
docker exec -w /data/work agent-compose \
  agent-compose scheduler run host-triage --json --payload '{}'

# 人工确认案件示例，执行前核对案件编号和修订版本
docker exec -w /data/work agent-compose agent-compose scheduler run host-triage --json \
  --payload '{"case_id":"IR-...","action":"confirm","operator":"oncall-a","reason":"授权核对完成","revision":1}'
```

报告目录：`deploy/data/baseline-agent/reports/`、`deploy/data/baseline-triage/reports/`。

主机基线事实发布（宿主机 systemd，6 小时）与应急案件发布：

```bash
python3 -m collector.publish_host_baseline --root /var/lib/baseline-collector --host-id lab-a
python3 -m collector.triage_case --collect --case-file /tmp/case.json \
  --root /var/lib/host-triage --schemas schemas --allowed-hosts knowledge/triage-hosts.yml
```

启用的 timer：`agent-baseline-publish.timer`；旧 `baseline-collector.timer` 已停用。

## 测试

在项目根目录执行。杭州 Linux 隔离环境的回归结果为 Node **236/236**、Python **178/178**（0 跳过）。不同平台的跳过项以测试输出为准。[本次回归](docs/evidence/docs-sync-20261212.md)列出验证范围，[进度记录](docs/progress.md)保留各轮结果。

```bash
npm test
python3 -m unittest discover -s tests
node tools/build-project.mjs --check
node tools/check-doc-links.mjs
```

## 代码结构

| 路径 | 说明 |
|---|---|
| `server/bff-api.mjs`、`server/bff-standalone.mjs` | 前端 BFF：登录/会话/CSRF、触发 scheduler、报告查看、案件动作 |
| `server/scheduler-client.mjs` | 通过 CLI 或 Docker Engine API 查询和触发调度任务 |
| `server/report-store.mjs` | 报告合并、运行关联、研判摘要提取和只读下载 |
| `server/web/bff.*` | 前端页面 |
| `agent/scheduler.js`、`agent/triage/scheduler.js` | 生成 `agent-compose.yml` 的调度源码 |
| `agent/host-baseline/main.mjs`、`agent/triage/main.mjs` | Guest 工作流：取数、规则、模型、报告 |
| `services/baseline-evidence/`、`services/host-evidence/` | OctoBus 只读证据服务（proto + 逻辑 + 入口） |
| `knowledge/`、`schemas/` | 规则/资产策略/案件知识与 JSON 契约 |
| `deploy/` | compose、Guest 镜像、bootstrap、数据卷 |
| `collector/`、`baseline/` | 证据发布与 Guest 内规则；`baseline/agent*` 等 Agent 入口已归档 |
| `archive/legacy-control-plane/` | 旧直连控制面/mTLS/Python Agent 归档说明（标签 `legacy-control-plane-retired-20261212`） |
| `alerts/` | 告警降噪（Stage 4 暂停，保留代码） |

## 文档地图

| 文档 | 内容 |
|---|---|
| **[当前开发交接](docs/handoff-current.md)** | **先读：部署现状、已完成/待办、操作命令与接手约束** |
| [前端 BFF 部署](docs/deploy-bff.md) | BFF 容器、环境变量、端口与安全边界 |
| [接手提示词](docs/handoff-prompt.md) | 只读核对步骤、回归与优先级 |
| [上游与集成](docs/upstream.md) | agent-compose/OctoBus 版本、capset 与 RPC |
| [主机应急](docs/host-triage.md) | 案件、证据组、结论/处置契约 |
| [主机基线](docs/host-baseline.md) · [资产基线契约](docs/contracts.md) | 主机巡检规则和早期资产基线契约 |
| [验收清单](docs/acceptance.md) | X13–X21 的验收范围、发布状态与证据 |
| [BFF 切换](docs/evidence/stage8-bff-cutover.md)、[迁移与验收](docs/evidence/stage9-migration-and-acceptance.md) | 46443 登录、触发、报告下载/筛选、案件动作与截图 |
| [OctoBus 授权审计](docs/evidence/octobus-authorization-audit.md) | service→instance→capset→token 与方法绑定、访问日志 |
| [杭州→北京 SSH 通道](docs/evidence/bj-ssh-channel.md) | 专用密钥、forced command、拉取 timer 与安全边界 |
| [旧链路归档](archive/legacy-control-plane/README.md) | 退出产品路径的组件与回退点 |
| [进度记录](docs/progress.md)、[证据索引](docs/evidence/index.md) | 每轮变更与真机结果 |
| [路线图缺口](docs/roadmap-gap-analysis.md) | 当前缺口与优先级（Stage 4 暂停） |

## 安全边界

- 仅采集已授权资产/主机；应急受案件窗口与证据组限制。
- Guest 只经 OctoBus 取数；BFF 不接触原始证据，只读报告。
- BFF 持有 docker.sock 仅为调用 scheduler，属管理员组件；生产应限制来源地址/网络。
- 模型建议不改变规则判定；处置需值班确认（confirm/reopen）。
- 密钥、令牌、私钥、真实日志、未脱敏证据留在仓库外；README 不写口令/私钥。
- 测试环境访问仅对考官来源开放；控制台必须登录。

## 已知限制与下一步

- `lab-a` 已覆盖 Ubuntu 控制宿主机，独立 Ubuntu 目标机仍待接入。主机应急还需补充不同结论的真实案例。
- 中文控制台与报告关联已核对线上资源和容器内真实数据。登录后的新版交互通过固定样本测试，真实操作员点选仍待复核。运行日志详情和操作审计页面待补。
- 两台主机的 `FILE-002` 尚缺参考基线。风险评分仍需校准及接入验证。历史试算不回填既有报告。
- 备份、日志轮转、证书续期、凭据轮换和失败告警等事项见[路线图](docs/roadmap-gap-analysis.md)。告警降噪按用户决定暂停，等待人工复核数据。
