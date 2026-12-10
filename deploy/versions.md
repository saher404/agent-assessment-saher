# 固定版本与运行环境实测记录

本文件只记录实测值；未实测项单列在“待验”表中，不以计划值代替。

## 1. 已实测（2026-12-08/09，上海时间）

| 项目 | 实测值 | 命令/来源 |
|---|---|---|
| 开发实例 | `i-bp1dx00nhy56mp5aofqf`（`launch-advisor-20261208`），`ecs.e-c1m2.xlarge`，`cn-hangzhou`，状态 `Running` | `workbench list ecs -r cn-hangzhou`，退出码 0 |
| 实例网络 | 私网 `172.16.174.131`，公网 `120.26.184.224` | 同上 |
| 操作系统 | Ubuntu 24.04.5 LTS，内核 `6.8.0-151-generic`，架构 `Linux x86_64` | `cat /etc/os-release`、`uname -sm` |
| 规格 | 4 vCPU；MemTotal 7.4 GiB；根分区 40G，可用 36G | `nproc`、`/proc/meminfo`、`df -hP /` |
| 预装工具 | `git`、`python3`、`curl`、`apt-get` | `command -v` |
| Docker | client `29.10.1` / server `29.10.1`；storage `overlayfs`；root `/var/lib/docker` | `docker version --format ...`、`docker info` |
| Docker Compose | v5.8.1（compose 插件） | `docker compose version` |
| Docker 安装源 | `mirrors.aliyun.com/docker-ce/linux/ubuntu noble stable`，官方 GPG | `/etc/apt/sources.list.d/docker.list` |
| apt 源 | `mirrors.cloud.aliyuncs.com` | `grep` `/etc/apt/sources.list*` |
| 本机 Workbench CLI | v1.0.6，commit `a1c3d17`，ZIP SHA-256 `95b356629ed071fa6c5887d3136f9d86d55dec3202b97b6b268c0b59f0cd4588` | `workbench version`；详见 `docs/aliyun-workbench.md` |
| 本机 Node / npm | v22.23.2 / 9.1.1；`node:sqlite` 可加载（带 ExperimentalWarning） | `node -v`、`npm -v`、`node -e` |
| 本机 Python | 3.14.7（`python`）；`python3` 别名指向 3.7，不使用 | `py -0p` |

## 2. 镜像引用（题面地址 ghcr.io）

2026-12-09 00:38 用 `docker buildx imagetools inspect` 核对，三个地址均存在并返回 OCI image index：

| 镜像 | index digest（tag `latest`） | 架构 | amd64 平台 digest | amd64 体积 |
|---|---|---|---|---|
| `ghcr.io/chaitin/octobus` | `sha256:377409360a3d54f8e058340a7fb4874a994f18d11d35ba8f7cae0bec23a724a6` | amd64、arm64 | `sha256:c0f7593eab7cff7e16a2b6c7521c45f6da453c40e364f89086bfe4a9e2a9b78f` | 163.0 MiB |
| `ghcr.io/chaitin/agent-compose` | `sha256:3117226250256b03d25815bd1bb584ade5ac225b83f55d527be122b8b75a61e8` | amd64（另有 attestation） | `sha256:fa7b6a71d5ee5ff9b9bb8dd66b4b16837dabbea06e612e8bba34a2cd2e16ede2` | 201.7 MiB |
| `ghcr.io/chaitin/agent-compose-guest` | `sha256:a99584629d9fe8c677683cdb6be88578b556a6e04e50abc5f1039424fdbefe73` | amd64（另有 attestation） | `sha256:5ff85d8da1021a2efa60871e6d87e7726ae88f505e841cbef6b2f79b445a777c` | 1758.2 MiB |

三个 amd64 镜像合计约 2.1 GiB。`latest` 不是可复现引用：部署时改用 `@sha256:` 形式（见 `deploy/README.md`）。

**镜像搬运实测（2026-12-09 01:20–01:35）**

| 方式 | 结果 |
|---|---|
| 直连 `ghcr.io`（单连接） | blob 307 跳 `pkg-containers.githubusercontent.com`，实测 24–54 KB/s；按 2.1 GiB 估算约 12 小时 |
| 直连 + `max-concurrent-downloads=16` | 聚合速率约 200 KB/s 量级，downloads 落在 `/var/lib/containerd`（不是 `/var/lib/docker`） |
| `ghcr.dockerproxy.net` | index digest 与官方一致，但 blob 传输被对端重置（`172.245.43.104:443` reset） |
| `docker.1ms.run` | 返回的 digest 与官方不一致（`84a3db3b…`），不采用 |
| `docker.xuanyuan.me` | digest 为空，不可用 |
| `ghcr.nju.edu.cn` | `502` |
| 本机工作站直连同一 CDN | 477 KB/s，约为实例的 9 倍 |

**拉取故障与恢复（实际发生，2026-12-09 01:38–01:57）**

- 现象：`docker pull` 进程存在、`/var/lib/containerd` 停止增长、60 秒增量 0 字节；`journalctl -u docker` 只有 `failed to cleanup "extract-…" … does not exist`，无网络错误。
- 诱因：多次 `pkill -f 'docker pull'` 中断拉取后，dockerd 侧留下僵死连接与未清理的 extract 快照。
- 恢复：`systemctl restart docker` 后重新拉取，速率恢复为 153 KiB/s（60 秒 9 MiB）。
- 结论：中断拉取会留下脏状态，恢复手段是重启 dockerd；生产拉取不要用 `pkill` 中断。

## 3. 出站可达性实测

| 目标 | 时间 | 结果 |
|---|---|---|
| `https://mirrors.aliyun.com` | 00:11 | 301，可用 |
| `https://mirrors.aliyun.com/docker-ce/linux/ubuntu/gpg` | 00:17 | 200，可下载 |
| `https://download.docker.com` | 00:11 / 00:15 | 根路径 200，但 GPG 文件 `curl -fsSL` 被重置（`curl: (35)`） |
| `https://ghcr.io/v2/` | 00:38 | 401（正常，需鉴权） |
| `https://registry-1.docker.io/v2/` | 00:38 | 连接失败（000） |
| `https://auth.docker.io/v2/` | 00:38 | 连接失败（000） |

结论：Docker Hub 直连不可用；镜像统一走 ghcr.io，Docker 安装走阿里云 docker-ce 镜像源。

## 4. 工作树与 compose 校验（已实测）

| 项目 | 结果 |
|---|---|
| 工作树 | `workbench upload` 上传 `agent-assessment.tgz`（102.5 KiB，含 `.git`）到 `/root/agent-assessment`，解压后 `git status --short --branch` 为 `## main`，`git log` 首条 `ed08610`——干净 |
| `docker compose config` | `docker compose --env-file .env -f deploy/compose.yml config` 退出码 **0**，无 error/warn |
| 归一化结果 | `restart: always` 出现 2 次；`published:` 仅 1 处（`127.0.0.1:7410`）；octobus 段无 ports/published |
| 网络 | `baseline-infra_baseline-net`（bridge）+ `baseline-infra_default` |
| 卷 | `octobus-data`；证据目录只读挂到 `/srv/evidence` |

## 5. 两个常驻服务实测（A01）

2026-12-09 09:40–09:47 在 `/root/agent-assessment` 执行（`.env` 中镜像引用已改为 `@sha256:` 固定形式）：

| 检查 | 结果 |
|---|---|
| `docker compose --env-file .env -f deploy/compose.yml up -d` | 退出码 0；创建 `baseline-infra_baseline-net`、`baseline-infra_default`、卷 `baseline-infra_octobus-data` |
| `compose ps` | `agent-compose` Up、`octobus` Up |
| `docker inspect .HostConfig.RestartPolicy.Name` | 两者均 `always` |
| 宿主端口 | `octobus` 仅容器内 `9000/tcp`（**无宿主发布**）；`agent-compose` `127.0.0.1:7410->7410/tcp` |
| `ss -lntp` | `0.0.0.0:22`（sshd）、`127.0.0.1:7410`（docker-proxy）、systemd-resolved |
| 控制面鉴权 | 无令牌 `/healthz` → **401**；带令牌 → 404（已过鉴权层，路径不存在） |
| OctoBus | `docker exec octobus octobus status` → `{"services":0,"status":"ok"}`；启动日志 `daemon_listening addr=0.0.0.0:9000 data_dir=/var/lib/octobus`，`startup_inventory capsets=0 instances=0` |
| agent-compose CLI | 容器内 `/usr/local/bin/agent-compose`，`version` → `v2607.10.0`；`project ls` 空表；`scheduler ls` 提示缺 `/data/work/agent-compose.yml`（T01 落地） |
| 镜像本地状态 | 三个镜像均已拉到且 digest 与官方索引一致；解压后占用 octobus 835MB、agent-compose 778MB、guest 6.08GB；containerd 合计 7.2GB；根分区 11G/40G（28%） |
| 镜像 tag | 按 digest 拉取，故本地 tag 为 `<none>`；compose 直接用 `@sha256:` 引用，不依赖 tag |
| `.env` 权限 | `600 root:root` |
| 挂载来源 | agent-compose：`deploy/data -> /data`（含 `data.db`）、`/var/run/docker.sock`、`/etc/localtime:ro`；octobus：`deploy/evidence -> /srv/evidence`（只读）、命名卷 `baseline-infra_octobus-data -> /var/lib/octobus`。相对路径以 `deploy/` 为基准 |
| 镜像构建时间（label/inspect） | octobus `2026-07-24T08:51:44Z`、agent-compose `2026-07-17T13:34:51Z`、guest `2026-07-16T14:31:27Z`；agent-compose release `v2607.10.0`（revision `e14c4dbd5e3b0dec6178073902d67d2765390427`） |

## 7. 模型桥接配置（DeepSeek，2026-12-09 10:00 起）

| 变量 | 值 | 位置与说明 |
|---|---|---|
| `LLM_API_ENDPOINT` | `https://api.deepseek.com` | daemon 环境 |
| `LLM_API_PROTOCOL` | `chat_completions` | daemon→DeepSeek 的上游协议 |
| `LLM_MODEL` | `deepseek-flash` | 账号可用：`deepseek-flash`、`deepseek-v4-pro`；`deepseek-chat` 会被路由到 flash |
| `LLM_MAX_OUTPUT_TOKENS` | `65536` | 兼容网关防截断 |
| `LLM_API_KEY` | 35 字符，`600` 权限的 `.env` | 只在 daemon 环境；沙箱内不可见 |

实测：

- `GET /v1/models` → 200，返回 `deepseek-flash,deepseek-v4-pro`；`POST /v1/chat/completions` → 200（回复 `ok`）。
- 结构化输出对比（JSON 模式、temperature 0）：`deepseek-flash` 2.36s / 306 tokens，`deepseek-v4-pro` 15.07s / 1385 tokens，两者输出均为合法 JSON；据此选 flash。
- 沙箱内 `OPENAI_API_KEY` 与 `AGENT_COMPOSE_SANDBOX_TOKEN` 相同（71 字符），**不等于** daemon 的 DeepSeek 密钥（35 字符）——模型密钥没有下发到 Guest。
- 沙箱 facade 的 wire API 绑定在 token 上：`/chat/completions` 得 403 `llm facade token wire api mismatch`，`/responses` 成功。Guest 程序按两种 wire 顺序探测并记录实际通道。

## 8. OctoBus 证据服务（T03，2026-12-09 16:05）

| 项 | 实测值 |
|---|---|
| 服务包 | `services/baseline-evidence`，依赖 `@chaitin-ai/octobus-sdk@0.6.1`（package-lock 固定） |
| 服务 ID / 实例 | `baseline-evidence` / `lab-evidence`，`status=running` |
| 实例配置 | `{"allowedHosts":["lab-a"],"evidenceRoot":"/srv/evidence","maxEvidenceBytes":1048576}` |
| 证据来源 | 宿主机 `/var/lib/baseline-collector` 只读挂到容器 `/srv/evidence` |
| descriptor | `sha256:aaa01416d53c42c02c7dc02f7f74bd3204ee7e75ca3b032e834e0ad8d838b4e5`，version `aaa01416d53c` |
| 方法集合 | 恰好 `baseline.v1.EvidenceService/GetSnapshot`、`/GetChangeRecord`（connect/grpc/mcp 各两条） |
| capset | 生产 `baseline-reader`（1 个 token，值不记录）；验收 `baseline-acceptance`（仅 GetSnapshot） |
| 容器内运行时 | node `v22.22.1`（OctoBus 镜像自带） |
| Guest 运行时 | 派生镜像 node `v22.23.1`；`require('node:sqlite')` 实测可用（`sqlite_ok function 1`） |
| 服务包大小 | 打包 tgz 约 7.2 MiB（含 node_modules，离线可导入） |

幂等：`deploy/bootstrap-octobus.sh` 连续两次退出码均为 0，`service/instance/capset` 计数保持 1/1/1，不重复下发 token。

## 9. 工作流运行（T06/T07，2026-12-09 17:30）

| 项 | 实测值 |
|---|---|
| Guest 镜像 | `baseline-guest:t07`（官方 guest digest + `agent/`、`knowledge/`、`schemas/`、`node_modules/yaml`） |
| 状态卷 | 宿主 `deploy/data/baseline-agent` ↔ sandbox `/var/lib/baseline-agent`（`scheduler.exec` 的 `volumes`，源路径必须是 daemon 容器内可见路径） |
| 状态库 | `state.db`（SQLite，含 attempts/observations/findings/watermarks/rpc_calls/model_calls） |
| 报告 | `reports/<app_run_id>.{json,md}`；关闭批样本见 `docs/evidence/t07-close-report.*` |
| 凭据下发 | 调度运行时无 `process.env`；capset token 由 `scheduler.state` 播种一次，随后经 `sandboxEnv` 以 secret 传入 Guest，不进入生成的项目文件 |
| 审计关联 | access.log `user_agent = baseline-agent/0.2.0 <app_run_id> <call_id>` |
| 回放时钟 | 指定 `snapshot_id` 时判定用 `captured_at`，落库时间戳用真实时钟 |

## 10. 应急只读服务（IR-T2，2026-12-09 18:55）

| 项 | 实测值 |
|---|---|
| 服务 | `host-evidence`：`triage.v1.TriageService/ListCases`、`GetCaseEvidence` |
| 实例 | `lab-triage`（`triageRoot=/srv/triage`，`hostId=lab-a`，`maxEvidenceBytes=1048576`，`maxPageSize=100`） |
| capset | `triage-reader`（2 方法，token 存 `.env:TRIAGE_CAPSET_TOKEN`）；`triage-acceptance`（仅 `GetCaseEvidence`，token 存 `.env:TRIAGE_ACCEPTANCE_TOKEN`） |
| 只读挂载 | 宿主 `/var/lib/host-triage` → OctoBus `/srv/triage:ro` |
| bootstrap | `deploy/bootstrap-host-triage.sh`（幂等；先建空 capset → token → 绑定 → 显式选方法，并复查基线 catalog） |
| 探针 | `deploy/probe-triage.mjs`（Guest 容器内执行；结果见 `docs/evidence/ir-t2-triage-service.md`） |

## 11. 双工作流（IR-T4，2026-12-10 00:15）

| 项 | 实测值 |
|---|---|
| 镜像 | `baseline-guest:t08`（新增 `agent/triage/`、两份 prompt、`triage-*` schema） |
| 项目文件 | `agent-compose.yml` 由 `tools/build-project.mjs` 生成，含 `baseline-scanner` 与 `host-triage` |
| 调度 | `baseline-scan` / `host-triage-poll` 均为 `*/15 * * * *`（Asia/Shanghai） |
| 实例/capset | `lab-triage` / `triage-reader`（2 方法）、`triage-acceptance`（1 方法） |
| 凭据 | `TRIAGE_CAPSET_TOKEN` 仅注入 agent-compose 环境；scheduler.state 播种一次后经 `sandboxEnv` 下发 |
| 状态卷 | 宿主 `deploy/data/baseline-triage` ↔ sandbox `/var/lib/triage-agent` |
| 报告 | `reports/<report_id>.{json,md}`；样例见 `docs/evidence/host-triage-report.*` |
| 审计 | access.log `user_agent = triage-agent/0.1.0 <app_run_id> <call_id>` |

## 12. 待验（尚无实测依据）

| 项目 | 依据 | 当前状态 |
|---|---|---|
| SSH 安全组规则与考官入口 | T00 / T10 | Workbench CLI 不管理安全组，未读到规则；宿主 `sshd` 监听 `0.0.0.0:22`，需按约定来源收紧 |

## 13. 两段式模型研判与知识沉淀（post T10，2026-12-10）

| 项 | 实测值 |
|---|---|
| 镜像 | `baseline-guest:t08` 重新构建（包含 M01 研判代码、四份提示词、`agent/migrations/002.sql`） |
| 模型调用 | 基线每轮 2 次（规划 + 研判）；应急每案最多 3 次（最多 2 次补证 + 研判）；空队列不调用 |
| 研判契约 | `schemas/baseline-analysis.schema.json`、`schemas/triage-analysis.schema.json` |
| 报告字段 | 基线/应急报告新增 `model_analysis`、`analysis_error`；应急研判含 `proposed_verdict`、`verdict_alignment` |
| 云端基线 | 真实运行 `model_analysis.ok=true`；规则 verdict 与发现生命周期不变 |
| 云端应急 | `IR-LIVE-20261209-01` rev6：`verdict=insufficient`、`analysis_error=null`、`proposed_verdict=insufficient`、`agrees=true` |
| 测试 | Node **119/119**、Python **38/38**；`build-project --check` 通过 |
| 提交 | `4b30fd1`（知识沉淀）、`9164b1d`（提示词）、`296f41f`（两段式研判） |

未改变基础设施、capset、卷与 cron；`verify.sh` 的边界结论仍适用于本版本。
