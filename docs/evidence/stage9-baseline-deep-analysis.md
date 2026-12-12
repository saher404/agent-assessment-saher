# 基线报告深度分析升级（2026-12-12）

## 问题

旧报告只有“规则/结论/短说明”表格，缺少每条规则的实际观测、期望、证据字段、修复与验证；
模型分析缺失，无法给出下一步和优化方案。

## 改造

参考 `cybergpt_flow` 的深度分析做法（规则/资产上下文 + 明确输出结构 + 处置约束），落地为：

1. **逐条可核验明细**
   - `baseline/rule_meta.py`：15 条规则的检查项、期望、风险、修复建议、验证方式；
   - `baseline/rules.py` 评估时附加 `observed/expected/risk/remediation/validation/evidence`；
   - 报告 Markdown 增加“检查结果总表 + 逐条巡检明细”，JSON 保留全部字段。
2. **Guest 模型深度分析**
   - 新提示词 `agent/host-baseline/prompts/analysis.md`：禁止虚构、unknown 不当失陷、证据引用必须是规则 ID；
   - 新 schema `schemas/host-baseline-analysis.schema.json`：summary、overall_risk、key_findings、
     priority_actions（P0/P1/P2 + validation）、remediation_plan、residual_risks、next_steps、limitations；
   - Guest 调 `deepseek-flash`（输出预算 4000），校验 schema 与规则引用；失败时用规则库兜底建议。
3. **报告输出**
   - “模型深度分析”：总体风险、关键发现、优先级处置表、分阶段整改（0–24h/1–7d/7–30d）、
     残余风险、下一步、限制；
   - 每个 fail/unknown 都能对应到具体动作与验证方法。

## 实测

lab-a：

```text
counts: pass 10 / fail 4 / unknown 1
model: deepseek-flash，response ddae37d9-e329-4cc4-be9c-92e0256e2961
overall_risk=high，priority_actions=5
示例：SSH-001 root 直连 → 变更审批 + 禁用 + 普通账号 sudo 验证
```

bj-centos79：

```text
counts: pass 10 / fail 4 / unknown 1
overall_risk=high，priority_actions=6
示例 P0：启用 firewalld、按最小暴露逐条放行、保留回滚
```

两份报告均由 Guest 生成，报告 JSON/Markdown 在 `deploy/data/baseline-agent/reports/`；
模型只给建议，不改变规则判定或执行修复。
