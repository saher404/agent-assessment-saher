# 证据索引

**交付复核**　[Web 图文指南、知识对照及调用审计](delivery-review.md) · [README](../../README.md) · [运行架构](../images/architecture.svg)

[2026-12-12 文档核对与回归](docs-sync-20261212.md)汇总了当前使用说明、发布范围和回归结果。各阶段的原始测试数字保留在对应记录中。

**X24**　[应急调查证据链与报告](triage-depth.md) 已上线。包括两台主机的真实调查、证据引用复核、授权缺口回归和离线界面验证。

**X23**　[点击后独立调查与研判](independent-triage.md) 已在两台授权主机验证。每次手动排查重新采集最近 24 小时日志并独立出报告。X22 的空队列逻辑仅适用于历史记录。

**X22**　[手动应急排查和报告关联](manual-triage.md) 已上线。定时任务只保留每 6 小时的基线巡检。已验证真实空队列记录和历史案件报告，登录后交互使用 Edge 固定样本。

**X21**　[基线风险评分试算](baseline-risk-scoring.md) 已完成历史复算与边界验证，尚未接入线上研判。

**X20**　[基线运行与报告关联](bff-run-reports.md) 已在杭州上线。真实调度记录与报告匹配，已验证主机和 AI 结论的提取。登录后的新版交互已用固定样本验证，待真实操作员复核。

**X19**　[中文控制台与北京时间](bff-console-zh.md) 已在 46443 上线。匿名登录页和静态文件验证通过，操作员流程已离线验证，待线上复核。

**真实主机应急案例**　[IR-LIVE-20261209-01 · 杭州开发机](host-live-2026-12-09.md)记录了真实登录核验、所有者授权确认和四个旧进程映像的复核，附[脱敏观测数据](host-live-2026-12-09.json)。本次为 Workbench 人工排查，自动工作流验收状态另列。

实施阶段从空白证据目录开始，逐条填入**实际执行**的命令、版本、时间、执行视角与结果。完整数据留在服务器受控的持久卷；本目录只收脱敏摘录。验收编号见 [acceptance.md](../acceptance.md)。

## 验收矩阵执行状态

A01–A06、A08–A09、A11–A14 已验证。A07 受外部视角限制，仅部分验证。A10 已核对交付文档和服务器端公钥配置，外部登录由考官侧核验。

| 编号 | 验收项 | 状态 | 证据文件 / 位置 | 最近执行（上海时间） |
|---|---|---|---|---|
| A01 | 平台与项目（CLI、daemon、项目与 cron 可见） | 已验证（daemon、CLI、`baseline-agent` 项目与 `baseline-scan` cron 均可见） | `deploy/versions.md` §5、[t01-vertical.md](t01-vertical.md) | 2026-12-09 10:30 |
| A02 | 自然触发 + 真模型 | 已验证（cron 10:15、10:30 两次自然触发；含真实模型响应 ID） | [t01-vertical.md](t01-vertical.md)、[versions.md](../../deploy/versions.md) §7 | 2026-12-09 10:30 |
| A03 | 能力链与授权 | 已验证（两方法、四组鉴权、验收 capset 越权拒绝、catalog 与方法集合） | [t03-gateway.md](t03-gateway.md)、[t03-catalog.json](t03-catalog.json)、[versions.md](../../deploy/versions.md) §8 | 2026-12-09 16:05 |
| A04 | 网关审计 | 已验证（报告 call ID 与 OctoBus access.log 的 User-Agent/方法/时间逐条对应） | [t03-gateway.md](t03-gateway.md)、[t07-workflow.md](t07-workflow.md) | 2026-12-09 16:20 |
| A05 | 业务闭环 | 已验证（REAL-01 四批真实快照：越界→保留→关闭；前后证据、规则版本、指针齐全） | [t07-workflow.md](t07-workflow.md)、[t07-close-report.json](t07-close-report.json) | 2026-12-09 17:10 |
| A06 | 经验与消融 | 已验证（基线留出组 13/13，三组消融可见错误关闭/漏报；分母与复跑命令在评测文档） | [evaluation.md](evaluation.md) | 2026-12-10 00:30 |
| A07 | 网络边界 | 部分验证（外部视角受限）：OctoBus 无宿主端口、控制面仅 `127.0.0.1:7410` 且有鉴权、Guest 无管理令牌/宿主 socket；[已复核服务器端 SSH 配置](t10-access.md)，考官来源的可达性与安全组规则需另行核验 | [access.md](access.md)、[versions.md](../../deploy/versions.md) §12 | 2026-12-10 02:40 |
| A08 | 重启与持久化 | 已验证（boot `1da70656…`→`803893ae…`；未人工启动，02:15Z 双角色自然 cron 成功，旧发现/报告/token 保留） | [recovery.md](recovery.md) | 2026-12-10 02:20 |
| A09 | 故障与幂等 | 已验证（坏令牌/网关停/模型不可用/过期快照四类注入与恢复；重复触发不重复开单；回滚与重放） | [t05-state.md](t05-state.md)、[recovery.md](recovery.md) | 2026-12-10 02:30 |
| A10 | 仓库与面试 | 公钥复核、架构图、Web 图文操作指南和三项实际问题复盘。[README](../../README.md#考官-ssh-登录信息) 列出 SSH 地址、用户名和端口，外部登录由考官侧核验。 | [交付复核](delivery-review.md) | 2026-12-13 |
| A11 | 应急开案与取证 | 已验证（演练账户 rev1→4，三组证据、去重、脱敏、摘要；两套 capset 双向交叉拒绝） | [ir-t1-triage.md](ir-t1-triage.md)、[ir-t2-triage-service.md](ir-t2-triage-service.md) | 2026-12-09 22:40 |
| A12 | 研判与处置建议 | 已验证（IR01–IR04 四类结论、证据引用校验、人工确认/重开；真实案件 explained） | [ir-t3-triage-rules.md](ir-t3-triage-rules.md)、[host-triage.md](host-triage.md) | 2026-12-10 00:15 |
| A13 | 双工作流和恢复 | 已验证（两角色注册、空队列不调模型、重复递交不重复建案、失败恢复、重启后游标保留） | [host-triage.md](host-triage.md)、[recovery.md](recovery.md) | 2026-12-10 02:20 |
| A14 | 知识贡献 | 已验证（应急整案留出 9/9；会话归属消融 6/9、授权核实 7/9；REAL-02 保持 insufficient 反例） | [evaluation.md](evaluation.md)、[host-triage-live-report.json](host-triage-live-report.json) | 2026-12-10 00:30 |

## 近期增强（post T10，2026-12-10）

| 项 | 状态 | 实际变更 | 验证 | 证据 |
|---|---|---|---|---|
| K01 知识沉淀 | 已完成 | 外部 107 条登录类告警 + 7 份应急报告 → `knowledge/login-attribution.md`、`incident-patterns.md`；采集器 `source_scope`、研判 `signals`、登录基线 | Node 119/119、Python 38/38；提交 `4b30fd1` | 两份知识文件、`knowledge/cases.md` 数据依据节 |
| P01 契约式提示词 | 已完成 | 基线与应急规划提示词重写（字段表、枚举、互斥、选择顺序、禁令、示例、自检）；新增提示词契约测试 | `node --test tests/prompt-contract.test.mjs` 3/3；提交 `9164b1d` | `agent/prompts/triage.md`、`agent/triage/prompts/triage.md` |
| M01 两段式模型研判 | 已完成 | 新增分析 schema/提示词、`attempt_analysis` 迁移（002）、基线/应急研判阶段与报告章节；模型输出建议结论、假设、影响、建议，代码校验并保留判定权威 | Node 119/119、Python 38/38；云端基线 `model_analysis.ok=true`；应急 rev6 `proposed_verdict=insufficient`、`analysis_error=null`；提交 `296f41f` | `agent/prompts/analysis.md`、`agent/triage/prompts/analysis.md`、`schemas/*-analysis.schema.json` |


## 扩展阶段证据（多主机）

| 主题 | 证据 | 验证摘要 |
|---|---|---|
| 多主机扩展交接 | [handoff-expansion.md](../handoff-expansion.md) | 阶段完成度、缺口与待授权事项 |
| Ubuntu 24.04 真实基线 | [stage2-devbox.md](stage2-devbox.md) | 13/13 域覆盖、14 条规则、进程路径与文件哈希漂移；pass 11 / fail 3（第二次） |
| 告警降噪留出评测 | [stage4-alerts-eval.md](stage4-alerts-eval.md) | 8 条构造样本，误抑制 0/6、漏抑制 0/2、高危误抑制 0 |
| 控制面云端只回环部署 | [stage5-cloud-control-plane.md](stage5-cloud-control-plane.md) | 127.0.0.1:8787、登录/页面/告警 200、容器重启后设备保留 |
| 基线深度分析升级 | [stage9-baseline-deep-analysis.md](stage9-baseline-deep-analysis.md) | 15 条逐条明细 + 模型优先级建议/整改计划（双机） |
| 杭州→北京 SSH 证据通道 | [bj-ssh-channel.md](bj-ssh-channel.md) | 专用密钥/forced command/15m 拉取，shell 拒绝与快照/案件实测 |
| 迁移与 BFF 验收 | [stage9-migration-and-acceptance.md](stage9-migration-and-acceptance.md) | 15 规则 Guest、cron、真实案件、浏览器点选与截图 |
| OctoBus 授权审计 | [octobus-authorization-audit.md](octobus-authorization-audit.md) | service/instance/capset/方法/访问日志核对 |
| 前端 BFF 切换 | [stage8-bff-cutover.md](stage8-bff-cutover.md) | 46443 登录、scheduler 触发、报告读取；直连控制面停用 |
| 基线审计覆盖 LOG-001 | [stage2-log-coverage.md](stage2-log-coverage.md) | CentOS 真机 15 条规则，LOG-001=pass，coverage.audit=ok |
| 基线例外 + 应急授权 | [stage2-profile-triage-auth.md](stage2-profile-triage-auth.md) | CentOS 真机 FW-001→excepted；maintenance 授权包 1 事件 |
| host-triage 控制面闭环 | [stage3-control-plane-triage.md](stage3-control-plane-triage.md) | CentOS 真机证据 23+5 事件、规则 insufficient、模型 P1/5 建议 |
| 模型研判实测 | [stage5-model-advisory.md](stage5-model-advisory.md) | deepseek-flash 真实调用 1589 tokens，advisory 写回任务/报告/审计 |
| 前端页面截图验证 | [stage5-ui-verification.md](stage5-ui-verification.md) | 六页渲染、任务报告与告警明细、0 JS 异常 |
| 控制台浏览器冒烟 | [stage5-browser-smoke.md](stage5-browser-smoke.md) | Edge headless：登录 201、cookie 读 200、CSRF 403/201、页签齐全 |
| CentOS 7.9 真实基线 | [stage2-centos.md](stage2-centos.md) | 13/13 域、pass 10 / fail 4（EOL、SSH×2、防火墙）、哈希二次比对通过 |
| CentOS 7.9 应急日志来源 | [stage3-centos-sources.md](stage3-centos-sources.md) | `/var/log/secure` 3748 行、journal 651 条、解析样本 33 事件（Python 3.6） |
| 两主机真实试点 | [stage7-pilot-mtls.md](stage7-pilot-mtls.md) | 公网受限 mTLS：Ubuntu 24.04 + CentOS 7.9 同一任务 succeeded；8787 未暴露 |
| Agent 接入说明 | [agent-onboarding.md](../agent-onboarding.md) | 网络前置、证书/指纹、systemd 示例；未安装 |
| 路线图缺口分析 | [roadmap-gap-analysis.md](../roadmap-gap-analysis.md) | 阶段完成度、跨阶段缺口、P0–P2 计划 |
| 控制面运维手册 | [operations.md](../operations.md) | 健康检查、心跳、备份/恢复、证书轮换、回滚 |
| 停用旧测试 cron | [stage6-switchover.md](stage6-switchover.md) | 调度器为空、旧报告/案件保留、容器未停 |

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
