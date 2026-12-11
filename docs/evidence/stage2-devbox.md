# Stage 2：Ubuntu 24.04 真实主机只读基线（开发机）

2026-12-11（上海时间）。执行方：本 Agent。对象：项目自有云开发机（`i-bp1dx00nhy56mp5aofqf`，Ubuntu 24.04，非考官目标、非生产业务机）。
执行方式：在云机工作树运行 `python3 -B -m baseline.run --host-id devbox --out /tmp/devbox-evidence.json --print-summary`，只读命令清单，未修改任何系统配置。

## 1. 结果摘要

| 项 | 值 |
|---|---|
| 平台识别 | `ubuntu 24.04`，family=`debian`，EOL=false |
| 采集覆盖 | 13/13 域 `ok`（platform/ssh/accounts/cron/services/listeners/disk/packages/kernel/firewall/files/processes/file_hashes） |
| 规则计数 | 首次（生成参考）：pass **10** / fail **3** / unknown **1**；第二次：pass **11** / fail **3** |
| 证据文件 | `/tmp/devbox-evidence.json`（仅留在受控主机，未入库） |

逐条状态：

```text
OS-001 pass   SSH-001 fail   SSH-002 pass   AUTH-001 pass
AUTH-002 pass CRON-001 pass  SVC-001 pass   RES-001 pass
KRN-001 pass  KRN-002 fail   FW-001 fail    FILE-001 pass
PROC-001 pass  FILE-002 unknown→pass（首次生成参考，第二次比对一致）
```

## 2. 失败项的现场解释（只读观察，未整改）

| 规则 | 观察 | 说明 |
|---|---|---|
| SSH-001 | `PermitRootLogin=yes` | 与该机当前管理方式一致（Workbench/root 直连）；属真实偏差，不是采集误判 |
| KRN-002 | `net.ipv4.ip_forward=1` | Docker 主机常见默认；对“非路由器主机”策略而言属实，需按主机角色配置例外 |
| FW-001 | ufw 未启用 | 该机边界依赖云安全组；规则按“主机防火墙”判定，因此 fail 属实。安全组状态不在本规则内 |

进程域：`/proc/*/exe` 全部可读，未发现从 `/tmp`、`/var/tmp`、`/dev/shm` 或已删除文件启动的进程，`PROC-001=pass`。

文件哈希：首次 `--hash-reference /tmp/devbox-hashes.json` 生成参考（该次 FILE-002=unknown），第二次比较一致（FILE-002=pass）。参考文件仅含路径与 SHA-256，留在受控主机，未入库。

结论：规则在真实 Ubuntu 上产生了可解释的通过/失败，未出现“采集失败被判 pass”的情况；也说明后续需要“角色/例外”机制（路由器、仅依赖安全组的主机）来避免长期噪声。

## 3. 限制

- 仅验证 Ubuntu 24.04；Debian 与 CentOS 7.9 尚无真实主机证据（CentOS 7.9 需用户授权的测试机）。
- 未验证 `ufw` 存在但未启用的告警与 firewalld 路径（该机为 ufw 工具、未启用）。
- 未执行整改；未把原始证据（含主机名/包列表等）提交到仓库。
- 该机不是考官验收目标，本记录只证明采集与规则在真实 Linux 上可运行。

## 4. 复跑命令

```bash
cd /root/agent-assessment
python3 -B -m baseline.run --host-id devbox --out /tmp/devbox-evidence.json --print-summary
```
