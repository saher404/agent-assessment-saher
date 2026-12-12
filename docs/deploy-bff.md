# 前端 BFF 部署（agent-compose / OctoBus 架构）

BFF 只做三件事：**登录鉴权、触发 agent-compose scheduler、展示 Guest 报告**。
它不派发 Agent 任务、不直接调用模型、不访问 OctoBus 后端。

## 1. 前置

- `agent-compose` daemon 运行中，项目 `baseline-agent` 含 `baseline-scanner` 与 `host-triage`；
- `octobus` 运行中，Guest 的 capset 已授权（见 [upstream.md](upstream.md)）；
- 报告卷：`/root/agent-assessment/deploy/data/{baseline-agent,baseline-triage}/reports`；
- 操作员令牌文件：`/root/control-plane/tokens.json`（`[{token,role}]`，至少 operator/viewer 各一）；
- 服务端证书：`/root/control-plane/pki/server/server.{key,pem}`。

## 2. 启动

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
  --entrypoint node baseline-guest:t08 server/bff-standalone.mjs
```

## 3. 环境变量

| 变量 | 必填 | 说明 |
|---|---|---|
| `BFF_TOKENS_FILE` | 是 | 操作员/查看者令牌 JSON |
| `BFF_DATA_DIR` | 是 | 报告根目录（只读挂载） |
| `BFF_PORT` / `BFF_HOST` | 是 | 回环 HTML/JSON 端口（默认 8790） |
| `BFF_HTTPS_PORT` / `BFF_HTTPS_HOST` | 否 | 浏览器 HTTPS 监听（当前 46443） |
| `BFF_HTTPS_KEY` / `BFF_HTTPS_CERT` | HTTPS 时必填 | 服务端证书 |
| `BFF_SCHEDULER_TRANSPORT` | 否 | `docker` 表示用 Docker Engine API（容器内推荐）；缺省为 docker CLI |
| `BFF_SCHEDULER_CONTAINER` | 否 | 默认 `agent-compose` |
| `BFF_SCHEDULER_WORKDIR` | 否 | 默认 `/data/work` |
| `BFF_SCHEDULER_TIMEOUT_MS` | 否 | 单次 scheduler 调用超时，默认 240000 |
| `BFF_HOSTS` | 否 | 前端可选目标主机，默认 `lab-a,bj-centos79` |

## 4. 验证

```bash
curl -kfsS https://127.0.0.1:46443/healthz
# 浏览器打开 https://<host>:46443，operator 令牌登录
# 概览应显示 project=baseline-agent、agents=[baseline-scanner, host-triage]
# 点“触发基线巡检”后，运行列表出现新 run，报告列表出现新 baseline 报告
```

## 5. 安全与排障

- BFF 挂载 `docker.sock` 等价于管理员权限，只应部署在受控主机并限制来源地址；
  后续可替换为受限 daemon API/本地代理，避免长期持有 socket。
- 控制台使用自签 CA，浏览器需信任或临时放行；公网访问必须只对考官来源开放。
- 若触发返回 502：确认 `agent-compose` 容器名、daemon 状态与 `agent-compose ls`；
  若报告为空：确认 `deploy/data` 挂载路径与 Guest 报告目录。
- 直连 Agent 的 mTLS 控制面（8788/8787）已停止，不属于本架构；不要再把它作为产品入口。
