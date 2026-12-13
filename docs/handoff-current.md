# 当前开发交接（2026-12-13，北京时间）

> **下一个接手者先读本文，再读 `AGENTS.md`、`README.md`、`docs/progress.md`。**
> 可直接复制 [handoff-prompt.md](handoff-prompt.md) 作为新会话的第一条消息。
> 本文替代 `docs/development-status.md` 与 `docs/handoff-expansion.md` 的旧状态；旧文保留仅作历史。
> 此轮本地与杭州机以 `6a5409b` 为基线。X22–X24 包含工作树修改和新增文件，接手时同时核对 `git status`、`git log --oneline -8` 和未跟踪文件，保留已有改动。

## 1. 一句话状态

最终产品已按考核要求收敛为 **浏览器 → 前端 BFF → agent-compose scheduler → Guest → OctoBus**：
两台真实主机（lab-a、北京 CentOS 7.9）的基线/应急可触发、经 OctoBus 取数、
由 Guest 模型做深度分析并出报告；旧直连 mTLS 控制面已停用并归档。

**本轮变化**　[X24 应急证据链](evidence/triage-depth.md) 已上线。可按 `488169887ee5`、`f5e9d578118c` 核对来源分组、会话归属、时间线和授权缺口。规则版本为 `triage-rules-v2`，没有新增采集权限。

[X23 独立应急调查](evidence/independent-triage.md)已上线。每次手动排查采集最近 24 小时的授权日志并生成独立报告。仅基线巡检定时运行。[X19 中文控制台](evidence/bff-console-zh.md)与 [X20 基线运行关联](evidence/bff-run-reports.md) 已上线。报告中心可按运行编号核对主机、研判来源和摘要。当前线上仍使用模型定性评级与规则兜底。[X21 百分制评分](baseline-risk-scoring.md)仅完成[历史试算](evidence/baseline-risk-scoring.md)，没有回填报告。

## 2. 运行中的组件

| 组件 | 位置 | 状态/端口 | 说明 |
|---|---|---|---|
| `agent-bff` | 杭州控制机 Docker | **46443** HTTPS、127.0.0.1:8790 HTTP | 前端 BFF；登录/CSRF；挂 docker.sock 调 scheduler；只读报告卷 |
| `agent-compose` | 杭州控制机 Docker | 127.0.0.1:7410 | daemon；项目 `baseline-agent`；scheduler 仅一个基线 cron |
| `octobus` | 杭州控制机 Docker | 内部 9000，**不发布** | 只读证据网关；Guest 经 `baseline-net` 调用 |
| Guest 镜像 | `baseline-guest:t09` | — | 含 Node 22、Python 3.11、`agent/`、`baseline/`、`schemas/` |
| `baseline-scanner` | Guest | scheduler enabled | cron `0 */6 * * *`（Asia/Shanghai），主机基线 |
| `host-triage` | Guest | scheduler enabled | 应急排查仅手动触发，每次独立开案、采集并研判 |
| `agent-triage-publish.socket` | 杭州宿主机 | 按需激活 | 仅本地发布回执，部署见 [BFF 手册](deploy-bff.md) |
| `control-plane` | 杭州 Docker | **stopped / restart=no** | 旧直连控制面，仅保留代码与数据，不对外 |
| `baseline-collector.timer` | 杭州宿主机 | **disabled** | 旧资产基线采集，已停 |
| `agent-baseline-publish.timer` | 杭州宿主机 | enabled，6h | 发布 lab-a 主机基线快照 |
| `agent-bj-evidence-pull.timer` | 杭州宿主机 | enabled，15m | 经受控 SSH 拉取北京基线/案件证据 |

两台目标机：

- `lab-a`：杭州控制宿主机（Ubuntu 24.04，主机基线 15 规则）；
- `bj-centos79`：北京 CentOS 7.9（第二台真实目标机）。

> 杭州控制机的地址、用户名和端口见 [README 的考官 SSH 登录信息](../README.md#考官-ssh-登录信息)。私钥、口令和 Web 访问令牌不入库。
> 46443 的安全组来源目前应复核，建议只对考官来源开放；22 端口未新增暴露。

## 3. 架构与数据流

```text
浏览器 → BFF（HTTPS 46443）→ agent-compose scheduler（项目 baseline-agent）
                              ├─ 基线 Guest → OctoBus 基线证据 → 规则与模型分析
                              └─ 应急 Guest → OctoBus 案件证据 → 调查与按需研判
Guest 报告 → 持久卷 → BFF 只读展示 → 浏览器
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
- 每 15 分钟由 `agent-bj-evidence-pull.timer` 拉取证据，不会触发应急排查。

详见 [bj-ssh-channel.md](evidence/bj-ssh-channel.md)。

## 6. 已完成的能力（可向考官演示）

| 能力 | 证据 |
|---|---|
| agent-compose daemon + 两个 Guest + 一个基线 cron | `agent-compose.yml`、`scheduler ls`、[stage9-migration-and-acceptance.md](evidence/stage9-migration-and-acceptance.md) |
| OctoBus service→instance→capset→token/方法 | [octobus-authorization-audit.md](evidence/octobus-authorization-audit.md) |
| 主机基线 15 条 + 逐条观测/期望/证据/修复/验证 | [stage9-baseline-deep-analysis.md](evidence/stage9-baseline-deep-analysis.md) |
| Guest 模型深度分析（P0/P1/P2、整改阶段、残余风险、兜底） | 同上；lab-a response `ddae37d9…`，bj action 6 条 |
| 真实应急案件（含调查循环与模型） | `IR-20261212-BJ1/BJ2`、`docs/evidence/*` |
| BFF 登录、触发、报告筛选/下载、案件 confirm/reopen | [stage8-bff-cutover.md](evidence/stage8-bff-cutover.md)、[stage9-migration-and-acceptance.md](evidence/stage9-migration-and-acceptance.md) |
| 中文控制台、北京时间、运行筛选与分页、报告表格及折叠明细 | [X19 发布记录](evidence/bff-console-zh.md) |
| 基线运行直达报告、按编号搜索、主机与研判摘要 | [X20 关联与验证范围](evidence/bff-run-reports.md) |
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

# 以下操作会运行真实任务或发布证据，只读接手时跳过。
# 触发基线（host_id 可选 lab-a / bj-centos79）
docker exec -w /data/work agent-compose agent-compose scheduler run baseline-scanner --json \
  --payload '{"host_id":"bj-centos79"}'
# 手动应急排查，触发真实采集与研判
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

在仓库根目录、具备 Node 与 Python 的隔离环境中执行。杭州宿主机可使用现有 `baseline-guest:t09` 临时容器，见[隔离回归记录](evidence/docs-sync-20261212.md)。

```bash
npm test
python3 -m unittest discover -s tests
node tools/build-project.mjs --check
node tools/check-doc-links.mjs
```

杭州 Linux 隔离环境通过 Node 256/256、Python 180/180（0 跳过）。文档数量与链接检查结果见[最新进度](progress.md)。

线上静态资源、匿名访问保护和容器内真实报告关联已核验。Edge 已用固定样本测试新版登录后交互。真实操作员可在受信任客户端用已有运行复核，无需新建任务。`tools/bff-browser-check.mjs` 会发起真实任务，不用于只读接手。

## 9. 已知缺口与风险

1. **新版控制台仍待真实操作员复核**。界面筛选最近 20 次运行，报告中心按基线和应急分别查询最近 200 次运行来绑定编号。无法可靠匹配时显示「未关联」，可按报告编号查找。
2. **BFF 挂载 docker.sock**，属管理员组件；生产应改为受限 daemon API/本地代理。
3. **独立 Ubuntu 目标机未接**；两台真机为 Ubuntu 控制机 + CentOS 目标机。
4. **FILE-002 仍 unknown**（未生成关键文件哈希参考基线），两台主机都如此。
5. **模型成本**：基线每次约 20 秒、数千 tokens；基线调度周期为 6 小时，需关注额度。
6. **OctoBus token 长期静态**，无轮换/到期；审计导出未做。
7. **SSH 通道依赖杭州 EIP** 与专用 key；EIP 变更/密钥轮换需同步 `from=`。
8. **监控/备份/日志轮转/证书续期**未做；BFF 容器日志无上限。
9. **Stage 4 告警降噪暂停**；没有人工复核真值。
10. **GitHub 推送偶发 Connection reset**；交接时先核对远端与本地 HEAD。

## 10. 建议下一步（按优先级）

| 优先级 | 任务 | 验收 |
|---|---|---|
| P0 | 接入一台独立 Ubuntu 目标机（service allowedHosts/新 triage instance、SSH 或发布器、双规则报告） | Ubuntu 基线 + 应急报告均成功，OctoBus 审计可见 |
| P0 | 操作员复核已上线的 X19–X20、X22–X24 | 从已关联运行和按编号搜索打开同一报告，核对主机、结论、北京时间、明细与下载 |
| 待排期 | X21 风险评分接入与校准 | 同一快照的模型正常、异常和规则兜底路径所得分数与等级一致，缺证明确标记 |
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
- 修改 Guest 代码后：`node tools/build-project.mjs` → `docker build -f deploy/Guest.Dockerfile -t baseline-guest:t09 .` →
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
| `server/web/bff.*`、`tests/bff.test.mjs` | 中文界面与 BFF 回归测试 |
| `docs/evidence/` | 发布记录、脱敏证据与标明来源的示例截图 |
