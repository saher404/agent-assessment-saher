# 归档：旧直连控制面 / Python Agent（2026-12-12）

最终产品链路已切换为 **BFF → agent-compose scheduler → Guest → OctoBus**。
以下代码/组件**不再部署、不再作为产品入口**，保留在仓库中用于历史对照、单元测试与回滚参考，
并打标签 `legacy-control-plane-retired-20261212`。

## 1. 已退出产品路径的代码

| 路径 | 原用途 | 现状 |
|---|---|---|
| `server/api.mjs`、`server/standalone.mjs` | 直连 mTLS 控制面 HTTP/HTTPS/mTLS 入口 | 容器已停用，仅保留代码/测试 |
| `server/mtls.mjs`、`server/control-store.mjs`、`server/tasks.mjs`、`server/registry.mjs` | 设备注册、任务派发、租约、SQLite | 不再部署 |
| `server/model-advisory.mjs`、`server/model-client.mjs`、`server/triage-analysis.mjs` | 控制面直连 DeepSeek 的研判 | 退出产品路径，模型回 Guest |
| `baseline/agent.py`、`baseline/agent_cli.py` | Python 主机 Agent 轮询认领 | CentOS 服务已停止/停用 |
| `collector/triage_agent.py` 的 Agent 入口 | 直连控制面上报证据 | 不再使用；`collector` 保留用于发布证据 |

保留并在用的部分：`server/bff-*`、`server/scheduler-client.mjs`、`server/report-store.mjs`、
`server/auth.mjs`/`session.mjs`/`ratelimit.mjs`、`baseline/rules.py`（Guest 内调用）、
`collector/triage_case.py`、`collector/publish_host_baseline.py`。

## 2. 运行形态变更

```text
停止：control-plane 容器（8787/8788/46443 的直连控制面）
运行：agent-bff（46443/8790）、agent-compose、octobus
停止：CentOS baseline-agent.service（mTLS 轮询）
停用：baseline-collector.timer（旧资产采集）
启用：agent-baseline-publish.timer（主机基线事实发布）
```

旧数据（`deploy/data`、SQLite、旧报告）未删除，保留只读查询。

## 3. 回退

回退仅用于排障/对照，不作为交付架构：

1. 停 `agent-bff` 或改端口；
2. 启动 `control-plane` 容器（会重新占用 46443）；
3. 重新启用 CentOS `baseline-agent.service` 与旧采集 timer（需确认证据源）。

代码回退点见 git 标签 `legacy-control-plane-retired-20261212`。
