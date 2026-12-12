# 多主机控制面契约（Stage 1 历史记录）

> 本文记录早期设备、任务与任务凭据的设计。直连控制面完成过 [mTLS 试点](evidence/stage7-pilot-mtls.md)，现已停用。当前调度经 [BFF 与 agent-compose](handoff-current.md) 完成。

## 1. 设备注册与生命周期

- 设备身份为主机级 `hostId`（`^[a-z0-9][a-z0-9-]{1,62}$`），平台限于 `ubuntu|debian|centos`（CentOS 7.9 以兼容模式接入，EOL 风险在报告中单列）。
- 首次注册只能进入 `pending`；必须有持 `device:approve` 权限的操作员显式批准，禁止自动纳管。
- `revoked` 设备不可再认领任务；审批、撤销、请求均写入审计记录（动作、主机、操作者、时间）。
- 生产接入时由 mTLS 证书指纹绑定 `hostId`，证书轮换/吊销与注册状态联动；当前模块尚未实现证书签发。

## 2. 任务模型

| 字段 | 说明 |
|---|---|
| `workflow` | `alert` / `baseline` / `host-triage` |
| `hostIds` | 至少一台、去重后的已授权主机 |
| `policyVersion` | 本次使用的策略/规则版本，进入报告与审计 |
| `scope` | 授权范围（时间窗、证据组、预算等） |
| `clientRequestId` | 幂等键；相同值返回已有任务，不重复创建 |
| `budget` | 调用/时长上限，由执行侧强制 |

逐主机状态：`queued → dispatched → running → succeeded|failed|timed_out|cancelled`。
任务整体状态：`queued / dispatched / running / partial / succeeded / failed / cancelled / timed_out`。

- 任一主机运行中 → `running`；部分主机成功、其余失败或超时 → `partial`，不把整批误报为成功。
- 全部成功才 `succeeded`；全部失败/超时才 `failed`/`timed_out`。
- 取消只能作用于未结束任务；已结束任务拒绝重复取消。
- `expire()` 依据租约把 `dispatched/running` 过期主机记为 `timed_out`，不会自动跳过未完成主机。

## 3. 任务凭据（envelope）

- HMAC-SHA256 签名；载荷含 `taskId/hostId/workflow/policyVersion/scope/nonce/iat/exp`。
- 校验：签名（常量时间比较）、版本、绑定 `hostId`、未过期；`NonceCache` 保证同一凭据只能用一次。
- 密钥长度至少 32 字符，由部署侧注入；不进入仓库、报告或日志。
- 目标 Agent 只能使用发给自己的 envelope；不得据此访问其他主机或 OctoBus 管理凭据。

## 4. 身份与授权

| 角色 | 权限 |
|---|---|
| `operator` | `device:approve`、`device:revoke`、`task:create`、`task:read`、`task:cancel` |
| `viewer` | `task:read` |
| `agent` | `task:claim`、`task:report`（仅绑定自己的主机） |

- 操作员可限定 `hosts` 范围；越范围请求拒绝。
- 凭据只以 SHA-256 摘要参与比较，避免直接比较明文。
- 生产实现须用 OIDC/session 或等价机制替换静态 token，并补 CSRF、速率限制与审计导出。

## 5. 已实现的模块与测试

| 文件 | 内容 |
|---|---|
| `server/registry.mjs` | 注册/批准/撤销、状态与审计 |
| `server/tasks.mjs` | 多主机任务状态机、幂等创建、取消、租约超时 |
| `server/envelope.mjs` | 任务凭据签发/校验、nonce 防重放 |
| `server/auth.mjs` | 角色权限、主机范围、设备身份 |
| `server/control-store.mjs` | SQLite 持久化（设备/任务/审计），重启恢复与幂等键保留 |
| `server/report.mjs` | 任务报告 JSON/Markdown 渲染，逐主机状态、计数、规则结论与 EOL |
| `tests/control-plane.test.mjs` | 7 条契约测试（注册、撤销、凭据绑定/过期/篡改、重放、RBAC、部分成功、取消/超时） |
| `server/api.mjs` | 受鉴权 HTTP API：设备审批、任务发布/查询/取消、Agent 认领与上报、证书轮换 |
| `server/ca.mjs` | OpenSSL CA/服务端/设备证书签发与指纹计算 |
| `server/mtls.mjs` | TLS 服务端：Agent 接口强制客户端证书，指纹交给 API 绑定设备 |
| `tests/control-store.test.mjs` | 3 条持久化测试（设备/审计跨重启、任务进度与幂等键、租约超时落盘） |
| `tests/control-report.test.mjs` | 3 条报告测试（JSON、Markdown/EOL、报告接口鉴权与 404） |
| `tests/control-api.test.mjs` | 5 条端到端测试（鉴权、设备审批越权、任务 RBAC/幂等、Agent 绑定与防重放、取消终态） |
| `tests/control-mtls.test.mjs` | 1 条真实 TLS 端到端（证书签发/信任、已批准可认领、撤销 403、未绑定 401、无证书访问 Agent 接口 401、操作员 bearer 可用） |

## 5.1 HTTP 接口（已实现，仅回环监听）

| 方法/路径 | 权限 | 说明 |
|---|---|---|
| `GET /healthz` | 无 | 存活检查 |
| `POST /api/v1/devices/request` | `device:request` | 申请注册，返回 pending |
| `POST /api/v1/devices/{hostId}/approve\|revoke` | `device:approve/revoke` | 需覆盖目标主机 |
| `POST /api/v1/devices/{hostId}/rotate-certificate` | `device:approve` | 绑定新指纹，旧指纹立即失效 |
| `GET /api/v1/devices` | `device:read` | 设备列表 |
| `POST /api/v1/tasks` | `task:create` | 目标主机必须已批准且在凭据范围内；`clientRequestId` 幂等 |
| `GET /api/v1/tasks[?hostId=]`、`GET /api/v1/tasks/{id}` | `task:read` | 查询 |
| `POST /api/v1/tasks/{id}/cancel` | `task:cancel` | 仅未结束任务 |
| `GET /api/v1/tasks/{id}/report[?format=md]` | `task:read` | 生成 JSON/Markdown 任务报告（不触发采集） |
| `POST /api/v1/tasks/{id}/review` | `task:review`（operator） | **手动触发**：baseline 生成 advisory；host-triage 复用 triage 研判 schema，写回任务与审计 |
| `GET /api/v1/audit[?limit&offset&format=csv]` | `task:read` | 审计分页（limit≤200）；CSV 导出附件 |
| `GET /api/v1/alerts/reports` | `task:read` | 告警降噪报告列表（只读目录、字段白名单） |
| `GET /api/v1/alerts/reports/{name}` | `task:read` | 单份报告明细（逐条白名单记录，最多 200 条） |
| `POST /api/v1/agent/claim` | `task:claim`（agent） | 认领发给本主机的任务并返回 envelope |
| `POST /api/v1/agent/report` | `task:report`（agent） | 校验 envelope、防重放，再开始并上报结果 |

服务默认只绑定 `127.0.0.1:0`（测试）或调用方指定回环端口；TLS、鉴权凭据轮换与公网暴露不在本模块内。

## 5.1.0 端到端联调（Node 控制面 + Python Agent）

`tests/test_control_agent_e2e.py` 在本机启动 `server/standalone.mjs`（回环、临时 SQLite），并用 Python
`baseline/agent.py` 走完：设备申请/审批 → 创建 baseline 任务 → Agent 认领 → 固定采集器 → 规则判定 →
回传结果 → 报告 Markdown 可读。未审批设备建任务返回 403。测试需要本机同时有 Node 与 Python；缺少 Node 时跳过。

`baseline/agent.py` 另提供 `bearer_transport`（仅回环 HTTP，供联调）；生产仍应使用 `https_transport` 的客户端证书。

## 5.1.1 本机启动入口（`server/standalone.mjs`）

```bash
# 令牌文件示例：[{ "token": "至少16字符", "role": "operator", "hosts": ["lab-a"] }]
export CONTROL_SECRET="$(openssl rand -hex 24)"     # ≥32 字符，用于任务凭据
export CONTROL_TOKENS_FILE=./control-tokens.json
export CONTROL_DB=./control.db                      # 省略则内存库
npm run start:control-plane                         # 仅 127.0.0.1:8787
```

- 强制校验：缺少密钥、缺少令牌、密钥不足 32 字符、非回环 `CONTROL_HOST` 均拒绝启动（退出码 2）。
- 默认仅 HTTP 回环；容器部署需显式 `CONTROL_ALLOW_NON_LOOPBACK=1`（宿主仍只发布 `127.0.0.1`），见[部署手册](deploy-control-plane.md)。
- 关闭时释放端口；`CONTROL_DB` 文件库重启后设备/任务/审计保留。

## 5.1.2 告警报告只读视图

- 通过 `CONTROL_ALERTS_DIR` 指定 CLI 产出的报告目录；控制面只读、不写回、不重新判定。
- 只接受目录内 `*.json`（文件名白名单、≤2MB、最多 50 份）；列表不含逐条记录，详情最多 200 条。
- 返回字段白名单化：`alert_id/fingerprint/severity/decision/reason/duplicate_of/group_id`；**不返回原始告警正文**。
- 未配置目录时接口返回 404；非法名称返回 400。

## 5.2.0 模型研判（advisory）

- 环境变量：`MODEL_BASE_URL`（如 `https://api.deepseek.com`）、`MODEL_API_KEY`、`MODEL_NAME`（默认 `deepseek-flash`）、
  `MODEL_TIMEOUT_MS`；未配置时接口返回 503，不影响其它功能。
- baseline 任务 `scope.profile` 可携带例外（`exceptions[{rule_id,reason,owner,expires_at}]`，到期日 `YYYY-MM-DD`），
  Agent 会校验并只把 `fail` 降级为 `excepted`，报告含 `exceptions`；host-triage `scope.maintenance_authorizations`
  可携带运维授权记录，Agent 生成 maintenance 证据包。
- `POST /api/v1/tasks/{id}/review {hostId?}` 仅对 `succeeded` 主机生效；模型只看到规则事实摘要（规则 ID/状态/覆盖/版本），
  输出经结构校验（结论枚举、证据引用必须是已有规则、处置必须带 `requires_approval`），保存到任务
  `hosts[host].modelAdvisory` 并写审计 `model_review`。
- 只手动触发：轮询/调度不会调用模型，避免持续费用；模型建议不改变代码判定与生命周期。
- 控制台任务行有“模型研判”按钮（成功任务可见）。

## 5.2.1 可选 mTLS 监听与证书签发

- `standalone` 设置 `CONTROL_MTLS_PORT` + `CONTROL_MTLS_{KEY,CERT,CA}` 时额外启动 mTLS 监听（默认 `127.0.0.1`）。
- 证书签发：`node tools/issue-cert.mjs --out-dir ./pki --host-id lab-a`（设备）或 `--server`（服务端）；
  服务端证书默认 SAN 为 `127.0.0.1/localhost`，远程接入用 `--san DNS:cp.example.internal --san IP:10.0.0.5` 追加；
  输出仅含指纹与路径，私钥不入库。
- 接入流程：设备注册时带 `certificateFingerprint` → 审批 → Agent 用客户端证书调用 `/api/v1/agent/claim`；
  TLS 层强制客户端证书：未提供证书或非本 CA 签发 → 握手失败；已签发但未绑定设备 → 应用层 401。
- 已测试：真实证书的认领成功、未绑定证书 401、缺证书 401、缺配置拒绝启动。
- 云端尚未启用该监听；启用需挂载 PKI 目录并重启容器。

## 5.2.2 浏览器冒烟

`tools/browser-smoke.mjs` 通过 Edge/Chrome 的 CDP 在真实浏览器里验证：页面标题与页签、登录 201、cookie 读 200、
无 CSRF 写 403、带 CSRF 写 201。`tools/browser-shots.mjs` 登录后逐页截图（设备/任务/报告/告警/明细/审计）。
用法与截图见 [stage5 UI 证据](evidence/stage5-ui-verification.md)、[浏览器冒烟](evidence/stage5-browser-smoke.md)。

## 5.3 浏览器会话与 CSRF

- 令牌目录拒绝重复令牌、非法 `hosts`、少于 16 字符的令牌；`hosts` 省略表示全部主机。
- `POST /api/v1/session {token}`：校验操作员/查看者令牌，返回 `role/csrf/expires_at`，并设置
  `cp_session` cookie（HttpOnly、SameSite=Strict、Path=/、30 分钟）。
- cookie 会话的写请求（POST/PUT/PATCH/DELETE）必须带 `X-CSRF-Token`，与内存会话中的值常量时间比较；
  登录/登出路径除外。Bearer 与 mTLS 请求不走该检查（无 cookie 会话）。
- `DELETE /api/v1/session` 使会话失效并清除 cookie；会话仅存内存，控制面重启后需重新登录。
- 控制台登录已改为会话模式，令牌不写入 sessionStorage/URL；仅 CSRF 令牌保存在 sessionStorage。
- 未实现：Secure cookie（需 HTTPS）、会话持久化、多实例共享会话。
- 速率限制（`server/ratelimit.mjs`）：登录按客户端 10 次/分钟；写请求按客户端+路径 120 次/分钟；
  超限返回 `429 rate_limited` 并带 `Retry-After`。单进程内存计数，多实例需换共享存储。

## 5.2 控制台页面（`server/web/`）

| 路径 | 内容 |
|---|---|
| `/` | 单页控制台：登录、设备审批、任务发布/查看、任务报告与告警降噪报告查看 |
| `/assets/app.js`、`/assets/styles.css` | 前端脚本与样式 |

- 静态路由是**固定白名单**（`STATIC_FILES`），不按请求路径拼文件系统路径，`/assets/../`、`/index.html` 等一律 404。
- 页面不内嵌任何令牌；令牌由用户在输入框输入，仅存 `sessionStorage`，不写入 URL 或页面源码。
- 所有数据请求同源走 API，鉴权与主机范围由服务端强制；页面只提供操作入口，不绕过 RBAC。
- 设备记录 `lastSeenAt`：Agent 每次 `POST /api/v1/agent/claim`（包括无任务返回 404）都更新心跳；
  控制台设备表展示“最近心跳”，用于识别失联主机。
- 已实现 cookie 会话与 CSRF（见 §5.3）；审计分页与 CSV 导出已实现；任务/设备筛选未实现。

持久化约定：每次变更在一个 `BEGIN IMMEDIATE` 事务内写库；审计只追加一次（进程内缓冲，写入后清空），重启后不会重复历史动作。当前实现假设单进程写入，多实例部署前必须改为行级 CRUD 与外部分布式锁。`rotateCertificate` 只更新注册表指纹（旧证书随之被拒绝），未实现 CRL/OCSP；证书目录与私钥必须放在受控路径并限制权限。

## 6. 下一阶段（未完成）

1. 证书过期/续期运维（当前 90 天有效，轮换接口已具备，自动续期未实现）；
2. 控制台 UI 与端到端测试；
3. 与现有 `host-triage` 采集/报告链路对接（先本地模拟 Agent，再授权实机）；
4. 多实例部署所需的行级 CRUD 与分布式租约（当前单进程 SQLite）。
