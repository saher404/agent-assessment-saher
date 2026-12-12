# 安全运营 Agent · 基线巡检与主机应急排查

基于 **agent-compose + OctoBus** 的安全运营 Agent：Guest 工作流通过 OctoBus 只读 RPC 取数，
在 agent-compose scheduler 中完成基线巡检/主机应急，模型由 Guest 侧模型服务参与；
另加一个**前端页面**负责任务触发、运行查看、报告展示与人工确认。

> 当前状态（2026-12-12）：agent-compose daemon、OctoBus、两个 Guest 工作流（baseline-scanner / host-triage）
> 与前端 BFF 已在云上联调；直连 Agent 的旧控制面路径已停用并归档。主机基线 15 条规则已迁入 Guest，
> 报告含逐条观测/期望/证据/修复/验证与 Guest 模型深度分析；baseline 6 小时 / triage 15 分钟定时触发已恢复；
> 杭州→北京受控 SSH 证据通道已启用；BFF 浏览器点选验收通过。测试：Node **225/225**、Python **178**。
> 告警降噪（Stage 4）按用户决定**暂停**。

## 架构

```text
浏览器
  └─ 前端 BFF（HTTPS 46443，登录/RBAC/CSRF）
       ├─ 触发/查询 agent-compose scheduler（daemon）
       └─ 只读展示 Guest 报告（deploy/data）
  └─ 杭州定时经受控 SSH 拉取北京证据（forced command，只读导出）
  └─ 本机发布基线事实 / 应急案件（只写 OctoBus 证据卷）
             │
             ▼
      agent-compose daemon
       ├─ baseline-scanner（Guest，baseline-guest:t09）
       └─ host-triage（Guest，baseline-guest:t09）
             ├─ OctoBus RPC（service → instance → capset）只读取证
             ├─ Guest 模型服务（研判/规划，密钥在部署侧）
             └─ 报告写入持久卷
```

边界：

- **BFF 不直连 Agent、不直连 OctoBus 后端、不直接调用模型**；只调用 scheduler 与读取报告。
- Guest 的取数必须经 OctoBus 能力（gRPC/Connect RPC），不允许绕过网关直接访问后端。
- 模型只在 Guest 工作流内、按任务预算调用；轮询无案件时不调模型。
- 控制面对外必须登录；当前 BFF 使用操作员令牌换会话，并校验 CSRF。

## 现在能做什么

| 能力 | 状态 | 说明 |
|---|---|---|
| agent-compose 执行面 | ✅ | daemon v2607.10.0；项目 `baseline-agent`；两个 Guest Agent、scheduler 启用；手动触发与报告留存 |
| OctoBus 取数 | ✅ | 只读证据服务、capset 授权、Guest 侧 RPC 调用与审计；不向公网发布 |
| 基线巡检 | ✅ | Guest `baseline-scanner`：15 条规则 + 逐条观测/期望/证据/修复/验证；Guest 模型输出优先级处置、分阶段整改与残余风险；lab-a + 北京 CentOS 7.9 双机验证 |
| 主机应急 | ✅ | Guest `host-triage`：案件/证据组/登录会话/授权还原，规则结论 + 模型研判 + 报告；支持 confirm/reopen；已在 lab-a 与 bj-centos79 两台真实主机验证 |
| 前端页面 | ✅ | 登录、运行列表、目标主机选择、触发基线/应急、报告搜索/下载/查看、案件确认/重开、项目与 Agent 状态 |
| 告警降噪 | ⏸ 暂停 | 确定性降噪/留出评测代码保留；无人工复核真值，真实盲测暂不可行 |
| 旧直连控制面 | 已退出产品路径 | mTLS Agent 认领/上报、服务器直连模型仅保留代码参考；容器已停用 |

## 快速开始

### 1. 基础设施

需要已部署并运行的 **agent-compose daemon** 与 **OctoBus**（部署步骤见
[上游固定版本与集成](docs/upstream.md)、[控制面部署](docs/deploy-control-plane.md) 中与旧链路相关的部分）。
确认：

```bash
docker exec agent-compose agent-compose status --json
docker exec -w /data/work agent-compose agent-compose ls
# 预期看到 baseline-scanner / host-triage；scheduler ls 应有两个 cron 触发器
```

### 2. 启动前端 BFF

BFF 是只读展示 + scheduler 调用层，建议以独立容器运行（管理员权限，挂载 docker.sock）：

```bash
docker run -d --name agent-bff --restart always \
  -p 127.0.0.1:8790:8790 -p 46443:46443 \
  -v /root/agent-assessment:/app:ro \
  -v /root/agent-assessment/deploy/data:/data-reports:ro \
  -v /root/control-plane/tokens.json:/run/secrets/tokens.json:ro \
  -v /root/control-plane/pki:/pki:ro \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -w /app \
  -e BFF_TOKENS_FILE=/run/secrets/tokens.json \
  -e BFF_DATA_DIR=/data-reports \
  -e BFF_PORT=8790 -e BFF_HOST=0.0.0.0 \
  -e BFF_HTTPS_PORT=46443 -e BFF_HTTPS_HOST=0.0.0.0 \
  -e BFF_HTTPS_KEY=/pki/server/server.key -e BFF_HTTPS_CERT=/pki/server/server.pem \
  -e BFF_SCHEDULER_TRANSPORT=docker \
  --entrypoint node baseline-guest:t09 server/bff-standalone.mjs
```

浏览器打开 `https://<host>:46443`，用 operator 令牌登录；页面可选 `lab-a` / `bj-centos79` 目标主机。
部署细节与安全组要求见 [前端 BFF 部署](docs/deploy-bff.md)。

### 3. 手动触发（不经过 BFF 也可）

```bash
# 基线巡检
docker exec -w /data/work agent-compose \
  agent-compose scheduler run baseline-scanner --json --payload '{}'

# 应急轮询（无案件时空闲、不调模型）
docker exec -w /data/work agent-compose \
  agent-compose scheduler run host-triage --json --payload '{}'

# 单案件 / 人工确认 / 重开
docker exec -w /data/work agent-compose agent-compose scheduler run host-triage --json \
  --payload '{"case_id":"IR-...","action":"confirm","operator":"oncall-a","reason":"授权核对完成","revision":1}'
```

报告目录：`deploy/data/baseline-agent/reports/`、`deploy/data/baseline-triage/reports/`。

主机基线事实发布（宿主机 systemd，6 小时）与应急案件发布：

```bash
python3 -m collector.publish_host_baseline --root /var/lib/baseline-collector --host-id lab-a
python3 -m collector.triage_case --collect --case-file /tmp/case.json \
  --root /var/lib/host-triage --schemas schemas --allowed-hosts knowledge/triage-hosts.yml
```

启用的 timer：`agent-baseline-publish.timer`；旧 `baseline-collector.timer` 已停用。

## 测试

```bash
npm test                       # Node 225（含 BFF/调度客户端）
python -m unittest discover -s tests   # Python 177
node tools/check-doc-links.mjs         # 文档链接
```

## 代码结构

| 路径 | 说明 |
|---|---|
| `server/bff-api.mjs`、`server/bff-standalone.mjs` | 前端 BFF：登录/会话/CSRF、触发 scheduler、报告查看、案件动作 |
| `server/scheduler-client.mjs` | 只读调用 agent-compose scheduler（CLI 或 Docker Engine API） |
| `server/report-store.mjs` | Guest 报告列表/读取（目录固定、文件名白名单） |
| `server/web/bff.*` | 前端页面 |
| `agent/scheduler.js`、`agent/triage/scheduler.js` | 生成 `agent-compose.yml` 的调度源码 |
| `agent/main.mjs`、`agent/triage/main.mjs` | Guest 工作流：取数、规则、模型、报告 |
| `services/baseline-evidence/`、`services/host-evidence/` | OctoBus 只读证据服务（proto + 逻辑 + 入口） |
| `knowledge/`、`schemas/` | 规则/资产策略/案件知识与 JSON 契约 |
| `deploy/` | compose、Guest 镜像、bootstrap、数据卷 |
| `collector/`、`baseline/` | 证据发布与 Guest 内规则；`baseline/agent*` 等 Agent 入口已归档 |
| `archive/legacy-control-plane/` | 旧直连控制面/mTLS/Python Agent 归档说明（标签 `legacy-control-plane-retired-20261212`） |
| `alerts/` | 告警降噪（Stage 4 暂停，保留代码） |

## 文档地图

| 文档 | 内容 |
|---|---|
| **[当前开发交接](docs/handoff-current.md)** | **先读：部署现状、已完成/待办、操作命令与接手约束** |
| [前端 BFF 部署](docs/deploy-bff.md) | BFF 容器、环境变量、端口与安全边界 |
| [控制面/旧链路部署](docs/deploy-control-plane.md) | agent-compose、OctoBus、证书与历史部署 |
| [上游与集成](docs/upstream.md) | agent-compose/OctoBus 版本、capset 与 RPC |
| [主机应急](docs/host-triage.md) | 案件、证据组、结论/处置契约 |
| [基线契约](docs/contracts.md) | 资产基线、报告与状态机 |
| [验收清单](docs/acceptance.md) | 验收项与证据 |
| [BFF 切换](docs/evidence/stage8-bff-cutover.md)、[迁移与验收](docs/evidence/stage9-migration-and-acceptance.md) | 46443 登录、触发、报告下载/筛选、案件动作与截图 |
| [OctoBus 授权审计](docs/evidence/octobus-authorization-audit.md) | service→instance→capset→token 与方法绑定、访问日志 |
| [杭州→北京 SSH 通道](docs/evidence/bj-ssh-channel.md) | 专用密钥、forced command、拉取 timer 与安全边界 |
| [旧链路归档](archive/legacy-control-plane/README.md) | 退出产品路径的组件与回退点 |
| [进度记录](docs/progress.md)、[证据索引](docs/evidence/index.md) | 每轮变更与真机结果 |
| [路线图缺口](docs/roadmap-gap-analysis.md) | 当前缺口与优先级（Stage 4 暂停） |

## 安全边界

- 仅采集已授权资产/主机；应急受案件窗口与证据组限制。
- Guest 只经 OctoBus 取数；BFF 不接触原始证据，只读报告。
- BFF 持有 docker.sock 仅为调用 scheduler，属管理员组件；生产应限制来源地址/网络。
- 模型建议不改变规则判定；处置需值班确认（confirm/reopen）。
- 密钥、令牌、私钥、真实日志、未脱敏证据留在仓库外；README 不写口令/私钥。
- 测试环境访问仅对考官来源开放；控制台必须登录。

## 已知限制与下一步

- 前端：报告仍是原始 Markdown（未做 HTML 表格渲染）、运行日志详情/操作审计展示待补；搜索与下载已支持。
- 应急：真实正常/可疑/证实案例不足；第二 OS 案件待补；人工动作以 Guest SQLite 状态为准。
- 基线/应急：已接 lab-a 与北京 CentOS 7.9 两台真实主机；Ubuntu 目标机尚未接入。
- 北京机证据经杭州→北京受控 SSH 通道每 15 分钟拉取；密钥轮换/失败告警待补。
- 基线 FILE-002 两台主机均为 unknown（尚无关键文件哈希参考基线）。
- OctoBus：token 仍为长期静态值，缺轮换/过期与审计导出；已核对方法与实例最小权限。
- 运维：容器日志未轮转、备份需手动、证书无自动续期/CRL。
- 告警降噪：暂停，等人工复核真值。
