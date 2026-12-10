# T01 最小纵向链路：实测记录

2026-12-09 10:04–10:18（上海时间）在阿里云杭州实例 `i-bp1dx00nhy56mp5aofqf` 上完成。目标：一条自动运行能定位到外层 scheduler run、Guest 命令 cell、应用 run ID 和一次真实模型调用。

## 1. 最终成功的一次运行

| 项 | 值 |
|---|---|
| 外层 run ID | `d1d9d9e8ea71cc0996f0f4e1a8626c04db7afc5d7fe9c055373b3415f429a1c1` |
| Agent / 触发器 | `baseline-scanner` / `baseline-scan`（cron，script） |
| sandbox ID | `c15917661c1ef27cf117f963141e28b7f6523ff522ca2414f4563f01d7043408` |
| 命令 cell ID | `64bf18aa-fe77-47da-8dc6-ad0fe996ca79` |
| 应用 run ID | `baseline-20261209021649071-8754f413` |
| 模型通道 | `openai_responses`（daemon 的 OpenAI 兼容 facade） |
| 模型 / 供应商响应 ID | `deepseek-flash` / `3563fdf9-76a1-4625-b299-5709ffe784c1` |
| 用量 | 1533 tokens（其中 reasoning 1144） |
| 应用退出码 | 0 |
| 模型选择 | `action=read_change`，带 `reason`、`evidence_ids`、`missing` |

命令：

```sh
docker exec -w /data/work agent-compose agent-compose scheduler trigger baseline-scanner baseline-scan
```

项目注册结果（`agent-compose up`）：

```text
a129e6819049  baseline-agent    project  created
4eeffc1bec03  baseline-scanner  agent    created
3f8ff6ce7852  baseline-scanner  trigger  created
```

`agent-compose scheduler ls`：`baseline-scanner / baseline-scan / cron / script / enabled=true`。

## 2. 自然 cron 触发（A02）

触发器 `baseline-scan` 的 cron 为 `*/15 * * * *@Asia/Shanghai`，无需手动干预：

| 时间（UTC） | run ID | 触发来源 | 结果 |
|---|---|---|---|
| 02:30:00.004 | `1d77380a3ebbf0fb129e61df97bb861d4b1b162e1caa7f7a9cbcfb6dec734ca6` | `cron:*/15 * * * *@Asia/Shanghai` | succeeded，6.66s，sandbox `a2a2b193…`、cell `108db162…`、app run `baseline-20261209023000652-10aa4e45`，模型 `deepseek-flash` 响应 ID `9136d4a6-468e-47be-b928-91f59970fa4e`、1207 tokens、`action=human_review`、退出码 0 |
| 02:15:00.003 | `51af65fc5886…` | 同一 cron | succeeded（部署后首个自然 tick） |

观察方式：等到 `10:30` 后执行 `agent-compose scheduler runs` 与 `agent-compose scheduler inspect 1d77380a3ebb`；`inspect` 输出含 `triggerkind: cron`、`triggersource`、`startedat/completedat`、`durationms`、`sandboxids` 与 `resultjson`。

## 3. 失败序列与定位（同一链路，共 4 次）

| 序号 | run ID | 现象 | 定位与修复 |
|---|---|---|---|
| 1 | `9cb24116…` | Guest 内 `fetch failed` | sandbox 内 127.0.0.1 不是 daemon；`runtime.llm` 未注入 `BASE_URL`/`AGENT_COMPOSE_BASE_URL` |
| 2 | `c5f6c5d7…` | `HTTP 401 daemon authentication required` | `AGENT_COMPOSE_AUTH_TOKEN` 生效；SDK 的 `llm()` **不发送 Authorization** |
| 3 | `0a22af63…` | `HTTP 403 llm facade token wire api mismatch` | 沙箱 token 绑定具体 wire API，`/chat/completions` 不匹配 |
| 4 | `d1d9d9e8…` | 成功 | 改用 `openai_responses` wire + 沙箱 token |

关键实现事实（读容器内 SDK 源码与注入环境得到）：

- `runtime.llm()` 请求 `POST {baseUrl}/agentcompose.v2.LLMService/Generate`，请求头只有 `Content-Type`，没有鉴权头；baseUrl 依次取 `BASE_URL`、`HTTP_URL`、`AGENT_COMPOSE_BASE_URL`、`AGENT_COMPOSE_HTTP_URL`，最后回退 `http://127.0.0.1:7410`。
- daemon 给沙箱注入的是 `OPENAI_BASE_URL=http://agent-compose:7410/api/runtime/sandboxes/<sandboxId>/llm/openai/v1` 与 `OPENAI_API_KEY`；后者与 `AGENT_COMPOSE_SANDBOX_TOKEN` **完全相同**（均 71 字符），而 daemon 侧 `LLM_API_KEY`（DeepSeek）是 35 字符——密钥没有进入沙箱。
- 据此选用与 codex 相同的 OpenAI 兼容 facade，并在 `agent/main.mjs` 内按 `chat/completions` → `responses` 顺序探测，输出里记录实际生效的 `channel`。

## 3. 版本差异（必须记录）

| 项 | 计划依据 | 实机 `v2607.10.0` |
|---|---|---|
| 文件型 scheduler 脚本 | `scheduler.script: {provider: file, path: ./agent/scheduler.js}` | **unknown field**；只接受内联字符串 |

处理：`agent/scheduler.js` 为单一来源，`tools/build-project.mjs` 生成内联脚本到 `agent-compose.yml`，`npm run check:project` 在部署前检测漂移（已实测两者一致）。

## 5. 仍未满足的部分

> 历史记录：以下三项已在 T03/T06/T07 补齐；当前状态以 `docs/development-status.md` 为准。

- **OctoBus 访问行**：服务包与 capset 属 T03，本次运行尚无网关调用。
- **失败未被暴露为 run 失败**：应用退出码 3 时，scheduler run 仍显示 `succeeded`（脚本返回了 `ok:false`）。T07 需要改为让失败传播到外层状态。
- **模型引用校验**：模型把 `"IPv6 coverage: unknown"` 当成证据 ID 返回，需要在 T06 按契约拒绝非证据引用。
