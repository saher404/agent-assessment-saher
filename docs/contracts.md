# 数据、判定与状态契约 v1

> **资产基线 v1**　本文保留早期 Compose 资产采样与判定契约。当前 `baseline-scanner` 执行[主机基线巡检](host-baseline.md)，部署和证据来源见[当前交接](handoff-current.md)。

应急数据采用独立的案件修订、证据组、研判和状态契约，详见[主机应急排查](host-triage.md)。两个模块以证据引用关联。

## 1. 从采集到报告

```text
受控宿主机 → 白名单采集器 → 不可变快照 / 变更记录
                                      ↓ 只读
定时器 → Guest 工作流 → OctoBus → baseline-evidence 实例
             ├─ 规则初判 → 已验证的模型通道 选择补证 → 经网关补取 → 再判定
             └─ 校验并事务提交 → SQLite → JSON / Markdown → 下一轮复核
```

主机时钟用 UTC。部署示例为每 5 分钟采样、每 15 分钟巡检，快照允许年龄默认 12 分钟，均可配置；12 分钟是演示运行的可用性参数，留有一次采样延迟余量。报告输出真实的采样年龄。迟到快照、未来时间戳超出配置的时钟容差、采样时钟异常均转待复核。

实时巡检每次选取最新批次，因此只对观测时点的状态给出结论。演示时应等第一轮定时报告落盘，再由操作者整改；下一轮取到修正后的采样才验证关闭。短于巡检周期的重建中间态可通过保存的快照 ID 走同一判定代码做离线回放，并在报告中标记为 replay。

## 2. 样本格式和资产清单

契约的机器可读版本由 T02 落为 `schemas/*.schema.json`。下面是一份可用于契约测试的最小结构示例。

```json
{
  "schema_version": 1,
  "snapshot_id": "lab-a-000042",
  "host_id": "lab-a",
  "seq": 42,
  "captured_at": "2026-12-08T02:05:00Z",
  "inventory_version": "lab-v1",
  "policy_version": "policy-v1",
  "collector_version": "1.0.0",
  "collection_status": "complete",
  "targets": [{
    "project": "demo",
    "service": "console",
    "coverage": {"identity":"known","ipv4":"observed","ipv6":"disabled_verified","replicas":"complete"},
    "expected_replicas": 1,
    "instances": [{
      "instance_ref": "replica-1-generation-b",
      "state": "running",
      "network_mode": "bridge_nat",
      "bindings": [{"container_port":8080,"protocol":"tcp","host_ip":"0.0.0.0","host_port":18080}]
    }]
  }]
}
```

- **来源与发布**　宿主采样器只读纳管资产的 Docker 运行态。读取 Compose 项目和服务标签、网络驱动及 gateway mode、容器状态和端口绑定；期望副本和允许的发布策略来自独立的资产清单。逐字段投影，禁用整份 inspect 落盘。IPv6 禁用、全部副本已枚举等断言各有采集依据并留在样本台账。
- **不可变性**　`(host_id, seq)` 唯一且序号跨重启递增。并发采集器在同主机互斥分配序号。内容写入同文件系统临时文件，写完并验证后原子发布，再原子推进本批次索引。摘要为已发布 UTF-8 原始 JSON 字节的 SHA-256，不包含自身摘要。同 ID 对应不同摘要是完整性错误。
- **缺失语义**　`collection_status` 为 `complete|partial|failed`；允许部分采集的 targets 明示缺项。`ipv4/ipv6` 为 `observed|disabled_verified|unknown`，`replicas` 为 `complete|partial|unknown`，`identity` 为 `known|unknown`。空 bindings 仅在受支持网络、身份和覆盖均已证实时表示观察到零项。快照批次失败时保留失败记录；查询 latest 要能显露最近失败，不能悄悄退回上次成功且标绿。
- **身份与策略**　`knowledge/assets.yml` 为每个 host/project/service 指定期望副本、容器端口、协议、稳定的 check ID 和允许的绑定集合。规则键绑定受控服务身份，不使用会随重建变化的容器 ID 或宿主动态端口。policy 版本不可覆盖，按版本从已发布配置读取；找不到匹配的版本时进入复核。
- **变更记录**　每条有 change ID、目标稳定身份、前后快照 ID、操作时刻、已知修改项和来源。只返回可脱敏的结构化事实。人工预期标签、正确答案及评测角色信息存放在离线评测目录，业务接口不提供这些字段。

### 快照字段补充与索引语义（T02 实施，`schema_version` 仍为 1）

- 顶层补充 `source`（`docker_cli|fixtures`）与 `clock_status`（`normal|backwards`）。`source` 保证构造样本不会被当成实测；`clock_status` 记录本批时间相对上一批是否回退，回退批次仍发布，但 `collection_status` 至少降为 `partial`。
- 目标补充 `check_id` 与 `coverage_reasons`：后者只在对应维度未定稿时出现，取值来自封闭枚举，不允许自由文本，避免把人工解释混进机器字段。
  - `identity`：`labels_missing`、`oneoff_container`、`network_unsupported`、`no_containers`
  - `replicas`：`replicas_missing`、`replica_extra`、`not_running`、`inspect_failed`、`no_containers`
  - `ipv4`：`docker_unavailable`、`inspect_failed`、`replicas_missing`、`network_unsupported`
  - `ipv6`：另有 `ipv6_unproven`
- **摘要外置**：快照 JSON 不含自身摘要；摘要为已发布字节的 SHA-256，记录在 `index/<host_id>.json` 与 `manifest.jsonl`。因此“同 ID 不同字节”可被 `--verify` 发现并报完整性错误。
- **索引语义**：`latest_snapshot_id/latest_seq/latest_sha256/latest_captured_at` 之外同时保留 `last_success` 与 `last_attempt`。最近一次失败必须在 latest 查询中可见，不允许悄悄回退到上一次成功并把结果标绿。
- `instance_ref` 形如 `replica-<n>`，按容器创建时间与 ID 稳定排序；不使用会随重建变化的容器 ID。`network_mode` 只有 `bridge|default|""` 记为 `bridge_nat`，其余记原名或 `other`，交由规则转人工。

## 3. 两个只读 RPC

包名 `baseline.v1`，服务名 `EvidenceService`，OctoBus service ID 为 `baseline-evidence`，instance 为 `lab-evidence`，capset 为 `baseline-reader`。使用以下 proto 轮廓作为公共契约；任何调整同时修改客户端、服务包与契约测试。

```protobuf
syntax = "proto3";
package baseline.v1;
service EvidenceService {
  rpc GetSnapshot(GetSnapshotRequest) returns (EvidenceBlob);
  rpc GetChangeRecord(ChangeRequest) returns (EvidenceBlob);
}
message GetSnapshotRequest {
  string host_id = 1;
  oneof selector { bool latest = 2; string snapshot_id = 3; string previous_of = 4; }
}
message ChangeRequest { string host_id = 1; string snapshot_id = 2; string project = 3; string service = 4; }
message EvidenceBlob { string evidence_id = 1; bytes json_utf8 = 2; string sha256 = 3; }
```

JSON 映射使用 lowerCamelCase，bytes 用 base64；`latest` 只接受显式 true。服务端按清单查 ID，校验 host、project、service 范围，拒绝客户端路径、跨主机 ID 和无选择器请求。按序号返回严格早于指定快照的前一批次。`GetChangeRecord` 返回与指定目标、快照关联的变更清单，已查无记录返回含空数组的有效证据包。找不到快照、输入不合法及存储不可用分别返回可区分的 RPC 错误。

业务地址为 `POST /capsets/baseline-reader/connect/lab-evidence/baseline.v1.EvidenceService/GetSnapshot` 和同前缀的 `GetChangeRecord`。请求使用 JSON Content-Type 及 capset Bearer 凭据。客户端验证大小、解码、摘要、schema、证据 ID 和主机匹配。每次传输使用新的 call ID；同一逻辑运行保持应用 run ID。默认单次 5 秒，短暂网络故障仅对只读方法重试一次；认证、权限、解析和摘要错误直接归类。参数和响应大小上限记录在配置与边界测试中。

## 4. 可执行规则与状态转换

一个资产检查项可选择 `no_host_publish`（任何宿主发布均违规）或 `ipv4_loopback_only`（允许零条发布或仅绑定 127.0.0.1，且禁止 IPv6 发布）。允许的端口与协议由资产策略指定；服务可用性独立于“是否超范围发布”。Dockerfile 的 EXPOSE 或 Compose 的 expose 只能提供声明证据。核查对象以容器端口和协议选择；同服务的其他管理端口通过独立检查项纳管。

| 规则 ID | 触发条件 | 判定与证据 |
|---|---|---|
| R01 发布范围 | 当前、可信的目标实例属于已支持网络，观察到明确越界的实际绑定 | `VIOLATION`；记录实例、地址、端口、协议、策略及运行态字段。即使其他副本未知，这个已证实的违规仍成立 |
| R02 覆盖完整 | 身份、地址族、网络类型、采样新鲜度或期望副本覆盖不足，且没有可归属的明确违规 | `REVIEW`；列出缺失的维度。host 网络、不可判定的 routed 模式及未知身份不得按“无端口映射”通过 |
| R03 合规确认 | 同一纳管项运行、所有期望副本均覆盖、所有相关绑定满足策略、两种地址族均有观察或已验证禁用 | `PASS`；附最新快照及覆盖引用。期望或观察到零个运行副本时转 `REVIEW` |
| R04 整改确认 | 已有打开的发现，收到同一资产和检查项的较新、策略可比且 R03 通过的完整快照 | 关闭原发现，关联前后证据。采集中断、容器暂时消失、身份变化不明时保留打开状态 |

规则文件存放 ID、版本、适用条件、参数、依据样本和执行器标识。执行器从固定注册表取，规则文件可开关；无效注册或规则文件未加载应在启动时失败。测试读取同一份规则文件；移除规则的评估必须走同一执行器。检查项 `verdict`、问题生命周期和一次运行的完成状态分别存储。

| 原有发现 | 新观测 | 数据库结果 |
|---|---|---|
| 无 / 已关闭 | 可信 VIOLATION | 建立一期发现；再次出现时生成新周期并关联上一期 |
| 已打开 | VIOLATION / REVIEW | 更新违规证据，或记录缺证理由；保留同一期发现 |
| 已打开 | 满足 R04 的 PASS | 关闭该期，并记录闭环证据对 |
| 任意 | 完全相同的决策键 / 更旧序号 | 返回已提交结果，或记录历史观测；保持当前状态 |
| 任意 | 策略更版、资产移除、模型或网关故障 | 记录复核或不完整运行，保留原发现；人工确认策略迁移后再比较 |

**存储约束。** 资产键至少含 host、project、service、check ID、container port、protocol。决策幂等键为资产键＋snapshot ID＋policy version＋rules version。活动发现按资产建部分唯一索引。写入时在一个 SQLite 事务内重读水位、插入决策、更新开闭状态、登记报告待生成；数据库与报告卷位于持久化本机存储。崩溃发生于事务前则重做，发生于提交后则从已提交数据恢复报告。JSON/Markdown 通过临时文件原子替换。已有成功决策可直接重放；未完成尝试保留独立 attempt ID，允许重新取证/调用模型后提交。离线回放、消融与生产分库。

## 5. 模型契约

模型分两段调用；两段都只接收代码生成的脱敏事实，输出均过 schema 与业务一致性校验。

**第一段：补证规划。** 输入为脱敏事实、程序初判、允许动作与可引用证据 ID；输出：

```json
{"action":"read_previous","reason":"需要核对同一服务在重建前的覆盖范围","evidence_ids":["lab-a-000042"],"missing":["previous_snapshot"]}
```

允许 `summarize|read_previous|read_change|human_review`。应用核验 action 属于本轮允许集合、引用是已有证据；URL、命令、自由方法名均非该结构输入。补证由代码执行，最多一轮，之后重新运行确定性判据。

**第二段：结构化研判（2026-12-10 起）。** 规则与生命周期已落库后，模型读取检查项、绑定、覆盖、规则初判、发现迁移和 `known_limitations`，输出：

```json
{"summary":"...","priority":"P1","confidence":"high","findings":[{"asset_key":"...","exposure":"confirmed_out_of_policy","analysis":"...","business_impact":"...","false_positive_risk":"low","recommended_action":"...","evidence_ids":["lab-a-000042"]}],"cross_finding_notes":[],"next_steps":["..."],"limitations":["公网可达性未核验"]}
```

契约见 `schemas/baseline-analysis.schema.json`。代码额外校验：`findings` 的 `asset_key` 集合与输入检查项完全一致；`exposure` 与代码 verdict 一致（VIOLATION→confirmed/possible，PASS→compliant/indeterminate，REVIEW→possible/indeterminate）；证据 ID 必须来自输入。研判失败只记录 `analysis_error`，不改变已提交的规则结论与发现状态。

应急的第二段契约见 `schemas/triage-analysis.schema.json`：除证据引用子集外，还校验 `impact_assessment.level=confirmed` 仅当代码也是 confirmed；`proposed_verdict` 与代码不同时 `verdict_alignment.agrees` 必须为 false 且 `comment` 说明分歧。

模型不能填写最终合规状态、伪造新证据或改变资产范围；研判文本只进入报告的“模型研判”章节，最终 verdict 与生命周期仍由代码决定。补到的历史只能解释上下文，不能替代当前合规证据。无效 JSON、超时和越权动作在规划段使运行标为 `incomplete`；在研判段只标记分析不可用，报告仍从已提交事实生成。

## 6. 报告与追溯

- JSON 保存 `app_run_id, attempt_id, started_at, finished_at, run_status, trigger_context, snapshot_id, snapshot_sha256, policy_version, rules_version, findings, rpc_calls, model_call, model_calls, model_analysis, analysis_error`。正常检查项含 `asset_key, verdict, lifecycle, rule_ids, evidence_refs, observed, expected, missing, next_action`。首次取数就失败时快照字段可空，同时必须给出失败原因。`model_analysis` 为模型研判原文（经分析 schema 校验），`analysis_error` 只在研判不可用时出现。
- `evidence_refs` 为“证据 ID + JSON Pointer”，指向不可变快照或变更记录。写入结果前解析引用并验证字段；同一事实有冲突时保留两条来源。报告 Markdown 显示同一份 JSON 的关键字段。
- 每次 RPC 日志带 app run ID、call ID、方法、状态、耗时和响应证据 ID；通过安全的 User-Agent 关联 OctoBus 同一条 access.log。每次模型调用保存应用调用 ID、模型标识、开始/结束时间、结果类别、供应商响应 ID（若提供）。外层 scheduler 的时间、sandbox/cell ID 和命令输出关联到 app run ID。报告不得把命令 cell ID 写成模型响应 ID。
