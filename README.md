# 安全运营 Agent · 基线巡检与主机应急排查

值班人员可以在同一个 Web 控制台识别需要优先整改的主机配置，也能查清一次成功登录之后的操作是否有授权依据。通过运行编号，可以从任务找到对应报告，再核对证据和网关审计。

[系统设计](#2-系统设计) · [Web 使用流程](#3-web-控制台使用流程) · [研判依据](#4-研判依据) · [部署与复验](#5-部署与复验) · [问题复盘](#6-实际问题与处理)

## Web 控制台登录地址

**[https://120.26.184.224:46443/](https://120.26.184.224:46443/)**

请使用单独签发的 Web 访问令牌登录。登录后可按[图文指南](#3-web-控制台使用流程)选择主机、发起任务并查看报告。

## 考官 SSH 登录信息

| 登录地址（杭州控制机） | 用户名 | 端口 |
| --- | --- | --- |
| `120.26.184.224` | `root` | `22` |

服务器已配置[考官提供的公钥](docs/evidence/t10-access.md)。请使用考官本人持有的配对私钥登录。

```bash
ssh -p 22 root@120.26.184.224
```

登录后可按[已部署环境的只读检查](#已部署环境的只读检查)核对调度任务和 OctoBus 实例。

## 1. 业务场景

| 场景 | 触发方式 | 数据与产物 |
| --- | --- | --- |
| 基线巡检 | 默认对 `lab-a` 每 6 小时巡检一次，也可手动选择主机 | 从最新已发布快照检查 15 条规则，给出实际观测、期望配置、风险等级、整改优先级和验证方法。 |
| 应急排查 | 操作员手动发起，每次独立开案 | 采集所选主机最近 24 小时的授权日志，关联登录、会话、特权操作与维护记录，生成研判报告，由值班人员决定结案或重开。 |

![运营总览：两台目标主机、两个任务、一个定时任务和最近运行记录](docs/images/console/overview.png)

> 本文截图使用当前 Web 前端和脱敏示例数据。图中的主机活动、编号、AI 摘要仅用于演示操作，请用自己页面上的编号查询。实际运行可查阅[基线巡检验证](docs/evidence/stage9-baseline-deep-analysis.md)和[双主机应急调查记录](docs/evidence/triage-depth.md)。

## 2. 系统设计

[运行架构](#21-当前实际运行架构) · [服务实例](#22-服务实例-instance) · [能力集](#23-能力集-capset-与工作流权限) · [取证时序](#24-一次取证请求如何完成) · [补证规划](#25-模型如何参与补证规划)

### 2.1 当前实际运行架构

操作员通过 Web 控制台手动发起任务。唯一的业务定时任务 `baseline-scan` 每天按北京时间 00:00、06:00、12:00、18:00 巡检杭州主机 `lab-a`。北京主机 `bj-centos79` 可手动选择。两条工作流都在 Guest 内发起模型请求，并通过 OctoBus 只读获取证据。

```mermaid
---
config:
  flowchart:
    nodeSpacing: 22
    rankSpacing: 42
    padding: 8
---
flowchart TB
    U["安全运营人员"] --> WEB["Web 浏览器"]
    WEB -->|HTTPS 46443| BFF
    subgraph HZ["杭州 · Ubuntu 24.04 控制机"]
        BFF["前端 BFF<br/>身份校验 · 调度 · 报告展示"] -->|Scheduler CLI| AC["agent-compose Daemon"]
        CRON["每 6 小时"] -->|定时| S1
        AC -->|手动| S1["基线巡检 Scheduler<br/>baseline-scanner"]
        AC -->|手动| S2["应急排查 Scheduler<br/>host-triage"]
        S1 -->|scheduler.exec| G1["基线 Guest<br/>Node.js + Python"]
        S2 -->|scheduler.exec| G2["应急 Guest<br/>Node.js + SQLite"]
        BFF -->|只读| REPORT[("报告目录")]
        G1 --> REPORT
        G2 --> REPORT
        G1 --> LLM["agent-compose<br/>模型桥接"]
        G2 --> LLM
        G1 -->|Connect RPC| OB["OctoBus 能力网关<br/>授权 · 路由 · 审计"]
        G2 -->|Connect RPC| OB
        G2 --> DB[("案件状态<br/>SQLite")]
        G2 -.->|通知发布| PUB["宿主机发布器"]
        OB --> I2["lab-triage"]
        OB --> I1["lab-evidence"]
        OB --> I3["bj-triage"]
        I2 --> D2[("杭州应急证据")]
        I1 --> D1[("双主机基线快照")]
        I3 --> D3[("北京应急证据")]
        PUB --> COL1["杭州采集器"]
        COL1 --> D2
        COL1 --> D1
    end
    LLM ----> MODEL["外部大语言模型"]
    subgraph BJ["北京 · CentOS 7.9"]
        COL2["北京采集器"]
    end
    PUB -->|受控通道| COL2
    COL2 --> D1
    COL2 --> D3
    style BJ fill:#f8fafc,stroke:#94a3b8,color:#334155
    style HZ fill:#f8fafc,stroke:#94a3b8,color:#334155
    classDef control fill:#dbeafe,stroke:#2563eb,stroke-width:2px,color:#17365e
    classDef gateway fill:#dcfce7,stroke:#16a34a,stroke-width:2px,color:#14532d
    classDef guest fill:#fef3c7,stroke:#d97706,color:#78350f
    class AC control
    class OB gateway
    class G1,G2 guest
    style MODEL fill:#f3e8ff,stroke:#9333ea,color:#581c87
    style BFF fill:#e0e7ff,stroke:#4f46e5,color:#312e81
```

[查看简版架构图（SVG）](docs/images/architecture.svg)

- **调度与展示**　[前端 BFF](server/bff-api.mjs) 校验会话和权限，通过[调度客户端](server/scheduler-client.mjs)查询和触发任务，从只读报告卷展示结果。BFF 不直连 Agent、证据服务或模型。
- **计算与研判**　`agent-compose` 按[项目配置](agent-compose.yml)启动 Guest 工作流。代码负责统计、规则判定、证据归属和引用校验。模型负责规划补证、解释事实和提出建议，不能改写检查事实或执行主机处置。
- **按需采集**　[应急 Guest](agent/triage/publication.mjs) 通过本地 Unix 套接字通知[采集器](collector/triage_publish_request.py)发布新证据。通知只含授权主机和新案件编号，回执只表示成功或失败。北京采集器经受控通道将证据同步到杭州。后台同步不会触发应急排查。

### 2.2 服务实例 Instance

一个服务包定义一组可调用的方法，实例配置限定它可以读取哪些主机的证据。基线服务的一个实例按主机编号区分两台主机的快照。应急服务复用同一套代码，分别为杭州和北京配置实例。

```mermaid
flowchart TB
    S1["Service<br/>baseline-evidence"] --> I1["Instance<br/>lab-evidence"]
    S2["Service<br/>host-evidence"] --> I2["Instance<br/>lab-triage"]
    S2 --> I3["Instance<br/>bj-triage"]
    I1 --> H1["杭州 · lab-a<br/>基线快照"]
    I1 --> H2["北京 · bj-centos79<br/>基线快照"]
    I2 --> H3["杭州 · lab-a<br/>应急证据"]
    I3 --> H4["北京 · bj-centos79<br/>应急证据"]
    classDef service fill:#dbeafe,stroke:#2563eb,color:#17365e
    classDef instance fill:#dcfce7,stroke:#16a34a,color:#14532d
    class S1,S2 service
    class I1,I2,I3 instance
```

### 2.3 能力集 Capset 与工作流权限

每个 Guest 角色使用独立的能力集凭据和状态卷。`baseline-reader` 只能读取基线快照与变更记录。`triage-reader` 可访问两个应急实例，每个实例只接受与自身配置匹配的主机编号。

```mermaid
flowchart LR
    A1["基线巡检 Agent"] --> C1["baseline-reader"]
    A2["应急排查 Agent"] --> C2["triage-reader"]
    C1 --> I1["lab-evidence"]
    C2 --> I2["lab-triage"]
    C2 --> I3["bj-triage"]
    I1 --> M1["GetSnapshot"]
    I1 --> M2["GetChangeRecord"]
    I2 --> M3["ListCases"]
    I2 --> M4["GetCaseEvidence"]
    I3 --> M5["ListCases"]
    I3 --> M6["GetCaseEvidence"]
    style C1 fill:#dbeafe,stroke:#2563eb,color:#17365e
    style C2 fill:#dcfce7,stroke:#16a34a,color:#14532d
```

| Guest 工作流 | 能力集 | 服务与实例 | 允许的 Connect RPC |
| --- | --- | --- | --- |
| [基线巡检](agent/host-baseline/main.mjs) | `baseline-reader` | [baseline-evidence](services/baseline-evidence/) → `lab-evidence` | `GetSnapshot`、`GetChangeRecord` |
| [应急排查](agent/triage/main.mjs) | `triage-reader` | [host-evidence](services/host-evidence/) → `lab-triage`、`bj-triage` | `ListCases`、`GetCaseEvidence` |

### 2.4 一次取证请求如何完成

以应急排查读取一组证据为例。Guest 通过内部网络向 OctoBus 发起 `GetCaseEvidence` 请求。OctoBus 不向宿主机发布端口。

```mermaid
sequenceDiagram
    participant G as 应急 Guest
    participant O as OctoBus
    participant S as 证据服务实例
    participant D as 已发布证据目录
    G->>O: GetCaseEvidence（Connect RPC）
    O->>O: 校验凭据、能力集、实例和方法授权
    O->>S: 转发已授权的请求
    S->>S: 核对主机、案件、修订和证据组
    S->>D: 只读获取对应证据包
    D-->>S: 返回证据内容
    S-->>O: 返回证据包及 SHA-256 摘要
    O->>O: 记录访问审计
    O-->>G: 返回调用结果
    G->>G: 校验摘要和证据归属
    G->>G: 进入规则分析
```

[基线客户端](agent/gateway.mjs)和[应急客户端](agent/triage/gateway.mjs)将工作流运行编号 `app_run_id` 和调用编号 `call_id` 写入请求的 `User-Agent`，可从报告追溯到[网关审计](docs/evidence/octobus-authorization-audit.md)。[双主机实测](docs/evidence/delivery-review.md#在线运行与审计)中，每次独立排查都对应一次 `ListCases` 和三次 `GetCaseEvidence`。

### 2.5 模型如何参与补证规划

点击「立即排查」后，Guest 核对新案件，再读取认证证据 `auth`。规则引擎据此给出初判和证据缺口，模型在允许的动作中建议下一步。Guest 校验建议并执行取证，最多规划两轮。

```mermaid
flowchart TB
    A["认证证据 · auth"] --> R["规则评估 · 整理证据缺口"]
    R -->|最多两轮| M["模型提出补证建议"]
    M --> V{"建议有效且动作获准？"}
    V -->|是| S{"下一步动作"}
    S -->|read_activity| O1["经 OctoBus 读取<br/>会话与特权操作"]
    S -->|read_maintenance| O2["经 OctoBus 读取<br/>维护授权"]
    O1 --> R
    O2 --> R
    S -->|总结或转人工| C["结束规划"]
    V -->|无效或规划失败| C
    R -->|已满两轮| C
    C --> E["经 OctoBus 补取剩余证据组"]
    E -->|取证成功| FINAL["规则判定 · 模型研判与建议"]
    style M fill:#f3e8ff,stroke:#9333ea,color:#581c87
    style V fill:#fef3c7,stroke:#d97706,color:#78350f
    style FINAL fill:#dcfce7,stroke:#16a34a,color:#14532d
```

[规划循环](agent/triage/investigation.mjs)在模型建议总结、转人工、重复选择已读取的组或达到轮次上限时结束。即使规划失败或提前结束，[独立调查](agent/triage/main.mjs)仍会尝试补取剩余证据组。**取得三组证据包不代表日志覆盖完整**，覆盖不足时规则仍可判为「证据不足」。取证失败时调查中止，模型研判失败时报告保留规则结论。

## 3. Web 控制台使用流程

### 第一步 · 登录并选择主机

在浏览器中打开 [https://120.26.184.224:46443/](https://120.26.184.224:46443/)。确认浏览器信任站点证书后，输入 Web 访问令牌并点击「登录」。若浏览器提示证书不受信任，请先联系部署方核实证书。

**只读用户**可查看运行和报告，**操作员**还可发起任务、确认结案和重开案件。

<img src="docs/images/console/login.png" alt="登录控制台的访问令牌输入框与登录按钮" width="366">

登录后在[运营总览](#1-业务场景)的「任务调度」区域选择**目标主机**。顶部的「自动刷新」只更新页面数据，不会重新执行任务。页面时间统一显示为北京时间。

### 第二步 · 选择巡检或排查

- **核对日常配置**　点击「立即巡检」。任务分析最新已发布的快照。整改复查前，请先确认快照采集时间晚于整改时间。
- **调查一次主机活动**　点击「立即排查」。每次点击都会生成新案件，无需提前建案。留在总览页，任务完成且报告关联成功后会自动打开本次报告。重复点击会发起新的调查。

进入「运行记录」可按任务类型和状态筛选。找到对应行，记下**运行编号**，点击「查看报告」。下图中 `db904b8ac571` 是手动应急排查，`a8f2c16b930e` 是同一台主机的基线巡检。**运行成功表示任务执行完毕，主机风险要看报告。**

![运行记录：同一台主机的应急与基线任务分别对应不同运行编号和报告入口](docs/images/console/runs.png)

### 第三步 · 在报告中心找回同一次运行

进入「报告中心」，输入你的运行编号并点击「查询」。示例中 `db904b8ac571` 对应列表第一行的应急报告。也可以像下图一样输入 `lab-a`，对比该主机不同时间和类型的报告。核对目标主机、运行编号和研判结论，点击「查看」打开正文，或点击「下载」保存原文。

![报告中心按主机 lab-a 查询，展示运行编号、更新日期、研判来源和摘要](docs/images/console/reports.png)

<details>
<summary>运行编号和报告编号有什么区别？如何查找历史报告？</summary>

运行编号由调度器生成，报告编号来自报告文件名。BFF 核对调度回执、Guest 内部运行编号和文件名，应急报告还核对主机、案件编号和修订版本。同名 Markdown 与 JSON 合并展示，系统不按时间猜测归属。

「运行记录」筛选最近 20 次运行。「报告中心」分别查询两类任务最近各 200 次运行以关联报告，默认每类最多返回 30 份匹配报告。历史记录若显示「未关联」，可改用报告编号、主机或结论查询。「下载原文」保留原始标识和时间戳。

</details>

### 第四步 · 阅读研判报告

**基线巡检**　先看风险摘要，再核对快照采集时间、规则总表和逐条明细。示例中根分区使用率为 92%，超过 90% 阈值。关键文件缺少参考哈希时显示「未知」，与检查失败分别统计。展开相应规则可查看整改建议和验证方法。

![基线报告：风险摘要、采集时间和检查总表中的通过、未通过、未知结果](docs/images/console/baseline.png)

**应急排查**　先看主机、调查时间窗和案件编号，再看规则结论与 AI 研判。示例案件 `IR-LAB-AUTH-0001` 中，1 次特权操作能关联到登录和有效授权。另有 10 次失败登录，不能仅按次数把它们归到同一操作者。

![应急报告：运行 db904b8ac571 对应案件 IR-LAB-AUTH-0001，按登录、会话、特权操作和维护授权核对证据](docs/images/console/investigation.png)

在「操作与授权核对」中找到操作编号，展开「完整时间线」和「证据引用」核对事件、证据包摘要及事件指针。调查范围是授权日志中的登录、会话、特权操作和维护授权，结论仅适用于本案时间窗和证据范围。

### 第五步 · 记录处置决定

在最新应急报告的「网关与模型」中核对修订版本。操作员进入「案件处置」，选择目标主机，填写**案件编号、修订版本和处置原因**。示例中应填写 `IR-LAB-AUTH-0001`，不能用运行编号代替。确认处置依据后点击「确认结案」，出现新线索时可填写原因并「重开案件」。操作记录由 Guest 写入 SQLite，系统不会自动修改目标主机。

![案件处置：选择主机、填写案件编号与修订版本，记录核实依据后确认结案或重开](docs/images/console/case.png)

## 4. 研判依据

### 基线风险如何确定

[规则引擎](baseline/rules.py)逐项判断配置是否符合[主机基线](docs/host-baseline.md)。模型根据检查结果给出低、中、高、严重四档定性风险和处置建议。P0、P1、P2 表示整改顺序，基线风险等级不能单独证明主机失陷。

模型调用失败或输出校验不通过时，报告标注「规则兜底」。存在高危检查失败则判高风险，仅有其他检查失败或未知项则判中风险，其余判低风险。百分制分值只用于[历史报告对照实验](docs/evidence/baseline-risk-scoring.md)，线上评级采用上述定性规则。

### 应急调查如何避免误判

[规则配置](knowledge/triage-rules.yml)与[执行代码](agent/triage/rules.mjs)将认证、会话、已完成动作和授权分别核对。只有同一账户、同一来源和范围在 10 分钟内至少失败 3 次后又登录成功，才提示核实重试行为。该提示不单独升级案件。授权须同时匹配账户、动作类别、目标和有效时间。

| 结论 | 关键条件 |
| --- | --- |
| IR01 · 已解释 | 证据覆盖完整，操作均可唯一归属，且均有匹配的授权。 |
| IR02 · 疑似异常 | 满足覆盖和归属条件，但有操作既无匹配批准也无明确拒绝记录。 |
| IR03 · 已证实 | 可归属的操作中存在独立、明确的拒绝授权材料，其他操作均有明确依据。 |
| IR04 · 证据不足 | 只有登录没有已完成的操作，或存在覆盖缺口、会话歧义、时钟偏差或授权冲突，转人工核实。 |

例如，同一操作的审批账户、类别和时间都吻合，但批准的目标是另一台主机。保留目标核对时判为「疑似异常」，只关闭目标匹配条件就会误判为「已解释」。详见[同证据对照与运行复核](docs/evidence/delivery-review.md)、[经验来源](knowledge/login-attribution.md)和[回放评测](docs/evidence/evaluation.md)。

## 5. 部署与复验

### 首次部署顺序

1. 准备 Linux、Docker Engine、Docker Compose、Node.js 22.13+ 和 Python 3。在仓库根目录运行 `npm ci`，并对两个服务分别运行 `npm ci --prefix services/baseline-evidence`、`npm ci --prefix services/host-evidence`。Guest 构建会复制本地 `node_modules/yaml`。
2. 参照[版本记录](deploy/versions.md)和[基础部署说明](deploy/README.md)配置镜像、持久卷、只读证据目录和模型桥接。以 [.env.example](.env.example) 为模板，在部署环境提供各角色凭据，使用 `docker compose --env-file .env -f deploy/compose.yml up -d` 启动两个基础服务。
3. 按[上游集成说明](docs/upstream.md)和[授权表](docs/evidence/octobus-authorization-audit.md)配置服务、实例、主机白名单与能力集。初始化脚本为 [bootstrap-octobus.sh](deploy/bootstrap-octobus.sh) 和 [bootstrap-host-triage.sh](deploy/bootstrap-host-triage.sh)。按脚本要求给进程注入对应环境变量。双主机部署需分别绑定两个应急实例。
4. 配置[基线快照发布](deploy/systemd/agent-baseline-publish.timer)、[跨主机证据同步](docs/evidence/bj-ssh-channel.md)和[按需采集套接字](docs/deploy-bff.md#应急排查的宿主采集器)。核对发布位置与网关只读挂载一致。
5. 在项目根目录生成调度配置、构建 Guest 并注册项目。最后按 [BFF 部署手册](docs/deploy-bff.md)配置 HTTPS、用户角色、报告卷和调度客户端。BFF 挂载 Docker 套接字，按管理员组件限制访问来源。

```bash
node tools/build-project.mjs
docker build -f deploy/Guest.Dockerfile -t baseline-guest:t09 .
docker exec -w /data/work agent-compose agent-compose up
```

### 已部署环境的只读检查

```bash
systemctl is-active agent-baseline-publish.timer agent-triage-publish.socket
docker exec agent-compose agent-compose status --json
docker exec -w /data/work agent-compose agent-compose ls
docker exec -w /data/work agent-compose agent-compose scheduler ls --json
docker exec octobus octobus status
docker exec octobus octobus capset list-instances baseline-reader
docker exec octobus octobus capset list-instances triage-reader
```

预期可见项目 `baseline-agent`、两个执行角色、一个生效的基线 cron，以及[服务实例图](#22-服务实例-instance)中的三个能力实例。已有报告可从「报告中心」按运行编号查询，无需重新发起调查。

<details>
<summary>运维命令示例 · 手动调度、案件处置与证据发布</summary>

下列操作会创建真实运行、变更案件或发布证据。日常查看报告只需登录控制台。

```bash
# 基线巡检
docker exec -w /data/work agent-compose \
  agent-compose scheduler run baseline-scanner --json --payload '{}'

# 手动应急排查（真实采集并在 Guest 内研判）
docker exec -w /data/work agent-compose \
  agent-compose scheduler run host-triage --json --payload '{"host_id":"lab-a","action":"investigate"}'

# 人工确认案件示例，执行前核对案件编号和修订版本
docker exec -w /data/work agent-compose agent-compose scheduler run host-triage --json \
  --payload '{"host_id":"lab-a","case_id":"IR-...","action":"confirm","operator":"oncall-a","reason":"授权核对完成","revision":1}'
```

报告保存在 `deploy/data/baseline-agent/reports/`、`deploy/data/baseline-triage/reports/`。

以下命令供运维人员单独发布主机快照或已有案件材料。网页上的「立即排查」会自行发起采集。

```bash
python3 -m collector.publish_host_baseline --root /var/lib/baseline-collector --host-id lab-a
python3 -m collector.triage_case --collect --case-file /tmp/case.json \
  --root /var/lib/host-triage --schemas schemas --allowed-hosts knowledge/triage-hosts.yml
```

</details>

### 测试与回放

```bash
npm test
python3 -m unittest discover -s tests
node tools/build-project.mjs --check
node tools/check-doc-links.mjs
node evaluation/run.mjs --workflow host-triage --split all --variant all
```

杭州 Linux 隔离环境通过 Node 256 项、Python 180 项测试。回放评测使用固定样本，不调用外部模型。实际模型调用、报告和网关记录见[交付复核](docs/evidence/delivery-review.md)。

## 6. 实际问题与处理

| 现场问题 | 定位与处理 | 复核记录 |
| --- | --- | --- |
| 成功登录和特权操作无法直接关联 | 部分登录事件没有审计会话标识。用同账户、相邻两秒内的成功注册补充映射，排除晚于操作的登录和已结束的会话。归属不唯一时转人工。 | [日志与会话归属](docs/evidence/host-triage.md) |
| 运行成功却找不到对应报告 | 调度编号与报告文件名不同，部分回执缺少结构化结果。只从同次运行唯一、完整的成功事件恢复回执，再交叉核对主机、案件、修订和文件名。 | [独立排查与报告关联](docs/evidence/independent-triage.md) |
| 真实调查中模型响应超时 | 分开设置补证规划和最终分析的超时预算（15 秒、80 秒）。规划异常时补齐固定证据组，分析异常时保留规则结论、证据和来源标记。 | [超时与复测](docs/evidence/independent-triage.md) |

## 7. 源码与验证索引

| 入口 | 用途 |
| --- | --- |
| [Web 控制台](server/web/) · [报告存储与关联](server/report-store.mjs) | 查看界面、按编号检索与下载逻辑 |
| [基线调度](agent/scheduler.js) · [应急调度](agent/triage/scheduler.js) · [生成器](tools/build-project.mjs) | 查看触发策略、Guest 入口与凭据隔离 |
| [知识与规则](knowledge/) · [数据契约](schemas/) · [应急调查说明](docs/host-triage.md) | 核对规则来源、证据引用及结论边界 |
| [测试用例](tests/) · [验收手册](docs/acceptance.md) · [证据索引](docs/evidence/index.md) | 复验调度、真实调用、报告与异常处理 |
