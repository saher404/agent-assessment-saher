# 路线图缺口分析（2026-12-12 17:20 现状）

> 方向：最终产品为 **BFF → agent-compose scheduler → Guest → OctoBus**；
> 旧直连 mTLS 控制面已停用并归档。告警降噪（Stage 4）按用户决定**暂停**。
> 详细交接见 [handoff-current.md](handoff-current.md)。

## 1. 各阶段状态

| 阶段 | 状态 | 已有 | 主要缺口 |
|---|---|---|---|
| 1 控制面/设备身份 | 归档 | 注册审批、任务状态机、mTLS、RBAC、SQLite、审计、限速 | 已退出产品路径；代码仅参考，不再部署 |
| 2 全主机基线 | ✅ | Guest 15 条规则；lab-a + 北京 CentOS 7.9 真机；逐条观测/期望/证据/修复/验证；Guest 模型深度分析（P0/P1/P2、整改阶段、残余风险、兜底）；cron 6h | FILE-002 参考哈希未建立（unknown）；Ubuntu 目标机未接；报告仍为 Markdown 原文 |
| 3 自主应急多主机 | ✅ 基础 | Guest host-triage：案件/证据组、受限调查循环、假设跟踪、结论/处置契约、模型研判；真实案件 `IR-20261212-BJ1/BJ2`；confirm/reopen 落 Guest SQLite | 正常/可疑/证实案例不足（当前多 insufficient）；Ubuntu 案件；BFF 案件列表/详情视图；案件发布仍靠 CLI |
| 4 告警研判降噪 | ⏸ 暂停 | 归一化、确定性降噪、维护窗口、决策库、留出评测代码 | 用户无人工复核真值；不启动真实盲测 |
| 5 Web 控制台 | ✅ 基础 | BFF 登录/CSRF/RBAC；触发基线/应急；目标主机选择；运行列表；报告搜索/下载/查看；案件 confirm/reopen；HTTPS 46443 | 报告 HTML 渲染、运行日志详情、操作审计 UI、分页；BFF 依赖 docker.sock |
| 6 切换与调度 | ✅ | 旧直连控制面停止；旧资产采集 timer 停用；新 baseline 6h / triage 15m cron 恢复；旧数据保留 | 旧代码归档清理（非运行） |
| 7 授权试点 | ✅ | lab-a + bj-centos79 两台真实主机；杭州→北京受控 SSH 证据通道；OctoBus 最小权限 | 更多主机、Ubuntu、EIP/密钥轮换 |

## 2. 关键事实

- **执行面**：`agent-compose` 项目 `baseline-agent`，镜像 `baseline-guest:t09`；
  两个 cron：`baseline-scan`（0 */6）、`host-triage-poll`（*/15，Asia/Shanghai）。
- **取数**：Guest 经 OctoBus Connect RPC；`lab-evidence` 允许 lab-a/bj-centos79，
  `lab-triage`/`bj-triage` 分主机；capset 方法最小化。
- **证据来源**：lab-a 由宿主机 6h timer 发布 `host_facts`；bj-centos79 由杭州经
  受限 SSH（专用密钥 + forced command + 15m timer）拉取。
- **模型**：基线每次巡检 Guest 调 `deepseek-flash`（约 20s、数千 tokens）生成结构化深度分析；
  失败时规则库兜底；模型不改变规则判定。
- **BFF**：只调用 scheduler、只读报告；不直连 Agent/OctoBus/模型；挂 docker.sock 调 daemon。
- **旧链路**：`control-plane` 停止、8787/8788 不再监听；`legacy-control-plane-retired-20261212` 标签；
  CentOS 旧 `baseline-agent.service` 停用；旧数据保留。

## 3. 已知风险

- GitHub 推送偶发 `Connection reset`，交接前核对本地/远端 HEAD；
- BFF docker.sock 属管理员组件，来源地址/网络需收紧；
- OctoBus token 长期静态，无轮换/到期；
- SSH 通道依赖杭州 EIP 与专用 key，EIP 变更需同步 `from=`；
- 监控、备份、日志轮转、证书续期未做；
- 模型调用成本随主机数/巡检频率线性增长；
- Stage 4 无真值，不能恢复盲测。

## 4. 优先级

| 优先级 | 事项 | 验收 |
|---|---|---|
| P0 | Ubuntu 目标机接入（OctoBus 实例/白名单/发布通道） | 基线 + 应急报告成功，审计可见 |
| P0 | BFF 报告 HTML 渲染（表格/逐条卡片/下载保留） | 浏览器点选可读 |
| P1 | FILE-002 参考哈希生成与复测 | unknown→pass/fail |
| P1 | OctoBus token 轮换/到期、审计导出 | 新 token 生效、旧 token 失效 |
| P1 | 备份/日志轮转/证书续期/失败告警 | timer 成功、有上限、有通知 |
| P2 | BFF 去 docker.sock（受限 daemon API） | 无 socket 可触发 |
| P2 | 正常/可疑/证实案例 + Ubuntu 第二 OS | 四类结论覆盖 |
| ⏸ | 告警降噪真实盲测 | 等人工真值 |

## 5. 当前可演示闭环

1. BFF 登录（46443）→ 选 `lab-a` / `bj-centos79`；
2. 触发基线 → Guest 经 OctoBus 取快照 → 15 条规则 → 模型深度分析 → 报告（搜索/下载/查看）；
3. 触发应急（或发布北京案件）→ Guest 调查/模型 → 报告 → confirm/reopen；
4. OctoBus `logs` 展示 capset/instance/method 调用；
5. `scheduler ls/runs` 展示 cron 与手动触发。
