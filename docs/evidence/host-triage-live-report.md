# 应急案件报告 · IR-LIVE-20261209-01

- 修订：2（规则版本 `triage-rules-v1`）
- 结论：**insufficient**（IR04），案件状态 `open`
- 生成：2026-12-09T16:29:31Z，应用运行 ID `triage-20261209162931475-38faf49f`

> 案件 IR-LIVE-20261209-01 修订 2：证据不足或关键来源冲突，不给出整机安全结论，需补证后重新研判。

## 证据覆盖

| 组 | 覆盖 | 时钟 |
|---|---|---|
| auth | partial | trusted |
| activity | complete | trusted |
| maintenance | complete | trusted |

## 判定依据

- IR01（not_satisfied）：不满足已解释条件
- IR02（not_satisfied）：不满足高度可疑条件
- IR03（not_satisfied）：缺少独立核实材料，不得升级为已确认
- IR04（satisfied）：证据不足或关键来源冲突

## 缺口

- coverage_auth_partial：证据组 auth 覆盖状态为 partial
- no_completed_action：没有可归属的已完成特权动作

## 时间线

- 2026-12-08T09:57:33Z `ssh_login` success 账户 `root` 会话 `-`
- 2026-12-08T09:57:33Z `maintenance_authorization` success 账户 `root` 会话 `-`
- 2026-12-08T10:57:10Z `ssh_login` success 账户 `root` 会话 `-`
- 2026-12-08T11:17:21Z `ssh_login` success 账户 `root` 会话 `-`
- 2026-12-08T16:11:32Z `ssh_login` success 账户 `root` 会话 `-`
- 2026-12-08T17:12:40Z `ssh_login` success 账户 `root` 会话 `-`
- 2026-12-08T17:12:40Z `maintenance_authorization` success 账户 `root` 会话 `-`
- 2026-12-08T17:33:35Z `ssh_login` success 账户 `root` 会话 `-`
- 2026-12-09T01:40:09Z `ssh_login` success 账户 `root` 会话 `-`
- 2026-12-09T02:13:40Z `ssh_login` success 账户 `root` 会话 `-`
- 2026-12-09T02:40:43Z `ssh_login` success 账户 `root` 会话 `-`
- 2026-12-09T02:40:43Z `maintenance_authorization` success 账户 `root` 会话 `-`
- 2026-12-09T06:20:03Z `ssh_login` success 账户 `root` 会话 `-`

## 下一步

- 补充缺失的来源或延长日志保留后重新采集
- 补充维护授权记录或由值班人员说明
- 在补证前不对整机安全作出结论

## 网关与模型

- RPC `call-7643f5ca-3410-4643-a126-31da15856db4` triage.v1.TriageService/GetCaseEvidence → 200
- RPC `call-fb0b436a-6cd7-4f93-85fc-408a5eae99da` triage.v1.TriageService/GetCaseEvidence → 200
- RPC `call-415d62d1-5bdc-4e60-bee3-c360425fb747` triage.v1.TriageService/GetCaseEvidence → 200
- 模型 `deepseek-flash`，动作 `read_maintenance`，本地调用 `model-5a13656e-baa2-4f24-bb30-156b6361c7d1`

## 证据引用

- `ev-IR-LIVE-20261209-01-1-auth`/events/0（sha256 `0400f6b1a1e7e3d2…`）
- `ev-IR-LIVE-20261209-01-1-auth`/events/1（sha256 `0400f6b1a1e7e3d2…`）
- `ev-IR-LIVE-20261209-01-1-auth`/events/2（sha256 `0400f6b1a1e7e3d2…`）
- `ev-IR-LIVE-20261209-01-1-auth`/events/3（sha256 `0400f6b1a1e7e3d2…`）
- `ev-IR-LIVE-20261209-01-1-auth`/events/4（sha256 `0400f6b1a1e7e3d2…`）
- `ev-IR-LIVE-20261209-01-1-auth`/events/5（sha256 `0400f6b1a1e7e3d2…`）
- `ev-IR-LIVE-20261209-01-1-auth`/events/6（sha256 `0400f6b1a1e7e3d2…`）
- `ev-IR-LIVE-20261209-01-1-auth`/events/7（sha256 `0400f6b1a1e7e3d2…`）
- `ev-IR-LIVE-20261209-01-1-auth`/events/8（sha256 `0400f6b1a1e7e3d2…`）
- `ev-IR-LIVE-20261209-01-1-auth`/events/9（sha256 `0400f6b1a1e7e3d2…`）
- `ev-IR-LIVE-20261209-01-1-maintenance`/events/0（sha256 `74e606b98a4e25f7…`）
- `ev-IR-LIVE-20261209-01-1-maintenance`/events/1（sha256 `74e606b98a4e25f7…`）
- `ev-IR-LIVE-20261209-01-1-maintenance`/events/2（sha256 `74e606b98a4e25f7…`）

