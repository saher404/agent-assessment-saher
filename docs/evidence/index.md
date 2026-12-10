# 证据索引

**真实主机应急案例**　[IR-LIVE-20261209-01 · 杭州开发机](host-live-2026-12-09.md)记录了真实登录核验、所有者授权确认和四个旧进程映像的复核，附[脱敏观测数据](host-live-2026-12-09.json)。本次为 Workbench 人工排查，自动工作流验收状态另列。

实施阶段从空白证据目录开始，逐条填入**实际执行**的命令、版本、时间、执行视角与结果。完整数据留在服务器受控的持久卷；本目录只收脱敏摘录。验收编号见 [acceptance.md](../acceptance.md)。

## 验收矩阵执行状态

应急扩展的 A11–A14 当前为待实施/待采证。实施后按[验收手册](../acceptance.md)登记每个编号的证据和时间。

| 编号 | 验收项 | 状态 | 证据文件 / 位置 | 最近执行（上海时间） |
|---|---|---|---|---|
| A01 | 平台与项目（CLI、daemon、项目与 cron 可见） | 已验证（daemon、CLI、`baseline-agent` 项目与 `baseline-scan` cron 均可见） | `deploy/versions.md` §5、[t01-vertical.md](t01-vertical.md) | 2026-12-09 10:30 |
| A02 | 自然触发 + 真模型 | 已验证（cron 10:15、10:30 两次自然触发；含真实模型响应 ID） | [t01-vertical.md](t01-vertical.md)、[versions.md](../../deploy/versions.md) §7 | 2026-12-09 10:30 |
| A03 | 能力链与授权 | 已验证（两方法、四组鉴权、验收 capset 越权拒绝、catalog 与方法集合） | [t03-gateway.md](t03-gateway.md)、[t03-catalog.json](t03-catalog.json)、[versions.md](../../deploy/versions.md) §8 | 2026-12-09 16:05 |
| A04 | 网关审计 | 未开始 | — | — |
| A05 | 业务闭环 | 未开始 | — | — |
| A06 | 经验与消融 | 未开始 | — | — |
| A07 | 网络边界 | 未开始 | — | — |
| A08 | 重启与持久化 | 未开始 | — | — |
| A09 | 故障与幂等 | 未开始 | — | — |
| A10 | 仓库与面试 | 未开始 | — | — |

## 已完成的前置核查

| 项 | 结论 | 位置 |
|---|---|---|
| Workbench 连接受阻与恢复 | 沙箱禁止命名管道导致退出码 6；完整权限下 `exec` 正常 | [aliyun-workbench.md](../aliyun-workbench.md) 末节 |
| 云机基础环境 | Ubuntu 24.04.5 / 4 vCPU / 7.4 GiB / 36G 可用；Docker 29.10.1 + Compose v5.8.1 已装 | [versions.md](../../deploy/versions.md) §1 |
| 镜像与出站可达性 | ghcr.io 可达；Docker Hub 直连不可用 | [versions.md](../../deploy/versions.md) §2–§3 |
| 模型桥接 | DeepSeek 可用；沙箱只拿 scoped token，真实密钥不出 daemon | [versions.md](../../deploy/versions.md) §7 |
| T02 采集器 | 三种契约用例、并发序号、失败与时钟语义通过；云上 7 批真实快照与 `--verify` 全通过 | [t02-collector.md](t02-collector.md) |
| T01 纵向链路 | 一条 run 串起 sandbox、cell、app run ID 与真实模型调用 | [t01-vertical.md](t01-vertical.md) |
| T03 OctoBus 证据服务 | 两方法、capset 精确授权、幂等 bootstrap、真实 Guest 鉴权矩阵 | [t03-gateway.md](t03-gateway.md) |
| T04 基线判据 | 21 断言通过；REAL-01 四份真实快照回放符合预期，sha256 与验收手册一致 | [t04-rules.md](t04-rules.md) |
| T05 状态机 | 12 场景通过；真实快照驱动开单→保留→关闭，并发与崩溃恢复可查 | [t05-state.md](t05-state.md) |
| T06 模型适配 | 11 用例通过；真实/回放双适配器，动作与证据引用强校验 | [t06-model.md](t06-model.md) |
| T07 定时闭环 | 云端真实运行：OctoBus 取数 + DeepSeek 规划 + 补证 + 事务 + 报告；三批开闭可查 | [t07-workflow.md](t07-workflow.md)、[t07-close-report.json](t07-close-report.json) |
| T08 评测 | 基线留出组 13/13 + 应急 9/9；消融可见错误关闭/漏升级；REAL-01 与 REAL-02 云端回放 | [evaluation.md](evaluation.md)、[host-triage-live-report.json](host-triage-live-report.json) |
| IR-T1 应急采集 | 10 用例通过；真实演练账户采集 rev4，三组证据 + 去重 + 脱敏 + 摘要校验 | [ir-t1-triage.md](ir-t1-triage.md)、[samples/triage/manifest.jsonl](../../samples/triage/manifest.jsonl) |
| IR-T2 应急服务 | 12 用例通过；两套 capset 方法面隔离、双向交叉拒绝、真实案件 rev4 读取与审计关联 | [ir-t2-triage-service.md](ir-t2-triage-service.md) |
| IR-T3 应急研判 | 11+6 用例通过；IR01–IR04 四类结论、证据引用校验、状态/人工确认/重开 | [ir-t3-triage-rules.md](ir-t3-triage-rules.md) |
| IR-T4 双工作流 | 7 用例通过；真实案件 explained（3 RPC/2 模型）、空闲、人工动作、基线回归与并发 | [host-triage.md](host-triage.md)、[host-triage-report.json](host-triage-report.json) |
| T09 边界与恢复 | `verify.sh` 通过；四类故障注入与恢复；整机重启后自然 cron、旧状态保留、token 隔离 | [access.md](access.md)、[recovery.md](recovery.md) |
| 知识依据 | 外部 107 条登录类告警 + 7 份应急报告提炼；来源范围/登录基线/失败后成功信号已入代码与报告 | [login-attribution.md](../../knowledge/login-attribution.md)、[incident-patterns.md](../../knowledge/incident-patterns.md) |
