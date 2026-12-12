# 当前开发交接（2026-12-12 17:20 +08）

> **下一个接手者先读本文，再读 `AGENTS.md`、`README.md`、`docs/progress.md`。**
> 可直接复制 [handoff-prompt.md](handoff-prompt.md) 作为新会话的第一条消息。
> 本文替代 `docs/development-status.md` 与 `docs/handoff-expansion.md` 的旧状态；旧文保留仅作历史。
> 当前本地 HEAD：`43643c6`（GitHub 连通性不稳定，远端可能落后，先 `git status` / `git log origin/main -2` 核对）。

## 1. 一句话状态

最终产品已按考核要求收敛为 **前端 BFF → agent-compose scheduler → Guest → OctoBus**：
两台真实主机（lab-a、北京 CentOS 7.9）的基线/应急可触发、经 OctoBus 取数、
由 Guest 模型做深度分析并出报告；旧直连 mTLS 控制面已停用并归档。

## 2. 运行中的组件

| 组件 | 位置 | 状态/端口 | 说明 |
|---|---|---|---|
| `agent-bff` | 杭州控制机 Docker | **46443** HTTPS、127.0.0.1:8790 HTTP | 前端 BFF；登录/CSRF；挂 docker.sock 调 scheduler；只读报告卷 |
| `agent-compose` | 杭州控制机 Docker | 127.0.0.1:7410 | daemon；项目 `baseline-agent`；scheduler 两个 cron |
| `octobus` | 杭州控制机 Docker | 内部 9000，**不发布** | 只读证据网关；Guest 经 `baseline-net` 调用 |
| Guest 镜像 | `baseline-guest:t09` | — | 含 Node 22、Python 3.11、`agent/`、`baseline/`、`schemas/` |
| `baseline-scanner` | Guest | scheduler enabled | cron `0 */6 * * *`（Asia/Shanghai），主机基线 |
| `host-triage` | Guest | scheduler enabled | cron `*/15 * * * *`，应急轮询；无案件不调模型 |
| `control-plane` | 杭州 Docker | **stopped / restart=no** | 旧直连控制面，仅保留代码与数据，不对外 |
| `baseline-collector.timer` | 杭州宿主机 | **disabled** | 旧资产基线采集，已停 |
| `agent-baseline-publish.timer` | 杭州宿主机 | enabled，6h | 发布 lab-a 主机基线快照 |
| `agent-bj-evidence-pull.timer` | 杭州宿主机 | enabled，15m | 经受控 SSH 拉取北京基线/案件证据 |

两台目标机：

- `lab-a`：杭州控制宿主机（Ubuntu 24.04，主机基线 15 规则）；
- `bj-centos79`：北京 CentOS 7.9（第二台真实目标机）。

> 公网地址、实例 ID、登录方式在私有运维交接中；仓库不写口令/私钥。
> 46443 的安全组来源目前应复核，建议只对考官来源开放；22 端口未新增暴露。

## 3. 架构与数据流

```text
浏览器
  └─ BFF（46443，登录/CSRF/RBAC）
       ├─ Docker Engine API → agent-compose scheduler（run/trigger）
       └─ 只读报告目录 deploy/data/**
              │
              ▼
      agent-compose daemon（项目 baseline-agent）
       ├─ baseline-scanner（Guest）── OctoBus baseline-evidence → 15 条规则 → Guest 模型 → 报告
       └─ host-triage（Guest）────── OctoBus host-evidence → 规则/调查 → Guest 模型 → 报告
                                          ▲
                    杭州→北京受控 SSH（forced command，只读 tar 导出）
                     └─ /var/lib/{baseline-collector,host-triage}
```

- BFF **不直连 Agent/OctoBus/模型**；模型调用只发生在 Guest。
- Guest 取数必须走 OctoBus capset（Connect RPC）；BFF 只读报告。
- 基线事实来源：lab-a 由宿主机 timer 采集；bj-centos79 由杭州经 SSH 拉取（北京侧
  `agent-evidence-export` 运行采集并只输出 tar）。

## 4. OctoBus 授权现状

| 层 | 事实 |
|---|---|
| service | `baseline-evidence`（GetSnapshot/GetChangeRecord）、`host-evidence`（ListCases/GetCaseEvidence） |
| instance | `lab-evidence`（allowedHosts lab-a、bj-centos79）、`lab-triage`（hostId lab-a）、`bj-triage`（hostId bj-centos79） |
| capset | `baseline-reader`（2 方法）、`triage-reader`（2 方法，绑定两个 triage 实例）、`baseline-acceptance`、`triage-acceptance`（各 1 方法） |
| 边界 | 9000 未发布；访问日志 `octobus logs` 含 capset/instance/method/status/UA；token 为长期静态值，轮换/到期未实现 |

详见 [octobus-authorization-audit.md](evidence/octobus-authorization-audit.md)。

## 5. 杭州→北京受控 SSH 通道

- 杭州私钥：`/root/.ssh/agent-evidence_ed25519`（0600，仅 root）；
- 北京：`authorized_keys` 绑定 `from="120.26.184.224",restrict,command="/usr/local/sbin/agent-evidence-export"`；
- 强制命令只接受 `baseline`、`triage`、`case <base64-json>`；`ssh ... id` 返回 exit 2；
- 杭州 pin 北京 ED25519 host key，`UserKnownHostsFile=/root/.ssh/known_hosts_bj`；
- 拉取脚本：`deploy/bj-evidence-pull.sh [baseline|triage|all]`；
- 案件发布：`deploy/bj-publish-case.sh <case.json>`（host_id 必须 bj-centos79）；
- 每 15 分钟由 `agent-bj-evidence-pull.timer` 拉取。

详见 [bj-ssh-channel.md](evidence/bj-ssh-channel.md)。

## 6. 已完成的能力（可向考官演示）

| 能力 | 证据 |
|---|---|
| agent-compose daemon + 两个 Guest + cron 触发 | `agent-compose.yml`、`scheduler ls`、[stage9-migration-and-acceptance.md](evidence/stage9-migration-and-acceptance.md) |
| OctoBus service→instance→capset→token/方法 | [octobus-authorization-audit.md](evidence/octobus-authorization-audit.md) |
| 主机基线 15 条 + 逐条观测/期望/证据/修复/验证 | [stage9-baseline-deep-analysis.md](evidence/stage9-baseline-deep-analysis.md) |
| Guest 模型深度分析（P0/P1/P2、整改阶段、残余风险、兜底） | 同上；lab-a response `ddae37d9…`，bj action 6 条 |
| 真实应急案件（含调查循环与模型） | `IR-20261212-BJ1/BJ2`、`docs/evidence/*` |
| BFF 登录、触发、报告筛选/下载、案件 confirm/reopen | [stage8-bff-cutover.md](evidence/stage8-bff-cutover.md)、[stage9-migration-and-acceptance.md](evidence/stage9-migration-and-acceptance.md) |
| 杭州→北京 SSH 证据通道 | [bj-ssh-channel.md](evidence/bj-ssh-channel.md) |
| 旧直连控制面/Python Agent 归档 | `archive/legacy-control-plane/README.md`、tag `legacy-control-plane-retired-20261212` |
| 告警降噪（Stage 4） | **暂停**；用户无人工真值；代码/构造样本保留 |

## 7. 常用操作

```bash
# 服务状态
docker ps --format '{{.Names}}\t{{.Status}}\t{{.Ports}}'
docker exec agent-compose agent-compose status --json
docker exec -w /data/work agent-compose agent-compose ls
docker exec -w /data/work agent-compose agent-compose scheduler ls --json
docker exec octobus octobus status

# 触发基线（host_id 可选 lab-a / bj-centos79）
docker exec -w /data/work agent-compose agent-compose scheduler run baseline-scanner --json \
  --payload '{"host_id":"bj-centos79"}'
# 触发应急轮询
docker exec -w /data/work agent-compose agent-compose scheduler run host-triage --json \
  --payload '{"host_id":"bj-centos79"}'

# 发布北京案件 / 拉取证据
bash deploy/bj-publish-case.sh /tmp/case.json
bash deploy/bj-evidence-pull.sh all

# lab-a 主机快照
python3 -m collector.publish_host_baseline --root /var/lib/baseline-collector --host-id lab-a

# 报告
ls -lt deploy/data/baseline-agent/reports | head
ls -lt deploy/data/baseline-triage/reports | head
```

BFF 重新部署命令见 [deploy-bff.md](deploy-bff.md)（镜像 `baseline-guest:t09`，挂 docker.sock）。

## 8. 测试与验证

```bash
npm test                                  # Node 225/225（最后全量 2026-12-12）
python -m unittest discover -s tests      # Python 178（3 项环境跳过）
node tools/check-doc-links.mjs            # 文档链接
node tools/build-project.mjs --check      # agent-compose.yml 与调度源码一致
```

浏览器验收：`tools/bff-browser-check.mjs`（headless Edge，登录/触发/筛选/下载/查看报告，
截图在 `docs/evidence/ui/bff-*.png`）。人工点选仍建议交接后复核一次。

## 9. 已知缺口与风险

1. **BFF 报告仍是原始 Markdown `<pre>`**，表格/折叠/复制体验一般；需要前端渲染。
2. **BFF 挂载 docker.sock**，属管理员组件；生产应改为受限 daemon API/本地代理。
3. **Ubuntu 目标机未接**；两台真机为 Ubuntu 控制机 + CentOS 目标机。
4. **FILE-002 仍 unknown**（未生成关键文件哈希参考基线），两台主机都如此。
5. **模型成本**：基线每次约 20 秒、数千 tokens；两台主机 cron 6h 跑，需关注额度。
6. **OctoBus token 长期静态**，无轮换/到期；审计导出未做。
7. **SSH 通道依赖杭州 EIP** 与专用 key；EIP 变更/密钥轮换需同步 `from=`。
8. **监控/备份/日志轮转/证书续期**未做；BFF 容器日志无上限。
9. **Stage 4 告警降噪暂停**；没有人工复核真值。
10. **GitHub 推送偶发 Connection reset**；交接时先核对远端与本地 HEAD。

## 10. 建议下一步（按优先级）

| 优先级 | 任务 | 验收 |
|---|---|---|
| P0 | 接入一台 Ubuntu 目标机（service allowedHosts/新 triage instance、SSH 或发布器、双规则报告） | Ubuntu 基线 + 应急报告均成功，OctoBus 审计可见 |
| P0 | BFF 报告 HTML 渲染（表格/逐条卡片/下载保留） | 浏览器点选可读，表格不散 |
| P1 | 基线 FILE-002 参考哈希生成与复测流程 | unknown→pass/fail，有证据 |
| P1 | OctoBus token 轮换/到期与审计导出 | 新 token 生效，旧 token 失效，可导出日志 |
| P1 | 备份/日志轮转/证书续期 + SSH/模型告警 | timer 成功、日志有上限、失败有通知 |
| P2 | BFF 依赖去 docker.sock（受限 daemon API） | 无需 socket 可触发 scheduler |
| P2 | 正常/可疑/证实真实案例与 Ubuntu 第二 OS | 结论分布覆盖四类 |
| ⏸ | 告警降噪真实盲测 | 等人工真值后再启动 |

## 11. 接手约束（务必遵守）

- 不要停 `agent-compose` / `octobus` / `agent-bff`；不要删除 `deploy/data` 旧报告与 Guest 状态库。
- 不要轮换 token/证书/SSH key，不要改安全组，除非用户明确批准。
- 不要把真实日志、私钥、token、模型密钥写入仓库或提交。
- 修改 Guest 代码后：`node tools/build-project.mjs` → `docker build -t baseline-guest:t09` →
  `agent-compose up` → 触发一次真实任务验证。
- 每次交付同步更新 `docs/progress.md`、相关 evidence 与验收项，并跑全量测试。
- 旧直连控制面代码仅作参考；不要重新把 BFF 接到 mTLS Agent 或服务器直连模型。

## 12. 关键文件索引

| 文件 | 作用 |
|---|---|
| `agent/scheduler.js`、`agent/triage/scheduler.js` | 可编辑的 scheduler 源码（含 cron/host_id/instance 逻辑） |
| `agent-compose.yml` | 由 `tools/build-project.mjs` 生成，勿手改 |
| `agent/host-baseline/main.mjs` | 主机基线 Guest：OctoBus→Python 规则→模型→报告 |
| `agent/host-baseline/prompts/analysis.md` | 基线深度分析提示词 |
| `baseline/rule_meta.py` | 15 条规则的期望/修复/验证元数据 |
| `schemas/host-baseline-analysis.schema.json` | 模型深度分析契约 |
| `deploy/bj-evidence-export.sh` | 北京 forced-command 导出器 |
| `deploy/bj-evidence-pull.sh`、`bj-publish-case.sh` | 杭州拉取/发布案件 |
| `server/bff-*`、`server/scheduler-client.mjs`、`server/report-store.mjs` | BFF 与调度/报告读取 |
| `archive/legacy-control-plane/` | 旧链路归档与回退说明 |
| `docs/evidence/` | 全部真机证据与截图 |
