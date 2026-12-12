# 目标主机常驻 Agent 接入（历史记录）

> CentOS 7.9 上的旧安装流程于 2026-12-12 完成验证，随后停用。新主机使用[当前证据发布与调度架构](handoff-current.md)，不再按下文安装直连 Agent。

## 1. 网络前提

控制面 mTLS 默认只监听宿主回环（`127.0.0.1:8788`）。远程 Agent 直连需要：

1. 把控制面 mTLS 发布到可路由地址（容器内 `CONTROL_MTLS_HOST=0.0.0.0`，宿主端口发布/安全组需单独批准）；
2. 用 `--san` 把对外 IP/DNS 写入服务端证书（例如 `--san DNS:cp.example.internal --san IP:203.0.113.10`）；
3. 目标机出方向允许访问该端口；不在目标机保存控制面令牌。

未获批准时只能用本机回环或隧道验证。

## 2. 目标机准备（只读原则）

- 专用低权限账户（例如 `baseline-agent`），只读访问 `/proc`、`/etc` 与日志；
- Python 3.6+（CentOS 7.9 自带 3.6.8 已验证基线/日志采集兼容）；
- 目录：`/opt/agent-assessment`（代码只读）、`/var/lib/baseline-agent`（哈希参考）；
- 设备证书与私钥放在仅该账户可读的目录（`0600`）。

## 3. 注册与证书

```bash
# 在控制面侧签发（私钥只落在控制面受控目录，之后安全分发）
node tools/issue-cert.mjs --out-dir /root/control-plane/pki --host-id bj-centos79
# 注册时带指纹
curl ... /api/v1/devices/request -d '{"hostId":"bj-centos79","platform":"centos","agentVersion":"0.4.0","certificateFingerprint":"<sha256>"}'
# 审批
```

## 4. 启动

```bash
python3 -m baseline.agent_cli \
  --control-url https://<control-plane>:8788 \
  --host-id bj-centos79 \
  --key /etc/agent-assessment/bj-centos79.key \
  --cert /etc/agent-assessment/bj-centos79.pem \
  --ca /etc/agent-assessment/ca.pem \
  --interval 60
# --once 用于连通性验证；--max-runs N 用于批量验证
```

systemd 单元（示例，需按主机调整，**未安装**）：

```ini
[Unit]
Description=Baseline agent (read-only polling)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/agent-assessment
Environment=PYTHONPATH=/opt/agent-assessment
ExecStart=/usr/bin/python3 -u -m baseline.agent_cli --control-url https://<host>:8788 \
  --host-id bj-centos79 --key /etc/agent-assessment/bj-centos79.key \
  --cert /etc/agent-assessment/bj-centos79.pem --ca /etc/agent-assessment/ca.pem --interval 30
Restart=always
RestartSec=5
NoNewPrivileges=true
ProtectSystem=full
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

注意：

- CentOS 7 的 systemd 219 **不支持** `ProtectSystem=strict` 与 `ReadOnlyPaths`（会告警并忽略），因此用 `full`；
- Agent 以 root 运行：读取 `/etc/shadow` 做哈希与账号检查需要；单元已加 `NoNewPrivileges/ProtectSystem/ProtectHome/PrivateTmp`；
- 必须 `python3 -u`，否则 journal 中看不到轮询日志（stdout 缓冲）。


## 5. 验证与回滚

- 首次接入用 `--once`，确认控制面任务状态 `succeeded`、报告可读；
- 回滚：停用服务、在控制面撤销设备；不删除历史报告与证据；
- 文件哈希参考首次运行会生成 `/var/lib/baseline-agent/...`（由调用方指定路径时）。
