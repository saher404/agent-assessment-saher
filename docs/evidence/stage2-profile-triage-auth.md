# 基线例外与应急授权证据实测（2026-12-12）

## 1. 基线 `scope.profile` 例外（CentOS 7.9 真机）

```text
task=task-2e19d349-691f-4629-b982-419a7323dfbe
workflow=baseline  host=bj-centos79
scope.profile.exceptions=[{rule_id: FW-001, owner: ops, expires_at: 2027-06-30}]
```

结果：

```text
status=succeeded
FW-001=excepted
counts.excepted=1
exceptions notes=3
```

例外由 Agent 本地校验（规则 ID、重复、owner/reason、到期日），只把 `fail` 降级为 `excepted`；
`unknown` 不会被掩盖。报告结果含 `exceptions` 便于追溯。

## 2. 应急 `maintenance_authorizations`（CentOS 7.9 真机）

```text
task=task-c4035426-7e76-4f12-8528-bc5c1dbf38bf
case=IR-20261212-04  groups=[auth, activity, maintenance]
maintenance_authorizations=[{operator_ref: ops-live, granted_from: 06:00Z, granted_to: 08:00Z,
                              action_class: ssh_login, ticket: CHG-LIVE-1, decision: approved}]
```

结果：

```text
status=succeeded
packages=[activity, auth, maintenance]
maintenance events=1
```

授权记录作为 maintenance 证据包进入规则评估；用于主机上无授权文件、但值班能提供工单的场景。
记录由 operator 在任务 scope 提供，Agent 只做结构解析与窗口过滤，不改变“建议/人工决定”边界。

## 3. 复跑要点

- 基线任务：`POST /api/v1/tasks` body 增加 `scope.profile`；到期日格式 `YYYY-MM-DD`。
- 应急任务：`POST /api/v1/tasks` body 的 `scope.maintenance_authorizations` 传数组；
  `groups` 需包含 `maintenance`，窗口需与授权时间重叠。
- 两者都需要 operator 权限；模型研判仍是独立手动动作。
