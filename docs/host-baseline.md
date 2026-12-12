# 全主机基线契约（Stage 2）

状态：**进行中**。已实现 Ubuntu/Debian 与 CentOS 7.9 的只读采集与规则判定（模块级）；尚未接入控制面任务、未在真实目标主机运行、未实现例外管理/趋势/修复。

## 1. 平台矩阵

| 发行版 | 识别 | 采集适配 | 说明 |
|---|---|---|---|
| Ubuntu | `ID=ubuntu` | dpkg / systemd / sshd | 支持 |
| Debian | `ID=debian` | dpkg / systemd / sshd | 支持 |
| CentOS 7.9 | `ID=centos`, `VERSION_ID=7` | rpm / systemd / sshd | 兼容接入；**EOL**：报告必须提示已停止维护，不得暗示仍有厂商更新 |

未知发行版返回 `not_applicable`/`unknown`，不按 Debian 规则静默套用。

## 2. 证据模型

```json
{
  "schema_version": 1,
  "host_id": "lab-a",
  "agent_version": "0.4.0-stage2",
  "collected_at": "...",
  "facts": {
    "platform": {"id":"ubuntu","version":"24.04","family":"debian","supported":true,"eol":false},
    "ssh": {"status":"ok","effective":{"permitrootlogin":"no","passwordauthentication":"no"}},
    "accounts": {"status":"ok","uid0_accounts":["root"],"empty_password_accounts":[]},
    "cron": {"status":"ok","entries":[...],"world_writable":[]},
    "services": {"status":"ok","enabled":["ssh.service"]},
    "listeners": {"status":"ok","non_loopback":[{"proto":"tcp","local":"0.0.0.0:22"}]},
    "disk": {"status":"ok","root_use_percent":53},
    "packages": {"status":"ok","manager":"dpkg","count":2},
    "kernel": {"status":"ok","randomize_va_space":2,"ip_forward":false,"protected_hardlinks":true},
    "firewall": {"status":"ok","manager":"ufw","active":true},
    "files": {"status":"ok","entries":[...],"world_writable":[]},
    "processes": {"status":"ok","scanned":120,"suspicious":[{"pid":5,"kind":"deleted_executable"}]},
    "file_hashes": {"status":"ok","hashes":{"/etc/passwd":"<sha256>","/etc/ssh/sshd_config":"<sha256>"}}
  },
  "coverage": {"platform":"ok","ssh":"ok","accounts":"ok","kernel":"ok","firewall":"ok","files":"ok"}
}
```

- 采集只执行固定命令清单（`baseline/collect.py` 的 `COMMANDS`），不接受任意命令或路径。
- 命令失败/缺失 → 对应域 `missing`/`error`；`shadow` 不可读 → `accounts=partial`（不等于“无空口令”）。
- 不采集环境变量、命令行明文、私钥内容与无关文件正文；监听端口只留协议/地址，不抓包。

## 3. 规则与状态

| 规则 | 判定 |
|---|---|
| OS-001 操作系统受支持 | 支持且未 EOL → pass；EOL/不支持 → fail；无法识别 → unknown |
| SSH-001 禁止 root 直接登录 | `permitrootlogin=no/prohibit-password` → pass；`yes` → fail；缺失 → unknown |
| SSH-002 关闭口令认证 | `passwordauthentication=no` → pass；`yes` → fail |
| AUTH-001 无空口令账户 | 无 → pass；有 → fail；shadow 不可读 → unknown |
| AUTH-002 UID 0 仅 root | 是 → pass；额外 → fail；passwd 缺失 → unknown |
| CRON-001 定时任务目录不可全局写 | 无 world-writable → pass；有 → fail；不可读 → unknown |
| SVC-001 未启用明文远程管理 | 无 telnet/ftp 等 → pass；启用 → fail；清单缺失 → unknown |
| RES-001 根分区容量 | <90% → pass；≥90% → fail；不可用 → unknown |
| KRN-001 地址空间随机化 | `randomize_va_space>=2` → pass；更低 → fail；不可用 → unknown |
| KRN-002 未开启 IPv4 转发 | `ip_forward=0` → pass；`1` → fail（非路由器主机） |
| FW-001 主机防火墙已启用 | Debian 家族看 ufw、RHEL 家族看 firewalld；active → pass；inactive → fail；工具缺失 → unknown |
| FILE-001 敏感文件不可全局写 | `/etc/passwd`、`/etc/shadow`、`sshd_config`、`sudoers` 均无 world-writable → pass；否则 fail |
| FILE-002 关键文件哈希与参考一致 | 首次运行用 `--hash-reference` 创建参考；之后比较 `passwd/shadow/group/sshd_config/sudoers/crontab` 的 SHA-256，变化或缺失 → fail；无参考 → unknown |
| LOG-001 审计子系统已启用 | `auditd active` → pass；`inactive/failed` → fail；命令不可用 → unknown；报告附 `journalctl --disk-usage` 与 `/var/log/audit` 是否存在 |
| PROC-001 无可疑可执行路径的进程 | 只读扫描 `/proc/*/exe`；从 `/tmp`、`/var/tmp`、`/dev/shm` 或已删除文件启动 → fail；只记录分类与 PID，不保存完整路径/命令行；`/proc` 不可读 → unknown |

状态集合：`pass / fail / unknown / not_applicable`。**未知与采集失败不得记为 pass**；规则不适用于该平台家族时显式 `not_applicable`。

## 4. 报告

`evaluate(evidence)` 输出：`rules_version`、`platform`、`coverage`、`findings[{rule_id,title,status,severity,detail,evidence}]`、`counts`、`eol`。每条 finding 带事实字段指针（`facts.*`），便于回溯证据。

## 5. Agent 流程

`baseline/agent.py` 提供 Agent 侧闭环：`claim`（认领主机任务）→ 只读采集与规则判定 → `report` 回传结果摘要。

- 传输层可注入；部署时用 `https_transport(...)` 携带设备客户端证书访问控制面。
- 结果只含 `rules_version`、平台摘要（含 `eol`）、`counts` 与最多 20 条 `{rule_id,status}`，**不回传原始事实或日志**；控制面单次结果上限 8KB。
- 认领 404 → 空闲退出，不上报；403/401 → 返回错误类型，不上报；采集异常 → 上报 `failed` 且 `errorClass=internal`，不静默退出。
- 规则出现 `fail` 不代表任务失败：任务状态只表示执行是否完成，判定在结果摘要中。

## 5.1 本机采集 CLI

```bash
python -m baseline.run --host-id devbox --out /tmp/devbox-evidence.json --print-summary
```

- 只接受 `baseline/collect.py` 固定命令清单；未知命令拒绝；缺失/超时/非零退出分别归 `missing`/`error`。
- 完整证据只写 `--out`（受控主机）；终端摘要只含平台、覆盖、规则计数与规则状态，不含原始字段。
- 已在 Ubuntu 24.04 开发机真实执行：11/11 域覆盖、pass 9 / fail 3（SSH-001 root 登录、KRN-002 ip_forward、FW-001 ufw 未启用），见 [证据](evidence/stage2-devbox.md)。

## 5.2 角色与例外

真实运行暴露了“主机角色差异”问题（Docker 主机需要 ip_forward、边界依赖云安全组的主机不启用 ufw）。新增
`baseline/exceptions.py`：

- 例外文件为 `host_id -> {role, exceptions[{rule_id, reason, owner, expires_at}]}`（示例：
  `knowledge/baseline-profiles.example.json`）；未知规则、缺责任人、非法/过期日期、重复规则直接报错。
- 例外**只降级 `fail` 为 `excepted`**；`unknown`（采集不足）不能被例外掩盖，避免用例外“洗白”缺证。
- 到期自动失效：保留 `fail` 并标记 `exception_expired`，报告 `exceptions.expired` 列出需清理项。
- 报告含 `exceptions.applied/expired/notes`；CLI 通过 `--profile-file` 应用（`python -m baseline.run ... --profile-file profiles.json`）。
- 例外是人工确认的风险接受，不是规则通过；季度复核仍要重新评估。
- 文件哈希参考：`python -m baseline.run --hash-reference /path/hashes.json` 首次生成，之后每次比较；
  参考文件只含路径与 SHA-256，不含文件内容，应放在受控路径。

## 5.3 Agent 与控制面 mTLS

- `https_transport` 使用设备客户端证书 + CA 校验访问控制面 mTLS 端口；主机名校验关闭（依赖 CA 与证书指纹绑定），
  `certfile/keyfile` 参数顺序已修正并用真实证书验证。
- Agent 只处理 `workflow=baseline`：认领到 `alert`/`host-triage` 等其它任务时回传 `failed` +
  `errorClass=unsupported_workflow`，不采集、不伪造结果（其它执行器负责相应工作流）。
- 端到端测试 `tests/test_control_agent_mtls_e2e.py`：签发服务端/设备证书 → 注册绑定指纹 → 审批 → mTLS 认领 →
  固定采集 → 回传 → 任务 `succeeded`；未绑定证书返回 `unauthenticated`。
- 生产启用需在控制面挂载 PKI 目录并设置 `CONTROL_MTLS_*`，云端当前未启用。

## 5.4 常驻入口

```bash
python3 -m baseline.agent_cli --control-url https://<host>:8788 --host-id lab-a \
  --key k.pem --cert c.pem --ca ca.pem --interval 60
```

- 只处理 `workflow=baseline`；输出仅 `ok/idle/error_class/task_id`，不含凭据与原始事实；
- `--once` 单次验证、`--max-runs N` 有限轮、异常不退出循环；
- 安装步骤与网络前提见 [agent-onboarding.md](agent-onboarding.md)（**未在任何目标机安装**）。

## 6. 已知限制

- 覆盖上表 14 项；进程启动项详情、用户登录历史、文件内容变更审计（仅哈希漂移）尚未实现。
- 已在自有 Ubuntu 24.04 开发机完成只读真实验证（见证据）；Debian 与 CentOS 7.9 尚无真实主机证据。
- 已实现主机角色/例外（负责人/到期日/过期留痕）；历史趋势与差异对比、修复建议生成未实现。
- 不执行任何整改动作；结果只读。
- CentOS 7.9 的 EOL 是事实，不是配置错误；报告需同时给出迁移建议（后续实现）。
