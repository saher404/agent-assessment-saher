# 新会话交接提示词

用于在 DSH 中开一个**新会话**继续本项目，不依赖旧对话历史。2026-12-11 更新。

## 使用方式

1. 新会话的工作目录设为 `C:\Users\Saher\Desktop\长亭面试`（若默认目录不同，先 `cd` 过去）；
2. 把下面代码块里的整段内容作为**第一条消息**发给新 Agent；若支持 `@` 引用，也可以只发：
   `请按 @agent-assessment/docs/handoff-prompt.md 执行，先只读核查并汇报。`
3. 等新 Agent 完成只读核查、汇报状态并给出下一步后，再让它动手；
4. 不需要粘贴旧对话，也不要让新会话“凭记忆继续”；
5. 同一台机器直接开会话即可；换机器需先推送，或把整个工作区（含未推送提交）复制过去。

## 可复制提示词

```text
你是接手「安全运营 Agent · 基线巡检与主机应急排查」的新 Agent。
旧对话不再提供上下文，请以仓库文件为准，不要凭记忆补全。

【工作区与仓库】
- 工作区：C:\Users\Saher\Desktop\长亭面试
- 仓库：agent-assessment（分支 main，只本地提交，不 push；推送由我决定）
- 当前进度以 git 与测试为准；origin 可能已被我推送过部分提交，不要假设哪些未推送。

【第一步：只读核查，不改代码】
按顺序阅读：
1. agent-assessment/AGENTS.md
2. agent-assessment/docs/development-status.md（交接主文档，§5 是 T10 清单）
3. agent-assessment/docs/progress.md（T00–T09、IR-T1–IR-T4、K01/P01/M01、T10 进行中）
4. agent-assessment/docs/contracts.md §5–§6（模型契约）
5. agent-assessment/docs/host-triage.md 的“判据、模型与人工取舍”
6. agent-assessment/docs/evidence/index.md（A01–A14 验收状态）
7. agent-assessment/docs/handoff-prompt.md、docs/evidence/{t10-access,access,recovery}.md

然后执行并记录：
cd agent-assessment
git status --short --branch
git log --oneline -8
git log --oneline origin/main -2
npm test
python -m unittest discover -s tests
node tools/build-project.mjs --check

【汇报格式】
请先只汇报，不要改文件：
- 当前 HEAD、origin/main 位置、工作树是否干净
- Node / Python 测试结果、build-project 是否一致
- 已完成与未完成项，重点 T10
- 文档与代码是否存在漂移
- 你建议的下一步、风险、需要我确认的事项

【当前进度（2026-12-11 交接时）】
- 已完成：T00–T09、IR-T1–IR-T4、K01/P01/M01；A01–A06、A08–A09、A11–A14 已验证；A07 部分验证；A10/T10 进行中。
- T10 已完成：
  - README 已补交付状态、镜像 t08、考官登录（地址、root、22、ED25519/RSA 主机指纹、考官公钥指纹）；
  - 考官公钥已加入服务器 /root/.ssh/authorized_keys（ED25519，SHA256:w59gf6…，权限 700/600；不要重复追加）；
  - docs/evidence/t10-access.md 已记录核对与追加过程。
- T10 未完成：
  1) 安全组来源限制 + 考官侧 SSH 实测（缺少考官来源 CIDR；Workbench CLI 不管理安全组，不要自行开放）；
  2) docs/postmortems.md（2–3 篇真实复盘，未创建；不编造）；
  3) 干净检出复现（空目录 clone → npm ci → Node/Python 测试 → build --check → docker build → compose up → 一次真实运行）；
  4) 最终扫描（token/PII/真实账号/完整日志；真实 IP 经我授权可保留；确认 .env/state.db/reports 未入库）；
  5) A07/A10 验收状态、progress/development-status/README 收口，以及 push。
- 已知漂移（修文档时一并处理）：
  - 多处写 Python 38/38，实测 40/40（Node 119/119）；
  - docs/evidence/index.md 的“post T10”标签应改为“post T09/T10 前”；
  - docs/evidence/t06-model.md、t07-workflow.md 仍是单段模型旧描述；
  - deploy/README.md 与 development-status.md 对 .env 位置的说法不一致。
- 已知环境限制：本机 npm test 可能因 npm 全局 cache 在 Program Files 不可写而返回 -4048（用例仍 119/119）；把 npm_config_cache 指到可写目录或直接 node --test。Python 单测需完整权限（受限沙箱 %TEMP% ACL 会报错）。Workbench CLI 需 DSH 完整权限。

【约束】
- 只做本地 git commit，不 push；推送由我决定。
- 不新增真实 IP、账号、PII、token、完整日志；真实 IP 仅保留在已授权位置（README、deploy/versions.md、docs/evidence/access.md）。
- 不改 agent-compose.yml（生成物）；改调度后跑 node tools/build-project.mjs --check。
- 业务事实、判定、发现生命周期由代码生成；模型只做补证规划与结构化研判，不要放宽 schema、动作白名单、证据子集校验。
- 云端操作先说明目的和命令；涉及资源、权限、安全组变更先问我，不要自行购买/开放。
- 真实数据只留在受控主机；Windows 工作站只放脱敏材料。
- 若 git status 有未提交改动，先报告，不要覆盖或回退。

【下一步】
按 docs/development-status.md §5 的 T10 剩余项，建议顺序：
1. 等我给出考官来源 CIDR，再改安全组并请考官试连（A07）；
2. 写 docs/postmortems.md（基于 T01 fetch failed、T09 透明代理、T09 故障注入恢复）；
3. 干净检出复现（云机；需要我授权与模型额度）；
4. 最终扫描并清理/披露；
5. 更新验收状态，本地提交，等我确认后 push。

先给我“状态核查表 + 下一步计划”，等我确认后再开始改代码。
```

## 备注

- 如果新会话不在同一工作区，先 `cd C:\Users\Saher\Desktop\长亭面试`；否则 `agent-assessment/...` 相对路径会解析失败。
- 如果换机器而不是同机新会话，需要先推送代码与文档，或把整个工作区复制过去。
- 本文件不包含任何私钥、token 或业务数据；云端访问方式见 `docs/aliyun-workbench.md`。
