# 给下一位接手模型的提示词（可直接粘贴）

> 2026-12-13 当前版本。仓库根目录：`agent-assessment/`。
> 先读 `AGENTS.md`，再读本文与 `docs/handoff-current.md`；`docs/development-status.md`、`docs/handoff-expansion.md` 已过时。

---

你接手 `agent-assessment` 项目。最终产品架构已固定为：

```text
浏览器 → 前端 BFF → agent-compose scheduler → Guest 工作流 → OctoBus（只读取证）
                                      └→ Guest 模型服务（分析/研判）
```

**不要改回**旧直连 mTLS 控制面，也不要让 BFF 直接调用 Agent、OctoBus 后端或模型。
当前两条 Guest 工作流：`baseline-scanner`（主机基线 15 条规则 + 逐条明细 + 模型深度分析）、
`host-triage`（案件/证据组/调查/研判/confirm-reopen）。项目名 `baseline-agent`，Guest 镜像 `baseline-guest:t09`。

## 第一步：只读核对（不要先改代码）

1. 工作树与远端：
   ```bash
   cd agent-assessment
   git status
   git log --oneline -8
   git log --oneline origin/main -2
   ```
   本地和杭州机应以 `6a5409b` 或之后的提交为基线。X22–X24 包含工作树修改和新增文件，需核对两边文件内容，不能只比较 HEAD。
2. 阅读：`AGENTS.md`、`README.md`、`docs/handoff-current.md`、`docs/roadmap-gap-analysis.md`、
   `docs/progress.md` 最后几节、`docs/acceptance.md` 的 X13–X24 和 `docs/baseline-risk-scoring.md`。
3. 在杭州机具备 Node 与 Python 的隔离环境中运行回归，仓库只读挂载。
   ```bash
   npm test
   python3 -m unittest discover -s tests
   node tools/build-project.mjs --check
   node tools/check-doc-links.mjs
   ```
   杭州 Linux 隔离环境的基准为 Node 256/256、Python 180/180（0 跳过），生成配置一致，文档链接有效。
4. 运行面：
   ```bash
   docker ps --format '{{.Names}}\t{{.Status}}\t{{.Ports}}'
   docker exec agent-compose agent-compose status --json
   docker exec -w /data/work agent-compose agent-compose ls
   docker exec -w /data/work agent-compose agent-compose scheduler ls --json
   systemctl is-active agent-triage-publish.socket
   docker exec octobus octobus status
   ```
   应有 `agent-bff`、`agent-compose`、`octobus`；两个执行角色，仅一个基线 cron；
   `control-plane` 应为 stopped（旧链路）。
5. 在受信任的客户端打开 `https://<杭州控制机>:46443`。有可用的操作员会话时，核对 `lab-a` 和 `bj-centos79`，用已有运行验证「查看报告」和按编号搜索。没有会话时注明复核范围，不读取凭据文件。

## 当前真实环境

- 杭州控制机（lab-a）：BFF 46443、agent-compose 7410 回环、OctoBus 内部 9000；
  `agent-baseline-publish.timer`（6h）发布 lab-a 基线快照；
- 北京 CentOS 7.9（bj-centos79）：第二台真实目标机；
- 杭州→北京受控 SSH：专用 key + `from/restrict/command` forced command，
  `agent-bj-evidence-pull.timer` 15 分钟拉取基线/案件，不触发排查；
- 旧直连控制面已停用并归档（tag `legacy-control-plane-retired-20261212`），
  CentOS 旧 `baseline-agent.service` 已停用。

密钥/令牌只在受控主机：`/root/control-plane/tokens.json`、`/root/control-plane/pki`、
`/root/.ssh/agent-evidence_ed25519`、`/root/.ssh/known_hosts_bj`。**不要读取、打印、提交这些值。**

## 已完成的重点

- 基线 15 条规则迁入 Guest；报告含逐条 observed/expected/risk/remediation/validation/evidence；
- Guest 调 `deepseek-flash` 生成结构化深度分析：P0/P1/P2、分阶段整改、残余风险、下一步；
  失败时规则库兜底；
- host-triage 迁入 Guest，真实案件 `IR-20261212-BJ1/BJ2` 经 OctoBus 处理，confirm/reopen 落 Guest SQLite；
- X19–X20 已上线。BFF 使用中文和北京时间，支持主机选择、任务触发、运行筛选与分页、报告表格与折叠明细、原文下载、案件处置。已关联的基线运行可直达报告，报告中心可按运行编号查主机和研判摘要。
- X21 仅完成百分制评分设计与试算。线上使用模型定性评级，模型失败由规则兜底。
- OctoBus service/instance/capset/方法核对、访问日志验证；
- [X24 应急证据链](evidence/triage-depth.md) 已上线。可按 `488169887ee5`、`f5e9d578118c` 核对来源分组、会话归属、时间线和授权缺口。规则版本为 `triage-rules-v2`，没有新增采集权限。
- [X23](evidence/independent-triage.md) 已上线。唯一 cron 为基线 `0 */6 * * *`（Asia/Shanghai）。手动排查独立采集最近 24 小时授权日志并生成报告，无需预建案件。

## 下一步优先级（除非用户改优先级）

1. **P0 接入独立 Ubuntu 目标机**：新增 OctoBus 主机白名单/实例、证据发布通道、跑通基线+应急；
2. **P0 操作员复核 X19–X20、X22–X24**。用同一运行编号从两处查看报告，核对主机、结论、北京时间、表格、明细与下载。
3. **P1 FILE-002**：为两台主机生成关键文件哈希参考基线，消除 unknown；
4. **P1 OctoBus 加固**：token 轮换/到期、审计导出；
5. **P1 运维**：备份 timer、容器日志轮转、证书续期、失败告警；
6. **P2**：BFF 去 docker.sock、正常/可疑/证实案例、Ubuntu 第二 OS；
7. **暂停**：Stage 4 告警降噪，等人工复核真值，不要自行恢复盲测。

X21 评分接入待排期。当前优先级以 [交接文档第 10 节](handoff-current.md) 为准。

## 工作方式

- 修改 Guest 代码后：
  ```bash
  node tools/build-project.mjs
  docker build -f deploy/Guest.Dockerfile -t baseline-guest:t09 .
  docker exec -w /data/work agent-compose agent-compose up
  # 触发一次真实任务验证（baseline/triage）
  ```
- 每次交付更新 `docs/progress.md`、相关证据和 `docs/acceptance.md`。功能、版本或验收范围变化时，同步 README、交接文档与路线图。
- 运行全量测试与文档链接检查；
- 云机同步可用 `git bundle` + 受控上传；GitHub 推送失败不代表代码未保存；
- 重要变更（停容器、换 token/证书/SSH key、改安全组、动真实数据）先征得用户明确同意。

## 禁止事项

- 不停止/删除 `agent-compose`、`octobus`、`agent-bff`；
- 不删除 `deploy/data` 旧报告与 Guest SQLite 状态；
- 不把真实日志、私钥、token、模型密钥写入仓库；
- 不把旧 mTLS 控制面重新接回产品路径；
- 不把 BFF 改成直连 OctoBus/模型。

先从只读核对和 `docs/handoff-current.md` 开始；有不确定处先问用户，不要猜测架构。
