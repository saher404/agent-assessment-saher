# 容器端口发布基线巡检 Agent · 分任务实施计划

**完成目标**　考官登录云机后能挑一轮由时钟触发的运行，用调度记录找到 Guest、真实模型调用、经过 OctoBus 的业务取数和可复查的整改报告。考官可以用固定样本重跑评估，看见一条实践判据如何改变结果。

**阅读顺序**　[开发规范](../../../AGENTS.md) → 本计划 → [数据与判定契约](../../contracts.md) → [固定版本的官方源码依据](../../upstream.md) → [验收手册](../../acceptance.md)。[上一版大纲](2026-12-08-agent-assessment.md)保留题面概览。下文文件及命令是实施目标，当前交付为规划资料。

## 架构决策

| 决策 | 选择与原因 | 如何知道选择可行 |
|---|---|---|
| 调度与模型 | 由项目 scheduler 脚本在官方 Guest 派生镜像里启动确定性程序。该程序在业务流程中通过 `runtime.llm` 进行补证规划。采用 Node.js ESM 可直接使用上游 Guest SDK；受控宿主采集保留 Python 标准库 | 从实际定时器进入完整 Guest，读取一条证据并得到真实模型的有效结构化答复 |
| 能力边界 | 一个 Node.js OctoBus 服务包，两个只读 unary 方法，经私网 Connect RPC 调用；业务输入目录只挂载给服务侧 | 正令牌读取成功，缺令牌和超范围方法被拒；运行报告能定位同一请求的网关日志 |
| 状态与恢复 | SQLite 使用本地持久卷；不可变快照存证，报告按已落库结果重建 | 相同输入、并发重试和进程中断不会重复开单或错误关闭，重建 Guest 仍有历史 |
| 证据与价值 | 把实际绑定、覆盖度、身份和整改链写成可执行判据，用隔离自建环境采集。对留出案例做逐条消融 | 同一组输入可复跑；能解释改善、无变化及退化的样例，报告标明分母和数据来源 |

## 任务关系与时间预算

按一人约五个全职工作日估算，认证、考官来源和模型凭据的准备时间另计。开发目标已确定为阿里云杭州实例。先按[Workbench 接入手册](../../aliyun-workbench.md)取得远端只读返回，再在该机执行 T00–T10。模型服务准备期间可在该机先做 T02 的固定样本测试。

| 日程 | 任务 | 进入下一阶段前的证据 |
|---|---|---|
| D1 | T00 版本环境、T01 最小纵向联调 | 固定镜像清单；一条自动运行、一个真实模型记录和一条网关日志 |
| D2 | T02 快照与采集、T03 证据服务、开始布置留出场景 | 已人工核对的快照，真实服务包 catalog 和权限检查 |
| D3 | T04 判据、T05 状态、T06 模型、T07 端到端组装 | 稳定发现键、三态判定、一次补证和一对整改前后报告 |
| D4 | T08 评测、T09 重启／故障／访问边界 | 系列对照、清晰的误差解释、机器重启后的新一次自动运行 |
| D5 | T10 仓库、登录及面试交付；重跑验收 | 考官可用入口、已脱敏证据包、真实故障复盘 |

依赖关系为 `T00 → T01`、`T02 → T03/T04`、`T04 → T05`、`T01 + T03 + T04 → T06`、`T01 + T03 + T04 + T05 + T06 → T07`、`T07 → T08/T09 → T10`。T03 的云验收依赖 T00/T01；T08 的预标注与按场景划分须在运行留出评估前完成。时间紧时缩减纳管资产、报告样式和补证种类，保留定时、鉴权、真实模型、实测判据、整改复核及重启验收。

## T00 · 锁定运行环境和可复现入口

**输入与文件**　考核的公有云要求、[上游记录](../../upstream.md)、可用模型供应商。建立 `deploy/versions.md`、`deploy/compose.yml`、`.env.example`、`.gitignore`、`docs/progress.md`。以本项目目录为 Git 根。

- [x] 验证本机 Workbench 能进入指定杭州实例。2026-12-08 18:57（上海时间）实测返回 `Linux x86_64`，用户 `root`，系统 Ubuntu 24.04.5 LTS；[接入手册](../../aliyun-workbench.md)保留命令、退出码和资源记录。
- [ ] 在云端初始化或检出工作树。已检查约定路径 `/root/agent-assessment` 尚不存在，当前登录环境的 PATH 中未找到 `docker`。在 T00 安装并验证 Docker Engine、Compose 插件后，再执行项目构建和镜像检查。

- [ ] 核对云机 CPU、内存、磁盘和架构。按 Ubuntu 22.04/24.04、Docker＋Compose v2 规划；运行 Guest 建议 4 核 8 GB、系统盘至少 40 GB。记录公网出站至镜像仓库、依赖源和模型服务的实测。
- [ ] 验证题面三个官方镜像引用，确定版本及该架构的 digest，记录 CLI 和 Node 版本、SDK 版本、Docker Engine 及 Compose 版本。云机运行 `docker version`、`docker compose version`、`docker image inspect`；确认所选 Guest 可加载 `node:sqlite` 及匹配的运行时 SDK。
- [ ] 准备持久数据位置、受控快照目录和内部 Docker 网络。为两个 daemon 设置 `restart: always`。分别准备控制面令牌、capset 令牌、模型凭据；模板写变量名。保护管理配置与运行日志的读取权限。
- [ ] 初始化 SSH 候选账户和安全组方案。SSH 仅对约定来源开放，控制面仅内部或回环且有鉴权，OctoBus 不映射宿主端口。题面镜像和上游发布不一致时记录实际错误、替代官方来源及等价性依据。

**退出条件**　Workbench 已在指定实例上执行命令；`deploy/versions.md` 含可重拉的实际 digest 和对应配置说明；两个 daemon 状态可查询。认证受阻时记录具体错误并保留待验状态。

## T01 · 在业务开发前跑通最小纵向链路

**依赖与文件**　T00。建立根 `agent-compose.yml`、`agent/scheduler.js`、`agent/main.mjs`、`deploy/Guest.Dockerfile` 和 `services/baseline-evidence/` 的最小可导入包。T03 将补齐同一个包。

- [ ] 在官方 Guest 的锁定镜像上构建派生镜像，将代码、规则和锁定依赖放在 `/opt/baseline`，将持久卷挂到 `/var/lib/baseline-agent`。先验新 Guest 内的用户权限、Node SDK、卷写入及再建容器后的读取。
- [ ] 给服务侧挂只读证据目录，先放一份不含敏感内容的契约样本。导入 `baseline-evidence`、创建 `lab-evidence`、建立有 token 的 `baseline-reader`，初期只公开 `GetSnapshot`。Guest 通过数据面地址调用它，设置可核对的 call ID。这个输入的来源标识为联调样本。
- [ ] 接通 daemon 的模型配置，让 Guest 用 `runtime.llm` 对这份样本选择下一步，并验证返回结构。持久保存状态、时间、模型名和业务运行 ID；将 SDK 提供的供应商响应标识一并保留。
- [ ] 按[上游说明](../../upstream.md)注册脚本型 cron。先手动诊断，再等待时钟实际触发一次。联调可临时用每分钟 cron；复原每 15 分钟后执行 config/up 并检查已注册触发器。项目调度语法和字段均以锁定版本的规范化配置为准。

**退出条件**　同一自动运行有外层 scheduler run、Guest 命令 cell、应用 run ID、已匹配的 OctoBus 访问行和真实模型调用。跨容器访问、SDK 桥接或模型失败时先定位该层；离线 mock 仅用于该开发机上的回归测试。

## T02 · 定义契约、采集器和人工真值

**输入与文件**　[契约 §2–3](../../contracts.md)。建立 `schemas/snapshot.schema.json`、`schemas/change-record.schema.json`、`knowledge/assets.yml`、`collector/collect.py`、`collector/baseline-collector.{service,timer}`、`samples/manifest.jsonl`、`tests/test_collector.py`。

- [ ] 先写三种契约用例：完整运行态且零映射、地址族证据丢失、同 ID 字节摘要被篡改。定义目录中不可变样本与 latest 索引的关系。
- [ ] 从白名单资产读取必要的 Docker 字段并逐字段导出；对 Compose 归属、多副本、网络模式和 IPv6 状态写出“未知”的具体原因。默认每 5 分钟采样；以宿主机本地事务或锁保护序号，临时写入后原子发布。
- [ ] 布置内部演示服务。按事先写好的变更步骤采集整改前、重建中、整改后三批；另一组采用同服务名、不同项目作对照。用独立的配置、变更记录和操作者复核给出人工标签。
- [ ] 用 systemd timer 启动宿主采集。模拟部分实例无法读取，确认批次会记录缺项且不会把原成功结果伪装成最新观测。

**验证**　`python3 -m unittest discover -s tests -p 'test_collector.py'`；在自建机运行 `python3 -m collector.collect --once`（项目需实现该 CLI），核对脱敏字段、采样范围、序号和 SHA-256。保留一份真实样本和独立标注来源。

## T03 · 完成 OctoBus 能力和最小授权

**依赖与文件**　T02，云验收需 T01。建立 `services/baseline-evidence/{package.json,package-lock.json,service.json,config.schema.json,bin/evidence.mjs,proto/evidence.proto}`、`deploy/bootstrap-octobus.sh`、`tests/gateway.test.mjs`。

- [ ] 先按公共 proto 测试 latest、按 ID、上一批次、已查无变更、输入不合法、越界 ID 和不可用存储。服务从配置的根目录和索引查找，只接受有界选择器。
- [ ] 使用官方 SDK 构建受信任业务包。实例能读取只读证据目录，服务用户能通过健康检查。缺文件、权限失败、坏 JSON 产生可定位错误。固定包依赖，干净环境重新导入验证。
- [ ] 完成幂等 bootstrap。先保护空 capset，再绑定和选择方法；允许集合精确为两个。若已有额外授权则报告并收敛本项目管理的绑定。验证二次运行不增加实例、授权或重复 token，且已有令牌仍有效。
- [ ] 运行[验收 A03](../../acceptance.md)。用独立测试 capset 只授权一个已实现的方法，验证另一已实现方法被拒绝，以排除“方法本来不存在”的假阳性。

**验证**　`node --test tests/gateway.test.mjs`；再用真实 Guest 和真实网关执行带令牌、无令牌、错误令牌、合法但无权限四组请求。保存脱敏 catalog 和实际协议状态；handler 日志中不能出现完整凭据。

## T04 · 实现可执行的领域判据

**依赖与文件**　T02。建立 `knowledge/rules.yml`、`knowledge/cases.md`、`agent/rules.mjs`、`tests/rules.test.mjs`。输入为校验后的 snapshot、资产策略、规则版本和可注入时钟；输出为带证据引用的事实与三态判定。

- [ ] 用表驱动测试覆盖 R01–R04。区别 EXPOSE 与实际发布、回环与全地址、IPv4 与 IPv6、空列表与缺失、不同项目的同名服务、可归属的违规与其他副本未知同时出现。
- [ ] 实现稳定的资产键和证据引用，明确先检查时效、归属和适用性，再判断可证明的违规，最后判断能否证明全量合规。R04 的状态写入由 T05 负责。
- [ ] 把规则 ID、版本、适用条件、引用样本和注册函数连入同一执行路径。未知规则 ID 或证据字段变更必须触发错误或待复核。为每条经验记录何种条件下会误判，哪些部分仍为假设。

**验证**　`node --test tests/rules.test.mjs`。从一条机器输出的字段引用能定位到样本原始值；替换实际载入的规则版本后，目标边界用例可以观察到预期差异。

## T05 · 实现发现生命周期与故障恢复

**依赖与文件**　T04。建立 `agent/store.mjs`、`agent/migrations/001.sql`、`agent/report.mjs`、`tests/state.test.mjs`。数据库记录运行尝试、观测、发现周期、资产水位和待生成报告。

- [ ] 将业务键、决策幂等键和“同一资产最多一个打开周期”落实为唯一约束。事务内复查数据库水位；重复或旧批次不能推进状态。
- [ ] 用同一服务的三批快照测试开单、短暂消失保留、全量确认后关闭；增加同名跨项目、迟到、重复、并发、复发、策略变更七种场景。
- [ ] 提交前中断、提交后写报告前中断各测试一次。由已提交记录重建 JSON 和 Markdown，保证重试不重复开单；网关或模型失败仅追加不完整尝试。

**验证**　`node --test tests/state.test.mjs`；两个进程同时处理相同快照，活动发现数为一。关闭记录保留前后两批证据；重启后可复查。

## T06 · 让模型只作可验证的补证选择

**依赖与文件**　T01、T03、T04。建立 `agent/model.mjs`、`agent/prompts/triage.md`、`schemas/model-plan.schema.json`、`tests/model.test.mjs`。

- [ ] 给相同脱敏输入实现真实 SDK 和固定回放两种适配器。将初判、疑点、可引用证据及允许动作传入模型。输出按[模型契约](../../contracts.md)校验。
- [ ] 覆盖合法查历史、合法查变更、人工复核、伪造证据、不合法 JSON、超时、建议任意 URL 等输入。用固定时钟验证最多一次追加业务 RPC；证据仍不足时保留 REVIEW。
- [ ] 只有经校验的事实可进入报告正文。模型故障时返回 `incomplete` 并记录错误分类和本地调用标识；新重试可以重新规划，不覆盖既有成功判定。

**验证**　`node --test tests/model.test.mjs`；云端另取一例冲突样本，记录真实模型选择、实际执行的方法和重新判定结果。清晰样本也留下真实调用记录。

## T07 · 组装定时业务闭环

**依赖与文件**　T01、T03–T06。完成 `agent/main.mjs`、`agent/gateway.mjs`、`agent/scheduler.js`、`agent-compose.yml`、`tests/workflow.test.mjs`。实现根 `package.json` 及锁文件中的测试、评测入口。

- [ ] 串联“新建 attempt → GetSnapshot → 校验 → 初判 → 真模型规划 → 可选补证 → 重判 → 事务提交 → 报告”。成功返回 0，系统不完整返回非零并由 scheduler 暴露失败；业务违规属于一次成功发现。
- [ ] 从命令的结构化摘要关联 scheduler run、cell、app run、call ID、模型调用和报告。日志只输出白名单字段，校验引用、规则版本和快照摘要。
- [ ] 让两个独立定时周期观察同一服务的整改前后。重放一次缺样本时间窗。确认事实已经明确的违规不会被模型措辞降低；证据仍不足时不能关闭。

**验证**　`node --test tests/workflow.test.mjs` 和 `npm test`；云机按 A01–A06 完整采证。至少得到一对自动运行报告和一份证据不足报告。

## T08 · 验证领域知识的真实贡献

**依赖与文件**　T07；实验设计自 D2 开始。建立 `evaluation/run.mjs`、`evaluation/baselines/`、`evaluation/splits.json`、`tests/evaluation.test.mjs`、`docs/evidence/evaluation.md`。

- [ ] 将申报为实测的样本与构造的异常输入分栏。人工真值在执行 Agent 前记录，按完整变更序列划分开发／留出组。相邻快照、同一配置副本和派生变体留在同组。
- [ ] 固定数据版本、时钟、策略和模型回放。至少比较朴素基线、完整规则、去掉地址族覆盖检查、去掉重建保护四个配置。为禁用项声明明确退化行为；逐样本写出预期、实际、规则和状态差异。计划设置不作为实测结果。
- [ ] 统计误报、漏报、待复核和错误关闭，标注分母与无法计算项。把最有解释价值的一例退化或无收益写进知识文件。另行保留小规模真实模型记录，用于观察行为变化。

**验证**　约定 `npm run evaluate -- --split holdout --variant full`、`npm run evaluate -- --split holdout --variant all`。相同固定输入的两次评估须得到相同业务结果；结果可重算到单个样本。

## T09 · 云上恢复、网络边界和故障注入

**依赖与文件**　T07。交付 `deploy/verify.sh`、`docs/evidence/recovery.md`、`docs/evidence/access.md`。测试动作限本项目云机和隔离演示资产，先保存可恢复配置与当前 SSH 会话。

- [ ] 从 Guest 调用授权能力；从受控外部验收点检查本项目已知端口的访问边界；从宿主机检查发布、路由、监听和安全组。核对 SSH 与控制面鉴权。各观察点写清。
- [ ] 在隔离验收配置验证坏令牌、模型暂不可用、过期快照、只读取数失败；保留机器可读错误、正常恢复的下一次运行和历史发现。
- [ ] 重启整机，记录重启前后 boot ID。无需人工启动两个 daemon 和采样器，等待下一次实际 cron。核对服务状态、历史状态卷、新快照、新报告和新网关记录。

**验证**　按 A07–A09 留证。观察或故障演练期间保持真实 OctoBus 无公网入口；需要演示越界发布时使用隔离演示服务。

## T10 · 考官交付与面试演练

**依赖与文件**　T08、T09。完成 `README.md`、`docs/evidence/index.md`、`docs/postmortems.md` 和进度记录。

- [ ] 用干净检出复现安装、导入、项目注册、离线回放、查一次在线报告。README 记录版本、部署、设计、关键配置、真实问题与处理方式，以及考官登录信息。
- [ ] 检查 Git 待提交文件和历史，扫描明文凭据；检查展示用日志、快照、报告和截图的脱敏。确认考官获准访问 GitHub 仓库。
- [ ] 核对考官公钥指纹，加入指定非共享账户的 authorized_keys；保存直接登录所需地址、账户、端口和约定 SSH 来源。用单独会话核验 SSH 配置与只读核查命令能执行；准确标明考官私钥登录验证的执行方。
- [ ] 按 5/10/10/5 分钟演练。技术负责人从报告随机挑一条事实并回溯原始快照，再重跑一项消融。准备 2–3 个已真实发生、可给出证据的故障复盘。服务器自提交至面试结束保持在线。

**退出条件**　[验收手册](../../acceptance.md)每个硬性要求都有可查结果，真实执行与离线回放标识清楚；提交物为仓库地址、服务器登录信息和可现场复核的系统。
