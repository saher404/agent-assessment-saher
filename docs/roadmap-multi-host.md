# 安全运营 Agent 多主机能力扩展路线图

> **历史阶段计划**　本文记录原定范围和当时的授权边界。当前架构见[开发交接](handoff-current.md)，完成情况和优先级见[路线图缺口](roadmap-gap-analysis.md)。

**计划批准时的进度**　Stage 0–1 完成，Stage 2–5 模块级进行中，Stage 6 预案完成，Stage 7 待授权。本文记录告警研判与降噪、全主机基线、多主机主机应急排查、控制面与 Web UI 的目标架构和阶段计划。计划批准不等于实施授权；真实主机接入、云端部署、网络/安全组变更均须另行确认。

## 1. 目标与范围

把当前面向单一开发/验收环境的安全运营 Agent 扩展成可管理多台经授权主机的控制台，提供：

1. 告警导入、研判、重复折叠、关联与降噪；
2. Ubuntu/Debian 与 CentOS 7.9 主机全域基线巡检；
3. 基于现有 `host-triage` 契约扩展的多主机自主应急调查；
4. Web 页面中的设备管理、任务发布、状态详情、报告与审计查看。

已确定一期方向：告警使用脱敏 JSON/CSV；远端主机安装轻量 Agent 并以 mTLS 主动回连；一期不自动执行隔离、修复、杀进程、封禁账号或删除文件。CentOS 7.9 已停止常规维护，支持它意味着兼容遗留环境而非安全维护保证，生产接入需用户确认风险与迁移策略。

## 2. 设计原则

- **证据先于结论**：规则与代码生成事实、coverage、状态和最终业务生命周期；模型负责提出假设、规划获准补证、给出模型建议结论和处置建议。模型不得伪造证据或单方面改写代码结论。
- **允许自主调查，不允许任意执行**：Agent 可在授权主机、时间窗、数据域、轮次、调用量和预算内自主调用受限只读检查器；不提供 shell/任意路径/API，不自动执行处置动作。
- **未知不是安全**：缺失来源、日志轮转、时钟不可信、权限不足、目标离线、采集失败均需显式表现为 unknown/partial/unavailable/insufficient，不能映射为 PASS 或“未发现即不存在”。
- **逐主机隔离**：设备、任务、案件、证据、报告绑定唯一 host ID 与设备认证；默认一案一主机，跨主机关联必须显式授权并分别保留来源。
- **最小化与可审计**：原始数据只在受控存储；上送/模型输入按字段白名单脱敏；设备证书、用户、任务、人工操作、报告查看/下载均有审计。
- **文档伴随交付**：每阶段同步本路线图、`docs/progress.md`、相关契约、验收和证据；只把真正执行并满足退出标准的工作标“已验证”。

## 3. 当前基础与已知约束

- 已有基线：容器端口发布快照、R01–R04、SQLite 生命周期、OctoBus、真实 Guest/模型闭环。
- 已有应急：案件 revision、`auth/activity/maintenance` 证据组、IR01–IR04、补证规划、结构化模型研判、人工确认/重开、证据引用和脱敏。
- 现有应急模型以代码判定为权威；扩展后报告须新增清晰的 `model_verdict` / 建议结论与代码结论的并列呈现，最终评估结论遵循已声明的证据护栏。证据不充分时可明确给“无法确认/证据不足”，不能强迫二元判断。
- 现有知识依据：[incident-patterns.md](../knowledge/incident-patterns.md)、[login-attribution.md](../knowledge/login-attribution.md)、[triage-rules.yml](../knowledge/triage-rules.yml)。其中 7 份应急报告与 107 条登录类告警是特定环境样本，须保留局限，不可外推为通用统计。
- 现有应急发布/去重/时钟/旧 revision 人工确认存在待测试的静态审阅风险，先用回归和故障注入证实或排除，再进行架构扩展。本机 Stage 0 已复跑当前既有 `tests/triage-state.test.mjs`、`tests/triage-workflow.test.mjs`（13/13 pass）和 `tests/test_triage_collector.py`（12/12 pass）；这些测试未覆盖全部列出的崩溃/签名/去重/过期确认风险，不能据此关闭它们。
- 现有云端的周期性基线核查和主机溯源轮询仅是测试性任务。改造后的新系统通过替代链路验收后必须停止旧测试触发器；旧报告/案件/证据保留。不得提前停用，也不得在未获用户确认时执行云端停用操作。

## 4. 自主主机应急调查（建立在现有 host-triage 上）

### 4.1 复用现有业务流程

保留并扩展现有案件入口、host/case/revision、`auth/activity/maintenance` 证据包、IR01–IR04 规则、模型受限补证、结构化研判、报告引用、人工复核/重开语义。重点将当前固定主机/固定来源的流程扩展为设备注册表路由和平台采集插件，不另造重复的独立应急工作流。

### 4.2 调查循环

1. **授权与定界**：操作员指定一个已审批 host ID、线索/问题、UTC 时间窗、授权依据、允许的数据域及预算。服务端校验角色、设备状态与授权范围；默认不自动扩展到其他主机。
2. **基线采集和代码事实**：先获取案件所需的最低证据，计算时间线、会话归属、来源覆盖、时钟、已完成动作、授权匹配、异常账号/服务/定时任务等可验证事实。入侵线索以多来源交叉验证，不以单一陌生进程、登录成功、ATT&CK 标签或 IP 地理归属作定论。
3. **模型形成假设**：模型生成结构化假设及支持/反证、置信度、需要验证的问题。假设类别可包括授权维护、凭证滥用、持久化、权限提升、防御规避、横向活动、良性解释、未知；ATT&CK 仅作调查覆盖索引，不是结论。
4. **模型自主规划补证**：模型只能选择注册的只读检查器/证据域、允许的 host ID、时间范围和白名单字段。计划先经 schema、动作白名单、主机/时间窗、轮次/预算、超时和数据上限验证，再派发执行。不得生成或执行任意 shell、网络探测、文件删除/更改或处置命令。
5. **迭代与停止**：检查器返回结果后代码重新计算事实与 coverage，模型更新/放弃假设。达到预算、有限检查器穷尽、证据收敛、目标离线或需要人工授权时停止；记录每轮计划理由、实际工具、结果摘要和停止原因。失败尝试不能丢失已收集的成功证据。
6. **报告结论**：报告并列 `rule_verdict`、`model_verdict`（模型建议）、`final_assessment`（由契约规定的证据安全策略得到）及 `case_status`。模型可提出与规则不同的建议，但须列理由和差异；不直接改变代码规则结论或 lifecycle。缺失/冲突证据须降低结论并展示范围限制。
7. **处置建议**：按优先级输出“保全与复核 → 凭证/账号风险控制建议 → 影响范围与横向核查 → 人工批准的遏制/升级 → 根除与恢复验证”。每项写明依据证据、紧急度、操作风险、负责人/授权要求及验证方法。自动化仅能生成建议，执行必须由授权人员在独立流程批准。

### 4.3 调查覆盖与公开方法参考

- 覆盖登录/认证、会话/提权、进程与服务、cron/systemd timers、SSH keys/账户变化、关键文件与启动机制、审计/系统日志、监听和可用网络活动、软件/部署变更及维护授权；实际采集必须按平台能力和最小授权执行。
- 应急步骤覆盖准备、识别/分析、证据保全、遏制建议、根除/恢复建议和复核；对可能破坏证据或影响服务的动作提示人工决策。
- NIST SP 800-61r3 将事件响应纳入 CSF 2.0 风险管理；NIST SP 800-86 提供文件、OS、网络、应用等取证来源与分析/报告指导；CISA playbook 描述分析、遏制、根除/恢复和证据保全；MITRE ATT&CK 可用于检查技术覆盖但不能当作恶意事实。[NIST SP 800-61 Rev.3](https://www.nist.gov/publications/incident-response-recommendations-and-considerations-cybersecurity-risk-management-csf)、[NIST SP 800-86](https://csrc.nist.gov/pubs/sp/800/86/final)、[CISA Incident Response Playbooks](https://www.cisa.gov/sites/default/files/2024-08/Federal_Government_Cybersecurity_Incident_and_Vulnerability_Response_Playbooks_508C.pdf)、[MITRE ATT&CK Enterprise](https://attack.mitre.org/)。

## 5. 子系统计划

### A. 多主机控制面与受管 Agent

- 中心服务管理设备审批、证书、策略/版本、任务队列、状态、结果、报告和审计；目标机 Agent 以 mTLS 主动回连，不让中心保存目标 SSH 私钥。
- 任务 envelope 限 host ID、workflow、已授权范围、时间窗、策略版本、expiry、nonce、资源预算和调用上限；Agent 只接受固定白名单动作。
- 状态支持 queued/dispatched/running/partial/succeeded/failed/cancelled/timed_out；幂等、租约、断线重试、取消和部分失败逐主机可见。
- agent-compose/OctoBus 保留在内部管理面，不将 daemon 管理 token、OctoBus token、Docker socket授予远端 Agent。

### B. 全主机基线

- OS：Ubuntu/Debian、CentOS 7.9 各自适配；精确报告发行版、版本、架构、插件能力。CentOS 7.9 EOL 必须作为风险项，不暗示仍有厂商安全更新；生产接入待用户确认。
- 采集域：OS/内核/软件包与补丁、用户/组/UID 0/sudo/SSH、进程/服务/启动项、cron/systemd timers、监听/路由/防火墙、关键文件权限/哈希、audit/log coverage、CPU/内存/负载/磁盘/inode/资源时间窗口。
- 每条规则版本化并给 `pass/fail/unknown/not_applicable/error`，列适用版本、证据、严重性、误判边界和例外期限；未知/采集失败不得 PASS。
- 参考 CIS、Lynis、Wazuh SCA、OpenSCAP、osquery 的检查分类和策略管理；先用自有可追溯规则，不复制未授权基准内容或照搬第三方总分。[CIS Ubuntu](https://www.cisecurity.org/benchmark/ubuntu_linux)、[Lynis](https://cisofy.com/documentation/lynis/)、[Wazuh SCA](https://documentation.wazuh.com/4.14/getting-started/use-cases/configuration-assessment.html)、[OpenSCAP](https://docs.oracle.com/en/operating-systems/oracle-linux/10/oscap/OL10-OSCAP.pdf)、[osquery](https://osquery.readthedocs.io/en/latest/deployment/configuration/)。

### C. 告警研判与降噪

- 输入：脱敏 JSON/CSV；校验字段、时间、大小、敏感数据和稳定幂等键，逐行记录拒绝原因。
- 代码负责重复折叠、频率节流、维护窗口/白名单、实体和时间相关聚合、规则抑制；原告警保留、抑制可解释可撤销并记录原因/规则版本/计数。高危或不确定告警不得静默删除。
- 模型只提供结构化解释、证据关联、置信边界和建议，不直接压制/关闭告警。
- 评估脱敏留出集的重复折叠/抑制数量、误抑制率、漏报/漏升级、人工队列及分母，不以降噪百分比单独判成功。[Google SecOps suppression](https://docs.cloud.google.com/chronicle/docs/investigation/alert-suppression)、[Elastic noise reduction](https://www.elastic.co/docs/solutions/security/detect-and-alert/reduce-noise-and-false-positives.md)、[Elastic higher-order rules](https://www.elastic.co/cn/security-labs/higher-order-detection-rules)。

### D. Web 控制台

- 页面：用户与 RBAC、设备注册/审批/证书/心跳、任务发布与筛选、告警队列、基线发现、基于现有 host-triage 的案件调查阶段、逐主机状态、报告和审计。
- 可选授权主机、任务类型、范围/时间窗、策略版本与预算；展示长任务阶段/工具调用/错误/重试/部分失败/取消/超时。
- 报告区分代码事实与判定、模型建议结论、人工决定；支持受控查看脱敏证据引用；下载和人工动作有额外权限与审计。
- 服务端强制 RBAC/host scope/session/CSRF/速率限制；前端不持有设备私钥、capset 或上游 API secrets。

## 6. 分期、依赖和退出条件

| 阶段 | 工作 | 退出条件 | 状态 |
|---|---|---|---|
| 0. 现状与风险基线 | 复现/排除应急采集原子性、签名、去重、旧 revision 确认等风险；核验 REAL-01/02 候选版本证据；盘点测试 cron/trigger 与数据 | 风险有回归结论；测试任务清单和回滚清单完成；没有未授权云端变更 | 已完成（2026-12-11）：数据一致性、发布恢复、来源覆盖与观测性均有红绿回归；历史时区按采集时偏移列为已知限制 |
| 1. 中心控制面/设备身份 | 注册审批、mTLS、统一 task schema/API、状态/审计/模拟设备 | 模拟设备端到端任务、跨 host/RBAC/撤销/重试测试通过 | 已完成（2026-12-11）：注册/任务/凭据/RBAC/SQLite/回环 API/真实 mTLS 均有测试；2026-12-12 起 mTLS 公网受限启用并在 TLS 层强制客户端证书（含心跳）；证书续期与 CRL 仍为后续 |
| 2. Ubuntu/Debian + CentOS 7.9 基线 | 平台采集插件、策略、报告、资源预算 | 两 OS 目标环境兼容和只读巡检证据齐全；未知语义负测通过；EOL 风险获用户确认（如用于生产） | 已验证（Ubuntu 24.04 与 CentOS 7.9 真机只读巡检通过；CentOS EOL 由代码标记；Debian 未单独实测） |
| 3. 现有 host-triage 自主多主机升级 | 分平台证据采集、有限自主规划/工具循环、双层结论、处置建议契约、报告迁移和人工权限 | 两 OS 授权测试机的正常/可疑/证实/不足案例通过；工具范围/成本/证据引用/停止条件/旧 revision 测试通过；无自动处置 | 进行中（控制面 host-triage 任务已跑通：CentOS 7.9 真机证据→规则 insufficient→模型 P1/5 建议；正常/可疑/证实案例与第二 OS 待做） |
| 4. 告警研判与降噪 | JSON/CSV、确定性聚合与抑制、模型建议、留出评估 | 误抑制/漏升级/人工队列指标有分母；可撤销且原始告警可追溯 | 进行中（归一化/降噪/CLI/决策库/研判/评测/固定留出样例/控制台告警页已实现；真实告警盲测与模型线上研判待做） |
| 5. Web 控制台 | 用户/设备/任务/报告 UI 与 API、E2E 和安全测试 | UI→API→设备→结果→报告闭环及越权负测通过 | 进行中（设备/任务/报告/告警/审计页、会话/CSRF、限速、心跳、跨语言 HTTP+mTLS E2E、云端部署与无头 Edge 冒烟已完成；完整交互人工验收与公网 HTTPS 待做） |
| 6. 切换与停旧测试任务 | 新系统先通过替代链路验收；向用户说明停用对象、影响、命令与回滚；获批准后停旧 cron/trigger | 新系统工作正常、旧测试触发停止、旧数据仍可查、切换证据入 docs | 已完成（2026-12-12，用户批准）：两个测试 cron 已移除，调度器为空，旧报告/案件保留；证据 [stage6-switchover.md](evidence/stage6-switchover.md) |
| 7. 授权试点/扩展决策 | 至少 Ubuntu/Debian 与 CentOS 7.9 授权测试目标，资源/隐私/恢复/证书验证 | 试点结果、EOL 决策和下一步范围由用户确认 | 试点完成并转常驻（2026-12-12，用户确认 8788 长期开放、CentOS systemd 常驻）：Ubuntu 24.04 + CentOS 7.9 经公网受限 mTLS 完成同一任务；EOL/范围决策仍待用户 |

建议依赖：阶段 0 → 阶段 1；阶段 1 → 阶段 2、3、4；阶段 2 与 3 → 控制台展示/集成阶段 5；阶段 2–5 验收后才进入阶段 6；阶段 6 后阶段 7。可并行的开发仅限不共享写入文件且接口已定的部分。

## 7. 旧测试性定时任务停止政策

旧云端 `baseline-scanner/baseline-scan` 和 `host-triage/host-triage-poll` 是测试/验收调度，不是新系统生产任务。切换时必须：

1. 核对云端实际注册名称、trigger、schedule、关联容器/状态卷，避免误停新任务或基础设施；
2. 新控制面完成替代运行、报告、恢复和审计验证后，才准备停旧任务；避免长期双跑造成重复采集和模型费用；
3. 事先向用户展示准确停用对象、命令、影响、数据保留、回滚方式并取得单独云端变更许可；
4. 许可后只 stop/disable 测试 trigger，不删除服务、数据卷、报告或历史案件；
5. 验证旧任务不再触发、新系统继续工作，记录执行人/时间/退出码和回滚验证到 `docs/progress.md` 与专门的 `docs/evidence/` 文件。

## 7.1 完成度与缺口

- 汇总分析见 [roadmap-gap-analysis.md](roadmap-gap-analysis.md)（2026-12-12）；阶段状态以该页与本表最新记录为准。

## 8. 文档与阶段更新规则

- 每阶段在本文件更新状态、完成证据、风险和下一个可执行项；
- 契约/数据模型变化同步 `docs/contracts.md`、`docs/host-triage.md` 或新增 alert/host-baseline 契约；
- 每个阶段的实际结果追加到 `docs/progress.md`，云端和实机结果另建证据页并从 `docs/evidence/index.md` 链接；
- 更新 `docs/acceptance.md` 的验收项，更新 README 架构/使用/限制；
- 计划尚未执行的内容标“规划中/待开始/待验”，不得用未来时态或已完成措辞包装；
- 每轮结束核查文档与代码/测试/部署的状态一致，保留未解决事项和明确责任/授权。

## 9. 公开资料与本地知识来源

应急分析方法参考 [NIST SP 800-61 Rev.3](https://www.nist.gov/publications/incident-response-recommendations-and-considerations-cybersecurity-risk-management-csf)、[NIST SP 800-86](https://csrc.nist.gov/pubs/sp/800/86/final)、[CISA Incident Response Playbooks](https://www.cisa.gov/sites/default/files/2024-08/Federal_Government_Cybersecurity_Incident_and_Vulnerability_Response_Playbooks_508C.pdf) 与 [MITRE ATT&CK](https://attack.mitre.org/)。主机检查方法参考 CIS/Lynis/Wazuh SCA/OpenSCAP/osquery（见 §5）。这些材料提供流程与覆盖参考，不替代目标环境真值、授权约束或本项目规则。
