# Stage 5：控制面模型研判（advisory）实测（2026-12-12）

## 1. 配置方式

- 模型凭据沿用 daemon 侧 `LLM_API_ENDPOINT / LLM_API_KEY / LLM_MODEL`，在云机生成
  `/root/control-plane/model.env`（0600），以 `--env-file` 注入控制面容器；**仓库、日志、报告均不含密钥**。
- 未配置时 `POST /api/v1/tasks/{id}/review` 返回 503，其它功能不受影响。

## 2. 真实调用

对已成功任务 `task-e48581f1-74c6-4ca6-828b-3433c6b9d110`（bj-centos79）手动触发：

```text
review=200  elapsed≈4.6s
model=deepseek-flash
response_id=93bcb29b-977c-4535-97cf-08cc66260068
conclusion=suspicious  confidence=medium
evidence_refs=[OS-001, SSH-001, SSH-002, FW-001, FILE-002]
advice_count=5
usage: prompt 652 / completion 937 / total 1589（reasoning 485，cache hit 512）
```

任务中保存 `hosts["bj-centos79"].modelAdvisory`，审计新增 `model_review`；报告 Markdown 增加
“模型研判（建议）”小节（结论、置信度、摘要、证据引用、处置建议与人工批准要求）。

## 3. 约束

- 只手动触发，轮询/调度不会调用模型（避免持续费用）；
- 模型只看到规则事实摘要（规则 ID/状态/覆盖/版本/平台），不含原始日志或命令；
- 输出必须通过结构校验：结论枚举、证据引用必须属于已有规则、处置必须带 `requires_approval`；
- 模型建议不改变 `rule_verdict`、任务状态或生命周期。

## 4. 第一次失败与修复

首轮调用返回非纯 JSON 文本（含说明/推理），解析失败（502 `invalid_output`）。已加入平衡括号提取器，
支持前后说明文字与代码围栏；本地新增用例后重试成功。

## 5. 复跑

```bash
TOKEN=$(python3 -c "import json;print(json.load(open('/root/control-plane/tokens.json'))[0]['token'])")
curl -s -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"hostId":"bj-centos79"}' \
  http://127.0.0.1:8787/api/v1/tasks/<task-id>/review
# 报告
curl -s -H "authorization: Bearer $TOKEN" \
  "http://127.0.0.1:8787/api/v1/tasks/<task-id>/report?format=md"
```

成本：单次约 1.6k tokens；只在人工点击时产生。
