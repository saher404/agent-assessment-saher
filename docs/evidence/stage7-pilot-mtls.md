# Stage 7：两主机真实试点（mTLS 公网受限接入）

2026-12-12（上海时间）。用户批准暴露 TCP 8788 并添加安全组授权后执行。

## 1. 网络与暴露面

| 项 | 值 |
|---|---|
| 控制面 | 杭州 `i-bp1dx00nhy56mp5aofqf`，EIP **120.26.184.224** |
| 第二主机 | 北京 CentOS 7.9 `i-2zeezoit7p4nxpkyl0xy`，EIP **8.141.14.89** |
| 新增暴露 | 仅 TCP **8788**（mTLS）；安全组按用户配置的授权对象放行 |
| 控制台 | 8787 仍仅 `127.0.0.1`，未暴露 |
| 容器发布 | `127.0.0.1:8787->8787`、`0.0.0.0:8788->8788`；容器内 mTLS 监听 `0.0.0.0:8788` |
| IPv6 | 主机无全局 IPv6 地址；`[::]:8788` 监听不可从公网到达 |

外部可达性核验：从本机（出口 `36.225.64.196`，不在授权对象内）用 `curl` 访问 8788 与 8787 均超时；
CentOS 8.141.14.89 可建立 TLS 连接。建议在控制台复核安全组授权对象为 `8.141.14.89/32`。

## 2. 证书与身份

- CA：`/root/control-plane/pki/ca/ca.pem`；服务端证书 CN=`control-plane`（SAN 仍为回环，未加公网 IP）。
- 设备：`bj-centos79` 指纹 `0bda9ee3…382d`；`devbox` 指纹 `61894c24…8193`，均绑定后审批。
- 设备私钥在目标机 `/root/agent-pki/`（0700 目录、0600 文件），未进入仓库。

## 3. 执行结果

单主机（CentOS 公网 mTLS）：

```text
agent_run ok=true task=task-011fe983-72f8-4789-8bf0-9e4cdad12cf5
task status=succeeded；platform=centos 7 eol=true；pass 9 / fail 4 / unknown 1
报告 Markdown 可读（/api/v1/tasks/{id}/report?format=md）
```

双主机同一任务（Ubuntu 24.04 + CentOS 7.9）：

```text
task-d4790f2d-bbcc-4c08-9b61-752d4a247cad status=succeeded
devbox(ubuntu 24.04): pass 10 / fail 3 / unknown 1
bj-centos79(centos 7): pass 9 / fail 4 / unknown 1
```

## 4. 已知缺口

- Agent 以 `--once` 手动运行，未安装 systemd 常驻；目标机重启后不会自动回连。
- 服务端证书未含公网 IP SAN；Python Agent 关闭主机名校验所以可用，但 curl/openssl 严格校验会失败。
- TLS 层当前接受无客户端证书的握手（应用层对 `/api/v1/agent` 返回 401）；未改为 `rejectUnauthorized: true`。
- 未验证 IPv6 公网路径（主机无全局 IPv6）。
- 安全组由用户控制台配置，本仓库无其变更记录；本次仅能通过外部探测间接验证。

## 5. 回滚

```bash
# 控制面恢复回环
docker rm -f control-plane
docker run ... -p 127.0.0.1:8787:8787 -p 127.0.0.1:8788:8788 ...   # 见部署记录
# 安全组：删除 TCP 8788 规则
# 设备：控制台/API 撤销 devbox、bj-centos79
```
