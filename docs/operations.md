# 旧控制面与 Agent 运维手册（历史记录）

> 杭州 `control-plane` 和北京常驻 Agent 已停用。以下命令仅用于追溯旧部署。现行服务核对见[当前交接](handoff-current.md)，控制台验证见 [BFF 部署说明](deploy-bff.md)。

## 1. 健康检查

```bash
curl -fsS http://127.0.0.1:8787/healthz          # 控制面
docker ps --filter name=control-plane            # 容器与端口
systemctl is-active baseline-agent               # 目标机 Agent（CentOS）
journalctl -u baseline-agent -n 5 --no-pager     # 最近轮询日志
```

设备“最近心跳”（`lastSeenAt`）应每 30 秒左右刷新；超过 2 个轮询周期为空/陈旧即需排查网络、证书或服务状态。

## 2. 备份（`tools/backup_control_plane.py`）

```bash
cd /root/agent-assessment
python3 tools/backup_control_plane.py \
  --db /root/control-plane/data/control.db \
  --out /root/control-plane/backups \
  --pki /root/control-plane/pki \
  --tokens /root/control-plane/tokens.json \
  --keep 7
```

- 使用 SQLite 在线备份 API（WAL 下安全），对副本执行 `PRAGMA integrity_check`；
- 备份目录 `0700`，数据库/令牌/私钥副本 `0600`；`manifest.json` 记录 SHA-256 与大小；
- `--keep 7` 只保留最近 7 份；清理依据目录名时间戳；
- **定时备份尚未配置**（需批准新增 systemd timer/cron）。

恢复（会中断服务）：

```bash
docker stop control-plane
cp /root/control-plane/backups/control-plane-<时间>/control.db /root/control-plane/data/control.db
chmod 600 /root/control-plane/data/control.db
docker start control-plane
curl -fsS http://127.0.0.1:8787/healthz
```

## 2.1 浏览器远程访问

- 默认控制台仅 `127.0.0.1:8787`；
- 如需从本机直连，使用 HTTPS 监听 **46443**（可配置，见 [部署手册](deploy-control-plane.md) §2.1），安全组只放行本机出口 IP；
- 浏览器首次会提示 CA 未知，确认证书 SAN 含 `120.26.184.224` 后再继续。

## 3. 暴露面与回滚

- 公网仅 TCP 8788（mTLS，TLS 层强制客户端证书），安全组应保持只允许目标主机 IP；
- 8787 只绑 `127.0.0.1`，不对外；
- 回滚：安全组删除 8788；容器恢复 `-p 127.0.0.1:8788:8788`；停用目标机 Agent；撤销设备。

## 4. 证书与轮换

- 服务端/设备证书默认 90 天；**自动续期与 CRL 未实现**；
- 轮换设备证书：`tools/issue-cert.mjs --host-id <host>` → 控制台“轮换证书”填新指纹 → 更新目标机文件 → 重启 Agent；
- 服务端证书重签后需重启 `control-plane`，并保留 `--san` 中的对外 IP。

## 5. 日志与磁盘

- `control-plane` 容器日志使用 Docker 默认 json-file，**未设置轮转上限**，长期运行需加 `--log-opt max-size=50m --log-opt max-file=3`；
- Agent 日志走 journald，按系统策略轮转；`journalctl --vacuum-time=30d` 可手动收缩；
- 备份与报告目录定期检查磁盘占用。

## 6. 已知缺口

- 无内置 TLS 反向代理/公网 HTTPS；控制台仅本机可访问；
- 单进程 SQLite，多实例需行级 CRUD 与共享会话；
- 无告警推送；心跳需人工或外部监控读取。
