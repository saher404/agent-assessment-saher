# 开发现状与交接（2026-12-10）

> 给下一位接手的大模型/开发者。先读本文件，再读 `AGENTS.md`、`docs/progress.md`、`docs/superpowers/plans/2026-12-08-implementation.md`。
> 新会话交接时，可直接把 [`docs/handoff-prompt.md`](handoff-prompt.md) 的整段提示词作为第一条消息。
> 写作时 HEAD：`296f41f`；其后有文档同步提交，当前 HEAD 与 `origin/main` 位置以 `git log -1` / `git log --oneline origin/main -2` 为准。

## 1. 一句话状态

T00–T09、IR-T1–IR-T4、T08 已验收；2026-12-10 又完成三项增强：**K01 真实案例知识沉淀**、**P01 契约式提示词**、**M01 两段式模型研判**。
唯一未完成的验收项是 **T10（考官接入、干净检出复现、README 登录入口、复盘材料、最终扫描/推送）**。
本地分支 `main` 上有尚未推送的文档同步提交（代码增强已推送至 `296f41f`）；**按约定只本地提交，是否推送由用户决定**。

## 2. 当前交付物

### 2.1 两个工作流

| 角色 | 入口 | 触发 | 状态卷 | 模型 |
|---|---|---|---|---|
| `baseline-scanner` | `agent/main.mjs` | cron `*/15`，`baseline-scan` | `deploy/data/baseline-agent` | DeepSeek（daemon Responses facade） |
| `host-triage` | `agent/triage/main.mjs` | cron `*/15`，`host-triage-poll` | `deploy/data/baseline-triage` | 同上 |

一个 `agent-compose` 项目包含两个 agent；`agent-compose.yml` 是 `tools/build-project.mjs` 的生成产物，**不要手改**。

### 2.2 模型参与方式（M01 后）

两段式，代码始终是事实与判定的权威：

1. **补证规划**：模型只从 `allowed_actions` 里选动作，输出 `action/reason/evidence_ids|evidence_refs/missing`；代码校验动作、证据子集、schema。基线 1 次；应急最多 2 次。
2. **结构化研判**：证据落库后，模型基于代码事实输出分析（基线：逐资产暴露/误报/影响/建议；应急：时间线解释、归属置信度、假设与反证、影响、建议、`proposed_verdict`、`verdict_alignment`）。代码校验资产覆盖、暴露/判定一致性、证据引用、`impact=confirmed` 与代码判定一致等。
3. **失败语义**：规划失败 → `incomplete`，不改历史；研判失败 → 只写 `analysis_error`，规则结论与报告仍生成。
4. **模型调用数**：基线 2 次（规划 + 研判）；应急最多 3 次（2 次补证 + 研判）。空队列不调模型。

提示词：
- 基线规划 `agent/prompts/triage.md`；基线研判 `agent/prompts/analysis.md`
- 应急规划 `agent/triage/prompts/triage.md`；应急研判 `agent/triage/prompts/analysis.md`

契约：
- 计划 `schemas/model-plan.schema.json`、`schemas/triage-plan.schema.json`
- 研判 `schemas/baseline-analysis.schema.json`、`schemas/triage-analysis.schema.json`
- 报告 `schemas/triage-report.schema.json`；基线报告当前无独立 JSON Schema（研判单独校验）

### 2.3 新增/关键文件

| 文件 | 作用 |
|---|---|
| `knowledge/login-attribution.md` | 外部 107 条登录类告警的判定分布、来源归属纪律、登录基线阈值、十条禁令 |
| `knowledge/incident-patterns.md` | 7 份真实应急报告的检测层级、驻留时间、影响边界、证据缺口 |
| `knowledge/cases.md` | 基线判据与“数据依据/不适用范围” |
| `agent/migrations/002.sql` | `attempt_analysis` 表：研判结果与 attempt 关联，报告可重建 |
| `collector/triage_sources.py` | 新增 `source_scope`（loopback/private/public/unknown，不存原 IP） |
| `agent/triage/rules.mjs` | 新增 `signals.source_scopes/failed_then_success/login_baseline` |
| `agent/triage/store.mjs` | `priorLoginObservations`：从已提交报告时间线计算登录基线 |
| `tests/prompt-contract.test.mjs` | 提示词与 schema 的契约测试，防漂移 |
| `docs/development-status.md` | 本文件 |

## 3. 已验证范围

| 范围 | 状态 | 证据 |
|---|---|---|
| T00–T09 | 已验证 | `docs/progress.md` 行；`docs/evidence/*` |
| IR-T1–IR-T4 | 已验证 | 同上；真实案件 `IR-DRILL-20261209-06` |
| T08 评测 | 基线留出 13/13；应急 9/9；消融 6/9、7/9；REAL-02 保持 `insufficient` | `docs/evidence/evaluation.md` |
| K01 知识沉淀 | 已完成；signals 云端落库 | `docs/evidence/index.md` K01 |
| P01 提示词 | 已完成；提示词契约 3/3；真实模型调用成功 | `docs/evidence/index.md` P01 |
| M01 两段式研判 | 已完成；云端基线 `model_analysis.ok=true`；应急 rev6 `proposed_verdict=insufficient`、`analysis_error=null` | `docs/evidence/index.md` M01 |
| A01–A06、A08–A09、A11–A14 | 已验证 | `docs/evidence/index.md` 验收矩阵 |
| A07 | 部分验证（控制面/OctoBus/Guest 已验证；考官来源 SSH 与安全组待 T10） | `docs/evidence/access.md` |
| A10 / T10 | 未完成 | 见 §5 |

测试（2026-12-10）：

```bash
cd agent-assessment
npm test                                  # Node 119/119
python -m unittest discover -s tests      # Python 38/38
node tools/build-project.mjs --check      # 生成物一致性
```

云端最近一次验证（上海时间 2026-12-10 15:24 左右）：
- 重新构建 `baseline-guest:t08`；
- 基线真实运行 `model_analysis.ok=true`；
- 应急 `IR-LIVE-20261209-01` revision 6：`verdict=insufficient`、`analysis_error=null`、`proposed_verdict=insufficient`、`agrees=true`。

## 4. 环境与部署现状

- 云机：阿里云杭州 `i-bp1dx00nhy56mp5aofqf`，Ubuntu 24.04.5，4 vCPU / 7.4 GiB / 40G；通过 Workbench CLI 访问。
- 运行时：Docker 29.10.1 + Compose v5.8.1；agent-compose v2607.10.0；OctoBus 控制面；DeepSeek 经 daemon 的 `/responses`。
- 镜像：`baseline-guest:t08`（2026-12-10 已包含 M01 代码与四份提示词）。
- 两个 daemon 均 `restart: always`；OctoBus 无宿主端口；agent-compose 仅 `127.0.0.1:7410` 且受鉴权保护。
- 状态/报告：`deploy/data/baseline-agent`、`deploy/data/baseline-triage`（宿主持久卷）。
- 凭据：`deploy/.env`（`BASELINE_CAPSET_TOKEN`、`TRIAGE_CAPSET_TOKEN`、`TRIAGE_ACCEPTANCE_TOKEN`、模型配置等），**不入库**。
- 真实证据：宿主机 `/var/lib/baseline-collector`、`/var/lib/host-triage`，仓库只放脱敏摘录/构造样本。

常用云端命令（在 Workbench 远端项目目录）：

```bash
docker build -f deploy/Guest.Dockerfile -t baseline-guest:t08 .
docker compose -f deploy/compose.yml up -d
docker exec -w /data/work agent-compose agent-compose scheduler trigger baseline-scanner baseline-scan
docker exec -w /data/work agent-compose agent-compose scheduler trigger host-triage host-triage-poll
bash deploy/verify.sh
```

## 5. T10 剩余工作（按优先级）

1. **考官 SSH 入口**：在 `~/.ssh/authorized_keys` 加入考官公钥；提供登录地址、用户名、端口；安全组限制到考官来源（当前 Workbench CLI 不管理安全组，宿主 `sshd` 监听 `0.0.0.0:22`，需按约定收紧）。
2. **README 登录信息**：补“考官登录地址 / 用户名 / 端口 / 公钥指纹”，与 A10 一致。
3. **复盘材料**：`docs/postmortems.md` 仍未创建；至少 2–3 个实际故障/误判复盘（可写：模型不可用、过期快照误报、应急证据不足、授权测试遗留）。
4. **干净检出复现**：按 README 从空目录走 `npm ci`、测试、构建、部署、一次真实运行；记录命令与结果。
5. **最终扫描**：凭据、PII、原始 IP、真实组织名、token、完整日志；确认只提交脱敏内容。
6. **推送**：代码增强 `296f41f` 已推送到 `origin/main`；本次文档同步提交尚未推送，用户确认后再 `git push`。
7. **可选增强**（非阻塞）：
   - 研判输出非法时“携带错误重试一次”的修复回路（现在是置 `analysis_error`）；
   - 用 107 条明细 CSV 回算/校准登录基线阈值（当前阈值来自方法文档）；
   - 为基线报告补独立 JSON Schema；
   - 更新 `docs/evidence/t06-model.md`、`t07-workflow.md` 中“单段模型”的旧描述；以 `docs/contracts.md` §5 与本文件为准。

## 6. 重要约束（不要违反）

- **只提交本地**，推送由用户决定；提交边界是 `agent-assessment/`。
- 不把真实 IP、账号、工单、组织名、PII、token、完整日志写入仓库或报告。
- 业务判定/发现生命周期/计数/证据指针由代码生成；模型只做补证规划与研判，研判不能覆盖代码 verdict。
- `agent-compose.yml` 是生成物；改调度/项目后运行 `node tools/build-project.mjs --check`。
- 规则 fail-closed；未知规则/执行器/枚举直接失败，不静默跳过。
- 模型输出必须过 schema + 动作白名单 + 证据子集；不得为“让模型通过”放宽校验。
- 云端验证使用真实调度/网关/模型；离线测试用固定时钟与回放适配器。

## 7. 接手顺序

1. `git status`、`git log -5`，确认 HEAD 与未提交改动。
2. 读 `docs/progress.md`（T00–T09、IR-*、K01/P01/M01）与 `docs/evidence/index.md`（A01–A14）。
3. 读 `docs/contracts.md` §5–§6、`docs/host-triage.md` §“判据、模型与人工取舍”。
4. 跑 `npm test`、Python 单测、`build-project --check`。
5. 从 §5 的 T10 第 1 项开始；每完成一项，按 AGENTS.md 的表格格式追加 `docs/progress.md`，并把证据放到 `docs/evidence/`。

## 8. 已知文档差异

- `docs/evidence/t06-model.md`、`docs/evidence/t07-workflow.md` 记录的是 M01 之前的单段模型；M01 后的权威描述见 `docs/contracts.md` §5、`docs/host-triage.md` 与 `docs/evidence/index.md` M01 行。
- `docs/evidence/index.md` 已把 A01–A06、A08–A09、A11–A14 更新为已验证，A07 标为部分验证，A10 仍为待实施。
- `docs/progress.md` 末尾新增 K01/P01/M01 三行，均标注“非任务卡”。
