# Stage 4：告警降噪留出样例评测

2026-12-11。**数据为构造样本**，不是真实告警；用于锁定降噪行为与指标口径，防止代码改动导致静默漂移。

## 1. 数据

| 文件 | 内容 |
|---|---|
| `evaluation/alerts/holdout-alerts.json` | 8 条告警：同主机重复对、维护窗口内中/高危、不同规则的真实告警、高危重复对 |
| `evaluation/alerts/holdout-truth.json` | 人工真值：2 条应抑制、6 条应保留 |
| `evaluation/alerts/holdout-maintenance.json` | 一个维护窗口（仅 `lab-b`，01:00–01:30） |

## 2. 结果

```text
python -m alerts.cli --input evaluation/alerts/holdout-alerts.json \
  --truth evaluation/alerts/holdout-truth.json \
  --maintenance evaluation/alerts/holdout-maintenance.json
```

| 指标 | 值 | 分母 |
|---|---|---|
| input | 8 | — |
| labeled | 8 | — |
| truth_keep / truth_suppress | 6 / 2 | — |
| false_suppression | [] | 6 |
| false_suppression_rate | 0.0 | 6 |
| missed_suppression | [] | 2 |
| missed_suppression_rate | 0.0 | 2 |
| high_severity_false_suppression | [] | — |
| decision_accuracy | 1.0 | 8 |
| suppressed_by_reason | duplicate_window 1 / maintenance_window 1 | — |
| groups | 4 | — |

## 3. 解释

- 维护窗口只抑制中危 `m1`，高危 `m2` 保留 —— 符合“高危默认不抑制”的策略。
- 重复对 `d1/d2`：`d2` 被折叠并记 `duplicate_of=d1`。
- 高危重复对 `x1/x2`：两条都保留，`x2` 标注 `duplicate_window_high_severity`，不静默抑制。
- 真实告警 `k1/k2` 保留并按主机分组，分组不改变保留状态。

## 4. 限制

- 构造样本只覆盖重复、维护窗口、高危、跨规则四种情形；未覆盖跨主机关联、allowlist 与节流。
- 全对不代表生产泛化能力；真实告警仍需要按整案/时间窗留出的盲测集。
- 本页不包含真实 IP、账号或原始日志。
