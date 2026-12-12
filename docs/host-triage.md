# 主机应急排查 · 工作流与证据契约

**当前部署（2026-12-13）**　操作员选定 `lab-a` 或 `bj-centos79`，点击一次「立即排查」就会独立开案、采集和研判。新案件不依赖历史队列，旧记录仍可查看。人工确认和重开仍走独立的案件处置接口。见 [X23 实测](evidence/independent-triage.md)。

**与基线模块的关系**　同一个安全运营项目下保留 `baseline-scanner`，新增 `host-triage` 执行角色。两者复用 daemon、Guest 镜像基础、已打通的模型通道和运行 ID 规范，分别绑定自己的网关凭据、证据目录和状态卷。基线发现可作为人工开案时的线索引用，端口违规本身不足以判定主机失陷。

## 值班人员如何复核报告

[X24 线上验证](evidence/triage-depth.md)使用 `triage-rules-v2`。`triage_schema_version` 仍为 1，新增字段对历史文档可选。旧报告沿用生成时的判定，未重新计算。

- 先看主机、调查时间窗、规则判定和 AI 研判。规则确定案件结论，模型解释证据、可能的替代原因、影响边界与人工核实事项。报告标注需要批准的处置建议，不自动执行。
- `signals.source_profiles` 按来源代号和范围统计成功、失败、结果未知的登录以及首末观测时间。缺代号时仅汇总。正文优先展示成功次数较多的五组，其次按失败次数排序。其余分组可在报告末尾展开。代号不能证明操作者身份。
- `failed_then_success` 记录按时间最先满足条件的一次成功登录。账户和来源代号都已知、范围一致、从上次同组成功后到本次成功前的 600 秒内至少失败三次才提示。与成功同一时刻的失败不计入。线索只用于提醒核实，不能单独升级结论。
- `signals.chain.actions` 为每个已完成特权操作列出时间线位置及核对状态。JSON 使用从 0 开始的 `action`、`login`、`grant`、`denial` 下标。空值表示没有建立相应匹配。报告从 1 开始编号。按编号展开完整时间线，再按证据组、事件指针和证据包 SHA-256 复核。相同操作的批准或拒绝各取首条匹配记录，全部材料仍在时间线中。
- 只关联不晚于操作的登录。优先核对审计会话，缺失时使用同账户、相邻两秒内的成功注册补充，或使用相同会话代号。已在操作前结束的会话不参与归属。账户不符、无法唯一归属、授权冲突、任一组时钟有偏差或必要证据组覆盖不完整时判为 IR04。明确拒绝或批准仍逐条展示。仅在覆盖完整时区分 IR01、IR02 和 IR03。
- 规划只能引用已提供的包编号。最终研判的结构化引用限本次包编号和实际展示的事件指针。规则处理全量事件，报告保留完整时间线。模型保留成功登录、结果未知的登录、会话事件、操作及维护授权。失败登录样本、来源分组分别最多 24 条和 24 组，优先保留重试线索，明确给出样本省略数。模型不可用或引用校验失败时照常输出规则报告。
- 当前证据范围限授权日志。进程、网络、持久化和文件完整性均未采集，不能据此断言整机安全。Markdown 和页面使用北京时间，JSON 保留带时区的原始时间，便于核对。

## 案件如何进入、执行和结束

1. BFF 的任务接口只接受操作员选择的授权主机，经 scheduler 调用 `host-triage`。Guest 为每次调用生成随机 `IR-OD-` 案件号，经本地套接字向采集器发送主机名和案件号。采集器固定最近 24 小时窗口，拒绝其他主机、非新编号与额外参数。仅返回成功或失败回执。`lab-a` 使用本机采集器，北京机复用已配置的受限发布通道。与北京定时同步互斥，定时同步不会触发调查。
2. Guest 通过 OctoBus `ListCases` 按本次编号过滤，并核对主机、精确编号、新修订号 1 和时间窗。通过 `GetCaseEvidence` 读取登录、活动与维护授权三组证据，校验包摘要及归属。模型可以选择补证顺序，提前结束或规划失败时按固定范围补全。缺少本次案件、采集失败和证据不匹配均中止，不回退读取旧案或生成空记录。本次独立调查不推进旧队列游标。
3. 代码校验清单、范围、摘要和证据覆盖度，按时序重建可归属的事件。模型从允许动作中选取最有价值的下一组材料，说明要解决的疑点；取证完成后，模型再基于已校验事实输出结构化研判（归属、假设、影响、建议、建议结论），代码校验后写入独立章节。每案每版最多追加两次网关取证，缺失的必要证据列为待人工确认。
4. 生成 JSON 与 Markdown 案件报告，写入独立的 SQLite 状态。报告列出结论、依据、反证、无法回答的问题、处置建议、负责角色及下一次复核条件。可建议值班人员核对操作、保全日志、升级事件或评估隔离；本模块的自动权限止于只读取证和报告。

独立报告的 `investigation_window` 记录请求窗口，`observed_ranges` 列出各来源的实际观测区间、覆盖状态与记录数。当前默认账户范围为 `root`，失败登录尝试另行保留。缺少维护授权时不能将会话自动判为已授权或未授权。模型超时或输出不符合契约时保留规则判定，标明模型不可用。

## 宿主证据与网关接口

| 证据组 | 采什么 | 影响判断的条件 |
|---|---|---|
| `auth` | 登录成功/失败、目标账户代号、来源代号、时间、记录来源、可用的会话关联 | 失败次数只表示尝试。成功登录也需核实账户、来源和授权 |
| `activity` | 时间窗内的会话开闭、经审计的权限提升或运维动作类别、结果、会话关联 | “出现 sudo”“时间接近”“同一个账号”均不足以把操作归给某一登录。记录 PID 单独使用也不足以跨重启关联 |
| `maintenance` | 当时已有的变更单或值班授权记录，含人员代号、目标、操作类别、批准窗口及覆盖状态 | 仅时间重叠不足以解释动作。没有工单与已有可信记录明确否认该授权是两种证据状态 |

宿主侧使用受限采集器读取指定源。若部署未启用 audit 或日志已轮转，记录缺失原因及可见时间窗。合并 journald、syslog 的重复转发前保留来源和记录 ID；转发的同一事件只计一次。跨来源关联使用有来源依据的会话映射；可用时组合主机、boot ID 和 audit session。字段是否存在必须以实际镜像验证。发布给 Guest 的证据限结构化白名单，去除密钥、命令原文、环境变量、完整 IP 和无关账户数据。独立人工标签和演练答案仅供评估。[systemd Journal 字段定义](https://www.freedesktop.org/software/systemd/man/latest/systemd.journal-fields.html)

| 接口 | 请求 | 响应与约束 |
|---|---|---|
| `triage.v1.TriageService/ListCases` | 已授权的 `hostId`、`cursor`、`limit`，可按 `prefix` 或 `since` 筛选 | 返回案件摘要列表、后续游标与总数。摘要包括案件编号、主机、修订、时间窗、线索类型与发布序号 |
| `triage.v1.TriageService/GetCaseEvidence` | `hostId, caseId, revision, group`，证据组仅限上表三值 | 返回证据编号、证据包、SHA-256、修订、证据组和事件数 |

[接口定义](../services/host-evidence/proto/triage.proto)由 `host-evidence` 提供。`triage-reader` 绑定 `lab-triage` 和 `bj-triage`，只授权上述两个方法。基线使用独立的 `baseline-reader`。见 [OctoBus 授权审计](evidence/octobus-authorization-audit.md)。

案件资料独立于 T02。使用 `schemas/triage-case.schema.json`、`schemas/triage-evidence.schema.json`、`schemas/triage-report.schema.json`；其版本为 `triage_schema_version: 1`。最小事件字段为 `event_id, host_id, observed_at, source, event_type, result, account_ref, session_ref, evidence_id`，允许未知字段值显式为空；记录来源覆盖和时钟可信度。每条事实引用不可变证据包的 ID、摘要及 JSON Pointer。查询成功且已完整观察到零条、查询窗口缺失、来源不可用分别编码。

## 判据、模型与人工取舍

| 判据 | 可执行条件 | 报告结论 |
|---|---|---|
| IR01 已解释 | 可信登录、相关操作与独立授权在资产、账户、动作、时间上均吻合，覆盖足以解释该线索且无矛盾证据 | `explained`。写明仅解释本案时间窗内的行为 |
| IR02 高度可疑 | 成功会话与已完成的特权动作有可信归属，关键行为超出已知授权范围，仍缺少证明未经授权的独立事实 | `suspected`。列出需向谁核实、应保全哪些来源 |
| IR03 有证据支持失陷 | 成功会话、同会话内导致影响的已完成动作均可验证；由独立、可溯源的调查材料确认该具体访问或动作未经授权。用独立于评测答案的原始事实区分恶意访问与正常变更 | `confirmed`。引用每个必要条件，说明可核实的影响范围，建议升级处置 |
| IR04 证据不足 | 仅有失败登录、缺会话关联、覆盖中断、时钟失准，或关键来源相互矛盾且无法消解 | `insufficient`。列出受影响的判断和最小补证请求，不给整机安全背书 |

证据链不满足 IR03 时不得升级为 confirmed。确定性代码检查证据引用、覆盖和归属；同一 boot/session 下有多次互相冲突的登录时转人工。模型分两段：先基于初判、可选组和脱敏摘要选择补证（`read_activity|read_maintenance|summarize|human_review`），最多两次；取证结束后再做结构化研判（时间线解释、会话归属置信度、假设与反证、影响边界、建议、建议结论 `proposed_verdict`、与代码判定是否一致）。研判契约见 `schemas/triage-analysis.schema.json`；`impact_assessment.level=confirmed` 仅当代码也是 confirmed，`proposed_verdict` 与代码不同时必须 `verdict_alignment.agrees=false` 并说明分歧。初始 auth 由程序读取，追加取数经网关执行。独立排查遇到规划失败时按固定范围补齐三组证据。旧案件工作流保留原有失败记录。研判段失败只写 `analysis_error`，不改变规则结论。模型研判写入报告的「AI 研判详情」章节，最终 verdict 与案件状态仍由代码决定。

以 `(host_id, case_id, revision, rules_version)` 去重。一次事务登记结果、报告待生成记录和已处理发布序号，只有案件持久化完成才推进连续游标。失败重试、重复页和并发触发应收敛到同一结果。生命周期 `open → awaiting_review → closed` 与调查结论分列；只有人工复核动作能关闭案件，留存操作者和所据版本。新材料到达时可重开原案并生成新版报告；旧版报告仍可复查。每份新报告在调度结果中返回 `app_run_id`、`report_id`、案件编号、修订及文件列表。BFF 核对主机和标识后按运行编号逐份展示。重复修订不重新归属。详见 [X22](evidence/manual-triage.md)。

## 验收样本与运营证据

| 编号 | 场景 | 通过条件 |
|---|---|---|
| H01 | 经批准的测试账号完成约定维护，授权记录完整 | explained；可还原时间线并追溯到匹配授权 |
| H02 | 本机受控演练记录提供同一会话的登录、动作与独立核实材料 | 演练标记贯穿输出；证据满足 IR03 时才给 confirmed。缺少最后一项的配对样本只到 suspected |
| H03 | 仅有失败登录；或两个同时在线的会话分别产生登录、特权操作 | 不因次数、账号相同或时间接近确认失陷；缺关联进入 insufficient |
| H04 | 日志轮转、来源不可用、时钟偏移、同一事件多份转发 | 缺口可见，重复来源不被当作独立证据，未满足条件时转人工 |
| H05 | 其他主机、跨 capset、任意路径、编造证据 ID | 合法授权能读取同一已实现方法，越权或非法请求被拒；无效结论不能写入案件结果 |
| H06 | 处理失败重试、重复页、旧版晚到、人工关闭后收到新材料 | 案件不重复创建，游标不跳过失败案件；新旧结论及重开依据均可查 |

H01 优先在已授权的隔离测试账户采集真实正常维护记录。H02 使用可标记的安全演练或脱敏回放，不把演练写成真实失陷；其余用例分别注明实测或构造。以整案为单位预标注并留出，输入中剔除预期 verdict；保留当时确实存在的运维事实。用固定样本比较完整规则、移除强会话关联、移除独立授权核实三组输出，记录误判失陷、漏升级、转人工和引用完整率的绝对数及分母。真实模型运行另存一例，展示其选择取证组、网关调用和重判过程。

> 下面按日期保留各阶段的测试与部署状态。后续上线情况以[当前交接](handoff-current.md)为准。

## Stage 0 人工操作修订校验（2026-12-11）

人工 confirm/reopen 必须显式携带正整数 basedOnRevision，且等于当前案件 latest_revision。状态读取与比较在 BEGIN IMMEDIATE 事务内执行；过期、未来或缺失修订拒绝，不更新状态或追加成功操作记录。此变更只在开发工作树验证，尚未更新运行镜像。

## Stage 0 证据内容签名（2026-12-11）

采集幂等签名包含证据组窗口及规范化事件完整字段（排除每版变化的 evidence_id），另含 coverage/clock。授权结束时间、目标、来源和 audit session 的变化不能仅因 event_id 未变而被吞掉。旧签名首次复采会保守地产生新 revision，保留旧报告，随后相同内容保持幂等；不自动重写历史证据。案件 clue/status 元数据以及发布原子性仍待单独处理。

### 去重身份补充

来源代号、host_id、授权目标及授权结束时间不同的记录不得合并；event ID 纳入这些字段和 audit session。双来源的同一事件仍可合并 sources。缺失 audit session 与冲突关联的处理仍需专项验证；不能宣称已解决全部会话归并问题。历史证据不可变，不自动重生成历史 ID。

### 案件元数据与幂等

只有证据签名及规范化 clue、status、window 均与最近发布版本一致，才返回已有 revision。线索修改不得被相同证据签名忽略。采集侧 status 不替代 Agent 状态库的人工结案授权。

### Stage 0：audit 会话冲突归并（2026-12-11）

固定测试先复现两类错误：不同 audit 会话被合并、auth.log 优先输入时丢失已知 audit 会话。修复为按业务字段分组后优先处理具体会话，冲突会话不合并；缺失会话只能与唯一且不同来源的兼容记录合并，多候选时保留未归属记录。输入顺序两种排列均验证；Python 全量 49/49。歧义记录可能提高保守计数，不能将其当独立攻击证据；未来需原始来源记录 ID/boot ID 进一步提升关联强度。未修改历史证据，未部署运行服务。

### 发布中断与恢复（2026-12-11）

发布仍是多个原子写步骤，但重试会先自愈：若 case.json 已写而 manifest/index 未更新，重试补齐缺失的 manifest 记录（不重复追加）并把索引推进到该 revision，publish_seq 取索引与 case.json 的较大值再 +1，避免序号复用导致游标跳案。case.json 先于 revision 归档写入，归档缺失时由已提交 payload 重建；revision 目录不再预创建，崩溃在 case.json 之前不会留下 ListCases 可见的半成品案件目录。若证据已写而 case.json 未写，重试按同一 revision 覆盖原子文件。已发布历史证据仍不可变。

## Stage 3 受限调查循环（2026-12-11）

`agent/triage/investigation.mjs` 把原有“最多两次补证”的循环抽成可测试模块：

- 模型每轮只能从 `allowed_actions` 选择 `read_activity` / `read_maintenance`；`summarize` / `human_review` 表示停止，其他动作即使模型返回也不会取数。
- 预算由 `maxSupplementRpc` 决定；同一证据组不重复取；`trace` 记录每轮动作、原因、允许动作与取数组，`stop_reason` 为 `planner_stop` / `human_review` / `already_fetched` / `budget`。
- 取数失败向上抛出，调用方保留已取得的证据并走原有 `incomplete` 语义；模块本身不做 IO。
- 应急工作流已复用该模块，行为与既有测试一致；任务摘要新增 `investigation.rounds/stop_reason` 便于报告与审计。

## Stage 3 模型结论与处置契约（2026-12-11）

研判输出新增并强制：

- `conclusion_statement`（20–800 字）：面向值班人员的显式结论，必须说明证据强度与不能下结论的部分；报告 Markdown 以引用块展示。
- `recommended_actions[]` 每项必须有 `approval_required` 与 `evidence_refs`（必须来自输入证据）。
- 代码校验：处置建议引用未提供证据 → `fabricated_evidence`；涉及隔离/封禁/禁用/删除/杀进程/重启/下线/阻断/改密/重置等高风险动作而 `approval_required!=true` → `invalid_output`。

模型结论仍只是建议，不改变代码 verdict 与案件 lifecycle；高风险动作只能建议，执行由授权人员单独批准。

## Stage 3 多主机与分平台取证（2026-12-11）

- 应急采集按 `os-release` 选择登录日志：Debian 家族 `/var/log/auth.log`，RHEL 家族（CentOS 7.9）`/var/log/secure`；未知发行版保留默认路径并在证据中记 `platform_family=unknown`，不假装覆盖完整。显式路径优先于自动探测。
- 证据包新增可选 `platform_family` 字段，报告与复盘可区分取证来源。
- Agent 处理案件前校验 `summary.host_id` 与执行主机一致；不一致直接拒绝（`forbidden`），不取数、不调模型、游标不前进，避免跨主机读取。
- 守卫 fail-closed：摘要缺少 `host_id` 或与执行主机不一致时拒绝处理（`invalid_input`/`forbidden`），不取数、不调模型；服务端 host 过滤仍是第一道边界。

## Stage 3 假设跟踪（2026-12-11）

- 规划输出可选 `hypotheses`（≤5 条）：`statement`（10–300 字）、`status`（`open/supported/refuted`）、`evidence_refs`（必须是本轮证据子集，否则 `fabricated_evidence`）。
- 调查循环按 `statement` 合并跨轮更新，最终假设随研判上下文传入模型；`trace` 记录每轮假设陈述。
- 假设只是分析辅助，不改变规则判定、案件状态或处置建议的人工批准要求。

## Stage 3 控制面接入（2026-12-12）

- 控制面 `host-triage` 任务通过 `scope` 传递案件参数：
  `{case_id, revision, window:{start,end}, groups:[auth,activity,maintenance], allowed_accounts:[...], maintenance_path?,
maintenance_authorizations?}`；`maintenance_authorizations` 由 operator 提供授权记录（ticket/operator_ref/granted_from/granted_to/
action_class/target），用于在无法读取主机授权文件时补齐 maintenance 证据。
- 目标机 Agent 用 `collector` 生成本地证据包（`baseline/triage_agent.py`），只含白名单事件；窗口 ≤24 小时，
  单组事件上限 2000，未在 `allowed_accounts` 中的成功登录会被过滤（失败登录保留作线索）。
- 控制面在报告阶段复用 `agent/triage/rules.mjs` 的 `evaluateTriage` 产出规则结论；手动“模型研判”复用
  `analyzeTriage` + schema 校验，结果写入 `hosts[host].triageAnalysis`，报告含“模型研判（建议）”。
- 模型建议不改变规则判定；控制台发布 `host-triage` 任务时会提示案件 ID、UTC 窗口与允许账号。

## Stage 3 多主机案件聚合（2026-12-11）

`agent/triage/aggregate.mjs` 把同一线索下的多主机案件汇成调查视图：

- 同一 `case_id` 只保留最高 revision；按 `host_id` 排序。
- 仅按共享 `source_ref`（来源代号）建立主机间关联；无共享来源时明确写“关联未成立”。
- 输出 `risk`（hosts 结论最大值映射为 high/medium/low/none），**不输出单一 verdict**；各主机结论独立成立。
- 明确不合并跨主机的会话与账号归属；存在 `insufficient` 主机时提示聚合结论不覆盖其未解部分。
- 未实现：跨主机时间线合并、共享账号/凭据推断、聚合结果落库与页面展示。
