# 进度记录

> 本文按交付保留历史记录。接手请先看[当前开发交接](handoff-current.md)和[本轮文档核对](evidence/docs-sync-20261212.md)。

**2026-12-11 18:52 同步与首项修复更新**：用户授权自主同步后，云机 fetch 证实旧引用过期；16 个代码文件与 GitHub 完全一致，README 属历史版本。已用 stash `sync-preserve-20261211` 保留全部旧改动并 ff-only 到 f9dec72，无 reset/强推。随后在指定云机先复现旧 revision 可关闭新案件的问题，再将状态读取及 revision 校验移入写事务，要求正整数且匹配最新版本；目标 Node 回归 14/14 通过。提交 `ab007a7` 经 bundle 校验同步到本机并成功推送 GitHub（云机直接 push 超时，不以超时当成功）。见[同步与版本护栏证据](evidence/stage0-revision-guard.md)。之前关于等待同步授权/脏树阻塞的记录为历史，现已解除。未重新构建业务镜像、未修改运行中服务或停用 cron；Stage 0 其余风险继续推进。

**2026-12-09 规划交接**　T00–T02 的开发产物作为已交付基础。下一项为 T03，新增应急工作以 IR-T1 至 IR-T4 跟踪。T01 留下的网关审计、模型引用校验、失败回传分别在 T03、T06、T07 验收。本条为计划更新，实际运行记录保留在下表。[当前实施计划](superpowers/plans/2026-12-08-implementation.md)

**2026-12-11 后续扩展规划与 Stage 0（规划已批准；实施受阻）**　已批准多主机安全运营 Agent 扩展路线：告警研判与降噪、Ubuntu/Debian 与 CentOS 7.9 全主机基线、以现有 `host-triage` 为基础的多主机自主应急调查、Web 控制台。主计划、分阶段退出条件、文档维护与旧测试云任务停用政策见[多主机扩展路线图](roadmap-multi-host.md)。已只读核对指定云机目标与现有测试触发器：远端 `/root/agent-assessment` 工作树存在大量未提交和未跟踪改动（模型两段式研判相关文件等），分支 `main` ahead 2；因此依规范暂停远端写入，保护现有工作，不 checkout/pull/覆盖。云端 `baseline-scanner/baseline-scan` 与 `host-triage/host-triage-poll` 当前均 enabled，确认仍是测试性任务；本轮未停用或修改。本机只读回归：`node --test` 覆盖现有 11 个测试文件 → 119/119 pass；`python -m unittest discover -s tests` → 40 tests OK；`node tools/build-project.mjs --check` → 生成项目文件一致。此前针对应急核心的 Node 13/13、Python 12/12 也通过。现有测试尚未覆盖全部静态审阅风险，不据此关闭发布原子性/签名/冲突去重/过期 revision 确认等事项。用户报告已向 GitHub 推送，但只读查询远端当前 main 的 `git ls-remote` 超时，尚未证实云机能看到新提交；最近一次成功的云机只读快照仍显示 ahead 2 且有未提交/未跟踪文件。下一步先再次确认云机远端 refs 和 dirty worktree 的归属，再决定安全同步方式；在此之前不 pull、不覆盖，Stage 0 风险回归和最终候选版本证据尚待完成。未接入新远端主机、未部署控制面/前端、未执行云端写入。旧测试任务须待新链路验收后并经用户单独确认再停用，历史数据保留。

格式与状态词见 [AGENTS.md](../AGENTS.md)。只把实际运行且符合退出条件的任务记为“已验证”；云机或模型凭据暂缺时，对应在线验收单列为待验。

| 任务 | 状态 | 实际变更与版本 | 验证命令及实测摘要 | 证据位置 | 未决项与下一步 |
|---|---|---|---|---|---|
| T00 | 已验证 | 新增 `.gitattributes`、`.gitignore`、`.env.example`、`deploy/{compose.yml,README.md,versions.md}`、`docs/{progress.md,evidence/index.md}`；云机安装 Docker CE 29.10.1 + Compose v5.8.1（阿里云 docker-ce 镜像源）；题面三镜像按 digest 拉取；两个 daemon 常驻 | `workbench exec uname -sm` 退出 0；`docker version` client=server=29.10.1；`docker compose config` 退出 0；`docker compose up -d` 退出 0，两容器 Up、`RestartPolicy=always`，octobus 无宿主端口、agent-compose 仅 `127.0.0.1:7410`；无令牌 401；`octobus status` → ok；容器内 `agent-compose version` → v2607.10.0 | `docs/aliyun-workbench.md`、`deploy/versions.md` §1–§5 | SSH 安全组规则未读取到（Workbench CLI 不管理安全组），宿主 sshd 监听 `0.0.0.0:22`，需按约定来源收紧 |
| T01 | 已验证 | 新增 `agent-compose.yml`（由脚本生成的单一来源产物）、`agent/scheduler.js`、`agent/main.mjs`、`agent/package.json`、`tools/build-project.mjs`、`deploy/Guest.Dockerfile`、根 `package.json`；派生镜像 `baseline-guest:t01`；daemon 接入 DeepSeek（`chat_completions`、`deepseek-flash`） | `node tools/build-project.mjs --check` 一致；`agent-compose config --quiet` 退出 0；`agent-compose up` 注册 project/agent/trigger 退出 0；`scheduler trigger` 得到 run `d1d9d9e8…`，sandbox `c1591766…`、cell `64bf18aa…`、app run `baseline-20261209021649071-8754f413`，模型 `deepseek-flash` 响应 ID `3563fdf9…`、1533 tokens、`action=read_change`、退出码 0 | `docs/evidence/t01-vertical.md`、`docs/evidence/t03-gateway.md`、`deploy/versions.md` §7 | OctoBus 访问行已由 T03 提供（200/401/403/404 均留证）；自然 tick 已验证（10:15、10:30 两次 cron run）；应用失败未传播为 run 失败（T07）；模型返回的证据引用需按契约校验（T06） |
| T02 | 已验证 | 新增 `schemas/{snapshot,change-record}.schema.json`、`knowledge/assets.yml`、`collector/{yamlite,schema,docker_source,collect}.py`、`collector/baseline-collector.{service,timer}`、`deploy/install-collector.sh`、`deploy/demo{,-b}/compose*.yml`、`tests/`（28 用例）、`samples/constructed/lab-a-000001.json` + `samples/manifest.jsonl`；`docs/contracts.md` §2 增补 | 本地 `python -m unittest discover -s tests` → **28 tests OK**；固定样本 `--once` sha256 `f452199c…`；篡改后 `--verify` 退出 4；4 进程并发序号 1..4。云上 timer 每 5 分钟，`lab-a-000001..000007`，`--verify` 7/7；整改前 `0.0.0.0:18080`、重建中 `replicas=not_running`、整改后 `127.0.0.1:18080`；移出 docker 组后 exit 3 且 `latest_seq` 不变 | `docs/evidence/t02-collector.md`、`samples/manifest.jsonl`、`/var/lib/baseline-collector` | 真实样本留在受控宿主机；Node 侧 schema 一致性对照留待 T04 |
| T03 | 已验证 | 新增 `services/baseline-evidence/{proto/evidence.proto,service.json,config.schema.json,lib/evidence.mjs,bin/evidence.mjs,package.json,package-lock.json}`、`deploy/bootstrap-octobus.sh`、`tests/gateway.test.mjs`、`tools/gateway-probe.mjs`、`docs/evidence/t03-{gateway.md,catalog.json}`；OctoBus 证据根改挂宿主机 `/var/lib/baseline-collector` | `node --test tests/gateway.test.mjs` → **11 tests pass**；`bash deploy/bootstrap-octobus.sh` 连跑两次 rc=0，service/instance/capset 计数保持 1/1/1、token 不重复；真实 Guest 请求：latest/by-id/previous/GetChangeRecord 均 **200**（by-id sha256 `5420ee98…` 与验收手册 REAL-01 一致），无令牌/错令牌 **401**，无选择器 **400**，跨主机 **403**，未知快照 **404**；验收 capset 仅 GetSnapshot：取快照 200、`GetChangeRecord` **404 method is not exposed by capset**（主 capset 同方法 200，排除假阳性） | `docs/evidence/t03-gateway.md`、`docs/evidence/t03-catalog.json`、`deploy/versions.md` §8 | 应急 capset 隔离在 IR-T2；catalog 的 `--md` 导出可选。下一步 **T04**（基线规则）或 **IR-T1**（应急取证） |
| T04 | 已验证 | 新增 `knowledge/rules.yml`、`knowledge/cases.md`、`agent/rules.mjs`、`tests/rules.test.mjs`（21 断言）、`tools/rules-replay.mjs`；根 `package.json` 增加 `yaml` 依赖与 test 脚本；`knowledge/assets.yml` 增加 `policy` 字段 | `node --test tests/rules.test.mjs` → **21/21 pass**；REAL-01 四份真实快照回放：`000004` VIOLATION（R01）、`000005` REVIEW（zero_running_replicas）、`000006`/`000007` PASS，`demo-b` 始终 PASS；四份 sha256 与验收手册逐字一致；规则禁用后同一用例结论变化；未知规则 ID/未注册执行器 fail-closed；`resolvePointer` 能把引用还原为原始 binding | `docs/evidence/t04-rules.md`、`knowledge/cases.md` | R04 关闭资格待 T05 传入 `prior` 状态；与 Python `yamlite` 的解析一致性对照留到 T08 |
| T05 | 已验证 | 新增 `agent/migrations/001.sql`、`agent/store.mjs`、`agent/report.mjs`、`tools/replay-state.mjs`、`tests/state.test.mjs` + `tests/helpers/*`；根 `package.json` 增加 `test:state` | `node --test tests/state.test.mjs` → **12/12 pass**；真实快照 `000004→000007` 回放：opened → kept → closed → none，活动发现数 1→1→0→0，关闭记录含前后快照与规则 ID；两进程同时处理同一快照活动发现数为 1；提交前中断回滚、提交后中断可由 `flushReports` 补齐且不重复开单；策略更版不自动关闭；不完整尝试只追加 | `docs/evidence/t05-state.md` | 报告里的 `rpc_calls`/`model_call` 待 T07 接入；云上状态卷路径待 T07 |
| T06 | 已验证 | 新增 `agent/model.mjs`（真实 facade + 固定回放双适配器）、`agent/prompts/triage.md`、`schemas/model-plan.schema.json`、`agent/validate.mjs`、`tests/model.test.mjs` | `node --test tests/model.test.mjs` → **11/11 pass**；伪造证据、非法 JSON、超时、401、动作越界、额外 URL 字段均按分类拒绝；云端三次真实调用：`dc6f4937…`、`3a91b184…`、`15dba19f…`（均为 `deepseek-flash`） | `docs/evidence/t06-model.md` | 应急动作校验在 IR-T3；"每轮最多一次补证 RPC"由 T07 强制 |
| T07 | 已验证 | 新增 `agent/gateway.mjs`、重写 `agent/main.mjs`、更新 `agent/scheduler.js`（token 下发/卷挂载/失败传播/指定快照回放）、`deploy/Guest.Dockerfile`（`baseline-guest:t07`）、`tests/workflow.test.mjs`；根 `package.json` 增加 `npm test` | `node --test tests/workflow.test.mjs` → **10/10 pass**；云端真实闭环 `000004→000005→000006`：opened→kept→closed，模型 `summarize/read_previous/summarize`，RPC 1/2/1；状态卷 `deploy/data/baseline-agent/state.db` 与报告落盘；关闭证据含前后快照与规则 ID；审计 UA 为 `baseline-agent/0.2.0 <app_run_id> <call_id>` 且与报告 call id 一致；失败运行被 scheduler 标 `failed` | `docs/evidence/t07-workflow.md`、`t07-close-report.{json,md}` | A05/A06 完整采证留 T08；自然 cron 的重启续跑待 T09；`scheduler.state` 中的 capset token 不导出 |
| T08 | 已验证 | 新增 `evaluation/{run.mjs,build-fixtures.mjs,build-triage-fixtures.mjs,splits.json,truth.json,triage-truth.json}`、`evaluation/baselines/*`、`evaluation/data/`（基线真实 4 份 + 构造 7 序列；应急整案 9 个）、`tests/evaluation.test.mjs`、`tools/publish-triage-case.mjs`；根 `package.json` 增加 `evaluate` | 基线：`full` 留出组 **13/13**、全部 18/18；三组消融可见错误关闭与漏报。应急：`--workflow host-triage --split all --variant all` → `full` **9/9**（误判失陷 0、漏升级 0、转人工 5、拒绝 1、引用完整 8/8）；去掉会话归属 6/9（漏升级 1、转人工 8）；去掉授权核实 7/9（漏升级 1）；两次运行一致。REAL-02 云端回放 `IR-LIVE-20261209-01` → `insufficient`（gaps `coverage_auth_partial`/`no_completed_action`，3 RPC、2 模型调用）；REAL-01 四批 PASS | `docs/evidence/evaluation.md`、`host-triage-live-report.{json,md}` | 样本量小；H06 的重复/旧版/人工动作由状态与工作流单测覆盖，不作为判定样本；资产级目标仍不可从命令类推断 |
| IR-T1 | 已验证 | 新增 `collector/triage_case.py`、`collector/triage_sources.py`、`schemas/triage-{case,evidence}.schema.json`、`knowledge/triage-hosts.yml`、`tests/test_triage_collector.py`（10 用例）、`tests/fixtures/triage/*`、`samples/triage/`（构造样本 + 独立标签） | `python -m unittest discover -s tests -p 'test_triage_collector.py'` → **10/10**；全量 Python **38/38**；云端演练账户真实采集：`IR-DRILL-20261209-01` revision 1→4，最终 rev4 auth 1 / activity 3 / maintenance 1，`verify` 16/16，原始 IP 不落盘；journal 与 auth.log 同一条登录去重并保留双来源；T02 云端回归 `rc=0` | `docs/evidence/ir-t1-triage.md`、`samples/triage/`、云上 `/var/lib/host-triage` | IR-T2 的服务与读取接口（`ListCases`/`GetCaseEvidence`）待实现；真实样本留在受控主机；演练账户已删除 |
| IR-T2 | 已验证 | 新增 `services/host-evidence/`（proto、lib、bin、service.json、config schema、锁文件）、`deploy/bootstrap-host-triage.sh`、`deploy/probe-triage.mjs`、`tests/triage-gateway.test.mjs`；compose 增加 `/srv/triage:ro` 挂载 | `node --test tests/triage-gateway.test.mjs` → **12/12**；云端 catalog：`triage-reader`=2、`triage-acceptance`=1、`baseline-reader`=2；Guest 探针 `probe_ok=true`：reader/acceptance 合法方法 200，acceptance 越界 404，双向交叉 token 401，基线回归 200；`IR-DRILL-20261209-01` rev4 证据摘要校验通过；7 个 call id 在 access.log 全部命中 | `docs/evidence/ir-t2-triage-service.md` | IR-T3 消费这些方法（规则/模型/报告）；Guest token 下发在 IR-T4 接入调度；跨组时间线由规则层合成 |
| IR-T3 | 已验证（规则/报告/状态机） | 新增 `knowledge/triage-rules.yml`、`agent/triage/{rules,model,report,store}.mjs`、`agent/triage/prompts/triage.md`、`schemas/triage-{report,plan}.schema.json`、`tests/triage-{rules,state}.test.mjs`；IR-T1 证据补 `audit_session_ref` 与 `decision: denied`，样本重生成 | `node --test tests/triage-rules.test.mjs` → **11/11**；`node --test tests/triage-state.test.mjs` → **6/6**；全量 Node **102/102**、Python **38/38**；H01 explained、缺独立材料 suspected、拒绝材料 confirmed、仅失败/不同会话/覆盖不足 insufficient；移除拒绝材料不会停在 confirmed；报告引用逐条校验，伪造指针拒绝；旧版晚到/重复页/重试/人工确认与重开均收敛 | `docs/evidence/ir-t3-triage-rules.md` | 资产级目标不可从命令类推断，授权匹配到主机级；真实案件与真实模型选择待 IR-T4 |
| IR-T4 | 已验证 | 新增 `agent/triage/{gateway,main,scheduler}.mjs`、`tools/build-project.mjs` 双 agent 生成、`baseline-guest:t08`、compose `TRIAGE_CAPSET_TOKEN`、`tests/triage-workflow.test.mjs`；采集器修正 sudo/logind 解析、去重键与时钟边界 | `node --test tests/triage-workflow.test.mjs` → **7/7**，全量 Node **110/110**、Python **38/38**；云上两 agent 注册且 `build-project --check` 通过；真实 `IR-DRILL-20261209-06` → **explained**（3 RPC / 2 真实模型调用 / 时钟全 trusted）；case 01/02 正确落 `insufficient`；空闲轮询不调模型；人工 confirm→closed、reopen→open；基线回归与并发触发均 rc=0；3 个 call id 与审计一致；报告归档 | `docs/evidence/host-triage.md`、`host-triage-report.{json,md}` | T08 已补齐主机应急评测（H01–H06）与 REAL-02；M01 后每案另加 1 次研判调用（见 M01 行）；会话归属依赖 logind/audit session，缺失时保持 insufficient |
| T09 | 已验证（A07 外部视角受限） | 新增 `deploy/verify.sh`、`docs/evidence/{access,recovery}.md`；基线调度支持 `replay_clock=wall` 诊断回放 | `verify.sh` 重启前后均 `VERIFY_OK`；故障注入：坏令牌 `incomplete/unauthenticated`、网关停止失败、模型不可用 `incomplete/unavailable`、过期快照 `REVIEW stale_snapshot`，解除后下一次运行成功且历史发现不变；整机重启 boot `1da70656…`→`803893ae…`，未人工启动，02:15Z 自然 cron 双角色成功，新快照 259/261、新报告 `baseline-20261210021501990-299efcc2`、旧发现与 10 份应急报告保留，应急空闲 `cursor=13` 未调用模型，两套 token 重启后仍双向拒绝 | `docs/evidence/access.md`、`docs/evidence/recovery.md` | 工作站存在透明代理，外部 TCP 观察不可信；安全组无云凭据未核对；考官来源 SSH/账户待 T10 |
| K01 | 已完成（知识沉淀，非任务卡） | 新增 `knowledge/login-attribution.md`、`knowledge/incident-patterns.md`；`knowledge/cases.md` 增补数据依据；采集器加 `source_scope`，研判加 `signals.source_scopes/failed_then_success/login_baseline`；`README` 增经验来源节 | 外部数据：7739 条告警中 107 条登录类逐条判定、7 份应急报告；Node **119/119**、Python **38/38**；提交 `4b30fd1`；云端报告 signals 正常落库 | `knowledge/*.md`、`docs/evidence/index.md` K01 行 | 107 条明细 CSV 未做逐条回算，阈值仍来自方法文档；真实数据不外推 |
| P01 | 已完成（提示词重构，非任务卡） | 基线与应急**规划**提示词重写为契约式（字段表、枚举、长度、互斥、选择顺序、禁令、示例、自检）；新增 `tests/prompt-contract.test.mjs`；README 增四份提示词索引 | `node --test tests/prompt-contract.test.mjs` → **3/3**；全量 Node **119/119**；云端真实模型规划调用成功；提交 `9164b1d` | `agent/prompts/triage.md`、`agent/triage/prompts/triage.md` | 规划输出非法时暂无“带错误重试一次”的修复回路，仍按 incomplete 交下一轮 |
| M01 | 已完成（两段式研判，非任务卡） | 新增 `schemas/{baseline,triage}-analysis.schema.json`、`agent/prompts/analysis.md`、`agent/triage/prompts/analysis.md`、`agent/migrations/002.sql`；基线/应急增加研判阶段与报告“模型研判”章节；应急支持 `proposed_verdict` 与 `verdict_alignment`；代码校验资产覆盖/暴露一致性/证据子集/影响级别 | Node **119/119**、Python **38/38**；云端基线 `model_analysis.ok=true`；应急 `IR-LIVE-20261209-01` rev6：`proposed_verdict=insufficient`、`analysis_error=null`、`verdict_alignment.agrees=true`；提交 `296f41f` | `docs/evidence/index.md` M01 行、`docs/contracts.md` §5–§6、`docs/host-triage.md` | 研判失败目前只记录 `analysis_error`，不自动修复重试；基线报告尚无独立 JSON Schema（分析 schema 单独校验） |
| T10 | 交付材料复核 | README 提供考官 SSH 登录地址、用户名、端口、运行架构和操作说明。 | 2026-12-13 再次从所提供的公钥比对，授权记录精确匹配 1 条 | [公钥核对](evidence/t10-access.md)、[交付复核](evidence/delivery-review.md) | 外部登录由考官侧核实 |

### Stage 0：签名覆盖修复（2026-12-11）

在云机增加签名字段与窗口测试，修复前 5 个断言失败；改为规范化完整事件与窗口后通过。新增真实 collect 调用回归：只变授权 target 必须递增 revision，相同内容再次采集保持幂等。修复尚未部署至运行服务；冲突去重、发布恢复和案件元数据仍待完成。

### Stage 0：来源与授权去重边界（2026-12-11）

新增同秒事件来源/目标/授权结束时间/主机差异回归，修复前四个子测试失败（不同事件被合并）。去重键补齐这些字段，event ID 同步纳入来源、授权字段及 audit session；保留同一事件 journal/auth.log 双来源合并正例。audit session 冲突与缺失会话归并尚待独立处理，本项不代表去重风险全部解决。开发改动未部署运行服务。

### Stage 0：版本护栏负测与累计回归（2026-12-11）

新增 confirm/reopen 对缺失、null、零、负数、小数、字符串、NaN、Infinity、过期与未来修订的拒绝测试；每次拒绝后状态及人工成功记录不变，随后合法确认成功，验证事务可恢复。云开发机隔离网络、只读挂载工作树的 Node 全量测试通过；宿主 Python 46/46，build --check、git diff --check 通过。新测试之外，本轮不改变业务代码，未部署或操作真实案件。

### Stage 0：案件元数据幂等（2026-12-11）

线索 summary 变化但证据不变的发布测试先失败（revision 1 未递增到 2）。修复采集早退条件：证据签名、规范化 clue、status、window 都一致才幂等返回；序号和摘要不修改旧历史。线索变化生成新版、重复输入幂等测试通过。未部署服务，发布中断恢复仍待完成。

### Stage 0：audit 会话冲突归并（2026-12-11）

固定测试先复现两类错误：不同 audit 会话被合并、auth.log 优先输入时丢失已知 audit 会话。修复为按业务字段分组后优先处理具体会话，冲突会话不合并；缺失会话只能与唯一且不同来源的兼容记录合并，多候选时保留未归属记录。输入顺序两种排列均验证；Python 全量 49/49。歧义记录可能提高保守计数，不能将其当独立攻击证据；未来需原始来源记录 ID/boot ID 进一步提升关联强度。未修改历史证据，未部署运行服务。

### Stage 0：发布中断恢复（2026-12-11）

新增注入式回归：case.json 后崩溃、manifest 后崩溃、case.json 前崩溃三种时点。修复前重试不更新索引（publish_seq 停在 1）。修复后：重试自愈 manifest/index 且不重复记录（verify checked 仍为 8），publish_seq 单调递增（后续发布为 3）；case.json 前崩溃不留案件目录，重试得到 revision 1 / seq 1，verify 4 条。Python 全量 52/52。尚未部署运行服务，服务端 ListCases 对真正损坏 case.json 的 UNAVAILABLE 语义保持不变。

### Stage 0 汇总（2026-12-11）

主要数据一致性风险全部红绿回归：人工确认版本护栏、证据签名、来源/授权/会话去重、案件元数据幂等、发布中断恢复。云端隔离执行 Node 121/121、Python 52/52、build 一致。周期任务清单（两个测试性 cron）、停用/回滚预案已写入 [证据汇总](evidence/stage0-baseline.md)，尚未执行停用。剩余：日志保留范围/轮转判定、syslog 跨年与时区、模型错误正文、队首阻塞指标、finishReason 校验；Stage 0 保持进行中。

### Stage 0：模型通道错误与完成状态（2026-12-11）

上游 HTTP 错误正文不再拼入异常消息（保留状态码分类），避免正文随错误落库；响应 `status` 存在且非 `completed` 时按 `invalid_output` 拒绝，避免 failed/incomplete 的可解析文本被当成成功。新增两条回归；兼容未返回 status 的网关（仍按原有 JSON/schema 校验）。未部署运行服务。

### Stage 0：来源覆盖与跨年解析（2026-12-11）

auth.log 轮转判定改为扫描文件前 50 行中第一条可解析时间戳，避免日志开头为无关行时把已轮转文件判为完整；无可解析行时保持 `ok` 但保留为空（不臆造覆盖）。传统 syslog 时间戳不含年份，窗口起始为 12 月时，1 月记录按次年解析，避免跨年案件丢失事件。新增 5 条测试（无关前缀、保留完整、全部无关、跨年、同年）。journald 的保留范围仍未校验，历史时区仍使用采集时偏移，作为已知限制保留。

### Stage 0：journal 保留范围与队首阻塞指标（2026-12-11）

journald 采集新增保留起点探测（`short-unix` 首行，仅读第一行并终止），保留起点晚于案件窗口起点时标记 `rotated` 并写明原因；探测失败保持 `ok`，不臆造完整。宿主轮询在队首案件失败时输出 `case_blocked_at_head` 结构化 stderr，并在返回值中带 `blocked_case{case_id,revision,error_class}`，保留“不跳过失败案件”的语义但让阻塞可观测。新增 3 条 Python 测试与 1 条 Node 断言；Python 60/60。

### 迁移收口：Guest 主机基线/应急、cron、OctoBus 审计、BFF 验收（2026-12-12）

- 主机基线 15 条规则迁入 Guest（`agent/host-baseline` + `collector/publish_host_baseline.py`，镜像 t09）；
- 恢复 cron：baseline 6h、triage 15m；
- 真实案件 `IR-20261212-10` 经 OctoBus 处理；BFF 确认结案落 Guest `triage_manual_actions`/`triage_case_state`；
- OctoBus 四层授权与访问日志核对；旧直连控制面/Python Agent 归档（标签 `legacy-control-plane-retired-20261212`），CentOS service 已停用；
- BFF 浏览器点选验收通过（登录、触发、搜索、下载、查看报告；截图 3 张）；
- 基线报告升级：15 条规则逐条观测/期望/风险/修复/验证 + Guest `deepseek-flash` 结构化深度分析
  （P0/P1/P2、分阶段整改、残余风险、下一步），失败时规则库兜底；lab-a 与 bj-centos79 实测；
- 杭州→北京受控 SSH 通道：专用 ed25519、`from` + `restrict` + forced command、known_hosts 固定；
  每 15 分钟拉取基线/案件，`ssh ... id` 被拒绝（exit 2），案件 `IR-20261212-BJ2` 经通道发布并分析；
- 第二台真实目标机北京 CentOS 7.9 接入：基线快照 `bj-centos79-000001`，15 规则 pass10/fail4/unknown1；
  应急案件 `IR-20261212-BJ1`（2 轮调查、3 次模型调用）通过；BFF 下拉选择北京主机触发成功；
- 证据见 [stage9-migration-and-acceptance.md](evidence/stage9-migration-and-acceptance.md)、[octobus-authorization-audit.md](evidence/octobus-authorization-audit.md)。

### 架构纠偏：BFF over agent-compose + OctoBus（2026-12-12）

用户指出最终产品必须走 agent-compose + OctoBus，新增页面只负责触发与展示。已停止直连控制面容器，
新增 `server/bff-*`：登录/CSRF、触发 scheduler（CLI 或 Docker Engine API）、只读展示 Guest 报告、
案件 confirm/reopen；46443 已切到 BFF。真实触发 baseline（~6.8s）与 host-triage（~1.0s）成功并读取报告。
Node 225、Python 177；证据见 [stage8-bff-cutover.md](evidence/stage8-bff-cutover.md)。

### 基线新增 LOG-001 审计覆盖（2026-12-12）

采集 `systemctl is-active auditd`、`/var/log/audit` 是否存在、`journalctl --disk-usage`；规则 LOG-001：
active → pass，inactive/failed → fail，命令不可用 → unknown。基线规则增至 15 条；Python 177（新增 3 条测试）。CentOS 真机验证：LOG-001=pass、coverage.audit=ok、15 条规则（pass 10/fail 4/unknown 1），证据见 [stage2-log-coverage.md](evidence/stage2-log-coverage.md)。

### 方向调整：告警降噪暂停，优先应急与基线（2026-12-12）

用户决定：没有人工复核处置结果，告警降噪真实盲测暂不可行，**Stage 4 标记暂停**（代码与构造样本保留，
未来有真值再开发）。当前优先 Stage 3 主机应急排查与 Stage 2 基线巡检。

补充并真机验证：baseline `scope.profile` 例外（CentOS FW-001→excepted，counts.excepted=1）；
host-triage `maintenance_authorizations`（CentOS 任务产出 maintenance 包 1 事件）。Python 174、Node 220。
证据见 [stage2-profile-triage-auth.md](evidence/stage2-profile-triage-auth.md)。

### P0-2 完成：host-triage 真实闭环（2026-12-12）

云端 CentOS 7.9 执行 `task-2411ec0e…`（case IR-20261212-03）：Agent 采集 auth 23/activity 5 事件 → 控制面规则 `insufficient`（28 时间线事件、2 缺口）→ 手动模型研判 `deepseek-flash`（response a926671d、15,216 tokens、finish=stop）→ `insufficient / medium / P1 / 5 条建议`，报告与审计齐全。过程中修复：triage 结果 8KB→256KB、Python 3.6 future 导入、模型 JSON 多候选提取、triage 输出预算 2500→6000、调试文件改为按需。证据见 [stage3-control-plane-triage.md](evidence/stage3-control-plane-triage.md)，验收 X14 已记录。

### P0-2：host-triage 接入控制面任务（2026-12-12）

- `baseline/triage_agent.py`：按任务 `scope` 采集证据包（case/revision/window/groups/allowed_accounts），
  复用 `collector.triage_case.build_package`；窗口与事件数受限；Agent 认领 `host-triage` 后上报证据。
- 控制面 `server/triage-analysis.mjs`：复用 `evaluateTriage` 产出规则结论；手动研判复用 `analyzeTriage`+
  schema 校验，写回 `triageAnalysis` 并审计 `triage_model_review`；报告渲染规则结论与模型建议。
- 控制台发布 `host-triage` 时提示案件 ID/UTC 窗口/允许账号；测试新增 4 条 Node + 4 条 Python；
  Node 219、Python 172。**尚未在真实主机跑完整 triage 任务**（下一步）。

### P0-1：控制面模型研判（advisory）（2026-12-12）

新增 `server/model-client.mjs`（OpenAI 兼容 chat/completions，超时/错误分类、不回显上游正文）、
`server/model-advisory.mjs`（规则事实摘要、结构化校验、证据引用与处置审批校验）、
`POST /api/v1/tasks/{id}/review`（operator `task:review`，仅 succeeded，手动触发）与任务
`modelAdvisory`/审计 `model_review`；控制台成功任务新增“模型研判”按钮。新增 10 条测试；模型建议不改变判定。
模型凭据从 daemon 环境写入 `/root/control-plane/model.env`（600），不进入仓库/日志。云端真实调用成功：`deepseek-flash`、response `93bcb29b…`、1589 tokens、结论 suspicious、5 条建议；首轮非纯 JSON 已用括号提取器修复。报告 Markdown 增加“模型研判（建议）”小节；验收 X13 已记录。证据见 [stage5-model-advisory.md](evidence/stage5-model-advisory.md)。

### 路线图缺口分析（2026-12-12）

新增 [roadmap-gap-analysis.md](roadmap-gap-analysis.md)：逐阶段已完成/缺口、跨阶段问题与 P0–P2 优先级。核心结论：Stage 3 尚未接入控制面任务（host-triage 任务会 `unsupported_workflow`），模型研判不在当前链路；Stage 4/5 缺真实盲测与人工交互验收；运维缺定时备份/日志轮转/证书续期。

### Stage 5：HTTPS 控制台监听（2026-12-12）

`standalone` 新增可选 `CONTROL_HTTPS_PORT`（复用服务端证书、不要求客户端证书，供浏览器直连）。新增 2 条测试（HTTPS 页面/健康检查、非回环与缺证书校验）；Node 全量通过。云端已启用 HTTPS 控制台并改用不常用高端口 **46443**（仅放行用户出口 IP）；浏览器需接受本项目 CA 的“未知证书”提示。

### Stage 5：前端页面截图验证（2026-12-12）

用云端备份数据恢复本机演示库（3 设备/5 任务/真实报告），经 Edge headless + CDP 登录并截取设备/任务/报告/告警/告警明细/审计六页：DOM 行数 3/5/1/6，任务报告与告警明细正常渲染，0 JS 异常。截图与步骤见 [stage5-ui-verification.md](evidence/stage5-ui-verification.md)；设备批准/撤销/轮换、任务发布/取消与 CSV 下载留待人工交互验收。

### 整体状态梳理（2026-12-12）

按路线图重新校准状态：Stage 0/1/6 完成，Stage 2 已验证（Ubuntu 24.04 + CentOS 7.9，Debian 未单独实测），Stage 3 进行中（能力与 CentOS 日志来源已验证，真实两 OS 案件验收待做），Stage 4 进行中（降噪/评测/控制台告警已实现，真实盲测待做），Stage 5 进行中（控制台、安全、心跳、E2E、部署、无头浏览器冒烟完成，人工交互验收与公网 HTTPS 待做），Stage 7 试点完成并转常驻。云端复核：healthz 200、仅 8788 公网、mTLS 强制客户端证书、`bj-centos79` 心跳 `2026-12-11T18:38:05Z`、调度器为空、备份 `2026-12-11T183737Z` 在线。测试：Node 201/201、Python 168（3 项环境跳过）、文档链接 190/190。

### Stage 5：控制面备份工具与运维手册（2026-12-12）

新增 `tools/backup_control_plane.py`（SQLite 在线备份 + integrity_check + 令牌/PKI 副本 + SHA-256 清单 + keep 保留）与 4 条测试；新增 [operations.md](operations.md)（健康检查、心跳、备份/恢复、暴露面回滚、证书轮换、日志与缺口）。Python 全量 168（3 项跳过）。云机首次手动备份验证：`/root/control-plane/backups/control-plane-20261211T183737Z`，integrity ok，全部文件 0600，含 3 个设备/5 个任务；**未配置定时备份**（需批准新增 timer/cron）。

### Stage 1/5：设备最近心跳（2026-12-12）

设备新增 `lastSeenAt`：Agent 每次认领轮询（含空闲 404）都会更新并持久化；控制台设备表展示“最近心跳”。新增 2 条测试（空闲轮询也记录、未批准设备禁止心跳）；Node 全量 201。云机重启后实测：`bj-centos79` 心跳 `2026-12-11T18:35:34.470Z`，无 Agent 的 `lab-a`/`devbox` 为空。

### Stage 7：CentOS systemd 常驻与证书加固（2026-12-12，用户批准）

重签服务端证书加入 `IP:120.26.184.224`；`rejectUnauthorized: true` 生效（无证书握手失败、带证书 200）。CentOS 安装 `baseline-agent.service`（enabled+active，30 秒轮询、`python3 -u`），设备证书迁至 `/etc/agent-assessment` 并删除重复副本。新建任务 `task-e48581f1…` 由常驻 Agent 自动认领并在约 25 秒完成（succeeded）。CentOS 7 systemd 219 不支持 `ProtectSystem=strict`/`ReadOnlyPaths`，单元改用 `full`。文档与证据已更新。

### 加固：TLS 层强制客户端证书（2026-12-12，用户批准）

`server/mtls.mjs` 改为 `rejectUnauthorized: true`：无客户端证书或非本 CA 签发在握手阶段失败；已签发未绑定设备仍为应用层 401。测试更新（无证书握手失败、外 CA 证书被拒）；Node 全量通过。

### Stage 7：两主机真实试点（2026-12-12，用户批准 8788 暴露）

用户添加安全组 TCP 8788 授权后，控制面将 mTLS 发布到 `0.0.0.0:8788`（8787 仍回环），设备证书绑定并审批 `bj-centos79` 与 `devbox`。CentOS 经公网 mTLS 认领并完成 `task-011fe983…`（succeeded，centos 7 EOL，pass 9/fail 4/unknown 1）；随后两主机同一任务 `task-d4790f2d…` succeeded（ubuntu 24.04 pass 10/fail 3/unknown 1；centos pass 9/fail 4/unknown 1）。外部探测：本机 curl 8788/8787 均超时，主机无全局 IPv6。未安装 systemd 常驻；服务端证书未含公网 SAN；TLS 层仍接受无证书握手（应用层 401）。证据见 [stage7-pilot-mtls.md](evidence/stage7-pilot-mtls.md)。

### 最终全量验收（2026-12-12）

Node **199/199**、Python **164**（3 项环境跳过）、文档链接 185/185、生成一致性通过。云端复核：control-plane healthz 200、mTLS 无证书 401、`scheduler ls` 为空、旧基线报告 474 份/应急报告 28 份保留。交接文档更新为 2026-12-12 快照。剩余 X12/Stage 3 真实验收/公网 TLS 需用户授权网络暴露与试点。

### Stage 2/5：Agent 常驻入口（2026-12-12）

新增 `baseline/agent_cli.py`（`python -m baseline.agent_cli`）：设备证书轮询、只处理 baseline、`--once/--max-runs/--interval`、单次异常不退出；输出仅 ok/idle/error_class/task_id。新增 5 条测试（单次、限量与间隔、agent 错误、参数校验、异常后继续）。新增 [agent-onboarding.md](agent-onboarding.md)（网络前置、低权限账户、systemd 示例、回滚），明确未在任何目标机安装。Python 全量 164（3 项跳过）。

### Stage 3：CentOS 7.9 真机日志来源验证（2026-12-12）

在用户提供的 CentOS 7.9 上用 Python 3.6 调用 `HostSources.read()`：平台识别 `rhel`、使用 `/var/log/secure`（3748 行、status ok），journal 窗口内 651 条，前 500 行解析出 33 个白名单事件，维护记录未配置。顺带修复 `collector/triage_sources.py` 的 3.7+ 语法/参数（future annotations、text/capture_output），本机测试全量 159 仍通过。证据见 [stage3-centos-sources.md](evidence/stage3-centos-sources.md)。未安装常驻 Agent、未接入控制面。

### Stage 2/3：Agent 拒绝非基线 workflow（2026-12-12）

控制面支持 `alert/baseline/host-triage` 三种任务，而 Python Agent 只实现基线。修正为：认领到非 `baseline` 任务时回传 `failed` + `errorClass=unsupported_workflow`，不采集、不伪造结果。新增 1 条测试；Python 全量 **159**（3 项环境跳过）。契约见 [host-baseline.md](host-baseline.md)。

### Stage 5：控制台浏览器冒烟（2026-12-12）

新增 `tools/browser-smoke.mjs`（CDP）并用本机 Edge 158 headless 实跑：标题/4 个页签/登录表单渲染正常；登录 201、
cookie 读 200、无 CSRF 写 403、带 CSRF 写 201，全部通过。证据见 [stage5-browser-smoke.md](evidence/stage5-browser-smoke.md)，验收矩阵 X08 更新为“HTTP 级 + 无头 Edge 冒烟”。交互流程人工验收仍未做。

### Stage 1/5：服务端证书可配置 SAN（2026-12-12）

`issueServerCertificate` 增加 `extraSans`（`IP:`/`DNS:` 白名单、去重、默认保留回环），CLI 支持重复 `--san`；新增 `tests/ca-san.test.mjs`（4 条：默认/去重、非法 SAN 拒绝、证书含额外 SAN、mTLS 非回环需显式允许）。Node 全量 199。云部署文档补充容器 mTLS 绑定与远程接入的端口/SAN 前置条件。

### Stage 2：CentOS 7.9 真机只读基线（2026-12-12，用户提供测试机）

用户提供华北2（北京）CentOS 7.9 测试机（`i-2zeezoit7p4nxpkyl0xy`）。为兼容系统自带 Python 3.6.8，修复 `subprocess.run` 的 3.7+ 参数（`capture_output/text` → `stdout/stderr/universal_newlines`）；真实执行结果：13/13 采集域 ok、平台识别 `centos 7 (rhel, eol=true)`、pass 10 / fail 4（OS-001 EOL、SSH-001 root 登录、SSH-002 密码登录、FW-001 firewalld 未运行）、FILE-002 首次 unknown 二次 pass。另修复 firewalld `--state` 返回 252/`not running` 被判为采集失败的问题，现识别为“未启用”。未安装软件、未接入 Agent、未整改。证据见 [stage2-centos.md](evidence/stage2-centos.md)。

### Stage 5：控制面重启加载新代码并启用 mTLS（2026-12-12，用户批准）

重建 `control-plane` 容器（`--restart always`），宿主仅发布 `127.0.0.1:8787-8788`；新代码生效（`/api/v1/audit` 200）。生成 PKI（CA/服务端/设备 `bj-centos79`），容器内 mTLS 监听 `0.0.0.0:8788`（首版绑定 127.0.0.1 导致 docker-proxy 握手重置，已修正部署参数，代码默认仍为回环）。验证：带设备证书 `agent/claim` **200 + envelope**，无证书 **401**。证据追加到 [stage5-cloud-control-plane.md](evidence/stage5-cloud-control-plane.md)。

### Stage 6：停用旧测试 cron（2026-12-12，用户批准）

提交 `2cc4cc3` 移除 `baseline-scan` 与 `host-triage-poll` 两个 `scheduler.cron` 注册，保留手动 `main` 入口；`build-project --check` 一致后 `agent-compose up` 应用。`scheduler ls` 为空；18:00Z（02:00 +08）边界后 `scheduler runs` 仍停在 17:45Z，确认无新自然触发；旧报告、triag 状态与 `data.db` 均保留，未停任何容器。证据见 [stage6-switchover.md](evidence/stage6-switchover.md)；X05、X11 在验收矩阵标记为已验证。

### 全量验收快照（2026-12-11）

Node **195/195**、Python **157**（3 项环境跳过）、文档链接 166/166、生成一致性通过。交接文档新增“当前验收快照”；云端控制面仍为已部署的旧代码（未重启）。本地可验证项已全部收口，剩余 X05/X11/X12 需真实主机或明确授权。

### Stage 1 加固：令牌目录边界校验（2026-12-11）

`TokenDirectory` 增加空列表、重复令牌、`hosts` 非字符串数组/空串校验；保留角色白名单与 16 字符下限。新增 `tests/auth-hardening.test.mjs`（4 条）并接入 npm 脚本；Node 全量 195（本机）/控制面 7。README 与交接文档计数同步。

### Stage 5 进展：速率限制（2026-12-11）

新增 `server/ratelimit.mjs`：登录 10 次/分钟、写请求按客户端+路径 120 次/分钟，超限 429 + `Retry-After`；读请求不受影响；窗口过期恢复。错误响应支持自定义头。新增 4 条测试；Node 全量通过。单进程内存实现，多实例需共享存储。

### 文档质量：证据索引与扩展验收矩阵（2026-12-11）

`docs/evidence/index.md` 增加“扩展阶段证据”表（交接、Ubuntu 真实基线、告警留出评测、云端只回环部署）；`docs/acceptance.md` 增加扩展阶段验收项 X01–X12，标注已验证/未验证/未执行。链接检查与构建一致性复跑通过。

### 文档质量：链接检查（2026-12-11）

新增 `tools/check-doc-links.mjs` 与 `npm run test:docs`：校验 README 与 docs/ 下相对链接目标存在。首跑 152 条链接、发现 1 条失效（`docs/evidence/t04-rules.md` 的 `../knowledge/cases.md` 应为 `../../knowledge/cases.md`），已修正；复跑通过。本检查不联网，只忽略 http(s)/锚点/mailto。

### Stage 5 进展：控制台证书轮换入口（2026-12-11）

已批准设备新增“轮换证书”按钮（输入新指纹后调用 `rotate-certificate`），与批准/撤销入口齐备；控制台测试保持 9/9。README/handoff 测试计数更新为 Node 187 / Python 157。

### Stage 5 进展：审计分页与 CSV 导出（2026-12-11）

新增 `GET /api/v1/audit`（limit 1–200、offset、`format=csv` 附件）与控制台“审计”页签；新增 1 条 API 测试（分页、上限钳制、CSV 头与行数、未鉴权 401）。Node 全量通过。审计为只读导出，不含请求体/令牌。

### Stage 2/5 进展：Python Agent mTLS 端到端（2026-12-11）

新增 `tests/test_control_agent_mtls_e2e.py`（2 条，本机实跑）：真实服务端/设备证书 → 绑定指纹注册 → 审批 → Python Agent 经 mTLS 认领 → 采集 → 回传 → 任务 succeeded；未绑定证书 `unauthenticated`。修复 `https_transport` 的 `certfile/keyfile` 传参颠倒（此前未被执行到）。Python 全量 **157**（3 项跳过）；Guest 容器（Python 3.11 + Node 22）内复跑 mTLS E2E **2/2 通过**。云端控制面仍只跑 HTTP，未启用 mTLS。

### Stage 1/5 进展：mTLS 启动器与证书 CLI（2026-12-11）

`standalone` 支持可选 `CONTROL_MTLS_PORT`（仅回环，证书/CA 必填）并新增 `tools/issue-cert.mjs`（CA/服务端/设备证书，输出指纹）。真实证书测试：绑定指纹的设备可 mTLS 认领任务（200 + envelope）、未绑定证书 401、无证书 401、缺配置拒绝启动。新增 3 条测试；Node 全量通过。云端未启用该监听、未重启容器。

### Stage 5：控制面云端重启持久化验证（2026-12-11）

通过 API 创建设备并批准后重启 `control-plane` 容器：旧 cookie 401（会话内存态）、重新登录后设备仍为 `approved`；容器恢复 `127.0.0.1:8787`。证据追加到 [stage5-cloud-control-plane.md](evidence/stage5-cloud-control-plane.md)。

### Stage 5：控制面云端只回环部署（2026-12-11，用户授权）

按用户授权在云机以现有 `baseline-guest:t08` 启动 `control-plane` 容器（未构建独立镜像，Docker Hub 直连受限）：仅 `127.0.0.1:8787` 发布、`--restart always`、数据/令牌/代码只读挂载。验证：healthz 200、登录 201、cookie 读设备 200、首页 200；`ss` 仅回环监听。未开放公网、未改安全组、未停旧 cron、未接真实主机。证据见 [stage5-cloud-control-plane.md](evidence/stage5-cloud-control-plane.md)。

### 扩展阶段收口与交接（2026-12-11）

Node **183/183**、Python **155**（3 项环境跳过）；新增 [handoff-expansion.md](handoff-expansion.md)：分阶段完成度、证据链接、未执行事项（云端部署/真实目标/停旧 cron/生产 TLS）、已知缺口与三选一授权路径。README 测试计数同步。扩展本地实现已形成闭环；后续需要用户授权才能推进部署与真实主机验收。

### Stage 2 进展：关键文件哈希漂移（2026-12-11）

新增 `baseline/hashes.py`（SHA-256、参考基线读写、diff）与规则 `FILE-002`：无参考 → unknown；首次 `--hash-reference` 生成参考；之后变化/缺失 → fail（只报告路径与计数，不含内容）。新增 6 条测试；规则总数 14；Python 全量 155（3 项跳过）。真实云机复跑：13/13 域覆盖；首次生成参考 unknown、第二次 FILE-002 pass（pass 11 / fail 3）。

### Stage 2 进展：进程可执行路径域（2026-12-11）

新增只读 `/proc/*/exe` 扫描（`read_process_exes`，可注入 readlink 供测试）与规则 `PROC-001`：从 `/tmp`、`/var/tmp`、`/dev/shm` 或已删除文件启动判 fail；只记录分类与 PID，不保存完整路径/命令行；`/proc` 不可读为 unknown。规则总数 13。新增 4 条测试；Python 全量 149（3 项跳过）。真实云机复跑完成：12/12 域覆盖、pass 10 / fail 3、PROC-001 pass（证据页已更新）。

### Stage 5/6 准备：控制面部署草稿与手册（2026-12-11）

新增 `deploy/control-plane.Dockerfile`、`deploy/control-plane.compose.yml`（草稿，**未构建/未在云机验证**）与 [部署手册](deploy-control-plane.md)：本机演示步骤、云端构建/编排/回环发布、mTLS 与反向代理缺口、令牌/备份/证书清单。`standalone` 增加显式 `CONTROL_ALLOW_NON_LOOPBACK=1`（容器内监听需要，宿主仍只发布 127.0.0.1）；测试覆盖默认拒绝与显式允许；compose YAML 经解析校验。`.gitignore` 增加本地演示数据库/令牌/报告目录。云端部署与端口变更均未执行。

### Stage 5 进展：cookie 会话与 CSRF（2026-12-11）

新增 `server/session.mjs` 与 `tests/control-session.test.mjs`（5 条）：登录换取 HttpOnly/SameSite=Strict 会话、返回 CSRF 令牌；cookie 写请求缺/错 CSRF 返回 403，Bearer 不受影响；登出失效；30 分钟后过期。控制台改为会话登录（不再存令牌），新增退出按钮。Node 全量通过。仍无 Secure cookie（需 HTTPS）、会话持久化与多实例共享。

### Stage 4/5 进展：告警报告接入控制台（2026-12-11）

新增 `server/alerts-view.mjs` 与 `tests/control-alerts-view.test.mjs`（4 条）：只读报告目录、文件名白名单/大小/数量限制、字段白名单化（不返回原始告警）、合法名与穿越拒绝、API 鉴权与未配置 404。控制台新增“告警”页签（列表+明细）。`CONTROL_ALERTS_DIR` 接入启动入口。Node 全量通过。控制台仍未做 CSRF/cookie 会话与浏览器人工验收。

### Stage 4 进展：留出样例与防漂移测试（2026-12-11）

新增 `evaluation/alerts/` 构造留出集（8 条：重复对、维护窗口、高危、跨规则）与真值/维护窗口，`tests/test_alert_holdout.py` 3 条锁定指标：误抑制 0/6、漏抑制 0/2、高危误抑制 0、准确率 1.0、分组 4。指标与限制写入 [证据](evidence/stage4-alerts-eval.md)。Python 全量 145（3 项跳过）。仍是构造样本，不是真实告警盲测。

### Stage 2 进展：主机角色与例外（2026-12-11）

新增 `baseline/exceptions.py`、示例 `knowledge/baseline-profiles.example.json` 与 12 条测试：例外只降级 fail 为 `excepted`，unknown 不被掩盖；必须带 reason/owner/到期日，未知规则/重复/非法日期拒绝；过期保留 fail 并标记 `exception_expired`。`evaluate(profile=)` 与 CLI `--profile-file` 已接入，报告含 `exceptions.applied/expired/notes`。Python 全量 142（3 项跳过）。

### Stage 2 进展：真实 Ubuntu 只读验证（2026-12-11）

新增 `baseline/{runner,run}.py`（固定清单只读执行器 + 采集 CLI）与 6 条测试；在自有云开发机（Ubuntu 24.04）执行 `python3 -m baseline.run`：11/11 域覆盖、pass 9 / fail 3（SSH-001 PermitRootLogin=yes、KRN-002 ip_forward=1、FW-001 ufw 未启用），均为可解释的真实偏差，未整改。原始证据留在受控主机 `/tmp/devbox-evidence.json`，仓库只收脱敏摘要：见 [证据](evidence/stage2-devbox.md)。Debian/CentOS 7.9 真实主机仍待用户授权。

### 阶段性收口：全量回归与 README 更新（2026-12-11）

Node 全量 **174/174**；Python **123**（本机含 2 项跨语言 E2E）。README 增加扩展模块一览、运行入口与当前测试计数，明确“真实主机接入/云端部署/停旧调度未执行”。路线图状态更新为：Stage 0–1 完成、Stage 2–5 模块级进行中、Stage 6 预案、Stage 7 待授权。

### Stage 4 收尾：CLI 评测模式（2026-12-11）

`alerts/cli.py` 新增 `--truth`：用人工真值直接输出带分母的误抑制/漏抑制指标并可选写 `--out`，不写逐条 records；真值非法返回 2。新增 2 条测试（指标写入与分母、坏真值拒绝），CLI 共 9 条。Python 全量 123（3 项 POSIX 跳过）。仍无按整案留出的盲测集。

### Stage 6 预案：停旧测试调度（2026-12-11）

新增 [switchover-plan.md](switchover-plan.md)：记录两个测试 cron 的名称/scheduler/来源、停用前置条件（新系统真实运行、报告审计恢复、数据保留、用户批准）、仅移除 `scheduler.cron` 注册并 `build-project --check` + `agent-compose up` 的步骤、回滚命令与“不删数据、不 stop 容器、不改安全组”的边界。**未执行任何云端停用**；等待新系统部署与用户批准。

### Stage 5 进展：跨语言端到端（2026-12-11）

新增 `tests/test_control_agent_e2e.py`（2 条）：本机启动 Node standalone（回环+临时 SQLite），Python Agent 完成设备审批→建任务→认领→采集→判定→回传→报告 Markdown；未审批设备建任务 403。`baseline/agent.py` 增加仅回环的 `bearer_transport` 供联调。本机 Python 全量 121（3 项 POSIX 跳过）；云端宿主无 node 时该用例如实跳过。

### Stage 5 进展：本机启动入口（2026-12-11）

新增 `server/standalone.mjs` 与 `tests/control-standalone.test.mjs`（5 条）：强制 `CONTROL_SECRET`（≥32）与令牌（文件或环境变量）、只允许回环、非法端口拒绝；启动后 `/healthz`、控制台页面与鉴权 API 可用，关闭释放端口；`CONTROL_DB` 文件库重启后设备保留。`npm run start:control-plane` 可在本机实际打开控制台验收。Node 全量通过。仍无 TLS/CSRF/cookie 会话与公网部署。

### Stage 3 进展：多主机案件聚合（2026-12-11）

新增 `agent/triage/aggregate.mjs` 与 `tests/triage-aggregate.test.mjs`（6 条）：同案保留最高修订、共享来源代号建立主机关联、无共享来源显式不关联、风险取最大结论但**不输出单一 verdict**、不合并跨主机会话/账号、非法输入拒绝。Node 全量通过。聚合结果尚未落库/展示，跨主机时间线未实现。

### Stage 3 进展：跨轮假设跟踪（2026-12-11）

规划契约新增可选 `hypotheses`（≤5，statement/status/evidence_refs）；代码校验证据子集与枚举，调查循环按陈述合并跨轮更新并记录到 trace，研判上下文携带最终假设。规划提示词补充用法。新增 4 条测试（合法、伪造引用、越界状态、跨轮合并）。Node 全量通过。

### Stage 3 收尾：案件归属 fail-closed（2026-12-11）

`assertCaseHost` 改为 fail-closed：摘要缺少 host_id 返回 `invalid_input`，与执行主机不一致返回 `forbidden`；两种情况都不取数、不调模型、游标不前进。网关已把 `hostId` 映射为 `host_id`，守卫实际生效。新增 1 条测试；triage 工作流 9/9。Python 全量 119 不受影响。

### Stage 4 进展：降噪评测与误抑制指标（2026-12-11）

新增 `alerts/evaluate.py` 与 `tests/test_alert_evaluate.py`（6 条）：固定真值集输出误抑制、漏抑制、高危误抑制与一致率，均有分母；未标注不参与准确率；非法行进入 rejected；结果可复现。Python 全量 119（3 项 POSIX 跳过）。尚无留出盲测集与真实告警数据。

### Stage 4 进展：告警研判层（2026-12-11）

新增 `alerts/review.py` 与 `tests/test_alert_review.py`（9 条）：只把保留告警的脱敏事实（最多 50 条）交给模型；校验 alert_id 子集、verdict 枚举、禁止 decision/suppressed、处置必须人工批准；模型不可用时抛 `unavailable`，降噪决策不变。无真实模型调用与 CLI/控制台接入。Python 全量 113（3 项 POSIX 跳过）。

### Stage 4 进展：CLI 落库与幂等重跑（2026-12-11）

`alerts/cli.py` 新增 `--db`：本批决策写入 SQLite；同一输入 SHA 已存在且报告可读时直接返回 `idempotent=true`，不重复落库。`AlertStore.get_batch` 支持查询批次。新增 1 条 CLI 落库/重跑测试，CLI 共 7 条。Python 全量 104（3 项 POSIX 跳过）。标签/撤销仍无 CLI，模型研判与留出评测未实现。

### Stage 4 进展：告警决策库与人工标签（2026-12-11）

新增 `alerts/store.py` 与 `tests/test_alert_store.py`（6 条）：批次 SHA 幂等、跨批次不重复插入、决策与原始 JSON 落 SQLite、人工标签（四类）与操作者/备注留痕、撤销抑制保留历史、按主机/处置/严重度过滤、文件库重开后批次仍幂等。Python 全量 103（3 项 POSIX 跳过）。CLI 尚未写库，模型研判与留出评测未实现。

### Stage 4 进展：导入 CLI 与幂等清单（2026-12-11）

新增 `alerts/cli.py` 与 `tests/test_alerts_cli.py`（6 条）：JSON/CSV 导入、行级拒绝计数、维护窗口抑制、报告原子写、输入 SHA-256 幂等与 manifest 审计、缺失/非法输入退出码 2。Python 全量 97（3 项 POSIX 跳过）。告警库持久化、人工标签、模型研判与留出评测仍未实现。

### Stage 4 开始：告警归一化与确定性降噪（2026-12-11）

新增 `alerts/{normalize,suppress}.py` 与 `tests/test_alerts.py`（9 条）：白名单字段与枚举校验、UTC 时间、行级拒绝与重复导入指纹；维护窗口抑制（中低危抑制、高危保留）、600 秒重复折叠（高危不抑制只标注）、同主机 1 小时关联；所有原始告警保留并逐条记录 `kept/suppressed` 与理由，指标含绝对数与分母。契约见 [alerts.md](alerts.md)。CSV/JSON 导入 CLI、持久化、规则级 allowlist/节流、模型研判与留出评测尚未实现。Python 全量 91（3 项 POSIX 跳过）。

### Stage 3 进展：分平台日志与跨主机守卫（2026-12-11）

应急采集按发行版选择 `/var/log/auth.log`（Debian）与 `/var/log/secure`（CentOS 7.9），证据包记录 `platform_family`；显式路径优先。Agent 处理案件前校验 `host_id`，不一致返回 `forbidden` 且不取数/不调模型/游标不前进。新增 Python 4 条（平台路径选择）与 Node 1 条（跨主机拒绝）测试。Node 全量、Python 82（3 项 POSIX 跳过）通过。尚未做多主机案件聚合与分平台证据组差异说明。

### Stage 3 进展：模型结论与处置契约（2026-12-11）

`schemas/triage-analysis.schema.json` 新增必填 `conclusion_statement`，处置建议新增 `approval_required` 与 `evidence_refs`；`agent/triage/model.mjs` 校验处置引用子集与高风险动作必须人工批准；提示词同步更新，报告 Markdown 展示结论陈述。新增 `tests/triage-analysis-contract.test.mjs` 5 条（合法、缺批准拒绝、批准通过、伪造引用拒绝、缺结论拒绝）。Node 全量通过。多主机路由与假设跟踪仍未实现。

### Stage 3 开始：受限调查循环模块（2026-12-11）

新增 `agent/triage/investigation.mjs` 与 `tests/triage-investigation.test.mjs`（7 条）：预算内逐轮规划、只接受 read_activity/read_maintenance、summarize/human_review/重复组/预算四种停止原因、越权动作不取数、取数失败保留已有证据、非法预算立即失败。应急工作流改为复用该模块，原有 triage-workflow 测试保持通过；任务摘要新增 `investigation.rounds/stop_reason`。尚未接入多主机路由与自主假设跟踪；模型结论契约保持现有 `triage-analysis`。

### Stage 5 进展：控制台页面（2026-12-11）

新增 `server/web/{index.html,app.js,styles.css}`：登录（令牌仅 sessionStorage）、设备列表与批准/撤销、任务发布/列表/取消、Markdown 报告查看。API 增加固定白名单静态路由（`/`、`/assets/app.js`、`/assets/styles.css`），不按请求路径拼接文件系统路径。新增 `tests/control-web.test.mjs` 3 条：内容类型、页面无内嵌令牌、目录穿越与任意路径 404、静态资源不绕过 API 鉴权。Node 全量通过。未做 CSRF/cookie 会话、审计导出与分页；页面尚未在浏览器中人工验收。

### Stage 2/5 基础：任务报告渲染与接口（2026-12-11）

新增 `server/report.mjs`（任务 JSON/Markdown 渲染：逐主机状态、错误、规则计数、findings、EOL）与 `GET /api/v1/tasks/{id}/report[?format=md]`（`task:read` 鉴权、未知任务 404、不触发新采集）。新增 `tests/control-report.test.mjs` 3 条。Node 全量通过。该接口为后续控制台报告页提供数据；页面本身尚未实现。

### Stage 2 进展：内核/防火墙/文件权限域（2026-12-11）

采集新增 `sysctl`（ASLR、IPv4 转发、protected_hardlinks）、按平台选择 ufw/firewalld、关键文件权限（passwd/shadow/sshd_config/sudoers）；规则增至 12 条（KRN-001/002、FW-001、FILE-001）。新增测试覆盖参数不足、防火墙未启用、文件全局可写，以及 CentOS 走 firewalld 而非 ufw。Python 全量 78（3 项 POSIX 跳过）；Agent 回传 findings 数改为 12。真实主机验证与文件哈希/进程域仍待授权与实现。

### Stage 2 进展：Agent 任务闭环（2026-12-11）

新增 `baseline/agent.py` 与 `tests/test_baseline_agent.py`（5 条）：认领→采集→规则→上报；空闲不上报；403 不上报；采集异常上报 `failed/internal`；上报失败抛错。控制面 `report` 现可携带 ≤8KB 的结构化 `result` 并落库（`hosts[hostId].result`），新增 API 断言。结果只回传计数/平台/规则状态，不回传原始事实。Python 全量 76（3 项 POSIX 跳过）。真实 mTLS 客户端调用与真实主机采集待授权后验证。

### Stage 2 开始：跨发行版基线采集与规则（2026-12-11）

新增 `baseline/{platforms,collect,rules}.py` 与 `tests/test_baseline.py`（11 条）：os-release 识别 Ubuntu/Debian/CentOS 7.9（CentOS 7 标记 EOL）；固定命令清单 + 可注入执行器；账户 shadow 不可读记为 partial；规则 8 条（OS/SSH×2/空口令/UID0/cron 权限/不安全服务/磁盘）输出 `pass/fail/unknown/not_applicable`，未知与采集失败不得判 pass；规则只读事实、不做 IO。契约见 [host-baseline.md](host-baseline.md)。Python 全量 71（3 项 POSIX 跳过）。真实 Ubuntu/CentOS 主机验证、进程/防火墙/文件哈希等域、例外与趋势尚未实现。

### Stage 1 进展：真实 mTLS 证书（2026-12-11）

新增 `server/ca.mjs`（OpenSSL 生成 CA/服务端/设备证书、SHA-256 指纹）、`server/mtls.mjs`（TLS 服务端，Agent 接口必须带客户端证书）、`tests/control-mtls.test.mjs`（真实 TLS 端到端：已批准证书可认领并上报、撤销设备 403、未绑定证书 401、无证书访问 Agent 接口 401、操作员 bearer 可用）。注册表支持 `certificateFingerprint` 绑定、`rotateCertificate` 轮换与 `findByFingerprint`，API 增加轮换端点。未实现证书自动续期与 CRL/OCSP；私钥不落仓库。本机 Node 全量通过。Stage 1 收口条件已满足，转 Stage 2 前先同步云端证据。

### Stage 1 进展：控制面 HTTP API（2026-12-11）

新增 `server/api.mjs` 与 `tests/control-api.test.mjs`（5 条端到端）：健康检查/未鉴权 401；设备申请-批准-列表与操作员主机范围越权；任务创建 RBAC、未批准主机拒绝、`clientRequestId` 幂等；Agent 只能认领本主机任务，envelope 绑定与重放拒绝；取消与终态 409。API 只监听调用方指定的回环地址，未接 TLS/公网。Node 全量 138/138。mTLS 证书仍待实现，Stage 1 进行中。

### Stage 1 进展：控制面持久化（2026-12-11）

新增 `server/control-store.mjs` 与 `tests/control-store.test.mjs`（3 条）：设备/任务/审计落 SQLite；每次变更单事务；审计只追加一次、重启不重复；任务进度与 `clientRequestId` 幂等键跨重启保留；租约超时状态持久化。持久化复用已测试的注册表与任务状态机，单进程写入，多实例前需改为行级 CRUD。本机 Node 全量 133/133。HTTP API 与 mTLS 证书仍待实现，Stage 1 保持进行中。

### Stage 1 开始：控制面核心模型（2026-12-11）

新增 `server/{registry,tasks,envelope,auth}.mjs` 与 `tests/control-plane.test.mjs`（7 条），并纳入 `npm run test:node`。覆盖：设备注册只能 pending、批准前拒绝、撤销后拒绝、审计；任务多主机状态机、幂等创建、部分成功、取消、租约超时；任务凭据绑定主机/工作流/策略版本、过期、篡改签名拒绝、nonce 防重放；RBAC 角色与主机范围。契约见 [control-plane.md](control-plane.md)。本地 Node 7/7 通过；HTTP API、SQLite 持久化与真实 mTLS 证书尚未实现，Stage 1 保持进行中。

### Stage 0 完成（2026-12-11）

退出条件核对：数据一致性/发布恢复/来源覆盖/观测性风险均有先红后绿回归；测试性 cron 清单与停用/回滚预案写入 [证据汇总](evidence/stage0-baseline.md)；全程无未授权云端变更（未部署、未停任务、未动真实案件）。验证：云端 Node 123/123、Python 60/60、build --check 一致；本机 Python 60（3 项 POSIX 专用跳过）。唯一保留限制：历史窗口时区按采集时偏移，已在报告与证据中标注。Stage 0 收口，下一步 Stage 1：统一任务模型、设备注册/证书与模拟 Agent 契约测试。


## 交接快照（2026-12-12 17:20）

最终链路：**BFF → agent-compose scheduler → Guest → OctoBus**；旧直连 mTLS 控制面停止并归档
（tag `legacy-control-plane-retired-20261212`）。两台真实目标机：lab-a（Ubuntu 控制机）、
bj-centos79（北京 CentOS 7.9）。

- Guest 镜像 `baseline-guest:t09`；项目 `baseline-agent` 两个 Agent；
- cron：baseline `0 */6 * * *`、triage `*/15 * * * *`（Asia/Shanghai）；
- OctoBus：baseline-evidence + host-evidence；lab-evidence 允许两主机，lab-triage/bj-triage 分主机；
- 基线 15 条规则 + 逐条观测/期望/证据/修复/验证 + Guest 模型深度分析（P0/P1/P2、整改阶段、兜底）；
- 应急案件 `IR-20261212-BJ1/BJ2` 经 OctoBus；BFF confirm/reopen 落 Guest SQLite；
- 杭州→北京受控 SSH：专用 key、from/restrict/forced command、known_hosts、15m 拉取 timer；
- BFF 46443：登录/CSRF/主机选择/触发/报告搜索下载/案件动作；headless 点选通过；
- 测试：Node 225/225、Python 178、文档链接 241/241；`build-project --check` 一致；
- 旧资产采集 `baseline-collector.timer` 停用；lab-a 基线发布 timer 6h；北京拉取 timer 15m。

**交接文档：[handoff-current.md](handoff-current.md)。** 待办与风险见其第 9–10 节；测试数字以最后全量运行
和 `progress.md` 后续记录为准。

## X19 中文安全运营控制台（2026-12-12）

- 已完成开发和离线验收，线上发布待授权。以 `a097ac0` 为基线更新 `server/web/bff.*` 和 `tests/bff.test.mjs`。运营总览集中展示调度状态与任务入口，运行记录支持筛选和分页，报告支持表格、折叠明细与下载，案件处置独立导航。
- 界面使用中文和北京时间。数据仅通过原 BFF 接口获取，保留请求枚举、原始标识和文件下载内容。本轮未变更 Guest、调度、授权与真实数据。
- 杭州隔离测试 `npm test` 230/230、`python3 -m unittest discover -s tests` 178/178、`node tools/build-project.mjs --check` 通过。`node tools/check-doc-links.mjs` 检查 250 个链接通过。非中国时区 Edge 固定样本点选通过。见 [X19 验证记录](evidence/bff-console-zh.md)。
- 现有 BFF 进程已缓存旧页面。未重启容器，待授权发布后复核 46443 的实际页面和操作员主机选择。

## X19 杭州发布（2026-12-12 18:45，北京时间）

- 经用户授权，仅重启 `agent-bff` 一次清除进程内缓存。18:41:59 健康检查通过。杭州回环和公网 46443 返回的三个文件均与验收版一致。匿名会话和概览接口均返回 401。
- 独立 Edge 验证线上中文登录页通过。工作站默认不信任私有根证书，仅对匿名请求跳过校验，未发送令牌。真实操作员主机选择、报告阅读与下载仍待复核。
- `agent-compose`、`octobus` 启动时间未变，旧控制面仍停止。两个定时任务启用，18:45 应急轮询成功。OctoBus 状态正常，已核对三个实例及两个业务权限组。详见 [X19 发布复核](evidence/bff-console-zh.md)。
- 发布后杭州隔离回归通过，Node 230/230、Python 178/178，生成配置一致，64 份文档的 251 个相对链接通过。

## X20 基线运行与报告关联（2026-12-12 19:03，北京时间）

- 修复同名 Markdown 与 JSON 分开去重导致主机和结论丢失的问题。BFF 通过调度结果中返回的文件和 Guest 内部编号核对归属，报告中心可按运行编号检索。运行记录提供「查看报告」。报告展示主机、AI 或规则来源、风险等级和摘要。
- 新增 6 个回归用例，修复前均失败，修复后 BFF 16/16、全量 Node 236/236、Python 178/178 通过。生成配置一致。独立 Edge 固定样本通过运行直达、搜索、下载与移动端点选。
- 仅重启 `agent-bff`，19:03:22 健康检查通过。杭州机回环及公网静态资源与验收版一致，未登录访问运行与报告接口均返回 401。BFF 容器中从两条读路径核对用户反馈的运行，唯一报告的主机和 AI 结论均可读取。详见 [X20 验证记录](evidence/bff-run-reports.md)。

## X21 基线风险评分设计（2026-12-12）

- [试行标准](baseline-risk-scoring.md)规定按已确认未通过项累计风险分，由 Guest 复算并校验模型评级。分值、证据覆盖率与处置优先级分开记录。权重仍需校准。
- 杭州机按当前 15 条基线规则验证 17 个固定用例和 3 份已有报告的 9 个变化场景。工作站验证 300 种交互试算组合。见[试算记录](evidence/baseline-risk-scoring.md)。本次交付为设计与试算，未修改线上评级、历史报告或服务。

## README 与文档同步（2026-12-12，北京时间）

- [README](../README.md)补齐了中文控制台、按运行编号查报告、主机与研判摘要、北京时间、线上规则兜底和试行评分的说明。同步交接、路线图、部署与基线及应急契约，标明旧直连控制面已退出产品路径。
- [验收手册](acceptance.md#extended-acceptance)保留 X01–X21 的证据。X19–X20 已上线，仍待真实操作员复核。X21 只完成设计与试算。本轮仅更新文档，未修改运行逻辑或重新部署。
- 杭州隔离回归通过。Node 236/236、Python 178/178，均无跳过。生成配置一致，68 份文档的 333 个相对链接均有效。详见[验证记录](evidence/docs-sync-20261212.md)。

## X22 手动应急排查与报告关联（2026-12-12，北京时间）

- 杭州已上线。移除应急 cron，仅保留每 6 小时的基线巡检。统一「应急排查」「立即排查」，总览显示实际定时任务数。运行记录可逐案打开报告，报告中心支持应急运行编号查询。
- 重新生成配置、构建 `baseline-guest:t09`、执行 `agent-compose up` 后手动触发 `bj-centos79`。运行 `9b7f2c40f9d1` 成功写出无新增记录。重启 BFF 后健康检查通过。原截图 `72b056f6fea1` 为空队列，不补写旧文件。保留原有报告、状态及北京证据同步。
- 杭州隔离回归通过 Node 240/240、Python 178/178，配置一致。Edge 固定样本核对多案件入口、筛选、按运行编号搜索和北京时间。线上操作员点选仍待复核。详见 [X22 发布证据](evidence/manual-triage.md) 和[验收手册](acceptance.md#extended-acceptance)。

## X23 独立主机应急调查（2026-12-12，北京时间）

- 已上线。每次点击按需采集所选主机最近 24 小时的授权日志，Guest 通过 OctoBus 读取新案件和三组证据，生成独立研判报告。旧记录及人工处置保留，调度仍只有基线一个 cron。
- 北京机连续排查生成不同案件及报告。修正调度结果缺失时的关联，并对模型超时分阶段设置预算。最终镜像真实手动运行 `a0ead834ca33`（杭州）和 `96ea47a6d9cd`（北京）均有 AI 研判。BFF 资源和健康检查通过。Edge 使用固定样本，未使用线上操作员凭据。
- 详见 [X23 证据](evidence/independent-triage.md) 和[扩展验收](acceptance.md#extended-acceptance)。
- 最终回归通过 Node 246/246、Python 180/180，无跳过。调度配置一致，70 份文档的 352 个相对链接均通过检查。

## X24 主机应急调查证据链（2026-12-13，北京时间）

- 已上线 `triage-rules-v2`。登录重试按账户和来源关联，逐项核对成功登录、会话时序、已完成特权操作及独立授权。证据覆盖不足时保留已观察到的事实，标明补证事项。规则使用全量记录，模型收到失败登录样本、省略数和完整关键事件，结构化引用逐条校验。
- 新报告先展示主机调查结论与 AI 研判，列出来源分组、操作编号和授权依据，支持展开完整时间线及证据引用。Markdown 与页面使用北京时间。旧报告及 SQLite 保留。
- 杭州和北京真实运行 `488169887ee5`、`f5e9d578118c` 均成功生成报告，规则与 AI 均判为证据不足。杭州禁网回归 Node 256/256、Python 180/180 通过，配置一致。Edge 固定样本通过，线上操作员点选待复核。详见 [X24 证据](evidence/triage-depth.md)及[扩展验收](acceptance.md#extended-acceptance)。


## 交付材料与公钥复核（2026-12-13，北京时间）

- [README](../README.md) 按场景介绍运行架构、用法、判据、部署和问题复盘。七张页面截图使用实际前端和离线样本，覆盖从运行编号找报告到按案件编号填写处置表单的流程。Web 访问令牌单独签发。
- 公钥指纹与服务器授权记录匹配 1 条。Edge 验证单次排查、自动打开、按主机与编号检索、下载链接一致。杭州隔离回归 Node 256/256、Python 180/180，调度配置与文档路径检查通过。三次实际运行对应的 9 次调用均匹配网关审计。详见[复核记录](evidence/delivery-review.md)。

## A10 考官登录信息（2026-12-13，北京时间）

- 按考核题面在 [README](../README.md#考官-ssh-登录信息) 列出杭州控制机的 SSH 登录地址、用户名、端口和连接示例。私钥由考官保管，Web 访问令牌独立签发。
- [服务器端复核](evidence/t10-access.md)确认公网地址、公钥授权账户及 SSH 监听端口。控制台在杭州机回环地址返回 HTTP 200。外部 SSH 登录由考官侧核验。本次只更新文档。
- 在 [README](../README.md#web-控制台登录地址) 开头和登录步骤中加入可点击的 Web 登录地址。已[复核登录页及证书校验结果](evidence/delivery-review.md#web-操作示例)。

## A10 系统设计图（2026-12-14，北京时间）

- [README 第 2 节](../README.md#2-系统设计)补充运行架构、服务实例、能力集、取证时序和模型补证规划五张图，保留简版架构图链接和方法授权表。
- 用 Mermaid 11.12.2 在本地浏览器预览五张图，核对调度入口、三组证据及两轮补证上限。详见[图表复核](evidence/delivery-review.md#系统设计图复核)。本次仅更新文档。

## A10 系统设计图移动端兼容（2026-12-14，北京时间）

- GitHub 移动端将 Mermaid 显示为代码。将 [README 第 2 节](../README.md#2-系统设计)的五张图改为可点击的高清 PNG，保留同名 `.mmd` 源文件。
- 在本地浏览器核对窄屏深色和桌面浅色预览，五张图都能加载，图片链接指向对应原图。详见[图表复核](evidence/delivery-review.md#系统设计图复核)。仅修改文档和图表资源。

## A10 恢复系统功能总览（2026-12-14，北京时间）

- 在 [README 第 2 节](../README.md#2-系统设计)开头恢复整体系统功能架构图。用原 SVG 导出高清 PNG 供手机和电脑展示，点击可打开 SVG。保留 2.1–2.5 的五张详图，见[图表复核](evidence/delivery-review.md#系统设计图复核)。
