# IR-T3 会话关联、研判与处置建议：实测记录

2026-12-09 23:35–00:30（上海时间）。目标：从三组证据还原登录/会话/授权，按 IR01–IR04 给出四类结论，
生成可核实报告，并把报告、人工确认与重开记录持久化。

## 1. 交付物

| 文件 | 说明 |
|---|---|
| `knowledge/triage-rules.yml` | 规则版本 `triage-rules-v1`、授权匹配与取数上限 |
| `agent/triage/rules.mjs` | 会话归属、授权匹配、IR01–IR04 判定、缺口/反证/影响范围/建议 |
| `agent/triage/model.mjs` + `prompts/triage.md` | 模型只能在允许动作与已知证据包中选择；伪造引用拒绝 |
| `agent/triage/report.mjs` | 证据引用逐条解析后生成 JSON/Markdown；模型建议不写入事实 |
| `agent/triage/store.mjs` | `(host, case, revision, rules_version)` 去重；游标单调；人工确认/重开留痕 |
| `schemas/triage-report.schema.json`、`schemas/triage-plan.schema.json` | 报告与补证计划契约 |
| `tests/triage-rules.test.mjs`、`tests/triage-state.test.mjs` | 11 + 6 个用例 |

## 2. 判据与归属

- **会话归属**：特权动作优先按 `audit_session_ref` 与成功登录匹配；无 audit session 时退回 sshd `session_ref`；
  多个登录命中同一会话 → `ambiguous_session_attribution`，转人工。
- **授权匹配**：账户、动作类别、目标（主机级）与批准时间窗同时成立才算覆盖；
  `granted_to` 缺失或动作时间越界都不算。
- **独立核实**：`maintenance` 中的明确拒绝记录（`result=failure`）作为 IR03 的必要材料；
  没有拒绝材料时最高只到 `suspected`。
- **覆盖与时钟**：`auth`/`activity` 覆盖不足或时钟偏差 → `insufficient`；`maintenance` 覆盖不完整时不允许
  `explained`/`confirmed`。
- 结论优先级：`confirmed`（IR03）> `explained`（IR01）> `suspected`（IR02）> `insufficient`（IR04）。

## 3. 离线回归

```text
node --test tests/triage-rules.test.mjs  → 11/11 pass
node --test tests/triage-state.test.mjs  → 6/6 pass
全量 Node                              → 102/102 pass
全量 Python                            → 38/38 pass
```

规则用例与验收样本的对应：

| 场景 | 输入 | 结果 |
|---|---|---|
| H01 正常维护 | 演练登录 + 同会话 sudo + 账户/动作/主机/时间匹配的工单 | `explained`（IR01） |
| H02 缺独立核实 | 同上，移除拒绝/缺授权材料 | `suspected`（IR02），不升级 |
| H02 独立拒绝材料 | 维持工单外的明确拒绝记录 | `confirmed`（IR03），影响范围列出该动作 |
| H03 仅失败登录 | 只有 `ssh_login failure` | `insufficient`（IR04），失败次数只作反证 |
| H03 不同会话 | 登录 audit-42、动作 audit-99 | `insufficient`，不因账号/时间接近归属 |
| H04 覆盖/时钟 | activity 覆盖 partial / auth 时钟 skewed | `insufficient`，缺口写入报告 |
| 冲突会话 | 两个登录命中同一 audit session | `insufficient`（转人工） |

确定性：相同输入两次研判结果完全一致；报告 schema 校验通过，证据指针逐条解析并校验摘要；
把指针改成 `/events/99` 或引用不存在的包会拒绝生成报告。

## 4. 状态与生命周期

- 报告键 `(host_id, case_id, revision, rules_version)` 唯一；重复页/重试收敛为同一份报告。
- 游标 `last_publish_seq` 只前进；旧修订晚到仍保留报告，但 `latest_revision` 不被回退。
- 人工动作只有 `confirm`（关闭，记录操作者与所据修订）与 `reopen`（重开，记录原因）；
  `closed` 案件收到新修订时自动转回 `open`，`reopen_reason = new_material`，新旧报告均可查。
- 用例覆盖：失败后重试、重复提交、旧版晚到、人工关闭后新材料、游标回退。

## 5. 对 IR-T1 证据的兼容扩展

- 事件新增可选 `audit_session_ref`（journal 的 `_AUDIT_SESSION`），用于登录与 sudo 的会话归属；
- 维护记录支持 `decision: denied` → `result=failure`，作为 IR03 的独立核实材料；
- 采集夹具与入库样本重新生成，`--verify` 4/4 通过；IR-T1 用例 11/11 仍通过。
- 解析器同时补齐 sudo 操作者账户与 RFC3339 auth.log 处理（IR-T1 已记录）。

## 6. 限制与未决项

- 特权动作只保留命令类，**资产级目标不可从证据推断**；授权匹配到主机级目标，资产范围需人工核对。
- 云端真实案件运行与真实模型选择已由 IR-T4 补齐（`IR-DRILL-20261209-06` → `explained`）。
- `confirmed` 需要明确拒绝记录；真实环境通常由人工调查提供，报告会写明"需人工确认"。
- 报告默认 `case_status=open`，由状态库在人工确认后更新；IR-T4 接入时读取最新状态。

## 2026-12-10 M01 变更

M01 在规则/报告/状态机之上新增“结构化研判”阶段：模型基于已落库事实输出时间线解释、归属置信度、
假设与反证、影响、建议、`proposed_verdict` 与 `verdict_alignment`；代码校验后写入独立章节，
不改变规则 verdict、发现生命周期或案件状态。契约见 `docs/contracts.md` §5 与
`schemas/triage-analysis.schema.json`；现状见 `docs/development-status.md`。
