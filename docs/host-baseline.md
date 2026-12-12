# 主机基线巡检与报告契约

**当前范围（2026-12-12）**　`lab-a`（杭州 Ubuntu 24.04 控制宿主机）与 `bj-centos79`（北京 CentOS 7.9 目标机）均已完成 [15 条规则的真实巡检和深度分析](evidence/stage9-baseline-deep-analysis.md)。独立 Ubuntu 目标机接入与 Debian 真机验证仍待完成。

1. 采集端按授权范围发布主机快照。BFF 通过 `agent-compose scheduler` 调度 `baseline-scanner`。浏览器请求不会直接读取主机证据。
2. [Guest 工作流](../agent/host-baseline/main.mjs)经 OctoBus 只读获取快照，调用[规则引擎](../baseline/rules.py)判定，再在 Guest 内调用模型生成研判和建议。模型不改变规则结果。
3. Guest 写出 Markdown 和 JSON 报告，BFF 只读展示。执行成功表示流程已完成，具体风险看逐条判定和研判结论。

## 1. 平台矩阵

| 发行版 | 识别 | 采集适配 | 说明 |
|---|---|---|---|
| Ubuntu | `ID=ubuntu` | dpkg / systemd / sshd | 支持 |
| Debian | `ID=debian` | dpkg / systemd / sshd | 支持 |
| CentOS 7.9 | `ID=centos`, `VERSION_ID=7` | rpm / systemd / sshd | 兼容接入；**EOL**：报告必须提示已停止维护，不得暗示仍有厂商更新 |

无法识别发行版时，OS-001 返回 `unknown`。已识别但不受支持的系统返回 `fail`。不适用于已知平台家族的检查返回 `not_applicable`。

## 2. 证据模型

下例为采集端证据结构示意，省略部分字段。Guest 从 OctoBus 返回的快照读取 `facts`。

```text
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

基础状态为 `pass / fail / unknown / not_applicable`。**未知与采集失败不得记为通过**。规则引擎传入有效例外策略时还可产生 `excepted`，表示已接受的风险。当前 Guest 调用只传入主机事实，未加载本地例外策略或哈希参考文件。

## 4. 报告

`evaluate(evidence)` 输出：`rules_version`、`platform`、`coverage`、`findings[{rule_id,title,status,severity,detail,evidence}]`、`counts`、`eol`。每条 finding 带事实字段指针（`facts.*`），便于回溯证据。

### 4.1 线上研判与试行评分

规则明细还包括观测值、期望值、风险、修复建议和验证方式。Guest 校验[模型输出结构](../schemas/host-baseline-analysis.schema.json)与引用的规则编号。线上 `model_analysis.overall_risk` 采用低、中、高、严重四档定性评级，P0/P1/P2 表示整改优先级。

模型调用失败或输出无效时，Guest 使用 `fallbackAnalysis` 并标记「规则兜底」。按下列顺序取第一条满足的条件。

| 条件 | 兜底等级 |
|---|---|
| 至少一条高危检查未通过 | 高风险 |
| 仍有其他未通过项，或存在未知项 | 中风险 |
| 无未通过项且无未知项 | 低风险 |

[X21 百分制试行标准](baseline-risk-scoring.md)仍待校准和接入。两台主机的分值见[历史试算](evidence/baseline-risk-scoring.md)，线上模型和兜底逻辑均未使用试行分数。

### 4.2 运行编号与报告编号

BFF 按文件主名合并 Markdown 与配套 JSON。对成功的基线运行，同时核对调度结果中的报告文件名与 Guest `app_run_id`，匹配后才提供「查看报告」和运行编号检索。报告列表显示主机、研判来源、等级和摘要。匹配不唯一或缺少必要字段时保留文件，显示「未关联」。详见 [X20 验证记录](evidence/bff-run-reports.md)。

## 5. 采集工具与历史 Agent 流程

> 下述认领和回传流程以及第 5.3、5.4 节仅作历史记录。旧控制面和常驻 Agent 已停用，请按[当前架构](handoff-current.md)接入主机。第 5.1、5.2 节描述本地采集与规则模块。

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

## 5.3 Agent 与控制面 mTLS（历史）

- `https_transport` 使用设备客户端证书 + CA 校验访问控制面 mTLS 端口；主机名校验关闭（依赖 CA 与证书指纹绑定），
  `certfile/keyfile` 参数顺序已修正并用真实证书验证。
- Agent 只处理 `workflow=baseline`：认领到 `alert`/`host-triage` 等其它任务时回传 `failed` +
  `errorClass=unsupported_workflow`，不采集、不伪造结果（其它执行器负责相应工作流）。
- 端到端测试 `tests/test_control_agent_mtls_e2e.py`：签发服务端/设备证书 → 注册绑定指纹 → 审批 → mTLS 认领 →
  固定采集 → 回传 → 任务 `succeeded`；未绑定证书返回 `unauthenticated`。
- 旧控制面已退出产品路径，保留上述实现与测试说明供追溯。

## 5.4 常驻入口（历史）

```bash
python3 -m baseline.agent_cli --control-url https://<host>:8788 --host-id lab-a \
  --key k.pem --cert c.pem --ca ca.pem --interval 60
```

- 只处理 `workflow=baseline`；输出仅 `ok/idle/error_class/task_id`，不含凭据与原始事实；
- `--once` 单次验证、`--max-runs N` 有限轮、异常不退出循环；
- 旧接入流程曾在 CentOS 7.9 验证，见[历史接入记录](agent-onboarding.md)。

## 6. 已知限制

- 两台主机的 FILE-002 均缺少参考基线，当前为 `unknown`。首轮留存参考值与后续复核须单独验收。
- 15 条检查只覆盖上述规则。文件哈希用于识别漂移，不能还原内容变化。基线报告未提供跨期整改趋势，登录线索另走[主机应急排查](host-triage.md)。
- CentOS 7.9 已停止维护。报告可给出整改和迁移建议，系统不自动修改主机。
