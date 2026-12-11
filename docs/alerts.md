# 告警研判与降噪契约（Stage 4）

状态：**进行中**。已实现脱敏告警归一化与确定性降噪内核（模块级）；JSON/CSV 文件导入 CLI、模型研判、留出评估与控制台页面尚未实现。模型不参与删除或压制告警。

## 1. 输入与归一化

- 一期输入为脱敏 JSON/CSV 行；必需字段：`alert_id`、`source`、`rule_id`、`observed_at`（UTC `...Z`）、`host_id`、`severity`。
- 可选：`source_scope`（`loopback/private/public/unknown`）、`account_ref`、`title`。单行上限 16KB。
- 行级拒绝清单记录行号、错误类型与原因；重复导入按指纹判 `duplicate_input`，不进入降噪。
- 原始记录保存在 `alert.raw`，报告引用 `alert_id` 与指纹，不复制敏感正文。

## 2. 确定性降噪

| 机制 | 规则 | 记录 |
|---|---|---|
| 维护窗口 | 告警时间落在窗口内且主机匹配（窗口可只限定主机）；`medium/low/info` 抑制，`high` 默认保留 | 抑制项记 `maintenance_window` 与窗口 ID；高危记 `maintenance_window_high_severity` |
| 重复折叠 | 同一 `rule_id+host_id+account_ref+source_scope` 在 600 秒内的后续告警抑制，保留首条为代表 | `duplicate_window` + `duplicate_of`；高危不抑制，只标注 `duplicate_window_high_severity` |
| 实体关联 | 同一主机、1 小时内的保留告警聚为一组 | `group_id`、`kind=host`；不改变保留状态 |

- 所有输入告警都出现在 `records` 中，`decision` 为 `kept` 或 `suppressed`，`reason` 必填（保留项可为 null 或解释性原因）。
- 不提供“静默丢弃”；配置可调整窗口与高危策略，但默认 `suppress_high_severity=false`。

## 3. 指标

`metrics` 提供 `input/kept/suppressed/suppressed_by_reason/groups/high_severity_input/high_severity_kept`，均为绝对数与分母可直接引用；不使用单一“降噪百分比”作为结论。

## 4. 导入 CLI

```bash
python -m alerts.cli --input alerts.json --out report.json
python -m alerts.cli --input alerts.csv --format csv --maintenance windows.json --store decisions
```

- JSON 支持数组或 `{"alerts": [...]}`；CSV 用表头映射同名字段，空值视为 null。
- 报告只含 `alert_id/指纹/处置/理由` 与指标，不含原始正文；输入 SHA-256 写入 `--store/manifest.jsonl`。
- 相同输入（SHA-256 相同）且报告仍存在时直接返回已有结果（`idempotent=true`），不重复写 manifest。
- 退出码：0 处理完成（允许部分行被拒）；2 输入不可读或 JSON 非法。
- 原子写报告（临时文件 + `os.replace`）。

## 5. 已知限制与下一步

- 持久化仅为 manifest 级审计（输入指纹/计数/报告路径），未实现告警库、人工标签与重放查询。
- 未实现规则级 allowlist、节流（throttle）与跨主机关联；关联仅按主机与时间窗。
- 未接入模型研判（只允许对保留告警做解释与建议，不改变 `decision`）。
- 未做留出集评测（误抑制率、漏升级、人工队列变化）；真实告警数据未入库。
- 高严重度“永不抑制”是当前策略，生产启用前需用户确认阈值与例外。
