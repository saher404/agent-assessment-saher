# 基线 LOG-001 审计覆盖真机实测（2026-12-12）

## 任务

```text
task=task-2a21fff8-1964-44ae-804f-07314ebe76f6
workflow=baseline  host=bj-centos79（CentOS 7.9）
```

## 结果

```text
status=succeeded  rules=15
LOG-001=pass  coverage.audit=ok
counts: pass 10 / fail 4 / unknown 1
```

采集事实：`systemctl is-active auditd` → active；`/var/log/audit` 存在；`journalctl --disk-usage` 可读。
规则判定为 pass，报告覆盖含 `audit=ok`；不可用时为 unknown，`inactive/failed` 为 fail。

## 变更

- `baseline/collect.py`：新增 auditd 状态、审计目录、journal 用量采集与 `facts.audit`；
- `baseline/rules.py`：新增 LOG-001 与评估器，规则总数 14→15；
- 测试：新增 active/inactive/unknown 三条 Python 用例（Python 177）。
