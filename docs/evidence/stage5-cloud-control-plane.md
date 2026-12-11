# Stage 5：控制面云端只回环部署（2026-12-11）

用户授权后执行。对象：项目自有云开发机（`i-bp1dx00nhy56mp5aofqf`）。仅绑定宿主回环，未开放公网、未改安全组、未停旧 cron。

## 1. 部署方式

- 镜像：复用现有 `baseline-guest:t08`（含 Node 22.23），以 `node server/standalone.mjs` 启动；
  未构建独立镜像（Docker Hub 直连受限，见 `deploy/versions.md`）。
- 容器：`control-plane`，`--restart always`。
- 端口：`127.0.0.1:8787 -> 8787/tcp`（docker-proxy 仅监听回环）。
- 挂载：
  - `/root/control-plane/data` → `/data`（SQLite 与控制面数据）
  - `/root/control-plane/tokens.json` → `/run/secrets/control-tokens.json:ro`
  - `/root/agent-assessment` → `/app:ro`（代码只读挂载）
- 环境变量：`CONTROL_SECRET`（48 hex，宿主 600 文件读取）、`CONTROL_ALLOW_NON_LOOPBACK=1`（容器内监听）、
  `CONTROL_DB=/data/control.db`、`CONTROL_ALERTS_DIR=/data/alerts`。
- 令牌与密钥：`/root/control-plane/{tokens.json,secret.txt}`，权限 600；不打印、不入库。

## 2. 验证

```text
docker ps: control-plane Up, 127.0.0.1:8787->8787/tcp
GET /healthz                     → {"ok":true}
POST /api/v1/session（操作员）    → 201 + Set-Cookie
GET /api/v1/devices（cookie）     → 200
GET /                             → 200（含“安全运营控制台”）
ss -lntp | grep 8787              → 仅 127.0.0.1:8787（docker-proxy）
```

## 2.1 容器重启后的持久化（2026-12-11）

1. 通过 API 创建设备 `lab-a`（pending）并批准（201/200）；
2. `docker restart control-plane`；
3. 旧 cookie 返回 401（会话为内存态，符合设计）；重新登录后 `GET /api/v1/devices` → 200，设备仍为
   `lab-a: approved`；
4. 容器状态 `Up ... 127.0.0.1:8787->8787/tcp`。

结论：SQLite 持久化与重启恢复有效；会话不跨重启，需重新登录。

## 3. 未做的事

- 未发布公网端口、未配置反向代理/HTTPS、未启用 Secure cookie；
- 未接入真实目标主机 Agent（mTLS 启动入口未接）；
- 未停用旧测试 cron（`baseline-scan`、`host-triage-poll` 仍在运行）；
- 未做浏览器人工验收（仅 HTTP 级验证）。

## 4. 回滚

```bash
docker rm -f control-plane
# 数据保留在 /root/control-plane；如需彻底清理，先备份再删除该目录
```

## 5. 复跑验证

```bash
TOKEN=$(python3 -c "import json;print(json.load(open('/root/control-plane/tokens.json'))[0]['token'])")
curl -s -c /tmp/cj -X POST -H 'content-type: application/json' -d "{\"token\":\"$TOKEN\"}" \
  http://127.0.0.1:8787/api/v1/session -o /dev/null -w '%{http_code}\n'
curl -s -b /tmp/cj http://127.0.0.1:8787/api/v1/devices -o /dev/null -w '%{http_code}\n'
```
