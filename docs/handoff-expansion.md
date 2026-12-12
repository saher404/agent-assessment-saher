# 扩展交接：当前状态与待授权事项（2026-12-11，已过时）

> **已过时**：当前交接请看 [handoff-current.md](handoff-current.md)。本文仅保留历史记录。

2026-12-11。本文是“多主机扩展”阶段的可交接快照；历史验收与 T10 收尾见 `docs/development-status.md`、`docs/progress.md`。

## 1. 已完成（模块级 + 可回归）

| 阶段 | 内容 | 证据 |
|---|---|---|
| 0 | 数据一致性/发布恢复/来源覆盖修复与回归 | [stage0-baseline.md](evidence/stage0-baseline.md) |
| 1 | 设备注册审批、任务状态机、任务凭据、RBAC、SQLite、回环 HTTP API、真实 mTLS 证书 | [control-plane.md](control-plane.md) |
| 2 | 15 条基线规则（含 LOG-001 审计覆盖）、Ubuntu/Debian/CentOS 识别、角色/例外、进程路径、文件哈希漂移；Ubuntu 24.04 + CentOS 7.9 真实验证 | [host-baseline.md](host-baseline.md)、[stage2-devbox.md](evidence/stage2-devbox.md) |
| 3 | 受限调查循环、跨轮假设、结论/处置契约、跨主机守卫、多主机案件聚合 | [host-triage.md](host-triage.md) |
| 4 | 告警归一化、确定性降噪、CLI/决策库、模型研判、固定留出评测 | [alerts.md](alerts.md)、[stage4-alerts-eval.md](evidence/stage4-alerts-eval.md) |
| 5 | 控制台（设备/任务/报告/告警）、cookie 会话 + CSRF、本机启动入口、跨语言 E2E | [deploy-control-plane.md](deploy-control-plane.md) |
| 6 | 停旧测试调度预案（**未执行**） | [switchover-plan.md](switchover-plan.md) |

测试：Node **220/220**、Python **177**（本机；3 项环境相关跳过）。

## 2. 明确未执行（需要授权）

1. ~~在云机构建/启动控制面容器（仅回环）~~ 已完成（复用 `baseline-guest:t08`，见证据）；mTLS 已启用；对外 HTTPS 未做；
2. ~~将真实目标主机接入 Agent~~ 已完成：CentOS 7.9 已安装 systemd 常驻并自动轮询；公网受限 mTLS；
3. ~~停用云端两个测试 cron~~ 已完成（2026-12-12，见 stage6 证据）；
4. 生产反向代理、安全组、证书轮换与备份策略落地；
5. 访问真实告警数据或第三方 SIEM。

## 3. 已知缺口与风险

- 控制面为单进程 SQLite，多实例需行级 CRUD 与共享会话；
- 控制面未内置 TLS 终止与 Secure cookie；mTLS 服务端已接入启动器并通过真实证书 E2E，但云端未启用；
- 真实主机已验证 Ubuntu 24.04 与 CentOS 7.9 只读基线并通过控制面双主机任务；Debian 未单独实测；CentOS 7.9 为 EOL；
- 基线覆盖 13 个采集域，未含启动项详情、登录历史；
- 告警评测为构造留出样例，非真实盲测；模型研判未接真实模型；
- 控制台已做 HTTP 级测试与无头 Edge 冒烟；完整交互流程的人工验收未做；
- 旧测试 cron 已停用（2026-12-12）；手动 `main` 入口仍可用于回放。

## 4. 建议的下一步（三选一或组合）

A. **先本地演示**：`npm run start:control-plane` 打开控制台人工验收（无需云端变更）。
B. **云端只回环部署**：批准后按 [deploy-control-plane.md](deploy-control-plane.md) 构建并启动控制面（不开放公网）。
C. **真实主机试点**：提供 1 台 Ubuntu/Debian 与 1 台 CentOS 7.9 测试机（授权只读），完成多主机基线/应急取证验收，再谈停旧 cron。

## 4.1 当前验收快照（2026-12-12，最后一次全量）

| 检查 | 结果 |
|---|---|
| Node 全量 | **195/195** |
| Python 全量 | **157**（3 项环境相关跳过） |
| 文档链接 | 43 个文件、**166 条**全部有效 |
| 生成文件一致性 | `agent-compose.yml` 与调度源码一致 |
| 云端控制面 | `control-plane` 运行中，发布 `127.0.0.1:8787-8788`；healthz 200；mTLS 无证书 401 |
| 旧测试 cron | 已停用：`scheduler ls` 为空；旧基线报告 474 份、应急报告 28 份仍保留 |
| CentOS 7.9 | 真机基线 13/13 域 + `/var/log/secure`/journal 来源解析通过 |

仍未执行：真实主机 Agent 常驻接入（需开放 mTLS 端口/隧道，未获批）、Stage 3 真实案件验收、Stage 7 多主机试点、公网 HTTPS/反向代理。

## 5. 复跑

```bash
npm run test:node
python -m unittest discover -s tests
node tools/build-project.mjs --check
npm run test:docs          # README/docs 相对链接存在性
```
