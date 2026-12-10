# 新会话交接提示词

用于在 DSH 中开一个**新会话**继续本项目，不依赖旧对话历史。

## 使用方式

1. 新会话的工作目录设为 `C:\Users\Saher\Desktop\长亭面试`（若默认目录不同，先 `cd` 过去）；
2. 把下面代码块里的整段内容作为**第一条消息**发给新 Agent；
3. 等新 Agent 完成只读核查、汇报状态并给出 T10 计划后，再让它动手；
4. 不需要粘贴旧对话，也不要让新会话“凭记忆继续”。

如果新会话支持 `@` 引用，可以附一句：`@agent-assessment/docs/development-status.md`。

## 可复制提示词

```text
你是接手「安全运营 Agent · 基线巡检与主机应急排查」的新 Agent。
旧对话不再提供上下文，请以仓库文件为准，不要凭记忆补全。

【工作区与仓库】
- 工作区：C:\Users\Saher\Desktop\长亭面试
- 仓库：agent-assessment（分支 main，只本地提交，不 push；推送由我决定）

【第一步：只读核查，不改代码】
按顺序阅读：
1. agent-assessment/AGENTS.md
2. agent-assessment/docs/development-status.md（交接主文档）
3. agent-assessment/docs/progress.md（T00–T09、IR-T1–IR-T4、K01/P01/M01）
4. agent-assessment/docs/contracts.md §5–§6（模型契约）
5. agent-assessment/docs/host-triage.md 的“判据、模型与人工取舍”
6. agent-assessment/docs/evidence/index.md（A01–A14 验收状态）

然后执行并记录：
cd agent-assessment
git status --short --branch
git log --oneline -8
npm test
python -m unittest discover -s tests
node tools/build-project.mjs --check

【汇报格式】
请先只汇报，不要改文件：
- 当前 HEAD、origin/main 位置、工作树是否干净
- Node / Python 测试结果、build-project 是否一致
- 已完成与未完成项，重点 T10
- 文档与代码是否存在漂移
- 你建议的 T10 下一步、风险、需要我确认的事项

【当前已知状态（以 git 和测试为准）】
- 代码基线 296f41f（两段式模型研判、契约式提示词、知识沉淀）。
- 其后有文档同步提交；origin/main 的最新位置以 git log --oneline origin/main -2 为准，不要假设已推送。
- 最近测试：Node 119/119、Python 38/38。
- 唯一未完成验收：T10（考官 SSH 入口/安全组、README 登录信息、复盘、干净检出、最终扫描、推送）。
- A07 为“部分验证（外部视角受限）”；A10 待 T10。

【约束】
- 只做本地 git commit，不 push；推送由我决定。
- 不把真实 IP、账号、PII、token、完整日志写入仓库或报告。
- 不改 agent-compose.yml（生成物）；改调度后跑 node tools/build-project.mjs --check。
- 业务事实、判定、发现生命周期由代码生成；模型只做补证规划与结构化研判，不要放宽 schema、动作白名单、证据子集校验。
- 云端操作先说明目的和命令；涉及资源、权限、安全组变更先问我，不要自行购买/开放。
- 真实数据只留在受控主机；Windows 工作站只放脱敏材料。
- 若 git status 有未提交改动，先报告，不要覆盖或回退。

【下一步】
按 docs/development-status.md §5 执行 T10，顺序：
1. 考官 SSH 公钥/来源与安全组；
2. README 登录地址/用户名/端口/指纹；
3. docs/postmortems.md（基于真实故障/误判，不要编造）；
4. 干净检出复现；
5. 凭据/PII/原始 IP 最终扫描；
6. 等我确认后再 push。

先给我“状态核查表 + T10 计划”，等我确认后再开始改代码。
```

## 备注

- 如果新会话不在同一工作区，先 `cd C:\Users\Saher\Desktop\长亭面试`；否则 `agent-assessment/...` 相对路径会解析失败。
- 如果换机器而不是同机新会话，需要先让用户推送代码与文档，或把整个工作区复制过去。
- 本文件不包含任何密钥、真实 IP、账号或业务数据；云端访问方式见 `docs/aliyun-workbench.md`。
