# 安全运营 Agent · 基线巡检与主机应急排查

面向安全运营值班的 Agent：一边盯住容器管理端口的对外发布偏差与整改进度，一边围绕一条主机登录线索
登记案件、采集证据并给出可核实的研判与处置建议。

交付状态：**基线与主机应急两条现有工作流均已端到端跑通**，T00–T09 与 IR-T1–IR-T4 已验证；
知识沉淀（K01）、契约式提示词（P01）与两段式研判（M01）已完成。原验收仍有 **T10** 收尾事项。

**后续扩展（进行中，模块级已落地）**：多主机控制面（设备注册/审批、mTLS 设备证书、任务队列与报告）、
告警导入与确定性降噪、Ubuntu/Debian 与 CentOS 7.9 全主机基线、以现有 `host-triage` 为基础的受限自主调查
与多主机案件聚合、以及本机可运行的控制台。阶段状态、边界与验收条件见
[`docs/roadmap-multi-host.md`](docs/roadmap-multi-host.md)；真实目标主机接入、云端部署与停旧调度均**未执行**，
需另行授权。

### 扩展模块一览（Stage 0–6）

| 能力 | 入口 | 契约/说明 |
|---|---|---|
| 设备与任务控制面 | `server/registry.mjs`、`server/tasks.mjs`、`server/api.mjs`、`server/standalone.mjs` | [docs/control-plane.md](docs/control-plane.md) |
| 任务凭据与 mTLS | `server/envelope.mjs`、`server/ca.mjs`、`server/mtls.mjs` | 任务 envelope、设备证书指纹绑定 |
| 持久化与报告 | `server/control-store.mjs`、`server/report.mjs` | SQLite、JSON/Markdown 报告 |
| 控制台页面 | `server/web/`（`npm run start:control-plane`） | 登录、设备审批、任务与报告 |
| 全主机基线 | `baseline/{platforms,collect,rules,agent}.py` | [docs/host-baseline.md](docs/host-baseline.md) |
| 自主调查 | `agent/triage/investigation.mjs`、`agent/triage/aggregate.mjs` | [docs/host-triage.md](docs/host-triage.md) |
| 告警降噪 | `alerts/{normalize,suppress,store,review,evaluate,cli}.py` | [docs/alerts.md](docs/alerts.md) |
| 切换预案 | `docs/switchover-plan.md` | 未执行，需用户批准 |

当前测试：Node **219/219**、Python **172**（本机；含 2 项需本机 Node 的跨语言 E2E，云端宿主无 Node 时跳过）。扩展阶段状态与待授权事项见 [`docs/handoff-expansion.md`](docs/handoff-expansion.md)。

现云端周期性基线巡检与主机溯源轮询属于测试性任务；新系统接替并验收后按计划停用，停用前需单独确认，不提前停机，历史数据保留。

## 功能概览

### 1. 容器端口发布基线巡检

- 定时（默认每 15 分钟）通过 OctoBus 只读网关获取最新快照，比较资产策略（`knowledge/assets.yml`）；
- 规则 `R01–R04`（`knowledge/rules.yml`）覆盖：非回环发布、地址族/副本覆盖不足、快照时效与适用性、
  关闭资格；同一快照重复处理不会重复开单；
- 发现生命周期 `opened → kept → closed / duplicate` 落 SQLite，关闭证据记录整改前后快照与规则版本；
- 模型（DeepSeek，经 daemon 的 Responses facade）分两段：先在允许动作里选择补证（最多一次），
  再基于代码事实做结构化研判（解释、误报风险、业务影响、处置建议）；判定与生命周期仍由代码决定；
  输出经过 JSON 契约与证据引用校验，编造证据直接判为不完整运行；
- 每轮生成 JSON + Markdown 报告，含 `app_run_id`、网关 `call_id`、模型响应 ID 与证据指针；
- 真实案例回归（REAL-01）：`lab-a-000004 → 000005 → 000006 → 000007` 得到
  `开单 → 保持 → 关闭 → 无变化`。

### 2. 主机应急排查

- **案件登记**：按白名单主机（`knowledge/triage-hosts.yml`）与 UTC 时间窗登记案件，revision 递增、旧修订保留；
- **证据采集**（IR-T1）：三组证据 `auth`（SSH 登录成败）、`activity`（会话/特权动作）、
  `maintenance`（维护授权）；journald 与 `auth.log` 同一事件去重并保留双来源；
  缺失/轮转/时钟偏差/未配置工单分别编码；完整 IP 变代号、命令行只留命令类、无关账户丢弃；
- **只读服务**（IR-T2）：`triage.v1.TriageService/ListCases` 与 `GetCaseEvidence`，
  固定 revision 与证据组，摘要与案件修订比对；`triage-reader` 与 `triage-acceptance` 两套 capset 隔离；
- **研判与报告**（IR-T3）：按 `IR01–IR04` 从登录、会话与授权还原时间线，输出
  `explained / suspected / confirmed / insufficient` 四类结论；报告列出依据、缺口、反证、影响范围、
  人工确认项与下一步处置建议。模型分两段：选择补证组 + 基于事实做结构化研判（时间线解释、
  会话归属置信度、假设与反证、影响边界、建议）；报告同时展示代码判定与模型研判，事实与引用由代码校验；
  报告按 `(host, case, revision, rules_version)` 去重，人工确认/重开单独留痕，旧版报告可复查；
- 重启与故障恢复（T09）已验证；考官 SSH 接入、干净检出与交接属 T10。
- **运行形态**：项目中并列注册 `baseline-scanner` 与 `host-triage` 两个角色，各自绑定只读 capset、
  独立状态卷与调度；两者同时触发互不阻塞。

## 架构

```
宿主机                                    容器/网络
┌──────────────────────────┐
│ baseline-collector.timer │──► /var/lib/baseline-collector ──┐
│ host-triage 采集（手动/  │──► /var/lib/host-triage ─────┐    │
│   后续接入调度）          │                              │    │
└──────────────────────────┘                              ▼    ▼
                                              ┌─────────────────────────┐
                                              │ OctoBus（只读 Connect）  │
                                              │ baseline-evidence       │
                                              │ host-evidence           │
                                              └───────────┬─────────────┘
                                                          │ capset token
                          ┌───────────────────────────────┴───────────────┐
                          │ agent-compose daemon                          │
                          │  scheduler: baseline-scanner（每 15 分钟）     │
                          │      └─ Guest 沙箱：node agent/main.mjs        │
                          │           ├─ 规则/状态机（代码权威）           │
                          │           ├─ 模型：补证规划 + 结构化研判       │
                          │           └─ 报告（JSON/Markdown）             │
                          └───────────────────────────────────────────────┘
```

- **Guest 只读证据**：业务代码不能接触宿主机 Docker socket、SSH 目录或原始证据卷；
- **状态在 Guest 的持久卷**：`deploy/data/baseline-agent/state.db`，重启/补跑不覆盖新观察；
  应急状态在 `deploy/data/baseline-triage/state.db`；
- **两个调度各自取数**：基线每 15 分钟取最新快照；应急先 `ListCases`，无案件时不调用模型；
- **凭据在部署侧**：模型密钥与 capset token 只存在宿主 `.env` / daemon 环境，不下发到生成文件。

## 仓库结构

| 路径 | 说明 |
|---|---|
| `collector/` | 宿主机 Python 采集器：基线快照（`collect.py`）与应急案件（`triage_case.py`/`triage_sources.py`） |
| `agent/` | Guest 内 Node ESM：调度脚本、网关客户端、规则、状态、模型适配器、报告 |
| `services/baseline-evidence/`、`services/host-evidence/` | OctoBus 只读服务包（proto + 纯逻辑 + 入口） |
| `knowledge/` | 资产策略、基线规则、应急主机白名单、真实案例经验（`login-attribution.md`、`incident-patterns.md`） |
| `schemas/` | 快照、变更记录、模型计划、模型研判、应急案件/证据/报告契约 |
| `evaluation/` | T08 评测：真实/构造样本、人工真值、消融变体 |
| `tests/` | Node 与 Python 回归；`samples/triage/` 为可入库构造样本 |
| `deploy/` | compose、Guest 镜像、bootstrap 脚本、探针、版本记录 |
| `docs/` | 契约、验收手册、进度表、证据归档；交接现状见 `docs/development-status.md` |
| `agent-compose.yml` | **生成产物**：由 `agent/scheduler.js` 生成，勿手改 |

## 快速开始（本地）

要求：Node.js ≥ 22.13（需要 `node:sqlite`）、Python 3.10+。Windows 上请用 `python`，不要用 `python3`。

```bash
# Node 回归（网关、规则、状态、模型、工作流、评测、应急服务）
npm test

# Python 回归（采集器、应急采集）
python -m unittest discover -s tests

# 评测：留出组 + 四个对照配置
npm run evaluate -- --split holdout --variant all

# 应急评测：整案 9 个 + 两项单规则移除（含 REAL-02 回放）
npm run evaluate:triage -- --split all --variant all

# 生成/校验 agent-compose.yml（修改 agent/scheduler.js 后必须执行）
npm run build:project
npm run check:project
```

评测输出为每个变体的样本数、判定一致、误报/漏报、待复核、漏开单/漏关闭/错误关闭，并对每个样本记录
期望、实际、规则与状态差异；相同固定输入两次运行结果一致。

## 云端部署（杭州实例）

前提：Docker + Compose 可用，`.env` 已配置（至少 `AGENT_COMPOSE_AUTH_TOKEN`、OctoBus 管理员 token、
基线/应急各 capset token、`LLM_*`）。密钥只放 `.env`，不要提交。

```bash
# 1) 基础设施
docker compose --env-file .env -f deploy/compose.yml up -d

# 2) 导入只读服务、建立实例与 capset（均幂等）
bash deploy/bootstrap-octobus.sh
bash deploy/bootstrap-host-triage.sh

# 3) 生成项目并让 daemon 应用调度
docker exec -w /data/work agent-compose agent-compose config --quiet
docker exec -w /data/work agent-compose agent-compose up

# 4) 构建业务 Guest 镜像（代码/规则/schema 变更后）
docker build -f deploy/Guest.Dockerfile -t baseline-guest:t08 .
```

基线采集器安装与定时器见 [`deploy/README.md`](deploy/README.md)；版本与实测参数见
[`deploy/versions.md`](deploy/versions.md)。

## 考官登录（SSH）

考官验收走公钥 SSH 入口；Workbench CLI 只用于开发连接。以下为 2026-12-10 至 2026-12-11 在实例上核对的值：

| 项 | 值 |
|---|---|
| 登录地址 | `120.26.184.224` |
| 用户名 | `root` |
| 端口 | `22` |
| 主机密钥指纹（ED25519） | `SHA256:MKs9wvgPmaJzs4S076D49o5M9JiGv7Ia7GxMw90MFqM` |
| 主机密钥指纹（RSA，备用） | `SHA256:OqZ4oHFiNCvNpjxVPMMk4ooHo18C0YFcxPpZsPfYSxE` |
| 考官公钥指纹（ED25519） | `SHA256:w59gf6u379xQnpdNqYMxtb/MNs4+gvKeG02A1o1B0m4` |
| 认证方式 | 仅公钥（口令认证关闭） |
| 开放时段 | 与考官约定；实例常驻运行 |

```bash
# 首次连接前核对主机指纹
ssh-keyscan -p 22 120.26.184.224 | ssh-keygen -lf -

# 登录（私钥由考官保管）
ssh -p 22 -i <考官私钥> root@120.26.184.224
```

接入状态（T10 进行中）：考官公钥已于 2026-12-11 加入 `/root/.ssh/authorized_keys`
（ED25519，指纹见上表）；安全组来源限制仍待按考官来源 CIDR 配置。配置并验证前，
该入口是否可从考官网络建立连接尚未确认。

## 使用

### 触发一次基线分析

```bash
# 最新快照
docker exec -w /data/work agent-compose agent-compose scheduler trigger baseline-scanner baseline-scan

# 指定快照回放（回放时钟取该快照采集时刻）
docker exec -w /data/work agent-compose agent-compose scheduler run baseline-scanner \
  --payload '{"snapshot_id":"lab-a-000004"}'
```

结果：`deploy/data/baseline-agent/reports/<app_run_id>.{json,md}`；状态库 `state.db` 内含
`attempts/observations/findings/rpc_calls/model_calls` 等表。

### 应急轮询与人工结论

```bash
# 轮询已发布案件（与 cron 相同回调；无案件时直接空闲、不调模型）
docker exec -w /data/work agent-compose agent-compose scheduler trigger host-triage host-triage-poll

# 手动处理单个案件
docker exec -w /data/work agent-compose agent-compose scheduler run host-triage \
  --payload '{"case_id":"IR-DRILL-20261209-06"}'

# 人工确认 / 重开（记录操作者、所据修订与原因）
docker exec -w /data/work agent-compose agent-compose scheduler run host-triage \
  --payload '{"action":"confirm","case_id":"IR-DRILL-20261209-06","operator":"oncall-a","reason":"授权核对完毕","revision":1}'
docker exec -w /data/work agent-compose agent-compose scheduler run host-triage \
  --payload '{"action":"reopen","case_id":"IR-DRILL-20261209-06","operator":"oncall-b","reason":"收到新的登录材料","revision":2}'
```

结果：`deploy/data/baseline-triage/state.db`（报告、案件状态、人工动作、游标）与 `reports/<report_id>.{json,md}`。
每案最多两次模型补证；失败不推进游标，下一轮从同一案件重试。

### 采集一个应急案件

```bash
python -m collector.triage_case --collect \
  --case-file /tmp/case.json \
  --root /var/lib/host-triage \
  --schemas schemas \
  --maintenance-file /root/triage/maintenance.json \
  --allowed-hosts knowledge/triage-hosts.yml

# 校验已发布证据摘要（manifest 逐项重算，篡改返回退出码 4）
python -m collector.triage_case --verify --root /var/lib/host-triage
```

案件定义示例：

```json
{
  "case_id": "IR-LAB-AUTH-0001",
  "host_id": "lab-a",
  "window": { "start": "2026-12-09T01:00:00Z", "end": "2026-12-09T01:10:00Z" },
  "clue": { "type": "ssh_login", "summary": "演练账户维护登录", "source": "operator" },
  "allowed_accounts": ["root", "triage-demo", "tech-a"]
}
```

### 从 Guest 读取应急案件（IR-T2）

```bash
# 服务方法面
docker exec octobus octobus catalog triage-reader --all --json

# Guest 侧真实调用（双 token 交叉拒绝 + 真实案件证据）
docker run --rm --entrypoint node --network baseline-infra_baseline-net \
  -v "$PWD/deploy/probe-triage.mjs:/probe.mjs:ro" \
  -e TRIAGE_URL=http://octobus:9000 -e TRIAGE_HOST=lab-a \
  -e TRIAGE_CASE=IR-DRILL-20261209-01 -e TRIAGE_REVISION=4 -e TRIAGE_GROUP=auth \
  -e BASELINE_CAPSET_TOKEN -e TRIAGE_CAPSET_TOKEN -e TRIAGE_ACCEPTANCE_TOKEN \
  baseline-guest:t08 /probe.mjs
```

`ListCases` 用 `publish_seq` 游标递增拉取；`GetCaseEvidence` 必须带正整数 `revision` 与
`auth|activity|maintenance` 之一。返回的 base64 证据包带 `sha256`，客户端应重算比对。

## 配置

`.env`（不提交）中的变量：

| 变量 | 用途 |
|---|---|
| `AGENT_COMPOSE_AUTH_TOKEN` | daemon 控制面鉴权 |
| `OCTOBUS_BOOTSTRAP_ADMIN_TOKEN` | OctoBus 管理操作 |
| `BASELINE_CAPSET_TOKEN` / `TRIAGE_CAPSET_TOKEN` | 两个执行角色各自只读 capset token |
| `BASELINE_ACCEPTANCE_TOKEN` / `TRIAGE_ACCEPTANCE_TOKEN` | 验收 capset（子集方法） |
| `LLM_API_ENDPOINT` / `LLM_API_PROTOCOL` / `LLM_API_KEY` / `LLM_MODEL` | daemon 模型桥接 |
| `BASELINE_EVIDENCE_DIR` / `HOST_TRIAGE_DIR` | 两类证据的宿主目录 |
| `BASELINE_WORK_DIR` / `AGENT_COMPOSE_DATA_DIR` | 项目工作区与 daemon 数据目录 |

业务参数（资产策略、规则、主机白名单）进版本控制；凭据、真实数据卷、未脱敏快照留在仓库外。

## 提示词（两段式：补证规划 + 结构化研判）

每个角色有两份系统提示词；模型输出**严格 JSON**，先过 schema/动作白名单/证据子集校验，再写入报告：

| 角色 | 补证规划 | 结构化研判 | 研判输出 |
|---|---|---|---|
| 基线巡检 | [agent/prompts/triage.md](agent/prompts/triage.md) | [agent/prompts/analysis.md](agent/prompts/analysis.md) | 逐资产暴露判断、误报风险、业务影响、处置建议、优先级 |
| 主机应急 | [agent/triage/prompts/triage.md](agent/triage/prompts/triage.md) | [agent/triage/prompts/analysis.md](agent/triage/prompts/analysis.md) | 时间线解释、会话归属置信度、假设与反证、影响边界、建议、与代码判定是否一致 |

研判提示词包含：领域知识（Docker/端口语义、SSH/日志/会话、ATT&CK 视角、误判边界）、输入字段表、
输出字段/类型/长度约束、一致性约束、分析框架、示例与输出前自检。代码侧的契约在
`schemas/*-plan.schema.json` 与 `schemas/*-analysis.schema.json`；
`tests/prompt-contract.test.mjs` 会校验提示词覆盖 schema 中的字段与动作，防止文档与代码漂移。

## 经验来源与数据依据

规则和判据不只来自公开资料，部分来自真实运营数据的提炼（已脱敏、不含客户信息）：

- [knowledge/login-attribution.md](knowledge/login-attribution.md)：某企业 30 天 7739 条告警中 107 条口令/登录类告警的
  逐条判定分布（漏扫 34、批量业务 24、管理面默认口令 16、互联网弱口令 13、误命中 7 ……），
  以及来源归属纪律、登录基线阈值（≥3 次且跨 ≥2 天、簇 ≤2）和十条禁令；
- [knowledge/incident-patterns.md](knowledge/incident-patterns.md)：7 份真实应急报告提炼的检测信号层级、
  驻留时间、影响边界（尝试逃逸 ≠ 已逃逸、上传 ≠ 已执行、枚举 ≠ 已泄露）与证据缺口；
- [knowledge/cases.md](knowledge/cases.md)：基线判据的误判边界，以及上述数据的适用范围。

代码消费点：`collector/triage_sources.py` 的 `source_scope`、`agent/triage/rules.mjs` 的
`signals.source_scopes` / `signals.failed_then_success` / `signals.login_baseline`。
这些数字是单一环境、单一时段的实测，不作为行业统计外推；Web/API 字段不适用于主机 SSH 证据。

## 当前状态与下一步

| 范围 | 状态 |
|---|---|
| 基线 T00–T07 | 已验证（采集、网关、规则、状态、模型、端到端闭环） |
| 基线 T08 | 已验证：基线评测 + 应急评测 + REAL-01/REAL-02 回放 |
| 应急 IR-T1 | 已验证：登记/采集/脱敏/版本/摘要 |
| 应急 IR-T2 | 已验证：只读服务、双 capset 隔离、真实调用与审计关联 |
| 应急 IR-T3 | 已验证：会话关联、`IR01–IR04`、报告与人工确认/重开 |
| 应急 IR-T4 | 已验证：`host-triage` 轮询、真实模型补证、人工确认/重开、双角色并发 |
| T09 | 已验证：访问边界、故障注入与整机重启（外部探测受工作站代理限制） |
| K01 | 已完成：外部真实案例知识沉淀 + 来源范围/登录基线/失败后成功信号 |
| P01 | 已完成：四份契约式提示词（规划 + 研判）与提示词契约测试 |
| M01 | 已完成：两段式模型研判（建议结论、假设、影响、建议），代码判定保持权威 |
| T10 | 进行中：README 已更新；待考官公钥/安全组、复盘、干净检出、最终扫描与推送 |

逐项证据与命令见 [`docs/progress.md`](docs/progress.md)、[`docs/evidence/index.md`](docs/evidence/index.md)；
交接现状、环境、已验证范围与剩余工作见 [`docs/development-status.md`](docs/development-status.md)；
新会话交接可直接使用 [`docs/handoff-prompt.md`](docs/handoff-prompt.md)；
契约见 [`docs/contracts.md`](docs/contracts.md) 与 [`docs/host-triage.md`](docs/host-triage.md)。

## 边界与限制

- 基线采样覆盖自管 Compose 资产；应急采集限定已授权主机、案件时间窗与指定证据组；
- Agent 只给研判与建议，处置/结案/重开需要值班人员确认；
- 所有结论带规则 ID、版本与可解析证据引用；模型建议不是最终判定；
- 真实样本与未脱敏日志留在受控主机，仓库只保留构造样本与脱敏证据；
- 仓库只在本地提交，是否推送由操作者决定。
