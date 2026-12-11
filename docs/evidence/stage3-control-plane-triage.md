# Stage 3：host-triage 控制面闭环实测（2026-12-12）

## 1. 任务

```text
task=task-2411ec0e-1832-4316-b6ac-f0f09106f057
workflow=host-triage  host=bj-centos79（北京 CentOS 7.9）
case=IR-20261212-03  revision=1
window=2026-12-11T13:40:00Z .. 2026-12-11T19:40:00Z
groups=[auth, activity]  allowed_accounts=[root]
```

## 2. 证据采集（Agent，Python 3.6）

```text
status=succeeded  kind=triage_evidence
auth events=23  activity events=5
```

证据包由目标机本地生成（journal/secure），只含白名单字段；未调用模型，未执行处置。

## 3. 规则结论（控制面复用 evaluateTriage）

```text
verdict=insufficient  rules_version=triage-rules-v1
timeline events=28  gaps=2  actions.completed=0
coverage: auth/activity 完整，maintenance 未提供
```

事实摘要：两次 root 内网登录 + 公网源 21 次失败登录；无已完成特权动作、无授权记录，因此规则结论为不足。

## 4. 模型研判（手动触发）

```text
model=deepseek-flash  response_id=a926671d-fb63-4e5c-9c88-66ca112d7ca0
finish_reason=stop  耗时≈24s
usage: prompt 9468 / completion 5748 / total 15216
proposed_verdict=insufficient  confidence=medium  priority=P1
recommended_actions=5  conclusion_statement=310 字
```

报告 Markdown 含“应急案件 / 规则结论 / 模型研判（建议）/ 需人工批准”小节；建议包括核实 root 登录来源、
补维护授权与命令审计、评估封禁公网失败源（高风险动作标“需人工批准”）。模型与规则结论一致，但不改变判定。

## 5. 过程中修复

- 通用 8KB 结果上限导致证据上报 413 → host-triage 放宽到 256KB（基线仍 8KB）；
- CentOS Python 3.6 无法导入 `from __future__ import annotations` → 移除 triage 相关模块的该导入；
- 模型输出含说明文字/推理 → 增加平衡括号多候选提取；
- triage 输出预算 2500 不足（finish_reason=length、content 截断）→ 提到 6000 后成功；
- 失败原始输出仅用于调试，改为 `TRIAGE_DEBUG_RAW=1` 才写 `/tmp`。

## 6. 限制

- maintenance 证据组未配置（无授权文件），因此无法达到 explained；
- 本案例是“登录成功 + 失败爆破 + 无动作”的不足结论；尚未覆盖正常/可疑/证实案例与第二 OS；
- 模型为 advisory，人工复核与处置仍需按流程执行。
