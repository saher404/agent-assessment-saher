# 安全运营 Agent · 基线巡检与主机应急排查

面向安全运营值班的只读 Agent 平台：一条链路做**主机基线巡检**（规则、例外、漂移），
另一条链路做**主机应急排查**（授权证据包 → 规则结论 → 手动模型研判 → 报告）。
由一个多主机控制面统一管理设备、任务、报告、审计与模型调用。

> 当前状态（2026-12-12）：控制面、mTLS 设备接入、HTTPS 控制台、Ubuntu/CentOS 基线、
> host-triage 控制面闭环和手动模型研判均已实测。告警降噪（Stage 4）按用户决定**暂停**，
> 等待人工复核真值后再开发。测试：Node **220/220**、Python **177**（3 项环境相关跳过）、
> 文档链接 **211/211**。

## 现在能做什么

| 能力 | 状态 | 说明 |
|---|---|---|
| 多主机控制面 | ✅ | 设备注册/审批/撤销、证书指纹、任务状态机、租约、幂等、RBAC、审计、限速、会话/CSRF |
| 远程访问 | ✅ | HTTP 仅回环；mTLS 8788 供 Agent；HTTPS 控制台 46443（自签 CA，来源限受控地址） |
| 基线巡检 | ✅ | 15 条规则；Ubuntu 24.04 + CentOS 7.9 真机；角色/例外（`scope.profile`）、进程路径、文件哈希漂移、审计覆盖（LOG-001） |
| 主机应急排查 | ✅ | `host-triage` 任务：案件/窗口/证据组/允许账号/运维授权；证据包 → `evaluateTriage` → 手动“模型研判” → 报告/审计 |
| 模型研判 | ✅ 手动 | DeepSeek `deepseek-flash`（OpenAI 兼容）；只对成功任务手动触发；模型不改变规则判定 |
| 告警降噪 | ⏸ 暂停 | 确定性降噪/留出评测代码保留；无人工复核真值，真实盲测暂不可行 |
| Web 控制台 | 🟡 | 设备/任务/报告/告警/审计页；筛选分页、基线明细与案件视图待补 |
| 第二 OS 应急 | 🟡 | CentOS 7.9 已跑通；Ubuntu 侧案件待接入测试机 |

## 架构

```text
浏览器 ──HTTPS 46443──┐
                      ▼
              控制面 server/standalone.mjs
              ├─ HTTP 127.0.0.1:8787（本机/反代）
              ├─ mTLS 8788（设备证书，来源限制）
              ├─ SQLite（设备/任务/审计）+ 报告渲染
              └─ 手动模型研判 ──► OpenAI 兼容 API（DeepSeek）
                      ▲
                      │ mTLS（设备证书 + host scope）
              主机 Agent（Python 3.6+，systemd 常驻）
              ├─ baseline.agent_cli：轮询认领任务
              ├─ 基线：/proc /etc systemctl journalctl，只读
              └─ 应急：journal / secure / 维护授权，按窗口与白名单出证据包
```

> 上图是**当前任务链路**。旧一代 OctoBus + agent-compose 仍在测试环境保留运行，
> 但已不承接新的 baseline/host-triage 任务，详见下节。

### 旧链路（保留，不在新任务路径）

`OctoBus` + `agent-compose` 是上一代“Gateway + Guest 工作流”执行链，目前仍保留在测试环境：

- 组件：`octobus`（只读证据网关，9000 内部端口）、`agent-compose`（旧调度 daemon，7410 本机端口）、
  Guest Node 工作流（`agent/`、`services/`）；
- 状态：调度器已清空，不再接收新的 baseline/host-triage 任务；旧报告、案件和状态卷保留；
- 关系：当前控制面任务全部走 `server/` → mTLS → `baseline.agent_cli`，**不经过** OctoBus/agent-compose；
- 退役：不删除、不扩用，迁移/退役需单独评审，记录见
  [Stage 6 切换证据](docs/evidence/stage6-switchover.md) 与 [路线图](docs/roadmap-multi-host.md)。

要点：

- **只读**：Agent 只做采集与上报，不执行处置；处置由值班确认。
- **事实与建议分离**：规则判定由代码产生；模型输出是 advisory，必须通过结构校验且不改变判定。
- **控制面不接触目标机原始日志**：只接收结构化白名单证据包（host-triage 结果上限 256KB）。
- **模型调用仅手动**：轮询/调度不会自动产生模型费用；单次 baseline advisory 约 1.6k tokens，
  单次应急研判约 1.5 万 tokens。

## 快速开始（本机）

要求：Node.js ≥ 22.13（`node:sqlite`）；本机跑测试建议 Python 3.10+。
CentOS 7.9 目标机 Agent 已兼容 Python 3.6。

```bash
# Node 回归（220）
npm test

# Python 回归（177）
python -m unittest discover -s tests

# 文档链接检查
node tools/check-doc-links.mjs
```

启动本地控制面：

```bash
export CONTROL_SECRET="$(node -e "console.log(require('crypto').randomBytes(24).toString('hex'))")"
cat > control-tokens.json <<'JSON'
[
  { "token": "operator-token-please-change", "role": "operator" },
  { "token": "viewer-token-please-change-2", "role": "viewer" }
]
JSON
export CONTROL_TOKENS_FILE="$PWD/control-tokens.json"
export CONTROL_DB="$PWD/control.db"
export CONTROL_ALERTS_DIR="$PWD/alerts-reports"
npm run start:control-plane
# 打开 http://127.0.0.1:8787，用 operator 令牌登录
```

`control-tokens.json`、`control.db`、`alerts-reports/` 与 `.env` **不要提交**。
完整参数（mTLS、HTTPS、非回环）见 [控制面部署手册](docs/deploy-control-plane.md)。

## 接入一台主机

1. 控制面签发设备证书（私钥只落在控制面受控目录，再安全分发）：
   ```bash
   node tools/issue-cert.mjs --out-dir /root/control-plane/pki --host-id <hostId>
   ```
2. 注册设备（带证书指纹）→ 控制台审批；
3. 目标机安装代码（只读），常驻运行：
   ```bash
   python3 -m baseline.agent_cli \
     --control-url https://<control-plane>:8788 \
     --host-id <hostId> \
     --key /etc/agent-assessment/<hostId>.key \
     --cert /etc/agent-assessment/<hostId>.pem \
     --ca /etc/agent-assessment/ca.pem \
     --interval 30
   ```
4. systemd 单元、权限与排障见 [目标主机 Agent 接入](docs/agent-onboarding.md)。

## 发布任务

浏览器任务页可直接发布；也可用 API：

```bash
TOKEN=<operator-token>; BASE=http://127.0.0.1:8787

# 基线巡检（可选 scope.profile 例外）
curl -s -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"workflow":"baseline","hostIds":["bj-centos79"],"policyVersion":"policy-v1"}' \
  "$BASE/api/v1/tasks"

# 主机应急排查（案件窗口、证据组、允许账号、可选运维授权）
curl -s -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"workflow":"host-triage","hostIds":["bj-centos79"],"policyVersion":"policy-v1",
       "scope":{"case_id":"IR-20261212-01","revision":1,
                "window":{"start":"2026-12-12T01:00:00Z","end":"2026-12-12T07:00:00Z"},
                "groups":["auth","activity","maintenance"],
                "allowed_accounts":["root"],
                "maintenance_authorizations":[
                  {"operator_ref":"ops","granted_from":"2026-12-12T06:00:00Z",
                   "granted_to":"2026-12-12T08:00:00Z","action_class":"ssh_login",
                   "target":"bj-centos79","ticket":"CHG-1","decision":"approved"}]}}' \
  "$BASE/api/v1/tasks"
```

成功任务可点“模型研判”（或 `POST /api/v1/tasks/{id}/review`），报告：

```bash
curl -s -H "authorization: Bearer $TOKEN" "$BASE/api/v1/tasks/<taskId>/report?format=md"
```

## 代码结构

| 路径 | 说明 |
|---|---|
| `server/` | 控制面：API、任务/设备、SQLite、mTLS/HTTPS、报告、模型研判、Web 控制台 |
| `baseline/` | 主机 Agent 与基线规则：`agent_cli.py`、`collect.py`、`rules.py`、`triage_agent.py` |
| `collector/` | 证据采集：基线快照、应急案件/证据包（Python 3.6 兼容） |
| `schemas/` | 快照、triage 计划/研判、报告等 JSON 契约 |
| `knowledge/` | 基线规则、资产策略、triage 规则与案件知识 |
| `tests/` | Node + Python 回归；`samples/triage/` 为构造样本 |
| `tools/` | 证书签发、浏览器冒烟/截图、文档链接检查、备份 |
| `agent/`、`services/` | 旧一代 OctoBus Guest 工作流与只读证据服务（保留，不在当前任务路径） |
| `alerts/` | 告警降噪（Stage 4 暂停，保留代码） |
| `agent-compose.yml`、`deploy/compose.yml` | 旧 agent-compose/OctoBus 基础设施（保留，调度已停用） |
| `docs/` | 契约、部署、验收、进度、证据归档 |

## 文档地图

| 文档 | 内容 |
|---|---|
| [路线图现状](docs/roadmap-multi-host.md)、[缺口分析](docs/roadmap-gap-analysis.md) | 阶段状态、缺口与优先级（Stage 4 已暂停） |
| [进度记录](docs/progress.md)、[证据索引](docs/evidence/index.md) | 每轮变更、命令、真机结果与证据 |
| [控制面契约](docs/control-plane.md) | API、RBAC、任务状态机、mTLS/HTTPS、模型研判 |
| [控制面部署](docs/deploy-control-plane.md) | 本地/云端部署、端口与证书 |
| [主机基线](docs/host-baseline.md) | 15 条规则、覆盖域、角色/例外 |
| [主机应急](docs/host-triage.md) | 案件、证据组、结论/处置契约、控制面接入 |
| [验收清单](docs/acceptance.md) | X01–X14 状态与证据链接 |
| [Agent 接入](docs/agent-onboarding.md) | 证书、注册、systemd、只读边界 |
| [Stage 6 切换证据](docs/evidence/stage6-switchover.md) | 旧调度停用、数据保留与当前控制面切换 |
| [运维手册](docs/operations.md) | 备份、排障、密钥与日志 |

## 安全边界

- 仅采集**已授权主机**；应急受案件窗口与证据组限制；不读取与案件无关的账户数据。
- 不自动处置、不自动结案；模型建议与人工结论、规则判定分开存放。
- 控制面与 Agent 之间用 mTLS；控制台 HTTPS 为自签 CA，来源地址需限制。
- 密钥、令牌、私钥、真实日志、未脱敏证据只在受控主机/仓库外；仓库只保留构造样本与脱敏证据。
- 仓库公开内容不包含可用口令、私钥或真实客户数据；测试环境地址与访问方式见私有交接记录。

## 已知限制与下一步

- 应急：仅有 CentOS 的 `insufficient` 真实案例；正常/可疑/证实案例与 Ubuntu 第二 OS 待补。
- 基线：启动项、登录历史域未覆盖；控制台缺规则明细/趋势视图；Debian 未实测。
- 告警降噪：暂停，等人工复核真值；真实告警样例只做过本地评估，未入库。
- 旧链路：OctoBus/agent-compose 仍保留运行，调度器为空；退役与数据归档方案待评审。
- 运维：备份需手动；容器日志未轮转；证书无自动续期/CRL。
- 控制面为单进程 SQLite，未做多实例共享会话。

具体待办与优先级见 [路线图缺口分析](docs/roadmap-gap-analysis.md)。
