# 上游 Git 仓库核对记录与集成决策

> **当前集成**　下方保留 2026-12-08 的接口调研。现行[基线调度](../agent/scheduler.js)每 6 小时调用 `agent/host-baseline/main.mjs`，[应急调度](../agent/triage/scheduler.js)仅在手动触发时调用 `agent/triage/main.mjs`。独立调查通过本地发布通知触发采集，证据仍经两个只读 RPC 获取，见 [X23](evidence/independent-triage.md)。实例与方法授权见 [OctoBus 审计](evidence/octobus-authorization-audit.md)。

2026-12-08 读取两个公开仓库，使用 `git ls-remote` 取得 main 提交，浅克隆后用 `git rev-parse HEAD` 核对，再读取下列文件。这些提交固定了编写计划时查看的接口。服务器上的可用镜像、架构和实际 CLI 由 T00 另行核验。

| 上游 | 核对的提交 | 本项目采用的部分 |
|---|---|---|
| [chaitin/agent-compose](https://github.com/chaitin/agent-compose/tree/42f3b85a62d3628254001d523727ffa87738cc43) | `42f3b85a62d3628254001d523727ffa87738cc43` | Docker Guest、私有网络、定时编排、运行时模型接口和运行日志 |
| [chaitin/OctoBus](https://github.com/chaitin/OctoBus/tree/4ad0b63ce92f569eff89fb2f35d1ee6f2620fdbc) | `4ad0b63ce92f569eff89fb2f35d1ee6f2620fdbc` | Node 服务包、实例、方法授权、令牌、Connect RPC 与访问日志 |

## agent-compose 的接法

| 核对位置 | 上游事实 | 实施决定 |
|---|---|---|
| [基础 Compose](https://github.com/chaitin/agent-compose/blob/42f3b85a62d3628254001d523727ffa87738cc43/docker-compose.yml) · [网络 overlay](https://github.com/chaitin/agent-compose/blob/42f3b85a62d3628254001d523727ffa87738cc43/docker-compose.sandbox-network.yml) | 基础部署将控制面绑定宿主回环；overlay 可让新建 Guest 加入专用 Docker 网络；daemon 也需加入该网络 | 保留内部可达的 daemon 别名，配置控制面鉴权；通过专用网络访问 OctoBus。先用新建的真实 Guest 验证 DNS、模型桥接与 RPC。排查时分别记录宿主机、daemon、Guest 三个视角 |
| [声明式 cron 示例](https://github.com/chaitin/agent-compose/blob/42f3b85a62d3628254001d523727ffa87738cc43/examples/agent-compose/docker-scheduler-cron/README.md) · [YAML 手册](https://github.com/chaitin/agent-compose/blob/42f3b85a62d3628254001d523727ffa87738cc43/docs/pages/agent-compose-yaml-manual.md) | 声明式触发器需要 prompt。项目也支持文件型 scheduler 脚本。两种模式互斥。脚本相对路径基于项目文件 | 已部署 release 由 `tools/build-project.mjs` 将源码内联进 YAML。扩展第二角色时沿用生成器，实测 config/up 和两个触发器 |
| [scheduler 脚本及 API](https://github.com/chaitin/agent-compose/blob/42f3b85a62d3628254001d523727ffa87738cc43/examples/scheduler-script/README.md) · [cron 脚本](https://github.com/chaitin/agent-compose/blob/42f3b85a62d3628254001d523727ffa87738cc43/examples/scheduler-script/04-cron-daily-summary.js) | `scheduler.cron` 支持时区；`scheduler.exec` 接收命令与参数数组，在关联的 sandbox runtime 执行，返回 success、exitCode、sandboxId、cellId 等 | 用 `scheduler.cron("baseline-scan","*/15 * * * *",callback,{timezone:"Asia/Shanghai"})`；回调执行 Guest 内的 `node /opt/baseline/agent/main.mjs`。命令失败显式使外层运行失败。保留 sandbox/cell 标识，命令输出一行应用 run ID 供关联 |
| [Guest SDK](https://github.com/chaitin/agent-compose/blob/42f3b85a62d3628254001d523727ffa87738cc43/runtime/agent-compose-runtime-sdk/README.md) · [LLM 实现](https://github.com/chaitin/agent-compose/blob/42f3b85a62d3628254001d523727ffa87738cc43/runtime/agent-compose-runtime-sdk/src/llm.ts) | Guest 程序可通过 `runtime.llm(prompt,{model,outputSchema})` 调用 daemon 配置的模型。协议对结构化输出支持有差异；响应 ID 可能为空 | 本项目 T01 已打通带沙箱 token 的 Responses facade。两个角色沿用这条路径并各自校验业务 JSON 和引用；详见 [云端实测](evidence/t01-vertical.md) |
| [CLI 手册](https://github.com/chaitin/agent-compose/blob/42f3b85a62d3628254001d523727ffa87738cc43/docs/pages/command-line-manual.md) | `scheduler runs/logs` 主要展示外层调度。命令 cell 与模型交互有各自输出路径 | 从外层运行定位 Guest 命令及应用运行 ID，再读取业务报告和模型记录；仅存在触发器无法验收真实模型调用 |

上游另有通过 `capset_ids`、capproxy 和运行时 SDK 调用 gRPC 的路径。本项目沿用已选 Connect RPC，Guest 使用该能力集专用 token，调用私网内的 OctoBus 数据面。这符合题面的协议选项。实施中选定一条路径，避免把 capproxy 专用的 `CAP_TOKEN` 当成 OctoBus 的 Bearer token。[官方原生集成说明](https://github.com/chaitin/agent-compose/blob/42f3b85a62d3628254001d523727ffa87738cc43/docs/pages/octobus-quickstart.md)

### 部署时分发哪些配置

| 配置位置 | 由谁读取 | 值与验证方法 |
|---|---|---|
| agent-compose daemon 私有环境 | 模型桥接及控制面 | 上游变量 `LLM_API_ENDPOINT`、`LLM_API_PROTOCOL`、`LLM_API_KEY`、`LLM_MODEL`、`AGENT_COMPOSE_AUTH_TOKEN`。在所选 release 的配置机制中注入。Guest 用 `runtime.llm` 验证模型桥接；保存脱敏结果。[上游环境模板](https://github.com/chaitin/agent-compose/blob/42f3b85a62d3628254001d523727ffa87738cc43/.env.example) |
| OctoBus 初始化及管理环境 | OctoBus daemon 与管理侧 CLI | 首次初始化用 `OCTOBUS_BOOTSTRAP_ADMIN_TOKEN`；管理 CLI 使用已授权的管理令牌。Gateway 容器持久化 `/var/lib/octobus`，只读挂载快照到 `/srv/evidence` |
| Guest 业务环境 | 项目自己的网关客户端 | 项目约定 `BASELINE_GATEWAY_URL=http://octobus:9000`、`BASELINE_CAPSET_TOKEN`、`BASELINE_HOST_ID`。服务名称以 Docker 网络别名匹配。只传该 capset 的低权限凭据；SDK 使用自己的运行时上下文 |
| Guest 持久卷 | 工作流与报告渲染器 | 项目约定 `BASELINE_STATE_DIR=/var/lib/baseline-agent`，内含数据库和 reports。进入新建 Guest 读写哨兵文件验证卷继承。宿主采样器与 Guest 的业务状态各有独立存储 |

项目代码由 Guest 派生镜像携带；部署版本由生成脚本将 scheduler 源码内联后执行 config/up。部署时部署目录与 daemon 能读取的项目路径分别核对。动态 Guest 的卷、环境及网络要在实际命令 cell 内验证。采用脚本型 scheduler 后，本项目以外层运行 ID、命令 cell、模型调用记录和业务报告共同证明执行；命令 cell 与原生 provider Agent Run 在平台里有不同的查询入口。

## OctoBus 的接法

| 核对位置 | 上游事实 | 实施决定 |
|---|---|---|
| [镜像与数据卷](https://github.com/chaitin/OctoBus/blob/4ad0b63ce92f569eff89fb2f35d1ee6f2620fdbc/docker/README.md) · [README](https://github.com/chaitin/OctoBus/blob/4ad0b63ce92f569eff89fb2f35d1ee6f2620fdbc/README.md) | 容器内默认监听 9000；生产空卷首次启动需要 bootstrap 管理令牌；数据目录为 `/var/lib/octobus` | 不配置宿主 `ports`，开发者通过 Workbench 在云机上进入容器。初始化后按上游方式管理令牌，验证无 bootstrap 环境的后续重启。确认证据目录在最终运行身份下可读。若启用 Node runtime hardening，应实测其目录白名单并相应安排只读快照挂载 |
| [服务描述](https://github.com/chaitin/OctoBus/blob/4ad0b63ce92f569eff89fb2f35d1ee6f2620fdbc/examples/calculator-js/service.json) · [包入口](https://github.com/chaitin/OctoBus/blob/4ad0b63ce92f569eff89fb2f35d1ee6f2620fdbc/examples/calculator-js/package.json) · [示例实现](https://github.com/chaitin/OctoBus/blob/4ad0b63ce92f569eff89fb2f35d1ee6f2620fdbc/examples/calculator-js/bin/calculator.js) | 包通过 service.json 定义 proto，package.json 的 bin 提供入口，JS SDK 使用 defineService、runServiceMain 注册处理函数 | 使用一元 RPC、长驻实例和受信任的本地包；实现只读两个方法。示例中输出测试 secret、保留完整 metadata 的行为不进入业务包 |
| [CLI 实现](https://github.com/chaitin/OctoBus/blob/4ad0b63ce92f569eff89fb2f35d1ee6f2620fdbc/internal/cli/cli.go) · [上游端到端测试](https://github.com/chaitin/OctoBus/blob/4ad0b63ce92f569eff89fb2f35d1ee6f2620fdbc/tests/e2e/e2e_test.go) | `add-instance` 默认展开全部现有方法；`select-method` 接受带前导斜杠的完整方法名。capset 无 token 时不要求该类凭据 | 先建空 capset 并加 token，再用 `--no-all-methods` 绑定实例、逐个选方法。重复执行 bootstrap 时比对实际集合并收敛；只重跑 add-instance 无法证明原有多余权限已经撤掉 |
| [访问记录字段](https://github.com/chaitin/OctoBus/blob/4ad0b63ce92f569eff89fb2f35d1ee6f2620fdbc/internal/accesslog/accesslog.go) · [HTTP 记录生成](https://github.com/chaitin/OctoBus/blob/4ad0b63ce92f569eff89fb2f35d1ee6f2620fdbc/internal/protocol/accesslog.go) | access.log 记录 ts、protocol、capset、instance、method、http_status、user_agent 等。业务 metadata 和正文未进入该日志 | Guest 的 HTTP User-Agent 追加无敏感信息的随机 call ID；服务侧可另用业务请求 ID。T01 实测网关实际保存值；以 call ID 核对多轮并发调用，避免仅凭相近时间配对 |

**镜像与版本差异。** 题面给出 `ghcr.io/chaitin/agent-compose`、`ghcr.io/chaitin/agent-compose-guest` 和 `ghcr.io/chaitin/octobus`，本次核对的上游示例也使用 Docker Hub。部署优先核验题面地址、官方 release 和平台架构的匹配关系。记录 registry、tag、digest、CLI 版本、宿主架构和实测结果，分别标出研究提交与部署版本。仓库某个 main 提交本身不能证明某个镜像包含相同代码；差异影响接口时须按目标版本重新核验，再更新锁定记录。
