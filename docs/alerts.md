# 告警研判与降噪契约（Stage 4）

**按用户决定暂停。** 已有归一化、降噪、导入、决策库、模型研判模块和[构造样本评测](evidence/stage4-alerts-eval.md)。真实盲测仍缺人工复核数据。模型不参与删除或压制告警。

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
python -m alerts.cli --input alerts.json --out report.json --db decisions/alerts.db
```

- JSON 支持数组或 `{"alerts": [...]}`；CSV 用表头映射同名字段，空值视为 null。
- 报告只含 `alert_id/指纹/处置/理由` 与指标，不含原始正文；输入 SHA-256 写入 `--store/manifest.jsonl`。
- 相同输入（SHA-256 相同）且报告仍存在时直接返回已有结果（`idempotent=true`），不重复写 manifest。
- 退出码：0 处理完成（允许部分行被拒）；2 输入不可读或 JSON 非法。
- 原子写报告（临时文件 + `os.replace`）。
- `--db` 把本批决策写入 SQLite 决策库；同一输入 SHA-256 已存在且报告仍可读时直接返回 `idempotent=true`，不重复落库。
- `--truth truth.json` 启用评测模式（`alert_id -> suppress|keep`），输出带分母的误抑制/漏抑制指标；
  `--out` 写指标 JSON（不含逐条 records）；真值非对象或为空时退出码 2。

## 5. 决策库（`alerts/store.py`）

- SQLite 保存批次（输入 SHA-256 幂等）、告警决策（`decision/reason/duplicate_of/group_id`）与原始告警 JSON；数据库须留在受控主机，不入仓库/报告。
- 同一批次重复导入直接返回 `idempotent`；不同批次包含已存在 `alert_id` 时不重复插入。
- 人工标签：`true_positive / false_positive / benign / unknown`，记录操作者、备注与时间。
- 撤销抑制：`override(alert_id, decision, operator, reason)` 更新当前决策并写历史；原始告警与旧决策记录不删除。
- `list_alerts(host_id/decision/severity)` 支持按主机、处置与严重度过滤。
- 尚未接入 CLI（导入仍只写 manifest 与报告）与控制台；SQLite 为单进程写入。

## 6. 模型研判（`alerts/review.py`）

- 输入只含已保留告警的脱敏事实（规则/主机/严重度/时间/来源范围）与分组，最多 50 条；不含原始日志。
- 模型输出必须经结构校验：`alert_id` 必须来自输入（否则 `fabricated_evidence`）、`verdict` 限于
  `true_positive/false_positive/benign/uncertain`、禁止输出 `decision/suppressed` 等决策字段、
  处置建议必须 `approval_required=true`。
- 模型失败或输出非法时抛 `ReviewError`（`invalid_output`/`unavailable`），**降噪决策不变**，由调用方标注研判不可用。
- 模型只建议、不删除告警；实际处置仍由值班人员批准。

## 7. 降噪评测（`alerts/evaluate.py`）

- 输入固定告警集与独立人工真值（`truth[alert_id] = suppress|keep`），不读取模型输出。
- 输出：`false_suppression`（真实应保留却被抑制，最危险）、`missed_suppression`（可抑制却保留，人工队列成本）、
  `high_severity_false_suppression`、`decision_accuracy`，每项带分母（`truth_keep/truth_suppress/labeled`）。
- 未标注告警不计入准确率；非法行进入 `rejected` 且不参与指标。
- 固定留出样例与指标见 [证据](evidence/stage4-alerts-eval.md)（构造数据，8 条：误抑制 0/6、漏抑制 0/2、高危误抑制 0）；`tests/test_alert_holdout.py` 防漂移。
- 尚未建立真实告警盲测集。

## 8. 已知限制与下一步

- 决策库已可由 CLI 写入；但人工标签/撤销尚无 CLI 命令，只能通过模块调用。
- 未实现规则级 allowlist、节流（throttle）与跨主机关联；关联仅按主机与时间窗。
- 模型研判模块未接入 CLI/控制台，也未做真实模型调用验收；仅有注入式测试。
- 评测为固定样本单元测试，未建立按整案/整时间窗留出的盲测集；真实告警数据未入库。
- 高严重度“永不抑制”是当前策略，生产启用前需用户确认阈值与例外。
