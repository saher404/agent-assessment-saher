# 前端 BFF 切换实测（2026-12-12）

## 1. 目标

把前端从“直连 Agent/模型的控制面”改为 **agent-compose scheduler 的 BFF**：
浏览器只登录、触发 scheduler、读取 Guest 报告；执行与模型仍留在 agent-compose/Guest/OctoBus 链路。

## 2. 实测

```text
容器 agent-bff：Up，46443（HTTPS 控制台）、127.0.0.1:8790（回环）
旧容器 control-plane：已 stop，--restart=no（mTLS 8788/8787 不再发布）
agent-compose / octobus：继续运行
```

通过 HTTPS 46443 登录 operator 后：

| 动作 | 结果 |
|---|---|
| `GET /api/v1/overview` | project `baseline-agent`，agents `[baseline-scanner, host-triage]` |
| 触发 `baseline-scanner` | scheduler run `succeeded`，约 6.8s；新增 `baseline-20261212074610499-980c0353.md` |
| 触发 `host-triage` | scheduler run `succeeded`，约 1.0s（无新案件时空闲） |
| 报告列表/读取 | 读到 Guest 报告，Markdown 正文可展示 |
| 案件 confirm/reopen | BFF → scheduler `host-triage` payload（operator/reason/revision），由 Guest 处理 |

BFF 的调度调用通过 Docker Engine API 在 `agent-compose` 容器内执行
`agent-compose scheduler run ... --json`；报告从只读卷读取。

## 3. 边界

- BFF 不含模型客户端、不访问 OctoBus 后端、不派发 Agent 任务；
- Guest 仍通过 OctoBus capset 取数，模型仍由 Guest 工作流调用；
- BFF 挂载 docker.sock 仅为调度，属管理员组件，来源需限制。

## 4. 回退

如需回退到直连控制面（仅作对比/排障）：`docker start control-plane` 会重新占用 46443，
必须先停 `agent-bff` 或改端口；该路径不作为产品架构。
