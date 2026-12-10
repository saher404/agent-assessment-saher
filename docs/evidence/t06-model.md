# T06 模型适配器与输出校验：实测记录

> 注（2026-12-10）：M01 起模型契约扩展为“补证规划 + 结构化研判”两段；本文件只记录当时的规划段。
> 权威契约见 `docs/contracts.md` §5 与 `docs/development-status.md`。

2026-12-09 17:00–17:30（上海时间）。目标：把 T01 已验证的模型通道封装成可测试的适配器，模型只能从允许动作中选择、只引用真实证据。

## 1. 交付物

| 文件 | 说明 |
|---|---|
| `agent/model.mjs` | `createLiveAdapter`（facade `/responses` 通道）与 `createReplayAdapter`（固定回放）；`planNextStep` 负责提示词、解析、校验与错误分类 |
| `agent/prompts/triage.md` | 规划提示词：输入/输出形状、动作边界、禁止事项 |
| `schemas/model-plan.schema.json` | `action/reason/evidence_ids/missing`，`additionalProperties=false` |
| `agent/validate.mjs` | Node 侧受限 JSON Schema 校验器（未知关键字载入即失败） |
| `tests/model.test.mjs` | 11 个用例 |

## 2. 校验与错误分类

- 动作必须在程序给出的白名单内（`summarize|read_previous|read_change|human_review`）；
- `evidence_ids` 必须是本轮已提供的证据 ID 的子集，伪造即返回 `fabricated_evidence`；
- 输出必须是单个 JSON 对象（允许 ```json 代码块包裹），多余字段（例如模型建议的 URL）被 schema 拒绝；
- 错误分类：`invalid_output`、`fabricated_evidence`、`timeout`、`unauthorized`、`unavailable`、`configuration`；
- 每次调用都返回 `call_id`（本地）、供应商 `response_id`（若有）、起止时间、usage，供报告与审计关联。

## 3. 离线回归：11/11

```text
node --test tests/model.test.mjs  → tests 11 / pass 11 / fail 0
```

覆盖：合法计划、非法 JSON、伪造证据、动作不在白名单、额外字段（URL）、代码块包裹、
回放错误分类、真实适配器成功形状、超时、401、schema fail-closed。

## 4. 真实调用记录（云端）

| 场景 | 模型 | 供应商响应 ID |
|---|---|---|
| 违规批 `lab-a-000004` 规划 | `deepseek-flash` | `dc6f4937-42c5-480b-ac1c-d5b4b8587570` |
| 缺证批 `lab-a-000005` 规划 | `deepseek-flash` | `3a91b184-272d-43f2-8ad7-c247df9b56e4` |
| 合规批 `lab-a-000006` 规划 | `deepseek-flash` | `15dba19f-7f11-40b3-8a37-7aa446e2214a` |

三次都经 daemon 的 Responses facade 发出，输出均通过契约校验；缺证批模型选择了
`read_previous`，其余两批选择 `summarize`。

## 5. 边界

- "每轮最多一次追加业务 RPC"由 T07 工作流强制，不在适配器层；
- 应急动作（`read_activity|read_maintenance`）在 IR-T3 单独校验，本卡只覆盖基线动作；
- 模型故障时运行标记 `incomplete` 并不覆盖既有成功判定（T07 用例覆盖）。
