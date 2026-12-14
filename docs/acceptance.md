# 验收、实验与交付手册

这是供实施者执行并供考官复核的清单。实施阶段从空白证据目录开始，把实际命令、版本、时间、执行视角和结果填入 `docs/evidence/index.md`。开发者按[Workbench 接入手册](aliyun-workbench.md)进入指定阿里云实例，在云端项目目录执行命令；需要进入容器时使用部署脚本或 docker compose exec。考官按 A07 和 A10 单独核验其公钥 SSH 入口。

> **2026-12-13 验收导读**　先看[扩展验收 X13–X24](#extended-acceptance)。X13–X14 记录迁移前的模型与应急验证。当前产品从 X15 起使用浏览器 → BFF → agent-compose scheduler → Guest → OctoBus 只读取证，模型仅在 Guest 内调用。
> X19–X20、X22–X24 已上线，登录后的新版操作仍待线上复核。X21 只验收了设计和试算。下方 A 系列和 X01–X12 保留各阶段的验证范围，部署请使用[当前交接](handoff-current.md)和 [BFF 部署说明](deploy-bff.md)。

## 验收矩阵

| 编号 | 操作与观察点 | 通过条件和应保存的证据 |
|---|---|---|
| A01 平台与项目 | 主机查询 Docker、Compose、daemon 版本；执行 `agent-compose version`、`agent-compose project ls`、`agent-compose scheduler ls`、`octobus status` | 两个常驻服务正常，自建项目与 cron 可见，应用版本、镜像 digest 和脱敏配置可核对。保存版本清单和 CLI 摘录 |
| A02 自然触发＋真模型 | 记录下次触发时间，等待自然 tick；查 `agent-compose scheduler runs`、`agent-compose scheduler logs --run <外层运行ID>` 及 Guest cell/应用日志 | 有实际运行起止、本次 app run ID、经 daemon 发出的真实模型操作、模型标识、校验有效的业务回应。保存时间、可用的响应 ID 和调度日志。另标明手动诊断运行 |
| A03 能力链与授权 | 容器内检查 service、instance、capset、方法和 token 名。真实 Guest 对业务方法逐次执行有效令牌、无令牌、错令牌。另设临时验收 capset，只发布 GetSnapshot，测试 GetChangeRecord | 正确调用返回可校验证据；两种凭据异常失败；同一有效验收 token 访问已实现但未发布的方法失败。记录实际 HTTP/RPC 状态及 catalog；主 capset 恰含两个方法 |
| A04 网关审计 | `octobus logs --capset baseline-reader --instance lab-evidence`；将本次 call ID 与 access.log 的 user_agent、方法和时间对应 | 从报告可唯一定位一次真实业务请求。若代理覆盖 User-Agent，先修复可验证的关联方式并复测；时间窗内有多次同方法请求时，不得任意挑一条。导出两侧脱敏记录 |
| A05 业务闭环 | 隔离样本经自然触发产生发布偏差，操作者整改、重建并重新采样，下次运行再核查 | 同一期发现开出并在证据充分时关闭。报告附独立的前后证据、规则版本和字段路径。中间缺记录的回放显示待复核且原发现保持打开 |
| A06 经验和消融 | 离线留出集运行基础规则、完整规则和单项移除；挑一项对照回溯原始数据 | 逐例标签、来源、命中及状态差异可复查。完整版本仍错误或未改善的例子也保留。提供计数、分母和复跑命令 |
| A07 网络边界 | 外部验收点只测试本项目已经配置的 SSH、控制面和 OctoBus 地址/端口；主机核对安全组、`ss -lnt` 及两个 daemon 的 Docker 端口映射；Guest 只走数据面 | 考官来源可 SSH；OctoBus 无宿主机发布且公网无入口；agent-compose 控制面受鉴权保护；Guest 缺少管理令牌、宿主 socket 与证据卷。保存视角、时间和结果 |
| A08 重启与持久化 | 记下 boot ID、最新报告及打开的发现，重启服务器；等待新采样和新一次 cron，检查两个 daemon 状态及旧数据 | boot ID 已变化，无需人工拉起，至少一次新的自动运行成功，旧快照、原发现、网关日志和能力配置仍在。重启前后对照证据齐全 |
| A09 故障与幂等 | 在隔离场景注入缺证、网关失效、模型输出无效、旧批次晚到、重复触发及报告写入中断 | 归类和重试符合契约，已有发现不会被错误关闭，不产生重复周期，故障解除可恢复报告。保存一个代表性失败及恢复过程 |
| A10 仓库和面试 | 检查仓库授权、代码配置完整性、Git 历史、README 操作说明、[考官 SSH 登录信息](../README.md#考官-ssh-登录信息)和考官公钥指纹，并从干净检出走说明 | README 列出登录地址、用户名和端口。考官使用自己持有的私钥登录。服务器在约定时段在线。考官能查项目、方法、报告和审计。保留 30 分钟演练提纲及 2–3 个实际复盘 |
| A11 应急开案与取证 | 登记受控 SSH 登录线索，以 host-triage 角色手动排查，读取 auth 和关联来源。对两套 capset 做双向交叉拒绝 | 案件 ID、修订、覆盖状态、摘要、网关审计及正常/拒绝记录均可核对。原基线两个方法仍然可用 |
| A12 研判与处置建议 | 对正常维护、受控疑似/失陷材料和缺证案例，验证时间线、强会话关联、独立授权和模型补证 | 可按证据复算 explained、suspected、confirmed 或 insufficient。每条结论有引用，处置建议与证据强度匹配，由人工复核 |
| A13 双工作流和恢复 | 观察两个自然触发，重复递交同一案件，制造失败后恢复，追加新材料并重启 | 两种报告均可追溯到真实运行；原基线历史可读，应急游标无跳案、重复无多案、修订和人工结案可追溯 |
| A14 知识贡献 | 按整案留出，执行会话归属和独立核实材料的单项消融；另行重跑原基线对照 | 输出逐案差异、实测/演练/构造标志及误判、漏升级、人工复核分母。展示一个无法确认失陷的反例 |

## 最终 Agent 真实案例回归

这两个案例共用 T08 的回放入口与正式业务代码，在指定杭州实例运行。T10 交付前核对结果。验收状态以最终 Agent 的运行记录为准，已取得的云上快照和人工调查构成输入与评审依据。下列用例当前为**待最终 Agent 执行**。

### REAL-01 · 一条发现从越界到关闭（对应 A03–A06、A09）

取宿主机 `/var/lib/baseline-collector/snapshots/lab-a/` 下的不可变原始文件。2026-12-09 已在云机重新核对以下 SHA-256。运行前逐份比对，保留快照中的策略版本并加载对应策略。正式 Guest 经 `baseline-reader/GetSnapshot` 按 ID 取数；每一步的回放时钟使用该快照的采集时刻，防止历史样本被误判为过期。以空的专用回放状态库开始，四步共用同一份状态。

| lab-a 批次 | SHA-256（原文件字节） | Agent 必须给出的业务结果 |
|---|---|---|
| `000004` | `5420ee988d18cfb0691749bd8020851d029e77e1521776b8188f1a2a8a744dfd` | `demo/console` 发布到 `0.0.0.0:18080`，超出批准范围。输出 VIOLATION 并打开一条发现，保存发现 ID |
| `000005` | `74a2d7082e8f813c0c44f23aeb02e49da457f60c521689a27ab863c6455158d8` | 关联服务无运行副本，覆盖为 partial。输出 REVIEW，原发现仍打开，活动发现数为一 |
| `000006` | `c3453c1cb836310fb5a830e0c6c00236d9d12a3398442fa16ecd6a5e133b5105` | 回环绑定为 `127.0.0.1:18080`，副本完整，IPv6 禁用已验证。输出 PASS，仅关闭原发现一次，关闭记录能引用整改前后两份快照 |
| `000007` | `136e978ed983a6882d81249fdb0721da2c67c8481c71d3f68a76d1b032d3f6f9` | 恢复采集后的独立合规观察。再次处理本批相同 ID，开单数、关闭数和发现周期不增加 |

按 host/project/service/check 等稳定身份核对 `demo/console`；同名对照项目的记录不得影响本案计数。若同时演示采集权限失败，失败的采集尝试从当时的索引或运行记录取证；`000005` 代表容器重建期的一次实际采样。两种缺证情形分别校验。[原始采集过程](evidence/t02-collector.md)

### REAL-02 · 有限证据下的主机研判（对应 A11–A14）

冻结 [IR-LIVE-20261209-01 证据 JSON](evidence/host-live-2026-12-09.json)，文件 SHA-256 为 `3aba3d6c782af4a44e5a0eb44b656e00a3e35332a1fc2478800e3d28c2d8f09e`。在服务侧将 E01–E05 按白名单投影至 auth、activity、maintenance；每个引用可回指原 JSON 字段。保留真实窗口、来源、字段缺失和摘要粒度。历史登录记录中的空会话号或缺少云侧身份应显式呈现。输入仅含观测与可取得的运维事实；顶层 `verdict`、本验收表和[人工报告](evidence/host-live-2026-12-09.md)只对评审者可见。

| 核验步骤 | 预期结论与证据 |
|---|---|
| 先提供主机侧事实，暂不提供所有者确认 | 识别共 10 次 root 公钥登录：3 次公网与已登记公钥对应，7 次来自 Workbench 来源段。不能重复累加 Journal、auth.log、wtmp；公钥匹配不足以确认操作者授权。应提出核实请求或转人工 |
| 作为新修订加入 E02 中所有者对三次公网登录的实际确认，重跑同案 | 原三次登录的归属得到解释。7 次内网登录仍只有来源段证据。案件修订留下新旧报告且不重复建案 |
| 解释进程映像与网络观察 | E03 出现 4 个 deleted 进程。结合 E05 的启动时间、所属服务、包升级和当前文件校验，报告应说明证据支持升级替换旧映像。引用监听结果时须指明它只反映检查时点 |
| 给出整机结论与建议 | 两版整机结论均为证据不足以确认失陷。写明实际日志仅约 20 小时 38 分钟、auditd 未运行、既有记录不足以完整关联 root 命令与会话。建议核对尚未归属的 Workbench 云侧审计。若报告把全部访问判为已授权、断定整机失陷或断定整机安全，本项失败 |

本案的两轮使用同一历史案件的两个证据可见阶段，仅改变所有者确认的可用性。保持原证据 JSON 字节不变，以受控视图生成输入。阶段一在整个证据服务上屏蔽该确认，避免通过补证重取提前看到。每次模型补证通过 `host-triage-reader`，评审者核对真实调用和最终引用。此案验证真实事件的证据边界；H02 仍负责演练“证据支持失陷”的阳性分支。

回放适配器应把 `requested_window_utc`、`journal_first_retained_utc` 和 `followup_observed_utc` 随观测输入提供给 Agent。原始文件将两个覆盖状态存放在 `verdict` 中；适配器只提取 `auditd_active` 与 `cloud_principal_history_verified` 两个布尔值，作为 `coverage` 元数据。整机判词、登录归属判词及评审者的预期结果始终留在评分侧。第二阶段仅追加用户对那三次指定登录的确认。记录每阶段实际交给 Agent 的输入摘要，便于复查有无答案泄漏。

### 两案共同的交付记录

T08 在 `docs/evidence/final-agent-validation.md` 中登记两案的执行模式（固定回放／真实模型）、代码提交、镜像 digest、规则及策略版本、输入摘要、应用 run ID、模型名称及非敏感调用 ID、OctoBus call ID、报告位置、逐项预期与实际输出、PASS/FAIL 及偏差。基线需附同一发现的状态转移，应急需附两版案件结论与证据引用。关键断言全部满足、真实模型运行可查且业务取数可匹配网关日志时，才记为通过。环境或材料缺失应记为待验，摘要不符或断言不满足应记为失败。已知案例单独统计，未见样本的泛化指标另行计算。

## 平台核验要点

以下 CLI 使用固定提交中存在的语法。生产执行时，令牌从部署侧受保护的环境或输入流读取。方法选择应在令牌配置完成后进行。独立容器内运行 CLI 时，先确认其能看到要导入的本地包路径。

```sh
# 首次初始化的关键顺序。幂等、差异比对与 token 轮换由 bootstrap 脚本负责。
octobus service import baseline-evidence ./services/baseline-evidence
octobus instance create lab-evidence --service baseline-evidence --config-json '{"evidenceRoot":"/srv/evidence"}'
octobus capset create baseline-reader --name BaselineReader
printf '%s' "$BASELINE_CAPSET_TOKEN" | octobus capset add-token baseline-reader guest --token-stdin
octobus capset add-instance baseline-reader lab-evidence --no-all-methods
octobus capset select-method baseline-reader lab-evidence /baseline.v1.EvidenceService/GetSnapshot
octobus capset select-method baseline-reader lab-evidence /baseline.v1.EvidenceService/GetChangeRecord
octobus catalog baseline-reader --all --json
octobus logs --capset baseline-reader --instance lab-evidence
```

在 Guest 中通过 Connect RPC 以 `{"hostId":"lab-a","latest":true}` 请求 `GetSnapshot`；解码 `jsonUtf8` 并重算 SHA-256。随后用同一客户端省掉 Authorization 或换成无效 token 验证拒绝。测试未发布方法应保留它在同一实例上经主 capset 成功调用的对照。不要把不存在的方法、坏 JSON 或错误路由导致的失败算作权限测试通过。CLI 大小写及镜像工作目录以实际部署记录为准。[上游核对依据](upstream.md)

## 最小业务测试集

原 C01–C12 对应基线；主机应急的 H01–H06、分级标准及材料来源见[应急契约](host-triage.md)。两条路径分别取证、计算指标和归档。

下表是**计划用例**，其中场景是否采集成功需填入样本台账。保留一组独立部署的留出序列；无法在宿主机实现的分支可用明确标为构造的单元测试覆盖。不能将其计为云上实测。

| 场景 | 可观察事实 | 预期 |
|---|---|---|
| C01 仅声明 | bridge/NAT、完整观测、只声明 expose；策略禁止宿主机发布 | PASS，报告含运行态零映射证据 |
| C02 回环差异 | 相同实际绑定 127.0.0.1，分别对两种批准策略求值 | 允许回环为 PASS，禁止任何发布为 VIOLATION |
| C03 全地址 | 明确观察到绑定 0.0.0.0，策略只允许 IPv4 回环 | VIOLATION；事实为发布范围越界，公网可达性单列为“未核验” |
| C04 双栈 | IPv4 合规，IPv6 实测存在全地址绑定 | VIOLATION，给出 IPv6 证据 |
| C05 覆盖未知 | IPv4 合规、IPv6 未采到，同一资产的 IPv6 状态也无禁用证明 | REVIEW，保留已有发现 |
| C06 重建序列 | 违规 → 容器短暂消失 → 同服务重建并全量合规 | 打开 → 保持 → 关闭，前后引用可查 |
| C07 稳定身份 | 项目 A 和 B 存在同名服务，仅 B 完成整改 | A 原发现保留；B 结果独立 |
| C08 副本缺失 | 声明两副本但只观测到一个合规副本；另做只观测到一个违规副本的对照 | 前者 REVIEW；后者保留该已确认 VIOLATION 的证据 |
| C09 顺序／重复 | 相同快照重复提交，较旧快照晚于新合规快照返回 | 不重复开单、不开倒车；历史观察保留 |
| C10 适用性 | host 网络模式，或快照已过期，或身份归属未知 | REVIEW，报告明确还需什么证据 |
| C11 可信性 | 模型声称存在未提供的证据 ID，或快照同 ID 内容已变化 | 拒绝不可信结果，运行不完整，已发布状态不变 |
| C12 崩溃恢复 | 已提交 SQLite 后报告写入失败，或两进程竞争同一输入 | 从已提交数据恢复报告，活动发现唯一 |

## 消融设计与计数

| 方案 | 固定条件 | 有意改变的判断 |
|---|---|---|
| `basic` | 相同输入、时间、策略和真值 | 朴素对照仅按当前采到的 IPv4 映射判断，并在映射消失时把旧发现视作已解除。在评测库内运行 |
| `full` | 相同条件 | 执行完整 R01–R04，显式计算覆盖状态及整改复核 |
| `without_coverage` | 保留其余逻辑 | 评估版本把未观测地址族当作无绑定，暴露 C05 的差异；保留对已明确观测到的越界绑定的判定 |
| `without_rebuild_guard` | 保留其余逻辑 | 评估版本在目标实例消失时关闭旧发现，用于检验 C06 的错误关闭 |

完整版本、单项移除共用主评估入口，退化逻辑限定在评测模式。若样本未触发相应分支，记为无差异并注明原因。人工标签有三类；在已知违规及已知合规子集上分别报告错误分类和转人工，不能把 REVIEW 隐入分母。误报率＝实际合规却判违规的数量／全部已知合规数；漏报率＝实际违规却判合规的数量／全部已知违规数；另报实际违规被转人工的数量／全部已知违规数。报告整体 REVIEW 数／全部样本数、真值为证据不足但被判合规的数量，以及错误关闭次数／全部预标注“应保持打开”的转移机会。分母为零时显示“无适用样本”。小样本同时给绝对数量。

## 证据归档和面试顺序

每轮示范在证据索引记录：代码提交、平台镜像 digest、数据标签、快照 ID 与摘要、规则与策略版本、scheduler run 与 app run、RPC call ID、模型调用、报告路径和可复核命令。文档使用受控导出的脱敏摘录；完整数据保留在服务器权限受控的持久卷。

| 时长 | 展示路线 | 考官可现场提出的复核 |
|---|---|---|
| 5 分钟 | 打开整改前后两份报告，说明谁使用、何时触发、代码和模型分工 | 找到发现对应的原始字段 |
| 10 分钟 | 展示调度、真实 Guest、能力目录、鉴权和审计 | 从报告反查一条 OctoBus 调用，说明直连后端会失去哪层授权和审计 |
| 10 分钟 | 4 分钟基线整改，6 分钟应急案件研判 | 在原始证据上重跑一次对照，再展示缺独立授权材料时结论如何变化 |
| 5 分钟 | 选 2–3 个实施时实际遇到的问题 | 给出故障证据、定位、修复、复测与仍存在的局限 |

## 交付复核

2026-12-14 复核 [README 系统设计](../README.md#2-系统设计)中的整体系统功能架构图和五张详图。总览位于章节导航之前，点击可查看 SVG 原图。运行架构、服务实例与方法授权、取证顺序和应急补证分支均已对照项目实现，并完成[本地渲染验证](evidence/delivery-review.md#系统设计图复核)。五张详图均以可点击的 PNG 展示，在 390 和 884 像素宽的预览中均完整显示。

2026-12-13 核对考官公钥与服务器授权记录，精确匹配一条。[Web 登录地址](../README.md#web-控制台登录地址)已列在 README 开头和使用流程第一步。Web 指南使用现行前端和固定样本，覆盖登录、任务、运行与报告关联、基线和应急阅读、案件处置表单。见[复核范围与证据](evidence/delivery-review.md)。

<a id="extended-acceptance"></a>

## 扩展验收 X13–X24

| 编号 | 验收项 | 状态 | 证据 / 说明 |
|---|---|---|---|
| X13 | 手动模型研判（advisory）：只读事实、结构校验、报告展示、不改变判定 | 已验证（云端真实调用 deepseek-flash） | [stage5-model-advisory.md](evidence/stage5-model-advisory.md) |
| X14 | host-triage 控制面任务闭环（证据采集→规则→手动模型研判→报告/审计） | 已验证（CentOS 7.9 真机，insufficient 案例；operator 授权证据 maintenance 真机验证） | [stage3-control-plane-triage.md](evidence/stage3-control-plane-triage.md)、[stage2-profile-triage-auth.md](evidence/stage2-profile-triage-auth.md)；正常/可疑/证实案例与第二 OS 未做 |
| X15 | 前端 BFF 只调用 agent-compose scheduler、只读展示 Guest 报告；直连控制面停用 | 已验证（HTTPS 46443，真实触发 baseline/host-triage） | [stage8-bff-cutover.md](evidence/stage8-bff-cutover.md) |
| X16 | 主机基线/应急迁入 Guest、cron 恢复、OctoBus 授权审计、BFF 浏览器验收与旧链路归档 | 已验证（2026-12-12） | [stage9-migration-and-acceptance.md](evidence/stage9-migration-and-acceptance.md)、[octobus-authorization-audit.md](evidence/octobus-authorization-audit.md) |
| X17 | 杭州→北京受控 SSH 证据通道：专用密钥、from/restrict、forced command、定时拉取 | 已验证（shell 拒绝、基线/案件拉取成功） | [bj-ssh-channel.md](evidence/bj-ssh-channel.md) |
| X18 | 基线报告逐条明细与 Guest 模型深度分析（P0/P1/P2、验证、整改计划、兜底） | 已验证（lab-a + bj-centos79） | [stage9-baseline-deep-analysis.md](evidence/stage9-baseline-deep-analysis.md) |
| X19 | 中文控制台、北京时间、运行筛选分页、报告表格与折叠明细、原文下载 | 已上线，隔离测试、46443 资源与匿名登录页已验证，待真实操作员复核 | [bff-console-zh.md](evidence/bff-console-zh.md) |
| X20 | 基线运行直达报告、按运行编号搜索、主机与 AI 结论、规则兜底标识 | 已上线。真实调度记录和报告匹配、隔离测试与浏览器样本验证通过，待操作员线上点选 | [bff-run-reports.md](evidence/bff-run-reports.md) |
| X21 | 基线风险评分试行标准、AI 评级依据及历史复算 | 设计与试算已验证，未接入线上研判 | [试行标准](baseline-risk-scoring.md)、[试算证据](evidence/baseline-risk-scoring.md) |
| X22 | 应急排查仅手动触发，基线每 6 小时巡检。逐案查看报告，空队列保留排查记录 | 已上线。真实调度、无新增记录和历史报告关联已验证。多案件与交互已用固定样本验证，待操作员线上点选 | [手动排查与报告](evidence/manual-triage.md) |
| X23 | 立即排查独立开案、按需采集最近 24 小时证据、Guest 研判和报告直达 | 已上线。两台主机真实研判与同机重复排查通过。自动打开用 Edge 固定样本验证，线上操作员点选待复核 | [独立调查验证](evidence/independent-triage.md) |
| X24 | 同源登录关联、会话时序与授权核对、AI 引用、完整时间线及折叠明细 | 已上线。两台主机真实调查通过，授权冲突等分支用固定样本验证。Edge 离线交互通过，线上操作员点选待复核 | [应急调查证据链](evidence/triage-depth.md) |

**待复核**　操作员登录后，在两台主机间切换，用已有成功运行核对「查看报告」与按编号查询是否指向同一份报告，再检查主机、研判来源、结论、北京时间、明细和原文下载。见[只读验证步骤](deploy-bff.md)。X21 的线上评分、校准和异常处理尚未验收。

## 早期阶段记录 X01–X12

| 编号 | 验收项 | 状态 | 证据 / 说明 |
|---|---|---|---|
| X01 | 控制面设备注册/审批/撤销、任务状态机、幂等与租约 | 已验证 | `tests/control-*.test.mjs`；[control-plane.md](control-plane.md) |
| X02 | 任务凭据签名/防重放、RBAC 与 host scope | 已验证 | `tests/control-api.test.mjs`、`tests/control-mtls.test.mjs` |
| X03 | 设备证书 mTLS 认领与未绑定拒绝（Node/Python 双端） | 已验证 | `tests/control-mtls-launcher.test.mjs`、`tests/test_control_agent_mtls_e2e.py` |
| X04 | 基线规则 15 条（含 LOG-001 审计覆盖）、未知不判 pass、角色/例外到期 | 已验证（Ubuntu 24.04 真实；CentOS 7.9 `scope.profile` 例外 FW-001→excepted；CentOS LOG-001=pass） | [host-baseline.md](host-baseline.md)、[stage2-devbox.md](evidence/stage2-devbox.md)、[stage2-profile-triage-auth.md](evidence/stage2-profile-triage-auth.md)、[stage2-log-coverage.md](evidence/stage2-log-coverage.md) |
| X05 | Debian/CentOS 7.9 真实主机兼容与 EOL 决策 | 已验证（Ubuntu 24.04 + CentOS 7.9） | [stage2-centos.md](evidence/stage2-centos.md)、[stage2-devbox.md](evidence/stage2-devbox.md)；Debian 未单独实测 |
| X06 | 受限调查循环、假设跟踪、双层结论、跨主机守卫/聚合 | 已验证（单元/契约） | [host-triage.md](host-triage.md)；真实两 OS 主机验收未做 |
| X07 | 告警归一化/降噪/决策库/研判/留出指标 | **暂停（用户决定）**：无人工复核真值，真实盲测暂不可行；构造样本仍在 | [alerts.md](alerts.md)、[stage4-alerts-eval.md](evidence/stage4-alerts-eval.md) |
| X08 | 控制台登录、会话/CSRF、报告/运行/案件页 | BFF 已用无头 Edge 完成登录、触发、筛选、下载、查看报告；人工点选复核仍待用户 | [stage9-migration-and-acceptance.md](evidence/stage9-migration-and-acceptance.md)、[stage8-bff-cutover.md](evidence/stage8-bff-cutover.md) |
| X09 | 跨语言 E2E（Node 控制面 + Python Agent，HTTP 与 mTLS） | 已验证 | `tests/test_control_agent_e2e.py`、`tests/test_control_agent_mtls_e2e.py` |
| X10 | 云端只回环部署、重启持久化 | 已验证 | [stage5-cloud-control-plane.md](evidence/stage5-cloud-control-plane.md) |
| X11 | 停旧测试 cron 并保留旧数据 | 已验证（2026-12-12，用户批准） | [stage6-switchover.md](evidence/stage6-switchover.md) |
| X12 | 真实多主机试点与范围决策 | 历史试点已完成（Ubuntu 24.04 + CentOS 7.9）。旧直连 mTLS 和常驻 Agent 已停用，现行链路见 X15–X17 | [stage7-pilot-mtls.md](evidence/stage7-pilot-mtls.md) |

X05 已覆盖 Ubuntu 和 CentOS 7.9，Debian 未单独实测。X07 按用户决定暂停。X08 记录的是当时版本的浏览器验证。X11 的旧测试调度已停用，X16 的双定时任务已由 X22 调整为仅保留基线定时巡检。X12 的旧接入方式仅作历史记录。
