# 杭州 → 北京受控 SSH 证据通道（2026-12-12）

## 1. 设计

```text
杭州控制面主机                         北京 CentOS 7.9
/root/.ssh/agent-evidence_ed25519  ──►  authorized_keys（from + restrict + command）
   │                                        │
   └─ bj-evidence-pull.sh ── ssh ──► agent-evidence-export（forced command）
        baseline / triage / case            │
        ◄──────── tar.gz 证据 ──────────────┘
   写入 /var/lib/baseline-collector、/var/lib/host-triage
```

- 不新增公网端口，不开放交互 shell；
- 北京侧 SSH 端口 22 仅接受该专用密钥，且 key 绑定 `from="120.26.184.224"`；
- `authorized_keys` 使用 `restrict,command="/usr/local/sbin/agent-evidence-export"`；
- 杭州侧使用固定 `known_hosts`（ED25519 `SHA256:UqYFxg3loDxW3zXFzWwlBySLG0sZEcddH2IbFPfevpY`）。

## 2. 北京侧导出器

`/usr/local/sbin/agent-evidence-export` 只接受：

| 请求 | 行为 |
|---|---|
| `baseline` | 运行主机基线采集（`collector.publish_host_baseline`），输出 snapshots/index tar |
| `triage` | 输出 `cases/bj-centos79`、`evidence/bj-centos79`、`index/bj-centos79.json` |
| `case <base64-json>` | 校验 host_id/case_id/window，采集案件证据后输出 tar |

其它请求（包括 `id`、shell 命令）返回 `unsupported request`，退出码 2。

## 3. 杭州侧操作

```bash
# 拉基线 + 案件（timer 每 15 分钟执行）
bash deploy/bj-evidence-pull.sh all

# 发布一个北京案件（JSON 必须 host_id=bj-centos79）
bash deploy/bj-publish-case.sh /tmp/case.json

# 触发 Guest（需在 scheduler 中带 host_id）
docker exec -w /data/work agent-compose agent-compose \
  scheduler run host-triage --json --payload '{"host_id":"bj-centos79"}'
```

## 4. 实测

```text
HZ->BJ:22 ok；BJ->HZ:22/46443 blocked（未改安全组）
baseline export: tar 包含 snapshots/bj-centos79、index/bj-centos79.json
shell deny: ssh ... id -> exit 2（forced command 拒绝）
pull: snapshot bj-centos79-000005，collection_status=complete
case: IR-20261212-BJ2 rev2 seq2（auth 8 / activity 20）
Guest: succeeded 39.9s，报告 tr-IR-20261212-BJ2-2-triage-rules-v1.json（insufficient）
timer: agent-bj-evidence-pull.timer every 15m
```

## 5. 安全边界与后续

- 专用密钥仅杭州 root 可读；北京侧 key 不能开 shell、不能转发端口/X11/agent；
- 导出器只读证据卷，不写杭州以外的状态；
- 建议：每 90 天轮换密钥、把 `from` 固定为杭州 EIP、监控 SSH 失败；
- 北京 `/opt/agent-assessment` 代码需随采集器更新同步（当前为发布版本）。
