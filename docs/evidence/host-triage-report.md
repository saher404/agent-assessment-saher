# 应急案件报告 · IR-DRILL-20261209-06

- 修订：1（规则版本 `triage-rules-v1`）
- 结论：**explained**（IR01），案件状态 `open`
- 生成：2026-12-09T16:10:50Z，应用运行 ID `triage-20261209161050582-a088e61d`

> 案件 IR-DRILL-20261209-06 修订 1：可信登录、同会话已完成动作与独立授权在账户、动作类别与时间上吻合，仅解释本案时间窗内的行为。

## 证据覆盖

| 组 | 覆盖 | 时钟 |
|---|---|---|
| auth | complete | trusted |
| activity | complete | trusted |
| maintenance | complete | trusted |

## 判定依据

- IR01（satisfied）：可信登录、同会话动作与独立授权在账户、动作类别、时间上吻合
- IR02（not_satisfied）：不满足高度可疑条件
- IR03（not_satisfied）：缺少独立核实材料，不得升级为已确认
- IR04（not_satisfied）：证据链不满足不足条件

## 时间线

- 2026-12-09T15:58:00Z `maintenance_authorization` success 账户 `triage-demo` 会话 `-`
- 2026-12-09T15:58:05Z `session_open` success 账户 `root` 会话 `-`
- 2026-12-09T15:58:05Z `session_open` success 账户 `triage-demo` 会话 `sshd-77680`
- 2026-12-09T15:58:05Z `session_open` success 账户 `root` 会话 `sshd-77746`
- 2026-12-09T15:58:05Z `session_close` success 账户 `triage-demo` 会话 `sshd-77680`
- 2026-12-09T15:58:05Z `session_close` success 账户 `root` 会话 `sshd-77746`
- 2026-12-09T15:58:05Z `session_open` success 账户 `triage-demo` 会话 `sshd-77684`
- 2026-12-09T15:58:05Z `privilege_action` success 账户 `triage-demo` 会话 `audit-259`
- 2026-12-09T15:58:05Z `ssh_login` success 账户 `triage-demo` 会话 `sshd-77680`
- 2026-12-09T15:58:05Z `session_open` success 账户 `triage-demo` 会话 `logind-259`
- 2026-12-09T15:58:05Z `session_open` success 账户 `triage-demo` 会话 `-`
- 2026-12-09T15:58:05Z `session_close` success 账户 `root` 会话 `-`
- 2026-12-09T15:58:15Z `session_close` success 账户 `triage-demo` 会话 `sshd-77685`
- 2026-12-09T15:58:15Z `session_close` success 账户 `triage-demo` 会话 `-`

## 下一步

- 核对授权工单与实际执行记录一致；本案结论仅覆盖案件时间窗内的行为
- 出现新的登录或特权动作时重新研判

## 网关与模型

- RPC `call-b6ab9137-9c14-490b-8be1-3782ef4a1d80` triage.v1.TriageService/GetCaseEvidence → 200
- RPC `call-ecf0fe24-54f8-4062-b10b-c4ee7c1ddedd` triage.v1.TriageService/GetCaseEvidence → 200
- RPC `call-7064e979-9b2e-4737-9439-1ff7b28ea22d` triage.v1.TriageService/GetCaseEvidence → 200
- 模型 `deepseek-flash`，动作 `read_maintenance`，本地调用 `model-c05bc247-3343-4b4f-95ce-7f32dda630e2`

## 证据引用

- `ev-IR-DRILL-20261209-06-1-activity`/events/0（sha256 `74d97765679a9467…`）
- `ev-IR-DRILL-20261209-06-1-activity`/events/1（sha256 `74d97765679a9467…`）
- `ev-IR-DRILL-20261209-06-1-activity`/events/10（sha256 `74d97765679a9467…`）
- `ev-IR-DRILL-20261209-06-1-activity`/events/11（sha256 `74d97765679a9467…`）
- `ev-IR-DRILL-20261209-06-1-activity`/events/2（sha256 `74d97765679a9467…`）
- `ev-IR-DRILL-20261209-06-1-activity`/events/3（sha256 `74d97765679a9467…`）
- `ev-IR-DRILL-20261209-06-1-activity`/events/4（sha256 `74d97765679a9467…`）
- `ev-IR-DRILL-20261209-06-1-activity`/events/5（sha256 `74d97765679a9467…`）
- `ev-IR-DRILL-20261209-06-1-activity`/events/6（sha256 `74d97765679a9467…`）
- `ev-IR-DRILL-20261209-06-1-activity`/events/7（sha256 `74d97765679a9467…`）
- `ev-IR-DRILL-20261209-06-1-activity`/events/8（sha256 `74d97765679a9467…`）
- `ev-IR-DRILL-20261209-06-1-activity`/events/9（sha256 `74d97765679a9467…`）
- `ev-IR-DRILL-20261209-06-1-auth`/events/0（sha256 `af082a210eb6c057…`）
- `ev-IR-DRILL-20261209-06-1-maintenance`/events/0（sha256 `d08b55021fb7b091…`）

