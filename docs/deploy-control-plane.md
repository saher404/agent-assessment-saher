# 控制面/旧链路部署手册（历史参考）

> 当前产品入口是 **BFF + agent-compose + OctoBus**，部署见 [deploy-bff.md](deploy-bff.md)。
> 本文的直连 mTLS 控制面已退出产品路径并归档。


状态：**本机演示可用；云端已按用户授权完成只回环部署**（见
[证据](evidence/stage5-cloud-control-plane.md)）。公网暴露、TLS、真实主机接入仍需单独批准。

## 1. 本机演示（Windows/任意有 Node ≥22.13 的机器）

```powershell
cd agent-assessment
node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"   # CONTROL_SECRET
@'
[
  { "token": "<至少16字符的操作员令牌>", "role": "operator" },
  { "token": "<查看者令牌>", "role": "viewer" }
]
'@ | Set-Content -Encoding utf8 control-tokens.json
$env:CONTROL_SECRET = "<上一步生成的密钥>"
$env:CONTROL_TOKENS_FILE = ".\control-tokens.json"
$env:CONTROL_DB = ".\control.db"
$env:CONTROL_ALERTS_DIR = ".\alerts-reports"      # 可省略；放 CLI 产出的报告 JSON
npm run start:control-plane                        # 仅 127.0.0.1:8787
```

浏览器打开 `http://127.0.0.1:8787`，用操作员令牌登录。`control-tokens.json`、`control.db`、`control.alerts` 目录
**不要提交**（已在 `.gitignore` 之外，需自行确认）。

验证要点：登录后设备页可申请/批准；任务页可发布 baseline 任务；告警页能列出 `CONTROL_ALERTS_DIR` 中的报告；
退出后会话失效。

## 2. 云端部署（未执行，需批准）

前提：用户确认部署窗口与主机；新系统先与旧测试调度并存观察，不提前停旧任务。

1. 构建镜像（在云机仓库根）：

   ```bash
   docker build -f deploy/control-plane.Dockerfile -t baseline-control-plane:stage5 .
   ```

2. 准备持久化与令牌（宿主受控路径，权限 600）：

   ```bash
   mkdir -p /root/control-plane/{data,alerts}
   install -m 600 /dev/null /root/control-plane/tokens.json   # 写入 [{token,role,hosts?}]
   ```

3. 编排（草稿 `deploy/control-plane.compose.yml`）：

   ```bash
   export CONTROL_SECRET="$(openssl rand -hex 24)"
   export CONTROL_TOKENS_FILE_HOST=/root/control-plane/tokens.json
   export CONTROL_DATA_DIR=/root/control-plane/data
   docker compose -f deploy/control-plane.compose.yml config     # 先校验
   docker compose -f deploy/control-plane.compose.yml up -d
   docker compose -f deploy/control-plane.compose.yml ps
   curl -fsS http://127.0.0.1:8787/healthz
   ```

   容器内监听 `0.0.0.0:8787` 仅用于宿主 `127.0.0.1:8787` 转发；**不得**额外发布公网端口。

4. 对外访问（如需）：在反向代理后提供 HTTPS，并保持 `same-origin`；为 cookie 增加 `Secure` 需要 HTTPS 终止。

5. Agent 接入：`node tools/issue-cert.mjs --out-dir /root/control-plane/pki --host-id <host>` 签发设备证书，
   注册时带 `certificateFingerprint`，Agent 走 mTLS。
   - 容器内 `CONTROL_MTLS_HOST=0.0.0.0` 才能被 docker-proxy 转发（宿主发布仍限制 `127.0.0.1`）；
   - 若需远程 Agent 直连，必须先获批暴露端口/安全组，并用 `--san` 把对外 IP/DNS 写入服务端证书；
   - 示例见 [stage5 证据](evidence/stage5-cloud-control-plane.md)。

## 2.1 浏览器直连（HTTPS 控制台，可选）

控制面支持在 8787 之外再开一个 **HTTPS 控制台监听**（复用服务端证书，不要求客户端证书）。
端口可自选，当前云端使用 **46443**（避免 8443 等常见扫描端口）：

```bash
# 容器内追加
-e CONTROL_HTTPS_PORT=46443 -e CONTROL_HTTPS_HOST=0.0.0.0 \
-e CONTROL_HTTPS_KEY=/pki/server/server.key -e CONTROL_HTTPS_CERT=/pki/server/server.pem
-p 46443:46443
```

- 安全组只放行你自己的出口 IP（`/32`），不要 `0.0.0.0/0`；
- 服务端证书由本项目 CA 签发，浏览器会提示“未知 CA”，需手动继续（或把 CA 加入信任）；
- 登录仍使用操作员/查看者令牌；会话/CSRF 与 8787 相同；
- 更稳妥的生产方案仍是反向代理 + 公网 CA 证书，或 SSH 隧道只在本机转发。

## 3. 安全与运维清单

- 令牌与 `CONTROL_SECRET` 只放宿主受控文件（600），不进仓库、镜像层或日志；轮换后重启控制面。
- SQLite 与告警报告目录定期备份；告警库含原始告警，仅留在受控主机。
- 会话为内存态，重启后需重新登录；多实例部署前需改为共享会话/无状态令牌。
- 证书有效期 90 天，轮换接口已具备，但自动续期/CRL 未实现；到期前人工轮换并更新指纹。
- 控制面日志不记录请求体与令牌；健康检查 `/healthz` 不需要鉴权。

## 4. 已知缺口（部署前必须补齐或明确接受）

1. Agent 端 mTLS 连接控制面的部署入口（`createMtlsServer` 已有，但未接启动器）；
2. 反向代理/TLS 与 Secure cookie 配置；
3. 多实例共享会话与行级 CRUD（当前单进程 SQLite）；
4. 审计导出与日志轮转；
5. 浏览器人工验收与 CSRF/会话的真实浏览器测试（当前只有 HTTP 级测试）。
