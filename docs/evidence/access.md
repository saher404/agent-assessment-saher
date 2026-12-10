# T09 · 访问边界与隔离（A07）

2026-12-10 09:45–10:30（北京时间）。观察点分三类：工作站外部视角、宿主机视角、Guest 内视角。
可复跑脚本：[deploy/verify.sh](../../deploy/verify.sh)。

## 1. 宿主机监听与 Docker 发布（权威证据）

`ss -lntp`（重启后同一结果）：

| 端口 | 绑定 | 进程/说明 |
|---|---|---|
| 22 | `0.0.0.0` / `[::]` | sshd（唯一对外监听） |
| 7410 | `127.0.0.1` | docker-proxy → agent-compose 控制面 |
| 18080 | `127.0.0.1` | demo 演示资产 |
| 18081 | `127.0.0.1` | demo-b 演示资产 |

`docker ps` 端口映射：

```text
agent-compose   127.0.0.1:7410->7410/tcp
octobus         9000/tcp                （无宿主发布）
demo-console-1  127.0.0.1:18080->8080/tcp
demo-b-console-1 127.0.0.1:18081->8080/tcp
```

结论：OctoBus 只在 `baseline-net` 内部可达，无宿主机端口；控制面与演示资产均只绑回环。

## 2. 控制面鉴权

```text
无令牌 GET http://127.0.0.1:7410/  → 401
带令牌 GET                          → 404（已通过鉴权，路由不存在）
```

`verify.sh` 对两项分别断言；无令牌 401 说明控制面不是开放代理。

## 3. 能力面

```text
baseline-reader     GetSnapshot, GetChangeRecord        （2）
baseline-acceptance GetSnapshot                         （1）
triage-reader       ListCases, GetCaseEvidence          （2）
triage-acceptance   GetCaseEvidence                     （1）
```

重启后再次以真实 Guest 执行 `deploy/probe-triage.mjs`：reader/acceptance 合法方法 200，
acceptance 越权方法 404，两种 token 交叉调用基线/应急均 401，基线自身 200。

## 4. Guest 隔离

在 `baseline-guest:t08` 内检查：

```text
docker.sock absent          # 无宿主 Docker socket
evidence volume absent      # 无 /srv/evidence 原始证据卷
AGENT_COMPOSE_AUTH_TOKEN absent
OCTOBUS_BOOTSTRAP_ADMIN_TOKEN absent
LLM_API_KEY absent
```

Guest 仅通过 `sandboxEnv` 获得所属角色的 capset token（`BASELINE_CAPSET_TOKEN` 或 `TRIAGE_CAPSET_TOKEN`），
调度脚本的 `volumes` 只挂载各自的状态目录。

## 5. 外部验收点（限制说明）

从工作站（Windows，公网）向 `120.26.184.224` 发起 TCP 探测时，**本地网络存在透明代理**：
对 `1.1.1.1:22`、`1.1.1.1:9000` 等任意地址同样返回"connected"，因此该工作站的 TCP 结果不能作为边界证据。
对 22 端口未收到 SSH banner（连接被关闭），说明考官来源尚未加入安全组/允许列表；这与 T10 的考官接入待办一致。

安全组规则未通过云 API 核对（本机没有云凭据），因此本卡以**宿主机监听 + Docker 端口映射**作为
"无公网入口"的权威证据，并明确记录外部 TCP 观察不可信这一环境限制。考官来源 SSH 在 T10 完成。

## 6. 结论

- A07 的宿主机侧、控制面鉴权、能力面与 Guest 隔离均已实测通过；
- 外部验收点因工作站透明代理与安全组无凭据，只能记录原始观察并标注限制；
- 考官来源 SSH 待 T10（公钥、账户、端口与来源约定）。
